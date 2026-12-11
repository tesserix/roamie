# Production sign-in: Zitadel to Cognito cutover

Status: code ready, nothing applied. Production still signs in through Zitadel.

This runbook moves production customer sign-in from Zitadel (`https://auth.tesserix.app`)
to a dedicated production Cognito user pool, keeping every existing account. It builds on
the account-continuity design in [aws-migration.md §5](aws-migration.md#5-identity-and-access).

## What carries over and what does not

| Carries over | Does not carry over |
| --- | --- |
| Account subject, so all server data and on-device data keyed by subject | Zitadel sessions and refresh tokens: everyone signs in once more |
| Google and Apple sign-in (matched by provider account ID, never email) | Accounts whose Google or Apple ID is missing from the export: they get a new, empty account |
| | Apple users, if the Cognito Apple provider uses a different Apple team than Zitadel |

## Decisions needed before starting

1. **Production AWS account and region** for the pool (`account_id`, `region` in
   `infra/aws/identity/production.tfvars`).
2. **Apple team.** The Cognito Apple provider must use the **same Apple Developer team** as
   Zitadel's Apple IdP. Apple's user ID (`sub`) is scoped to the team, so a different team
   gives every Apple user a new ID that matches no link.
3. **Hosted login domain.** The default is `roamie-production-<account>.auth.<region>.amazoncognito.com`.
   A custom domain (for example `login.roamie…`) needs an ACM certificate in `us-east-1`
   and is not in this Terraform yet.
4. **Old app versions** (see "Risk: installed apps" below).

## Pieces in the code

- **Terraform** `infra/aws/identity` is parameterized by `environment`. Development values
  are the defaults and plan with no renames. Production creates its own protected pool,
  iOS and Android clients only (no Swagger client), Google and Apple federation, the
  `identities` read attribute for linking and a 30-day refresh token. A `check` block
  fails the plan if production lacks Google or Apple.
- **API** (`services/api/src/auth.rs`) accepts `AUTH_PROVIDER=cognito` with
  `ROAMIE_STAGE=production` when:
  - `COGNITO_USER_POOL_ID` is a well-formed pool ID that is not the development pool;
  - `COGNITO_HOSTED_ORIGIN` is a bare HTTPS origin that is not the development domain;
  - `COGNITO_GOOGLE_ENABLED=true` and `COGNITO_APPLE_ENABLED=true`;
  - `COGNITO_IOS_CLIENT_ID` and `COGNITO_ANDROID_CLIENT_ID` are distinct.
  `COGNITO_DOCS_CLIENT_ID` is optional in production; when set it needs the same Swagger
  allowlist and session key as development. Development keeps its exact pool pin.
- **Mobile** trusts one Cognito pool per build, fixed at build time by
  `EXPO_PUBLIC_COGNITO_ISSUER` and `EXPO_PUBLIC_COGNITO_HOSTED_ORIGIN` (defaults: the
  development pool). Apple sign-in sends `identity_provider=SignInWithApple`.
- **travel-mcp** verifies Cognito client-credentials tokens with
  `ROAMIE_MCP_IDENTITY_PROVIDER=cognito`, `ROAMIE_MCP_MANAGER_CLIENT_ID` and
  `ROAMIE_MCP_MANAGER_SCOPE`. The resource server and manager client are not in Terraform
  yet because the gateway export is still disabled.

## Steps

### 1. Create the production pool

```sh
cd infra/aws/identity
cp production.tfvars.example production.tfvars            # fill in the account
cp production.s3.tfbackend.example production.s3.tfbackend # production state bucket and KMS key
```

Store the provider credentials as SecureStrings in the production account, through stdin,
never on a command line:

- `/roamie/production/auth/google/client-id`, `/roamie/production/auth/google/client-secret`
  (a production Google web client whose redirect URI is the `google_redirect_uri` output)
- `/roamie/production/auth/apple/services-id`, `team-id`, `key-id`, `private-key`
  (Zitadel's Apple team; register the `apple_return_url` output on the Services ID)

```sh
terraform init -reconfigure -backend-config=production.s3.tfbackend
terraform plan -var-file=production.tfvars -out=production.tfplan   # review
terraform apply production.tfplan                                    # owner approval
```

Development now initialises with `terraform init -reconfigure -backend-config=development.s3.tfbackend`.

### 2. Rehearse in development

1. Set `apple_enabled = true` for development (with dev Apple credentials from the same
   team) and apply.
2. Load a handful of links for test accounts and sign in with Google and Apple on a device
   build. Confirm `/v1/auth/me` returns the old subject and the trip data is there.

### 3. Ship an app build that trusts the production pool

Add to the EAS `preview` and `production` profiles:

```json
"EXPO_PUBLIC_COGNITO_ISSUER": "https://cognito-idp.<region>.amazonaws.com/<pool-id>",
"EXPO_PUBLIC_COGNITO_HOSTED_ORIGIN": "https://roamie-production-<account>.auth.<region>.amazoncognito.com"
```

This build still signs in with Zitadel while the API serves Zitadel, and with Cognito after
the switch. Release it and wait for adoption before step 5.

### 4. Export and load legacy links

Run the database migration from #200, then export and load links as in
[aws-migration.md §5](aws-migration.md#5-identity-and-access). Check coverage:

```sql
SELECT count(*) FILTER (WHERE l.subject IS NULL) AS unlinked, count(*) AS accounts
FROM accounts a LEFT JOIN (SELECT DISTINCT subject FROM legacy_provider_links) l USING (subject)
WHERE a.issuer = 'https://auth.tesserix.app';
```

Investigate every unlinked account before switching; those users would get new accounts.

### 5. Switch the API

Set in the production API environment and roll out:

```text
AUTH_PROVIDER=cognito
ROAMIE_STAGE=production
COGNITO_USER_POOL_ID=<pool-id>
COGNITO_HOSTED_ORIGIN=https://roamie-production-<account>.auth.<region>.amazoncognito.com
COGNITO_IOS_CLIENT_ID=<ios client>
COGNITO_ANDROID_CLIENT_ID=<android client>
COGNITO_GOOGLE_ENABLED=true
COGNITO_APPLE_ENABLED=true
```

Verify with evidence: `/v1/auth/config` returns the production pool with `google` and
`apple`; a Google and an Apple sign-in on the released build reach their existing data;
`identity_links` gains rows; error rates on `/v1/auth/me` stay flat.

### 6. Roll back

Restore the Zitadel environment variables and roll out. Zitadel accounts are untouched and
`identity_links` is only additive, so a later retry reuses the links already recorded.
Accounts created on Cognito during the window stay in the database but are not reachable
from Zitadel.

### 7. Retire Zitadel

After a quiet period: remove the Zitadel code path from the API, mobile and travel-mcp,
delete Zitadel's Roamie project and clients (the organisation is shared with other
products), and update the privacy policy's processor list.

## Risk: installed apps

App versions released before step 3 pin the Zitadel issuer. After step 5 they refuse the
Cognito configuration and show "Sign-in is not configured yet", and their Zitadel tokens
stop working. Options, best first:

1. **Dual-issuer API window** (recommended follow-up): accept Zitadel and Cognito tokens
   together and keep `/v1/auth/config` on Zitadel for old builds while new builds read the
   Cognito configuration, so nobody is signed out until they update.
2. A minimum-version gate that prompts old builds to update before step 5.
3. Accept that users on old builds must update the app to sign in again.
