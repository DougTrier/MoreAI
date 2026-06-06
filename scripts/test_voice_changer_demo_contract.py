import builtins
import importlib.util
import sys
import unittest
import uuid
from pathlib import Path
from typing import Optional

from fastapi.testclient import TestClient


ROOT = Path(__file__).resolve().parents[1]
VOICE_CHANGER_SERVER = ROOT / "voice_changer_server.py"


def load_voice_changer_server(token: Optional[str]):
    module_name = f"voice_changer_demo_fixture_{uuid.uuid4().hex}"
    old_argv = sys.argv[:]
    sys.argv = ["voice_changer_server.py"]
    if token is not None:
        sys.argv.extend(["--token", token])
    try:
        spec = importlib.util.spec_from_file_location(module_name, VOICE_CHANGER_SERVER)
        if spec is None or spec.loader is None:
            raise RuntimeError("Cannot load voice_changer_server.py fixture")
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        return module
    finally:
        sys.argv = old_argv


class VoiceChangerDemoContractTests(unittest.TestCase):
    def test_health_reports_demo_only_with_valid_token(self):
        module = load_voice_changer_server("fixture-token")
        response = TestClient(module.app).get(
            "/",
            headers={"X-More-AI-Token": "fixture-token"},
        )
        self.assertEqual(response.status_code, 200)
        payload = response.json()
        self.assertEqual(payload["inference_backend"], "unavailable")
        self.assertTrue(payload["demo_mode"])
        self.assertIn("RVC inference is not implemented", payload["inference_note"])
        self.assertIn("No target voice is applied", payload["inference_note"])

    def test_missing_header_is_rejected(self):
        module = load_voice_changer_server("fixture-token")
        response = TestClient(module.app).get("/")
        self.assertEqual(response.status_code, 401)
        self.assertIn("Missing voice changer auth token", response.text)

    def test_stale_header_is_rejected(self):
        module = load_voice_changer_server("current-token")
        response = TestClient(module.app).get(
            "/",
            headers={"X-More-AI-Token": "old-token"},
        )
        self.assertEqual(response.status_code, 401)
        self.assertIn("Invalid or stale voice changer auth token", response.text)

    def test_server_without_launch_token_fails_closed(self):
        module = load_voice_changer_server(None)
        response = TestClient(module.app).get("/")
        self.assertEqual(response.status_code, 503)
        self.assertIn("auth token is not configured", response.text)

    def test_profile_backed_start_is_rejected_before_audio_thread(self):
        module = load_voice_changer_server("fixture-token")
        response = TestClient(module.app).post(
            "/start",
            headers={"X-More-AI-Token": "fixture-token"},
            json={
                "input_device_id": 0,
                "output_device_id": 0,
                "voice_profile_path": "C:/voices/example.wav",
                "preset_voice": "",
            },
        )
        self.assertEqual(response.status_code, 503)
        self.assertIn("RVC inference is not yet implemented", response.text)
        self.assertIn("selected voice", response.text)

    def test_preset_start_is_rejected_before_audio_thread(self):
        module = load_voice_changer_server("fixture-token")
        response = TestClient(module.app).post(
            "/start",
            headers={"X-More-AI-Token": "fixture-token"},
            json={
                "input_device_id": 0,
                "output_device_id": 0,
                "voice_profile_path": "",
                "preset_voice": "robotic",
            },
        )
        self.assertEqual(response.status_code, 503)
        self.assertIn("RVC inference is not yet implemented", response.text)

    def test_device_failure_does_not_return_fake_defaults(self):
        module = load_voice_changer_server("fixture-token")
        original_import = builtins.__import__

        def rejecting_import(name, *args, **kwargs):
            if name == "pyaudio":
                raise RuntimeError("fixture audio device failure")
            return original_import(name, *args, **kwargs)

        builtins.__import__ = rejecting_import
        try:
            response = TestClient(module.app).get(
                "/devices",
                headers={"X-More-AI-Token": "fixture-token"},
            )
        finally:
            builtins.__import__ = original_import

        self.assertEqual(response.status_code, 200)
        payload = response.json()
        self.assertEqual(payload["inputs"], [])
        self.assertEqual(payload["outputs"], [])
        self.assertIn("fixture audio device failure", payload["error"])


if __name__ == "__main__":
    unittest.main()
