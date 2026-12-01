# React frontend

From this directory, install and start the frontend.

```sh
npm ci --ignore-scripts
npm run start
```

Open `http://localhost:3000/login`. The development server forwards `/api/`, `/sub/`, and `/healthz` to `https://zmlproxy.icu` over HTTPS. Sign in with the hosted server's administrator credentials. Requests that change subscriptions affect the hosted server.

To use a separate API instance, set `API_PROXY_TARGET` before starting the frontend. The target must be an HTTP or HTTPS origin.

```sh
API_PROXY_TARGET=http://127.0.0.1:8765 npm run start
```

Set `API_PROXY_ORIGIN` if that API requires a different `Origin` for write requests. For a local API, use its default `VPN_BASE_URL=http://localhost:3000`, or set it to the address printed by the frontend.

Run `npm run build` to create the static site in `build/`. Production hosting needs same-origin routing for the API paths. See [deployment](../DEPLOYMENT.md).
