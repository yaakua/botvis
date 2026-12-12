// @effect-diagnostics nodeBuiltinImport:off globalDate:off
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";
import { id } from "./id.ts";
import { assertValidCredentialRef, containsPlaintextSecret, redactSecrets } from "./keychain.ts";
import type { BotvisProjectionsStore } from "./projections.ts";
import type {
  AgentAccount,
  BackupBundle,
  ConversationMessage,
  ProjectInstance,
  RestoreReport,
  Run,
  RunStatus,
} from "./types.ts";

const execFileAsync = NodeUtil.promisify(NodeChildProcess.execFile);

const BACKUP_SCHEMA_VERSION = 1;
const BACKUP_FORMAT = "botvis-backup-v1" as const;
const ACTIVE_OR_HIGH_RISK_RUN_STATUSES = new Set<RunStatus>([
  "running",
  "checkpointing",
  "handoff",
]);

export interface ExportBackupOptions {
  outputPath?: string | undefined;
  sqliteCopyPath?: string | undefined;
}

export interface RestoreBackupOptions {
  validatePaths?: boolean | undefined;
}

function sanitizeAccountForExport(account: AgentAccount): AgentAccount {
  assertValidCredentialRef(account.credentialRef);
  if (containsPlaintextSecret(account.displayName)) {
    throw new Error(
      `Refusing to export account ${account.id}: displayName contains a plaintext secret`,
    );
  }
  return {
    id: account.id,
    provider: account.provider,
    displayName: account.displayName,
    credentialRef: account.credentialRef,
    hostId: account.hostId,
    enabled: account.enabled,
    health: account.health,
    maxConcurrentRuns: account.maxConcurrentRuns,
    models: account.models ? [...account.models] : undefined,
    priority: account.priority,
    lastHealthCheckAt: account.lastHealthCheckAt ?? null,
    createdAt: account.createdAt,
    updatedAt: account.updatedAt,
  };
}

async function pathExistsDir(dirPath: string): Promise<boolean> {
  try {
    const stat = await NodeFS.promises.stat(dirPath);
    return stat.isDirectory();
  } catch {
    return false;
  }
}

async function inspectGitRemoteSafe(dirPath: string): Promise<string | null> {
  try {
    const result = await execFileAsync(
      "git",
      ["-C", dirPath, "config", "--get", "remote.origin.url"],
      {
        timeout: 1500,
        maxBuffer: 16 * 1024,
        env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0" },
      },
    );
    return result.stdout.trim() || null;
  } catch {
    return null;
  }
}

/**
 * Exports a SQLite backup copy (optional) and a JSON BackupBundle containing
 * credentialRef values ONLY with zero plaintext secrets.
 */
export async function exportBackup(
  store: BotvisProjectionsStore,
  options: ExportBackupOptions = {},
): Promise<BackupBundle> {
  let sqliteBackupPath: string | null = null;
  if (options.sqliteCopyPath) {
    await store.database.backupTo(options.sqliteCopyPath);
    sqliteBackupPath = options.sqliteCopyPath;
  }

  const conversations = store.inbox.listConversations();
  const conversationMessages: ConversationMessage[] = [];
  for (const conv of conversations) {
    conversationMessages.push(...store.inbox.listConversationMessages(conv.id, 10_000));
  }

  const safeHandoffs = store.execution.listHandoffs().map((h) => {
    const redacted = redactSecrets(h.context);
    return {
      ...h,
      context: {
        ...redacted.redacted,
        excludedSecrets: Array.from(
          new Set([...(redacted.redacted.excludedSecrets ?? []), ...redacted.excludedSecrets]),
        ).sort(),
      },
    };
  });

  const safeAccounts = store.execution.listAccounts().map(sanitizeAccountForExport);

  const bundle: BackupBundle = {
    schemaVersion: BACKUP_SCHEMA_VERSION,
    exportedAt: new Date().toISOString(),
    format: BACKUP_FORMAT,
    sqliteBackupPath,
    rootGroups: store.listRootGroups(),
    candidates: store.listCandidates(),
    projects: store.listProjects(),
    projectHealth: store.listProjectHealth(undefined, 10_000),
    bots: store.listBots(),
    conversations,
    conversationMessages,
    tasks: store.inbox.listTasks({ includeArchived: true, limit: 100_000 }),
    taskProjectLinks: store.inbox.listTaskProjectLinks(),
    readReceipts: store.inbox.listReadReceipts(),
    runs: store.execution.listRuns(),
    handoffs: safeHandoffs,
    schedules: store.schedules.listSchedules(),
    scheduleOccurrences: store.schedules.listScheduleOccurrences(undefined, 10_000),
    approvals: store.governance.listApprovals(),
    auditRecords: store.governance.listAuditRecords({ limit: 50_000 }),
    botMemories: store.governance.listBotMemories({ includeAll: true }),
    events: store.events.list(),
    accounts: safeAccounts,
    quotaSnapshots: store.execution.listQuotaSnapshots(),
    artifacts: store.listArtifactRecords(),
    excludedSecrets: [
      "keychain credentials",
      "provider tokens",
      "api keys",
      "private keys",
      "deploy secrets",
    ],
  };

  if (options.outputPath) {
    await NodeFS.promises.mkdir(NodePath.dirname(options.outputPath), { recursive: true });
    const tempPath = `${options.outputPath}.${id("tmp")}`;
    await NodeFS.promises.writeFile(tempPath, JSON.stringify(bundle, null, 2), "utf8");
    await NodeFS.promises.rename(tempPath, options.outputPath);
  }

  return bundle;
}

/**
 * Restores a BackupBundle, marking missing project paths as `missing` without deleting them
 * and suspending active/high-risk runs to `paused` and tasks to `needs_user` (never auto-resuming).
 */
export async function restoreBackup(
  store: BotvisProjectionsStore,
  bundleOrPath: BackupBundle | string,
  options: RestoreBackupOptions = {},
): Promise<RestoreReport> {
  const validatePaths = options.validatePaths ?? true;
  const bundle: BackupBundle =
    typeof bundleOrPath === "string"
      ? (JSON.parse(await NodeFS.promises.readFile(bundleOrPath, "utf8")) as BackupBundle)
      : bundleOrPath;

  if (
    !bundle ||
    bundle.format !== BACKUP_FORMAT ||
    bundle.schemaVersion !== BACKUP_SCHEMA_VERSION
  ) {
    throw new Error(
      `Unsupported backup bundle format=${String(bundle?.format)} schemaVersion=${String(bundle?.schemaVersion)}`,
    );
  }

  const warnings: string[] = [];
  const missingProjects: string[] = [];
  const validProjects: string[] = [];
  const suspendedHighRiskRuns: string[] = [];

  for (const group of bundle.rootGroups ?? []) {
    let status = group.status;
    if (validatePaths && !(await pathExistsDir(group.path))) {
      status = "error";
      warnings.push(`Root group path not found during restore: ${group.path}`);
    }
    store.saveRootGroup({ ...group, status });
  }

  if (bundle.candidates && bundle.candidates.length > 0) {
    store.saveCandidates(bundle.candidates);
  }

  for (const project of bundle.projects ?? []) {
    let restored: ProjectInstance = { ...project };
    if (validatePaths && project.status !== "ignored") {
      if (!(await pathExistsDir(project.realPath))) {
        restored = { ...project, status: "missing", updatedAt: new Date().toISOString() };
        missingProjects.push(project.id);
      } else {
        validProjects.push(project.id);
        if (project.remoteUrl) {
          const actualRemote = await inspectGitRemoteSafe(project.realPath);
          if (actualRemote && actualRemote !== project.remoteUrl) {
            warnings.push(
              `Project ${project.name} (${project.id}) git remote changed: expected ${project.remoteUrl}, found ${actualRemote}`,
            );
          }
        }
      }
    } else if (project.status === "missing") {
      missingProjects.push(project.id);
    } else {
      validProjects.push(project.id);
    }
    store.saveProject(restored);
  }

  for (const bot of bundle.bots ?? []) store.saveBot(bot);
  for (const account of bundle.accounts ?? []) store.saveAccount(sanitizeAccountForExport(account));
  for (const snap of bundle.quotaSnapshots ?? []) store.recordQuotaSnapshot(snap);

  for (const conv of bundle.conversations ?? []) {
    store.inbox.createConversation({
      id: conv.id,
      botId: conv.botId,
      title: conv.title,
      scope: conv.scope,
      projectId: conv.projectId,
    });
  }
  for (const msg of bundle.conversationMessages ?? []) {
    const existing = store.sqliteHandle
      .prepare("SELECT id FROM conversation_messages WHERE id = ?")
      .get(msg.id) as { id?: string } | undefined;
    if (!existing?.id) {
      store.inbox.addConversationMessage({
        id: msg.id,
        conversationId: msg.conversationId,
        senderType: msg.senderType,
        senderId: msg.senderId,
        targetBotId: msg.targetBotId,
        sourceConversationId: msg.sourceConversationId,
        linkedSubconversationId: msg.linkedSubconversationId,
        taskId: msg.taskId,
        runId: msg.runId,
        handoffId: msg.handoffId,
        approvalId: msg.approvalId,
        kind: msg.kind,
        contentRef: msg.contentRef,
        content: msg.content,
        metadata: msg.metadata,
      });
    }
  }

  for (const schedule of bundle.schedules ?? []) store.schedules.upsertScheduleRow(schedule);
  for (const occ of bundle.scheduleOccurrences ?? []) store.schedules.upsertOccurrenceRow(occ);

  const taskIdsWithSuspendedRuns = new Set<string>();
  const pendingApprovalTaskIds = new Set(
    (bundle.approvals ?? []).filter((a) => a.status === "pending").map((a) => a.taskId),
  );

  for (const run of bundle.runs ?? []) {
    const shouldSuspend =
      ACTIVE_OR_HIGH_RISK_RUN_STATUSES.has(run.status) ||
      (run.status === "queued" && pendingApprovalTaskIds.has(run.taskId));
    if (shouldSuspend) {
      suspendedHighRiskRuns.push(run.id);
      taskIdsWithSuspendedRuns.add(run.taskId);
      const suspended: Run = {
        ...run,
        status: "paused",
        error: "Suspended during backup restore; awaiting explicit user confirmation to resume",
        updatedAt: new Date().toISOString(),
      };
      store.execution.saveRun(suspended);
    } else {
      store.execution.saveRun(run);
    }
  }

  for (const task of bundle.tasks ?? []) {
    const needsSuspend = task.status === "in_progress" || taskIdsWithSuspendedRuns.has(task.id);
    const restoredStatus =
      needsSuspend &&
      task.status !== "approval" &&
      task.status !== "done" &&
      task.status !== "cancelled"
        ? "needs_user"
        : task.status;
    store.inbox.upsertTaskRow({
      ...task,
      status: restoredStatus,
      needsAction: needsSuspend ? true : task.needsAction,
    });
  }

  for (const link of bundle.taskProjectLinks ?? []) store.inbox.upsertTaskProjectLinkRow(link);
  for (const receipt of bundle.readReceipts ?? []) store.inbox.upsertReadReceiptRow(receipt);
  for (const handoff of bundle.handoffs ?? []) {
    store.execution.saveHandoff({ ...handoff, context: redactSecrets(handoff.context).redacted });
  }
  for (const approval of bundle.approvals ?? []) store.governance.upsertApprovalRow(approval);
  for (const audit of bundle.auditRecords ?? []) store.governance.insertAuditImmutable(audit);
  for (const mem of bundle.botMemories ?? []) {
    try {
      store.governance.saveBotMemory({
        id: mem.id,
        botId: mem.botId,
        sourceBotId: mem.sourceBotId,
        ownerId: mem.ownerId,
        scope: mem.scope,
        projectId: mem.projectId,
        taskId: mem.taskId,
        conversationId: mem.conversationId,
        category: mem.category,
        recallMode: mem.recallMode,
        summary: mem.summary,
        sourceRef: mem.sourceRef,
        contentRef: mem.contentRef,
        content: mem.content,
        createdBy: mem.createdBy,
        userLocked: mem.userLocked,
        status: mem.status,
        supersedesMemoryId: mem.supersedesMemoryId,
        linkedEntityIds: mem.linkedEntityIds,
      });
    } catch (error) {
      warnings.push(`Skipped memory ${mem.id} during restore: ${(error as Error).message}`);
    }
  }
  for (const artifact of bundle.artifacts ?? []) {
    store.sqliteHandle
      .prepare(
        `INSERT OR IGNORE INTO artifacts (id, kind, mime_type, relative_path, byte_size, sha256, metadata, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        artifact.id,
        artifact.kind,
        artifact.mimeType,
        artifact.relativePath,
        artifact.byteSize,
        artifact.sha256,
        JSON.stringify(artifact.metadata ?? {}),
        artifact.createdAt,
      );
  }

  let restoredEvents = 0;
  for (const ev of bundle.events ?? []) {
    const res = store.sqliteHandle
      .prepare(
        `INSERT OR IGNORE INTO events (id, aggregate_type, aggregate_id, sequence, type, payload, occurred_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        ev.id,
        ev.aggregateType,
        ev.aggregateId,
        ev.sequence,
        ev.type,
        JSON.stringify(ev.payload ?? {}),
        ev.occurredAt,
      );
    if (Number(res.changes) > 0) restoredEvents += 1;
  }

  return {
    restoredAt: new Date().toISOString(),
    restoredRootGroups: bundle.rootGroups?.length ?? 0,
    restoredProjects: bundle.projects?.length ?? 0,
    missingProjects,
    validProjects,
    restoredBots: bundle.bots?.length ?? 0,
    restoredTasks: bundle.tasks?.length ?? 0,
    restoredSchedules: bundle.schedules?.length ?? 0,
    restoredEvents,
    suspendedHighRiskRuns,
    warnings,
  };
}
