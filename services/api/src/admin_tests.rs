use axum::body::Body;
use axum::http::{Request, StatusCode};
use http_body_util::BodyExt;
use serde_json::Value;
use sqlx::postgres::{PgConnectOptions, PgPoolOptions};
use std::str::FromStr;
use tower::ServiceExt;

use crate::admin::router;
use crate::database::Database;

async fn call(db: &Database, path: &str, operator: Option<&str>) -> (StatusCode, Value) {
    let mut request = Request::builder().uri(path);
    if let Some(operator) = operator {
        request = request.header("x-platform-operator", operator);
    }
    let response = router(db.clone())
        .oneshot(request.body(Body::empty()).unwrap())
        .await
        .unwrap();
    let status = response.status();
    let body = response.into_body().collect().await.unwrap().to_bytes();
    (status, serde_json::from_slice(&body).unwrap_or(Value::Null))
}

fn unreachable_database() -> Database {
    Database {
        pool: PgPoolOptions::new().connect_lazy_with(PgConnectOptions::new()),
    }
}

#[tokio::test]
async fn refuses_requests_without_a_platform_operator() {
    for path in ["/admin/kpis", "/admin/entities/users", "/admin/audit-logs"] {
        let (status, body) = call(&unreachable_database(), path, None).await;
        assert_eq!(status, StatusCode::UNAUTHORIZED, "{path}");
        assert_eq!(body["error"], "unauthorized");
    }
}

#[tokio::test]
async fn serves_no_product_routes_and_no_unknown_entity() {
    let db = unreachable_database();
    for path in ["/v1/auth/me", "/admin/entities/trips"] {
        let (status, _) = call(&db, path, Some("operator")).await;
        assert_eq!(status, StatusCode::NOT_FOUND, "{path}");
    }
}

#[tokio::test]
#[ignore = "requires isolated Postgres and console role"]
async fn console_role_reads_the_contract_and_nothing_else() {
    let options =
        PgConnectOptions::from_str(&std::env::var("ROAMIE_TEST_DATABASE_URL").expect("test DB"))
            .expect("options");
    let owner = Database::connect(options.clone()).await.expect("owner");
    owner.migrate().await.expect("migrations");
    let marker = uuid::Uuid::now_v7().simple().to_string();
    let subject = format!("admin-{marker}");
    let email = format!("{marker}@example.invalid");
    sqlx::query("INSERT INTO accounts(subject,issuer,email,display_name) VALUES($1,'https://identity.example',$2,'')")
        .bind(&subject)
        .bind(&email)
        .execute(&owner.pool)
        .await
        .expect("account");
    sqlx::query("INSERT INTO account_deletion_requests(id,subject,issuer,contact_email,requested_at,due_at) VALUES($1,$2,'https://identity.example',$3,now()-interval '900 hours',now()-interval '180 hours')")
        .bind(uuid::Uuid::now_v7())
        .bind(&subject)
        .bind(&email)
        .execute(&owner.pool)
        .await
        .expect("overdue request");
    let password = std::env::var("ROAMIE_TEST_RUNTIME_PASSWORD").unwrap_or_default();
    let console = Database::connect(options.username("roamie_console").password(&password))
        .await
        .expect("console");

    let (status, kpis) = call(&console, "/admin/kpis", Some("op")).await;
    assert_eq!(status, StatusCode::OK, "{kpis}");
    for key in [
        "users_total",
        "users_new_7d",
        "trips_total",
        "groups_total",
        "deletions_pending",
        "deletions_overdue",
    ] {
        assert!(kpis["data"][key].is_i64(), "{key} in {kpis}");
    }
    assert!(kpis["data"]["deletions_overdue"].as_i64().unwrap() >= 1);

    let (status, users) = call(
        &console,
        &format!("/admin/entities/users?q={marker}&limit=5000"),
        Some("op"),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{users}");
    assert_eq!(
        users["pagination"],
        serde_json::json!({"page":1,"limit":100,"total":1})
    );
    assert_eq!(users["data"][0]["id"], subject.as_str());
    assert_eq!(users["data"][0]["label"], "Unnamed");
    assert_eq!(users["data"][0]["sublabel"], email.as_str());

    let (_, wildcard) = call(&console, "/admin/entities/users?q=%25", Some("op")).await;
    assert_eq!(wildcard["data"], serde_json::json!([]), "q is literal text");

    let (status, deletions) = call(
        &console,
        &format!("/admin/entities/deletion-requests?q={marker}"),
        Some("op"),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{deletions}");
    assert_eq!(deletions["data"][0]["label"], email.as_str());
    assert!(deletions["data"][0]["sublabel"]
        .as_str()
        .unwrap()
        .starts_with("Overdue, due "));

    let (status, audit) = call(
        &console,
        "/admin/audit-logs?limit=200&since_hours=1",
        Some("op"),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{audit}");
    let entry = audit["data"]
        .as_array()
        .unwrap()
        .iter()
        .find(|entry| {
            entry["action"] == "account_deletion_requests.insert"
                && entry["target"] == deletions["data"][0]["id"]
        })
        .expect("the seeded request is audited");
    let (_, newest) = call(&console, "/admin/audit-logs?limit=1", Some("op")).await;
    assert_eq!(newest["data"].as_array().unwrap().len(), 1);
    assert!(entry["timestamp"].as_str().unwrap().ends_with('Z'));
    assert!(entry["id"].is_string() && entry["actor"].is_string());
    assert!(entry["metadata"]
        .as_str()
        .unwrap()
        .contains("changed_columns"));

    for sql in [
        "SELECT issuer FROM accounts",
        "SELECT * FROM personal_trip_profiles",
        "SELECT * FROM group_expenses",
        "DELETE FROM account_deletion_requests",
        "UPDATE accounts SET display_name='x'",
    ] {
        let error = sqlx::query(sql)
            .execute(&console.pool)
            .await
            .expect_err(sql);
        assert_eq!(
            error.as_database_error().and_then(|e| e.code()).as_deref(),
            Some("42501"),
            "{sql}"
        );
    }
}
