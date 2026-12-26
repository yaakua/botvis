// @effect-diagnostics nodeBuiltinImport:off globalDate:off extendsNativeError:off globalTimers:off
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import type {
  AppAnalyticsRange,
  AppArchValue,
  AppDiagnosticIncidentSummary,
  AppDiagnosticPreviewSnapshot,
  AppDiagnosticReceiptRecord,
  AppDiagnosticSubmitPayload,
  AppErrorCategory,
  AppErrorCode,
  AppErrorComponent,
  AppErrorSource,
  AppIssueSeverity,
  AppIssueStatus,
  BotStoreDeveloperCenterMeta,
  ControlledDependencyName,
  DeveloperAppAnalyticsResponse,
  DeveloperErrorReportSample,
  DeveloperIssueDetailResponse,
  DeveloperIssuePatchInput,
  DeveloperIssuesListResponse,
  DeveloperOverviewResponse,
  DiagnosticDependencyItem,
  IssueResolutionCode,
} from "@botvis/contracts";
import {
  DEV_CENTER_MAX_LOG_TAIL_BYTES,
  DEV_CENTER_MAX_LOG_TAIL_LINES,
  DEV_CENTER_MAX_REQUEST_BYTES,
  DEV_CENTER_MAX_USER_NOTE_CHARS,
} from "@botvis/contracts";
import serverPackageJson from "../../../apps/server/package.json" with { type: "json" };
import { detectAppOsValue } from "./appTelemetryService.ts";
import { listInstalledBotPacks } from "./botPackEngine.ts";
import { ConflictError, NotFoundError, ValidationError } from "./errors.ts";
import type { BotvisControlPlane } from "./runtime.ts";

const META_RECEIPTS_KEY = "botvis.app_diagnostics.receipts.v1";
const PREVIEW_TTL_MS = 10 * 60 * 1000;
const DETAIL_RETENTION_DAYS = 30;
const RECEIPT_RETENTION_DAYS = 90;
const MAX_INCIDENTS = 200;
const REQUEST_TIMEOUT_MS = 15_000;

interface StoredIncident {
  readonly incidentRef: string;
  readonly threadId: string | null;
  readonly botId: string | null;
  readonly packInstanceId: string | null;
  readonly listingId: string | null;
  readonly slug: string | null;
  readonly appName: string | null;
  readonly appVersion: string | null;
  readonly systemId: string | null;
  readonly source: AppErrorSource;
  readonly component: AppErrorComponent;
  readonly category: AppErrorCategory;
  readonly code: AppErrorCode;
  readonly occurredAt: string;
  readonly logBufferSnapshot: string;
  readonly dependenciesSnapshot: ReadonlyArray<DiagnosticDependencyItem>;
  readonly recoveryAction: AppDiagnosticIncidentSummary["recoveryAction"];
}

interface StoredPreviewRecord {
  readonly snapshot: AppDiagnosticPreviewSnapshot;
  readonly principalSubject: string;
  readonly accountUserId: string | null;
  readonly expiresAtMs: number;
}

interface StoredReceiptMeta extends AppDiagnosticReceiptRecord {
  readonly vaultSecretName: string;
}

export class DiagnosticServiceError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = "DiagnosticServiceError";
    this.status = status;
    this.code = code;
  }
}

function detectArch(): AppArchValue {
  // oxlint-disable-next-line t3code/no-global-process-runtime -- synchronous local architecture tag for diagnostic payloads
  const arch = process.arch;
  if (arch === "arm64") return "arm64";
  if (arch === "x64") return "x64";
  return "other";
}

function normalizeControlledDepName(raw: string): ControlledDependencyName {
  const lower = raw.trim().toLowerCase();
  switch (lower) {
    case "node":
    case "nodejs":
      return "node";
    case "npm":
      return "npm";
    case "pnpm":
      return "pnpm";
    case "bun":
      return "bun";
    case "python":
    case "python3":
      return "python";
    case "uv":
      return "uv";
    case "ffmpeg":
      return "ffmpeg";
    case "git":
      return "git";
    case "docker":
      return "docker";
    case "ego-browser":
    case "ego-lite":
      return "ego-browser";
    case "playwright":
      return "playwright";
    default:
      return "other";
  }
}

/**
 * Strict diagnostic sanitizer (Spec §6.2):
 * NEVER retains tail filenames, secret slot names, query strings, cookie values,
 * SQL table/column clauses, emails, phone numbers, private IPs, or findings/original strings.
 */
export function sanitizeDiagnosticText(
  raw: string,
  options: {
    readonly maxChars?: number;
    readonly maxLines?: number;
    readonly maxBytes?: number;
    readonly privatePaths?: ReadonlyArray<string>;
  } = {},
): { readonly text: string; readonly redactedCount: number; readonly omittedReasons: string[] } {
  if (!raw) return { text: "", redactedCount: 0, omittedReasons: [] };
  let out = raw;
  let redactedCount = 0;
  const reasons = new Set<string>();

  const replaceWith = (re: RegExp, replacement: string, reason: string) => {
    out = out.replace(re, () => {
      redactedCount += 1;
      reasons.add(reason);
      return replacement;
    });
  };

  // 1. Registered workspace/project/dataDir absolute paths
  for (const p of options.privatePaths ?? []) {
    if (p && p.length >= 4 && out.includes(p)) {
      out = out.split(p).join("[REDACTED_WORKSPACE]");
      redactedCount += 1;
      reasons.add("workspace_paths_redacted");
    }
  }

  // 2. macOS / Linux / Windows personal paths (including Unicode/CJK usernames; NO tail filename kept!)
  replaceWith(/\/(?:Users|home)\/[^\s"'`),;:\]]+/gu, "[REDACTED_PATH]", "personal_paths_redacted");
  replaceWith(/[A-Za-z]:\\Users\\[^\s"'`),;:\]]+/gu, "[REDACTED_PATH]", "personal_paths_redacted");

  // 3. Headers & Cookies (whole value removed)
  replaceWith(/(?:^|\b)((?:Set-)?Cookie)\s*:\s*[^\r\n]*/giu, "$1: [REDACTED]", "cookies_redacted");
  replaceWith(
    /(?:^|\b)(Authorization|Proxy-Authorization|X-Api-Key|X-Botvis-Report-Token)\s*:\s*[^\r\n]*/giu,
    "$1: [REDACTED]",
    "auth_headers_redacted",
  );

  // 4. secret:// URIs (slot name redacted too!)
  replaceWith(/secret:\/\/[^\s"'`),;]+/giu, "secret://[REDACTED]", "secret_refs_redacted");

  // 5. Common API tokens, JWTs & Bearer strings
  replaceWith(/\bBearer\s+[A-Za-z0-9._~+/-]+=*/giu, "Bearer [REDACTED]", "tokens_redacted");
  replaceWith(/\bsk-[A-Za-z0-9_-]{12,}\b/gu, "[REDACTED_TOKEN]", "tokens_redacted");
  replaceWith(/\bgh[pousr]_[A-Za-z0-9]{12,}\b/gu, "[REDACTED_TOKEN]", "tokens_redacted");
  replaceWith(/\bxox[baprs]-[A-Za-z0-9-]{12,}\b/gu, "[REDACTED_TOKEN]", "tokens_redacted");
  replaceWith(
    /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/gu,
    "[REDACTED_JWT]",
    "tokens_redacted",
  );

  // 6. Full URLs -> strip query/signed params & redact private/LAN addresses
  out = out.replace(/https?:\/\/[^\s"'`),<>]+/giu, (rawUrl) => {
    redactedCount += 1;
    try {
      const parsed = new URL(rawUrl);
      const host = parsed.hostname.toLowerCase();
      const isPrivate =
        host === "localhost" ||
        host === "127.0.0.1" ||
        host === "0.0.0.0" ||
        host === "::1" ||
        host.startsWith("192.168.") ||
        host.startsWith("10.") ||
        /^172\.(?:1[6-9]|2\d|3[01])\./u.test(host) ||
        host.endsWith(".local") ||
        host.endsWith(".internal") ||
        host.endsWith(".lan");
      if (isPrivate) {
        reasons.add("internal_urls_redacted");
        return "[REDACTED_INTERNAL_URL]";
      }
      reasons.add("urls_redacted");
      return "[REDACTED_URL]";
    } catch {
      reasons.add("urls_redacted");
      return "[REDACTED_URL]";
    }
  });

  // 7. Standalone private IPv4 addresses
  replaceWith(
    /\b(?:127\.\d{1,3}\.\d{1,3}\.\d{1,3}|10\.\d{1,3}\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3})\b/gu,
    "[REDACTED_IP]",
    "internal_ips_redacted",
  );

  // 8. Emails & phone numbers
  replaceWith(
    /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/gu,
    "[REDACTED_EMAIL]",
    "emails_redacted",
  );
  replaceWith(/(?:\+?\d[\d\s-]{8,}\d)/gu, "[REDACTED_PHONE]", "phone_numbers_redacted");

  // 9. SQL statements / business table or column identifiers
  out = out
    .split(/\r?\n/u)
    .map((line) => {
      if (
        /\b(?:SELECT\s+.+\s+FROM|INSERT\s+INTO|UPDATE\s+\w+\s+SET|CREATE\s+TABLE|ALTER\s+TABLE)\b/iu.test(
          line,
        )
      ) {
        redactedCount += 1;
        reasons.add("sql_identifiers_redacted");
        return "[REDACTED_SQL_LINE]";
      }
      return line;
    })
    .join("\n");

  if (options.maxLines && options.maxLines > 0) {
    const lines = out.split(/\r?\n/u);
    if (lines.length > options.maxLines) {
      out = lines.slice(-options.maxLines).join("\n");
      reasons.add("log_lines_trimmed_to_80");
    }
  }

  if (options.maxChars && out.length > options.maxChars) {
    out = out.slice(0, options.maxChars);
    reasons.add("note_chars_trimmed");
  }

  if (options.maxBytes && Buffer.byteLength(out, "utf8") > options.maxBytes) {
    // Trim cleanly from oldest lines/bytes without breaking UTF-8
    const lines = out.split(/\r?\n/u);
    while (lines.length > 0 && Buffer.byteLength(lines.join("\n"), "utf8") > options.maxBytes) {
      lines.shift();
    }
    out = lines.join("\n");
    if (Buffer.byteLength(out, "utf8") > options.maxBytes) {
      const buf = Buffer.from(out, "utf8").subarray(0, options.maxBytes);
      out = buf.toString("utf8");
    }
    reasons.add("log_bytes_trimmed_to_16k");
  }

  return { text: out, redactedCount, omittedReasons: [...reasons] };
}

function readSystemLogTailSnapshot(logFilePath: string | null | undefined): string {
  if (!logFilePath) return "";
  try {
    if (!NodeFS.existsSync(logFilePath)) return "";
    const content = NodeFS.readFileSync(logFilePath, "utf8");
    const lines = content.split(/\r?\n/u).slice(-DEV_CENTER_MAX_LOG_TAIL_LINES);
    return lines.join("\n").slice(-DEV_CENTER_MAX_LOG_TAIL_BYTES);
  } catch {
    return "";
  }
}

export class BotvisAppDiagnosticsService {
  private readonly cp: BotvisControlPlane;
  private readonly incidents: StoredIncident[] = [];
  private readonly previews = new Map<string, StoredPreviewRecord>();
  private readonly confirmInFlight = new Map<string, Promise<AppDiagnosticReceiptRecord>>();
  private isRemoteEnvironmentHint = false;

  constructor(cp: BotvisControlPlane) {
    this.cp = cp;
  }

  setIsRemoteEnvironment(isRemote: boolean): void {
    this.isRemoteEnvironmentHint = isRemote;
  }

  private getPrivatePaths(): string[] {
    const paths: string[] = [this.cp.dataDirLayout.dataDir];
    try {
      for (const proj of this.cp.store.listProjects()) {
        if (proj.realPath) paths.push(proj.realPath);
        if (proj.workspaceRoot && proj.workspaceRoot !== proj.realPath) {
          paths.push(proj.workspaceRoot);
        }
      }
    } catch {
      // ignore
    }
    return paths;
  }

  private readReceipts(): StoredReceiptMeta[] {
    const raw = this.cp.store.getMeta(META_RECEIPTS_KEY);
    if (!raw) return [];
    try {
      const parsed = JSON.parse(raw) as unknown;
      return Array.isArray(parsed) ? (parsed as StoredReceiptMeta[]) : [];
    } catch {
      return [];
    }
  }

  private writeReceipts(receipts: StoredReceiptMeta[]): void {
    this.cp.store.setMeta(META_RECEIPTS_KEY, JSON.stringify(receipts.slice(-200)));
  }

  private defaultRecoveryAction(
    category: AppErrorCategory,
    code: AppErrorCode,
    source: AppErrorSource,
  ): AppDiagnosticIncidentSummary["recoveryAction"] {
    if (category === "platform" || category === "unknown") return "open_platform_feedback";
    if (code === "WAITING_USER_LOGIN" || code === "PERMISSION_DENIED") return "sign_in_account";
    if (code === "DEPENDENCY_MISSING" || code === "DEPENDENCY_INSTALL_FAILED") {
      return "check_dependencies";
    }
    if (source === "managed_system") return "restart_system";
    return "retry";
  }

  recordIncident(input: {
    readonly threadId?: string | null | undefined;
    readonly botId?: string | null | undefined;
    readonly packInstanceId?: string | null | undefined;
    readonly listingId?: string | null | undefined;
    readonly slug?: string | null | undefined;
    readonly appName?: string | null | undefined;
    readonly appVersion?: string | null | undefined;
    readonly systemId?: string | null | undefined;
    readonly systemLogPath?: string | null | undefined;
    readonly rawLogTail?: string | null | undefined;
    readonly source: AppErrorSource;
    readonly component: AppErrorComponent;
    readonly category: AppErrorCategory;
    readonly code: AppErrorCode;
    readonly dependencies?:
      | ReadonlyArray<{ name: string; state: string; version?: string }>
      | undefined;
  }): StoredIncident {
    let pack = null;
    if (input.packInstanceId) {
      pack =
        listInstalledBotPacks(this.cp).find((p) => p.packInstanceId === input.packInstanceId) ??
        null;
    } else if (input.botId) {
      pack = this.cp.appTelemetry.resolveUniqueCloudPackForBot(input.botId);
    }

    const incident: StoredIncident = {
      incidentRef: `inc_${NodeCrypto.randomUUID()}`,
      threadId: input.threadId ?? null,
      botId: input.botId ?? null,
      packInstanceId: pack?.packInstanceId ?? input.packInstanceId ?? null,
      listingId: input.listingId ?? (pack?.source === "cloud" ? pack.listingId : null),
      slug: input.slug ?? pack?.slug ?? null,
      appName: input.appName ?? pack?.name ?? null,
      appVersion: input.appVersion ?? pack?.version ?? null,
      systemId: input.systemId ?? null,
      source: input.source,
      component: input.component,
      category: input.category,
      code: input.code,
      occurredAt: this.cp.nowDate().toISOString(),
      logBufferSnapshot:
        input.rawLogTail !== undefined && input.rawLogTail !== null
          ? input.rawLogTail
          : readSystemLogTailSnapshot(input.systemLogPath),
      dependenciesSnapshot: (input.dependencies ?? []).map((d) => ({
        name: normalizeControlledDepName(d.name),
        state:
          d.state === "ready" || d.state === "missing" || d.state === "outdated"
            ? d.state
            : "unknown",
        ...(d.version && /^\d+(?:\.\d+)?$/.test(d.version) ? { version: d.version } : {}),
      })),
      recoveryAction: this.defaultRecoveryAction(input.category, input.code, input.source),
    };
    this.incidents.push(incident);
    while (this.incidents.length > MAX_INCIDENTS) {
      this.incidents.shift();
    }
    return incident;
  }

  resolveIncident(query: {
    readonly incidentRef?: string | null | undefined;
    readonly threadId?: string | null | undefined;
    readonly systemId?: string | null | undefined;
    readonly packInstanceId?: string | null | undefined;
    readonly listingId?: string | null | undefined;
  }): AppDiagnosticIncidentSummary {
    let found: StoredIncident | undefined;
    if (query.incidentRef) {
      found = this.incidents.find((i) => i.incidentRef === query.incidentRef);
    } else if (query.systemId) {
      found = [...this.incidents].reverse().find((i) => i.systemId === query.systemId);
    } else if (query.threadId) {
      found = [...this.incidents].reverse().find((i) => i.threadId === query.threadId);
    } else if (query.packInstanceId) {
      found = [...this.incidents].reverse().find((i) => i.packInstanceId === query.packInstanceId);
    } else if (query.listingId) {
      found = [...this.incidents].reverse().find((i) => i.listingId === query.listingId);
    }

    if (!found) {
      return {
        incidentRef: null,
        canReportToDeveloper: false,
        disallowReason: "no_attributable_incident",
        listingId: null,
        slug: null,
        appName: null,
        appVersion: null,
        source: null,
        component: null,
        category: "unknown",
        code: "UNKNOWN",
        occurredAt: null,
        hasLogBuffer: false,
        hasDependencies: false,
        recoveryAction: "open_platform_feedback",
      };
    }

    let canReport = Boolean(found.listingId);
    let disallowReason: string | null = null;
    if (!found.listingId) {
      canReport = false;
      disallowReason = "unattributed_or_local_app";
    } else if (found.category === "platform" || found.category === "unknown") {
      canReport = false;
      disallowReason = "platform_or_unknown_error";
    } else if (found.packInstanceId) {
      const pack = listInstalledBotPacks(this.cp).find(
        (p) => p.packInstanceId === found!.packInstanceId,
      );
      if (pack?.detached) {
        canReport = false;
        disallowReason = "pack_detached";
      }
    }

    return {
      incidentRef: found.incidentRef,
      canReportToDeveloper: canReport,
      disallowReason,
      listingId: found.listingId,
      slug: found.slug,
      appName: found.appName,
      appVersion: found.appVersion,
      source: found.source,
      component: found.component,
      category: found.category,
      code: found.code,
      occurredAt: found.occurredAt,
      hasLogBuffer: found.logBufferSnapshot.trim().length > 0,
      hasDependencies: found.dependenciesSnapshot.length > 0,
      recoveryAction: found.recoveryAction,
    };
  }

  private async fetchListingDeveloperMeta(listingId: string): Promise<{
    publisherName: string;
    appName: string;
    slug: string;
    latestVersion: string;
    developerCenter: BotStoreDeveloperCenterMeta | null;
  }> {
    const baseUrl = this.cp.gateway.getWebUrl().replace(/\/+$/u, "");
    const res = await this.fetchWithTimeout(
      `${baseUrl}/v1/bot-store/bots/${encodeURIComponent(listingId)}`,
      { method: "GET", headers: { Accept: "application/json" } },
    );
    if (!res.ok) {
      throw new DiagnosticServiceError(
        res.status === 404 ? 404 : 503,
        "LISTING_METADATA_UNAVAILABLE",
        `Could not verify app recipient from store (HTTP ${res.status}).`,
      );
    }
    const body = (await res.json().catch(() => ({}))) as {
      listing?: { name?: string; slug?: string; authorName?: string; latestVersion?: string };
      developerCenter?: BotStoreDeveloperCenterMeta;
    };
    return {
      publisherName: body.listing?.authorName ?? "App Developer",
      appName: body.listing?.name ?? listingId,
      slug: body.listing?.slug ?? listingId,
      latestVersion: body.listing?.latestVersion ?? "1.0.0",
      developerCenter: body.developerCenter ?? null,
    };
  }

  private async fetchWithTimeout(url: string, init: RequestInit): Promise<Response> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      return await this.cp.gateway.getFetchImpl()(url, { ...init, signal: controller.signal });
    } finally {
      clearTimeout(timer);
    }
  }

  async createPreview(params: {
    readonly principalSubject: string;
    readonly incidentRef: string;
    readonly includeLogs?: boolean | undefined;
    readonly includeDependencies?: boolean | undefined;
    readonly userNote?: string | undefined;
  }): Promise<AppDiagnosticPreviewSnapshot> {
    const policy = await this.cp.appTelemetry.evaluatePolicy();
    if (policy.orgPolicyDisabled) {
      throw new DiagnosticServiceError(
        403,
        "ORG_POLICY_DISABLED",
        policy.disabledReason ??
          "External diagnostic reporting is disabled by organization policy.",
      );
    }

    const incident = this.incidents.find((i) => i.incidentRef === params.incidentRef);
    if (!incident) {
      throw new NotFoundError("Diagnostic incident reference expired or not found.");
    }
    const resolved = this.resolveIncident({ incidentRef: params.incidentRef });
    if (!resolved.canReportToDeveloper || !incident.listingId) {
      throw new ValidationError(
        `This error cannot be sent to a third-party app developer (${resolved.disallowReason ?? "unknown"}).`,
      );
    }

    const meta = await this.fetchListingDeveloperMeta(incident.listingId);
    if (!meta.developerCenter || !meta.developerCenter.capabilities.diagnostics) {
      throw new DiagnosticServiceError(
        503,
        "RECIPIENT_UNVERIFIED",
        "The Bot Store does not currently support verified diagnostic reporting for this app.",
      );
    }

    const privatePaths = this.getPrivatePaths();
    const omittedReasons: string[] = [];
    const includedFields: string[] = [
      "schemaVersion",
      "submissionId",
      "recipientRevision",
      "appVersion",
      "botvisVersion",
      "occurredAt",
      "source",
      "component",
      "category",
      "code",
      "os",
      "arch",
    ];

    let sanitizedNote: string | undefined;
    if (params.userNote && params.userNote.trim().length > 0) {
      const noteRes = sanitizeDiagnosticText(params.userNote.trim(), {
        maxChars: DEV_CENTER_MAX_USER_NOTE_CHARS,
        privatePaths,
      });
      sanitizedNote = noteRes.text;
      omittedReasons.push(...noteRes.omittedReasons);
      if (sanitizedNote.length > 0) includedFields.push("userNote");
    } else {
      omittedReasons.push("user_note_empty");
    }

    let sanitizedLog: string | undefined;
    if (params.includeLogs) {
      if (incident.logBufferSnapshot.trim().length > 0) {
        const logRes = sanitizeDiagnosticText(incident.logBufferSnapshot, {
          maxLines: DEV_CENTER_MAX_LOG_TAIL_LINES,
          maxBytes: DEV_CENTER_MAX_LOG_TAIL_BYTES,
          privatePaths,
        });
        sanitizedLog = logRes.text;
        omittedReasons.push(...logRes.omittedReasons);
        if (sanitizedLog.length > 0) includedFields.push("logTail");
        else omittedReasons.push("log_empty_after_redaction");
      } else {
        omittedReasons.push("no_attributable_log_buffer");
      }
    } else {
      omittedReasons.push("logs_not_selected");
    }

    let dependencies: DiagnosticDependencyItem[] | undefined;
    if (params.includeDependencies) {
      if (incident.dependenciesSnapshot.length > 0) {
        dependencies = incident.dependenciesSnapshot.map((d) => ({ ...d }));
        includedFields.push("dependencies");
      } else {
        omittedReasons.push("no_dependency_snapshot");
      }
    } else {
      omittedReasons.push("dependencies_not_selected");
    }

    const submissionId = NodeCrypto.randomUUID();
    const payload: AppDiagnosticSubmitPayload = {
      schemaVersion: 1,
      submissionId,
      recipientRevision: meta.developerCenter.recipientRevision,
      appVersion: incident.appVersion ?? meta.latestVersion,
      botvisVersion: serverPackageJson.version,
      occurredAt: incident.occurredAt,
      source: incident.source,
      component: incident.component,
      category: incident.category,
      code: incident.code,
      os: detectAppOsValue(),
      arch: detectArch(),
      ...(dependencies ? { dependencies } : {}),
      ...(sanitizedNote !== undefined ? { userNote: sanitizedNote } : {}),
      ...(sanitizedLog !== undefined ? { logTail: sanitizedLog } : {}),
    };

    const byteLength = Buffer.byteLength(JSON.stringify(payload), "utf8");
    if (byteLength > DEV_CENTER_MAX_REQUEST_BYTES) {
      throw new DiagnosticServiceError(
        413,
        "PAYLOAD_TOO_LARGE",
        "Diagnostic snapshot exceeds 64 KiB limit. Please disable logs or shorten your note.",
      );
    }

    const nowMs = this.cp.nowDate().getTime();
    const expiresAt = new Date(nowMs + PREVIEW_TTL_MS).toISOString();
    const snapshotId = `snap_${NodeCrypto.randomUUID()}`;
    const snapshot: AppDiagnosticPreviewSnapshot = {
      snapshotId,
      submissionId,
      listingId: incident.listingId,
      slug: incident.slug ?? meta.slug,
      appName: incident.appName ?? meta.appName,
      publisherName: meta.publisherName,
      environmentLabel: this.cp.appTelemetry.getEnvironmentLabel() || NodeOS.hostname(),
      isRemoteEnvironment: this.isRemoteEnvironmentHint,
      recipientRevision: meta.developerCenter.recipientRevision,
      detailRetentionDays: DETAIL_RETENTION_DAYS,
      receiptRetentionDays: RECEIPT_RETENTION_DAYS,
      payload,
      includedFields,
      omittedReasons: [...new Set(omittedReasons)],
      byteLength,
      maxByteLength: DEV_CENTER_MAX_REQUEST_BYTES,
      expiresAt,
    };

    const accountUserId = this.cp.gateway.getAccountState().user?.id ?? null;
    this.previews.set(snapshotId, {
      snapshot,
      principalSubject: params.principalSubject,
      accountUserId,
      expiresAtMs: nowMs + PREVIEW_TTL_MS,
    });
    return snapshot;
  }

  cancelPreview(principalSubject: string, snapshotId: string): void {
    const rec = this.previews.get(snapshotId);
    if (!rec) return;
    if (rec.principalSubject !== principalSubject) {
      throw new DiagnosticServiceError(
        403,
        "FORBIDDEN",
        "Cannot cancel another session's preview.",
      );
    }
    this.previews.delete(snapshotId);
  }

  private getOrCreateReceiptToken(submissionId: string): {
    readonly secretKey: string;
    readonly token: string;
  } {
    const secretKey = `botvis/diagnostic-receipt/${submissionId}`;
    const existingMeta = this.cp.vault.getSecretMetadata(secretKey);
    if (existingMeta) {
      try {
        const resolved = this.cp.vault.resolveSecretForRuntime({
          secretRef: `secret://${secretKey}`,
          actor: "botvis.diagnostics",
          approved: true,
        });
        if (resolved.value && resolved.value.length >= 32) {
          return { secretKey, token: resolved.value };
        }
      } catch {
        // Fall through to regenerate
      }
    }
    const token = NodeCrypto.randomBytes(32).toString("hex");
    this.cp.vault.upsertSecret({
      key: secretKey,
      label: `Diagnostic report receipt token (${submissionId})`,
      value: token,
      kind: "token",
      scope: "global",
      requireApproval: false,
      actor: "botvis.diagnostics",
    });
    return { secretKey, token };
  }

  private readReceiptVaultToken(secretKey: string): string | null {
    const meta = this.cp.vault.getSecretMetadata(secretKey);
    if (!meta) return null;
    try {
      const resolved = this.cp.vault.resolveSecretForRuntime({
        secretRef: `secret://${secretKey}`,
        actor: "botvis.diagnostics",
        approved: true,
      });
      return resolved.value || null;
    } catch {
      return null;
    }
  }

  private deleteReceiptVaultToken(secretKey: string): void {
    try {
      const meta = this.cp.vault.getSecretMetadata(secretKey);
      if (meta) this.cp.vault.deleteSecret(meta.id);
    } catch {
      // Ignore cleanup failure
    }
  }

  async confirmPreview(params: {
    readonly principalSubject: string;
    readonly snapshotId: string;
  }): Promise<AppDiagnosticReceiptRecord> {
    const inFlight = this.confirmInFlight.get(params.snapshotId);
    if (inFlight) return inFlight;
    const promise = this.doConfirmPreview(params).finally(() => {
      this.confirmInFlight.delete(params.snapshotId);
    });
    this.confirmInFlight.set(params.snapshotId, promise);
    return promise;
  }

  private async doConfirmPreview(params: {
    readonly principalSubject: string;
    readonly snapshotId: string;
  }): Promise<AppDiagnosticReceiptRecord> {
    const rec = this.previews.get(params.snapshotId);
    if (!rec) {
      throw new DiagnosticServiceError(
        410,
        "SNAPSHOT_EXPIRED",
        "Diagnostic preview snapshot expired or was cancelled. Please preview again.",
      );
    }
    if (rec.principalSubject !== params.principalSubject) {
      throw new DiagnosticServiceError(
        403,
        "FORBIDDEN",
        "Cannot confirm another session's diagnostic preview.",
      );
    }
    const currentAccountId = this.cp.gateway.getAccountState().user?.id ?? null;
    if (rec.accountUserId !== currentAccountId) {
      this.previews.delete(params.snapshotId);
      throw new DiagnosticServiceError(
        409,
        "ACCOUNT_CHANGED",
        "Account changed after preview was generated. Please create a new preview.",
      );
    }
    if (this.cp.nowDate().getTime() >= rec.expiresAtMs) {
      this.previews.delete(params.snapshotId);
      throw new DiagnosticServiceError(
        410,
        "SNAPSHOT_EXPIRED",
        "Diagnostic preview snapshot expired. Please create a new preview.",
      );
    }

    const policy = await this.cp.appTelemetry.evaluatePolicy();
    if (policy.orgPolicyDisabled) {
      throw new DiagnosticServiceError(
        403,
        "ORG_POLICY_DISABLED",
        policy.disabledReason ??
          "External diagnostic reporting is disabled by organization policy.",
      );
    }

    // Re-verify recipient revision immediately before sending (§5.1.4)
    const freshMeta = await this.fetchListingDeveloperMeta(rec.snapshot.listingId);
    if (
      !freshMeta.developerCenter ||
      freshMeta.developerCenter.recipientRevision !== rec.snapshot.recipientRevision
    ) {
      this.previews.delete(params.snapshotId);
      throw new ConflictError(
        "The app publisher or recipient changed. Preview invalidated; please review again.",
      );
    }

    // Store high-entropy receipt token in Botvis Secret Vault BEFORE sending HTTP request (§6.2.6)
    const { secretKey, token } = this.getOrCreateReceiptToken(rec.snapshot.submissionId);
    const baseUrl = this.cp.gateway.getWebUrl().replace(/\/+$/u, "");

    let submitJson: {
      reportId: string;
      status: AppIssueStatus;
      createdAt: string;
      detailExpiresAt: string;
      receiptExpiresAt: string;
    } | null = null;

    try {
      const res = await this.fetchWithTimeout(
        `${baseUrl}/v1/bot-store/apps/${encodeURIComponent(rec.snapshot.listingId)}/diagnostics`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Accept: "application/json",
            "X-Botvis-Report-Token": token,
          },
          body: JSON.stringify(rec.snapshot.payload),
        },
      );
      if (res.ok) {
        submitJson = (await res.json()) as typeof submitJson;
      } else {
        const errBody = (await res.json().catch(() => ({}))) as { code?: string; message?: string };
        throw new DiagnosticServiceError(
          res.status,
          errBody.code ?? "DIAGNOSTIC_SUBMIT_FAILED",
          errBody.message ?? `Failed to submit diagnostic report (HTTP ${res.status}).`,
        );
      }
    } catch (err) {
      if (err instanceof DiagnosticServiceError) throw err;
      // Response lost / network timeout recovery probe (§8.4)
      try {
        const probeRes = await this.fetchWithTimeout(
          `${baseUrl}/v1/bot-store/reports/by-submission/${encodeURIComponent(rec.snapshot.submissionId)}/status`,
          {
            method: "GET",
            headers: {
              Accept: "application/json",
              "X-Botvis-Report-Token": token,
            },
          },
        );
        if (probeRes.ok) {
          const probe = (await probeRes.json()) as {
            reportId: string;
            status: AppIssueStatus;
            createdAt: string;
            detailExpiresAt: string;
            receiptExpiresAt: string;
          };
          submitJson = probe;
        }
      } catch {
        // Keep preview valid so user can retry with same submissionId
      }
      if (!submitJson) {
        throw new DiagnosticServiceError(
          503,
          "SUBMISSION_UNKNOWN",
          "Delivery could not be confirmed due to a network error. Retry with the same preview.",
        );
      }
    }

    if (!submitJson?.reportId) {
      throw new DiagnosticServiceError(503, "INVALID_RESPONSE", "Unexpected server response.");
    }

    // Persist receipt metadata ONLY (no userNote, no logTail cached on client!)
    const receipt: StoredReceiptMeta = {
      receiptRef: `rcp_${NodeCrypto.randomUUID()}`,
      reportId: submitJson.reportId,
      submissionId: rec.snapshot.submissionId,
      listingId: rec.snapshot.listingId,
      slug: rec.snapshot.slug,
      appName: rec.snapshot.appName,
      appVersion: rec.snapshot.payload.appVersion,
      source: rec.snapshot.payload.source,
      component: rec.snapshot.payload.component,
      code: rec.snapshot.payload.code,
      status: submitJson.status,
      resolvedVersion: null,
      resolutionCode: null,
      latestStoreVersion: freshMeta.latestVersion,
      detailExpired: false,
      detailExpiresAt: submitJson.detailExpiresAt,
      receiptExpiresAt: submitJson.receiptExpiresAt,
      withdrawnAt: null,
      createdAt: submitJson.createdAt,
      lastSyncedAt: this.cp.nowDate().toISOString(),
      syncError: null,
      vaultSecretName: secretKey,
    };
    const existing = this.readReceipts().filter((r) => r.submissionId !== receipt.submissionId);
    existing.push(receipt);
    this.writeReceipts(existing);
    this.previews.delete(params.snapshotId);

    const { vaultSecretName: _omitted, ...publicReceipt } = receipt;
    return publicReceipt;
  }

  listReceipts(): AppDiagnosticReceiptRecord[] {
    return this.readReceipts()
      .map(({ vaultSecretName: _omitted, ...pub }) => pub)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async refreshReceipt(receiptRef: string): Promise<AppDiagnosticReceiptRecord> {
    const all = this.readReceipts();
    const idx = all.findIndex((r) => r.receiptRef === receiptRef);
    if (idx === -1) throw new NotFoundError(`Receipt "${receiptRef}" not found.`);
    const rec = all[idx]!;
    const token = this.readReceiptVaultToken(rec.vaultSecretName);
    if (!token) {
      all[idx] = { ...rec, syncError: "Receipt credential missing in Secret Vault" };
      this.writeReceipts(all);
      const { vaultSecretName: _o, ...pub } = all[idx]!;
      return pub;
    }

    const baseUrl = this.cp.gateway.getWebUrl().replace(/\/+$/u, "");
    try {
      const res = await this.fetchWithTimeout(
        `${baseUrl}/v1/bot-store/reports/${encodeURIComponent(rec.reportId)}/status`,
        {
          method: "GET",
          headers: { Accept: "application/json", "X-Botvis-Report-Token": token },
        },
      );
      if (res.status === 410) {
        all[idx] = {
          ...rec,
          detailExpired: true,
          receiptExpiresAt: new Date(this.cp.nowDate().getTime() - 1000).toISOString(),
          syncError: null,
          lastSyncedAt: this.cp.nowDate().toISOString(),
        };
        this.deleteReceiptVaultToken(rec.vaultSecretName);
      } else if (!res.ok) {
        all[idx] = { ...rec, syncError: `HTTP ${res.status}` };
      } else {
        const body = (await res.json()) as {
          status: AppIssueStatus;
          resolvedVersion: string | null;
          resolutionCode: IssueResolutionCode | null;
          latestStoreVersion: string | null;
          detailExpired: boolean;
          withdrawnAt: string | null;
        };
        all[idx] = {
          ...rec,
          status: body.status,
          resolvedVersion: body.resolvedVersion,
          resolutionCode: body.resolutionCode,
          latestStoreVersion: body.latestStoreVersion,
          detailExpired: body.detailExpired,
          withdrawnAt: body.withdrawnAt,
          lastSyncedAt: this.cp.nowDate().toISOString(),
          syncError: null,
        };
      }
    } catch {
      all[idx] = { ...rec, syncError: "Network unreachable" };
    }
    this.writeReceipts(all);
    const { vaultSecretName: _omitted, ...pub } = all[idx]!;
    return pub;
  }

  async withdrawReceipt(receiptRef: string): Promise<AppDiagnosticReceiptRecord> {
    const all = this.readReceipts();
    const idx = all.findIndex((r) => r.receiptRef === receiptRef);
    if (idx === -1) throw new NotFoundError(`Receipt "${receiptRef}" not found.`);
    const rec = all[idx]!;
    if (rec.withdrawnAt) {
      const { vaultSecretName: _o, ...pub } = rec;
      return pub;
    }
    const token = this.readReceiptVaultToken(rec.vaultSecretName);
    if (!token) {
      throw new DiagnosticServiceError(
        409,
        "RECEIPT_TOKEN_MISSING",
        "Receipt credential not found in Botvis Secret Vault.",
      );
    }
    const baseUrl = this.cp.gateway.getWebUrl().replace(/\/+$/u, "");
    // Spec §8.4: Must receive cloud confirmation before marking withdrawn!
    const res = await this.fetchWithTimeout(
      `${baseUrl}/v1/bot-store/reports/${encodeURIComponent(rec.reportId)}`,
      {
        method: "DELETE",
        headers: { "X-Botvis-Report-Token": token },
      },
    );
    if (res.status !== 204 && !res.ok) {
      throw new DiagnosticServiceError(
        res.status,
        "WITHDRAW_FAILED",
        `Failed to withdraw diagnostic report (HTTP ${res.status}).`,
      );
    }
    const nowIso = this.cp.nowDate().toISOString();
    all[idx] = {
      ...rec,
      withdrawnAt: nowIso,
      detailExpired: true,
      lastSyncedAt: nowIso,
      syncError: null,
    };
    this.writeReceipts(all);
    this.deleteReceiptVaultToken(rec.vaultSecretName);
    const { vaultSecretName: _omitted, ...pub } = all[idx]!;
    return pub;
  }

  private async fetchDeveloperProxy(path: string, init: RequestInit = {}): Promise<Response> {
    const bearer = await this.cp.gateway.getOptionalBearerToken();
    if (!bearer) {
      throw new DiagnosticServiceError(
        401,
        "AUTH_REQUIRED",
        "Please sign in to your Botvis account.",
      );
    }
    const baseUrl = this.cp.gateway.getWebUrl().replace(/\/+$/u, "");
    const headers = new Headers(init.headers);
    headers.set("Accept", "application/json");
    headers.set("Authorization", `Bearer ${bearer}`);
    return this.fetchWithTimeout(`${baseUrl}${path}`, { ...init, headers });
  }

  private async parseProxyJson<T>(res: Response): Promise<T> {
    if (!res.ok) {
      const body = (await res.json().catch(() => ({}))) as {
        code?: string;
        message?: string;
        error?: string;
      };
      throw new DiagnosticServiceError(
        res.status,
        body.code ?? "DEVELOPER_API_ERROR",
        body.message ?? body.error ?? `Developer API failed (HTTP ${res.status})`,
      );
    }
    return (await res.json()) as T;
  }

  async getDeveloperOverview(range: AppAnalyticsRange = "30d"): Promise<DeveloperOverviewResponse> {
    const res = await this.fetchDeveloperProxy(
      `/v1/bot-store/developer/overview?range=${encodeURIComponent(range)}`,
    );
    return this.parseProxyJson<DeveloperOverviewResponse>(res);
  }

  async getDeveloperAppAnalytics(
    listingId: string,
    range: AppAnalyticsRange = "30d",
  ): Promise<DeveloperAppAnalyticsResponse> {
    const res = await this.fetchDeveloperProxy(
      `/v1/bot-store/developer/apps/${encodeURIComponent(listingId)}/analytics?range=${encodeURIComponent(range)}`,
    );
    return this.parseProxyJson<DeveloperAppAnalyticsResponse>(res);
  }

  async listDeveloperAppIssues(
    listingId: string,
    query: {
      readonly range?: AppAnalyticsRange | null | undefined;
      readonly status?: AppIssueStatus | null | undefined;
      readonly source?: AppErrorSource | null | undefined;
      readonly severity?: AppIssueSeverity | null | undefined;
      readonly version?: string | null | undefined;
      readonly cursor?: string | null | undefined;
      readonly limit?: number | undefined;
    } = {},
  ): Promise<DeveloperIssuesListResponse> {
    const sp = new URLSearchParams();
    if (query.range) sp.set("range", query.range);
    if (query.status) sp.set("status", query.status);
    if (query.source) sp.set("source", query.source);
    if (query.severity) sp.set("severity", query.severity);
    if (query.version) sp.set("version", query.version);
    if (query.cursor) sp.set("cursor", query.cursor);
    if (query.limit) sp.set("limit", String(query.limit));
    const qs = sp.toString();
    const res = await this.fetchDeveloperProxy(
      `/v1/bot-store/developer/apps/${encodeURIComponent(listingId)}/issues${qs ? `?${qs}` : ""}`,
    );
    return this.parseProxyJson<DeveloperIssuesListResponse>(res);
  }

  async getDeveloperAppIssueDetail(
    listingId: string,
    groupId: string,
  ): Promise<DeveloperIssueDetailResponse> {
    const res = await this.fetchDeveloperProxy(
      `/v1/bot-store/developer/apps/${encodeURIComponent(listingId)}/issues/${encodeURIComponent(groupId)}`,
    );
    return this.parseProxyJson<DeveloperIssueDetailResponse>(res);
  }

  async getDeveloperIssueReportSample(
    listingId: string,
    groupId: string,
    reportId: string,
  ): Promise<{ sample: DeveloperErrorReportSample }> {
    const res = await this.fetchDeveloperProxy(
      `/v1/bot-store/developer/apps/${encodeURIComponent(listingId)}/issues/${encodeURIComponent(groupId)}/reports/${encodeURIComponent(reportId)}`,
    );
    return this.parseProxyJson<{ sample: DeveloperErrorReportSample }>(res);
  }

  async updateDeveloperAppIssueStatus(
    listingId: string,
    groupId: string,
    patch: DeveloperIssuePatchInput,
  ): Promise<{ issue: DeveloperIssueDetailResponse["issue"] }> {
    const res = await this.fetchDeveloperProxy(
      `/v1/bot-store/developer/apps/${encodeURIComponent(listingId)}/issues/${encodeURIComponent(groupId)}`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(patch),
      },
    );
    return this.parseProxyJson<{ issue: DeveloperIssueDetailResponse["issue"] }>(res);
  }

  onAccountChanged(): void {
    this.previews.clear();
  }
}
