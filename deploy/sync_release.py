#!/usr/bin/env python3
"""Fetch a tested public release, switch atomically, health-check and roll back."""
import fcntl
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import re
import shutil
import subprocess
import tempfile
import time
import urllib.error
import urllib.request

STATE = Path(os.environ.get("VPN_DEPLOY_STATE", "/var/lib/vpn-demo-deploy"))
BASE = Path(os.environ.get("VPN_DEPLOY_BASE", "/opt/vpn-console"))
REMOTE = "https://github.com/1873575791/demo.git"
REPO = STATE / "release.git"
RELEASE_ENV = Path("/etc/vpn-demo-deploy/release.env")

def git(*args):
    return subprocess.check_output(["git", f"--git-dir={REPO}", *args], timeout=90)

def atomic(path, data, mode=0o600):
    fd, name = tempfile.mkstemp(prefix=".deploy-", dir=path.parent)
    try:
        with os.fdopen(fd, "wb") as f:
            f.write(data); f.flush(); os.fsync(f.fileno()); os.fchmod(f.fileno(), mode)
        os.replace(name, path)
    finally:
        Path(name).unlink(missing_ok=True)

def activate(target):
    temporary = BASE / ".current-next"
    temporary.unlink(missing_ok=True)
    temporary.symlink_to(target)
    os.replace(temporary, BASE / "current")

def health(source):
    for _ in range(15):
        try:
            with urllib.request.urlopen("http://127.0.0.1:8765/healthz", timeout=2) as r:
                data = json.load(r)
                if data.get("ok") and data.get("revision") == source:
                    try:
                        urllib.request.urlopen("http://127.0.0.1:8765/api/state", timeout=2)
                    except urllib.error.HTTPError as e:
                        if e.code == 401:
                            return True
        except (OSError, ValueError):
            pass
        time.sleep(1)
    return False

def sync():
    if not REPO.is_dir():
        git("init", "--bare", "--quiet")
    git("fetch", "--quiet", "--depth=1", "--no-tags", REMOTE, "refs/heads/production-release")
    revision = git("rev-parse", "FETCH_HEAD").decode().strip()
    marker = STATE / "installed.json"
    if marker.exists() and json.loads(marker.read_text()).get("release") == revision:
        return
    source = git("show", f"{revision}:SOURCE_COMMIT").decode().strip()
    if not re.fullmatch(r"[0-9a-f]{40}", source):
        raise ValueError("Invalid source revision")
    entries = git("ls-tree", "-rz", revision).split(b"\0")
    paths = set()
    for entry in filter(None, entries):
        meta, rawpath = entry.split(b"\t", 1)
        path = rawpath.decode()
        if not meta.startswith(b"100644 blob ") or not re.fullmatch(r"[A-Za-z0-9_.\-/]+", path) or any(x in ("..", ".") for x in PurePosixPath(path).parts):
            raise ValueError("Unsafe release entry")
        if path not in {"SOURCE_COMMIT", "SHA256SUMS", "backend/server.py", "backend/configure_admin.py"} and not path.startswith("web/"):
            raise ValueError("Unexpected release entry")
        paths.add(path)
    if not {"web/index.html", "backend/server.py", "backend/configure_admin.py", "SOURCE_COMMIT", "SHA256SUMS"} <= paths or len(paths) > 500:
        raise ValueError("Incomplete release")
    sums = {}
    for line in git("show", f"{revision}:SHA256SUMS").decode().splitlines():
        checksum, path = line.split("  ", 1)
        if not re.fullmatch(r"[0-9a-f]{64}", checksum) or path in sums:
            raise ValueError("Invalid release manifest")
        sums[path] = checksum
    if set(sums) != paths - {"SOURCE_COMMIT", "SHA256SUMS"}:
        raise ValueError("Manifest mismatch")
    release = BASE / "releases" / source
    if not release.exists():
        stage = Path(tempfile.mkdtemp(prefix=".stage-", dir=release.parent))
        total = 0
        try:
            for path, checksum in sums.items():
                data = git("show", f"{revision}:{path}")
                total += len(data)
                if total > 50_000_000 or hashlib.sha256(data).hexdigest() != checksum:
                    raise ValueError("Release checksum or size invalid")
                target = stage / path
                target.parent.mkdir(parents=True, exist_ok=True, mode=0o755)
                target.write_bytes(data); target.chmod(0o644)
            for directory in stage.rglob("*"):
                if directory.is_dir():
                    directory.chmod(0o755)
            stage.chmod(0o755)
            os.replace(stage, release)
        finally:
            if stage.exists():
                shutil.rmtree(stage)
    previous = (BASE / "current").resolve(strict=True)
    previous_env = RELEASE_ENV.read_bytes()
    try:
        atomic(RELEASE_ENV, f"VPN_RELEASE={source}\n".encode())
        activate(release)
        subprocess.run(["systemctl", "restart", "vpn-console"], check=True, timeout=45)
        if not health(source):
            raise RuntimeError("New release health check failed")
    except Exception:
        activate(previous)
        atomic(RELEASE_ENV, previous_env)
        subprocess.run(["systemctl", "restart", "vpn-console"], check=True, timeout=45)
        raise
    atomic(marker, json.dumps({"release": revision, "source": source, "previous": str(previous)}).encode())
    print(f"Deployed {source}; previous release retained")

if __name__ == "__main__":
    STATE.mkdir(mode=0o700, parents=True, exist_ok=True)
    with (STATE / "deploy.lock").open("w") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        sync()
