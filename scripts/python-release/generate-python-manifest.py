#!/usr/bin/env python3
"""Generate an auditable manifest for an installed embedded Python runtime."""

from __future__ import annotations

import argparse
import hashlib
import importlib
import importlib.metadata as metadata
import json
import platform
from pathlib import Path


def sha256(path: Path) -> str | None:
    if not path.is_file():
        return None
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def distribution_manifest() -> list[dict]:
    packages = []
    for dist in metadata.distributions():
        name = dist.metadata.get("Name", "").strip()
        if not name:
            continue
        record_path = Path(dist.locate_file(f"{dist._path.name}/RECORD"))
        metadata_path = Path(dist.locate_file(f"{dist._path.name}/METADATA"))
        direct_url_path = Path(dist.locate_file(f"{dist._path.name}/direct_url.json"))
        direct_url = None
        if direct_url_path.is_file():
            direct_url = json.loads(direct_url_path.read_text(encoding="utf-8"))
        packages.append(
            {
                "name": name,
                "version": dist.version,
                "metadata_sha256": sha256(metadata_path),
                "record_sha256": sha256(record_path),
                "direct_url": direct_url,
            }
        )
    return sorted(packages, key=lambda item: item["name"].lower())


def verify_imports(matrix: Path, environment: str) -> list[str]:
    data = json.loads(matrix.read_text(encoding="utf-8"))
    modules = data["environments"][environment]["required_imports"]
    failures = []
    for module in modules:
        try:
            importlib.import_module(module)
        except Exception as exc:  # Import smoke test must capture native-load failures too.
            failures.append(f"{module}: {type(exc).__name__}: {exc}")
    return failures


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--output", required=True, type=Path)
    parser.add_argument("--matrix", required=True, type=Path)
    parser.add_argument("--environment", default="embedded")
    args = parser.parse_args()

    packages = distribution_manifest()
    canonical = json.dumps(packages, sort_keys=True, separators=(",", ":")).encode()
    failures = verify_imports(args.matrix, args.environment)
    manifest = {
        "schema_version": 1,
        "environment": args.environment,
        "python_version": platform.python_version(),
        "packages_sha256": hashlib.sha256(canonical).hexdigest(),
        "packages": packages,
        "import_failures": failures,
    }
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(
        json.dumps(manifest, indent=2, sort_keys=True) + "\n", encoding="utf-8"
    )
    if failures:
        for failure in failures:
            print(f"IMPORT_FAIL {failure}")
        return 1
    print(f"PYTHON_MANIFEST_OK packages={len(packages)}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

