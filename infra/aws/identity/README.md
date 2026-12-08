# Roamie development identity

This protected stack owns Roamie's separate Cognito Lite user pool, hosted login
domain and public browser/iOS/Android app clients. It runs only in development
account `737498657979`, region `ap-south-1`, with its own encrypted, locked state
key `products/roamie/development/identity.tfstate` in the existing dev backend.
Keeping identity separate from SST runtime rebuilds protects customer accounts.
No always-running compute is added.

Only authorization-code OAuth grants are enabled; public clients have no client
secret. The browser callback is restricted to the dev Swagger callback. Existing
Mark8ly Cognito pools and Roamie's production identity are not managed here.

Google federation uses the dedicated `roamie-development-cognito` Google web
client in `tesseracthub-480811`, registered with this exact redirect URI:

`https://roamie-development-737498657979.auth.ap-south-1.amazoncognito.com/oauth2/idpresponse`

Store its ID and secret in the dev SSM SecureStrings
`/roamie/development/auth/google/client-id` and
`/roamie/development/auth/google/client-secret` using stdin/in-memory APIs.
Never put credentials on command lines or in source/logs. The checked-in `google_enabled` default is true. Review/apply the plan before
deploying the runtime; API, Swagger and mobile consume the same Cognito contract.
Production retains its existing provider. Client secrets are used only between
Google and Cognito; public mobile/Swagger clients use code grants with PKCE.

The nonsecret contract is under `/roamie/development/auth/cognito/*` and includes
issuer, login/token/UserInfo/revocation endpoints, client IDs and Google status.
Cognito access-token validation must check the pool issuer, signature, expiry,
`token_use=access` and allowed client ID, then check UserInfo and verified email.
Cognito access tokens use `client_id`; do not treat the native app client ID as
a Zitadel project audience or accept ID tokens as API access tokens. Keep the
legacy issuer path isolated for production until separately migrated.

Run `terraform init`, `terraform fmt -check`, `terraform validate` and
`terraform test`, then review a saved real plan with
`AWS_PROFILE=tesserix-development`. Apply only reviewed dev changes. The source
protects users/clients against deletion; destructive identity changes require
their named approval and recovery plan.

## Private Swagger access

Development documentation (including root, assets and OpenAPI JSON) requires a
separate browser session from this stack's browser client. The two approved
verified Google email addresses are stored in SSM, never published as part of
the mobile discovery contract. Native iOS/Android clients remain open to every
verified customer. Browser tokens outside the documentation allowlist are also
rejected by protected API handlers, regardless of the caller's browser/Origin.

Provision the exact approved address array through stdin to
`configure_swagger.py` using the bootstrap project's locked Python environment.
It checks account `737498657979`, writes the policy to SecureString
`/roamie/development/auth/swagger/allowed-emails`, and creates the SecureString
`/roamie/development/auth/swagger/session-key` only if absent. It never decrypts
or replaces an existing signing key. Do not pass addresses or keys on command
lines, print values, or include them in source/CI artifacts. A later key rotation
is a separate approved operation.

Apply the additional exact browser callback `/docs/login/callback` before runtime
deployment; retain `/docs/oauth2-redirect.html` for Swagger's explicit API grant.
Documentation login uses S256 PKCE, a five-minute signed state/verifier cookie,
and a fifteen-minute signed session cookie. Both cookies use the `__Host-`
prefix, Secure, HttpOnly, SameSite=Lax and Path=/, with separate signing purposes.
The session contains an access token and must be treated as a credential, never
logged. Every protected documentation request rechecks signature/issuer/token
type/client, live UserInfo subject/verified email and the server allowlist.
The app enforces no-store and uses its canonical API origin for login so the
media host does not create a callback cookie on the wrong host.

The protected page's Authorize action grants API access to the same approved
browser identity; documentation cookies never replace mobile/API bearer auth.
Sign-out clears both documentation cookies and requires a same-origin POST.
Keep CloudFront caching disabled and cookie/access-token fields out of logs.
Production continues to use its existing Zitadel configuration.
