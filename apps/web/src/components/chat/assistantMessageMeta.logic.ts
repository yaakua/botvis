import {
  PROVIDER_DISPLAY_NAMES,
  type ModelSelection,
  type OrchestrationV2Run,
  type OrchestrationV2RunStatus,
  type ProviderInstanceId,
  type RunId,
} from "@t3tools/contracts";
import type { ContextWindowSnapshot } from "@t3tools/client-runtime/state/context-window";
import { DateTime } from "effect";

import { formatContextWindowTokens } from "../../lib/contextWindow";
import type { ProviderInstanceEntry } from "../../providerInstances";
import { getDisplayModelName } from "./providerIconUtils";

export type AssistantMetaRun = Pick<
  OrchestrationV2Run,
  | "id"
  | "providerInstanceId"
  | "modelSelection"
  | "status"
  | "requestedAt"
  | "startedAt"
  | "completedAt"
  | "workStartedAt"
>;

export interface AssistantTurnHeaderInfo {
  readonly providerEntry: ProviderInstanceEntry | null;
  readonly providerLabel: string;
  readonly modelLabel: string | null;
  readonly effortLabel: string | null;
  readonly accountLabel: string | null;
}

export interface AssistantContextUsageSummary {
  readonly percentageText: string | null;
  readonly tokensText: string;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function extractProviderAndAccount(entry: ProviderInstanceEntry): {
  providerLabel: string;
  accountLabel: string | null;
} {
  const rawName = entry.displayName.trim();
  const driverLabel =
    entry.driverKind !== "acpRegistry" && entry.driverKind !== "openaiCompatible"
      ? PROVIDER_DISPLAY_NAMES[entry.driverKind]
      : undefined;

  if (driverLabel) {
    const escapedDriver = escapeRegExp(driverLabel);
    const sepMatch = new RegExp(`^${escapedDriver}\\s*[-·:\\u2013\\u2014]\\s*(.+)$`, "i").exec(
      rawName,
    );
    if (sepMatch?.[1]?.trim()) {
      return { providerLabel: driverLabel, accountLabel: sepMatch[1].trim() };
    }

    const parenMatch = new RegExp(`^${escapedDriver}\\s*\\(([^)]+)\\)$`, "i").exec(rawName);
    if (parenMatch?.[1]?.trim()) {
      return {
        providerLabel: driverLabel,
        accountLabel: entry.snapshot.auth.email?.trim() || parenMatch[1].trim(),
      };
    }

    const email = entry.snapshot.auth.email?.trim();
    if (email) {
      return { providerLabel: driverLabel, accountLabel: email };
    }
    return { providerLabel: driverLabel, accountLabel: null };
  }

  return {
    providerLabel: rawName || entry.instanceId,
    accountLabel: entry.snapshot.auth.email?.trim() || null,
  };
}

const EFFORT_OPTION_IDS = new Set(["reasoningEffort", "effort", "thinkingLevel", "thinkingEffort"]);

function extractEffortLabel(modelSelection: ModelSelection | undefined): string | null {
  const options = modelSelection?.options;
  if (!options) return null;
  let candidate: unknown = null;
  if (Array.isArray(options)) {
    for (const option of options) {
      if (EFFORT_OPTION_IDS.has(option.id)) {
        candidate = option.value;
        break;
      }
    }
  } else if (typeof options === "object") {
    for (const [key, value] of Object.entries(options)) {
      if (EFFORT_OPTION_IDS.has(key)) {
        candidate = value;
        break;
      }
    }
  }
  if (typeof candidate !== "string") return null;
  const trimmed = candidate.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function resolveModelLabel(
  entry: ProviderInstanceEntry | null,
  modelSlug: string | undefined,
): string | null {
  const trimmed = modelSlug?.trim();
  if (!trimmed) return null;
  const matched = entry?.snapshot.models.find((m) => m.slug === trimmed);
  if (matched) {
    return getDisplayModelName(matched);
  }
  return trimmed;
}

export function resolveAssistantTurnHeader(input: {
  readonly run: Pick<AssistantMetaRun, "providerInstanceId" | "modelSelection"> | null | undefined;
  readonly providerInstanceEntries: ReadonlyArray<ProviderInstanceEntry> | undefined;
}): AssistantTurnHeaderInfo | null {
  const run = input.run;
  if (!run) return null;
  const entries = input.providerInstanceEntries ?? [];
  const providerEntry =
    entries.find((entry) => entry.instanceId === run.providerInstanceId) ??
    entries.find(
      (entry) =>
        run.modelSelection?.instanceId !== undefined &&
        entry.instanceId === run.modelSelection.instanceId,
    ) ??
    null;

  const { providerLabel, accountLabel } = providerEntry
    ? extractProviderAndAccount(providerEntry)
    : {
        providerLabel: formatFallbackProviderId(run.providerInstanceId),
        accountLabel: null,
      };
  const modelLabel = resolveModelLabel(providerEntry, run.modelSelection?.model);
  const effortLabel = extractEffortLabel(run.modelSelection);

  if (!providerLabel && !modelLabel) return null;

  return {
    providerEntry,
    providerLabel,
    modelLabel,
    effortLabel,
    accountLabel,
  };
}

function formatFallbackProviderId(instanceId: ProviderInstanceId): string {
  const raw = String(instanceId).trim();
  if (!raw) return "";
  const prefix = raw.split(":")[0] ?? raw;
  return PROVIDER_DISPLAY_NAMES[prefix as keyof typeof PROVIDER_DISPLAY_NAMES] ?? prefix;
}

function toTimestampMs(value: DateTime.Utc | string | null | undefined): number | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "string") {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return DateTime.toEpochMillis(value);
}

/**
 * Formats an elapsed duration in milliseconds concisely (e.g. "12s", "3m01s", "1h02m").
 */
export function formatAssistantTurnDurationMs(
  durationMs: number | null | undefined,
): string | null {
  if (
    durationMs === null ||
    durationMs === undefined ||
    !Number.isFinite(durationMs) ||
    durationMs < 0
  ) {
    return null;
  }
  const totalSeconds = Math.max(1, Math.round(durationMs / 1000));
  if (totalSeconds < 60) {
    return `${totalSeconds}s`;
  }
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  if (hours > 0) {
    return `${hours}h${String(minutes).padStart(2, "0")}m`;
  }
  return `${minutes}m${String(seconds).padStart(2, "0")}s`;
}

/**
 * Formats a turn's elapsed duration concisely (e.g. "12s", "3m01s", "1h02m").
 */
export function formatAssistantTurnDuration(input: {
  readonly startedAt: DateTime.Utc | string | null | undefined;
  readonly completedAt: DateTime.Utc | string | null | undefined;
}): string | null {
  const startMs = toTimestampMs(input.startedAt);
  const endMs = toTimestampMs(input.completedAt);
  if (startMs === null || endMs === null) return null;
  return formatAssistantTurnDurationMs(Math.max(0, endMs - startMs));
}

export function formatAssistantContextUsage(
  contextWindow: ContextWindowSnapshot | null | undefined,
): AssistantContextUsageSummary | null {
  if (
    !contextWindow ||
    !Number.isFinite(contextWindow.usedTokens) ||
    contextWindow.usedTokens <= 0
  ) {
    return null;
  }
  const percentageText =
    contextWindow.usedPercentage !== null && Number.isFinite(contextWindow.usedPercentage)
      ? `${Math.max(0, Math.min(100, contextWindow.usedPercentage)).toFixed(1)}%`
      : null;
  const tokensText = formatContextWindowTokens(contextWindow.usedTokens);
  return { percentageText, tokensText };
}

const UNSETTLED_RUN_STATUSES = new Set<OrchestrationV2RunStatus>([
  "preparing",
  "queued",
  "starting",
  "running",
  "waiting",
]);

export function resolveActiveTurnRunId(
  runningRunId: RunId | null | undefined,
  latestRun:
    | { readonly runId: RunId; readonly status: OrchestrationV2RunStatus }
    | null
    | undefined,
): RunId | null {
  if (runningRunId) return runningRunId;
  if (latestRun && UNSETTLED_RUN_STATUSES.has(latestRun.status)) {
    return latestRun.runId;
  }
  return null;
}

export interface TurnHeaderOwnership {
  readonly workingShowsTurnHeader: boolean;
  readonly turnFoldRunIdsWithHeader: ReadonlySet<RunId>;
  readonly assistantMessageRowIdsWithHeader: ReadonlySet<string>;
}

type TurnHeaderOwnershipRow =
  | { readonly kind: "working" }
  | { readonly kind: "turn-fold"; readonly runId: RunId }
  | {
      readonly kind: "message";
      readonly id: string;
      readonly message: { readonly role: string; readonly runId?: RunId | null };
      readonly projectedItem?: { readonly item: { readonly runId: RunId | null } };
    }
  | { readonly kind: string };

/**
 * Decides which row renders the agent/model/account header for each turn so it
 * appears as soon as a turn starts working and never duplicates across working,
 * turn-fold, and assistant message rows for the same run.
 */
export function resolveTurnHeaderOwnership(input: {
  readonly rows: ReadonlyArray<TurnHeaderOwnershipRow>;
  readonly activeRunId: RunId | null;
}): TurnHeaderOwnership {
  const coveredRunIds = new Set<RunId>();
  const turnFoldRunIdsWithHeader = new Set<RunId>();
  const assistantMessageRowIdsWithHeader = new Set<string>();

  const workingShowsTurnHeader = input.rows.some((row) => row.kind === "working");
  if (workingShowsTurnHeader && input.activeRunId !== null) {
    coveredRunIds.add(input.activeRunId);
  }

  for (const row of input.rows) {
    if (row.kind !== "turn-fold" || !("runId" in row)) continue;
    if (String(row.runId).includes(":steer:") || coveredRunIds.has(row.runId)) continue;
    turnFoldRunIdsWithHeader.add(row.runId);
    coveredRunIds.add(row.runId);
  }

  for (const row of input.rows) {
    if (row.kind !== "message" || !("message" in row) || row.message.role !== "assistant") {
      continue;
    }
    const runId = row.projectedItem?.item.runId ?? row.message.runId ?? null;
    if (runId === null || coveredRunIds.has(runId)) continue;
    assistantMessageRowIdsWithHeader.add(row.id);
    coveredRunIds.add(runId);
  }

  return {
    workingShowsTurnHeader,
    turnFoldRunIdsWithHeader,
    assistantMessageRowIdsWithHeader,
  };
}
