#!/usr/bin/env python3
"""Write or verify a deterministic SHA-256 manifest for a Python wheelhouse."""

from __future__ import annotations

import argparse
import hashlib
import json
from pathlib import Path


def sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def snapshot(wheelhouse: Path) -> dict:
    artifacts = []
    for path in sorted(p for p in wheelhouse.iterdir() if p.is_file()):
        artifacts.append(
            {"filename": path.name, "sha256": sha256(path), "size": path.stat().st_size}
        )
    if not artifacts:
        raise SystemExit(f"wheelhouse is empty: {wheelhouse}")
    return {"schema_version": 1, "artifacts": artifacts}


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--wheelhouse", required=True, type=Path)
    parser.add_argument("--manifest", required=True, type=Path)
    parser.add_argument("--write", action="store_true")
    args = parser.parse_args()

    current = snapshot(args.wheelhouse)
    if args.write:
        args.manifest.parent.mkdir(parents=True, exist_ok=True)
        args.manifest.write_text(
            json.dumps(current, indent=2, sort_keys=True) + "\n", encoding="utf-8"
        )
        print(f"WHEELHOUSE_MANIFEST_WRITTEN artifacts={len(current['artifacts'])}")
        return 0

    expected = json.loads(args.manifest.read_text(encoding="utf-8"))
    if current != expected:
        raise SystemExit("wheelhouse does not match reviewed SHA-256 manifest")
    print(f"WHEELHOUSE_OK artifacts={len(current['artifacts'])}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

