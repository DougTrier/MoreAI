#!/usr/bin/env python3
"""Apply and verify the tracked coqui-tts transformers compatibility shim."""

from __future__ import annotations

import argparse
import hashlib
import json
from pathlib import Path


MARKER = "# More AI compatibility shim for coqui-tts."


def sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--shim", required=True, type=Path)
    parser.add_argument("--manifest", required=True, type=Path)
    args = parser.parse_args()

    import transformers

    target = Path(transformers.__file__).resolve().parent / "pytorch_utils.py"
    shim = args.shim.read_bytes()
    text = target.read_text(encoding="utf-8")
    snippet = shim.decode("utf-8")
    if MARKER not in text:
        with target.open("a", encoding="utf-8", newline="\n") as handle:
            handle.write("\n")
            handle.write(snippet)
    updated = target.read_text(encoding="utf-8")
    if MARKER not in updated or snippet.strip() not in updated:
        raise SystemExit("tracked transformers compatibility shim verification failed")

    manifest = {
        "schema_version": 1,
        "transformers_version": transformers.__version__,
        "target": "transformers/pytorch_utils.py",
        "shim_sha256": sha256(shim),
        "target_sha256_after_patch": sha256(target.read_bytes()),
    }
    args.manifest.parent.mkdir(parents=True, exist_ok=True)
    args.manifest.write_text(
        json.dumps(manifest, indent=2, sort_keys=True) + "\n", encoding="utf-8"
    )
    print(f"SHIM_OK {manifest['shim_sha256']}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

