"""Forward committed first-account inserts. The handler never receives user data."""

import json
import re
import ssl
from datetime import UTC
from pathlib import Path
from urllib.request import HTTPRedirectHandler, Request, build_opener

QUERY = """
SELECT id, created_at FROM public.audit_events
WHERE entity_type='accounts' AND operation='INSERT' AND database_actor='roamie_app'
  AND id > %s AND created_at >= now() - interval '7 days'
  AND created_at < now() - interval '1 minute'
ORDER BY id LIMIT 10
"""
HOST = "prod-postgres.cp20a0gocbpb.ap-south-1.rds.amazonaws.com"
ROOT = "/roamie/production/"
CHECKPOINT = ROOT + "slack/last-signup-id"


class RejectRedirects(HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


def post(webhook, text):
    if not re.fullmatch(
        r"https://hooks\.slack\.com/services/T0B389964N6/[A-Z0-9]+/[\w-]{18,}", webhook
    ):
        raise ValueError("Unexpected Slack destination")
    req = Request(
        webhook,
        json.dumps({"text": text}).encode(),
        {"Content-Type": "application/json"},
    )
    with build_opener(RejectRedirects).open(req, timeout=4) as result:
        if result.status != 200 or result.read(8).strip() != b"ok":
            raise RuntimeError("Slack rejected notice")


def deliver(rows, last, send, save):
    for event, timestamp in rows:
        if event <= last:
            continue
        when = timestamp.astimezone(UTC).strftime("%Y-%m-%d %H:%M UTC")
        send(f"New Roamie signup · Production · {when} · Reference #{event}")
        save(event)
        last = event


def handler(event, context):
    import boto3
    import pg8000.dbapi

    try:
        if not context.invoked_function_arn.startswith(
            "arn:aws:lambda:ap-south-1:838547582458:function:roamie-production-signups"
        ):
            raise RuntimeError("Unexpected execution identity")
        ssm = boto3.client("ssm")

        def read(key):
            return ssm.get_parameter(Name=key, WithDecryption=True)["Parameter"][
                "Value"
            ]

        try:
            cursor = int(read(CHECKPOINT))
        except ssm.exceptions.ParameterNotFound:
            cursor = 0
        conn = pg8000.dbapi.connect(
            host=HOST,
            user="roamie_app",
            database="roamie_production",
            password=read(ROOT + "db/runtime-password"),
            timeout=4,
            ssl_context=ssl.create_default_context(
                cafile=str(Path(__file__).with_name("rds-ca.pem"))
            ),
        )
        try:
            cur = conn.cursor()
            cur.execute("SET TRANSACTION READ ONLY")
            cur.execute(QUERY, (cursor,))
            rows = cur.fetchall()
        finally:
            conn.close()
        if rows:
            url = read(ROOT + "slack/signup-webhook")

            def save(value):
                ssm.put_parameter(
                    Name=CHECKPOINT, Value=str(value), Type="String", Overwrite=True
                )

            deliver(rows, cursor, lambda text: post(url, text), save)
        return {"sent": len(rows)}
    except Exception:  # noqa: BLE001 - prevent SDK errors from logging credentials
        raise RuntimeError("Signup notification delivery failed") from None
