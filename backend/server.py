"""Administrator subscription console. Runtime credentials and VPN data stay off Git."""

import base64
import hashlib
import hmac
import http.client
import json
import mimetypes
import os
import re
import secrets
import sqlite3
import struct
import subprocess
import time
from contextlib import contextmanager
from datetime import datetime, timezone
from http.cookies import CookieError, SimpleCookie
from pathlib import Path
from urllib.parse import quote, urlsplit

ROOT = Path(__file__).resolve().parent
ADMIN_USERNAME = "18735755791"
COOKIE = "vpn_session"
ITERATIONS = 600_000
MAX_AVATAR_BYTES = 512 * 1024
MAX_AVATAR_SIZE = 256
OSS_UPLOAD_TTL = 300
OSS_SIGNATURE_VERSION = "OSS4-HMAC-SHA256"
_oss_role_credentials = None


def digest(value):
    return hashlib.sha256(value.encode()).hexdigest()


def hash_password(password):
    salt = secrets.token_hex(24)
    value = hashlib.pbkdf2_hmac("sha256", password.encode(), bytes.fromhex(salt), ITERATIONS)
    return f"pbkdf2_sha256${ITERATIONS}${salt}${value.hex()}"


def password_hash():
    return os.environ.get("VPN_ADMIN_PASSWORD_HASH", "")


def admin_accounts():
    accounts = {ADMIN_USERNAME: password_hash()} if password_hash() else {}
    try:
        extra = json.loads((settings()[0] / "admin-accounts.json").read_text())
        if isinstance(extra, dict):
            accounts.update({name: value for name, value in extra.items()
                             if isinstance(name, str) and name.isascii() and name.isdecimal()
                             and len(name) == 11 and name != ADMIN_USERNAME and isinstance(value, str) and value})
    except (OSError, ValueError):
        pass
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
        db.execute("CREATE TABLE IF NOT EXISTS login_attempts (ip_hash TEXT NOT NULL, requested INTEGER NOT NULL)")
        db.execute("CREATE INDEX IF NOT EXISTS login_attempts_time ON login_attempts(requested)")
        db.execute("""CREATE TABLE IF NOT EXISTS admin_avatars (
            username TEXT PRIMARY KEY, image BLOB NOT NULL, version TEXT NOT NULL)""")
        db.execute("""CREATE TABLE IF NOT EXISTS admin_oss_avatars (
            username TEXT PRIMARY KEY, bucket TEXT NOT NULL, object_key TEXT NOT NULL, version TEXT NOT NULL)""")
        db.execute("""CREATE TABLE IF NOT EXISTS admin_avatar_uploads (
            username TEXT PRIMARY KEY, session_hash TEXT NOT NULL, bucket TEXT NOT NULL,
            upload_id TEXT NOT NULL, expires INTEGER NOT NULL)""")
        db.execute("INSERT OR IGNORE INTO state(id,admin_hash,token,version,updated) VALUES(1,?,?,1,?)",
                   (digest(secrets.token_urlsafe(32)), secrets.token_urlsafe(32), int(time.time())))
    (directory / "state.sqlite").chmod(0o600)


def response(start, status, body, content_type="application/json; charset=utf-8", headers=None):
    if not isinstance(body, bytes):
        body = json.dumps(body, ensure_ascii=False).encode()
    storage = avatar_storage() if content_type.startswith("text/html") else None
    connect_origin = f" {storage.origin}" if storage else ""
    security = [
        ("Content-Type", content_type), ("Content-Length", str(len(body))),
        ("Cache-Control", "no-store"), ("X-Content-Type-Options", "nosniff"),
        ("Referrer-Policy", "no-referrer"), ("X-Frame-Options", "DENY"),
        ("Content-Security-Policy", "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; "
         f"connect-src 'self'{connect_origin}; frame-ancestors 'none'; base-uri 'none'; form-action 'self'"),
    ]
    start(status, security + (headers or []))
    return [body]


def body_json(environ):
    length = int(environ.get("CONTENT_LENGTH") or "0")
    if not 0 <= length <= 4096 or environ.get("CONTENT_TYPE", "").split(";")[0] != "application/json":
        raise ValueError("invalid body")
    value = json.loads(environ["wsgi.input"].read(length))
    if not isinstance(value, dict):
        raise ValueError("object required")
    return value


def session(environ, db):
    accounts = admin_accounts()
    if not accounts:
        return None
    try:
        cookies = SimpleCookie()
        cookies.load(environ.get("HTTP_COOKIE", ""))
        token = cookies[COOKIE].value
    except (KeyError, ValueError, CookieError):
        return None
    row = db.execute("SELECT * FROM sessions WHERE hash=? AND expires>?",
                     (digest(token), int(time.time()))).fetchone()
    if row:
        for username, encoded in accounts.items():
            if hmac.compare_digest(row["auth_hash"] or "", credential_fingerprint(username, encoded)):
                return {**dict(row), "username": username}
    return None


def subscription_state(db):
    _, base = settings()
    row = db.execute("SELECT * FROM state WHERE id=1").fetchone()
    return {
        "subscriptionUrl": base + "/sub/" + row["token"] + "/clash.yaml",
        "version": row["version"], "updatedAt": row["updated"],
        "downloads": row["downloads"], "lastDownload": row["last_download"],
        "server": urlsplit(base).hostname,
    }


def oss_avatar(db, username, storage):
    if storage:
        return db.execute("SELECT object_key,version FROM admin_oss_avatars WHERE username=? AND bucket=?",
                          (username, storage.bucket)).fetchone()
    return None


def user_profile(db, csrf, username):
    storage = avatar_storage()
    avatar = oss_avatar(db, username, storage)
    if avatar is None:
        avatar = db.execute("SELECT version FROM admin_avatars WHERE username=?", (username,)).fetchone()
    profile = {
        "username": username, "csrf": csrf,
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
            try:
                image = storage.object_request("GET", remote["object_key"])
            except OSError:
                return response(start, "503 Service Unavailable", {"error": "暂时无法读取 OSS 头像"})
            if image is None:
                return response(start, "404 Not Found", {"error": "头像不存在"})
            if len(image) > MAX_AVATAR_BYTES or not avatar_dimensions(image, "image/png"):
                return response(start, "502 Bad Gateway", {"error": "OSS 头像内容无效"})
            return response(start, "200 OK", image, "image/png")
        avatar = db.execute("SELECT image FROM admin_avatars WHERE username=?", (username,)).fetchone()
        if avatar is None:
            return response(start, "404 Not Found", {"error": "尚未设置头像"})
        image = avatar["image"]
        return response(start, "200 OK", image, "image/jpeg" if image.startswith(b"\xff\xd8") else "image/png")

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
    return response(start, "200 OK", user_profile(db, auth["csrf"], username))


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


def subscription_usage():
    sources = []
    hysteria_url = os.environ.get("VPN_HY2_STATS_URL")
    if hysteria_url:
        client_id = os.environ.get("VPN_HY2_STATS_ID")
        secret = os.environ.get("VPN_HY2_STATS_SECRET")
        online = traffic = None
        if client_id and secret:
            online = hysteria_stats(hysteria_url, "/online", secret)
            traffic = hysteria_stats(hysteria_url, "/traffic", secret)
        counters = traffic.get(client_id, {"tx": 0, "rx": 0}) if traffic is not None else None
        counters = counters if isinstance(counters, dict) else {}
        sources.append({
            "protocol": "hysteria2",
            "onlineCount": metric_count(online.get(client_id, 0)) if online is not None else None,
            "uploadBytes": metric_count(counters.get("tx")),
            "downloadBytes": metric_count(counters.get("rx")),
        })

    xray_address = os.environ.get("VPN_XRAY_STATS_SERVER")
    if xray_address:
        email = os.environ.get("VPN_XRAY_STATS_EMAIL")
        prefix = f"user>>>{email}>>>"
        online_name = prefix + "online"
        online = {}
        traffic = []
        if email:
            online = xray_stats(xray_address, "statsonline", f"-email={email}").get("stat")
            traffic = xray_stats(xray_address, "statsquery", "-pattern=" + prefix + "traffic>>>").get("stat")
        counters = {
            row["name"]: metric_count(row.get("value", 0))
            for row in traffic if isinstance(row, dict) and isinstance(row.get("name"), str)
        } if isinstance(traffic, list) else {}
        sources.append({
            "protocol": "xray",
            "onlineCount": metric_count(online.get("value", 0))
            if isinstance(online, dict) and online.get("name") == online_name else None,
            "uploadBytes": counters.get(prefix + "traffic>>>uplink"),
            "downloadBytes": counters.get(prefix + "traffic>>>downlink"),
        })

    return {"sources": sources, "observedAt": int(time.time())}


def login(environ, start, payload):
    accounts = admin_accounts()
    if not accounts:
        return response(start, "503 Service Unavailable", {"error": "管理员登录尚未配置"})
    now = int(time.time())
    ip = digest(environ.get("HTTP_X_REAL_IP", environ.get("REMOTE_ADDR", "unknown")))
    with connect() as db:
        db.execute("BEGIN IMMEDIATE")
        db.execute("DELETE FROM login_attempts WHERE requested<=?", (now - 300,))
        own = db.execute("SELECT COUNT(*) FROM login_attempts WHERE ip_hash=?", (ip,)).fetchone()[0]
        total = db.execute("SELECT COUNT(*) FROM login_attempts").fetchone()[0]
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
        db.execute("DELETE FROM sessions WHERE expires<=? OR auth_hash IS NULL", (now,))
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
    if path in ("/", "/login", "/subscription", "/markdown") or path == "/examples" or path.startswith("/examples/"):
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


def application(environ, start):
    try:
        return dispatch(environ, start)
    except (ValueError, json.JSONDecodeError):
        return response(start, "400 Bad Request", {"error": "请求格式不正确"})
    except Exception:
        # URLs, configuration bodies and authentication payloads are never logged.
        return response(start, "500 Internal Server Error", {"error": "服务暂时不可用，请稍后重试"})


def dispatch(environ, start):
    path, method = environ.get("PATH_INFO", "/"), environ.get("REQUEST_METHOD", "GET")
    directory, base = settings()
    if method not in ("GET", "POST"):
        return response(start, "405 Method Not Allowed", {"error": "不支持的请求方法"})
    if method == "GET" and path == "/healthz":
        return response(start, "200 OK", {"ok": True, "revision": os.environ.get("VPN_RELEASE", "development")})
    if method == "GET" and not path.startswith(("/api/", "/sub/")):
        return static_file(path, start) or response(start, "404 Not Found", {"error": "页面不存在"})
    if method == "POST":
        if environ.get("HTTP_ORIGIN") != base:
            return response(start, "403 Forbidden", {"error": "请求来源不匹配"})
        if path == "/api/session":
            return login(environ, start, body_json(environ))
    with connect() as db:
        if method == "GET" and path.startswith("/sub/"):
            expected = "/sub/" + db.execute("SELECT token FROM state WHERE id=1").fetchone()[0] + "/clash.yaml"
            if not hmac.compare_digest(path.encode(), expected.encode()):
                return response(start, "404 Not Found", {"error": "订阅链接不存在或已失效"})
            content = (directory / "client.yaml").read_bytes()
            db.execute("UPDATE state SET downloads=downloads+1,last_download=? WHERE id=1", (int(time.time()),))
            return response(start, "200 OK", content, "application/yaml; charset=utf-8", [
                ("Content-Disposition", "attachment; filename=zml-proxy"), ("profile-title", "zml-proxy"), ("profile-update-interval", "24")])
        auth = session(environ, db)
        if not auth:
            return response(start, "401 Unauthorized", {"error": "请先登录管理台"})
        if method == "POST" and not hmac.compare_digest(environ.get("HTTP_X_CSRF_TOKEN", ""), auth["csrf"]):
            return response(start, "403 Forbidden", {"error": "请求校验失败，请重新登录"})
        if path == "/api/user/avatar":
            return avatar_response(environ, start, db, auth)
        if method == "POST":
            payload = body_json(environ)
            if path in ("/api/user/avatar/upload", "/api/user/avatar/complete"):
                storage = avatar_storage()
                if not storage:
                    return response(start, "404 Not Found", {"error": "OSS 头像上传尚未启用"})
                if path == "/api/user/avatar/upload":
                    return start_oss_avatar_upload(start, db, auth, storage)
                return complete_oss_avatar_upload(start, db, auth, storage, payload.get("uploadId"))
        if path == "/api/user" and method == "GET":
            return response(start, "200 OK", user_profile(db, auth["csrf"], auth["username"]))
        if path in ("/api/subscription", "/api/state") and method == "GET":
            return response(start, "200 OK", subscription_state(db))
        if path == "/api/usage" and method == "GET":
            return response(start, "200 OK", subscription_usage())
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
    from wsgiref.simple_server import WSGIRequestHandler, make_server
    parser = argparse.ArgumentParser()
    parser.add_argument("--init", action="store_true")
    parser.add_argument("--port", type=int, default=8765)
    args = parser.parse_args()
    initialize()
    if not args.init:
        class QuietHandler(WSGIRequestHandler):
            def log_message(self, *args):
                pass
        with make_server("127.0.0.1", args.port, application, handler_class=QuietHandler) as server:
            print(f"Preview: http://127.0.0.1:{server.server_port}", flush=True)
            server.serve_forever()
