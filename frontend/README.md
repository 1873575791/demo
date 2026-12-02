# React frontend

Start the [local Python API](../backend/README.md) on port `8765`, then install and start the frontend from this directory.

```sh
npm ci --ignore-scripts
npm run start
```

Open `http://localhost:3000/login` and sign in with the password configured for the local API. The development server forwards `/api/`, `/sub/`, and `/healthz` to `http://127.0.0.1:8765` by default.

To use the hosted API, set `API_PROXY_TARGET` before starting the frontend. Requests that change subscriptions or avatars then affect the hosted server.

```sh
API_PROXY_TARGET=https://zmlproxy.icu npm run start
```

Set `API_PROXY_ORIGIN` if that API requires a different `Origin` for write requests. For a local API, use its default `VPN_BASE_URL=http://localhost:3000`, or set it to the address printed by the frontend.

Run `npm run build` to create the static site in `build/`. Production hosting needs same-origin routing for the API paths. See [deployment](../DEPLOYMENT.md).
