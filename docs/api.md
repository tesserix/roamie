# Development API documentation

Open <https://dev-roamie-api.tesserix.app/> for Swagger UI, or download
<https://dev-roamie-api.tesserix.app/openapi.json> for OpenAPI 3.1.
Select **Authorize**, keep the configured scopes, and authorize with Google.
Google sign-in or signup goes through the existing Tesserix identity provider.
After sign-in, use **Try it out** on `GET /v1/auth/me` to verify your account.
Other requests enforce the same account, organization, audience and ownership
checks as the mobile apps. AI-dependent operations remain deferred on AWS dev.
Account deletion requests and group commands change development data.

The browser uses authorization code with S256 PKCE and no client secret.
Swagger UI keeps access tokens in memory, with authorization persistence
disabled. Refreshing the page clears its authorization. Tokens must not be
pasted into issues, logs or committed files. All UI assets are self-hosted,
pinned to Swagger UI Dist 5.32.4, with npm integrity and license recorded in
`services/api/docs/UPSTREAM.md`. The API serves a restrictive CSP, `nosniff`,
`no-referrer` and `no-store` for these resources. No new hosting service,
database or always-running process is needed; API memory remains 256 MiB.
Initialization is appended to the self-hosted JavaScript response, keeping the
initial page to two asset requests. Identity configuration loads before the
specification so startup respects the dev Lambda concurrency cap of two.

## Identity configuration

The browser client is `403020050006540578`, application
`403020049956208930`, in Roamie project `392328861469115174`, organization
`386377229942128837`. Its sole callback is
`https://dev-roamie-api.tesserix.app/docs/oauth2-redirect.html`.
It is a public user-agent client using code-only authorization, JWT access
tokens and production HTTPS callback validation. Existing mobile clients are
unchanged. The Rust verifier accepts the browser client only when
`ROAMIE_STAGE=development` and `ZITADEL_DOCS_CLIENT_ID` is explicitly configured.

`node infra/aws/configure-docs-identity.mjs` verifies AWS account
`737498657979` and the active GCP account before using the existing onboarding
machine identity in memory. It creates or validates this exact dev application
and publishes its public client ID as the nonsecret SSM parameter
`/roamie/development/auth/docs-client-id`. It refuses a different existing
parameter value or unexpected client configuration. SST reads that parameter
only for the application phase. This script neither rotates credentials nor
changes the native applications.

## Verification

Request schemas derive from the actual Rust DTOs. Tests check schema references
and match documented protected methods against the real router and the existing
security route inventory. The public deployment gate is
`bash scripts/ci/check-aws-development.sh`. Unit tests reproduce the previous
404 docs response and restrict browser-client acceptance to explicit development.
The identity provisioner was run twice to verify idempotence; the token endpoint
returned the exact allowed dev origin on a rejected dummy-code exchange.
An authorization request using the registered dev client, exact callback, org
and project scopes and an S256 challenge reached `accounts.google.com`.
HTTP tracing records the request path without its query string; a regression
test verifies callback codes and state are omitted even at trace level. This
test uses an isolated process to avoid tracing's shared callsite cache across
parallel tests.

DNS delegation and authoritative public answers were already correct when the
reported browser screenshot showed NXDOMAIN. The workstation's cached negative
answer later expired; normal DNS and HTTPS `/healthz` subsequently returned 200,
without a resolver override. Browser sign-in acceptance should be checked after
the new image is deployed; a successful redirect to Google alone does not prove
an authenticated API call succeeded.
