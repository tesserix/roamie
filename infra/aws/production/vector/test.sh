#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
db=$(docker run --rm -d --network none -e POSTGRES_HOST_AUTH_METHOD=trust -e POSTGRES_DB=roamie_production pgvector/pgvector@sha256:3e8b3adfd27b5707128f60956f62a793c3c9326ea8cfaf0eab7adccb5d700b21)
trap 'docker stop "$db" >/dev/null' EXIT
for _ in {1..40}; do
  if docker exec "$db" pg_isready -U postgres -d roamie_production >/dev/null; then break; fi
  sleep 1
done
run() { docker exec -i "$db" psql -Xq -v ON_ERROR_STOP=1 -U "$1" -d "${2:-roamie_production}"; }
run postgres <<'SQL'
CREATE ROLE roamie_app LOGIN;
CREATE ROLE roamie_migration LOGIN;
GRANT CREATE ON DATABASE roamie_production TO roamie_migration;
SQL
if error=$(run postgres postgres < 001-extension.sql 2>&1); then exit 1; fi
grep -q 'Unexpected Roamie database' <<< "$error"
run postgres < 001-extension.sql
run roamie_migration < 002-references.sql
run roamie_migration <<'SQL'
INSERT INTO retrieval.phrases(reference_id,source_lang,target_lang,embedding,approved)
SELECT id, 'en', target, array_fill(1::real,ARRAY[384])::roamie_vector.vector, approved
FROM (VALUES ('station','fr',true),('hidden','fr',false),('wrong','es',true)) AS v(id,target,approved);
SQL
run roamie_app <<'SQL'
DO $$
BEGIN
 IF (SELECT array_agg(reference_id) FROM retrieval.similar_phrases('en','fr',array_fill(1::real,ARRAY[384]))) IS DISTINCT FROM ARRAY['station'] THEN
    RAISE EXCEPTION 'Expected one approved reference';
 END IF;
 IF EXISTS (SELECT 1 FROM retrieval.similar_phrases('fr','en',array_fill(1::real,ARRAY[384]))) THEN
    RAISE EXCEPTION 'Wrong direction';
 END IF;
 IF has_table_privilege('retrieval.phrases','SELECT') OR has_table_privilege('retrieval.phrases','INSERT') OR has_schema_privilege('retrieval','CREATE') THEN
    RAISE EXCEPTION 'Excessive runtime access';
 END IF;
 IF EXISTS (SELECT 1 FROM retrieval.similar_phrases('en','fr',array_fill(0::real,ARRAY[384]))) THEN
    RAISE EXCEPTION 'Zero vector must not select a phrase';
 END IF;
 IF has_schema_privilege('roamie_vector','USAGE') THEN RAISE EXCEPTION 'Extension access'; END IF;
END $$;
SQL
run roamie_migration <<'SQL'
INSERT INTO retrieval.phrases(reference_id,source_lang,target_lang,embedding,approved)
SELECT 'rank-'||n, 'en', 'de', (array_fill(-1::real,ARRAY[n]) || array_fill(1::real,ARRAY[384-n]))::roamie_vector.vector, true
FROM generate_series(1,10) n;
SET enable_seqscan=off;
DO $$ BEGIN
 IF (SELECT array_agg(reference_id) FROM retrieval.similar_phrases('en','de',array_fill(1::real,ARRAY[384]))) IS DISTINCT FROM ARRAY['rank-1','rank-2','rank-3'] THEN
    RAISE EXCEPTION 'Top three cosine ranking failed';
 END IF;
END $$;
UPDATE retrieval.phrases SET approved=false WHERE reference_id='station';
SQL
run roamie_app <<'SQL'
DO $$ BEGIN
 IF EXISTS (SELECT 1 FROM retrieval.similar_phrases('en','fr',array_fill(1::real,ARRAY[384]))) THEN RAISE EXCEPTION 'Revocation failed'; END IF;
END $$;
SQL
