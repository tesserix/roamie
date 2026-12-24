CREATE TABLE request_limits (
    bucket bytea PRIMARY KEY CHECK (octet_length(bucket) = 32),
    full_at timestamptz NOT NULL
);
CREATE INDEX request_limits_expiry ON request_limits(full_at);
GRANT SELECT, INSERT, UPDATE, DELETE ON request_limits TO roamie_app;
