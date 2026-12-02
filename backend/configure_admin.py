#!/usr/bin/env python3
"""Run on the server; read the administrator password without echoing it."""
import getpass
import argparse
import json
import os
import pwd
from pathlib import Path
import tempfile
from server import ADMIN_USERNAME, hash_password

def main():
    if os.geteuid() != 0:
        raise SystemExit("Run with sudo on the server.")
    parser = argparse.ArgumentParser()
    parser.add_argument("--username", default=ADMIN_USERNAME)
    args = parser.parse_args()
    if not (args.username.isascii() and args.username.isdecimal() and len(args.username) == 11):
        raise SystemExit("Administrator username must contain 11 digits.")
    password = getpass.getpass("Administrator password (hidden): ")
    confirmation = getpass.getpass("Confirm password (hidden): ")
    if password != confirmation or len(password) < 8:
        raise SystemExit("Passwords must match and contain at least 8 characters.")
    value = hash_password(password)
    if args.username != ADMIN_USERNAME:
        target = Path("/var/lib/vpn-console/admin-accounts.json")
        accounts = json.loads(target.read_text()) if target.exists() else {}
        if not isinstance(accounts, dict):
            raise SystemExit("Invalid accounts file; no changes made.")
        accounts[args.username] = value
        owner = pwd.getpwnam("vpn-console")
        fd, name = tempfile.mkstemp(prefix=".vpn-admin-", dir=target.parent)
        try:
            with os.fdopen(fd, "w") as stream:
                os.fchmod(stream.fileno(), 0o600)
                os.fchown(stream.fileno(), owner.pw_uid, owner.pw_gid)
                json.dump(accounts, stream)
                stream.flush()
                os.fsync(stream.fileno())
            os.replace(name, target)
        finally:
            Path(name).unlink(missing_ok=True)
        print("Additional administrator configured. Existing administrator preserved.")
        return
    fd, name = tempfile.mkstemp(prefix=".vpn-admin-", dir="/etc")
    with os.fdopen(fd, "w") as stream:
        os.fchmod(stream.fileno(), 0o600)
        stream.write("VPN_ADMIN_PASSWORD_HASH='" + value + "'\n")
        stream.flush()
        os.fsync(stream.fileno())
    os.replace(name, "/etc/vpn-console-admin.env")
    print("Administrator password configured. No password was printed or stored in Git.")

if __name__ == "__main__":
    main()
