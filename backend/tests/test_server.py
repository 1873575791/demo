import asyncio
import base64
import importlib.util
import io
import json
import os
import sqlite3
import struct
import subprocess
import tempfile
import unittest
import zipfile
import zlib
from pathlib import Path
from threading import Barrier
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch
from urllib.parse import urlencode

spec = importlib.util.spec_from_file_location("console_server", Path(__file__).parents[1] / "server.py")
server = importlib.util.module_from_spec(spec)
spec.loader.exec_module(server)


def png_pixel(color):
    def chunk(kind, data):
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))

    return (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", 1, 1, 8, 2, 0, 0, 0))
            + chunk(b"IDAT", zlib.compress(b"\x00" + color)) + chunk(b"IEND", b""))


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
            "VPN_OSS_BUCKET": "",
            "VPN_OSS_REGION": "",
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

    def call(self, path, method="GET", data=None, origin="https://console.example", csrf=None, cookie=None,
             raw=None, content_type="application/json", query="", handler=server.application, if_none_match=None):
        body = raw if raw is not None else json.dumps(data or {}).encode()
        env = {"PATH_INFO": path, "QUERY_STRING": query, "REQUEST_METHOD": method, "CONTENT_LENGTH": str(len(body)),
               "CONTENT_TYPE": content_type, "wsgi.input": io.BytesIO(body),
               "HTTP_ORIGIN": origin, "REMOTE_ADDR": "127.0.0.1", "HTTP_COOKIE": self.cookie if cookie is None else cookie}
        if csrf:
            env["HTTP_X_CSRF_TOKEN"] = csrf
        if if_none_match is not None:
            env["HTTP_IF_NONE_MATCH"] = if_none_match
        result = {}
        def start(status, headers):
            result.update(status=int(status.split()[0]), headers=dict(headers))
        result["body"] = b"".join(handler(env, start))
        return result

    def login(self):
        r = self.call("/api/session", "POST", {"username": server.ADMIN_USERNAME, "password": self.password})
        self.assertEqual(r["status"], 200)
        self.cookie = r["headers"]["Set-Cookie"].split(";")[0]
        return json.loads(r["body"])

    def test_login_sets_protected_cookie_and_survives_refresh(self):
        for path in ("/api/user", "/api/subscription"):
            self.assertEqual(self.call(path)["status"], 401)
        profile = self.login()
        self.assertEqual(set(profile), {"csrf", "username", "avatarUrl", "role"})
        self.assertEqual(profile["role"], "admin")
        self.assertEqual(json.loads(self.call("/api/user")["body"]), profile)
        subscription = json.loads(self.call("/api/subscription")["body"])
        self.assertIn("subscriptionUrl", subscription)
        self.assertTrue({"username", "csrf", "avatarUrl"}.isdisjoint(subscription))
        self.assertEqual(json.loads(self.call("/api/state")["body"]), subscription)

    def test_role_changes_apply_to_existing_sessions_and_protect_admin_apis(self):
        username = "18000000001"
        (self.root / "runtime" / "admin-accounts.json").write_text(json.dumps({username: self.encoded}))
        admin = self.login()
        signed_in = self.call("/api/session", "POST", {"username": username, "password": self.password})
        cookie = signed_in["headers"]["Set-Cookie"].split(";")[0]
        csrf = json.loads(signed_in["body"])["csrf"]
        users = self.call("/api/users")
        self.assertEqual(json.loads(users["body"]), {"users": [
            {"username": username, "role": "admin"}, {"username": server.ADMIN_USERNAME, "role": "admin"},
        ]})

        path = "/api/users/role"
        demote = {"username": username, "role": "teacher"}
        self.assertEqual(self.call(path, "POST", demote)["status"], 403)
        self.assertEqual(self.call(path, "POST", {**demote, "role": "other"}, csrf=admin["csrf"])["status"], 400)
        self.assertEqual(self.call(path, "POST", demote, csrf=admin["csrf"])["status"], 200)
        server.initialize()
        self.assertEqual(json.loads(self.call("/api/user", cookie=cookie)["body"])["role"], "teacher")
        self.assertEqual(json.loads(self.call("/api/session", "POST", {
            "username": username, "password": self.password,
        })["body"])["role"], "teacher")
        for endpoint in ("/api/users", "/api/state", "/api/subscription", "/api/usage", "/api/chat/messages"):
            self.assertEqual(self.call(endpoint, cookie=cookie)["status"], 403)
        for endpoint in (path, "/api/reset", "/api/chat/messages"):
            self.assertEqual(self.call(endpoint, "POST", demote, cookie=cookie, csrf=csrf)["status"], 403)
        self.assertFalse(server.usage_socket_session(cookie))
        self.assertIsNone(server.chat_socket_page(cookie, None))
        self.assertEqual(self.call(path, "POST", {**demote, "username": server.ADMIN_USERNAME}, csrf=admin["csrf"])["status"], 409)

        self.assertEqual(self.call(path, "POST", {**demote, "role": "admin"}, csrf=admin["csrf"])["status"], 200)
        self.assertEqual(self.call("/api/users", cookie=cookie)["status"], 200)

    def test_teacher_and_admin_share_roster_and_attendance_permissions(self):
        username = "18000000001"
        (self.root / "runtime" / "admin-accounts.json").write_text(json.dumps({username: self.encoded}))
        admin = self.login()
        self.assertEqual(self.call("/api/users/role", "POST", {"username": username, "role": "teacher"},
                                   csrf=admin["csrf"])["status"], 200)
        signed_in = self.call("/api/session", "POST", {"username": username, "password": self.password})
        profile = json.loads(signed_in["body"])
        self.assertEqual(profile["role"], "teacher")
        teacher = {"cookie": signed_in["headers"]["Set-Cookie"].split(";")[0], "csrf": profile["csrf"]}
        roster, attendance = "/api/students", "/api/attendance"
        info = {"name": "张三", "className": "一班"}
        self.assertEqual(self.call(roster, cookie="")["status"], 401)
        self.assertEqual(self.call(roster, "POST", info, cookie=teacher["cookie"])["status"], 403)
        self.assertEqual(self.call(roster, "POST", info, **teacher)["status"], 400)
        for name in ("一班", "二班"):
            self.assertEqual(self.call("/api/students/classes", "POST", {"name": name}, **teacher)["status"], 200)
        self.assertEqual(self.call(roster, "POST", {**info, "className": ""}, **teacher)["status"], 400)
        saved = self.call(roster, "POST", info, **teacher)
        self.assertEqual(saved["status"], 200)
        student = json.loads(saved["body"])
        entry = {"date": "2026-12-03", "studentId": student["id"], "status": "present"}
        self.assertEqual(self.call(attendance, "POST", {**entry, "date": "2026-02-30"}, **teacher)["status"], 400)
        self.assertEqual(self.call(attendance, "POST", entry, **teacher)["status"], 200)
        self.assertEqual(self.call(roster, "POST", {**student, "className": "二班"}, **teacher)["status"], 200)
        for day, status in (("2026-12-03", "present"), ("2026-12-04", None)):
            result = self.call(attendance, query=f"date={day}", **teacher)
            self.assertEqual(json.loads(result["body"]), {"students": [{**student, "className": "二班", "status": status}]})
        self.assertEqual(self.call(attendance, "POST", {**entry, "status": None}, **teacher)["status"], 200)
        result = self.call(attendance, query="date=2026-12-03")
        self.assertIsNone(json.loads(result["body"])["students"][0]["status"])
        self.assertEqual(self.call(attendance, "POST", {**entry, "status": "leave"}, csrf=admin["csrf"])["status"], 200)

        imported = self.call("/api/students/import", "POST", raw="姓名\n李四\n".encode(), content_type="text/csv",
                             query=urlencode({"className": "一班"}), **teacher)
        self.assertEqual(json.loads(imported["body"]), {"count": 1, "alreadyImported": False})
        roster_as_teacher = self.call(roster, **teacher)
        self.assertEqual(roster_as_teacher["status"], 200)
        self.assertEqual(roster_as_teacher["body"], self.call(roster)["body"])
        teacher_attendance = json.loads(self.call(attendance, query="date=2026-12-03", **teacher)["body"])
        self.assertEqual([(row["name"], row["status"]) for row in teacher_attendance["students"]],
                         [("张三", "leave"), ("李四", None)])

        delete = "/api/students/classes/delete"
        self.assertEqual(self.call(delete, "POST", {"name": "二班"}, cookie=teacher["cookie"])["status"], 403)
        removed = self.call(delete, "POST", {"name": "二班"}, **teacher)
        self.assertEqual(json.loads(removed["body"]), {"name": "二班", "unassignedCount": 1})
        server.initialize()
        self.assertEqual(json.loads(self.call(roster, **teacher)["body"])["classes"], ["一班"])
        previous_student = json.loads(self.call(attendance, query="date=2026-12-03", **teacher)["body"])["students"][0]
        self.assertEqual(previous_student, {**student, "className": "", "status": "leave"})
        self.assertEqual(self.call(roster, "POST", {"name": "王五", "className": "二班"}, **teacher)["status"], 400)
        self.assertEqual(self.call(delete, "POST", {"name": "一班"}, csrf=admin["csrf"])["status"], 200)

    def test_student_class_migration_preserves_assigned_and_unassigned_students(self):
        with server.connect() as db:
            db.execute("DROP TABLE students")
            db.execute("CREATE TABLE students (id INTEGER PRIMARY KEY, name TEXT NOT NULL, class_name TEXT NOT NULL)")
            db.executemany("INSERT INTO students(name,class_name) VALUES(?,?)", [("王五", "三班"), ("李四", ""), ("赵六", "三班")])
        server.initialize()
        self.login()
        roster = json.loads(self.call("/api/students")["body"])
        self.assertEqual(roster["classes"], ["三班"])
        self.assertEqual([(student["name"], student["className"]) for student in roster["students"]],
                         [("王五", "三班"), ("李四", ""), ("赵六", "三班")])

    def test_both_roles_can_delete_students_without_losing_attendance(self):
        username = "18000000001"
        (self.root / "runtime" / "admin-accounts.json").write_text(json.dumps({username: self.encoded}))
        admin = {"csrf": self.login()["csrf"]}
        self.assertEqual(self.call("/api/users/role", "POST", {"username": username, "role": "teacher"}, **admin)["status"], 200)
        signed_in = self.call("/api/session", "POST", {"username": username, "password": self.password})
        teacher = {"cookie": signed_in["headers"]["Set-Cookie"].split(";")[0], "csrf": json.loads(signed_in["body"])["csrf"]}
        self.assertEqual(self.call("/api/students/classes", "POST", {"name": "一班"}, **teacher)["status"], 200)
        for actor, name in ((admin, "张三"), (teacher, "李四")):
            with self.subTest(name=name):
                saved = self.call("/api/students", "POST", {"name": name, "className": "一班"}, **actor)
                student = json.loads(saved["body"])
                entry = {"date": "2026-12-03", "studentId": student["id"], "status": "present"}
                self.assertEqual(self.call("/api/attendance", "POST", entry, **actor)["status"], 200)
                payload = {"id": student["id"]}
                self.assertEqual(self.call("/api/students/delete", "POST", payload)["status"], 403)
                for _ in range(2):
                    self.assertEqual(self.call("/api/students/delete", "POST", payload, **actor)["status"], 200)
                self.assertEqual(json.loads(self.call("/api/students", **actor)["body"])["students"], [])
                self.assertEqual(json.loads(self.call("/api/attendance", query="date=2026-12-04", **actor)["body"])["students"], [])
                self.assertEqual(self.call("/api/attendance", "POST", {**entry, "date": "2026-12-04"}, **actor)["status"], 404)

        self.assertEqual(self.call("/api/students/classes/delete", "POST", {"name": "一班"}, **teacher)["status"], 200)
        server.initialize()
        self.assertEqual(json.loads(self.call("/api/students", **teacher)["body"])["classes"], [])
        past = json.loads(self.call("/api/attendance", query="date=2026-12-03", **teacher)["body"])["students"]
        self.assertEqual([(row["name"], row["className"], row["status"], row["deleted"]) for row in past],
                         [("张三", "一班", "present", True), ("李四", "一班", "present", True)])

    def test_student_csv_import_is_atomic_and_safe_to_retry(self):
        admin = self.login()
        csrf = admin["csrf"]
        path = "/api/students/import"
        query = urlencode({"className": "一班"})
        payload = "姓名,备注\r\n张三,\"有,逗号\"\r\n李四,\r\n".encode("utf-8-sig")
        options = {"content_type": "text/csv", "query": query}
        self.assertEqual(self.call(path, "POST", raw=payload, csrf=csrf, **options)["status"], 400)
        self.assertEqual(self.call("/api/students/classes", "POST", {"name": "一班"}, csrf=csrf)["status"], 200)
        self.assertEqual(self.call("/api/students/classes", "POST", {"name": " 一班 "}, csrf=csrf)["status"], 409)
        self.assertEqual(self.call(path, "POST", raw=payload, **options)["status"], 403)

        invalid = "姓名,备注\n王五,\n,缺少姓名\n".encode()
        result = self.call(path, "POST", raw=invalid, csrf=csrf, **options)
        self.assertEqual(result["status"], 400)
        self.assertIn("第 3 行", json.loads(result["body"])["error"])
        self.assertEqual(json.loads(self.call("/api/students")["body"])["students"], [])

        for is_retry in (False, True):
            result = self.call(path, "POST", raw=payload, csrf=csrf, **options)
            self.assertEqual(result["status"], 200)
            self.assertEqual(json.loads(result["body"]), {"count": 2, "alreadyImported": is_retry})
        students = json.loads(self.call("/api/students")["body"])["students"]
        self.assertEqual([(row["name"], row["className"]) for row in students], [("张三", "一班"), ("李四", "一班")])

    def test_student_excel_import_reads_first_worksheet_and_name_column(self):
        csrf = self.login()["csrf"]
        self.call("/api/students/classes", "POST", {"name": "二班"}, csrf=csrf)
        workbook = io.BytesIO()
        with zipfile.ZipFile(workbook, "w") as archive:
            archive.writestr("xl/workbook.xml", '<workbook xmlns:r="rel"><sheets><sheet r:id="r7"/><sheet r:id="r1"/></sheets></workbook>')
            archive.writestr("xl/_rels/workbook.xml.rels", '<Relationships>'
                             '<Relationship Id="r7" Target="/xl/worksheets/sheet7.xml"/>'
                             '<Relationship Id="r1" Target="worksheets/sheet1.xml"/>'
                             '<Relationship Id="r2" Type="test/sharedStrings" Target="sharedStrings.xml"/></Relationships>')
            archive.writestr("xl/sharedStrings.xml", '<sst><si><t>姓名</t></si><si><r><t>张</t></r><r><t>三</t></r></si></sst>')
            archive.writestr("xl/worksheets/sheet7.xml", '<worksheet><sheetData>'
                             '<row r="1"><c r="B1" t="s"><v>0</v></c></row>'
                             '<row r="2"><c r="B2" t="s"><v>1</v></c></row>'
                             '<row r="3"><c r="B3" t="inlineStr"><is><t>李四</t></is></c></row>'
                             '</sheetData></worksheet>')
        path, query = "/api/students/import", urlencode({"className": "二班"})
        result = self.call(path, "POST", raw=workbook.getvalue(), content_type=server.XLSX_CONTENT_TYPE, query=query, csrf=csrf)
        self.assertEqual(result["status"], 200)
        self.assertEqual(json.loads(result["body"])["count"], 2)
        self.assertEqual([row["name"] for row in json.loads(self.call("/api/students")["body"])["students"]], ["张三", "李四"])
        result = self.call(path, "POST", raw=b"not a spreadsheet", content_type=server.XLSX_CONTENT_TYPE, query=query, csrf=csrf)
        self.assertEqual(result["status"], 400)

    def test_chunked_import_stays_under_gateway_body_cap_and_is_idempotent(self):
        csrf = self.login()["csrf"]
        self.assertEqual(self.call("/api/students/classes", "POST", {"name": "一班"}, csrf=csrf)["status"], 200)
        payload = ("姓名\n" + "".join(f"学生{i:04d}\n" for i in range(400))).encode()
        started = self.call("/api/students/import/start", "POST",
                            {"className": "一班", "size": len(payload), "kind": "csv"}, csrf=csrf)
        self.assertEqual(started["status"], 200)
        session = json.loads(started["body"])
        self.assertEqual(session["chunks"],
                         (len(payload) + server.IMPORT_CHUNK_BYTES - 1) // server.IMPORT_CHUNK_BYTES)
        self.assertGreater(session["chunks"], 1)

        def upload(upload_id):
            for index in range(session["chunks"]):
                part = payload[index * server.IMPORT_CHUNK_BYTES:(index + 1) * server.IMPORT_CHUNK_BYTES]
                request = {"uploadId": upload_id, "index": index, "data": base64.b64encode(part).decode()}
                self.assertLessEqual(len(json.dumps(request).encode()), 4096)
                self.assertEqual(self.call("/api/students/import/chunk", "POST", request, csrf=csrf)["status"], 200)
            return self.call("/api/students/import/finish", "POST", {"uploadId": upload_id}, csrf=csrf)

        finished = upload(session["uploadId"])
        self.assertEqual(json.loads(finished["body"]), {"count": 400, "alreadyImported": False})
        retry = json.loads(self.call("/api/students/import/start", "POST",
                                     {"className": "一班", "size": len(payload), "kind": "csv"}, csrf=csrf)["body"])
        self.assertEqual(json.loads(upload(retry["uploadId"])["body"]), {"count": 400, "alreadyImported": True})
        self.assertEqual(len(json.loads(self.call("/api/students")["body"])["students"]), 400)

    def test_chunked_import_rejects_bad_sessions_and_allows_teachers(self):
        csrf = self.login()["csrf"]
        self.call("/api/students/classes", "POST", {"name": "一班"}, csrf=csrf)
        payload = "姓名\n张三\n".encode()
        started = json.loads(self.call("/api/students/import/start", "POST",
                                       {"className": "一班", "size": len(payload), "kind": "csv"}, csrf=csrf)["body"])
        upload_id = started["uploadId"]
        self.assertEqual(self.call("/api/students/import/finish", "POST", {"uploadId": upload_id}, csrf=csrf)["status"], 400)
        for bad in ({"uploadId": upload_id, "index": 9, "data": "AA=="},
                    {"uploadId": upload_id, "index": 0, "data": "!!!"},
                    {"uploadId": upload_id, "index": 0, "data": base64.b64encode(b"short").decode()},
                    {"uploadId": "missing", "index": 0, "data": "AA=="}):
            self.assertEqual(self.call("/api/students/import/chunk", "POST", bad, csrf=csrf)["status"], 400)
        self.assertEqual(self.call("/api/students/import/start", "POST",
                                   {"className": "一班", "size": server.STUDENT_IMPORT_BYTES + 1, "kind": "csv"},
                                   csrf=csrf)["status"], 400)
        username = "18000000002"
        (self.root / "runtime" / "admin-accounts.json").write_text(json.dumps({username: self.encoded}))
        signed_in = self.call("/api/session", "POST", {"username": username, "password": self.password})
        teacher_cookie = signed_in["headers"]["Set-Cookie"].split(";")[0]
        teacher_csrf = json.loads(signed_in["body"])["csrf"]
        self.assertEqual(self.call("/api/users/role", "POST", {"username": username, "role": "teacher"}, csrf=csrf)["status"], 200)
        teacher_start = self.call("/api/students/import/start", "POST",
                                  {"className": "一班", "size": len(payload), "kind": "csv"},
                                  csrf=teacher_csrf, cookie=teacher_cookie)
        self.assertEqual(teacher_start["status"], 200)
        teacher_id = json.loads(teacher_start["body"])["uploadId"]
        self.assertEqual(self.call("/api/students/import/chunk", "POST",
                                   {"uploadId": teacher_id, "index": 0, "data": base64.b64encode(payload).decode()},
                                   csrf=teacher_csrf, cookie=teacher_cookie)["status"], 200)
        self.assertEqual(json.loads(self.call("/api/students/import/finish", "POST", {"uploadId": teacher_id},
                                              csrf=teacher_csrf, cookie=teacher_cookie)["body"]),
                         {"count": 1, "alreadyImported": False})

    def test_binary_roster_chunks_fit_gateway_and_can_be_retried(self):
        csrf = self.login()["csrf"]
        self.call("/api/students/classes", "POST", {"name": "一班"}, csrf=csrf)
        content = ("姓名\n" + "".join(f"学生{i:04d}\n" for i in range(400))).encode()
        started = self.call("/api/students/import/start", "POST", {
            "className": "一班", "size": len(content), "kind": "csv", "binary": True,
        }, csrf=csrf)
        upload = json.loads(started["body"])
        self.assertTrue(upload["binary"])
        self.assertEqual(upload["chunkBytes"], 4096)
        self.assertEqual(upload["chunks"], 2)

        def send(index, part):
            return self.call("/api/students/import/chunk", "POST", csrf=csrf, raw=part,
                             content_type="application/octet-stream",
                             query=urlencode({"uploadId": upload["uploadId"], "index": index}))

        self.assertEqual(send(0, content[:4097])["status"], 400)
        self.assertEqual(send(1, content[4096:])["status"], 200)
        for _ in range(2):
            self.assertEqual(json.loads(send(0, content[:4096])["body"]), {"ok": True})
        result = self.call("/api/students/import/finish", "POST", {"uploadId": upload["uploadId"]}, csrf=csrf)
        self.assertEqual(json.loads(result["body"]), {"count": 400, "alreadyImported": False})
        self.assertEqual(send(0, content[:4096])["status"], 400)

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
        self.assertEqual(self.call("/api/subscription", cookie=primary_cookie)["body"],
                         self.call("/api/subscription", cookie=second_cookie)["body"])
        profile = self.call("/api/user", cookie=second_cookie)
        self.assertEqual(json.loads(profile["body"])["username"], name)
        self.assertEqual(self.call("/api/logout", "POST", {}, csrf=primary["csrf"], cookie=second_cookie)["status"], 403)
        accounts.write_text(json.dumps({name: server.hash_password("rotated-fixture-password")}))
        self.assertEqual(self.call("/api/state", cookie=second_cookie)["status"], 401)
        self.assertEqual(self.call("/api/state", cookie=primary_cookie)["status"], 200)
        accounts.unlink()
        self.assertEqual(self.call("/api/session", "POST", {"username": name, "password": password})["status"], 401)

    def test_admin_chat_is_shared_private_and_persistent(self):
        path = "/api/chat/messages"
        client_id = "a" * 32
        self.assertEqual(self.call(path)["status"], 401)
        self.assertEqual(self.call(path, "POST", {"text": "你好", "clientId": client_id})["status"], 401)

        primary = self.login()
        username = "18000000001"
        (self.root / "runtime" / "admin-accounts.json").write_text(json.dumps({username: self.encoded}))
        login = self.call("/api/session", "POST", {"username": username, "password": self.password})
        self.assertEqual(login["status"], 200)
        other_cookie = login["headers"]["Set-Cookie"].split(";")[0]
        other_csrf = json.loads(login["body"])["csrf"]

        payload = {"text": "  你好\n<em>保留原文</em>  ", "clientId": client_id, "username": username}
        self.assertEqual(self.call(path, "POST", payload)["status"], 403)
        self.assertEqual(self.call(path, "POST", payload, csrf=primary["csrf"], origin="https://other.example")["status"], 403)
        for invalid in ("   ", "中" * 501):
            self.assertEqual(self.call(path, "POST", {**payload, "text": invalid}, csrf=primary["csrf"])["status"], 400)
        sent = self.call(path, "POST", payload, csrf=primary["csrf"])
        self.assertEqual(sent["status"], 200)
        first = json.loads(sent["body"])
        self.assertTrue(first["own"])
        self.assertNotEqual(first["sender"], "180****0001")
        self.assertEqual(first["text"], "你好\n<em>保留原文</em>")
        retry = self.call(path, "POST", payload, csrf=primary["csrf"])
        self.assertEqual(json.loads(retry["body"]), first)
        reply = self.call(path, "POST", {"text": "收到", "clientId": client_id}, csrf=other_csrf, cookie=other_cookie)
        self.assertEqual(reply["status"], 200)
        second = json.loads(reply["body"])

        server.initialize()
        with patch.object(server, "CHAT_PAGE_SIZE", 1):
            recent = json.loads(self.call(path, cookie=other_cookie)["body"])
            self.assertEqual(recent, {"messages": [second], "hasMore": True})
            earlier = self.call(path, cookie=other_cookie, query=f"before={second['id']}")
            self.assertEqual(json.loads(earlier["body"]), {"messages": [{**first, "own": False}], "hasMore": False})
            self.assertNotIn(server.ADMIN_USERNAME.encode(), earlier["body"])
            newer = json.loads(self.call(path, query=f"after={first['id']}")["body"])
            self.assertEqual(newer, {"messages": [{**second, "own": False}], "hasMore": False})
            self.assertEqual(self.call(path, query="after=1&before=2")["status"], 400)

    def test_chat_websocket_pushes_saved_messages_and_resumes_from_cursor(self):
        profile = self.login()
        origin = "https://console.example"
        http_path = "/api/chat/messages"
        socket_path = "/api/chat/ws"

        async def http_adapter(scope, receive, send):
            event = await receive()
            reply = self.call(scope["path"], "POST", raw=event["body"], csrf=profile["csrf"])
            await send({"type": "http.response.start", "status": reply["status"]})

        async def exercise(app):
            valid_headers = [(b"origin", origin.encode()), (b"cookie", self.cookie.encode())]
            for headers, query in ((valid_headers[:1], b""), (valid_headers[1:], b""),
                                   (valid_headers, b"before=1")):
                rejected = AsyncMock()
                await app({"type": "websocket", "path": socket_path, "headers": headers, "query_string": query},
                          AsyncMock(return_value={"type": "websocket.connect"}), rejected)
                rejected.assert_awaited_once_with({"type": "websocket.close", "code": 1008})

            async def socket(query=b""):
                incoming, outgoing = asyncio.Queue(), asyncio.Queue()
                await incoming.put({"type": "websocket.connect"})
                scope = {"type": "websocket", "path": socket_path, "headers": valid_headers, "query_string": query}
                connection = asyncio.create_task(app(scope, incoming.get, outgoing.put))
                self.assertEqual(await asyncio.wait_for(outgoing.get(), timeout=1), {"type": "websocket.accept"})
                return incoming, outgoing, connection

            async def read_page(outgoing):
                event = await asyncio.wait_for(outgoing.get(), timeout=1)
                self.assertEqual(event["type"], "websocket.send")
                return json.loads(event["text"])["messages"]

            async def post(text, client_id, **attachment):
                body = json.dumps({"text": text, "clientId": client_id, **attachment}).encode()
                send = AsyncMock()
                await app({"type": "http", "path": http_path, "method": "POST"},
                          AsyncMock(return_value={"type": "http.request", "body": body}), send)
                send.assert_awaited_once_with({"type": "http.response.start", "status": 200})

            incoming, outgoing, connection = await socket()
            self.assertEqual(await read_page(outgoing), [])
            await post("第一条", "a" * 32)
            first = (await read_page(outgoing))[0]
            self.assertEqual(first["text"], "第一条")
            images = [png_pixel(b"\x10\x20\x30"), png_pixel(b"\x40\x50\x60")]
            attachments = []
            for image in images:
                started = self.call("/api/chat/images/start", "POST", {
                    "size": len(image), "contentType": "image/png",
                }, csrf=profile["csrf"])
                upload_id = json.loads(started["body"])["uploadId"]
                attachments.append({"uploadId": upload_id, "position": 0})
            payload = {"text": "", "clientId": "d" * 32, "attachments": attachments}
            for index, (image, attachment) in enumerate(zip(images, attachments)):
                chunk = self.call("/api/chat/images/chunk", "POST", raw=image, content_type="application/octet-stream",
                                  query=f"uploadId={attachment['uploadId']}&index=0", csrf=profile["csrf"])
                self.assertEqual(chunk["status"], 200)
                if index == 0:
                    self.assertEqual(self.call(http_path, "POST", payload, csrf=profile["csrf"])["status"], 409)
                    history = self.call(http_path, query=f"after={first['id']}")
                    self.assertEqual(json.loads(history["body"]), {"messages": [], "hasMore": False})
            await post("", "d" * 32, attachments=attachments)
            picture = (await read_page(outgoing))[0]
            self.assertEqual(picture["text"], "")
            url = f"/api/chat/images/{picture['id']}"
            self.assertEqual(picture["images"], [
                {"url": url, "width": 1, "height": 1, "position": 0},
                {"url": url + "/1", "width": 1, "height": 1, "position": 0},
            ])
            self.assertEqual(json.loads(self.call(http_path, "POST", payload, csrf=profile["csrf"])["body"]), picture)
            history = self.call(http_path, query=f"after={first['id']}")
            self.assertEqual(json.loads(history["body"]), {"messages": [picture], "hasMore": False})
            self.assertEqual([self.call(item["url"])["body"] for item in picture["images"]], images)
            await incoming.put({"type": "websocket.disconnect"})
            await asyncio.wait_for(connection, timeout=1)

            await post("第二条", "b" * 32)
            await post("第三条", "c" * 32)
            with patch.object(server, "CHAT_PAGE_SIZE", 1):
                incoming, outgoing, connection = await socket(f"after={picture['id']}".encode())
                self.assertEqual((await read_page(outgoing))[0]["text"], "第二条")
                self.assertEqual((await read_page(outgoing))[0]["text"], "第三条")
                await incoming.put({"type": "websocket.disconnect"})
                await asyncio.wait_for(connection, timeout=1)

        adapter = SimpleNamespace(WSGIMiddleware=lambda application: http_adapter)
        with patch.dict("sys.modules", {"a2wsgi": adapter}):
            asyncio.run(exercise(server.create_asgi_app()))

    def test_chat_image_chunks_are_scoped_and_published_once(self):
        profile = self.login()
        other_login = self.call("/api/session", "POST", {"username": server.ADMIN_USERNAME, "password": self.password})
        other_cookie = other_login["headers"]["Set-Cookie"].split(";")[0]
        other_csrf = json.loads(other_login["body"])["csrf"]
        png = png_pixel(b"\x10\x20\x30")
        note = b"Comment\0" + b"a" * 4096
        image = png[:33] + struct.pack(">I", len(note)) + b"tEXt" + note + struct.pack(">I", zlib.crc32(b"tEXt" + note)) + png[33:]
        upload = self.call("/api/chat/images/start", "POST", {
            "size": len(image), "contentType": "image/png",
        }, csrf=profile["csrf"])
        self.assertEqual(upload["status"], 200)
        upload_id = json.loads(upload["body"])["uploadId"]
        path = "/api/chat/messages"
        payload = {"text": " 截图📌说明 ", "clientId": "a" * 32, "uploadId": upload_id, "imagePosition": 4}
        self.assertEqual(self.call(path, "POST", payload, csrf=profile["csrf"])["status"], 409)
        self.assertEqual(self.call(path, "POST", payload, cookie=other_cookie, csrf=other_csrf)["status"], 409)

        def chunk(index, data, csrf=profile["csrf"], cookie=None):
            return self.call("/api/chat/images/chunk", "POST", raw=data, content_type="application/octet-stream",
                             query=f"uploadId={upload_id}&index={index}", csrf=csrf, cookie=cookie)["status"]

        self.assertEqual(chunk(0, image[:4097]), 400)
        self.assertEqual(chunk(0, image[:4096], csrf=None), 403)
        self.assertEqual(chunk(0, image[:4096], csrf=other_csrf, cookie=other_cookie), 409)
        self.assertEqual(chunk(1, image[4096:]), 200)
        self.assertEqual(chunk(0, image[:4096]), 200)
        self.assertEqual(chunk(0, image[:4096]), 200)
        sent = self.call(path, "POST", payload, csrf=profile["csrf"])
        self.assertEqual(sent["status"], 200)
        message = json.loads(sent["body"])
        self.assertEqual(message["text"], "截图📌说明")
        self.assertEqual(message["image"]["position"], 3)
        self.assertEqual(self.call(path, "POST", payload, csrf=profile["csrf"])["body"], sent["body"])
        self.assertEqual(chunk(0, image[:4096]), 409)

        server.initialize()
        self.assertEqual(json.loads(self.call(path)["body"]), {"messages": [message], "hasMore": False})
        url = message["image"]["url"]
        self.assertEqual(self.call(url, cookie="")["status"], 401)
        downloaded = self.call(url, cookie=other_cookie)
        self.assertEqual(downloaded["headers"]["Content-Type"], "image/png")
        self.assertEqual(downloaded["body"], image)
        etag = downloaded["headers"]["ETag"]
        unchanged = self.call(url, cookie=other_cookie, if_none_match='"other", W/' + etag)
        self.assertEqual(unchanged["status"], 304)
        self.assertEqual(unchanged["body"], b"")
        self.assertEqual(unchanged["headers"]["Cache-Control"], "private, no-cache")
        self.assertEqual(unchanged["headers"]["Vary"], "Cookie")
        self.assertEqual(self.call(url, cookie="", if_none_match=etag)["status"], 401)
        with server.connect() as db:
            db.execute("INSERT OR REPLACE INTO user_roles VALUES(?, 'teacher')", (server.ADMIN_USERNAME,))
        self.assertEqual(self.call(url, if_none_match=etag)["status"], 403)

    def test_chat_image_migration_preserves_single_image_history_and_urls(self):
        self.login()
        image = png_pixel(b"\x10\x20\x30")
        with server.connect() as db:
            db.execute("DROP TABLE admin_chat_images")
            db.execute("""CREATE TABLE admin_chat_images (
                message_id INTEGER PRIMARY KEY, content_type TEXT NOT NULL,
                width INTEGER NOT NULL, height INTEGER NOT NULL, image BLOB NOT NULL, text_position INTEGER)""")
            db.execute("INSERT INTO admin_chat_messages VALUES(1, ?, ?, '前后', 1)", (server.ADMIN_USERNAME, "a" * 32))
            db.execute("INSERT INTO admin_chat_images VALUES(1, 'image/png', 1, 1, ?, 1)", (image,))
        server.initialize()
        server.initialize()
        message = json.loads(self.call("/api/chat/messages")["body"])["messages"][0]
        self.assertEqual(message["image"], {"url": "/api/chat/images/1", "width": 1, "height": 1, "position": 1})
        url = message["image"]["url"]
        downloaded = self.call(url)
        self.assertEqual(downloaded["body"], image)
        self.assertEqual(self.call(url, if_none_match=downloaded["headers"]["ETag"])["status"], 304)

    def test_avatar_replacement_is_persistent_and_scoped_to_the_signed_in_admin(self):
        path = "/api/user/avatar"
        first_image = png_pixel(b"\xaa\xbb\xcc")
        replacement = base64.b64decode(
            "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJ"
            "C4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAA"
            "AP/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AP//Z"
        )
        self.assertEqual(self.call(path)["status"], 401)
        self.assertEqual(self.call(path, "POST", raw=first_image, content_type="image/png")["status"], 401)
        primary = self.login()
        self.assertIsNone(primary["avatarUrl"])
        self.assertEqual(self.call(path)["status"], 404)
        upload = {"csrf": primary["csrf"], "content_type": "image/png"}
        self.assertEqual(self.call(path, "POST", raw=first_image, content_type="image/png")["status"], 403)
        self.assertEqual(self.call(path, "POST", raw=first_image, origin="https://other.example", **upload)["status"], 403)
        self.assertEqual(self.call(path, "POST", raw=b"invalid image", **upload)["status"], 400)
        self.assertEqual(self.call(path, "POST", raw=b"x" * (server.MAX_AVATAR_BYTES + 1), **upload)["status"], 413)
        self.assertEqual(self.call(path, "POST", raw=replacement, **upload)["status"], 400)
        oversized = bytearray(replacement)
        struct.pack_into(">H", oversized, oversized.index(b"\xff\xc0") + 7, server.MAX_AVATAR_SIZE + 1)
        jpeg_upload = {"csrf": primary["csrf"], "content_type": "image/jpeg"}
        self.assertEqual(self.call(path, "POST", raw=oversized, **jpeg_upload)["status"], 400)

        created = json.loads(self.call(path, "POST", raw=first_image, **upload)["body"])
        first = self.call(path)
        self.assertEqual(first["headers"]["Content-Type"], "image/png")
        old_etag = first["headers"]["ETag"]
        self.assertEqual(self.call(path, if_none_match=old_etag)["status"], 304)
        updated = json.loads(self.call(path, "POST", raw=replacement, **jpeg_upload)["body"])
        self.assertNotEqual(created["avatarUrl"], updated["avatarUrl"])
        refreshed = self.call(path, if_none_match=old_etag)
        self.assertEqual(refreshed["headers"]["Content-Type"], "image/jpeg")
        self.assertEqual(refreshed["body"], replacement)
        server.initialize()
        self.assertEqual(self.login()["avatarUrl"], updated["avatarUrl"])

        name = "18000000001"
        (self.root / "runtime" / "admin-accounts.json").write_text(json.dumps({name: self.encoded}))
        result = self.call("/api/session", "POST", {"username": name, "password": self.password})
        second = json.loads(result["body"])
        second_cookie = result["headers"]["Set-Cookie"].split(";")[0]
        self.assertIsNone(second["avatarUrl"])
        self.assertEqual(self.call(path, cookie=second_cookie)["status"], 404)
        self.assertEqual(self.call(path, "POST", raw=first_image, cookie=second_cookie,
                                   csrf=second["csrf"], content_type="image/png")["status"], 200)
        self.assertEqual(self.call(path, cookie=second_cookie, if_none_match=old_etag)["body"], first_image)
        self.assertEqual(self.call(path)["body"], replacement)

    def test_oss_upload_checks_session_and_keeps_existing_avatar_until_confirmation(self):
        path = "/api/user/avatar"
        avatar = png_pixel(b"\x11\x22\x33")
        profile = self.login()
        local = self.call(path, "POST", raw=avatar, content_type="image/png", csrf=profile["csrf"])
        self.assertEqual(local["status"], 200)
        original = json.loads(local["body"])["avatarUrl"]
        config = {
            "VPN_OSS_BUCKET": "fixture-avatars", "VPN_OSS_REGION": "cn-hangzhou",
            "VPN_OSS_DOMAIN": "avatars.example.test",
            "ALIBABA_CLOUD_ACCESS_KEY_ID": "fixture-id", "ALIBABA_CLOUD_ACCESS_KEY_SECRET": "fixture-secret",
            "ALIBABA_CLOUD_SECURITY_TOKEN": "fixture-token",
        }
        objects = {}

        def object_request(method, key, body=None):
            if method == "GET":
                return objects.get(key)
            if method == "PUT":
                objects[key] = body
            if method == "DELETE":
                objects.pop(key, None)

        with patch.dict(os.environ, config), \
             patch.object(server.OssAvatarStorage, "object_request", side_effect=object_request) as oss_request:
            origin = "https://avatars.example.test"
            csp = self.call("/login")["headers"]["Content-Security-Policy"]
            self.assertIn(f"connect-src 'self' {origin};", csp)
            self.assertEqual(json.loads(self.call("/api/user")["body"])["avatarUpload"], "oss")
            self.assertEqual(self.call(path, "POST", raw=avatar, content_type="image/png", csrf=profile["csrf"])["status"], 409)
            self.assertEqual(self.call(path + "/upload", "POST", {}, cookie="")["status"], 401)
            self.assertEqual(self.call(path + "/upload", "POST", {})["status"], 403)
            issued = self.call(path + "/upload", "POST", {}, csrf=profile["csrf"])
            self.assertEqual(issued["status"], 200)
            form = json.loads(issued["body"])
            self.assertEqual(form["url"], origin + "/")
            fields = form["fields"]
            policy = json.loads(base64.b64decode(fields["policy"]))
            self.assertIn(["eq", "$key", fields["key"]], policy["conditions"])
            self.assertIn(["eq", "$content-type", "image/png"], policy["conditions"])
            self.assertIn(["content-length-range", 1, server.MAX_AVATAR_BYTES], policy["conditions"])
            self.assertNotIn(profile["username"], fields["key"])
            self.assertNotIn(b"fixture-secret", issued["body"])
            complete = {"uploadId": form["uploadId"]}

            no_object = self.call(path + "/complete", "POST", complete, csrf=profile["csrf"])
            self.assertEqual(no_object["status"], 409)
            objects[fields["key"]] = b"invalid avatar"
            self.assertEqual(self.call(path + "/complete", "POST", complete, csrf=profile["csrf"])["status"], 400)
            self.assertEqual(json.loads(self.call("/api/user")["body"])["avatarUrl"], original)
            objects[fields["key"]] = avatar

            first_cookie = self.cookie
            second = self.login()
            self.assertEqual(self.call(path + "/complete", "POST", complete, csrf=second["csrf"])["status"], 409)
            self.cookie = first_cookie
            updated = self.call(path + "/complete", "POST", complete, csrf=profile["csrf"])
            self.assertEqual(updated["status"], 200)
            self.assertNotEqual(json.loads(updated["body"])["avatarUrl"], original)
            downloaded = self.call(path)
            self.assertEqual(downloaded["body"], avatar)
            oss_request.reset_mock()
            self.assertEqual(self.call(path, if_none_match=downloaded["headers"]["ETag"])["status"], 304)
            oss_request.assert_not_called()
            self.assertEqual(self.call(path + "/complete", "POST", complete, csrf=profile["csrf"])["body"], updated["body"])

            replacement = png_pixel(b"\xaa\xbb\xcc")
            new_form = json.loads(self.call(path + "/upload", "POST", {}, csrf=profile["csrf"])["body"])
            objects[new_form["fields"]["key"]] = replacement
            update = self.call(path + "/complete", "POST", {"uploadId": new_form["uploadId"]}, csrf=profile["csrf"])
            self.assertEqual(update["status"], 200)
            self.assertEqual(self.call(path)["body"], replacement)
            self.assertEqual([value for key, value in objects.items() if key.startswith("avatars/")], [replacement])
            self.assertEqual(self.call(path + "/complete", "POST", complete, csrf=profile["csrf"])["status"], 409)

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
        concurrent_reads = Barrier(4, timeout=3)

        def read_hysteria(endpoint, path, secret):
            concurrent_reads.wait()
            return {
                "/online": {"fixture-hy2": 2, "other": 99},
                "/traffic": {"fixture-hy2": {"tx": 512, "rx": 4096}, "other": {"tx": 9999, "rx": 0}},
            }[path]

        def run_xray(args, **kwargs):
            concurrent_reads.wait()
            data = {"statsonline": xray_online, "statsquery": xray_traffic}[args[2]]
            return subprocess.CompletedProcess([], 0, stdout=json.dumps(data).encode())

        with patch.dict(os.environ, node_env), \
             patch.object(server, "hysteria_stats", side_effect=read_hysteria) as hysteria, \
             patch.object(server.subprocess, "run", side_effect=run_xray) as xray:
            result = self.call("/api/usage")

        self.assertEqual(result["status"], 200)
        self.assertEqual(json.loads(result["body"])["sources"], [
            {"protocol": "hysteria2", "onlineCount": 2, "uploadBytes": 512, "downloadBytes": 4096},
            {"protocol": "xray", "onlineCount": 0, "uploadBytes": 1024, "downloadBytes": 2048},
        ])
        self.assertCountEqual([call.args[1] for call in hysteria.call_args_list], ["/online", "/traffic"])
        self.assertTrue(all("-reset" not in call.args[0] for call in xray.call_args_list))
        self.assertNotIn(b"fixture-secret", result["body"])

    def test_usage_distinguishes_zero_from_unavailable(self):
        self.login()
        with patch.dict(os.environ, {
            "VPN_HY2_STATS_URL": "http://127.0.0.1:9999",
            "VPN_HY2_STATS_ID": "fixture-hy2",
            "VPN_HY2_STATS_SECRET": "fixture-secret",
        }), patch.object(server, "hysteria_stats", side_effect=lambda _, path, __: {} if path == "/online" else None):
            result = self.call("/api/usage")
        self.assertEqual(json.loads(result["body"])["sources"], [
            {"protocol": "hysteria2", "onlineCount": 0, "uploadBytes": None, "downloadBytes": None},
        ])

    def test_unmapped_identities_still_show_aggregate_device_rows(self):
        self.login()
        with patch.dict(os.environ, {
            "VPN_HY2_STATS_URL": "http://127.0.0.1:9999",
            "VPN_HY2_STATS_ID": "shared-id",
            "VPN_HY2_STATS_SECRET": "fixture-secret",
        }), patch.object(server, "hysteria_stats", side_effect=lambda _, path, __: {
            "/online": {"shared-id": 2}, "/traffic": {"shared-id": {"tx": 1024, "rx": 2048}},
        }[path]):
            body = json.loads(self.call("/api/usage")["body"])
        self.assertEqual(len(body["devices"]), 1)
        body["devices"][0].pop("deviceId")
        self.assertEqual(body["devices"], [
            {"protocol": "hysteria2", "name": None, "ips": [], "online": True,
             "uploadBytes": 1024, "downloadBytes": 2048},
        ])
        self.assertTrue(body["detailsIncomplete"])

    def test_usage_device_traffic_is_attributed_only_to_mapped_identities(self):
        self.login()
        mapping = self.root / "runtime" / "usage-devices.json"
        mapping.write_text(json.dumps({"xray": {"laptop-id": "笔记本", "phone-id": "手机"}}))
        laptop_ip = "2001:db8::1"

        def xray_stats(address, command, argument):
            email = next(email for email in ("laptop-id", "phone-id", "shared-id") if email in argument)
            prefix = f"user>>>{email}>>>"
            if command == "statsonline":
                return {"stat": {"name": prefix + "online", "value": "0" if email == "phone-id" else "1"}}
            if command == "statsonlineiplist":
                self.assertNotEqual(email, "phone-id")
                ip = laptop_ip if email == "laptop-id" else "192.0.2.1"
                return {"name": prefix + "online", "ips": {ip: "1700000000"}}
            return {"stat": [{"name": prefix + "traffic>>>" + direction,
                              "value": "256" if email == "phone-id" else "1024"}
                             for direction in ("uplink", "downlink")]}

        with patch.dict(os.environ, {"VPN_XRAY_STATS_SERVER": "127.0.0.1:10085", "VPN_XRAY_STATS_EMAIL": "shared-id"}), \
             patch.object(server, "xray_stats", side_effect=xray_stats):
            body = json.loads(self.call("/api/usage")["body"])
            laptop_ip = "2001:db8::2"
            mapping.write_text(json.dumps({"xray": {"laptop-id": "工作笔记本", "phone-id": "手机"}}))
            updated_laptop = server.subscription_usage()["devices"][1]
        self.assertEqual(body["sources"], [
            {"protocol": "xray", "onlineCount": 2, "uploadBytes": 2304, "downloadBytes": 2304},
        ])
        device_ids = [device.pop("deviceId") for device in body["devices"]]
        self.assertEqual(len(set(device_ids)), 3)
        self.assertEqual(updated_laptop["deviceId"], device_ids[1])
        self.assertEqual(updated_laptop["ips"], ["2001:db8::2"])
        self.assertEqual(updated_laptop["name"], "工作笔记本")
        self.assertEqual(body["devices"], [
            {"protocol": "xray", "name": None, "ips": ["192.0.2.1"], "online": True,
             "uploadBytes": None, "downloadBytes": None},
            {"protocol": "xray", "name": "笔记本", "ips": ["2001:db8::1"], "online": True,
             "uploadBytes": 1024, "downloadBytes": 1024},
            {"protocol": "xray", "name": "手机", "ips": [], "online": False,
             "uploadBytes": 256, "downloadBytes": 256},
        ])
        self.assertTrue(body["detailsIncomplete"])
        self.assertNotIn("laptop-id", json.dumps(body))

    def test_hysteria_device_traffic_keeps_offline_totals_and_handles_shared_identity(self):
        (self.root / "runtime" / "usage-devices.json").write_text(json.dumps({"hysteria2": {"phone-id": "手机"}}))
        traffic = {"phone-id": {"tx": 0, "rx": 2048}}
        online_counts = iter(({}, {"phone-id": 2}, None))
        with patch.dict(os.environ, {"VPN_HY2_STATS_URL": "http://127.0.0.1:9999", "VPN_HY2_STATS_SECRET": "fixture",
                                     "VPN_HY2_STATS_ID": ""}), patch.object(server, "hysteria_stats",
            side_effect=lambda _, path, __: next(online_counts) if path == "/online" else traffic):
            offline, shared, unavailable = [server.subscription_usage()["devices"][0] for _ in range(3)]

        self.assertEqual(offline["deviceId"], shared["deviceId"])
        self.assertEqual((offline["online"], offline["uploadBytes"], offline["downloadBytes"]), (False, 0, 2048))
        self.assertEqual((shared["online"], shared["uploadBytes"], shared["downloadBytes"]), (True, None, None))
        self.assertEqual((unavailable["online"], unavailable["uploadBytes"], unavailable["downloadBytes"]),
                         (None, 0, 2048))

    def test_usage_http_and_websocket_share_a_snapshot(self):
        self.login()

        def middleware(application):
            async def serve(scope, receive, send):
                reply = await asyncio.to_thread(self.call, scope["path"], cookie=scope["cookie"], handler=application)
                await send(reply)
            return serve

        async def exercise(app):
            async def http(cookie):
                send = AsyncMock()
                await app({"type": "http", "path": "/api/usage", "cookie": cookie}, None, send)
                return send.await_args.args[0]

            async def socket():
                headers = [(b"origin", b"https://console.example"), (b"cookie", self.cookie.encode())]
                receive = AsyncMock(side_effect=[{"type": "websocket.connect"}, {"type": "websocket.disconnect"}])
                send = AsyncMock()
                await app({"type": "websocket", "path": "/api/usage/ws", "headers": headers}, receive, send)
                self.assertEqual(send.await_args_list[0].args[0], {"type": "websocket.accept"})
                return send.await_args_list[1].args[0]["text"]

            reply, message = await asyncio.gather(http(self.cookie), socket())
            self.assertEqual(reply["status"], 200)
            self.assertEqual(json.loads(reply["body"]), {"observedAt": 1})
            self.assertEqual(json.loads(message), {"observedAt": 1})
            self.assertEqual((await http(""))["status"], 401)
            with patch.object(server, "USAGE_INTERVAL", 0):
                self.assertEqual(json.loads((await http(self.cookie))["body"]), {"observedAt": 2})

        adapter = SimpleNamespace(WSGIMiddleware=middleware)
        with patch.dict("sys.modules", {"a2wsgi": adapter}), \
             patch.object(server, "subscription_usage", side_effect=[{"observedAt": 1}, {"observedAt": 2}]) as usage:
            asyncio.run(exercise(server.create_asgi_app()))
        self.assertEqual(usage.call_count, 2)

    def test_usage_socket_checks_origin_and_stops_pushing_after_logout(self):
        profile = self.login()
        snapshots = [json.dumps({"sources": [], "devices": [{"deviceId": "phone", "uploadBytes": value}]})
                     for value in (1024, 2048)]

        async def exercise(origin, cookie, logout=False):
            scope = {"path": "/api/usage/ws", "headers": [(b"origin", origin.encode()), (b"cookie", cookie.encode())]}
            receive = AsyncMock(side_effect=[{"type": "websocket.connect"}, asyncio.TimeoutError(),
                                             {"type": "websocket.disconnect"}])
            snapshot = AsyncMock(side_effect=snapshots)
            events = []

            async def send(event):
                events.append(event)
                if logout and event["type"] == "websocket.send":
                    self.assertEqual(self.call("/api/logout", "POST", csrf=profile["csrf"])["status"], 200)

            await server.usage_socket(scope, receive, send, snapshot)
            return events

        for origin, cookie in [("https://other.example", self.cookie), ("https://console.example", "")]:
            self.assertEqual(asyncio.run(exercise(origin, cookie)), [{"type": "websocket.close", "code": 1008}])
        self.assertEqual(asyncio.run(exercise("https://console.example", self.cookie)), [
            {"type": "websocket.accept"},
            {"type": "websocket.send", "text": snapshots[0]},
            {"type": "websocket.send", "text": snapshots[1]},
        ])
        self.assertEqual(asyncio.run(exercise("https://console.example", self.cookie, logout=True)), [
            {"type": "websocket.accept"}, {"type": "websocket.send", "text": snapshots[0]},
            {"type": "websocket.close", "code": 1008},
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
        profile = self.login()
        state = json.loads(self.call("/api/subscription")["body"])
        old = state["subscriptionUrl"].removeprefix("https://console.example")
        self.assertEqual(self.call(old)["status"], 200)
        r = self.call("/api/reset", "POST", {"confirm": True}, csrf=profile["csrf"])
        new = json.loads(r["body"])
        self.assertEqual(set(new), set(state))
        self.assertEqual(json.loads(self.call("/api/user")["body"]), profile)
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
        for path in ["/", "/login", "/subscription", "/markdown", "/chat", "/users", "/students", "/attendance", "/examples/regular", "/regular"]:
            self.assertEqual(self.call(path)["status"], 200)
        self.assertEqual(self.call("/static/../../server.py")["status"], 404)
        self.assertEqual(self.call("/api/state")["status"], 401)
        self.assertNotIn(b"subscriptionUrl", self.call("/")["body"])

    def test_html_style_nonce_is_unique_and_matches_csp(self):
        (self.root / "web" / "index.html").write_text('<meta name="style-nonce" nonce="__ZML_STYLE_NONCE__">')
        first = self.call("/students")
        policy = first["headers"]["Content-Security-Policy"]
        nonce = policy.split("style-src 'self' 'nonce-", 1)[1].split("'", 1)[0]
        self.assertIn(f'nonce="{nonce}"'.encode(), first["body"])
        self.assertNotIn("unsafe-inline", policy)
        self.assertIn("script-src 'self';", policy)
        self.assertNotIn(nonce, self.call("/students")["headers"]["Content-Security-Policy"])
        self.assertIn("style-src 'self';", self.call("/healthz")["headers"]["Content-Security-Policy"])

    def test_malformed_body_and_password_hash_validation(self):
        self.assertEqual(self.call("/api/session", "POST", raw=b"not-json")["status"], 400)
        self.assertFalse(server.verify_password(self.password, "invalid"))
        self.assertFalse(server.verify_password(self.password, self.encoded.replace("600000", "1")))
        self.assertTrue(server.verify_password(self.password, self.encoded))


if __name__ == "__main__":
    unittest.main()
