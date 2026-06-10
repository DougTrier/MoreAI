import importlib.util
import json
import sys
import tempfile
import unittest
import uuid
from pathlib import Path

from fastapi.testclient import TestClient


ROOT = Path(__file__).resolve().parents[1]
THREED_SERVER = ROOT / "threed_server.py"
AUTH_HEADER = {"X-More-AI-Token": "fixture-token"}


def load_threed_server(token: str = "fixture-token"):
    module_name = f"threed_lod_fixture_{uuid.uuid4().hex}"
    spec = importlib.util.spec_from_file_location(module_name, THREED_SERVER)
    if spec is None or spec.loader is None:
        raise RuntimeError("Cannot load threed_server.py fixture")
    module = importlib.util.module_from_spec(spec)
    old_argv = sys.argv[:]
    try:
        sys.argv.extend(["--token", token])
        spec.loader.exec_module(module)
    finally:
        sys.argv = old_argv
    return module


def parse_sse_events(response_text: str) -> list[dict]:
    events: list[dict] = []
    for line in response_text.splitlines():
        if line.startswith("data: "):
            events.append(json.loads(line[len("data: "):]))
    return events


class ThreeDLodContractTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.module = load_threed_server()

    def post_generate_lods(self, mesh_path: str, job_id: str, output_dir: Path) -> list[dict]:
        self.module.OUTPUT_DIR = output_dir
        response = TestClient(self.module.app).post(
            "/generate_lods",
            json={"mesh_path": mesh_path, "job_id": job_id},
            headers=AUTH_HEADER,
        )
        self.assertEqual(response.status_code, 200)
        return parse_sse_events(response.text)

    def test_sidecar_requires_session_token(self):
        client = TestClient(self.module.app)
        self.assertEqual(client.get("/").status_code, 401)
        self.assertEqual(
            client.get("/", headers={"X-More-AI-Token": "old-token"}).status_code,
            401,
        )
        self.assertEqual(client.get("/", headers=AUTH_HEADER).status_code, 200)

    def test_missing_mesh_reports_unavailable_without_success(self):
        with tempfile.TemporaryDirectory() as td:
            events = self.post_generate_lods(
                str(Path(td) / "missing.glb"),
                "missing_mesh",
                Path(td) / "out",
            )

        self.assertGreaterEqual(len(events), 2)
        final = events[-1]
        self.assertEqual(final["status"], "error")
        self.assertEqual(final["mode"], "unavailable")
        self.assertFalse(final["success"])
        self.assertFalse(final["production_ready"])
        self.assertFalse(final["lod_generation_available"])
        self.assertFalse(final["collision_generation_available"])

    def test_valid_mesh_returns_demo_source_copy_not_production_success(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            source = root / "source.glb"
            output_dir = root / "out"
            output_dir.mkdir()
            source.write_bytes(b"fixture glb bytes")

            events = self.post_generate_lods(str(source), "valid_mesh", output_dir)
            final = events[-1]

            lod0_path = Path(final["lod0_path"])
            self.assertTrue(lod0_path.exists())
            self.assertEqual(lod0_path.read_bytes(), source.read_bytes())
            self.assertFalse((output_dir / "valid_mesh_collision.glb").exists())

        self.assertEqual(final["status"], "done")
        self.assertEqual(final["mode"], "demo")
        self.assertFalse(final["success"])
        self.assertFalse(final["production_ready"])
        self.assertTrue(final["lod0_available"])
        self.assertEqual(final["lod0_mode"], "source_copy_demo")
        self.assertFalse(final["lod0_production_ready"])
        self.assertIsNone(final["collision_path"])
        self.assertFalse(final["collision_available"])
        self.assertEqual(final["collision_mode"], "unavailable")
        self.assertFalse(final["collision_generation_available"])

    def test_demo_and_unavailable_events_are_explicit(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            source = root / "source.glb"
            output_dir = root / "out"
            output_dir.mkdir()
            source.write_bytes(b"fixture glb bytes")

            events = self.post_generate_lods(str(source), "event_modes", output_dir)

        self.assertTrue(any(event.get("mode") == "demo" for event in events))
        self.assertTrue(any(event.get("mode") == "unavailable" for event in events))
        self.assertTrue(all(event.get("production_ready") is not True for event in events))

    def test_production_ready_flags_are_false_for_every_artifact(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            source = root / "source.glb"
            output_dir = root / "out"
            output_dir.mkdir()
            source.write_bytes(b"fixture glb bytes")

            final = self.post_generate_lods(str(source), "production_flags", output_dir)[-1]

        for artifact in final["artifacts"].values():
            self.assertFalse(artifact["production_ready"])
        self.assertEqual(final["artifacts"]["lod0"]["availability"], "source_copy_demo")
        self.assertEqual(final["artifacts"]["collision"]["availability"], "unavailable")

    def test_lod_function_does_not_expose_production_success_or_collision_copy(self):
        source = THREED_SERVER.read_text(encoding="utf-8")
        start = source.index("async def generate_lods_stream")
        end = source.index("@app.post(\"/generate_lods\")", start)
        body = source[start:end]

        self.assertNotIn('"success": True', body)
        self.assertNotIn("collision_path = str(", body)
        self.assertNotIn("shutil.copy2(str(src), collision_path)", body)
        self.assertIn('"collision_path": None', body)
        self.assertIn('"production_ready": False', body)


if __name__ == "__main__":
    unittest.main()
