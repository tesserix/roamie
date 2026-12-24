use sqlx::{postgres::PgConnectOptions, PgPool};
use std::str::FromStr;

async fn pools() -> (PgPool, PgPool) {
    let options =
        PgConnectOptions::from_str(&std::env::var("ROAMIE_TEST_DATABASE_URL").expect("test DB"))
            .expect("options");
    let owner = crate::database::Database::connect(options.clone())
        .await
        .expect("owner");
    owner.migrate().await.expect("migrations");
    let runtime = crate::database::Database::connect(
        options
            .username("roamie_app")
            .password(&std::env::var("ROAMIE_TEST_RUNTIME_PASSWORD").unwrap_or_default()),
    )
    .await
    .expect("runtime");
    (owner.pool, runtime.pool)
}

async fn run(pool: &PgPool, sql: &str) {
    let sql: &'static str = String::leak(sql.to_owned());
    sqlx::raw_sql(sql).execute(pool).await.expect(sql);
}

async fn count(pool: &PgPool, sql: &str) -> i64 {
    let sql: &'static str = String::leak(sql.to_owned());
    sqlx::query_scalar(sql).fetch_one(pool).await.expect(sql)
}

async fn erase(pool: &PgPool, actor: &str, subject: &str) -> Result<(), sqlx::Error> {
    let mut tx = pool.begin().await?;
    sqlx::query("SELECT set_config('roamie.actor',$1,true)")
        .bind(actor)
        .execute(&mut *tx)
        .await?;
    sqlx::query("SELECT erase_account($1)")
        .bind(subject)
        .execute(&mut *tx)
        .await?;
    tx.commit().await
}

#[tokio::test]
#[ignore = "requires isolated Postgres and runtime role"]
async fn erasure_removes_the_traveller_and_keeps_other_peoples_ledger() {
    let (owner, runtime) = pools().await;
    let tag = uuid::Uuid::now_v7().simple().to_string();
    let (me, friend) = (format!("me-{tag}"), format!("friend-{tag}"));
    let (solo, shared) = (uuid::Uuid::now_v7(), uuid::Uuid::now_v7());
    let (p_me, p_friend) = (uuid::Uuid::now_v7(), uuid::Uuid::now_v7());
    let expense = uuid::Uuid::now_v7();
    let hash = "a".repeat(64);
    run(&owner, &format!("
        BEGIN;
        INSERT INTO accounts(subject,issuer,email,display_name) VALUES
          ('{me}','https://id.example','{me}@example.invalid','Leaving Person'),
          ('{friend}','https://id.example','{friend}@example.invalid','Friend');
        INSERT INTO trip_groups(id,owner_subject,title,request_key) VALUES
          ('{solo}','{me}','Solo','{solo}'),('{shared}','{me}','Shared','{shared}');
        INSERT INTO group_memberships(group_id,subject,display_name) VALUES
          ('{solo}','{me}','Leaving Person'),('{shared}','{me}','Leaving Person'),('{shared}','{friend}','Friend');
        INSERT INTO group_participants(group_id,id,subject,name,email) VALUES
          ('{solo}','{solo}','{me}','Leaving Person','{me}@example.invalid'),
          ('{shared}','{p_me}','{me}','Leaving Person','{me}@example.invalid'),
          ('{shared}','{p_friend}','{friend}','Friend','');
        INSERT INTO group_expenses(group_id,id,payer_id,description,currency,amount_minor,occurred_on,request_key,request_hash,created_by)
          VALUES('{shared}','{expense}','{p_me}','Dinner','AUD',1000,'2026-12-01','{expense}','{hash}','{me}');
        INSERT INTO group_expense_splits(group_id,expense_id,participant_id,amount_minor) VALUES
          ('{shared}','{expense}','{p_me}',500),('{shared}','{expense}','{p_friend}',500);
        INSERT INTO group_expenses(group_id,id,payer_id,description,currency,amount_minor,occurred_on,request_key,request_hash,created_by)
          VALUES('{solo}','{solo}','{solo}','Taxi','AUD',300,'2026-12-01','{solo}','{hash}','{me}');
        INSERT INTO group_expense_splits(group_id,expense_id,participant_id,amount_minor) VALUES('{solo}','{solo}','{solo}',300);
        INSERT INTO group_audit(group_id,actor_subject,action) VALUES('{solo}','{me}','created'),('{shared}','{me}','created');
        INSERT INTO personal_trip_profiles(subject,trip_id,revision,preferences) VALUES('{me}','trip','{solo}','{{}}');
        INSERT INTO account_deletion_requests(id,subject,issuer,contact_email) VALUES('{expense}','{me}','https://id.example','{me}@example.invalid');
        COMMIT;")).await;

    erase(&runtime, &me, &me).await.expect("erase");

    for table in [
        "accounts",
        "group_memberships",
        "personal_trip_profiles",
        "account_deletion_requests",
    ] {
        assert_eq!(
            count(
                &owner,
                &format!("SELECT count(*) FROM {table} WHERE subject='{me}'")
            )
            .await,
            0,
            "{table}"
        );
    }
    assert_eq!(
        count(
            &owner,
            &format!("SELECT count(*) FROM trip_groups WHERE id='{solo}'")
        )
        .await,
        0
    );
    assert_eq!(
        count(
            &owner,
            &format!(
                "SELECT count(*) FROM trip_groups WHERE id='{shared}' AND owner_subject='{friend}'"
            )
        )
        .await,
        1
    );
    assert_eq!(count(&owner, &format!("SELECT count(*) FROM group_participants WHERE id='{p_me}' AND name='Former traveller' AND email=''")).await, 1);
    assert_eq!(
        count(
            &owner,
            &format!("SELECT count(*) FROM group_expense_splits WHERE group_id='{shared}'")
        )
        .await,
        2
    );
    assert_eq!(
        count(
            &owner,
            &format!(
                "SELECT count(*) FROM audit_events WHERE actor_subject='{me}' OR entity_id='{me}'"
            )
        )
        .await,
        0
    );
    assert_eq!(
        count(
            &owner,
            &format!("SELECT count(*) FROM group_audit WHERE actor_subject='{me}'")
        )
        .await,
        0
    );
    erase(&runtime, &me, &me).await.expect("retry is harmless");
    let revived = sqlx::query("INSERT INTO accounts(subject,issuer,email,display_name) VALUES($1,'https://id.example','late@example.invalid','Late')")
        .bind(&me)
        .execute(&runtime)
        .await
        .expect_err("a stale token cannot recreate the account");
    assert_eq!(
        revived
            .as_database_error()
            .and_then(|e| e.code())
            .as_deref(),
        Some("23505")
    );
}

#[tokio::test]
#[ignore = "requires isolated Postgres and runtime role"]
async fn erasure_cannot_target_another_customer_or_unlock_audits() {
    let (owner, runtime) = pools().await;
    let subject = format!("victim-{}", uuid::Uuid::now_v7().simple());
    run(&owner, &format!("INSERT INTO accounts(subject,issuer,email,display_name) VALUES('{subject}','https://id.example','{subject}@example.invalid','V')")).await;
    assert!(erase(&runtime, "someone-else", &subject).await.is_err());
    assert_eq!(
        count(
            &owner,
            &format!("SELECT count(*) FROM accounts WHERE subject='{subject}'")
        )
        .await,
        1
    );
    assert!(
        sqlx::raw_sql("SET roamie.erasing='on'; DELETE FROM audit_events")
            .execute(&runtime)
            .await
            .is_err()
    );
}

async fn identity(erasable: bool) -> (String, std::sync::Arc<std::sync::Mutex<Vec<String>>>) {
    let calls = std::sync::Arc::new(std::sync::Mutex::new(Vec::new()));
    let seen = calls.clone();
    let app = axum::Router::new().fallback(move |request: axum::extract::Request| {
        let seen = seen.clone();
        async move {
            let action = request
                .headers()
                .get("x-amz-target")
                .map(|v| v.to_str().unwrap().rsplit('.').next().unwrap().to_owned());
            let action = action.unwrap_or_else(|| "S3".into());
            seen.lock().unwrap().push(action.clone());
            let status = if action == "AdminDeleteUser" && !erasable {
                axum::http::StatusCode::INTERNAL_SERVER_ERROR
            } else {
                axum::http::StatusCode::OK
            };
            let body = match action.as_str() {
                "ListUsers" => r#"{"Users":[{"Username":"google_1"}]}"#,
                _ => "",
            };
            (status, body)
        }
    });
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    (url, calls)
}

async fn account(owner: &PgPool, subject: &str) {
    run(owner, &format!("INSERT INTO accounts(subject,issuer,email,display_name) VALUES('{subject}','https://id.example','{subject}@example.invalid','Traveller')")).await;
}

#[tokio::test]
#[ignore = "requires isolated Postgres and runtime role"]
async fn scheduled_accounts_can_be_restored_until_they_are_due() {
    use crate::scheduled_erasure::{due_date, restore_account, schedule};
    let (owner, runtime) = pools().await;
    let me = format!("grace-{}", uuid::Uuid::now_v7().simple());
    account(&owner, &me).await;

    assert_eq!(due_date(&runtime, &me).await.unwrap(), None);
    let first = schedule(&runtime, &me).await.unwrap();
    assert_eq!(
        schedule(&runtime, &me).await.unwrap(),
        first,
        "asking again keeps the date"
    );
    assert_eq!(due_date(&runtime, &me).await.unwrap(), Some(first));
    assert_eq!(count(&owner, &format!("SELECT count(*) FROM scheduled_erasures WHERE subject='{me}' AND erase_after BETWEEN now()+interval '29 days' AND now()+interval '30 days'")).await, 1);

    assert!(restore_account(&runtime, &me).await.unwrap());
    assert_eq!(due_date(&runtime, &me).await.unwrap(), None);

    schedule(&runtime, &me).await.unwrap();
    run(&owner, &format!("UPDATE scheduled_erasures SET erase_after=now()-interval '1 minute' WHERE subject='{me}'")).await;
    assert!(
        !restore_account(&runtime, &me).await.unwrap(),
        "overdue accounts stay scheduled"
    );
    run(
        &owner,
        &format!("DELETE FROM scheduled_erasures WHERE subject='{me}'"),
    )
    .await;
}

#[tokio::test]
#[ignore = "requires isolated Postgres and runtime role"]
async fn the_purge_erases_only_overdue_accounts_and_retries_a_failed_sign_in_removal() {
    use crate::{
        account_erasure::Cloud,
        scheduled_erasure::{purge_due, schedule},
    };
    let (owner, runtime) = pools().await;
    let tag = uuid::Uuid::now_v7().simple().to_string();
    let (due, waiting) = (format!("due-{tag}"), format!("waiting-{tag}"));
    for subject in [&due, &waiting] {
        account(&owner, subject).await;
        schedule(&runtime, subject).await.unwrap();
    }
    run(&owner, &format!("UPDATE scheduled_erasures SET erase_after=now()-interval '1 minute' WHERE subject='{due}'")).await;
    let left = |table: &str, subject: &str| {
        format!("SELECT count(*) FROM {table} WHERE subject='{subject}'")
    };

    let (broken, _) = identity(false).await;
    assert!(purge_due(&runtime, &Cloud::test(&broken)).await.is_err());
    assert_eq!(count(&owner, &left("accounts", &due)).await, 0);
    assert_eq!(
        count(&owner, &left("scheduled_erasures", &due)).await,
        1,
        "kept for retry"
    );

    let (url, calls) = identity(true).await;
    purge_due(&runtime, &Cloud::test(&url)).await.unwrap();
    assert!(calls
        .lock()
        .unwrap()
        .contains(&"AdminDeleteUser".to_string()));
    assert_eq!(count(&owner, &left("scheduled_erasures", &due)).await, 0);
    assert_eq!(count(&owner, &left("accounts", &waiting)).await, 1);
    assert_eq!(
        count(&owner, &left("scheduled_erasures", &waiting)).await,
        1
    );
    run(
        &owner,
        &format!("DELETE FROM scheduled_erasures WHERE subject='{waiting}'"),
    )
    .await;
}

#[tokio::test]
#[ignore = "requires isolated Postgres and runtime role"]
async fn a_scheduled_account_is_locked_until_it_is_restored() {
    use axum::{
        body::Body,
        http::{Request, StatusCode},
    };
    use tower::ServiceExt;
    let (owner, runtime) = pools().await;
    let subject = format!("locked-{}", uuid::Uuid::now_v7().simple());
    let mut state = crate::tests::state("http://unused", "http://unused", None);
    let parts = std::sync::Arc::get_mut(&mut state).expect("unique state");
    parts.development_auth_disabled = false;
    let mut profile = crate::auth_tests::profile();
    profile["sub"] = subject.clone().into();
    profile["email"] = format!("{subject}@example.invalid").into();
    parts.auth = Some(crate::auth_tests::verifier(profile).0);
    parts.database = Some(crate::database::Database {
        pool: runtime.clone(),
    });
    let bearer = format!(
        "Bearer {}",
        crate::auth_tests::token(serde_json::json!({"sub": subject, "client_id":"roamie-ios"}))
    );
    let call = |method: &'static str, path: &'static str| {
        let request = Request::builder()
            .method(method)
            .uri(path)
            .header("authorization", &bearer);
        crate::router(state.clone()).oneshot(request.body(Body::empty()).unwrap())
    };
    account(&owner, &subject).await;
    crate::scheduled_erasure::schedule(&runtime, &subject)
        .await
        .unwrap();

    let blocked = call("POST", "/v1/memories/capabilities").await.unwrap();
    assert_eq!(blocked.status(), StatusCode::FORBIDDEN);
    let body = axum::body::to_bytes(blocked.into_body(), 1024)
        .await
        .unwrap();
    let body: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(body["error"], "account_deletion_scheduled");
    assert!(body["eraseAfter"].is_string());

    let status = call("GET", "/v1/auth/account").await.unwrap();
    assert_eq!(status.status(), StatusCode::OK);
    assert_eq!(
        call("POST", "/v1/auth/account/restore")
            .await
            .unwrap()
            .status(),
        StatusCode::OK
    );
    assert_eq!(
        call("POST", "/v1/memories/capabilities")
            .await
            .unwrap()
            .status(),
        StatusCode::OK
    );
}
