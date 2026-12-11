import type { Conversation } from "@botvis/contracts";
import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/models";
import type {
  DesktopRunningTaskItem,
  DesktopRunningTasksState,
  RuntimeMode,
} from "@t3tools/contracts";

import { extractConversationIdFromHostThreadId } from "../scheduledTasksAdapter.ts";
import type { BotvisTextTranslator } from "./BotvisSidebarSection.logic.ts";

const BOTVIS_CHAT_PROJECT_ID = "botvis-chat-project";
const INTERNAL_BOTVIS_THREAD_PREFIXES = [
  "botvis:chat-profile:",
  "botvis:schedule-refine:",
  "botvis:onboard:",
] as const;

export interface RunningTasksBuildInput {
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly projects: ReadonlyArray<EnvironmentProject>;
  readonly conversations?: ReadonlyArray<Pick<Conversation, "id" | "botId">>;
  readonly confirmQuitWithRunningTasks: boolean;
  readonly t: BotvisTextTranslator;
}

export interface RecoverableInterruptedTask {
  readonly key: string;
  readonly environmentId: string;
  readonly threadId: string;
  readonly runId: string | null;
  /**
   * Run ID eligible for server-side `manualContinuationOfRunId` resume.
   * Server restart recovery marks in-flight runs as `"cancelled"`, which the orchestrator
   * rejects for `manualContinuationOfRunId`, so this is null for cancelled runs.
   */
  readonly manualContinuationRunId: string | null;
  readonly title: string;
  readonly subtitle?: string;
  readonly kind: "bot" | "thread";
  readonly botId?: string;
  readonly conversationId?: string;
  readonly runtimeMode: RuntimeMode;
  readonly interruptedAt?: string;
}

function isInternalBotvisThread(threadId: string): boolean {
  return INTERNAL_BOTVIS_THREAD_PREFIXES.some((prefix) => threadId.startsWith(prefix));
}

function isListedThread(thread: EnvironmentThreadShell): boolean {
  return (
    thread.archivedAt === null &&
    thread.lineage.relationshipToParent !== "subagent" &&
    thread.lineage.sideChat !== true &&
    !isInternalBotvisThread(thread.id)
  );
}

export function canResumeRunManually(thread: EnvironmentThreadShell): boolean {
  const latestRun = thread.latestRun;
  if (!latestRun) return false;
  if (thread.hasPendingApprovals || thread.hasPendingUserInput) return false;
  return (
    latestRun.status === "interrupted" ||
    (latestRun.status === "failed" && thread.runtime?.lastErrorClass === "usage_limit")
  );
}

export function buildInterruptedTaskRestartPayload(
  task: Pick<RecoverableInterruptedTask, "threadId" | "manualContinuationRunId" | "runtimeMode">,
  continuePrompt: string,
): {
  readonly threadId: string;
  readonly manualContinuationOfRunId?: string;
  readonly text: string;
  readonly runtimeMode: RuntimeMode;
} {
  if (task.manualContinuationRunId) {
    return {
      threadId: task.threadId,
      manualContinuationOfRunId: task.manualContinuationRunId,
      text: "",
      runtimeMode: task.runtimeMode,
    };
  }
  return {
    threadId: task.threadId,
    text: continuePrompt,
    runtimeMode: task.runtimeMode,
  };
}

export function isThreadActiveRuntime(thread: EnvironmentThreadShell): boolean {
  const status = thread.runtime?.status;
  return (
    status === "preparing" ||
    status === "queued" ||
    status === "starting" ||
    status === "running" ||
    status === "waiting"
  );
}

function isBotThread(thread: Pick<EnvironmentThreadShell, "id" | "projectId">): boolean {
  if (thread.id.startsWith("botvis:task:")) {
    return thread.projectId === BOTVIS_CHAT_PROJECT_ID;
  }
  return thread.id.startsWith("botvis:") || thread.projectId === BOTVIS_CHAT_PROJECT_ID;
}

function buildProjectLookup(
  projects: ReadonlyArray<EnvironmentProject>,
): ReadonlyMap<string, EnvironmentProject> {
  return new Map(
    projects.map((project) => [`${project.environmentId}:${project.id}`, project] as const),
  );
}

function resolveTaskPresentation(
  thread: EnvironmentThreadShell,
  projectsByKey: ReadonlyMap<string, EnvironmentProject>,
  fallbackTitle: string,
  botSubtitle?: string,
): {
  readonly kind: "bot" | "thread";
  readonly title: string;
  readonly subtitle?: string;
} {
  const kind: "bot" | "thread" = isBotThread(thread) ? "bot" : "thread";
  const project = projectsByKey.get(`${thread.environmentId}:${thread.projectId}`);
  const title = thread.title.trim() || fallbackTitle;
  const subtitle = kind === "bot" ? botSubtitle : project?.title?.trim() || undefined;
  return {
    kind,
    title,
    ...(subtitle && subtitle !== title ? { subtitle } : {}),
  };
}

function buildConversationBotLookup(
  conversations?: ReadonlyArray<Pick<Conversation, "id" | "botId">>,
): ReadonlyMap<string, string> {
  const map = new Map<string, string>();
  if (!conversations) return map;
  for (const conv of conversations) {
    if (conv.botId) {
      map.set(conv.id, conv.botId);
    }
  }
  return map;
}

export function buildRunningTasksState(input: RunningTasksBuildInput): DesktopRunningTasksState {
  const { threads, projects, conversations, confirmQuitWithRunningTasks, t } = input;
  const projectsByKey = buildProjectLookup(projects);
  const botIdByConversationId = buildConversationBotLookup(conversations);
  const botSubtitle = t("Bot conversation", "Bot 对话");

  const tasks: DesktopRunningTaskItem[] = [];
  for (const thread of threads) {
    if (!isListedThread(thread) || !isThreadActiveRuntime(thread)) {
      continue;
    }
    const presentation = resolveTaskPresentation(
      thread,
      projectsByKey,
      t("Untitled task", "未命名任务"),
      botSubtitle,
    );
    const runId = thread.runtime?.activeRunId ?? thread.latestRun?.runId ?? null;
    const startedAt = thread.runtime?.activityStartedAt ?? thread.updatedAt;
    const conversationId = extractConversationIdFromHostThreadId(thread.id);
    const botId = conversationId ? botIdByConversationId.get(conversationId) : undefined;
    tasks.push({
      environmentId: thread.environmentId,
      threadId: thread.id,
      ...(runId ? { runId } : { runId: null }),
      title: presentation.title,
      ...(presentation.subtitle ? { subtitle: presentation.subtitle } : {}),
      kind: presentation.kind,
      ...(botId ? { botId } : {}),
      ...(startedAt ? { startedAt } : {}),
    });
  }

  const count = tasks.length;
  return {
    confirmQuitWithRunningTasks,
    tasks,
    labels: {
      title: t("Quit Botvis?", "确认退出 Botvis？"),
      message: t(
        `${count} ${count === 1 ? "task is" : "tasks are"} still running. Force quitting will interrupt ${count === 1 ? "it" : "them"}. Next time you launch Botvis, you can choose which tasks to restart.`,
        `当前有 ${count} 个任务仍在运行，强制退出将会中断这些任务。下次启动时，系统会弹窗让您选择需要重新启动的任务。`,
      ),
      cancel: t("Cancel", "取消"),
      quit: t("Force Quit", "强制退出"),
    },
  };
}

export function reconcileInterruptedTasks(input: {
  readonly savedTasks: ReadonlyArray<DesktopRunningTaskItem>;
  readonly interruptedAt?: string;
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly projects: ReadonlyArray<EnvironmentProject>;
  readonly conversations?: ReadonlyArray<Pick<Conversation, "id" | "botId">>;
  readonly botSubtitle?: string;
}): ReadonlyArray<RecoverableInterruptedTask> {
  const { savedTasks, interruptedAt, threads, projects, conversations, botSubtitle } = input;
  if (savedTasks.length === 0) return [];

  const threadsByKey = new Map<string, EnvironmentThreadShell>(
    threads.map((thread) => [`${thread.environmentId}:${thread.id}`, thread] as const),
  );
  const projectsByKey = buildProjectLookup(projects);
  const botIdByConversationId = buildConversationBotLookup(conversations);

  const seen = new Set<string>();
  const recoverable: RecoverableInterruptedTask[] = [];
  for (const saved of savedTasks) {
    const key = `${saved.environmentId}:${saved.threadId}`;
    if (seen.has(key)) continue;
    seen.add(key);

    const liveThread = threadsByKey.get(key);
    if (!liveThread) continue;
    if (!isListedThread(liveThread)) continue;
    if (isThreadActiveRuntime(liveThread)) continue;

    const presentation = resolveTaskPresentation(
      liveThread,
      projectsByKey,
      saved.title,
      botSubtitle,
    );
    const runId = liveThread.latestRun?.runId ?? saved.runId ?? null;
    const manualContinuationRunId =
      canResumeRunManually(liveThread) && liveThread.latestRun ? liveThread.latestRun.runId : null;
    const conversationId = extractConversationIdFromHostThreadId(liveThread.id) ?? undefined;
    const resolvedBotId =
      (conversationId ? botIdByConversationId.get(conversationId) : undefined) ?? saved.botId;
    recoverable.push({
      key,
      environmentId: liveThread.environmentId,
      threadId: liveThread.id,
      runId,
      manualContinuationRunId,
      title: presentation.title || saved.title,
      ...(presentation.subtitle
        ? { subtitle: presentation.subtitle }
        : saved.subtitle
          ? { subtitle: saved.subtitle }
          : {}),
      kind: presentation.kind,
      ...(resolvedBotId ? { botId: resolvedBotId } : {}),
      ...(conversationId ? { conversationId } : {}),
      runtimeMode: liveThread.runtimeMode,
      ...(interruptedAt ? { interruptedAt } : {}),
    });
  }

  return recoverable;
}
