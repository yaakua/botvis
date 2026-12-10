import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import {
  AntigravitySettings,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import type * as EffectAcpSchema from "effect-acp/compat";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as BackgroundPolicy from "../background/BackgroundPolicy.ts";
import * as ServerConfig from "../config.ts";
import * as ServerSettings from "../serverSettings.ts";
import { inspectAntigravityStoredAuth } from "./antigravityAuthSupport.ts";
import { parseAntigravityPlanTier } from "./antigravityUsageLimits.ts";
import { makeAntigravityProvider } from "./AntigravityProvider.ts";
import * as ProviderHostLive from "./ProviderHostLive.ts";
import * as ProviderRegistry from "./ProviderRegistry.ts";

const decodeSettings = Schema.decodeSync(AntigravitySettings);
const instanceId = ProviderInstanceId.make("antigravity_local");
const driver = ProviderDriverKind.make("antigravity");

const initializeResult = {
  protocolVersion: 1,
  agentCapabilities: {
    loadSession: true,
    promptCapabilities: { image: true, audio: true, embeddedContext: true },
    sessionCapabilities: { list: {}, resume: {} },
  },
  authMethods: [{ id: "oauth-personal", name: "Log in with Google" }],
  agentInfo: {
    name: "antigravity-acp",
    title: "Google Antigravity",
    version: "1.5.12",
  },
} satisfies EffectAcpSchema.InitializeResponse;

const layerTest = ProviderHostLive.layer.pipe(
  Layer.provideMerge(
    Layer.mock(BackgroundPolicy.BackgroundPolicy)({
      shouldRunScopeWork: () => Effect.succeed(false),
    }),
  ),
  Layer.provideMerge(ServerSettings.layerTest()),
  Layer.provideMerge(ServerSecretStore.layer),
  Layer.provide(
    ServerConfig.layerTest(process.cwd(), { prefix: "t3-antigravity-stored-auth-" }).pipe(
      Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
    ),
  ),
);

describe("inspectAntigravityStoredAuth", () => {
  it.layer(NodeServices.layer)((it) => {
    it.effect("reads CLI oauth token with consumer auth_method and email", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped({ prefix: "agy-stored-auth-" });
        const cliDir = path.join(root, "antigravity-cli");
        yield* fs.makeDirectory(cliDir, { recursive: true });
        yield* fs.writeFileString(
          path.join(cliDir, "antigravity-oauth-token"),
          JSON.stringify({
            auth_method: "consumer",
            id_token_email: "alice@example.com",
            token: { access_token: "ya29.test", refresh_token: "1//refresh" },
          }),
        );

        const personal = yield* inspectAntigravityStoredAuth({
          profileDirectory: root,
          authMethod: "oauth-personal",
          allowKeyringState: false,
        });
        expect(personal).toEqual({ authenticated: true, email: "alice@example.com" });

        const business = yield* inspectAntigravityStoredAuth({
          profileDirectory: root,
          authMethod: "oauth-business",
          allowKeyringState: false,
        });
        expect(business).toBeUndefined();

        const apiKey = yield* inspectAntigravityStoredAuth({
          profileDirectory: root,
          authMethod: "gemini-api-key",
          allowKeyringState: true,
        });
        expect(apiKey).toBeUndefined();
      }),
    );

    it.effect("uses acp-auth-state.json only when keyring fallback is allowed", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped({ prefix: "agy-keyring-state-" });
        const cacheDir = path.join(root, "antigravity-cli", "cache");
        yield* fs.makeDirectory(cacheDir, { recursive: true });
        yield* fs.writeFileString(
          path.join(cacheDir, "acp-auth-state.json"),
          JSON.stringify({ methodId: "oauth-personal" }),
        );

        expect(
          yield* inspectAntigravityStoredAuth({
            profileDirectory: root,
            authMethod: "oauth-personal",
            allowKeyringState: false,
          }),
        ).toBeUndefined();

        expect(
          yield* inspectAntigravityStoredAuth({
            profileDirectory: root,
            authMethod: "oauth-personal",
            allowKeyringState: true,
          }),
        ).toEqual({ authenticated: true });

        expect(
          yield* inspectAntigravityStoredAuth({
            profileDirectory: root,
            authMethod: "oauth-personal",
            allowKeyringState: true,
            readKeyringSecret: Effect.succeed(
              JSON.stringify({ id_token_email: "ultra@example.com", auth_method: "consumer" }),
            ),
          }),
        ).toEqual({ authenticated: true, email: "ultra@example.com" });

        yield* fs.writeFileString(
          path.join(root, "antigravity-cli", "cli.log"),
          "I1205 10:16:20.137793 1 server_oauth.go:221] applyAuthResult: email=cli-log@example.com, authMethod=consumer, quotaProject=\n",
        );
        expect(
          yield* inspectAntigravityStoredAuth({
            profileDirectory: root,
            authMethod: "oauth-personal",
            allowKeyringState: true,
          }),
        ).toEqual({ authenticated: true, email: "cli-log@example.com" });

        yield* fs.writeFileString(
          path.join(root, "google_accounts.json"),
          JSON.stringify({ active: "keyring@example.com" }),
        );
        expect(
          yield* inspectAntigravityStoredAuth({
            profileDirectory: root,
            authMethod: "oauth-personal",
            allowKeyringState: true,
          }),
        ).toEqual({ authenticated: true, email: "keyring@example.com" });

        expect(
          yield* inspectAntigravityStoredAuth({
            profileDirectory: root,
            authMethod: "oauth-business",
            allowKeyringState: true,
          }),
        ).toBeUndefined();

        const cliOnlyRoot = yield* fs.makeTempDirectoryScoped({ prefix: "agy-google-accounts-" });
        yield* fs.writeFileString(
          path.join(cliOnlyRoot, "google_accounts.json"),
          JSON.stringify({ active: "terminal@example.com" }),
        );
        expect(
          yield* inspectAntigravityStoredAuth({
            profileDirectory: cliOnlyRoot,
            authMethod: "oauth-personal",
            allowKeyringState: true,
          }),
        ).toEqual({ authenticated: true, email: "terminal@example.com" });
        expect(
          yield* inspectAntigravityStoredAuth({
            profileDirectory: cliOnlyRoot,
            authMethod: "oauth-personal",
            allowKeyringState: false,
          }),
        ).toBeUndefined();
      }),
    );

    it("parses Antigravity membership tiers from loadCodeAssist payloads", () => {
      expect(
        parseAntigravityPlanTier({
          currentTier: { id: "free-tier", name: "Antigravity" },
          paidTier: { id: "g1-ultra-tier", name: "Google AI Ultra" },
        }),
      ).toBe("Google AI Ultra");
      expect(
        parseAntigravityPlanTier({
          paidTier: { id: "g1-pro-tier", name: "Google AI Pro" },
        }),
      ).toBe("Google AI Pro");
      expect(
        parseAntigravityPlanTier({
          currentTier: { id: "free-tier", name: "Antigravity" },
        }),
      ).toBe("Google AI Free");
    });
  });
});

describe("AntigravityProvider stored auth probe", () => {
  it.layer(layerTest)((it) => {
    it.effect(
      "marks provider ready from stored credentials, preserves cached models, and respects sign-out",
      () =>
        Effect.gen(function* () {
          const provider = yield* makeAntigravityProvider(decodeSettings({ enabled: true }), {
            stampIdentity: (snapshot) => Effect.succeed({ ...snapshot, instanceId, driver }),
            auth: { type: "oauth-personal", label: "Google account" },
            probe: Effect.succeed(initializeResult),
            probeStoredAuth: Effect.succeed({ authenticated: true, email: "alice@example.com" }),
            supportsTextGeneration: Effect.succeed(true),
          });

          const readySnapshot = yield* provider.snapshot.streamChanges.pipe(
            Stream.filter((snapshot) => snapshot.installed && snapshot.status === "ready"),
            Stream.runHead,
          );
          expect(readySnapshot._tag).toBe("Some");
          if (readySnapshot._tag !== "Some") return;
          const snapshot = readySnapshot.value;
          expect(snapshot.auth).toEqual({
            status: "authenticated",
            type: "oauth-personal",
            label: "Google account",
            email: "alice@example.com",
          });
          expect(snapshot.modelsPending).toBe(true);
          expect(snapshot.message).toBeUndefined();

          const { modelsPending: _modelsPending, ...snapshotWithoutPending } = snapshot;
          const cachedWithModels = {
            ...snapshotWithoutPending,
            models: [
              {
                slug: "gemini-3.7-flash-high",
                name: "Gemini 3.7 Flash",
                isCustom: false,
                capabilities: null,
              },
            ],
          } satisfies ServerProvider;
          const merged = ProviderRegistry.mergeProviderSnapshot(cachedWithModels, snapshot);
          expect(merged.models).toEqual(cachedWithModels.models);
          expect(merged.modelsPending).toBeUndefined();
          expect(merged.auth.email).toBe("alice@example.com");

          yield* provider.onSignedOut;
          const afterSignOutRefresh = yield* provider.snapshot.refresh;
          expect(afterSignOutRefresh.auth.status).toBe("unauthenticated");
          expect(afterSignOutRefresh.status).toBe("warning");
          expect(afterSignOutRefresh.modelsPending).toBeUndefined();
        }),
    );
  });
});
