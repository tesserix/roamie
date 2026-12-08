#!/usr/bin/env bash
set -euo pipefail
# No advisory exceptions remain; prevent an RSA runtime dependency from returning.
resolved=$(cargo tree --locked --workspace --all-features --target all --edges normal,build,dev --prefix none)
if printf '%s\n' "$resolved" | grep -Eq '^rsa v'; then
  echo 'rsa is reachable; the unused-dependency advisory exception is invalid.' >&2
  exit 1
fi
