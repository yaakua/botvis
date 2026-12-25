import { useCallback, useSyncExternalStore } from "react";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import type {
  InboxTask,
  ProjectInstance,
  QuickCommand,
  QuickCommandProposal,
  QuickCommandRun,
  Schedule,
  ScheduleOccurrence,
} from "@botvis/contracts";

import type { BotRosterItem } from "../api.ts";
import type { HostScheduledTaskLike } from "../scheduledTasksAdapter.ts";
import type { BotConnectorRailStatusSummary } from "./botConnectorReadiness.logic.ts";
import type { TaskSessionTarget } from "./BotTaskStatusBar.logic.ts";
import type { PendingThreadProjectAction } from "./BotvisThreadIntegration.logic.ts";
import type { SessionBackgroundTaskItem } from "./sessionBackgroundTasks.logic.ts";

export function makeBotRightPanelThreadKey(
  environmentId: EnvironmentId | string,
  threadId: ThreadId | string,
): string {
  return `${String(environmentId)}::${String(threadId)}`;
}

export interface BotRightPanelBridgeState {
  readonly botId: string;
  readonly bot?: BotRosterItem | null | undefined;
  readonly connectorStatus?: BotConnectorRailStatusSummary | undefined;
  readonly onOpenChangedFiles?: (() => void) | undefined;
  readonly onConnectorsChanged?: (() => void | Promise<void>) | undefined;
  readonly botTasks: ReadonlyArray<InboxTask>;
  readonly botSchedules: ReadonlyArray<Schedule>;
  readonly hostScheduledTasks: ReadonlyArray<HostScheduledTaskLike>;
  readonly scheduleOccurrencesById: ReadonlyMap<string, ReadonlyArray<ScheduleOccurrence>>;
  readonly projectsById: ReadonlyMap<string, ProjectInstance>;
  readonly pendingProposalCount: number;
  readonly pendingProjectActions?: ReadonlyArray<PendingThreadProjectAction> | undefined;
  readonly onLocatePendingProjectAction?: ((messageId: string) => void) | undefined;
  readonly onReviewPendingProjectAction?: ((item: PendingThreadProjectAction) => void) | undefined;
  readonly onCancelPendingProjectAction?: ((messageId: string) => void) | undefined;
  readonly cancellingProjectActionId?: string | null | undefined;
  readonly pendingApprovalCount: number;
  readonly currentConversationId: string | null;
  readonly onOpenSession: (target: TaskSessionTarget) => void;
  readonly onOpenTaskDetail: (taskId: string) => void;
  readonly onOpenScheduleDetail: (scheduleId: string) => void;
  readonly onEditSchedule: (scheduleId: string) => void;
  readonly onToggleSchedule?: ((schedule: Schedule) => void | Promise<void>) | undefined;
  readonly onOpenHostScheduleDetail: (taskId: string) => void;
  readonly onEditHostSchedule: (taskId: string) => void;
  readonly onToggleHostSchedule?:
    | ((task: HostScheduledTaskLike) => void | Promise<void>)
    | undefined;
  readonly togglingScheduleKeys?: ReadonlySet<string> | undefined;
  readonly canToggleHostSchedule?: boolean | undefined;
  readonly onOpenAllSchedules: () => void;
  readonly onOpenBotSchedules: () => void;
  readonly onAbandonTask: (taskId: string) => void;
  readonly abandoningTaskId: string | null;
  readonly onDismissAttention?: ((taskIds: ReadonlyArray<string>) => void) | undefined;
  readonly dismissingAttention?: boolean | undefined;
  readonly onOpenAllTasks: () => void;
  readonly quickCommands: ReadonlyArray<QuickCommand>;
  readonly activeQuickCommandRuns: ReadonlyArray<QuickCommandRun>;
  readonly pendingQuickCommandProposals: ReadonlyArray<QuickCommandProposal>;
  readonly managedProjects: ReadonlyArray<ProjectInstance>;
  readonly allProjects: ReadonlyArray<ProjectInstance>;
  readonly onOpenQuickCommandLogs: (commandId: string, runId?: string | null) => void;
  readonly onQuickCommandsChanged: () => void | Promise<void>;
  readonly sessionBackgroundTasks: ReadonlyArray<SessionBackgroundTaskItem>;
  readonly busyBackgroundTaskId: string | null;
  readonly onStopSessionBackgroundTask: (task: SessionBackgroundTaskItem) => void | Promise<void>;
  readonly onRestartSessionBackgroundTask: (
    task: SessionBackgroundTaskItem,
  ) => void | Promise<void>;
  readonly onOpenSessionBackgroundLogs: (task: SessionBackgroundTaskItem) => void;
  readonly onSendPrompt?: ((text: string) => void) | undefined;
  readonly onInsertPrompt?: ((text: string) => void) | undefined;
}

interface BridgeEntry {
  readonly owner: symbol;
  readonly state: BotRightPanelBridgeState;
}

const entriesByThreadKey = new Map<string, BridgeEntry>();
const listenersByThreadKey = new Map<string, Set<() => void>>();

function notifyThreadListeners(threadKey: string): void {
  const listeners = listenersByThreadKey.get(threadKey);
  if (!listeners) return;
  for (const listener of listeners) {
    listener();
  }
}

export function setBotRightPanelBridgeState(
  threadKey: string,
  owner: symbol,
  state: BotRightPanelBridgeState,
): void {
  entriesByThreadKey.set(threadKey, { owner, state });
  notifyThreadListeners(threadKey);
}

export function clearBotRightPanelBridgeState(threadKey: string, owner: symbol): void {
  const current = entriesByThreadKey.get(threadKey);
  if (!current || current.owner !== owner) return;
  entriesByThreadKey.delete(threadKey);
  notifyThreadListeners(threadKey);
}

export function getBotRightPanelBridgeState(threadKey: string): BotRightPanelBridgeState | null {
  return entriesByThreadKey.get(threadKey)?.state ?? null;
}

export function subscribeBotRightPanelBridgeState(
  threadKey: string,
  listener: () => void,
): () => void {
  let set = listenersByThreadKey.get(threadKey);
  if (!set) {
    set = new Set();
    listenersByThreadKey.set(threadKey, set);
  }
  set.add(listener);
  return () => {
    const existing = listenersByThreadKey.get(threadKey);
    if (!existing) return;
    existing.delete(listener);
    if (existing.size === 0) {
      listenersByThreadKey.delete(threadKey);
    }
  };
}

export function useBotRightPanelBridgeState(
  environmentId: EnvironmentId,
  threadId: ThreadId,
): BotRightPanelBridgeState | null {
  const threadKey = makeBotRightPanelThreadKey(environmentId, threadId);
  const subscribe = useCallback(
    (listener: () => void) => subscribeBotRightPanelBridgeState(threadKey, listener),
    [threadKey],
  );
  const getSnapshot = useCallback(() => getBotRightPanelBridgeState(threadKey), [threadKey]);
  return useSyncExternalStore(subscribe, getSnapshot, () => null);
}
