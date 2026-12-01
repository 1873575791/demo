#!/usr/bin/env python3
"""One-time server setup. Run from a reviewed checkout as root, after setting the password."""
import hashlib
import os
from pathlib import Path
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import time

ROOT = Path(__file__).resolve().parents[1]
BASE = Path("/opt/vpn-console")
DROPIN = Path("/etc/systemd/system/vpn-console.service.d/demo.conf")
VHOST = Path("/etc/nginx/sites-available/zmlproxy-domain")

def command(*args):
    subprocess.run(args, check=True, timeout=180)

def write(path, value, mode=0o644):
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, name = tempfile.mkstemp(prefix=".setup-", dir=path.parent)
    with os.fdopen(fd, "w") as f:
        f.write(value); f.flush(); os.fsync(f.fileno()); os.fchmod(f.fileno(), mode)
    os.replace(name, path)

def main():
    if os.geteuid() != 0:
        raise SystemExit("Run this installer as root on the existing server.")
    if not Path("/etc/vpn-console-admin.env").is_file():
        raise SystemExit("First run: sudo python3 backend/configure_admin.py")
    if not BASE.joinpath(".venv/bin/gunicorn").is_file() or not VHOST.is_file():
        raise SystemExit("Existing VPN console installation was not found; no changes made.")
    # Subscription state must survive both the migration and a deployment rollback.
    dbpath = Path("/var/lib/vpn-console/state.sqlite")
    with sqlite3.connect(dbpath) as db:
        token_before = hashlib.sha256(db.execute("SELECT token FROM state WHERE id=1").fetchone()[0].encode()).digest()
        backup = Path("/var/backups") / ("vpn-demo-setup-" + str(int(time.time())))
        backup.mkdir(mode=0o700)
        with sqlite3.connect(backup / "state.sqlite") as snapshot:
            db.backup(snapshot)
    original_vhost = VHOST.read_bytes()
    (backup / "nginx.conf").write_bytes(original_vhost)
    previous_dropin = DROPIN.read_bytes() if DROPIN.exists() else None
    if previous_dropin:
        (backup / "demo.conf").write_bytes(previous_dropin)
    releases = BASE / "releases"
    releases.mkdir(mode=0o755, exist_ok=True)
    current = BASE / "current"
    if not current.exists():
        legacy = releases / ("legacy-" + str(int(time.time())))
        (legacy / "backend").mkdir(parents=True, mode=0o755)
        shutil.copy2(BASE / "server.py", legacy / "backend/server.py")
        if (BASE / "static").is_dir():
            shutil.copytree(BASE / "static", legacy / "backend/static")
        if Path("/var/www/vpn-console-react").is_dir():
            shutil.copytree("/var/www/vpn-console-react", legacy / "web")
        for directory in legacy.rglob("*"):
            if directory.is_dir():
                directory.chmod(0o755)
        legacy.chmod(0o755)
        current.symlink_to(legacy)
    previous_current = current.resolve(strict=True)
    deploydir = Path("/usr/local/lib/vpn-demo")
    deploydir.mkdir(mode=0o755, exist_ok=True)
    for name in ["sync_release.py"]:
        shutil.copyfile(ROOT / "deploy" / name, deploydir / name)
        (deploydir / name).chmod(0o644)
    Path("/var/lib/vpn-demo-deploy").mkdir(mode=0o700, exist_ok=True)
    configdir = Path("/etc/vpn-demo-deploy")
    configdir.mkdir(mode=0o700, exist_ok=True)
    release_env = configdir / "release.env"
    if not release_env.exists():
        write(release_env, "VPN_RELEASE=legacy\n", 0o600)
    previous_release_env = release_env.read_bytes()
    for name in ["vpn-demo-deploy.service", "vpn-demo-deploy.timer"]:
        shutil.copyfile(ROOT / "deploy" / name, Path("/etc/systemd/system") / name)
    try:
        write(DROPIN, """[Service]
WorkingDirectory=/opt/vpn-console/current/backend
EnvironmentFile=/etc/vpn-console-admin.env
EnvironmentFile=/etc/vpn-demo-deploy/release.env
Environment=VPN_WEB_ROOT=/opt/vpn-console/current/web
ExecStartPre=/opt/vpn-console/.venv/bin/python /opt/vpn-console/current/backend/server.py --init
""")
        command("systemctl", "daemon-reload")
        command("systemctl", "start", "vpn-demo-deploy.service")
        # React is now served by the same backend origin, including /login and assets.
        lines = original_vhost.decode().splitlines(keepends=True)
        updated = "".join(line for line in lines if "include /etc/nginx/snippets/vpn-frontend-routes.conf;" not in line)
        write(VHOST, updated)
        command("nginx", "-t")
        command("systemctl", "reload", "nginx")
        body = subprocess.check_output(["curl", "-fsS", "--max-time", "15", "--noproxy", "*", "--resolve", "zmlproxy.icu:443:127.0.0.1", "https://zmlproxy.icu/"])
        if body != (current / "web/index.html").read_bytes():
            raise RuntimeError("The domain is not serving the deployed frontend")
        with sqlite3.connect(dbpath) as db:
            after = hashlib.sha256(db.execute("SELECT token FROM state WHERE id=1").fetchone()[0].encode()).digest()
        if after != token_before:
            raise RuntimeError("Subscription token changed unexpectedly")
        subprocess.run(["systemctl", "disable", "--now", "vpn-frontend-sync.timer"], check=False, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        command("systemctl", "enable", "--now", "vpn-demo-deploy.timer")
    except Exception:
        if previous_dropin is None:
            DROPIN.unlink(missing_ok=True)
        else:
            DROPIN.write_bytes(previous_dropin)
        VHOST.write_bytes(original_vhost)
        link = BASE / ".current-rollback"
        link.unlink(missing_ok=True); link.symlink_to(previous_current); os.replace(link, current)
        release_env.write_bytes(previous_release_env)
        command("systemctl", "daemon-reload")
        command("systemctl", "restart", "vpn-console")
        command("nginx", "-t")
        command("systemctl", "reload", "nginx")
        raise
    print("Demo console deployed; original subscription preserved; automatic deployment timer enabled.")
    print("Recovery backup:", backup)

if __name__ == "__main__":
    main()
