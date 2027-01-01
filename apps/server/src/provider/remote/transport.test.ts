// @effect-diagnostics nodeBuiltinImport:off -- The fixture inspects the on-disk grants in isolated temporary homes.
import { makeBotvisControlPlaneLayer } from "@botvis/server/runtime";
import * as NodeWS from "@effect/platform-node/NodeWS";
import { expect, it } from "@effect/vitest";
import type { RemoteSource, RemoteTurn } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Socket from "effect/socket/Socket";
import * as NodeEvents from "node:events";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { ServerConfig } from "../../config.ts";
import * as Transport from "./RemoteTransport.ts";
import { endpoint, failure } from "./transportProtocol.ts";

const provider = {
  id: "local-codex",
  name: "Private catalog",
  driver: "codex",
  mode: "tools",
  models: [{ slug: "alpha-1", name: "Alpha" }],
} as const satisfies RemoteSource;
const sources = [
  { ...provider, apiKey: "never-share-this" },
  { ...provider, id: "denied" },
];
const turn = {
  sourceId: provider.id,
  model: "alpha-1",
  prompt: "private prompt",
  history: [],
  platform: "win32",
} as const satisfies RemoteTurn;

const device = Effect.fn("test.device")(function* () {
  const dir = yield* Effect.acquireRelease(
    Effect.sync(() => NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "provider-share-"))),
    (path) => Effect.sync(() => NodeFS.rmSync(path, { recursive: true, force: true })),
  );
  const deps = Layer.merge(
    Layer.mock(ServerConfig)({ stateDir: dir } as ServerConfig["Service"]),
    makeBotvisControlPlaneLayer({ dataDir: dir, skipSeed: true, disableAssetHubServer: true }),
  );
  const build = Effect.map(Layer.build(Transport.layer.pipe(Layer.provide(deps))), (ctx) =>
    Context.get(ctx, Transport.RemoteTransport),
  );
  return { dir, transport: yield* build, build };
});

type Host = Parameters<Transport.RemoteTransport["Service"]["serve"]>[2];

const fixture = Effect.fn("test.fixture")(function* (host: Host) {
  const machine = yield* device();
  const server = machine.transport;
  const client = yield* device();
  const listener = yield* Effect.acquireRelease(
    Effect.sync(() => new NodeWS.WebSocketServer({ host: "127.0.0.1", port: 0 })),
    (ws) =>
      Effect.promise(
        () =>
          new Promise<void>((resolve) => {
            for (const socket of ws.clients) socket.terminate();
            ws.close(() => resolve());
          }),
      ),
  );
  if (!listener.address())
    yield* Effect.promise(() => NodeEvents.EventEmitter.once(listener, "listening"));
  const address = listener.address();
  if (!address || typeof address === "string") throw new Error("Missing test port");
  const paths: string[] = [];
  const frames: Buffer[] = [];
  const sockets = yield* Queue.make<NodeWS.WebSocket>();
  listener.on("connection", (ws, req) => {
    paths.push(req.url ?? "");
    ws.on("message", (bytes) => frames.push(Buffer.from(bytes as ArrayBuffer)));
    Queue.offerUnsafe(sockets, ws);
  });
  let available: readonly RemoteSource[] = sources;
  yield* Effect.forkScoped(
    Effect.forever(
      Effect.gen(function* () {
        const ws = yield* Queue.take(sockets);
        const raw = yield* Socket.fromWebSocket(Effect.succeed(ws));
        const socket = Socket.make({
          reader: raw.reader,
          writer: Effect.map(raw.writer, (writer) => ({
            ...writer,
            write: (chunk) => {
              if (chunk instanceof Uint8Array) frames.push(Buffer.from(chunk));
              return writer.write(chunk);
            },
          })),
        });
        yield* Effect.forkScoped(
          server.serve(socket, async () => available, host).pipe(Effect.ignore),
        );
      }),
    ),
  );
  const baseUrl = `http://127.0.0.1:${address.port}/m/test-mac/`;
  const invite = yield* server.admin(
    { action: "invite", baseUrl, label: "Windows", sourceIds: [provider.id] },
    sources,
  );
  const invitation = invite.invitation;
  const id = invite.connections[0]?.id;
  if (!invitation || !id) throw new Error("Missing invitation");
  const connect = client.transport.admin({ action: "connect", invitation, label: "Mac" }, []);
  return {
    server,
    machine,
    client,
    connect,
    invitation,
    id,
    paths,
    frames,
    setSources: (next: readonly RemoteSource[]) => {
      available = next;
    },
  };
});

it("limits upgrades to secure or loopback provider endpoints", () => {
  expect(endpoint("https://relay.test/m/a-1/")).toBe("wss://relay.test/m/a-1/ws/provider-share");
  expect(endpoint("ws://[::1]:2345")).toBe("ws://[::1]:2345/ws/provider-share");
  for (const raw of [
    "http://relay.test",
    "ws://127.0.0.1.evil.test/",
    "https://x:pw@relay.test",
    "wss://relay.test/open",
    "wss://relay.test/?ticket=abc",
  ]) {
    expect(() => endpoint(raw)).toThrow();
  }
});

it.live(
  "redeems once, reloads grants, streams encrypted deltas and tools over one scoped relay socket",
  () =>
    Effect.gen(function* () {
      const requests: RemoteTurn[] = [];
      const { server, client, connect, id, paths, frames, invitation, setSources } = yield* fixture(
        async (request, delta, tool) => {
          requests.push(request);
          delta({ type: "status", text: "private status" });
          const result = await tool({
            id: "read-1",
            name: "read_files",
            args: { paths: ["private-path"] },
          });
          delta({ type: "text", text: result.text });
        },
      );
      const paired = yield* connect;
      expect(paired.connections[0]?.sources).toEqual([provider]);
      expect((yield* server.admin({ action: "list" }, sources)).connections[0]?.status).toBe(
        "paired",
      );
      yield* Effect.flip(connect);
      const restored = yield* client.build;
      expect(yield* restored.catalog(id)).toEqual([provider]);
      const deltas: string[] = [];
      const run = (input: RemoteTurn) =>
        restored.run(
          id,
          input,
          (d) => deltas.push(d.text),
          async (call) => ({ id: call.id, text: "private result", success: true }),
          new AbortController().signal,
        );
      yield* Effect.promise(() => run(turn));
      expect(requests).toEqual([turn]);
      expect(deltas).toEqual(["private status", "private result"]);
      expect(paths).toEqual(Array(4).fill("/m/test-mac/ws/provider-share"));
      const wire = Buffer.concat(frames).toString("latin1");
      expect(wire).not.toContain(provider.name);
      const metadata = NodeFS.readFileSync(
        NodePath.join(client.dir, "provider-share.json"),
        "utf8",
      );
      for (const hidden of [
        turn.prompt,
        "private status",
        "private result",
        "private-path",
        "never-share-this",
        invitation.split(".").at(-1)!,
      ]) {
        expect(wire).not.toContain(hidden);
        expect(metadata).not.toContain(hidden);
      }
      yield* Effect.promise(() => expect(run({ ...turn, sourceId: "denied" })).rejects.toThrow());
      setSources([{ ...provider, models: [{ slug: "replacement", name: "Replacement" }] }]);
      yield* Effect.promise(() => expect(run(turn)).rejects.toThrow());
      expect(requests).toHaveLength(1);
      const refreshed = yield* restored.admin({ action: "refresh", id }, []);
      expect(refreshed.connections[0]?.sources[0]?.models[0]?.slug).toBe("replacement");
      yield* server.admin({ action: "revoke", id }, sources);
      const offline = yield* restored.admin({ action: "refresh", id }, []);
      expect(offline.connections[0]?.status).toBe("offline");
      yield* Effect.flip(restored.catalog(id));
      expect((yield* restored.admin({ action: "list" }, [])).connections[0]?.status).toBe(
        "offline",
      );
      const disconnected = yield* restored.admin({ action: "disconnect", id }, []);
      expect(disconnected.connections).toEqual([]);
      yield* Effect.flip(restored.admin({ action: "refresh", id }, []));
    }),
);

it.live("changes account access per device without replacing pairings or losing local names", () =>
  Effect.gen(function* () {
    const { client, connect, id, server, invitation } = yield* fixture(async () => {});
    yield* connect;
    const other = yield* device();
    const next = yield* server.admin(
      {
        action: "invite",
        label: "Windows",
        baseUrl: invitation.split("#")[0]!,
        sourceIds: [provider.id],
      },
      sources,
    );
    const second = yield* other.transport.admin(
      { action: "connect", label: "Mac", invitation: next.invitation! },
      [],
    );
    const otherId = second.connections[0]!.id;
    const change = (sourceIds: string[]) =>
      server.admin({ action: "update", id, label: "Laptop", sourceIds }, sources);
    yield* Effect.flip(change(["unknown"]));
    yield* Effect.flip(
      client.transport.admin({ action: "update", id, label: "Mac", sourceIds: ["denied"] }, []),
    );
    const updated = yield* change(["denied", provider.id]);
    expect(updated.connections.find((c) => c.id === id)?.label).toBe("Laptop");
    yield* client.transport.admin({ action: "update", id, label: "Studio" }, []);
    const restored = yield* client.build;
    const refresh = restored.admin({ action: "refresh", id }, []);
    const current = (yield* refresh).connections[0]!;
    expect(current.label).toBe("Studio");
    expect(current.sources.map((s) => s.id)).toEqual([provider.id, "denied"]);
    yield* change([]);
    expect((yield* refresh).connections[0]?.sources).toEqual([]);
    expect(yield* other.transport.catalog(otherId)).toEqual([provider]);
    yield* change([provider.id]);
    expect(yield* restored.catalog(id)).toEqual([provider]);
    yield* server.admin({ action: "revoke", id }, sources);
    expect(yield* other.transport.catalog(otherId)).toEqual([provider]);
  }),
);

it.live("allows only one of two simultaneous redemptions and rejects expired invitations", () =>
  Effect.gen(function* () {
    const { client, connect, id, server, machine, invitation } = yield* fixture(async () => {});
    const invalid = invitation.replace(
      /\.([A-Za-z0-9_-])([A-Za-z0-9_-]{42})$/,
      (_, first, rest) => "." + (first === "A" ? "B" : "A") + rest,
    );
    yield* Effect.flip(
      client.transport.admin({ action: "connect", invitation: invalid, label: "Wrong key" }, []),
    );
    expect((yield* server.admin({ action: "list" }, sources)).connections[0]?.status).toBe(
      "pending",
    );
    const results = yield* Effect.all([Effect.exit(connect), Effect.exit(connect)], {
      concurrency: 2,
    });
    expect(results.map((result) => result._tag).toSorted()).toEqual(["Failure", "Success"]);
    expect(yield* client.transport.catalog(id)).toEqual([provider]);
    const local = NodePath.join(client.dir, "provider-share.json");
    const grant = NodeFS.readFileSync(local, "utf8");
    NodeFS.writeFileSync(
      local,
      grant.replace(/"device":"[^"]+"/, '"device":"12345678-1234-4321-8123-123456789012"'),
    );
    yield* Effect.flip(client.transport.catalog(id));

    const next = yield* server.admin(
      {
        action: "invite",
        baseUrl: invitation.split("#")[0]!,
        label: "Other",
        sourceIds: [provider.id],
      },
      sources,
    );
    const file = NodePath.join(machine.dir, "provider-share.json");
    const expiry = next.connections.find((entry) => entry.status === "pending")?.expiresAt;
    if (!next.invitation || !expiry) return yield* failure();
    NodeFS.writeFileSync(
      file,
      NodeFS.readFileSync(file, "utf8").replace(expiry, "2000-01-01T00:00:00.000Z"),
    );
    yield* Effect.flip(
      client.transport.admin(
        { action: "connect", invitation: next.invitation, label: "Expired" },
        [],
      ),
    );
    expect((yield* server.admin({ action: "list" }, sources)).connections).toHaveLength(1);
  }),
);

it.live.each(["revoke", "disconnect", "abort", "unshare"] as const)(
  "rejects outstanding tools and aborts the host on %s",
  (action) =>
    Effect.gen(function* () {
      const started = Promise.withResolvers<void>();
      const stopped = Promise.withResolvers<boolean>();
      const result = Promise.withResolvers<{ id: string; success: boolean; text: string }>();
      const { client, connect, id, server } = yield* fixture(async (_, _delta, tool, signal) => {
        try {
          await tool({ id: "files", name: "list_files", args: {} });
        } finally {
          stopped.resolve(signal.aborted);
        }
      });
      yield* connect;
      // @effect-diagnostics-next-line abortControllerInEffect:off -- Exercise cancellation from the external driver.
      const abort = new AbortController();
      const run = client.transport.run(
        id,
        turn,
        () => {},
        () => {
          started.resolve();
          return result.promise;
        },
        abort.signal,
      );
      const rejected = expect(run).rejects.toThrow("Provider share request failed");
      yield* Effect.promise(() => started.promise);
      if (action === "abort") abort.abort();
      else if (action === "unshare")
        yield* server.admin({ action: "update", id, label: "PC", sourceIds: [] }, sources);
      else if (action === "disconnect") yield* client.transport.admin({ action, id }, []);
      else yield* server.admin({ action, id }, sources);
      yield* Effect.promise(() => rejected);
      expect(yield* Effect.promise(() => stopped.promise)).toBe(true);
      result.resolve({ id: "files", text: "late result", success: true });
      if (action === "abort") expect(yield* client.transport.catalog(id)).toEqual([provider]);
      else if (action === "unshare") expect(yield* client.transport.catalog(id)).toEqual([]);
      else yield* Effect.flip(client.transport.catalog(id));
    }),
);
