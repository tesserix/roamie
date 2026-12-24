SET lock_timeout = '5s';
SET statement_timeout = '30s';

-- Audit rows stay append-only except while erase_account runs as the table owner.
CREATE OR REPLACE FUNCTION prevent_audit_mutation() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$ BEGIN
 IF TG_OP <> 'TRUNCATE' AND current_setting('roamie.erasing',true) = 'on'
    AND current_user = (SELECT tableowner FROM pg_tables WHERE schemaname=TG_TABLE_SCHEMA AND tablename=TG_TABLE_NAME) THEN
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
 END IF;
 RAISE EXCEPTION 'audit records are append-only' USING ERRCODE='42501';
END $$;

-- Analytics profiles live outside this database, so support needs the ID to remove them.
CREATE TABLE erasure_followups (
 subject text PRIMARY KEY CHECK (length(subject) BETWEEN 1 AND 200),
 erased_at timestamptz NOT NULL DEFAULT now(),
 analytics_removed_at timestamptz
);
REVOKE ALL ON erasure_followups FROM PUBLIC;
DO $$ BEGIN
 IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='roamie_app') THEN
  REVOKE ALL ON erasure_followups FROM roamie_app;
 END IF;
END $$;

CREATE FUNCTION erase_account(p_subject text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE
 alias text := 'erased:' || gen_random_uuid();
 heir text;
 g uuid;
 mail text;
BEGIN
 IF p_subject IS NULL OR current_setting('roamie.actor',true) IS DISTINCT FROM p_subject THEN
  RAISE EXCEPTION 'customers may only erase themselves' USING ERRCODE='42501';
 END IF;
 PERFORM set_config('roamie.erasing','on',true);
 PERFORM set_config('roamie.actor',alias,true);
 SELECT lower(email) INTO mail FROM accounts WHERE subject=p_subject;

 FOR g IN SELECT id FROM trip_groups WHERE owner_subject=p_subject
          UNION SELECT group_id FROM group_memberships WHERE subject=p_subject ORDER BY 1 LOOP
  PERFORM 1 FROM trip_groups WHERE id=g FOR UPDATE;
  SELECT subject INTO heir FROM group_memberships
   WHERE group_id=g AND subject<>p_subject AND active AND subject NOT LIKE 'erased:%'
   ORDER BY created_at, subject LIMIT 1;

  IF heir IS NULL THEN
   DELETE FROM group_mail_outbox WHERE group_id=g;
   DELETE FROM group_settlements WHERE group_id=g;
   DELETE FROM group_expense_splits WHERE group_id=g;
   DELETE FROM group_expenses WHERE group_id=g;
   DELETE FROM group_budget_commands WHERE group_id=g;
   DELETE FROM group_invitations WHERE group_id=g;
   DELETE FROM group_itineraries WHERE group_id=g;
   DELETE FROM group_audit WHERE group_id=g;
   DELETE FROM group_participants WHERE group_id=g;
   DELETE FROM group_memberships WHERE group_id=g;
   DELETE FROM trip_groups WHERE id=g;
   CONTINUE;
  END IF;

  -- Other travellers keep the ledger; the leaver becomes an unnamed, inactive member.
  INSERT INTO group_memberships(group_id,subject,display_name,active)
   SELECT g,alias,'Former traveller',false FROM group_memberships WHERE group_id=g AND subject=p_subject;
  UPDATE group_mail_outbox SET recipient='erased@invalid', body='erased',
    status=CASE WHEN status='queued' THEN 'cancelled' ELSE status END
   WHERE group_id=g AND (actor_subject=p_subject
    OR to_id IN (SELECT id FROM group_participants WHERE group_id=g AND subject=p_subject)
    OR from_id IN (SELECT id FROM group_participants WHERE group_id=g AND subject=p_subject));
  UPDATE group_participants SET subject=alias, name='Former traveller', email='', whatsapp='', invited_until=NULL
   WHERE group_id=g AND subject=p_subject;
  UPDATE group_invitations SET created_by=alias, revoked=true WHERE group_id=g AND created_by=p_subject;
  UPDATE group_invitations SET accepted_by=alias WHERE group_id=g AND accepted_by=p_subject;
  UPDATE group_itineraries SET updated_by=alias WHERE group_id=g AND updated_by=p_subject;
  UPDATE group_expenses SET created_by=alias WHERE group_id=g AND created_by=p_subject;
  UPDATE group_settlements SET created_by=alias WHERE group_id=g AND created_by=p_subject;
  UPDATE group_budget_commands SET actor_subject=alias WHERE group_id=g AND actor_subject=p_subject;
  UPDATE group_mail_outbox SET actor_subject=alias WHERE group_id=g AND actor_subject=p_subject;
  UPDATE group_audit SET actor_subject=alias WHERE group_id=g AND actor_subject=p_subject;
  DELETE FROM group_memberships WHERE group_id=g AND subject=p_subject;
  UPDATE trip_groups SET owner_subject=heir, request_key=gen_random_uuid() WHERE id=g AND owner_subject=p_subject;
 END LOOP;

 -- Invitations addressed to this person that they never accepted.
 UPDATE group_participants SET email='', whatsapp='', invited_until=NULL
  WHERE subject IS NULL AND mail IS NOT NULL AND lower(email)=mail;
 UPDATE group_mail_outbox SET recipient='erased@invalid', body='erased',
   status=CASE WHEN status='queued' THEN 'cancelled' ELSE status END
  WHERE mail IS NOT NULL AND lower(recipient)=mail;

 WITH mine AS (DELETE FROM phrasebook_contributions WHERE subject=p_subject RETURNING phrase_id)
 DELETE FROM phrasebook p USING mine WHERE p.id=mine.phrase_id
  AND NOT EXISTS (SELECT 1 FROM phrasebook_contributions c WHERE c.phrase_id=p.id AND c.subject<>p_subject);
 DELETE FROM ocr_resources WHERE subject=p_subject;
 DELETE FROM trip_planning_jobs WHERE subject=p_subject;
 DELETE FROM personal_trip_profiles WHERE subject=p_subject;
 DELETE FROM account_deletion_requests WHERE subject=p_subject;
 DELETE FROM accounts WHERE subject=p_subject;
 INSERT INTO erasure_followups(subject) VALUES(p_subject) ON CONFLICT(subject) DO NOTHING;

 -- Last, so rows written by the deletes above are pseudonymised too.
 UPDATE audit_events SET
   actor_subject=CASE WHEN actor_subject=p_subject THEN alias ELSE actor_subject END,
   entity_id=CASE WHEN entity_id=p_subject THEN alias ELSE entity_id END
  WHERE actor_subject=p_subject OR entity_id=p_subject;
 PERFORM set_config('roamie.erasing','off',true);
END $$;
REVOKE ALL ON FUNCTION erase_account(text) FROM PUBLIC;
DO $$ BEGIN
 IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='roamie_app') THEN
  GRANT EXECUTE ON FUNCTION erase_account(text) TO roamie_app;
 END IF;
END $$;

-- Sign-in tokens outlive the account briefly; an erased ID must never return.
CREATE FUNCTION refuse_erased_account() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$ BEGIN
 IF EXISTS (SELECT 1 FROM erasure_followups WHERE subject=NEW.subject) THEN
  RAISE EXCEPTION 'account was deleted' USING ERRCODE='23505';
 END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION refuse_erased_account() FROM PUBLIC;
CREATE TRIGGER refuse_erased BEFORE INSERT ON accounts FOR EACH ROW EXECUTE FUNCTION refuse_erased_account();
