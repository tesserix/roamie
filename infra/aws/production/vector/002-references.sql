BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '15s';
SET LOCAL search_path = pg_catalog;
DO $$
BEGIN
    IF current_database() <> 'roamie_production' OR current_user <> 'roamie_migration'
       OR pg_has_role('roamie_app', 'roamie_migration', 'member')
       OR NOT EXISTS (SELECT FROM pg_extension WHERE extname = 'vector'
           AND extnamespace = 'roamie_vector'::regnamespace AND extversion = '0.8.1') THEN
        RAISE EXCEPTION 'Unexpected Roamie database, privileges or extension';
    END IF;
END $$;

CREATE SCHEMA retrieval;
REVOKE ALL ON SCHEMA retrieval FROM PUBLIC;
CREATE TABLE retrieval.phrases (
    reference_id text NOT NULL CHECK (reference_id ~ '^[a-z0-9_-]{1,100}$'),
    source_lang text NOT NULL CHECK (source_lang ~ '^[a-z]{2,3}$'),
    target_lang text NOT NULL CHECK (target_lang ~ '^[a-z]{2,3}$' AND source_lang <> target_lang),
    embedding roamie_vector.vector(384) NOT NULL CHECK (roamie_vector.vector_norm(embedding) > 0),
    approved boolean NOT NULL DEFAULT false,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (source_lang, target_lang, reference_id)
);
COMMENT ON TABLE retrieval.phrases IS
    'Public glossary only. intfloat/multilingual-e5-small@614241f622f53c4eeff9890bdc4f31cfecc418b3:mean-v1. Never import customer phrases.';
CREATE INDEX phrases_cosine ON retrieval.phrases
    USING hnsw (embedding roamie_vector.vector_cosine_ops) WHERE approved;

CREATE FUNCTION retrieval.similar_phrases(src text, dst text, query_embedding real[])
RETURNS TABLE (reference_id text)
LANGUAGE sql STABLE STRICT SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
SET hnsw.iterative_scan = 'strict_order'
AS $$
    SELECT p.reference_id FROM retrieval.phrases p
    WHERE p.approved AND p.source_lang = src AND p.target_lang = dst
      AND roamie_vector.vector_norm(query_embedding::roamie_vector.vector(384)) > 0
    ORDER BY p.embedding OPERATOR(roamie_vector.<=>) query_embedding::roamie_vector.vector(384)
    LIMIT 3
$$;
REVOKE ALL ON TABLE retrieval.phrases FROM PUBLIC, roamie_app;
REVOKE ALL ON FUNCTION retrieval.similar_phrases(text, text, real[]) FROM PUBLIC;
GRANT USAGE ON SCHEMA retrieval TO roamie_app;
GRANT EXECUTE ON FUNCTION retrieval.similar_phrases(text, text, real[]) TO roamie_app;
COMMIT;
