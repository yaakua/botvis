// @effect-diagnostics nodeBuiltinImport:off -- Node TLS callbacks use secure randomness and cancellable handshake timers.
import { BotvisControlPlaneService } from "@botvis/server/runtime";
import type {
  RemoteDelta,
  RemoteProviderAdminInput,
  RemoteProviderAdminResult,
  RemoteSource,
  RemoteToolCall,
  RemoteToolResult,
  RemoteTurn,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type * as Socket from "effect/socket/Socket";
import * as NodeCrypto from "node:crypto";
import * as NodeEvents from "node:events";
import type * as NodeTls from "node:tls";
import { ServerConfig } from "../../config.ts";
import {
  authorize,
  catalogOf,
  endpoint,
  failure,
  label,
  parseInvitation,
  requestSchema,
  responseSchema,
  resultSchema,
  scopeSchema,
} from "./transportProtocol.ts";
import { channel, dial, grantSecret, serveSocket } from "./transportSocket.ts";
import { makeStore } from "./transportStore.ts";

type RunTurn = (
  turn: RemoteTurn,
  onDelta: (delta: RemoteDelta) => void,
  onTool: (call: RemoteToolCall) => Promise<RemoteToolResult>,
  signal: AbortSignal,
) => Promise<void>;

export class RemoteTransport extends Context.Service<
  RemoteTransport,
  {
    readonly admin: (
      input: RemoteProviderAdminInput,
      sources: readonly RemoteSource[],
    ) => Effect.Effect<RemoteProviderAdminResult, Error>;
    readonly catalog: (connectionId: string) => Effect.Effect<readonly RemoteSource[], Error>;
    readonly run: (connectionId: string, ...args: Parameters<RunTurn>) => Promise<void>;
    readonly serve: (
      socket: Socket.Socket,
      getSources: () => Promise<readonly RemoteSource[]>,
      runTurn: RunTurn,
    ) => Effect.Effect<void, Error>;
  }
>()("t3/provider/remote/RemoteTransport") {}

const handshakeMs = 15_000;
const turnMs = 30 * 60_000;
const maxTools = 128;
const maxPending = 8;

function session(id?: string) {
  const controller = new AbortController();
  const stop = () => controller.abort();
  let timeout: AbortSignal | undefined;
  const clear = () => timeout?.removeEventListener("abort", stop);
  const deadline = (ms: number) => {
    clear();
    if (controller.signal.aborted) return;
    timeout = AbortSignal.timeout(ms);
    timeout.addEventListener("abort", stop, { once: true });
  };
  controller.signal.addEventListener("abort", clear, { once: true });
  deadline(handshakeMs);
  return {
    id,
    sourceId: "",
    controller,
    signal: controller.signal,
    stop,
    deadline,
    replied: false,
  };
}

type Session = ReturnType<typeof session>;

async function runHost(
  socket: NodeTls.TLSSocket,
  active: Session,
  turn: RemoteTurn,
  runTurn: RunTurn,
  { send, receive }: ReturnType<typeof channel>,
) {
  const pending = new Map<string, ReturnType<typeof Promise.withResolvers<RemoteToolResult>>>();
  const seen = new Set<string>();
  const abort = () => {
    for (const waiter of pending.values()) waiter.reject(failure());
    pending.clear();
  };
  active.signal.addEventListener("abort", abort, { once: true });
  active.deadline(turnMs);
  send({ type: "ready" });
  void runTurn(
    turn,
    (delta) => {
      if (active.signal.aborted || active.replied) return;
      try {
        send(responseSchema.parse({ type: "delta", delta }));
      } catch {
        active.stop();
      }
    },
    async (call) => {
      if (active.signal.aborted || active.replied) throw failure();
      if (seen.has(call.id) || seen.size >= maxTools || pending.size >= maxPending) throw failure();
      seen.add(call.id);
      send(responseSchema.parse({ type: "tool", call }));
      const waiter = Promise.withResolvers<RemoteToolResult>();
      pending.set(call.id, waiter);
      return waiter.promise;
    },
    active.signal,
  )
    .then(() => {
      if (pending.size || socket.destroyed) throw failure();
      send({ type: "done" });
      active.replied = true;
      active.deadline(handshakeMs);
    })
    .catch(active.stop);

  for await (const message of receive) {
    const { result } = resultSchema.parse(message);
    const waiter = pending.get(result.id);
    if (!waiter) throw failure();
    pending.delete(result.id);
    waiter.resolve(result);
  }
}

const make = Effect.gen(function* () {
  const config = yield* ServerConfig;
  const cp = yield* BotvisControlPlaneService;
  const clock = yield* Clock.Clock;
  const store = makeStore(config.stateDir, cp.vault, () => clock.currentTimeMillisUnsafe());
  const sessions = new Set<Session>();
  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      for (const active of sessions) active.stop();
    }),
  );

  function start(id?: string) {
    if (sessions.size >= 32) throw failure();
    const active = session(id);
    sessions.add(active);
    active.signal.addEventListener("abort", () => sessions.delete(active), { once: true });
    return active;
  }

  const serve = Effect.fn("RemoteTransport.serve")(function* (
    ws: Socket.Socket,
    getSources: () => Promise<readonly RemoteSource[]>,
    runTurn: RunTurn,
  ) {
    const active = yield* Effect.try({ try: () => start(), catch: failure });
    let pairing = false;
    function resolve(identity: string) {
      const match = /^botvis-v1-(pair|grant)-([a-f0-9-]{36})$/.exec(identity);
      if (!match?.[2] || active.id) throw failure();
      pairing = match[1] === "pair";
      active.id = match[2];
      return store.credential(store.incoming(active.id, pairing));
    }

    async function handle(socket: NodeTls.TLSSocket) {
      const io = channel(socket);
      const request = requestSchema.parse((await io.receive.next()).value);
      if (!active.id || pairing !== (request.type === "pair")) throw failure();
      const sources = await getSources();
      active.signal.throwIfAborted();
      const grant = store.incoming(active.id, pairing);
      const shared = catalogOf(sources, grant.scope);
      if ("expiresAt" in grant.binding) {
        if (!shared.length) throw failure();
        store.install(
          { ...grant, binding: { device: request.device } },
          grantSecret(socket, request.device),
          true,
        );
      } else if (grant.binding.device !== request.device) throw failure();

      if (request.type === "run") {
        authorize(shared, request.turn);
        active.sourceId = request.turn.sourceId;
        return runHost(socket, active, request.turn, runTurn, io);
      }
      io.send({ type: "catalog", sources: shared });
      active.replied = true;
      // Keep the writer alive until the client has read the reply and closed its socket.
      await io.receive.next();
    }

    yield* serveSocket(ws, resolve, handle, active.controller).pipe(
      Effect.catchIf(
        () => active.replied,
        () => Effect.void,
      ),
      Effect.ensuring(Effect.sync(active.stop)),
    );
  });

  async function exchange(
    peer: { id: string; url: string; device: string; secret: string },
    request: ReturnType<typeof requestSchema.parse>,
    signal: AbortSignal,
    callbacks?: {
      onDelta: Parameters<RunTurn>[1];
      onTool: Parameters<RunTurn>[2];
    },
  ) {
    signal.throwIfAborted();
    const active = start(peer.id);
    signal.addEventListener("abort", active.stop, { once: true });
    try {
      const purpose = request.type === "pair" ? "pair" : "grant";
      const socket = dial(peer.url, `botvis-v1-${purpose}-${peer.id}`, peer.secret, active.signal);
      socket.once("close", active.stop);
      await NodeEvents.EventEmitter.once(socket, "secureConnect", { signal: active.signal });
      if (!socket.isSessionReused()) throw failure();
      const { send, receive } = channel(socket);
      send(request);
      const first = responseSchema.parse((await receive.next()).value);
      active.signal.throwIfAborted();
      if (request.type !== "run") {
        if (first.type !== "catalog") throw failure();
        return { sources: catalogOf(first.sources), secret: grantSecret(socket, peer.device) };
      }
      if (first.type !== "ready" || !callbacks) throw failure();
      active.deadline(turnMs);
      const seen = new Set<string>();
      let pending = 0;
      for await (const message of receive) {
        active.signal.throwIfAborted();
        const item = responseSchema.parse(message);
        if (item.type === "done" && pending === 0) return;
        if (item.type === "delta") callbacks.onDelta(item.delta);
        else if (item.type === "tool") {
          if (seen.has(item.call.id) || seen.size >= maxTools || pending >= maxPending)
            throw failure();
          seen.add(item.call.id);
          pending++;
          void callbacks
            .onTool(item.call)
            .then((result) => {
              if (result.id !== item.call.id || active.signal.aborted) throw failure();
              send(resultSchema.parse({ type: "result", result }));
              pending--;
            })
            .catch(active.stop);
        } else throw failure();
      }
      throw failure();
    } finally {
      signal.removeEventListener("abort", active.stop);
      active.stop();
    }
  }

  const run: RemoteTransport["Service"]["run"] = async (id, turn, onDelta, onTool, signal) => {
    try {
      const grant = store.outgoing(id);
      authorize(grant.sources, turn);
      await exchange(
        { ...grant, secret: store.credential(grant) },
        requestSchema.parse({ type: "run", turn, device: grant.device }),
        signal,
        { onDelta, onTool },
      );
    } catch {
      throw failure();
    }
  };

  async function refresh(id: string, signal: AbortSignal) {
    const grant = store.outgoing(id);
    try {
      const response = await exchange(
        { ...grant, secret: store.credential(grant) },
        { type: "catalog", device: grant.device },
        signal,
      );
      if (!response) throw failure();
      // The authenticated host owns the current account list, including additions after pairing.
      const sources = response.sources;
      store.update({
        ...grant,
        scope: sources.map((source) => source.id),
        sources,
        offline: false,
      });
      return sources;
    } catch {
      if (!signal.aborted) store.update({ ...grant, offline: true });
      throw failure();
    }
  }

  const catalog = Effect.fn("RemoteTransport.catalog")(function* (id: string) {
    return yield* Effect.tryPromise({ try: (signal) => refresh(id, signal), catch: failure });
  });

  const admin = Effect.fn("RemoteTransport.admin")(function* (
    input: RemoteProviderAdminInput,
    sources: readonly RemoteSource[],
  ) {
    return yield* Effect.tryPromise({
      try: async (signal): Promise<RemoteProviderAdminResult> => {
        let invitation: string | undefined;
        switch (input.action) {
          case "invite": {
            const url = endpoint(input.baseUrl);
            const scope = scopeSchema.parse([...new Set(input.sourceIds)]);
            if (!scope.length || catalogOf(sources, scope).length !== scope.length) throw failure();
            const id = NodeCrypto.randomUUID();
            const secret = NodeCrypto.randomBytes(32).toString("base64url");
            const expiresAt = DateTime.formatIso(
              DateTime.makeUnsafe(clock.currentTimeMillisUnsafe() + 10 * 60_000),
            );
            store.install(
              {
                id,
                direction: "incoming",
                scope,
                label: label.parse(input.label),
                binding: { expiresAt },
              },
              secret,
            );
            invitation = `${url}#${id}.${secret}`;
            break;
          }
          case "connect": {
            const name = label.parse(input.label);
            const peer = parseInvitation(input.invitation);
            const device = NodeCrypto.randomUUID();
            const response = await exchange({ ...peer, device }, { type: "pair", device }, signal);
            if (!response?.sources.length) throw failure();
            store.install(
              {
                id: peer.id,
                direction: "outgoing",
                label: name,
                device,
                url: peer.url,
                scope: response.sources.map((source) => source.id),
                sources: response.sources,
                offline: false,
              },
              response.secret,
            );
            break;
          }
          case "update": {
            const ids = input.sourceIds;
            if (ids) {
              const previous = store.incoming(input.id, false).scope;
              const eligible = new Set([
                ...previous,
                ...catalogOf(sources).map((source) => source.id),
              ]);
              if (ids.some((id) => !eligible.has(id))) throw failure();
            }
            store.edit(input.id, input.label, ids);
            if (ids) {
              for (const active of sessions) {
                if (active.id === input.id && active.sourceId && !ids.includes(active.sourceId))
                  active.stop();
              }
            }
            break;
          }
          case "refresh":
            try {
              await refresh(input.id, signal);
            } catch (error) {
              if (signal.aborted || !store.outgoing(input.id).offline) throw error;
            }
            break;
          case "revoke":
          case "disconnect":
            try {
              store.remove(input.id, input.action === "revoke" ? "incoming" : "outgoing");
            } finally {
              for (const active of sessions) if (active.id === input.id) active.stop();
            }
            break;
        }
        return {
          sources: catalogOf(sources),
          connections: store.list().map((entry) => {
            const { id, label, direction } = entry;
            if (entry.direction === "outgoing") {
              return {
                id,
                label,
                direction,
                sources: entry.sources,
                status: entry.offline ? "offline" : "paired",
              };
            }
            return {
              id,
              label,
              direction,
              sourceIds: entry.scope,
              sources: catalogOf(sources, entry.scope),
              ...("expiresAt" in entry.binding
                ? { status: "pending" as const, expiresAt: entry.binding.expiresAt }
                : { status: "paired" as const }),
            };
          }),
          ...(invitation ? { invitation } : {}),
        };
      },
      catch: failure,
    });
  });

  return RemoteTransport.of({ admin, catalog, run, serve });
});

export const layer = Layer.effect(RemoteTransport, make);
