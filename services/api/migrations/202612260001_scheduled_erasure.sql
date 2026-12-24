SET lock_timeout = '5s';
SET statement_timeout = '30s';
-- Accounts waiting out their 30 days before erase_account runs.
CREATE TABLE scheduled_erasures (
subject text PRIMARY KEY CHECK (length(subject) BETWEEN 1 AND 200),
requested_at timestamptz NOT NULL DEFAULT now(),
erase_after timestamptz NOT NULL DEFAULT now() + interval '30 days'
);
CREATE INDEX scheduled_erasures_due ON scheduled_erasures(erase_after);
REVOKE ALL ON scheduled_erasures FROM PUBLIC;
DO $$ BEGIN
IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='roamie_app') THEN
GRANT SELECT, INSERT, DELETE ON scheduled_erasures TO roamie_app;
END IF;
END $$;
