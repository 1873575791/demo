"""Administrator subscription console. Runtime credentials and VPN data stay off Git."""

import asyncio
import base64
import csv
import hashlib
import hmac
import http.client
import io
import ipaddress
import json
import mimetypes
import os
import posixpath
import re
import secrets
import sqlite3
import struct
import subprocess
import time
import zipfile
import zlib
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager, suppress
from datetime import date, datetime, timezone
from http.cookies import CookieError, SimpleCookie
from pathlib import Path
from threading import Lock
from urllib.parse import parse_qs, quote, urlsplit
from xml.etree import ElementTree

ROOT = Path(__file__).resolve().parent
ADMIN_USERNAME = "18735755791"
ADMIN_ROLE = "admin"
TEACHER_ROLE = "teacher"
USER_ROLES = (ADMIN_ROLE, TEACHER_ROLE)
ATTENDANCE_STATUSES = ("present", "absent", "leave")
STUDENT_IMPORT_BYTES = 1024 * 1024
STUDENT_IMPORT_ROWS = 1000
# The production gateway caps request bodies at 4 KB, so roster files travel as
# base64 chunks whose whole JSON envelope stays under that cap.
IMPORT_CHUNK_BYTES = 2880
IMPORT_BINARY_CHUNK_BYTES = 4096
IMPORT_UPLOAD_TTL = 600
XLSX_CONTENT_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
SHARED_API_PATHS = frozenset({
    "/api/user", "/api/user/avatar", "/api/user/avatar/upload", "/api/user/avatar/complete",
    "/api/logout", "/api/students", "/api/students/delete", "/api/students/classes", "/api/students/classes/delete",
    "/api/students/import", "/api/students/import/start", "/api/students/import/chunk",
    "/api/students/import/finish", "/api/attendance",
})
COOKIE = "vpn_session"
ITERATIONS = 600_000
MAX_AVATAR_BYTES = 512 * 1024
MAX_AVATAR_SIZE = 256
OSS_UPLOAD_TTL = 300
OSS_SIGNATURE_VERSION = "OSS4-HMAC-SHA256"
USAGE_INTERVAL = 1
CHAT_PAGE_SIZE = 50
CHAT_MESSAGE_LIMIT = 500
CHAT_SOCKET_RECHECK = 15
CHAT_IMAGE_BYTES = 5 * 1024 * 1024
CHAT_IMAGES_PER_MESSAGE = 9
CHAT_IMAGE_CHUNK_BYTES = 4096
CHAT_IMAGE_UPLOAD_TTL = 15 * 60
CHAT_IMAGE_TYPES = ("image/png", "image/jpeg", "image/webp")
_oss_role_credentials = None
_usage_stats_pool = ThreadPoolExecutor(max_workers=8, thread_name_prefix="usage-stats")
_accounts_lock = Lock()
_extra_accounts_cache = (None, {}, {})


def digest(value):
    return hashlib.sha256(value.encode()).hexdigest()


def hash_password(password):
    salt = secrets.token_hex(24)
    value = hashlib.pbkdf2_hmac("sha256", password.encode(), bytes.fromhex(salt), ITERATIONS)
    return f"pbkdf2_sha256${ITERATIONS}${salt}${value.hex()}"


def password_hash():
    return os.environ.get("VPN_ADMIN_PASSWORD_HASH", "")


def extra_admin_accounts():
    global _extra_accounts_cache
    try:
        with (settings()[0] / "admin-accounts.json").open(encoding="utf-8") as source:
            stat = os.fstat(source.fileno())
            identity = (stat.st_dev, stat.st_ino, stat.st_size, stat.st_mtime_ns, stat.st_ctime_ns)
            with _accounts_lock:
                cached_identity, accounts, fingerprints = _extra_accounts_cache
                if cached_identity == identity:
                    return accounts, fingerprints
                try:
                    extra = json.load(source)
                except ValueError:
                    extra = {}
                accounts = {name: value for name, value in extra.items()
                            if name.isascii() and name.isdecimal() and len(name) == 11 and name != ADMIN_USERNAME
                            and isinstance(value, str) and value} if isinstance(extra, dict) else {}
                fingerprints = {credential_fingerprint(name, value): name for name, value in accounts.items()}
                _extra_accounts_cache = identity, accounts, fingerprints
                return accounts, fingerprints
    except OSError:
        return {}, {}


def admin_accounts():
    primary = password_hash()
    accounts = {ADMIN_USERNAME: primary} if primary else {}
    accounts.update(extra_admin_accounts()[0])
    return accounts


def credential_fingerprint(username, encoded):
    # Keep existing primary-administrator sessions valid during migration.
    return digest(encoded if username == ADMIN_USERNAME else username + "\0" + encoded)


def verify_password(password, encoded):
    try:
        algorithm, iterations, salt, expected = encoded.split("$")
        if algorithm != "pbkdf2_sha256" or not 600_000 <= int(iterations) <= 2_000_000:
            return False
        value = hashlib.pbkdf2_hmac("sha256", password.encode(), bytes.fromhex(salt), int(iterations))
        return hmac.compare_digest(value.hex(), expected)
    except (ValueError, TypeError):
        return False


def settings():
    return (
        Path(os.environ.get("VPN_DATA_DIR", str(ROOT / "runtime"))),
        os.environ.get("VPN_BASE_URL", "http://localhost:3000").rstrip("/"),
    )


@contextmanager
def connect():
    directory, _ = settings()
    db = sqlite3.connect(directory / "state.sqlite", timeout=10)
    db.row_factory = sqlite3.Row
    try:
        with db:
            yield db
    finally:
        db.close()


def oss_credentials(role):
    global _oss_role_credentials
    access_key, secret, token = (os.environ.get(name) for name in (
        "ALIBABA_CLOUD_ACCESS_KEY_ID", "ALIBABA_CLOUD_ACCESS_KEY_SECRET", "ALIBABA_CLOUD_SECURITY_TOKEN",
    ))
    if any((access_key, secret, token)):
        if not all((access_key, secret, token)):
            raise OSError("Incomplete OSS temporary credentials")
        return access_key, secret, token

    cached = _oss_role_credentials
    if cached and role == cached[0] and cached[1] > time.time() + OSS_UPLOAD_TTL:
        return cached[2]

    connection = http.client.HTTPConnection("100.100.100.200", timeout=2)
    try:
        connection.request("PUT", "/latest/api/token", headers={"X-aliyun-ecs-metadata-token-ttl-seconds": "60"})
        with connection.getresponse() as result:
            if result.status != 200:
                raise OSError("ECS metadata token unavailable")
            metadata_token = result.read(4096).decode().strip()
        connection.request("GET", "/latest/meta-data/ram/security-credentials/" + quote(role, safe=""),
                           headers={"X-aliyun-ecs-metadata-token": metadata_token})
        with connection.getresponse() as result:
            if result.status != 200:
                raise OSError("ECS RAM role credentials unavailable")
            data = json.loads(result.read(16384))
        if not isinstance(data, dict) or data.get("Code") != "Success":
            raise OSError("ECS RAM role credentials unavailable")
        credentials = data["AccessKeyId"], data["AccessKeySecret"], data["SecurityToken"]
        expiry = datetime.fromisoformat(data["Expiration"].replace("Z", "+00:00")).timestamp()
        if not all(credentials) or expiry <= time.time():
            raise OSError("ECS RAM role credentials expired")
        _oss_role_credentials = role, expiry, credentials
        return credentials
    except (KeyError, ValueError, TypeError, http.client.HTTPException) as error:
        raise OSError("Invalid ECS RAM role credentials") from error
    finally:
        connection.close()


class OssAvatarStorage:
    def __init__(self, bucket, region, role, domain):
        self.bucket = bucket
        self.region = region
        self.role = role
        self.host = domain or f"{bucket}.oss-{region}.aliyuncs.com"
        self.origin = f"https://{self.host}"

    def signing_info(self, now):
        access_key, secret, token = oss_credentials(self.role)
        date = now.strftime("%Y%m%d")
        timestamp = now.strftime("%Y%m%dT%H%M%SZ")
        scope = f"{date}/{self.region}/oss/aliyun_v4_request"
        key = ("aliyun_v4" + secret).encode()
        for component in (date, self.region, "oss", "aliyun_v4_request"):
            key = hmac.digest(key, component.encode(), "sha256")
        return f"{access_key}/{scope}", scope, timestamp, key, token

    def upload_form(self, upload_id, expires):
        credential, _, timestamp, key, token = self.signing_info(datetime.now(timezone.utc))
        fields = {
            "key": f"avatar-uploads/{upload_id}.png",
            "x-oss-signature-version": OSS_SIGNATURE_VERSION,
            "x-oss-credential": credential,
            "x-oss-date": timestamp,
            "x-oss-security-token": token,
            "success_action_status": "204",
        }
        policy = {
            "expiration": datetime.fromtimestamp(expires, timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.000Z"),
            "conditions": [
                {"bucket": self.bucket}, ["content-length-range", 1, MAX_AVATAR_BYTES],
                ["eq", "$key", fields["key"]], ["eq", "$content-type", "image/png"],
                ["eq", "$success_action_status", fields["success_action_status"]],
                *({name: value} for name, value in fields.items() if name.startswith("x-oss-")),
            ],
        }
        encoded_policy = base64.b64encode(json.dumps(policy, separators=(",", ":")).encode())
        fields["policy"] = encoded_policy.decode()
        fields["x-oss-signature"] = hmac.digest(key, encoded_policy, "sha256").hex()
        return {"url": self.origin + "/", "fields": fields, "uploadId": upload_id}

    def object_request(self, method, object_key, body=None):
        credential, scope, timestamp, key, token = self.signing_info(datetime.now(timezone.utc))
        uri = quote("/" + object_key, safe="/")
        headers = {"host": self.host, "x-oss-date": timestamp, "x-oss-security-token": token,
                   "x-oss-content-sha256": "UNSIGNED-PAYLOAD"}
        if body is not None:
            headers["content-type"] = "image/png"
        canonical_headers = "".join(f"{name}:{value}\n" for name, value in sorted(headers.items()))
        canonical = "\n".join((method, f"/{self.bucket}{uri}", "", canonical_headers, "host", "UNSIGNED-PAYLOAD"))
        signed = "\n".join((OSS_SIGNATURE_VERSION, timestamp, scope, digest(canonical)))
        signature = hmac.digest(key, signed.encode(), "sha256").hex()
        headers["authorization"] = (f"{OSS_SIGNATURE_VERSION} Credential={credential},"
                                     f"AdditionalHeaders=host,Signature={signature}")
        connection = http.client.HTTPSConnection(self.host, timeout=5)
        try:
            connection.request(method, uri, body=body, headers=headers)
            with connection.getresponse() as result:
                if result.status == 404 and method == "GET":
                    return None
                if not 200 <= result.status < 300:
                    raise OSError(f"OSS {method} failed ({result.status})")
                return result.read(MAX_AVATAR_BYTES + 1) if method == "GET" else None
        except http.client.HTTPException as error:
            raise OSError("OSS request failed") from error
        finally:
            connection.close()

    def discard(self, object_key):
        try:
            self.object_request("DELETE", object_key)
        except OSError:
            pass


def avatar_storage():
    bucket, region = (os.environ.get(name, "") for name in ("VPN_OSS_BUCKET", "VPN_OSS_REGION"))
    if not bucket and not region:
        return None
    if not re.fullmatch(r"[a-z0-9][a-z0-9-]{1,61}[a-z0-9]", bucket) or not re.fullmatch(r"[a-z0-9]+(?:-[a-z0-9]+)+", region):
        raise ValueError("Set a valid VPN_OSS_BUCKET and VPN_OSS_REGION together")
    role = os.environ.get("VPN_OSS_ROLE_NAME", "")
    if not role and not os.environ.get("ALIBABA_CLOUD_SECURITY_TOKEN"):
        raise ValueError("Set VPN_OSS_ROLE_NAME or configure temporary OSS credentials")
    domain = os.environ.get("VPN_OSS_DOMAIN", "")
    label = r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?"
    if domain and (len(domain) > 253 or not re.fullmatch(rf"(?:{label}\.)+{label}", domain)):
        raise ValueError("Set VPN_OSS_DOMAIN to the HTTPS hostname bound to the OSS bucket")
    return OssAvatarStorage(bucket, region, role, domain)


def initialize():
    avatar_storage()
    directory, _ = settings()
    directory.mkdir(parents=True, exist_ok=True, mode=0o700)
    with connect() as db:
        (directory / "state.sqlite").chmod(0o600)
        db.execute("PRAGMA journal_mode=WAL").fetchone()
        db.execute("BEGIN IMMEDIATE")
        db.execute("""CREATE TABLE IF NOT EXISTS state (
            id INTEGER PRIMARY KEY CHECK(id=1), admin_hash TEXT NOT NULL,
            token TEXT NOT NULL, version INTEGER NOT NULL, updated INTEGER NOT NULL,
            downloads INTEGER NOT NULL DEFAULT 0, last_download INTEGER)""")
        db.execute("""CREATE TABLE IF NOT EXISTS sessions (
            hash TEXT PRIMARY KEY, csrf TEXT NOT NULL, expires INTEGER NOT NULL,
            auth_hash TEXT)""")
        # Upgrade the original database without changing its subscription or counters.
        if "auth_hash" not in {row[1] for row in db.execute("PRAGMA table_info(sessions)")}:
            db.execute("ALTER TABLE sessions ADD COLUMN auth_hash TEXT")
        db.execute("CREATE INDEX IF NOT EXISTS sessions_expiry ON sessions(expires)")
        db.execute("DELETE FROM sessions WHERE auth_hash IS NULL")
        db.execute("CREATE TABLE IF NOT EXISTS login_attempts (ip_hash TEXT NOT NULL, requested INTEGER NOT NULL)")
        db.execute("CREATE INDEX IF NOT EXISTS login_attempts_time ON login_attempts(requested)")
        db.execute("""CREATE TABLE IF NOT EXISTS user_roles (
            username TEXT PRIMARY KEY, role TEXT NOT NULL CHECK(role IN ('admin', 'teacher')))""")
        db.execute("""CREATE TABLE IF NOT EXISTS students (
            id INTEGER PRIMARY KEY, name TEXT NOT NULL, class_name TEXT NOT NULL, deleted_at INTEGER)""")
        if "deleted_at" not in {row[1] for row in db.execute("PRAGMA table_info(students)")}:
            db.execute("ALTER TABLE students ADD COLUMN deleted_at INTEGER")
        db.execute("CREATE INDEX IF NOT EXISTS students_active ON students(id) WHERE deleted_at IS NULL")
        db.execute("CREATE INDEX IF NOT EXISTS students_active_class ON students(class_name) WHERE deleted_at IS NULL")
        db.execute("CREATE TABLE IF NOT EXISTS student_classes (name TEXT PRIMARY KEY NOT NULL)")
        db.execute("""INSERT OR IGNORE INTO student_classes(name)
                      SELECT DISTINCT class_name FROM students WHERE class_name <> '' AND deleted_at IS NULL""")
        db.execute("""CREATE TABLE IF NOT EXISTS student_imports (
            class_name TEXT NOT NULL, digest TEXT NOT NULL,
            PRIMARY KEY (class_name, digest))""")
        db.execute("""CREATE TABLE IF NOT EXISTS student_import_uploads (
            upload_id TEXT PRIMARY KEY, class_name TEXT NOT NULL, size INTEGER NOT NULL,
            chunks INTEGER NOT NULL, kind TEXT NOT NULL, created INTEGER NOT NULL,
            chunk_bytes INTEGER NOT NULL DEFAULT 2880)""")
        if "chunk_bytes" not in {row[1] for row in db.execute("PRAGMA table_info(student_import_uploads)")}:
            db.execute("ALTER TABLE student_import_uploads ADD COLUMN chunk_bytes INTEGER NOT NULL DEFAULT 2880")
        db.execute("CREATE INDEX IF NOT EXISTS student_import_uploads_created ON student_import_uploads(created)")
        db.execute("""CREATE TABLE IF NOT EXISTS student_import_chunks (
            upload_id TEXT NOT NULL, idx INTEGER NOT NULL, data BLOB NOT NULL,
            PRIMARY KEY (upload_id, idx))""")
        db.execute("""CREATE TABLE IF NOT EXISTS attendance (
            day TEXT NOT NULL, student_id INTEGER NOT NULL REFERENCES students(id),
            status TEXT NOT NULL CHECK(status IN ('present', 'absent', 'leave')),
            PRIMARY KEY(day, student_id))""")
        db.execute("""CREATE TABLE IF NOT EXISTS admin_avatars (
            username TEXT PRIMARY KEY, image BLOB NOT NULL, version TEXT NOT NULL)""")
        db.execute("""CREATE TABLE IF NOT EXISTS admin_oss_avatars (
            username TEXT PRIMARY KEY, bucket TEXT NOT NULL, object_key TEXT NOT NULL, version TEXT NOT NULL)""")
        db.execute("""CREATE TABLE IF NOT EXISTS admin_avatar_uploads (
            username TEXT PRIMARY KEY, session_hash TEXT NOT NULL, bucket TEXT NOT NULL,
            upload_id TEXT NOT NULL, expires INTEGER NOT NULL)""")
        db.execute("""CREATE TABLE IF NOT EXISTS admin_chat_messages (
            id INTEGER PRIMARY KEY, username TEXT NOT NULL, client_id TEXT NOT NULL,
            text TEXT NOT NULL, sent_at INTEGER NOT NULL, UNIQUE(username, client_id))""")
        chat_image_columns = {row[1] for row in db.execute("PRAGMA table_info(admin_chat_images)")}
        if chat_image_columns and "ordinal" not in chat_image_columns:
            db.execute("ALTER TABLE admin_chat_images RENAME TO admin_chat_images_legacy")
        db.execute("""CREATE TABLE IF NOT EXISTS admin_chat_images (
            message_id INTEGER NOT NULL REFERENCES admin_chat_messages(id),
            ordinal INTEGER NOT NULL DEFAULT 0,
            content_type TEXT NOT NULL, width INTEGER NOT NULL, height INTEGER NOT NULL,
            image BLOB NOT NULL, text_position INTEGER, etag TEXT, PRIMARY KEY(message_id, ordinal))""")
        if chat_image_columns and "ordinal" not in chat_image_columns:
            position = "text_position" if "text_position" in chat_image_columns else "NULL"
            db.execute(f"""INSERT INTO admin_chat_images(message_id, ordinal, content_type, width, height, image, text_position)
                SELECT message_id, 0, content_type, width, height, image, {position}
                FROM admin_chat_images_legacy""")
            db.execute("DROP TABLE admin_chat_images_legacy")
        elif chat_image_columns and "etag" not in chat_image_columns:
            db.execute("ALTER TABLE admin_chat_images ADD COLUMN etag TEXT")
        db.execute("""CREATE INDEX IF NOT EXISTS chat_image_metadata
                      ON admin_chat_images(message_id, ordinal, width, height, text_position, etag)""")
        db.execute("""CREATE TABLE IF NOT EXISTS admin_chat_image_uploads (
            upload_id TEXT PRIMARY KEY, session_hash TEXT NOT NULL,
            size INTEGER NOT NULL, content_type TEXT NOT NULL, expires INTEGER NOT NULL)""")
        db.execute("CREATE INDEX IF NOT EXISTS admin_chat_image_uploads_expiry ON admin_chat_image_uploads(expires)")
        db.execute("""CREATE TABLE IF NOT EXISTS admin_chat_image_chunks (
            upload_id TEXT NOT NULL REFERENCES admin_chat_image_uploads(upload_id),
            idx INTEGER NOT NULL, data BLOB NOT NULL, PRIMARY KEY(upload_id, idx))""")
        db.execute("INSERT OR IGNORE INTO state(id,admin_hash,token,version,updated) VALUES(1,?,?,1,?)",
                   (digest(secrets.token_urlsafe(32)), secrets.token_urlsafe(32), int(time.time())))


def response(start, status, body, content_type="application/json; charset=utf-8", headers=None, cache_control="no-store"):
    if not isinstance(body, bytes):
        body = json.dumps(body, ensure_ascii=False, separators=(",", ":")).encode()
    storage = avatar_storage() if content_type.startswith("text/html") else None
    connect_origin = f" {storage.origin}" if storage else ""
    style_nonce = ""
    if content_type.startswith("text/html") and b"__ZML_STYLE_NONCE__" in body:
        nonce = secrets.token_urlsafe(18)
        body = body.replace(b"__ZML_STYLE_NONCE__", nonce.encode("ascii"))
        style_nonce = f" 'nonce-{nonce}'"
    security = [
        ("Cache-Control", cache_control), ("X-Content-Type-Options", "nosniff"),
        ("Referrer-Policy", "no-referrer"), ("X-Frame-Options", "DENY"),
        ("Content-Security-Policy", f"default-src 'self'; script-src 'self'; style-src 'self'{style_nonce}; img-src 'self' data:; "
         f"connect-src 'self'{connect_origin}; frame-ancestors 'none'; base-uri 'none'; form-action 'self'"),
    ]
    if status != "304 Not Modified":
        security.extend((("Content-Type", content_type), ("Content-Length", str(len(body)))))
    start(status, security + (headers or []))
    return [body]


def image_headers(etag):
    return [("ETag", etag), ("Vary", "Cookie")]


def image_not_modified(environ, start, etag):
    validators = (value.strip().removeprefix("W/") for value in environ.get("HTTP_IF_NONE_MATCH", "").split(","))
    if any(value in ("*", etag) for value in validators):
        return response(start, "304 Not Modified", b"", headers=image_headers(etag), cache_control="private, no-cache")
    return None


def image_response(start, image, content_type, etag):
    return response(start, "200 OK", image, content_type, image_headers(etag), cache_control="private, no-cache")


def body_json(environ):
    length = int(environ.get("CONTENT_LENGTH") or "0")
    if not 0 <= length <= 4096 or environ.get("CONTENT_TYPE", "").split(";")[0] != "application/json":
        raise ValueError("invalid body")
    value = json.loads(environ["wsgi.input"].read(length))
    if not isinstance(value, dict):
        raise ValueError("object required")
    return value


def user_role(db, username):
    row = db.execute("SELECT role FROM user_roles WHERE username=?", (username,)).fetchone()
    return row["role"] if row else ADMIN_ROLE


def session(environ, db):
    try:
        cookies = SimpleCookie()
        cookies.load(environ.get("HTTP_COOKIE", ""))
        token = cookies[COOKIE].value
    except (KeyError, ValueError, CookieError):
        return None
    row = db.execute("SELECT hash,csrf,auth_hash FROM sessions WHERE hash=? AND expires>?",
                     (digest(token), int(time.time()))).fetchone()
    if row and row["auth_hash"]:
        primary = password_hash()
        if primary and hmac.compare_digest(row["auth_hash"], credential_fingerprint(ADMIN_USERNAME, primary)):
            username = ADMIN_USERNAME
        else:
            username = extra_admin_accounts()[1].get(row["auth_hash"])
        if username is not None:
            return {"hash": row["hash"], "csrf": row["csrf"], "username": username, "role": user_role(db, username)}
    return None


def configured_users(db):
    roles = {row["username"]: row["role"] for row in db.execute("SELECT username,role FROM user_roles")}
    return [{"username": username, "role": roles.get(username, ADMIN_ROLE)}
            for username in sorted(admin_accounts())]


def update_user_role(db, start, auth, payload):
    username, role = payload.get("username"), payload.get("role")
    if not isinstance(username, str) or role not in USER_ROLES:
        return response(start, "400 Bad Request", {"error": "请选择有效的账号和角色"})
    db.execute("BEGIN IMMEDIATE")
    users = {user["username"]: user["role"] for user in configured_users(db)}
    if users.get(auth["username"]) != ADMIN_ROLE:
        return response(start, "403 Forbidden", {"error": "此操作需要管理员权限"})
    if username not in users:
        return response(start, "404 Not Found", {"error": "账号不存在"})
    if role == TEACHER_ROLE and users[username] == ADMIN_ROLE and list(users.values()).count(ADMIN_ROLE) == 1:
        return response(start, "409 Conflict", {"error": "系统至少需要保留一位管理员"})
    db.execute("""INSERT INTO user_roles(username,role) VALUES(?,?)
                  ON CONFLICT(username) DO UPDATE SET role=excluded.role""", (username, role))
    return response(start, "200 OK", {"username": username, "role": role})


def students(db, day=None):
    if day is None:
        rows = db.execute("""SELECT id, name, class_name AS className, NULL AS status
                             FROM students WHERE deleted_at IS NULL ORDER BY id""")
        return {"students": [dict(row) for row in rows]}
    rows = db.execute("""SELECT s.id, s.name, s.class_name AS className, a.status, NULL AS deleted_at
                         FROM students AS s LEFT JOIN attendance AS a ON a.student_id=s.id AND a.day=?
                         WHERE s.deleted_at IS NULL
                         UNION ALL
                         SELECT s.id, s.name, s.class_name, a.status, s.deleted_at
                         FROM attendance AS a JOIN students AS s ON s.id=a.student_id
                         WHERE a.day=? AND s.deleted_at IS NOT NULL
                         ORDER BY id""", (day, day))
    roster = []
    for student_id, name, class_name, status, deleted_at in rows:
        student = {"id": student_id, "name": name, "className": class_name, "status": status}
        if deleted_at is not None:
            student["deleted"] = True
        roster.append(student)
    return {"students": roster}


def valid_student_id(value):
    return type(value) is int and 0 < value < 2**53


def roster_name(value):
    return isinstance(value, str) and 1 <= len(value.strip()) <= 60 and "\0" not in value


def save_student_class(db, start, payload):
    name = payload.get("name")
    if not roster_name(name):
        return response(start, "400 Bad Request", {"error": "请输入班级名称，长度最多 60 个字符"})
    name = name.strip()
    if not db.execute("INSERT INTO student_classes(name) VALUES(?) ON CONFLICT DO NOTHING", (name,)).rowcount:
        return response(start, "409 Conflict", {"error": "该班级已存在"})
    return response(start, "200 OK", {"name": name})


def student_class_exists(db, name):
    return bool(db.execute("SELECT 1 FROM student_classes WHERE name=?", (name,)).fetchone())


def delete_student_class(db, start, payload):
    name = payload.get("name")
    if not roster_name(name):
        return response(start, "400 Bad Request", {"error": "请选择要删除的班级"})
    name = name.strip()
    if not db.execute("DELETE FROM student_classes WHERE name=?", (name,)).rowcount:
        return response(start, "404 Not Found", {"error": "班级不存在或已删除"})
    moved = db.execute("UPDATE students SET class_name='' WHERE class_name=? AND deleted_at IS NULL", (name,)).rowcount
    db.execute("DELETE FROM student_imports WHERE class_name=?", (name,))
    return response(start, "200 OK", {"name": name, "unassignedCount": moved})


def save_student(db, start, payload):
    student_id = payload.get("id")
    name, class_name = payload.get("name"), payload.get("className")
    if not roster_name(name) or (student_id is not None and not valid_student_id(student_id)):
        return response(start, "400 Bad Request", {"error": "请输入有效的学生姓名，长度最多 60 个字符"})
    if not roster_name(class_name):
        return response(start, "400 Bad Request", {"error": "请先创建并选择班级"})
    name, class_name = name.strip(), class_name.strip()
    db.execute("BEGIN IMMEDIATE")
    if not student_class_exists(db, class_name):
        return response(start, "400 Bad Request", {"error": "请先创建并选择班级"})
    if student_id is None:
        student_id = db.execute("INSERT INTO students(name,class_name) VALUES(?,?)", (name, class_name)).lastrowid
    elif not db.execute("UPDATE students SET name=?,class_name=? WHERE id=? AND deleted_at IS NULL", (name, class_name, student_id)).rowcount:
        return response(start, "404 Not Found", {"error": "学生不存在"})
    return response(start, "200 OK", {"id": student_id, "name": name, "className": class_name})


def delete_student(db, start, payload):
    student_id = payload.get("id")
    if not valid_student_id(student_id):
        return response(start, "400 Bad Request", {"error": "请选择要删除的学生"})
    deleted = db.execute("UPDATE students SET deleted_at=COALESCE(deleted_at,?) WHERE id=?",
                         (int(time.time()), student_id)).rowcount
    if not deleted:
        return response(start, "404 Not Found", {"error": "学生不存在"})
    return response(start, "200 OK", {"id": student_id})


class StudentImportError(ValueError):
    pass


def xlsx_xml(archive, path):
    info = archive.getinfo(path)
    if info.file_size > 4 * STUDENT_IMPORT_BYTES or info.compress_type not in (zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED):
        raise ValueError("unsupported spreadsheet XML entry")
    contents = archive.read(info)
    encoding = "utf-16" if contents.startswith((b"\xff\xfe", b"\xfe\xff")) else "utf-8-sig"
    xml = contents.decode(encoding)
    if "<!DOCTYPE" in xml or "\0" in xml:
        raise ValueError("spreadsheet XML cannot use a document type")
    return ElementTree.fromstring(xml)


def workbook_target(link):
    if link.get("TargetMode") == "External":
        raise ValueError("worksheet must be in the workbook")
    target = link.attrib["Target"]
    return posixpath.normpath(target.lstrip("/") if target.startswith("/") else posixpath.join("xl", target))


def xlsx_text(node):
    return "".join(part.text or "" for part in node.findall("./{*}t") + node.findall("./{*}r/{*}t"))


def xlsx_rows(contents):
    with zipfile.ZipFile(io.BytesIO(contents)) as archive:
        workbook = xlsx_xml(archive, "xl/workbook.xml")
        relationships = xlsx_xml(archive, "xl/_rels/workbook.xml.rels")
        links = {link.get("Id"): link for link in relationships}
        sheet = workbook.find("./{*}sheets/{*}sheet")
        if sheet is None:
            raise ValueError("workbook has no worksheet")
        sheet_id = next((value for key, value in sheet.attrib.items() if key.endswith("}id")), None)
        worksheet = xlsx_xml(archive, workbook_target(links[sheet_id]))
        string_link = next((link for link in relationships if link.get("Type", "").endswith("/sharedStrings")), None)
        shared = []
        if string_link is not None:
            shared = [xlsx_text(item) for item in xlsx_xml(archive, workbook_target(string_link))]
        for index, row in enumerate(worksheet.findall("./{*}sheetData/{*}row"), 1):
            cells = {}
            for position, cell in enumerate(row.findall("./{*}c")):
                reference = cell.get("r", "")
                column = re.sub(r"[0-9]+$", "", reference) if reference else position
                value = cell.findtext("./{*}v", "")
                if cell.get("t") == "s" and value:
                    if not re.fullmatch(r"[0-9]{1,7}", value):
                        raise ValueError("invalid shared string index")
                    value = shared[int(value)]
                elif cell.get("t") == "inlineStr":
                    inline = cell.find("./{*}is")
                    value = xlsx_text(inline) if inline is not None else ""
                cells[column] = value
            yield row.get("r", str(index)), cells


def csv_rows(contents):
    try:
        decoded = contents.decode("utf-8-sig")
    except UnicodeDecodeError:
        decoded = contents.decode("gb18030")
    reader = csv.reader(io.StringIO(decoded, newline=""), strict=True)
    for values in reader:
        yield reader.line_num, dict(enumerate(values))


def import_student_names(rows):
    names = []
    name_column = None
    for number, cells in rows:
        if not any(value.strip() for value in cells.values()):
            continue
        if name_column is None:
            name_column = next((key for key, value in cells.items()
                                if value.strip().casefold() in ("姓名", "学生姓名", "name")), None)
            if name_column is None:
                raise StudentImportError("请在表格首行添加「姓名」列")
            continue
        name = cells.get(name_column, "").strip()
        if not roster_name(name):
            raise StudentImportError(f"第 {number} 行姓名为空或无效，姓名最多 60 个字符")
        names.append(name)
        if len(names) > STUDENT_IMPORT_ROWS:
            raise StudentImportError(f"每次最多导入 {STUDENT_IMPORT_ROWS} 名学生")
    if not names:
        raise StudentImportError("表格中没有可导入的学生")
    return names


def roster_names(contents, kind):
    rows = xlsx_rows(contents) if kind == "xlsx" else csv_rows(contents)
    return import_student_names(rows)


def commit_roster(db, class_name, contents, names):
    file_digest = hashlib.sha256(contents).hexdigest()
    db.execute("BEGIN IMMEDIATE")
    if not student_class_exists(db, class_name):
        raise StudentImportError("班级已删除，请重新选择班级")
    inserted = db.execute("""INSERT INTO student_imports(class_name,digest) VALUES(?,?)
                          ON CONFLICT DO NOTHING""", (class_name, file_digest)).rowcount
    if inserted:
        db.executemany("INSERT INTO students(name,class_name) VALUES(?,?)", ((name, class_name) for name in names))
    return {"count": len(names), "alreadyImported": not inserted}


def store_roster(db, class_name, contents, kind):
    try:
        names = roster_names(contents, kind)
    except StudentImportError as error:
        return "400 Bad Request", {"error": str(error)}
    except (csv.Error, ElementTree.ParseError, zipfile.BadZipFile, zlib.error,
            IndexError, KeyError, RuntimeError, ValueError):
        return "400 Bad Request", {"error": "无法读取表格，请检查文件格式"}
    try:
        return "200 OK", commit_roster(db, class_name, contents, names)
    except StudentImportError as error:
        return "400 Bad Request", {"error": str(error)}


def import_students(environ, db, start):
    class_name = parse_qs(environ.get("QUERY_STRING", "")).get("className", [""])[0]
    if not student_class_exists(db, class_name):
        return response(start, "400 Bad Request", {"error": "请先创建并选择班级"})
    content_type = environ.get("CONTENT_TYPE", "").split(";")[0]
    if content_type not in ("text/csv", XLSX_CONTENT_TYPE):
        return response(start, "415 Unsupported Media Type", {"error": "请选择 Excel（.xlsx）或 CSV 文件"})
    length = int(environ.get("CONTENT_LENGTH") or "0")
    if not 0 < length <= STUDENT_IMPORT_BYTES:
        return response(start, "400 Bad Request", {"error": "请选择非空且不超过 1 MB 的表格文件"})
    contents = environ["wsgi.input"].read(length)
    kind = "xlsx" if content_type == XLSX_CONTENT_TYPE else "csv"
    status, body = store_roster(db, class_name, contents, kind)
    return response(start, status, body)


def import_upload_row(db, upload_id):
    if not isinstance(upload_id, str):
        return None
    row = db.execute("SELECT * FROM student_import_uploads WHERE upload_id=?", (upload_id,)).fetchone()
    if row is None or row["created"] <= int(time.time()) - IMPORT_UPLOAD_TTL:
        return None
    return row


def import_start(db, start, payload):
    class_name, size, kind = payload.get("className"), payload.get("size"), payload.get("kind")
    if not isinstance(class_name, str) or not student_class_exists(db, class_name):
        return response(start, "400 Bad Request", {"error": "请先创建并选择班级"})
    if not isinstance(size, int) or isinstance(size, bool) or not 0 < size <= STUDENT_IMPORT_BYTES:
        return response(start, "400 Bad Request", {"error": "请选择非空且不超过 1 MB 的表格文件"})
    if kind not in ("csv", "xlsx"):
        return response(start, "400 Bad Request", {"error": "请选择 Excel（.xlsx）或 CSV 文件"})
    binary = payload.get("binary") is True
    chunk_bytes = IMPORT_BINARY_CHUNK_BYTES if binary else IMPORT_CHUNK_BYTES
    now = int(time.time())
    upload_id = secrets.token_urlsafe(16)
    chunks = (size + chunk_bytes - 1) // chunk_bytes
    db.execute("BEGIN IMMEDIATE")
    db.execute("""DELETE FROM student_import_chunks WHERE upload_id IN
                  (SELECT upload_id FROM student_import_uploads WHERE created<=?)""", (now - IMPORT_UPLOAD_TTL,))
    db.execute("DELETE FROM student_import_uploads WHERE created<=?", (now - IMPORT_UPLOAD_TTL,))
    db.execute("""INSERT INTO student_import_uploads(upload_id,class_name,size,chunks,kind,created,chunk_bytes)
                  VALUES(?,?,?,?,?,?,?)""", (upload_id, class_name, size, chunks, kind, now, chunk_bytes))
    result = {"uploadId": upload_id, "chunks": chunks, "chunkBytes": chunk_bytes}
    if binary:
        result["binary"] = True
    return response(start, "200 OK", result)


def save_import_chunk(db, start, upload_id, index, raw, chunk_bytes):
    db.execute("BEGIN IMMEDIATE")
    row = import_upload_row(db, upload_id)
    if row is None:
        return response(start, "400 Bad Request", {"error": "导入会话已过期，请重新导入"})
    if type(index) is not int or not 0 <= index < row["chunks"]:
        return response(start, "400 Bad Request", {"error": "分片序号无效"})
    if row["chunk_bytes"] != chunk_bytes or len(raw) != min(chunk_bytes, row["size"] - index * chunk_bytes):
        return response(start, "400 Bad Request", {"error": "分片大小不匹配"})
    db.execute("""INSERT INTO student_import_chunks(upload_id,idx,data) VALUES(?,?,?)
                  ON CONFLICT(upload_id,idx) DO UPDATE SET data=excluded.data WHERE data IS NOT excluded.data""",
               (upload_id, index, raw))
    if chunk_bytes == IMPORT_BINARY_CHUNK_BYTES:
        return response(start, "200 OK", {"ok": True})
    received = db.execute("SELECT COUNT(*) FROM student_import_chunks WHERE upload_id=?", (upload_id,)).fetchone()[0]
    return response(start, "200 OK", {"received": received, "total": row["chunks"]})


def import_chunk(environ, db, start):
    if environ.get("CONTENT_TYPE") == "application/octet-stream":
        params = parse_qs(environ.get("QUERY_STRING", ""), max_num_fields=2)
        upload_id = params.get("uploadId", [""])[0]
        index = params.get("index", [""])[0]
        length = int(environ.get("CONTENT_LENGTH") or "0")
        if not re.fullmatch(r"[0-9]{1,4}", index) or not 0 < length <= IMPORT_BINARY_CHUNK_BYTES:
            raise ValueError("invalid import chunk")
        raw = environ["wsgi.input"].read(length)
        if len(raw) != length:
            raise ValueError("invalid import chunk length")
        return save_import_chunk(db, start, upload_id, int(index), raw, IMPORT_BINARY_CHUNK_BYTES)

    payload = body_json(environ)
    data = payload.get("data")
    if not isinstance(data, str):
        return response(start, "400 Bad Request", {"error": "分片内容无效"})
    try:
        raw = base64.b64decode(data, validate=True)
    except ValueError:
        return response(start, "400 Bad Request", {"error": "分片内容无效"})
    return save_import_chunk(db, start, payload.get("uploadId"), payload.get("index"), raw, IMPORT_CHUNK_BYTES)


def import_finish(db, start, payload):
    row = import_upload_row(db, payload.get("uploadId"))
    if row is None:
        return response(start, "400 Bad Request", {"error": "导入会话已过期，请重新导入"})
    parts = db.execute("SELECT data FROM student_import_chunks WHERE upload_id=? ORDER BY idx",
                       (row["upload_id"],)).fetchall()
    contents = b"".join(part["data"] for part in parts)
    if len(parts) != row["chunks"] or len(contents) != row["size"]:
        return response(start, "400 Bad Request", {"error": "表格分片不完整，请重新导入"})
    status, body = store_roster(db, row["class_name"], contents, row["kind"])
    if status == "200 OK":
        db.execute("DELETE FROM student_import_chunks WHERE upload_id=?", (row["upload_id"],))
        db.execute("DELETE FROM student_import_uploads WHERE upload_id=?", (row["upload_id"],))
    return response(start, status, body)


def attendance_day(value):
    if not isinstance(value, str) or date.fromisoformat(value).isoformat() != value:
        raise ValueError("invalid attendance date")
    return value


def mark_attendance(db, start, payload):
    day = attendance_day(payload.get("date"))
    student_id, status = payload.get("studentId"), payload.get("status")
    if not valid_student_id(student_id) or "status" not in payload or status not in (*ATTENDANCE_STATUSES, None):
        return response(start, "400 Bad Request", {"error": "请选择有效的学生和出勤状态"})
    if status is None:
        db.execute("BEGIN IMMEDIATE")
        if not db.execute("SELECT 1 FROM students WHERE id=? AND deleted_at IS NULL", (student_id,)).fetchone():
            return response(start, "404 Not Found", {"error": "学生不存在"})
        db.execute("DELETE FROM attendance WHERE day=? AND student_id=?", (day, student_id))
    else:
        saved = db.execute("""INSERT INTO attendance(day,student_id,status)
                             SELECT ?, id, ? FROM students WHERE id=? AND deleted_at IS NULL
                             ON CONFLICT(day,student_id) DO UPDATE SET status=excluded.status""",
                           (day, status, student_id)).rowcount
        if not saved:
            return response(start, "404 Not Found", {"error": "学生不存在"})
    return response(start, "200 OK", {"studentId": student_id, "status": status})


def subscription_state(db):
    _, base = settings()
    row = db.execute("SELECT * FROM state WHERE id=1").fetchone()
    return {
        "subscriptionUrl": base + "/sub/" + row["token"] + "/clash.yaml",
        "version": row["version"], "updatedAt": row["updated"],
        "downloads": row["downloads"], "lastDownload": row["last_download"],
        "server": urlsplit(base).hostname,
    }


def chat_message(row, username, images):
    sender = row["username"]
    message = {"id": row["id"], "sender": f"{sender[:3]}****{sender[-4:]}",
               "own": sender == username, "text": row["text"], "sentAt": row["sent_at"]}
    if len(images) == 1:
        message["image"] = images[0]
    elif images:
        message["images"] = images
    return message


def chat_images(db, message_ids):
    if not message_ids:
        return {}
    placeholders = ", ".join("?" for _ in message_ids)
    rows = db.execute(f"""SELECT message_id, ordinal, width, height, text_position
                          FROM admin_chat_images INDEXED BY chat_image_metadata
                          WHERE message_id IN ({placeholders}) ORDER BY message_id, ordinal""", message_ids)
    images = {}
    for row in rows:
        url = f"/api/chat/images/{row['message_id']}"
        if row["ordinal"]:
            url += f"/{row['ordinal']}"
        image = {"url": url, "width": row["width"], "height": row["height"]}
        if row["text_position"] is not None:
            image["position"] = row["text_position"]
        images.setdefault(row["message_id"], []).append(image)
    return images


def chat_cursor(query):
    params = parse_qs(query, keep_blank_values=True, max_num_fields=1)
    if not params:
        return None, None
    direction, values = next(iter(params.items()))
    if direction not in ("before", "after") or not re.fullmatch(r"[0-9]{1,19}", values[0]):
        raise ValueError("invalid chat cursor")
    cursor = int(values[0])
    if cursor >= 2**63:
        raise ValueError("invalid chat cursor")
    return direction, cursor


def chat_page(db, username, direction, cursor):
    limit = CHAT_PAGE_SIZE + 1
    if direction == "after":
        rows = db.execute("SELECT * FROM admin_chat_messages WHERE id > ? ORDER BY id LIMIT ?", (cursor, limit)).fetchall()
    elif direction == "before":
        rows = db.execute("SELECT * FROM admin_chat_messages WHERE id < ? ORDER BY id DESC LIMIT ?", (cursor, limit)).fetchall()
    else:
        rows = db.execute("SELECT * FROM admin_chat_messages ORDER BY id DESC LIMIT ?", (limit,)).fetchall()

    page = rows[:CHAT_PAGE_SIZE]
    if direction != "after":
        page.reverse()
    images = chat_images(db, [row["id"] for row in page])
    return {"messages": [chat_message(row, username, images.get(row["id"], ())) for row in page],
            "hasMore": len(rows) > CHAT_PAGE_SIZE}


def start_chat_image_upload(db, start, auth, payload):
    size, content_type = payload.get("size"), payload.get("contentType")
    if type(size) is not int or not 0 < size <= CHAT_IMAGE_BYTES:
        return response(start, "400 Bad Request", {"error": "请选择非空且不超过 5 MB 的图片"})
    if content_type not in CHAT_IMAGE_TYPES:
        return response(start, "415 Unsupported Media Type", {"error": "请选择 PNG、JPG 或 WebP 图片"})
    now = int(time.time())
    upload_id = secrets.token_urlsafe(18)
    db.execute("BEGIN IMMEDIATE")
    db.execute("""DELETE FROM admin_chat_image_chunks WHERE upload_id IN
                  (SELECT upload_id FROM admin_chat_image_uploads WHERE expires<=?)""", (now,))
    db.execute("DELETE FROM admin_chat_image_uploads WHERE expires<=?", (now,))
    db.execute("INSERT INTO admin_chat_image_uploads VALUES(?,?,?,?,?)",
               (upload_id, auth["hash"], size, content_type, now + CHAT_IMAGE_UPLOAD_TTL))
    return response(start, "200 OK", {"uploadId": upload_id, "chunkBytes": CHAT_IMAGE_CHUNK_BYTES})


def chat_image_upload(db, auth, upload_id):
    if not isinstance(upload_id, str) or not re.fullmatch(r"[A-Za-z0-9_-]{24}", upload_id):
        raise ValueError("invalid chat image upload ID")
    return db.execute("""SELECT * FROM admin_chat_image_uploads
                         WHERE upload_id=? AND session_hash=? AND expires>?""",
                      (upload_id, auth["hash"], int(time.time()))).fetchone()


def upload_chat_image_chunk(environ, db, start, auth):
    params = parse_qs(environ.get("QUERY_STRING", ""), max_num_fields=2)
    upload_id = params.get("uploadId", [""])[0]
    index = params.get("index", [""])[0]
    length = int(environ.get("CONTENT_LENGTH") or "0")
    if (not re.fullmatch(r"[0-9]{1,4}", index) or not 0 < length <= CHAT_IMAGE_CHUNK_BYTES
            or environ.get("CONTENT_TYPE") != "application/octet-stream"):
        raise ValueError("invalid chat image chunk")
    data = environ["wsgi.input"].read(length)
    db.execute("BEGIN IMMEDIATE")
    upload = chat_image_upload(db, auth, upload_id)
    if upload is None:
        return response(start, "409 Conflict", {"error": "图片上传已失效，请重新发送"})
    index = int(index)
    if len(data) != length or length != min(CHAT_IMAGE_CHUNK_BYTES, upload["size"] - index * CHAT_IMAGE_CHUNK_BYTES):
        raise ValueError("invalid chat image chunk length")
    db.execute("""INSERT INTO admin_chat_image_chunks VALUES(?,?,?)
                  ON CONFLICT(upload_id,idx) DO UPDATE SET data=excluded.data WHERE data IS NOT excluded.data""",
               (upload_id, index, data))
    return response(start, "200 OK", {"ok": True})


def chat_image_dimensions(image, content_type):
    if content_type != "image/webp":
        return avatar_dimensions(image, content_type)
    if (len(image) < 30 or image[:4] != b"RIFF" or image[8:12] != b"WEBP"
            or int.from_bytes(image[4:8], "little") != len(image) - 8):
        return ()
    kind = image[12:16]
    size = int.from_bytes(image[16:20], "little")
    if 20 + size + size % 2 > len(image):
        return ()
    if kind == b"VP8X" and size == 10 and len(image) > 30:
        return tuple(int.from_bytes(image[offset:offset + 3], "little") + 1 for offset in (24, 27))
    if kind == b"VP8L" and size > 5 and image[20] == 0x2f:
        bits = int.from_bytes(image[21:25], "little")
        return (bits & 0x3fff) + 1, ((bits >> 14) & 0x3fff) + 1
    if kind == b"VP8 " and size > 10 and image[23:26] == b"\x9d\x01\x2a":
        return tuple(side & 0x3fff for side in struct.unpack_from("<HH", image, 26))
    return ()


def chat_attachments(payload, text):
    if "attachments" not in payload:
        upload_id, position = payload.get("uploadId"), payload.get("imagePosition")
        if position is None:
            return text.strip(), [(upload_id, None)] if upload_id is not None else []
        attachments = [{"uploadId": upload_id, "position": position}]
    else:
        attachments = payload["attachments"]
    if not isinstance(attachments, list) or len(attachments) > CHAT_IMAGES_PER_MESSAGE:
        raise ValueError("invalid chat attachments")
    if not attachments:
        return text.strip(), []

    positions = []
    seen = set()
    for attachment in attachments:
        if not isinstance(attachment, dict):
            raise ValueError("invalid chat attachment")
        upload_id, position = attachment.get("uploadId"), attachment.get("position")
        if (not isinstance(upload_id, str) or upload_id in seen or type(position) is not int
                or not 0 <= position <= len(text) or (positions and position < positions[-1][1])):
            raise ValueError("invalid chat attachment")
        seen.add(upload_id)
        positions.append((upload_id, position))

    first, last = positions[0][1], positions[-1][1]
    before = text[:first].lstrip()
    removed = first - len(before)
    return before + text[first:last] + text[last:].rstrip(), [
        (upload_id, position - removed) for upload_id, position in positions
    ]


def send_chat_message(db, start, auth, payload):
    text, client_id = payload.get("text"), payload.get("clientId")
    username = auth["username"]
    text, attachments = chat_attachments(payload, text if isinstance(text, str) else "")
    if len(text) > CHAT_MESSAGE_LIMIT or (not text and not attachments):
        return response(start, "400 Bad Request", {"error": "请输入 1 至 500 个字符"})
    if not isinstance(client_id, str) or not re.fullmatch(r"[0-9a-f]{32}", client_id):
        raise ValueError("invalid chat message ID")

    db.execute("BEGIN IMMEDIATE")
    query = "SELECT * FROM admin_chat_messages WHERE username=? AND client_id=?"
    row = db.execute(query, (username, client_id)).fetchone()
    if row is not None:
        images = chat_images(db, [row["id"]])
        return response(start, "200 OK", chat_message(row, username, images.get(row["id"], ())))

    images_to_save = []
    for upload_id, position in attachments:
        upload = chat_image_upload(db, auth, upload_id)
        if upload is None:
            return response(start, "409 Conflict", {"error": "图片上传已失效，请重新发送"})
        parts = db.execute("SELECT data FROM admin_chat_image_chunks WHERE upload_id=? ORDER BY idx", (upload_id,))
        image = b"".join(part["data"] for part in parts)
        if len(image) != upload["size"]:
            return response(start, "409 Conflict", {"error": "图片上传不完整，请重新发送"})
        dimensions = chat_image_dimensions(image, upload["content_type"])
        if not dimensions or not all(0 < side <= 8192 for side in dimensions) or dimensions[0] * dimensions[1] > 32_000_000:
            return response(start, "400 Bad Request", {"error": "图片格式无效或分辨率过高，请重新选择"})
        etag = hashlib.sha256(image).hexdigest()
        images_to_save.append((upload_id, upload["content_type"], *dimensions, image, position, etag))

    message_id = db.execute("INSERT INTO admin_chat_messages(username, client_id, text, sent_at) VALUES(?,?,?,?)",
                            (username, client_id, text, int(time.time()))).lastrowid
    for ordinal, (upload_id, *image_data) in enumerate(images_to_save):
        db.execute("""INSERT INTO admin_chat_images(message_id, ordinal, content_type, width, height, image, text_position, etag)
                      VALUES(?,?,?,?,?,?,?,?)""", (message_id, ordinal, *image_data))
        db.execute("DELETE FROM admin_chat_image_chunks WHERE upload_id=?", (upload_id,))
        db.execute("DELETE FROM admin_chat_image_uploads WHERE upload_id=?", (upload_id,))
    row = db.execute(query, (username, client_id)).fetchone()
    images = chat_images(db, [message_id])
    db.commit()
    return response(start, "200 OK", chat_message(row, username, images.get(message_id, ())))


def serve_chat_image(environ, db, start, message_id, ordinal):
    if message_id < 2**63:
        key = (message_id, ordinal)
        if environ.get("HTTP_IF_NONE_MATCH"):
            metadata = db.execute("""SELECT etag FROM admin_chat_images INDEXED BY chat_image_metadata
                                     WHERE message_id=? AND ordinal=?""", key).fetchone()
            if metadata is None:
                return response(start, "404 Not Found", {"error": "图片不存在"})
            if metadata["etag"]:
                unchanged = image_not_modified(environ, start, f'"{metadata["etag"]}"')
                if unchanged is not None:
                    return unchanged
        row = db.execute("SELECT content_type, image, etag FROM admin_chat_images WHERE message_id=? AND ordinal=?", key).fetchone()
        if row is not None:
            etag = row["etag"] or hashlib.sha256(row["image"]).hexdigest()
            etag = f'"{etag}"'
            return image_not_modified(environ, start, etag) or image_response(start, row["image"], row["content_type"], etag)
    return response(start, "404 Not Found", {"error": "图片不存在"})


def oss_avatar(db, username, storage):
    if storage:
        return db.execute("SELECT object_key,version FROM admin_oss_avatars WHERE username=? AND bucket=?",
                          (username, storage.bucket)).fetchone()
    return None


def user_profile(db, csrf, username, role=None):
    storage = avatar_storage()
    avatar = oss_avatar(db, username, storage)
    if avatar is None:
        avatar = db.execute("SELECT version FROM admin_avatars WHERE username=?", (username,)).fetchone()
    profile = {
        "username": username, "csrf": csrf, "role": role if role is not None else user_role(db, username),
        "avatarUrl": f"/api/user/avatar?v={avatar['version']}" if avatar else None,
    }
    if storage:
        profile["avatarUpload"] = "oss"
    return profile


def avatar_dimensions(image, content_type):
    if content_type == "image/png":
        if (len(image) >= 45 and image.startswith(b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR")
                and image.endswith(b"\x00\x00\x00\x00IEND\xaeB`\x82")):
            return struct.unpack_from(">II", image, 16)
        return ()

    if not image.startswith(b"\xff\xd8") or not image.endswith(b"\xff\xd9"):
        return ()
    offset = 2
    while offset + 4 <= len(image) and image[offset] == 0xff:
        marker = image[offset + 1]
        if marker == 0xff:
            offset += 1
            continue
        if marker in (0xda, 0xd9):
            break
        length = struct.unpack_from(">H", image, offset + 2)[0]
        if length < 2 or offset + 2 + length > len(image):
            break
        # The JPEG frame header carries the height and width before the scan data.
        if marker in (0xc0, 0xc1, 0xc2) and length >= 8:
            return struct.unpack_from(">HH", image, offset + 5)
        offset += 2 + length
    return ()


def avatar_response(environ, start, db, auth):
    username = auth["username"]
    storage = avatar_storage()
    if environ["REQUEST_METHOD"] == "GET":
        remote = oss_avatar(db, username, storage)
        if remote:
            etag = '"' + digest(f"{username}\0{storage.bucket}\0{remote['object_key']}") + '"'
            unchanged = image_not_modified(environ, start, etag)
            if unchanged is not None:
                return unchanged
            try:
                image = storage.object_request("GET", remote["object_key"])
            except OSError:
                return response(start, "503 Service Unavailable", {"error": "暂时无法读取 OSS 头像"})
            if image is None:
                return response(start, "404 Not Found", {"error": "头像不存在"})
            if len(image) > MAX_AVATAR_BYTES or not avatar_dimensions(image, "image/png"):
                return response(start, "502 Bad Gateway", {"error": "OSS 头像内容无效"})
            return image_response(start, image, "image/png", etag)
        if environ.get("HTTP_IF_NONE_MATCH"):
            version = db.execute("SELECT version FROM admin_avatars WHERE username=?", (username,)).fetchone()
            if version is None:
                return response(start, "404 Not Found", {"error": "尚未设置头像"})
            etag = '"' + digest(f"{username}\0{version['version']}") + '"'
            unchanged = image_not_modified(environ, start, etag)
            if unchanged is not None:
                return unchanged
        avatar = db.execute("SELECT image,version FROM admin_avatars WHERE username=?", (username,)).fetchone()
        if avatar is None:
            return response(start, "404 Not Found", {"error": "尚未设置头像"})
        image = avatar["image"]
        etag = '"' + digest(f"{username}\0{avatar['version']}") + '"'
        content_type = "image/jpeg" if image.startswith(b"\xff\xd8") else "image/png"
        return image_response(start, image, content_type, etag)

    if storage:
        return response(start, "409 Conflict", {"error": "请刷新页面后重新上传头像"})
    length = int(environ.get("CONTENT_LENGTH") or "0")
    if length > MAX_AVATAR_BYTES:
        return response(start, "413 Payload Too Large", {"error": "头像文件超过大小限制"})
    content_type = environ.get("CONTENT_TYPE")
    if content_type not in ("image/png", "image/jpeg") or length < 1:
        return response(start, "400 Bad Request", {"error": "请选择有效的头像图片"})
    image = environ["wsgi.input"].read(length)
    dimensions = avatar_dimensions(image, content_type)
    if len(image) != length or not dimensions or not all(0 < side <= MAX_AVATAR_SIZE for side in dimensions):
        return response(start, "400 Bad Request", {"error": "请选择有效的头像图片"})
    db.execute("""INSERT INTO admin_avatars(username, image, version) VALUES(?,?,?)
        ON CONFLICT(username) DO UPDATE SET image=excluded.image, version=excluded.version""",
               (username, image, secrets.token_urlsafe(12)))
    return response(start, "200 OK", user_profile(db, auth["csrf"], username, auth["role"]))


def start_oss_avatar_upload(start, db, auth, storage):
    upload_id = secrets.token_urlsafe(18)
    expires = int(time.time()) + OSS_UPLOAD_TTL
    try:
        form = storage.upload_form(upload_id, expires)
    except OSError:
        return response(start, "503 Service Unavailable", {"error": "暂时无法授权 OSS 上传"})
    db.execute("""INSERT INTO admin_avatar_uploads(username, session_hash, bucket, upload_id, expires)
        VALUES(?,?,?,?,?) ON CONFLICT(username) DO UPDATE SET session_hash=excluded.session_hash,
        bucket=excluded.bucket, upload_id=excluded.upload_id, expires=excluded.expires""",
               (auth["username"], auth["hash"], storage.bucket, upload_id, expires))
    return response(start, "200 OK", form)


def pending_oss_avatar(db, auth, storage, upload_id):
    return db.execute("""SELECT 1 FROM admin_avatar_uploads
        WHERE username=? AND session_hash=? AND bucket=? AND upload_id=? AND expires>?""",
                      (auth["username"], auth["hash"], storage.bucket, upload_id, int(time.time()))).fetchone()


def complete_oss_avatar_upload(start, db, auth, storage, upload_id):
    if not isinstance(upload_id, str) or not re.fullmatch(r"[a-zA-Z0-9_-]{24}", upload_id):
        return response(start, "400 Bad Request", {"error": "头像上传编号无效"})
    username = auth["username"]
    current = oss_avatar(db, username, storage)
    if current and current["version"] == upload_id:
        return response(start, "200 OK", user_profile(db, auth["csrf"], username))
    if not pending_oss_avatar(db, auth, storage, upload_id):
        return response(start, "409 Conflict", {"error": "头像上传已失效，请重新选择图片"})

    try:
        image = storage.object_request("GET", f"avatar-uploads/{upload_id}.png")
        if image is None:
            return response(start, "409 Conflict", {"error": "OSS 尚未收到头像，请重新上传"})
        dimensions = avatar_dimensions(image, "image/png")
        if len(image) > MAX_AVATAR_BYTES or not dimensions or not all(0 < side <= MAX_AVATAR_SIZE for side in dimensions):
            return response(start, "400 Bad Request", {"error": "请选择有效的头像图片"})
        checksum = hashlib.sha256(image).hexdigest()[:32]
        object_key = f"avatars/{upload_id}-{checksum}.png"
        storage.object_request("PUT", object_key, image)
    except OSError:
        return response(start, "503 Service Unavailable", {"error": "暂时无法保存 OSS 头像，请重试"})

    db.execute("BEGIN IMMEDIATE")
    current = oss_avatar(db, username, storage)
    if not pending_oss_avatar(db, auth, storage, upload_id):
        db.commit()
        if not current or current["object_key"] != object_key:
            storage.discard(object_key)
        if current and current["version"] == upload_id:
            return response(start, "200 OK", user_profile(db, auth["csrf"], username))
        return response(start, "409 Conflict", {"error": "头像上传已失效，请重新选择图片"})

    db.execute("""INSERT INTO admin_oss_avatars(username,bucket,object_key,version) VALUES(?,?,?,?)
        ON CONFLICT(username) DO UPDATE SET bucket=excluded.bucket, object_key=excluded.object_key,
        version=excluded.version""", (username, storage.bucket, object_key, upload_id))
    db.execute("DELETE FROM admin_avatar_uploads WHERE username=?", (username,))
    db.commit()
    if current and current["object_key"] != object_key:
        storage.discard(current["object_key"])
    return response(start, "200 OK", user_profile(db, auth["csrf"], username))


def metric_count(value):
    # Xray's JSON encodes protobuf int64 values as decimal strings.
    if isinstance(value, str) and value.isascii() and value.isdecimal() and len(value) <= 20:
        value = int(value)
    return value if type(value) is int and 0 <= value < 2**64 else None


def hysteria_stats(endpoint, path, secret):
    try:
        address = urlsplit(endpoint)
        if address.scheme != "http" or address.hostname not in ("127.0.0.1", "::1") or not address.port:
            return None
        connection = http.client.HTTPConnection(address.hostname, address.port, timeout=1)
        try:
            connection.request("GET", path, headers={"Authorization": secret})
            reply = connection.getresponse()
            if reply.status != 200:
                return None
            limit = 256 * 1024
            body = reply.read(limit + 1)
            if len(body) > limit:
                return None
            data = json.loads(body)
            return data if isinstance(data, dict) else None
        finally:
            connection.close()
    except (OSError, http.client.HTTPException, ValueError):
        return None


def xray_stats(address, command, argument):
    try:
        endpoint = urlsplit("//" + address)
        if endpoint.hostname not in ("127.0.0.1", "::1") or not endpoint.port or endpoint.netloc != address:
            return {}
        result = subprocess.run(
            [os.environ.get("VPN_XRAY_BINARY", "xray"), "api", command, f"-server={address}", "-timeout=1", argument],
            check=True, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=1.5,
        )
        data = json.loads(result.stdout)
        return data if isinstance(data, dict) else {}
    except (OSError, subprocess.SubprocessError, ValueError):
        return {}


def usage_identities(devices, protocol, default):
    configured = devices.get(protocol)
    identities = {default: None} if default else {}
    if isinstance(configured, dict):
        identities.update({identity: name.strip() for identity, name in configured.items()
                           if identity and isinstance(name, str) and name.strip()})
    return identities


def usage_total(values):
    return sum(values) if values and None not in values else None


def usage_device(protocol, identity, name, online_count, ips, upload=None, download=None):
    # A mapped device keeps its ID across IP changes and display-name edits.
    device_id = digest(json.dumps([protocol, identity, [] if name else ips]))
    return {"deviceId": device_id, "protocol": protocol, "name": name, "ips": ips,
            "online": None if online_count is None else online_count > 0,
            "uploadBytes": upload, "downloadBytes": download}


def xray_online_ips(address, email):
    record = xray_stats(address, "statsonlineiplist", f"-email={email}")
    if record.get("name") != f"user>>>{email}>>>online" or not isinstance(record.get("ips"), dict):
        return []
    ips = set()
    for ip in record["ips"]:
        try:
            ips.add(str(ipaddress.ip_address(ip)))
        except ValueError:
            continue
    return sorted(ips)


def xray_online(address, email):
    online = xray_stats(address, "statsonline", f"-email={email}").get("stat")
    count = metric_count(online.get("value", 0)) if (
        isinstance(online, dict) and online.get("name") == f"user>>>{email}>>>online"
    ) else None
    return count, xray_online_ips(address, email) if count else []


def subscription_usage():
    directory, _ = settings()
    try:
        configured = json.loads((directory / "usage-devices.json").read_text(encoding="utf-8"))
    except (OSError, ValueError):
        configured = {}
    if not isinstance(configured, dict):
        configured = {}

    hysteria_url = os.environ.get("VPN_HY2_STATS_URL")
    xray_address = os.environ.get("VPN_XRAY_STATS_SERVER")
    hy2_identities = usage_identities(configured, "hysteria2", os.environ.get("VPN_HY2_STATS_ID")) if hysteria_url else {}
    xray_identities = usage_identities(configured, "xray", os.environ.get("VPN_XRAY_STATS_EMAIL")) if xray_address else {}
    secret = os.environ.get("VPN_HY2_STATS_SECRET")
    hy2_online = hy2_traffic = None
    if hy2_identities and secret:
        hy2_online = _usage_stats_pool.submit(hysteria_stats, hysteria_url, "/online", secret)
        hy2_traffic = _usage_stats_pool.submit(hysteria_stats, hysteria_url, "/traffic", secret)
    xray_requests = {
        email: (
            _usage_stats_pool.submit(xray_online, xray_address, email),
            _usage_stats_pool.submit(xray_stats, xray_address, "statsquery", f"-pattern=user>>>{email}>>>traffic>>>"),
        )
        for email in xray_identities
    }

    sources = []
    devices = []
    details_incomplete = False
    if hysteria_url:
        details_incomplete |= not hy2_identities
        online = hy2_online.result() if hy2_online is not None else None
        traffic = hy2_traffic.result() if hy2_traffic is not None else None
        counts, uploads, downloads = [], [], []
        for identity, name in hy2_identities.items():
            count = metric_count(online.get(identity, 0)) if online is not None else None
            counters = traffic.get(identity, {"tx": 0, "rx": 0}) if traffic is not None else None
            counters = counters if isinstance(counters, dict) else {}
            upload, download = metric_count(counters.get("tx")), metric_count(counters.get("rx"))
            counts.append(count)
            uploads.append(upload)
            downloads.append(download)
            if name:
                # Multiple clients on one identity have a shared counter.
                device_traffic = (None, None) if count is not None and count > 1 else (upload, download)
                devices.append(usage_device("hysteria2", identity, name, count, [], *device_traffic))
            else:
                # An unmapped identity still shows its aggregate counter in the details table.
                devices.append(usage_device("hysteria2", identity, None, count, [], upload, download))
            # The Hysteria statistics API does not report client source IPs.
            details_incomplete |= count != 0 or None in (upload, download)
        sources.append({
            "protocol": "hysteria2",
            "onlineCount": usage_total(counts),
            "uploadBytes": usage_total(uploads),
            "downloadBytes": usage_total(downloads),
        })

    if xray_address:
        details_incomplete |= not xray_identities
        counts, uploads, downloads = [], [], []
        all_ips = set()
        complete_ips = True
        for email, name in xray_identities.items():
            prefix = f"user>>>{email}>>>"
            online, traffic_stats = xray_requests[email]
            online_count, ips = online.result()
            traffic = traffic_stats.result().get("stat")
            counters = {
                row["name"]: metric_count(row.get("value", 0))
                for row in traffic if isinstance(row, dict) and isinstance(row.get("name"), str)
            } if isinstance(traffic, list) else {}
            upload = counters.get(prefix + "traffic>>>uplink")
            download = counters.get(prefix + "traffic>>>downlink")
            counts.append(online_count)
            uploads.append(upload)
            downloads.append(download)
            all_ips.update(ips)
            complete_ips &= len(ips) == online_count
            details_incomplete |= len(ips) != online_count or (bool(ips) and not name)
            if name:
                details_incomplete |= None in (upload, download)
                devices.append(usage_device("xray", email, name, online_count, ips, upload, download))
            elif ips:
                devices.extend(usage_device("xray", email, None, 1, [ip]) for ip in ips)
            else:
                # Without a source IP list, keep one aggregate row per identity.
                devices.append(usage_device("xray", email, None, online_count, [], upload, download))
        sources.append({
            "protocol": "xray",
            "onlineCount": len(all_ips) if xray_identities and complete_ips else counts[0] if len(counts) == 1 else None,
            "uploadBytes": usage_total(uploads),
            "downloadBytes": usage_total(downloads),
        })

    return {"sources": sources, "devices": devices, "detailsIncomplete": details_incomplete,
            "observedAt": int(time.time())}


def login(environ, start, payload):
    accounts = admin_accounts()
    if not accounts:
        return response(start, "503 Service Unavailable", {"error": "管理员登录尚未配置"})
    now = int(time.time())
    ip = digest(environ.get("HTTP_X_REAL_IP", environ.get("REMOTE_ADDR", "unknown")))
    with connect() as db:
        db.execute("BEGIN IMMEDIATE")
        db.execute("DELETE FROM login_attempts WHERE requested<=?", (now - 300,))
        own, total = db.execute("SELECT COUNT(CASE WHEN ip_hash=? THEN 1 END), COUNT(*) FROM login_attempts",
                                (ip,)).fetchone()
        if own >= 8 or total >= 100:
            return response(start, "429 Too Many Requests", {"error": "尝试过于频繁，请五分钟后重试"}, headers=[("Retry-After", "300")])
        db.execute("INSERT INTO login_attempts VALUES(?,?)", (ip, now))
    username, password = payload.get("username", ""), payload.get("password", "")
    if not isinstance(username, str) or not isinstance(password, str) or len(password) > 256:
        return response(start, "401 Unauthorized", {"error": "账号或密码不正确"})
    encoded = accounts.get(username, "")
    valid_password = verify_password(password, encoded or password_hash() or next(iter(accounts.values())))
    if not encoded or not valid_password:
        return response(start, "401 Unauthorized", {"error": "账号或密码不正确"})
    key, csrf = secrets.token_urlsafe(32), secrets.token_urlsafe(24)
    with connect() as db:
        db.execute("DELETE FROM sessions WHERE expires<=?", (now,))
        db.execute("INSERT INTO sessions(hash,csrf,expires,auth_hash) VALUES(?,?,?,?)", (digest(key), csrf, now + 14400, credential_fingerprint(username, encoded)))
        _, base = settings()
        secure = "; Secure" if base.startswith("https://") else ""
        return response(start, "200 OK", user_profile(db, csrf, username), headers=[
            ("Set-Cookie", f"{COOKIE}={key}; Path=/; HttpOnly; SameSite=Strict; Max-Age=14400{secure}")])


def static_file(path, start):
    web_root = os.environ.get("VPN_WEB_ROOT")
    if not web_root:
        return None
    root = Path(web_root).resolve()
    route = path.rstrip("/").lower() or "/"
    if route in ("/", "/login", "/subscription", "/markdown", "/chat", "/users", "/students", "/picker", "/attendance",
                 "/imagelist", "/text3d", "/regular", "/examples") or route.startswith("/examples/"):
        file = root / "index.html"
    elif path.startswith("/static/") or path in ("/favicon.ico", "/manifest.json", "/robots.txt", "/logo192.png", "/logo512.png"):
        file = (root / path.lstrip("/")).resolve()
        if not file.is_relative_to(root):
            return response(start, "404 Not Found", {"error": "文件不存在"})
    else:
        return None
    if not file.is_file():
        return response(start, "404 Not Found", {"error": "页面尚未构建"})
    mime = mimetypes.guess_type(str(file))[0] or "application/octet-stream"
    return response(start, "200 OK", file.read_bytes(), mime)


def application(environ, start, usage_snapshot=None):
    try:
        return dispatch(environ, start, usage_snapshot)
    except (ValueError, json.JSONDecodeError):
        return response(start, "400 Bad Request", {"error": "请求格式不正确"})
    except Exception:
        # URLs, configuration bodies and authentication payloads are never logged.
        return response(start, "500 Internal Server Error", {"error": "服务暂时不可用，请稍后重试"})


def usage_socket_session(cookies):
    with connect() as db:
        auth = session({"HTTP_COOKIE": cookies}, db)
        return auth and auth["role"] == ADMIN_ROLE


async def usage_socket(scope, receive, send, snapshot):
    await receive()  # websocket.connect
    headers = dict(scope["headers"])
    cookies = headers.get(b"cookie", b"").decode("latin-1")
    if (scope["path"] != "/api/usage/ws" or
            headers.get(b"origin") != settings()[1].encode() or
            not await asyncio.to_thread(usage_socket_session, cookies)):
        await send({"type": "websocket.close", "code": 1008})
        return

    await send({"type": "websocket.accept"})
    while True:
        data = await snapshot()
        if not await asyncio.to_thread(usage_socket_session, cookies):
            await send({"type": "websocket.close", "code": 1008})
            return
        try:
            await send({"type": "websocket.send", "text": data})
        except OSError:
            return
        try:
            event = await asyncio.wait_for(receive(), timeout=USAGE_INTERVAL)
        except asyncio.TimeoutError:
            continue
        if event["type"] != "websocket.disconnect":
            await send({"type": "websocket.close", "code": 1008})
        return


def chat_socket_page(cookies, cursor):
    with connect() as db:
        auth = session({"HTTP_COOKIE": cookies}, db)
        if auth and auth["role"] == ADMIN_ROLE:
            return chat_page(db, auth["username"], "after" if cursor is not None else None, cursor)


async def chat_socket(scope, receive, send, changed):
    await receive()  # websocket.connect
    headers = dict(scope["headers"])
    cookies = headers.get(b"cookie", b"").decode("latin-1")
    try:
        direction, cursor = chat_cursor(scope.get("query_string", b"").decode("ascii"))
        if direction == "before" or headers.get(b"origin") != settings()[1].encode():
            raise ValueError("invalid chat connection")
    except ValueError:
        await send({"type": "websocket.close", "code": 1008})
        return

    receiver = None
    try:
        while True:
            # Subscribe before reading SQLite so a write during the read also wakes this connection.
            current_change = changed()
            page = await asyncio.to_thread(chat_socket_page, cookies, cursor)
            if page is None:
                await send({"type": "websocket.close", "code": 1008})
                return
            initial = receiver is None
            if initial:
                await send({"type": "websocket.accept"})
                receiver = asyncio.create_task(receive())
            if initial or page["messages"]:
                await send({"type": "websocket.send", "text": json.dumps(page, ensure_ascii=False, separators=(",", ":"))})

            catch_up = cursor is not None and page["hasMore"]
            if page["messages"]:
                cursor = page["messages"][-1]["id"]
            elif cursor is None:
                cursor = 0
            if not catch_up and not receiver.done():
                update = asyncio.create_task(current_change.wait())
                try:
                    await asyncio.wait((receiver, update), timeout=CHAT_SOCKET_RECHECK,
                                       return_when=asyncio.FIRST_COMPLETED)
                finally:
                    update.cancel()
                    with suppress(asyncio.CancelledError):
                        await update
            if receiver.done():
                if receiver.result()["type"] != "websocket.disconnect":
                    await send({"type": "websocket.close", "code": 1008})
                return
    except OSError:
        return
    finally:
        if receiver is not None:
            receiver.cancel()
            await asyncio.gather(receiver, return_exceptions=True)


def create_asgi_app():
    from a2wsgi import WSGIMiddleware

    usage_lock = Lock()
    usage_payload = None
    sampled_at = 0
    socket_sample_lock = None
    chat_changed = None

    def chat_change_event():
        nonlocal chat_changed
        if chat_changed is None:
            chat_changed = asyncio.Event()
        return chat_changed

    def usage_snapshot():
        nonlocal usage_payload, sampled_at
        # HTTP and WebSocket requests share one sample and one refresh per interval.
        with usage_lock:
            if usage_payload is None or time.monotonic() - sampled_at >= USAGE_INTERVAL:
                usage_payload = json.dumps(subscription_usage(), ensure_ascii=False, separators=(",", ":"))
                sampled_at = time.monotonic()
            return usage_payload

    async def snapshot():
        nonlocal socket_sample_lock
        if socket_sample_lock is None:
            socket_sample_lock = asyncio.Lock()
        # Wait in the event loop when another socket is already fetching a sample.
        async with socket_sample_lock:
            return await asyncio.to_thread(usage_snapshot)

    def http_application(environ, start):
        return application(environ, start, usage_snapshot)

    http_app = WSGIMiddleware(http_application)

    async def asgi_app(scope, receive, send):
        if scope["type"] == "lifespan":
            await receive()
            # Keep the WAL open between requests so idle periods do not trigger a checkpoint.
            with connect() as db:
                db.execute("SELECT id FROM state WHERE id=1").fetchone()
                await send({"type": "lifespan.startup.complete"})
                await receive()
            await send({"type": "lifespan.shutdown.complete"})
            return
        if scope["type"] == "websocket":
            if scope["path"] == "/api/chat/ws":
                await chat_socket(scope, receive, send, chat_change_event)
            else:
                await usage_socket(scope, receive, send, snapshot)
            return

        if scope.get("path") == "/api/chat/messages" and scope.get("method") == "POST":
            async def send_chat_response(event):
                nonlocal chat_changed
                if event["type"] == "http.response.start" and event["status"] == 200 and chat_changed is not None:
                    chat_changed.set()
                    chat_changed = asyncio.Event()
                await send(event)

            await http_app(scope, receive, send_chat_response)
            return

        await http_app(scope, receive, send)

    return asgi_app


def dispatch(environ, start, usage_snapshot=None):
    path, method = environ.get("PATH_INFO", "/"), environ.get("REQUEST_METHOD", "GET")
    if method not in ("GET", "POST"):
        return response(start, "405 Method Not Allowed", {"error": "不支持的请求方法"})
    if method == "GET" and path == "/healthz":
        return response(start, "200 OK", {"ok": True, "revision": os.environ.get("VPN_RELEASE", "development")})
    if method == "GET" and not path.startswith(("/api/", "/sub/")):
        return static_file(path, start) or response(start, "404 Not Found", {"error": "页面不存在"})
    if method == "POST":
        if environ.get("HTTP_ORIGIN") != settings()[1]:
            return response(start, "403 Forbidden", {"error": "请求来源不匹配"})
        if path == "/api/session":
            return login(environ, start, body_json(environ))
    with connect() as db:
        if method == "GET" and path.startswith("/sub/"):
            token = db.execute("SELECT token FROM state WHERE id=1").fetchone()[0]
            expected = "/sub/" + token + "/clash.yaml"
            if not hmac.compare_digest(path.encode(), expected.encode()):
                return response(start, "404 Not Found", {"error": "订阅链接不存在或已失效"})
            content = (settings()[0] / "client.yaml").read_bytes()
            if not db.execute("UPDATE state SET downloads=downloads+1,last_download=? WHERE id=1 AND token=?",
                              (int(time.time()), token)).rowcount:
                return response(start, "404 Not Found", {"error": "订阅链接不存在或已失效"})
            return response(start, "200 OK", content, "application/yaml; charset=utf-8", [
                ("Content-Disposition", "attachment; filename=zml-proxy"), ("profile-title", "zml-proxy"), ("profile-update-interval", "24")])
        auth = session(environ, db)
        if not auth:
            return response(start, "401 Unauthorized", {"error": "请先登录管理台"})
        if auth["role"] != ADMIN_ROLE and path not in SHARED_API_PATHS:
            return response(start, "403 Forbidden", {"error": "此操作需要管理员权限"})
        if method == "POST" and not hmac.compare_digest(environ.get("HTTP_X_CSRF_TOKEN", ""), auth["csrf"]):
            return response(start, "403 Forbidden", {"error": "请求校验失败，请重新登录"})
        if path == "/api/user/avatar":
            return avatar_response(environ, start, db, auth)
        if method == "POST":
            if path == "/api/students/import":
                return import_students(environ, db, start)
            if path == "/api/students/import/chunk":
                return import_chunk(environ, db, start)
            if path == "/api/chat/images/chunk":
                return upload_chat_image_chunk(environ, db, start, auth)
            payload = body_json(environ)
            if path == "/api/students/import/start":
                return import_start(db, start, payload)
            if path == "/api/students/import/finish":
                return import_finish(db, start, payload)
            if path == "/api/chat/messages":
                return send_chat_message(db, start, auth, payload)
            if path == "/api/chat/images/start":
                return start_chat_image_upload(db, start, auth, payload)
            if path == "/api/users/role":
                return update_user_role(db, start, auth, payload)
            if path == "/api/students":
                return save_student(db, start, payload)
            if path == "/api/students/delete":
                return delete_student(db, start, payload)
            if path == "/api/students/classes":
                return save_student_class(db, start, payload)
            if path == "/api/students/classes/delete":
                return delete_student_class(db, start, payload)
            if path == "/api/attendance":
                return mark_attendance(db, start, payload)
            if path in ("/api/user/avatar/upload", "/api/user/avatar/complete"):
                storage = avatar_storage()
                if not storage:
                    return response(start, "404 Not Found", {"error": "OSS 头像上传尚未启用"})
                if path == "/api/user/avatar/upload":
                    return start_oss_avatar_upload(start, db, auth, storage)
                return complete_oss_avatar_upload(start, db, auth, storage, payload.get("uploadId"))
        if path == "/api/user" and method == "GET":
            return response(start, "200 OK", user_profile(db, auth["csrf"], auth["username"], auth["role"]))
        if path == "/api/users" and method == "GET":
            return response(start, "200 OK", {"users": configured_users(db)})
        if path == "/api/students" and method == "GET":
            return response(start, "200 OK", {
                **students(db), "classes": [row["name"] for row in db.execute("SELECT name FROM student_classes ORDER BY rowid")],
            })
        if path == "/api/attendance" and method == "GET":
            day = attendance_day(parse_qs(environ.get("QUERY_STRING", "")).get("date", [None])[0])
            return response(start, "200 OK", students(db, day))
        if path == "/api/chat/messages" and method == "GET":
            direction, cursor = chat_cursor(environ.get("QUERY_STRING", ""))
            return response(start, "200 OK", chat_page(db, auth["username"], direction, cursor))
        if method == "GET" and (match := re.fullmatch(r"/api/chat/images/([0-9]{1,19})(?:/([0-9]{1,2}))?", path)):
            return serve_chat_image(environ, db, start, int(match[1]), int(match[2] or "0"))
        if path in ("/api/subscription", "/api/state") and method == "GET":
            return response(start, "200 OK", subscription_state(db))
        if path == "/api/usage" and method == "GET":
            body = usage_snapshot().encode() if usage_snapshot is not None else subscription_usage()
            return response(start, "200 OK", body)
        if path == "/api/reset" and method == "POST":
            if payload.get("confirm") is not True:
                return response(start, "400 Bad Request", {"error": "请确认重置订阅链接"})
            db.execute("UPDATE state SET token=?,version=version+1,updated=? WHERE id=1", (secrets.token_urlsafe(32), int(time.time())))
            return response(start, "200 OK", subscription_state(db))
        if path == "/api/logout" and method == "POST":
            db.execute("DELETE FROM sessions WHERE hash=?", (auth["hash"],))
            return response(start, "200 OK", {"ok": True}, headers=[("Set-Cookie", COOKIE + "=; Path=/; HttpOnly; SameSite=Strict; Secure; Max-Age=0")])
        return response(start, "404 Not Found", {"error": "页面不存在"})


if __name__ == "__main__":
    import argparse
    parser = argparse.ArgumentParser()
    parser.add_argument("--init", action="store_true")
    parser.add_argument("--port", type=int, default=8765)
    args = parser.parse_args()
    initialize()
    if not args.init:
        import uvicorn

        uvicorn.run(create_asgi_app(), host="127.0.0.1", port=args.port, lifespan="on",
                    ws="websockets-sansio", ws_max_size=4096, access_log=False,
                    timeout_graceful_shutdown=5)
