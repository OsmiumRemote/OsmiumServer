<div align="center">
  <img src="https://raw.githubusercontent.com/OsmiumRemote/Osmium/master/assets/osmium_logo.svg" alt="Osmium Logo" width="128" />
  <h1><a href="https://github.com/OsmiumRemote/Osmium">OsmiumRemote</a> <a href="https://github.com/OsmiumRemote/OsmiumServer">OsmiumServer</a></h1>
</div>

![License](https://img.shields.io/badge/License-Apache%202.0-orange)
![Node](https://img.shields.io/badge/Node.js-24%2B-brightgreen)

The signaling server and community relay backend for [Osmium](https://github.com/OsmiumRemote/Osmium), the open-source, permanently free low-latency remote desktop software.

- [简体中文](./README-CN.md)
- [Deployment guide](./deploy/README.md)
- [Official community relay guide](https://contrib.osmiumremote.org/deploy)

---

## About

OsmiumServer is the backend of the Osmium remote desktop ecosystem:

- **Account & device sync** — sign-in, device lists, and multi-device management
- **Session signaling** — session routing, P2P punch-through, and relay route issuing
- **Community relay nodes** — the contributor program: node registration, quota, and public endpoint verification
- **Contributor portal** — a built-in web portal for creating and managing relay nodes

## Repository Structure

| Path | Description |
|---|---|
| `src/` | Main server (Node.js ≥ 24, SQLite, WebSocket) |
| `OsmiumRelay/` | Community relay node |
| `deploy/` | Docker Compose deployment |

## Quick Start

See the [deployment guide](./deploy/README.md) — two ways to deploy, pick one:

| Mode | Description |
|---|---|
| Full private deployment | Self-host the main server **and** a relay with your own domain and certificates |
| Official community relay | Deploy only a relay node and join the official Osmium community |

## Related Projects

- [Osmium](https://github.com/OsmiumRemote/Osmium) — Windows / Android / HarmonyOS NEXT clients
- [OsmiumWeb](https://github.com/OsmiumRemote/OsmiumWeb) — zero-install web client

## Short-lived login tickets

An already authenticated device can call POST /api/account/login-tickets/create to create a short-lived, single-use ticket. The request must explicitly provide token_scope, either client or web. An optional platform field is accepted only as an equal alias, and a missing or conflicting token_scope is rejected. A client target must provide a desktop os_version, device_id, and device_secret, while a web target follows Web rules and omits device_secret. Creation returns only the short-lived ticket and its lifetime, never a long-lived login key or session token.

The client redeems it with POST /api/auth/login/ticket. The server stores only a SHA-256 ticket digest and atomically consumes it after checking expiry, device binding, and the account token version. A successful redemption returns the normal session data, while replay returns TICKET_EXPIRED.

For legacy ticket rows without token_scope, the server treats them as client scope and still requires device_secret, so old data cannot bypass device binding. Existing password, Key, and two-factor endpoints retain their previous contracts.
