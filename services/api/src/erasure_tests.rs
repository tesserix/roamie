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
