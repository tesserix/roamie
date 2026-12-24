BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '15s';
SET LOCAL search_path = pg_catalog;
DO $$
BEGIN
    IF current_database() <> 'roamie_production' OR current_user <> 'postgres' THEN
        RAISE EXCEPTION 'Unexpected Roamie database or extension owner';
    END IF;
END $$;

CREATE SCHEMA roamie_vector;
REVOKE ALL ON SCHEMA roamie_vector FROM PUBLIC;
CREATE EXTENSION vector WITH SCHEMA roamie_vector VERSION '0.8.1';
GRANT USAGE ON SCHEMA roamie_vector TO roamie_migration;
COMMIT;
