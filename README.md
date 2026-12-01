# demo · zml-proxy

React demos and a private VPN subscription console. The frontend and API run as separate projects in this repository.

- [Frontend](frontend/README.md) runs on `http://localhost:3000` and connects to the hosted API by default.
- [Backend](backend/README.md) provides the Python API and can run independently on port `8765`.

- `/login`: administrator account/password login.
- `/subscription`: copy or reset the private Clash subscription link.
- `/examples`: the original demo examples; legacy example URLs still redirect.
- Pushes to `main` run tests/builds and publish a versioned release for the existing Aliyun server.

See [DEPLOYMENT.md](DEPLOYMENT.md) for testing, installation, automatic deployment and rollback.

Passwords, password hashes, subscription configuration, tokens and the production database are server-only settings and must never be committed.
