# Python backend

From this directory, start a local API with Python 3.9 or newer. The password prompt reads a local test password without displaying it.

```sh
python3 -m pip install -r requirements.txt
export VPN_BASE_URL=http://localhost:3000
export VPN_ADMIN_PASSWORD_HASH="$(python3 -c 'from getpass import getpass; from server import hash_password; print(hash_password(getpass("Local admin password: ")))' )"
python3 server.py
```

The API listens on `127.0.0.1:8765`. `GET /healthz` returns readiness. The original administrator account is `18735755791`, configured by `VPN_ADMIN_PASSWORD_HASH`. Additional administrator password hashes are read from `admin-accounts.json` inside `VPN_DATA_DIR`; use the server helper described in [the deployment guide](../DEPLOYMENT.md#add-an-administrator) to configure them in production. Never commit that runtime file. Set `VPN_DATA_DIR` to choose a local state directory. To test subscription downloads, place a local fixture in `client.yaml` within that directory, which defaults to `runtime/`.

- `GET /api/user` returns the signed-in user's username, role, avatar URL, and CSRF token. `POST /api/session` returns the same profile on successful sign-in.
- `GET /api/users` lists configured accounts and their roles. `POST /api/users/role` accepts `username` and `role` (`admin` or `teacher`). Both endpoints require administrator access. Existing accounts start as administrators, and at least one configured account must retain that role. Password provisioning still uses `configure_admin.py`.
- `GET /api/students` lists the shared roster and its classes. Create a class with `POST /api/students/classes` and a `name`. `POST /api/students` accepts `name`, an existing `className`, and an optional `id` for edits. Existing named classes are recovered from the roster during database initialization.
- `POST /api/students/classes/delete` accepts a class `name`. It moves the class's students to the unassigned list and preserves their attendance records. Both teachers and administrators can delete classes.
- `POST /api/students/delete` accepts a student `id`. It removes the student from the active roster and keeps their existing attendance records available for review. Both teachers and administrators can delete students.
- `POST /api/students/import?className=…` accepts a raw `.xlsx` or CSV file with a `姓名` column. It reads the first Excel worksheet and imports at most 1,000 students per file (1 MB). Each upload is atomic, and uploading the same file again to the same class preserves the previous result without creating extra records.
- `GET /api/attendance?date=YYYY-MM-DD` includes that day's status for each student. `POST /api/attendance` accepts `date`, `studentId`, and `status` (`present`, `absent`, `leave`, or `null` to clear). Both roles can use the student and attendance endpoints. Writes require the session's CSRF token.
- `GET /api/subscription` returns the VPN subscription link and metadata. `GET /api/state` is an alias. `POST /api/reset` returns the updated subscription after resetting its link.
- `GET /api/usage` returns a usage snapshot. `/api/usage/ws` sends the same snapshot over WebSocket on connection and pushes updated snapshots every 15 seconds. The WebSocket requires the signed-in administrator's session and the configured origin.
- `/api/chat/ws` pushes new messages after they are saved. It sends the latest page on connection and accepts `after` to resume from a message ID. `GET /api/chat/messages` supports the same `after` cursor and `before` for older history. `POST /api/chat/messages` accepts `text` and a client-generated `clientId` for safe retries. The chat requires an administrator session and stores messages in the console SQLite database.
- `GET /api/user/avatar` returns the signed-in administrator's current avatar. Stored SQLite avatars stay readable after OSS is enabled.
- `POST /api/user/avatar/upload` issues a five-minute OSS form and upload ID for the current session. The browser sends the image to OSS and passes the upload ID to `POST /api/user/avatar/complete`. The backend checks the uploaded PNG and saves its OSS object key in the administrator profile. Both API requests require the session's CSRF token.
- With OSS configuration absent, `POST /api/user/avatar` accepts PNG and JPEG bodies using the session's CSRF token and saves them in SQLite. The web client encodes these uploads to at most 4 KiB for the production proxy.

To enable OSS, set `VPN_OSS_BUCKET`, `VPN_OSS_REGION`, and `VPN_OSS_ROLE_NAME` in the backend environment. Set `VPN_OSS_DOMAIN` if the bucket uses a custom HTTPS hostname. For standalone development with temporary credentials, supply `ALIBABA_CLOUD_ACCESS_KEY_ID`, `ALIBABA_CLOUD_ACCESS_KEY_SECRET`, and `ALIBABA_CLOUD_SECURITY_TOKEN` in the backend environment. Follow the [deployment configuration](../DEPLOYMENT.md#avatar-storage-on-alibaba-cloud-oss) for the bucket's access and lifecycle policies.

To connect the frontend, follow its [API target instructions](../frontend/README.md). Run backend tests with `python3 -m unittest discover -s tests -v`. Start the HTTP and WebSocket server with `python3 server.py`. See [deployment](../DEPLOYMENT.md#enable-websocket-updates) for the production proxy and service configuration.
