// @effect-diagnostics nodeBuiltinImport:off globalDate:off globalTimers:off
import * as NodeCrypto from "node:crypto";
import * as NodeOS from "node:os";
import type {
  AppErrorCode,
  AppErrorSource,
  AppEventInput,
  AppEventOutcome,
  AppLifecycleOperation,
  AppListingPrivacyEntry,
  AppOsValue,
  AppReadinessState,
  AppRunTrigger,
  AppTelemetryPrivacyState,
  BotPackLockRecord,
} from "@botvis/contracts";
import { DEV_CENTER_MAX_EVENT_BATCH_SIZE, DEV_CENTER_MAX_REQUEST_BYTES } from "@botvis/contracts";
import { ValidationError } from "./errors.ts";
import { listInstalledBotPacks } from "./botPackEngine.ts";
import type { BotvisControlPlane } from "./runtime.ts";

const META_PRIVACY_STATE_KEY = "botvis.app_telemetry.privacy.v1";
const META_MAPPINGS_KEY = "botvis.app_telemetry.mappings.v1";
const META_QUEUE_KEY = "botvis.app_telemetry.queue.v1";

const MAX_QUEUE_ITEMS = 2_000;
const MAX_QUEUE_BYTES = 2 * 1024 * 1024;
const MAX_EVENT_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const FLUSH_TIMEOUT_MS = 10_000;
const DISABLED_ENV_VALUES = new Set(["false", "0", "no", "off"]);

interface StoredListingConsent {
  enabled: boolean;
  consentEpoch: number;
  updatedAt: string;
  lastSyncedAt: string | null;
  lastError: string | null;
}

interface StoredPrivacyMeta {
  listings: Record<string, StoredListingConsent>;
  droppedEventCount: number;
  lastFlushAt: string | null;
}

interface StoredPackMapping {
  packInstanceId: string;
  listingId: string;
  slug: string;
  instanceKey: string;
  version: string;
  isLegacyObserved: boolean;
  firstRunSettled: boolean;
  lastReadinessState: AppReadinessState | null;
  sequence: number;
  consentEpoch: number;
}

interface StoredQueueItem {
  listingId: string;
  consentEpoch: number;
  event: AppEventInput;
  enqueuedAt: string;
  nextAttemptAt: number;
  attempts: number;
}

export interface PolicyEvaluation {
  readonly globalTelemetryEnabled: boolean;
  readonly orgPolicyDisabled: boolean;
  readonly disabledReason: string | null;
}

// oxlint-disable-next-line t3code/no-global-process-runtime -- synchronous OS tag default for local telemetry events
export function detectAppOsValue(platform: NodeJS.Platform = process.platform): AppOsValue {
  if (platform === "darwin") return "darwin";
  if (platform === "win32") return "win32";
  if (platform === "linux") return "linux";
  return "other";
}

function isDisabledEnvFlag(raw: string | undefined): boolean {
  return raw !== undefined && DISABLED_ENV_VALUES.has(raw.trim().toLowerCase());
}

export class BotvisAppTelemetryService {
  private readonly cp: BotvisControlPlane;
  private policyChecker: (() => Promise<PolicyEvaluation>) | null = null;
  private environmentLabel = NodeOS.hostname() || "Local";
  private readonly rootRunMap = new Map<string, string>();
  private flushInFlight: Promise<{ sent: number; duplicate: number; rejected: number }> | null =
    null;

  constructor(cp: BotvisControlPlane) {
    this.cp = cp;
  }

  bindRuntime(options: {
    readonly policyChecker: () => Promise<PolicyEvaluation>;
    readonly environmentLabel?: string | undefined;
  }): void {
    this.policyChecker = options.policyChecker;
    if (options.environmentLabel?.trim()) {
      this.environmentLabel = options.environmentLabel.trim();
    }
  }

  getEnvironmentLabel(): string {
    return this.environmentLabel;
  }

  async evaluatePolicy(): Promise<PolicyEvaluation> {
    if (
      isDisabledEnvFlag(process.env.BOTVIS_APP_TELEMETRY_ENABLED) ||
      isDisabledEnvFlag(process.env.BOTVIS_TELEMETRY_ENABLED) ||
      isDisabledEnvFlag(process.env.T3CODE_TELEMETRY_ENABLED)
    ) {
      return {
        globalTelemetryEnabled: false,
        orgPolicyDisabled: false,
        disabledReason: "Telemetry disabled by environment configuration",
      };
    }
    if (!this.policyChecker) {
      return {
        globalTelemetryEnabled: true,
        orgPolicyDisabled: false,
        disabledReason: null,
      };
    }
    try {
      return await this.policyChecker();
    } catch {
      // Spec §6.1: If policy/auth state cannot be read, pause and refuse new collection.
      return {
        globalTelemetryEnabled: false,
        orgPolicyDisabled: false,
        disabledReason: "Unable to confirm telemetry policy state",
      };
    }
  }

  private readPrivacyMeta(): StoredPrivacyMeta {
    const raw = this.cp.store.getMeta(META_PRIVACY_STATE_KEY);
    if (!raw) {
      return { listings: {}, droppedEventCount: 0, lastFlushAt: null };
    }
    try {
      const parsed = JSON.parse(raw) as Partial<StoredPrivacyMeta>;
      return {
        listings: parsed.listings && typeof parsed.listings === "object" ? parsed.listings : {},
        droppedEventCount: Number(parsed.droppedEventCount ?? 0) || 0,
        lastFlushAt: typeof parsed.lastFlushAt === "string" ? parsed.lastFlushAt : null,
      };
    } catch {
      return { listings: {}, droppedEventCount: 0, lastFlushAt: null };
    }
  }

  private writePrivacyMeta(meta: StoredPrivacyMeta): void {
    this.cp.store.setMeta(META_PRIVACY_STATE_KEY, JSON.stringify(meta));
  }

  private readMappings(): Record<string, StoredPackMapping> {
    const raw = this.cp.store.getMeta(META_MAPPINGS_KEY);
    if (!raw) return {};
    try {
      const parsed = JSON.parse(raw) as Record<string, StoredPackMapping>;
      return parsed && typeof parsed === "object" ? parsed : {};
    } catch {
      return {};
    }
  }

  private writeMappings(mappings: Record<string, StoredPackMapping>): void {
    this.cp.store.setMeta(META_MAPPINGS_KEY, JSON.stringify(mappings));
  }

  private readQueue(): StoredQueueItem[] {
    const raw = this.cp.store.getMeta(META_QUEUE_KEY);
    if (!raw) return [];
    try {
      const parsed = JSON.parse(raw) as unknown;
      return Array.isArray(parsed) ? (parsed as StoredQueueItem[]) : [];
    } catch {
      return [];
    }
  }

  private writeQueue(queue: StoredQueueItem[]): void {
    this.cp.store.setMeta(META_QUEUE_KEY, JSON.stringify(queue));
  }

  private nextSequence(packInstanceId: string): number {
    const key = `botvis.app_telemetry.seq.${packInstanceId}`;
    const current = Number.parseInt(this.cp.store.getMeta(key) ?? "0", 10) || 0;
    const next = current + 1;
    this.cp.store.setMeta(key, String(next));
    return next;
  }

  private getListingConsent(listingId: string): StoredListingConsent {
    const meta = this.readPrivacyMeta();
    return (
      meta.listings[listingId] ?? {
        enabled: false,
        consentEpoch: 1,
        updatedAt: this.cp.nowDate().toISOString(),
        lastSyncedAt: null,
        lastError: null,
      }
    );
  }

  private findCloudPacks(): BotPackLockRecord[] {
    return listInstalledBotPacks(this.cp).filter(
      (p) => p.source === "cloud" && Boolean(p.listingId) && !p.detached,
    );
  }

  resolveUniqueCloudPackForBot(botId: string): BotPackLockRecord | null {
    const matches = this.findCloudPacks().filter((pack) =>
      Object.values(pack.memberMap).some((m) => m.botId === botId),
    );
    if (matches.length !== 1) return null;
    return matches[0]!;
  }

  async getPrivacyState(): Promise<AppTelemetryPrivacyState> {
    const policy = await this.evaluatePolicy();
    const meta = this.readPrivacyMeta();
    const mappings = this.readMappings();
    const queue = this.readQueue();
    const cloudPacks = this.findCloudPacks();
    const seen = new Set<string>();
    const listings: AppListingPrivacyEntry[] = [];

    for (const pack of cloudPacks) {
      const listingId = pack.listingId!;
      if (seen.has(listingId)) continue;
      seen.add(listingId);
      const consent = meta.listings[listingId];
      const mapping = mappings[pack.packInstanceId];
      const pendingEventCount = queue.filter((q) => q.listingId === listingId).length;
      listings.push({
        listingId,
        slug: pack.slug,
        appName: pack.name,
        version: pack.version,
        enabled: Boolean(
          consent?.enabled && policy.globalTelemetryEnabled && !policy.orgPolicyDisabled,
        ),
        consentEpoch: consent?.consentEpoch ?? 1,
        pendingEventCount,
        readinessState: mapping?.lastReadinessState ?? null,
        lastSyncedAt: consent?.lastSyncedAt ?? null,
        lastError: consent?.lastError ?? null,
      });
    }

    return {
      globalTelemetryEnabled: policy.globalTelemetryEnabled,
      orgPolicyDisabled: policy.orgPolicyDisabled,
      disabledReason: policy.disabledReason,
      environmentLabel: this.environmentLabel,
      totalPendingEvents: queue.length,
      droppedEventCount: meta.droppedEventCount,
      lastFlushAt: meta.lastFlushAt,
      listings,
    };
  }

  async setListingConsent(
    listingId: string,
    input: { readonly enabled: boolean; readonly expectedConsentEpoch?: number | undefined },
  ): Promise<AppTelemetryPrivacyState> {
    const policy = await this.evaluatePolicy();
    if (input.enabled && (policy.orgPolicyDisabled || !policy.globalTelemetryEnabled)) {
      throw new ValidationError(
        policy.disabledReason ?? "Telemetry is globally disabled on this environment.",
      );
    }

    const meta = this.readPrivacyMeta();
    const prev = meta.listings[listingId] ?? {
      enabled: false,
      consentEpoch: 1,
      updatedAt: this.cp.nowDate().toISOString(),
      lastSyncedAt: null,
      lastError: null,
    };
    if (
      input.expectedConsentEpoch !== undefined &&
      input.expectedConsentEpoch !== prev.consentEpoch
    ) {
      const err = new Error("Consent settings changed elsewhere. Please refresh and retry.");
      (err as Error & { status?: number; code?: string }).status = 409;
      (err as Error & { status?: number; code?: string }).code = "CONSENT_EPOCH_CONFLICT";
      throw err;
    }

    const nextEpoch = prev.enabled === input.enabled ? prev.consentEpoch : prev.consentEpoch + 1;
    meta.listings[listingId] = {
      ...prev,
      enabled: input.enabled,
      consentEpoch: nextEpoch,
      updatedAt: this.cp.nowDate().toISOString(),
      lastError: null,
    };
    this.writePrivacyMeta(meta);

    const mappings = this.readMappings();
    if (!input.enabled) {
      // Purge queued events and discard old instanceKey immediately on withdrawal (§6.1)
      const queue = this.readQueue();
      const filtered = queue.filter((item) => item.listingId !== listingId);
      if (filtered.length !== queue.length) {
        this.writeQueue(filtered);
      }
      for (const [k, m] of Object.entries(mappings)) {
        if (m.listingId === listingId) {
          delete mappings[k];
        }
      }
      this.writeMappings(mappings);
    } else if (!prev.enabled) {
      // Re-authorizing or opting in existing already-installed packs emits instance_observed baseline!
      const installed = this.findCloudPacks().filter((p) => p.listingId === listingId);
      for (const pack of installed) {
        if (mappings[pack.packInstanceId]) continue;
        const instanceKey = NodeCrypto.randomUUID();
        const mapping: StoredPackMapping = {
          packInstanceId: pack.packInstanceId,
          listingId,
          slug: pack.slug,
          instanceKey,
          version: pack.version,
          isLegacyObserved: true,
          firstRunSettled: false,
          lastReadinessState: null,
          sequence: this.nextSequence(pack.packInstanceId),
          consentEpoch: nextEpoch,
        };
        mappings[pack.packInstanceId] = mapping;
        this.writeMappings(mappings);
        this.enqueueEvent(listingId, nextEpoch, {
          eventId: NodeCrypto.randomUUID(),
          kind: "instance_observed",
          instanceKey,
          sequence: mapping.sequence,
          occurredAt: this.cp.nowDate().toISOString(),
          appVersion: pack.version,
          os: detectAppOsValue(),
        });
      }
    }

    return this.getPrivacyState();
  }

  private ensurePackMapping(
    pack: BotPackLockRecord,
    options: { readonly isNewInstall: boolean },
  ): StoredPackMapping | null {
    if (pack.source !== "cloud" || !pack.listingId || pack.detached) return null;
    const consent = this.getListingConsent(pack.listingId);
    if (!consent.enabled) return null;
    const mappings = this.readMappings();
    const existing = mappings[pack.packInstanceId];
    if (existing && existing.consentEpoch === consent.consentEpoch) {
      return existing;
    }
    const mapping: StoredPackMapping = {
      packInstanceId: pack.packInstanceId,
      listingId: pack.listingId,
      slug: pack.slug,
      instanceKey: NodeCrypto.randomUUID(),
      version: pack.version,
      isLegacyObserved: !options.isNewInstall,
      firstRunSettled: false,
      lastReadinessState: null,
      sequence: this.nextSequence(pack.packInstanceId),
      consentEpoch: consent.consentEpoch,
    };
    mappings[pack.packInstanceId] = mapping;
    this.writeMappings(mappings);
    return mapping;
  }

  private enqueueEvent(listingId: string, consentEpoch: number, event: AppEventInput): void {
    const queue = this.readQueue();
    const nowIso = this.cp.nowDate().toISOString();
    const nowMs = this.cp.nowDate().getTime();
    queue.push({
      listingId,
      consentEpoch,
      event,
      enqueuedAt: nowIso,
      nextAttemptAt: nowMs,
      attempts: 0,
    });

    // Enforce age, item count (2000), and byte (2 MiB) bounds by dropping oldest items
    let dropped = 0;
    const cutoffMs = nowMs - MAX_EVENT_AGE_MS;
    while (queue.length > 0 && Date.parse(queue[0]!.enqueuedAt) < cutoffMs) {
      queue.shift();
      dropped += 1;
    }
    while (queue.length > MAX_QUEUE_ITEMS) {
      queue.shift();
      dropped += 1;
    }
    while (queue.length > 0 && Buffer.byteLength(JSON.stringify(queue), "utf8") > MAX_QUEUE_BYTES) {
      queue.shift();
      dropped += 1;
    }
    if (dropped > 0) {
      const meta = this.readPrivacyMeta();
      meta.droppedEventCount += dropped;
      this.writePrivacyMeta(meta);
    }
    this.writeQueue(queue);
  }

  async recordLifecycleInstallResult(params: {
    readonly listingId: string;
    readonly slug: string;
    readonly version: string;
    readonly attemptId: string;
    readonly outcome: AppEventOutcome;
    readonly pack?: BotPackLockRecord | undefined;
    readonly code?: AppErrorCode | undefined;
    readonly durationMs?: number | undefined;
    readonly enableConsentIfRequested?: boolean | undefined;
  }): Promise<void> {
    if (params.enableConsentIfRequested) {
      const policy = await this.evaluatePolicy();
      if (policy.globalTelemetryEnabled && !policy.orgPolicyDisabled) {
        const meta = this.readPrivacyMeta();
        const prev = meta.listings[params.listingId];
        if (!prev?.enabled) {
          const nextEpoch = (prev?.consentEpoch ?? 1) + (prev ? 1 : 0);
          meta.listings[params.listingId] = {
            enabled: true,
            consentEpoch: nextEpoch,
            updatedAt: this.cp.nowDate().toISOString(),
            lastSyncedAt: prev?.lastSyncedAt ?? null,
            lastError: null,
          };
          this.writePrivacyMeta(meta);
        }
      }
    }

    const policy = await this.evaluatePolicy();
    if (!policy.globalTelemetryEnabled || policy.orgPolicyDisabled) return;
    const consent = this.getListingConsent(params.listingId);
    if (!consent.enabled) return;

    let instanceKey: string | undefined;
    let sequence = 1;
    if (params.outcome === "ok" && params.pack) {
      const mapping = this.ensurePackMapping(params.pack, { isNewInstall: true });
      if (!mapping) return;
      instanceKey = mapping.instanceKey;
      sequence = mapping.sequence;
    } else {
      sequence = this.nextSequence(`attempt_${params.attemptId}`);
    }

    this.enqueueEvent(params.listingId, consent.consentEpoch, {
      eventId: NodeCrypto.randomUUID(),
      kind: "lifecycle_result",
      ...(instanceKey ? { instanceKey } : {}),
      operation: "install",
      attemptId: params.attemptId,
      outcome: params.outcome,
      sequence,
      occurredAt: this.cp.nowDate().toISOString(),
      appVersion: params.version,
      os: detectAppOsValue(),
      ...(params.code ? { source: "install", code: params.code } : {}),
      ...(params.durationMs !== undefined ? { durationMs: Math.round(params.durationMs) } : {}),
    });
  }

  async recordPackLifecycleEvent(params: {
    readonly pack: BotPackLockRecord;
    readonly operation: Exclude<AppLifecycleOperation, "install">;
    readonly attemptId: string;
    readonly outcome: AppEventOutcome;
    readonly fromVersion?: string | undefined;
    readonly targetVersion?: string | undefined;
    readonly code?: AppErrorCode | undefined;
  }): Promise<void> {
    if (params.pack.source !== "cloud" || !params.pack.listingId) return;
    const policy = await this.evaluatePolicy();
    if (!policy.globalTelemetryEnabled || policy.orgPolicyDisabled) return;
    const consent = this.getListingConsent(params.pack.listingId);
    if (!consent.enabled) return;
    const mapping = this.ensurePackMapping(params.pack, { isNewInstall: false });
    if (!mapping) return;

    const seq = this.nextSequence(params.pack.packInstanceId);
    this.enqueueEvent(params.pack.listingId, consent.consentEpoch, {
      eventId: NodeCrypto.randomUUID(),
      kind: "lifecycle_result",
      instanceKey: mapping.instanceKey,
      operation: params.operation,
      attemptId: params.attemptId,
      outcome: params.outcome,
      ...(params.fromVersion ? { fromVersion: params.fromVersion } : {}),
      ...(params.targetVersion ? { targetVersion: params.targetVersion } : {}),
      sequence: seq,
      occurredAt: this.cp.nowDate().toISOString(),
      appVersion: params.targetVersion ?? params.pack.version,
      os: detectAppOsValue(),
      ...(params.code ? { source: "update", code: params.code } : {}),
    });

    const mappings = this.readMappings();
    if (params.operation === "uninstall" && params.outcome === "ok") {
      delete mappings[params.pack.packInstanceId];
    } else if (mappings[params.pack.packInstanceId]) {
      mappings[params.pack.packInstanceId]!.sequence = seq;
      if (
        (params.operation === "update" || params.operation === "rollback") &&
        params.outcome === "ok"
      ) {
        mappings[params.pack.packInstanceId]!.version = params.targetVersion ?? params.pack.version;
      }
    }
    this.writeMappings(mappings);
  }

  onPackDetached(packInstanceId: string): void {
    const mappings = this.readMappings();
    if (mappings[packInstanceId]) {
      delete mappings[packInstanceId];
      this.writeMappings(mappings);
    }
  }

  async recordReadinessState(
    pack: BotPackLockRecord,
    state: AppReadinessState,
    code?: AppErrorCode,
  ): Promise<void> {
    if (pack.source !== "cloud" || !pack.listingId || pack.detached) return;
    const policy = await this.evaluatePolicy();
    if (!policy.globalTelemetryEnabled || policy.orgPolicyDisabled) return;
    const consent = this.getListingConsent(pack.listingId);
    if (!consent.enabled) return;
    const mapping = this.ensurePackMapping(pack, { isNewInstall: false });
    if (!mapping) return;
    if (mapping.lastReadinessState === state) return;

    const seq = this.nextSequence(pack.packInstanceId);
    const mappings = this.readMappings();
    if (mappings[pack.packInstanceId]) {
      mappings[pack.packInstanceId]!.lastReadinessState = state;
      mappings[pack.packInstanceId]!.sequence = seq;
      this.writeMappings(mappings);
    }
    this.enqueueEvent(pack.listingId, consent.consentEpoch, {
      eventId: NodeCrypto.randomUUID(),
      kind: "readiness_changed",
      instanceKey: mapping.instanceKey,
      state,
      ...(code ? { code } : {}),
      sequence: seq,
      occurredAt: this.cp.nowDate().toISOString(),
      appVersion: pack.version,
      os: detectAppOsValue(),
    });
  }

  async recordRunResult(params: {
    readonly botId: string;
    readonly rootExecutionKey: string;
    readonly trigger: AppRunTrigger;
    readonly outcome: AppEventOutcome;
    readonly source?: AppErrorSource | undefined;
    readonly code?: AppErrorCode | undefined;
    readonly durationMs?: number | undefined;
  }): Promise<void> {
    const pack = this.resolveUniqueCloudPackForBot(params.botId);
    if (!pack || !pack.listingId) return;
    const policy = await this.evaluatePolicy();
    if (!policy.globalTelemetryEnabled || policy.orgPolicyDisabled) return;
    const consent = this.getListingConsent(pack.listingId);
    if (!consent.enabled) return;
    const mapping = this.ensurePackMapping(pack, { isNewInstall: false });
    if (!mapping) return;

    let runId = this.rootRunMap.get(params.rootExecutionKey);
    if (!runId) {
      runId = NodeCrypto.randomUUID();
      this.rootRunMap.set(params.rootExecutionKey, runId);
      if (this.rootRunMap.size > 1000) {
        const firstKey = this.rootRunMap.keys().next().value;
        if (firstKey) this.rootRunMap.delete(firstKey);
      }
    }

    const isEligibleFirstRun =
      !mapping.isLegacyObserved &&
      !mapping.firstRunSettled &&
      params.trigger === "interactive" &&
      (params.outcome === "ok" || params.outcome === "failed");

    const seq = this.nextSequence(pack.packInstanceId);
    const mappings = this.readMappings();
    if (mappings[pack.packInstanceId]) {
      if (isEligibleFirstRun) {
        mappings[pack.packInstanceId]!.firstRunSettled = true;
      }
      mappings[pack.packInstanceId]!.sequence = seq;
      this.writeMappings(mappings);
    }

    this.enqueueEvent(pack.listingId, consent.consentEpoch, {
      eventId: NodeCrypto.randomUUID(),
      kind: "run_result",
      instanceKey: mapping.instanceKey,
      runId,
      trigger: params.trigger,
      outcome: params.outcome,
      isFirstRun: isEligibleFirstRun,
      ...(params.source ? { source: params.source } : {}),
      ...(params.code ? { code: params.code } : {}),
      sequence: seq,
      occurredAt: this.cp.nowDate().toISOString(),
      appVersion: pack.version,
      os: detectAppOsValue(),
      ...(params.durationMs !== undefined ? { durationMs: Math.round(params.durationMs) } : {}),
    });
  }

  async recordSystemStartResult(params: {
    readonly botId: string;
    readonly attemptId: string;
    readonly outcome: AppEventOutcome;
    readonly code?: AppErrorCode | undefined;
    readonly durationMs?: number | undefined;
  }): Promise<void> {
    const pack = this.resolveUniqueCloudPackForBot(params.botId);
    if (!pack || !pack.listingId) return;
    const policy = await this.evaluatePolicy();
    if (!policy.globalTelemetryEnabled || policy.orgPolicyDisabled) return;
    const consent = this.getListingConsent(pack.listingId);
    if (!consent.enabled) return;
    const mapping = this.ensurePackMapping(pack, { isNewInstall: false });
    if (!mapping) return;

    const seq = this.nextSequence(pack.packInstanceId);
    this.enqueueEvent(pack.listingId, consent.consentEpoch, {
      eventId: NodeCrypto.randomUUID(),
      kind: "system_start_result",
      instanceKey: mapping.instanceKey,
      attemptId: params.attemptId,
      component: "managed_system",
      outcome: params.outcome,
      ...(params.code ? { code: params.code } : {}),
      sequence: seq,
      occurredAt: this.cp.nowDate().toISOString(),
      appVersion: pack.version,
      os: detectAppOsValue(),
      ...(params.durationMs !== undefined ? { durationMs: Math.round(params.durationMs) } : {}),
    });
  }

  async flushNow(): Promise<{ sent: number; duplicate: number; rejected: number }> {
    if (this.flushInFlight) return this.flushInFlight;
    this.flushInFlight = this.doFlush().finally(() => {
      this.flushInFlight = null;
    });
    return this.flushInFlight;
  }

  private async doFlush(): Promise<{ sent: number; duplicate: number; rejected: number }> {
    const policy = await this.evaluatePolicy();
    if (!policy.globalTelemetryEnabled || policy.orgPolicyDisabled) {
      if (policy.orgPolicyDisabled) {
        this.writeQueue([]);
      }
      return { sent: 0, duplicate: 0, rejected: 0 };
    }
    const baseUrl = this.cp.gateway.getWebUrl().replace(/\/+$/u, "");
    if (!baseUrl) return { sent: 0, duplicate: 0, rejected: 0 };

    const meta = this.readPrivacyMeta();
    const nowMs = this.cp.nowDate().getTime();
    let queue = this.readQueue().filter((item) => {
      const consent = meta.listings[item.listingId];
      return Boolean(consent?.enabled && consent.consentEpoch === item.consentEpoch);
    });
    this.writeQueue(queue);

    const byListing = new Map<string, StoredQueueItem[]>();
    for (const item of queue) {
      if (item.nextAttemptAt > nowMs) continue;
      let list = byListing.get(item.listingId);
      if (!list) {
        list = [];
        byListing.set(item.listingId, list);
      }
      if (list.length < DEV_CENTER_MAX_EVENT_BATCH_SIZE) {
        list.push(item);
      }
    }

    let sent = 0;
    let duplicate = 0;
    let rejected = 0;

    for (const [listingId, batchItems] of byListing.entries()) {
      const eventsPayload: AppEventInput[] = [];
      const selectedIds = new Set<string>();
      for (const item of batchItems) {
        const candidate = { schemaVersion: 1 as const, events: [...eventsPayload, item.event] };
        if (Buffer.byteLength(JSON.stringify(candidate), "utf8") > DEV_CENTER_MAX_REQUEST_BYTES) {
          break;
        }
        eventsPayload.push(item.event);
        selectedIds.add(item.event.eventId);
      }
      if (eventsPayload.length === 0) continue;

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), FLUSH_TIMEOUT_MS);
      try {
        // Spec §8: Anonymous telemetry MUST NOT carry login cookies or bearer tokens!
        const res = await this.cp.gateway.getFetchImpl()(
          `${baseUrl}/v1/bot-store/apps/${encodeURIComponent(listingId)}/events`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json", Accept: "application/json" },
            body: JSON.stringify({ schemaVersion: 1, events: eventsPayload }),
            signal: controller.signal,
          },
        );
        if (res.ok) {
          const body = (await res.json().catch(() => ({}))) as {
            accepted?: string[];
            duplicate?: string[];
            rejected?: Array<{ eventId: string }>;
          };
          const ackSet = new Set<string>([
            ...(body.accepted ?? []),
            ...(body.duplicate ?? []),
            ...(body.rejected ?? []).map((r) => r.eventId),
          ]);
          sent += (body.accepted ?? []).length;
          duplicate += (body.duplicate ?? []).length;
          rejected += (body.rejected ?? []).length;
          queue = this.readQueue().filter((item) => !ackSet.has(item.event.eventId));
          this.writeQueue(queue);
          const freshMeta = this.readPrivacyMeta();
          const entry = freshMeta.listings[listingId];
          if (entry) {
            entry.lastSyncedAt = this.cp.nowDate().toISOString();
            entry.lastError = null;
          }
          freshMeta.lastFlushAt = this.cp.nowDate().toISOString();
          freshMeta.droppedEventCount += (body.rejected ?? []).length;
          this.writePrivacyMeta(freshMeta);
        } else if (res.status === 400 || res.status === 404) {
          // Permanent rejection: drop this batch and increment dropped count
          queue = this.readQueue().filter((item) => !selectedIds.has(item.event.eventId));
          this.writeQueue(queue);
          const freshMeta = this.readPrivacyMeta();
          freshMeta.droppedEventCount += selectedIds.size;
          if (freshMeta.listings[listingId]) {
            freshMeta.listings[listingId]!.lastError = `HTTP ${res.status}`;
          }
          this.writePrivacyMeta(freshMeta);
        } else {
          const retryAfterHdr = res.headers.get("retry-after");
          const retrySec = retryAfterHdr ? Number.parseInt(retryAfterHdr, 10) : NaN;
          queue = this.readQueue().map((item) => {
            if (!selectedIds.has(item.event.eventId)) return item;
            const attempts = item.attempts + 1;
            const backoffMs =
              Number.isFinite(retrySec) && retrySec > 0
                ? retrySec * 1000
                : Math.min(300_000, 1_000 * 2 ** Math.min(attempts, 8));
            return { ...item, attempts, nextAttemptAt: nowMs + backoffMs };
          });
          this.writeQueue(queue);
        }
      } catch {
        queue = this.readQueue().map((item) => {
          if (!selectedIds.has(item.event.eventId)) return item;
          const attempts = item.attempts + 1;
          const backoffMs = Math.min(300_000, 1_000 * 2 ** Math.min(attempts, 8));
          return { ...item, attempts, nextAttemptAt: nowMs + backoffMs };
        });
        this.writeQueue(queue);
      } finally {
        clearTimeout(timer);
      }
    }

    return { sent, duplicate, rejected };
  }

  onAccountChanged(): void {
    this.rootRunMap.clear();
  }
}
