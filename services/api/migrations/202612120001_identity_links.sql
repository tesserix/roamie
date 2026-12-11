SET lock_timeout = '5s';
SET statement_timeout = '30s';

-- Loaded once from the production Zitadel export: the Google or Apple account behind each
-- existing account. Matching is by provider account ID only, never by email.
CREATE TABLE legacy_provider_links (
 provider text NOT NULL CHECK (provider IN ('google','apple')),
 provider_subject text NOT NULL CHECK (length(provider_subject) BETWEEN 1 AND 255),
 subject text NOT NULL REFERENCES accounts(subject) ON DELETE CASCADE,
 PRIMARY KEY (provider, provider_subject)
);
CREATE INDEX legacy_provider_links_subject ON legacy_provider_links(subject);

-- A Cognito identity that resolved to an existing account on its first sign-in.
CREATE TABLE identity_links (
 issuer text NOT NULL CHECK (length(issuer) BETWEEN 1 AND 500),
 external_subject text NOT NULL CHECK (length(external_subject) BETWEEN 1 AND 200),
 subject text NOT NULL REFERENCES accounts(subject) ON DELETE CASCADE,
 created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY (issuer, external_subject)
);
CREATE INDEX identity_links_subject ON identity_links(subject);

REVOKE ALL ON legacy_provider_links, identity_links FROM roamie_app;
GRANT SELECT ON legacy_provider_links TO roamie_app;
GRANT SELECT, INSERT ON identity_links TO roamie_app;
