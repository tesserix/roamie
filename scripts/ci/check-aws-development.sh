#!/usr/bin/env bash
set -euo pipefail

for base in https://media.dev-roamie-api.tesserix.app https://dev-roamie-api.tesserix.app; do
  for path in /healthz /readyz; do
    status=$(curl --fail --silent --show-error --max-time 110 -o /dev/null -w '%{http_code}' "$base$path")
    test "$status" = 200
  done
  status=$(curl --silent --show-error --max-time 110 -o /dev/null -w '%{http_code}' "$base/v1/auth/me")
  test "$status" = 401
done
echo 'PASS: development API and media TLS, health, readiness and authentication'
