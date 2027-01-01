// @effect-diagnostics nodeBuiltinImport:off -- TLS accepts a Node Duplex as its transport.
import * as NodeWS from "@effect/platform-node/NodeWS";
import * as Effect from "effect/Effect";
import * as Socket from "effect/socket/Socket";
import * as NodeEvents from "node:events";
import * as NodeStream from "node:stream";
import * as NodeTls from "node:tls";
import { failure } from "./transportProtocol.ts";

const maxFrame = 2 * 1024 * 1024;
const maxTotal = 64 * 1024 * 1024;
const options = {
  minVersion: "TLSv1.3",
  maxVersion: "TLSv1.3",
  ciphers: "TLS_AES_128_GCM_SHA256",
  ca: [],
} satisfies NodeTls.SecureContextOptions;

// An inner TLS connection keeps even a TLS-terminating Relay outside the trust boundary.
export function dial(url: string, identity: string, secret: string, signal: AbortSignal) {
  const ws = new NodeWS.WebSocket(url, {
    followRedirects: false,
    perMessageDeflate: false,
    handshakeTimeout: 10_000,
    maxPayload: maxFrame,
  });
  const stream = NodeWS.createWebSocketStream(ws);
  stream.on("error", () => ws.terminate());
  const socket = NodeTls.connect({
    ...options,
    socket: stream,
    rejectUnauthorized: true,
    checkServerIdentity: failure,
    pskCallback: () => ({ identity, psk: Buffer.from(secret, "base64url") }),
  });
  socket.on("error", () => socket.destroy());
  ws.once("close", () => socket.destroy());
  signal.addEventListener(
    "abort",
    () => {
      socket.destroy();
      ws.terminate();
    },
    { once: true },
  );
  return socket;
}

export function grantSecret(socket: NodeTls.TLSSocket, device: string) {
  return socket
    .exportKeyingMaterial(32, "EXPORTER-Botvis-Provider-Share-v1", Buffer.from(device))
    .toString("base64url");
}

export function channel(socket: NodeTls.TLSSocket) {
  let sent = 0;
  function send(data: unknown) {
    const line = Buffer.from(JSON.stringify(data) + "\n");
    sent += line.length;
    if (
      socket.destroyed ||
      line.length > maxFrame ||
      sent > maxTotal ||
      socket.writableLength > maxFrame
    ) {
      socket.destroy();
      throw failure();
    }
    socket.write(line);
  }

  async function* receive(): AsyncGenerator<unknown> {
    let total = 0;
    let size = 0;
    const pending: Buffer[] = [];
    for await (const chunk of socket) {
      // External PSK handshakes report session reuse. Never accept certificate fallback.
      if (!Buffer.isBuffer(chunk) || !socket.isSessionReused()) throw failure();
      total += chunk.length;
      if (total > maxTotal) throw failure();
      let start = 0;
      while (start < chunk.length) {
        const end = chunk.indexOf(10, start);
        const slice = chunk.subarray(start, end < 0 ? undefined : end);
        size += slice.length;
        if (size > maxFrame) throw failure();
        pending.push(slice);
        if (end < 0) break;
        yield JSON.parse(Buffer.concat(pending, size).toString("utf8"));
        pending.length = 0;
        size = 0;
        start = end + 1;
      }
    }
    throw failure();
  }
  return { send, receive: receive() };
}

export const serveSocket = Effect.fn("RemoteTransport.serveSocket")(
  function* (
    ws: Socket.Socket,
    resolve: (identity: string) => string,
    handle: (socket: NodeTls.TLSSocket) => Promise<void>,
    controller: AbortController,
  ) {
    const reader = yield* ws.reader;
    const writer = yield* ws.writer;
    const [wire, stream] = NodeStream.duplexPair();
    const config: NodeTls.TlsOptions = {
      secureContext: NodeTls.createSecureContext(options),
      pskCallback: (_, identity) => {
        try {
          return Buffer.from(resolve(identity), "base64url");
        } catch {
          return null;
        }
      },
    };
    const socket = new NodeTls.TLSSocket(stream, { ...config, isServer: true });
    const stop = () => controller.abort();
    socket.on("error", stop).once("close", stop);
    wire.on("error", stop);
    stream.on("error", stop);
    const cleanup = () => {
      socket.destroy();
      stream.destroy();
      wire.destroy();
    };
    controller.signal.addEventListener("abort", cleanup, { once: true });
    const output = wire[Symbol.asyncIterator]();
    const send = Effect.forever(
      Effect.gen(function* () {
        const next = yield* Effect.tryPromise({ try: () => output.next(), catch: failure });
        if (next.done || !Buffer.isBuffer(next.value)) return yield* failure();
        yield* writer.write(next.value);
      }),
    );
    const read = Effect.forever(
      Effect.gen(function* () {
        for (const chunk of yield* reader.pull) {
          if (typeof chunk === "string" || chunk.length === 0 || chunk.length > maxFrame)
            return yield* failure();
          if (!wire.write(chunk)) {
            yield* Effect.tryPromise({
              try: () => NodeEvents.EventEmitter.once(wire, "drain", { signal: controller.signal }),
              catch: failure,
            });
          }
        }
      }),
    );
    yield* Effect.raceFirst(
      Effect.raceFirst(send, read),
      Effect.tryPromise({ try: () => handle(socket), catch: failure }),
    ).pipe(
      Effect.ensuring(Effect.sync(stop)),
      Effect.ensuring(writer.write(new Socket.CloseEvent()).pipe(Effect.ignore)),
    );
  },
  Effect.scoped,
  Effect.mapError(failure),
);
