use std::{collections::HashSet, sync::Arc, time::Duration};

use axum::{
    extract::{Request, State},
    http::{header, StatusCode},
    middleware::Next,
    response::{IntoResponse, Response},
    Json,
};
use jsonwebtoken::{decode, decode_header, jwk::JwkSet, Algorithm, DecodingKey, Validation};
use serde::{de::DeserializeOwned, Deserialize, Serialize};
use tokio::{sync::Mutex, time::Instant};

use crate::AppState;

pub fn development_mode(flag: &str, development_build: bool) -> anyhow::Result<bool> {
    match flag {
        "true" => Ok(false),
        "false" if development_build => Ok(true),
        "false" => anyhow::bail!("AUTH_ENABLED=false is only allowed in debug builds"),
        _ => anyhow::bail!("AUTH_ENABLED must be true or false"),
    }
}

const MAX_RESPONSE: usize = 32 * 1024;

pub struct Config {
    pub docs: Option<DocsPolicy>,
    pub cognito: bool,
    pub public: Option<PublicConfig>,
    pub issuer: String,
    pub audience: String,
    pub organization: String,
    pub clients: HashSet<String>,
    pub jwks_url: String,
    pub userinfo_url: String,
}

pub struct DocsPolicy {
    pub client_id: String,
    pub allowed_emails: HashSet<String>,
    pub cookie_key: [u8; 32],
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PublicConfig {
    pub provider: String,
    pub authorization_endpoint: String,
    pub token_endpoint: String,
    pub issuer: String,
    pub organization_id: String,
    pub project_id: String,
    pub client_ids: serde_json::Value,
    pub providers: serde_json::Value,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub browser_client_id: Option<String>,
}

impl Config {
    pub fn from_env() -> anyhow::Result<Self> {
        Self::from_lookup(|key| std::env::var(key).ok())
    }

    fn from_lookup(input: impl Fn(&str) -> Option<String>) -> anyhow::Result<Self> {
        let required = |key| {
            input(key)
                .filter(|v| !v.trim().is_empty())
                .ok_or_else(|| anyhow::anyhow!("{key} is required"))
        };
        let provider = input("AUTH_PROVIDER").unwrap_or_else(|| "zitadel".into());
        if provider == "cognito" {
            return Self::cognito(&input);
        }
        anyhow::ensure!(provider == "zitadel", "unsupported identity provider");
        let issuer = required("ZITADEL_ISSUER")?;
        let url = reqwest::Url::parse(&issuer)?;
        anyhow::ensure!(
            url.scheme() == "https"
                && url.host_str().is_some()
                && url.query().is_none()
                && url.fragment().is_none(),
            "ZITADEL_ISSUER must be an HTTPS origin"
        );
        anyhow::ensure!(
            issuer.trim_end_matches('/') == issuer && url.path() == "/",
            "ZITADEL_ISSUER must not contain a path or trailing slash"
        );
        let ios = required("ZITADEL_IOS_CLIENT_ID")?;
        let android = required("ZITADEL_ANDROID_CLIENT_ID")?;
        let organization = required("ZITADEL_ORG_ID")?;
        let audience = required("ZITADEL_PROJECT_ID")?;
        let browser = input("ZITADEL_DOCS_CLIENT_ID");
        if let Some(id) = &browser {
            anyhow::ensure!(
                input("ROAMIE_STAGE").as_deref() == Some("development")
                    && !id.is_empty()
                    && id.bytes().all(|c| c.is_ascii_digit()),
                "ZITADEL_DOCS_CLIENT_ID requires explicit development and a numeric client ID"
            );
        }
        let mut providers = serde_json::Map::new();
        for (name, key) in [
            ("google", "ZITADEL_GOOGLE_IDP_ID"),
            ("facebook", "ZITADEL_FACEBOOK_IDP_ID"),
            ("apple", "ZITADEL_APPLE_IDP_ID"),
        ] {
            if let Some(id) = input(key).filter(|id| !id.trim().is_empty()) {
                providers.insert(name.into(), id.into());
            }
        }
        anyhow::ensure!(
            !providers.is_empty(),
            "at least one social provider is required"
        );
        let public = PublicConfig {
            provider: "zitadel".into(),
            authorization_endpoint: format!("{issuer}/oauth/v2/authorize"),
            token_endpoint: format!("{issuer}/oauth/v2/token"),
            issuer: issuer.clone(),
            organization_id: organization.clone(),
            project_id: audience.clone(),
            client_ids: serde_json::json!({"ios":ios,"android":android}),
            providers: providers.into(),
            browser_client_id: browser.clone(),
        };
        let mut clients: HashSet<String> = [ios, android].into();
        clients.extend(browser);
        Ok(Self {
            docs: None,
            cognito: false,
            jwks_url: format!("{issuer}/oauth/v2/keys"),
            userinfo_url: format!("{issuer}/oidc/v1/userinfo"),
            issuer,
            clients,
            audience,
            organization,
            public: Some(public),
        })
    }
}

const DEVELOPMENT_POOL: &str = "ap-south-1_ziaXoE5Ax";
const DEVELOPMENT_HOSTED: &str =
    "https://roamie-development-737498657979.auth.ap-south-1.amazoncognito.com";

impl Config {
    fn cognito(input: &impl Fn(&str) -> Option<String>) -> anyhow::Result<Self> {
        let required = |key| {
            input(key)
                .filter(|v| !v.trim().is_empty())
                .ok_or_else(|| anyhow::anyhow!("{key} is required"))
        };
        let flag = |key: &str, default: Option<bool>| -> anyhow::Result<bool> {
            match (input(key).as_deref(), default) {
                (Some("true"), _) => Ok(true),
                (Some("false"), _) => Ok(false),
                (None, Some(value)) => Ok(value),
                _ => anyhow::bail!("{key} must be true or false"),
            }
        };
        let production = match required("ROAMIE_STAGE")?.as_str() {
            "development" => false,
            "production" => true,
            _ => anyhow::bail!("Cognito requires ROAMIE_STAGE development or production"),
        };
        let pool = required("COGNITO_USER_POOL_ID")?;
        let hosted = required("COGNITO_HOSTED_ORIGIN")?;
        let (region, pool_suffix) = pool
            .split_once('_')
            .ok_or_else(|| anyhow::anyhow!("invalid Cognito user pool ID"))?;
        anyhow::ensure!(
            (9..=25).contains(&region.len())
                && region.split('-').count() >= 3
                && region
                    .bytes()
                    .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == b'-')
                && (1..=55).contains(&pool_suffix.len())
                && pool_suffix.bytes().all(|c| c.is_ascii_alphanumeric()),
            "invalid Cognito user pool ID"
        );
        if production {
            anyhow::ensure!(
                pool != DEVELOPMENT_POOL && hosted != DEVELOPMENT_HOSTED,
                "production must not use Roamie's development Cognito pool"
            );
            let url = reqwest::Url::parse(&hosted)?;
            anyhow::ensure!(
                url.scheme() == "https"
                    && url.host_str().is_some()
                    && url.port().is_none()
                    && url.username().is_empty()
                    && url.password().is_none()
                    && url.path() == "/"
                    && url.query().is_none()
                    && url.fragment().is_none()
                    && !hosted.ends_with('/'),
                "COGNITO_HOSTED_ORIGIN must be an HTTPS origin"
            );
        } else {
            anyhow::ensure!(
                pool == DEVELOPMENT_POOL && hosted == DEVELOPMENT_HOSTED,
                "Cognito must use Roamie's dedicated development pool and domain"
            );
        }
        let google = flag("COGNITO_GOOGLE_ENABLED", None)?;
        let apple = flag("COGNITO_APPLE_ENABLED", Some(false))?;
        anyhow::ensure!(
            google,
            "Google federation must be configured before cutover"
        );
        // Existing production accounts signed up with Google or Apple; both must reach their links.
        anyhow::ensure!(
            !production || apple,
            "Sign in with Apple must be configured before production cutover"
        );
        let ios = required("COGNITO_IOS_CLIENT_ID")?;
        let android = required("COGNITO_ANDROID_CLIENT_ID")?;
        let browser = if production {
            input("COGNITO_DOCS_CLIENT_ID").filter(|id| !id.trim().is_empty())
        } else {
            Some(required("COGNITO_DOCS_CLIENT_ID")?)
        };
        let docs = match &browser {
            Some(browser) => Some(Self::docs_policy(input, browser)?),
            None => None,
        };
        let mut ids = vec![&ios, &android];
        ids.extend(browser.as_ref());
        for id in &ids {
            anyhow::ensure!(
                (8..=128).contains(&id.len()) && id.bytes().all(|c| c.is_ascii_alphanumeric()),
                "invalid Cognito public client ID"
            );
        }
        anyhow::ensure!(
            ids.iter().collect::<HashSet<_>>().len() == ids.len(),
            "Cognito requires separate public clients"
        );
        let issuer = format!("https://cognito-idp.{region}.amazonaws.com/{pool}");
        let mut providers = serde_json::Map::new();
        providers.insert("google".into(), "Google".into());
        if apple {
            providers.insert("apple".into(), "SignInWithApple".into());
        }
        let public = PublicConfig {
            provider: "cognito".into(),
            issuer: issuer.clone(),
            organization_id: String::new(),
            project_id: String::new(),
            authorization_endpoint: format!("{hosted}/oauth2/authorize"),
            token_endpoint: format!("{hosted}/oauth2/token"),
            client_ids: serde_json::json!({"ios":ios,"android":android}),
            providers: providers.into(),
            browser_client_id: browser.clone(),
        };
        let mut clients: HashSet<String> = [ios, android].into();
        clients.extend(browser);
        Ok(Self {
            docs,
            cognito: true,
            jwks_url: format!("{issuer}/.well-known/jwks.json"),
            userinfo_url: format!("{hosted}/oauth2/userInfo"),
            issuer,
            audience: String::new(),
            organization: String::new(),
            clients,
            public: Some(public),
        })
    }

    fn docs_policy(
        input: &impl Fn(&str) -> Option<String>,
        browser: &str,
    ) -> anyhow::Result<DocsPolicy> {
        let required = |key| {
            input(key)
                .filter(|v| !v.trim().is_empty())
                .ok_or_else(|| anyhow::anyhow!("{key} is required"))
        };
        let allowed: Vec<String> = serde_json::from_str(&required("SWAGGER_ALLOWED_EMAILS")?)?;
        let allowed_emails: HashSet<String> = allowed
            .iter()
            .map(|email| email.to_ascii_lowercase())
            .collect();
        anyhow::ensure!(
            allowed.len() == 2
                && allowed_emails.len() == 2
                && allowed.iter().all(|email| email.is_ascii()
                    && email.len() <= 254
                    && email.contains('@')
                    && !email.chars().any(char::is_whitespace)),
            "Swagger requires exactly two valid approved email addresses"
        );
        use base64::Engine;
        let cookie_key: [u8; 32] = base64::engine::general_purpose::URL_SAFE_NO_PAD
            .decode(required("SWAGGER_SESSION_KEY")?)?
            .try_into()
            .map_err(|_| anyhow::anyhow!("Swagger requires a 32-byte session key"))?;
        Ok(DocsPolicy {
            client_id: browser.to_owned(),
            allowed_emails,
            cookie_key,
        })
    }
}

pub struct Verifier {
    config: Config,
    http: reqwest::Client,
    keys: Mutex<Option<(Instant, JwkSet)>>,
}

#[derive(Clone, Deserialize, Serialize)]
pub struct Customer {
    pub sub: String,
    pub email: String,
    #[serde(default)]
    pub name: String,
    #[serde(skip_serializing, default, deserialize_with = "verified_email")]
    pub email_verified: bool,
    #[serde(
        rename = "urn:zitadel:iam:user:resourceowner:id",
        skip_serializing,
        default
    )]
    pub organization: String,
    /// Cognito's system-managed federated identities; users cannot write it.
    #[serde(skip_serializing, default)]
    pub identities: Option<serde_json::Value>,
    /// Issuer of the stored account when it differs from the verifier (a linked legacy account).
    #[serde(skip)]
    pub account_issuer: Option<String>,
}

impl Customer {
    /// `(provider, provider account ID)` pairs for Google and Apple federation.
    pub(crate) fn federated(&self) -> Vec<(&'static str, String)> {
        let list = match &self.identities {
            Some(serde_json::Value::String(raw)) => serde_json::from_str(raw).unwrap_or_default(),
            Some(serde_json::Value::Array(items)) => items.clone(),
            _ => Vec::new(),
        };
        list.iter()
            .filter_map(|item| {
                let provider = match item.get("providerName")?.as_str()? {
                    "Google" => "google",
                    "SignInWithApple" => "apple",
                    _ => return None,
                };
                let id = item.get("userId")?.as_str()?;
                (!id.is_empty() && id.len() <= 255).then(|| (provider, id.to_owned()))
            })
            .collect()
    }
}

/// Maps a Cognito identity onto the existing account behind the same Google or Apple ID.
/// A Cognito identity that already owns an account is never moved.
pub(crate) async fn link_legacy_account(
    pool: &sqlx::PgPool,
    issuer: &str,
    mut customer: Customer,
) -> Result<Customer, AuthError> {
    let lookup = "SELECT l.subject, a.issuer FROM identity_links l JOIN accounts a USING(subject) WHERE l.issuer=$1 AND l.external_subject=$2";
    let unavailable = |_| AuthError::Unavailable;
    let mut linked: Option<(String, String)> = sqlx::query_as(lookup)
        .bind(issuer)
        .bind(&customer.sub)
        .fetch_optional(pool)
        .await
        .map_err(unavailable)?;
    if linked.is_none() {
        let owns_account: bool =
            sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM accounts WHERE subject=$1)")
                .bind(&customer.sub)
                .fetch_one(pool)
                .await
                .map_err(unavailable)?;
        if owns_account {
            return Ok(customer);
        }
        for (provider, id) in customer.federated() {
            let legacy: Option<String> = sqlx::query_scalar(
                "SELECT subject FROM legacy_provider_links WHERE provider=$1 AND provider_subject=$2",
            )
            .bind(provider)
            .bind(&id)
            .fetch_optional(pool)
            .await
            .map_err(unavailable)?;
            if let Some(subject) = legacy {
                sqlx::query("INSERT INTO identity_links(issuer,external_subject,subject) VALUES($1,$2,$3) ON CONFLICT DO NOTHING")
                    .bind(issuer)
                    .bind(&customer.sub)
                    .bind(subject)
                    .execute(pool)
                    .await
                    .map_err(unavailable)?;
                linked = sqlx::query_as(lookup)
                    .bind(issuer)
                    .bind(&customer.sub)
                    .fetch_optional(pool)
                    .await
                    .map_err(unavailable)?;
                break;
            }
        }
    }
    if let Some((subject, account_issuer)) = linked {
        customer.sub = subject;
        customer.account_issuer = Some(account_issuer);
    }
    Ok(customer)
}

#[derive(Clone, Deserialize)]
struct Claims {
    sub: String,
    client_id: String,
    #[serde(default)]
    token_use: Option<String>,
}

fn verified_email<'de, D: serde::Deserializer<'de>>(deserializer: D) -> Result<bool, D::Error> {
    match serde_json::Value::deserialize(deserializer)? {
        serde_json::Value::Bool(value) => Ok(value),
        serde_json::Value::String(value) if value == "true" => Ok(true),
        serde_json::Value::String(value) if value == "false" => Ok(false),
        _ => Err(serde::de::Error::custom("invalid verified-email claim")),
    }
}

#[derive(Clone, Copy, Debug)]
pub enum AuthError {
    Required,
    Forbidden,
    Unavailable,
    DocsForbidden,
}

impl IntoResponse for AuthError {
    fn into_response(self) -> Response {
        let (status, code, message) = match self {
            Self::DocsForbidden => (
                StatusCode::FORBIDDEN,
                "documentation_access_denied",
                "This account cannot access the API documentation.",
            ),
            Self::Required => (
                StatusCode::UNAUTHORIZED,
                "authentication_required",
                "Sign in to continue.",
            ),
            Self::Forbidden => (
                StatusCode::FORBIDDEN,
                "account_not_verified",
                "Use a verified account to continue.",
            ),
            Self::Unavailable => (
                StatusCode::SERVICE_UNAVAILABLE,
                "authentication_unavailable",
                "Sign-in is temporarily unavailable. Try again shortly.",
            ),
        };
        let mut response = (
            status,
            Json(serde_json::json!({"error":code,"message":message})),
        )
            .into_response();
        if status == StatusCode::UNAUTHORIZED {
            response.headers_mut().insert(
                header::WWW_AUTHENTICATE,
                header::HeaderValue::from_static("Bearer"),
            );
        }
        response.headers_mut().insert(
            header::CACHE_CONTROL,
            header::HeaderValue::from_static("no-store"),
        );
        response
    }
}

impl Verifier {
    pub fn docs_policy(&self) -> Option<&DocsPolicy> {
        self.config.docs.as_ref()
    }
    pub fn public_configuration(&self) -> Option<PublicConfig> {
        self.config.public.clone()
    }
    pub fn issuer(&self) -> &str {
        &self.config.issuer
    }
    pub fn is_cognito(&self) -> bool {
        self.config.cognito
    }
    pub fn new(config: Config) -> anyhow::Result<Self> {
        anyhow::ensure!(
            config
                .docs
                .as_ref()
                .is_none_or(|policy| config.clients.contains(&policy.client_id)),
            "the Swagger policy must use a configured client"
        );
        Ok(Self {
            config,
            http: reqwest::Client::builder()
                .timeout(Duration::from_secs(5))
                .redirect(reqwest::redirect::Policy::none())
                .build()?,
            keys: Mutex::new(None),
        })
    }

    async fn key(&self, kid: &str) -> Result<DecodingKey, AuthError> {
        let mut cache = self.keys.lock().await;
        let refresh = match cache.as_ref() {
            None => true,
            Some((loaded, keys)) => {
                loaded.elapsed() >= Duration::from_secs(300)
                    || (keys.find(kid).is_none() && loaded.elapsed() >= Duration::from_secs(30))
            }
        };
        if refresh {
            let response = self
                .http
                .get(&self.config.jwks_url)
                .send()
                .await
                .map_err(|_| AuthError::Unavailable)?;
            if !response.status().is_success() {
                return Err(AuthError::Unavailable);
            }
            let keys: JwkSet = bounded_json(response).await?;
            if keys.keys.is_empty() || keys.keys.len() > 32 {
                return Err(AuthError::Unavailable);
            }
            *cache = Some((Instant::now(), keys));
        }
        let key = cache
            .as_ref()
            .and_then(|(_, keys)| keys.find(kid))
            .ok_or(AuthError::Required)?;
        DecodingKey::from_jwk(key).map_err(|_| AuthError::Required)
    }

    pub async fn verify(&self, token: &str) -> Result<Customer, AuthError> {
        self.verify_with_client(token)
            .await
            .map(|(customer, _)| customer)
    }

    pub async fn verify_docs(&self, token: &str) -> Result<Customer, AuthError> {
        let (customer, client) = self.verify_with_client(token).await?;
        let policy = self.docs_policy().ok_or(AuthError::Unavailable)?;
        if client != policy.client_id
            || !policy
                .allowed_emails
                .contains(&customer.email.to_ascii_lowercase())
        {
            return Err(AuthError::DocsForbidden);
        }
        Ok(customer)
    }

    async fn verify_with_client(&self, token: &str) -> Result<(Customer, String), AuthError> {
        if token.len() > 16 * 1024 {
            return Err(AuthError::Required);
        }
        let header = decode_header(token).map_err(|_| AuthError::Required)?;
        if header.alg != Algorithm::RS256 {
            return Err(AuthError::Required);
        }
        let kid = header
            .kid
            .filter(|k| !k.is_empty() && k.len() <= 200)
            .ok_or(AuthError::Required)?;
        let key = self.key(&kid).await?;
        let mut validation = Validation::new(Algorithm::RS256);
        validation.set_issuer(&[&self.config.issuer]);
        if self.config.cognito {
            validation.validate_aud = false;
            validation.set_required_spec_claims(&["exp", "iss", "sub"]);
        } else {
            validation.set_audience(&[&self.config.audience]);
            validation.set_required_spec_claims(&["exp", "iss", "aud", "sub"]);
        }
        validation.validate_nbf = true;
        validation.leeway = 15;
        let claims = decode::<Claims>(token, &key, &validation)
            .map_err(|_| AuthError::Required)?
            .claims;
        if claims.sub.is_empty()
            || claims.sub.len() > 200
            || !self.config.clients.contains(&claims.client_id)
            || (self.config.cognito && claims.token_use.as_deref() != Some("access"))
        {
            return Err(AuthError::Required);
        }
        let response = self
            .http
            .get(&self.config.userinfo_url)
            .bearer_auth(token)
            .send()
            .await
            .map_err(|_| AuthError::Unavailable)?;
        if response.status() == reqwest::StatusCode::UNAUTHORIZED {
            return Err(AuthError::Required);
        }
        if !response.status().is_success() {
            return Err(AuthError::Unavailable);
        }
        let customer: Customer = bounded_json(response).await?;
        if customer.sub != claims.sub
            || (!self.config.cognito && customer.organization != self.config.organization)
            || !customer.email_verified
            || customer.email.len() > 254
            || !customer.email.contains('@')
            || customer.email.chars().any(char::is_whitespace)
        {
            return Err(AuthError::Forbidden);
        }
        if self.config.docs.as_ref().is_some_and(|policy| {
            claims.client_id == policy.client_id
                && !policy
                    .allowed_emails
                    .contains(&customer.email.to_ascii_lowercase())
        }) {
            return Err(AuthError::DocsForbidden);
        }
        Ok((customer, claims.client_id))
    }
}

pub(crate) async fn bounded_json<T: DeserializeOwned>(
    mut response: reqwest::Response,
) -> Result<T, AuthError> {
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| AuthError::Unavailable)? {
        if bytes.len() + chunk.len() > MAX_RESPONSE {
            return Err(AuthError::Unavailable);
        }
        bytes.extend_from_slice(&chunk);
    }
    serde_json::from_slice(&bytes).map_err(|_| AuthError::Unavailable)
}

pub async fn require_customer(
    State(state): State<Arc<AppState>>,
    mut request: Request,
    next: Next,
) -> Result<Response, AuthError> {
    if cfg!(debug_assertions) && state.development_auth_disabled {
        request.extensions_mut().insert(Customer {
            sub: "local-development".into(),
            email: "developer@roamie.invalid".into(),
            name: "Local traveller".into(),
            email_verified: false,
            organization: "local-development".into(),
            identities: None,
            account_issuer: None,
        });
        return Ok(private_response(next.run(request).await));
    }
    let mut credentials = request.headers().get_all(header::AUTHORIZATION).iter();
    let token = credentials
        .next()
        .and_then(|h| h.to_str().ok())
        .and_then(|h| h.strip_prefix("Bearer "))
        .filter(|t| !t.is_empty())
        .ok_or(AuthError::Required)?;
    if credentials.next().is_some() {
        return Err(AuthError::Required);
    }
    let verifier = state.auth.as_ref().ok_or(AuthError::Unavailable)?;
    let mut customer = verifier.verify(token).await?;
    if verifier.is_cognito() {
        if let Some(db) = state.database.as_ref() {
            customer = link_legacy_account(&db.pool, verifier.issuer(), customer).await?;
        }
    }
    let token = token.to_owned();
    let capability = request
        .uri()
        .path()
        .trim_start_matches("/v1/")
        .trim_start_matches('/')
        .to_owned();
    request.extensions_mut().insert(customer);
    Ok(private_response(
        crate::gateway::scope(token, capability, next.run(request)).await,
    ))
}

fn private_response(mut response: Response) -> Response {
    response.headers_mut().insert(
        header::CACHE_CONTROL,
        axum::http::HeaderValue::from_static("no-store"),
    );
    response
}

pub async fn configuration(
    State(state): State<Arc<AppState>>,
) -> Result<impl IntoResponse, AuthError> {
    let config = state
        .auth
        .as_ref()
        .and_then(|v| v.config.public.clone())
        .ok_or(AuthError::Unavailable)?;
    Ok(([(header::CACHE_CONTROL, "no-store")], Json(config)))
}

#[cfg(test)]
mod config_tests {
    use super::*;
    #[test]
    fn browser_client_requires_explicit_development() {
        for stage in ["production", "dev", "", "development"] {
            let result = Config::from_lookup(|key| {
                Some(
                    match key {
                        "AUTH_PROVIDER" => return None,
                        "ZITADEL_ISSUER" => "https://auth.tesserix.app",
                        "ROAMIE_STAGE" => stage,
                        "ZITADEL_DOCS_CLIENT_ID" => "999",
                        _ => "123",
                    }
                    .into(),
                )
            });
            if stage == "development" {
                assert!(result.unwrap().clients.contains("999"));
            } else {
                assert!(result.is_err());
            }
        }
    }
    #[test]
    fn absent_facebook_does_not_disable_configured_social_providers() {
        let config = Config::from_lookup(|key| match key {
            "ZITADEL_ISSUER" => Some("https://auth.tesserix.app".into()),
            "AUTH_PROVIDER" => None,
            "ZITADEL_FACEBOOK_IDP_ID" => None,
            "ZITADEL_DOCS_CLIENT_ID" => None,
            _ => Some("123".into()),
        })
        .expect("valid provider configuration");
        let public = config.public.expect("public configuration");
        assert_eq!(public.providers["google"], "123");
        assert!(public.providers.get("facebook").is_none());
    }
}

#[cfg(test)]
mod development_tests {
    use super::development_mode;
    #[test]
    fn bypass_requires_explicit_false_and_a_debug_build() {
        assert!(!development_mode("true", true).expect("default"));
        assert!(development_mode("false", true).expect("development"));
        assert!(development_mode("false", false).is_err());
        assert!(development_mode("False", true).is_err());
        assert!(development_mode("", true).is_err());
    }
}

#[cfg(test)]
mod cognito_config_tests {
    use super::*;
    fn environment(key: &str) -> Option<String> {
        if key == "SWAGGER_SESSION_KEY" {
            use base64::Engine;
            return Some(base64::engine::general_purpose::URL_SAFE_NO_PAD.encode([7; 32]));
        }
        Some(
            match key {
                "AUTH_PROVIDER" => "cognito",
                "ROAMIE_STAGE" => "development",
                "COGNITO_USER_POOL_ID" => "ap-south-1_ziaXoE5Ax",
                "COGNITO_HOSTED_ORIGIN" => {
                    "https://roamie-development-737498657979.auth.ap-south-1.amazoncognito.com"
                }
                "COGNITO_IOS_CLIENT_ID" => "iosclient123",
                "COGNITO_ANDROID_CLIENT_ID" => "androidclient123",
                "COGNITO_DOCS_CLIENT_ID" => "browserclient123",
                "COGNITO_GOOGLE_ENABLED" => "true",
                "SWAGGER_ALLOWED_EMAILS" => r#"["owner@example.com","colleague@example.com"]"#,
                _ => return None,
            }
            .into(),
        )
    }
    #[test]
    fn cognito_uses_the_dedicated_dev_pool_and_hosted_endpoints() {
        let config = Config::from_lookup(environment).expect("Cognito config");
        assert_eq!(
            config.issuer,
            "https://cognito-idp.ap-south-1.amazonaws.com/ap-south-1_ziaXoE5Ax"
        );
        assert!(config.jwks_url.ends_with("/.well-known/jwks.json"));
        let public = config.public.unwrap();
        assert_eq!(public.token_endpoint,"https://roamie-development-737498657979.auth.ap-south-1.amazoncognito.com/oauth2/token");
        assert_eq!(public.providers["google"], "Google");
    }
    fn production(key: &str) -> Option<String> {
        match key {
            "ROAMIE_STAGE" => Some("production".into()),
            "COGNITO_USER_POOL_ID" => Some("ap-southeast-2_Prod12345".into()),
            "COGNITO_HOSTED_ORIGIN" => Some("https://login.roamie.example".into()),
            "COGNITO_APPLE_ENABLED" => Some("true".into()),
            "COGNITO_DOCS_CLIENT_ID" | "SWAGGER_ALLOWED_EMAILS" | "SWAGGER_SESSION_KEY" => None,
            _ => environment(key),
        }
    }
    #[test]
    fn production_uses_its_own_pool_with_google_and_apple() {
        let config = Config::from_lookup(production).expect("production Cognito config");
        assert_eq!(
            config.issuer,
            "https://cognito-idp.ap-southeast-2.amazonaws.com/ap-southeast-2_Prod12345"
        );
        assert!(config.docs.is_none());
        assert_eq!(config.clients.len(), 2);
        let public = config.public.unwrap();
        assert_eq!(public.providers["google"], "Google");
        assert_eq!(public.providers["apple"], "SignInWithApple");
        assert!(public.browser_client_id.is_none());
        assert_eq!(
            public.authorization_endpoint,
            "https://login.roamie.example/oauth2/authorize"
        );
        Verifier::new(Config::from_lookup(production).unwrap()).expect("docs are optional");
    }
    #[test]
    fn production_rejects_the_dev_pool_missing_apple_and_bad_origins() {
        for (key, value) in [
            ("COGNITO_USER_POOL_ID", "ap-south-1_ziaXoE5Ax"),
            ("COGNITO_USER_POOL_ID", "not-a-pool"),
            ("COGNITO_USER_POOL_ID", "ap-south-1_bad/id"),
            (
                "COGNITO_HOSTED_ORIGIN",
                "https://roamie-development-737498657979.auth.ap-south-1.amazoncognito.com",
            ),
            ("COGNITO_HOSTED_ORIGIN", "http://login.roamie.example"),
            ("COGNITO_HOSTED_ORIGIN", "https://login.roamie.example/path"),
            ("COGNITO_HOSTED_ORIGIN", "https://login.roamie.example/"),
            ("COGNITO_APPLE_ENABLED", "false"),
            ("COGNITO_APPLE_ENABLED", "yes"),
            ("COGNITO_ANDROID_CLIENT_ID", "iosclient123"),
            ("ROAMIE_STAGE", "staging"),
        ] {
            assert!(
                Config::from_lookup(|name| if name == key {
                    Some(value.into())
                } else {
                    production(name)
                })
                .is_err(),
                "{key}={value} must be rejected"
            );
        }
    }
    #[test]
    fn production_docs_still_require_the_swagger_policy() {
        let docs = |key: &str| match key {
            "COGNITO_DOCS_CLIENT_ID" => Some("browserclient123".into()),
            "SWAGGER_ALLOWED_EMAILS" | "SWAGGER_SESSION_KEY" => environment(key),
            _ => production(key),
        };
        assert!(Config::from_lookup(docs).unwrap().docs.is_some());
        assert!(Config::from_lookup(|key| match key {
            "SWAGGER_SESSION_KEY" => None,
            _ => docs(key),
        })
        .is_err());
    }
    #[test]
    fn development_can_enable_apple() {
        let config = Config::from_lookup(|key| match key {
            "COGNITO_APPLE_ENABLED" => Some("true".into()),
            _ => environment(key),
        })
        .unwrap();
        assert_eq!(config.public.unwrap().providers["apple"], "SignInWithApple");
    }
    #[test]
    fn cognito_rejects_foreign_pools_and_incomplete_google_setup() {
        for (key, value) in [
            ("ROAMIE_STAGE", "staging"),
            ("COGNITO_DOCS_CLIENT_ID", ""),
            ("COGNITO_USER_POOL_ID", "ap-south-1_other"),
            ("COGNITO_HOSTED_ORIGIN", "https://attacker.example"),
            ("COGNITO_GOOGLE_ENABLED", "false"),
        ] {
            assert!(Config::from_lookup(|name| if name == key {
                Some(value.into())
            } else {
                environment(name)
            })
            .is_err());
        }
    }
}
