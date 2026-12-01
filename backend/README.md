# Python backend

From this directory, start a local API with Python 3.9 or newer. The password prompt reads a local test password without displaying it.

```sh
export VPN_BASE_URL=http://localhost:3000
export VPN_ADMIN_PASSWORD_HASH="$(python3 -c 'from getpass import getpass; from server import hash_password; print(hash_password(getpass("Local admin password: ")))' )"
python3 server.py
```

The API listens on `127.0.0.1:8765`. `GET /healthz` returns readiness, and `GET /api/state` returns `401` until sign-in. The administrator account is `18735755791`. Set `VPN_DATA_DIR` to choose a local state directory. To test subscription downloads, place a local fixture in `client.yaml` within that directory, which defaults to `runtime/`.

To connect the frontend, follow its [API target instructions](../frontend/README.md). Run backend tests with `python3 -m unittest discover -s tests -v`. The WSGI entry point for deployment is `server:application`.
