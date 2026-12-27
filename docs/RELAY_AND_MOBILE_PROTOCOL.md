# Botvis Relay & Mobile Protocol Specification

> **Status**: Implemented in `apps/desktop-wails/internal/{auth,relay,gateway}` (`v1`)  
> **Target Consumers**: Future standalone Go Relay Server repository & iOS/Android Mobile clients  
> **Design Goal**: Keep the desktop Botvis host cleanly decoupled behind outbound framed tunnels, scoped SHA-256 device Bearer tokens, and standard HTTP/SSE/WebSocket semantics so mobile clients and relay servers evolve independently without touching desktop core internals.

---

## 1. Topology & Decoupling Boundaries

```text
+--------------------+         TLS / WSS          +-------------------------+
|  Mobile Client     |  <---------------------->  |  Standalone Go Relay    |
|  (iOS / Android)   |  HTTPS + SSE + WS + Bearer |  (Public Edge / Ingress)|
+--------------------+                            +-------------------------+
                                                               ^
                                                               | Outbound Tunnel
                                                               | (RelayFrame v1)
                                                               |
                                                  +-------------------------+
                                                  |  Botvis Desktop / Host  |
                                                  |  Go Gateway + Control   |
                                                  |  Plane (127.0.0.1:3773) |
                                                  +-------------------------+
```

- **Zero Inbound Ports on Desktop**: The desktop host initiates an outbound connection via `relay.TunnelTransport` (`wss://` in production; `LoopbackTunnel` in tests) to `RelayConfig.RelayURL`.
- **End-to-End Bearer Verification at Desktop**: The Relay Server forwards client `Authorization` headers and sets `X-Botvis-Relay-Forwarded: 1`. The desktop Gateway's `auth.Service.Middleware` remains the final authority for token validation, scope enforcement, and device revocation.
- **No Plaintext Secret Storage**: `relay_profiles` and `accounts` store only `credentialRef` identifiers (`keychain://...`, `env:...`, `1password://...`, `vault://...`, etc.); raw API keys, JWTs, and Bearer tokens are rejected by `relay.ValidateCredentialRef`.

---

## 2. Authentication & Pairing Flow

### 2.1 Token Types & Storage

| Credential Kind         | Format                                               | Lifetime                           | Storage at Desktop                                 | Allowed Surfaces                                                                                       |
| ----------------------- | ---------------------------------------------------- | ---------------------------------- | -------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| Desktop Bootstrap Token | Lowercase hex HMAC-SHA256                            | 12h window (`±1` window tolerance) | Derived in memory from `bootstrapSecret`           | Local desktop WebView / Wails shell                                                                    |
| Loopback Local Secret   | `X-Botvis-Local-Secret`                              | Process lifetime                   | In-memory `bootstrapSecret`                        | Loopback only (`127.0.0.1`/`::1`), rejected if `X-Botvis-Relay-Forwarded` or `X-Forwarded-For` present |
| One-Time Pairing Code   | `XXXX-XXXX-XXXX-XXXX` (32-char unambiguous alphabet) | 10 minutes (`DefaultPairingTTL`)   | SHA-256 hex digest in `pairing_tokens.code_hash`   | Exchanged once via `POST /api/botvis/v1/auth/pair/exchange`                                            |
| Device Bearer Token     | `bv_dev_<base64url>`                                 | 30 days (`DefaultSessionTTL`)      | SHA-256 hex digest in `device_sessions.token_hash` | Remote mobile / CLI / relay-forwarded clients                                                          |

#### Desktop Bootstrap HMAC Derivation

Matches `packages/shared/src/desktopBootstrapToken.ts` verbatim:

```text
window = floor(unixMilli / 43_200_000)   // 12 * 60 * 60 * 1000 ms
token  = lowercase_hex(HMAC_SHA256(secret_utf8, "t3-desktop-bootstrap:" + window))
```

Validation checks `[window - 1, window, window + 1]` with `subtle.ConstantTimeCompare`.

### 2.2 Pairing & Exchange Sequence

```text
Desktop UI / CLI                  Desktop Gateway                    Mobile Client
       |                                 |                                 |
       |-- POST /pair/create ----------->|                                 |
       |   (desktop:admin)               |-- insert SHA256(code) --------->| (DB: pairing_tokens)
       |<-- 201 {id, code, expiresAt} ---|                                 |
       |                                 |                                 |
       |   [QR / Copy code out-of-band]  |                                 |
       |==================================================================>|
       |                                 |                                 |
       |                                 |<-- POST /pair/exchange ---------|
       |                                 |    {code, clientLabel,          |
       |                                 |     deviceType, proofKeyThumb.} |
       |                                 |-- atomic UPDATE consumed_at     |
       |                                 |-- insert SHA256(bv_dev_...)     |
       |                                 |-- 200 {session, token} -------->|
       |                                 |                                 |
       |                                 |<-- GET /tasks (Bearer token) ---|
```

#### Endpoints

1. **`POST /api/botvis/v1/auth/pair/create`** _(Requires `desktop:admin`)_
   - Request:
     ```json
     {
       "method": "one-time-token",
       "scopes": ["mobile:control"],
       "subject": "mobile-device",
       "label": "iPhone 16 Pro",
       "requiresApproval": false
     }
     ```
   - Response (`201 Created`): `domain.PairingCode` including one-time `code` (`XXXX-XXXX-XXXX-XXXX`) and masked `credentialHint` (`XXXX...XXXX`).
2. **`POST /api/botvis/v1/auth/pair/exchange`** _(Public / Unauthenticated)_
   - Request:
     ```json
     {
       "code": "ABCD-EFGH-JKLM-NPQR",
       "deviceType": "ios",
       "clientLabel": "iPhone 16 Pro",
       "proofKeyThumbprint": "optional-dpop-jwk-thumbprint"
     }
     ```
   - Normalization strips whitespace/hyphens and uppercases before SHA-256 hashing.
   - Atomic `UPDATE pairing_tokens SET consumed_at = ? WHERE id = ? AND consumed_at IS NULL AND revoked_at IS NULL` guarantees at most one concurrent caller can redeem a code.
   - Errors: `401` (invalid, already used, expired, or revoked), `403` (approval pending or proof-key mismatch).
   - Response (`200 OK`):
     ```json
     {
       "session": {
         "id": "dev_...",
         "sessionId": "sess_...",
         "subject": "mobile-device",
         "method": "bearer-access-token",
         "scopes": ["mobile:control"],
         "clientLabel": "iPhone 16 Pro",
         "deviceType": "ios",
         "issuedAt": "2026-12-03T13:45:00Z",
         "expiresAt": "2027-01-02T13:45:00Z",
         "lastConnectedAt": "2026-12-03T13:45:00Z",
         "connected": true
       },
       "token": "bv_dev_..."
     }
     ```
3. **`GET /api/botvis/v1/auth/devices`** _(Requires `desktop:admin`)_
   - Returns `{"devices": [...], "sessions": [...], "pairingCodes": [...]}` without `tokenHash` or plaintext codes.
4. **`DELETE /api/botvis/v1/auth/devices/{id}`** _(Requires `desktop:admin`)_
   - Sets `revoked_at` on matching `session_id` or `id`. Subsequent requests with that token fail immediately with `401 TOKEN_REVOKED`.

---

## 3. Token Scopes & Route Matrix

Three canonical scopes govern all HTTP and tunneled access:

| Scope             | Read `/api/extensions/botvis.core/*` & `/api/botvis/v1/remote/status` | Mutate `/api/extensions/botvis.core/*` (Tasks, Runs, Approvals, Chat, Schedules) | Backup Restore (`/backup/restore`) | Pairing, Device Revocation, Relay Config (`/api/botvis/v1/auth/*`, `/remote/relay`) |
| ----------------- | --------------------------------------------------------------------- | -------------------------------------------------------------------------------- | ---------------------------------- | ----------------------------------------------------------------------------------- |
| `mobile:readonly` | **Allow** (`GET`/`HEAD`)                                              | **403 Forbidden**                                                                | **403 Forbidden**                  | **403 Forbidden**                                                                   |
| `mobile:control`  | **Allow**                                                             | **Allow**                                                                        | **403 Forbidden**                  | **403 Forbidden**                                                                   |
| `desktop:admin`   | **Allow**                                                             | **Allow**                                                                        | **Allow**                          | **Allow**                                                                           |

Public unauthenticated routes:

- `GET /healthz`
- `GET /.well-known/t3/environment`
- `POST /api/botvis/v1/auth/pair/exchange`
- `GET /api/auth/session`, `POST /api/auth/browser-session` (upstream pass-through)

---

## 4. `RelayFrame` Wire Protocol (`v1`)

All tunnel traffic between the desktop `RelayManager` and the Relay Server uses `RelayFrame` envelopes carried over a bidirectional framed transport (`TunnelConnection`).

### 4.1 Envelope JSON Schema

```json
{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "title": "RelayFrame",
  "type": "object",
  "required": ["v", "type"],
  "properties": {
    "v": { "type": "integer", "const": 1 },
    "type": {
      "type": "string",
      "enum": [
        "auth_hello",
        "auth_ack",
        "http_request",
        "http_response",
        "stream_open",
        "stream_chunk",
        "stream_close",
        "heartbeat"
      ]
    },
    "requestId": { "type": "string" },
    "streamId": { "type": "string" },
    "timestamp": { "type": "string", "format": "date-time" },
    "payload": { "type": "object" }
  }
}
```

### 4.2 Frame Types & Payloads

#### 1. `auth_hello` (Desktop -> Relay)

```json
{
  "v": 1,
  "type": "auth_hello",
  "requestId": "auth-hello",
  "payload": {
    "protocolVersion": 1,
    "environmentId": "env-local",
    "issuer": "https://relay.botvis.dev",
    "credentialRef": "keychain://botvis/relay/default",
    "proof": "<signed-environment-attestation>",
    "capabilities": ["http", "sse", "ws"]
  }
}
```

#### 2. `auth_ack` (Relay -> Desktop)

```json
{
  "v": 1,
  "type": "auth_ack",
  "requestId": "auth-hello",
  "payload": {
    "accepted": true,
    "environmentId": "env-local",
    "publicUrl": "https://env-local.relay.botvis.dev",
    "activeClientCount": 2,
    "heartbeatIntervalMs": 15000
  }
}
```

If `accepted == false`, `error` explains the rejection reason and `RelayManager` transitions to `error` -> `backoff`.

#### 3. `http_request` (Relay -> Desktop) & `http_response` (Desktop -> Relay)

`http_request`:

```json
{
  "v": 1,
  "type": "http_request",
  "requestId": "req_01J...",
  "payload": {
    "method": "POST",
    "path": "/api/extensions/botvis.core/tasks",
    "query": "",
    "headers": {
      "Authorization": ["Bearer bv_dev_..."],
      "Content-Type": ["application/json"],
      "Idempotency-Key": ["idem-99"]
    },
    "body": "eyJ0aXRsZSI6IkNoZWNrIERlYnVnIn0=",
    "clientIp": "203.0.113.10"
  }
}
```

`http_response`:

```json
{
  "v": 1,
  "type": "http_response",
  "requestId": "req_01J...",
  "payload": {
    "status": 201,
    "headers": {
      "Content-Type": ["application/json; charset=utf-8"],
      "X-Idempotent-Replayed": ["false"]
    },
    "body": "eyJ0YXNrIjp7ImlkIjoidGFzay0xIn19"
  }
}
```

Note: `body` is base64-encoded (`[]byte` in Go `encoding/json`).

#### 4. `stream_open`, `stream_chunk`, `stream_close` (Bidirectional Multiplexing)

Used for live SSE (`/api/extensions/botvis.core/events/stream`) and WebSocket (`/ws`) streams.

1. Relay opens stream (`direction: "request"`):

```json
{
  "v": 1,
  "type": "stream_open",
  "streamId": "str_42",
  "payload": {
    "kind": "sse",
    "method": "GET",
    "path": "/api/extensions/botvis.core/events/stream",
    "query": "since=12",
    "headers": {
      "Authorization": ["Bearer bv_dev_..."],
      "Accept": ["text/event-stream"]
    },
    "lastEventId": "12",
    "direction": "request"
  }
}
```

2. Desktop gateway responds with response headers (`direction: "response"`):

```json
{
  "v": 1,
  "type": "stream_open",
  "streamId": "str_42",
  "payload": {
    "kind": "sse",
    "status": 200,
    "headers": {
      "Content-Type": ["text/event-stream"],
      "Cache-Control": ["no-store, no-transform"]
    },
    "direction": "response"
  }
}
```

3. Each `Write()` / `Flush()` emits an ordered `stream_chunk`:

```json
{
  "v": 1,
  "type": "stream_chunk",
  "streamId": "str_42",
  "payload": {
    "seq": 1,
    "data": "cmV0cnk6IDMwMDAKCjogY29ubmVjdGVkCgo=",
    "binary": false
  }
}
```

4. Either side closes the stream via `stream_close`:

```json
{
  "v": 1,
  "type": "stream_close",
  "streamId": "str_42",
  "payload": {
    "code": 1000,
    "reason": "client closed"
  }
}
```

When the Relay sends `stream_close`, `RelayManager` cancels the stream's `context.Context`, immediately unsubscribing the SSE client from `store.EventBus`.

#### 5. `heartbeat` (Bidirectional)

```json
{
  "v": 1,
  "type": "heartbeat",
  "payload": {
    "seq": 14,
    "activeClientCount": 2,
    "ack": false
  }
}
```

The receiving peer echoes with `"ack": true` and current `activeClientCount`.

### 4.3 `RelayManager` State Machine

```text
                enable=false / no URL
   +------------------------------------------+
   v                                          |
[disabled] ---(enable=true)---> [connecting] -+
   ^                                |    ^
   |                     auth_ack   |    | backoff timer elapsed
   | Stop()              accepted   v    |
   +--------------------------- [connected]
   |                                |
   | Stop()              dial/io/   |
   +-------------------- auth err --+--> [error] ---> [backoff]
                                                        (exponential:
                                                         500ms -> 1s -> ... -> 30s)
```

---

## 5. SSE Stream & `Last-Event-ID` Resume Semantics

Endpoint: `GET /api/extensions/botvis.core/events/stream`

1. **Auth for EventSource / Mobile Clients**:
   - Mobile native HTTP/SSE clients send `Authorization: Bearer <token>`.
   - Browser `EventSource` clients unable to attach custom headers may pass `?token=<token>` or `?access_token=<token>` (accepted exclusively on `/events/stream` and `/ws`) or a `botvis_session` cookie.
2. **Resume Cursor**:
   - Gateway inspects `?since=<globalSeq>` first, falling back to `Last-Event-ID: <globalSeq>`.
   - Gateway subscribes to `ControlPlane.SubscribeEvents` **before** querying `ListEvents(AfterGlobalSeq: sinceSeq)`, then deduplicates live events with `ev.GlobalSeq <= lastSentSeq` so zero events are dropped or duplicated across the snapshot-to-live boundary.
3. **Wire Format**:
   - Immediately writes and flushes (`http.Flusher`) with `WriteTimeout: 0`:
     ```text
     retry: 3000

     : connected

     ```
   - Event frames:
     ```text
     id: 42
     data: {"id":"evt_...","globalSeq":42,"aggregateType":"task","aggregateId":"task-1","sequence":1,"type":"task.created","payload":{...},"occurredAt":"2026-12-03T13:50:00Z"}

     ```
   - Keepalive heartbeat every `20s`:
     ```text
     : ping

     ```

---

## 6. Idempotent Mobile Retries

Mobile networks drop connections between request completion and response receipt. All mutating `/api/extensions/botvis.core/*` endpoints (`POST`, `PATCH`, `DELETE`) honor `Idempotency-Key` (or fallback `X-Request-Id`):

- Scope: `<METHOD>:<PATH>` paired with `<Idempotency-Key>` in SQLite `idempotency_keys` (`TTL = 24h`).
- Replayed responses return the persisted HTTP status code, raw JSON body, and header `X-Idempotent-Replayed: true` without re-invoking `ControlPlane`.
- Failed operations (4xx/5xx) are **not** cached as idempotent successes, allowing safe client retries after fixing validation or transient errors.

---

## 7. Relay Configuration & Health APIs

| Method & Path                      | Scope              | Description                                                                                                                                                    |
| ---------------------------------- | ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/botvis/v1/remote/relay`  | `desktop:admin`    | Read persisted `RelayConfig` from `relay_profiles`                                                                                                             |
| `PUT /api/botvis/v1/remote/relay`  | `desktop:admin`    | Validate `credentialRef`, persist `RelayConfig`, and reconfigure `RelayManager`                                                                                |
| `GET /api/botvis/v1/remote/status` | `mobile:readonly`+ | Live `RelayStatus` (`linked`, `connected`, `status`, `relayUrl`, `publicUrl`, `lastHeartbeatAt`, `lastError`, `activeClientCount`)                             |
| `GET /healthz`                     | Public             | Control plane status, standalone/upstream status, relay status, Go `runtime.MemStats` (`allocBytes`, `heapInuseBytes`, `sysBytes`, `rssBytes`, `numGoroutine`) |

---

## 8. Security Boundaries & Invariants

1. **Header Spoofing Prevention**: `RelayManager` unconditionally sets `X-Botvis-Relay-Forwarded: 1` and `RemoteAddr = "relay-tunnel:0"` on all tunneled requests. `auth.Middleware` rejects `X-Botvis-Local-Secret` whenever `X-Botvis-Relay-Forwarded`, `X-Forwarded-For`, `Forwarded`, or a non-loopback peer IP is present.
2. **Error Redaction**: Gateway error responses scrub API key, GitHub PAT, AWS, Google, Slack, Bearer, and JWT patterns via `redactSecrets` before returning JSON `{"error": ..., "code": ...}`.
3. **Artifact Isolation**: Artifacts served on `GET /api/extensions/botvis.core/artifacts/{artifactId}` enforce `X-Content-Type-Options: nosniff` and add `Content-Security-Policy: default-src 'none'; sandbox` on SVG/HTML payloads.
4. **Upstream Subprocess Isolation**: When running with an upstream Node server (`!standalone`), the Go gateway passes explicit `t3Home` (`BaseDir`), `desktopBootstrapSecret`, and `desktopTelemetryFd` over stdin/pipes and mediates all remote/mobile traffic through Go `auth.Middleware`.
