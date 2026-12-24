import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  AuthProvidersManageScope,
  ProviderDriverKind,
  ProviderInstanceId,
  ServerSettingsError,
  WS_METHODS,
  clientRpcRequiredScopes,
  type ProviderInstanceConfig,
  type ProviderInstanceConfigMap,
  type ProviderInstanceMutation,
  type ServerSettings,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import { TestClock } from "effect/testing";

import { requiredScopeForRpcMethod } from "../auth/RpcAuthorization.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as ServerSettingsModule from "../serverSettings.ts";
import {
  CODEX_IMPORT_MARKER_FILE,
  cleanupRemovedCodexAccountHome,
  importCodexAccounts,
} from "./CodexAccountImportService.ts";

function fakeJwt(payload: Record<string, unknown>): string {
  const header = Buffer.from(JSON.stringify({ alg: "RS256", typ: "JWT" })).toString("base64url");
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return `${header}.${body}.sig`;
}

const NOW_MS = Date.UTC(2026, 11, 14, 0, 0, 0);
const FUTURE_EXP_SEC = Math.floor((NOW_MS + 3_600_000) / 1000);
const PAST_EXP_SEC = Math.floor((NOW_MS - 3_600_000) / 1000);

function makeSettingsHarness(
  initialInstances: ProviderInstanceConfigMap = {},
  options?: {
    readonly failForEmail?: string;
    readonly leakTokenInFailure?: string;
  },
) {
  const instances: Record<string, ProviderInstanceConfig> = { ...initialInstances };
  const mutations: Array<{ operation: string; instanceId: string }> = [];

  const serverSettings = {
    getSettings: Effect.sync(
      () => ({ providerInstances: { ...instances } }) as unknown as ServerSettings,
    ),
    updateProviderInstance: (mutation: ProviderInstanceMutation) =>
      Effect.gen(function* () {
        if (mutation.operation === "setGetTokenGateway")
          throw new Error("Unexpected gateway change");
        if (
          mutation.operation !== "remove" &&
          options?.failForEmail &&
          mutation.instance?.displayName?.includes(options.failForEmail)
        ) {
          return yield* new ServerSettingsError({
            settingsPath: `/tmp/settings-${options.leakTokenInFailure ?? "secret"}.json`,
            operation: "create-provider-instance",
          });
        }
        mutations.push({ operation: mutation.operation, instanceId: mutation.instanceId });
        if (mutation.operation === "remove") {
          delete instances[mutation.instanceId];
        } else if (mutation.instance) {
          instances[mutation.instanceId] = mutation.instance;
        }
        return { providerInstances: { ...instances } } as unknown as ServerSettings;
      }),
  };

  return { serverSettings, instances, mutations };
}

describe("CodexAccountImportService", () => {
  it("protects provider.importCodexAccounts with AuthProvidersManageScope", () => {
    expect(clientRpcRequiredScopes(WS_METHODS.providerImportCodexAccounts, {})).toEqual([
      AuthProvidersManageScope,
    ]);
    expect(requiredScopeForRpcMethod(WS_METHODS.providerImportCodexAccounts)).toBe(
      AuthProvidersManageScope,
    );
  });

  it.effect(
    "imports GetToken JSON, writes 0700 home / 0600 auth.json / clean config.toml, and registers Codex instance",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const home = yield* fs.makeTempDirectoryScoped({ prefix: "codex-import-single-" });
        const harness = makeSettingsHarness();

        const idToken = fakeJwt({
          email: "alice@example.com",
          "https://api.openai.com/auth": {
            chatgpt_account_id: "acct-alice-123",
            chatgpt_plan_type: "team",
          },
        });
        const accessToken = fakeJwt({
          exp: FUTURE_EXP_SEC,
          client_id: "app_EMoamEEZ73f0CkXaXp7hrann",
        });
        const refreshToken = "rt_secret_alice_token_value";

        const fileContent = JSON.stringify({
          exported_at: "2026-12-14T00:52:01Z",
          accounts: [
            {
              name: "alice@example.com",
              platform: "openai",
              type: "oauth",
              credentials: {
                access_token: accessToken,
                refresh_token: refreshToken,
                id_token: idToken,
                chatgpt_account_id: "acct-alice-123",
                client_id: "app_EMoamEEZ73f0CkXaXp7hrann",
                email: "alice@example.com",
                plan_type: "team",
              },
            },
          ],
        });

        yield* TestClock.setTime(NOW_MS);
        const result = yield* importCodexAccounts(
          { files: [{ name: "alice.json", content: fileContent }] },
          { serverSettings: harness.serverSettings },
        ).pipe(
          Effect.provideService(HostProcess.HomeDirectory, home),
          Effect.provideService(HostProcess.Platform, "darwin"),
        );

        expect(result.total).toBe(1);
        expect(result.created).toBe(1);
        expect(result.updated).toBe(0);
        expect(result.failed).toBe(0);
        const item = result.items[0]!;
        expect(item.status).toBe("created");
        expect(item.email).toBe("alice@example.com");
        expect(item.accountId).toBe("acct-alice-123");
        expect(item.planType).toBe("team");
        expect(item.instanceId).toBe("codex_alice_example");
        expect(item.homePath).toBe("~/.codex-alice-example");

        // Never leak plaintext tokens in the RPC response.
        const serializedResult = JSON.stringify(result);
        expect(serializedResult).not.toContain(accessToken);
        expect(serializedResult).not.toContain(refreshToken);
        expect(serializedResult).not.toContain(idToken);

        const homeDir = path.join(home, ".codex-alice-example");
        const dirStat = yield* fs.stat(homeDir);
        expect(dirStat.mode & 0o777).toBe(0o700);

        const authPath = path.join(homeDir, "auth.json");
        const authStat = yield* fs.stat(authPath);
        expect(authStat.mode & 0o777).toBe(0o600);

        const writtenAuth = JSON.parse(yield* fs.readFileString(authPath));
        expect(writtenAuth).toEqual({
          auth_mode: "chatgpt",
          OPENAI_API_KEY: null,
          tokens: {
            id_token: idToken,
            access_token: accessToken,
            refresh_token: refreshToken,
            oauth_provenance: {
              issuer: "https://auth.openai.com",
              client_id: "app_EMoamEEZ73f0CkXaXp7hrann",
            },
            account_id: "acct-alice-123",
          },
          last_refresh: "2026-12-14T00:52:01Z",
        });

        const configToml = yield* fs.readFileString(path.join(homeDir, "config.toml"));
        expect(configToml).toContain('sandbox_mode = "danger-full-access"');
        expect(configToml).toContain('approval_policy = "never"');
        expect(configToml).toContain("[notice]");
        expect(configToml).toContain("hide_rate_limit_model_nudge = true");
        expect(configToml).not.toContain("multi_agent");

        const markerPath = path.join(homeDir, CODEX_IMPORT_MARKER_FILE);
        const markerStat = yield* fs.stat(markerPath);
        expect(markerStat.mode & 0o777).toBe(0o600);
        const marker = JSON.parse(yield* fs.readFileString(markerPath));
        expect(marker).toMatchObject({
          managedBy: "botvis-codex-import",
          instanceId: "codex_alice_example",
        });

        expect(harness.instances["codex_alice_example"]).toEqual({
          driver: ProviderDriverKind.make("codex"),
          displayName: "Codex - alice@example.com",
          enabled: true,
          config: {
            enabled: true,
            setupMode: "existing",
            homePath: "~/.codex-alice-example",
          },
        });
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "deduplicates by chatgpt_account_id and email, updates existing auth.json without overwriting config.toml, and isolates failures",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const home = yield* fs.makeTempDirectoryScoped({ prefix: "codex-import-batch-" });

        // Pre-existing Codex instance matched by account_id (even if email changes)
        const existingHomeA = path.join(home, ".codex-existing-a");
        yield* fs.makeDirectory(existingHomeA, { recursive: true });
        yield* fs.writeFileString(
          path.join(existingHomeA, "auth.json"),
          JSON.stringify({
            auth_mode: "chatgpt",
            tokens: {
              access_token: fakeJwt({ exp: FUTURE_EXP_SEC }),
              account_id: "acct-existing-a",
            },
          }),
        );
        yield* fs.writeFileString(
          path.join(existingHomeA, "config.toml"),
          '# custom user config\nmodel = "gpt-5.4"\n',
        );

        // Pre-existing Codex instance matched by email
        const existingHomeB = path.join(home, ".codex-existing-b");
        yield* fs.makeDirectory(existingHomeB, { recursive: true });
        yield* fs.writeFileString(
          path.join(existingHomeB, "auth.json"),
          JSON.stringify({
            auth_mode: "chatgpt",
            tokens: {
              id_token: fakeJwt({ email: "bob@example.com" }),
              access_token: fakeJwt({ exp: FUTURE_EXP_SEC }),
            },
          }),
        );

        const failToken = fakeJwt({
          exp: FUTURE_EXP_SEC,
          "https://api.openai.com/profile": { email: "fail-save@example.com" },
        });
        const harness = makeSettingsHarness(
          {
            [ProviderInstanceId.make("codex_existing_a")]: {
              driver: ProviderDriverKind.make("codex"),
              displayName: "Codex Existing A",
              enabled: true,
              config: {
                enabled: true,
                setupMode: "existing",
                homePath: "~/.codex-existing-a",
              },
            },
            [ProviderInstanceId.make("codex_existing_b")]: {
              driver: ProviderDriverKind.make("codex"),
              displayName: "Codex - bob@example.com",
              enabled: true,
              config: {
                enabled: true,
                setupMode: "existing",
                homePath: "~/.codex-existing-b",
              },
            },
          },
          {
            failForEmail: "fail-save@example.com",
            leakTokenInFailure: failToken,
          },
        );

        const newTokenA = fakeJwt({ exp: FUTURE_EXP_SEC, sub: "new-a" });
        const newTokenB = fakeJwt({ exp: FUTURE_EXP_SEC, sub: "new-b" });
        const newTokenC = fakeJwt({
          exp: FUTURE_EXP_SEC,
          "https://api.openai.com/profile": { email: "carol@example.com" },
        });
        const expiredNoRefresh = fakeJwt({
          exp: PAST_EXP_SEC,
          "https://api.openai.com/profile": { email: "expired@example.com" },
        });

        yield* TestClock.setTime(NOW_MS);
        const result = yield* importCodexAccounts(
          {
            files: [
              {
                name: "batch.json",
                content: JSON.stringify([
                  {
                    credentials: {
                      access_token: newTokenA,
                      refresh_token: "rt-new-a",
                      chatgpt_account_id: "acct-existing-a",
                      email: "renamed-a@example.com",
                    },
                  },
                  {
                    auth_mode: "chatgpt",
                    tokens: {
                      access_token: newTokenB,
                      refresh_token: "rt-new-b",
                      id_token: fakeJwt({ email: "BOB@EXAMPLE.COM" }),
                    },
                  },
                  {
                    tokens: {
                      access_token: newTokenC,
                      refresh_token: "rt-carol",
                    },
                  },
                  {
                    tokens: {
                      access_token: expiredNoRefresh,
                    },
                  },
                  {
                    tokens: {
                      access_token: failToken,
                      refresh_token: "rt-fail",
                    },
                  },
                ]),
              },
              {
                name: "corrupt.json",
                content: "not-json",
              },
            ],
          },
          { serverSettings: harness.serverSettings },
        ).pipe(
          Effect.provideService(HostProcess.HomeDirectory, home),
          Effect.provideService(HostProcess.Platform, "darwin"),
        );

        expect(result.total).toBe(6);
        expect(result.created).toBe(1);
        expect(result.updated).toBe(2);
        expect(result.failed).toBe(3);

        // Updated by account_id: kept existing instanceId and custom config.toml
        expect(result.items[0]).toMatchObject({
          status: "updated",
          instanceId: "codex_existing_a",
          homePath: "~/.codex-existing-a",
        });
        const updatedAuthA = JSON.parse(
          yield* fs.readFileString(path.join(existingHomeA, "auth.json")),
        );
        expect(updatedAuthA.tokens.access_token).toBe(newTokenA);
        expect(updatedAuthA.tokens.refresh_token).toBe("rt-new-a");
        const untouchedConfigA = yield* fs.readFileString(path.join(existingHomeA, "config.toml"));
        expect(untouchedConfigA).toBe('# custom user config\nmodel = "gpt-5.4"\n');

        // Updated by case-insensitive email
        expect(result.items[1]).toMatchObject({
          status: "updated",
          instanceId: "codex_existing_b",
          homePath: "~/.codex-existing-b",
        });

        // Created new instance
        expect(result.items[2]).toMatchObject({
          status: "created",
          email: "carol@example.com",
          instanceId: "codex_carol_example",
          homePath: "~/.codex-carol-example",
        });

        // Expired without refresh token
        expect(result.items[3]).toMatchObject({
          status: "failed",
          email: "expired@example.com",
        });

        // Settings failure isolated, token redacted from error, and newly created dir rolled back
        expect(result.items[4]?.status).toBe("failed");
        expect(result.items[4]?.error).not.toContain(failToken);
        expect(result.items[4]?.error).toContain("[REDACTED]");
        expect(yield* fs.exists(path.join(home, ".codex-fail-save-example"))).toBe(false);

        // Invalid JSON file isolated
        expect(result.items[5]).toMatchObject({
          status: "failed",
          sourceName: "corrupt.json",
        });

        // Zero plaintext token leakage anywhere in output
        const serialized = JSON.stringify(result);
        for (const secret of [
          newTokenA,
          newTokenB,
          newTokenC,
          failToken,
          expiredNoRefresh,
          "rt-new-a",
          "rt-new-b",
          "rt-carol",
          "rt-fail",
        ]) {
          expect(serialized).not.toContain(secret);
        }
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "targets a specific legacy Codex instance without overwriting ~/.codex, and rejects invalid targets",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const home = yield* fs.makeTempDirectoryScoped({ prefix: "codex-import-target-" });
        const globalCodexAuthPath = path.join(home, ".codex", "auth.json");
        yield* fs.makeDirectory(path.dirname(globalCodexAuthPath), { recursive: true });
        yield* fs.writeFileString(
          globalCodexAuthPath,
          JSON.stringify({ auth_mode: "chatgpt", tokens: { access_token: "global-untouched" } }),
        );

        const legacyId = ProviderInstanceId.make("codex_chatgpt_personal");
        const claudeId = ProviderInstanceId.make("claude_work");
        const harness = makeSettingsHarness({
          [legacyId]: {
            driver: ProviderDriverKind.make("codex"),
            displayName: "ChatGPT - 个人",
            enabled: true,
            config: { enabled: true, setupMode: "managed" },
          },
          [claudeId]: {
            driver: ProviderDriverKind.make("claudeAgent"),
            displayName: "Claude Work",
            enabled: true,
            config: { enabled: true },
          },
        });

        const accessToken = fakeJwt({ exp: FUTURE_EXP_SEC });
        yield* TestClock.setTime(NOW_MS);

        const targeted = yield* importCodexAccounts(
          {
            targetInstanceId: legacyId,
            accounts: [
              {
                email: "personal@example.com",
                accountId: "acct-personal-1",
                accessToken,
                refreshToken: "rt-personal-1",
              },
            ],
          },
          { serverSettings: harness.serverSettings },
        ).pipe(
          Effect.provideService(HostProcess.HomeDirectory, home),
          Effect.provideService(HostProcess.Platform, "darwin"),
        );

        expect(targeted.created).toBe(0);
        expect(targeted.updated).toBe(1);
        expect(targeted.failed).toBe(0);
        expect(targeted.items[0]).toMatchObject({
          status: "updated",
          instanceId: "codex_chatgpt_personal",
          displayName: "ChatGPT - 个人",
          homePath: "~/.codex-personal-example",
        });

        // Global ~/.codex/auth.json must stay untouched.
        expect(JSON.parse(yield* fs.readFileString(globalCodexAuthPath))).toEqual({
          auth_mode: "chatgpt",
          tokens: { access_token: "global-untouched" },
        });
        expect(yield* fs.exists(path.join(home, ".codex-personal-example", "auth.json"))).toBe(
          true,
        );
        expect(harness.instances[legacyId]?.config).toMatchObject({
          enabled: true,
          setupMode: "existing",
          homePath: "~/.codex-personal-example",
        });

        // Rejects non-Codex and unknown target instances.
        const wrongDriver = yield* importCodexAccounts(
          {
            targetInstanceId: claudeId,
            accounts: [{ email: "personal@example.com", accessToken }],
          },
          { serverSettings: harness.serverSettings },
        ).pipe(
          Effect.provideService(HostProcess.HomeDirectory, home),
          Effect.provideService(HostProcess.Platform, "darwin"),
        );
        expect(wrongDriver.failed).toBe(1);
        expect(wrongDriver.items[0]?.error).toContain("not a Codex account");

        const missingTarget = yield* importCodexAccounts(
          {
            targetInstanceId: ProviderInstanceId.make("codex_missing"),
            accounts: [{ email: "personal@example.com", accessToken }],
          },
          { serverSettings: harness.serverSettings },
        ).pipe(
          Effect.provideService(HostProcess.HomeDirectory, home),
          Effect.provideService(HostProcess.Platform, "darwin"),
        );
        expect(missingTarget.failed).toBe(1);
        expect(missingTarget.items[0]?.error).toContain("not found");
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "deletes Botvis-imported Codex home directory automatically when the provider instance is removed",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const home = yield* fs.makeTempDirectoryScoped({ prefix: "codex-remove-cleanup-" });
        const settingsService = yield* ServerSettingsModule.ServerSettingsService;

        yield* TestClock.setTime(NOW_MS);
        const imported = yield* importCodexAccounts(
          {
            files: [
              {
                name: "removable.json",
                content: JSON.stringify({
                  accounts: [
                    {
                      platform: "openai",
                      credentials: {
                        email: "removable@example.com",
                        chatgpt_account_id: "acct-removable",
                        access_token: fakeJwt({ exp: FUTURE_EXP_SEC }),
                        refresh_token: "rt-removable",
                      },
                    },
                  ],
                }),
              },
            ],
          },
          { serverSettings: settingsService },
        ).pipe(
          Effect.provideService(HostProcess.HomeDirectory, home),
          Effect.provideService(HostProcess.Platform, "darwin"),
        );

        const createdId = imported.items[0]!.instanceId!;
        const createdHomeDir = path.join(home, ".codex-removable-example");
        expect(yield* fs.exists(createdHomeDir)).toBe(true);

        // Removing the imported Codex instance deletes its Botvis-created directory.
        yield* settingsService
          .updateProviderInstance({ operation: "remove", instanceId: createdId })
          .pipe(Effect.provideService(HostProcess.HomeDirectory, home));

        expect(yield* fs.exists(createdHomeDir)).toBe(false);
      }).pipe(
        Effect.provide(
          ServerSettingsModule.layer.pipe(
            Layer.provide(ServerSecretStore.layer),
            Layer.provide(ManagedPolicy.layerTest()),
            Layer.provideMerge(Layer.fresh(SqlitePersistence.layerMemory)),
            Layer.provideMerge(
              Layer.fresh(
                ServerConfig.layerTest(process.cwd(), {
                  prefix: "codex-import-remove-settings-",
                }),
              ),
            ),
            Layer.provideMerge(NodeCrypto.layer),
            Layer.provideMerge(NodeServices.layer),
          ),
        ),
      ),
  );

  it.effect(
    "preserves ~/.codex, unmarked user directories, and directories still shared with another Codex instance",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const home = yield* fs.makeTempDirectoryScoped({ prefix: "codex-remove-guards-" });

        // 1. Default ~/.codex must never be deleted even if a marker exists.
        const defaultCodexDir = path.join(home, ".codex");
        yield* fs.makeDirectory(defaultCodexDir, { recursive: true });
        yield* fs.writeFileString(
          path.join(defaultCodexDir, CODEX_IMPORT_MARKER_FILE),
          JSON.stringify({ managedBy: "botvis-codex-import" }),
        );
        const defaultResult = yield* cleanupRemovedCodexAccountHome({
          removedInstanceId: ProviderInstanceId.make("codex_custom"),
          removedInstance: {
            driver: ProviderDriverKind.make("codex"),
            enabled: true,
            config: { setupMode: "existing", homePath: "~/.codex" },
          },
          remainingInstances: {},
        }).pipe(Effect.provideService(HostProcess.HomeDirectory, home));
        expect(defaultResult.removed).toBe(false);
        expect(yield* fs.exists(defaultCodexDir)).toBe(true);

        // 2. Pre-existing user directory without Botvis import marker is preserved.
        const manualDir = path.join(home, ".codex-manual");
        yield* fs.makeDirectory(manualDir, { recursive: true });
        yield* fs.writeFileString(path.join(manualDir, "auth.json"), "{}");
        const manualResult = yield* cleanupRemovedCodexAccountHome({
          removedInstanceId: ProviderInstanceId.make("codex_manual"),
          removedInstance: {
            driver: ProviderDriverKind.make("codex"),
            enabled: true,
            config: { setupMode: "existing", homePath: "~/.codex-manual" },
          },
          remainingInstances: {},
        }).pipe(Effect.provideService(HostProcess.HomeDirectory, home));
        expect(manualResult.removed).toBe(false);
        expect(yield* fs.exists(manualDir)).toBe(true);

        // 3. Marked directory still referenced by another remaining Codex instance is preserved.
        const sharedDir = path.join(home, ".codex-shared");
        yield* fs.makeDirectory(sharedDir, { recursive: true });
        yield* fs.writeFileString(
          path.join(sharedDir, CODEX_IMPORT_MARKER_FILE),
          JSON.stringify({ managedBy: "botvis-codex-import" }),
        );
        const sharedResult = yield* cleanupRemovedCodexAccountHome({
          removedInstanceId: ProviderInstanceId.make("codex_shared_1"),
          removedInstance: {
            driver: ProviderDriverKind.make("codex"),
            enabled: true,
            config: { setupMode: "existing", homePath: "~/.codex-shared" },
          },
          remainingInstances: {
            [ProviderInstanceId.make("codex_shared_2")]: {
              driver: ProviderDriverKind.make("codex"),
              enabled: true,
              config: { setupMode: "existing", homePath: "~/.codex-shared" },
            },
          },
        }).pipe(Effect.provideService(HostProcess.HomeDirectory, home));
        expect(sharedResult.removed).toBe(false);
        expect(yield* fs.exists(sharedDir)).toBe(true);

        // 4. Explicit deleteLocalConfigDir: false preserves even a Botvis-marked directory.
        const preserveMarkedResult = yield* cleanupRemovedCodexAccountHome({
          removedInstanceId: ProviderInstanceId.make("codex_shared_1"),
          removedInstance: {
            driver: ProviderDriverKind.make("codex"),
            enabled: true,
            config: { setupMode: "existing", homePath: "~/.codex-shared" },
          },
          remainingInstances: {},
          deleteLocalConfigDir: false,
        }).pipe(Effect.provideService(HostProcess.HomeDirectory, home));
        expect(preserveMarkedResult.removed).toBe(false);
        expect(yield* fs.exists(sharedDir)).toBe(true);

        // 5. Explicit deleteLocalConfigDir: true removes unmarked isolated dirs (Codex & other drivers),
        // while still protecting default homes and directories shared with another remaining instance.
        const explicitDefaultResult = yield* cleanupRemovedCodexAccountHome({
          removedInstanceId: ProviderInstanceId.make("codex_custom"),
          removedInstance: {
            driver: ProviderDriverKind.make("codex"),
            enabled: true,
            config: { setupMode: "existing", homePath: "~/.codex" },
          },
          remainingInstances: {},
          deleteLocalConfigDir: true,
        }).pipe(Effect.provideService(HostProcess.HomeDirectory, home));
        expect(explicitDefaultResult.removed).toBe(false);
        expect(yield* fs.exists(defaultCodexDir)).toBe(true);

        const explicitManualResult = yield* cleanupRemovedCodexAccountHome({
          removedInstanceId: ProviderInstanceId.make("codex_manual"),
          removedInstance: {
            driver: ProviderDriverKind.make("codex"),
            enabled: true,
            config: { setupMode: "existing", homePath: "~/.codex-manual" },
          },
          remainingInstances: {},
          deleteLocalConfigDir: true,
        }).pipe(Effect.provideService(HostProcess.HomeDirectory, home));
        expect(explicitManualResult).toEqual({ removed: true, homePath: "~/.codex-manual" });
        expect(yield* fs.exists(manualDir)).toBe(false);

        const geminiWorkDir = path.join(home, ".gemini-work");
        yield* fs.makeDirectory(geminiWorkDir, { recursive: true });
        const explicitGeminiResult = yield* cleanupRemovedCodexAccountHome({
          removedInstanceId: ProviderInstanceId.make("antigravity_work"),
          removedInstance: {
            driver: ProviderDriverKind.make("antigravity"),
            enabled: true,
            config: { enabled: true, homePath: "~/.gemini-work" },
          },
          remainingInstances: {},
          deleteLocalConfigDir: true,
        }).pipe(Effect.provideService(HostProcess.HomeDirectory, home));
        expect(explicitGeminiResult).toEqual({ removed: true, homePath: "~/.gemini-work" });
        expect(yield* fs.exists(geminiWorkDir)).toBe(false);
      }).pipe(Effect.provide(NodeServices.layer)),
  );
});
