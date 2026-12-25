import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  AntigravitySettings,
  ProviderDriverKind,
  ProviderInstanceId,
  type ProviderInstanceConfigMap,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { symlinksSupported } from "@t3tools/shared/testing/symlinks";
import { describe, expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import { AntigravityCliKeyring } from "./antigravityUsageLimits.ts";
import { discoverLocalProviderAccounts, maskSecret } from "./LocalProviderAccountDiscovery.ts";

function fakeJwt(payload: Record<string, unknown>): string {
  const header = Buffer.from(JSON.stringify({ alg: "none", typ: "JWT" })).toString("base64url");
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return `${header}.${body}.sig`;
}

const makeJson = (filePath: string, value: unknown) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    yield* fs.makeDirectory(path.dirname(filePath), { recursive: true });
    yield* fs.writeFileString(filePath, JSON.stringify(value));
  });

describe("LocalProviderAccountDiscovery", () => {
  it.effect(
    "discovers signed-in Codex, Antigravity, Claude, and Grok directories while skipping empty ones",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const home = yield* fs.makeTempDirectoryScoped({ prefix: "local-provider-discovery-" });

        // Codex: default chatgpt, second chatgpt, api key, and empty dir
        yield* makeJson(path.join(home, ".codex", "auth.json"), {
          auth_mode: "chatgpt",
          tokens: {
            id_token: fakeJwt({
              email: "primary@example.com",
              "https://api.openai.com/auth": { chatgpt_plan_type: "pro" },
            }),
          },
        });
        yield* makeJson(path.join(home, ".codex3", "auth.json"), {
          auth_mode: "chatgpt",
          tokens: {
            id_token: fakeJwt({
              email: "work@example.com",
              "https://api.openai.com/auth": { chatgpt_plan_type: "team" },
            }),
          },
        });
        yield* makeJson(path.join(home, ".codex-api", "auth.json"), {
          OPENAI_API_KEY: "sk-proj-1234567890abcdef9876",
        });
        yield* fs.writeFileString(
          path.join(home, ".codex-api", "config.toml"),
          'model_provider = "gettoken"\n\n[model_providers.gettoken]\nbase_url = "https://api.gettoken.dev"\n',
        );
        yield* fs.makeDirectory(path.join(home, ".codex-empty"), { recursive: true });

        // Antigravity: default ~/.gemini (cli auth state), ~/.gemini2 (file oauth token),
        // ~/.gemini-ent (acp_token.json + enterprise settings), and ~/.antigravity (no auth)
        yield* makeJson(
          path.join(home, ".gemini", "antigravity-cli", "cache", "acp-auth-state.json"),
          { methodId: "oauth-personal" },
        );
        yield* makeJson(path.join(home, ".gemini2", "antigravity-acp", "antigravity-oauth-token"), {
          token: { access_token: "ya29.test" },
        });
        yield* makeJson(path.join(home, ".gemini-ent", "antigravity-acp", "acp_token.json"), {
          client_id: "cid",
          client_secret: "csec",
          refresh_token: "rtok",
          project_id: "gcp-proj-1",
        });
        yield* makeJson(path.join(home, ".gemini-ent", "antigravity-acp", "settings.json"), {
          auth: { type: "oauth-business" },
          gcp: { project: "gcp-proj-1", location: "us-central1" },
        });
        yield* fs.makeDirectory(path.join(home, ".antigravity", "extensions"), { recursive: true });

        // Claude: default ~/.claude (via ~/.claude.json + settings.json), ~/.claude-work (via dir/.claude.json),
        // ~/.claude-proxy (settings.json API key only), empty ignored
        yield* makeJson(path.join(home, ".claude.json"), {
          oauthAccount: { emailAddress: "claude-main@example.com", seatTier: "max" },
        });
        yield* makeJson(path.join(home, ".claude", "settings.json"), {
          env: {
            ANTHROPIC_BASE_URL: "https://api.clawto.link",
            ANTHROPIC_AUTH_TOKEN: "cr_abcdef1234567890wxyz",
          },
        });
        yield* makeJson(path.join(home, ".claude-work", ".claude.json"), {
          oauthAccount: { emailAddress: "claude-work@example.com" },
        });
        yield* makeJson(path.join(home, ".claude-proxy", "settings.json"), {
          env: {
            ANTHROPIC_BASE_URL: "https://proxy.example.com/v1",
            ANTHROPIC_API_KEY: "sk-ant-proxy-000011112222abcd",
          },
        });
        yield* fs.makeDirectory(path.join(home, ".claude-code"), { recursive: true });

        // Grok: ~/.grok and ~/.grok-alt with auth.json, ~/.grokbot without auth.json ignored
        yield* makeJson(path.join(home, ".grok", "auth.json"), { token: "grok-tok" });
        yield* makeJson(path.join(home, ".grok-alt", "auth.json"), { api_key: "xai-key" });
        yield* makeJson(path.join(home, ".grokbot", "local-exec-daemon-credential.json"), {
          secret: "ignored",
        });

        const existing: ProviderInstanceConfigMap = {
          [ProviderInstanceId.make("antigravity_existing")]: {
            driver: ProviderDriverKind.make("antigravity"),
            enabled: true,
            config: { enabled: true, authMethod: "oauth-personal", homePath: "~/.gemini2" },
          },
          [ProviderInstanceId.make("grok_alt_saved")]: {
            driver: ProviderDriverKind.make("grok"),
            enabled: true,
            environment: [{ name: "GROK_HOME", value: "~/.grok-alt", sensitive: false }],
          },
        };

        const result = yield* discoverLocalProviderAccounts({}, existing).pipe(
          Effect.provideService(HostProcess.HomeDirectory, home),
          Effect.provideService(AntigravityCliKeyring, () => Effect.undefined),
        );

        const byDisplayPath = new Map(result.accounts.map((a) => [a.displayPath, a]));

        // Empty / non-auth dirs excluded
        expect(byDisplayPath.has("~/.codex-empty")).toBe(false);
        expect(byDisplayPath.has("~/.antigravity")).toBe(false);
        expect(byDisplayPath.has("~/.claude-code")).toBe(false);
        expect(byDisplayPath.has("~/.grokbot")).toBe(false);

        // Codex checks
        const codexDefault = byDisplayPath.get("~/.codex");
        expect(codexDefault?.alreadyConfigured).toBe(true);
        expect(codexDefault?.existingInstanceId).toBe("codex");
        expect(codexDefault?.accountEmail).toBe("primary@example.com");
        expect(codexDefault?.plan).toBe("pro");

        const codex3 = byDisplayPath.get("~/.codex3");
        expect(codex3?.alreadyConfigured).toBe(false);
        expect(codex3?.accountEmail).toBe("work@example.com");
        expect(codex3?.plan).toBe("team");
        expect(codex3?.authKind).toBe("chatgpt");
        expect(codex3?.instanceConfig).toEqual({
          driver: "codex",
          displayName: "Codex - work@example.com",
          enabled: true,
          config: { enabled: true, setupMode: "existing", homePath: "~/.codex3" },
        });

        const codexApi = byDisplayPath.get("~/.codex-api");
        expect(codexApi?.alreadyConfigured).toBe(false);
        expect(codexApi?.authKind).toBe("apiKey");
        expect(codexApi?.apiBaseUrl).toBe("https://api.gettoken.dev");
        expect(codexApi?.maskedCredential).toBe("sk-pro••••9876");

        // Antigravity checks
        const geminiDefault = byDisplayPath.get("~/.gemini");
        expect(geminiDefault?.driver).toBe("antigravity");
        expect(geminiDefault?.alreadyConfigured).toBe(false);
        expect(geminiDefault?.authKind).toBe("oauth-personal");
        expect(geminiDefault?.instanceConfig.config).toEqual({
          enabled: true,
          authMethod: "oauth-personal",
          homePath: "~/.gemini",
        });

        const gemini2 = byDisplayPath.get("~/.gemini2");
        expect(gemini2?.alreadyConfigured).toBe(true);
        expect(gemini2?.existingInstanceId).toBe("antigravity_existing");

        const geminiEnt = byDisplayPath.get("~/.gemini-ent");
        expect(geminiEnt?.alreadyConfigured).toBe(false);
        expect(geminiEnt?.authKind).toBe("oauth-business");
        expect(geminiEnt?.instanceConfig.config).toEqual({
          enabled: true,
          authMethod: "oauth-business",
          homePath: "~/.gemini-ent",
          gcpProject: "gcp-proj-1",
          gcpLocation: "us-central1",
        });

        // Claude checks
        const claudeDefault = byDisplayPath.get("~/.claude");
        expect(claudeDefault?.alreadyConfigured).toBe(true);
        expect(claudeDefault?.existingInstanceId).toBe("claudeAgent");
        expect(claudeDefault?.accountEmail).toBe("claude-main@example.com");
        expect(claudeDefault?.apiBaseUrl).toBe("https://api.clawto.link");
        expect(claudeDefault?.maskedCredential).toBe("cr_abc••••wxyz");

        const claudeWork = byDisplayPath.get("~/.claude-work");
        expect(claudeWork?.alreadyConfigured).toBe(false);
        expect(claudeWork?.accountEmail).toBe("claude-work@example.com");

        const claudeProxy = byDisplayPath.get("~/.claude-proxy");
        expect(claudeProxy?.alreadyConfigured).toBe(false);
        expect(claudeProxy?.authKind).toBe("apiKey");
        expect(claudeProxy?.apiBaseUrl).toBe("https://proxy.example.com/v1");
        expect(claudeProxy?.maskedCredential).toBe("sk-ant••••abcd");

        // Grok checks
        const grokDefault = byDisplayPath.get("~/.grok");
        expect(grokDefault?.alreadyConfigured).toBe(false);
        expect(grokDefault?.instanceConfig.environment).toBeUndefined();

        const grokAlt = byDisplayPath.get("~/.grok-alt");
        expect(grokAlt?.alreadyConfigured).toBe(true);
        expect(grokAlt?.existingInstanceId).toBe("grok_alt_saved");

        // Driver filter
        const onlyAntigravity = yield* discoverLocalProviderAccounts(
          { driver: ProviderDriverKind.make("antigravity") },
          existing,
        ).pipe(Effect.provideService(HostProcess.HomeDirectory, home));
        expect(onlyAntigravity.accounts.every((a) => a.driver === "antigravity")).toBe(true);
        expect(onlyAntigravity.accounts.length).toBe(3);
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("discovers accounts from Mirasim, Paseo, and sibling T3 platforms", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const home = yield* fs.makeTempDirectoryScoped({ prefix: "external-platform-discovery-" });

      // Mirasim: Antigravity + Codex
      yield* makeJson(path.join(home, ".mirasim", "setting.json"), {
        agent_accounts: [
          {
            id: "antigravity-m1",
            agent: "antigravity",
            kind: "home",
            email: "agy-one@gmail.com",
          },
          {
            id: "codex-m1",
            agent: "codex",
            kind: "home",
            email: "codex-mirasim@example.com",
          },
        ],
      });
      yield* makeJson(
        path.join(
          home,
          ".mirasim",
          "agent-accounts",
          "antigravity",
          "antigravity-m1",
          ".gemini",
          "antigravity-cli",
          "antigravity-oauth-token",
        ),
        {
          auth_method: "oauth-personal",
          id_token_email: "agy-one@gmail.com",
          token: {
            access_token: "ya29.mirasim-access-token-1234",
            refresh_token: "1//mirasim-refresh-token-9999",
          },
        },
      );
      if (symlinksSupported) {
        const shared = path.join(home, "shared-acp");
        yield* makeJson(path.join(shared, "antigravity-oauth-token"), {
          email: "other@example.com",
          token: { refresh_token: "shared" },
        });
        yield* fs.symlink(
          shared,
          path.join(
            home,
            ".mirasim",
            "agent-accounts",
            "antigravity",
            "antigravity-m1",
            ".gemini",
            "antigravity-acp",
          ),
        );
      }
      yield* makeJson(
        path.join(home, ".mirasim", "agent-accounts", "codex", "codex-m1", "auth.json"),
        {
          auth_mode: "chatgpt",
          tokens: {
            id_token: fakeJwt({
              email: "codex-mirasim@example.com",
              "https://api.openai.com/auth": { chatgpt_plan_type: "pro" },
            }),
            account_id: "acct_1234567890abcd",
          },
        },
      );

      // Paseo: Antigravity
      yield* makeJson(
        path.join(home, ".paseo", "plugin-data", "antigravity-accounts", "accounts.json"),
        {
          accounts: [{ id: "paseo1", label: "Work AGY", email: "agy-paseo@gmail.com" }],
        },
      );
      yield* makeJson(
        path.join(
          home,
          ".paseo",
          "plugin-data",
          "antigravity-accounts",
          "profiles",
          "paseo1",
          ".gemini",
          "antigravity-cli",
          "antigravity-oauth-token",
        ),
        {
          auth_method: "oauth-personal",
          id_token_email: "agy-paseo@gmail.com",
          token: { access_token: "ya29.paseo-access-token-5678" },
        },
      );

      // T3 Code: Antigravity hashed profile
      yield* makeJson(path.join(home, ".t3", "userdata", "settings.json"), {
        providerInstances: {
          antigravity_work: { driver: "antigravity", displayName: "T3 Work AGY" },
        },
      });
      yield* makeJson(
        path.join(
          home,
          ".t3",
          "userdata",
          "providers",
          "antigravity",
          "deadbeef1234",
          "antigravity-acp",
          "acp_token.json",
        ),
        {
          client_id: "cid",
          client_secret: "csec",
          refresh_token: "1//t3-refresh-token-abcd",
        },
      );

      const result = yield* discoverLocalProviderAccounts(
        {},
        undefined,
        path.join(home, ".botvis", "userdata"),
      ).pipe(Effect.provideService(HostProcess.HomeDirectory, home));

      const mirasimAgy = result.accounts.find(
        (a) => a.source === "Mirasim" && a.driver === "antigravity",
      );
      expect(mirasimAgy?.accountEmail).toBe("agy-one@gmail.com");
      expect(mirasimAgy?.maskedCredential).toBe("1//mir••••9999");
      expect(mirasimAgy?.displayPath).toBe(
        "~/.mirasim/agent-accounts/antigravity/antigravity-m1/.gemini",
      );

      const mirasimCodex = result.accounts.find(
        (a) => a.source === "Mirasim" && a.driver === "codex",
      );
      expect(mirasimCodex?.accountEmail).toBe("codex-mirasim@example.com");
      expect(mirasimCodex?.plan).toBe("pro");
      expect(mirasimCodex?.maskedCredential).toBe("acct_1••••abcd");

      const paseoAgy = result.accounts.find(
        (a) => a.source === "Paseo" && a.driver === "antigravity",
      );
      expect(paseoAgy?.suggestedLabel).toBe("Work AGY");
      expect(paseoAgy?.accountEmail).toBe("agy-paseo@gmail.com");

      const t3Agy = result.accounts.find(
        (a) => a.source === "T3 Code" && a.driver === "antigravity",
      );
      expect(t3Agy?.maskedCredential).toBe("1//t3-••••abcd");
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("merges duplicate accounts with the same email and keeps the newest credential", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const home = yield* fs.makeTempDirectoryScoped({ prefix: "dedupe-newest-discovery-" });

      const olderTokenPath = path.join(
        home,
        ".t3",
        "userdata",
        "providers",
        "antigravity",
        "olderhash",
        "antigravity-acp",
        "antigravity-oauth-token",
      );
      yield* makeJson(olderTokenPath, {
        auth_method: "oauth-personal",
        id_token_email: "shared@gmail.com",
        token: { refresh_token: "1//older-token-1111" },
      });
      const olderTime = DateTime.toDateUtc(DateTime.makeUnsafe("2026-01-01T00:00:00Z"));
      yield* fs.utimes(olderTokenPath, olderTime, olderTime);

      const newerTokenPath = path.join(
        home,
        ".mirasim",
        "agent-accounts",
        "antigravity",
        "antigravity-new",
        ".gemini",
        "antigravity-cli",
        "antigravity-oauth-token",
      );
      yield* makeJson(newerTokenPath, {
        auth_method: "oauth-personal",
        id_token_email: "SHARED@gmail.com",
        token: { refresh_token: "1//newer-token-9999" },
      });
      const newerTime = DateTime.toDateUtc(DateTime.makeUnsafe("2026-06-01T00:00:00Z"));
      yield* fs.utimes(newerTokenPath, newerTime, newerTime);

      const result = yield* discoverLocalProviderAccounts(
        { driver: ProviderDriverKind.make("antigravity") },
        undefined,
        path.join(home, ".botvis", "userdata"),
      ).pipe(Effect.provideService(HostProcess.HomeDirectory, home));

      expect(result.accounts.length).toBe(1);
      expect(result.accounts[0]?.source).toBe("Mirasim");
      expect(result.accounts[0]?.maskedCredential).toBe("1//new••••9999");
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "detects Codex homes configured with keyring/auto credential storage without auth.json and skips file-only empty homes",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const home = yield* fs.makeTempDirectoryScoped({ prefix: "botvis-codex-keyring-" });

        yield* fs.makeDirectory(path.join(home, ".codex"), { recursive: true });
        yield* fs.writeFileString(
          path.join(home, ".codex", "config.toml"),
          'cli_auth_credentials_store = "keyring"\n',
        );

        yield* fs.makeDirectory(path.join(home, ".codex-auto"), { recursive: true });
        yield* fs.writeFileString(
          path.join(home, ".codex-auto", "config.toml"),
          'cli_auth_credentials_store = "auto"\n',
        );

        yield* fs.makeDirectory(path.join(home, ".codex-empty-file"), { recursive: true });
        yield* fs.writeFileString(
          path.join(home, ".codex-empty-file", "config.toml"),
          'cli_auth_credentials_store = "file"\n',
        );

        const result = yield* discoverLocalProviderAccounts(
          { driver: ProviderDriverKind.make("codex") },
          undefined,
          path.join(home, ".botvis", "userdata"),
        ).pipe(Effect.provideService(HostProcess.HomeDirectory, home));

        expect(result.accounts.map((a) => a.displayPath)).toEqual(["~/.codex", "~/.codex-auto"]);
        expect(result.accounts[0]).toMatchObject({
          driver: "codex",
          authKind: "keyring",
          suggestedLabel: "Codex (Keychain)",
          isDefaultHome: true,
        });
        expect(result.accounts[1]).toMatchObject({
          driver: "codex",
          authKind: "keyring",
          suggestedLabel: "Codex (.codex-auto)",
          isDefaultHome: false,
        });
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "discovers GetTokenSwitch Codex and Claude configs and migrates them into isolated custom endpoint configs",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const home = yield* fs.makeTempDirectoryScoped({ prefix: "botvis-gettokenswitch-" });

        const codexHome = path.join(home, ".gettokenswitch", "instances", "codex-test", "home");
        yield* makeJson(path.join(home, ".gettokenswitch", "codex-instance.json"), {
          codexHome,
          helperPort: 57331,
        });
        yield* makeJson(path.join(codexHome, "auth.json"), {
          OPENAI_API_KEY: "sk-gts-codex-1234567890abcd",
        });
        yield* fs.writeFileString(
          path.join(codexHome, "config.toml"),
          [
            'model_provider = "get-token"',
            "",
            "[model_providers.get-token]",
            'base_url = "http://127.0.0.1:57331/v1"',
            "supports_websockets = true",
          ].join("\n"),
        );

        yield* makeJson(path.join(home, ".gettokenswitch", "claude", "runtime-connection.json"), {
          version: 1,
          native: {
            inferenceGatewayBaseUrl: "http://127.0.0.1:57331",
            inferenceGatewayApiKey: "gettoken-claude-99887766",
            inferenceGatewayAuthScheme: "bearer",
            deploymentDisplayName: "GetTokenSwitch",
          },
        });

        const initial = yield* discoverLocalProviderAccounts({}, undefined).pipe(
          Effect.provideService(HostProcess.HomeDirectory, home),
          Effect.provideService(AntigravityCliKeyring, () => Effect.undefined),
        );

        const gtsCodex = initial.accounts.find(
          (account) => account.driver === "codex" && account.source === "GetTokenSwitch",
        );
        const gtsClaude = initial.accounts.find(
          (account) => account.driver === "claudeAgent" && account.source === "GetTokenSwitch",
        );

        expect(gtsCodex).toMatchObject({
          driver: "codex",
          source: "GetTokenSwitch",
          apiBaseUrl: "http://127.0.0.1:57331/v1",
          authKind: "apiKey",
          alreadyConfigured: false,
          instanceConfig: {
            driver: "codex",
            enabled: true,
            config: {
              enabled: true,
              setupMode: "existing",
              apiBaseUrl: "http://127.0.0.1:57331/v1",
            },
            environment: [
              {
                name: "OPENAI_API_KEY",
                value: "sk-gts-codex-1234567890abcd",
                sensitive: true,
              },
            ],
          },
        });
        expect(
          (gtsCodex?.instanceConfig.config as Record<string, unknown>)?.homePath,
        ).toBeUndefined();

        expect(gtsClaude).toMatchObject({
          driver: "claudeAgent",
          source: "GetTokenSwitch",
          apiBaseUrl: "http://127.0.0.1:57331",
          authKind: "apiKey",
          alreadyConfigured: false,
          instanceConfig: {
            driver: "claudeAgent",
            enabled: true,
            config: {
              enabled: true,
              apiBaseUrl: "http://127.0.0.1:57331",
            },
            environment: [
              {
                name: "ANTHROPIC_AUTH_TOKEN",
                value: "gettoken-claude-99887766",
                sensitive: true,
              },
            ],
          },
        });
        expect(
          (gtsClaude?.instanceConfig.config as Record<string, unknown>)?.homePath,
        ).toBeUndefined();

        // Once migrated into Botvis instances with isolated homePaths, discovery marks them Added.
        const migratedExisting: ProviderInstanceConfigMap = {
          [ProviderInstanceId.make("codex_gts")]: {
            ...gtsCodex!.instanceConfig,
            config: {
              ...(gtsCodex!.instanceConfig.config as Record<string, unknown>),
              homePath: "~/.codex-gts",
            },
          },
          [ProviderInstanceId.make("claude_gts")]: {
            ...gtsClaude!.instanceConfig,
            config: {
              ...(gtsClaude!.instanceConfig.config as Record<string, unknown>),
              homePath: "~/.claude-gts",
            },
          },
        };
        const afterImport = yield* discoverLocalProviderAccounts({}, migratedExisting).pipe(
          Effect.provideService(HostProcess.HomeDirectory, home),
          Effect.provideService(AntigravityCliKeyring, () => Effect.undefined),
        );
        expect(
          afterImport.accounts.find(
            (account) => account.driver === "codex" && account.source === "GetTokenSwitch",
          )?.alreadyConfigured,
        ).toBe(true);
        expect(
          afterImport.accounts.find(
            (account) => account.driver === "claudeAgent" && account.source === "GetTokenSwitch",
          )?.alreadyConfigured,
        ).toBe(true);

        // Also place a native ChatGPT ~/.codex, a GetToken-pointing ~/.codex-gt, and a non-GetToken ~/.claude-proxy.
        yield* makeJson(path.join(home, ".codex", "auth.json"), {
          auth_mode: "chatgpt",
          tokens: {
            id_token: fakeJwt({ email: "native@example.com" }),
          },
        });
        yield* makeJson(path.join(home, ".codex-gt", "auth.json"), {
          OPENAI_API_KEY: "sk-gt-local-1234567890",
        });
        yield* fs.writeFileString(
          path.join(home, ".codex-gt", "config.toml"),
          'openai_base_url = "https://api.clawto.link/v1"\n',
        );
        yield* makeJson(path.join(home, ".claude", "settings.json"), {
          env: {
            ANTHROPIC_BASE_URL: "http://127.0.0.1:57331",
            ANTHROPIC_AUTH_TOKEN: "gettoken-claude-default-home",
          },
        });
        yield* makeJson(path.join(home, ".claude-proxy", "settings.json"), {
          env: {
            ANTHROPIC_BASE_URL: "https://proxy.example.com/v1",
            ANTHROPIC_API_KEY: "sk-ant-proxy-00001111",
          },
        });

        // Once the user signs in to GetToken platform directly for Codex, GetTokenSwitch Codex and
        // local GetToken Codex entries are suppressed while GetTokenSwitch Claude and native/custom accounts remain.
        const codexOnlyGetToken: ProviderInstanceConfigMap = {
          [ProviderInstanceId.make("codex_gettoken")]: {
            driver: ProviderDriverKind.make("codex"),
            displayName: "GetToken",
            enabled: true,
            config: {
              setupMode: "existing",
              apiBaseUrl: "https://api.clawto.link",
              relayProvider: "gettoken",
            },
          },
        };
        const afterCodexLogin = yield* discoverLocalProviderAccounts({}, codexOnlyGetToken).pipe(
          Effect.provideService(HostProcess.HomeDirectory, home),
          Effect.provideService(AntigravityCliKeyring, () => Effect.undefined),
        );
        expect(
          afterCodexLogin.accounts.some(
            (account) => account.driver === "codex" && account.source === "GetTokenSwitch",
          ),
        ).toBe(false);
        expect(
          afterCodexLogin.accounts.some((account) => account.displayPath === "~/.codex-gt"),
        ).toBe(false);
        expect(afterCodexLogin.accounts.some((account) => account.displayPath === "~/.codex")).toBe(
          true,
        );
        expect(
          afterCodexLogin.accounts.some(
            (account) => account.driver === "claudeAgent" && account.source === "GetTokenSwitch",
          ),
        ).toBe(true);

        // Once both Codex and Claude are signed in via GetToken platform, all GetTokenSwitch and
        // local GetToken/helper duplicates are suppressed; tombstoned default ~/.codex with native auth stays discoverable.
        const bothGetToken: ProviderInstanceConfigMap = {
          ...codexOnlyGetToken,
          [ProviderInstanceId.make("codex")]: {
            driver: ProviderDriverKind.make("codex"),
            enabled: false,
            removed: true,
          },
          [ProviderInstanceId.make("claudeAgent_gettoken")]: {
            driver: ProviderDriverKind.make("claudeAgent"),
            displayName: "GetToken",
            enabled: true,
            config: {
              apiBaseUrl: "https://api.clawto.link",
              relayProvider: "gettoken",
            },
          },
        };
        const afterBothLogin = yield* discoverLocalProviderAccounts({}, bothGetToken).pipe(
          Effect.provideService(HostProcess.HomeDirectory, home),
          Effect.provideService(AntigravityCliKeyring, () => Effect.undefined),
        );
        expect(afterBothLogin.accounts.some((account) => account.source === "GetTokenSwitch")).toBe(
          false,
        );
        expect(afterBothLogin.accounts.some((account) => account.displayPath === "~/.claude")).toBe(
          false,
        );
        expect(
          afterBothLogin.accounts.some((account) => account.displayPath === "~/.claude-proxy"),
        ).toBe(true);
        const rediscoveredNativeCodex = afterBothLogin.accounts.find(
          (account) => account.displayPath === "~/.codex",
        );
        expect(rediscoveredNativeCodex?.alreadyConfigured).toBe(false);
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it("decodes AntigravitySettings homePath with default empty string", () => {
    const decode = Schema.decodeSync(AntigravitySettings);
    expect(decode({}).homePath).toBe("");
    expect(decode({ homePath: " ~/.gemini2 " }).homePath).toBe("~/.gemini2");
  });

  it("masks credentials without exposing raw secrets", () => {
    expect(maskSecret("")).toBeUndefined();
    expect(maskSecret("abcd")).toBe("••••");
    expect(maskSecret("12345678")).toBe("12••••");
    expect(maskSecret("sk-123456789")).toBe("sk-••••789");
    expect(maskSecret("sk-proj-1234567890abcdef9876")).toBe("sk-pro••••9876");
  });
});
