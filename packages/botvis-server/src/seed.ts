import { BOT_TOOL_NAMES, type BotProfile, type BotTemplate } from "@botvis/contracts";
import type { AccountBroker, AssetFileMirror, BotvisProjectionsStore } from "@botvis/execution";

export const DEFAULT_BOT_ID = "bot-default" as const;
export const DEFAULT_CONVERSATION_ID = "conv-default" as const;
export const DEFAULT_BOT_SEEDED_META_KEY = "default_bot_seeded" as const;

export const DEFAULT_SUPERVISOR_BOT_ID = DEFAULT_BOT_ID;
export const DEFAULT_SUPERVISOR_CONVERSATION_ID = DEFAULT_CONVERSATION_ID;

const DEFAULT_MEMORY_POLICY = {
  autoRecordRoutineFacts: true,
  confirmOnConflictUpdate: true,
  confirmOnForget: true,
  confirmOnCrossProjectPromote: true,
} as const;

/**
 * Default global personal Bot always present in every installation (editable, non-deletable).
 */
export const DEFAULT_PERSONAL_BOT: BotProfile = {
  id: DEFAULT_BOT_ID,
  name: "Botvis",
  enabled: true,
  avatar: "sparkles",
  customRoleLabel: "Personal Agent",
  description:
    "Your self-growing personal Bot across managed projects. Edit its instructions, scope, or create more Bots anytime.",
  instructions:
    "You are a self-growing personal Agent independent of any single repository. Chat freely without requiring a project binding, dispatch tasks across managed projects when asked, record routine facts quietly, and ask before conflict updates, forgetting, or cross-project promotions.",
  projectScope: { mode: "all" },
  skillIds: [],
  memoryPolicy: { ...DEFAULT_MEMORY_POLICY },
  defaultProvider: "claude",
  defaultModel: "claude-sonnet-4-5",
  provider: "claude",
  model: "claude-sonnet-4-5",
  permissionMode: "approval_required",
  toolWhitelist: [...BOT_TOOL_NAMES],
  tags: [],
  capabilities: ["read", "write", "test"],
};

/**
 * Optional starter templates exposed via GET /bot-templates for quick-fill when creating extra Bots.
 */
export const BOT_TEMPLATES: ReadonlyArray<BotTemplate> = [
  {
    id: "tpl-general-assistant",
    name: "Personal Dev Bot",
    customRoleLabel: "Generalist",
    avatar: "sparkles",
    description:
      "Flexible personal coding and project operations Bot covering all confirmed projects.",
    instructions:
      "Help discuss architecture, manage memories and schedules directly, and dispatch focused executors to managed projects when execution is requested.",
    projectScope: { mode: "all" },
    defaultProvider: "claude",
    defaultModel: "claude-sonnet-4-5",
    permissionMode: "workspace_write",
    memoryPolicy: { ...DEFAULT_MEMORY_POLICY },
    toolWhitelist: [...BOT_TOOL_NAMES],
    suggestedTags: ["all"],
  },
  {
    id: "tpl-web-fleet",
    name: "Web Fleet Bot",
    customRoleLabel: "Web Maintainer",
    avatar: "globe",
    description:
      "Maintains websites and frontend apps (Next.js, Vite, Astro, React) across your portfolio.",
    instructions:
      "Focus on web frontend quality, SEO, performance, responsive layouts, and UI regression checks across managed web repositories.",
    projectScope: { mode: "filter", tags: ["web", "nextjs", "vite", "astro"] },
    defaultProvider: "claude",
    defaultModel: "claude-sonnet-4-5",
    permissionMode: "workspace_write",
    memoryPolicy: { ...DEFAULT_MEMORY_POLICY },
    toolWhitelist: [...BOT_TOOL_NAMES],
    suggestedTags: ["web", "nextjs", "vite", "astro"],
  },
  {
    id: "tpl-release-infra",
    name: "Release & Infra Bot",
    customRoleLabel: "Release Ops",
    avatar: "rocket",
    description:
      "Oversees CI/CD, container registries, deployments, and server infrastructure with approval gates.",
    instructions:
      "Never build production images directly on production hosts. Always require explicit approval before production deploys or destructive resource changes.",
    projectScope: { mode: "filter", tags: ["infra", "deployable", "docker", "kubernetes"] },
    defaultProvider: "codex",
    defaultModel: "gpt-5.3-codex",
    permissionMode: "approval_required",
    memoryPolicy: { ...DEFAULT_MEMORY_POLICY },
    toolWhitelist: [...BOT_TOOL_NAMES],
    suggestedTags: ["infra", "deployable", "docker"],
  },
  {
    id: "tpl-readonly-auditor",
    name: "Health & QA Auditor",
    customRoleLabel: "Read-only Auditor",
    avatar: "shield-check",
    description:
      "Read-only code review, health monitoring, and scheduled verification across all projects.",
    instructions:
      "Inspect repository health, tests, and diffs without mutating code. Report actionable defects concisely.",
    projectScope: { mode: "all" },
    defaultProvider: "claude",
    defaultModel: "claude-sonnet-4-5",
    permissionMode: "read_only",
    memoryPolicy: { ...DEFAULT_MEMORY_POLICY },
    toolWhitelist: [
      "project_search",
      "project_get",
      "project_health",
      "project_sessions",
      "memory_query",
      "memory_propose",
      "skill_load",
      "run_status",
      "usage_summary",
    ],
    suggestedTags: ["qa", "health"],
  },
];

interface LegacySeedAccountSpec {
  readonly id: string;
  readonly credentialRef: string;
}

const LEGACY_SEED_ACCOUNTS: ReadonlyArray<LegacySeedAccountSpec> = [
  { id: "acct-claude-primary", credentialRef: "keychain://botvis/claude/primary" },
  { id: "acct-claude-secondary", credentialRef: "keychain://botvis/claude/secondary" },
  { id: "acct-codex-primary", credentialRef: "keychain://botvis/codex/primary" },
  { id: "acct-codex-secondary", credentialRef: "keychain://botvis/codex/secondary" },
  { id: "acct-local-default", credentialRef: "keychain://botvis/local/default" },
];

interface LegacySeedBotSpec {
  readonly id: string;
  readonly name: string;
  readonly description: string;
}

const LEGACY_SEED_BOTS: ReadonlyArray<LegacySeedBotSpec> = [
  {
    id: "bot-supervisor",
    name: "Supervisor",
    description:
      "Global portfolio coordinator routing @Bot/@Project requests and delegating tasks.",
  },
  {
    id: "bot-web",
    name: "WebBot",
    description:
      "Frontend & website domain specialist across Next.js, Vite, Astro, and React repos.",
  },
  {
    id: "bot-release",
    name: "ReleaseBot",
    description: "Deployment, release automation, container, and infrastructure specialist.",
  },
  {
    id: "bot-web-worker",
    name: "Web Worker",
    description: "Focused coding worker for web applications, UI fixes, and regression tests.",
  },
  {
    id: "bot-infra-worker",
    name: "Infra Worker",
    description:
      "Backend and infrastructure worker for Go, Rust, Python, Java, Docker, and CI tasks.",
  },
  {
    id: "bot-reviewer",
    name: "Reviewer",
    description: "Read-only code review, verification, and security audit specialist.",
  },
  {
    id: "bot-observer",
    name: "Observer",
    description:
      "Read-only continuous health observer for repository status and portfolio anomalies.",
  },
];

function isUntouchedLegacyBot(
  store: BotvisProjectionsStore,
  legacy: LegacySeedBotSpec,
  conversations: ReturnType<BotvisProjectionsStore["inbox"]["listConversations"]>,
): boolean {
  const existing = store.getBot(legacy.id);
  if (!existing) return false;
  if (
    existing.name !== legacy.name ||
    (existing.description ?? "") !== legacy.description ||
    Boolean(existing.instructions?.trim())
  ) {
    return false;
  }
  if (store.inbox.listTasks({ botId: legacy.id, includeArchived: true, limit: 1 }).length > 0) {
    return false;
  }
  if (store.governance.listBotMemories({ botId: legacy.id, includeAll: true }).length > 0) {
    return false;
  }
  if (store.governance.listBotSkills(legacy.id).length > 0) {
    return false;
  }
  if (store.schedules.listSchedules(legacy.id).length > 0) {
    return false;
  }
  for (const conv of conversations) {
    if (conv.botId !== legacy.id) continue;
    if (store.inbox.listConversationMessages(conv.id, 1).length > 0) {
      return false;
    }
  }
  return true;
}

export function seedControlPlaneDefaults(
  store: BotvisProjectionsStore,
  accountBroker: AccountBroker,
  assetMirror?: AssetFileMirror,
): void {
  const existingConversations = store.inbox.listConversations();

  // Remove untouched legacy bots seeded by older versions (preserve customized or used ones).
  for (const legacy of LEGACY_SEED_BOTS) {
    if (isUntouchedLegacyBot(store, legacy, existingConversations)) {
      store.deleteBot(legacy.id);
      assetMirror?.removeBot(legacy.id);
    }
  }

  // Always ensure the non-deletable default global Bot exists (including on upgraded DBs).
  if (!store.getBot(DEFAULT_BOT_ID)) {
    const savedBot = store.saveBot({ ...DEFAULT_PERSONAL_BOT });
    assetMirror?.writeBot(savedBot);
  }
  const hasDefaultBotConversation = existingConversations.some((c) => c.botId === DEFAULT_BOT_ID);
  if (
    !hasDefaultBotConversation &&
    !existingConversations.some((c) => c.id === DEFAULT_CONVERSATION_ID)
  ) {
    store.inbox.createConversation({
      id: DEFAULT_CONVERSATION_ID,
      botId: DEFAULT_BOT_ID,
      title: "Botvis Chat",
      scope: "bot",
      projectId: null,
    });
  }
  if (store.getMeta(DEFAULT_BOT_SEEDED_META_KEY) !== "1") {
    store.setMeta(DEFAULT_BOT_SEEDED_META_KEY, "1");
  }

  // Remove untouched placeholder accounts seeded by older versions.
  for (const legacy of LEGACY_SEED_ACCOUNTS) {
    const existing = accountBroker.getAccount(legacy.id);
    if (
      existing &&
      existing.credentialRef === legacy.credentialRef &&
      existing.lastHealthCheckAt === null &&
      accountBroker.listActiveLeases(legacy.id).length === 0 &&
      accountBroker.getAccountUsage(legacy.id).runCount === 0
    ) {
      accountBroker.removeAccount(legacy.id);
    }
  }

  if (accountBroker.listBudgetPolicies({ scope: "global", scopeId: "global" }).length === 0) {
    accountBroker.setBudgetPolicy({
      scope: "global",
      scopeId: "global",
      limitUsd: 250,
      period: "monthly",
      hardLimit: false,
      requireApprovalAboveUsd: 25,
    });
  }
}
