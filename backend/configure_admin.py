#!/usr/bin/env python3
"""Run on the server; read the administrator password without echoing it."""
import getpass
import os
from pathlib import Path
import tempfile
from server import hash_password

def main():
    if os.geteuid() != 0:
        raise SystemExit("Run with sudo on the server.")
    password = getpass.getpass("Administrator password (hidden): ")
    confirmation = getpass.getpass("Confirm password (hidden): ")
    if password != confirmation or len(password) < 8:
        raise SystemExit("Passwords must match and contain at least 8 characters.")
    value = hash_password(password)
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
