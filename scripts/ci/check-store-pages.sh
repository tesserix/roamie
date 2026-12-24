#!/usr/bin/env bash
# The Play and App Store listings link to these; a failure here gets app updates rejected.
set -euo pipefail
origin=${1:-https://roamie-api.tesserix.app}
failed=0
for entry in "privacy|Your privacy in Roamie" "account-deletion|Delete your Roamie account"; do
  url="$origin/${entry%%|*}"
  if body=$(curl -fsS --max-time 30 --retry 2 "$url") && [[ $body == *"${entry#*|}"* ]]; then
    echo "ok   $url"
  else
    echo "FAIL $url"
    failed=1
  fi
done
exit "$failed"
