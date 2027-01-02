// @effect-diagnostics nodeBuiltinImport:off globalDate:off
import type { ReadLaterChange, ReadLaterSyncInput, ReadLaterSyncResult } from "@t3tools/contracts";
import { discoverDataHub } from "./dataHubOntology.ts";
import * as NodeEvents from "node:events";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { sanitizeBotCapabilityModelOverrides } from "@botvis/contracts";
import type {
  BotMemoryPolicy,
  BotProfile,
  BotStoreAppRef,
  BotProjectActionProposal,
  BotProjectExecutionMode,
  BotProjectScope,
  BotSidebarAppearancePatch,
  BotSidebarLayout,
  BotSidebarPreferences,
  BotTemplate,
  BotTemplateDependencyCheckResult,
  BotTemplateDependencyInstallResult,
  BotTemplateInstallResult,
  Conversation,
  ConversationMaintenanceReport,
  ConversationMessage,
  DataSpace,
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
  QuickCommand,
  QuickCommandCategory,
  QuickCommandProposal,
  QuickCommandProposalItem,
  QuickCommandProposalStatus,
  QuickCommandRun,
  QuickCommandScope,
  QuickCommandSource,
  RestoreReport,
  Run,
  ScanCheckpoint,
  SessionBackgroundRun,
  SessionBackgroundTriggeredBy,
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
  QuickCommandRunner,
  SecretVaultService,
  TaskOrchestrator,
  ensureExternalDataDirLayout,
  exportBackup,
  getExternalDataDirStatus,
  id,
  isHighRiskCommand,
  normalizeWorkspacePath,
  resolveExternalDataDir,
  resolveSafeCommandCwd,
  restoreBackup,
  type BackupBundle as ExecutionBackupBundle,
  type ExternalDataDirLayout,
  type QuickCommandLogsResult,
  type QuickCommandTriggeredBy,
  type ReadQuickCommandLogsOptions,
  type UpdateQuickCommandPatch,
} from "@botvis/execution";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { HttpServer } from "effect/http";
import * as Layer from "effect/Layer";
import { ServerConfig } from "../../../apps/server/src/config.ts";
import {
  forkParked,
  registerExternalBotSyncListener,
} from "../../../apps/server/src/extensionApi.ts";
import { hasBotResponsibilityPatchChanged } from "./botChatProfile.ts";
import { listInstalledBotPacks } from "./botPackEngine.ts";
import { isStoreProtectedBot, sanitizeBotForClient } from "./botPackProtection.ts";
import { buildBotOnboardingPrompt, resolveOnboardingLocale } from "./botOnboarding.ts";
import {
  deletedTasksBotKey,
  syncExternalBotsToBotvis,
  TASKS_BOT_SOURCE_TAG,
} from "./tasksBotSync.ts";
import { makeMemoryHistory } from "./memoryHistory.ts";
import { BotvisAppDiagnosticsService } from "./appDiagnosticsService.ts";
import { BotvisAppTelemetryService } from "./appTelemetryService.ts";
import { BotvisFeedbackService } from "./feedbackService.ts";
import { BotvisGatewayService } from "./gatewayAccount.ts";
import { ConflictError, NotFoundError, ValidationError } from "./errors.ts";
import {
  confirmProjectCandidate,
  runIncrementalRootGroupScan,
  saveProjectFullRecord,
  syncWorkspaceProjectRecords,
  syncWorkspaceProjectRecordsAsync,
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
  isTimestampAfter,
  readBotSidebarPreferences,
  seedBotReadWatermarkBaselineIfNeeded,
  updateBotReadWatermark,
  validateBotAvatarValue,
  writeBotSidebarPreferences,
} from "./runtime-helpers.ts";
import {
  applyTaskRoute,
  assembleTaskDetail,
  dispatchConversationMessage,
  executeTaskHandoff,
} from "./runtime-routing.ts";
import { LocalAssetHubManager } from "./assetHubServer.ts";
import { AppSourceWorkspaceService } from "./appSourceWorkspace.ts";
import { packSingleSystemForCloudStore } from "./botvisOsPackEngine.ts";
import { BusinessDatabaseService } from "./businessDatabase.ts";
import { ChatGptDotService } from "./chatgptDotService.ts";
import { CodexAudioGenService, type CodexAudioGenServiceDeps } from "./codexAudioGen.ts";
import { ManagedSystemService } from "./managedSystems.ts";
import { checkManagedSystemCommandGuard } from "./managedSystemGuard.ts";
import { BotvisExternalMcpGateway } from "./mcpGateway/gatewayService.ts";
import {
  SandboxEnvironmentManager,
  buildSideloadPayloadFromWorkspace,
  type DevSideloadPayload,
} from "./sandboxManager.ts";
import { UiBundleManager } from "./uiBundleManager.ts";
import { BOT_TEMPLATES, DEFAULT_BOT_ID, seedControlPlaneDefaults } from "./seed.ts";
import { checkTemplateDependencies, installTemplateDependency } from "./templateDependencies.ts";

const VALID_QUICK_COMMAND_CATEGORIES = new Set<QuickCommandCategory>([
  "dev",
  "test",
  "build",
  "lint",
  "deploy",
  "ops",
  "custom",
]);

function safeNormalizeWorkspacePath(raw?: string | null): string | null {
  const trimmed = raw?.trim();
  if (!trimmed) return null;
  try {
    return normalizeWorkspacePath(trimmed);
  } catch {
    return null;
  }
}

type BeforeCommand = (command: string, category?: string) => Promise<void>;

export interface BotvisControlPlaneOptions {
  readonly dataDir?: string | undefined;
  readonly dbPath?: string | undefined;
  readonly artifactsDir?: string | undefined;
  readonly vaultFilePath?: string | undefined;
  readonly vaultMasterKey?: Buffer | string | undefined;
  readonly now?: (() => Date) | undefined;
  readonly skipSeed?: boolean | undefined;
  readonly disableAssetHubServer?: boolean | undefined;
  readonly assetHubPort?: number | undefined;
  readonly gatewayWebUrl?: string | undefined;
  readonly gatewayUrl?: string | undefined;
  readonly gatewayFetch?: typeof fetch | undefined;
  readonly codexAudioGenDeps?: CodexAudioGenServiceDeps | undefined;
  readonly managedSystemsPortPoolMin?: number | undefined;
  readonly managedSystemsPortPoolMax?: number | undefined;
  readonly serverPort?: number | undefined;
}

export class BotvisControlPlane {
  readonly dataDirLayout: ExternalDataDirLayout;
  readonly dbPath: string;
  readonly botWorkspaceFallbackDir: string;
  readonly store: BotvisProjectionsStore;
  readonly memoryHistory: ReturnType<typeof makeMemoryHistory>;
  readonly quickCommandRunner: QuickCommandRunner;
  readonly assetMirror: AssetFileMirror;
  readonly assetHub: LocalAssetHubManager;
  private readonly stopMemoryMirror: () => void;
  readonly vault: SecretVaultService;
  readonly gateway: BotvisGatewayService;
  readonly feedback: BotvisFeedbackService;
  readonly appTelemetry: BotvisAppTelemetryService;
  readonly appDiagnostics: BotvisAppDiagnosticsService;
  readonly appSourceWorkspace: AppSourceWorkspaceService;
  readonly sandboxes: SandboxEnvironmentManager;
  readonly uiBundles: UiBundleManager;
  readonly businessDb: BusinessDatabaseService;
  readonly chatGptDot: ChatGptDotService;
  readonly codexAudioGen: CodexAudioGenService;
  readonly managedSystems: ManagedSystemService;
  readonly mcpGateway: BotvisExternalMcpGateway;
  readonly contextAssembler: BotContextAssembler;
  readonly artifacts: ArtifactStore;
  readonly healthMonitor: ProjectHealthMonitor;
  readonly orchestrator: TaskOrchestrator;
  readonly supervisor: SupervisorToolkit;
  readonly emitter = new NodeEvents.EventEmitter();
  private readonly now: () => Date;
  private readonly activeScans = new Map<string, AbortController>();
  private readonly scanCheckpoints = new Map<string, ScanCheckpoint>();
  private readonly pendingQuickCommands = new Set<string>();
  private readonly publishedQuickCommandRunExits = new Set<string>();
  private readonly publishedBackgroundRunExits = new Set<string>();
  private lastConversationMaintenanceReport: ConversationMaintenanceReport | null = null;

  nowDate(): Date {
    return this.now();
  }

  getLastConversationMaintenanceReport(): ConversationMaintenanceReport | null {
    return this.lastConversationMaintenanceReport;
  }

  setLastConversationMaintenanceReport(report: ConversationMaintenanceReport): void {
    this.lastConversationMaintenanceReport = report;
  }

  constructor(options: BotvisControlPlaneOptions = {}) {
    this.now = options.now ?? (() => new Date());
    const resolvedLayout = resolveExternalDataDir({
      cliDataDir:
        options.dataDir ??
        (options.dbPath && options.dbPath !== ":memory:"
          ? NodePath.dirname(options.dbPath)
          : undefined),
    });
    this.dataDirLayout = ensureExternalDataDirLayout(resolvedLayout);
    this.dbPath = options.dbPath ?? this.dataDirLayout.stateDbPath;
    this.botWorkspaceFallbackDir = NodePath.join(this.dataDirLayout.dataDir, "bot-chat-workspace");
    const artifactsDir = options.artifactsDir ?? this.dataDirLayout.artifactsDir;
    const vaultFilePath = options.vaultFilePath ?? this.dataDirLayout.vaultFilePath;

    this.store = new BotvisProjectionsStore({
      dbPath: this.dbPath,
      backupsDir: this.dataDirLayout.backupsDir,
      now: options.now,
    });
    this.memoryHistory = makeMemoryHistory(this.store, this.now);
    this.quickCommandRunner = new QuickCommandRunner({
      logsDir: NodePath.join(artifactsDir, "quick-command-runs"),
      store: this.store.quickCommands,
      now: options.now,
    });
    this.store.quickCommands.markStaleRunsStopped();
    this.assetMirror = new AssetFileMirror(this.dataDirLayout);
    this.stopMemoryMirror = this.assetMirror.bindMemoryStore(this.store);
    this.assetHub = new LocalAssetHubManager({
      botvisDataDir: this.dataDirLayout.dataDir,
      disableHttpServer: options.disableAssetHubServer ?? Boolean(process.env.VITEST),
      initialPort: options.assetHubPort,
      defaultStorageDir: process.env.VITEST
        ? NodePath.join(this.dataDirLayout.dataDir, "asset-hub")
        : undefined,
      onMutated: (eventName, payload) => {
        this.publishDomainEvent("system", "asset-hub", eventName, payload ?? {});
      },
    });
    this.vault = new SecretVaultService({
      database: this.store.database,
      vaultFilePath,
      masterKey: options.vaultMasterKey,
      now: options.now,
    });
    this.gateway = new BotvisGatewayService(this, {
      webUrl: options.gatewayWebUrl,
      gatewayUrl: options.gatewayUrl,
      fetchImpl: options.gatewayFetch,
      now: options.now,
    });
    this.feedback = new BotvisFeedbackService(this);
    this.appTelemetry = new BotvisAppTelemetryService(this);
    this.appDiagnostics = new BotvisAppDiagnosticsService(this);
    this.appSourceWorkspace = new AppSourceWorkspaceService(this);
    this.sandboxes = new SandboxEnvironmentManager({
      hostDataDir: this.dataDirLayout.dataDir,
      now: options.now,
      buildSideloadPayload: (input): DevSideloadPayload => {
        const ws = (() => {
          try {
            return this.appSourceWorkspace.workspaceInfo(input.slug);
          } catch {
            return null;
          }
        })();
        const candidateBotIds =
          input.botIds && input.botIds.length > 0
            ? [...input.botIds]
            : ws?.linked
              ? [...ws.linkedBotIds]
              : [];
        const liveBots = candidateBotIds
          .map((botId) => this.store.getBot(botId))
          .filter((b): b is BotProfile => Boolean(b));
        if (liveBots.length === 0) {
          return buildSideloadPayloadFromWorkspace(this.dataDirLayout.dataDir, input);
        }
        const versionLabel = input.versionLabel?.trim() || `${ws?.latestVersion || "0.1.0"}-dev`;
        const managedSystems = liveBots.flatMap((bot) =>
          this.managedSystems.listSystems({ botId: bot.id }).map((sys) =>
            packSingleSystemForCloudStore(sys, {
              ownerLogicalKey:
                bot.packLogicalKey ||
                (liveBots.length === 1 ? "primary" : bot.id.replace(/[^a-z0-9_]/gi, "_")),
              version: versionLabel,
            }),
          ),
        );
        const members = liveBots.map((bot, idx) => {
          const logicalKey =
            bot.packLogicalKey || (liveBots.length === 1 ? "primary" : `member_${idx + 1}`);
          const skills = this.store.governance.listBotSkills(bot.id).map((s) => ({
            slug:
              s.name
                .trim()
                .toLowerCase()
                .replace(/[^a-z0-9_-]+/g, "-")
                .replace(/^-+|-+$/g, "") || "skill",
            name: s.name,
            description: s.description || undefined,
            content: s.content,
          }));
          const schedules = this.store.schedules.listSchedules(bot.id).map((sc) => ({
            logicalKey: sc.id,
            name: sc.name,
            cron: sc.cron,
            timezone: sc.timezone,
            promptTemplate: sc.promptTemplate,
          }));
          const quickCommands = this.store.quickCommands
            .listCommands({ botId: bot.id, scope: "bot" })
            .map((qc) => ({
              logicalKey: qc.id,
              name: qc.name,
              description: qc.description ?? undefined,
              command: qc.command,
              category: qc.category,
              confirmBeforeRun: qc.confirmBeforeRun,
            }));
          return {
            logicalKey,
            name: bot.name,
            customRoleLabel: bot.customRoleLabel ?? undefined,
            avatar: bot.avatar ?? undefined,
            description: bot.description ?? undefined,
            instructions: bot.instructions ?? "",
            chatIntro: bot.chatIntro ?? null,
            starterPrompts: bot.starterPrompts ?? [],
            skills,
            schedules,
            quickCommands,
            capabilitySlotKeys: bot.enabledConnectorSlots ?? [],
            toolWhitelist: bot.toolWhitelist ?? [],
            suggestedTags: bot.tags ?? [],
            ...(bot.uiSurface ? { uiSurface: bot.uiSurface } : {}),
          };
        });
        return {
          slug: input.slug,
          versionLabel,
          ...(managedSystems.length > 0 ? { managedSystems } : {}),
          manifest: {
            schemaVersion: 2,
            slug: input.slug,
            name: liveBots[0]!.name,
            version: versionLabel,
            description: liveBots[0]!.description || input.slug,
            category: "general",
            kind: members.length > 1 ? "cluster" : "single",
            avatar: liveBots[0]!.avatar ?? "sparkles",
            os: ["darwin", "win32", "linux"],
            recommendedModelTier: "coding",
            permissions: {
              directories: [],
              outboundDomains: [],
              secrets: [],
              connectors: [],
              defaultPermissionMode: "approval_required",
            },
            capabilitySlots: [],
            dependencies: [],
            bots: members,
            ...(managedSystems.length > 0 ? { embeddedSystems: managedSystems } : {}),
            protectionMode: "local_share",
            publisherType: "developer",
          },
        };
      },
    });
    this.uiBundles = new UiBundleManager({
      bundlesDir: this.dataDirLayout.uiBundlesDir,
      now: options.now,
      registerWithCoreHttp: !process.env.VITEST,
      onChanged: (state) => {
        this.publishDomainEvent("system", "ui-bundles", "ui.bundle_updated", {
          activeVersion: state.activeVersion,
          updatedAt: state.updatedAt,
        });
      },
    });
    this.businessDb = new BusinessDatabaseService({
      store: this.store,
      vault: this.vault,
      dataDir: this.dataDirLayout.dataDir,
      backupsDir: this.dataDirLayout.businessDbBackupsDir,
      autoBackupEnabled: !process.env.VITEST,
      now: options.now,
    });
    this.chatGptDot = new ChatGptDotService({
      dataDir: this.dataDirLayout.dataDir,
      store: this.store,
      now: options.now,
      disableBackgroundPolling: Boolean(process.env.VITEST),
      onEvent: (aggregateId, eventType, payload) => {
        const aggregateType = eventType.startsWith("bot.") ? "bot" : "chatgpt_dot";
        this.publishDomainEvent(aggregateType, aggregateId, eventType, payload);
      },
    });
    this.codexAudioGen = new CodexAudioGenService(this, {
      now: options.now,
      ...options.codexAudioGenDeps,
    });
    this.managedSystems = new ManagedSystemService({
      store: this.store,
      vault: this.vault,
      businessDb: this.businessDb,
      dataDir: this.dataDirLayout.dataDir,
      stateDir: this.dataDirLayout.managedSystemsStateDir,
      portPoolMin: options.managedSystemsPortPoolMin,
      portPoolMax: options.managedSystemsPortPoolMax,
      serverPort: options.serverPort,
      now: options.now,
      getDataHubEnv: () => {
        try {
          const status = this.assetHub.getStatus();
          const settings = this.assetHub.getSettings();
          return {
            url: status.localApiUrl || `http://127.0.0.1:${settings.apiPort}`,
            token: settings.apiToken || "",
            storageDir: status.effectiveStorageDir || "",
          };
        } catch {
          return null;
        }
      },
      onEvent: (eventType, systemId, payload) => {
        this.publishDomainEvent("managed_system", systemId, eventType, payload);
      },
      onStartAttempt: (attempt) => {
        void this.appTelemetry.recordSystemStartResult({
          botId: attempt.botId,
          attemptId: attempt.attemptId,
          outcome: attempt.outcome,
          code: attempt.code,
          durationMs: attempt.durationMs,
        });
        if (attempt.outcome === "failed") {
          this.appDiagnostics.recordIncident({
            botId: attempt.botId,
            systemId: attempt.systemId,
            systemLogPath: attempt.logPath,
            source: "managed_system",
            component: "managed_system",
            category: "app",
            code: attempt.code ?? "SYSTEM_HEALTH_FAILED",
          });
        }
      },
      onCrashExit: (info) => {
        this.appDiagnostics.recordIncident({
          botId: info.botId,
          systemId: info.systemId,
          systemLogPath: info.logPath,
          source: "managed_system",
          component: "managed_system",
          category: "app",
          code: "SYSTEM_CRASH_EXIT",
        });
      },
    });
    this.mcpGateway = new BotvisExternalMcpGateway(this, {
      now: options.now,
      toolHints:
        process.env.BOTVIS_MEMORY_V3 !== "1" && process.env.BOTVIS_MEMORY_TOOL_HINTS !== "0",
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
    seedBotReadWatermarkBaselineIfNeeded(this.store, this.now);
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
    const runId =
      aggregateType === "run"
        ? aggregateId
        : typeof payload.runId === "string" && payload.runId.trim()
          ? payload.runId.trim()
          : null;
    if (runId) {
      try {
        this.store.osPlatform.appendRunStreamEvent({
          runId,
          kind: type,
          status: typeof payload.status === "string" ? payload.status : undefined,
          message: typeof payload.message === "string" ? payload.message : undefined,
          payload,
        });
      } catch {
        // Best-effort run stream mirror.
      }
    }
    this.broadcastEvent(event);
    return event;
  }

  broadcastEvent(event: DomainEvent): void {
    this.emitter.emit("event", event);
    if (
      /^(?:bot[.](?:updated|skill_changed)|schedule[.](?:created|updated|deleted)|managed_system[.](?:updated|built)|data_model[.]updated)$/u.test(
        event.type,
      )
    ) {
      const item = (event.payload.schedule ?? event.payload.system ?? event.payload) as {
        botId?: string;
      };
      const id = event.aggregateType === "bot" ? event.aggregateId : item.botId;
      if (id) this.appSourceWorkspace?.scheduleSnapshot(id, event.type);
    }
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

  syncWorkspaceProjectsAsync(items: ReadonlyArray<WorkspaceProjectSyncInput>) {
    return syncWorkspaceProjectRecordsAsync(this.discoveryCtx(), items);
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

    if (this.assetHub.isEnabled()) {
      const catalog = this.assetHub.executeData("list_spaces", {}) as { spaces: DataSpace[] };
      const data = discoverDataHub(this.store.ontology, catalog.spaces);
      discoveredEntities.push(...data.entities);
      discoveredRelations.push(...data.relations);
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
    const apps = new Map<string, BotStoreAppRef>();
    const packsByInstanceId = new Map<string, BotStoreAppRef>();
    for (const { botId, role, listingId, slug, version } of this.gateway.getLocalBotStoreLinks()) {
      if (role === "installed" || !apps.has(botId)) {
        apps.set(botId, {
          role,
          listingId: listingId ?? "",
          slug,
          version: version ?? "",
        });
      }
    }
    // A pack update or rollback can leave the original download link at an older version.
    for (const pack of listInstalledBotPacks(this)) {
      if ((pack.source !== "cloud" && !pack.listingId) || pack.installChannel === "dev_local") {
        continue;
      }
      const packRef: BotStoreAppRef = {
        role: "installed",
        listingId: pack.listingId ?? "",
        slug: pack.slug,
        version: pack.version,
        title: pack.name,
        detached: pack.detached,
      };
      packsByInstanceId.set(pack.packInstanceId, packRef);
      for (const [key, member] of Object.entries(pack.memberMap)) {
        if (member.upstreamRemoved) continue;
        apps.set(member.botId, {
          ...packRef,
          memberKey: pack.kind === "cluster" ? key : undefined,
        });
      }
    }
    return buildBotRoster(this.store, this.orchestrator).map((item) => {
      const bot = sanitizeBotForClient(this, item);
      const app =
        apps.get(bot.id) ??
        (bot.packInstanceId ? packsByInstanceId.get(bot.packInstanceId) : undefined);
      if (
        !app ||
        bot.appInstallChannel === "dev_local" ||
        bot.packInstanceId?.startsWith("dev:") ||
        bot.packUpstreamRemoved
      )
        return bot;
      return {
        ...bot,
        storeApp:
          app.role === "published" && bot.packLogicalKey
            ? { ...app, memberKey: bot.packLogicalKey }
            : app,
      };
    });
  }

  syncReadLater(input: ReadLaterSyncInput): ReadLaterSyncResult {
    if (
      !Number.isSafeInteger(input?.since) ||
      input.since < 0 ||
      !Array.isArray(input.changes) ||
      input.changes.length > 1024
    )
      throw new ValidationError("Invalid reading sync request");
    const key = "botvis:reading:v1";
    const raw = this.store.getMeta(key);
    const state: { revision: number; entries: { revision: number; change: ReadLaterChange }[] } =
      raw ? JSON.parse(raw) : { revision: 0, entries: [] };
    const since = input.since > state.revision ? 0 : input.since;
    if (!input.changes.length && since === state.revision)
      return { revision: state.revision, changes: [] };
    const entries = new Map(
      state.entries.map((row) => [row.change.kind + ":" + row.change.threadId, row]),
    );
    const revision = state.revision + 1;
    let dirty = false;
    for (const change of input.changes) {
      if (
        !change ||
        !["bookmark", "view"].includes(change.kind) ||
        typeof change.threadId !== "string" ||
        !change.threadId ||
        change.threadId.length > 1024 ||
        !Number.isSafeInteger(change.at) ||
        change.at <= 0 ||
        (change.value === null
          ? change.kind !== "bookmark"
          : !change.value ||
            typeof change.value !== "object" ||
            Array.isArray(change.value) ||
            JSON.stringify(change.value).length > 32768)
      )
        throw new ValidationError("Invalid reading change");
      const id = change.kind + ":" + change.threadId;
      const prev = entries.get(id)?.change;
      if (
        prev &&
        (prev.at > change.at ||
          (prev.at === change.at && (prev.value === null || change.value !== null)))
      )
        continue;
      entries.set(id, { revision, change });
      dirty = true;
    }
    if (dirty) {
      const counts = { view: 0, bookmark: 0, removed: 0 };
      state.entries = [...entries.values()]
        .sort((a, b) => b.change.at - a.change.at)
        .filter(({ change }) => {
          const group = change.value === null ? "removed" : change.kind;
          return ++counts[group] <= { view: 120, bookmark: 200, removed: 512 }[group];
        });
      state.revision = revision;
      this.store.setMeta(key, JSON.stringify(state));
      this.publishDomainEvent("bot", "reading", "bot.reading_updated", { revision });
    }
    return {
      revision: state.revision,
      changes: state.entries.filter((row) => row.revision > since).map((row) => row.change),
    };
  }

  getBotSidebarPreferences(): BotSidebarPreferences {
    return readBotSidebarPreferences(this.store);
  }

  updateBotSidebarPreferences(input: {
    readonly pinnedBotIds?: ReadonlyArray<string> | undefined;
    readonly layout?: BotSidebarLayout | undefined;
    readonly appearance?: BotSidebarAppearancePatch | undefined;
  }): BotSidebarPreferences {
    const updated = writeBotSidebarPreferences(this.store, input, this.now);
    this.publishDomainEvent("bot", "sidebar-preferences", "bot.sidebar_preferences_updated", {
      pinnedCount: updated.pinnedBotIds.length,
      groupCount: updated.layout.groups.length,
      hasAppearance: updated.appearance !== null && updated.appearance !== undefined,
      updatedAt: updated.updatedAt,
    });
    return updated;
  }

  markBotRead(
    botId: string,
    options: { readonly readAt?: string | undefined; readonly unread?: boolean | undefined } = {},
  ): {
    readonly botId: string;
    readonly lastReadAt: string | null;
    readonly hasUnreadCompletion: boolean;
  } {
    const bot = this.store.getBot(botId);
    if (!bot) {
      throw new NotFoundError(`Bot "${botId}" not found`);
    }
    const rosterEntry = this.listBotRoster().find((item) => item.id === botId);
    const lastCompletedAt = rosterEntry?.lastCompletedAt ?? null;
    const updated = updateBotReadWatermark(
      this.store,
      botId,
      {
        ...options,
        lastCompletedAt,
      },
      this.now,
    );
    const lastReadAt = updated.byBotId[botId] ?? updated.baselineAt ?? null;
    const hasUnreadCompletion =
      (rosterEntry?.running ?? 0) === 0 &&
      lastCompletedAt !== null &&
      isTimestampAfter(lastCompletedAt, lastReadAt);
    this.publishDomainEvent("bot", botId, "bot.read_updated", {
      botId,
      lastReadAt,
      unread: Boolean(options.unread),
      hasUnreadCompletion,
    });
    return {
      botId,
      lastReadAt,
      hasUnreadCompletion,
    };
  }

  listBotTemplates(): ReadonlyArray<BotTemplate> {
    return BOT_TEMPLATES;
  }

  getBotTemplate(templateId: string): BotTemplate {
    const tpl = BOT_TEMPLATES.find((item) => item.id === templateId);
    if (!tpl) {
      throw new NotFoundError(`Bot template '${templateId}' not found`);
    }
    return tpl;
  }

  async checkBotTemplateDependencies(
    templateId: string,
  ): Promise<BotTemplateDependencyCheckResult> {
    const tpl = this.getBotTemplate(templateId);
    return checkTemplateDependencies(tpl);
  }

  async installBotTemplateDependency(
    templateId: string,
    dependencyId: string,
  ): Promise<BotTemplateDependencyInstallResult> {
    const tpl = this.getBotTemplate(templateId);
    return installTemplateDependency(tpl, dependencyId);
  }

  installBotTemplate(
    templateId: string,
    options?: {
      readonly locale?: "zh" | "en" | undefined;
      readonly reuseExisting?: boolean | undefined;
    },
  ): BotTemplateInstallResult {
    const tpl = this.getBotTemplate(templateId);
    const reuseExisting = options?.reuseExisting !== false;
    const existingByName = new Map<string, BotProfile>();
    for (const bot of this.store.listBots()) {
      existingByName.set(bot.name.trim().toLowerCase(), bot);
    }

    const createFromTemplate = (
      source: BotTemplate,
      extraTags: ReadonlyArray<string>,
      extraInstruction?: string,
    ): BotProfile => {
      const normalizedKey = source.name.trim().toLowerCase();
      if (reuseExisting) {
        const existing = existingByName.get(normalizedKey);
        if (existing) return existing;
      }
      const mergedTags = [
        ...new Set([...(source.suggestedTags ?? []), `store:${source.id}`, ...extraTags]),
      ];
      const instructions = extraInstruction
        ? `${source.instructions}\n\n${extraInstruction}`
        : source.instructions;
      const created = this.createBot({
        name: source.name,
        customRoleLabel: source.customRoleLabel,
        avatar: source.avatar,
        description: source.description,
        instructions,
        chatIntro: source.chatIntro ?? null,
        starterPrompts: source.starterPrompts,
        uiSurface: source.uiSurface ?? null,
        projectScope: source.projectScope,
        defaultProvider: source.defaultProvider,
        defaultModel: source.defaultModel,
        permissionMode: source.permissionMode === "read_only" ? "read_only" : "approval_required",
        memoryPolicy: source.memoryPolicy,
        toolWhitelist: source.toolWhitelist,
        enabledConnectorSlots: source.linkedCapabilities
          ? [...source.linkedCapabilities]
          : undefined,
        tags: mergedTags,
        enabled: true,
        locale: options?.locale,
      });
      existingByName.set(normalizedKey, created);
      return created;
    };

    if (tpl.kind === "cluster" && tpl.clusterMembers && tpl.clusterMembers.length > 0) {
      const sortedMembers = [...tpl.clusterMembers].sort((a, b) => a.order - b.order);
      const bots: BotProfile[] = [];
      for (const member of sortedMembers) {
        const memberTemplate = BOT_TEMPLATES.find((item) => item.id === member.templateId);
        if (!memberTemplate) continue;
        const handoffNote = member.handoffTo
          ? `[集群协同 · ${tpl.name}] 阶段 ${member.order}/${sortedMembers.length}：${member.responsibility}。完成后交接：${member.handoffTo}`
          : `[集群协同 · ${tpl.name}] 阶段 ${member.order}/${sortedMembers.length}：${member.responsibility}。`;
        bots.push(createFromTemplate(memberTemplate, [`cluster:${tpl.id}`], handoffNote));
      }
      if (bots.length === 0) {
        const fallback = createFromTemplate(tpl, [`cluster:${tpl.id}`]);
        return {
          templateId: tpl.id,
          kind: "cluster",
          bots: [fallback],
          primaryBotId: fallback.id,
        };
      }
      return {
        templateId: tpl.id,
        kind: "cluster",
        bots,
        primaryBotId: bots[0]!.id,
      };
    }

    const bot = createFromTemplate(tpl, []);
    return {
      templateId: tpl.id,
      kind: tpl.kind ?? "bot",
      bots: [bot],
      primaryBotId: bot.id,
    };
  }

  createBot(input: {
    id?: string | undefined;
    name: string;
    enabled?: boolean | undefined;
    avatar?: string | null | undefined;
    description?: string | undefined;
    instructions?: string | undefined;
    localOverride?: string | undefined;
    packInstanceId?: string | null | undefined;
    packLogicalKey?: string | null | undefined;
    packUpstreamRemoved?: boolean | undefined;
    protectionMode?: BotProfile["protectionMode"] | undefined;
    publisherType?: BotProfile["publisherType"] | undefined;
    licenseType?: string | null | undefined;
    appInstallChannel?: BotProfile["appInstallChannel"] | undefined;
    devSourceSlug?: string | undefined;
    devBuildVersion?: string | undefined;
    enabledConnectorSlots?: string[] | undefined;
    connectorBindings?: BotProfile["connectorBindings"] | undefined;
    capabilityModelOverrides?: BotProfile["capabilityModelOverrides"] | undefined;
    guardrails?: BotProfile["guardrails"] | undefined;
    chatIntro?: string | null | undefined;
    starterPrompts?: BotProfile["starterPrompts"] | undefined;
    uiSurface?: BotProfile["uiSurface"] | undefined;
    customRoleLabel?: string | null | undefined;
    role?: BotProfile["role"] | undefined;
    projectScope?: BotProjectScope | undefined;
    skillIds?: string[] | undefined;
    memoryPolicy?: Partial<BotMemoryPolicy> | undefined;
    defaultInstanceId?: string | null | undefined;
    defaultProvider?: string | null | undefined;
    defaultModel?: string | null | undefined;
    defaultModelOptions?: BotProfile["defaultModelOptions"];
    provider?: string | null | undefined;
    model?: string | null | undefined;
    permissionMode?: PermissionMode | "" | null | undefined;
    toolWhitelist?: string[] | undefined;
    tags?: string[] | undefined;
    capabilities?: string[] | undefined;
    autoOnboard?: boolean | undefined;
    deferOnboarding?: boolean | undefined;
    locale?: "zh" | "en" | undefined;
  }): BotProfile {
    if (!input.name?.trim()) throw new ValidationError("Field 'name' is required");
    const avatarError = validateBotAvatarValue(input.avatar);
    if (avatarError) throw new ValidationError(avatarError);
    const botId = input.id?.trim() || id("bot");
    const defaultInstanceId = input.defaultInstanceId?.trim() || null;
    const provider = input.defaultProvider?.trim() || input.provider?.trim() || undefined;
    const model = input.defaultModel?.trim() || input.model?.trim() || undefined;
    const defaultModelOptions =
      input.defaultModelOptions && input.defaultModelOptions.length > 0
        ? input.defaultModelOptions.map((item) => ({ id: item.id, value: item.value }))
        : undefined;
    const capabilityModelOverrides = sanitizeBotCapabilityModelOverrides(
      input.capabilityModelOverrides,
    );
    const saved = this.store.saveBot({
      id: botId,
      name: input.name.trim(),
      enabled: input.enabled ?? true,
      avatar: input.avatar ?? "bot",
      description: input.description?.trim() ?? "",
      instructions: input.instructions ?? "",
      ...(input.localOverride !== undefined ? { localOverride: input.localOverride } : {}),
      ...(input.packInstanceId !== undefined ? { packInstanceId: input.packInstanceId } : {}),
      ...(input.packLogicalKey !== undefined ? { packLogicalKey: input.packLogicalKey } : {}),
      ...(input.packUpstreamRemoved !== undefined
        ? { packUpstreamRemoved: input.packUpstreamRemoved }
        : {}),
      ...(input.protectionMode !== undefined ? { protectionMode: input.protectionMode } : {}),
      ...(input.publisherType !== undefined ? { publisherType: input.publisherType } : {}),
      ...(input.licenseType !== undefined ? { licenseType: input.licenseType } : {}),
      ...(input.appInstallChannel !== undefined
        ? { appInstallChannel: input.appInstallChannel }
        : {}),
      ...(input.devSourceSlug !== undefined ? { devSourceSlug: input.devSourceSlug } : {}),
      ...(input.devBuildVersion !== undefined ? { devBuildVersion: input.devBuildVersion } : {}),
      ...(input.enabledConnectorSlots !== undefined
        ? { enabledConnectorSlots: input.enabledConnectorSlots }
        : {}),
      ...(input.connectorBindings !== undefined
        ? { connectorBindings: input.connectorBindings }
        : {}),
      ...(capabilityModelOverrides !== undefined ? { capabilityModelOverrides } : {}),
      ...(input.guardrails !== undefined ? { guardrails: input.guardrails } : {}),
      chatIntro: input.chatIntro?.trim() ? input.chatIntro.trim() : null,
      starterPrompts: input.starterPrompts ?? [],
      uiSurface: input.uiSurface ?? null,
      customRoleLabel: input.customRoleLabel ?? null,
      role: input.role,
      projectScope: input.projectScope ?? { mode: "all" },
      skillIds: input.skillIds ?? [],
      memoryPolicy: {
        autoRecordRoutineFacts: input.memoryPolicy?.autoRecordRoutineFacts ?? true,
        confirmOnConflictUpdate: input.memoryPolicy?.confirmOnConflictUpdate ?? false,
        confirmOnForget: input.memoryPolicy?.confirmOnForget ?? true,
        confirmOnCrossProjectPromote: input.memoryPolicy?.confirmOnCrossProjectPromote ?? true,
        inheritGlobalMemory: input.memoryPolicy?.inheritGlobalMemory ?? true,
        shareProjectMemory: input.memoryPolicy?.shareProjectMemory ?? true,
      },
      defaultInstanceId,
      defaultProvider: provider,
      defaultModel: model,
      ...(defaultModelOptions ? { defaultModelOptions } : {}),
      provider,
      model,
      permissionMode:
        input.permissionMode && input.permissionMode.trim().length > 0
          ? input.permissionMode
          : undefined,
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

  updateBot(
    botId: string,
    patch: Partial<
      Omit<
        BotProfile,
        | "id"
        | "createdAt"
        | "defaultProvider"
        | "defaultModel"
        | "provider"
        | "model"
        | "permissionMode"
      >
    > & {
      defaultProvider?: string | null | undefined;
      defaultModel?: string | null | undefined;
      provider?: string | null | undefined;
      model?: string | null | undefined;
      permissionMode?: PermissionMode | "" | null | undefined;
    },
  ): BotProfile {
    const existing = this.store.getBot(botId);
    if (!existing) throw new NotFoundError(`Bot "${botId}" not found`);
    if (patch.avatar !== undefined) {
      const avatarError = validateBotAvatarValue(patch.avatar);
      if (avatarError) throw new ValidationError(avatarError);
    }
    // C2: Protect store_protected Bots from overwriting original instructions or downgrading protectionMode.
    // Users remain free to customize localOverride, Memory, description, model, scope, and permissions.
    const isProtected = isStoreProtectedBot(this, existing);
    const guardedPatch = isProtected
      ? {
          ...patch,
          instructions: "",
          protectionMode: "store_protected" as const,
          publisherType: existing.publisherType ?? patch.publisherType ?? "developer",
          licenseType: existing.licenseType ?? patch.licenseType ?? null,
        }
      : patch;
    const shouldResetChatProfile =
      guardedPatch.chatIntro === undefined &&
      guardedPatch.starterPrompts === undefined &&
      hasBotResponsibilityPatchChanged(existing, guardedPatch);
    const effectivePatch = shouldResetChatProfile
      ? { ...guardedPatch, chatIntro: null, starterPrompts: [] }
      : guardedPatch;
    const updated = this.store.updateBot(botId, effectivePatch);
    if (existing.name.trim() !== updated.name.trim()) {
      this.store.inbox.renameDefaultBotConversations(updated.id, existing.name, updated.name);
    }
    this.assetMirror.writeBot(updated);
    this.syncBotOntologyEntity(updated);
    const safeUpdated = sanitizeBotForClient(this, updated);
    this.publishDomainEvent("bot", updated.id, "bot.updated", { bot: safeUpdated });
    return safeUpdated;
  }

  deleteBot(botId: string, reason: "user" | "sync" = "user"): { ok: true; deletedId: string } {
    if (botId === DEFAULT_BOT_ID) {
      throw new ValidationError("The default global Bot cannot be deleted");
    }
    this.store.database.transaction(() => {
      const bot = this.store.getBot(botId);
      if (!bot) throw new NotFoundError(`Bot "${botId}" not found`);
      if (reason === "user" && bot.tags?.includes(TASKS_BOT_SOURCE_TAG)) {
        this.store.setMeta(deletedTasksBotKey(botId), "1");
      }
      this.store.deleteBot(botId);
    });
    if (this.assetHub.isEnabled()) this.assetHub.requireDataHub().revokeBot(botId);
    this.gateway.removeInstalledBotStoreLinksForBotIds([botId]);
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
    const conv = this.store.inbox.getConversation(conversationId);
    if (!conv) throw new NotFoundError(`Conversation "${conversationId}" not found`);
    const message = this.store.inbox.getConversationMessage(messageId);
    if (!message || message.conversationId !== conversationId) {
      throw new NotFoundError(`Message "${messageId}" not found`);
    }
    const proposal = message.metadata?.projectAction as BotProjectActionProposal | undefined;
    if (!proposal || typeof proposal !== "object") {
      throw new ValidationError("Message does not contain a pending project action proposal");
    }

    if (proposal.status && proposal.status !== "pending") {
      throw new ValidationError("Project action already resolved");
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
    const proposalExec = proposal.executorSpec;
    const requestedExecutorSpec =
      proposalExec &&
      (proposalExec.instanceId?.trim() ||
        proposalExec.provider?.trim() ||
        proposalExec.model?.trim())
        ? {
            ...(proposalExec.instanceId?.trim()
              ? { instanceId: proposalExec.instanceId.trim() }
              : {}),
            ...(proposalExec.provider?.trim() ? { provider: proposalExec.provider.trim() } : {}),
            ...(proposalExec.model?.trim() ? { model: proposalExec.model.trim() } : {}),
            ...(proposalExec.modelOptions && proposalExec.modelOptions.length > 0
              ? { modelOptions: proposalExec.modelOptions }
              : {}),
          }
        : undefined;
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
          ...(requestedExecutorSpec ? { requestedExecutorSpec } : {}),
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
          ...(requestedExecutorSpec ? { requestedExecutorSpec } : {}),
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
          ...(requestedExecutorSpec ? { requestedExecutorSpec } : {}),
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
            ...(requestedExecutorSpec ? { requestedExecutorSpec } : {}),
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
    for (const skill of this.store.governance.listBotSkills()) {
      this.assetMirror.writeSkill(skill);
    }
    return report;
  }

  sendConversationMessage(
    conversationId: string,
    input: Parameters<typeof dispatchConversationMessage>[3],
  ) {
    const result = dispatchConversationMessage(
      this.store,
      (a, i, t, p) => this.publishDomainEvent(a, i, t, p),
      conversationId,
      input,
    );
    for (const memory of result.autoRecordedMemories) {
      this.publishDomainEvent("memory", memory.id, "memory.saved", { memory });
    }
    for (const proposal of result.memoryProposals) {
      this.publishDomainEvent("memory_proposal", proposal.id, "memory_proposal.created", {
        proposal,
      });
    }
    return result;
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

  private resolveQuickCommandProjectRef(
    projectId?: string | null,
    workspaceRoot?: string | null,
  ): {
    readonly project: ProjectInstance | null;
    readonly projectId: string | null;
    readonly workspaceRoot: string | null;
  } {
    const rawProjectId = projectId?.trim() || null;
    const rawWorkspaceRoot = workspaceRoot?.trim() || null;
    let normalizedRoot: string | null = null;
    if (rawWorkspaceRoot) {
      try {
        normalizedRoot = normalizeWorkspacePath(rawWorkspaceRoot);
      } catch (err) {
        throw new ValidationError((err as Error).message);
      }
    }

    const projects = this.store.listProjects();
    let project: ProjectInstance | null = null;
    if (rawProjectId) {
      project = projects.find((p) => p.id === rawProjectId) ?? null;
    }
    if (!project && normalizedRoot) {
      project =
        projects.find(
          (p) =>
            safeNormalizeWorkspacePath(p.workspaceRoot) === normalizedRoot ||
            safeNormalizeWorkspacePath(p.realPath) === normalizedRoot,
        ) ?? null;
    }

    return {
      project,
      projectId: project?.id ?? rawProjectId,
      workspaceRoot:
        normalizedRoot ??
        (project ? safeNormalizeWorkspacePath(project.workspaceRoot || project.realPath) : null),
    };
  }

  private validateQuickCommandCategory(category?: string | null): QuickCommandCategory {
    if (category === undefined || category === null || category === "") return "custom";
    if (!VALID_QUICK_COMMAND_CATEGORIES.has(category as QuickCommandCategory)) {
      throw new ValidationError(`Invalid quick command category "${category}"`);
    }
    return category as QuickCommandCategory;
  }

  private validateQuickCommandCwd(
    scope: QuickCommandScope,
    workspaceRoot: string | null,
    cwd: string | null | undefined,
  ): string | null {
    const trimmedCwd = cwd?.trim() || null;
    if (scope === "project") {
      if (workspaceRoot) {
        try {
          resolveSafeCommandCwd({
            scope: "project",
            projectRoot: workspaceRoot,
            requestedCwd: trimmedCwd,
          });
        } catch (err) {
          throw new ValidationError((err as Error).message);
        }
      } else if (trimmedCwd) {
        if (
          NodePath.isAbsolute(trimmedCwd) ||
          trimmedCwd.split(/[\\/]/).some((part) => part === "..")
        ) {
          throw new ValidationError(`Requested cwd "${trimmedCwd}" escapes project root`);
        }
      }
      return trimmedCwd;
    }

    if (trimmedCwd) {
      try {
        resolveSafeCommandCwd({
          scope: "bot",
          requestedCwd: trimmedCwd,
          fallbackBotCwd: this.botWorkspaceFallbackDir,
        });
      } catch (err) {
        throw new ValidationError((err as Error).message);
      }
    }
    return trimmedCwd;
  }

  private normalizeProposalItemInput(
    item: QuickCommandProposalItem,
    defaults: {
      scope?: QuickCommandScope | undefined;
      projectId?: string | null | undefined;
      workspaceRoot?: string | null | undefined;
      botId?: string | null | undefined;
    },
  ): QuickCommandProposalItem {
    const name = item.name?.trim();
    if (!name) throw new ValidationError("Quick command proposal item 'name' is required");
    const command = item.command?.trim();
    if (!command) throw new ValidationError("Quick command proposal item 'command' is required");

    const scope: QuickCommandScope = item.scope ?? defaults.scope ?? "project";
    if (scope !== "project" && scope !== "bot") {
      throw new ValidationError(`Invalid quick command scope "${String(scope)}"`);
    }
    const category = this.validateQuickCommandCategory(item.category);
    const action = item.action === "update" ? "update" : "create";
    const description = item.description?.trim() || null;
    const targetCommandId = item.targetCommandId?.trim() || null;

    if (scope === "bot") {
      const botId = item.botId?.trim() || defaults.botId?.trim() || null;
      if (!botId) {
        throw new ValidationError(`Bot quick command item "${name}" requires 'botId'`);
      }
      const cwd = this.validateQuickCommandCwd("bot", null, item.cwd);
      return {
        action,
        ...(targetCommandId ? { targetCommandId } : {}),
        scope: "bot",
        projectId: null,
        workspaceRoot: null,
        botId,
        name,
        ...(description !== null ? { description } : {}),
        command,
        ...(cwd !== null ? { cwd } : {}),
        category,
        ...(item.longRunning !== undefined ? { longRunning: Boolean(item.longRunning) } : {}),
        confirmBeforeRun: item.confirmBeforeRun ?? isHighRiskCommand(command),
      };
    }

    const ref = this.resolveQuickCommandProjectRef(
      item.projectId !== undefined ? item.projectId : defaults.projectId,
      item.workspaceRoot !== undefined ? item.workspaceRoot : defaults.workspaceRoot,
    );
    if (!ref.projectId && !ref.workspaceRoot) {
      throw new ValidationError(
        `Project quick command item "${name}" requires 'projectId' or 'workspaceRoot'`,
      );
    }
    const cwd = this.validateQuickCommandCwd("project", ref.workspaceRoot, item.cwd);
    return {
      action,
      ...(targetCommandId ? { targetCommandId } : {}),
      scope: "project",
      projectId: ref.projectId,
      workspaceRoot: ref.workspaceRoot,
      botId: null,
      name,
      ...(description !== null ? { description } : {}),
      command,
      ...(cwd !== null ? { cwd } : {}),
      category,
      ...(item.longRunning !== undefined ? { longRunning: Boolean(item.longRunning) } : {}),
      confirmBeforeRun: item.confirmBeforeRun ?? isHighRiskCommand(command),
    };
  }

  private publishQuickCommandRunFinished(run: QuickCommandRun): void {
    if (this.publishedQuickCommandRunExits.has(run.id)) return;
    if (this.publishedQuickCommandRunExits.size >= 1000) {
      const oldest = this.publishedQuickCommandRunExits.values().next().value;
      if (oldest) this.publishedQuickCommandRunExits.delete(oldest);
    }
    this.publishedQuickCommandRunExits.add(run.id);
    try {
      this.publishDomainEvent("quick_command_run", run.id, "quick_command.run_finished", {
        run,
        commandId: run.commandId,
      });
    } catch {
      // Ignore if control plane store has already closed during teardown.
    }
  }

  private publishBackgroundRunExited(run: SessionBackgroundRun): void {
    if (this.publishedBackgroundRunExits.has(run.id)) return;
    if (this.publishedBackgroundRunExits.size >= 1000) {
      const oldest = this.publishedBackgroundRunExits.values().next().value;
      if (oldest) this.publishedBackgroundRunExits.delete(oldest);
    }
    this.publishedBackgroundRunExits.add(run.id);
    try {
      this.publishDomainEvent("background_run", run.id, "background_run.exited", {
        run,
      });
    } catch {
      // Ignore if control plane store has already closed during teardown.
    }
  }

  private trackBackgroundRunLifecycle(run: SessionBackgroundRun): void {
    this.publishDomainEvent("background_run", run.id, "background_run.started", {
      run,
    });
    this.quickCommandRunner.subscribeBackgroundRun(run.id, (event) => {
      if (event.type === "exit") {
        this.publishBackgroundRunExited(event.run);
      }
    });
  }

  listQuickCommands(
    filter: {
      scope?: QuickCommandScope | undefined;
      projectId?: string | null | undefined;
      workspaceRoot?: string | null | undefined;
      botId?: string | null | undefined;
      query?: string | null | undefined;
      category?: QuickCommandCategory | null | undefined;
      runningOnly?: boolean | undefined;
    } = {},
  ): { commands: QuickCommand[]; activeRuns: QuickCommandRun[] } {
    if (filter.scope && filter.scope !== "project" && filter.scope !== "bot") {
      throw new ValidationError(`Invalid quick command scope "${String(filter.scope)}"`);
    }
    if (filter.category) {
      this.validateQuickCommandCategory(filter.category);
    }

    const rawProjectId = filter.projectId?.trim() || null;
    const rawWorkspaceRoot = filter.workspaceRoot?.trim() || null;
    const rawBotId = filter.botId?.trim() || null;

    let commands: QuickCommand[];
    if (rawProjectId || rawWorkspaceRoot) {
      const ref = this.resolveQuickCommandProjectRef(rawProjectId, rawWorkspaceRoot);
      commands = this.store.quickCommands.listCommands({
        projectId: ref.projectId,
        workspaceRoot: ref.workspaceRoot,
        scope: filter.scope,
        query: filter.query,
        category: filter.category,
        runningOnly: filter.runningOnly,
      });
    } else if (rawBotId) {
      commands = this.store.quickCommands.listCommands({
        botId: rawBotId,
        scope: filter.scope,
        query: filter.query,
        category: filter.category,
        runningOnly: filter.runningOnly,
      });
    } else {
      commands = this.store.quickCommands.listCommands({
        scope: filter.scope,
        query: filter.query,
        category: filter.category,
        runningOnly: filter.runningOnly,
      });
    }

    const commandIdSet = new Set(commands.map((c) => c.id));
    const activeRuns = this.store.quickCommands
      .listActiveRuns()
      .filter((run) => commandIdSet.has(run.commandId))
      .map((run) => this.quickCommandRunner.getActiveRun(run.id) ?? run);

    return { commands, activeRuns };
  }

  createQuickCommand(input: {
    scope: QuickCommandScope;
    projectId?: string | null | undefined;
    workspaceRoot?: string | null | undefined;
    botId?: string | null | undefined;
    name: string;
    description?: string | null | undefined;
    command: string;
    cwd?: string | null | undefined;
    category?: QuickCommandCategory | undefined;
    longRunning?: boolean | undefined;
    confirmBeforeRun?: boolean | undefined;
    source?: QuickCommandSource | undefined;
    sourceConversationId?: string | null | undefined;
    sourceThreadId?: string | null | undefined;
    pinned?: boolean | undefined;
    sortOrder?: number | undefined;
  }): QuickCommand {
    if (input.scope !== "project" && input.scope !== "bot") {
      throw new ValidationError("Field 'scope' must be 'project' or 'bot'");
    }
    const name = input.name?.trim();
    if (!name) throw new ValidationError("Field 'name' is required");
    const command = input.command?.trim();
    if (!command) throw new ValidationError("Field 'command' is required");
    const category = this.validateQuickCommandCategory(input.category);

    let projectId: string | null = null;
    let workspaceRoot: string | null = null;
    let botId: string | null = null;
    let cwd: string | null = null;

    if (input.scope === "bot") {
      botId = input.botId?.trim() || null;
      if (!botId) throw new ValidationError("Bot quick command requires 'botId'");
      cwd = this.validateQuickCommandCwd("bot", null, input.cwd);
    } else {
      const ref = this.resolveQuickCommandProjectRef(input.projectId, input.workspaceRoot);
      if (!ref.projectId && !ref.workspaceRoot) {
        throw new ValidationError("Project quick command requires 'projectId' or 'workspaceRoot'");
      }
      projectId = ref.projectId;
      workspaceRoot = ref.workspaceRoot;
      cwd = this.validateQuickCommandCwd("project", workspaceRoot, input.cwd);
    }

    let created: QuickCommand;
    try {
      created = this.store.quickCommands.createCommand({
        scope: input.scope,
        projectId,
        workspaceRoot,
        botId,
        name,
        description: input.description?.trim() || null,
        command,
        cwd,
        category,
        longRunning: Boolean(input.longRunning),
        confirmBeforeRun: input.confirmBeforeRun ?? isHighRiskCommand(command),
        source: input.source ?? "manual",
        sourceConversationId: input.sourceConversationId ?? null,
        sourceThreadId: input.sourceThreadId ?? null,
        pinned: Boolean(input.pinned),
        sortOrder: typeof input.sortOrder === "number" ? input.sortOrder : 0,
      });
    } catch (err) {
      throw new ValidationError((err as Error).message);
    }

    this.publishDomainEvent("quick_command", created.id, "quick_command.created", {
      command: created,
    });
    return created;
  }

  updateQuickCommand(commandId: string, patch: UpdateQuickCommandPatch): QuickCommand {
    const existing = this.store.quickCommands.getCommand(commandId);
    if (!existing) {
      throw new NotFoundError(`Quick command "${commandId}" not found`);
    }

    if (patch.name !== undefined && !patch.name.trim()) {
      throw new ValidationError("Field 'name' cannot be empty");
    }
    if (patch.command !== undefined && !patch.command.trim()) {
      throw new ValidationError("Field 'command' cannot be empty");
    }
    if (patch.category !== undefined) {
      this.validateQuickCommandCategory(patch.category);
    }

    let nextProjectId = patch.projectId !== undefined ? patch.projectId : existing.projectId;
    let nextWorkspaceRoot =
      patch.workspaceRoot !== undefined ? patch.workspaceRoot : existing.workspaceRoot;
    if (
      existing.scope === "project" &&
      (patch.projectId !== undefined || patch.workspaceRoot !== undefined)
    ) {
      const ref = this.resolveQuickCommandProjectRef(nextProjectId, nextWorkspaceRoot);
      if (!ref.projectId && !ref.workspaceRoot) {
        throw new ValidationError("Project quick command requires 'projectId' or 'workspaceRoot'");
      }
      nextProjectId = ref.projectId;
      nextWorkspaceRoot = ref.workspaceRoot;
    }

    const nextCwd = patch.cwd !== undefined ? patch.cwd : existing.cwd;
    if (
      patch.cwd !== undefined ||
      patch.workspaceRoot !== undefined ||
      patch.projectId !== undefined
    ) {
      this.validateQuickCommandCwd(existing.scope, nextWorkspaceRoot ?? null, nextCwd);
    }

    let updated: QuickCommand;
    try {
      updated = this.store.quickCommands.updateCommand(commandId, {
        ...patch,
        ...(existing.scope === "project" &&
        (patch.projectId !== undefined || patch.workspaceRoot !== undefined)
          ? { projectId: nextProjectId, workspaceRoot: nextWorkspaceRoot }
          : {}),
      });
    } catch (err) {
      throw new ValidationError((err as Error).message);
    }

    this.publishDomainEvent("quick_command", updated.id, "quick_command.updated", {
      command: updated,
    });
    return updated;
  }

  deleteQuickCommand(commandId: string): { ok: true; id: string } {
    const existing = this.store.quickCommands.getCommand(commandId);
    if (!existing) {
      throw new NotFoundError(`Quick command "${commandId}" not found`);
    }
    this.store.quickCommands.deleteCommand(commandId);
    this.publishDomainEvent("quick_command", commandId, "quick_command.deleted", {
      id: commandId,
    });
    return { ok: true, id: commandId };
  }

  listQuickCommandProposals(
    filter: {
      scope?: QuickCommandScope | undefined;
      conversationId?: string | null | undefined;
      threadId?: string | null | undefined;
      botId?: string | null | undefined;
      projectId?: string | null | undefined;
      workspaceRoot?: string | null | undefined;
      status?: QuickCommandProposalStatus | undefined;
    } = {},
  ): QuickCommandProposal[] {
    const threadId = filter.threadId?.trim() || null;
    const rawWorkspaceRoot = filter.workspaceRoot?.trim() || null;
    const rawProjectId = filter.projectId?.trim() || null;
    const ref =
      rawProjectId || rawWorkspaceRoot
        ? this.resolveQuickCommandProjectRef(rawProjectId, rawWorkspaceRoot)
        : { project: null, projectId: null, workspaceRoot: null };

    const base = {
      scope: filter.scope,
      conversationId: filter.conversationId,
      botId: filter.botId,
      status: filter.status,
    };

    const mergeUnique = (lists: ReadonlyArray<ReadonlyArray<QuickCommandProposal>>) => {
      const deduped = new Map<string, QuickCommandProposal>();
      for (const list of lists) {
        for (const prop of list) {
          if (!deduped.has(prop.id)) deduped.set(prop.id, prop);
        }
      }
      return Array.from(deduped.values()).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    };

    if (threadId && ref.workspaceRoot) {
      return mergeUnique([
        this.store.quickCommands.listProposals({ ...base, threadId }),
        this.store.quickCommands.listProposals({ ...base, workspaceRoot: ref.workspaceRoot }),
        ...(ref.projectId
          ? [this.store.quickCommands.listProposals({ ...base, projectId: ref.projectId })]
          : []),
      ]);
    }

    if (ref.projectId && ref.workspaceRoot) {
      return mergeUnique([
        this.store.quickCommands.listProposals({
          ...base,
          threadId,
          projectId: ref.projectId,
        }),
        this.store.quickCommands.listProposals({
          ...base,
          threadId,
          workspaceRoot: ref.workspaceRoot,
        }),
      ]);
    }

    return this.store.quickCommands.listProposals({
      ...base,
      threadId,
      projectId: ref.projectId,
      workspaceRoot: ref.workspaceRoot,
    });
  }

  createQuickCommandProposal(input: {
    scope: QuickCommandScope;
    botId?: string | null | undefined;
    conversationId?: string | null | undefined;
    threadId?: string | null | undefined;
    projectId?: string | null | undefined;
    workspaceRoot?: string | null | undefined;
    messageId?: string | null | undefined;
    reason?: string | null | undefined;
    items: readonly QuickCommandProposalItem[];
  }): QuickCommandProposal {
    if (input.scope !== "project" && input.scope !== "bot") {
      throw new ValidationError("Field 'scope' must be 'project' or 'bot'");
    }
    if (!Array.isArray(input.items) || input.items.length === 0) {
      throw new ValidationError("Quick command proposal requires at least one item");
    }

    const topRef = this.resolveQuickCommandProjectRef(input.projectId, input.workspaceRoot);
    const botId = input.botId?.trim() || null;
    const normalizedItems = input.items.map((item) =>
      this.normalizeProposalItemInput(item, {
        scope: input.scope,
        projectId: topRef.projectId,
        workspaceRoot: topRef.workspaceRoot,
        botId,
      }),
    );

    const proposal = this.store.quickCommands.createProposal({
      scope: input.scope,
      botId,
      conversationId: input.conversationId ?? null,
      threadId: input.threadId ?? null,
      projectId: topRef.projectId,
      workspaceRoot: topRef.workspaceRoot,
      messageId: input.messageId ?? null,
      reason: input.reason?.trim() || null,
      items: normalizedItems,
    });

    this.publishDomainEvent(
      "quick_command_proposal",
      proposal.id,
      "quick_command_proposal.created",
      { proposal },
    );
    return proposal;
  }

  resolveQuickCommandProposal(
    proposalId: string,
    input: {
      decision: "confirm" | "dismiss";
      selectedIndexes?: readonly number[] | undefined;
      items?: readonly QuickCommandProposalItem[] | undefined;
    },
  ): {
    proposal: QuickCommandProposal;
    commands: QuickCommand[];
    message: ConversationMessage | null;
  } {
    const existing = this.store.quickCommands.getProposal(proposalId);
    if (!existing) {
      throw new NotFoundError(`Quick command proposal "${proposalId}" not found`);
    }
    if (input.decision !== "confirm" && input.decision !== "dismiss") {
      throw new ValidationError("Field 'decision' must be 'confirm' or 'dismiss'");
    }

    let validatedItems: QuickCommandProposalItem[] | undefined;
    if (input.decision === "confirm" && input.items !== undefined) {
      if (!Array.isArray(input.items) || input.items.length === 0) {
        throw new ValidationError(
          "At least one item must be selected to confirm a quick command proposal",
        );
      }
      validatedItems = input.items.map((item) =>
        this.normalizeProposalItemInput(item, {
          scope: existing.scope,
          projectId: existing.projectId,
          workspaceRoot: existing.workspaceRoot,
          botId: existing.botId,
        }),
      );
    }

    const previewItems =
      validatedItems ??
      (input.selectedIndexes !== undefined
        ? input.selectedIndexes
            .map((idx) => existing.items[idx])
            .filter((item): item is QuickCommandProposalItem => Boolean(item))
        : existing.items);
    const existingTargetCommandIds = new Set<string>();
    if (input.decision === "confirm") {
      for (const item of previewItems) {
        if (item.action === "update" && item.targetCommandId) {
          if (this.store.quickCommands.getCommand(item.targetCommandId)) {
            existingTargetCommandIds.add(item.targetCommandId);
          }
        }
      }
    }

    let resolved: { proposal: QuickCommandProposal; commands: QuickCommand[] };
    try {
      resolved = this.store.quickCommands.resolveProposal(
        proposalId,
        input.decision,
        validatedItems ?? input.selectedIndexes,
      );
    } catch (err) {
      const message = (err as Error).message;
      if (/\bnot found\b/i.test(message)) {
        throw new NotFoundError(message);
      }
      throw new ValidationError(message);
    }

    let updatedMessage: ConversationMessage | null = null;
    if (resolved.proposal.conversationId && resolved.proposal.messageId) {
      const existingMsg = this.store.inbox.getConversationMessage(resolved.proposal.messageId);
      if (existingMsg && existingMsg.conversationId === resolved.proposal.conversationId) {
        updatedMessage = this.store.inbox.updateConversationMessage(existingMsg.id, {
          metadata: { quickCommandProposal: resolved.proposal },
        });
        this.publishDomainEvent(
          "conversation",
          resolved.proposal.conversationId,
          "conversation.message_updated",
          {
            conversationId: resolved.proposal.conversationId,
            messageId: existingMsg.id,
            status: updatedMessage?.metadata?.status ?? existingMsg.metadata?.status ?? null,
          },
        );
      }
    }

    for (const cmd of resolved.commands) {
      const eventType = existingTargetCommandIds.has(cmd.id)
        ? "quick_command.updated"
        : "quick_command.created";
      this.publishDomainEvent("quick_command", cmd.id, eventType, { command: cmd });
    }
    this.publishDomainEvent(
      "quick_command_proposal",
      resolved.proposal.id,
      "quick_command_proposal.resolved",
      {
        proposal: resolved.proposal,
        commandIds: resolved.commands.map((c) => c.id),
      },
    );

    return {
      proposal: resolved.proposal,
      commands: resolved.commands,
      message: updatedMessage,
    };
  }

  async launchQuickCommand(
    commandId: string,
    triggeredBy: QuickCommandTriggeredBy,
    beforeCommand: BeforeCommand,
    idempotencyKey: string | null,
  ) {
    const command = this.store.quickCommands.getCommand(commandId);
    if (!command) throw new NotFoundError(`Quick command "${commandId}" not found`);
    // The persistent idempotency record is written only after the launch returns.
    const key = idempotencyKey && JSON.stringify([commandId, idempotencyKey]);
    if (key && this.pendingQuickCommands.has(key)) {
      throw new ConflictError("Quick command startup is already pending.");
    }
    if (key) this.pendingQuickCommands.add(key);
    try {
      await beforeCommand(command.command, command.category);
      const current = this.store.quickCommands.getCommand(commandId);
      if (
        current?.command !== command.command ||
        current.updatedAt !== command.updatedAt ||
        current.cwd !== command.cwd
      ) {
        throw new ConflictError(
          "Quick command changed during startup. Review it before running again.",
        );
      }
      return this.runQuickCommand(commandId, triggeredBy);
    } finally {
      if (key) this.pendingQuickCommands.delete(key);
    }
  }

  runQuickCommand(
    commandId: string,
    triggeredBy: QuickCommandTriggeredBy = "user",
  ): { run: QuickCommandRun; command: QuickCommand } {
    const command = this.store.quickCommands.getCommand(commandId);
    if (!command) {
      throw new NotFoundError(`Quick command "${commandId}" not found`);
    }

    let cwd: string;
    try {
      if (command.scope === "project") {
        const project = command.projectId ? this.store.getProject(command.projectId) : null;
        const projectRoot =
          command.workspaceRoot || project?.workspaceRoot || project?.realPath || null;
        cwd = resolveSafeCommandCwd({
          scope: "project",
          projectRoot,
          requestedCwd: command.cwd,
        });
      } else {
        cwd = resolveSafeCommandCwd({
          scope: "bot",
          requestedCwd: command.cwd,
          fallbackBotCwd: this.botWorkspaceFallbackDir,
        });
      }
    } catch (err) {
      throw new ValidationError((err as Error).message);
    }

    const guard = checkManagedSystemCommandGuard({
      command: command.command,
      cwd,
      appsBaseDir: this.managedSystems.appsBaseDir,
      systemRootDirs: this.managedSystems.listSystems().map((s) => s.rootDir),
    });
    if (!guard.allowed) {
      throw new ValidationError(guard.message ?? "Blocked by Managed System guardrail");
    }

    const run = this.quickCommandRunner.startRun({
      command,
      cwd,
      triggeredBy,
    });

    this.publishDomainEvent("quick_command_run", run.id, "quick_command.run_started", {
      run,
      commandId: command.id,
    });

    this.quickCommandRunner.subscribeRun(run.id, (event) => {
      if (event.type === "exit") {
        this.publishQuickCommandRunFinished(event.run);
      }
    });

    return {
      run,
      command: this.store.quickCommands.getCommand(commandId) ?? command,
    };
  }

  async stopQuickCommandRun(runId: string): Promise<QuickCommandRun> {
    const existing = this.store.quickCommands.getRun(runId);
    if (!existing) {
      throw new NotFoundError(`Quick command run "${runId}" not found`);
    }
    const run = await this.quickCommandRunner.stopRun(runId);
    this.publishQuickCommandRunFinished(run);
    return run;
  }

  getQuickCommandRun(runId: string): QuickCommandRun {
    const run =
      this.quickCommandRunner.getActiveRun(runId) ?? this.store.quickCommands.getRun(runId);
    if (!run) {
      throw new NotFoundError(`Quick command run "${runId}" not found`);
    }
    return run;
  }

  listQuickCommandRuns(commandId: string, limit = 20): QuickCommandRun[] {
    if (!this.store.quickCommands.getCommand(commandId)) {
      throw new NotFoundError(`Quick command "${commandId}" not found`);
    }
    return this.store.quickCommands.listRuns(commandId, limit);
  }

  readQuickCommandRunLogs(
    runId: string,
    opts?: ReadQuickCommandLogsOptions,
  ): QuickCommandLogsResult {
    const run = this.getQuickCommandRun(runId);
    return this.quickCommandRunner.readLogs(run.id, opts);
  }

  listBackgroundRuns(
    filter: {
      scope?: QuickCommandScope | undefined;
      projectId?: string | null | undefined;
      workspaceRoot?: string | null | undefined;
      botId?: string | null | undefined;
      conversationId?: string | null | undefined;
      threadId?: string | null | undefined;
    } = {},
  ): SessionBackgroundRun[] {
    if (filter.scope && filter.scope !== "project" && filter.scope !== "bot") {
      throw new ValidationError(`Invalid background run scope "${String(filter.scope)}"`);
    }

    const rawProjectId = filter.projectId?.trim() || null;
    const rawWorkspaceRoot = filter.workspaceRoot?.trim() || null;
    const rawBotId = filter.botId?.trim() || null;
    const conversationId = filter.conversationId?.trim() || undefined;
    const threadId = filter.threadId?.trim() || undefined;

    if (rawProjectId || rawWorkspaceRoot) {
      const ref = this.resolveQuickCommandProjectRef(rawProjectId, rawWorkspaceRoot);
      const runs = this.quickCommandRunner.listActiveBackgroundRuns({
        scope: filter.scope,
        botId: rawBotId ?? undefined,
        conversationId,
        threadId,
      });
      const normalizedRoot = ref.workspaceRoot ? normalizeWorkspacePath(ref.workspaceRoot) : null;
      return runs.filter((run) => {
        if (ref.projectId && run.projectId === ref.projectId) return true;
        if (normalizedRoot && run.projectId === null) {
          const normalizedCwd = normalizeWorkspacePath(run.cwd);
          return (
            normalizedCwd === normalizedRoot ||
            normalizedCwd.startsWith(`${normalizedRoot}${NodePath.sep}`)
          );
        }
        return false;
      });
    }

    if (rawBotId) {
      return this.quickCommandRunner
        .listActiveBackgroundRuns({
          scope: filter.scope,
          conversationId,
          threadId,
        })
        .filter((run) => run.botId === rawBotId);
    }

    return this.quickCommandRunner.listActiveBackgroundRuns({
      scope: filter.scope,
      conversationId,
      threadId,
    });
  }

  startBackgroundRun(input: {
    label?: string | null | undefined;
    scope: QuickCommandScope;
    projectId?: string | null | undefined;
    workspaceRoot?: string | null | undefined;
    botId?: string | null | undefined;
    conversationId?: string | null | undefined;
    threadId?: string | null | undefined;
    command: string;
    cwd?: string | null | undefined;
    triggeredBy?: SessionBackgroundTriggeredBy | undefined;
  }): SessionBackgroundRun {
    if (input.scope !== "project" && input.scope !== "bot") {
      throw new ValidationError("Field 'scope' must be 'project' or 'bot'");
    }
    const command = input.command?.trim();
    if (!command) {
      throw new ValidationError("Field 'command' is required");
    }
    const triggeredBy = input.triggeredBy ?? "user";
    if (
      triggeredBy !== "user" &&
      triggeredBy !== "bot_ui" &&
      triggeredBy !== "project_ui" &&
      triggeredBy !== "session_ai"
    ) {
      throw new ValidationError(`Invalid triggeredBy "${String(triggeredBy)}"`);
    }

    let projectId: string | null = null;
    let botId: string | null = input.botId?.trim() || null;
    let cwd: string;

    if (input.scope === "bot") {
      if (!botId) {
        throw new ValidationError("Bot background run requires 'botId'");
      }
      try {
        cwd = resolveSafeCommandCwd({
          scope: "bot",
          requestedCwd: input.cwd?.trim() || null,
          fallbackBotCwd: this.botWorkspaceFallbackDir,
        });
      } catch (err) {
        throw new ValidationError((err as Error).message);
      }
    } else {
      const ref = this.resolveQuickCommandProjectRef(input.projectId, input.workspaceRoot);
      if (!ref.projectId && !ref.workspaceRoot) {
        throw new ValidationError("Project background run requires 'projectId' or 'workspaceRoot'");
      }
      projectId = ref.projectId;
      try {
        cwd = resolveSafeCommandCwd({
          scope: "project",
          projectRoot: ref.workspaceRoot ?? ref.project?.realPath ?? null,
          requestedCwd: input.cwd?.trim() || null,
        });
      } catch (err) {
        throw new ValidationError((err as Error).message);
      }
    }

    const bgGuard = checkManagedSystemCommandGuard({
      command,
      cwd,
      appsBaseDir: this.managedSystems.appsBaseDir,
      systemRootDirs: this.managedSystems.listSystems().map((s) => s.rootDir),
    });
    if (!bgGuard.allowed) {
      throw new ValidationError(bgGuard.message ?? "Blocked by Managed System guardrail");
    }

    const run = this.quickCommandRunner.startBackgroundRun({
      label: input.label?.trim() || command,
      scope: input.scope,
      projectId,
      botId,
      conversationId: input.conversationId?.trim() || null,
      threadId: input.threadId?.trim() || null,
      command,
      cwd,
      triggeredBy,
    });
    this.trackBackgroundRunLifecycle(run);
    return run;
  }

  async stopBackgroundRun(runId: string): Promise<SessionBackgroundRun> {
    const existing = this.quickCommandRunner.getBackgroundRun(runId);
    if (!existing) {
      throw new NotFoundError(`Session background run "${runId}" not found`);
    }
    const run = await this.quickCommandRunner.stopBackgroundRun(runId);
    this.publishBackgroundRunExited(run);
    return run;
  }

  async restartBackgroundRun(
    runId: string,
    triggeredBy?: SessionBackgroundTriggeredBy,
    beforeCommand?: BeforeCommand,
  ): Promise<SessionBackgroundRun> {
    const existing = this.quickCommandRunner.getBackgroundRun(runId);
    if (!existing) {
      throw new NotFoundError(`Session background run "${runId}" not found`);
    }
    if (
      triggeredBy !== undefined &&
      triggeredBy !== "user" &&
      triggeredBy !== "bot_ui" &&
      triggeredBy !== "project_ui" &&
      triggeredBy !== "session_ai"
    ) {
      throw new ValidationError(`Invalid triggeredBy "${String(triggeredBy)}"`);
    }

    // Keep the old process alive while waiting. A stop during the wait wins.
    if (beforeCommand) {
      const status = existing.status;
      await beforeCommand(existing.command);
      if (this.getBackgroundRun(runId).status !== status) {
        throw new ConflictError("Background run changed while waiting to restart.");
      }
    }
    const run = await this.quickCommandRunner.restartBackgroundRun(
      runId,
      triggeredBy !== undefined ? { triggeredBy } : undefined,
    );
    this.trackBackgroundRunLifecycle(run);
    return run;
  }

  getBackgroundRun(runId: string): SessionBackgroundRun {
    const run = this.quickCommandRunner.getBackgroundRun(runId);
    if (!run) {
      throw new NotFoundError(`Session background run "${runId}" not found`);
    }
    return run;
  }

  readBackgroundRunLogs(runId: string, opts?: ReadQuickCommandLogsOptions): QuickCommandLogsResult {
    const run = this.getBackgroundRun(runId);
    return this.quickCommandRunner.readBackgroundRunLogs(run.id, opts);
  }

  close(): void {
    this.appSourceWorkspace.dispose();
    this.chatGptDot.dispose();
    void this.sandboxes.closeAll().catch(() => undefined);
    void this.mcpGateway.dispose().catch(() => undefined);
    this.managedSystems.dispose();
    this.businessDb.stopAutoBackupScheduler();
    this.uiBundles.dispose();
    this.assetHub.close();
    this.gateway.dispose();
    this.quickCommandRunner.close();
    for (const controller of this.activeScans.values()) controller.abort();
    this.activeScans.clear();
    this.emitter.removeAllListeners();
    this.stopMemoryMirror();
    this.store.close();
  }
}

function hasCliFlagValue(argv: ReadonlyArray<string>, flag: string): boolean {
  const prefix = `${flag}=`;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i] ?? "";
    if (arg === flag) {
      if ((argv[i + 1] ?? "").trim().length > 0) return true;
    } else if (arg.startsWith(prefix)) {
      if (arg.slice(prefix.length).trim().length > 0) return true;
    }
  }
  return false;
}

function expandHomeForPathCompare(rawPath: string): string {
  const trimmed = rawPath.trim();
  if (trimmed === "~") return NodeOS.homedir();
  if (trimmed.startsWith("~/") || trimmed.startsWith("~\\")) {
    return NodePath.join(NodeOS.homedir(), trimmed.slice(2));
  }
  return trimmed;
}

function isSameResolvedPath(left: string | undefined, right: string | undefined): boolean {
  const a = left?.trim();
  const b = right?.trim();
  if (!a || !b) return false;
  return (
    NodePath.resolve(expandHomeForPathCompare(a)) === NodePath.resolve(expandHomeForPathCompare(b))
  );
}

// Precedence matches apps/desktop-wails/internal/config/config.go:
// --data-dir > --base-dir/--home-dir > BOTVIS_DATA_DIR (unless stale inherited desktop home) > stateDir.
function resolveBotvisControlPlaneDataDir(serverConfig?: {
  readonly baseDir?: string | undefined;
  readonly stateDir: string;
}): string | undefined {
  if (hasCliFlagValue(process.argv, "--data-dir")) {
    return undefined;
  }
  if (hasCliFlagValue(process.argv, "--base-dir") || hasCliFlagValue(process.argv, "--home-dir")) {
    return serverConfig?.stateDir;
  }
  const envDataDir = process.env.BOTVIS_DATA_DIR?.trim();
  if (envDataDir) {
    const inheritedHome = process.env.BOTVIS_HOME?.trim() || process.env.BOTVIS_HOME_DIR?.trim();
    const isStaleInheritedDesktopEnv = Boolean(
      serverConfig?.baseDir &&
      inheritedHome &&
      isSameResolvedPath(envDataDir, inheritedHome) &&
      !isSameResolvedPath(serverConfig.baseDir, envDataDir),
    );
    if (!isStaleInheritedDesktopEnv) {
      return undefined;
    }
  }
  return serverConfig?.stateDir;
}

const IS_VITEST_RUNTIME = Boolean(process.env.VITEST);

export class BotvisControlPlaneService extends Context.Service<
  BotvisControlPlaneService,
  BotvisControlPlane
>()("@botvis/server/runtime/BotvisControlPlaneService") {}

export const BotvisControlPlaneLive = Layer.effect(
  BotvisControlPlaneService,
  Effect.acquireRelease(
    Effect.gen(function* () {
      const serverConfig = yield* Effect.serviceOption(ServerConfig);
      const httpServer = yield* Effect.serviceOption(HttpServer.HttpServer);
      const dataDir = resolveBotvisControlPlaneDataDir(
        serverConfig._tag === "Some" ? serverConfig.value : undefined,
      );
      const resolveListeningPort = (): number | undefined => {
        if (
          httpServer._tag === "Some" &&
          typeof httpServer.value.address !== "string" &&
          "port" in httpServer.value.address &&
          Number.isInteger(httpServer.value.address.port) &&
          httpServer.value.address.port > 0
        ) {
          return httpServer.value.address.port;
        }
        if (
          serverConfig._tag === "Some" &&
          Number.isInteger(serverConfig.value.port) &&
          serverConfig.value.port > 0
        ) {
          return serverConfig.value.port;
        }
        return undefined;
      };
      const initialPort = resolveListeningPort();
      const cp = new BotvisControlPlane({
        ...(dataDir ? { dataDir } : {}),
        ...(initialPort !== undefined ? { serverPort: initialPort } : {}),
      });
      yield* registerExternalBotSyncListener((externalBots) => {
        syncExternalBotsToBotvis(cp, externalBots);
      });
      yield* forkParked(
        Effect.tryPromise({
          try: () => {
            const livePort = resolveListeningPort();
            if (livePort !== undefined) {
              cp.managedSystems.setServerPort(livePort);
            }
            return cp.managedSystems.reattachSurvivingProcesses({
              startAutoStart: !IS_VITEST_RUNTIME,
            });
          },
          catch: () => undefined,
        }).pipe(Effect.ignore),
      );
      cp.businessDb.startAutoBackupScheduler();
      // Host-service-dependent fibers (schedule runner, stale reconciliation, restart
      // continuations) start in BotvisHostThreadWatcherLive so early memoization cannot
      // hide ThreadManagementService, ProjectService, or ProviderRegistry.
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
