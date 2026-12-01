"""Single-admin subscription console. Runtime credentials and VPN data stay off Git."""

import hashlib
import hmac
import json
import mimetypes
import os
import secrets
import sqlite3
import time
from contextlib import contextmanager
from http.cookies import CookieError, SimpleCookie
from pathlib import Path
from urllib.parse import urlsplit

ROOT = Path(__file__).resolve().parent
ADMIN_USERNAME = "18735755791"
COOKIE = "vpn_session"
ITERATIONS = 600_000


def digest(value):
    return hashlib.sha256(value.encode()).hexdigest()


def hash_password(password):
    salt = secrets.token_hex(24)
    value = hashlib.pbkdf2_hmac("sha256", password.encode(), bytes.fromhex(salt), ITERATIONS)
    return f"pbkdf2_sha256${ITERATIONS}${salt}${value.hex()}"


def password_hash():
    return os.environ.get("VPN_ADMIN_PASSWORD_HASH", "")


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
    if not password_hash():
        return None
    try:
        cookies = SimpleCookie()
        cookies.load(environ.get("HTTP_COOKIE", ""))
        token = cookies[COOKIE].value
    except (KeyError, ValueError, CookieError):
        return None
    return db.execute("SELECT * FROM sessions WHERE hash=? AND expires>? AND auth_hash=?",
                      (digest(token), int(time.time()), digest(password_hash()))).fetchone()


def public_state(db, csrf):
    _, base = settings()
    row = db.execute("SELECT * FROM state WHERE id=1").fetchone()
    return {
        "subscriptionUrl": base + "/sub/" + row["token"] + "/clash.yaml",
        "version": row["version"], "updatedAt": row["updated"],
        "downloads": row["downloads"], "lastDownload": row["last_download"],
        "server": urlsplit(base).hostname, "csrf": csrf, "username": ADMIN_USERNAME,
    }


def login(environ, start, payload):
    encoded = password_hash()
    if not encoded:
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
    valid_password = verify_password(password, encoded)
    if not hmac.compare_digest(username.encode(), ADMIN_USERNAME.encode()) or not valid_password:
        return response(start, "401 Unauthorized", {"error": "账号或密码不正确"})
    key, csrf = secrets.token_urlsafe(32), secrets.token_urlsafe(24)
    with connect() as db:
        db.execute("DELETE FROM sessions WHERE expires<=? OR auth_hash IS NULL OR auth_hash<>?", (now, digest(encoded)))
        db.execute("INSERT INTO sessions(hash,csrf,expires,auth_hash) VALUES(?,?,?,?)", (digest(key), csrf, now + 14400, digest(encoded)))
        _, base = settings()
        secure = "; Secure" if base.startswith("https://") else ""
        return response(start, "200 OK", public_state(db, csrf), headers=[
            ("Set-Cookie", f"{COOKIE}={key}; Path=/; HttpOnly; SameSite=Strict; Max-Age=14400{secure}")])


def static_file(path, start):
    root = Path(os.environ.get("VPN_WEB_ROOT", str(ROOT.parent / "build"))).resolve()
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
        result = static_file(path, start)
        if result is not None:
            return result
    if method == "POST":
        if environ.get("HTTP_ORIGIN") != base:
            return response(start, "403 Forbidden", {"error": "请求来源不匹配"})
        payload = body_json(environ)
        if path == "/api/session":
            return login(environ, start, payload)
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
        if path == "/api/state" and method == "GET":
            return response(start, "200 OK", public_state(db, auth["csrf"]))
        if path == "/api/reset" and method == "POST":
            if payload.get("confirm") is not True:
                return response(start, "400 Bad Request", {"error": "请确认重置订阅链接"})
            db.execute("UPDATE state SET token=?,version=version+1,updated=? WHERE id=1", (secrets.token_urlsafe(32), int(time.time())))
            return response(start, "200 OK", public_state(db, auth["csrf"]))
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
        print(f"Preview: http://127.0.0.1:{args.port}", flush=True)
        make_server("127.0.0.1", args.port, application, handler_class=QuietHandler).serve_forever()
