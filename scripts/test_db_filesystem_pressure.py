#!/usr/bin/env python3
"""Exercise real SQLite lock/readonly/WAL behavior for DB Health.

This is intentionally not a mocked DB test. It uses Python's stdlib sqlite3
against a temporary on-disk database so Windows file locking and SQLite error
messages participate in the check. The Rust DB health command owns the actual
in-app reporting; this fixture proves the filesystem pressure cases it
classifies are reproducible without touching user app-data files.
"""

from __future__ import annotations

import os
import re
import sqlite3
import tempfile
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
DB_HEALTH_RS = ROOT / "src-tauri" / "src" / "commands" / "db_health.rs"


def assert_source(pattern: str, message: str) -> None:
    source = DB_HEALTH_RS.read_text(encoding="utf-8")
    if not re.search(pattern, source, flags=re.IGNORECASE | re.DOTALL):
        raise AssertionError(message)


def open_db(path: Path, *, timeout: float = 1.0, readonly: bool = False) -> sqlite3.Connection:
    if readonly:
        uri_path = path.as_posix().replace("?", "%3f").replace("#", "%23")
        return sqlite3.connect(f"file:{uri_path}?mode=ro", timeout=timeout, uri=True, isolation_level=None)
    return sqlite3.connect(path, timeout=timeout, isolation_level=None)


def write_probe(path: Path) -> None:
    conn = open_db(path)
    try:
        conn.execute("BEGIN IMMEDIATE")
        conn.execute("ROLLBACK")
    finally:
        conn.close()


def expect_operational_error(path: Path, statement: str, expected: tuple[str, ...], *, readonly: bool = False) -> str:
    conn = open_db(path, timeout=0.1, readonly=readonly)
    try:
        conn.execute(statement)
    except sqlite3.OperationalError as exc:
        detail = str(exc).lower()
        if not any(token in detail for token in expected):
            raise AssertionError(f"expected one of {expected!r} in SQLite error {detail!r}")
        return detail
    finally:
        conn.close()
    raise AssertionError(f"expected SQLite OperationalError for {statement!r}")


def main() -> None:
    assert_source(r"detail\.contains\(\"disk i/o\"\).*3338.*access denied", "DB health must classify disk I/O/access-denied symptoms")
    assert_source(r"detail\.contains\(\"locked\"\).*detail\.contains\(\"busy\"\)", "DB health must classify locked/busy symptoms")
    assert_source(r"detail\.contains\(\"readonly\"\).*wal\.exists.*shm\.exists", "DB health must classify readonly and WAL/SHM sidecar symptoms")
    assert_source(r"Controlled Folder Access", "DB health must guide Controlled Folder Access/security software repairs")

    with tempfile.TemporaryDirectory(prefix="moreai-db-pressure-") as raw_dir:
        temp_dir = Path(raw_dir)
        db_path = temp_dir / "more_ai.db"

        seed = open_db(db_path)
        try:
            journal_mode = seed.execute("PRAGMA journal_mode=WAL").fetchone()[0].lower()
            if journal_mode != "wal":
                raise AssertionError(f"expected WAL journal mode, got {journal_mode!r}")
            seed.execute("CREATE TABLE probe(id INTEGER PRIMARY KEY, value TEXT NOT NULL)")
            seed.execute("INSERT INTO probe(value) VALUES ('ok')")
            seed.commit()

            quick_check = seed.execute("PRAGMA quick_check").fetchone()[0].lower()
            if quick_check != "ok":
                raise AssertionError(f"expected quick_check ok, got {quick_check!r}")

            wal_path = Path(str(db_path) + "-wal")
            shm_path = Path(str(db_path) + "-shm")
            if not wal_path.exists() or not shm_path.exists():
                raise AssertionError("expected WAL and SHM sidecars to exist while the WAL connection is open")

            write_probe(db_path)

            locker = open_db(db_path, timeout=0.1)
            try:
                locker.execute("BEGIN IMMEDIATE")
                locked_detail = expect_operational_error(db_path, "BEGIN IMMEDIATE", ("locked", "busy"))
                if "locked" not in locked_detail and "busy" not in locked_detail:
                    raise AssertionError(f"unexpected lock detail {locked_detail!r}")
            finally:
                locker.execute("ROLLBACK")
                locker.close()

            readonly_detail = expect_operational_error(
                db_path,
                "CREATE TABLE readonly_probe(id INTEGER)",
                ("readonly", "read-only", "attempt to write"),
                readonly=True,
            )
            if "write" not in readonly_detail and "readonly" not in readonly_detail and "read-only" not in readonly_detail:
                raise AssertionError(f"unexpected readonly detail {readonly_detail!r}")
        finally:
            seed.close()

        for sidecar in (Path(str(db_path) + "-wal"), Path(str(db_path) + "-shm")):
            if sidecar.exists():
                os.chmod(sidecar, 0o666)

    print("PASS: DB filesystem pressure fixture covered real WAL, locked/busy, and readonly SQLite behavior.")


if __name__ == "__main__":
    main()
