// @effect-diagnostics nodeBuiltinImport:off globalDate:off globalTimers:off
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import type {
  BotAssetRecord,
  CodexAudioGenAccountSummary,
  CodexAudioGenStatus,
} from "@botvis/contracts";
import { syncSavedBotAssetToHub } from "./assetAutoCollect.ts";
import type { BotvisControlPlane } from "./runtime.ts";

const META_CODEX_AUDIOGEN_SETTINGS_KEY = "botvis.codex_audiogen.settings";
const ALLOWED_OAI_DOWNLOAD_HOST_RE = /^sdmnt[a-z0-9-]*\.oaiusercontent\.com$/i;
const SIGNED_OAI_URL_RE = /https:\/\/sdmnt[a-z0-9-]*\.oaiusercontent\.com\S*/gi;
const QUOTA_OR_RATE_LIMIT_RE =
  /(usage limit|rate limit|too many requests|quota|try again at|try again in|retry[- ]after|429|limit reached)/i;
const CHATGPT_LOGIN_OK_RE = /logged in using chatgpt/i;
const NON_CHATGPT_LOGIN_RE = /(api key|not logged in)/i;
const OFFICIAL_OPENAI_HOSTS = new Set(["api.openai.com", "chatgpt.com", "chat.openai.com"]);

const DEFAULT_LOGIN_CACHE_TTL_MS = 60_000;
const DEFAULT_COOLDOWN_MS = 15 * 60_000;
const MAX_COOLDOWN_MS = 24 * 60 * 60_000;
const MIN_COOLDOWN_MS = 5_000;
const MAX_DOWNLOAD_BYTES = 200 * 1024 * 1024;
const DEFAULT_EXEC_TIMEOUT_MS = 300_000;

export interface CodexAudioGenSettings {
  readonly enabled: boolean;
  readonly updatedAt: string | null;
}

export interface CodexConfigTomlInspection {
  readonly isRelay: boolean;
  readonly isApiKeyAuth: boolean;
  readonly relayReasons: string[];
  readonly activeMcpServerNames: string[];
  readonly audiogenPluginEnabled: boolean | null;
}

export interface AudiogenResourceLink {
  readonly uri: string;
  readonly name: string;
  readonly mimeType: string;
  readonly size: number | null;
}

export interface CodexAudioGenSection {
  readonly start: number;
  readonly end: number;
  readonly description: string;
}

export interface CodexAudioGenGenerateInput {
  readonly prompt: string;
  readonly seconds?: number | undefined;
  readonly sections?: ReadonlyArray<CodexAudioGenSection> | undefined;
  readonly seed?: number | undefined;
  readonly extendStatePath?: string | undefined;
  readonly accountId?: string | undefined;
  readonly saveState?: boolean | undefined;
  readonly saveStatePath?: string | undefined;
  readonly exportMp3?: boolean | undefined;
  readonly outputPath?: string | undefined;
  readonly title?: string | undefined;
  readonly parentAssetId?: string | undefined;
  readonly timeoutMs?: number | undefined;
}

export interface CodexAudioGenInvocationContext {
  readonly botId?: string | null | undefined;
  readonly conversationId?: string | null | undefined;
  readonly messageId?: string | null | undefined;
  readonly runId?: string | null | undefined;
  readonly providerInstances?: Record<string, unknown> | null | undefined;
}

export interface CodexAudioGenFailoverAttempt {
  readonly accountId: string;
  readonly accountLabel: string;
  readonly error: string;
  readonly cooldownUntil: string | null;
}

export interface CodexAudioGenGenerateResult {
  readonly ok: true;
  readonly capability: "audio.sfx";
  readonly engine: "codex-audiogen";
  readonly chargedCredits: 0;
  readonly accountId: string;
  readonly accountLabel: string;
  readonly durationSeconds: number;
  readonly sampleRate: 48000;
  readonly channels: 2;
  readonly wavPath: string;
  readonly wavBytes: number;
  readonly wavAssetId: string;
  readonly hubAssetId: string | null;
  readonly stateFilePath: string | null;
  readonly datBytes: number;
  readonly datAvailable: boolean;
  readonly mp3Path: string | null;
  readonly mp3Bytes: number;
  readonly mp3AssetId: string | null;
  readonly mp3HubAssetId: string | null;
  readonly extendedFrom: string | null;
  readonly registeredAssets: BotAssetRecord[];
  readonly failoverAttempts: CodexAudioGenFailoverAttempt[];
  readonly toolEvents: string[];
  readonly summary: string;
}

export interface CodexLoginStatusResult {
  readonly ok: boolean;
  readonly output: string;
}

export interface CodexExecResult {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}

export interface ResolvedEligibleCodexAccount {
  readonly instanceId: string;
  readonly displayName: string;
  readonly homeLabel: string;
  readonly codexHome: string;
  readonly binaryPath: string;
  readonly pluginVersions: string[];
  readonly activeMcpServerNames: string[];
}

export interface CodexAudioGenExcludedAccount {
  readonly instanceId: string;
  readonly reason: string;
}

export interface CodexAudioGenDiscoveryResult {
  readonly codexAvailable: boolean;
  readonly ffmpegAvailable: boolean;
  readonly totalCodexInstances: number;
  readonly eligible: ResolvedEligibleCodexAccount[];
  readonly excluded: CodexAudioGenExcludedAccount[];
}

export interface CodexAudioGenServiceDeps {
  readonly homeDir?: string | undefined;
  readonly now?: (() => Date) | undefined;
  readonly loginCacheTtlMs?: number | undefined;
  readonly defaultCooldownMs?: number | undefined;
  readonly findCodexBinary?: (() => string | null) | undefined;
  readonly findFfmpegBinary?: (() => string | null) | undefined;
  readonly checkLoginStatusSync?:
    | ((binaryPath: string, codexHome: string) => CodexLoginStatusResult)
    | undefined;
  readonly checkLoginStatusAsync?:
    | ((binaryPath: string, codexHome: string) => Promise<CodexLoginStatusResult>)
    | undefined;
  readonly runCodexExec?: (input: {
    readonly binaryPath: string;
    readonly args: ReadonlyArray<string>;
    readonly codexHome: string;
    readonly prompt: string;
    readonly timeoutMs: number;
  }) => Promise<CodexExecResult>;
  readonly fetchImpl?: typeof fetch | undefined;
  readonly convertWavToMp3?: (input: {
    readonly ffmpegBin: string;
    readonly wavPath: string;
    readonly mp3Path: string;
  }) => Promise<number>;
}

/**
 * Formats a TOML key for `codex -c mcp_servers.<key>.enabled=false`.
 * IMPORTANT: TOML bare keys allow `[A-Za-z0-9_-]+` (including hyphens).
 * Quoting a hyphenated key causes Codex CLI to fail with `invalid transport`.
 */
export function formatCodexTomlConfigKey(name: string): string {
  if (/^[A-Za-z0-9_-]+$/.test(name)) {
    return name;
  }
  const escaped = name.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
  return `"${escaped}"`;
}

function stripTomlInlineComment(line: string): string {
  let inDouble = false;
  let inSingle = false;
  let escaped = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i]!;
    if (inDouble) {
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inDouble = false;
      }
      continue;
    }
    if (inSingle) {
      if (ch === "'") inSingle = false;
      continue;
    }
    if (ch === '"') {
      inDouble = true;
    } else if (ch === "'") {
      inSingle = true;
    } else if (ch === "#") {
      return line.slice(0, i);
    }
  }
  return line;
}

function parseTomlKeySegments(header: string): string[] {
  const segments: string[] = [];
  let i = 0;
  while (i < header.length) {
    while (i < header.length && (header[i] === " " || header[i] === "\t" || header[i] === ".")) {
      i += 1;
    }
    if (i >= header.length) break;
    const ch = header[i]!;
    if (ch === '"' || ch === "'") {
      const quote = ch;
      i += 1;
      let buf = "";
      while (i < header.length && header[i] !== quote) {
        if (quote === '"' && header[i] === "\\" && i + 1 < header.length) {
          buf += header[i + 1]!;
          i += 2;
        } else {
          buf += header[i]!;
          i += 1;
        }
      }
      i += 1;
      segments.push(buf);
    } else {
      let buf = "";
      while (i < header.length && header[i] !== "." && header[i] !== " " && header[i] !== "\t") {
        buf += header[i]!;
        i += 1;
      }
      if (buf) segments.push(buf);
    }
  }
  return segments;
}

function parseTomlStringValue(raw: string): string | null {
  const trimmed = raw.trim();
  if (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) {
    try {
      return JSON.parse(trimmed) as string;
    } catch {
      return trimmed.slice(1, -1);
    }
  }
  if (trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2) {
    return trimmed.slice(1, -1);
  }
  return null;
}

function isOfficialOpenAiBaseUrl(rawUrl: string): boolean {
  const trimmed = rawUrl.trim();
  if (!trimmed) return true;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:") return false;
    return OFFICIAL_OPENAI_HOSTS.has(parsed.hostname.toLowerCase());
  } catch {
    return false;
  }
}

/**
 * Inspects `<CODEX_HOME>/config.toml` to detect third-party relays, API-key auth modes,
 * active local MCP servers (to disable on `codex exec` for fast cold start), and audiogen plugin state.
 */
export function inspectCodexConfigToml(raw: string): CodexConfigTomlInspection {
  let isRelay = false;
  let isApiKeyAuth = false;
  const relayReasons: string[] = [];
  let modelProvider: string | null = null;
  const modelProviderBaseUrls = new Map<string, string>();
  const mcpServerEnabled = new Map<string, boolean>();
  let audiogenPluginEnabled: boolean | null = null;

  let currentSection: string[] = [];
  const lines = raw.split(/\r?\n/u);
  for (const rawLine of lines) {
    const line = stripTomlInlineComment(rawLine).trim();
    if (!line) continue;

    if (line.startsWith("[") && line.endsWith("]") && !line.startsWith("[[")) {
      const inner = line.slice(1, -1).trim();
      currentSection = parseTomlKeySegments(inner);
      if (currentSection[0] === "mcp_servers" && currentSection[1]) {
        if (!mcpServerEnabled.has(currentSection[1])) {
          mcpServerEnabled.set(currentSection[1], true);
        }
      }
      continue;
    }

    const eqIdx = line.indexOf("=");
    if (eqIdx <= 0) continue;
    const rawKey = line.slice(0, eqIdx).trim();
    const rawVal = line.slice(eqIdx + 1).trim();
    const keySegments = parseTomlKeySegments(rawKey);
    const key = keySegments[0] ?? rawKey;

    if (currentSection.length === 0) {
      if (key === "openai_base_url" || key === "base_url") {
        const val = parseTomlStringValue(rawVal);
        if (val && val.trim().length > 0 && !isOfficialOpenAiBaseUrl(val)) {
          isRelay = true;
          relayReasons.push(`Non-official ${key} configured`);
        }
      } else if (key === "model_provider") {
        const val = parseTomlStringValue(rawVal);
        if (val && val.trim().length > 0) {
          modelProvider = val.trim();
        }
      } else if (key === "preferred_auth_method" || key === "auth_mode") {
        const val = parseTomlStringValue(rawVal)?.trim().toLowerCase() ?? "";
        if (val === "apikey" || val === "api_key") {
          isApiKeyAuth = true;
        }
      }
      continue;
    }

    if (
      currentSection[0] === "model_providers" &&
      currentSection[1] &&
      currentSection.length === 2
    ) {
      if (key === "base_url" || key === "openai_base_url") {
        const val = parseTomlStringValue(rawVal);
        if (val && val.trim().length > 0) {
          modelProviderBaseUrls.set(currentSection[1], val.trim());
        }
      }
      continue;
    }

    if (currentSection[0] === "mcp_servers" && currentSection[1] && currentSection.length === 2) {
      const name = currentSection[1];
      if (key === "enabled") {
        mcpServerEnabled.set(name, rawVal.toLowerCase() !== "false");
      } else if (key === "disabled") {
        mcpServerEnabled.set(name, rawVal.toLowerCase() !== "true");
      }
      continue;
    }

    if (
      currentSection[0] === "plugins" &&
      currentSection[1] === "audiogen@openai-curated-remote" &&
      key === "enabled"
    ) {
      if (rawVal.toLowerCase() === "true") audiogenPluginEnabled = true;
      else if (rawVal.toLowerCase() === "false") audiogenPluginEnabled = false;
    }
  }

  const effectiveProvider = modelProvider?.trim() || "openai";
  if (effectiveProvider.toLowerCase() !== "openai") {
    const providerBaseUrl = modelProviderBaseUrls.get(effectiveProvider);
    if (!providerBaseUrl || !isOfficialOpenAiBaseUrl(providerBaseUrl)) {
      isRelay = true;
      relayReasons.push(`Custom model_provider "${effectiveProvider}" configured`);
    }
  } else {
    const providerBaseUrl =
      modelProviderBaseUrls.get(effectiveProvider) ?? modelProviderBaseUrls.get("openai");
    if (providerBaseUrl && !isOfficialOpenAiBaseUrl(providerBaseUrl)) {
      isRelay = true;
      relayReasons.push(`Non-official base_url on model_providers.openai`);
    }
  }

  const activeMcpServerNames = [...mcpServerEnabled.entries()]
    .filter(([, enabled]) => enabled)
    .map(([name]) => name);

  return {
    isRelay,
    isApiKeyAuth,
    relayReasons,
    activeMcpServerNames,
    audiogenPluginEnabled,
  };
}

export function validateSignedOaiDownloadUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== "https:") return false;
    if (parsed.username || parsed.password) return false;
    return ALLOWED_OAI_DOWNLOAD_HOST_RE.test(parsed.hostname);
  } catch {
    return false;
  }
}

export function scrubSignedOaiUrls(text: string): string {
  return text.replace(SIGNED_OAI_URL_RE, "[REDACTED_SIGNED_URL]");
}

export function extractAudiogenResourceLinks(obj: unknown): AudiogenResourceLink[] {
  const collected: AudiogenResourceLink[] = [];
  const seen = new Set<string>();

  const walk = (node: unknown): void => {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) {
      for (const item of node) walk(item);
      return;
    }
    const rec = node as Record<string, unknown>;
    if (rec.type === "resource_link") {
      const meta =
        rec._meta && typeof rec._meta === "object" && !Array.isArray(rec._meta)
          ? (rec._meta as Record<string, unknown>)
          : {};
      const candidateUrls = [meta["openai/downloadUrl"], meta.downloadUrl, rec.uri];
      for (const candidate of candidateUrls) {
        if (typeof candidate === "string" && validateSignedOaiDownloadUrl(candidate)) {
          if (!seen.has(candidate)) {
            seen.add(candidate);
            collected.push({
              uri: candidate,
              name: typeof rec.name === "string" ? rec.name : "",
              mimeType:
                typeof rec.mimeType === "string"
                  ? rec.mimeType
                  : typeof rec.mime_type === "string"
                    ? rec.mime_type
                    : "",
              size: typeof rec.size === "number" && Number.isFinite(rec.size) ? rec.size : null,
            });
          }
          break;
        }
      }
      return;
    }
    for (const val of Object.values(rec)) {
      if (val && typeof val === "object") walk(val);
    }
  };

  walk(obj);
  return collected;
}

export function classifyAudiogenResourceLink(link: AudiogenResourceLink): "wav" | "dat" | null {
  let pathname = "";
  try {
    pathname = new URL(link.uri).pathname.toLowerCase();
  } catch {
    pathname = "";
  }
  const name = link.name.toLowerCase();
  const mime = link.mimeType.toLowerCase();
  if (
    pathname.endsWith(".wav") ||
    name.endsWith(".wav") ||
    mime.includes("audio/wav") ||
    mime.includes("audio/x-wav")
  ) {
    return "wav";
  }
  if (
    pathname.endsWith(".dat") ||
    name.endsWith(".dat") ||
    mime.includes("octet-stream") ||
    name.includes("dat")
  ) {
    return "dat";
  }
  return null;
}

export function isQuotaOrRateLimitError(errors: ReadonlyArray<string>): boolean {
  return QUOTA_OR_RATE_LIMIT_RE.test(errors.join(" "));
}

/**
 * Parses a cooldown target timestamp from Codex quota/rate-limit error text
 * (e.g. `try again at 2026-12-25T15:30:00Z`, `try again at 3:45 PM`, `try again in 15 minutes`).
 * Falls back to `nowMs + defaultCooldownMs` when no specific reset time can be extracted.
 */
export function parseRateLimitCooldownUntil(
  errorText: string,
  nowMs: number,
  defaultCooldownMs = DEFAULT_COOLDOWN_MS,
): number {
  const clamp = (targetMs: number): number =>
    Math.min(nowMs + MAX_COOLDOWN_MS, Math.max(nowMs + MIN_COOLDOWN_MS, targetMs));

  // 1. ISO-8601 timestamp after "try again at"
  const isoMatch = errorText.match(
    /try again at\s+(\d{4}-\d{2}-\d{2}[T\s]\d{2}:\d{2}(?::\d{2})?(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?)/i,
  );
  if (isoMatch?.[1]) {
    const parsed = Date.parse(isoMatch[1].replace(" ", "T"));
    if (Number.isFinite(parsed) && parsed > nowMs) {
      return clamp(parsed);
    }
  }

  // 2. Relative duration: "try again in N minutes/hours/seconds" or "retry after N s"
  const relMatch = errorText.match(
    /(?:try again in|retry[- ]after)\s+(\d+(?:\.\d+)?)\s*(seconds?|secs?|s|minutes?|mins?|m|hours?|hrs?|h)\b/i,
  );
  if (relMatch?.[1] && relMatch[2]) {
    const amount = Number(relMatch[1]);
    const unit = relMatch[2].toLowerCase();
    if (Number.isFinite(amount) && amount > 0) {
      const mult = unit.startsWith("h") ? 3_600_000 : unit.startsWith("m") ? 60_000 : 1_000;
      return clamp(nowMs + Math.round(amount * mult));
    }
  }

  // 3. Local clock time after "try again at": e.g. "3:45 PM" or "15:45"
  const clockMatch = errorText.match(/try again at\s+(\d{1,2}):(\d{2})(?:\s*(AM|PM))?/i);
  if (clockMatch?.[1] && clockMatch[2]) {
    let hour = Number(clockMatch[1]);
    const minute = Number(clockMatch[2]);
    const meridiem = clockMatch[3]?.toUpperCase();
    if (minute >= 0 && minute <= 59) {
      if (meridiem === "PM" && hour >= 1 && hour <= 11) hour += 12;
      if (meridiem === "AM" && hour === 12) hour = 0;
      if (hour >= 0 && hour <= 23) {
        const candidate = new Date(nowMs);
        candidate.setSeconds(0, 0);
        candidate.setHours(hour, minute, 0, 0);
        if (candidate.getTime() <= nowMs) {
          candidate.setDate(candidate.getDate() + 1);
        }
        return clamp(candidate.getTime());
      }
    }
  }

  return nowMs + defaultCooldownMs;
}

export function buildCodexAudiogenExecArgs(activeMcpServerNames: ReadonlyArray<string>): string[] {
  const args: string[] = [
    "exec",
    "--json",
    "--sandbox",
    "read-only",
    "--effort",
    "low",
    "--verbosity",
    "low",
    "--no-read-memories",
    "--no-subagents",
    "--web-search",
    "disabled",
    "--skip-git-repo-check",
    "-c",
    'approval_policy="never"',
    "-c",
    'plugins."audiogen@openai-curated-remote".enabled=true',
  ];
  for (const name of activeMcpServerNames) {
    args.push("-c", `mcp_servers.${formatCodexTomlConfigKey(name)}.enabled=false`);
  }
  args.push("-");
  return args;
}

export function buildCodexAudiogenPrompt(input: {
  readonly prompt: string;
  readonly seconds: number;
  readonly sections?: ReadonlyArray<CodexAudioGenSection> | undefined;
  readonly seed?: number | undefined;
  readonly extendStatePath?: string | undefined;
}): string {
  const guard = [
    "STRICT EXECUTION RULES:",
    "- You are generating studio sound effects (SFX), ambience, or pure instrumental soundtracks ONLY (never voiceovers, TTS, or speech synthesis).",
    "- Do NOT run any shell commands, scripts, curl/wget, network downloads, or file writes.",
    "- ONLY call `mcp__codex_apps__sound_generate_audio`, `mcp__codex_apps__sound_extend_audio`, or `mcp__codex_apps__sound_get_audio_result`.",
    "- If a sound tool returns status='pending', poll `sound_get_audio_result` (waiting as instructed) until completed or failed.",
    "- Never print, echo, or quote any signed download URLs in your final message.",
    "- In your final assistant message, output a concise JSON object summarizing status, tool_used, and task_id (no URLs).",
    "",
  ].join("\n");

  if (input.extendStatePath) {
    const payload: Record<string, unknown> = {
      source_state: input.extendStatePath,
      seconds: input.seconds,
      caption: { description: input.prompt },
    };
    if (input.sections && input.sections.length > 0) {
      payload.sections = input.sections;
    }
    if (input.seed !== undefined) {
      payload.seed = input.seed;
    }
    return (
      guard +
      "TASK: Call `sound_extend_audio` to continue the stereo sound effect/ambience/instrumental soundtrack from the existing signed continuation file. " +
      "Omit `voice_id` and `transcript`. Pass `source_state` as the exact absolute path below, poll `sound_get_audio_result` if pending until completed, and confirm WAV and .dat resource links are ready:\n" +
      JSON.stringify(payload, null, 2)
    );
  }

  const payload: Record<string, unknown> = {
    caption: { description: input.prompt },
    seconds: input.seconds,
  };
  if (input.sections && input.sections.length > 0) {
    payload.sections = input.sections;
  }
  if (input.seed !== undefined) {
    payload.seed = input.seed;
  }
  return (
    guard +
    "TASK: Call `sound_generate_audio` with the parameters below, poll `sound_get_audio_result` if pending until completed, " +
    "and ensure the completed result includes both the WAV and .dat resource links:\n" +
    JSON.stringify(payload, null, 2)
  );
}

export async function downloadVerifiedAudioBuffer(
  url: string,
  options?: {
    readonly fetchImpl?: typeof fetch | undefined;
    readonly timeoutMs?: number | undefined;
  },
): Promise<Buffer> {
  if (!validateSignedOaiDownloadUrl(url)) {
    throw new Error(
      "Refused audio download: URL failed strict HTTPS / *.oaiusercontent.com host validation",
    );
  }

  const fetchImpl = options?.fetchImpl ?? fetch;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options?.timeoutMs ?? 120_000);
  try {
    const response = await fetchImpl(url, {
      method: "GET",
      redirect: "manual",
      headers: { "User-Agent": "botvis-codex-audiogen/1.0" },
      signal: controller.signal,
    });
    if (response.status >= 300 && response.status < 400) {
      throw new Error(
        `Refused audio download: HTTP redirect (${response.status}) is strictly disabled for signed audio downloads`,
      );
    }
    if (response.status !== 200) {
      throw new Error(`Signed audio download failed with HTTP status ${response.status}`);
    }
    const arr = await response.arrayBuffer();
    if (arr.byteLength === 0) {
      throw new Error("Signed audio download returned an empty file");
    }
    if (arr.byteLength > MAX_DOWNLOAD_BYTES) {
      throw new Error(
        `Signed audio download exceeded max allowed size (${MAX_DOWNLOAD_BYTES} bytes)`,
      );
    }
    return Buffer.from(arr);
  } catch (err) {
    const msg =
      err instanceof Error ? scrubSignedOaiUrls(err.message) : "Signed audio download failed";
    throw new Error(msg, { cause: err });
  } finally {
    clearTimeout(timer);
  }
}

export function parseCodexExecJsonEvents(stdout: string): {
  readonly resourceLinks: AudiogenResourceLink[];
  readonly assistantMessages: string[];
  readonly toolEvents: string[];
  readonly codexErrors: string[];
} {
  const links: AudiogenResourceLink[] = [];
  const seenUris = new Set<string>();
  const assistantMessages: string[] = [];
  const toolEvents: string[] = [];
  const codexErrors: string[] = [];

  const pushLinks = (found: ReadonlyArray<AudiogenResourceLink>) => {
    for (const lnk of found) {
      if (!seenUris.has(lnk.uri)) {
        seenUris.add(lnk.uri);
        links.push(lnk);
      }
    }
  };

  for (const rawLine of stdout.split(/\r?\n/u)) {
    const line = rawLine.trim();
    if (!line) continue;
    let ev: Record<string, unknown>;
    try {
      const parsed = JSON.parse(line) as unknown;
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) continue;
      ev = parsed as Record<string, unknown>;
    } catch {
      continue;
    }

    const evType = typeof ev.type === "string" ? ev.type : "";
    if (evType === "error" && typeof ev.message === "string") {
      codexErrors.push(scrubSignedOaiUrls(ev.message));
    } else if (evType === "turn.failed") {
      const errObj =
        ev.error && typeof ev.error === "object" && !Array.isArray(ev.error)
          ? (ev.error as Record<string, unknown>)
          : null;
      if (errObj && typeof errObj.message === "string") {
        const msg = scrubSignedOaiUrls(errObj.message);
        if (!codexErrors.includes(msg)) codexErrors.push(msg);
      }
    }

    const item =
      ev.item && typeof ev.item === "object" && !Array.isArray(ev.item)
        ? (ev.item as Record<string, unknown>)
        : null;

    if (item && item.type === "mcp_tool_call") {
      const server = typeof item.server === "string" ? item.server : "";
      const tool = typeof item.tool === "string" ? item.tool : "";
      const status = typeof item.status === "string" ? item.status : "";
      if (server === "codex_apps" || tool.toLowerCase().includes("sound")) {
        toolEvents.push(`${server}:${tool}:${status}`);
        if (item.result !== undefined && item.result !== null) {
          pushLinks(extractAudiogenResourceLinks(item.result));
        }
      }
    } else if (ev.server === "codex_apps") {
      pushLinks(extractAudiogenResourceLinks(ev));
    }

    if (item && item.type === "agent_message" && typeof item.text === "string") {
      assistantMessages.push(scrubSignedOaiUrls(item.text));
    }
  }

  return {
    resourceLinks: links,
    assistantMessages,
    toolEvents,
    codexErrors,
  };
}

function defaultFindBinaryInPath(name: string): string | null {
  const pathEnv = process.env.PATH ?? "";
  // oxlint-disable-next-line t3code/no-global-process-runtime -- plain Node helper outside Effect runtime
  const isWin = process.platform === "win32";
  const exts = isWin ? [".exe", ".cmd", ".bat", ""] : [""];
  const dirs = pathEnv.split(NodePath.delimiter).filter(Boolean);
  for (const dir of dirs) {
    for (const ext of exts) {
      const candidate = NodePath.join(dir, `${name}${ext}`);
      try {
        NodeFS.accessSync(candidate, NodeFS.constants.X_OK);
        if (NodeFS.statSync(candidate).isFile()) return candidate;
      } catch {
        // continue
      }
    }
  }
  return null;
}

function expandHomePath(raw: string, homeDir: string): string {
  const trimmed = raw.trim();
  if (trimmed === "~") return homeDir;
  if (trimmed.startsWith("~/") || trimmed.startsWith("~\\")) {
    return NodePath.join(homeDir, trimmed.slice(2));
  }
  return trimmed;
}

function findAudiogenPluginVersions(codexHome: string): string[] {
  const root = NodePath.join(codexHome, "plugins", "cache", "openai-curated-remote", "audiogen");
  try {
    if (!NodeFS.existsSync(root)) return [];
    return NodeFS.readdirSync(root, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .toSorted();
  } catch {
    return [];
  }
}

function getFileMtimeMs(filePath: string): number {
  try {
    return NodeFS.statSync(filePath).mtimeMs;
  } catch {
    return 0;
  }
}

function defaultCheckLoginStatusSync(
  binaryPath: string,
  codexHome: string,
): CodexLoginStatusResult {
  try {
    const res = NodeChildProcess.spawnSync(binaryPath, ["login", "status"], {
      encoding: "utf8",
      timeout: 10_000,
      env: { ...process.env, CODEX_HOME: codexHome },
    });
    const output = `${res.stdout ?? ""}\n${res.stderr ?? ""}`.trim();
    return {
      ok: res.status === 0 && !res.error,
      output,
    };
  } catch (err) {
    return {
      ok: false,
      output: err instanceof Error ? err.message : String(err),
    };
  }
}

function defaultCheckLoginStatusAsync(
  binaryPath: string,
  codexHome: string,
): Promise<CodexLoginStatusResult> {
  return new Promise((resolve) => {
    const proc = NodeChildProcess.spawn(binaryPath, ["login", "status"], {
      env: { ...process.env, CODEX_HOME: codexHome },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    let settled = false;
    const finish = (ok: boolean, output: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ ok, output });
    };
    const timer = setTimeout(() => {
      proc.kill("SIGKILL");
      finish(false, "codex login status timed out");
    }, 10_000);
    proc.stdout.on("data", (chunk) => {
      stdout += String(chunk);
    });
    proc.stderr.on("data", (chunk) => {
      stderr += String(chunk);
    });
    proc.on("error", (err) => finish(false, err.message));
    proc.on("close", (code) => {
      const output = `${stdout}\n${stderr}`.trim();
      finish(code === 0, output);
    });
  });
}

function defaultRunCodexExec(input: {
  readonly binaryPath: string;
  readonly args: ReadonlyArray<string>;
  readonly codexHome: string;
  readonly prompt: string;
  readonly timeoutMs: number;
}): Promise<CodexExecResult> {
  return new Promise((resolve, reject) => {
    const proc = NodeChildProcess.spawn(input.binaryPath, [...input.args], {
      env: { ...process.env, CODEX_HOME: input.codexHome },
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    let timedOut = false;

    const timer = setTimeout(() => {
      timedOut = true;
      proc.kill("SIGKILL");
    }, input.timeoutMs);

    proc.stdout.on("data", (chunk) => {
      stdout += String(chunk);
    });
    proc.stderr.on("data", (chunk) => {
      stderr += String(chunk);
    });
    proc.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
    proc.on("close", (code) => {
      clearTimeout(timer);
      if (timedOut) {
        reject(new Error(`codex exec timed out after ${Math.round(input.timeoutMs / 1000)}s`));
        return;
      }
      resolve({
        exitCode: code ?? 1,
        stdout,
        stderr,
      });
    });

    proc.stdin.write(input.prompt, "utf8");
    proc.stdin.end();
  });
}

function defaultConvertWavToMp3(input: {
  readonly ffmpegBin: string;
  readonly wavPath: string;
  readonly mp3Path: string;
}): Promise<number> {
  return new Promise((resolve, reject) => {
    const proc = NodeChildProcess.spawn(
      input.ffmpegBin,
      ["-y", "-i", input.wavPath, "-codec:a", "libmp3lame", "-qscale:a", "2", input.mp3Path],
      { stdio: ["ignore", "ignore", "pipe"] },
    );
    let stderr = "";
    proc.stderr.on("data", (chunk) => {
      stderr += String(chunk);
    });
    proc.on("error", reject);
    proc.on("close", (code) => {
      if (code !== 0) {
        reject(
          new Error(`ffmpeg MP3 export failed (exit ${code}): ${stderr.trim().slice(0, 300)}`),
        );
        return;
      }
      try {
        resolve(NodeFS.statSync(input.mp3Path).size);
      } catch (err) {
        reject(err);
      }
    });
  });
}

function isChatGptSubscriptionLogin(res: CodexLoginStatusResult): boolean {
  if (!res.ok) return false;
  if (NON_CHATGPT_LOGIN_RE.test(res.output)) return false;
  return CHATGPT_LOGIN_OK_RE.test(res.output);
}

interface LoginProbeCacheEntry {
  readonly result: CodexLoginStatusResult;
  readonly checkedAtMs: number;
  readonly authMtimeMs: number;
}

interface CooldownEntry {
  readonly untilMs: number;
  readonly reason: string;
}

export class CodexAudioGenService {
  private readonly cp: BotvisControlPlane;
  private readonly homeDir: string;
  private readonly now: () => Date;
  private readonly loginCacheTtlMs: number;
  private readonly defaultCooldownMs: number;
  private readonly findCodexBinary: () => string | null;
  private readonly findFfmpegBinary: () => string | null;
  private readonly checkLoginStatusSync: (
    binaryPath: string,
    codexHome: string,
  ) => CodexLoginStatusResult;
  private readonly checkLoginStatusAsync: (
    binaryPath: string,
    codexHome: string,
  ) => Promise<CodexLoginStatusResult>;
  private readonly runCodexExec: NonNullable<CodexAudioGenServiceDeps["runCodexExec"]>;
  private readonly fetchImpl: typeof fetch;
  private readonly convertWavToMp3: NonNullable<CodexAudioGenServiceDeps["convertWavToMp3"]>;

  private providerInstancesSnapshot: Record<string, unknown> | null = null;
  private readonly loginCache = new Map<string, LoginProbeCacheEntry>();
  private readonly cooldowns = new Map<string, CooldownEntry>();
  private roundRobinCursor = 0;

  constructor(cp: BotvisControlPlane, deps: CodexAudioGenServiceDeps = {}) {
    this.cp = cp;
    this.homeDir = deps.homeDir ?? NodeOS.homedir();
    this.now = deps.now ?? (() => cp.nowDate());
    this.loginCacheTtlMs = deps.loginCacheTtlMs ?? DEFAULT_LOGIN_CACHE_TTL_MS;
    this.defaultCooldownMs = deps.defaultCooldownMs ?? DEFAULT_COOLDOWN_MS;
    this.findCodexBinary = deps.findCodexBinary ?? (() => defaultFindBinaryInPath("codex"));
    this.findFfmpegBinary = deps.findFfmpegBinary ?? (() => defaultFindBinaryInPath("ffmpeg"));
    this.checkLoginStatusSync = deps.checkLoginStatusSync ?? defaultCheckLoginStatusSync;
    this.checkLoginStatusAsync =
      deps.checkLoginStatusAsync ??
      (deps.checkLoginStatusSync
        ? async (bin, home) => deps.checkLoginStatusSync!(bin, home)
        : defaultCheckLoginStatusAsync);
    this.runCodexExec = deps.runCodexExec ?? defaultRunCodexExec;
    this.fetchImpl = deps.fetchImpl ?? fetch;
    this.convertWavToMp3 = deps.convertWavToMp3 ?? defaultConvertWavToMp3;
  }

  getSettings(): CodexAudioGenSettings {
    const raw = this.cp.store.getMeta(META_CODEX_AUDIOGEN_SETTINGS_KEY);
    if (!raw) {
      return { enabled: true, updatedAt: null };
    }
    try {
      const parsed = JSON.parse(raw) as Partial<CodexAudioGenSettings>;
      return {
        enabled: parsed.enabled !== false,
        updatedAt: typeof parsed.updatedAt === "string" ? parsed.updatedAt : null,
      };
    } catch {
      return { enabled: true, updatedAt: null };
    }
  }

  setEnabled(enabled: boolean): CodexAudioGenSettings {
    const next: CodexAudioGenSettings = {
      enabled: Boolean(enabled),
      updatedAt: this.now().toISOString(),
    };
    this.cp.store.setMeta(META_CODEX_AUDIOGEN_SETTINGS_KEY, JSON.stringify(next));
    this.cp.publishDomainEvent("system", "codex-audiogen", "connector.updated", {
      connectorId: "official:audio.sfx",
      enabled: next.enabled,
      updatedAt: next.updatedAt,
    });
    return next;
  }

  updateProviderInstances(providerInstances: Record<string, unknown> | null | undefined): void {
    this.providerInstancesSnapshot =
      providerInstances && typeof providerInstances === "object" ? { ...providerInstances } : null;
  }

  clearLoginCache(): void {
    this.loginCache.clear();
  }

  getCooldownUntil(instanceId: string): number | null {
    const entry = this.cooldowns.get(instanceId);
    if (!entry) return null;
    if (entry.untilMs <= this.now().getTime()) {
      this.cooldowns.delete(instanceId);
      return null;
    }
    return entry.untilMs;
  }

  private resolveProviderInstances(
    override?: Record<string, unknown> | null,
  ): Record<string, unknown> {
    if (override !== undefined) {
      return override ?? {};
    }
    if (this.providerInstancesSnapshot !== null) {
      return this.providerInstancesSnapshot;
    }
    // Never read host ~/.botvis/userdata/settings.json inside automated tests unless explicitly provided.
    if (process.env.VITEST) {
      return {};
    }
    try {
      const settingsPath = NodePath.join(this.homeDir, ".botvis", "userdata", "settings.json");
      if (!NodeFS.existsSync(settingsPath)) return {};
      const parsed = JSON.parse(NodeFS.readFileSync(settingsPath, "utf8")) as {
        providerInstances?: Record<string, unknown>;
      };
      return parsed.providerInstances && typeof parsed.providerInstances === "object"
        ? parsed.providerInstances
        : {};
    } catch {
      return {};
    }
  }

  private getCachedLoginStatusSync(
    binaryPath: string,
    codexHome: string,
    forceRefresh: boolean,
  ): CodexLoginStatusResult {
    const cacheKey = `${binaryPath}::${codexHome}`;
    const authMtimeMs = getFileMtimeMs(NodePath.join(codexHome, "auth.json"));
    const nowMs = this.now().getTime();
    if (!forceRefresh) {
      const cached = this.loginCache.get(cacheKey);
      if (
        cached &&
        nowMs - cached.checkedAtMs < this.loginCacheTtlMs &&
        cached.authMtimeMs === authMtimeMs
      ) {
        return cached.result;
      }
    }
    const result = this.checkLoginStatusSync(binaryPath, codexHome);
    this.loginCache.set(cacheKey, { result, checkedAtMs: nowMs, authMtimeMs });
    return result;
  }

  private async getCachedLoginStatusAsync(
    binaryPath: string,
    codexHome: string,
    forceRefresh: boolean,
  ): Promise<CodexLoginStatusResult> {
    const cacheKey = `${binaryPath}::${codexHome}`;
    const authMtimeMs = getFileMtimeMs(NodePath.join(codexHome, "auth.json"));
    const nowMs = this.now().getTime();
    if (!forceRefresh) {
      const cached = this.loginCache.get(cacheKey);
      if (
        cached &&
        nowMs - cached.checkedAtMs < this.loginCacheTtlMs &&
        cached.authMtimeMs === authMtimeMs
      ) {
        return cached.result;
      }
    }
    const result = await this.checkLoginStatusAsync(binaryPath, codexHome);
    this.loginCache.set(cacheKey, { result, checkedAtMs: nowMs, authMtimeMs });
    return result;
  }

  private filterPreLoginCandidates(providerInstances: Record<string, unknown>): {
    readonly codexAvailable: boolean;
    readonly ffmpegAvailable: boolean;
    readonly totalCodexInstances: number;
    readonly candidates: ResolvedEligibleCodexAccount[];
    readonly excluded: CodexAudioGenExcludedAccount[];
  } {
    const defaultCodexBin = this.findCodexBinary();
    const ffmpegAvailable = Boolean(this.findFfmpegBinary());
    const candidates: ResolvedEligibleCodexAccount[] = [];
    const excluded: CodexAudioGenExcludedAccount[] = [];
    const seenHomes = new Set<string>();
    let totalCodexInstances = 0;

    for (const [instanceId, raw] of Object.entries(providerInstances)) {
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
      const inst = raw as Record<string, unknown>;
      if (inst.driver !== "codex") continue;
      if (inst.removed === true) continue;
      totalCodexInstances += 1;

      const cfg =
        inst.config && typeof inst.config === "object" && !Array.isArray(inst.config)
          ? (inst.config as Record<string, unknown>)
          : {};

      if (inst.enabled === false || cfg.enabled === false) {
        excluded.push({ instanceId, reason: "disabled" });
        continue;
      }

      if (instanceId.toLowerCase() === "codex_botvis_official") {
        excluded.push({ instanceId, reason: "botvis_official_proxy" });
        continue;
      }

      const setupMode = typeof cfg.setupMode === "string" ? cfg.setupMode.trim() : "";
      if (setupMode !== "existing") {
        excluded.push({ instanceId, reason: "unsupported_setup_mode" });
        continue;
      }

      const relayProvider = typeof cfg.relayProvider === "string" ? cfg.relayProvider.trim() : "";
      if (relayProvider.length > 0) {
        excluded.push({ instanceId, reason: "third_party_relay_provider" });
        continue;
      }

      const apiBaseUrl = typeof cfg.apiBaseUrl === "string" ? cfg.apiBaseUrl.trim() : "";
      if (apiBaseUrl.length > 0 && !isOfficialOpenAiBaseUrl(apiBaseUrl)) {
        excluded.push({ instanceId, reason: "custom_api_base_url" });
        continue;
      }

      const authMode = typeof cfg.authMode === "string" ? cfg.authMode.trim().toLowerCase() : "";
      if (authMode === "apikey" || authMode === "api_key" || authMode === "bedrock") {
        excluded.push({ instanceId, reason: "api_key_auth_mode" });
        continue;
      }

      // Check instance environment variables for third-party base URL overrides
      if (Array.isArray(inst.environment)) {
        let envRelay = false;
        for (const envEntry of inst.environment) {
          if (!envEntry || typeof envEntry !== "object") continue;
          const rec = envEntry as Record<string, unknown>;
          const name = typeof rec.name === "string" ? rec.name.trim().toUpperCase() : "";
          const val = typeof rec.value === "string" ? rec.value.trim() : "";
          if (
            (name === "OPENAI_BASE_URL" || name === "OPENAI_API_BASE") &&
            val.length > 0 &&
            !isOfficialOpenAiBaseUrl(val)
          ) {
            envRelay = true;
            break;
          }
        }
        if (envRelay) {
          excluded.push({ instanceId, reason: "third_party_env_base_url" });
          continue;
        }
      }

      const rawHomePath =
        (typeof cfg.shadowHomePath === "string" && cfg.shadowHomePath.trim()) ||
        (typeof cfg.homePath === "string" && cfg.homePath.trim()) ||
        (typeof inst.codexHome === "string" && inst.codexHome.trim()) ||
        NodePath.join(this.homeDir, ".codex");
      const codexHome = NodePath.resolve(expandHomePath(rawHomePath, this.homeDir));

      let dirExists = false;
      try {
        dirExists = NodeFS.existsSync(codexHome) && NodeFS.statSync(codexHome).isDirectory();
      } catch {
        dirExists = false;
      }
      if (!dirExists) {
        excluded.push({ instanceId, reason: "missing_codex_home" });
        continue;
      }

      if (seenHomes.has(codexHome)) {
        excluded.push({ instanceId, reason: "duplicate_codex_home" });
        continue;
      }

      // Inspect <CODEX_HOME>/config.toml for third-party relays, API key auth, and MCP servers
      let tomlInfo: CodexConfigTomlInspection = {
        isRelay: false,
        isApiKeyAuth: false,
        relayReasons: [],
        activeMcpServerNames: [],
        audiogenPluginEnabled: null,
      };
      const configTomlPath = NodePath.join(codexHome, "config.toml");
      if (NodeFS.existsSync(configTomlPath)) {
        try {
          const rawToml = NodeFS.readFileSync(configTomlPath, "utf8");
          tomlInfo = inspectCodexConfigToml(rawToml);
        } catch {
          // If config.toml is unreadable, continue with safe defaults
        }
      }

      if (tomlInfo.isRelay) {
        excluded.push({ instanceId, reason: "third_party_relay_config_toml" });
        continue;
      }
      if (tomlInfo.isApiKeyAuth) {
        excluded.push({ instanceId, reason: "api_key_auth_config_toml" });
        continue;
      }

      // Verify audiogen@openai-curated-remote plugin is cached or explicitly enabled
      const pluginVersions = findAudiogenPluginVersions(codexHome);
      if (pluginVersions.length === 0 && tomlInfo.audiogenPluginEnabled !== true) {
        excluded.push({ instanceId, reason: "audiogen_plugin_missing" });
        continue;
      }

      const configuredBin = typeof cfg.binaryPath === "string" ? cfg.binaryPath.trim() : "";
      const binaryPath =
        configuredBin && configuredBin !== "codex"
          ? expandHomePath(configuredBin, this.homeDir)
          : defaultCodexBin;
      if (!binaryPath) {
        excluded.push({ instanceId, reason: "codex_binary_not_found" });
        continue;
      }

      seenHomes.add(codexHome);
      const displayName =
        typeof inst.displayName === "string" && inst.displayName.trim()
          ? inst.displayName.trim()
          : instanceId;
      candidates.push({
        instanceId,
        displayName,
        homeLabel: NodePath.basename(codexHome) || ".codex",
        codexHome,
        binaryPath,
        pluginVersions,
        activeMcpServerNames: tomlInfo.activeMcpServerNames,
      });
    }

    return {
      codexAvailable: Boolean(defaultCodexBin) || candidates.length > 0,
      ffmpegAvailable,
      totalCodexInstances,
      candidates,
      excluded,
    };
  }

  discoverAccounts(
    providerInstances?: Record<string, unknown> | null,
    options?: { readonly forceRefresh?: boolean | undefined },
  ): CodexAudioGenDiscoveryResult {
    const resolved = this.resolveProviderInstances(providerInstances);
    const pre = this.filterPreLoginCandidates(resolved);
    const eligible: ResolvedEligibleCodexAccount[] = [];
    const excluded = [...pre.excluded];

    for (const candidate of pre.candidates) {
      const login = this.getCachedLoginStatusSync(
        candidate.binaryPath,
        candidate.codexHome,
        Boolean(options?.forceRefresh),
      );
      if (!isChatGptSubscriptionLogin(login)) {
        excluded.push({
          instanceId: candidate.instanceId,
          reason: NON_CHATGPT_LOGIN_RE.test(login.output)
            ? "non_chatgpt_auth"
            : "login_status_unverified",
        });
        continue;
      }
      eligible.push(candidate);
    }

    return {
      codexAvailable: pre.codexAvailable,
      ffmpegAvailable: pre.ffmpegAvailable,
      totalCodexInstances: pre.totalCodexInstances,
      eligible,
      excluded,
    };
  }

  async discoverAccountsAsync(
    providerInstances?: Record<string, unknown> | null,
    options?: { readonly forceRefresh?: boolean | undefined },
  ): Promise<CodexAudioGenDiscoveryResult> {
    const resolved = this.resolveProviderInstances(providerInstances);
    const pre = this.filterPreLoginCandidates(resolved);
    const eligible: ResolvedEligibleCodexAccount[] = [];
    const excluded = [...pre.excluded];

    const checks = await Promise.all(
      pre.candidates.map(async (candidate) => ({
        candidate,
        login: await this.getCachedLoginStatusAsync(
          candidate.binaryPath,
          candidate.codexHome,
          Boolean(options?.forceRefresh),
        ),
      })),
    );

    for (const { candidate, login } of checks) {
      if (!isChatGptSubscriptionLogin(login)) {
        excluded.push({
          instanceId: candidate.instanceId,
          reason: NON_CHATGPT_LOGIN_RE.test(login.output)
            ? "non_chatgpt_auth"
            : "login_status_unverified",
        });
        continue;
      }
      eligible.push(candidate);
    }

    return {
      codexAvailable: pre.codexAvailable,
      ffmpegAvailable: pre.ffmpegAvailable,
      totalCodexInstances: pre.totalCodexInstances,
      eligible,
      excluded,
    };
  }

  private buildStatusFromDiscovery(discovery: CodexAudioGenDiscoveryResult): CodexAudioGenStatus {
    const settings = this.getSettings();
    const checkedAt = this.now().toISOString();
    const accounts: CodexAudioGenAccountSummary[] = discovery.eligible.map((acc) => {
      const cdUntil = this.getCooldownUntil(acc.instanceId);
      return {
        instanceId: acc.instanceId,
        displayName: acc.displayName,
        homeLabel: acc.homeLabel,
        pluginVersions: [...acc.pluginVersions],
        cooldownUntil: cdUntil !== null ? new Date(cdUntil).toISOString() : null,
      };
    });
    const readyAccountCount = accounts.length;
    const active = settings.enabled && readyAccountCount > 0;

    let reason: string | null = null;
    if (!settings.enabled) {
      reason = "Manually disabled in Connectors settings.";
    } else if (!discovery.codexAvailable) {
      reason = "Codex CLI binary was not found in PATH.";
    } else if (readyAccountCount === 0) {
      reason =
        "Requires at least 1 enabled official non-relay ChatGPT Codex account with the audiogen@openai-curated-remote plugin ready.";
    }

    return {
      enabled: settings.enabled,
      active,
      codexAvailable: discovery.codexAvailable,
      ffmpegAvailable: discovery.ffmpegAvailable,
      readyAccountCount,
      totalCodexInstances: discovery.totalCodexInstances,
      accounts,
      reason,
      updatedAt: settings.updatedAt,
      checkedAt,
    };
  }

  getStatus(
    providerInstances?: Record<string, unknown> | null,
    options?: { readonly forceRefresh?: boolean | undefined },
  ): CodexAudioGenStatus {
    const discovery = this.discoverAccounts(providerInstances, options);
    return this.buildStatusFromDiscovery(discovery);
  }

  async refreshStatus(
    providerInstances?: Record<string, unknown> | null,
    options?: { readonly forceRefresh?: boolean | undefined },
  ): Promise<CodexAudioGenStatus> {
    if (providerInstances !== undefined) {
      this.updateProviderInstances(providerInstances);
    }
    const discovery = await this.discoverAccountsAsync(providerInstances, options);
    return this.buildStatusFromDiscovery(discovery);
  }

  isToolAvailable(providerInstances?: Record<string, unknown> | null): boolean {
    const settings = this.getSettings();
    if (!settings.enabled) return false;
    return this.discoverAccounts(providerInstances).eligible.length > 0;
  }

  private orderCandidateAccounts(
    eligible: ReadonlyArray<ResolvedEligibleCodexAccount>,
    preferredAccountId?: string,
  ): {
    readonly ordered: ResolvedEligibleCodexAccount[];
    readonly allCoolingDownUntil: number | null;
  } {
    const nowMs = this.now().getTime();
    const ready: ResolvedEligibleCodexAccount[] = [];
    const cooling: Array<{ account: ResolvedEligibleCodexAccount; untilMs: number }> = [];

    for (const acc of eligible) {
      const cd = this.getCooldownUntil(acc.instanceId);
      if (cd !== null && cd > nowMs) {
        cooling.push({ account: acc, untilMs: cd });
      } else {
        ready.push(acc);
      }
    }

    if (ready.length === 0) {
      cooling.sort((a, b) => a.untilMs - b.untilMs);
      return {
        ordered: [],
        allCoolingDownUntil: cooling[0]?.untilMs ?? null,
      };
    }

    const rotated: ResolvedEligibleCodexAccount[] = [];
    if (preferredAccountId) {
      const preferredIdx = ready.findIndex((a) => a.instanceId === preferredAccountId);
      if (preferredIdx >= 0) {
        rotated.push(ready[preferredIdx]!);
        for (let i = 0; i < ready.length; i += 1) {
          if (i !== preferredIdx) rotated.push(ready[i]!);
        }
        return { ordered: rotated, allCoolingDownUntil: null };
      }
    }

    const start = this.roundRobinCursor % ready.length;
    this.roundRobinCursor = (start + 1) % ready.length;
    for (let i = 0; i < ready.length; i += 1) {
      rotated.push(ready[(start + i) % ready.length]!);
    }
    return { ordered: rotated, allCoolingDownUntil: null };
  }

  async generateSound(
    input: CodexAudioGenGenerateInput,
    context: CodexAudioGenInvocationContext = {},
  ): Promise<CodexAudioGenGenerateResult> {
    const settings = this.getSettings();
    if (!settings.enabled) {
      throw new Error(
        "Built-in Codex AudioGen SFX connector is disabled. Enable it in Connectors (/connectors) and retry.",
      );
    }

    const prompt = input.prompt?.trim() ?? "";
    if (!prompt) {
      throw new Error(
        "Field 'prompt' is required to generate sound effects or instrumental audio.",
      );
    }

    const rawSeconds = input.seconds ?? 3.0;
    if (!Number.isFinite(rawSeconds) || rawSeconds < 0.5 || rawSeconds > 180) {
      throw new Error("Field 'seconds' must be a number between 0.5 and 180.");
    }
    const seconds = Math.round(rawSeconds * 10) / 10;

    let resolvedExtendPath: string | undefined;
    if (input.extendStatePath?.trim()) {
      resolvedExtendPath = NodePath.resolve(expandHomePath(input.extendStatePath, this.homeDir));
      if (!NodeFS.existsSync(resolvedExtendPath) || !NodeFS.statSync(resolvedExtendPath).isFile()) {
        throw new Error(`Continuation state file not found: ${resolvedExtendPath}`);
      }
    }

    let ffmpegBin: string | null = null;
    if (input.exportMp3) {
      ffmpegBin = this.findFfmpegBinary();
      if (!ffmpegBin) {
        throw new Error(
          "MP3 export was requested (exportMp3=true), but `ffmpeg` is not installed in PATH.",
        );
      }
    }

    const discovery = await this.discoverAccountsAsync(context.providerInstances);
    if (discovery.eligible.length === 0) {
      throw new Error(
        "No eligible official non-relay ChatGPT Codex account is available for Codex AudioGen SFX. " +
          "Sign in to at least one official ChatGPT Codex account (setupMode=existing, no custom relay base_url) with the audiogen@openai-curated-remote plugin cached.",
      );
    }

    const { ordered, allCoolingDownUntil } = this.orderCandidateAccounts(
      discovery.eligible,
      input.accountId?.trim() || undefined,
    );

    if (ordered.length === 0) {
      const nextIso = allCoolingDownUntil ? new Date(allCoolingDownUntil).toISOString() : "shortly";
      throw new Error(
        `All eligible official Codex accounts are currently in rate-limit cooldown. Earliest recovery: ${nextIso}.`,
      );
    }

    const agentPrompt = buildCodexAudiogenPrompt({
      prompt,
      seconds,
      sections: input.sections,
      seed: input.seed,
      extendStatePath: resolvedExtendPath,
    });
    const timeoutMs = input.timeoutMs ?? DEFAULT_EXEC_TIMEOUT_MS;

    const failoverAttempts: CodexAudioGenFailoverAttempt[] = [];
    let chosenAccount: ResolvedEligibleCodexAccount | null = null;
    let parsedEvents: ReturnType<typeof parseCodexExecJsonEvents> | null = null;
    let lastExitCode = 1;

    for (const account of ordered) {
      const args = buildCodexAudiogenExecArgs(account.activeMcpServerNames);
      let execResult: CodexExecResult;
      try {
        execResult = await this.runCodexExec({
          binaryPath: account.binaryPath,
          args,
          codexHome: account.codexHome,
          prompt: agentPrompt,
          timeoutMs,
        });
      } catch (err) {
        const msg = scrubSignedOaiUrls(err instanceof Error ? err.message : String(err));
        failoverAttempts.push({
          accountId: account.instanceId,
          accountLabel: `${account.displayName} (${account.homeLabel})`,
          error: msg,
          cooldownUntil: null,
        });
        if (isQuotaOrRateLimitError([msg])) {
          const untilMs = parseRateLimitCooldownUntil(
            msg,
            this.now().getTime(),
            this.defaultCooldownMs,
          );
          this.cooldowns.set(account.instanceId, { untilMs, reason: msg });
          failoverAttempts[failoverAttempts.length - 1] = {
            ...failoverAttempts[failoverAttempts.length - 1]!,
            cooldownUntil: new Date(untilMs).toISOString(),
          };
          continue;
        }
        throw new Error(`Codex AudioGen execution failed: ${msg}`, { cause: err });
      }

      lastExitCode = execResult.exitCode;
      const parsed = parseCodexExecJsonEvents(execResult.stdout);
      const stderrErrors =
        execResult.exitCode !== 0 && execResult.stderr.trim()
          ? [scrubSignedOaiUrls(execResult.stderr.trim().slice(0, 500))]
          : [];
      const allErrors = [...parsed.codexErrors, ...stderrErrors];

      const wavLink = parsed.resourceLinks.find((l) => classifyAudiogenResourceLink(l) === "wav");
      if (execResult.exitCode === 0 && parsed.codexErrors.length === 0 && wavLink) {
        chosenAccount = account;
        parsedEvents = parsed;
        break;
      }

      const errorSummary =
        allErrors[0] ??
        (execResult.exitCode !== 0
          ? `codex exec exited with status ${execResult.exitCode}`
          : "No verified WAV resource_link found in AudioGen response");

      if (isQuotaOrRateLimitError(allErrors)) {
        const untilMs = parseRateLimitCooldownUntil(
          allErrors.join(" "),
          this.now().getTime(),
          this.defaultCooldownMs,
        );
        this.cooldowns.set(account.instanceId, { untilMs, reason: errorSummary });
        failoverAttempts.push({
          accountId: account.instanceId,
          accountLabel: `${account.displayName} (${account.homeLabel})`,
          error: errorSummary,
          cooldownUntil: new Date(untilMs).toISOString(),
        });
        continue;
      }

      // If auth expired mid-flight, invalidate login cache for this account and try the next account
      if (NON_CHATGPT_LOGIN_RE.test(errorSummary)) {
        this.loginCache.delete(`${account.binaryPath}::${account.codexHome}`);
        failoverAttempts.push({
          accountId: account.instanceId,
          accountLabel: `${account.displayName} (${account.homeLabel})`,
          error: errorSummary,
          cooldownUntil: null,
        });
        continue;
      }

      failoverAttempts.push({
        accountId: account.instanceId,
        accountLabel: `${account.displayName} (${account.homeLabel})`,
        error: errorSummary,
        cooldownUntil: null,
      });
      throw new Error(`Codex AudioGen failed (${account.instanceId}): ${errorSummary}`);
    }

    if (!chosenAccount || !parsedEvents) {
      const lastErr =
        failoverAttempts[failoverAttempts.length - 1]?.error ?? `exit ${lastExitCode}`;
      throw new Error(
        `Codex AudioGen failed across ${failoverAttempts.length} eligible official Codex account(s): ${lastErr}`,
      );
    }

    const wavLink = parsedEvents.resourceLinks.find(
      (lnk) => classifyAudiogenResourceLink(lnk) === "wav",
    );
    const datLink = parsedEvents.resourceLinks.find(
      (lnk) => classifyAudiogenResourceLink(lnk) === "dat",
    );
    if (!wavLink) {
      throw new Error("Codex AudioGen completed without returning a verified WAV download link.");
    }

    const wavBuffer = await downloadVerifiedAudioBuffer(wavLink.uri, {
      fetchImpl: this.fetchImpl,
    });

    const assetId = `asset_${NodeCrypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
    const nowIso = this.now().toISOString();
    const displayTitle =
      input.title?.trim() || `SFX: ${prompt.length > 48 ? `${prompt.slice(0, 48)}…` : prompt}`;
    const assetsDir = this.cp.dataDirLayout.assetsDir;

    // Save optional .dat continuation state before asset record creation so path is recorded in metadata
    let stateFilePath: string | null = null;
    let datBytes = 0;
    if (input.saveState !== false && datLink) {
      const datBuffer = await downloadVerifiedAudioBuffer(datLink.uri, {
        fetchImpl: this.fetchImpl,
      });
      const destDat = input.saveStatePath?.trim()
        ? NodePath.resolve(expandHomePath(input.saveStatePath, this.homeDir))
        : NodePath.join(assetsDir, "codex-audiogen-states", `${assetId}.dat`);
      NodeFS.mkdirSync(NodePath.dirname(destDat), { recursive: true });
      const tmpDat = `${destDat}.part`;
      NodeFS.writeFileSync(tmpDat, datBuffer);
      NodeFS.renameSync(tmpDat, destDat);
      stateFilePath = destDat;
      datBytes = datBuffer.byteLength;
    }

    const savedWav = this.cp.store.assets.saveManagedFile(assetsDir, {
      assetId,
      kind: "audio",
      mimeType: "audio/wav",
      data: wavBuffer,
      originalFilename: `${assetId}.wav`,
      lifecycle: "saved",
    });

    // If explicit outputPath requested, also materialize a copy there
    if (input.outputPath?.trim()) {
      const destOut = NodePath.resolve(expandHomePath(input.outputPath, this.homeDir));
      NodeFS.mkdirSync(NodePath.dirname(destOut), { recursive: true });
      const tmpOut = `${destOut}.part`;
      NodeFS.writeFileSync(tmpOut, wavBuffer);
      NodeFS.renameSync(tmpOut, destOut);
    }

    const accountLabel = `${chosenAccount.displayName} (${chosenAccount.homeLabel})`;

    let wavRecord = this.cp.store.assets.createAsset({
      id: assetId,
      title: displayTitle,
      kind: "audio",
      status: "draft",
      lifecycle: "saved",
      expiresAt: null,
      savedAt: nowIso,
      mimeType: "audio/wav",
      botId: context.botId ?? null,
      conversationId: context.conversationId ?? null,
      messageId: context.messageId ?? null,
      runId: context.runId ?? null,
      parentAssetId: input.parentAssetId ?? null,
      capabilityCode: "audio.sfx",
      modelCode: "codex-audiogen",
      sourceUrl: null,
      localPath: savedWav.localPath,
      relativePath: savedWav.relativePath,
      byteSize: savedWav.byteSize,
      sha256: savedWav.sha256,
      tags: ["audio.sfx", "codex-audiogen", "sfx", "wav"],
      metadata: {
        engine: "codex-audiogen",
        prompt,
        seconds,
        sampleRate: 48000,
        channels: 2,
        chargedCredits: 0,
        accountId: chosenAccount.instanceId,
        accountLabel,
        ...(input.seed !== undefined ? { seed: input.seed } : {}),
        ...(input.sections && input.sections.length > 0 ? { sections: input.sections } : {}),
        ...(resolvedExtendPath ? { extendedFrom: resolvedExtendPath } : {}),
        ...(stateFilePath ? { stateFilePath } : {}),
      },
    });
    wavRecord = syncSavedBotAssetToHub(this.cp, wavRecord);
    this.cp.publishDomainEvent("asset", wavRecord.id, "asset.created", { asset: wavRecord });

    const registeredAssets: BotAssetRecord[] = [wavRecord];
    let mp3Path: string | null = null;
    let mp3Bytes = 0;
    let mp3AssetId: string | null = null;
    let mp3HubAssetId: string | null = null;

    if (input.exportMp3 && ffmpegBin) {
      const mp3Id = `asset_${NodeCrypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
      const tmpMp3Path = NodePath.join(NodePath.dirname(savedWav.localPath), `${mp3Id}.tmp.mp3`);
      try {
        await this.convertWavToMp3({
          ffmpegBin,
          wavPath: savedWav.localPath,
          mp3Path: tmpMp3Path,
        });
        const mp3Buffer = NodeFS.readFileSync(tmpMp3Path);
        const savedMp3 = this.cp.store.assets.saveManagedFile(assetsDir, {
          assetId: mp3Id,
          kind: "audio",
          mimeType: "audio/mpeg",
          data: mp3Buffer,
          originalFilename: `${mp3Id}.mp3`,
          lifecycle: "saved",
        });

        let mp3Record = this.cp.store.assets.createAsset({
          id: mp3Id,
          title: `${displayTitle} (MP3)`,
          kind: "audio",
          status: "draft",
          lifecycle: "saved",
          expiresAt: null,
          savedAt: nowIso,
          mimeType: "audio/mpeg",
          botId: context.botId ?? null,
          conversationId: context.conversationId ?? null,
          messageId: context.messageId ?? null,
          runId: context.runId ?? null,
          parentAssetId: wavRecord.id,
          capabilityCode: "audio.sfx",
          modelCode: "codex-audiogen",
          sourceUrl: null,
          localPath: savedMp3.localPath,
          relativePath: savedMp3.relativePath,
          byteSize: savedMp3.byteSize,
          sha256: savedMp3.sha256,
          tags: ["audio.sfx", "codex-audiogen", "sfx", "mp3"],
          metadata: {
            engine: "codex-audiogen",
            prompt,
            seconds,
            format: "mp3",
            chargedCredits: 0,
            accountId: chosenAccount.instanceId,
            accountLabel,
            parentWavAssetId: wavRecord.id,
            ...(stateFilePath ? { stateFilePath } : {}),
          },
        });
        mp3Record = syncSavedBotAssetToHub(this.cp, mp3Record);
        this.cp.publishDomainEvent("asset", mp3Record.id, "asset.created", { asset: mp3Record });
        registeredAssets.push(mp3Record);
        mp3Path = savedMp3.localPath;
        mp3Bytes = savedMp3.byteSize;
        mp3AssetId = mp3Record.id;
        mp3HubAssetId = mp3Record.hubAssetId;

        if (input.outputPath?.trim()) {
          const outWavResolved = NodePath.resolve(expandHomePath(input.outputPath, this.homeDir));
          const parsedOut = NodePath.parse(outWavResolved);
          const outMp3 = NodePath.join(parsedOut.dir, `${parsedOut.name}.mp3`);
          NodeFS.writeFileSync(outMp3, mp3Buffer);
        }
      } finally {
        try {
          if (NodeFS.existsSync(tmpMp3Path)) NodeFS.unlinkSync(tmpMp3Path);
        } catch {
          // ignore cleanup failure
        }
      }
    }

    return {
      ok: true,
      capability: "audio.sfx",
      engine: "codex-audiogen",
      chargedCredits: 0,
      accountId: chosenAccount.instanceId,
      accountLabel,
      durationSeconds: seconds,
      sampleRate: 48000,
      channels: 2,
      wavPath: savedWav.localPath,
      wavBytes: savedWav.byteSize,
      wavAssetId: wavRecord.id,
      hubAssetId: wavRecord.hubAssetId,
      stateFilePath,
      datBytes,
      datAvailable: Boolean(datLink),
      mp3Path,
      mp3Bytes,
      mp3AssetId,
      mp3HubAssetId,
      extendedFrom: resolvedExtendPath ?? null,
      registeredAssets,
      failoverAttempts,
      toolEvents: parsedEvents.toolEvents,
      summary: parsedEvents.assistantMessages[parsedEvents.assistantMessages.length - 1] ?? "",
    };
  }
}
