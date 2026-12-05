// @effect-diagnostics nodeBuiltinImport:off globalDate:off
import * as NodeEvents from "node:events";
import * as NodePath from "node:path";
import type {
  BotMemoryEntry,
  BotMemoryPolicy,
  BotProfile,
  BotProjectActionProposal,
  BotProjectExecutionMode,
  BotProjectScope,
  BotTemplate,
  Conversation,
  ConversationMessage,
  DomainEvent,
  ExternalDataDirStatus,
  MigrationAssetBundle,
  MigrationImportReport,
  OntologyEntity,
  OntologyGraphSnapshot,
  OntologyRelation,
  PermissionMode,
  ProjectCandidate,
  ProjectHealthObservation,
  ProjectInstance,
  ProjectKind,
  ProjectRootGroup,
  ProjectStatus,
  RestoreReport,
  Run,
  ScanCheckpoint,
  Task,
} from "@botvis/contracts";
import {
  ArtifactStore,
  GitHealthAdapter,
  ProjectHealthMonitor,
  SupervisorToolkit,
  createProjectRootGroup,
  discoverProjectOntology,
} from "@botvis/discovery";
import {
  AssetFileMirror,
  BotContextAssembler,
  BotvisProjectionsStore,
  SecretVaultService,
  TaskOrchestrator,
  ensureExternalDataDirLayout,
  exportBackup,
  getExternalDataDirStatus,
  id,
  resolveExternalDataDir,
  restoreBackup,
  type BackupBundle as ExecutionBackupBundle,
  type ExternalDataDirLayout,
} from "@botvis/execution";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { ServerConfig } from "../../../apps/server/src/config.ts";
import { buildBotOnboardingPrompt, resolveOnboardingLocale } from "./botOnboarding.ts";
import { reconcileStaleBotvisChatMessages } from "./chatBridge.ts";
import { NotFoundError, ValidationError } from "./errors.ts";
import {
  confirmProjectCandidate,
  runIncrementalRootGroupScan,
  saveProjectFullRecord,
  syncWorkspaceProjectRecords,
  updateProjectRecord,
  type WorkspaceProjectSyncInput,
} from "./runtime-discovery.ts";
import {
  buildBotRoster,
  buildNotifications,
  buildProjectSessions,
  buildUsageResponse,
  createSupervisorDataStoreAdapter,
  filterProjects,
} from "./runtime-helpers.ts";
import {
  applyTaskRoute,
  assembleTaskDetail,
  dispatchConversationMessage,
  executeTaskHandoff,
} from "./runtime-routing.ts";
import { BOT_TEMPLATES, DEFAULT_BOT_ID, seedControlPlaneDefaults } from "./seed.ts";

export interface BotvisControlPlaneOptions {
  readonly dataDir?: string | undefined;
  readonly dbPath?: string | undefined;
  readonly artifactsDir?: string | undefined;
  readonly vaultFilePath?: string | undefined;
  readonly vaultMasterKey?: Buffer | string | undefined;
  readonly now?: (() => Date) | undefined;
  readonly skipSeed?: boolean | undefined;
}

export class BotvisControlPlane {
  readonly dataDirLayout: ExternalDataDirLayout;
  readonly dbPath: string;
  readonly store: BotvisProjectionsStore;
  readonly assetMirror: AssetFileMirror;
  readonly vault: SecretVaultService;
  readonly contextAssembler: BotContextAssembler;
  readonly artifacts: ArtifactStore;
  readonly healthMonitor: ProjectHealthMonitor;
  readonly orchestrator: TaskOrchestrator;
  readonly supervisor: SupervisorToolkit;
  readonly emitter = new NodeEvents.EventEmitter();
  private readonly activeScans = new Map<string, AbortController>();
  private readonly scanCheckpoints = new Map<string, ScanCheckpoint>();

  constructor(options: BotvisControlPlaneOptions = {}) {
    const resolvedLayout = resolveExternalDataDir({
      cliDataDir:
        options.dataDir ??
        (options.dbPath && options.dbPath !== ":memory:"
          ? NodePath.dirname(options.dbPath)
          : undefined),
    });
    this.dataDirLayout = ensureExternalDataDirLayout(resolvedLayout);
    this.dbPath = options.dbPath ?? this.dataDirLayout.stateDbPath;
    const artifactsDir = options.artifactsDir ?? this.dataDirLayout.artifactsDir;
    const vaultFilePath = options.vaultFilePath ?? this.dataDirLayout.vaultFilePath;

    this.store = new BotvisProjectionsStore({
      dbPath: this.dbPath,
      backupsDir: this.dataDirLayout.backupsDir,
      now: options.now,
    });
    this.assetMirror = new AssetFileMirror(this.dataDirLayout);
    this.vault = new SecretVaultService({
      database: this.store.database,
      vaultFilePath,
      masterKey: options.vaultMasterKey,
      now: options.now,
    });
    this.contextAssembler = new BotContextAssembler(this.store.governance, this.store.ontology);
    this.artifacts = new ArtifactStore({ baseDir: artifactsDir, db: this.store.database });
    this.healthMonitor = new ProjectHealthMonitor([new GitHealthAdapter()]);
    this.emitter.setMaxListeners(100);

    this.orchestrator = new TaskOrchestrator({
      persistence: this.store.execution,
      now: options.now,
      hooks: {
        onTaskStatusChange: ({ taskId, status, reason }) => {
          const current = this.store.inbox.getTask(taskId);
          if (!current || current.status === status) return;
          try {
            this.store.inbox.updateTaskStatus(taskId, status, { reason });
          } catch {
            // Tolerate concurrent status transitions.
          }
          this.publishDomainEvent("task", taskId, "task.status_changed", {
            taskId,
            status,
            reason,
          });
        },
        onRunEvent: (evt) => {
          this.publishDomainEvent("run", evt.runId, `run.${evt.type}`, {
            runId: evt.runId,
            taskId: evt.taskId,
            message: evt.message,
            provider: evt.provider,
          });
        },
        onHandoff: (rec) => {
          this.publishDomainEvent("handoff", rec.id, "handoff.updated", {
            handoff: rec,
            taskId: rec.taskId,
            status: rec.status,
          });
        },
        onAudit: (record) => {
          this.store.governance.recordAudit({
            actor: record.actor,
            projectId: record.projectId,
            worktreeId: record.worktreeId,
            provider: record.provider,
            accountId: record.accountId,
            model: record.model,
            action: record.action,
            result: record.status,
            taskId: record.taskId,
            runId: record.runId,
            handoffId: record.handoffId,
          });
        },
      },
    });

    this.supervisor = new SupervisorToolkit(
      createSupervisorDataStoreAdapter(this.store, this.orchestrator, (ev) =>
        this.broadcastEvent(ev),
      ),
    );
    if (!options.skipSeed) {
      seedControlPlaneDefaults(this.store, this.orchestrator.accountBroker, this.assetMirror);
    }
  }

  publishDomainEvent(
    aggregateType: string,
    aggregateId: string,
    type: string,
    payload: Record<string, unknown>,
  ): DomainEvent {
    const event = this.store.events.append(aggregateType, aggregateId, type, payload);
    this.broadcastEvent(event);
    return event;
  }

  broadcastEvent(event: DomainEvent): void {
    this.emitter.emit("event", event);
  }

  subscribe(listener: (event: DomainEvent) => void): () => void {
    this.emitter.on("event", listener);
    return () => {
      this.emitter.off("event", listener);
    };
  }

  private discoveryCtx() {
    return {
      store: this.store,
      artifacts: this.artifacts,
      activeScans: this.activeScans,
      scanCheckpoints: this.scanCheckpoints,
      saveProjectFull: (p: ProjectInstance) => saveProjectFullRecord(this.store, p),
      publishDomainEvent: (a: string, i: string, t: string, p: Record<string, unknown>) =>
        this.publishDomainEvent(a, i, t, p),
    };
  }

  createRootGroup(input: {
    name?: string | undefined;
    path: string;
    maxDepth?: number | undefined;
    includePatterns?: string[] | undefined;
    excludePatterns?: string[] | undefined;
  }): ProjectRootGroup {
    if (!input.path || !input.path.trim()) throw new ValidationError("Root group path is required");
    const group = createProjectRootGroup(input.path, {
      ...(input.name !== undefined ? { name: input.name } : {}),
      ...(input.maxDepth !== undefined ? { maxDepth: input.maxDepth } : {}),
      ...(input.includePatterns !== undefined ? { includePatterns: input.includePatterns } : {}),
      ...(input.excludePatterns !== undefined ? { excludePatterns: input.excludePatterns } : {}),
    });
    const saved = this.store.saveRootGroup(group);
    this.publishDomainEvent("root_group", saved.id, "root_group.created", { rootGroup: saved });
    return saved;
  }

  applyIncrementalScan(rootGroupId: string) {
    return runIncrementalRootGroupScan(this.discoveryCtx(), rootGroupId);
  }

  cancelScan(rootGroupId: string) {
    const group = this.store.listRootGroups().find((g) => g.id === rootGroupId);
    if (!group) throw new NotFoundError(`Project root group "${rootGroupId}" not found`);
    const controller = this.activeScans.get(rootGroupId);
    if (controller) {
      controller.abort();
      this.activeScans.delete(rootGroupId);
    }
    this.store.saveRootGroup({ ...group, status: "idle" });
    const prev = this.scanCheckpoints.get(rootGroupId);
    const checkpoint: ScanCheckpoint | null = prev
      ? { ...prev, status: "cancelled", updatedAt: new Date().toISOString() }
      : null;
    if (checkpoint) this.scanCheckpoints.set(rootGroupId, checkpoint);
    return { ok: true as const, checkpoint };
  }

  confirmCandidate(candidateId: string, input: Parameters<typeof confirmProjectCandidate>[2]) {
    return confirmProjectCandidate(this.discoveryCtx(), candidateId, input);
  }

  ignoreCandidate(candidateId: string) {
    const candidate = this.store.listCandidates().find((c) => c.id === candidateId);
    if (!candidate) throw new NotFoundError(`Project candidate "${candidateId}" not found`);
    const updated: ProjectCandidate = { ...candidate, reviewState: "ignored" };
    this.store.saveCandidates([updated]);
    return { candidate: updated };
  }

  searchProjects(filter?: {
    q?: string | undefined;
    tag?: string | undefined;
    kind?: ProjectKind | string | undefined;
    status?: ProjectStatus | string | undefined;
    rootGroupId?: string | undefined;
  }): ProjectInstance[] {
    return filterProjects(this.store.listProjects(), filter);
  }

  syncWorkspaceProjects(items: ReadonlyArray<WorkspaceProjectSyncInput>) {
    return syncWorkspaceProjectRecords(this.discoveryCtx(), items);
  }

  getProjectDetail(projectId: string) {
    const project = this.store.getProject(projectId);
    if (!project) throw new NotFoundError(`Project "${projectId}" not found`);
    const healthObservations = this.store.listProjectHealth(projectId, 50);
    const { sessions, tasks } = buildProjectSessions(this.store, projectId);
    return { project, healthObservations, tasks, sessions };
  }

  updateProject(
    projectId: string,
    patch: Parameters<typeof updateProjectRecord>[2],
  ): ProjectInstance {
    return updateProjectRecord(this.discoveryCtx(), projectId, patch);
  }

  getProjectSessions(
    projectId: string,
    filter?: { q?: string | undefined; botId?: string | undefined },
  ) {
    if (!this.store.getProject(projectId))
      throw new NotFoundError(`Project "${projectId}" not found`);
    const { sessions, tasks } = buildProjectSessions(this.store, projectId, filter);
    const taskIds = new Set(tasks.map((t) => t.id));
    const runs = this.orchestrator.listRuns().filter((r) => taskIds.has(r.taskId)) as Run[];
    return { projectId, sessions, conversations: sessions, tasks, runs };
  }

  async checkProjectHealth(projectId: string): Promise<{
    observation: ProjectHealthObservation;
    observations: ProjectHealthObservation[];
  }> {
    const project = this.store.getProject(projectId);
    if (!project) throw new NotFoundError(`Project "${projectId}" not found`);
    const result = await this.healthMonitor.observeAndStore(project, {
      recordProjectHealth: async (obs) => this.store.recordProjectHealth(obs),
    });
    const observation = result.observations[0];
    if (!observation) throw new ValidationError("No health adapters observed this project");
    this.publishDomainEvent("project", projectId, "project.health_observed", { observation });
    return { observation, observations: result.observations };
  }

  writeMemoryMirror(memory: BotMemoryEntry): void {
    try {
      this.assetMirror.writeMemory(memory);
    } catch {
      // File mirror failures must not block SQLite persistence.
    }
  }

  deleteMemoryMirror(botId: string | null, memoryId: string): void {
    try {
      this.assetMirror.removeMemory(botId ?? "global", memoryId);
    } catch {
      // File mirror cleanup failures must not block deletion.
    }
  }

  private syncBotOntologyEntity(bot: BotProfile): void {
    try {
      this.store.ontology.upsertEntity({
        kind: "bot",
        refType: "bot",
        refId: bot.id,
        name: bot.name,
        summary: bot.description || bot.customRoleLabel || "",
        tags: bot.tags ?? [],
        metadata: {
          role: bot.role ?? null,
          enabled: bot.enabled,
          customRoleLabel: bot.customRoleLabel ?? null,
        },
        origin: "discovered",
      });
    } catch {
      // Non-blocking ontology sync.
    }
  }

  discoverAndSyncOntology(): {
    synced: { entitiesSynced: number; relationsSynced: number };
    discoveredEntities: OntologyEntity[];
    discoveredRelations: OntologyRelation[];
    graph: OntologyGraphSnapshot;
  } {
    const projects = this.store.listProjects();
    const bots = this.store.listBots();
    const conversations = this.store.inbox.listConversations();
    const synced = this.store.ontology.syncNativeEntities({
      projects,
      bots,
      conversations,
    });

    const discovered = discoverProjectOntology(projects, {
      rootGroups: this.store.listRootGroups(),
    });
    const keyToEntityId = new Map<string, string>();
    const discoveredEntities: OntologyEntity[] = [];
    for (const draft of discovered.entities) {
      const entity = this.store.ontology.upsertEntity({
        kind: draft.kind,
        refType: draft.refType,
        refId: draft.refId,
        name: draft.name,
        summary: draft.summary,
        tags: draft.tags,
        metadata: draft.metadata,
        origin: "discovered",
        dedupeByName: draft.refType === null,
      });
      keyToEntityId.set(draft.key, entity.id);
      discoveredEntities.push(entity);
    }

    const discoveredRelations: OntologyRelation[] = [];
    for (const rel of discovered.relations) {
      const sourceEntityId = keyToEntityId.get(rel.sourceKey);
      const targetEntityId = keyToEntityId.get(rel.targetKey);
      if (!sourceEntityId || !targetEntityId || sourceEntityId === targetEntityId) continue;
      const savedRel = this.store.ontology.upsertRelation({
        sourceEntityId,
        targetEntityId,
        relationType: rel.relationType,
        label: rel.label,
        confidence: rel.confidence,
        origin: "discovered",
        sourceRef: rel.sourceRef,
        metadata: rel.metadata,
      });
      discoveredRelations.push(savedRel);
    }

    this.publishDomainEvent("ontology", "graph", "ontology.discovered", {
      entitiesSynced: synced.entitiesSynced,
      relationsSynced: synced.relationsSynced,
      discoveredEntityCount: discoveredEntities.length,
      discoveredRelationCount: discoveredRelations.length,
    });

    return {
      synced,
      discoveredEntities,
      discoveredRelations,
      graph: this.store.ontology.getGraphSnapshot(),
    };
  }

  listBotRoster() {
    return buildBotRoster(this.store, this.orchestrator);
  }

  listBotTemplates(): ReadonlyArray<BotTemplate> {
    return BOT_TEMPLATES;
  }

  createBot(input: {
    id?: string | undefined;
    name: string;
    enabled?: boolean | undefined;
    avatar?: string | null | undefined;
    description?: string | undefined;
    instructions?: string | undefined;
    customRoleLabel?: string | null | undefined;
    role?: BotProfile["role"] | undefined;
    projectScope?: BotProjectScope | undefined;
    skillIds?: string[] | undefined;
    memoryPolicy?: Partial<BotMemoryPolicy> | undefined;
    defaultProvider?: string | undefined;
    defaultModel?: string | undefined;
    provider?: string | undefined;
    model?: string | undefined;
    permissionMode?: PermissionMode | undefined;
    toolWhitelist?: string[] | undefined;
    tags?: string[] | undefined;
    capabilities?: string[] | undefined;
    autoOnboard?: boolean | undefined;
    deferOnboarding?: boolean | undefined;
    locale?: "zh" | "en" | undefined;
  }): BotProfile {
    if (!input.name?.trim()) throw new ValidationError("Field 'name' is required");
    const botId = input.id?.trim() || id("bot");
    const provider = input.defaultProvider ?? input.provider ?? "claude";
    const model = input.defaultModel ?? input.model ?? "claude-sonnet-4-5";
    const saved = this.store.saveBot({
      id: botId,
      name: input.name.trim(),
      enabled: input.enabled ?? true,
      avatar: input.avatar ?? "bot",
      description: input.description?.trim() ?? "",
      instructions: input.instructions ?? "",
      customRoleLabel: input.customRoleLabel ?? null,
      role: input.role,
      projectScope: input.projectScope ?? { mode: "all" },
      skillIds: input.skillIds ?? [],
      memoryPolicy: {
        autoRecordRoutineFacts: input.memoryPolicy?.autoRecordRoutineFacts ?? true,
        confirmOnConflictUpdate: input.memoryPolicy?.confirmOnConflictUpdate ?? true,
        confirmOnForget: input.memoryPolicy?.confirmOnForget ?? true,
        confirmOnCrossProjectPromote: input.memoryPolicy?.confirmOnCrossProjectPromote ?? true,
        inheritGlobalMemory: input.memoryPolicy?.inheritGlobalMemory ?? true,
        shareProjectMemory: input.memoryPolicy?.shareProjectMemory ?? true,
      },
      defaultProvider: provider,
      defaultModel: model,
      provider,
      model,
      permissionMode: input.permissionMode ?? "workspace_write",
      toolWhitelist: input.toolWhitelist ?? [],
      tags: input.tags ?? [],
      capabilities: input.capabilities ?? [],
    });
    this.assetMirror.writeBot(saved);
    this.syncBotOntologyEntity(saved);
    this.publishDomainEvent("bot", saved.id, "bot.created", { bot: saved });

    if (input.autoOnboard !== false && !saved.instructions?.trim()) {
      const conv = this.store.inbox.createConversation({
        title: saved.name,
        botId: saved.id,
        scope: "bot",
        projectId: null,
      });
      if (input.deferOnboarding) {
        const locale = resolveOnboardingLocale(saved.name, input.locale);
        this.store.inbox.addConversationMessage({
          conversationId: conv.id,
          senderType: "bot",
          senderId: saved.id,
          taskId: null,
          kind: "text",
          content: "",
          metadata: {
            kind: "bot_onboarding",
            status: "pending",
            locale,
          },
        });
      } else {
        const onboarding = buildBotOnboardingPrompt(saved.name, input.locale);
        this.store.inbox.addConversationMessage({
          conversationId: conv.id,
          senderType: "bot",
          senderId: saved.id,
          taskId: null,
          kind: "text",
          content: onboarding.content,
          metadata: {
            kind: "bot_onboarding",
            status: "awaiting_reply",
            choiceCard: onboarding.choiceCard,
            suggestedDirections: [...onboarding.suggestedDirections],
            locale: onboarding.locale,
          },
        });
      }
      this.publishDomainEvent("conversation", conv.id, "conversation.created", {
        conversation: conv,
      });
    }

    return saved;
  }

  getPendingBotOnboarding(botId: string): {
    readonly conversationId: string;
    readonly messageId: string;
    readonly locale: "zh" | "en";
  } | null {
    const conversations = this.store.inbox
      .listConversations()
      .filter((conv) => conv.botId === botId && conv.scope === "bot");
    for (const conv of conversations) {
      const messages = this.store.inbox.listConversationMessages(conv.id, 10);
      const pending = messages.find(
        (msg) =>
          msg.senderType === "bot" &&
          msg.metadata?.kind === "bot_onboarding" &&
          msg.metadata?.status === "pending",
      );
      if (pending) {
        const locale = pending.metadata?.locale === "en" ? "en" : "zh";
        return { conversationId: conv.id, messageId: pending.id, locale };
      }
    }
    return null;
  }

  updateBot(botId: string, patch: Partial<Omit<BotProfile, "id" | "createdAt">>): BotProfile {
    const existing = this.store.getBot(botId);
    if (!existing) throw new NotFoundError(`Bot "${botId}" not found`);
    const updated = this.store.updateBot(botId, patch);
    this.assetMirror.writeBot(updated);
    this.syncBotOntologyEntity(updated);
    this.publishDomainEvent("bot", updated.id, "bot.updated", { bot: updated });
    return updated;
  }

  deleteBot(botId: string): { ok: true; deletedId: string } {
    if (botId === DEFAULT_BOT_ID) {
      throw new ValidationError("The default global Bot cannot be deleted");
    }
    const deleted = this.store.deleteBot(botId);
    if (!deleted) throw new NotFoundError(`Bot "${botId}" not found`);
    this.assetMirror.removeBot(botId);
    this.publishDomainEvent("bot", botId, "bot.deleted", { botId });
    return { ok: true, deletedId: botId };
  }

  getBotManagedProjects(botId: string): {
    botId: string;
    projectScope: BotProjectScope;
    projects: ProjectInstance[];
  } {
    const bot = this.store.getBot(botId);
    if (!bot) throw new NotFoundError(`Bot "${botId}" not found`);
    const projects = this.store.resolveBotManagedProjects(bot);
    return {
      botId: bot.id,
      projectScope: bot.projectScope ?? { mode: "all" },
      projects,
    };
  }

  resolveProjectAction(
    conversationId: string,
    messageId: string,
    input: {
      decision: "confirm" | "cancel";
      projectIds?: ReadonlyArray<string> | undefined;
      executionMode?: BotProjectExecutionMode | undefined;
    },
  ): {
    message: ConversationMessage;
    task: Task | null;
    childTasks: Task[];
    targetConversation: Conversation | null;
    dispatchTargets: Array<{
      readonly task: Task;
      readonly projects: ProjectInstance[];
      readonly targetConversationId?: string | undefined;
    }>;
  } {
    const conv = this.store.inbox.listConversations().find((c) => c.id === conversationId);
    if (!conv) throw new NotFoundError(`Conversation "${conversationId}" not found`);
    const message = this.store.inbox.getConversationMessage(messageId);
    if (!message || message.conversationId !== conversationId) {
      throw new NotFoundError(`Message "${messageId}" not found`);
    }
    const proposal = message.metadata?.projectAction as BotProjectActionProposal | undefined;
    if (!proposal || typeof proposal !== "object") {
      throw new ValidationError("Message does not contain a pending project action proposal");
    }

    if (input.decision === "cancel") {
      const updated = this.store.inbox.updateConversationMessage(messageId, {
        metadata: {
          projectAction: {
            ...proposal,
            status: "cancelled",
          },
        },
      });
      this.publishDomainEvent("conversation", conversationId, "conversation.message_updated", {
        conversationId,
        messageId,
        status: "completed",
      });
      return {
        message: updated ?? message,
        task: null,
        childTasks: [],
        targetConversation: null,
        dispatchTargets: [],
      };
    }

    const requestedIds = Array.from(
      new Set((input.projectIds ?? []).map((pid) => pid.trim()).filter(Boolean)),
    );
    const allProjects = this.store.listProjects();
    const projectMap = new Map(allProjects.map((p) => [p.id, p]));
    const selectedProjects = requestedIds
      .map((pid) => projectMap.get(pid))
      .filter((p): p is ProjectInstance => Boolean(p));

    if (selectedProjects.length === 0) {
      throw new ValidationError("At least one valid project must be selected");
    }

    const effectiveExecutionMode: BotProjectExecutionMode =
      selectedProjects.length <= 1
        ? "single_session"
        : (input.executionMode ?? proposal.executionMode ?? "per_project");

    const botId = conv.botId ?? message.senderId ?? DEFAULT_BOT_ID;
    const bot = this.store.getBot(botId);
    const title = proposal.title.trim().slice(0, 96) || "Project Operation";
    const description = proposal.taskPrompt.trim() || proposal.title.trim();
    const childTasks: Task[] = [];
    const dispatchTargets: Array<{
      readonly task: Task;
      readonly projects: ProjectInstance[];
      readonly targetConversationId?: string | undefined;
    }> = [];
    let targetConversation: Conversation | null = null;
    let task: Task;

    if (selectedProjects.length === 1) {
      const primary = selectedProjects[0]!;
      task = this.store.inbox.createTask({
        title,
        description,
        scope: "project",
        primaryProjectId: primary.id,
        sourceConversationId: conversationId,
        assignedBotId: botId,
        source: "chat",
        status: "queued",
        metadata: {
          sourceMessageId: messageId,
          executionMode: "single_session",
          targetCount: 1,
          confirmedProjectIds: [primary.id],
          targetProjects: [
            {
              id: primary.id,
              name: primary.name,
              realPath: primary.realPath,
            },
          ],
        },
      });
      dispatchTargets.push({ task, projects: selectedProjects });
      this.store.inbox.addConversationMessage({
        conversationId,
        senderType: "bot",
        senderId: botId,
        taskId: task.id,
        kind: "task_card",
        content: `已确认在项目 **${primary.name}** 中发起会话任务：${title}`,
        metadata: {
          projectId: primary.id,
          executionMode: "single_session",
          confirmedProjectIds: [primary.id],
        },
      });
    } else if (effectiveExecutionMode === "single_session") {
      const names = selectedProjects.map((p) => p.name).join("、");
      targetConversation = this.store.inbox.createConversation({
        title,
        botId,
        scope: "bot",
        projectId: null,
      });
      task = this.store.inbox.createTask({
        title,
        description,
        scope: "portfolio",
        primaryProjectId: null,
        sourceConversationId: conversationId,
        assignedBotId: botId,
        source: "chat",
        status: "queued",
        metadata: {
          sourceMessageId: messageId,
          executionMode: "single_session",
          targetCount: selectedProjects.length,
          targetConversationId: targetConversation.id,
          confirmedProjectIds: selectedProjects.map((p) => p.id),
          targetProjects: selectedProjects.map((p) => ({
            id: p.id,
            name: p.name,
            realPath: p.realPath,
          })),
        },
      });
      dispatchTargets.push({
        task,
        projects: selectedProjects,
        targetConversationId: targetConversation.id,
      });
      this.store.inbox.addConversationMessage({
        conversationId,
        senderType: "bot",
        senderId: botId,
        taskId: task.id,
        kind: "task_card",
        content: `已确认在单个会话中统一处理 ${selectedProjects.length} 个项目（${names}）：${title}`,
        metadata: {
          executionMode: "single_session",
          targetConversationId: targetConversation.id,
          confirmedProjectIds: selectedProjects.map((p) => p.id),
        },
      });
    } else {
      task = this.store.inbox.createTask({
        title,
        description,
        scope: "portfolio",
        primaryProjectId: null,
        sourceConversationId: conversationId,
        assignedBotId: botId,
        source: "chat",
        status: "queued",
        metadata: {
          sourceMessageId: messageId,
          executionMode: "per_project",
          targetCount: selectedProjects.length,
          confirmedProjectIds: selectedProjects.map((p) => p.id),
        },
      });
      for (const target of selectedProjects) {
        const child = this.store.inbox.createChildTask(task.id, {
          title: `${title} (${target.name})`,
          description,
          scope: "project",
          primaryProjectId: target.id,
          sourceConversationId: conversationId,
          assignedBotId: bot?.id ?? botId,
          source: "chat",
          status: "queued",
          metadata: {
            sourceMessageId: messageId,
            executionMode: "per_project",
            projectName: target.name,
          },
        });
        childTasks.push(child);
        dispatchTargets.push({ task: child, projects: [target] });
      }
      const names = selectedProjects.map((p) => p.name).join("、");
      this.store.inbox.addConversationMessage({
        conversationId,
        senderType: "bot",
        senderId: botId,
        taskId: task.id,
        kind: "task_card",
        content: `已确认向 ${selectedProjects.length} 个项目分别发起子会话任务（${names}）：${title}`,
        metadata: {
          executionMode: "per_project",
          childTaskIds: childTasks.map((c) => c.id),
          confirmedProjectIds: selectedProjects.map((p) => p.id),
        },
      });
    }

    const updated = this.store.inbox.updateConversationMessage(messageId, {
      metadata: {
        projectAction: {
          ...proposal,
          executionMode: effectiveExecutionMode,
          status: "confirmed",
          confirmedProjectIds: selectedProjects.map((p) => p.id),
          createdTaskId: task.id,
        },
      },
    });

    this.publishDomainEvent("task", task.id, "task.created", {
      task,
      childTaskCount: childTasks.length,
    });
    this.publishDomainEvent("conversation", conversationId, "conversation.message_updated", {
      conversationId,
      messageId,
      status: "completed",
    });

    return {
      message: updated ?? message,
      task,
      childTasks,
      targetConversation,
      dispatchTargets,
    };
  }

  getBotActivity(botId: string) {
    const bot = this.listBotRoster().find((b) => b.id === botId) ?? null;
    if (!bot) throw new NotFoundError(`Bot "${botId}" not found`);
    const tasks = this.store.inbox.listTasks({ botId, limit: 200 });
    const taskIds = new Set(tasks.map((t) => t.id));
    return {
      bot,
      tasks,
      runs: this.orchestrator.listRuns().filter((r) => taskIds.has(r.taskId)) as Run[],
      approvals: this.store.governance
        .listApprovals()
        .filter((a) => a.botId === botId || taskIds.has(a.taskId)),
      conversations: this.store.inbox.listConversations().filter((c) => c.botId === botId),
      memories: this.store.governance.listBotMemories({ botId, includeAll: true }),
      skills: this.store.governance.listBotSkills(botId),
      proposals: this.store.governance.listMemoryProposals({ botId }),
      schedules: this.store.schedules.listSchedules(botId),
      managedProjects: this.store.resolveBotManagedProjects(bot),
    };
  }

  getExternalDataDirStatus(): ExternalDataDirStatus {
    return getExternalDataDirStatus(this.dataDirLayout, {
      schemaVersion: this.store.database.getSchemaVersion(),
      secretCount: this.vault.listSecrets().length,
    });
  }

  exportMigrationBundle(): { filename: string; bundle: MigrationAssetBundle } {
    const bundle = this.store.exportMigrationBundle(
      this.dataDirLayout.dataDir,
      this.vault.listSecrets(),
    );
    const stamp = bundle.exportedAt.slice(0, 10);
    return {
      filename: `botvis-assets-${stamp}.botvis-bundle.json`,
      bundle,
    };
  }

  importMigrationBundle(
    bundle: MigrationAssetBundle,
    options?: { validatePaths?: boolean | undefined },
  ): MigrationImportReport {
    const existingKeys = new Set(this.vault.listSecrets().map((s) => s.key));
    const report = this.store.importMigrationBundle(bundle, existingKeys, options);
    for (const bot of this.store.listBots()) this.assetMirror.writeBot(bot);
    for (const mem of this.store.governance.listBotMemories({ includeAll: true })) {
      this.writeMemoryMirror(mem);
    }
    for (const skill of this.store.governance.listBotSkills()) {
      this.assetMirror.writeSkill(skill);
    }
    return report;
  }

  sendConversationMessage(
    conversationId: string,
    input: Parameters<typeof dispatchConversationMessage>[3],
  ) {
    return dispatchConversationMessage(
      this.store,
      (a, i, t, p) => this.publishDomainEvent(a, i, t, p),
      conversationId,
      input,
    );
  }

  routeTask(taskId: string, input: Parameters<typeof applyTaskRoute>[3]) {
    return applyTaskRoute(
      this.store,
      (a, i, t, p) => this.publishDomainEvent(a, i, t, p),
      taskId,
      input,
    );
  }

  getTaskDetail(taskId: string) {
    return assembleTaskDetail(this.store, this.orchestrator, taskId);
  }

  createTaskHandoff(taskId: string, input: Parameters<typeof executeTaskHandoff>[3]) {
    return executeTaskHandoff(this.store, this.orchestrator, taskId, input);
  }

  getUsageSummaryResponse() {
    return buildUsageResponse(this.orchestrator);
  }

  getAccountUsageResponse(accountId: string) {
    const usage = this.orchestrator.accountBroker.getAccountUsage(accountId);
    return {
      account: usage.account,
      usage,
      quotaSnapshots: usage.latestQuotas,
      leases: this.store.execution.listAccountLeases({ accountId }),
    };
  }

  listNotifications() {
    return buildNotifications(this.store);
  }

  exportBackup(): Promise<ExecutionBackupBundle> {
    return exportBackup(this.store);
  }

  restoreBackup(
    bundle: ExecutionBackupBundle,
    options?: { validatePaths?: boolean | undefined },
  ): Promise<RestoreReport> {
    return restoreBackup(this.store, bundle, options);
  }

  close(): void {
    for (const controller of this.activeScans.values()) controller.abort();
    this.activeScans.clear();
    this.emitter.removeAllListeners();
    this.store.close();
  }
}

function hasExplicitDataDirOverride(): boolean {
  return Boolean(
    process.env.BOTVIS_DATA_DIR?.trim() ||
    process.argv.some((a) => a === "--data-dir" || a.startsWith("--data-dir=")),
  );
}

export class BotvisControlPlaneService extends Context.Service<
  BotvisControlPlaneService,
  BotvisControlPlane
>()("@botvis/server/runtime/BotvisControlPlaneService") {}

export const BotvisControlPlaneLive = Layer.effect(
  BotvisControlPlaneService,
  Effect.acquireRelease(
    Effect.gen(function* () {
      const serverConfig = yield* Effect.serviceOption(ServerConfig);
      const cp = hasExplicitDataDirOverride()
        ? new BotvisControlPlane({})
        : serverConfig._tag === "Some"
          ? new BotvisControlPlane({ dataDir: serverConfig.value.stateDir })
          : new BotvisControlPlane({});
      yield* Effect.forkDetach(reconcileStaleBotvisChatMessages(cp).pipe(Effect.ignore));
      return cp;
    }),
    (controlPlane) => Effect.sync(() => controlPlane.close()),
  ),
);

export const makeBotvisControlPlaneLayer = (options: BotvisControlPlaneOptions = {}) =>
  Layer.effect(
    BotvisControlPlaneService,
    Effect.acquireRelease(
      Effect.sync(() => new BotvisControlPlane(options)),
      (controlPlane) => Effect.sync(() => controlPlane.close()),
    ),
  );
