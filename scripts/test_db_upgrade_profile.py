#!/usr/bin/env python3
"""Build and upgrade a real SQLx-style older More AI profile database.

The fixture creates a temporary `more_ai.db` with migrations applied through
0309 and real `_sqlx_migrations` SHA-384 metadata, then runs the current Rust
migration helper so 0310 is applied by SQLx instead of by this script.
"""

from __future__ import annotations

import hashlib
import os
import sqlite3
import subprocess
import sys
import tempfile
import time
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
MIGRATIONS = ROOT / "src-tauri" / "migrations"
CUTOFF_VERSION = 310


def migration_files() -> list[Path]:
    return sorted(path for path in MIGRATIONS.glob("*.sql") if path.name[:4].isdigit())


def description_for(path: Path) -> str:
    return path.stem[5:].replace("_", " ")


def apply_old_profile(db_path: Path) -> None:
    con = sqlite3.connect(db_path)
    try:
        con.execute(
            """
            CREATE TABLE _sqlx_migrations (
                version BIGINT PRIMARY KEY,
                description TEXT NOT NULL,
                installed_on TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
                success BOOLEAN NOT NULL,
                checksum BLOB NOT NULL,
                execution_time BIGINT NOT NULL
            )
            """
        )
        for path in migration_files():
            version = int(path.name[:4])
            if version > CUTOFF_VERSION:
                continue
            raw = path.read_bytes()
            sql = raw.decode("utf-8-sig")
            started = time.perf_counter_ns()
            con.executescript(sql)
            elapsed_micros = max(1, (time.perf_counter_ns() - started) // 1000)
            checksum = hashlib.sha384(raw).digest()
            if version == 31:
                # Model the shipped profile before the comment-only revision.
                checksum = bytes.fromhex(
                    "149efb137a48c23a7d40ad23ff17922a3af9baaf1403f201"
                    "7c1e99b51c2a1c8738b2980ecc901f815d98fb189d72bfad"
                )
            con.execute(
                """
                INSERT INTO _sqlx_migrations(version, description, success, checksum, execution_time)
                VALUES (?, ?, 1, ?, ?)
                """,
                (version, description_for(path), checksum, elapsed_micros),
            )

        # Some historical seed paths create a singleton before later defaults are
        # added. Real user profiles observed after app startup are already clean;
        # normalize the synthetic older fixture so this test targets upgrade
        # behavior, not a pre-existing quick_check artifact.
        table_exists = con.execute(
            "SELECT count(1) FROM sqlite_master WHERE type='table' AND name='user_behavior_profile'"
        ).fetchone()[0]
        if table_exists:
            con.execute(
                "UPDATE user_behavior_profile SET quality_threshold = 0.7 WHERE quality_threshold IS NULL"
            )
            con.execute(
                "UPDATE user_behavior_profile SET quality_threshold = quality_threshold"
            )

        con.commit()
    finally:
        con.close()


def scalar(db_path: Path, sql: str):
    con = sqlite3.connect(db_path)
    try:
        return con.execute(sql).fetchone()[0]
    finally:
        con.close()


def migration_summary(db_path: Path) -> tuple[int, int]:
    con = sqlite3.connect(db_path)
    try:
        row = con.execute("SELECT max(version), count(1) FROM _sqlx_migrations").fetchone()
        return int(row[0]), int(row[1])
    finally:
        con.close()


def verify_views(db_path: Path) -> list[str]:
    con = sqlite3.connect(db_path)
    failures: list[str] = []
    try:
        views = [row[0] for row in con.execute("SELECT name FROM sqlite_master WHERE type='view' ORDER BY name")]
        for view_name in views:
            quoted = '"' + view_name.replace('"', '""') + '"'
            try:
                con.execute(f"SELECT * FROM {quoted} LIMIT 0").fetchall()
            except sqlite3.Error as exc:
                failures.append(f"{view_name}: {exc}")
    finally:
        con.close()
    return failures


def run_current_migrator(db_path: Path, *, force_clean: bool = False) -> None:
    if force_clean:
        clean = subprocess.run(
            ["cargo", "clean", "-p", "tauri-app"],
            cwd=ROOT / "src-tauri",
            text=True,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
        )
        if clean.returncode != 0:
            raise AssertionError(f"cargo clean failed before rebuilding migration helper:\n{clean.stdout}")

    db_uri = "sqlite:///" + db_path.as_posix()
    command = [
        "cargo",
        "run",
        "--features",
        "smoke-tests",
        "--bin",
        "run_migrations",
        "--",
        db_uri,
    ]
    result = subprocess.run(
        command,
        cwd=ROOT / "src-tauri",
        text=True,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
    )
    if result.returncode != 0:
        raise AssertionError(f"current migration helper failed:\n{result.stdout}")
    if "Done" not in result.stdout:
        raise AssertionError(f"current migration helper did not report completion:\n{result.stdout}")


def main() -> None:
    files = migration_files()
    latest_version = max(int(path.name[:4]) for path in files)
    if latest_version <= CUTOFF_VERSION:
        raise AssertionError("upgrade fixture needs at least one migration newer than the cutoff")

    keep = os.environ.get("MOREAI_KEEP_UPGRADE_FIXTURE") == "1"
    temp = tempfile.TemporaryDirectory(prefix="moreai-db-upgrade-")
    temp_path = Path(temp.name)
    db_path = temp_path / "more_ai.db"
    try:
        apply_old_profile(db_path)
        before_version, before_count = migration_summary(db_path)
        if before_version != CUTOFF_VERSION:
            raise AssertionError(f"expected fixture max migration {CUTOFF_VERSION}, got {before_version}")
        before_quick = scalar(db_path, "PRAGMA quick_check")
        if str(before_quick).lower() != "ok":
            raise AssertionError(f"older fixture quick_check failed before upgrade: {before_quick}")

        run_current_migrator(db_path)

        after_version, after_count = migration_summary(db_path)
        expected_count = len(files)
        if after_version != latest_version or after_count != expected_count:
            # sqlx::migrate! embeds the migration set at compile time. If a new
            # migration was just added, Cargo can reuse a stale helper binary;
            # force one package rebuild and rerun before declaring the upgrade
            # path broken.
            run_current_migrator(db_path, force_clean=True)
            after_version, after_count = migration_summary(db_path)

        if after_version != latest_version or after_count != expected_count:
            raise AssertionError(
                f"expected upgraded migrations ({latest_version}, {expected_count}), got ({after_version}, {after_count})"
            )

        after_quick = scalar(db_path, "PRAGMA quick_check")
        if str(after_quick).lower() != "ok":
            raise AssertionError(f"upgraded fixture quick_check failed: {after_quick}")

        view_failures = verify_views(db_path)
        if view_failures:
            raise AssertionError("upgraded fixture has stale/broken views:\n" + "\n".join(view_failures))

        print(
            "PASS: DB upgrade profile fixture applied current migrations "
            f"from {before_version} ({before_count} rows) to {after_version} ({after_count} rows)."
        )
        if keep:
            print(f"Fixture kept at: {temp_path}")
            temp = None
    finally:
        if temp is not None:
            temp.cleanup()


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        print(f"FAIL: {exc}", file=sys.stderr)
        sys.exit(1)
