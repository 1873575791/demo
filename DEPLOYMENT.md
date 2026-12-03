# zml-proxy subscription console

The login and subscription pages are part of this demo project. Existing examples remain at `/examples` (legacy example URLs redirect there).

## Local development

Start the [local backend](backend/README.md) separately, then run the [frontend](frontend/README.md). Set `API_PROXY_TARGET=https://zmlproxy.icu` when using the hosted API.

```sh
cd frontend
npm ci --ignore-scripts
npm run start
```

The existing production release packages `frontend/build` as `web/` and configures the Python service to serve it with `VPN_WEB_ROOT`. To host the frontend separately, serve `frontend/build` with HTML history fallback and forward `/api/`, `/sub/`, and `/healthz` to the Python service on the same public origin. Set `VPN_BASE_URL` on the backend to that origin and forward the browser's `Origin` header.

### Enable WebSocket updates

On an existing deployment, install the backend requirements from the reviewed checkout into the service virtualenv. Use `sudo systemctl edit vpn-console` to set the HTTP and WebSocket entry point.

```sh
sudo /opt/vpn-console/.venv/bin/python -m pip install -r backend/requirements.txt
```

```ini
[Service]
ExecStart=
ExecStart=/opt/vpn-console/.venv/bin/python /opt/vpn-console/current/backend/server.py
```

Add the following location to the existing HTTPS Nginx server block. Add the same block for `/api/chat/ws`, keeping the exact-match `location =` directive. Adjust the loopback port if the service runs on a different port.

```nginx
location = /api/usage/ws {
    proxy_pass http://127.0.0.1:8765;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "upgrade";
    proxy_read_timeout 90s;
}
```

Run `sudo nginx -t`, then `sudo systemctl reload nginx` and `sudo systemctl restart vpn-console`. After signing in, check that the usage panel displays `实时更新` and the administrator chat displays `实时连接`. When its WebSocket is unavailable, chat temporarily synchronizes through the existing HTTP proxy and retries the socket.

## Tests and build

```sh
(cd backend && python3 -m unittest discover -s tests -v)
python3 -m unittest discover -s deploy/tests -v
CI=true npm --prefix frontend test -- --watchAll=false --runInBand
GENERATE_SOURCEMAP=false npm --prefix frontend run build
```

The original example pages still have their existing lint warnings. They are lazy-loaded separately from the console. They do not stop production compilation; compilation errors and failed tests stop publication.

## One-time installation on the existing Aliyun server

Use the normal administrator connection. Obtain a reviewed checkout of this repository and run:

```sh
sudo python3 backend/configure_admin.py
sudo python3 deploy/bootstrap.py
```

The password helper prompts twice with hidden input, writes only a salted PBKDF2-SHA256 hash to `/etc/vpn-console-admin.env` (root-only), and prints no secret. The bootstrap requires the existing `/opt/vpn-console` backend/virtualenv, `/var/lib/vpn-console` database and `zmlproxy.icu` Nginx virtual host. It backs up the database and virtual host before modifying them. It preserves the current subscription token and configuration, disables the previous frontend sync timer after successful cutover, and enables the new deployment timer.

The administrator password is a server setting. Pushing new code never resets it. The real subscription YAML/JSON, tokens, SQLite state, environment files, SMTP settings and VPN keys must remain outside Git.

## Add an administrator

After deploying a release that supports multiple administrators, run the password helper on the server with the new administrator's 11-digit phone number:

```sh
sudo python3 /opt/vpn-console/current/backend/configure_admin.py --username 18000000000
```

Enter the same password twice at the hidden prompts. A successful addition prints `Additional administrator configured. Existing administrator preserved.` Additional accounts are stored as salted password hashes in `/var/lib/vpn-console/admin-accounts.json`, outside Git and the public web directory. No service restart is needed for an additional account.

Administrators use the same login page and manage the same subscription. Run the helper again with the same username to change that account's password; the other administrator accounts and their sessions remain valid. The original administrator continues to use `/etc/vpn-console-admin.env` and requires a service restart after changing its password.

## Subscription usage metrics

Connect each node that appears in this subscription to the console. The backend reads the nodes on loopback and sends usage data to signed-in administrators. The client counts from Hysteria 2 and the source IP counts from Xray are shown separately. The same device can appear on both nodes, and multiple devices can share an IP address.

- **Hysteria 2**. Set `trafficStats.listen` to `127.0.0.1:9999` and set `trafficStats.secret` in the node's existing server configuration. Set `VPN_HY2_STATS_ID` to the statistics ID for the authentication identity in this subscription. See the [Hysteria 2 Traffic Stats API](https://hysteria.network/docs/advanced/Traffic-Stats-API/).
- **Xray**. Enable `StatsService` on a loopback API listener such as `127.0.0.1:10085`, set `stats` to `{}`, and enable `statsUserUplink`, `statsUserDownlink`, and `statsUserOnline` for the subscriber's policy level. Set `VPN_XRAY_STATS_EMAIL` to the matching subscriber's `email` in the Xray inbound. The console invokes the installed `xray api statsonline` and `statsquery` commands. If the console service cannot find `xray` on its `PATH`, set `VPN_XRAY_BINARY` to the executable's absolute path. See the [Xray API](https://xtls.github.io/en/config/api.html) and [Xray policy](https://xtls.github.io/en/config/policy.html).

Store server-side settings in `/etc/vpn-console-usage.env` with mode `0600`. Include the lines for the nodes you have configured and replace the example IDs and secret.

```ini
VPN_HY2_STATS_URL=http://127.0.0.1:9999
VPN_HY2_STATS_ID=subscription-id
VPN_HY2_STATS_SECRET=replace-with-the-node-stats-secret
VPN_XRAY_STATS_SERVER=127.0.0.1:10085
VPN_XRAY_STATS_EMAIL=subscription-email
```

Add the following drop-in with `sudo systemctl edit vpn-console`, then run `sudo systemctl restart vpn-console` after the node statistics endpoints are enabled and the console release is installed.

```ini
[Service]
EnvironmentFile=-/etc/vpn-console-usage.env
```

The backend sends a WebSocket snapshot when the dashboard connects and samples the nodes every second while it is open. All connected dashboards share one sample per second. Traffic is upload plus download from the node counters for the configured identities. It starts when node counting is enabled and resets when the node counters reset. Rotating the Clash download link leaves the existing node identities and their counters in place.

For device names and per-device traffic, give each device its own node credential and map its statistics identity to a display name in `usage-devices.json` under `VPN_DATA_DIR` (`/var/lib/vpn-console` in production). Keep the file readable by the console service. For Xray, create a client entry with its own UUID and distinct `email`, then use the `email` as the key. For Hysteria 2, use the individual client's authentication ID, such as the username with `userpass` authentication. Each device must connect with its assigned credentials.

```json
{
  "xray": { "laptop@example.test": "笔记本" },
  "hysteria2": { "phone-id": "手机" }
}
```

The configured identities are included in the totals alongside any existing shared subscription identity. The device table updates with each WebSocket snapshot and shows connection status, cumulative upload, cumulative download, and their sum. Mapped devices stay in the table when offline. Identities without a display name still appear as unnamed rows carrying their aggregate counters, so the details table has data before `usage-devices.json` exists; a shared Hysteria 2 identity shows one such row instead of per-device splits. A node counter may reset when the node restarts or clears its statistics. Xray needs an installed version that supports `xray api statsonlineiplist` to show current source IPs. Shared Xray credentials can show source IPs, with unknown device names and per-device traffic. Hysteria 2 reports online counts and traffic by identity. Its source IPs appear as unknown.

## Avatar storage on Alibaba Cloud OSS

Use a private OSS bucket. Attach a RAM role to the ECS instance with `oss:PutObject` and `oss:GetObject` under `avatar-uploads/` and `avatars/`, and `oss:DeleteObject` under `avatars/` for replaced avatars. The application retrieves temporary credentials through ECS IMDSv2. [ECS instance metadata](https://help.aliyun.com/en/ecs/user-guide/view-instance-metadata/)

Allow `POST` from `https://zmlproxy.icu` in the bucket's CORS rules. Configure a one-day expiration rule for the `avatar-uploads/` prefix. The `avatars/` prefix stores confirmed avatars. [OSS CORS rules](https://help.aliyun.com/zh/oss/user-guide/configure-cross-origin-resource-sharing/)

Set the following values in `/etc/vpn-console-oss.env` using the bucket and RAM role assigned to this deployment.

```ini
VPN_OSS_BUCKET=your-private-bucket
VPN_OSS_REGION=cn-hangzhou
VPN_OSS_ROLE_NAME=your-ecs-role
```

When OSS restricts the bucket's default public endpoint, bind a custom domain with an HTTPS certificate and set `VPN_OSS_DOMAIN` to the hostname, such as `avatars.zmlproxy.icu`. [OSS public endpoint restrictions](https://help.aliyun.com/zh/oss/publicendpointforbidden-error-when-upload-object)

Reference the file from a `vpn-console` systemd drop-in and restart the service after deploying the OSS-capable release.

```ini
[Service]
EnvironmentFile=/etc/vpn-console-oss.env
```

Verify the setup by uploading an avatar in the browser, refreshing the page, and confirming that the new image still appears. Accounts with existing SQLite avatars keep displaying them until they upload a replacement.

## Automatic deployment

1. Every push to `main` (and manual workflow dispatch) starts GitHub Actions.
2. Backend security/migration/rollback tests, frontend tests and the production build must pass.
3. Actions packages only backend source and built web assets, with a source commit and SHA256 manifest. It publishes to `production-release`. Pull requests validate but cannot publish.
4. `vpn-demo-deploy.timer` checks for this release every minute using public HTTPS Git access. GitHub receives no production SSH credential and there is no public deployment webhook.
5. The server validates paths/checksums, installs into `/opt/vpn-console/releases/<commit>`, switches `current` atomically and restarts only `vpn-console`. Nginx, Xray, HY2 and subscription data are preserved.
6. A failing health check restores the preceding application release. Release and database backups remain on the server.

Main is the production branch: only trusted maintainers should be allowed to push to it. A successful publish job means a release is available; the server's health endpoint confirms that it has been installed.

```sh
sudo systemctl status vpn-demo-deploy.timer
sudo journalctl -u vpn-demo-deploy.service --since today
curl -fsS https://zmlproxy.icu/healthz
```

## Roll back application code

Stop `vpn-demo-deploy.timer`, restore the previous `current` symlink recorded in `/var/lib/vpn-demo-deploy/installed.json` and the matching revision environment file, then restart `vpn-console`. To resume automatic deployment, revert/fix the source on `main`, wait for the tested release to publish, and start the timer again. Application rollbacks do not replace the live subscription database.

## Gateway request body cap

The domain's nginx rejects request bodies larger than 4096 bytes with `413`, and the deployment timer never edits nginx. The console sends small rosters directly to `POST /api/students/import`. For larger files it negotiates 4096-byte binary chunks with `POST /api/students/import/start`, sends them to `/chunk`, and calls `/finish` to reassemble, checksum and store the roster. Servers without binary chunk support continue to receive base64 chunks whose complete JSON bodies fit the same limit. Any future endpoint that accepts uploads must respect this limit or use a higher limit configured manually in the 443 server block (`client_max_body_size 2m;` followed by `nginx -t` and a reload).
