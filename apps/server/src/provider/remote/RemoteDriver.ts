import {
  ProviderDriverKind,
  type RemoteSource,
  type ServerProvider,
  TextGenerationError,
} from "@t3tools/contracts";
import {
  defaultProviderContinuationIdentity,
  type ProviderDriver,
  type ProviderInstance,
} from "@t3tools/provider-core/server/driver";
import type * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SubscriptionRef from "effect/SubscriptionRef";
import type * as SqlClient from "effect/sql/SqlClient";

import * as RemoteTransport from "./RemoteTransport.ts";
import { makeAdapter } from "./driverAdapter.ts";

const driver = ProviderDriverKind.make("remote");
const identifier = Schema.String.check(Schema.isPattern(/^[a-zA-Z0-9][a-zA-Z0-9._:/@+-]{0,255}$/));
const modelSlug = Schema.String.check(
  Schema.isPattern(/^[a-zA-Z0-9][a-zA-Z0-9._:/@+-]{0,255}(?:\[\d+[km]\])?$/i),
);
const sourceSchema = Schema.Struct({
  id: identifier,
  driver: identifier,
  name: Schema.String,
  mode: Schema.Literals(["tools", "patch", "unsupported"]),
  models: Schema.Array(Schema.Struct({ slug: modelSlug, name: Schema.String })),
});
const configSchema = Schema.Struct({ connectionId: identifier, source: sourceSchema });

function displayText(text: string) {
  return text
    .replace(/[\p{Cc}\p{Cf}]/gu, "")
    .trim()
    .slice(0, 160)
    .trimEnd();
}

const unsupported = (operation: string) =>
  Effect.fail(new TextGenerationError({ operation, detail: "Remote providers are chat-only." }));

export type RemoteDriverEnv =
  | RemoteTransport.RemoteTransport
  | SqlClient.SqlClient
  | IdAllocator.IdAllocatorV2;

export const RemoteDriver: ProviderDriver<typeof configSchema.Type, RemoteDriverEnv> = {
  driverKind: driver,
  metadata: { displayName: "Remote", hasDefaultInstance: false, supportsMultipleInstances: true },
  configSchema,
  defaultConfig: () => ({
    connectionId: "",
    source: { id: "", driver: "", name: "", mode: "unsupported", models: [] },
  }),
  create: Effect.fn("RemoteDriver.create")(function* ({
    instanceId,
    displayName,
    accentColor,
    enabled,
    config: { connectionId, source },
  }) {
    const transport = yield* RemoteTransport.RemoteTransport;
    const continuationIdentity = defaultProviderContinuationIdentity({
      driverKind: driver,
      instanceId,
    });
    const label = displayText(displayName ?? source.name) || "Remote";
    const makeSnapshot = (current: RemoteSource | undefined, checkedAt: string): ServerProvider => {
      const available =
        enabled &&
        current !== undefined &&
        current.mode === source.mode &&
        current.driver === source.driver &&
        current.mode !== "unsupported" &&
        (current.mode === "patch" ||
          current.driver === "codex" ||
          current.driver === "claudeAgent") &&
        Schema.is(sourceSchema)(current) &&
        current.models.length > 0;
      return {
        instanceId,
        driver,
        displayName: label,
        accentColor,
        enabled,
        continuation: { groupKey: continuationIdentity.continuationKey },
        showInteractionModeToggle: source.mode === "tools",
        supportsConversationRollback: false,
        supportsTextGeneration: false,
        installed: true,
        version: null,
        status: !enabled ? "disabled" : available ? "ready" : "error",
        auth: { status: available ? "authenticated" : "unknown" },
        availability: available ? "available" : "unavailable",
        ...(!available && enabled
          ? { unavailableReason: "Remote provider unavailable. Refresh the connection." }
          : {}),
        checkedAt,
        models: available
          ? current.models.map(({ slug, name }, index) => ({
              slug,
              name: displayText(name) || slug,
              isCustom: false,
              isDefault: index === 0,
              capabilities: null,
            }))
          : [],
        slashCommands: [],
        skills: [],
      };
    };
    const state = yield* SubscriptionRef.make(
      makeSnapshot(source, DateTime.formatIso(yield* DateTime.now)),
    );
    const getSnapshot = SubscriptionRef.get(state);
    const refresh = Effect.gen(function* () {
      if (!enabled) return yield* getSnapshot;
      const sources = yield* transport.catalog(connectionId).pipe(
        Effect.timeout("10 seconds"),
        Effect.orElseSucceed(() => []),
      );
      const next = makeSnapshot(
        sources.find((item) => item.id === source.id),
        DateTime.formatIso(yield* DateTime.now),
      );
      return yield* SubscriptionRef.setAndGet(state, next);
    });
    return {
      instanceId,
      driverKind: driver,
      displayName: label,
      accentColor,
      continuationIdentity,
      enabled,
      snapshot: {
        getSnapshot,
        refresh,
        streamChanges: SubscriptionRef.changes(state),
        applyUsageLimits: () => Effect.void,
        resolveMaintenance: () =>
          Effect.succeed({ provider: driver, packageName: null, update: null }),
      },
      refreshModels: () => Effect.asVoid(refresh),
      orchestrationAdapter: yield* makeAdapter({
        driver,
        instanceId,
        connectionId,
        source,
        getSnapshot,
      }),
      textGeneration: {
        generateCommitMessage: () => unsupported("generateCommitMessage"),
        generatePrContent: () => unsupported("generatePrContent"),
        generateBranchName: () => unsupported("generateBranchName"),
        generateThreadTitle: () => unsupported("generateThreadTitle"),
        generateReviewGuide: () => unsupported("generateReviewGuide"),
        generateTranscriptionPostProcessing: () =>
          unsupported("generateTranscriptionPostProcessing"),
      },
    } satisfies ProviderInstance;
  }),
};
