import {
  ProviderDriverKind,
  ProviderInstanceId,
  RemoteTurn,
  type RemoteProviderAdminInput,
  type RemoteProviderAdminResult,
  type RemoteSource,
} from "@t3tools/contracts";
import type { ProviderInstance } from "@t3tools/provider-core/server/driver";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import * as Equal from "effect/Equal";
import * as Schema from "effect/Schema";
import * as Digest from "effect/crypto/Digest";

import * as Settings from "../../serverSettings.ts";
import * as Registry from "../ProviderInstanceRegistry.ts";
import { runHostTurn } from "./HostRunner.ts";
import * as Transport from "./RemoteTransport.ts";
import { failure } from "./transportProtocol.ts";

const encodeTurn = Schema.encodeEffect(Schema.fromJsonString(RemoteTurn));

const sourceOf = Effect.fn("RemoteAdmin.sourceOf")(function* (instance: ProviderInstance) {
  if (!instance.enabled || instance.driverKind === "remote") return;
  const mode = instance.remoteLaunch
    ? "tools"
    : instance.textGeneration.generateRemoteReply
      ? "patch"
      : undefined;
  if (!mode) return;
  const snapshot = yield* instance.snapshot.getSnapshot;
  if (
    !snapshot.enabled ||
    !snapshot.installed ||
    snapshot.status === "error" ||
    snapshot.auth.status === "unauthenticated" ||
    snapshot.availability === "unavailable"
  )
    return;
  const models = snapshot.models.map(({ slug, name }) => ({ slug, name: name.trim() || slug }));
  return {
    id: instance.instanceId,
    driver: instance.driverKind,
    name: instance.displayName || snapshot.displayName || instance.instanceId,
    models,
    mode,
  } satisfies RemoteSource;
});

const sources = Effect.fn("RemoteAdmin.sources")(function* (
  registry: Registry.ProviderInstanceRegistry["Service"],
) {
  const all = yield* Effect.forEach(yield* registry.listInstances, sourceOf);
  return all.filter((item) => item !== undefined);
});

const driver = ProviderDriverKind.make("remote");

const syncInstances = Effect.fn("RemoteAdmin.syncInstances")(function* (
  result: RemoteProviderAdminResult,
) {
  const settings = yield* Settings.ServerSettingsService;
  const previous = (yield* settings.getSettings).providerInstances;
  const digest = yield* Digest.Digest;
  const keep = new Set<string>();
  for (const connection of result.connections) {
    if (connection.direction !== "outgoing") continue;
    for (const source of connection.sources) {
      const hash = yield* digest.digestHex(
        Digest.sha256,
        new TextEncoder().encode(connection.id + "/" + source.id),
      );
      const instanceId = ProviderInstanceId.make("remote-" + hash.slice(0, 32));
      keep.add(instanceId);
      const existing = previous[instanceId];
      if (existing && existing.driver !== driver) return yield* failure();
      const config = {
        connectionId: connection.id,
        source: connection.status === "offline" ? { ...source, models: [] } : source,
      };
      const displayName = connection.label + " · " + source.name;
      if (existing && existing.displayName === displayName && Equal.equals(existing.config, config))
        continue;
      yield* settings.updateProviderInstance({
        operation: existing ? "upsert" : "create",
        instanceId,
        instance: { ...existing, driver, displayName, config },
      });
    }
  }
  for (const [id, instance] of Object.entries(previous)) {
    if (instance.driver === driver && /^remote-[0-9a-f]{32}$/.test(id) && !keep.has(id))
      yield* settings.updateProviderInstance({
        operation: "remove",
        instanceId: ProviderInstanceId.make(id),
      });
  }
});

export const administer = Effect.fn("RemoteAdmin.administer")(function* (
  input: RemoteProviderAdminInput,
) {
  const transport = yield* Transport.RemoteTransport;
  const registry = yield* Registry.ProviderInstanceRegistry;
  const result = yield* transport.admin(input, yield* sources(registry));
  if (
    input.action === "connect" ||
    input.action === "refresh" ||
    input.action === "disconnect" ||
    (input.action === "update" &&
      result.connections.some((c) => c.id === input.id && c.direction === "outgoing"))
  )
    yield* syncInstances(result);
  return result;
});

export const routeLayer = Layer.unwrap(
  Effect.gen(function* () {
    const transport = yield* Transport.RemoteTransport;
    const registry = yield* Registry.ProviderInstanceRegistry;
    const fs = yield* FileSystem.FileSystem;
    const runPromise = Effect.runPromiseWith(yield* Effect.context<never>());
    const run: Parameters<typeof transport.serve>[2] = (turn, onDelta, onTool, signal) =>
      runPromise(
        Effect.gen(function* () {
          const instance = yield* registry.getInstance(ProviderInstanceId.make(turn.sourceId));
          if (!instance) return yield* failure();
          const source = yield* sourceOf(instance);
          if (!source?.models.some((model) => model.slug === turn.model)) return yield* failure();
          if (instance.remoteLaunch) {
            const launch = yield* instance.remoteLaunch();
            return yield* Effect.tryPromise({
              try: () =>
                runHostTurn({
                  ...launch,
                  driver: instance.driverKind,
                  turn,
                  onDelta,
                  onTool,
                  signal,
                }),
              catch: failure,
            });
          }
          const reply = instance.textGeneration.generateRemoteReply;
          if (!reply) return yield* failure();
          const cwd = yield* fs.makeTempDirectoryScoped({ prefix: "botvis-remote-" });
          const text = yield* reply({
            cwd,
            modelSelection: { instanceId: instance.instanceId, model: turn.model },
            prompt:
              "Only return advice or a suggested patch as text. You have no workspace access.\n" +
              (yield* encodeTurn(turn)),
          });
          onDelta({ type: "text", text });
        }).pipe(Effect.scoped),
        { signal },
      );
    return HttpRouter.add(
      "GET",
      "/ws/provider-share",
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        const socket = yield* request.upgrade;
        yield* transport
          .serve(socket, () => runPromise(sources(registry)), run)
          .pipe(Effect.ignore);
        return HttpServerResponse.empty();
      }),
    );
  }),
);
