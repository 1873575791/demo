# demo · zml-proxy

React demo project with a private VPN subscription console.

- `/login`: administrator account/password login.
- `/subscription`: copy or reset the private Clash subscription link.
- `/examples`: the original demo examples; legacy example URLs still redirect.
- Pushes to `main` run tests/builds and publish a versioned release for the existing Aliyun server.

See [DEPLOYMENT.md](DEPLOYMENT.md) for local development, first-time installation, automatic deployment and rollback.

Passwords, password hashes, subscription configuration, tokens and the production database are server-only settings and must never be committed.
