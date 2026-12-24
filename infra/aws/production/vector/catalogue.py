"""Prepare the public glossary only. Caller supplies the embedding and DB connections."""

import json
import math
from pathlib import Path

MODEL = (
    "intfloat/multilingual-e5-small@614241f622f53c4eeff9890bdc4f31cfecc418b3:mean-v1"
)
CATALOGUE = Path(__file__).resolve().parents[4] / "services/api/src/glossary.json"
LANGS = {"en", "fr", "es", "de", "hi", "ja", "zh", "th"}


def terms():
    data = json.loads(CATALOGUE.read_text(encoding="utf8"))
    if set(data) != {
        "station",
        "platform",
        "ticket-office",
        "gate",
        "baggage",
        "bus-stop",
        "boarding-pass",
        "lost-found",
    }:
        raise ValueError("Unexpected catalogue")
    for languages in data.values():
        if set(languages) != LANGS or not all(
            words and all(isinstance(w, str) and w.strip() for w in words)
            for words in languages.values()
        ):
            raise ValueError("Incomplete reference")
    return data


def rows(data, embed):
    for ref, languages in data.items():
        for src, words in languages.items():
            v = embed(words[0])
            if len(v) != 384 or not math.isclose(math.hypot(*v), 1, abs_tol=1e-5):
                raise ValueError("Invalid encoder output")
            for dst in sorted(LANGS - {src}):
                yield ref, src, dst, v


def ingest(conn, entries):
    with conn.transaction():
        conn.execute("SET LOCAL lock_timeout='3s'")
        conn.execute("SET LOCAL statement_timeout='15s'")
        database, user, description = conn.execute(
            "SELECT current_database(),current_user,obj_description('retrieval.phrases'::regclass)"
        ).fetchone()
        if (database, user) != (
            "roamie_production",
            "roamie_migration",
        ) or MODEL not in description:
            raise ValueError("Unexpected database, role or embedding revision")
        with conn.cursor() as cur:
            cur.executemany(
                """INSERT INTO retrieval.phrases(reference_id,source_lang,target_lang,embedding,approved)
              VALUES (%s,%s,%s,%s::real[]::roamie_vector.vector,true)
              ON CONFLICT (source_lang,target_lang,reference_id) DO NOTHING""",
                entries,
            )
            inserted = cur.rowcount
        expected = {(r, s, d) for r, s, d, _ in entries}
        active = set(
            conn.execute(
                "SELECT reference_id,source_lang,target_lang FROM retrieval.phrases WHERE approved"
            )
        )
        if len(expected) != 448 or not expected.issubset(active):
            raise ValueError(
                "Missing or revoked references; refusing to reactivate them"
            )
        return inserted


def passage(client, text):
    response = client.invoke(
        FunctionName="arn:aws:lambda:ap-south-1:838547582458:function:roamie-production-embeddings",
        InvocationType="RequestResponse",
        Payload=json.dumps({"kind": "passage", "text": text}).encode(),
    )
    if response.get("FunctionError") or response["StatusCode"] != 200:
        raise ValueError("Embedding failed")
    result = json.loads(response["Payload"].read(16385))
    if result.get("model") != MODEL:
        raise ValueError("Embedding revision mismatch")
    return result["embedding"]
