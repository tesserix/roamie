use super::*;
use axum::{
    body::Body,
    http::{Request as HttpRequest, StatusCode},
};
use serde_json::json;
use tower::ServiceExt;

fn state(email: &str) -> Arc<AppState> {
    let mut state = crate::tests::state("http://unused", "http://unused", None);
    let mut profile = crate::auth_tests::profile();
    profile["email"] = json!(email);
    let (verifier, _) =
        crate::auth_tests::verifier_for_provider(profile, StatusCode::OK, StatusCode::OK, true);
    let owner = Arc::get_mut(&mut state).unwrap();
    owner.auth = Some(verifier);
    owner.development_auth_disabled = false;
    state
}

fn session_cookie(client: &str, expires: u64, key: &[u8; 32]) -> String {
    let token =
        crate::auth_tests::token(json!({"aud":null,"token_use":"access","client_id":client}));
    format!(
        "{SESSION_COOKIE}={}",
        seal(
            "session",
            &Session {
                access_token: token,
                expires
            },
            key
        )
        .unwrap()
    )
}

async fn request(state: Arc<AppState>, path: &str, cookie: Option<&str>) -> Response {
    let mut builder = HttpRequest::builder().uri(path);
    if let Some(cookie) = cookie {
        builder = builder.header(header::COOKIE, cookie);
    }
    crate::router(state)
        .oneshot(builder.body(Body::empty()).unwrap())
        .await
        .unwrap()
}

#[tokio::test]
async fn login_binds_state_and_s256_pkce_to_a_secure_short_lived_host_cookie() {
    let state = state("owner@example.com");
    let canonical = request(state.clone(), "/docs/login", None).await;
    assert_eq!(
        canonical.headers()[header::LOCATION],
        "https://dev-roamie-api.tesserix.app/docs/login/start"
    );
    assert!(!canonical.headers().contains_key(header::SET_COOKIE));
    let response = request(state, "/docs/login/start", None).await;
    assert_eq!(response.status(), StatusCode::SEE_OTHER);
    assert_eq!(response.headers()[header::CACHE_CONTROL], "no-store");
    let url = reqwest::Url::parse(response.headers()[header::LOCATION].to_str().unwrap()).unwrap();
    let fields: std::collections::HashMap<_, _> = url.query_pairs().collect();
    assert_eq!(fields["client_id"], "roamie-docs");
    assert_eq!(fields["redirect_uri"], CALLBACK);
    assert_eq!(fields["identity_provider"], "Google");
    assert_eq!(fields["code_challenge_method"], "S256");
    assert!(!fields.contains_key("code_verifier"));
    let cookie = response.headers()[header::SET_COOKIE].to_str().unwrap();
    for flag in [
        "Path=/",
        "HttpOnly",
        "Secure",
        "SameSite=Lax",
        "Max-Age=300",
    ] {
        assert!(cookie.contains(flag));
    }
    assert!(!cookie.contains("Domain="));
    let value = cookie.split(';').next().unwrap().split_once('=').unwrap().1;
    let pending: Pending = open("login", value, &[7; 32]).unwrap();
    assert_eq!(fields["state"], pending.state);
    assert_eq!(
        fields["code_challenge"],
        URL_SAFE_NO_PAD.encode(Sha256::digest(pending.verifier.as_bytes()))
    );
    assert!(pending.expires > now().unwrap());
    assert!(pending.expires <= now().unwrap() + 300);
    assert!(open::<Pending>("session", value, &[7; 32]).is_err());
}

#[tokio::test]
async fn only_approved_browser_sessions_can_view_docs_specification_and_assets() {
    for email in [
        "owner@example.com",
        "COLLEAGUE@example.com",
        "traveller@example.com",
    ] {
        let state = state(email);
        let permitted = email != "traveller@example.com";
        let cookie = session_cookie("roamie-docs", now().unwrap() + 900, &[7; 32]);
        for path in [
            "/docs/",
            "/openapi.json",
            "/docs/swagger-ui-bundle.js",
            "/docs/swagger-ui.css",
            "/docs/oauth2-redirect.html",
            "/docs/oauth2-redirect.js",
        ] {
            let response = request(state.clone(), path, Some(&cookie)).await;
            assert_eq!(
                response.status(),
                if permitted {
                    StatusCode::OK
                } else {
                    StatusCode::FORBIDDEN
                },
                "documentation policy failed for {path}"
            );
            assert_eq!(response.headers()[header::CACHE_CONTROL], "no-store");
        }
        let cookie = session_cookie("roamie-ios", now().unwrap() + 900, &[7; 32]);
        assert_eq!(
            request(state.clone(), "/docs/", Some(&cookie))
                .await
                .status(),
            StatusCode::FORBIDDEN
        );
    }
}

#[tokio::test]
async fn forged_expired_ambiguous_and_mobile_bearer_credentials_cannot_unlock_docs() {
    let state = state("owner@example.com");
    let valid = session_cookie("roamie-docs", now().unwrap() + 900, &[7; 32]);
    let expired = session_cookie("roamie-docs", now().unwrap() - 1, &[7; 32]);
    let forged = session_cookie("roamie-docs", now().unwrap() + 900, &[8; 32]);
    for cookie in [
        format!("{SESSION_COOKIE}=bad"),
        expired,
        forged,
        format!("{valid}; {valid}"),
    ] {
        assert_eq!(
            request(state.clone(), "/docs/", Some(&cookie))
                .await
                .status(),
            StatusCode::SEE_OTHER
        );
        assert_eq!(
            request(state.clone(), "/openapi.json", Some(&cookie))
                .await
                .status(),
            StatusCode::UNAUTHORIZED
        );
    }
    let response = crate::router(state)
        .oneshot(
            HttpRequest::builder()
                .uri("/docs/")
                .header(
                    header::AUTHORIZATION,
                    format!(
                        "Bearer {}",
                        crate::auth_tests::token(
                            json!({"aud":null,"token_use":"access","client_id":"roamie-ios"})
                        )
                    ),
                )
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::SEE_OTHER);
}

#[tokio::test]
async fn callback_exchanges_only_bound_codes_and_issues_sessions_only_to_approved_accounts() {
    for (email, permitted) in [
        ("owner@example.com", true),
        ("colleague@example.com", true),
        ("traveller@example.com", false),
    ] {
        let state = state(email);
        let pending = Pending {
            state: "synthetic-state".into(),
            verifier: "p".repeat(64),
            expires: now().unwrap() + 300,
        };
        let cookie = format!(
            "{STATE_COOKIE}={}",
            seal("login", &pending, &[7; 32]).unwrap()
        );
        let response = request(
            state.clone(),
            "/docs/login/callback?code=synthetic-code&state=synthetic-state",
            Some(&cookie),
        )
        .await;
        assert_eq!(
            response.status(),
            if permitted {
                StatusCode::SEE_OTHER
            } else {
                StatusCode::FORBIDDEN
            }
        );
        let cookies: Vec<_> = response
            .headers()
            .get_all(header::SET_COOKIE)
            .iter()
            .map(|value| value.to_str().unwrap())
            .collect();
        assert!(cookies
            .iter()
            .any(|cookie| cookie.starts_with(STATE_COOKIE) && cookie.contains("Max-Age=0")));
        let session = cookies
            .iter()
            .find(|cookie| cookie.starts_with(SESSION_COOKIE));
        assert_eq!(session.is_some(), permitted);
        if let Some(session) = session {
            assert!(
                session.contains("HttpOnly")
                    && session.contains("Secure")
                    && session.contains("SameSite=Lax")
                    && session.contains("Max-Age=900")
            );
            let response = request(
                state,
                "/openapi.json",
                Some(session.split(';').next().unwrap()),
            )
            .await;
            assert_eq!(response.status(), StatusCode::OK);
        }
    }
}

#[tokio::test]
async fn callback_denies_missing_wrong_expired_state_and_provider_failure_without_echoing_credentials(
) {
    let state = state("owner@example.com");
    for (expiry, query, cookie_present) in [
        (
            now().unwrap() + 300,
            "code=synthetic-private-code&state=wrong-state",
            true,
        ),
        (1, "code=synthetic-private-code&state=synthetic-state", true),
        (
            now().unwrap() + 300,
            "code=synthetic-private-code&state=synthetic-state",
            false,
        ),
        (
            now().unwrap() + 300,
            "error=access_denied&state=synthetic-state",
            true,
        ),
    ] {
        let pending = Pending {
            state: "synthetic-state".into(),
            verifier: "p".repeat(64),
            expires: expiry,
        };
        let cookie = format!(
            "{STATE_COOKIE}={}",
            seal("login", &pending, &[7; 32]).unwrap()
        );
        let response = request(
            state.clone(),
            &format!("/docs/login/callback?{query}"),
            cookie_present.then_some(cookie.as_str()),
        )
        .await;
        assert!(matches!(
            response.status(),
            StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN
        ));
        assert!(!response
            .headers()
            .get_all(header::SET_COOKIE)
            .iter()
            .any(|value| value.to_str().unwrap().starts_with(SESSION_COOKIE)));
        let body = axum::body::to_bytes(response.into_body(), 16384)
            .await
            .unwrap();
        assert!(!String::from_utf8_lossy(&body).contains("synthetic-private-code"));
    }
}

#[tokio::test]
async fn documentation_logout_requires_same_origin_and_expires_both_cookies() {
    let state = state("owner@example.com");
    for (origin, permitted) in [(ORIGIN, true), ("https://untrusted.invalid", false)] {
        let response = crate::router(state.clone())
            .oneshot(
                HttpRequest::builder()
                    .method("POST")
                    .uri("/docs/logout")
                    .header(header::ORIGIN, origin)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(
            response.status(),
            if permitted {
                StatusCode::OK
            } else {
                StatusCode::FORBIDDEN
            }
        );
        let cookies: Vec<_> = response
            .headers()
            .get_all(header::SET_COOKIE)
            .iter()
            .collect();
        assert_eq!(cookies.len(), if permitted { 2 } else { 0 });
        for cookie in cookies {
            assert!(cookie.to_str().unwrap().contains("Max-Age=0"));
        }
    }
}
