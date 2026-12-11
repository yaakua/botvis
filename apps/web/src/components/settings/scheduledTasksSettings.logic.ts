import { isListedThreadLineage, isWebhookDedupeTemplate } from "@t3tools/contracts";
import {
  EnvironmentId,
  MAX_WEBHOOK_DELIVERY_AGE_MINUTES,
  type ProjectId,
  ScheduledTaskId,
  type ScheduledTask,
  type ScheduledTaskSchedule,
  type ScheduledTaskThreadMode,
  type ScheduledTaskUpsertSchedule,
  scheduledTaskThreadMode,
  type ModelSelection,
  type RuntimeMode,
  type ProviderInteractionMode,
  type ServerSettings,
  type ThreadId,
} from "@t3tools/contracts";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import {
  parseMaxDeliveryAge,
  parseWebhookFilterDrafts,
  webhookFilterDrafts,
  webhookFilterDraftsChanged,
  type WebhookFilterDraft,
} from "@t3tools/client-runtime/scheduled-task-webhook";
import { scheduleTimeZoneLabel } from "@t3tools/client-runtime/scheduled-task-time-zone";
import { msg } from "gt-react";

import {
  resolveProjectSettings,
  type LegacyProjectSettingsFields,
} from "@t3tools/shared/projectSettings";
import { getActiveLocale, m, type MessageResolver } from "../../i18n/messages";
import type { ProviderInstanceEntry } from "../../providerInstances";

import type { ResolvedSettingsScope } from "./settingsScope";

/** Abbreviated weekday name, 0 = Sunday. */
export function weekdayShortLabel(day: number, locale: string = getActiveLocale()): string {
  // 2024-01-07 was a Sunday.
  return new Intl.DateTimeFormat(locale, { weekday: "short", timeZone: "UTC" }).format(
    new Date(Date.UTC(2024, 0, 7 + day)),
  );
}

const ONCE_FORMATTER = new Intl.DateTimeFormat(undefined, {
  dateStyle: "medium",
  timeStyle: "short",
});

export function scheduleLabel(
  schedule: ScheduledTaskSchedule,
  timeZone?: string,
  runAt?: string | null,
  resolve: MessageResolver = m,
  locale: string = getActiveLocale(),
): string {
  if (schedule.type === "webhook") return resolve(msg("On webhook"));
  if (schedule.type === "once") {
    return resolve(msg("Once, {time}", { time: ONCE_FORMATTER.format(new Date(schedule.runAt)) }));
  }
  if (schedule.type === "interval") {
    const minutes = schedule.everyMs / 60_000;
    return Number.isInteger(minutes)
      ? resolve(msg("Every {minutes} min", { minutes }))
      : resolve(msg("Every {seconds} sec", { seconds: Math.round(schedule.everyMs / 1000) }));
  }
  const weekdays = schedule.weekdays ?? [];
  const time = schedule.timeOfDay;
  const zone = scheduleTimeZoneLabel(timeZone, runAt);
  if (weekdays.length === 0) {
    return zone === undefined
      ? resolve(msg("Daily at {time}", { time }))
      : resolve(msg("Daily at {time} {zone}", { time, zone }));
  }
  if (weekdays.length === 5 && weekdays.every((day) => day >= 1 && day <= 5)) {
    return zone === undefined
      ? resolve(msg("Weekdays at {time}", { time }))
      : resolve(msg("Weekdays at {time} {zone}", { time, zone }));
  }
  const days = weekdays
    .map((day) => (day >= 0 && day <= 6 ? weekdayShortLabel(day, locale) : ""))
    .join(", ");
  return zone === undefined
    ? resolve(msg("{days} at {time}", { days, time }))
    : resolve(msg("{days} at {time} {zone}", { days, time, zone }));
}

export function matchesScheduledTaskScope(
  scope: ResolvedSettingsScope,
  environmentId: EnvironmentId,
  projectId: ProjectId,
): boolean {
  if (scope.kind === "unavailable" || !scope.environmentIds.includes(environmentId)) return false;
  if (scope.kind === "project" || scope.kind === "checkout") {
    return scope.members.some(
      (member) => member.environmentId === environmentId && member.id === projectId,
    );
  }
  return true;
}

export function validateScheduledTasksSearch(raw: Record<string, unknown>) {
  return {
    ...(typeof raw.environmentId === "string" && raw.environmentId.trim()
      ? { environmentId: EnvironmentId.make(raw.environmentId) }
      : {}),
    ...(typeof raw.taskId === "string" && raw.taskId.trim()
      ? { taskId: ScheduledTaskId.make(raw.taskId) }
      : {}),
  };
}

export type ScheduleMode = "fixed" | "once" | "interval" | "webhook";
export type WorkspaceMode = "root" | "worktree" | "existing_worktree";

export interface DraftState {
  readonly editingId: string | null;
  readonly title: string;
  readonly prompt: string;
  readonly enabled: boolean;
  readonly scheduleMode: ScheduleMode;
  readonly intervalMinutes: string;
  readonly timeOfDay: string;
  /** Local date and time as a `datetime-local` input value, such as 2026-11-02T15:00. */
  readonly runAt: string;
  /** The stored ISO run time, sent back unchanged when the field was not edited. */
  readonly savedRunAt: string;
  readonly weekdays: ReadonlySet<number>;
  readonly projectId: string;
  readonly threadId: string;
  readonly threadMode: ScheduledTaskThreadMode;
  readonly workspaceMode: WorkspaceMode;
  readonly baseRef: string;
  readonly startFromOrigin: boolean;
  readonly existingWorktreePath: string;
  readonly modelKey: string;
  readonly runtimeMode: RuntimeMode;
  readonly interactionMode: ProviderInteractionMode;
  /** Retain the source selection's provider options when the picker leaves instanceId:model unchanged. */
  readonly baseModelSelection: ModelSelection | null;
  readonly signatureEnabled: boolean;
  readonly signatureHeader: string;
  readonly signatureEncoding: "hex" | "base64";
  readonly signaturePrefix: string;
  /** Write-only: empty keeps the secret already stored on the server. */
  readonly signatureSecret: string;
  readonly maxDeliveryAgeMinutes: string;
  readonly replayKey: string;
  readonly coalesceKey: string;
  readonly coalesceWindowSeconds: string;
  readonly filters: ReadonlyArray<WebhookFilterDraft>;
  /** The filter rows the form opened with. */
  readonly savedFilters: ReadonlyArray<WebhookFilterDraft>;
}

export const WEBHOOK_SIGNATURE_DEFAULTS = {
  signatureHeader: "x-hub-signature-256",
  signatureEncoding: "hex",
  signaturePrefix: "sha256=",
} as const;

/** Formats a date as a `datetime-local` input value in the browser's time zone. */
export function toDateTimeLocalValue(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function scheduleDraftErrors(draft: DraftState, resolve: MessageResolver = m) {
  const invalidRunTime = (description: string) => [
    { title: resolve(msg("Invalid run time")), description },
  ];
  if (draft.scheduleMode === "once") {
    const runAt = new Date(draft.runAt);
    if (Number.isNaN(runAt.getTime())) return invalidRunTime(resolve(msg("Pick a date and time.")));
    // A time skipped by a daylight saving change parses to a different clock time.
    if (toDateTimeLocalValue(runAt) !== draft.runAt)
      return invalidRunTime(resolve(msg("That time does not exist in your time zone.")));
    return [];
  }
  if (draft.scheduleMode === "fixed" && !draft.timeOfDay)
    return invalidRunTime(resolve(msg("Pick a time.")));
  if (draft.scheduleMode !== "webhook") return [];
  if (parseMaxDeliveryAge(draft.maxDeliveryAgeMinutes) === undefined)
    return [
      {
        title: resolve(msg("Invalid age limit")),
        description: resolve(
          msg("Enter whole minutes from 1 to {max}, or leave it blank.", {
            max: MAX_WEBHOOK_DELIVERY_AGE_MINUTES,
          }),
        ),
      },
    ];
  const errors: Array<{ title: string; description: string }> = [];
  for (const [description, value] of [
    [msg("Duplicate request key must contain a valid request placeholder."), draft.replayKey],
    [msg("Coalesce key must contain a valid request placeholder."), draft.coalesceKey],
  ] as const) {
    if (value.trim() && !isWebhookDedupeTemplate(value.trim()))
      errors.push({
        title: resolve(msg("Invalid webhook settings")),
        description: resolve(description),
      });
  }
  const window = draft.coalesceWindowSeconds.trim();
  if (window && (!Number.isInteger(Number(window)) || Number(window) < 10 || Number(window) > 3600))
    errors.push({
      title: resolve(msg("Invalid webhook settings")),
      description: resolve(msg("Coalesce window must be whole seconds from 10 to 3600.")),
    });
  return errors;
}

const WEBHOOK_DELIVERY_LABELS: Record<string, string> = {
  dispatch_failed: msg("Run failed"),
  duplicate: msg("Duplicate", { $context: "webhook delivery outcome" }),
  coalesced: msg("Coalesced"),
  filtered: msg("Filtered", { $context: "webhook delivery outcome" }),
  rejected_signature: msg("Bad signature"),
  disabled: msg("Task paused"),
  rate_limited: msg("Rate limited"),
  expired: msg("Too old"),
};

export function webhookDeliveryLabel(
  delivery: {
    readonly outcome: string;
    readonly pendingWindow?: boolean | undefined;
  },
  resolve: MessageResolver = m,
) {
  if (delivery.outcome === "accepted") {
    return delivery.pendingWindow
      ? resolve(msg("Opened window"))
      : resolve(msg("Ran", { $context: "webhook delivery outcome" }));
  }
  const label = WEBHOOK_DELIVERY_LABELS[delivery.outcome];
  return label ? resolve(label) : delivery.outcome.replaceAll("_", " ");
}

export function scheduleFromDraft(draft: DraftState): ScheduledTaskUpsertSchedule | null {
  if (scheduleDraftErrors(draft).length > 0) return null;
  if (draft.scheduleMode === "once") {
    const saved = draft.savedRunAt ? new Date(draft.savedRunAt) : null;
    if (saved !== null && toDateTimeLocalValue(saved) === draft.runAt)
      return { type: "once", runAt: draft.savedRunAt };
    // A `datetime-local` value has no offset. In an hour that repeats when clocks go
    // back, keep the saved time's offset; otherwise Date reads it as local time.
    const withSavedOffset =
      saved === null
        ? null
        : new Date(Date.parse(`${draft.runAt}Z`) + saved.getTimezoneOffset() * 60_000);
    return {
      type: "once",
      runAt:
        withSavedOffset !== null && toDateTimeLocalValue(withSavedOffset) === draft.runAt
          ? withSavedOffset.toISOString()
          : new Date(draft.runAt).toISOString(),
    };
  }
  if (draft.scheduleMode === "webhook") {
    const maxDeliveryAgeMinutes = parseMaxDeliveryAge(draft.maxDeliveryAgeMinutes);
    const replayKey = draft.replayKey.trim();
    const coalesceKey = draft.coalesceKey.trim();
    const coalesceWindowSeconds = draft.coalesceWindowSeconds.trim()
      ? Number(draft.coalesceWindowSeconds)
      : undefined;
    if (maxDeliveryAgeMinutes === undefined) return null;
    const parsedFilters = parseWebhookFilterDrafts(draft.filters);
    if (!("filters" in parsedFilters)) return null;
    const secret = draft.signatureSecret.trim();
    return {
      type: "webhook",
      signature: draft.signatureEnabled
        ? {
            header: draft.signatureHeader.trim(),
            encoding: draft.signatureEncoding,
            prefix: draft.signaturePrefix,
            ...(secret ? { secret } : {}),
          }
        : null,
      maxDeliveryAgeMinutes,
      ...(replayKey || coalesceKey || coalesceWindowSeconds !== undefined
        ? {
            dedupe: {
              ...(replayKey ? { replayKey } : {}),
              ...(coalesceKey ? { coalesceKey } : {}),
              ...(coalesceWindowSeconds === undefined ? {} : { coalesceWindowSeconds }),
            },
          }
        : { dedupe: {} }),
      // Only edited filters are sent; the server keeps the stored ones otherwise.
      ...(webhookFilterDraftsChanged(draft.savedFilters, draft.filters)
        ? { filters: parsedFilters.filters }
        : {}),
    };
  }
  if (draft.scheduleMode === "interval") {
    const everyMs = Math.round(Number(draft.intervalMinutes) * 60_000);
    return { type: "interval", everyMs };
  }
  const selectedEveryDay = draft.weekdays.size === 0 || draft.weekdays.size === 7;
  return {
    type: "fixed_time",
    timeOfDay: draft.timeOfDay,
    ...(selectedEveryDay ? {} : { weekdays: [...draft.weekdays].toSorted() }),
  };
}

export function taskToDraft(task: ScheduledTask): DraftState {
  const schedule = task.schedule;
  const filters = webhookFilterDrafts(schedule.type === "webhook" ? schedule.filters : undefined);
  const weekdays =
    schedule.type === "fixed_time" && schedule.weekdays && schedule.weekdays.length > 0
      ? new Set(schedule.weekdays)
      : new Set([0, 1, 2, 3, 4, 5, 6]);
  return {
    editingId: task.id,
    title: task.title,
    prompt: task.prompt,
    enabled: task.enabled,
    scheduleMode: schedule.type === "fixed_time" ? "fixed" : schedule.type,
    intervalMinutes:
      schedule.type === "interval" ? String(Math.max(1, schedule.everyMs / 60_000)) : "15",
    // A time input shows nothing for an unpadded hour such as 9:05, which agents may save.
    timeOfDay: schedule.type === "fixed_time" ? schedule.timeOfDay.padStart(5, "0") : "09:00",
    runAt: schedule.type === "once" ? toDateTimeLocalValue(new Date(schedule.runAt)) : "",
    savedRunAt: schedule.type === "once" ? schedule.runAt : "",
    weekdays,
    projectId: task.projectId,
    threadId: task.threadId ?? "",
    threadMode: scheduledTaskThreadMode(task),
    workspaceMode: task.workspaceStrategy.type,
    baseRef: task.workspaceStrategy.type === "worktree" ? task.workspaceStrategy.baseRef : "",
    startFromOrigin:
      task.workspaceStrategy.type === "worktree"
        ? (task.workspaceStrategy.startFromOrigin ?? false)
        : true,
    existingWorktreePath:
      task.workspaceStrategy.type === "existing_worktree"
        ? task.workspaceStrategy.worktreePath
        : "",
    modelKey: `${task.modelSelection.instanceId}:${task.modelSelection.model}`,
    runtimeMode: task.runtimeMode,
    interactionMode: task.interactionMode,
    baseModelSelection: task.modelSelection,
    ...(schedule.type === "webhook" && schedule.signature !== null
      ? {
          signatureEnabled: true,
          signatureHeader: schedule.signature.header,
          signatureEncoding: schedule.signature.encoding,
          signaturePrefix: schedule.signature.prefix,
        }
      : { signatureEnabled: false, ...WEBHOOK_SIGNATURE_DEFAULTS }),
    signatureSecret: "",
    replayKey: schedule.type === "webhook" ? (schedule.dedupe?.replayKey ?? "") : "",
    coalesceKey: schedule.type === "webhook" ? (schedule.dedupe?.coalesceKey ?? "") : "",
    coalesceWindowSeconds:
      schedule.type === "webhook" && schedule.dedupe?.coalesceWindowSeconds !== undefined
        ? String(schedule.dedupe.coalesceWindowSeconds)
        : "",
    maxDeliveryAgeMinutes:
      schedule.type === "webhook" && schedule.maxDeliveryAgeMinutes != null
        ? String(schedule.maxDeliveryAgeMinutes)
        : "",
    filters,
    savedFilters: filters,
  };
}

export function moveDraftToThread(
  draft: DraftState,
  thread: { readonly id: ThreadId; readonly projectId: ProjectId },
): DraftState {
  return {
    ...draft,
    threadId: thread.id,
    projectId: thread.projectId,
    threadMode: draft.threadMode === "new_thread" ? "continue" : draft.threadMode,
  };
}

/** Leaves the thread but keeps the mode. Matches MCP: new threads stay out of the shared checkout. */
export function unbindDraftFromThread(draft: DraftState): DraftState {
  if (!draft.threadId) return draft;
  return {
    ...draft,
    threadId: "",
    ...(draft.workspaceMode === "root"
      ? { workspaceMode: "worktree" as const, startFromOrigin: true }
      : {}),
  };
}

export function changeDraftProject(draft: DraftState, projectId: string): DraftState {
  if (projectId === draft.projectId) return draft;
  return { ...unbindDraftFromThread(draft), projectId };
}

/** Threads a task can move to. The current one is left out; the picker always shows it. */
export function scheduledTaskDestinationThreads(
  threads: ReadonlyArray<EnvironmentThreadShell>,
  target: {
    readonly environmentId: EnvironmentId;
    readonly projectId: string;
    readonly currentThreadId: ThreadId | null;
    readonly query: string;
  },
): ReadonlyArray<EnvironmentThreadShell> {
  const search = target.query.trim().toLocaleLowerCase();
  return threads
    .filter(
      (thread) =>
        thread.environmentId === target.environmentId &&
        thread.projectId === target.projectId &&
        thread.id !== target.currentThreadId &&
        thread.archivedAt === null &&
        isListedThreadLineage(thread.lineage) &&
        thread.title.toLocaleLowerCase().includes(search),
    )
    .toSorted((left, right) => right.updatedAt.localeCompare(left.updatedAt));
}

export function scheduledTaskDefaultModel(
  settings: ServerSettings,
  project: (LegacyProjectSettingsFields & { readonly id: ProjectId }) | null,
  entries: readonly ProviderInstanceEntry[],
): ModelSelection | null {
  const available = entries.filter(
    (entry) =>
      entry.enabled &&
      entry.installed &&
      entry.isAvailable &&
      entry.snapshot.auth.status !== "unauthenticated",
  );
  const configured = resolveProjectSettings(settings, project?.id ?? null, project).settings
    .defaultModelSelection;
  for (const selection of [configured, settings.defaultModelSelection]) {
    if (
      selection &&
      available.some(
        (entry) =>
          entry.instanceId === selection.instanceId &&
          entry.models.find((model) => model.slug === selection.model)?.isLegacy !== true,
      )
    )
      return selection;
  }
  const models = available.flatMap((entry) =>
    entry.models
      .filter((model) => !model.isLegacy)
      .map((model) => ({ instanceId: entry.instanceId, model })),
  );
  const fallback = models.find(({ model }) => model.isDefault) ?? models[0];
  return fallback ? { instanceId: fallback.instanceId, model: fallback.model.slug } : null;
}

/**
 * A new task's project: a pinned open project, then any open one. An archived
 * project only when Settings is scoped to it, so that scope can still save.
 */
export function defaultScheduledTaskProjectId<
  TProject extends {
    readonly id: ProjectId;
    readonly pinnedAt?: string | null | undefined;
    readonly archivedAt?: string | null | undefined;
  },
>(scopedProjects: ReadonlyArray<TProject>, scope: ResolvedSettingsScope): ProjectId | "" {
  const open = scopedProjects.filter((project) => project.archivedAt == null);
  const scopedToProject = scope.kind === "project" || scope.kind === "checkout";
  return (
    (
      open.find((project) => project.pinnedAt != null) ??
      open[0] ??
      (scopedToProject ? scopedProjects[0] : undefined)
    )?.id ?? ""
  );
}

export type ScheduledTaskTargetKind = "project" | "bot";
export type BotScheduleMode = "fixed" | "interval" | "cron";
export type BotScheduleProjectScopeMode = "none" | "inherit_bot" | "filter" | "explicit";
export type BotScheduleConcurrencyPolicy = "allow" | "queue" | "skip";
export type BotScheduleMisfirePolicy = "skip" | "run_once" | "catch_up";

export interface BotScheduleExecutorSpecLike {
  readonly instanceId?: string | undefined;
  readonly provider?: string | undefined;
  readonly model?: string | undefined;
  readonly roleHint?: string | undefined;
  readonly instructionsOverride?: string | undefined;
  readonly runtimeMode?: string | undefined;
  readonly permissionMode?: string | null | undefined;
  readonly skillIds?: ReadonlyArray<string> | undefined;
  readonly modelOptions?:
    | ReadonlyArray<{
        readonly id: string;
        readonly value: string | boolean;
      }>
    | undefined;
}

export interface BotScheduleLike {
  readonly id: string;
  readonly name: string;
  readonly promptTemplate: string;
  readonly cron: string;
  readonly timezone: string;
  readonly enabled: boolean;
  readonly botId: string;
  readonly projectScopeMode?: BotScheduleProjectScopeMode | undefined;
  readonly filterTags?: ReadonlyArray<string> | undefined;
  readonly targetProjectIds: ReadonlyArray<string>;
  readonly inheritBotMemory?: boolean | undefined;
  readonly inheritBotSkills?: boolean | undefined;
  readonly executorOverride?: BotScheduleExecutorSpecLike | null | undefined;
  readonly concurrencyPolicy: BotScheduleConcurrencyPolicy;
  readonly misfirePolicy: BotScheduleMisfirePolicy;
  readonly maxActiveOccurrences: number;
  readonly nextRunAt: string | null;
  readonly lastRunAt: string | null;
}

export interface BotScheduleDraft {
  readonly editingId: string | null;
  readonly name: string;
  readonly botId: string;
  readonly promptTemplate: string;
  readonly enabled: boolean;
  readonly scheduleMode: BotScheduleMode;
  readonly timeOfDay: string;
  readonly weekdays: ReadonlySet<number>;
  readonly intervalMinutes: string;
  readonly cron: string;
  readonly timezone: string;
  readonly projectScopeMode: BotScheduleProjectScopeMode;
  readonly filterTagsText: string;
  readonly targetProjectIds: ReadonlyArray<string>;
  readonly inheritBotMemory: boolean;
  readonly inheritBotSkills: boolean;
  readonly modelKey: string;
  readonly concurrencyPolicy: BotScheduleConcurrencyPolicy;
  readonly misfirePolicy: BotScheduleMisfirePolicy;
  readonly maxActiveOccurrences: string;
  readonly baseExecutorOverride: BotScheduleExecutorSpecLike | null;
}

const BOT_CRON_MACROS: Readonly<Record<string, string>> = {
  "@hourly": "0 * * * *",
  "@daily": "0 0 * * *",
  "@midnight": "0 0 * * *",
  "@weekly": "0 0 * * 0",
  "@monthly": "0 0 1 * *",
};

function parseCronWeekdays(field: string): Set<number> | null {
  if (field === "*") return new Set([0, 1, 2, 3, 4, 5, 6]);
  const days = new Set<number>();
  for (const rawPart of field.split(",")) {
    const part = rawPart.trim();
    if (!part) return null;
    if (part.includes("/")) return null;
    if (part.includes("-")) {
      const bounds = part.split("-");
      if (bounds.length !== 2) return null;
      const start = Number(bounds[0]);
      const end = Number(bounds[1]);
      if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end > 7 || start > end)
        return null;
      for (let d = start; d <= end; d += 1) {
        days.add(d === 7 ? 0 : d);
      }
    } else {
      const value = Number(part);
      if (!Number.isInteger(value) || value < 0 || value > 7) return null;
      days.add(value === 7 ? 0 : value);
    }
  }
  return days.size > 0 ? days : null;
}

export function parseBotScheduleCron(
  rawCron: string,
): Pick<BotScheduleDraft, "scheduleMode" | "timeOfDay" | "weekdays" | "intervalMinutes" | "cron"> {
  const trimmed = rawCron.trim();
  const expanded = BOT_CRON_MACROS[trimmed.toLowerCase()] ?? trimmed;
  const fields = expanded.split(/\s+/);
  const fallback = {
    scheduleMode: "cron" as const,
    timeOfDay: "09:00",
    weekdays: new Set([1, 2, 3, 4, 5]),
    intervalMinutes: "15",
    cron: trimmed || "0 9 * * 1-5",
  };
  if (fields.length !== 5) return fallback;
  const [minField = "", hourField = "", domField = "", monthField = "", dowField = ""] = fields;

  if (domField === "*" && monthField === "*" && dowField === "*") {
    if (minField === "*" && hourField === "*") {
      return { ...fallback, scheduleMode: "interval", intervalMinutes: "1", cron: expanded };
    }
    const minStep = /^\*\/(\d+)$/.exec(minField);
    if (minStep && hourField === "*") {
      const step = Number(minStep[1]);
      if (Number.isInteger(step) && step >= 1 && step <= 59) {
        return {
          ...fallback,
          scheduleMode: "interval",
          intervalMinutes: String(step),
          cron: expanded,
        };
      }
    }
    if (minField === "0" && hourField === "*") {
      return { ...fallback, scheduleMode: "interval", intervalMinutes: "60", cron: expanded };
    }
    const hourStep = /^\*\/(\d+)$/.exec(hourField);
    if (minField === "0" && hourStep) {
      const step = Number(hourStep[1]);
      if (Number.isInteger(step) && step >= 2 && step <= 23) {
        return {
          ...fallback,
          scheduleMode: "interval",
          intervalMinutes: String(step * 60),
          cron: expanded,
        };
      }
    }
  }

  if (domField === "*" && monthField === "*" && /^\d+$/.test(minField) && /^\d+$/.test(hourField)) {
    const minute = Number(minField);
    const hour = Number(hourField);
    const weekdays = parseCronWeekdays(dowField);
    if (minute >= 0 && minute <= 59 && hour >= 0 && hour <= 23 && weekdays !== null) {
      return {
        ...fallback,
        scheduleMode: "fixed",
        timeOfDay: `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`,
        weekdays,
        cron: expanded,
      };
    }
  }

  return fallback;
}

export function botScheduleCronFromDraft(
  draft: Pick<
    BotScheduleDraft,
    "scheduleMode" | "timeOfDay" | "weekdays" | "intervalMinutes" | "cron"
  >,
): string | null {
  if (draft.scheduleMode === "cron") {
    const trimmed = draft.cron.trim();
    if (!trimmed) return null;
    if (trimmed.toLowerCase() in BOT_CRON_MACROS) return trimmed;
    const fields = trimmed.split(/\s+/);
    return fields.length === 5 ? trimmed : null;
  }
  if (draft.scheduleMode === "interval") {
    const minutes = Number(draft.intervalMinutes);
    if (!Number.isInteger(minutes) || minutes < 1) return null;
    if (minutes === 1) return "* * * * *";
    if (minutes <= 59) return `*/${minutes} * * * *`;
    if (minutes % 60 === 0) {
      const hours = minutes / 60;
      if (hours === 1) return "0 * * * *";
      if (hours <= 23) return `0 */${hours} * * *`;
      if (hours === 24) return "0 0 * * *";
    }
    return null;
  }
  const match = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(draft.timeOfDay.trim());
  if (!match) return null;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  const selectedEveryDay = draft.weekdays.size === 0 || draft.weekdays.size === 7;
  if (selectedEveryDay) {
    return `${minute} ${hour} * * *`;
  }
  const sorted = [...draft.weekdays].toSorted((a, b) => a - b);
  const isWeekdays =
    sorted.length === 5 &&
    sorted[0] === 1 &&
    sorted[1] === 2 &&
    sorted[2] === 3 &&
    sorted[3] === 4 &&
    sorted[4] === 5;
  return `${minute} ${hour} * * ${isWeekdays ? "1-5" : sorted.join(",")}`;
}

export function botScheduleTargetScope(
  projectScopeMode: BotScheduleProjectScopeMode,
  targetProjectIds: ReadonlyArray<string>,
): "bot" | "project" | "portfolio" {
  if (projectScopeMode === "none") return "bot";
  if (projectScopeMode === "explicit" && targetProjectIds.length === 1) return "project";
  return "portfolio";
}

export function resolveBotScheduleModelKey(
  spec: BotScheduleExecutorSpecLike | null | undefined,
  entries: ReadonlyArray<ProviderInstanceEntry>,
): string {
  const model = spec?.model?.trim();
  if (!model) return "";
  if (spec?.instanceId?.trim()) {
    return `${spec.instanceId.trim()}:${model}`;
  }
  const provider = spec?.provider?.trim().toLowerCase();
  if (provider) {
    const matched = entries.find((entry) => {
      const driver =
        String(entry.driverKind) === "claudeAgent" ? "claude" : String(entry.driverKind);
      return (
        driver.toLowerCase() === provider || String(entry.instanceId).toLowerCase() === provider
      );
    });
    if (matched) return `${matched.instanceId}:${model}`;
  }
  return "";
}

export function botScheduleToDraft(
  schedule: BotScheduleLike,
  entries: ReadonlyArray<ProviderInstanceEntry>,
): BotScheduleDraft {
  const parsed = parseBotScheduleCron(schedule.cron);
  return {
    editingId: schedule.id,
    name: schedule.name,
    botId: schedule.botId,
    promptTemplate: schedule.promptTemplate,
    enabled: schedule.enabled,
    scheduleMode: parsed.scheduleMode,
    timeOfDay: parsed.timeOfDay,
    weekdays: parsed.weekdays,
    intervalMinutes: parsed.intervalMinutes,
    cron: schedule.cron,
    timezone: schedule.timezone || "UTC",
    projectScopeMode: schedule.projectScopeMode ?? "none",
    filterTagsText: (schedule.filterTags ?? []).join(", "),
    targetProjectIds: [...schedule.targetProjectIds],
    inheritBotMemory: schedule.inheritBotMemory ?? true,
    inheritBotSkills: schedule.inheritBotSkills ?? true,
    modelKey: resolveBotScheduleModelKey(schedule.executorOverride, entries),
    concurrencyPolicy: schedule.concurrencyPolicy,
    misfirePolicy: schedule.misfirePolicy,
    maxActiveOccurrences: String(Math.max(1, schedule.maxActiveOccurrences || 1)),
    baseExecutorOverride: schedule.executorOverride ?? null,
  };
}

export function botScheduleSummaryLabel(
  cron: string,
  timeZone?: string,
  nextRunAt?: string | null,
  resolve: MessageResolver = m,
  locale: string = getActiveLocale(),
): string {
  const parsed = parseBotScheduleCron(cron);
  if (parsed.scheduleMode === "fixed") {
    const selectedEveryDay = parsed.weekdays.size === 0 || parsed.weekdays.size === 7;
    return scheduleLabel(
      {
        type: "fixed_time",
        timeOfDay: parsed.timeOfDay,
        ...(selectedEveryDay ? {} : { weekdays: [...parsed.weekdays].toSorted((a, b) => a - b) }),
      },
      timeZone,
      nextRunAt,
      resolve,
      locale,
    );
  }
  if (parsed.scheduleMode === "interval") {
    return scheduleLabel(
      { type: "interval", everyMs: Number(parsed.intervalMinutes) * 60_000 },
      timeZone,
      nextRunAt,
      resolve,
      locale,
    );
  }
  const zone = scheduleTimeZoneLabel(timeZone, nextRunAt);
  return zone ? `${cron} · ${zone}` : cron;
}
