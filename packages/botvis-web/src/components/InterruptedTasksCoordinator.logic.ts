import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/models";
import type {
  DesktopRunningTaskItem,
  DesktopRunningTasksState,
  RuntimeMode,
} from "@t3tools/contracts";

import type { BotvisTextTranslator } from "./BotvisSidebarSection.logic.ts";

const BOTVIS_CHAT_PROJECT_ID = "botvis-chat-project";

export interface RunningTasksBuildInput {
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly projects: ReadonlyArray<EnvironmentProject>;
  readonly confirmQuitWithRunningTasks: boolean;
  readonly t: BotvisTextTranslator;
}

export interface RecoverableInterruptedTask {
  readonly key: string;
  readonly environmentId: string;
  readonly threadId: string;
  readonly runId: string | null;
  readonly title: string;
  readonly subtitle?: string;
  readonly kind: "bot" | "thread";
  readonly botId?: string;
  readonly runtimeMode: RuntimeMode;
  readonly interruptedAt?: string;
}

function isListedThread(thread: EnvironmentThreadShell): boolean {
  return (
    thread.archivedAt === null &&
    thread.lineage.relationshipToParent !== "subagent" &&
    thread.lineage.sideChat !== true
  );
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
  const subtitle =
    kind === "bot" ? botSubtitle : project?.title?.trim() || undefined;
  return {
    kind,
    title,
    ...(subtitle && subtitle !== title ? { subtitle } : {}),
  };
}

export function buildRunningTasksState(input: RunningTasksBuildInput): DesktopRunningTasksState {
  const { threads, projects, confirmQuitWithRunningTasks, t } = input;
  const projectsByKey = buildProjectLookup(projects);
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
    tasks.push({
      environmentId: thread.environmentId,
      threadId: thread.id,
      ...(runId ? { runId } : { runId: null }),
      title: presentation.title,
      ...(presentation.subtitle ? { subtitle: presentation.subtitle } : {}),
      kind: presentation.kind,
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
  readonly botSubtitle?: string;
}): ReadonlyArray<RecoverableInterruptedTask> {
  const { savedTasks, interruptedAt, threads, projects, botSubtitle } = input;
  if (savedTasks.length === 0) return [];

  const threadsByKey = new Map<string, EnvironmentThreadShell>(
    threads.map((thread) => [`${thread.environmentId}:${thread.id}`, thread] as const),
  );
  const projectsByKey = buildProjectLookup(projects);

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
    recoverable.push({
      key,
      environmentId: liveThread.environmentId,
      threadId: liveThread.id,
      runId,
      title: presentation.title || saved.title,
      ...(presentation.subtitle
        ? { subtitle: presentation.subtitle }
        : saved.subtitle
          ? { subtitle: saved.subtitle }
          : {}),
      kind: presentation.kind,
      ...(saved.botId ? { botId: saved.botId } : {}),
      runtimeMode: liveThread.runtimeMode,
      ...(interruptedAt ? { interruptedAt } : {}),
    });
  }

  return recoverable;
}
