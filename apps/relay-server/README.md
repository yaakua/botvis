# Botvis Multi-Region Relay Server (`botvis-relay`)

Lightweight, stateless, pure-Go relay server for Botvis zero-login remote access.

- **No user accounts, no database, zero data persistence**: forwards encrypted TLS/WSS traffic transparently between mobile/secondary desktop clients and the user's Botvis desktop host via `RelayFrame v1`.
- **Full protocol support**: standard HTTP requests, Server-Sent Events (SSE) with immediate flush, and bidirectional WebSocket upgrades (`/ws`).
- **Multi-region ready**: deploy identical instances across `cn` (中国), `hk` (香港), and `global` (海外) servers. Desktop hosts probe `/v1/ping` concurrently and automatically bind to the lowest-latency healthy node, or let the user switch manually.

## Endpoints

| Method & Path                     | Purpose                                                                              |
| --------------------------------- | ------------------------------------------------------------------------------------ |
| `GET /healthz`                    | Node health, region metadata, and active tunnel count                                |
| `GET /v1/ping`                    | CORS-enabled latency probe (`{ ok, region, label, serverTime }`)                     |
| `GET /v1/mobile/updates/manifest` | Expo Updates v1 OTA manifest endpoint (`expo-platform`, `expo-runtime-version`)      |
| `GET /v1/mobile/updates/assets`   | Immutable OTA bundle and asset downloads referenced by manifest                      |
| `GET /v1/mobile/updates/status`   | Lists loaded OTA releases per runtimeVersion                                         |
| `GET /v1/tunnel`                  | WebSocket endpoint for desktop host outbound tunnel registration (`?machineId=<id>`) |
| `ANY /m/{machineId}/...`          | Transparent HTTP, SSE, and WebSocket forwarding to the registered host               |

## Environment Variables

| Variable                      | Default             | Description                                                                                                    |
| ----------------------------- | ------------------- | -------------------------------------------------------------------------------------------------------------- |
| `RELAY_REGION`                | `global`            | Region key (`cn`, `hk`, `global`)                                                                              |
| `RELAY_LABEL`                 | Derived from region | Human-readable label (`中国`, `香港`, `海外`)                                                                  |
| `RELAY_PUBLIC_URL`            | Derived from `Host` | External HTTPS origin (e.g. `https://hk-relay.botvis.dev`)                                                     |
| `RELAY_LISTEN_ADDR`           | `:8080`             | TCP bind address                                                                                               |
| `RELAY_SHARED_SECRET`         | _(empty)_           | Optional anti-abuse secret checked via `X-Botvis-Relay-Secret`, `Authorization: Bearer`, or `auth_hello.proof` |
| `RELAY_HEARTBEAT_INTERVAL_MS` | `15000`             | Heartbeat interval advertised in `auth_ack`                                                                    |
| `RELAY_REQUEST_TIMEOUT_SEC`   | `60`                | Per-request timeout for non-streaming HTTP calls                                                               |
| `RELAY_OTA_DIR`               | _(empty)_           | Optional local directory of exported Expo OTA releases (`<dir>/<runtimeVersion>/<releaseId>/metadata.json`)    |

## Production mobile updates

The public relays route only `/v1/mobile/updates/` to the separate `botvis-ota` process on `127.0.0.1:18790`. This lets operators roll out update handling without restarting active tunnels. Clients download immutable assets directly from `downloads.botvis.dev`. The local `RELAY_OTA_DIR` mode and its asset endpoint remain available for development.

Build `./cmd/botvis-ota` for the target outside the production host. Install the binary, [Nginx include](deploy/mobile-updates.nginx.conf) and a verified copy of [latest.json](https://downloads.botvis.dev/ota/mobile/latest.json) under `/opt/botvis-relay/ota/`. Set `RELAY_REGION` in `region.env` there. Start the [systemd unit](deploy/botvis-ota.service), verify both platforms at `/v1/mobile/updates/status`, then include the Nginx snippet inside the relay TLS server block, test the configuration and reload gracefully. Remove that include and reload to revert routing. Container deployments use images built and published through CNB.

The service reads the local seed at startup, then checks the public catalog every 90 seconds. A failed refresh keeps the previous valid pair in memory. After a native release, verify the fingerprint embedded in each shipped build, review changes since the prior baseline and update [the verified runtimes](../mobile/scripts/verified-relay-runtimes.mjs). The stable OTA job uploads both asset sets before replacing the catalog. A shell or nightly build leaves the stable catalog untouched. Refresh the local seed after validating a new native baseline.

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
