use crate::auth::{AuthError, Config, Verifier};
use aws_lc_rs::{
    encoding::AsDer,
    rsa::{KeyPair, KeySize, PublicKeyComponents},
    signature::KeyPair as _,
};
use axum::{routing::get, Json, Router};
use base64::{
    engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD},
    Engine,
};
use jsonwebtoken::{encode, Algorithm, EncodingKey, Header};
use serde_json::{json, Value};
use std::{
    sync::{
        atomic::{AtomicUsize, Ordering},
        Arc, OnceLock,
    },
    time::{SystemTime, UNIX_EPOCH},
};

fn key() -> &'static KeyPair {
    static KEY: OnceLock<KeyPair> = OnceLock::new();
    KEY.get_or_init(|| KeyPair::generate(KeySize::Rsa2048).expect("test RSA key"))
}

pub fn token(overrides: Value) -> String {
    let mut claims = json!({"sub":"customer-a","iss":"https://identity.example","aud":["roamie-project"],"client_id":"roamie-ios","exp":SystemTime::now().duration_since(UNIX_EPOCH).expect("clock").as_secs()+600});
    for (name, value) in overrides.as_object().expect("overrides") {
        if value.is_null() {
            claims.as_object_mut().expect("claims").remove(name);
        } else {
            claims[name] = value.clone();
        }
    }
    let der = key().as_der().expect("test DER");
    let mut header = Header::new(Algorithm::RS256);
    header.kid = Some("test-key".into());
    let pem = format!(
        "-----BEGIN PRIVATE KEY-----\n{}\n-----END PRIVATE KEY-----",
        STANDARD.encode(der.as_ref())
    );
    let encoding = EncodingKey::from_rsa_pem(pem.as_bytes()).expect("test encoding key");
    encode(&header, &claims, &encoding).expect("test JWT")
}

pub fn profile() -> Value {
    json!({"sub":"customer-a","email":"traveller@example.com","email_verified":true,"name":"Traveller","urn:zitadel:iam:user:resourceowner:id":"tesserix-org"})
}

pub fn verifier(profile: Value) -> (Verifier, Arc<AtomicUsize>) {
    verifier_with_statuses(
        profile,
        axum::http::StatusCode::OK,
        axum::http::StatusCode::OK,
    )
}

fn verifier_with_statuses(
    profile: Value,
    keys_status: axum::http::StatusCode,
    userinfo_status: axum::http::StatusCode,
) -> (Verifier, Arc<AtomicUsize>) {
    verifier_for_provider(profile, keys_status, userinfo_status, false)
}

pub(crate) fn verifier_for_provider(
    profile: Value,
    keys_status: axum::http::StatusCode,
    userinfo_status: axum::http::StatusCode,
    cognito: bool,
) -> (Verifier, Arc<AtomicUsize>) {
    let public = PublicKeyComponents::from(key().public_key());
    let keys = json!({"keys":[{"kty":"RSA","use":"sig","alg":"RS256","kid":"test-key","n":URL_SAFE_NO_PAD.encode(public.n),"e":URL_SAFE_NO_PAD.encode(public.e)}]});
    let hits = Arc::new(AtomicUsize::new(0));
    let count = hits.clone();
    let app = Router::new()
        .route("/token", axum::routing::post(|axum::Form(form): axum::Form<std::collections::HashMap<String,String>>| async move {
            if form.len()!=5 || form.get("code").map(String::as_str)!=Some("synthetic-code") || form.get("grant_type").map(String::as_str)!=Some("authorization_code") || form.get("client_id").map(String::as_str)!=Some("roamie-docs") || form.get("redirect_uri").map(String::as_str)!=Some("https://dev-roamie-api.tesserix.app/docs/login/callback") || !form.get("code_verifier").is_some_and(|value| (43..=128).contains(&value.len())) {
                return (axum::http::StatusCode::BAD_REQUEST,Json(json!({"error":"invalid_grant"})));
            }
            (axum::http::StatusCode::OK,Json(json!({"access_token":token(json!({"aud":null,"token_use":"access","client_id":"roamie-docs"})),"token_type":"Bearer"})))
        }))
        .route(
            "/keys",
            get(move || {
                let body = keys.clone();
                count.fetch_add(1, Ordering::SeqCst);
                async move { (keys_status, Json(body)) }
            }),
        )
        .route(
            "/userinfo",
            get(move || {
                let body = profile.clone();
                async move { (userinfo_status, Json(body)) }
            }),
        );
    let listener = std::net::TcpListener::bind("127.0.0.1:0").expect("bind");
    listener.set_nonblocking(true).expect("nonblocking");
    let addr = listener.local_addr().expect("address");
    let listener = tokio::net::TcpListener::from_std(listener).expect("listener");
    tokio::spawn(async move {
        axum::serve(listener, app)
            .await
            .expect("test identity server")
    });
    (
        Verifier::new(Config {
            docs: cognito.then(|| crate::auth::DocsPolicy {
                client_id: "roamie-docs".into(),
                allowed_emails: ["owner@example.com".into(), "colleague@example.com".into()].into(),
                cookie_key: [7; 32],
            }),
            cognito,
            public: cognito.then(|| crate::auth::PublicConfig {
                provider: "cognito".into(),
                authorization_endpoint: format!("http://{addr}/authorize"),
                token_endpoint: format!("http://{addr}/token"),
                issuer: "https://identity.example".into(),
                organization_id: String::new(),
                project_id: String::new(),
                client_ids: json!({"ios":"roamie-ios","android":"roamie-android"}),
                providers: json!({"google":"Google"}),
                browser_client_id: Some("roamie-docs".into()),
            }),
            issuer: "https://identity.example".into(),
            audience: "roamie-project".into(),
            organization: "tesserix-org".into(),
            clients: [
                "roamie-ios".to_string(),
                "roamie-android".to_string(),
                "roamie-docs".to_string(),
            ]
            .into(),
            jwks_url: format!("http://{addr}/keys"),
            userinfo_url: format!("http://{addr}/userinfo"),
        })
        .expect("verifier"),
        hits,
    )
}

#[tokio::test]
async fn cognito_swagger_clients_require_allowlisted_email_while_mobile_remains_open() {
    for (email, permitted) in [
        ("owner@example.com", true),
        ("colleague@example.com", true),
        ("traveller@example.com", false),
    ] {
        let mut identity = profile();
        identity["email"] = json!(email);
        let (verifier, _) = verifier_for_provider(
            identity,
            axum::http::StatusCode::OK,
            axum::http::StatusCode::OK,
            true,
        );
        for client in ["roamie-ios", "roamie-android", "roamie-docs"] {
            let result = verifier
                .verify(&token(
                    json!({"aud":null,"token_use":"access","client_id":client}),
                ))
                .await;
            if client == "roamie-docs" && !permitted {
                assert!(
                    matches!(result, Err(AuthError::DocsForbidden)),
                    "a nonallowlisted Swagger account was accepted"
                );
            } else {
                assert!(
                    result.is_ok(),
                    "a permitted Swagger/mobile account was refused"
                );
            }
        }
    }
}

#[tokio::test]
async fn cognito_documentation_is_private_without_affecting_mobile_discovery() {
    use axum::{
        body::Body,
        http::{Request, StatusCode},
    };
    use tower::ServiceExt;
    let mut state = crate::tests::state("http://unused", "http://unused", None);
    let (verifier, _) = verifier_for_provider(profile(), StatusCode::OK, StatusCode::OK, true);
    let owner = Arc::get_mut(&mut state).unwrap();
    owner.auth = Some(verifier);
    owner.development_auth_disabled = false;
    for path in [
        "/",
        "/docs",
        "/docs/",
        "/openapi.json",
        "/docs/swagger-ui-bundle.js",
        "/docs/swagger-ui.css",
        "/docs/oauth2-redirect.html",
        "/docs/oauth2-redirect.js",
    ] {
        let response = crate::router(state.clone())
            .oneshot(Request::builder().uri(path).body(Body::empty()).unwrap())
            .await
            .unwrap();
        let expected = if ["/", "/docs", "/docs/"].contains(&path) {
            StatusCode::SEE_OTHER
        } else {
            StatusCode::UNAUTHORIZED
        };
        assert_eq!(
            response.status(),
            expected,
            "private documentation path {path} leaked"
        );
        assert_eq!(response.headers()["cache-control"], "no-store");
    }
    for path in ["/healthz", "/v1/auth/config"] {
        let response = crate::router(state.clone())
            .oneshot(Request::builder().uri(path).body(Body::empty()).unwrap())
            .await
            .unwrap();
        if path == "/healthz" {
            assert_eq!(response.status(), StatusCode::OK);
        } else {
            assert_ne!(response.status(), StatusCode::SEE_OTHER);
        }
    }
}

#[tokio::test]
async fn only_signed_unexpired_project_tokens_from_allowed_clients_are_accepted() {
    let (verifier, _) = verifier(profile());
    assert_eq!(
        verifier
            .verify(&token(json!({})))
            .await
            .expect("valid identity")
            .sub,
        "customer-a"
    );
    for invalid in [
        json!({"iss":"https://attacker.example"}),
        json!({"aud":["another-product"]}),
        json!({"client_id":"another-client"}),
        json!({"exp":1}),
        json!({"sub":""}),
        json!({"nbf":u64::MAX/2}),
    ] {
        assert!(
            matches!(
                verifier.verify(&token(invalid.clone())).await,
                Err(AuthError::Required)
            ),
            "accepted {invalid}"
        );
    }
    let mut tampered = token(json!({}));
    let index = tampered.rfind('.').expect("signature") + 1;
    tampered.replace_range(
        index..index + 1,
        if &tampered[index..index + 1] == "A" {
            "B"
        } else {
            "A"
        },
    );
    assert!(matches!(
        verifier.verify(&tampered).await,
        Err(AuthError::Required)
    ));
    assert!(matches!(
        verifier.verify("not-a-token").await,
        Err(AuthError::Required)
    ));
}

#[tokio::test]
async fn unverified_email_other_org_and_mismatched_userinfo_subject_are_denied() {
    for (field, value) in [
        ("email_verified", json!(false)),
        (
            "urn:zitadel:iam:user:resourceowner:id",
            json!("another-org"),
        ),
        ("sub", json!("customer-b")),
        ("email", json!("")),
    ] {
        let mut data = profile();
        data[field] = value;
        let (verifier, _) = verifier(data);
        assert!(
            matches!(
                verifier.verify(&token(json!({}))).await,
                Err(AuthError::Forbidden)
            ),
            "accepted {field}"
        );
    }
}

#[tokio::test]
async fn jwks_are_cached_across_authenticated_requests() {
    let (verifier, hits) = verifier(profile());
    let token = token(json!({}));
    for _ in 0..3 {
        assert!(verifier.verify(&token).await.is_ok());
    }
    assert_eq!(hits.load(Ordering::SeqCst), 1);
}

#[tokio::test]
async fn conflicting_authorization_headers_are_rejected_before_identity_lookup() {
    use axum::{
        body::Body,
        http::{Request, StatusCode},
    };
    use tower::ServiceExt;

    let mut state = crate::tests::state("http://unused", "http://unused", None);
    let (verifier, hits) = verifier(profile());
    let owner = Arc::get_mut(&mut state).expect("unique state");
    owner.development_auth_disabled = false;
    owner.auth = Some(verifier);
    let valid = format!("Bearer {}", token(json!({})));
    for credentials in [
        [valid.as_str(), "Bearer invalid"],
        ["Bearer invalid", valid.as_str()],
    ] {
        let response = crate::router(state.clone())
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/v1/memories/capabilities")
                    .header("authorization", credentials[0])
                    .header("authorization", credentials[1])
                    .body(Body::empty())
                    .expect("request"),
            )
            .await
            .expect("response");
        assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
    }
    assert_eq!(hits.load(Ordering::SeqCst), 0);
}

pub(crate) const CUSTOMER_ROUTES: &[(&str, &str)] = &[
    ("GET", "/v1/groups"),
    ("POST", "/v1/groups"),
    ("GET", "/v1/groups/00000000-0000-0000-0000-000000000001"),
    (
        "POST",
        "/v1/groups/00000000-0000-0000-0000-000000000001/commands",
    ),
    (
        "POST",
        "/v1/groups/00000000-0000-0000-0000-000000000001/join",
    ),
    ("GET", "/v1/trips/another-users-trip/profile"),
    ("PUT", "/v1/trips/another-users-trip/profile"),
    ("POST", "/v1/talk/turn"),
    ("POST", "/v1/talk/speech"),
    ("POST", "/v1/translate/text"),
    ("POST", "/v1/destinations/search"),
    ("GET", "/v1/nearby?lat=1&lng=2&kind=food&diet=none"),
    ("GET", "/v1/fx?base=AUD"),
    ("GET", "/v1/auth/me"),
    ("GET", "/v1/auth/audit"),
    ("GET", "/v1/auth/deletion-request"),
    ("POST", "/v1/auth/deletion-request"),
    ("GET", "/v1/reference/trip-styles"),
    ("POST", "/v1/trips/plan"),
    ("POST", "/v1/memories/capabilities"),
    ("POST", "/v1/trip-manager"),
    ("POST", "/v1/signs/translate"),
    ("POST", "/v1/receipts/extract"),
    ("POST", "/v1/statements/extract"),
    ("POST", "/v1/memories/render"),
];

async fn customer_request(
    state: Arc<crate::AppState>,
    method: &str,
    path: &str,
    authorization: Option<&str>,
) -> axum::response::Response {
    use axum::{body::Body, http::Request};
    use tower::ServiceExt;

    let mut request = Request::builder().method(method).uri(path);
    if let Some(authorization) = authorization {
        request = request.header("authorization", authorization);
    }
    crate::router(state)
        .oneshot(request.body(Body::empty()).expect("request"))
        .await
        .expect("response")
}

#[tokio::test]
async fn every_customer_route_rejects_missing_invalid_and_workload_credentials() {
    use axum::http::StatusCode;

    let mut state = crate::tests::state("http://unused", "http://unused", None);
    let owner = Arc::get_mut(&mut state).expect("unique state");
    owner.development_auth_disabled = false;
    owner.auth = Some(verifier(profile()).0);
    owner.travel_mcp_key = Some("k".repeat(32));
    let mut credentials = vec![
        None,
        Some("Bearer ".into()),
        Some("Bearer not-a-token".into()),
        Some("Basic credentials".into()),
        Some(format!("Bearer {}", "k".repeat(32))),
        Some(format!("Bearer {}", "x".repeat(16 * 1024 + 1))),
    ];
    for claims in [
        json!({"iss":"https://attacker.example"}),
        json!({"aud":["another-product"]}),
        json!({"client_id":"another-client"}),
        json!({"exp":1}),
        json!({"exp":null}),
        json!({"sub":""}),
        json!({"nbf":u64::MAX/2}),
    ] {
        credentials.push(Some(format!("Bearer {}", token(claims))));
    }
    for &(method, path) in CUSTOMER_ROUTES {
        for (case, authorization) in credentials.iter().enumerate() {
            let response =
                customer_request(state.clone(), method, path, authorization.as_deref()).await;
            assert_eq!(
                response.status(),
                StatusCode::UNAUTHORIZED,
                "{method} {path}, case {case}"
            );
            assert_eq!(response.headers()["www-authenticate"], "Bearer");
            assert_eq!(response.headers()["cache-control"], "no-store");
        }
    }
}

#[tokio::test]
async fn every_customer_route_denies_unverified_and_foreign_accounts() {
    use axum::http::StatusCode;

    let authorization = format!("Bearer {}", token(json!({})));
    for (field, value) in [
        ("email_verified", json!(false)),
        (
            "urn:zitadel:iam:user:resourceowner:id",
            json!("another-org"),
        ),
        ("sub", json!("another-user")),
    ] {
        let mut profile = profile();
        profile[field] = value;
        let mut state = crate::tests::state("http://unused", "http://unused", None);
        let owner = Arc::get_mut(&mut state).expect("unique state");
        owner.development_auth_disabled = false;
        owner.auth = Some(verifier(profile).0);
        for &(method, path) in CUSTOMER_ROUTES {
            let response =
                customer_request(state.clone(), method, path, Some(&authorization)).await;
            assert_eq!(
                response.status(),
                StatusCode::FORBIDDEN,
                "{method} {path}, {field}"
            );
            assert_eq!(response.headers()["cache-control"], "no-store");
        }
    }
}

#[tokio::test]
async fn verified_ios_and_android_customers_can_access_customer_routes() {
    use axum::http::StatusCode;

    let mut state = crate::tests::state("http://unused", "http://unused", None);
    let owner = Arc::get_mut(&mut state).expect("unique state");
    owner.development_auth_disabled = false;
    owner.auth = Some(verifier(profile()).0);
    for client in ["roamie-ios", "roamie-android"] {
        let authorization = format!("Bearer {}", token(json!({"client_id":client})));
        let response = customer_request(
            state.clone(),
            "POST",
            "/v1/memories/capabilities",
            Some(&authorization),
        )
        .await;
        assert_eq!(response.status(), StatusCode::OK, "{client}");
        assert_eq!(response.headers()["cache-control"], "no-store");
        let body = axum::body::to_bytes(response.into_body(), 1024)
            .await
            .expect("body");
        assert_eq!(
            serde_json::from_slice::<Value>(&body).expect("JSON")["editorVersion"],
            1
        );
    }
}

#[tokio::test]
async fn revoked_tokens_and_identity_provider_failures_never_allow_access() {
    use axum::http::StatusCode;

    let authorization = format!("Bearer {}", token(json!({})));
    for (keys_status, userinfo_status, expected) in [
        (
            StatusCode::OK,
            StatusCode::UNAUTHORIZED,
            StatusCode::UNAUTHORIZED,
        ),
        (
            StatusCode::OK,
            StatusCode::SERVICE_UNAVAILABLE,
            StatusCode::SERVICE_UNAVAILABLE,
        ),
        (
            StatusCode::SERVICE_UNAVAILABLE,
            StatusCode::OK,
            StatusCode::SERVICE_UNAVAILABLE,
        ),
    ] {
        let mut state = crate::tests::state("http://unused", "http://unused", None);
        let owner = Arc::get_mut(&mut state).expect("unique state");
        owner.development_auth_disabled = false;
        owner.auth = Some(verifier_with_statuses(profile(), keys_status, userinfo_status).0);
        let response = customer_request(
            state,
            "POST",
            "/v1/memories/capabilities",
            Some(&authorization),
        )
        .await;
        assert_eq!(response.status(), expected);
        assert_eq!(response.headers()["cache-control"], "no-store");
    }
}

#[tokio::test]
async fn missing_verifier_fails_closed_on_every_customer_route() {
    use axum::http::StatusCode;

    let mut state = crate::tests::state("http://unused", "http://unused", None);
    Arc::get_mut(&mut state)
        .expect("unique state")
        .development_auth_disabled = false;
    let authorization = format!("Bearer {}", token(json!({})));
    for &(method, path) in CUSTOMER_ROUTES {
        let response = customer_request(state.clone(), method, path, Some(&authorization)).await;
        assert_eq!(
            response.status(),
            StatusCode::SERVICE_UNAVAILABLE,
            "{method} {path}"
        );
    }
}

#[tokio::test]
async fn cognito_requires_a_signed_access_token_for_an_allowed_client_and_verified_user() {
    let mut identity = profile();
    identity
        .as_object_mut()
        .unwrap()
        .remove("urn:zitadel:iam:user:resourceowner:id");
    identity["email_verified"] = json!("true");
    let (verifier, _) = verifier_for_provider(
        identity,
        axum::http::StatusCode::OK,
        axum::http::StatusCode::OK,
        true,
    );
    let access = json!({"aud":null,"token_use":"access"});
    assert!(verifier.verify(&token(access.clone())).await.is_ok());
    for invalid in [
        json!({"token_use":"id"}),
        json!({"token_use":null}),
        json!({"client_id":"another-product"}),
        json!({"iss":"https://another-pool.example"}),
    ] {
        let mut claims = access.clone();
        for (key, value) in invalid.as_object().unwrap() {
            claims[key] = value.clone();
        }
        assert!(matches!(
            verifier.verify(&token(claims)).await,
            Err(AuthError::Required)
        ));
    }
    for verified in [json!(false), json!("false")] {
        let mut identity = profile();
        identity["email_verified"] = verified;
        let (unverified, _) = verifier_for_provider(
            identity,
            axum::http::StatusCode::OK,
            axum::http::StatusCode::OK,
            true,
        );
        assert!(matches!(
            unverified.verify(&token(access.clone())).await,
            Err(AuthError::Forbidden)
        ));
    }
}

fn federated_customer(sub: &str, identities: Option<Value>) -> crate::auth::Customer {
    crate::auth::Customer {
        sub: sub.into(),
        email: format!("{sub}@example.invalid"),
        name: "Synthetic traveller".into(),
        email_verified: true,
        organization: String::new(),
        identities,
        account_issuer: None,
    }
}

#[test]
fn federated_identities_accept_cognito_string_and_array_forms() {
    let raw = r#"[{"providerName":"Google","userId":"g-1"},{"providerName":"SignInWithApple","userId":"a-1"},{"providerName":"Facebook","userId":"f-1"},{"providerName":"Google","userId":""}]"#;
    let expected = vec![("google", "g-1".to_string()), ("apple", "a-1".to_string())];
    assert_eq!(
        federated_customer("c", Some(json!(raw))).federated(),
        expected
    );
    assert_eq!(
        federated_customer("c", Some(serde_json::from_str(raw).unwrap())).federated(),
        expected
    );
    assert!(federated_customer("c", None).federated().is_empty());
    assert!(federated_customer("c", Some(json!("not json")))
        .federated()
        .is_empty());
}

#[tokio::test]
#[ignore = "requires isolated Postgres and runtime role"]
async fn cognito_identity_links_to_the_legacy_account_by_provider_id_only() {
    use sqlx::postgres::PgConnectOptions;
    use std::str::FromStr;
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
    let run = uuid::Uuid::now_v7().to_string();
    let (legacy, google, issuer) = (
        format!("zitadel-{run}"),
        format!("google-{run}"),
        "https://cognito.example",
    );
    let mut tx = owner.pool.begin().await.expect("tx");
    sqlx::query("SELECT set_config('roamie.actor',$1,true)")
        .bind(&legacy)
        .execute(&mut *tx)
        .await
        .expect("actor");
    sqlx::query("INSERT INTO accounts(subject,issuer,email,display_name) VALUES($1,'https://zitadel.example',$2,'Legacy')")
        .bind(&legacy)
        .bind(format!("{legacy}@example.invalid"))
        .execute(&mut *tx)
        .await
        .expect("legacy account");
    sqlx::query("INSERT INTO legacy_provider_links(provider,provider_subject,subject) VALUES('google',$1,$2)")
        .bind(&google)
        .bind(&legacy)
        .execute(&mut *tx)
        .await
        .expect("legacy link");
    tx.commit().await.expect("commit");
    let identities = json!([{"providerName":"Google","userId":google}]);

    let first = crate::auth::link_legacy_account(
        &runtime.pool,
        issuer,
        federated_customer(&format!("cognito-{run}"), Some(identities.clone())),
    )
    .await
    .expect("link");
    assert_eq!(first.sub, legacy);
    assert_eq!(
        first.account_issuer.as_deref(),
        Some("https://zitadel.example")
    );

    // Later sign-ins resolve from the stored link even without federation data.
    let again = crate::auth::link_legacy_account(
        &runtime.pool,
        issuer,
        federated_customer(&format!("cognito-{run}"), None),
    )
    .await
    .expect("relink");
    assert_eq!(again.sub, legacy);

    // An unknown provider ID stays a new account; the same email does not link.
    let stranger = crate::auth::link_legacy_account(
        &runtime.pool,
        issuer,
        federated_customer(
            &format!("other-{run}"),
            Some(json!([{"providerName":"Google","userId":format!("x-{run}")}])),
        ),
    )
    .await
    .expect("stranger");
    assert_eq!(stranger.sub, format!("other-{run}"));
    assert!(stranger.account_issuer.is_none());
}
