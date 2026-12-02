"""Administrator subscription console. Runtime credentials and VPN data stay off Git."""

import hashlib
import hmac
import http.client
import json
import mimetypes
import os
import secrets
import sqlite3
import struct
import subprocess
import time
from contextlib import contextmanager
from http.cookies import CookieError, SimpleCookie
from pathlib import Path
from urllib.parse import urlsplit

ROOT = Path(__file__).resolve().parent
ADMIN_USERNAME = "18735755791"
COOKIE = "vpn_session"
ITERATIONS = 600_000
MAX_AVATAR_BYTES = 512 * 1024
MAX_AVATAR_SIZE = 256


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


def initialize():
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
        db.execute("INSERT OR IGNORE INTO state(id,admin_hash,token,version,updated) VALUES(1,?,?,1,?)",
                   (digest(secrets.token_urlsafe(32)), secrets.token_urlsafe(32), int(time.time())))
    (directory / "state.sqlite").chmod(0o600)


def response(start, status, body, content_type="application/json; charset=utf-8", headers=None):
    if not isinstance(body, bytes):
        body = json.dumps(body, ensure_ascii=False).encode()
    security = [
        ("Content-Type", content_type), ("Content-Length", str(len(body))),
        ("Cache-Control", "no-store"), ("X-Content-Type-Options", "nosniff"),
        ("Referrer-Policy", "no-referrer"), ("X-Frame-Options", "DENY"),
        ("Content-Security-Policy", "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'"),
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


def user_profile(db, csrf, username):
    avatar = db.execute("SELECT version FROM admin_avatars WHERE username=?", (username,)).fetchone()
    return {
        "username": username, "csrf": csrf,
        "avatarUrl": f"/api/user/avatar?v={avatar['version']}" if avatar else None,
    }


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
    if environ["REQUEST_METHOD"] == "GET":
        avatar = db.execute("SELECT image FROM admin_avatars WHERE username=?", (username,)).fetchone()
        if avatar is None:
            return response(start, "404 Not Found", {"error": "尚未设置头像"})
        image = avatar["image"]
        return response(start, "200 OK", image, "image/jpeg" if image.startswith(b"\xff\xd8") else "image/png")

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
