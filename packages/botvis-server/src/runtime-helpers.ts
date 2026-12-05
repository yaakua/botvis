// @effect-diagnostics globalDate:off
import type {
  AgentAccount,
  BotProfile,
  Conversation,
  DomainEvent,
  InboxTask,
  ProjectInstance,
  ProjectKind,
  ProjectStatus,
  QuotaSnapshot,
  Run,
  SupervisorDataStore,
  Task,
  TimelineEntry,
} from "@botvis/contracts";
import type { BotvisProjectionsStore, TaskOrchestrator } from "@botvis/execution";

export interface BotRosterItem extends BotProfile {
  readonly unread: number;
  readonly needsAction: number;
  readonly approvals: number;
  readonly running: number;
  readonly waiting: number;
  readonly lastRunStatus: string | null;
  readonly lastMessagePreview?: string | null;
  readonly lastMessageAt?: string | null;
}

export interface ProjectSessionRecord {
  readonly id: string;
  readonly title: string;
  readonly scope: Conversation["scope"];
  readonly botId: string | null;
  readonly projectId: string | null;
  readonly updatedAt: string;
  readonly createdAt: string;
  readonly messageCount: number;
  readonly taskCount: number;
}

export interface BotvisNotificationItem {
  readonly id: string;
  readonly kind: string;
  readonly title: string;
  readonly message: string;
  readonly taskId: string | null;
  readonly approvalId: string | null;
  readonly createdAt: string;
  readonly read: boolean;
}

export function filterProjects(
  projects: ProjectInstance[],
  filter: {
    q?: string | undefined;
    tag?: string | undefined;
    kind?: ProjectKind | string | undefined;
    status?: ProjectStatus | string | undefined;
    rootGroupId?: string | undefined;
  } = {},
): ProjectInstance[] {
  const q = filter.q?.trim().toLowerCase() ?? "";
  const tag = filter.tag?.trim().toLowerCase() ?? "";
  return projects.filter((project) => {
    if (filter.rootGroupId && project.rootGroupId !== filter.rootGroupId) return false;
    if (filter.kind && project.kind !== filter.kind) return false;
    if (filter.status && project.status !== filter.status) return false;
    if (tag) {
      const allTags = [...project.userTags, ...project.derivedTags, project.kind].map((t) =>
        t.toLowerCase(),
      );
      if (!allTags.includes(tag)) return false;
    }
    if (q) {
      const haystack = [
        project.id,
        project.name,
        project.realPath,
        project.remoteUrl ?? "",
        ...project.aliases,
        ...project.userTags,
        ...project.derivedTags,
      ]
        .join(" ")
        .toLowerCase();
      if (!haystack.includes(q)) return false;
    }
    return true;
  });
}

const EMPTY_PREVIEW_PLACEHOLDERS = new Set(["(empty response)", "empty response"]);

export function formatBotMessagePreview(
  raw: string | null | undefined,
  maxLength = 96,
): string | null {
  if (!raw) return null;
  const cleaned = raw
    // Strip structured choice / project-action fenced blocks before flattening.
    .replace(/```(?:botvis-choice|botvis-project-action)[\s\S]*?(?:```|$)/gi, " ")
    // Remove code fence markers while preserving readable code text.
    .replace(/```[A-Za-z0-9_-]*/g, " ")
    // Replace markdown images and links with their visible labels.
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    // Strip markdown heading, blockquote, and list markers at line starts.
    .replace(/^\s*(?:#{1,6}\s+|>\s*|[-*•]\s+|\d+\.\s+)/gm, "")
    // Strip inline markdown emphasis and code backticks.
    .replace(/\*\*|__|~~|`/g, "")
    .replace(/\s+/g, " ")
    .trim();

  if (!cleaned || EMPTY_PREVIEW_PLACEHOLDERS.has(cleaned.toLowerCase())) {
    return null;
  }
  return cleaned.length > maxLength ? `${cleaned.slice(0, maxLength)}…` : cleaned;
}

function hasPendingChoiceCard(metadata: Record<string, unknown> | undefined): boolean {
  if (!metadata) return false;
  const card = metadata.choiceCard;
  return Boolean(card && typeof card === "object" && !Array.isArray(card));
}

function hasPendingProjectAction(metadata: Record<string, unknown> | undefined): boolean {
  if (!metadata) return false;
  const action = metadata.projectAction;
  if (!action || typeof action !== "object" || Array.isArray(action)) return false;
  return (action as { status?: unknown }).status === "pending";
}

function isSuitablePreviewMessage(msg: {
  readonly senderType: string;
  readonly kind?: string | undefined;
  readonly metadata?: Record<string, unknown> | undefined;
}): boolean {
  if (msg.senderType === "system") return false;
  if (msg.kind === "status" || msg.kind === "event") return false;
  const status = typeof msg.metadata?.status === "string" ? msg.metadata.status : null;
  if (status === "cancelled") return false;
  return true;
}

export function buildBotRoster(
  store: BotvisProjectionsStore,
  orchestrator: TaskOrchestrator,
): BotRosterItem[] {
  const bots = store.listBots();
  const inbox = store.inbox.listInbox({ limit: 5000 });
  const pendingApprovals = store.governance.listApprovals({ status: "pending" });
  const runs = orchestrator.listRuns();
  const conversations = store.inbox.listConversations();
  const inFlightMessages =
    typeof store.inbox.listInFlightConversationMessages === "function"
      ? store.inbox.listInFlightConversationMessages(500)
      : [];

  const inFlightByConv = new Map<string, Set<string>>();
  for (const msg of inFlightMessages) {
    const status = typeof msg.metadata?.status === "string" ? msg.metadata.status : null;
    if (status !== "streaming" && status !== "pending") continue;
    let statuses = inFlightByConv.get(msg.conversationId);
    if (!statuses) {
      statuses = new Set();
      inFlightByConv.set(msg.conversationId, statuses);
    }
    statuses.add(status);
  }

  return bots.map((bot) => {
    const botTasks = inbox.filter((task) => task.assignedBotId === bot.id);
    const botTaskIds = new Set(botTasks.map((t) => t.id));
    const botRuns = runs
      .filter((r) => botTaskIds.has(r.taskId))
      .sort((a, b) =>
        (b.updatedAt ?? b.startedAt ?? "").localeCompare(a.updatedAt ?? a.startedAt ?? ""),
      );
    const botConvs = conversations
      .filter((c) => c.botId === bot.id)
      .sort((a, b) => (b.updatedAt ?? "").localeCompare(a.updatedAt ?? ""));

    const streamingConvIds = new Set<string>();
    const pendingConvIds = new Set<string>();
    const awaitingInputConvIds = new Set<string>();

    for (const conv of botConvs) {
      const statuses = inFlightByConv.get(conv.id);
      if (statuses?.has("streaming")) {
        streamingConvIds.add(conv.id);
      } else if (statuses?.has("pending")) {
        pendingConvIds.add(conv.id);
      }
    }

    let lastMessagePreview: string | null = null;
    let lastMessageAt: string | null = null;

    const recentConvs = botConvs.slice(0, 20);
    for (const conv of recentConvs) {
      const msgs =
        typeof store.inbox.listRecentConversationMessages === "function"
          ? store.inbox.listRecentConversationMessages(conv.id, 20)
          : store.inbox.listConversationMessages(conv.id, 50);

      if (msgs.length === 0) continue;

      if (!streamingConvIds.has(conv.id) && !pendingConvIds.has(conv.id)) {
        const latestMsg = msgs[msgs.length - 1];
        const latestStatus =
          typeof latestMsg?.metadata?.status === "string" ? latestMsg.metadata.status : null;
        const hasChoice =
          latestMsg !== undefined &&
          latestMsg.senderType !== "user" &&
          latestStatus !== "pending" &&
          latestStatus !== "streaming" &&
          hasPendingChoiceCard(latestMsg.metadata);
        const hasProjectAction = msgs.some(
          (msg) => msg.senderType !== "user" && hasPendingProjectAction(msg.metadata),
        );
        if (hasChoice || hasProjectAction) {
          awaitingInputConvIds.add(conv.id);
        }
      }

      if (lastMessagePreview === null) {
        for (let i = msgs.length - 1; i >= 0; i -= 1) {
          const candidate = msgs[i];
          if (!candidate || !isSuitablePreviewMessage(candidate)) continue;
          const formatted = formatBotMessagePreview(candidate.content);
          if (formatted) {
            lastMessagePreview = formatted;
            lastMessageAt = candidate.createdAt;
            break;
          }
        }
      }
    }

    const activeRuns = botRuns.filter(
      (r) => r.status === "running" || r.status === "checkpointing" || r.status === "handoff",
    );
    const activeRunTaskIds = new Set(activeRuns.map((r) => r.taskId));
    const inProgressTasksWithoutRun = botTasks.filter(
      (t) => t.status === "in_progress" && !activeRunTaskIds.has(t.id),
    );

    const queuedRuns = botRuns.filter((r) => r.status === "queued");
    const queuedRunTaskIds = new Set(queuedRuns.map((r) => r.taskId));
    const queuedTasksWithoutRun = botTasks.filter(
      (t) => t.status === "queued" && !queuedRunTaskIds.has(t.id),
    );

    return {
      ...bot,
      unread: botTasks.filter((t) => !t.isRead).length,
      needsAction: botTasks.filter((t) => t.needsAction).length,
      approvals: pendingApprovals.filter((a) => a.botId === bot.id || botTaskIds.has(a.taskId))
        .length,
      running: streamingConvIds.size + activeRuns.length + inProgressTasksWithoutRun.length,
      waiting:
        pendingConvIds.size +
        awaitingInputConvIds.size +
        queuedRuns.length +
        queuedTasksWithoutRun.length,
      lastRunStatus: botRuns[0]?.status ?? null,
      lastMessagePreview,
      lastMessageAt,
    };
  });
}

export function buildProjectSessions(
  store: BotvisProjectionsStore,
  projectId: string,
  filter: { q?: string | undefined; botId?: string | undefined } = {},
): { sessions: ProjectSessionRecord[]; tasks: InboxTask[] } {
  const tasks = store.inbox.listInbox({ projectId, botId: filter.botId, q: filter.q, limit: 500 });
  const linkedConvIds = new Set(
    tasks.map((t) => t.sourceConversationId).filter((v): v is string => Boolean(v)),
  );
  const q = filter.q?.trim().toLowerCase() ?? "";
  const conversations = store.inbox.listConversations().filter((conv) => {
    if (conv.projectId !== projectId && !linkedConvIds.has(conv.id)) return false;
    if (filter.botId && conv.botId !== filter.botId) return false;
    if (q && !conv.title.toLowerCase().includes(q)) return false;
    return true;
  });

  const sessions: ProjectSessionRecord[] = conversations.map((conv) => ({
    id: conv.id,
    title: conv.title,
    scope: conv.scope,
    botId: conv.botId,
    projectId: conv.projectId,
    createdAt: conv.createdAt,
    updatedAt: conv.updatedAt,
    messageCount: store.inbox.listConversationMessages(conv.id, 1000).length,
    taskCount: tasks.filter((t) => t.sourceConversationId === conv.id).length,
  }));
  return { sessions, tasks };
}

export function buildTaskTimeline(
  store: BotvisProjectionsStore,
  orchestrator: TaskOrchestrator,
  task: Task,
): TimelineEntry[] {
  const raw: Array<Omit<TimelineEntry, "sequence">> = [];
  for (const runEvent of orchestrator.listTaskTimeline(task.id)) {
    raw.push({
      id: runEvent.id,
      kind: "run",
      occurredAt: runEvent.occurredAt,
      conversationId: runEvent.conversationId,
      taskId: runEvent.taskId,
      runId: runEvent.runId,
      handoffId: runEvent.handoffId ?? null,
      summary: runEvent.message ?? runEvent.type,
      payload: { type: runEvent.type, provider: runEvent.provider, ...runEvent.payload },
    });
  }
  for (const handoff of orchestrator.listTaskHandoffs(task.id)) {
    raw.push({
      id: `tl-${handoff.id}`,
      kind: "handoff",
      occurredAt: handoff.createdAt,
      conversationId: handoff.conversationId,
      taskId: handoff.taskId,
      runId: handoff.targetRunId ?? handoff.sourceRunId,
      handoffId: handoff.id,
      summary: `Handoff ${handoff.sourceRunId} -> ${handoff.targetProvider ?? "target"} (${handoff.status})`,
      payload: { status: handoff.status, targetRunId: handoff.targetRunId, reason: handoff.reason },
    });
  }
  for (const approval of store.governance.listApprovals({ taskId: task.id })) {
    raw.push({
      id: `tl-${approval.id}`,
      kind: "approval",
      occurredAt: approval.createdAt,
      conversationId: approval.conversationId,
      taskId: approval.taskId,
      runId: approval.runId,
      approvalId: approval.id,
      summary: `Approval [${approval.action}] ${approval.status}: ${approval.summary}`,
      payload: { action: approval.action, riskLevel: approval.riskLevel, status: approval.status },
    });
  }
  for (const ev of store.events.list({ aggregateId: task.id })) {
    raw.push({
      id: ev.id,
      kind: "event",
      occurredAt: ev.occurredAt,
      conversationId: task.sourceConversationId,
      taskId: task.id,
      runId: null,
      summary: ev.type,
      payload: ev.payload,
    });
  }
  raw.sort((a, b) => a.occurredAt.localeCompare(b.occurredAt));
  return raw.map((item, idx) => ({ ...item, sequence: idx + 1 }));
}

export function buildUsageResponse(orchestrator: TaskOrchestrator) {
  const summary = orchestrator.accountBroker.getUsageSummary();
  const accounts: AgentAccount[] = orchestrator.accountBroker.listAccounts();
  const leases = orchestrator.accountBroker.listActiveLeases();
  const quotaSnapshots: QuotaSnapshot[] = orchestrator.accountBroker.listQuotaSnapshots();
  const runs = orchestrator.listRuns();
  const byProvider = Object.values(summary.byProvider).map((bucket) => ({
    provider: bucket.provider,
    accountCount: bucket.accountCount,
    healthyAccounts: bucket.healthyAccounts,
    activeLeases: bucket.activeLeases,
    runCount: runs.filter((r) => r.provider === bucket.provider).length,
    totalTokens: bucket.totalTokens,
    estimatedCostUsd: bucket.estimatedCostUsd,
  }));
  return {
    totalRuns: Math.max(summary.totalRuns, runs.length),
    activeLeasesCount: leases.length,
    estimatedCostTotal: summary.totalEstimatedCostUsd,
    totalTokens: summary.totalTokens,
    accounts,
    leases,
    quotaSnapshots,
    byProvider,
    budgets: summary.budgets,
  };
}

export function buildNotifications(store: BotvisProjectionsStore): BotvisNotificationItem[] {
  const items: BotvisNotificationItem[] = [];
  for (const apr of store.governance.listApprovals({ status: "pending" })) {
    items.push({
      id: `notif-apr-${apr.id}`,
      kind: "approval",
      title: `Approval required: ${apr.action}`,
      message: apr.summary,
      taskId: apr.taskId,
      approvalId: apr.id,
      createdAt: apr.createdAt,
      read: false,
    });
  }
  for (const task of store.inbox.listInbox({ needsAction: true, limit: 50 })) {
    if (task.status === "approval") continue;
    items.push({
      id: `notif-task-${task.id}`,
      kind: task.status,
      title: task.title,
      message: task.description || `Task is ${task.status}`,
      taskId: task.id,
      approvalId: null,
      createdAt: task.updatedAt,
      read: task.isRead,
    });
  }
  items.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  return items.slice(0, 100);
}

export function createSupervisorDataStoreAdapter(
  store: BotvisProjectionsStore,
  orchestrator: TaskOrchestrator,
  emitEvent: (ev: DomainEvent) => void,
): SupervisorDataStore {
  return {
    listProjects: async (filter) => filterProjects(store.listProjects(), filter),
    getProject: async (projectId) => store.getProject(projectId),
    getLatestProjectHealth: async (projectId) => store.listProjectHealth(projectId, 1)[0] ?? null,
    listProjectHealth: async (projectId, limit) => store.listProjectHealth(projectId, limit),
    listTasks: async (filter) => store.inbox.listTasks(filter),
    getTask: async (taskId) => store.inbox.getTask(taskId),
    createChildTask: async (parentTaskId, input) =>
      store.inbox.createChildTask(parentTaskId, input),
    listConversations: async (filter) =>
      store.inbox.listConversations().filter((c) => {
        if (filter?.projectId && c.projectId !== filter.projectId) return false;
        if (filter?.botId && c.botId !== filter.botId) return false;
        return true;
      }),
    getConversation: async (conversationId) =>
      store.inbox.listConversations().find((c) => c.id === conversationId) ?? null,
    addConversationMessage: async (input) => store.inbox.addConversationMessage(input),
    listBots: async () => store.listBots(),
    getBot: async (botId) => store.listBots().find((b) => b.id === botId) ?? null,
    listRuns: async (taskId) => orchestrator.listRuns(taskId ? { taskId } : undefined) as Run[],
    getRun: async (runId) => (orchestrator.getRun(runId) as Run | null) ?? null,
    listAccounts: async (provider) =>
      orchestrator.accountBroker.listAccounts(provider ? { provider } : undefined),
    listQuotaSnapshots: async (accountId, limit) => {
      const snaps = orchestrator.accountBroker.listQuotaSnapshots(accountId);
      return limit !== undefined ? snaps.slice(0, limit) : snaps;
    },
    listAccountLeases: async (accountId, activeOnly) =>
      activeOnly
        ? orchestrator.accountBroker.listActiveLeases(accountId)
        : store.execution.listAccountLeases(accountId ? { accountId } : undefined),
    appendEvent: async (aggregateType, aggregateId, type, payload) => {
      const ev = store.events.append(aggregateType, aggregateId, type, payload);
      emitEvent(ev);
      return ev;
    },
  };
}
