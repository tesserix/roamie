//! Self-service deletion: stored files, records, then sign-in, now or after 30 days.
use crate::{
    apple::Apple,
    auth::Customer,
    error::{Error, Result},
    scheduled_erasure, AppState,
};
use aws_sigv4::{
    http_request::{sign, PayloadChecksumKind, SignableBody, SignableRequest, SigningSettings},
    sign::v4,
};
use axum::{extract::State, http::header, Extension, Json};
use reqwest::Method;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    sync::Arc,
    time::{Duration, SystemTime},
};

pub(crate) fn unavailable() -> Error {
    Error::Unavailable("Account deletion")
}

pub struct Cloud {
    bucket_url: String,
    cognito_url: String,
    pool: String,
    key: String,
    secret: String,
    token: String,
}

impl Cloud {
    pub(crate) fn from_env() -> Result<Self> {
        let env = |name: &str| std::env::var(name).map_err(|_| unavailable());
        Ok(Self {
            bucket_url: format!(
                "https://{}.s3.ap-south-1.amazonaws.com",
                env("POSTCARD_BUCKET")?
            ),
            cognito_url: "https://cognito-idp.ap-south-1.amazonaws.com/".into(),
            pool: env("COGNITO_USER_POOL_ID")?,
            key: env("AWS_ACCESS_KEY_ID")?,
            secret: env("AWS_SECRET_ACCESS_KEY")?,
            token: env("AWS_SESSION_TOKEN")?,
        })
    }

    #[cfg(test)]
    pub(crate) fn test(url: &str) -> Self {
        Self {
            bucket_url: url.into(),
            cognito_url: format!("{url}/"),
            pool: "pool".into(),
            key: "key".into(),
            secret: "secret".into(),
            token: "token".into(),
        }
    }

    async fn send(
        &self,
        service: &str,
        method: Method,
        url: &str,
        headers: &[(&str, &str)],
        body: Vec<u8>,
    ) -> Result<String> {
        let identity = aws_credential_types::Credentials::new(
            &self.key,
            &self.secret,
            Some(self.token.clone()),
            None,
            "Lambda",
        )
        .into();
        let mut settings = SigningSettings::default();
        settings.payload_checksum_kind = PayloadChecksumKind::XAmzSha256;
        let params = v4::SigningParams::builder()
            .identity(&identity)
            .region("ap-south-1")
            .name(service)
            .time(SystemTime::now())
            .settings(settings)
            .build()
            .map_err(|_| unavailable())?
            .into();
        let signable = SignableRequest::new(
            method.as_str(),
            url,
            headers.iter().copied(),
            SignableBody::Bytes(&body),
        )
        .map_err(|_| unavailable())?;
        let (instructions, _) = sign(signable, &params)
            .map_err(|_| unavailable())?
            .into_parts();
        let client = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(Duration::from_secs(10))
            .build()
            .map_err(|_| unavailable())?;
        let mut request = client.request(method, url).body(body);
        for (name, value) in headers {
            request = request.header(*name, *value);
        }
        for (name, value) in instructions.headers() {
            request = request.header(name, value);
        }
        let response = request.send().await.map_err(|_| unavailable())?;
        if !response.status().is_success() {
            return Err(unavailable());
        }
        response.text().await.map_err(|_| unavailable())
    }

    pub async fn remove_postcards(&self, subject: &str) -> Result<()> {
        let prefix = format!("postcards/{:x}/", Sha256::digest(subject));
        let list = format!(
            "{}/?list-type=2&prefix={}",
            self.bucket_url,
            prefix.replace('/', "%2F")
        );
        // Deleted keys drop out of the next page, so no continuation token is needed.
        for _ in 0..10 {
            let page = self.send("s3", Method::GET, &list, &[], vec![]).await?;
            let keys: Vec<&str> = page
                .split("<Key>")
                .skip(1)
                .filter_map(|part| part.split("</Key>").next())
                .collect();
            if keys.is_empty() {
                return Ok(());
            }
            for key in keys {
                if !key.starts_with(&prefix) {
                    return Err(unavailable());
                }
                let url = format!("{}/{key}", self.bucket_url);
                self.send("s3", Method::DELETE, &url, &[], vec![]).await?;
            }
        }
        Err(unavailable())
    }

    async fn cognito(&self, action: &str, input: Value) -> Result<Value> {
        let target = format!("AWSCognitoIdentityProviderService.{action}");
        let body = self
            .send(
                "cognito-idp",
                Method::POST,
                &self.cognito_url,
                &[
                    ("content-type", "application/x-amz-json-1.1"),
                    ("x-amz-target", &target),
                ],
                input.to_string().into_bytes(),
            )
            .await?;
        if body.is_empty() {
            return Ok(Value::Null);
        }
        serde_json::from_str(&body).map_err(|_| unavailable())
    }

    async fn username(&self, subject: &str) -> Result<Option<String>> {
        if subject.contains(['"', '\\']) {
            return Err(unavailable());
        }
        let found = self
            .cognito(
                "ListUsers",
                json!({"UserPoolId": self.pool, "Filter": format!("sub = \"{subject}\""), "Limit": 1}),
            )
            .await?;
        Ok(found["Users"][0]["Username"].as_str().map(str::to_owned))
    }

    pub async fn remove_sign_in(&self, subject: &str) -> Result<()> {
        if let Some(username) = self.username(subject).await? {
            self.cognito(
                "AdminDeleteUser",
                json!({"UserPoolId": self.pool, "Username": username}),
            )
            .await?;
        }
        Ok(())
    }
}

// Cognito names federated users "<provider>_<provider's id>".
fn apple_subject(username: &str) -> Option<&str> {
    let (provider, subject) = username.split_once('_')?;
    provider
        .eq_ignore_ascii_case("SignInWithApple")
        .then_some(subject)
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Erase {
    apple_authorization_code: Option<String>,
    // Older app builds promise immediate deletion, so the wait is opt-in.
    #[serde(default)]
    after_grace_period: bool,
}

pub(crate) async fn erase_records(pool: &sqlx::PgPool, subject: &str) -> Result<()> {
    let mut tx = pool.begin().await?;
    sqlx::query("SELECT set_config('roamie.actor',$1,true)")
        .bind(subject)
        .execute(&mut *tx)
        .await?;
    sqlx::query("SELECT erase_account($1)")
        .bind(subject)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(())
}

pub async fn erase(
    State(state): State<Arc<AppState>>,
    Extension(customer): Extension<Customer>,
    body: Option<Json<Erase>>,
) -> Result<impl axum::response::IntoResponse> {
    let db = state.database.as_ref().ok_or_else(unavailable)?;
    let cloud = Cloud::from_env()?;
    let request = body.map(|Json(erase)| erase);
    let later = request
        .as_ref()
        .is_some_and(|erase| erase.after_grace_period);
    let mut reply = json!({"deleted": !later});
    let username = cloud.username(&customer.sub).await?;
    if let Some(subject) = username.as_deref().and_then(apple_subject) {
        let code = request.and_then(|erase| erase.apple_authorization_code);
        let revoked = match (Apple::from_env(), code) {
            (Some(apple), Some(code)) => apple.revoke(&code, subject).await.is_ok(),
            _ => false,
        };
        if !revoked {
            tracing::warn!("account deleted without revoking Apple sign-in");
        }
        reply["appleRevoked"] = revoked.into();
    }
    if later {
        reply["eraseAfter"] = scheduled_erasure::schedule(&db.pool, &customer.sub)
            .await?
            .into();
    } else {
        cloud.remove_postcards(&customer.sub).await?;
        erase_records(&db.pool, &customer.sub).await?;
        cloud.remove_sign_in(&customer.sub).await?;
        scheduled_erasure::forget(&db.pool, &customer.sub).await?;
    }
    Ok(([(header::CACHE_CONTROL, "no-store")], Json(reply)))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Mutex;

    async fn fake(owner: &'static str) -> (String, Arc<Mutex<Vec<String>>>) {
        let calls = Arc::new(Mutex::new(Vec::new()));
        let seen = calls.clone();
        let app = axum::Router::new().fallback(move |request: axum::extract::Request| {
            let seen = seen.clone();
            async move {
                let target = request
                    .headers()
                    .get("x-amz-target")
                    .map(|v| v.to_str().unwrap().rsplit('.').next().unwrap().to_owned());
                let call = target
                    .unwrap_or_else(|| format!("{} {}", request.method(), request.uri().path()));
                let mut seen = seen.lock().unwrap();
                let deleted = seen.iter().any(|c: &String| c.starts_with("DELETE"));
                seen.push(call.clone());
                match call.as_str() {
                    "GET /" if !deleted => {
                        format!("<Key>postcards/{:x}/a.jpg</Key>", Sha256::digest(owner))
                    }
                    "ListUsers" => r#"{"Users":[{"Username":"google_1"}]}"#.into(),
                    // Cognito sends no body for actions without output.
                    "AdminDeleteUser" => String::new(),
                    _ => "{}".into(),
                }
            }
        });
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        (url, calls)
    }

    #[tokio::test]
    async fn removes_only_this_customers_files_and_sign_in() {
        let (url, calls) = fake("alice").await;
        Cloud::test(&url).remove_postcards("alice").await.unwrap();
        Cloud::test(&url).remove_sign_in("alice").await.unwrap();
        let file = format!("DELETE /postcards/{:x}/a.jpg", Sha256::digest("alice"));
        assert_eq!(
            *calls.lock().unwrap(),
            ["GET /", &file, "GET /", "ListUsers", "AdminDeleteUser"]
        );
    }

    #[test]
    fn only_apple_usernames_carry_an_apple_subject() {
        assert_eq!(apple_subject("SignInWithApple_000.abc"), Some("000.abc"));
        assert_eq!(apple_subject("signinwithapple_000.abc"), Some("000.abc"));
        assert_eq!(apple_subject("Google_123"), None);
    }

    #[tokio::test]
    async fn refuses_files_outside_the_customers_folder() {
        let (url, calls) = fake("bob").await;
        assert!(Cloud::test(&url).remove_postcards("alice").await.is_err());
        assert_eq!(*calls.lock().unwrap(), ["GET /"]);
    }
}
