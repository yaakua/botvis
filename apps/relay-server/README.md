# Botvis Multi-Region Relay Server (`botvis-relay`)

Lightweight, stateless, pure-Go relay server for Botvis zero-login remote access.

- **No user accounts, no database, zero data persistence**: forwards encrypted TLS/WSS traffic transparently between mobile/secondary desktop clients and the user's Botvis desktop host via `RelayFrame v1`.
- **Full protocol support**: standard HTTP requests, Server-Sent Events (SSE) with immediate flush, and bidirectional WebSocket upgrades (`/ws`).
- **Multi-region ready**: deploy identical instances across `cn` (中国), `hk` (香港), and `global` (海外) servers. Desktop hosts probe `/v1/ping` concurrently and automatically bind to the lowest-latency healthy node, or let the user switch manually.

## Endpoints

| Method & Path | Purpose |
| --- | --- |
| `GET /healthz` | Node health, region metadata, and active tunnel count |
| `GET /v1/ping` | CORS-enabled latency probe (`{ ok, region, label, serverTime }`) |
| `GET /v1/mobile/updates/manifest` | Expo Updates v1 OTA manifest endpoint (`expo-platform`, `expo-runtime-version`) |
| `GET /v1/mobile/updates/assets` | Immutable OTA bundle and asset downloads referenced by manifest |
| `GET /v1/mobile/updates/status` | Lists loaded OTA releases per runtimeVersion |
| `GET /v1/tunnel` | WebSocket endpoint for desktop host outbound tunnel registration (`?machineId=<id>`) |
| `ANY /m/{machineId}/...` | Transparent HTTP, SSE, and WebSocket forwarding to the registered host |

## Environment Variables

| Variable | Default | Description |
| --- | --- | --- |
| `RELAY_REGION` | `global` | Region key (`cn`, `hk`, `global`) |
| `RELAY_LABEL` | Derived from region | Human-readable label (`中国`, `香港`, `海外`) |
| `RELAY_PUBLIC_URL` | Derived from `Host` | External HTTPS origin (e.g. `https://hk-relay.botvis.dev`) |
| `RELAY_LISTEN_ADDR` | `:8080` | TCP bind address |
| `RELAY_SHARED_SECRET` | _(empty)_ | Optional anti-abuse secret checked via `X-Botvis-Relay-Secret`, `Authorization: Bearer`, or `auth_hello.proof` |
| `RELAY_HEARTBEAT_INTERVAL_MS` | `15000` | Heartbeat interval advertised in `auth_ack` |
| `RELAY_REQUEST_TIMEOUT_SEC` | `60` | Per-request timeout for non-streaming HTTP calls |
| `RELAY_OTA_DIR` | _(empty)_ | Optional local directory of exported Expo OTA releases (`<dir>/<runtimeVersion>/<releaseId>/metadata.json`) |

## Quick Deployment (Docker + Caddy)

On each public Linux server (`cn`, `hk`, `global`):

```bash
# Example: Hong Kong node
export RELAY_REGION=hk
export RELAY_LABEL=香港
export RELAY_PUBLIC_URL=https://hk-relay.botvis.dev
# Optional:
# export RELAY_SHARED_SECRET=your-shared-secret

docker compose up -d --build
```

Place Caddy in front of `127.0.0.1:8080` using `Caddyfile.example` (`flush_interval -1` ensures SSE chunks flush immediately).

## Desktop Client Configuration

Botvis Desktop includes built-in defaults for `cn`, `hk`, and `global`. Override the node list at runtime with `BOTVIS_RELAY_NODES`:

```bash
# Simple key=url format:
export BOTVIS_RELAY_NODES="cn=https://botvis.youidian.com,hk=https://hk-relay.botvis.dev,global=https://global-relay.botvis.dev"

# Or JSON array format:
export BOTVIS_RELAY_NODES='[{"id":"cn","region":"cn","label":"中国","url":"https://botvis.youidian.com"},{"id":"hk","region":"hk","label":"香港","url":"https://hk-relay.botvis.dev"}]'
```

## Development & Tests

```bash
go test -race ./...
```
