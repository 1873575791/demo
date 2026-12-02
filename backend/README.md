# Python backend

From this directory, start a local API with Python 3.9 or newer. The password prompt reads a local test password without displaying it.

```sh
export VPN_BASE_URL=http://localhost:3000
export VPN_ADMIN_PASSWORD_HASH="$(python3 -c 'from getpass import getpass; from server import hash_password; print(hash_password(getpass("Local admin password: ")))' )"
python3 server.py
```

The API listens on `127.0.0.1:8765`. `GET /healthz` returns readiness. The original administrator account is `18735755791`, configured by `VPN_ADMIN_PASSWORD_HASH`. Additional administrator password hashes are read from `admin-accounts.json` inside `VPN_DATA_DIR`; use the server helper described in [the deployment guide](../DEPLOYMENT.md#add-an-administrator) to configure them in production. Never commit that runtime file. Set `VPN_DATA_DIR` to choose a local state directory. To test subscription downloads, place a local fixture in `client.yaml` within that directory, which defaults to `runtime/`.

- `GET /api/user` returns the signed-in administrator's username, avatar URL, and CSRF token. `POST /api/session` returns the same profile on successful sign-in.
- `GET /api/subscription` returns the VPN subscription link and metadata. `GET /api/state` is an alias. `POST /api/reset` returns the updated subscription after resetting its link.
- `POST /api/user/avatar` accepts PNG and JPEG bodies up to 512 KiB and 256 × 256 pixels using the session's CSRF token. The web client encodes uploads to at most 4 KiB for the production proxy. The endpoint replaces the signed-in administrator's avatar and returns their updated profile. Avatar URLs require a valid session and serve the current account's image.

To connect the frontend, follow its [API target instructions](../frontend/README.md). Run backend tests with `python3 -m unittest discover -s tests -v`. The WSGI entry point for deployment is `server:application`.
