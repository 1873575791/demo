import importlib.util
import io
import json
import os
import sqlite3
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

spec = importlib.util.spec_from_file_location("console_server", Path(__file__).parents[1] / "server.py")
server = importlib.util.module_from_spec(spec)
spec.loader.exec_module(server)


class ConsoleTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.password = "fixture-password-only"
        cls.encoded = server.hash_password(cls.password)

    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        self.env = patch.dict(os.environ, {
            "VPN_DATA_DIR": str(self.root / "runtime"),
            "VPN_BASE_URL": "https://console.example",
            "VPN_WEB_ROOT": str(self.root / "web"),
            "VPN_ADMIN_PASSWORD_HASH": self.encoded,
            "VPN_HY2_STATS_URL": "",
            "VPN_XRAY_STATS_SERVER": "",
        })
        self.env.start()
        server.initialize()
        (self.root / "runtime" / "client.yaml").write_text("proxies: []\n")
        (self.root / "web").mkdir()
        (self.root / "web" / "index.html").write_text("<html>zml-proxy</html>")
        self.cookie = ""

    def tearDown(self):
        self.env.stop()
        self.temp.cleanup()

    def call(self, path, method="GET", data=None, origin="https://console.example", csrf=None, cookie=None, raw=None):
        body = raw if raw is not None else json.dumps(data or {}).encode()
        env = {"PATH_INFO": path, "REQUEST_METHOD": method, "CONTENT_LENGTH": str(len(body)),
               "CONTENT_TYPE": "application/json", "wsgi.input": io.BytesIO(body),
               "HTTP_ORIGIN": origin, "REMOTE_ADDR": "127.0.0.1", "HTTP_COOKIE": self.cookie if cookie is None else cookie}
        if csrf:
            env["HTTP_X_CSRF_TOKEN"] = csrf
        result = {}
        def start(status, headers):
            result.update(status=int(status.split()[0]), headers=dict(headers))
        result["body"] = b"".join(server.application(env, start))
        return result

    def login(self):
        r = self.call("/api/session", "POST", {"username": server.ADMIN_USERNAME, "password": self.password})
        self.assertEqual(r["status"], 200)
        self.cookie = r["headers"]["Set-Cookie"].split(";")[0]
        return json.loads(r["body"])

    def test_login_sets_protected_cookie_and_survives_refresh(self):
        state = self.login()
        self.assertIn("csrf", state)
        r = self.call("/api/state")
        self.assertEqual(r["status"], 200)
        self.assertEqual(json.loads(r["body"])["subscriptionUrl"], state["subscriptionUrl"])

    def test_cookie_security_flags(self):
        r = self.call("/api/session", "POST", {"username": server.ADMIN_USERNAME, "password": self.password})
        for flag in ["HttpOnly", "SameSite=Strict", "Secure", "Max-Age=14400"]:
            self.assertIn(flag, r["headers"]["Set-Cookie"])

    def test_additional_admin_preserves_primary_session_and_subscription(self):
        primary = self.login()
        primary_cookie = self.cookie
        name, password = "18000000001", "secondary-fixture-password"
        accounts = self.root / "runtime" / "admin-accounts.json"
        accounts.write_text(json.dumps({name: server.hash_password(password)}))
        bad = self.call("/api/session", "POST", {"username": name, "password": self.password})
        self.assertEqual(bad["status"], 401)
        result = self.call("/api/session", "POST", {"username": name, "password": password})
        self.assertEqual(result["status"], 200)
        second = json.loads(result["body"])
        second_cookie = result["headers"]["Set-Cookie"].split(";")[0]
        self.assertEqual(second["username"], name)
        self.assertEqual(second["subscriptionUrl"], primary["subscriptionUrl"])
        self.assertEqual(self.call("/api/state", cookie=primary_cookie)["status"], 200)
        state = self.call("/api/state", cookie=second_cookie)
        self.assertEqual(json.loads(state["body"])["username"], name)
        self.assertEqual(self.call("/api/logout", "POST", {}, csrf=primary["csrf"], cookie=second_cookie)["status"], 403)
        accounts.write_text(json.dumps({name: server.hash_password("rotated-fixture-password")}))
        self.assertEqual(self.call("/api/state", cookie=second_cookie)["status"], 401)
        self.assertEqual(self.call("/api/state", cookie=primary_cookie)["status"], 200)
        accounts.unlink()
        self.assertEqual(self.call("/api/session", "POST", {"username": name, "password": password})["status"], 401)

    def test_additional_accounts_cannot_override_primary(self):
        accounts = self.root / "runtime" / "admin-accounts.json"
        accounts.write_text(json.dumps({server.ADMIN_USERNAME: server.hash_password("override-fixture-password")}))
        self.login()
        accounts.write_text("malformed")
        self.assertEqual(self.call("/api/state")["status"], 200)

    def test_usage_requires_admin_and_supports_unconfigured_nodes(self):
        with patch.object(server, "subscription_usage", wraps=server.subscription_usage) as usage:
            self.assertEqual(self.call("/api/usage")["status"], 401)
            usage.assert_not_called()
        self.login()
        result = self.call("/api/usage")
        self.assertEqual(result["status"], 200)
        self.assertEqual(json.loads(result["body"])["sources"], [])

    def test_usage_reads_only_the_subscription_accounts(self):
        self.login()
        node_env = {
            "VPN_HY2_STATS_URL": "http://127.0.0.1:9999",
            "VPN_HY2_STATS_ID": "fixture-hy2",
            "VPN_HY2_STATS_SECRET": "fixture-secret",
            "VPN_XRAY_STATS_SERVER": "127.0.0.1:10085",
            "VPN_XRAY_STATS_EMAIL": "fixture-xray",
        }
        xray_online = {"stat": {"name": "user>>>fixture-xray>>>online"}}
        xray_traffic = {"stat": [
            {"name": "user>>>unrelated>>>traffic>>>uplink", "value": "999"},
            {"name": "user>>>fixture-xray>>>traffic>>>uplink", "value": "1024"},
            {"name": "user>>>fixture-xray>>>traffic>>>downlink", "value": "2048"},
        ]}
        xray_results = [subprocess.CompletedProcess([], 0, stdout=json.dumps(data).encode())
                        for data in (xray_online, xray_traffic)]
        with patch.dict(os.environ, node_env), \
             patch.object(server, "hysteria_stats", side_effect=[
                 {"fixture-hy2": 2, "other": 99},
                 {"fixture-hy2": {"tx": 512, "rx": 4096}, "other": {"tx": 9999, "rx": 0}},
             ]) as hysteria, \
             patch.object(server.subprocess, "run", side_effect=xray_results) as xray:
            result = self.call("/api/usage")

        self.assertEqual(result["status"], 200)
        self.assertEqual(json.loads(result["body"])["sources"], [
            {"protocol": "hysteria2", "onlineCount": 2, "uploadBytes": 512, "downloadBytes": 4096},
            {"protocol": "xray", "onlineCount": 0, "uploadBytes": 1024, "downloadBytes": 2048},
        ])
        self.assertEqual([call.args[1] for call in hysteria.call_args_list], ["/online", "/traffic"])
        self.assertTrue(all("-reset" not in call.args[0] for call in xray.call_args_list))
        self.assertNotIn(b"fixture-secret", result["body"])

    def test_usage_distinguishes_zero_from_unavailable(self):
        self.login()
        with patch.dict(os.environ, {
            "VPN_HY2_STATS_URL": "http://127.0.0.1:9999",
            "VPN_HY2_STATS_ID": "fixture-hy2",
            "VPN_HY2_STATS_SECRET": "fixture-secret",
        }), patch.object(server, "hysteria_stats", side_effect=[{}, None]):
            result = self.call("/api/usage")
        self.assertEqual(json.loads(result["body"])["sources"], [
            {"protocol": "hysteria2", "onlineCount": 0, "uploadBytes": None, "downloadBytes": None},
        ])

    def test_wrong_username_or_password_and_old_key_rejected(self):
        for data in [{"username": "other", "password": self.password}, {"username": server.ADMIN_USERNAME, "password": "incorrect"}, {"key": "old-admin-key"}, {"username": "管理员", "password": self.password}]:
            self.assertEqual(self.call("/api/session", "POST", data)["status"], 401)

    def test_origin_and_csrf_required_for_mutations(self):
        self.assertEqual(self.call("/api/session", "POST", {}, origin="https://other.example")["status"], 403)
        state = self.login()
        self.assertEqual(self.call("/api/reset", "POST", {"confirm": True})["status"], 403)
        self.assertEqual(self.call("/api/reset", "POST", {}, csrf=state["csrf"])["status"], 400)

    def test_reset_revokes_only_old_subscription_url(self):
        state = self.login()
        old = state["subscriptionUrl"].removeprefix("https://console.example")
        self.assertEqual(self.call(old)["status"], 200)
        r = self.call("/api/reset", "POST", {"confirm": True}, csrf=state["csrf"])
        new = json.loads(r["body"])
        self.assertEqual(new["version"], state["version"] + 1)
        self.assertEqual(self.call(old)["status"], 404)
        current = new["subscriptionUrl"].removeprefix("https://console.example")
        downloaded = self.call(current)
        self.assertEqual(downloaded["status"], 200)
        self.assertEqual(downloaded["body"], b"proxies: []\n")
        self.assertIn("zml-proxy", downloaded["headers"]["Content-Disposition"])

    def test_logout_and_password_change_revoke_sessions(self):
        state = self.login()
        self.assertEqual(self.call("/api/logout", "POST", {}, csrf=state["csrf"])["status"], 200)
        self.assertEqual(self.call("/api/state")["status"], 401)
        self.login()
        with patch.dict(os.environ, {"VPN_ADMIN_PASSWORD_HASH": server.hash_password("different-fixture-password")}):
            self.assertEqual(self.call("/api/state")["status"], 401)

    def test_missing_password_configuration_fails_closed(self):
        with patch.dict(os.environ, {"VPN_ADMIN_PASSWORD_HASH": ""}):
            self.assertEqual(self.call("/api/session", "POST", {})["status"], 503)
            self.assertEqual(self.call("/api/state")["status"], 401)

    def test_login_rate_limit_persists_across_calls(self):
        for _ in range(8):
            self.assertEqual(self.call("/api/session", "POST", {"username": server.ADMIN_USERNAME, "password": "wrong"})["status"], 401)
        server.initialize()
        self.assertEqual(self.call("/api/session", "POST", {"username": server.ADMIN_USERNAME, "password": self.password})["status"], 429)

    def test_database_migration_preserves_token_and_blocks_legacy_session(self):
        with server.connect() as db:
            old = dict(db.execute("SELECT * FROM state WHERE id=1").fetchone())
            db.execute("DROP TABLE sessions")
            db.execute("CREATE TABLE sessions(hash TEXT PRIMARY KEY,csrf TEXT NOT NULL,expires INTEGER NOT NULL)")
            db.execute("INSERT INTO sessions VALUES(?,?,?)", (server.digest("legacy-session"), "legacy-csrf", 9999999999))
        server.initialize()
        with server.connect() as db:
            self.assertEqual(dict(db.execute("SELECT * FROM state WHERE id=1").fetchone()), old)
        self.assertEqual(self.call("/api/state", cookie="vpn_session=legacy-session")["status"], 401)

    def test_static_routes_and_private_files(self):
        for path in ["/", "/login", "/subscription", "/markdown", "/examples/regular"]:
            self.assertEqual(self.call(path)["status"], 200)
        self.assertEqual(self.call("/static/../../server.py")["status"], 404)
        self.assertEqual(self.call("/api/state")["status"], 401)
        self.assertNotIn(b"subscriptionUrl", self.call("/")["body"])

    def test_malformed_body_and_password_hash_validation(self):
        self.assertEqual(self.call("/api/session", "POST", raw=b"not-json")["status"], 400)
        self.assertFalse(server.verify_password(self.password, "invalid"))
        self.assertFalse(server.verify_password(self.password, self.encoded.replace("600000", "1")))
        self.assertTrue(server.verify_password(self.password, self.encoded))


if __name__ == "__main__":
    unittest.main()
