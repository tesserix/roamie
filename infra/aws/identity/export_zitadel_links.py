"""Export the Google/Apple account IDs behind existing Roamie accounts from Zitadel.

Reads Roamie account subjects (one per line) on stdin and writes
`provider,provider_subject,subject` CSV on stdout for `legacy_provider_links`.
Only the given subjects are looked up, because the Zitadel organisation is shared
with other products. Matching is by provider account ID only, never by email.

    psql "$ROAMIE_DB" -Atc "SELECT subject FROM accounts WHERE issuer='https://auth.tesserix.app'" \
      | ZITADEL_TOKEN=... python3 export_zitadel_links.py > links.csv

ZITADEL_TOKEN needs read access to users (a service user PAT). It is read from the
environment only and never printed.
"""

import csv
import json
import os
import sys
import urllib.parse
import urllib.request

ISSUER = os.environ.get("ZITADEL_ISSUER", "https://auth.tesserix.app")
PROVIDERS = {
    os.environ.get("ZITADEL_GOOGLE_IDP_ID", "386381087862948767"): "google",
    os.environ.get("ZITADEL_APPLE_IDP_ID", "389173155337339395"): "apple",
}


def fetch_links(subject, token):
    request = urllib.request.Request(
        f"{ISSUER}/v2/users/{urllib.parse.quote(subject, safe='')}/links/_search",
        data=json.dumps({"query": {"limit": 100}}).encode(),
        headers={"Authorization": f"Bearer {token}", "Content-Type": "application/json"},
        method="POST",
    )
    with urllib.request.urlopen(request, timeout=10) as response:
        return json.load(response).get("result", [])


def rows(subjects, fetch):
    for subject in subjects:
        for link in fetch(subject):
            provider = PROVIDERS.get(link.get("idpId"))
            external = link.get("userId") or ""
            if provider and 0 < len(external) <= 255:
                yield provider, external, subject


def main():
    token = os.environ["ZITADEL_TOKEN"]
    subjects = sorted({line.strip() for line in sys.stdin if line.strip()})
    writer = csv.writer(sys.stdout)
    count = 0
    for row in rows(subjects, lambda subject: fetch_links(subject, token)):
        writer.writerow(row)
        count += 1
    print(f"{count} links for {len(subjects)} accounts", file=sys.stderr)


if __name__ == "__main__":
    main()
