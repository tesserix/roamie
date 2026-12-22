#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
uv pip install --target "$work" --only-binary :all: --no-deps --require-hashes -r requirements.txt
cp signup.py "$work/"
cp ../../../docker/certs/rds-ap-south-1-bundle.pem "$work/rds-ca.pem"
python3 - "$work" <<'PY'
import sys, zipfile
from pathlib import Path
root = Path(sys.argv[1])
with zipfile.ZipFile("signup.zip", "w") as package:
    for p in sorted(root.rglob("*")):
        if p.is_file() and "__pycache__" not in p.parts:
            key = zipfile.ZipInfo(p.relative_to(root).as_posix())
            key.external_attr = 0o100644 << 16
            package.writestr(key, p.read_bytes(), compress_type=zipfile.ZIP_DEFLATED)
PY
