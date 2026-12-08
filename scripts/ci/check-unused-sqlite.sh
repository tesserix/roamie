#!/usr/bin/env bash
set -euo pipefail

if [[ "$(date -u +%F)" > '2027-01-07' ]]; then
  echo 'Review the unused SQLx SQLite advisory exception before release.' >&2
  exit 1
fi
resolved=$(cargo tree --locked --workspace --all-features --target all --edges normal,build,dev --prefix none)
if grep -q '^libsqlite3-sys v' <<<"$resolved"; then
  echo 'SQLite is reachable; the lockfile-only advisory exception is invalid.' >&2
  exit 1
fi
