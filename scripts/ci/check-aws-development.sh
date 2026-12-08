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
base=https://dev-roamie-api.tesserix.app
curl --fail --silent --show-error --max-time 110 "$base/" | python3 -c 'import sys; assert "swagger-ui" in sys.stdin.read()'
curl --fail --silent --show-error --max-time 110 "$base/openapi.json" | python3 -c 'import json,sys; s=json.load(sys.stdin); assert s["openapi"]=="3.1.0"; assert s["components"]["securitySchemes"]["google"]["flows"]["authorizationCode"]; assert "/v1/auth/me" in s["paths"]'
echo 'PASS: development API and media TLS, health, readiness and authentication'
