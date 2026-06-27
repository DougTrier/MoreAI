#!/usr/bin/env python3
"""Build a throwaway SQLite schema database for SQLx compile-time checks."""

from __future__ import annotations

import sqlite3
import sys
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
MIGRATIONS = ROOT / "src-tauri" / "migrations"


def main() -> None:
    if len(sys.argv) != 2:
        raise SystemExit("usage: prepare_sqlx_schema.py <db-path>")

    db_path = Path(sys.argv[1])
    if not db_path.is_absolute():
        db_path = ROOT / db_path
    db_path.parent.mkdir(parents=True, exist_ok=True)
    if db_path.exists():
        db_path.unlink()

    migrations = sorted(MIGRATIONS.glob("*.sql"))
    if not migrations:
        raise SystemExit(f"no SQL migrations found in {MIGRATIONS}")

    con = sqlite3.connect(db_path)
    try:
        con.execute("PRAGMA foreign_keys = OFF")
        for migration in migrations:
            con.executescript(migration.read_text(encoding="utf-8"))
        con.commit()
    finally:
        con.close()

    print(f"Prepared SQLx schema DB at {db_path} from {len(migrations)} migrations")


if __name__ == "__main__":
    main()
