#!/usr/bin/env bash
set -euo pipefail
# Reviewed 2026-12-08 across all targets/features; see docs/security-rsa-review.md.
if [[ "$(date -u +%Y-%m-%d)" > '2027-01-07' ]]; then
  echo 'The SQLx unused-rsa advisory exception has expired.' >&2
  exit 1
fi
resolved=$(cargo tree --locked --workspace --all-features --target all --edges normal,build,dev --prefix none)
if printf '%s\n' "$resolved" | grep -Eq '^rsa v'; then
  echo 'rsa is reachable; the unused-dependency advisory exception is invalid.' >&2
  exit 1
fi
