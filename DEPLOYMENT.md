# zml-proxy subscription console

The login and subscription pages are part of this demo project. Existing examples remain at `/examples` (legacy example URLs redirect there).

## Local development

```sh
npm ci --ignore-scripts
export VPN_BASE_URL=http://localhost:3000
# Use a local test password; this command reads it without echoing it.
export VPN_ADMIN_PASSWORD_HASH="$(python3 -c 'import getpass,sys;sys.path.insert(0,"backend");from server import hash_password;print(hash_password(getpass.getpass()))')"
python3 backend/server.py
# In another terminal:
npm start
```

The account is fixed to `18735755791`. The actual password is supplied only on the server. Neither the password nor its hash is committed. Sessions use HttpOnly/Secure/SameSite cookies, a four-hour expiry, origin checks and CSRF protection. Login attempts are rate-limited in SQLite. Key-based login and email login are replaced by account/password login.

## Tests and build

```sh
python3 -m unittest discover -s backend/tests -v
CI=true npm test -- --watchAll=false --runInBand
GENERATE_SOURCEMAP=false npm run build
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
