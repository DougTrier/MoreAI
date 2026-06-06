import importlib.util
import sys
import unittest
import uuid
from pathlib import Path
from typing import Optional

from fastapi.testclient import TestClient


ROOT = Path(__file__).resolve().parents[1]
BEE_SERVER = ROOT / "bee_server.py"


def load_bee_server(token: Optional[str]):
    module_name = f"bee_server_auth_fixture_{uuid.uuid4().hex}"
    old_argv = sys.argv[:]
    sys.argv = ["bee_server.py"]
    if token is not None:
        sys.argv.extend(["--token", token])
    try:
        spec = importlib.util.spec_from_file_location(module_name, BEE_SERVER)
        if spec is None or spec.loader is None:
            raise RuntimeError("Cannot load bee_server.py fixture")
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        return module
    finally:
        sys.argv = old_argv


class BeeServerAuthTests(unittest.TestCase):
    def test_valid_session_token_allows_health(self):
        module = load_bee_server("fixture-token")
        response = TestClient(module.app).get(
            "/health",
            headers={"X-More-AI-Token": "fixture-token"},
        )
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["status"], "ok")

    def test_missing_token_is_rejected(self):
        module = load_bee_server("fixture-token")
        response = TestClient(module.app).get("/health")
        self.assertEqual(response.status_code, 401)
        self.assertIn("Missing", response.text)

    def test_stale_token_is_rejected(self):
        module = load_bee_server("current-token")
        response = TestClient(module.app).get(
            "/health",
            headers={"X-More-AI-Token": "old-token"},
        )
        self.assertEqual(response.status_code, 401)
        self.assertIn("Invalid or stale", response.text)

    def test_server_without_launch_token_fails_closed(self):
        module = load_bee_server(None)
        response = TestClient(module.app).get("/health")
        self.assertEqual(response.status_code, 503)
        self.assertIn("auth token is not configured", response.text)


if __name__ == "__main__":
    unittest.main()
