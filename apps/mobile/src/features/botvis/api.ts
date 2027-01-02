import type { ReadLaterSyncInput, ReadLaterSyncResult } from "@t3tools/contracts";
import { normalizeStoreAppRef } from "@t3tools/client-runtime/bot-store";
import { pendingProactiveChatItems } from "@t3tools/shared/botvisProactive";
import type {
  RepairMessageResult,
  RepairMessageInput,
} from "@t3tools/client-runtime/configuration-repair";
import { normalizeBotFormCard } from "@t3tools/client-runtime/bot-form-card";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import {
  executeConnectedEnvironmentJsonRequest,
  type ExecuteConnectedEnvironmentJsonRequestInput,
} from "@t3tools/client-runtime/state/environmentHttpAuth";
import {
  createEnvironmentCommand,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts";
import { msg } from "gt-react-native";

import { connectionAtomRuntime } from "../../connection/runtime";
import { m } from "../../i18n/messages";
import { appAtomRegistry } from "../../state/atom-registry";
import {
  createDemoBot,
  createDemoConversation,
  deleteDemoBot,
  getDemoBots,
  getDemoBotSidebarPreferences,
  getDemoConversations,
  getDemoProjects,
  getDemoScheduleOccurrences,
  getDemoSchedules,
  isBotvisDemoEnvironmentId,
  triggerDemoSchedule,
  updateDemoBot,
  updateDemoBotSidebarPreferences,
  updateDemoSchedule,
} from "./demoWorkspace";
import {
  normalizeChoiceCard,
  normalizeProjectActionProposal,
  normalizeQuickCommandProposal,
} from "./threadContext.logic";
import { normalizeBotSidebarAppearance } from "./sidebarAppearance.logic";
import type {
  MobileBotAssetKind,
  MobileBotAssetRecord,
  MobileBotAssetStatus,
  MobileAssetHubPackage,
  MobileAssetHubProject,
  MobileDataRow,
  MobileDataSpace,
  MobileLocalAssetHubStatus,
} from "./dataHub.types";
import type {
  MobileCreateCustomMcpConnectorInput,
  MobileMcpConnectorItem,
  MobileMcpConnectorSourceRef,
  MobileMcpConnectorsInventoryResponse,
} from "./connectors.types";
import type {
  MobileBotPackInstallInput,
  MobileBotPackInstallResult,
  MobileBotPackLockRecord,
  MobileBotPackPreflightReport,
  MobileBotPackSmokeTestResult,
  MobileBotPackUninstallPlan,
  MobileBotPackUninstallResult,
  MobileBotPackUpdateApplyResult,
  MobileBotPackUpdatePlan,
  MobileCloudBotStoreListing,
  MobileCloudBotStoreListResult,
  MobileCloudBotStorePullResult,
  MobileCloudBotStoreVersion,
} from "./botStore.types";
import type {
  MobileAppAnalyticsRange,
  MobileAppDiagnosticIncidentSummary,
  MobileAppDiagnosticPreviewSnapshot,
  MobileAppDiagnosticReceiptRecord,
  MobileAppTelemetryPrivacyState,
  MobileDeveloperAccountState,
  MobileDeveloperAppAnalyticsResponse,
  MobileDeveloperErrorReportSample,
  MobileDeveloperIssueDetailResponse,
  MobileDeveloperIssuePatchInput,
  MobileDeveloperIssuesListResponse,
  MobileDeveloperIssueSummary,
  MobileDeveloperOverviewResponse,
  MobileDeveloperWorkspaceStatus,
  MobileSandboxEnvironmentInstance,
} from "./developerCenter.types";
import type {
  BotApprovalRequest,
  BotAutoMemoryEntry,
  BotBatchTaskAction,
  BotConversationMessage,
  BotInboxProposalDecision,
  BotInboxTask,
  BotMemoryPolicy,
  BotMemoryProposal,
  BotProfile,
  BotProjectsResponse,
  BotProjectScope,
  BotQuickCommandProposal,
  BotQuickCommandProposalItem,
  BotResolveInboxProposalResponse,
  BotRosterItem,
  BotSidebarAppearancePatch,
  BotSidebarLayout,
  BotSidebarPreferences,
  BotStarterPrompt,
  BotTaskDetail,
  BotTaskLinkedProject,
  BotTaskRun,
  BotTaskTimelineEntry,
  BotThreadContextResponse,
  BotThreadTurnEnrichment,
  Conversation,
  EnsureConversationThreadResponse,
  ProjectInstance,
  ResolveThreadProjectActionInput,
  ResolveThreadProjectActionResponse,
  Schedule,
  ScheduleOccurrence,
  SubmitThreadFormInput,
  SubmitThreadFormResponse,
  TaskStatus,
} from "./types";

const BOTVIS_HTTP_BASE_PATH = "/api/extensions/botvis.core";
let demoProactiveAssistantEnabled = true;

const DEFAULT_MEMORY_POLICY: BotMemoryPolicy = {
  autoRecordRoutineFacts: true,
  confirmOnConflictUpdate: false,
  confirmOnForget: true,
  confirmOnCrossProjectPromote: true,
  inheritGlobalMemory: true,
  shareProjectMemory: true,
};

const executeJsonCommand = createEnvironmentCommand(connectionAtomRuntime, {
  label: "botvisJsonRequest",
  execute: (input: ExecuteConnectedEnvironmentJsonRequestInput) =>
    executeConnectedEnvironmentJsonRequest(input),
});

async function requestEnvironmentJson<T = unknown>(
  environmentId: EnvironmentId,
  input: ExecuteConnectedEnvironmentJsonRequestInput,
): Promise<T> {
  const result = await runAtomCommand(
    appAtomRegistry,
    executeJsonCommand,
    { environmentId, input },
    { reportFailure: false },
  );
  if (result._tag !== "Success") {
    const failure = squashAtomCommandFailure(result);
    if (failure instanceof Error) {
      throw failure;
    }
    throw new Error(errorDisplayMessage(failure, m) ?? m(msg("Request failed")));
  }
  return result.value as T;
}

function asRecord(raw: unknown): Record<string, unknown> {
  return raw && typeof raw === "object" && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : {};
}

function unwrapArray<T>(raw: unknown, ...keys: string[]): T[] {
  if (Array.isArray(raw)) {
    return raw as T[];
  }
  const rec = asRecord(raw);
  for (const key of keys) {
    const candidate = rec[key];
    if (Array.isArray(candidate)) {
      return candidate as T[];
    }
  }
  return [];
}

function withQuery(
  path: string,
  params: Readonly<Record<string, string | number | undefined>>,
): string {
  const entries = Object.entries(params).filter(
    (entry): entry is [string, string | number] =>
      entry[1] !== undefined && String(entry[1]).trim().length > 0,
  );
  if (entries.length === 0) {
    return path;
  }
  const query = entries
    .map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(String(value))}`)
    .join("&");
  return `${path}?${query}`;
}

function normalizeProjectScope(raw: unknown): BotProjectScope {
  const obj = asRecord(raw);
  const mode =
    obj.mode === "all" || obj.mode === "filter" || obj.mode === "explicit" ? obj.mode : "all";
  return {
    mode,
    rootGroupIds: Array.isArray(obj.rootGroupIds) ? obj.rootGroupIds.map(String) : undefined,
    tags: Array.isArray(obj.tags) ? obj.tags.map(String) : undefined,
    projectIds: Array.isArray(obj.projectIds) ? obj.projectIds.map(String) : undefined,
    excludeProjectIds: Array.isArray(obj.excludeProjectIds)
      ? obj.excludeProjectIds.map(String)
      : undefined,
  };
}

function normalizeMemoryPolicy(raw: unknown): BotMemoryPolicy {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ...DEFAULT_MEMORY_POLICY };
  }
  const obj = raw as Record<string, unknown>;
  return {
    autoRecordRoutineFacts:
      obj.autoRecordRoutineFacts === undefined ? true : Boolean(obj.autoRecordRoutineFacts),
    confirmOnConflictUpdate:
      obj.confirmOnConflictUpdate === undefined ? false : Boolean(obj.confirmOnConflictUpdate),
    confirmOnForget: obj.confirmOnForget === undefined ? true : Boolean(obj.confirmOnForget),
    confirmOnCrossProjectPromote:
      obj.confirmOnCrossProjectPromote === undefined
        ? true
        : Boolean(obj.confirmOnCrossProjectPromote),
    inheritGlobalMemory:
      obj.inheritGlobalMemory === undefined ? true : Boolean(obj.inheritGlobalMemory),
    shareProjectMemory:
      obj.shareProjectMemory === undefined ? true : Boolean(obj.shareProjectMemory),
  };
}

function normalizeBotStarterPrompts(raw: unknown): BotStarterPrompt[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  const prompts: BotStarterPrompt[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const rec = item as Record<string, unknown>;
    const label = typeof rec.label === "string" ? rec.label.trim() : "";
    const prompt = typeof rec.prompt === "string" ? rec.prompt.trim() : "";
    if (!label || !prompt) continue;
    prompts.push({ label, prompt });
    if (prompts.length >= 4) break;
  }
  return prompts;
}

function normalizeBotRosterItem(raw: Record<string, unknown>, idx = 0): BotRosterItem {
  const roleCandidate = typeof raw.role === "string" ? raw.role : undefined;
  const role: BotProfile["role"] =
    roleCandidate === "supervisor" ||
    roleCandidate === "domain" ||
    roleCandidate === "worker" ||
    roleCandidate === "reviewer" ||
    roleCandidate === "observer"
      ? roleCandidate
      : undefined;

  const defaultInstanceId =
    typeof raw.defaultInstanceId === "string" && raw.defaultInstanceId.trim()
      ? raw.defaultInstanceId.trim()
      : null;
  const defaultProvider =
    typeof raw.defaultProvider === "string"
      ? raw.defaultProvider
      : typeof raw.provider === "string"
        ? raw.provider
        : undefined;
  const defaultModel =
    typeof raw.defaultModel === "string"
      ? raw.defaultModel
      : typeof raw.model === "string"
        ? raw.model
        : undefined;
  const defaultModelOptions = Array.isArray(raw.defaultModelOptions)
    ? raw.defaultModelOptions
        .filter(
          (item): item is { readonly id: string; readonly value: string | boolean } =>
            Boolean(item && typeof item === "object") &&
            typeof (item as Record<string, unknown>).id === "string" &&
            (typeof (item as Record<string, unknown>).value === "string" ||
              typeof (item as Record<string, unknown>).value === "boolean"),
        )
        .map((item) => ({ id: item.id, value: item.value }))
    : undefined;

  return {
    id: String(raw.id ?? `bot-${idx}`),
    name: String(raw.name ?? raw.id ?? "Bot"),
    role,
    enabled: raw.enabled === undefined ? true : Boolean(raw.enabled),
    avatar: typeof raw.avatar === "string" ? raw.avatar : null,
    description: typeof raw.description === "string" ? raw.description : undefined,
    instructions: typeof raw.instructions === "string" ? raw.instructions : undefined,
    storeApp: normalizeStoreAppRef(raw.storeApp),
    packInstanceId:
      typeof raw.packInstanceId === "string" && raw.packInstanceId.trim()
        ? raw.packInstanceId.trim()
        : null,
    protectionMode: raw.protectionMode === "store_protected" ? "store_protected" : "local_share",
    publisherType:
      raw.publisherType === "official" || raw.publisherType === "developer"
        ? raw.publisherType
        : null,
    chatIntro:
      typeof raw.chatIntro === "string" && raw.chatIntro.trim() ? raw.chatIntro.trim() : null,
    starterPrompts: normalizeBotStarterPrompts(raw.starterPrompts),
    uiSurface:
      raw.uiSurface && typeof raw.uiSurface === "object" && !Array.isArray(raw.uiSurface)
        ? (raw.uiSurface as BotProfile["uiSurface"])
        : null,
    customRoleLabel: typeof raw.customRoleLabel === "string" ? raw.customRoleLabel : null,
    projectScope: normalizeProjectScope(raw.projectScope),
    skillIds: Array.isArray(raw.skillIds) ? raw.skillIds.map(String) : [],
    memoryPolicy: normalizeMemoryPolicy(raw.memoryPolicy),
    defaultInstanceId,
    defaultProvider,
    defaultModel,
    defaultModelOptions,
    provider: defaultProvider,
    model: defaultModel,
    toolWhitelist: Array.isArray(raw.toolWhitelist) ? raw.toolWhitelist.map(String) : undefined,
    tags: Array.isArray(raw.tags) ? raw.tags.map(String) : undefined,
    capabilities: Array.isArray(raw.capabilities) ? raw.capabilities.map(String) : undefined,
    permissionMode:
      typeof raw.permissionMode === "string"
        ? (raw.permissionMode as BotProfile["permissionMode"])
        : undefined,
    createdAt: typeof raw.createdAt === "string" ? raw.createdAt : undefined,
    updatedAt: typeof raw.updatedAt === "string" ? raw.updatedAt : undefined,
    unread: Number(raw.unread ?? raw.unreadCount ?? 0),
    needsAction: Number(raw.needsAction ?? raw.needsActionCount ?? 0),
    approvals: Number(raw.approvals ?? raw.approvalCount ?? 0),
    running: Number(raw.running ?? raw.runningCount ?? 0),
    waiting: Number(raw.waiting ?? raw.waitingCount ?? 0),
    lastRunStatus: typeof raw.lastRunStatus === "string" ? raw.lastRunStatus : null,
    lastMessagePreview: typeof raw.lastMessagePreview === "string" ? raw.lastMessagePreview : null,
    lastMessageAt: typeof raw.lastMessageAt === "string" ? raw.lastMessageAt : null,
    lastCompletedAt: typeof raw.lastCompletedAt === "string" ? raw.lastCompletedAt : null,
    lastReadAt: typeof raw.lastReadAt === "string" ? raw.lastReadAt : null,
    hasUnreadCompletion:
      typeof raw.hasUnreadCompletion === "boolean" ? raw.hasUnreadCompletion : false,
    pendingConfirmations: Number(raw.pendingConfirmations ?? 0),
    pendingConfirmationConversationIds: Array.isArray(raw.pendingConfirmationConversationIds)
      ? raw.pendingConfirmationConversationIds.map(String)
      : undefined,
  };
}

function normalizeInboxTask(item: Record<string, unknown>, fallbackId = ""): BotInboxTask {
  const status = (typeof item.status === "string" ? item.status : "queued") as TaskStatus;
  const needsAction =
    typeof item.needsAction === "boolean"
      ? item.needsAction
      : status === "needs_user" ||
        status === "approval" ||
        status === "blocked" ||
        status === "failed";
  const metadata =
    item.metadata && typeof item.metadata === "object" && !Array.isArray(item.metadata)
      ? (item.metadata as Readonly<Record<string, unknown>>)
      : undefined;
  return {
    id: String(item.id ?? fallbackId),
    title: String(item.title ?? ""),
    description: typeof item.description === "string" ? item.description : null,
    status,
    needsAction,
    isRead: typeof item.isRead === "boolean" ? item.isRead : undefined,
    assignedBotId: typeof item.assignedBotId === "string" ? item.assignedBotId : null,
    primaryProjectId: typeof item.primaryProjectId === "string" ? item.primaryProjectId : null,
    scope:
      item.scope === "bot" || item.scope === "project" || item.scope === "cross_project"
        ? item.scope
        : undefined,
    priority: typeof item.priority === "string" ? item.priority : undefined,
    updatedAt: typeof item.updatedAt === "string" ? item.updatedAt : new Date().toISOString(),
    createdAt: typeof item.createdAt === "string" ? item.createdAt : undefined,
    archivedAt: typeof item.archivedAt === "string" ? item.archivedAt : null,
    metadata,
    parentTaskId: typeof item.parentTaskId === "string" ? item.parentTaskId : null,
    sourceConversationId:
      typeof item.sourceConversationId === "string" ? item.sourceConversationId : null,
    linkedProjectIds: Array.isArray(item.linkedProjectIds) ? item.linkedProjectIds.map(String) : [],
    scheduleId: typeof item.scheduleId === "string" ? item.scheduleId : null,
    childCount: typeof item.childCount === "number" ? item.childCount : 0,
    activeRunCount: typeof item.activeRunCount === "number" ? item.activeRunCount : 0,
    pendingApprovalCount:
      typeof item.pendingApprovalCount === "number" ? item.pendingApprovalCount : 0,
    readAt: typeof item.readAt === "string" ? item.readAt : null,
  };
}

function normalizeApprovalRequest(item: Record<string, unknown>): BotApprovalRequest {
  const requestPayload =
    item.requestPayload &&
    typeof item.requestPayload === "object" &&
    !Array.isArray(item.requestPayload)
      ? (item.requestPayload as Readonly<Record<string, unknown>>)
      : undefined;
  return {
    id: String(item.id ?? ""),
    taskId: String(item.taskId ?? ""),
    botId: typeof item.botId === "string" ? item.botId : null,
    action: String(item.action ?? ""),
    summary: String(item.summary ?? ""),
    status: item.status === "approved" || item.status === "rejected" ? item.status : "pending",
    riskLevel: typeof item.riskLevel === "string" ? item.riskLevel : undefined,
    actor: typeof item.actor === "string" ? item.actor : undefined,
    provider: typeof item.provider === "string" ? item.provider : null,
    model: typeof item.model === "string" ? item.model : null,
    decisionNote: typeof item.decisionNote === "string" ? item.decisionNote : null,
    decidedAt: typeof item.decidedAt === "string" ? item.decidedAt : null,
    requestPayload,
    createdAt: typeof item.createdAt === "string" ? item.createdAt : new Date().toISOString(),
  };
}

export interface CreateBotInput {
  readonly name: string;
  readonly avatar?: string | undefined;
  readonly customRoleLabel?: string | undefined;
  readonly description?: string | undefined;
  readonly instructions?: string | undefined;
  readonly projectScope?: BotProjectScope | undefined;
  readonly defaultInstanceId?: string | undefined;
  readonly defaultProvider?: string | undefined;
  readonly defaultModel?: string | undefined;
  readonly defaultModelOptions?:
    | ReadonlyArray<{ readonly id: string; readonly value: string | boolean }>
    | undefined;
  readonly autoOnboard?: boolean | undefined;
  readonly locale?: "zh" | "en" | undefined;
}

export interface UpdateBotInput {
  readonly name?: string | undefined;
  readonly avatar?: string | null | undefined;
  readonly customRoleLabel?: string | null | undefined;
  readonly description?: string | undefined;
  readonly instructions?: string | undefined;
  readonly projectScope?: BotProjectScope | undefined;
  readonly defaultInstanceId?: string | null | undefined;
  readonly defaultProvider?: string | null | undefined;
  readonly defaultModel?: string | null | undefined;
  readonly defaultModelOptions?:
    | ReadonlyArray<{ readonly id: string; readonly value: string | boolean }>
    | undefined;
}

export const botvisMobileApi = {
  async listBots(environmentId: EnvironmentId): Promise<BotRosterItem[]> {
    if (isBotvisDemoEnvironmentId(environmentId)) {
      return getDemoBots();
    }
    const raw = await requestEnvironmentJson<unknown>(environmentId, {
      path: `${BOTVIS_HTTP_BASE_PATH}/bots`,
      method: "GET",
    });
    return unwrapArray<Record<string, unknown>>(raw, "bots").map((item, idx) =>
      normalizeBotRosterItem(item, idx),
    );
  },

  async syncReadLater(environmentId: EnvironmentId, input: ReadLaterSyncInput) {
    return requestEnvironmentJson<ReadLaterSyncResult>(environmentId, {
      path: `${BOTVIS_HTTP_BASE_PATH}/read-later/sync`,
      method: "POST",
      body: input,
    });
  },

  async getBotSidebarPreferences(
    environmentId: EnvironmentId,
  ): Promise<BotSidebarPreferences | null> {
    if (isBotvisDemoEnvironmentId(environmentId)) {
      return getDemoBotSidebarPreferences();
    }
    try {
      const raw = asRecord(
        await requestEnvironmentJson<unknown>(environmentId, {
          path: `${BOTVIS_HTTP_BASE_PATH}/bot-sidebar-preferences`,
          method: "GET",
        }),
      );
      const layoutRec = asRecord(raw.layout);
      return {
        pinnedBotIds: Array.isArray(raw.pinnedBotIds) ? raw.pinnedBotIds.map(String) : [],
        layout: {
          groups: Array.isArray(layoutRec.groups)
            ? layoutRec.groups
                .filter((g): g is Record<string, unknown> => Boolean(g && typeof g === "object"))
                .map((g) => ({
                  id: String(g.id ?? ""),
                  name: String(g.name ?? ""),
                  parentId: typeof g.parentId === "string" && g.parentId ? g.parentId : null,
                  collapsed: g.collapsed === true,
                }))
            : [],
          botGroupById:
            layoutRec.botGroupById &&
            typeof layoutRec.botGroupById === "object" &&
            !Array.isArray(layoutRec.botGroupById)
              ? Object.fromEntries(
                  Object.entries(layoutRec.botGroupById as Record<string, unknown>)
                    .filter(([, value]) => typeof value === "string")
                    .map(([key, value]) => [key, value as string]),
                )
              : {},
          botOrder: Array.isArray(layoutRec.botOrder) ? layoutRec.botOrder.map(String) : [],
        },
        appearance:
          raw.appearance !== null && raw.appearance !== undefined
            ? normalizeBotSidebarAppearance(raw.appearance)
            : null,
        updatedAt: typeof raw.updatedAt === "string" ? raw.updatedAt : null,
      };
    } catch {
      return null;
    }
  },

  async updateBotSidebarPreferences(
    environmentId: EnvironmentId,
    input: {
      readonly pinnedBotIds?: ReadonlyArray<string> | undefined;
      readonly layout?: BotSidebarLayout | undefined;
      readonly appearance?: BotSidebarAppearancePatch | undefined;
    },
  ): Promise<BotSidebarPreferences | null> {
    if (isBotvisDemoEnvironmentId(environmentId)) {
      return updateDemoBotSidebarPreferences(input);
    }
    try {
      const raw = asRecord(
        await requestEnvironmentJson<unknown>(environmentId, {
          path: `${BOTVIS_HTTP_BASE_PATH}/bot-sidebar-preferences`,
          method: "PUT",
          body: {
            ...(input.pinnedBotIds !== undefined ? { pinnedBotIds: input.pinnedBotIds } : {}),
            ...(input.layout !== undefined ? { layout: input.layout } : {}),
            ...(input.appearance !== undefined ? { appearance: input.appearance } : {}),
          },
        }),
      );
      const layoutRec = asRecord(raw.layout);
      return {
        pinnedBotIds: Array.isArray(raw.pinnedBotIds) ? raw.pinnedBotIds.map(String) : [],
        layout: {
          groups: Array.isArray(layoutRec.groups)
            ? layoutRec.groups
                .filter((g): g is Record<string, unknown> => Boolean(g && typeof g === "object"))
                .map((g) => ({
                  id: String(g.id ?? ""),
                  name: String(g.name ?? ""),
                  parentId: typeof g.parentId === "string" && g.parentId ? g.parentId : null,
                  collapsed: g.collapsed === true,
                }))
            : [],
          botGroupById:
            layoutRec.botGroupById &&
            typeof layoutRec.botGroupById === "object" &&
            !Array.isArray(layoutRec.botGroupById)
              ? Object.fromEntries(
                  Object.entries(layoutRec.botGroupById as Record<string, unknown>)
                    .filter(([, value]) => typeof value === "string")
                    .map(([key, value]) => [key, value as string]),
                )
              : {},
          botOrder: Array.isArray(layoutRec.botOrder) ? layoutRec.botOrder.map(String) : [],
        },
        appearance:
          raw.appearance !== null && raw.appearance !== undefined
            ? normalizeBotSidebarAppearance(raw.appearance)
            : null,
        updatedAt: typeof raw.updatedAt === "string" ? raw.updatedAt : null,
      };
    } catch {
      return null;
    }
  },

  async createBot(environmentId: EnvironmentId, input: CreateBotInput): Promise<BotRosterItem> {
    const trimmedName = input.name.trim();
    if (!trimmedName) {
      throw new Error(m(msg("Bot name is required")));
    }
    if (isBotvisDemoEnvironmentId(environmentId)) {
      return createDemoBot({
        name: trimmedName,
        avatar: input.avatar,
        customRoleLabel: input.customRoleLabel,
        description: input.description,
        instructions: input.instructions,
        projectScope: input.projectScope,
        defaultProvider: input.defaultProvider,
        defaultModel: input.defaultModel,
      });
    }
    const body: Record<string, unknown> = {
      name: trimmedName,
      enabled: true,
    };
    if (input.avatar?.trim()) {
      body.avatar = input.avatar.trim();
    }
    if (input.customRoleLabel?.trim()) {
      body.customRoleLabel = input.customRoleLabel.trim();
    }
    if (input.description?.trim()) {
      body.description = input.description.trim();
    }
    if (input.instructions?.trim()) {
      body.instructions = input.instructions.trim();
    }
    if (input.projectScope) {
      body.projectScope = input.projectScope;
    }
    if (input.defaultInstanceId?.trim()) {
      body.defaultInstanceId = input.defaultInstanceId.trim();
    }
    if (input.defaultProvider?.trim()) {
      body.defaultProvider = input.defaultProvider.trim();
      body.provider = input.defaultProvider.trim();
    }
    if (input.defaultModel?.trim()) {
      body.defaultModel = input.defaultModel.trim();
      body.model = input.defaultModel.trim();
    }
    if (input.defaultModelOptions && input.defaultModelOptions.length > 0) {
      body.defaultModelOptions = input.defaultModelOptions.map((item) => ({
        id: item.id,
        value: item.value,
      }));
    }
    if (input.autoOnboard !== undefined) {
      body.autoOnboard = input.autoOnboard;
    }
    if (input.locale) {
      body.locale = input.locale;
    }
    const raw = asRecord(
      await requestEnvironmentJson<unknown>(environmentId, {
        path: `${BOTVIS_HTTP_BASE_PATH}/bots`,
        method: "POST",
        body,
      }),
    );
    return normalizeBotRosterItem(asRecord(raw.bot ?? raw));
  },

  async updateBot(
    environmentId: EnvironmentId,
    botId: string,
    input: UpdateBotInput,
  ): Promise<BotRosterItem> {
    if (isBotvisDemoEnvironmentId(environmentId)) {
      return updateDemoBot(botId, input);
    }
    const body: Record<string, unknown> = {};
    if (input.name !== undefined) {
      const trimmed = input.name.trim();
      if (!trimmed) {
        throw new Error(m(msg("Bot name is required")));
      }
      body.name = trimmed;
    }
    if (input.avatar !== undefined) body.avatar = input.avatar;
    if (input.customRoleLabel !== undefined) body.customRoleLabel = input.customRoleLabel;
    if (input.description !== undefined) body.description = input.description;
    if (input.instructions !== undefined) body.instructions = input.instructions;
    if (input.projectScope !== undefined) body.projectScope = input.projectScope;
    if (input.defaultInstanceId !== undefined) body.defaultInstanceId = input.defaultInstanceId;
    if (input.defaultProvider !== undefined) {
      body.defaultProvider = input.defaultProvider;
      body.provider = input.defaultProvider;
    }
    if (input.defaultModel !== undefined) {
      body.defaultModel = input.defaultModel;
      body.model = input.defaultModel;
    }
    if (input.defaultModelOptions !== undefined) {
      body.defaultModelOptions = input.defaultModelOptions.map((item) => ({
        id: item.id,
        value: item.value,
      }));
    }
    const raw = asRecord(
      await requestEnvironmentJson<unknown>(environmentId, {
        path: `${BOTVIS_HTTP_BASE_PATH}/bots/${encodeURIComponent(botId)}`,
        method: "PATCH",
        body,
      }),
    );
    return normalizeBotRosterItem(asRecord(raw.bot ?? raw));
  },

  async deleteBot(environmentId: EnvironmentId, botId: string): Promise<void> {
    if (isBotvisDemoEnvironmentId(environmentId)) {
      deleteDemoBot(botId);
      return;
    }
    await requestEnvironmentJson<unknown>(environmentId, {
      path: `${BOTVIS_HTTP_BASE_PATH}/bots/${encodeURIComponent(botId)}`,
      method: "DELETE",
    });
  },

  async markBotRead(
    environmentId: EnvironmentId,
    botId: string,
    opts?: {
      readonly readAt?: string | undefined;
      readonly unread?: boolean | undefined;
      readonly conversationId?: string | undefined;
    },
  ): Promise<{
    readonly botId: string;
    readonly lastReadAt: string | null;
    readonly hasUnreadCompletion: boolean;
  }> {
    if (isBotvisDemoEnvironmentId(environmentId)) {
      return {
        botId,
        lastReadAt: opts?.unread ? null : (opts?.readAt ?? new Date().toISOString()),
        hasUnreadCompletion: Boolean(opts?.unread),
      };
    }
    const body: Record<string, unknown> = {};
    if (opts?.readAt) {
      body.readAt = opts.readAt;
    }
    if (opts?.unread) {
      body.unread = true;
    }
    if (opts?.conversationId) {
      body.conversationId = opts.conversationId;
    }
    const raw = asRecord(
      await requestEnvironmentJson<unknown>(environmentId, {
        path: `${BOTVIS_HTTP_BASE_PATH}/bots/${encodeURIComponent(botId)}/read`,
        method: "POST",
        body,
      }),
    );
    return {
      botId: typeof raw.botId === "string" ? raw.botId : botId,
      lastReadAt: typeof raw.lastReadAt === "string" ? raw.lastReadAt : null,
      hasUnreadCompletion: Boolean(raw.hasUnreadCompletion),
    };
  },

  async markTasksRead(
    environmentId: EnvironmentId,
    taskIds: ReadonlyArray<string>,
    userId = "local-user",
  ): Promise<void> {
    if (taskIds.length === 0 || isBotvisDemoEnvironmentId(environmentId)) {
      return;
    }
    await requestEnvironmentJson<unknown>(environmentId, {
      path: `${BOTVIS_HTTP_BASE_PATH}/tasks/read-receipts`,
      method: "POST",
      body: { taskIds: [...taskIds], userId },
    });
  },

  async ensureBotChatProfile(
    environmentId: EnvironmentId,
    botId: string,
    opts?: { readonly locale?: "zh" | "en" | undefined; readonly force?: boolean | undefined },
  ): Promise<{ bot: BotRosterItem; generated: boolean }> {
    const raw = asRecord(
      await requestEnvironmentJson<unknown>(environmentId, {
        path: `${BOTVIS_HTTP_BASE_PATH}/bots/${encodeURIComponent(botId)}/chat-profile`,
        method: "POST",
        body: {
          ...(opts?.locale ? { locale: opts.locale } : {}),
          ...(opts?.force ? { force: true } : {}),
        },
      }),
    );
    return {
      bot: normalizeBotRosterItem(asRecord(raw.bot ?? raw)),
      generated: Boolean(raw.generated),
    };
  },

  async listBotProjects(environmentId: EnvironmentId, botId: string): Promise<BotProjectsResponse> {
    if (isBotvisDemoEnvironmentId(environmentId)) {
      return {
        botId,
        projectScope: { mode: "all" },
        projects: getDemoProjects(),
      };
    }
    const raw = asRecord(
      await requestEnvironmentJson<unknown>(environmentId, {
        path: `${BOTVIS_HTTP_BASE_PATH}/bots/${encodeURIComponent(botId)}/projects`,
        method: "GET",
      }),
    );
    return {
      botId: String(raw.botId ?? botId),
      projectScope: normalizeProjectScope(raw.projectScope),
      projects: unwrapArray<ProjectInstance>(raw.projects ?? raw, "projects"),
    };
  },

  async listProjects(environmentId: EnvironmentId): Promise<ProjectInstance[]> {
    if (isBotvisDemoEnvironmentId(environmentId)) {
      return getDemoProjects();
    }
    const raw = await requestEnvironmentJson<unknown>(environmentId, {
      path: `${BOTVIS_HTTP_BASE_PATH}/projects/search`,
      method: "GET",
    });
    return unwrapArray<ProjectInstance>(raw, "projects");
  },

  async syncWorkspaceProjects(
    environmentId: EnvironmentId,
    projects: ReadonlyArray<{ readonly name: string; readonly path: string }>,
  ): Promise<ProjectInstance[]> {
    const raw = await requestEnvironmentJson<unknown>(environmentId, {
      path: `${BOTVIS_HTTP_BASE_PATH}/projects/sync`,
      method: "POST",
      body: { projects },
    });
    return unwrapArray<ProjectInstance>(raw, "projects");
  },

  async listConversations(
    environmentId: EnvironmentId,
    opts?: {
      readonly botId?: string | undefined;
      readonly limit?: number | undefined;
      readonly excludeSilent?: boolean | undefined;
      readonly summary?: boolean | undefined;
    },
  ): Promise<Conversation[]> {
    const res = await this.listConversationsWithMeta(environmentId, opts);
    return res.conversations;
  },

  async listConversationsWithMeta(
    environmentId: EnvironmentId,
    opts?: {
      readonly botId?: string | undefined;
      readonly limit?: number | undefined;
      readonly excludeSilent?: boolean | undefined;
      readonly summary?: boolean | undefined;
    },
  ): Promise<{
    readonly conversations: Conversation[];
    readonly silentConversationIds: ReadonlyArray<string>;
  }> {
    if (isBotvisDemoEnvironmentId(environmentId)) {
      const all = getDemoConversations();
      const silentIds = all.filter((c) => c.silent === true).map((c) => c.id);
      let filtered = opts?.botId ? all.filter((c) => c.botId === opts.botId) : all;
      if (opts?.excludeSilent) {
        filtered = filtered.filter((c) => c.silent !== true);
      }
      const conversations =
        typeof opts?.limit === "number" && opts.limit > 0
          ? filtered.slice(0, Math.floor(opts.limit))
          : filtered;
      return {
        conversations,
        silentConversationIds: opts?.excludeSilent ? silentIds : [],
      };
    }
    const raw = await requestEnvironmentJson<unknown>(environmentId, {
      path: withQuery(`${BOTVIS_HTTP_BASE_PATH}/conversations`, {
        botId: opts?.botId,
        limit:
          typeof opts?.limit === "number" && Number.isFinite(opts.limit) && opts.limit > 0
            ? Math.floor(opts.limit)
            : undefined,
        excludeSilent: opts?.excludeSilent ? "true" : undefined,
        summary: opts?.summary ? "true" : undefined,
      }),
      method: "GET",
    });
    const list = unwrapArray<Conversation>(raw, "conversations");
    const conversations =
      typeof opts?.limit === "number" && Number.isFinite(opts.limit) && opts.limit > 0
        ? list.slice(0, Math.floor(opts.limit))
        : list;
    const rawObj = raw && typeof raw === "object" && !Array.isArray(raw) ? asRecord(raw) : null;
    const silentConversationIds = Array.isArray(rawObj?.silentConversationIds)
      ? rawObj.silentConversationIds.filter((id): id is string => typeof id === "string")
      : [];
    return {
      conversations,
      silentConversationIds,
    };
  },

  async createConversation(
    environmentId: EnvironmentId,
    input: {
      readonly botId: string;
      readonly title?: string | undefined;
      readonly scope?: "bot" | "project" | "portfolio" | undefined;
    },
  ): Promise<Conversation> {
    if (isBotvisDemoEnvironmentId(environmentId)) {
      return createDemoConversation({
        botId: input.botId,
        title: input.title,
      });
    }
    const raw = asRecord(
      await requestEnvironmentJson<unknown>(environmentId, {
        path: `${BOTVIS_HTTP_BASE_PATH}/conversations`,
        method: "POST",
        body: {
          botId: input.botId,
          title: input.title?.trim() || m(msg("New conversation")),
          scope: input.scope ?? "bot",
        },
      }),
    );
    return (raw.conversation ?? raw) as unknown as Conversation;
  },

  async sendConversationMessage(
    environmentId: EnvironmentId,
    conversationId: string,
    input: RepairMessageInput,
  ): Promise<RepairMessageResult> {
    return requestEnvironmentJson<RepairMessageResult>(environmentId, {
      path: `${BOTVIS_HTTP_BASE_PATH}/conversations/${encodeURIComponent(conversationId)}/messages`,
      method: "POST",
      body: input,
    });
  },

  async ensureConversationThread(
    environmentId: EnvironmentId,
    conversationId: string,
  ): Promise<EnsureConversationThreadResponse> {
    const raw = asRecord(
      await requestEnvironmentJson<unknown>(environmentId, {
        path: `${BOTVIS_HTTP_BASE_PATH}/conversations/${encodeURIComponent(conversationId)}/ensure-thread`,
        method: "POST",
        body: {},
      }),
    );
    return {
      conversationId: String(raw.conversationId ?? conversationId),
      projectId: String(raw.projectId ?? ""),
      threadId: String(raw.threadId ?? ""),
      created: Boolean(raw.created),
    };
  },

  async listSchedules(
    environmentId: EnvironmentId,
    opts?: { readonly botId?: string | undefined },
  ): Promise<Schedule[]> {
    if (isBotvisDemoEnvironmentId(environmentId)) {
      const all = getDemoSchedules();
      return opts?.botId ? all.filter((s) => s.botId === opts.botId) : all;
    }
    const raw = await requestEnvironmentJson<unknown>(environmentId, {
      path: withQuery(`${BOTVIS_HTTP_BASE_PATH}/schedules`, {
        botId: opts?.botId,
      }),
      method: "GET",
    });
    return unwrapArray<Schedule>(raw, "schedules");
  },

  async listScheduleOccurrences(
    environmentId: EnvironmentId,
    scheduleId: string,
    limit?: number,
  ): Promise<ScheduleOccurrence[]> {
    if (isBotvisDemoEnvironmentId(environmentId)) {
      const rows = getDemoScheduleOccurrences(scheduleId);
      return typeof limit === "number" && limit > 0 ? rows.slice(0, Math.floor(limit)) : rows;
    }
    const normalizedLimit =
      typeof limit === "number" && Number.isFinite(limit) && limit > 0
        ? Math.floor(limit)
        : undefined;
    const raw = await requestEnvironmentJson<unknown>(environmentId, {
      path: withQuery(
        `${BOTVIS_HTTP_BASE_PATH}/schedules/${encodeURIComponent(scheduleId)}/occurrences`,
        { limit: normalizedLimit },
      ),
      method: "GET",
    });
    const list = unwrapArray<ScheduleOccurrence>(raw, "occurrences");
    return normalizedLimit === undefined ? list : list.slice(0, normalizedLimit);
  },

  async listAllScheduleOccurrences(
    environmentId: EnvironmentId,
    opts?: {
      readonly scheduleId?: string | undefined;
      readonly botId?: string | undefined;
      readonly since?: string | undefined;
      readonly until?: string | undefined;
      readonly includeActive?: boolean | undefined;
      readonly limit?: number | undefined;
      readonly fallbackSchedules?: ReadonlyArray<Pick<Schedule, "id">> | undefined;
    },
  ): Promise<ScheduleOccurrence[]> {
    const normalizedLimit =
      typeof opts?.limit === "number" && Number.isFinite(opts.limit) && opts.limit > 0
        ? Math.floor(opts.limit)
        : 300;
    const sinceMs = opts?.since ? Date.parse(opts.since) : Number.NaN;
    const untilMs = opts?.until ? Date.parse(opts.until) : Number.NaN;
    const hasSince = Number.isFinite(sinceMs);
    const hasUntil = Number.isFinite(untilMs);
    const matchesWindow = (occ: ScheduleOccurrence): boolean => {
      if (opts?.includeActive && (occ.status === "running" || occ.status === "pending")) {
        return true;
      }
      if (!hasSince && !hasUntil) return true;
      const ms = Date.parse(occ.scheduledAt);
      if (!Number.isFinite(ms)) return false;
      if (hasSince && ms < sinceMs) return false;
      if (hasUntil && ms >= untilMs) return false;
      return true;
    };

    if (isBotvisDemoEnvironmentId(environmentId)) {
      const demoSchedules = getDemoSchedules();
      const merged = demoSchedules.flatMap((sched) => getDemoScheduleOccurrences(sched.id));
      const scoped = merged.filter((occ) => {
        if (opts?.scheduleId && occ.scheduleId !== opts.scheduleId) return false;
        if (opts?.botId && occ.botId !== opts.botId) return false;
        return matchesWindow(occ);
      });
      return scoped
        .sort((a, b) => b.scheduledAt.localeCompare(a.scheduledAt))
        .slice(0, normalizedLimit);
    }
    try {
      const raw = await requestEnvironmentJson<unknown>(environmentId, {
        path: withQuery(`${BOTVIS_HTTP_BASE_PATH}/schedules/occurrences`, {
          scheduleId: opts?.scheduleId,
          botId: opts?.botId,
          since: hasSince ? new Date(sinceMs).toISOString() : undefined,
          until: hasUntil ? new Date(untilMs).toISOString() : undefined,
          includeActive: opts?.includeActive ? "1" : undefined,
          limit: normalizedLimit,
        }),
        method: "GET",
      });
      return unwrapArray<ScheduleOccurrence>(raw, "occurrences").slice(0, normalizedLimit);
    } catch {
      const schedules: ReadonlyArray<Pick<Schedule, "id">> =
        opts?.fallbackSchedules ?? (await botvisMobileApi.listSchedules(environmentId));
      const filteredSchedules = opts?.scheduleId
        ? schedules.filter((item) => item.id === opts.scheduleId)
        : schedules;
      const settled = await Promise.allSettled(
        filteredSchedules.map((item) =>
          botvisMobileApi.listScheduleOccurrences(environmentId, item.id, 50),
        ),
      );
      const merged = settled.flatMap((entry) => (entry.status === "fulfilled" ? entry.value : []));
      const scoped = merged.filter((occ) => {
        if (opts?.botId && occ.botId !== opts.botId) return false;
        return matchesWindow(occ);
      });
      return scoped
        .sort((a, b) => b.scheduledAt.localeCompare(a.scheduledAt))
        .slice(0, normalizedLimit);
    }
  },

  async ensureScheduleOccurrenceSession(
    environmentId: EnvironmentId,
    occurrenceId: string,
  ): Promise<{
    readonly conversation: Conversation;
    readonly botId: string;
    readonly threadId: string;
    readonly created: boolean;
  }> {
    const raw = asRecord(
      await requestEnvironmentJson<unknown>(environmentId, {
        path: `${BOTVIS_HTTP_BASE_PATH}/schedules/occurrences/${encodeURIComponent(occurrenceId)}/session`,
        method: "POST",
        body: {},
      }),
    );
    const conversation = raw.conversation as Conversation;
    return {
      conversation,
      botId: String(raw.botId ?? conversation?.botId ?? "bot-default"),
      threadId: String(raw.threadId ?? (conversation ? `botvis:conv:${conversation.id}` : "")),
      created: Boolean(raw.created),
    };
  },

  async triggerSchedule(
    environmentId: EnvironmentId,
    scheduleId: string,
  ): Promise<{ ok: boolean; occurrence?: ScheduleOccurrence | null }> {
    if (isBotvisDemoEnvironmentId(environmentId)) {
      return { ok: true, occurrence: triggerDemoSchedule(scheduleId) };
    }
    const raw = asRecord(
      await requestEnvironmentJson<unknown>(environmentId, {
        path: `${BOTVIS_HTTP_BASE_PATH}/schedules/${encodeURIComponent(scheduleId)}/trigger`,
        method: "POST",
        body: {},
      }),
    );
    const ok = typeof raw.ok === "boolean" ? raw.ok : raw.skipped !== true;
    const occurrence =
      raw.occurrence && typeof raw.occurrence === "object" && !Array.isArray(raw.occurrence)
        ? (raw.occurrence as ScheduleOccurrence)
        : null;
    return { ok, occurrence };
  },

  async patchSchedule(
    environmentId: EnvironmentId,
    scheduleId: string,
    patch: { readonly enabled?: boolean | undefined },
  ): Promise<Schedule> {
    if (isBotvisDemoEnvironmentId(environmentId)) {
      return updateDemoSchedule(scheduleId, patch);
    }
    const raw = asRecord(
      await requestEnvironmentJson<unknown>(environmentId, {
        path: `${BOTVIS_HTTP_BASE_PATH}/schedules/${encodeURIComponent(scheduleId)}`,
        method: "PATCH",
        body: patch,
      }),
    );
    return (raw.schedule ?? raw) as unknown as Schedule;
  },

  async dispatchThreadMention(
    environmentId: EnvironmentId,
    threadId: string,
    input: {
      readonly targetType: "bot" | "project";
      readonly botId?: string | undefined;
      readonly projectId?: string | undefined;
      readonly prompt: string;
    },
  ): Promise<{
    readonly kind: "bot" | "project";
    readonly awaitingConfirmation?: boolean | undefined;
    readonly taskId?: string | undefined;
  }> {
    const raw = asRecord(
      await requestEnvironmentJson<unknown>(environmentId, {
        path: `${BOTVIS_HTTP_BASE_PATH}/threads/${encodeURIComponent(threadId)}/dispatch-mention`,
        method: "POST",
        body: {
          targetType: input.targetType,
          ...(input.botId !== undefined ? { botId: input.botId } : {}),
          ...(input.projectId !== undefined ? { projectId: input.projectId } : {}),
          prompt: input.prompt,
        },
      }),
    );
    return {
      kind: raw.kind === "bot" ? "bot" : "project",
      awaitingConfirmation:
        typeof raw.awaitingConfirmation === "boolean" ? raw.awaitingConfirmation : undefined,
      taskId: typeof raw.taskId === "string" ? raw.taskId : undefined,
    };
  },

  async listInboxTasks(
    environmentId: EnvironmentId,
    filter?: {
      readonly botId?: string | undefined;
      readonly needsActionOnly?: boolean | undefined;
    },
  ): Promise<BotInboxTask[]> {
    if (isBotvisDemoEnvironmentId(environmentId)) {
      return [];
    }
    const raw = await requestEnvironmentJson<unknown>(environmentId, {
      path: withQuery(`${BOTVIS_HTTP_BASE_PATH}/tasks/inbox`, {
        botId: filter?.botId,
        needsActionOnly: filter?.needsActionOnly ? "true" : undefined,
      }),
      method: "GET",
    });
    return unwrapArray<Record<string, unknown>>(raw, "tasks", "inbox").map((item) =>
      normalizeInboxTask(item),
    );
  },

  async getTaskDetail(environmentId: EnvironmentId, taskId: string): Promise<BotTaskDetail> {
    const raw = asRecord(
      await requestEnvironmentJson<unknown>(environmentId, {
        path: `${BOTVIS_HTTP_BASE_PATH}/tasks/${encodeURIComponent(taskId)}/timeline`,
        method: "GET",
      }),
    );
    const taskRecord = asRecord(raw.task);
    const parentRaw =
      raw.parentTask && typeof raw.parentTask === "object" && !Array.isArray(raw.parentTask)
        ? (raw.parentTask as Record<string, unknown>)
        : null;
    const childTasks = unwrapArray<Record<string, unknown>>(
      raw.childTasks ?? raw.children ?? [],
      "childTasks",
    ).map((item) => normalizeInboxTask(item));
    const linkedProjects: BotTaskLinkedProject[] = unwrapArray<Record<string, unknown>>(
      raw.linkedProjects ?? raw.projectLinks ?? [],
      "linkedProjects",
    ).map((item) => {
      const projRaw =
        item.project && typeof item.project === "object" && !Array.isArray(item.project)
          ? (item.project as Record<string, unknown>)
          : null;
      return {
        taskId: String(item.taskId ?? taskId),
        projectId: String(item.projectId ?? ""),
        relation: String(item.relation ?? "linked"),
        project: projRaw
          ? {
              id: String(projRaw.id ?? item.projectId ?? ""),
              name: String(projRaw.name ?? item.projectId ?? ""),
              realPath: typeof projRaw.realPath === "string" ? projRaw.realPath : undefined,
            }
          : null,
      };
    });
    const runs: BotTaskRun[] = unwrapArray<Record<string, unknown>>(raw.runs ?? [], "runs").map(
      (item) => ({
        id: String(item.id ?? ""),
        taskId: String(item.taskId ?? taskId),
        status: String(item.status ?? "unknown"),
        provider: String(item.provider ?? ""),
        model: String(item.model ?? ""),
        startedAt: typeof item.startedAt === "string" ? item.startedAt : null,
        completedAt: typeof item.completedAt === "string" ? item.completedAt : null,
        createdAt: typeof item.createdAt === "string" ? item.createdAt : undefined,
        error: typeof item.error === "string" ? item.error : null,
      }),
    );
    const approvals = unwrapArray<Record<string, unknown>>(raw.approvals ?? [], "approvals").map(
      (item) => normalizeApprovalRequest(item),
    );
    const timeline: BotTaskTimelineEntry[] = unwrapArray<Record<string, unknown>>(
      raw.timeline ?? raw.events ?? [],
      "timeline",
    ).map((item, idx) => ({
      id: String(item.id ?? `event-${idx}`),
      kind: String(item.kind ?? "event"),
      occurredAt:
        typeof item.occurredAt === "string"
          ? item.occurredAt
          : typeof item.createdAt === "string"
            ? item.createdAt
            : new Date().toISOString(),
      summary: String(item.summary ?? item.message ?? ""),
    }));

    return {
      task: normalizeInboxTask(taskRecord, taskId),
      parentTask: parentRaw ? normalizeInboxTask(parentRaw) : null,
      childTasks,
      linkedProjects,
      runs,
      approvals,
      timeline,
    };
  },

  async resolveInboxProposal(
    environmentId: EnvironmentId,
    taskId: string,
    input: {
      readonly decision: BotInboxProposalDecision;
      readonly note?: string | undefined;
    },
  ): Promise<BotResolveInboxProposalResponse> {
    const raw = asRecord(
      await requestEnvironmentJson<unknown>(environmentId, {
        path: `${BOTVIS_HTTP_BASE_PATH}/tasks/${encodeURIComponent(taskId)}/proposal/resolve`,
        method: "POST",
        body: {
          decision: input.decision,
          ...(input.note?.trim() ? { note: input.note.trim() } : {}),
        },
      }),
    );
    const taskRaw =
      raw.task && typeof raw.task === "object" && !Array.isArray(raw.task)
        ? (raw.task as Record<string, unknown>)
        : { id: taskId };
    return {
      task: normalizeInboxTask(taskRaw, taskId),
      decision:
        raw.decision === "accept" ||
        raw.decision === "acknowledge" ||
        raw.decision === "dismiss" ||
        raw.decision === "reopen"
          ? raw.decision
          : input.decision,
      dispatchedTaskId: typeof raw.dispatchedTaskId === "string" ? raw.dispatchedTaskId : null,
      dispatchedConversationId:
        typeof raw.dispatchedConversationId === "string" ? raw.dispatchedConversationId : null,
      dispatchedThreadId:
        typeof raw.dispatchedThreadId === "string" ? raw.dispatchedThreadId : null,
    };
  },

  async batchTaskAction(
    environmentId: EnvironmentId,
    action: BotBatchTaskAction,
    taskIds: ReadonlyArray<string>,
    reason?: string,
  ): Promise<{ readonly succeeded: number; readonly failed: number }> {
    if (isBotvisDemoEnvironmentId(environmentId) || taskIds.length === 0) {
      return { succeeded: taskIds.length, failed: 0 };
    }
    const raw = asRecord(
      await requestEnvironmentJson<unknown>(environmentId, {
        path: `${BOTVIS_HTTP_BASE_PATH}/tasks/batch`,
        method: "POST",
        body: {
          action,
          taskIds: [...taskIds],
          ...(reason ? { reason } : {}),
        },
      }),
    );
    return {
      succeeded: Number(raw.succeeded ?? 0),
      failed: Number(raw.failed ?? 0),
    };
  },

  async listApprovals(
    environmentId: EnvironmentId,
    filter?: {
      readonly status?: "pending" | "approved" | "rejected" | undefined;
      readonly taskId?: string | undefined;
    },
  ): Promise<BotApprovalRequest[]> {
    if (isBotvisDemoEnvironmentId(environmentId)) {
      return [];
    }
    const raw = await requestEnvironmentJson<unknown>(environmentId, {
      path: withQuery(`${BOTVIS_HTTP_BASE_PATH}/approvals`, {
        status: filter?.status,
        taskId: filter?.taskId,
      }),
      method: "GET",
    });
    return unwrapArray<Record<string, unknown>>(raw, "approvals").map((item) =>
      normalizeApprovalRequest(item),
    );
  },

  async decideApproval(
    environmentId: EnvironmentId,
    approvalId: string,
    decision: "approved" | "rejected",
    note?: string,
  ): Promise<void> {
    if (isBotvisDemoEnvironmentId(environmentId)) {
      return;
    }
    await requestEnvironmentJson<unknown>(environmentId, {
      path: `${BOTVIS_HTTP_BASE_PATH}/approvals/${encodeURIComponent(approvalId)}/decide`,
      method: "POST",
      body: {
        decision,
        ...(note ? { note } : {}),
      },
    });
  },

  async getThreadContext(
    environmentId: EnvironmentId,
    threadId: string,
    projectId?: string | null,
  ): Promise<BotThreadContextResponse> {
    if (isBotvisDemoEnvironmentId(environmentId)) {
      return {
        mode: threadId.startsWith("botvis:") ? "bot" : "project",
        bot: null,
        project: null,
        conversationId: null,
        tasks: [],
        approvals: [],
        memoryProposals: [],
        autoRecordedMemories: [],
        quickCommandProposals: [],
        turnEnrichments: [],
        legacyMessages: [],
      };
    }
    const raw = asRecord(
      await requestEnvironmentJson<unknown>(environmentId, {
        path: withQuery(
          `${BOTVIS_HTTP_BASE_PATH}/threads/${encodeURIComponent(threadId)}/context`,
          { projectId: projectId?.trim() || undefined, view: "cards" },
        ),
        method: "GET",
      }),
    );

    const tasks = unwrapArray<Record<string, unknown>>(raw.tasks ?? [], "tasks").map((item) =>
      normalizeInboxTask(item),
    );
    const approvals = unwrapArray<Record<string, unknown>>(raw.approvals ?? [], "approvals").map(
      (item) => normalizeApprovalRequest(item),
    );
    const memoryProposals: BotMemoryProposal[] = unwrapArray<Record<string, unknown>>(
      raw.memoryProposals ?? [],
      "memoryProposals",
    )
      .map((item): BotMemoryProposal | null => {
        const id = typeof item.id === "string" ? item.id.trim() : "";
        if (!id) return null;
        const targetScope =
          item.targetScope === "global" ||
          item.targetScope === "project" ||
          item.targetScope === "bot" ||
          item.targetScope === "skill"
            ? item.targetScope
            : "project";
        const status =
          item.status === "accepted" || item.status === "rejected" ? item.status : "pending";
        return {
          id,
          botId: typeof item.botId === "string" && item.botId.trim() ? item.botId.trim() : null,
          targetScope,
          action: typeof item.action === "string" ? item.action : "create",
          proposedSummary: typeof item.proposedSummary === "string" ? item.proposedSummary : null,
          proposedContent: typeof item.proposedContent === "string" ? item.proposedContent : "",
          status,
          createdAt: typeof item.createdAt === "string" ? item.createdAt : new Date().toISOString(),
          updatedAt: typeof item.updatedAt === "string" ? item.updatedAt : undefined,
        };
      })
      .filter((item): item is BotMemoryProposal => item !== null);

    const autoRecordedMemories: BotAutoMemoryEntry[] = unwrapArray<Record<string, unknown>>(
      raw.autoRecordedMemories ?? [],
      "autoRecordedMemories",
    )
      .map((item): BotAutoMemoryEntry | null => {
        const id = typeof item.id === "string" ? item.id.trim() : "";
        if (!id) return null;
        const scope =
          item.scope === "global" ||
          item.scope === "bot" ||
          item.scope === "project" ||
          item.scope === "conversation" ||
          item.scope === "task"
            ? item.scope
            : "bot";
        const status =
          item.status === "active" || item.status === "superseded" || item.status === "forgotten"
            ? item.status
            : "active";
        const recallMode =
          item.recallMode === "auto" ||
          item.recallMode === "always" ||
          item.recallMode === "on_demand"
            ? item.recallMode
            : "on_demand";
        return {
          id,
          scope,
          summary: typeof item.summary === "string" ? item.summary : null,
          content: typeof item.content === "string" ? item.content : null,
          status,
          recallMode,
          sourceRef: typeof item.sourceRef === "string" ? item.sourceRef : null,
          createdBy: typeof item.createdBy === "string" ? item.createdBy : null,
          supersedesMemoryId:
            typeof item.supersedesMemoryId === "string" ? item.supersedesMemoryId : null,
          userLocked: Boolean(item.userLocked),
          createdAt: typeof item.createdAt === "string" ? item.createdAt : undefined,
          updatedAt: typeof item.updatedAt === "string" ? item.updatedAt : undefined,
        };
      })
      .filter((item): item is BotAutoMemoryEntry => item !== null);

    const quickCommandProposals: BotQuickCommandProposal[] = unwrapArray<Record<string, unknown>>(
      raw.quickCommandProposals ?? [],
      "quickCommandProposals",
    )
      .map((item) => normalizeQuickCommandProposal(item))
      .filter((item): item is BotQuickCommandProposal => item !== null);

    const turnEnrichments: BotThreadTurnEnrichment[] = unwrapArray<Record<string, unknown>>(
      raw.turnEnrichments ?? [],
      "turnEnrichments",
    )
      .map((item): BotThreadTurnEnrichment | null => {
        const messageId = typeof item.messageId === "string" ? item.messageId.trim() : "";
        if (!messageId) return null;
        const choiceCard = normalizeChoiceCard(item.choiceCard);
        const formCard = normalizeBotFormCard(item.formCard);
        const projectAction = normalizeProjectActionProposal(item.projectAction);
        const quickCommandProposal = normalizeQuickCommandProposal(item.quickCommandProposal);
        return {
          threadId: typeof item.threadId === "string" ? item.threadId : threadId,
          messageId,
          botId: typeof item.botId === "string" && item.botId.trim() ? item.botId.trim() : null,
          projectId:
            typeof item.projectId === "string" && item.projectId.trim()
              ? item.projectId.trim()
              : null,
          ...(choiceCard ? { choiceCard } : {}),
          ...(formCard ? { formCard } : {}),
          ...(projectAction ? { projectAction } : {}),
          ...(quickCommandProposal ? { quickCommandProposal } : {}),
          memoryProposalIds: Array.isArray(item.memoryProposalIds)
            ? item.memoryProposalIds.filter((id): id is string => typeof id === "string")
            : undefined,
          autoRecordedMemoryIds: Array.isArray(item.autoRecordedMemoryIds)
            ? item.autoRecordedMemoryIds.filter((id): id is string => typeof id === "string")
            : undefined,
          dispatchedTaskIds: Array.isArray(item.dispatchedTaskIds)
            ? item.dispatchedTaskIds.filter((id): id is string => typeof id === "string")
            : undefined,
          quickCommandProposalIds: Array.isArray(item.quickCommandProposalIds)
            ? item.quickCommandProposalIds.filter((id): id is string => typeof id === "string")
            : undefined,
          createdAt: typeof item.createdAt === "string" ? item.createdAt : new Date().toISOString(),
          updatedAt: typeof item.updatedAt === "string" ? item.updatedAt : new Date().toISOString(),
        };
      })
      .filter((item): item is BotThreadTurnEnrichment => item !== null);

    const legacyMessages: BotConversationMessage[] = unwrapArray<Record<string, unknown>>(
      raw.legacyMessages ?? [],
      "legacyMessages",
    )
      .map((item): BotConversationMessage | null => {
        const id = typeof item.id === "string" ? item.id.trim() : "";
        if (!id) return null;
        return {
          id,
          conversationId: typeof item.conversationId === "string" ? item.conversationId : "",
          senderType: typeof item.senderType === "string" ? item.senderType : "bot",
          runId: typeof item.runId === "string" ? item.runId : null,
          metadata:
            item.metadata && typeof item.metadata === "object" && !Array.isArray(item.metadata)
              ? (item.metadata as Record<string, unknown>)
              : undefined,
          createdAt: typeof item.createdAt === "string" ? item.createdAt : undefined,
        };
      })
      .filter((item): item is BotConversationMessage => item !== null);

    return {
      proactiveItems:
        raw.mode === "bot"
          ? pendingProactiveChatItems(
              raw.proactiveSuggestions,
              asRecord(raw.bot).id,
              raw.conversationId,
              legacyMessages,
            )
          : [],
      mode: raw.mode === "bot" ? "bot" : "project",
      bot:
        raw.bot && typeof raw.bot === "object" && !Array.isArray(raw.bot)
          ? (raw.bot as BotProfile)
          : null,
      project:
        raw.project && typeof raw.project === "object" && !Array.isArray(raw.project)
          ? (raw.project as ProjectInstance)
          : null,
      conversationId: typeof raw.conversationId === "string" ? raw.conversationId : null,
      tasks,
      approvals,
      memoryProposals,
      autoRecordedMemories,
      quickCommandProposals,
      turnEnrichments,
      legacyMessages,
    };
  },

  async resolveThreadProjectAction(
    environmentId: EnvironmentId,
    threadId: string,
    input: ResolveThreadProjectActionInput,
  ): Promise<ResolveThreadProjectActionResponse> {
    const raw = asRecord(
      await requestEnvironmentJson<unknown>(environmentId, {
        path: `${BOTVIS_HTTP_BASE_PATH}/threads/${encodeURIComponent(threadId)}/project-action`,
        method: "POST",
        body: {
          messageId: input.messageId,
          decision: input.decision,
          ...(input.projectIds !== undefined ? { projectIds: [...input.projectIds] } : {}),
          ...(input.executionMode !== undefined ? { executionMode: input.executionMode } : {}),
        },
      }),
    );
    const taskRaw =
      raw.task && typeof raw.task === "object" && !Array.isArray(raw.task)
        ? (raw.task as Record<string, unknown>)
        : null;
    const childTasks = unwrapArray<Record<string, unknown>>(raw.childTasks ?? [], "childTasks").map(
      (item) => normalizeInboxTask(item),
    );
    return {
      enrichment:
        raw.enrichment && typeof raw.enrichment === "object" && !Array.isArray(raw.enrichment)
          ? (raw.enrichment as BotThreadTurnEnrichment)
          : null,
      task: taskRaw ? normalizeInboxTask(taskRaw) : null,
      childTasks,
    };
  },

  async submitThreadForm(
    environmentId: EnvironmentId,
    threadId: string,
    input: SubmitThreadFormInput,
  ): Promise<SubmitThreadFormResponse> {
    if (isBotvisDemoEnvironmentId(environmentId)) {
      const submittedAt = new Date().toISOString();
      const lockedCard = input.card
        ? {
            ...input.card,
            submitted: true,
            submittedAt,
            submittedValues: input.values,
          }
        : null;
      return {
        ok: true,
        formCard: lockedCard,
      };
    }
    const raw = asRecord(
      await requestEnvironmentJson<unknown>(environmentId, {
        path: `${BOTVIS_HTTP_BASE_PATH}/threads/${encodeURIComponent(threadId)}/form-submit`,
        method: "POST",
        body: {
          ...(input.messageId !== undefined ? { messageId: input.messageId } : {}),
          ...(input.formId !== undefined ? { formId: input.formId } : {}),
          values: input.values,
          ...(input.card !== undefined ? { card: input.card } : {}),
        },
      }),
    );
    return {
      ok: raw.ok !== false,
      formCard: normalizeBotFormCard(raw.formCard),
      ...(raw.mcpResult !== undefined ? { mcpResult: raw.mcpResult } : {}),
      ...(typeof raw.summary === "string" ? { summary: raw.summary } : {}),
    };
  },

  async revertMemory(environmentId: EnvironmentId, memoryId: string): Promise<void> {
    if (isBotvisDemoEnvironmentId(environmentId)) {
      return;
    }
    await requestEnvironmentJson<unknown>(environmentId, {
      path: `${BOTVIS_HTTP_BASE_PATH}/memories/${encodeURIComponent(memoryId)}/revert`,
      method: "POST",
      body: {},
    });
  },

  async restoreMemory(environmentId: EnvironmentId, memoryId: string): Promise<void> {
    if (isBotvisDemoEnvironmentId(environmentId)) {
      return;
    }
    await requestEnvironmentJson<unknown>(environmentId, {
      path: `${BOTVIS_HTTP_BASE_PATH}/memories/${encodeURIComponent(memoryId)}`,
      method: "PATCH",
      body: { status: "active" },
    });
  },

  async resolveMemoryProposal(
    environmentId: EnvironmentId,
    proposal: Pick<BotMemoryProposal, "id" | "botId">,
    decision: "accept" | "reject",
  ): Promise<void> {
    if (isBotvisDemoEnvironmentId(environmentId)) {
      return;
    }
    const path = proposal.botId
      ? `${BOTVIS_HTTP_BASE_PATH}/bots/${encodeURIComponent(proposal.botId)}/memory-proposals/${encodeURIComponent(proposal.id)}/resolve`
      : `${BOTVIS_HTTP_BASE_PATH}/memory-proposals/${encodeURIComponent(proposal.id)}/resolve`;
    await requestEnvironmentJson<unknown>(environmentId, {
      path,
      method: "POST",
      body: { decision },
    });
  },

  async resolveQuickCommandProposal(
    environmentId: EnvironmentId,
    proposalId: string,
    input: {
      readonly decision: "accept" | "reject";
      readonly items?: ReadonlyArray<BotQuickCommandProposalItem> | undefined;
    },
  ): Promise<void> {
    if (isBotvisDemoEnvironmentId(environmentId)) {
      return;
    }
    await requestEnvironmentJson<unknown>(environmentId, {
      path: `${BOTVIS_HTTP_BASE_PATH}/quick-command-proposals/${encodeURIComponent(proposalId)}/resolve`,
      method: "POST",
      body: {
        decision: input.decision,
        ...(input.items ? { items: [...input.items] } : {}),
      },
    });
  },

  async getAccountBalance(environmentId: EnvironmentId): Promise<{
    readonly connected: boolean;
    readonly balanceCredits: number | null;
    readonly frozenCredits: number;
    readonly spentTodayCredits: number;
  } | null> {
    if (isBotvisDemoEnvironmentId(environmentId)) {
      return null;
    }
    try {
      const raw = await requestEnvironmentJson<unknown>(environmentId, {
        path: `${BOTVIS_HTTP_BASE_PATH}/account/state`,
        method: "GET",
      });
      return parseAccountBalanceSummary(raw);
    } catch {
      return null;
    }
  },

  async refreshAccountWallet(environmentId: EnvironmentId): Promise<{
    readonly connected: boolean;
    readonly balanceCredits: number | null;
    readonly frozenCredits: number;
    readonly spentTodayCredits: number;
  } | null> {
    if (isBotvisDemoEnvironmentId(environmentId)) {
      return null;
    }
    try {
      const raw = await requestEnvironmentJson<unknown>(environmentId, {
        path: `${BOTVIS_HTTP_BASE_PATH}/account/wallet/refresh`,
        method: "POST",
      });
      return parseAccountBalanceSummary(raw);
    } catch {
      return null;
    }
  },

  async getBotStorePrivacy(environmentId: EnvironmentId): Promise<MobileAppTelemetryPrivacyState> {
    return await requestEnvironmentJson<MobileAppTelemetryPrivacyState>(environmentId, {
      path: `${BOTVIS_HTTP_BASE_PATH}/bot-store/privacy`,
      method: "GET",
    });
  },

  async listCloudBotStoreListings(
    environmentId: EnvironmentId,
    opts?: {
      readonly query?: string | undefined;
      readonly category?: string | undefined;
      readonly limit?: number | undefined;
    },
  ): Promise<MobileCloudBotStoreListResult> {
    if (isBotvisDemoEnvironmentId(environmentId)) {
      return { items: [], total: 0, localLinks: [], remoteError: null };
    }
    const raw = await requestEnvironmentJson<Partial<MobileCloudBotStoreListResult>>(
      environmentId,
      {
        path: withQuery(`${BOTVIS_HTTP_BASE_PATH}/bot-store/listings`, {
          query: opts?.query,
          category: opts?.category,
          limit: opts?.limit,
        }),
        method: "GET",
      },
    );
    return {
      items: Array.isArray(raw.items) ? raw.items : [],
      total:
        typeof raw.total === "number" ? raw.total : Array.isArray(raw.items) ? raw.items.length : 0,
      localLinks: Array.isArray(raw.localLinks) ? raw.localLinks : [],
      remoteError: typeof raw.remoteError === "string" ? raw.remoteError : null,
    };
  },

  async getCloudBotStoreListing(
    environmentId: EnvironmentId,
    slugOrId: string,
  ): Promise<{
    readonly listing: MobileCloudBotStoreListing;
    readonly versions: ReadonlyArray<MobileCloudBotStoreVersion>;
  }> {
    const raw = await requestEnvironmentJson<{
      readonly listing: MobileCloudBotStoreListing;
      readonly versions?: ReadonlyArray<MobileCloudBotStoreVersion> | undefined;
    }>(environmentId, {
      path: `${BOTVIS_HTTP_BASE_PATH}/bot-store/listings/${encodeURIComponent(slugOrId)}`,
      method: "GET",
    });
    return {
      listing: raw.listing,
      versions: Array.isArray(raw.versions) ? raw.versions : [],
    };
  },

  async pullCloudBotStoreListing(
    environmentId: EnvironmentId,
    slugOrId: string,
    opts?: { readonly updateExistingBotId?: string | undefined },
  ): Promise<MobileCloudBotStorePullResult> {
    return await requestEnvironmentJson<MobileCloudBotStorePullResult>(environmentId, {
      path: `${BOTVIS_HTTP_BASE_PATH}/bot-store/listings/${encodeURIComponent(slugOrId)}/pull`,
      method: "POST",
      body: opts?.updateExistingBotId ? { updateExistingBotId: opts.updateExistingBotId } : {},
    });
  },

  async listInstalledBotPacks(
    environmentId: EnvironmentId,
  ): Promise<ReadonlyArray<MobileBotPackLockRecord>> {
    if (isBotvisDemoEnvironmentId(environmentId)) {
      return [];
    }
    const raw = await requestEnvironmentJson<{
      readonly packs?: ReadonlyArray<MobileBotPackLockRecord> | undefined;
    }>(environmentId, {
      path: `${BOTVIS_HTTP_BASE_PATH}/packs`,
      method: "GET",
    });
    return Array.isArray(raw.packs) ? raw.packs : [];
  },

  async preflightBotPack(
    environmentId: EnvironmentId,
    input: { readonly cloudSlug?: string | undefined; readonly templateId?: string | undefined },
  ): Promise<MobileBotPackPreflightReport> {
    const raw = await requestEnvironmentJson<{ readonly report: MobileBotPackPreflightReport }>(
      environmentId,
      {
        path: `${BOTVIS_HTTP_BASE_PATH}/packs/preflight`,
        method: "POST",
        body: input,
      },
    );
    return raw.report;
  },

  async installBotPack(
    environmentId: EnvironmentId,
    input: MobileBotPackInstallInput,
  ): Promise<MobileBotPackInstallResult> {
    return await requestEnvironmentJson<MobileBotPackInstallResult>(environmentId, {
      path: `${BOTVIS_HTTP_BASE_PATH}/packs/install`,
      method: "POST",
      body: input,
    });
  },

  async planBotPackUpdate(
    environmentId: EnvironmentId,
    packInstanceId: string,
    input?: { readonly cloudSlug?: string | undefined },
  ): Promise<MobileBotPackUpdatePlan> {
    const raw = await requestEnvironmentJson<{ readonly plan: MobileBotPackUpdatePlan }>(
      environmentId,
      {
        path: `${BOTVIS_HTTP_BASE_PATH}/packs/${encodeURIComponent(packInstanceId)}/update-plan`,
        method: "POST",
        body: input ?? {},
      },
    );
    return raw.plan;
  },

  async applyBotPackUpdate(
    environmentId: EnvironmentId,
    packInstanceId: string,
    input?: {
      readonly cloudSlug?: string | undefined;
      readonly confirmStructuralChanges?: boolean | undefined;
      readonly acceptedDataModels?: ReadonlyArray<unknown> | undefined;
      readonly resolutions?:
        | ReadonlyArray<{
            readonly conflictId: string;
            readonly resolution: "keep_local" | "use_upstream" | "merge_both";
          }>
        | undefined;
    },
  ): Promise<MobileBotPackUpdateApplyResult> {
    return await requestEnvironmentJson<MobileBotPackUpdateApplyResult>(environmentId, {
      path: `${BOTVIS_HTTP_BASE_PATH}/packs/${encodeURIComponent(packInstanceId)}/update-apply`,
      method: "POST",
      body: input ?? {},
    });
  },

  async rollbackBotPackUpdate(
    environmentId: EnvironmentId,
    packInstanceId: string,
    snapshotId?: string,
  ): Promise<{
    readonly pack: MobileBotPackLockRecord;
    readonly restoredBotIds: ReadonlyArray<string>;
  }> {
    return await requestEnvironmentJson<{
      readonly pack: MobileBotPackLockRecord;
      readonly restoredBotIds: ReadonlyArray<string>;
    }>(environmentId, {
      path: `${BOTVIS_HTTP_BASE_PATH}/packs/${encodeURIComponent(packInstanceId)}/rollback`,
      method: "POST",
      body: snapshotId ? { snapshotId } : {},
    });
  },

  async runBotPackSmokeTest(
    environmentId: EnvironmentId,
    packInstanceId: string,
  ): Promise<MobileBotPackSmokeTestResult> {
    const raw = await requestEnvironmentJson<{ readonly result: MobileBotPackSmokeTestResult }>(
      environmentId,
      {
        path: `${BOTVIS_HTTP_BASE_PATH}/packs/${encodeURIComponent(packInstanceId)}/smoke-test`,
        method: "POST",
        body: {},
      },
    );
    return raw.result;
  },

  async planBotPackUninstall(
    environmentId: EnvironmentId,
    packInstanceId: string,
  ): Promise<MobileBotPackUninstallPlan> {
    const raw = await requestEnvironmentJson<{ readonly plan: MobileBotPackUninstallPlan }>(
      environmentId,
      {
        path: `${BOTVIS_HTTP_BASE_PATH}/packs/${encodeURIComponent(packInstanceId)}/uninstall-plan`,
        method: "GET",
      },
    );
    return raw.plan;
  },

  async uninstallBotPack(
    environmentId: EnvironmentId,
    packInstanceId: string,
    input: {
      readonly dataDisposition: "backup" | "purge";
      readonly memoryDisposition: "backup" | "purge";
    },
  ): Promise<MobileBotPackUninstallResult> {
    const raw = await requestEnvironmentJson<{ readonly result: MobileBotPackUninstallResult }>(
      environmentId,
      {
        path: `${BOTVIS_HTTP_BASE_PATH}/packs/${encodeURIComponent(packInstanceId)}/uninstall`,
        method: "POST",
        body: input,
      },
    );
    return raw.result;
  },

  async installBotTemplateDependency(
    environmentId: EnvironmentId,
    templateId: string,
    dependencyId: string,
  ): Promise<{
    readonly ok: boolean;
    readonly dependencyId: string;
    readonly message: string;
    readonly stdout?: string | undefined;
    readonly stderr?: string | undefined;
  }> {
    return await requestEnvironmentJson<{
      readonly ok: boolean;
      readonly dependencyId: string;
      readonly message: string;
      readonly stdout?: string | undefined;
      readonly stderr?: string | undefined;
    }>(environmentId, {
      path: `${BOTVIS_HTTP_BASE_PATH}/bot-templates/${encodeURIComponent(templateId)}/dependencies/${encodeURIComponent(dependencyId)}/install`,
      method: "POST",
      body: {},
    });
  },

  async listMcpConnectors(
    environmentId: EnvironmentId,
  ): Promise<MobileMcpConnectorsInventoryResponse> {
    if (isBotvisDemoEnvironmentId(environmentId)) {
      return {
        connectors: [],
        summary: {
          total: 0,
          officialCount: 0,
          userCount: 0,
          managedAppCount: 0,
          readyCount: 0,
          disabledCount: 0,
          scannedSources: 0,
        },
        scannedAt: new Date().toISOString(),
      };
    }
    const raw = await requestEnvironmentJson<Partial<MobileMcpConnectorsInventoryResponse>>(
      environmentId,
      {
        path: `${BOTVIS_HTTP_BASE_PATH}/connectors/mcp`,
        method: "GET",
      },
    );
    return {
      connectors: Array.isArray(raw.connectors) ? raw.connectors : [],
      summary: raw.summary ?? {
        total: Array.isArray(raw.connectors) ? raw.connectors.length : 0,
        officialCount: 0,
        userCount: 0,
        managedAppCount: 0,
        readyCount: 0,
        disabledCount: 0,
        scannedSources: 0,
      },
      scannedAt: typeof raw.scannedAt === "string" ? raw.scannedAt : new Date().toISOString(),
      repairIssues: Array.isArray(raw.repairIssues) ? raw.repairIssues : undefined,
    };
  },

  async toggleMcpConnectorSources(
    environmentId: EnvironmentId,
    sources: ReadonlyArray<
      Pick<
        MobileMcpConnectorSourceRef,
        "client" | "scope" | "configPath" | "projectPath" | "serverName"
      >
    >,
    enabled: boolean,
  ): Promise<unknown> {
    return await requestEnvironmentJson(environmentId, {
      path: `${BOTVIS_HTTP_BASE_PATH}/connectors/mcp/sources/toggle`,
      method: "POST",
      body: { sources, enabled },
    });
  },

  async refreshMcpConnector(environmentId: EnvironmentId, connectorId: string): Promise<unknown> {
    return await requestEnvironmentJson(environmentId, {
      path: `${BOTVIS_HTTP_BASE_PATH}/connectors/mcp/${encodeURIComponent(connectorId)}/refresh`,
      method: "POST",
      body: {},
    });
  },

  async runMcpConnectorAction(
    environmentId: EnvironmentId,
    connectorId: string,
    action: "enable_managed" | "disable_managed" | "refresh" | "restore_direct",
  ): Promise<unknown> {
    return await requestEnvironmentJson(environmentId, {
      path: `${BOTVIS_HTTP_BASE_PATH}/connectors/mcp/${encodeURIComponent(connectorId)}/action`,
      method: "POST",
      body: { action },
    });
  },

  async createCustomMcpConnector(
    environmentId: EnvironmentId,
    input: MobileCreateCustomMcpConnectorInput,
  ): Promise<MobileMcpConnectorItem> {
    const raw = await requestEnvironmentJson<{ readonly connector: MobileMcpConnectorItem }>(
      environmentId,
      {
        path: `${BOTVIS_HTTP_BASE_PATH}/connectors/mcp`,
        method: "POST",
        body: input,
      },
    );
    return raw.connector;
  },

  async deleteCustomMcpConnector(
    environmentId: EnvironmentId,
    connectorId: string,
  ): Promise<{ readonly ok: boolean }> {
    return await requestEnvironmentJson<{ readonly ok: boolean }>(environmentId, {
      path: `${BOTVIS_HTTP_BASE_PATH}/connectors/mcp/${encodeURIComponent(connectorId)}`,
      method: "DELETE",
    });
  },

  async executeDataHub<T = unknown>(
    environmentId: EnvironmentId,
    action: string,
    input: Readonly<Record<string, unknown>> = {},
  ): Promise<T> {
    return await requestEnvironmentJson<T>(environmentId, {
      path: `${BOTVIS_HTTP_BASE_PATH}/data-hub`,
      method: "POST",
      body: { action, input },
    });
  },

  async listDataHubSpaces(environmentId: EnvironmentId): Promise<ReadonlyArray<MobileDataSpace>> {
    if (isBotvisDemoEnvironmentId(environmentId)) {
      return [];
    }
    const raw = await this.executeDataHub<{ readonly spaces?: ReadonlyArray<MobileDataSpace> }>(
      environmentId,
      "list_spaces",
      {},
    );
    return Array.isArray(raw.spaces) ? raw.spaces : [];
  },

  async queryDataHubRows(
    environmentId: EnvironmentId,
    input: {
      readonly spaceId: string;
      readonly tableId: string;
      readonly limit?: number | undefined;
      readonly offset?: number | undefined;
      readonly search?: string | undefined;
    },
  ): Promise<{ readonly rows: ReadonlyArray<MobileDataRow>; readonly total: number }> {
    const raw = await this.executeDataHub<{
      readonly rows?: ReadonlyArray<MobileDataRow>;
      readonly total?: number;
    }>(environmentId, "query", input);
    const rows = Array.isArray(raw.rows) ? raw.rows : [];
    return {
      rows,
      total: typeof raw.total === "number" ? raw.total : rows.length,
    };
  },

  async listBotAssets(
    environmentId: EnvironmentId,
    params?: {
      readonly kind?: MobileBotAssetKind | undefined;
      readonly status?: MobileBotAssetStatus | undefined;
      readonly q?: string | undefined;
      readonly limit?: number | undefined;
    },
  ): Promise<ReadonlyArray<MobileBotAssetRecord>> {
    if (isBotvisDemoEnvironmentId(environmentId)) {
      return [];
    }
    const raw = await requestEnvironmentJson<{
      readonly assets?: ReadonlyArray<MobileBotAssetRecord>;
    }>(environmentId, {
      path: withQuery(`${BOTVIS_HTTP_BASE_PATH}/assets`, {
        kind: params?.kind,
        status: params?.status,
        q: params?.q,
        limit: params?.limit ?? 100,
      }),
      method: "GET",
    });
    return Array.isArray(raw.assets) ? raw.assets : [];
  },

  async updateBotAsset(
    environmentId: EnvironmentId,
    assetId: string,
    patch: {
      readonly title?: string | undefined;
      readonly status?: MobileBotAssetStatus | undefined;
    },
  ): Promise<MobileBotAssetRecord> {
    const raw = await requestEnvironmentJson<{ readonly asset: MobileBotAssetRecord }>(
      environmentId,
      {
        path: `${BOTVIS_HTTP_BASE_PATH}/assets/${encodeURIComponent(assetId)}`,
        method: "PATCH",
        body: patch,
      },
    );
    return raw.asset;
  },

  async deleteBotAsset(environmentId: EnvironmentId, assetId: string): Promise<void> {
    await requestEnvironmentJson(environmentId, {
      path: `${BOTVIS_HTTP_BASE_PATH}/assets/${encodeURIComponent(assetId)}`,
      method: "DELETE",
    });
  },

  async getAssetHubStatus(environmentId: EnvironmentId): Promise<MobileLocalAssetHubStatus | null> {
    if (isBotvisDemoEnvironmentId(environmentId)) {
      return null;
    }
    try {
      const raw = await requestEnvironmentJson<{ readonly status?: MobileLocalAssetHubStatus }>(
        environmentId,
        {
          path: `${BOTVIS_HTTP_BASE_PATH}/asset-hub/status`,
          method: "GET",
        },
      );
      return raw.status ?? null;
    } catch {
      return null;
    }
  },

  async listAssetHubProjects(
    environmentId: EnvironmentId,
  ): Promise<ReadonlyArray<MobileAssetHubProject>> {
    if (isBotvisDemoEnvironmentId(environmentId)) return [];
    try {
      const raw = await requestEnvironmentJson<{
        readonly projects?: ReadonlyArray<MobileAssetHubProject>;
      }>(environmentId, {
        path: `${BOTVIS_HTTP_BASE_PATH}/asset-hub/projects`,
        method: "GET",
      });
      return Array.isArray(raw.projects) ? raw.projects : [];
    } catch {
      return [];
    }
  },

  async listAssetHubPackages(
    environmentId: EnvironmentId,
  ): Promise<ReadonlyArray<MobileAssetHubPackage>> {
    if (isBotvisDemoEnvironmentId(environmentId)) return [];
    try {
      const raw = await requestEnvironmentJson<{
        readonly packages?: ReadonlyArray<MobileAssetHubPackage>;
      }>(environmentId, {
        path: `${BOTVIS_HTTP_BASE_PATH}/asset-hub/packages`,
        method: "GET",
      });
      return Array.isArray(raw.packages) ? raw.packages : [];
    } catch {
      return [];
    }
  },

  async updateBotStoreListingPrivacy(
    environmentId: EnvironmentId,
    listingId: string,
    enabled: boolean,
    expectedConsentEpoch?: number | undefined,
  ): Promise<MobileAppTelemetryPrivacyState> {
    return await requestEnvironmentJson<MobileAppTelemetryPrivacyState>(environmentId, {
      path: `${BOTVIS_HTTP_BASE_PATH}/bot-store/privacy/${encodeURIComponent(listingId)}`,
      method: "PATCH",
      body: {
        enabled,
        ...(expectedConsentEpoch !== undefined ? { expectedConsentEpoch } : {}),
      },
    });
  },

  async resolveBotStoreIncident(
    environmentId: EnvironmentId,
    query: {
      readonly threadId?: string | undefined;
      readonly systemId?: string | undefined;
      readonly listingId?: string | undefined;
    },
  ): Promise<MobileAppDiagnosticIncidentSummary> {
    const raw = await requestEnvironmentJson<{ incident: MobileAppDiagnosticIncidentSummary }>(
      environmentId,
      {
        path: withQuery(`${BOTVIS_HTTP_BASE_PATH}/bot-store/incidents/resolve`, {
          threadId: query.threadId,
          systemId: query.systemId,
          listingId: query.listingId,
        }),
        method: "GET",
      },
    );
    return raw.incident;
  },

  async createDiagnosticPreview(
    environmentId: EnvironmentId,
    input: {
      readonly incidentRef: string;
      readonly includeDependencies: boolean;
      readonly includeLogs: boolean;
      readonly userNote?: string | undefined;
    },
  ): Promise<MobileAppDiagnosticPreviewSnapshot> {
    const raw = await requestEnvironmentJson<{ snapshot: MobileAppDiagnosticPreviewSnapshot }>(
      environmentId,
      {
        path: `${BOTVIS_HTTP_BASE_PATH}/bot-store/diagnostics/preview`,
        method: "POST",
        body: input,
      },
    );
    return raw.snapshot;
  },

  async confirmDiagnosticPreview(
    environmentId: EnvironmentId,
    snapshotId: string,
  ): Promise<MobileAppDiagnosticReceiptRecord> {
    const raw = await requestEnvironmentJson<{ receipt: MobileAppDiagnosticReceiptRecord }>(
      environmentId,
      {
        path: `${BOTVIS_HTTP_BASE_PATH}/bot-store/diagnostics/confirm`,
        method: "POST",
        body: { snapshotId },
      },
    );
    return raw.receipt;
  },

  async cancelDiagnosticPreview(environmentId: EnvironmentId, snapshotId: string): Promise<void> {
    await requestEnvironmentJson<unknown>(environmentId, {
      path: `${BOTVIS_HTTP_BASE_PATH}/bot-store/diagnostics/previews/${encodeURIComponent(snapshotId)}`,
      method: "DELETE",
    });
  },

  async listDiagnosticReceipts(
    environmentId: EnvironmentId,
  ): Promise<MobileAppDiagnosticReceiptRecord[]> {
    const raw = await requestEnvironmentJson<{ receipts: MobileAppDiagnosticReceiptRecord[] }>(
      environmentId,
      {
        path: `${BOTVIS_HTTP_BASE_PATH}/bot-store/reports`,
        method: "GET",
      },
    );
    return Array.isArray(raw.receipts) ? raw.receipts : [];
  },

  async refreshDiagnosticReceipt(
    environmentId: EnvironmentId,
    receiptRef: string,
  ): Promise<MobileAppDiagnosticReceiptRecord> {
    const raw = await requestEnvironmentJson<{ receipt: MobileAppDiagnosticReceiptRecord }>(
      environmentId,
      {
        path: `${BOTVIS_HTTP_BASE_PATH}/bot-store/reports/${encodeURIComponent(receiptRef)}`,
        method: "GET",
      },
    );
    return raw.receipt;
  },

  async withdrawDiagnosticReceipt(
    environmentId: EnvironmentId,
    receiptRef: string,
  ): Promise<MobileAppDiagnosticReceiptRecord> {
    const raw = await requestEnvironmentJson<{ receipt: MobileAppDiagnosticReceiptRecord }>(
      environmentId,
      {
        path: `${BOTVIS_HTTP_BASE_PATH}/bot-store/reports/${encodeURIComponent(receiptRef)}`,
        method: "DELETE",
      },
    );
    return raw.receipt;
  },

  async getDeveloperOverview(
    environmentId: EnvironmentId,
    range: MobileAppAnalyticsRange,
  ): Promise<MobileDeveloperOverviewResponse> {
    return await requestEnvironmentJson<MobileDeveloperOverviewResponse>(environmentId, {
      path: withQuery(`${BOTVIS_HTTP_BASE_PATH}/bot-store/developer/overview`, { range }),
      method: "GET",
    });
  },

  async getDeveloperAppAnalytics(
    environmentId: EnvironmentId,
    listingId: string,
    range: MobileAppAnalyticsRange,
  ): Promise<MobileDeveloperAppAnalyticsResponse> {
    return await requestEnvironmentJson<MobileDeveloperAppAnalyticsResponse>(environmentId, {
      path: withQuery(
        `${BOTVIS_HTTP_BASE_PATH}/bot-store/developer/apps/${encodeURIComponent(listingId)}/analytics`,
        { range },
      ),
      method: "GET",
    });
  },

  async listDeveloperAppIssues(
    environmentId: EnvironmentId,
    listingId: string,
    params?: {
      readonly status?: string | undefined;
      readonly source?: string | undefined;
      readonly range?: MobileAppAnalyticsRange | undefined;
      readonly cursor?: string | undefined;
    },
  ): Promise<MobileDeveloperIssuesListResponse> {
    return await requestEnvironmentJson<MobileDeveloperIssuesListResponse>(environmentId, {
      path: withQuery(
        `${BOTVIS_HTTP_BASE_PATH}/bot-store/developer/apps/${encodeURIComponent(listingId)}/issues`,
        {
          status: params?.status,
          source: params?.source,
          range: params?.range,
          cursor: params?.cursor,
        },
      ),
      method: "GET",
    });
  },

  async getDeveloperIssueDetail(
    environmentId: EnvironmentId,
    listingId: string,
    groupId: string,
  ): Promise<MobileDeveloperIssueDetailResponse> {
    return await requestEnvironmentJson<MobileDeveloperIssueDetailResponse>(environmentId, {
      path: `${BOTVIS_HTTP_BASE_PATH}/bot-store/developer/apps/${encodeURIComponent(listingId)}/issues/${encodeURIComponent(groupId)}`,
      method: "GET",
    });
  },

  async patchDeveloperIssue(
    environmentId: EnvironmentId,
    listingId: string,
    groupId: string,
    input: MobileDeveloperIssuePatchInput,
  ): Promise<MobileDeveloperIssueSummary> {
    const raw = await requestEnvironmentJson<{ issue: MobileDeveloperIssueSummary }>(
      environmentId,
      {
        path: `${BOTVIS_HTTP_BASE_PATH}/bot-store/developer/apps/${encodeURIComponent(listingId)}/issues/${encodeURIComponent(groupId)}`,
        method: "PATCH",
        body: input,
      },
    );
    return raw.issue;
  },

  async getProactiveAssistantConfig(
    environmentId: EnvironmentId,
    botId = "bot-default",
  ): Promise<{ readonly enabled: boolean } | null> {
    if (isBotvisDemoEnvironmentId(environmentId)) {
      return { enabled: demoProactiveAssistantEnabled };
    }
    try {
      const raw = asRecord(
        await requestEnvironmentJson<unknown>(environmentId, {
          path: `${BOTVIS_HTTP_BASE_PATH}/proactive?botId=${encodeURIComponent(botId)}`,
          method: "GET",
        }),
      );
      const config = asRecord(raw.config);
      if (typeof config.enabled !== "boolean") return null;
      return { enabled: config.enabled };
    } catch {
      return null;
    }
  },

  async updateProactiveAssistantConfig(
    environmentId: EnvironmentId,
    input: {
      readonly botId?: string | undefined;
      readonly enabled: boolean;
    },
  ): Promise<{ readonly enabled: boolean }> {
    if (isBotvisDemoEnvironmentId(environmentId)) {
      demoProactiveAssistantEnabled = input.enabled;
      return { enabled: demoProactiveAssistantEnabled };
    }
    const raw = asRecord(
      await requestEnvironmentJson<unknown>(environmentId, {
        path: `${BOTVIS_HTTP_BASE_PATH}/proactive/config`,
        method: "PATCH",
        body: {
          botId: input.botId ?? "bot-default",
          enabled: input.enabled,
          onboardingCompleted: true,
        },
      }),
    );
    const config = asRecord(raw.config);
    return {
      enabled: typeof config.enabled === "boolean" ? config.enabled : input.enabled,
    };
  },

  async getDeveloperIssueReportSample(
    environmentId: EnvironmentId,
    listingId: string,
    groupId: string,
    reportId: string,
  ): Promise<MobileDeveloperErrorReportSample> {
    const raw = await requestEnvironmentJson<{ sample: MobileDeveloperErrorReportSample }>(
      environmentId,
      {
        path: `${BOTVIS_HTTP_BASE_PATH}/bot-store/developer/apps/${encodeURIComponent(listingId)}/issues/${encodeURIComponent(groupId)}/reports/${encodeURIComponent(reportId)}`,
        method: "GET",
      },
    );
    return raw.sample;
  },

  async getAccountDeveloperState(
    environmentId: EnvironmentId,
  ): Promise<MobileDeveloperAccountState | null> {
    if (isBotvisDemoEnvironmentId(environmentId)) {
      return null;
    }
    try {
      const raw = await requestEnvironmentJson<unknown>(environmentId, {
        path: `${BOTVIS_HTTP_BASE_PATH}/account/state`,
        method: "GET",
      });
      const root = asRecord(raw);
      const account = asRecord(root.account);
      if (typeof account.connected !== "boolean") return null;
      const user = asRecord(account.user);
      return {
        connected: account.connected,
        role: typeof account.role === "string" ? account.role : null,
        user: {
          role: typeof user.role === "string" ? user.role : null,
          isAdmin: typeof user.isAdmin === "boolean" ? user.isAdmin : null,
        },
      };
    } catch {
      return null;
    }
  },

  async listDeveloperWorkspaces(
    environmentId: EnvironmentId,
  ): Promise<ReadonlyArray<MobileDeveloperWorkspaceStatus>> {
    if (isBotvisDemoEnvironmentId(environmentId)) return [];
    const raw = await requestEnvironmentJson<{ workspaces?: MobileDeveloperWorkspaceStatus[] }>(
      environmentId,
      {
        path: `${BOTVIS_HTTP_BASE_PATH}/developer/workspaces`,
        method: "GET",
      },
    );
    return Array.isArray(raw.workspaces) ? raw.workspaces : [];
  },

  async listDeveloperSandboxes(
    environmentId: EnvironmentId,
  ): Promise<ReadonlyArray<MobileSandboxEnvironmentInstance>> {
    if (isBotvisDemoEnvironmentId(environmentId)) return [];
    const raw = await requestEnvironmentJson<{ sandboxes?: MobileSandboxEnvironmentInstance[] }>(
      environmentId,
      {
        path: `${BOTVIS_HTTP_BASE_PATH}/developer/sandboxes`,
        method: "GET",
      },
    );
    return Array.isArray(raw.sandboxes) ? raw.sandboxes : [];
  },

  async startDeveloperSandbox(
    environmentId: EnvironmentId,
    input: {
      readonly mode: "persistent" | "fresh";
      readonly profileId?: string | undefined;
      readonly label?: string | undefined;
      readonly inheritHostMcp?: boolean | undefined;
      readonly autoSideloadSlug?: string | undefined;
    },
  ): Promise<MobileSandboxEnvironmentInstance> {
    const raw = await requestEnvironmentJson<{ sandbox: MobileSandboxEnvironmentInstance }>(
      environmentId,
      {
        path: `${BOTVIS_HTTP_BASE_PATH}/developer/sandboxes`,
        method: "POST",
        body: input,
      },
    );
    return raw.sandbox;
  },

  async stopDeveloperSandbox(
    environmentId: EnvironmentId,
    sandboxId: string,
  ): Promise<MobileSandboxEnvironmentInstance> {
    const raw = await requestEnvironmentJson<{ sandbox: MobileSandboxEnvironmentInstance }>(
      environmentId,
      {
        path: `${BOTVIS_HTTP_BASE_PATH}/developer/sandboxes/${encodeURIComponent(sandboxId)}/stop`,
        method: "POST",
      },
    );
    return raw.sandbox;
  },

  async checkoutDeveloperWorkspace(
    environmentId: EnvironmentId,
    slug: string,
    input: { readonly listingId: string; readonly slug: string; readonly version?: string },
  ): Promise<{ readonly restoredBotIds: ReadonlyArray<string> }> {
    const raw = await requestEnvironmentJson<{ restoredBotIds?: ReadonlyArray<string> }>(
      environmentId,
      {
        path: `${BOTVIS_HTTP_BASE_PATH}/developer/workspaces/${encodeURIComponent(slug)}/checkout`,
        method: "POST",
        body: input,
      },
    );
    return {
      restoredBotIds: Array.isArray(raw.restoredBotIds) ? raw.restoredBotIds : [],
    };
  },

  async installDeveloperWorkspaceDevApp(
    environmentId: EnvironmentId,
    slug: string,
    input?: {
      readonly botIds?: ReadonlyArray<string> | undefined;
      readonly versionLabel?: string | undefined;
      readonly autoStartSystems?: boolean | undefined;
    },
  ): Promise<{
    readonly ok: true;
    readonly slug: string;
    readonly packInstanceId: string;
    readonly primaryBotId: string;
    readonly installedBotIds: ReadonlyArray<string>;
    readonly devBuildVersion: string;
    readonly updated: boolean;
  }> {
    return requestEnvironmentJson(environmentId, {
      path: `${BOTVIS_HTTP_BASE_PATH}/developer/workspaces/${encodeURIComponent(slug)}/install-dev`,
      method: "POST",
      body: input ?? {},
    });
  },

  async uninstallDeveloperWorkspaceDevApp(
    environmentId: EnvironmentId,
    slug: string,
  ): Promise<{
    readonly ok: true;
    readonly slug: string;
    readonly packInstanceId: string;
    readonly deletedBotIds: ReadonlyArray<string>;
  }> {
    return requestEnvironmentJson(environmentId, {
      path: `${BOTVIS_HTTP_BASE_PATH}/developer/workspaces/${encodeURIComponent(slug)}/install-dev`,
      method: "DELETE",
    });
  },
};

function parseAccountBalanceSummary(raw: unknown): {
  readonly connected: boolean;
  readonly balanceCredits: number | null;
  readonly frozenCredits: number;
  readonly spentTodayCredits: number;
} | null {
  const root = asRecord(raw);
  const account = asRecord(root.account);
  if (typeof account.connected !== "boolean") return null;
  const wallet = asRecord(account.wallet);
  const balanceCredits =
    typeof wallet.balanceCredits === "number" && Number.isFinite(wallet.balanceCredits)
      ? wallet.balanceCredits
      : null;
  const frozenCredits =
    typeof wallet.frozenCredits === "number" && Number.isFinite(wallet.frozenCredits)
      ? wallet.frozenCredits
      : 0;
  const spentTodayCredits =
    typeof wallet.spentTodayCredits === "number" && Number.isFinite(wallet.spentTodayCredits)
      ? wallet.spentTodayCredits
      : 0;
  return {
    connected: account.connected,
    balanceCredits,
    frozenCredits,
    spentTodayCredits,
  };
}
