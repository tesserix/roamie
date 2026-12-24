//! The 30 days between asking for deletion and the account being erased.
use crate::{
    account_erasure::{erase_records, unavailable, Cloud},
    auth::Customer,
    error::{Error, Result},
    AppState,
};
use axum::{
    extract::State,
    http::{header, HeaderMap, StatusCode},
    response::IntoResponse,
    Extension, Json,
};
use serde_json::json;
use sqlx::PgPool;
use std::sync::Arc;

const DUE: &str = r#"SELECT to_char(erase_after AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS"Z"') FROM scheduled_erasures WHERE subject=$1"#;

pub async fn due_date(pool: &PgPool, subject: &str) -> Result<Option<String>> {
    Ok(sqlx::query_scalar(DUE)
        .bind(subject)
        .fetch_optional(pool)
        .await?)
}

pub async fn schedule(pool: &PgPool, subject: &str) -> Result<String> {
    sqlx::query(
        "INSERT INTO scheduled_erasures(subject) VALUES($1) ON CONFLICT(subject) DO NOTHING",
    )
    .bind(subject)
    .execute(pool)
    .await?;
    due_date(pool, subject).await?.ok_or_else(unavailable)
}

pub async fn restore_account(pool: &PgPool, subject: &str) -> Result<bool> {
    let restored =
        sqlx::query("DELETE FROM scheduled_erasures WHERE subject=$1 AND erase_after>now()")
            .bind(subject)
            .execute(pool)
            .await?;
    Ok(restored.rows_affected() == 1)
}

pub async fn forget(pool: &PgPool, subject: &str) -> Result<()> {
    sqlx::query("DELETE FROM scheduled_erasures WHERE subject=$1")
        .bind(subject)
        .execute(pool)
        .await?;
    Ok(())
}

async fn erase_one(pool: &PgPool, cloud: &Cloud, subject: &str) -> Result<()> {
    cloud.remove_postcards(subject).await?;
    erase_records(pool, subject).await?;
    cloud.remove_sign_in(subject).await?;
    forget(pool, subject).await
}

// The row outlives a failed step, so the next run retries it.
pub async fn purge_due(pool: &PgPool, cloud: &Cloud) -> Result<()> {
    let due: Vec<String> = sqlx::query_scalar(
        "SELECT subject FROM scheduled_erasures WHERE erase_after<=now() ORDER BY erase_after LIMIT 20",
    )
    .fetch_all(pool)
    .await?;
    let mut outcome = Ok(());
    for subject in due {
        if let Err(error) = erase_one(pool, cloud, &subject).await {
            tracing::error!("scheduled account erasure failed");
            outcome = Err(error);
        }
    }
    outcome
}

fn pool(state: &AppState) -> Result<&PgPool> {
    state
        .database
        .as_ref()
        .map(|db| &db.pool)
        .ok_or_else(unavailable)
}

pub async fn status(
    State(state): State<Arc<AppState>>,
    Extension(customer): Extension<Customer>,
) -> Result<impl IntoResponse> {
    let erase_after = due_date(pool(&state)?, &customer.sub).await?;
    Ok((
        [(header::CACHE_CONTROL, "no-store")],
        Json(json!({ "eraseAfter": erase_after })),
    ))
}

pub async fn restore(
    State(state): State<Arc<AppState>>,
    Extension(customer): Extension<Customer>,
) -> Result<impl IntoResponse> {
    if !restore_account(pool(&state)?, &customer.sub).await? {
        return Err(Error::Conflict);
    }
    Ok((
        [(header::CACHE_CONTROL, "no-store")],
        Json(json!({ "restored": true })),
    ))
}

/// Target of the EventBridge timer, which the web adapter delivers as POST /events.
pub async fn timer(State(state): State<Arc<AppState>>, headers: HeaderMap) -> Result<StatusCode> {
    // HTTP callers carry a source address; the timer's event does not.
    let over_http = headers
        .get("x-amzn-request-context")
        .and_then(|h| serde_json::from_slice::<serde_json::Value>(h.as_bytes()).ok())
        .is_some_and(|context| context.pointer("/http").is_some());
    if over_http {
        return Ok(StatusCode::NOT_FOUND);
    }
    purge_due(pool(&state)?, &Cloud::from_env()?).await?;
    Ok(StatusCode::NO_CONTENT)
}
