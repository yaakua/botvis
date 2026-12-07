// @effect-diagnostics nodeBuiltinImport:off
import * as NodePerfHooks from "node:perf_hooks";
import type {
  AccountLease,
  AgentAccount,
  BotProfile,
  Conversation,
  ConversationMessage,
  DomainEvent,
  ProjectHealthObservation,
  ProjectInstance,
  QuotaSnapshot,
  Run,
  SupervisorAddMessageInput,
  SupervisorConversationListFilter,
  SupervisorCreateChildTaskInput,
  SupervisorDataStore,
  SupervisorProjectListFilter,
  SupervisorTaskListFilter,
  Task,
} from "@botvis/contracts";
import { describe, expect, it } from "vite-plus/test";
import { id } from "./id.ts";
import {
  SupervisorToolkit,
  buildRoutePlan,
  deriveDynamicExecutor,
  inferCapabilities,
  inferTags,
  parseMentionsAndPaths,
  resolveBotProjectScope,
} from "./router.ts";

const { performance } = NodePerfHooks;
const FIXED_NOW = "2026-01-01T00:00:00.000Z";
const FIXED_RESET_AT = "2026-01-01T01:00:00.000Z";

class InMemorySupervisorStore implements SupervisorDataStore {
  readonly projects = new Map<string, ProjectInstance>();
  readonly projectHealth: ProjectHealthObservation[] = [];
  readonly bots = new Map<string, BotProfile>();
  readonly conversations = new Map<string, Conversation>();
  readonly messages: ConversationMessage[] = [];
  readonly tasks = new Map<string, Task>();
  readonly runs = new Map<string, Run>();
  readonly accounts = new Map<string, AgentAccount>();
  readonly quotaSnapshots: QuotaSnapshot[] = [];
  readonly leases: AccountLease[] = [];
  readonly events: DomainEvent[] = [];

  async listProjects(filter: SupervisorProjectListFilter = {}): Promise<ProjectInstance[]> {
    const q = filter.q?.trim().toLocaleLowerCase();
    return [...this.projects.values()].filter((p) => {
      if (filter.rootGroupId && p.rootGroupId !== filter.rootGroupId) return false;
      if (filter.kind && p.kind !== filter.kind) return false;
      if (filter.status && p.status !== filter.status) return false;
      if (filter.tag && !p.userTags.includes(filter.tag) && !p.derivedTags.includes(filter.tag)) {
        return false;
      }
      if (q) {
        const hay = [p.id, p.name, p.realPath, ...p.aliases, ...p.userTags, ...p.derivedTags]
          .join(" ")
          .toLocaleLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }

  async getProject(projectId: string): Promise<ProjectInstance | null> {
    return this.projects.get(projectId) ?? null;
  }

  async getLatestProjectHealth(projectId: string): Promise<ProjectHealthObservation | null> {
    const matching = this.projectHealth
      .filter((obs) => obs.projectId === projectId)
      .sort((a, b) => b.observedAt.localeCompare(a.observedAt));
    return matching[0] ?? null;
  }

  async listProjectHealth(projectId?: string, limit = 50): Promise<ProjectHealthObservation[]> {
    return this.projectHealth
      .filter((obs) => !projectId || obs.projectId === projectId)
      .sort((a, b) => b.observedAt.localeCompare(a.observedAt))
      .slice(0, limit);
  }

  async listTasks(filter: SupervisorTaskListFilter = {}): Promise<Task[]> {
    return [...this.tasks.values()]
      .filter((t) => {
        if (filter.projectId && t.primaryProjectId !== filter.projectId) return false;
        if (filter.botId && t.assignedBotId !== filter.botId) return false;
        if (filter.status && t.status !== filter.status) return false;
        return true;
      })
      .slice(0, filter.limit ?? 100);
  }

  async getTask(taskId: string): Promise<Task | null> {
    return this.tasks.get(taskId) ?? null;
  }

  async createChildTask(
    parentTaskId: string,
    input: SupervisorCreateChildTaskInput,
  ): Promise<Task> {
    const parent = this.tasks.get(parentTaskId);
    if (!parent) throw new Error(`Parent task ${parentTaskId} not found`);
    const now = FIXED_NOW;
    const task: Task = {
      id: id("task"),
      title: input.title,
      description: input.description ?? "",
      scope: input.scope ?? "project",
      primaryProjectId: input.primaryProjectId ?? null,
      parentTaskId: parent.id,
      sourceConversationId: parent.sourceConversationId,
      scheduleId: parent.scheduleId,
      assignedBotId: input.assignedBotId ?? null,
      source: input.source ?? "system",
      status: "queued",
      needsAction: false,
      priority: input.priority ?? "normal",
      createdAt: now,
      updatedAt: now,
      completedAt: null,
    };
    this.tasks.set(task.id, task);
    return task;
  }

  async listConversations(filter: SupervisorConversationListFilter = {}): Promise<Conversation[]> {
    return [...this.conversations.values()].filter((c) => {
      if (filter.projectId && c.projectId !== filter.projectId) return false;
      if (filter.botId && c.botId !== filter.botId) return false;
      return true;
    });
  }

  async getConversation(conversationId: string): Promise<Conversation | null> {
    return this.conversations.get(conversationId) ?? null;
  }

  async addConversationMessage(input: SupervisorAddMessageInput): Promise<ConversationMessage> {
    const msg: ConversationMessage = {
      id: id("msg"),
      conversationId: input.conversationId,
      senderType: input.senderType,
      senderId: input.senderId,
      targetBotId: input.targetBotId ?? null,
      sourceConversationId: null,
      linkedSubconversationId: null,
      taskId: input.taskId ?? null,
      runId: null,
      kind: input.kind,
      contentRef: input.contentRef ?? "inline",
      content: input.content,
      metadata: input.metadata,
      createdAt: FIXED_NOW,
    };
    this.messages.push(msg);
    return msg;
  }

  async listBots(): Promise<BotProfile[]> {
    return [...this.bots.values()];
  }

  async getBot(botId: string): Promise<BotProfile | null> {
    return this.bots.get(botId) ?? null;
  }

  async listRuns(taskId?: string): Promise<Run[]> {
    return [...this.runs.values()].filter((r) => !taskId || r.taskId === taskId);
  }

  async getRun(runId: string): Promise<Run | null> {
    return this.runs.get(runId) ?? null;
  }

  async listAccounts(provider?: string): Promise<AgentAccount[]> {
    return [...this.accounts.values()].filter((a) => !provider || a.provider === provider);
  }

  async listQuotaSnapshots(accountId?: string, limit = 500): Promise<QuotaSnapshot[]> {
    return this.quotaSnapshots
      .filter((q) => !accountId || q.accountId === accountId)
      .slice(0, limit);
  }

  async listAccountLeases(accountId?: string, activeOnly = false): Promise<AccountLease[]> {
    return this.leases.filter((l) => {
      if (accountId && l.accountId !== accountId) return false;
      if (activeOnly && (l.releasedAt || l.expiresAt <= FIXED_NOW)) return false;
      return true;
    });
  }

  async appendEvent(
    aggregateType: string,
    aggregateId: string,
    type: string,
    payload: Record<string, unknown>,
  ): Promise<DomainEvent> {
    const ev: DomainEvent = {
      id: id("evt"),
      aggregateType,
      aggregateId,
      sequence: this.events.length + 1,
      type,
      payload,
      occurredAt: FIXED_NOW,
    };
    this.events.push(ev);
    return ev;
  }
}

function percentile(samples: number[], p: number): number {
  const sorted = [...samples].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return Number((sorted[Math.max(0, idx)] ?? 0).toFixed(2));
}

const bots: BotProfile[] = [
  { id: "supervisor", name: "Supervisor", role: "supervisor", enabled: true },
  {
    id: "release",
    name: "ReleaseBot",
    role: "domain",
    enabled: true,
    tags: ["infra", "deployable"],
  },
  { id: "web-bot", name: "WebBot", role: "domain", enabled: true, tags: ["web", "nextjs"] },
  {
    id: "web-worker",
    name: "Web Worker",
    role: "worker",
    enabled: true,
    tags: ["web"],
    allowedRootGroupIds: ["root"],
  },
  { id: "reviewer", name: "Reviewer", role: "reviewer", enabled: true },
  { id: "observer", name: "Observer", role: "observer", enabled: true },
];

const project: ProjectInstance = {
  id: "youidian-api",
  rootGroupId: "root",
  hostId: "local-macos",
  name: "youidian-api",
  realPath: "/Users/yangkui/workspace/youidian-api",
  workspaceRoot: "/Users/yangkui/workspace/youidian-api",
  gitCommonDir: null,
  remoteUrl: "https://github.com/botvis/youidian-api.git",
  defaultBranch: "main",
  scanFingerprint: "x",
  kind: "backend",
  derivedTags: ["web", "deployable"],
  userTags: [],
  aliases: ["api"],
  logoRef: null,
  userLogoRef: null,
  status: "active",
  lastSeenAt: null,
};

const webSiteA: ProjectInstance = {
  id: "plotlyzer",
  rootGroupId: "root",
  hostId: "local-macos",
  name: "plotlyzer",
  realPath: "/Users/yangkui/workspace/plotlyzer",
  workspaceRoot: "/Users/yangkui/workspace/plotlyzer",
  gitCommonDir: null,
  remoteUrl: "https://github.com/botvis/plotlyzer.git",
  defaultBranch: "main",
  scanFingerprint: "a",
  kind: "web",
  derivedTags: ["web", "nextjs"],
  userTags: ["prod-site"],
  aliases: ["chart-app", "plotlyzer.com"],
  logoRef: null,
  userLogoRef: null,
  status: "active",
  lastSeenAt: null,
};

const webSiteB: ProjectInstance = {
  id: "texelgrove",
  rootGroupId: "root",
  hostId: "local-macos",
  name: "texelgrove",
  realPath: "/Users/yangkui/workspace/texelgrove",
  workspaceRoot: "/Users/yangkui/workspace/texelgrove",
  gitCommonDir: null,
  remoteUrl: "https://github.com/botvis/texelgrove.git",
  defaultBranch: "main",
  scanFingerprint: "b",
  kind: "web",
  derivedTags: ["web", "astro"],
  userTags: ["prod-site"],
  aliases: ["materials"],
  logoRef: null,
  userLogoRef: null,
  status: "active",
  lastSeenAt: null,
};

const infraProj: ProjectInstance = {
  id: "k8s-fleet",
  rootGroupId: "root-infra",
  hostId: "local-macos",
  name: "k8s-fleet",
  realPath: "/Users/yangkui/workspace/k8s-fleet",
  workspaceRoot: "/Users/yangkui/workspace/k8s-fleet",
  gitCommonDir: null,
  remoteUrl: "git@github.com:botvis/k8s-fleet.git",
  defaultBranch: "main",
  scanFingerprint: "c",
  kind: "infra",
  derivedTags: ["infra", "kubernetes", "deployable"],
  userTags: [],
  aliases: ["cluster"],
  logoRef: null,
  userLogoRef: null,
  status: "active",
  lastSeenAt: null,
};

describe("routing (Section 8.2 priority chain)", () => {
  it("honors explicit bot and project mentions", () => {
    const mentions = parseMentionsAndPaths("@ReleaseBot @youidian-api fix health check", bots, [
      project,
    ]);
    expect(mentions.bot).toBe("ReleaseBot");
    expect(mentions.project).toBe("youidian-api");
    const plan = buildRoutePlan({
      text: "@ReleaseBot @youidian-api fix health check",
      bots,
      projects: [project],
    });
    expect(plan.status).toBe("ready");
    expect(plan.bot?.id).toBe("release");
    expect(plan.project?.id).toBe("youidian-api");
  });

  it("asks for confirmation when a single weak portfolio candidate falls below threshold", () => {
    const plan = buildRoutePlan({
      text: "check every website deployment",
      bots,
      projects: [project],
    });
    expect(plan.status).toBe("needs_confirmation");
    expect(plan.candidates[0]?.project.id).toBe("youidian-api");
  });

  it("matches explicit filesystem path and Git/domain URL at highest priority", () => {
    const byPath = buildRoutePlan({
      text: "inspect /Users/yangkui/workspace/plotlyzer build logs",
      bots,
      projects: [project, webSiteA, webSiteB],
      currentProjectId: project.id,
      conversationScope: "project",
    });
    expect(byPath.status).toBe("ready");
    expect(byPath.project?.id).toBe("plotlyzer");

    const byRemoteUrl = buildRoutePlan({
      text: "check deployment for https://github.com/botvis/k8s-fleet/issues/12",
      bots,
      projects: [project, webSiteA, infraProj],
    });
    expect(byRemoteUrl.status).toBe("ready");
    expect(byRemoteUrl.project?.id).toBe("k8s-fleet");

    const byDomainUrl = buildRoutePlan({
      text: "check SEO headers on https://plotlyzer.com/export",
      bots,
      projects: [project, webSiteA, webSiteB],
    });
    expect(byDomainUrl.status).toBe("ready");
    expect(byDomainUrl.project?.id).toBe("plotlyzer");
  });

  it("follows priority: conversation scope > aliases > tags > recent continuity > health", () => {
    // Current conversation scope wins when no explicit mention
    const scoped = buildRoutePlan({
      text: "fix the export regression",
      bots,
      projects: [project, webSiteA, webSiteB],
      currentProjectId: "texelgrove",
      conversationScope: "project",
    });
    expect(scoped.status).toBe("ready");
    expect(scoped.project?.id).toBe("texelgrove");

    // Exact alias match
    const aliased = buildRoutePlan({
      text: "fix mobile chart rendering in chart-app",
      bots,
      projects: [project, webSiteA, webSiteB],
    });
    expect(aliased.status).toBe("ready");
    expect(aliased.project?.id).toBe("plotlyzer");

    // Recent continuity + health status break ties between equal-tag projects
    const healthMap: Record<string, ProjectHealthObservation> = {
      plotlyzer: {
        projectId: "plotlyzer",
        source: "git",
        healthStatus: "healthy",
        observedAt: FIXED_NOW,
        lastError: null,
        detailsRef: null,
      },
      texelgrove: {
        projectId: "texelgrove",
        source: "deployment",
        healthStatus: "failing",
        observedAt: FIXED_NOW,
        lastError: "502 Bad Gateway",
        detailsRef: null,
      },
    };
    const healthRouted = buildRoutePlan({
      text: "investigate website error",
      bots,
      projects: [webSiteA, webSiteB],
      recentProjectIds: ["texelgrove", "plotlyzer"],
      projectHealth: healthMap,
    });
    expect(healthRouted.candidates[0]?.project.id).toBe("texelgrove");
    expect(healthRouted.candidates[0]?.reasons.some((r) => r.includes("failing"))).toBe(true);
    expect(healthRouted.candidates[0]?.reasons.some((r) => r.includes("recent"))).toBe(true);
  });

  it("returns top-5 candidates on low-confidence requests and supports multi-project portfolio matching", () => {
    const manyProjects: ProjectInstance[] = Array.from({ length: 8 }, (_, idx) => ({
      ...webSiteA,
      id: `proj-${idx}`,
      name: `service-${idx}`,
      realPath: `/Users/yangkui/workspace/service-${idx}`,
      workspaceRoot: `/Users/yangkui/workspace/service-${idx}`,
      aliases: [],
      derivedTags: ["web"],
      userTags: [],
    }));

    // Low confidence -> top 5 candidates
    const lowConf = buildRoutePlan({
      text: "please check the homepage layout",
      bots,
      projects: manyProjects,
    });
    expect(lowConf.status).toBe("needs_confirmation");
    expect(lowConf.requiresConfirmation).toBe(true);
    expect(lowConf.candidates).toHaveLength(5);

    // Multi-project portfolio matching
    const portfolio = buildRoutePlan({
      text: "check all web projects for broken links",
      bots,
      projects: [webSiteA, webSiteB, infraProj],
    });
    expect(portfolio.status).toBe("ready");
    expect(portfolio.taskScope).toBe("portfolio");
    expect(portfolio.project).toBeNull();
    expect(portfolio.targetProjects?.map((p) => p.id).sort()).toEqual(["plotlyzer", "texelgrove"]);

    expect(inferTags("检查所有网站的 Next.js 部署回归测试")).toEqual(
      expect.arrayContaining(["web", "nextjs", "infra", "deployable", "qa"]),
    );
    expect(inferCapabilities("inspect logs, fix bug, run tests, and deploy")).toEqual(
      expect.arrayContaining(["read", "write", "test", "deploy"]),
    );
  });

  it("keeps dedicated bot-scope conversations in bot_chat and attaches @project mentions as context", () => {
    const genericWebChat = buildRoutePlan({
      text: "帮我检查一下所有网站的 SEO 和死链问题",
      bots,
      projects: [webSiteA, webSiteB],
      conversationScope: "bot",
    });
    expect(genericWebChat.intentKind).toBe("bot_chat");
    expect(genericWebChat.status).toBe("ready");
    expect(genericWebChat.project).toBeNull();
    expect(genericWebChat.targetProjects).toEqual([]);

    const explicitProjectChat = buildRoutePlan({
      text: "@plotlyzer 帮我判断这个网站能不能提交 AdSense",
      bots,
      projects: [webSiteA, webSiteB],
      conversationScope: "bot",
    });
    expect(explicitProjectChat.intentKind).toBe("bot_chat");
    expect(explicitProjectChat.status).toBe("ready");
    expect(explicitProjectChat.project).toBeNull();
    expect(explicitProjectChat.targetProjects?.map((p) => p.id)).toEqual(["plotlyzer"]);

    const multiProjectChat = buildRoutePlan({
      text: "@plotlyzer @texelgrove 对比一下这两个站点是否适合一起提交",
      bots,
      projects: [webSiteA, webSiteB],
      conversationScope: "bot",
    });
    expect(multiProjectChat.intentKind).toBe("bot_chat");
    expect(multiProjectChat.targetProjects?.map((p) => p.id)).toEqual(["plotlyzer", "texelgrove"]);
  });
});

describe("SupervisorToolkit (Section 8.3)", () => {
  it("implements all 9 Supervisor tools including project authorization on bot_delegate", async () => {
    const store = new InMemorySupervisorStore();
    for (const bot of bots) store.bots.set(bot.id, bot);
    store.projects.set(webSiteA.id, webSiteA);
    store.projects.set(webSiteB.id, webSiteB);
    store.projects.set(infraProj.id, infraProj);
    store.projectHealth.push({
      projectId: webSiteA.id,
      source: "git",
      healthStatus: "warning",
      observedAt: FIXED_NOW,
      lastError: "dirty tree",
      detailsRef: null,
      summary: "1 modified",
    });

    const now = FIXED_NOW;
    const conv: Conversation = {
      id: "conv_1",
      botId: "supervisor",
      title: "Portfolio Check",
      scope: "project",
      projectId: webSiteA.id,
      createdAt: now,
      updatedAt: now,
    };
    store.conversations.set(conv.id, conv);

    const parent: Task = {
      id: "task_parent",
      title: "Audit all web sites",
      description: "",
      scope: "portfolio",
      primaryProjectId: null,
      parentTaskId: null,
      sourceConversationId: conv.id,
      scheduleId: null,
      source: "chat",
      status: "in_progress",
      needsAction: false,
      priority: "normal",
      createdAt: now,
      updatedAt: now,
      completedAt: null,
    };
    store.tasks.set(parent.id, parent);

    store.accounts.set("acc-claude-1", {
      id: "acc-claude-1",
      provider: "claude",
      displayName: "Claude Primary",
      credentialRef: "keychain://botvis/claude/primary",
      hostId: "local-macos",
      enabled: true,
      health: "healthy",
      maxConcurrentRuns: 2,
    });
    store.quotaSnapshots.push({
      accountId: "acc-claude-1",
      provider: "claude",
      model: "claude-sonnet",
      window: "5h",
      remaining: 80,
      resetAt: FIXED_RESET_AT,
      observedAt: now,
      confidence: "reported",
    });

    const toolkit = new SupervisorToolkit(store);

    // 1. project_search
    const searchWeb = await toolkit.project_search({ tag: "web" });
    expect(searchWeb.map((p) => p.id).sort()).toEqual(["plotlyzer", "texelgrove"]);

    // 2. project_get
    const got = await toolkit.project_get({ projectId: webSiteA.id });
    expect(got?.project.id).toBe(webSiteA.id);
    expect(got?.latestHealth?.healthStatus).toBe("warning");

    // 3. project_health
    const warnHealth = await toolkit.project_health({ status: "warning" });
    expect(warnHealth).toHaveLength(1);
    expect(warnHealth[0]?.projectId).toBe(webSiteA.id);

    // 4. task_route
    const route = await toolkit.task_route({ text: "@plotlyzer check chart export" });
    expect(route.status).toBe("ready");
    expect(route.project?.id).toBe("plotlyzer");

    // 5. task_create_child
    const child = await toolkit.task_create_child({
      parentTaskId: parent.id,
      projectId: webSiteA.id,
      title: "Check plotlyzer export",
      botId: "web-worker",
    });
    expect(child.parentTaskId).toBe(parent.id);
    expect(child.primaryProjectId).toBe(webSiteA.id);

    // 6. project_sessions
    const sessions = await toolkit.project_sessions({ projectId: webSiteA.id });
    expect(sessions.tasks.some((t) => t.id === child.id)).toBe(true);
    expect(sessions.conversations.some((c) => c.id === conv.id)).toBe(true);

    // 7. bot_delegate (allowed vs unauthorized root group!)
    const delegated = await toolkit.bot_delegate({
      taskId: child.id,
      targetBotId: "web-worker",
      reason: "Web domain specialist",
    });
    expect(delegated.targetBot.id).toBe("web-worker");

    const infraTask: Task = {
      ...parent,
      id: "task_infra",
      title: "Patch cluster",
      scope: "project",
      primaryProjectId: infraProj.id,
    };
    store.tasks.set(infraTask.id, infraTask);
    await expect(
      toolkit.bot_delegate({ taskId: infraTask.id, targetBotId: "web-worker" }),
    ).rejects.toThrow(/not authorized/i);

    // 8. run_status
    store.runs.set("run-1", {
      id: "run-1",
      taskId: child.id,
      conversationId: conv.id,
      provider: "claude",
      accountId: "acc-claude-1",
      model: "claude-sonnet",
      nativeSessionId: "sess-1",
      worktreeId: null,
      status: "running",
      continuesRunId: null,
      startedAt: now,
      completedAt: null,
    });
    const statusRes = await toolkit.run_status({ taskId: child.id });
    expect(statusRes.runs).toHaveLength(1);
    expect(statusRes.activeCount).toBe(1);

    // 9. usage_summary (never exposes credentialRef)
    const usage = await toolkit.usage_summary({ provider: "claude" });
    expect(usage.accounts).toHaveLength(1);
    expect(usage.accounts[0]?.latestQuotas[0]?.remaining).toBe(80);
    expect(JSON.stringify(usage)).not.toContain("keychain://");
  });

  it("benchmarks 100-project and 500-project registry search & routing well under 300ms P95", async () => {
    for (const count of [100, 500]) {
      const store = new InMemorySupervisorStore();
      for (const bot of bots) store.bots.set(bot.id, bot);
      const kinds = ["web", "app", "desktop", "backend", "infra", "library"] as const;
      const tagSets = [
        ["web", "nextjs", "git"],
        ["apple", "swift", "git"],
        ["web", "vite", "electron", "desktop"],
        ["go", "docker", "deployable"],
        ["infra", "terraform", "kubernetes", "deployable"],
        ["rust", "git"],
      ];
      for (let i = 0; i < count; i += 1) {
        const kind = kinds[i % kinds.length]!;
        const name = `service-${i}-${kind}`;
        const realPath = `/Users/bench/workspace/${name}`;
        store.projects.set(`proj_${i}`, {
          id: `proj_${i}`,
          rootGroupId: "root_bench",
          hostId: "local-macos",
          name,
          realPath,
          workspaceRoot: realPath,
          gitCommonDir: null,
          remoteUrl: null,
          defaultBranch: "main",
          scanFingerprint: `fp_${i}`,
          kind,
          derivedTags: tagSets[i % tagSets.length]!,
          userTags: i % 10 === 0 ? ["prod", "tier1"] : [],
          aliases: [`svc-${i}`],
          logoRef: null,
          userLogoRef: null,
          status: "active",
          healthStatus: "healthy",
          lastSeenAt: null,
        });
      }

      const toolkit = new SupervisorToolkit(store);
      const samples: number[] = [];
      for (let i = 0; i < 30; i += 1) {
        // oxlint-disable-next-line t3code/no-wall-clock-in-tests -- 100/500-project search P95 benchmark
        const start = performance.now();
        const res = await toolkit.project_search({
          q: i % 2 === 0 ? `service-${i % count}` : undefined,
          tag: i % 2 === 1 ? "web" : undefined,
          limit: 25,
        });
        // oxlint-disable-next-line t3code/no-wall-clock-in-tests -- 100/500-project search P95 benchmark
        samples.push(performance.now() - start);
        expect(res.length).toBeGreaterThan(0);
      }

      const p95 = percentile(samples, 95);
      expect(p95).toBeLessThan(300);

      const routed = await toolkit.task_route({ text: "@svc-42 check build status" });
      expect(routed.status).toBe("ready");
      expect(routed.project?.id).toBe("proj_42");
    }
  });
});

describe("v0.2 unbound bot chat, BotProjectScope, and DynamicExecutorSpec", () => {
  it("keeps pure conversation and memory/schedule discussions in unbound bot_chat mode without forcing project selection", () => {
    const customBot: BotProfile = {
      id: "bot-personal",
      name: "MyBot",
      enabled: true,
      instructions: "Help manage projects and guidelines",
      projectScope: { mode: "all" },
      defaultProvider: "claude",
      defaultModel: "claude-sonnet-4-5",
      permissionMode: "workspace_write",
    };

    const plan = buildRoutePlan({
      text: "Remember that I prefer pnpm and concise Chinese replies",
      bots: [customBot],
      projects: [webSiteA, webSiteB, infraProj],
      currentBotId: customBot.id,
      conversationScope: "bot",
    });

    expect(plan.status).toBe("ready");
    expect(plan.intentKind).toBe("bot_chat");
    expect(plan.taskScope).toBe("bot");
    expect(plan.project).toBeNull();
    expect(plan.requiresConfirmation).toBe(false);
    expect(plan.bot?.id).toBe(customBot.id);
  });

  it("resolves BotProjectScope across all, filter, and explicit modes with exclusions and derives DynamicExecutorSpec", () => {
    const webBot: BotProfile = {
      id: "bot-web-scope",
      name: "WebFleet",
      enabled: true,
      projectScope: { mode: "filter", tags: ["web"], excludeProjectIds: [webSiteB.id] },
      defaultProvider: "codex",
      defaultModel: "gpt-5.3-codex",
      permissionMode: "workspace_write",
      skillIds: ["skill-seo"],
    };
    const explicitBot: BotProfile = {
      id: "bot-explicit",
      name: "InfraOnly",
      enabled: true,
      projectScope: { mode: "explicit", projectIds: [infraProj.id] },
    };

    expect(
      resolveBotProjectScope(webBot, [webSiteA, webSiteB, infraProj]).map((p) => p.id),
    ).toEqual([webSiteA.id]);
    expect(
      resolveBotProjectScope(explicitBot, [webSiteA, webSiteB, infraProj]).map((p) => p.id),
    ).toEqual([infraProj.id]);

    const execAudit = deriveDynamicExecutor(webBot, "audit SEO and check status", webSiteA);
    expect(execAudit.roleHint).toBe("readonly-audit");
    expect(execAudit.permissionMode).toBe("read_only");
    expect(execAudit.provider).toBe("codex");
    expect(execAudit.skillIds).toEqual(["skill-seo"]);

    const execDeploy = deriveDynamicExecutor(webBot, "deploy production release", webSiteA);
    expect(execDeploy.roleHint).toBe("release-operator");
    expect(execDeploy.permissionMode).toBe("approval_required");
  });
});
