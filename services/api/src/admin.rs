//! Read-only product admin API, served only by the IAM-invoked admin function.

use std::collections::HashMap;

use axum::extract::{Path, Query, Request, State};
use axum::http::StatusCode;
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use serde_json::{json, Value};
use sqlx::PgPool;

use crate::database::Database;
use crate::error::{Error, Result};

const KPIS: &str = "SELECT json_build_object(
 'users_total',(SELECT count(created_at) FROM accounts),
 'users_new_7d',(SELECT count(created_at) FROM accounts WHERE created_at > now()-interval '7 days'),
 'trips_total',(SELECT count(created_at) FROM personal_trip_profiles),
 'groups_total',(SELECT count(created_at) FROM trip_groups),
 'deletions_pending',(SELECT count(id) FROM account_deletion_requests WHERE status='pending'),
 'deletions_overdue',(SELECT count(id) FROM account_deletion_requests WHERE status='pending' AND due_at < now()))";

const USERS: &str = "SELECT json_build_object(
 'total',(SELECT count(subject) FROM accounts WHERE email ILIKE $1 OR display_name ILIKE $1),
 'data',coalesce((SELECT json_agg(row) FROM (
  SELECT subject AS id, coalesce(nullif(display_name,''),'Unnamed') AS label, email AS sublabel,
   to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD\"T\"HH24:MI:SS\"Z\"') AS created_at
  FROM accounts WHERE email ILIKE $1 OR display_name ILIKE $1
  ORDER BY accounts.created_at DESC, subject LIMIT $2 OFFSET $3) row),'[]'::json))";

const DELETIONS: &str = "SELECT json_build_object(
 'total',(SELECT count(id) FROM account_deletion_requests WHERE contact_email ILIKE $1),
 'data',coalesce((SELECT json_agg(row) FROM (
  SELECT id::text, contact_email AS label,
   CASE WHEN status='completed' THEN 'Completed '||to_char(completed_at AT TIME ZONE 'UTC','YYYY-MM-DD')
    ELSE (CASE WHEN due_at < now() THEN 'Overdue' ELSE 'Pending' END)||', due '||to_char(due_at AT TIME ZONE 'UTC','YYYY-MM-DD')
   END AS sublabel,
   to_char(requested_at AT TIME ZONE 'UTC','YYYY-MM-DD\"T\"HH24:MI:SS\"Z\"') AS created_at
  FROM account_deletion_requests WHERE contact_email ILIKE $1
  ORDER BY status DESC, due_at, id LIMIT $2 OFFSET $3) row),'[]'::json))";

const AUDIT: &str = "SELECT json_build_object(
 'data',coalesce((SELECT json_agg(row) FROM (
  SELECT id::text, actor_subject AS actor, entity_type||'.'||lower(operation) AS action,
   to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD\"T\"HH24:MI:SS.US\"Z\"') AS timestamp,
   entity_id AS target, json_build_object('changed_columns',changed_columns)::text AS metadata
  FROM audit_events WHERE created_at > now()-make_interval(hours => $1)
  ORDER BY audit_events.id DESC LIMIT $2) row),'[]'::json))";

pub fn router(db: Database) -> Router {
    Router::new()
        .route("/admin/kpis", get(kpis))
        .route("/admin/entities/{kind}", get(entities))
        .route("/admin/audit-logs", get(audit_logs))
        .route_layer(middleware::from_fn(require_operator))
        .route("/healthz", get(|| async { "ok" }))
        .with_state(db.pool)
}

// IAM admits the caller; this only guarantees the read is attributable.
async fn require_operator(request: Request, next: Next) -> Response {
    let operator = request
        .headers()
        .get("x-platform-operator")
        .and_then(|value| value.to_str().ok())
        .filter(|value| !value.is_empty() && value.len() <= 200);
    let Some(operator) = operator else {
        return (
            StatusCode::UNAUTHORIZED,
            Json(json!({"error":"unauthorized","message":"A platform operator is required."})),
        )
            .into_response();
    };
    tracing::info!(operator, path = request.uri().path(), "admin read");
    next.run(request).await
}

async fn kpis(State(pool): State<PgPool>) -> Result<Json<Value>> {
    let data: Value = sqlx::query_scalar(KPIS).fetch_one(&pool).await?;
    Ok(Json(json!({ "data": data })))
}

fn bounded(params: &HashMap<String, String>, name: &str, default: i64, max: i64) -> i64 {
    params
        .get(name)
        .and_then(|value| value.parse().ok())
        .unwrap_or(default)
        .clamp(1, max)
}

fn contains_pattern(search: &str) -> String {
    let literal: String = search
        .chars()
        .take(100)
        .flat_map(|c| {
            matches!(c, '%' | '_' | '\\')
                .then_some('\\')
                .into_iter()
                .chain([c])
        })
        .collect();
    format!("%{literal}%")
}

async fn entities(
    State(pool): State<PgPool>,
    Path(kind): Path<String>,
    Query(params): Query<HashMap<String, String>>,
) -> Result<Json<Value>> {
    let sql = match kind.as_str() {
        "users" => USERS,
        "deletion-requests" => DELETIONS,
        _ => return Err(Error::NotFound),
    };
    let limit = bounded(&params, "limit", 20, 100);
    let page = bounded(&params, "page", 1, 10_000);
    let search = params.get("q").map_or("", String::as_str);
    let found: Value = sqlx::query_scalar(sql)
        .bind(contains_pattern(search))
        .bind(limit)
        .bind((page - 1) * limit)
        .fetch_one(&pool)
        .await?;
    Ok(Json(json!({
        "data": found["data"],
        "pagination": { "page": page, "limit": limit, "total": found["total"] },
    })))
}

async fn audit_logs(
    State(pool): State<PgPool>,
    Query(params): Query<HashMap<String, String>>,
) -> Result<Json<Value>> {
    let hours = bounded(&params, "since_hours", 24, 24 * 90) as i32;
    let found: Value = sqlx::query_scalar(AUDIT)
        .bind(hours)
        .bind(bounded(&params, "limit", 50, 200))
        .fetch_one(&pool)
        .await?;
    Ok(Json(found))
}
