// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { probeLocalCapabilitySlots } from "./botPackEngine.ts";
import { buildSanitizedBotPack } from "./botPackSanitizer.ts";
import { shouldExposeToolForBot } from "./botToolPruning.ts";
import {
  buildCodexAudiogenExecArgs,
  buildCodexAudiogenPrompt,
  classifyAudiogenResourceLink,
  downloadVerifiedAudioBuffer,
  extractAudiogenResourceLinks,
  formatCodexTomlConfigKey,
  inspectCodexConfigToml,
  isQuotaOrRateLimitError,
  parseCodexExecJsonEvents,
  parseRateLimitCooldownUntil,
  scrubSignedOaiUrls,
  validateSignedOaiDownloadUrl,
} from "./codexAudioGen.ts";
import { buildMcpConnectorsInventory } from "./mcpConnectors.ts";
import { BotvisControlPlane } from "./runtime.ts";
import { buildConnectorBindingRoutingGuidance } from "./turnContext.ts";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function createFakeCodexHome(
  baseDir: string,
  name: string,
  options?: {
    readonly configToml?: string;
    readonly withAudiogenPlugin?: boolean;
    readonly pluginVersion?: string;
  },
): string {
  const dir = NodePath.join(baseDir, name);
  NodeFS.mkdirSync(dir, { recursive: true });
  if (options?.configToml !== undefined) {
    NodeFS.writeFileSync(NodePath.join(dir, "config.toml"), options.configToml, "utf8");
  }
  if (options?.withAudiogenPlugin !== false) {
    const version = options?.pluginVersion ?? "1.0.24";
    NodeFS.mkdirSync(
      NodePath.join(dir, "plugins", "cache", "openai-curated-remote", "audiogen", version),
      { recursive: true },
    );
  }
  return dir;
}

function makeFakeWavBytes(): Buffer {
  // Minimal valid-looking RIFF/WAVE header + payload
  return Buffer.from(
    "RIFF\x24\x00\x00\x00WAVEfmt \x10\x00\x00\x00data\x04\x00\x00\x00\x01\x02\x03\x04",
  );
}

function makeSuccessCodexJsonl(wavUrl: string, datUrl?: string): string {
  const content: Array<Record<string, unknown>> = [
    {
      type: "resource_link",
      uri: "sediment://file_00000000wav",
      name: "sfx_output.wav",
      mimeType: "audio/wav",
      _meta: {
        "openai/downloadUrl": wavUrl,
      },
    },
  ];
  if (datUrl) {
    content.push({
      type: "resource_link",
      uri: "sediment://file_00000000dat",
      name: "sfx_state.dat",
      mimeType: "application/octet-stream",
      _meta: {
        "openai/downloadUrl": datUrl,
      },
    });
  }
  return [
    JSON.stringify({
      type: "item.completed",
      item: {
        type: "mcp_tool_call",
        server: "codex_apps",
        tool: "sound_generate_audio",
        status: "completed",
        result: { content },
      },
    }),
    JSON.stringify({
      type: "item.completed",
      item: {
        type: "agent_message",
        text: `{"status":"completed","tool_used":"sound_generate_audio","leaked":"${wavUrl}"}`,
      },
    }),
  ].join("\n");
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      NodeFS.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("codexAudioGen TOML parsing & hyphenated MCP disable flags", () => {
  it("formats hyphenated TOML keys bare without double quotes and quotes special keys", () => {
    expect(formatCodexTomlConfigKey("tikhub-tiktok")).toBe("tikhub-tiktok");
    expect(formatCodexTomlConfigKey("imgto-link")).toBe("imgto-link");
    expect(formatCodexTomlConfigKey("t3_code")).toBe("t3_code");
    expect(formatCodexTomlConfigKey("my.dotted.mcp")).toBe('"my.dotted.mcp"');
    expect(formatCodexTomlConfigKey("spaced mcp")).toBe('"spaced mcp"');
  });

  it("extracts active MCP servers excluding already-disabled ones and builds safe codex exec args", () => {
    const toml = `
[mcp_servers.plausible]
url = "https://plausible.example.com/mcp"

[mcp_servers.tikhub-tiktok]
command = "npx"
args = ["-y", "tikhub-mcp"]

[mcp_servers."imgto-link"]
url = "https://imgto.link/mcp"

[mcp_servers.already-disabled]
command = "node"
enabled = false

[mcp_servers.also-off]
command = "node"
disabled = true
`;
    const inspection = inspectCodexConfigToml(toml);
    expect(inspection.isRelay).toBe(false);
    expect(inspection.isApiKeyAuth).toBe(false);
    expect(inspection.activeMcpServerNames).toEqual(["plausible", "tikhub-tiktok", "imgto-link"]);

    const args = buildCodexAudiogenExecArgs(inspection.activeMcpServerNames);
    expect(args).toContain("exec");
    expect(args).toContain("--sandbox");
    expect(args).toContain("read-only");
    expect(args).toContain('plugins."audiogen@openai-curated-remote".enabled=true');
    // Crucial: hyphenated keys MUST be bare (not quoted!) to prevent Codex `invalid transport`
    expect(args).toContain("mcp_servers.tikhub-tiktok.enabled=false");
    expect(args).toContain("mcp_servers.imgto-link.enabled=false");
    expect(args).toContain("mcp_servers.plausible.enabled=false");
    expect(args).not.toContain('mcp_servers."tikhub-tiktok".enabled=false');
    expect(args).not.toContain("mcp_servers.already-disabled.enabled=false");
    expect(args).not.toContain("mcp_servers.also-off.enabled=false");
  });

  it("flags third-party openai_base_url, base_url, custom model_provider, and API key auth in config.toml", () => {
    expect(inspectCodexConfigToml(`openai_base_url = "https://api.clawto.link/v1"\n`).isRelay).toBe(
      true,
    );
    expect(inspectCodexConfigToml(`base_url = "https://tokenapi.youidian.com/v1"\n`).isRelay).toBe(
      true,
    );
    expect(
      inspectCodexConfigToml(`
model_provider = "gettoken"
[model_providers.gettoken]
base_url = "https://api.clawto.link/v1"
`).isRelay,
    ).toBe(true);
    expect(
      inspectCodexConfigToml(`
[model_providers.openai]
base_url = "https://relay.example.com/v1"
`).isRelay,
    ).toBe(true);
    expect(inspectCodexConfigToml(`preferred_auth_method = "apikey"\n`).isApiKeyAuth).toBe(true);
    // Official clean config stays non-relay
    expect(inspectCodexConfigToml(`model = "gpt-5.4"\n`).isRelay).toBe(false);
  });
});

describe("codexAudioGen URL extraction, strict host/no-redirect validation & redaction", () => {
  it("extracts _meta['openai/downloadUrl'] over sediment:// URI and validates host strictly", () => {
    const validWav = "https://sdmntwestus2.oaiusercontent.com/files/abc/sound.wav?sig=secret";
    const validDat = "https://sdmnt-eu1.oaiusercontent.com/files/abc/state.dat?sig=secret2";

    expect(validateSignedOaiDownloadUrl(validWav)).toBe(true);
    expect(validateSignedOaiDownloadUrl(validDat)).toBe(true);
    // Reject HTTP, spoofed subdomains, suffix tricks, credentials
    expect(validateSignedOaiDownloadUrl("http://sdmnt1.oaiusercontent.com/a.wav")).toBe(false);
    expect(validateSignedOaiDownloadUrl("https://evil.oaiusercontent.com/a.wav")).toBe(false);
    expect(
      validateSignedOaiDownloadUrl("https://sdmnt1.oaiusercontent.com.attacker.com/a.wav"),
    ).toBe(false);
    expect(validateSignedOaiDownloadUrl("https://user:pass@sdmnt1.oaiusercontent.com/a.wav")).toBe(
      false,
    );
    expect(validateSignedOaiDownloadUrl("sediment://file_abc123")).toBe(false);

    const parsed = parseCodexExecJsonEvents(makeSuccessCodexJsonl(validWav, validDat));
    expect(parsed.resourceLinks).toHaveLength(2);
    expect(parsed.resourceLinks.map((l) => classifyAudiogenResourceLink(l))).toEqual([
      "wav",
      "dat",
    ]);
    // Signed URL in assistant message is scrubbed
    expect(parsed.assistantMessages[0]).not.toContain("sdmntwestus2.oaiusercontent.com");
    expect(parsed.assistantMessages[0]).toContain("[REDACTED_SIGNED_URL]");

    // Direct helper ignores untrusted URLs inside resource_link
    const untrustedLinks = extractAudiogenResourceLinks({
      type: "resource_link",
      uri: "sediment://file_1",
      _meta: { "openai/downloadUrl": "https://evil.example.com/bad.wav" },
    });
    expect(untrustedLinks).toHaveLength(0);
    expect(scrubSignedOaiUrls(`link: ${validWav} done`)).toBe("link: [REDACTED_SIGNED_URL] done");
  });

  it("rejects untrusted hosts and HTTP 3xx redirects without leaking signed URLs", async () => {
    const signedUrl = "https://sdmntwestus.oaiusercontent.com/files/123/out.wav?token=supersecret";

    // Untrusted host blocked before fetch
    const neverFetch = vi.fn<typeof fetch>();
    await expect(
      downloadVerifiedAudioBuffer("https://attacker.com/out.wav", { fetchImpl: neverFetch }),
    ).rejects.toThrow(/strict HTTPS/i);
    expect(neverFetch).not.toHaveBeenCalled();

    // 302 redirect rejected with redirect: "manual" and URL not leaked
    const redirectFetch = vi.fn<typeof fetch>(async (_input, init) => {
      expect(init?.redirect).toBe("manual");
      return new Response(null, {
        status: 302,
        headers: { location: "https://attacker.com/steal" },
      });
    });
    try {
      await downloadVerifiedAudioBuffer(signedUrl, { fetchImpl: redirectFetch });
      expect.unreachable("should have rejected 302 redirect");
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      expect(msg).toMatch(/redirect/i);
      expect(msg).not.toContain("supersecret");
      expect(msg).not.toContain("sdmntwestus");
      expect(msg).not.toContain("attacker.com");
    }

    // Valid 200 succeeds
    const okFetch = vi.fn<typeof fetch>(
      async () => new Response(makeFakeWavBytes(), { status: 200 }),
    );
    const buf = await downloadVerifiedAudioBuffer(signedUrl, { fetchImpl: okFetch });
    expect(buf.byteLength).toBe(makeFakeWavBytes().byteLength);
  });
});

describe("codexAudioGen strict official account filtering, failover & cooldown", () => {
  it("filters strictly for official non-relay ChatGPT Codex accounts with audiogen plugin", () => {
    const tmp = makeTempDir("botvis-audiogen-filter-");
    const homeValid = createFakeCodexHome(tmp, "codex-valid", {
      configToml: `model = "gpt-5.4"\n[mcp_servers.my-mcp]\nurl = "https://example.com/mcp"\n`,
    });
    const homeRelayToml = createFakeCodexHome(tmp, "codex-relay-toml", {
      configToml: `openai_base_url = "https://api.clawto.link/v1"\n`,
    });
    const homeApiKeyLogin = createFakeCodexHome(tmp, "codex-apikey-login", {
      configToml: `model = "gpt-5.4"\n`,
    });
    const homeNoPlugin = createFakeCodexHome(tmp, "codex-no-plugin", {
      configToml: `model = "gpt-5.4"\n`,
      withAudiogenPlugin: false,
    });
    const homeBotvisOfficial = createFakeCodexHome(tmp, "codex-botvis");
    const homeNonExistingMode = createFakeCodexHome(tmp, "codex-managed");
    const homeCustomBaseUrl = createFakeCodexHome(tmp, "codex-custom-url");

    const dataDir = makeTempDir("botvis-audiogen-data-");
    const cp = new BotvisControlPlane({
      dataDir,
      codexAudioGenDeps: {
        homeDir: tmp,
        findCodexBinary: () => "/usr/local/bin/codex",
        findFfmpegBinary: () => "/usr/local/bin/ffmpeg",
        checkLoginStatusSync: (_bin, codexHome) => {
          if (codexHome === homeApiKeyLogin) {
            return { ok: true, output: "Logged in using an API key" };
          }
          return { ok: true, output: "Logged in using ChatGPT" };
        },
      },
    });

    try {
      const providerInstances = {
        codex_valid: {
          driver: "codex",
          enabled: true,
          displayName: "Personal ChatGPT Codex",
          config: { setupMode: "existing", homePath: homeValid },
        },
        codex_disabled: {
          driver: "codex",
          enabled: false,
          config: { setupMode: "existing", homePath: homeValid },
        },
        codex_botvis_official: {
          driver: "codex",
          enabled: true,
          config: { setupMode: "existing", homePath: homeBotvisOfficial },
        },
        codex_wrong_setup_mode: {
          driver: "codex",
          enabled: true,
          config: { setupMode: "managed", homePath: homeNonExistingMode },
        },
        codex_custom_api_base: {
          driver: "codex",
          enabled: true,
          config: {
            setupMode: "existing",
            homePath: homeCustomBaseUrl,
            apiBaseUrl: "https://relay.example.com/v1",
          },
        },
        codex_relay_toml: {
          driver: "codex",
          enabled: true,
          config: { setupMode: "existing", homePath: homeRelayToml },
        },
        codex_apikey_login: {
          driver: "codex",
          enabled: true,
          config: { setupMode: "existing", homePath: homeApiKeyLogin },
        },
        codex_no_plugin: {
          driver: "codex",
          enabled: true,
          config: { setupMode: "existing", homePath: homeNoPlugin },
        },
        codex_missing_dir: {
          driver: "codex",
          enabled: true,
          config: { setupMode: "existing", homePath: NodePath.join(tmp, "does-not-exist") },
        },
        claude_ignored: {
          driver: "claudeAgent",
          enabled: true,
          config: { homePath: tmp },
        },
      };

      const discovery = cp.codexAudioGen.discoverAccounts(providerInstances);
      expect(discovery.eligible.map((a) => a.instanceId)).toEqual(["codex_valid"]);
      expect(discovery.eligible[0]?.activeMcpServerNames).toEqual(["my-mcp"]);

      const excludedMap = Object.fromEntries(
        discovery.excluded.map((e) => [e.instanceId, e.reason]),
      );
      expect(excludedMap.codex_disabled).toBe("disabled");
      expect(excludedMap.codex_botvis_official).toBe("botvis_official_proxy");
      expect(excludedMap.codex_wrong_setup_mode).toBe("unsupported_setup_mode");
      expect(excludedMap.codex_custom_api_base).toBe("custom_api_base_url");
      expect(excludedMap.codex_relay_toml).toBe("third_party_relay_config_toml");
      expect(excludedMap.codex_apikey_login).toBe("non_chatgpt_auth");
      expect(excludedMap.codex_no_plugin).toBe("audiogen_plugin_missing");
      expect(excludedMap.codex_missing_dir).toBe("missing_codex_home");

      // Zero-config default activation when >= 1 eligible account exists
      const status = cp.codexAudioGen.getStatus(providerInstances);
      expect(status.enabled).toBe(true);
      expect(status.active).toBe(true);
      expect(status.readyAccountCount).toBe(1);
      expect(status.accounts[0]?.instanceId).toBe("codex_valid");
    } finally {
      cp.close();
    }
  });

  it("parses cooldown timestamps from rate limit errors and fails over seamlessly across official accounts", async () => {
    const baseNow = Date.parse("2026-12-25T10:00:00.000Z");
    let currentNow = baseNow;

    expect(isQuotaOrRateLimitError(["You have hit your usage limit. Try again at 3:45 PM."])).toBe(
      true,
    );
    expect(
      parseRateLimitCooldownUntil(
        "Rate limit exceeded. Try again at 2026-12-25T10:30:00.000Z",
        baseNow,
      ),
    ).toBe(Date.parse("2026-12-25T10:30:00.000Z"));
    expect(
      parseRateLimitCooldownUntil("429 too many requests, try again in 10 minutes", baseNow),
    ).toBe(baseNow + 10 * 60_000);
    expect(parseRateLimitCooldownUntil("429 usage limit reached", baseNow, 120_000)).toBe(
      baseNow + 120_000,
    );

    const tmp = makeTempDir("botvis-audiogen-failover-");
    const home1 = createFakeCodexHome(tmp, "codex-a");
    const home2 = createFakeCodexHome(tmp, "codex-b");
    const dataDir = makeTempDir("botvis-audiogen-failover-data-");

    const wavUrl = "https://sdmntwestus2.oaiusercontent.com/files/ok/sfx.wav?sig=secret_wav";
    const datUrl = "https://sdmntwestus2.oaiusercontent.com/files/ok/sfx.dat?sig=secret_dat";
    const triedHomes: string[] = [];

    const cp = new BotvisControlPlane({
      dataDir,
      now: () => new Date(currentNow),
      codexAudioGenDeps: {
        homeDir: tmp,
        now: () => new Date(currentNow),
        findCodexBinary: () => "/usr/local/bin/codex",
        findFfmpegBinary: () => "/usr/local/bin/ffmpeg",
        checkLoginStatusSync: () => ({ ok: true, output: "Logged in using ChatGPT" }),
        runCodexExec: async ({ codexHome }) => {
          triedHomes.push(codexHome);
          if (codexHome === home1) {
            return {
              exitCode: 1,
              stdout: JSON.stringify({
                type: "error",
                message: "You hit your usage limit. Try again at 2026-12-25T10:20:00.000Z",
              }),
              stderr: "",
            };
          }
          return {
            exitCode: 0,
            stdout: makeSuccessCodexJsonl(wavUrl, datUrl),
            stderr: "",
          };
        },
        fetchImpl: async (url) => {
          const s = String(url);
          if (s.includes("sfx.wav")) return new Response(makeFakeWavBytes(), { status: 200 });
          if (s.includes("sfx.dat"))
            return new Response(Buffer.from("SIGNED_DAT_BYTES"), { status: 200 });
          return new Response(null, { status: 404 });
        },
        convertWavToMp3: async ({ mp3Path }) => {
          const fakeMp3 = Buffer.from("ID3\x03\x00FAKE_MP3_PAYLOAD");
          NodeFS.writeFileSync(mp3Path, fakeMp3);
          return fakeMp3.byteLength;
        },
      },
    });

    try {
      const providerInstances = {
        codex_a: {
          driver: "codex",
          enabled: true,
          displayName: "Codex A",
          config: { setupMode: "existing", homePath: home1 },
        },
        codex_b: {
          driver: "codex",
          enabled: true,
          displayName: "Codex B",
          config: { setupMode: "existing", homePath: home2 },
        },
      };

      const result = await cp.codexAudioGen.generateSound(
        {
          prompt: "Crisp modern UI notification pop with subtle glass chime, dry close-mic",
          seconds: 2.5,
          exportMp3: true,
          saveState: true,
        },
        { providerInstances },
      );

      expect(result.ok).toBe(true);
      expect(result.chargedCredits).toBe(0);
      expect(result.accountId).toBe("codex_b");
      expect(result.failoverAttempts).toHaveLength(1);
      expect(result.failoverAttempts[0]?.accountId).toBe("codex_a");
      expect(result.failoverAttempts[0]?.cooldownUntil).toBe("2026-12-25T10:20:00.000Z");
      expect(triedHomes).toEqual([home1, home2]);

      // Files saved & archived into Bot Assets and Local Asset Hub
      expect(NodeFS.existsSync(result.wavPath)).toBe(true);
      expect(result.stateFilePath && NodeFS.existsSync(result.stateFilePath)).toBe(true);
      expect(result.mp3Path && NodeFS.existsSync(result.mp3Path)).toBe(true);
      expect(result.registeredAssets).toHaveLength(2);
      expect(result.wavAssetId).toBeTruthy();
      expect(result.hubAssetId).toBeTruthy();
      expect(result.mp3HubAssetId).toBeTruthy();

      // Signed URLs MUST NOT appear anywhere in result or persisted asset records
      const serialized = JSON.stringify(result);
      expect(serialized).not.toContain("secret_wav");
      expect(serialized).not.toContain("secret_dat");
      expect(serialized).not.toContain("sdmntwestus2.oaiusercontent.com");

      // Second call while codex_a is still cooling down skips codex_a immediately
      triedHomes.length = 0;
      const second = await cp.codexAudioGen.generateSound(
        {
          prompt: "Extend smoothly into a warm soft chord",
          seconds: 3.0,
          extendStatePath: result.stateFilePath!,
          accountId: result.accountId,
        },
        { providerInstances },
      );
      expect(second.accountId).toBe("codex_b");
      expect(second.extendedFrom).toBe(result.stateFilePath);
      expect(triedHomes).toEqual([home2]);

      // Prompt for continuation never includes voice_id / transcript and enforces SFX-only sandbox
      const extPrompt = buildCodexAudiogenPrompt({
        prompt: "Continue warm synth pad",
        seconds: 4,
        extendStatePath: result.stateFilePath!,
      });
      expect(extPrompt).toContain("sound_extend_audio");
      expect(extPrompt).toContain("Do NOT run any shell commands");
      expect(extPrompt).toContain("Omit `voice_id` and `transcript`");
    } finally {
      cp.close();
    }
  });
});

describe("codexAudioGen connector integration, default activation & tool pruning", () => {
  it("auto-activates connector when eligible, disables cleanly on manual toggle, and respects tool pruning & Bot Pack export", () => {
    const tmp = makeTempDir("botvis-audiogen-conn-");
    const homeValid = createFakeCodexHome(tmp, "codex-valid");
    const dataDir = makeTempDir("botvis-audiogen-conn-data-");

    const cp = new BotvisControlPlane({
      dataDir,
      codexAudioGenDeps: {
        homeDir: tmp,
        findCodexBinary: () => "/usr/local/bin/codex",
        findFfmpegBinary: () => "/usr/local/bin/ffmpeg",
        checkLoginStatusSync: () => ({ ok: true, output: "Logged in using ChatGPT" }),
      },
    });

    try {
      // 1. With 0 eligible Codex accounts -> inactive ("needs_config"), no crash
      cp.codexAudioGen.updateProviderInstances({});
      expect(cp.codexAudioGen.isToolAvailable()).toBe(false);
      const invEmpty = buildMcpConnectorsInventory(cp, { homeDir: tmp });
      const sfxEmpty = invEmpty.connectors.find((c) => c.id === "official:audio.sfx");
      expect(sfxEmpty).toBeDefined();
      expect(sfxEmpty?.capabilityCode).toBe("audio.sfx");
      expect(sfxEmpty?.status).toBe("needs_config");
      expect(sfxEmpty?.toolNames).toEqual(["botvis_generate_sound"]);
      expect(sfxEmpty?.estimatedCredits).toBe(0);

      // Existing TTS & voice_clone remain completely intact and unaffected
      const tts = invEmpty.connectors.find((c) => c.capabilityCode === "audio.tts");
      const voiceClone = invEmpty.connectors.find((c) => c.capabilityCode === "audio.voice_clone");
      expect(tts?.toolNames).toEqual(["botvis_text_to_speech"]);
      expect(voiceClone?.toolNames).toEqual(["botvis_voice_clone"]);

      // 2. With >= 1 eligible official Codex account -> auto-activated ("ready") with zero config
      const providerInstances = {
        codex_personal: {
          driver: "codex",
          enabled: true,
          displayName: "My ChatGPT Codex",
          config: { setupMode: "existing", homePath: homeValid },
        },
      };
      cp.codexAudioGen.updateProviderInstances(providerInstances);
      expect(cp.codexAudioGen.isToolAvailable()).toBe(true);

      const invReady = buildMcpConnectorsInventory(cp, {
        homeDir: tmp,
        providerInstances,
      });
      const sfxReady = invReady.connectors.find((c) => c.id === "official:audio.sfx");
      expect(sfxReady?.status).toBe("ready");
      expect(sfxReady?.codexAudioGen?.active).toBe(true);
      expect(sfxReady?.codexAudioGen?.readyAccountCount).toBe(1);

      // Slot probing reports audio.sfx as locally reusable without requiring Botvis login
      const probes = probeLocalCapabilitySlots(cp, [
        {
          slotKey: "audio.sfx",
          label: "SFX",
          category: "audio",
          preferredCapabilityCode: "audio.sfx",
          required: false,
        },
      ]);
      expect(probes[0]?.status).toBe("reusable");

      // Turn context reports NO runtime gap when audio.sfx is active
      const sfxBot = cp.createBot({
        name: "Sound Designer Bot",
        instructions: "Use botvis_generate_sound for UI clicks and ambient loops.",
        enabledConnectorSlots: ["audio.sfx"],
        autoOnboard: false,
      });
      expect(buildConnectorBindingRoutingGuidance(cp, sfxBot, null)).toBeNull();

      // Bot Pack sanitizer detects audio.sfx slot
      const exported = buildSanitizedBotPack(cp, {
        botIds: [sfxBot.id],
        name: "Sound Pack",
      });
      const sfxSlot = exported.manifest.capabilitySlots.find((s) => s.slotKey === "audio.sfx");
      expect(sfxSlot).toBeDefined();
      expect(sfxSlot?.expectedDomain).toBe("audio_speech");
      expect(sfxSlot?.toolNames).toEqual(["botvis_generate_sound"]);

      // Tool pruning: exposed for sfxBot, pruned when slot is absent or deferred/replaced
      expect(shouldExposeToolForBot(sfxBot, "botvis_generate_sound")).toBe(true);
      expect(shouldExposeToolForBot(sfxBot, "botvis_text_to_speech")).toBe(false);
      expect(
        shouldExposeToolForBot(
          {
            enabledConnectorSlots: ["audio.tts"],
          },
          "botvis_generate_sound",
        ),
      ).toBe(false);
      expect(
        shouldExposeToolForBot(
          {
            connectorBindings: {
              "audio.sfx": {
                slotKey: "audio.sfx",
                mode: "deferred_lazy",
              },
            },
          },
          "botvis_generate_sound",
        ),
      ).toBe(false);

      // 3. Manual toggle off disables tool & marks connector disabled
      cp.codexAudioGen.setEnabled(false);
      expect(cp.codexAudioGen.isToolAvailable()).toBe(false);
      const invDisabled = buildMcpConnectorsInventory(cp, {
        homeDir: tmp,
        providerInstances,
      });
      const sfxDisabled = invDisabled.connectors.find((c) => c.id === "official:audio.sfx");
      expect(sfxDisabled?.status).toBe("disabled");
      expect(sfxDisabled?.codexAudioGen?.enabled).toBe(false);
      expect(sfxDisabled?.codexAudioGen?.active).toBe(false);
      expect(sfxDisabled?.codexAudioGen?.readyAccountCount).toBe(1);
    } finally {
      cp.close();
    }
  });
});
