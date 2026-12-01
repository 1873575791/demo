import hashlib
import importlib.util
import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location("sync_release", Path(__file__).parents[2] / "deploy/sync_release.py")
deploy = importlib.util.module_from_spec(spec)
spec.loader.exec_module(deploy)


class DeploymentTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        root = Path(self.temp.name).resolve()
        self.base, self.state = root / "app", root / "state"
        (self.base / "releases/legacy").mkdir(parents=True)
        self.legacy = self.base / "releases/legacy"
        (self.base / "current").symlink_to(self.legacy)
        self.state.mkdir()
        self.release_env = root / "release.env"
        self.release_env.write_text("VPN_RELEASE=legacy\n")
        self.source, self.revision = "a" * 40, "b" * 40
        self.files = {"web/index.html": b"<html>zml-proxy</html>", "web/static/js/main.js": b"console.log('fixture');", "backend/server.py": b"# fixture", "backend/configure_admin.py": b"# fixture"}
        self.manifest = None
        self.patches = [patch.object(deploy, "BASE", self.base), patch.object(deploy, "STATE", self.state), patch.object(deploy, "REPO", self.state / "release.git"), patch.object(deploy, "RELEASE_ENV", self.release_env), patch.object(deploy, "git", self.git), patch.object(deploy.subprocess, "run")]
        for p in self.patches:
            p.start()

    def tearDown(self):
        for p in reversed(self.patches):
            p.stop()
        self.temp.cleanup()

    def git(self, *args):
        if args[0] in {"init", "fetch"}:
            return b""
        if args[0] == "rev-parse":
            return self.revision.encode()
        if args[0] == "ls-tree":
            return b"\0".join(b"100644 blob deadbeef\t" + p.encode() for p in list(self.files) + ["SOURCE_COMMIT", "SHA256SUMS"]) + b"\0"
        if args[0] == "show":
            name = args[1].split(":", 1)[1]
            if name == "SOURCE_COMMIT":
                return self.source.encode()
            if name == "SHA256SUMS":
                return self.manifest or ("\n".join(hashlib.sha256(data).hexdigest() + "  " + p for p, data in self.files.items()) + "\n").encode()
            return self.files[name]
        raise AssertionError(args)

    def test_success_is_atomic_and_readable_under_private_umask(self):
        old = os.umask(0o077)
        try:
            with patch.object(deploy, "health", return_value=True):
                deploy.sync()
        finally:
            os.umask(old)
        current = (self.base / "current").resolve()
        self.assertEqual(current, self.base / "releases" / self.source)
        self.assertEqual((current / "web/static/js").stat().st_mode & 0o777, 0o755)
        self.assertEqual((current / "backend/server.py").stat().st_mode & 0o777, 0o644)
        self.assertEqual(json.loads((self.state / "installed.json").read_text())["source"], self.source)

    def test_failed_health_restores_previous_code_and_revision(self):
        with patch.object(deploy, "health", return_value=False):
            with self.assertRaises(RuntimeError):
                deploy.sync()
        self.assertEqual((self.base / "current").resolve(), self.legacy)
        self.assertEqual(self.release_env.read_text(), "VPN_RELEASE=legacy\n")
        self.assertFalse((self.state / "installed.json").exists())

    def test_manifest_tampering_does_not_activate(self):
        self.manifest = ("0" * 64 + "  web/index.html\n").encode()
        with self.assertRaises(ValueError):
            deploy.sync()
        self.assertEqual((self.base / "current").resolve(), self.legacy)

    def test_path_traversal_rejected_before_writing(self):
        self.files["web/../../credentials.json"] = b"invalid"
        with self.assertRaises(ValueError):
            deploy.sync()
        self.assertEqual((self.base / "current").resolve(), self.legacy)


if __name__ == "__main__":
    unittest.main()
