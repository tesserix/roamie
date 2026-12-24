SET lock_timeout = '5s';
SET statement_timeout = '30s';

-- Read-only role for the console's admin function: no trip, location or expense content.
DO $$ BEGIN
 IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='roamie_console') THEN
  GRANT SELECT (subject,email,display_name,created_at) ON accounts TO roamie_console;
  GRANT SELECT (id,contact_email,status,requested_at,due_at,completed_at) ON account_deletion_requests TO roamie_console;
  GRANT SELECT (id,actor_subject,operation,entity_type,entity_id,changed_columns,created_at) ON audit_events TO roamie_console;
  GRANT SELECT (created_at) ON trip_groups, personal_trip_profiles TO roamie_console;
 END IF;
END $$;
