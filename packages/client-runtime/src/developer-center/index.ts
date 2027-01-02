// @effect-diagnostics globalDate:off
export interface RatioMetricLike {
  readonly numerator: number;
  readonly denominator: number;
  readonly ratio: number | null;
}

export type AppIssueStatusLike = "open" | "investigating" | "resolved" | "ignored";

export type AppErrorCodeLike =
  | "DEPENDENCY_MISSING"
  | "DEPENDENCY_INSTALL_FAILED"
  | "WAITING_USER_LOGIN"
  | "PERMISSION_DENIED"
  | "SYSTEM_SPAWN_FAILED"
  | "SYSTEM_HEALTH_FAILED"
  | "SYSTEM_CRASH_EXIT"
  | "MCP_TOOL_FAILED"
  | "CONNECTOR_UNAVAILABLE"
  | "PROVIDER_RATE_LIMITED"
  | "PROVIDER_UNAVAILABLE"
  | "PACK_INSTALL_FAILED"
  | "PACK_UPDATE_CONFLICT"
  | "PACK_UPDATE_FAILED"
  | "EXECUTION_TIMEOUT"
  | "EXECUTION_FAILED"
  | "UNKNOWN";

export type AppErrorSourceLike =
  | "install"
  | "update"
  | "chat_turn"
  | "mcp_tool"
  | "managed_system"
  | "schedule"
  | "webhook";

export type AppErrorComponentLike =
  | "runtime"
  | "dependency"
  | "connector"
  | "managed_system"
  | "auth"
  | "provider"
  | "storage"
  | "unknown";

export interface ReceiptLike {
  readonly status: AppIssueStatusLike;
  readonly resolvedVersion: string | null;
  readonly latestStoreVersion: string | null;
  readonly detailExpired: boolean;
  readonly receiptExpiresAt: string;
  readonly withdrawnAt: string | null;
  readonly syncError: string | null;
}

export type ReceiptDisplayStatus =
  | "withdrawn"
  | "receipt_expired"
  | "detail_expired"
  | "sync_error"
  | "resolved_update_available"
  | "resolved"
  | "ignored"
  | "investigating"
  | "submitted";

export function formatMetricRatio(
  metric: RatioMetricLike | null | undefined,
  emptyLabel: string,
): string {
  if (
    !metric ||
    metric.denominator <= 0 ||
    metric.ratio === null ||
    !Number.isFinite(metric.ratio)
  ) {
    return emptyLabel;
  }
  const pct = (metric.ratio * 100).toFixed(1);
  return `${pct}% (${metric.numerator}/${metric.denominator})`;
}

export function formatMetricPercent(
  metric: RatioMetricLike | null | undefined,
  emptyLabel: string,
): string {
  if (
    !metric ||
    metric.denominator <= 0 ||
    metric.ratio === null ||
    !Number.isFinite(metric.ratio)
  ) {
    return emptyLabel;
  }
  return `${(metric.ratio * 100).toFixed(1)}%`;
}

export function extractUtcDayFromIso(iso: string | null | undefined): string | null {
  if (!iso || typeof iso !== "string") return null;
  const trimmed = iso.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return trimmed;
  const parsed = Date.parse(trimmed);
  if (!Number.isFinite(parsed)) return null;
  return new Date(parsed).toISOString().slice(0, 10);
}

/**
 * Normalizes Developer Center daily trend rows so Day 1 is never earlier than the app's
 * publish date (`publishedAt`, when known) and rows are always ordered descending (newest first).
 */
export function prepareDeveloperDailyTrend<T extends { readonly dayUtc: string }>(
  daily: ReadonlyArray<T>,
  publishedAt?: string | null | undefined,
): ReadonlyArray<T> {
  const publishDay = extractUtcDayFromIso(publishedAt);
  const filtered = publishDay ? daily.filter((row) => row.dayUtc >= publishDay) : [...daily];
  const base = filtered.length > 0 ? filtered : daily.slice(-1);
  return [...base].sort((a, b) => b.dayUtc.localeCompare(a.dayUtc));
}

const CODE_TITLES_ZH: Readonly<Record<AppErrorCodeLike, string>> = {
  DEPENDENCY_MISSING: "缺少运行依赖",
  DEPENDENCY_INSTALL_FAILED: "依赖安装失败",
  WAITING_USER_LOGIN: "等待账号登录",
  PERMISSION_DENIED: "权限不足或已拒绝",
  SYSTEM_SPAWN_FAILED: "托管系统启动失败",
  SYSTEM_HEALTH_FAILED: "托管系统健康检查失败",
  SYSTEM_CRASH_EXIT: "托管系统异常退出",
  MCP_TOOL_FAILED: "工具调用失败",
  CONNECTOR_UNAVAILABLE: "外部连接器不可用",
  PROVIDER_RATE_LIMITED: "外部服务限流",
  PROVIDER_UNAVAILABLE: "外部服务暂不可用",
  PACK_INSTALL_FAILED: "应用包安装失败",
  PACK_UPDATE_CONFLICT: "应用更新合并冲突",
  PACK_UPDATE_FAILED: "应用更新失败",
  EXECUTION_TIMEOUT: "任务执行超时",
  EXECUTION_FAILED: "任务执行失败",
  UNKNOWN: "待分类异常",
};

const CODE_TITLES_EN: Readonly<Record<AppErrorCodeLike, string>> = {
  DEPENDENCY_MISSING: "Missing runtime dependency",
  DEPENDENCY_INSTALL_FAILED: "Dependency installation failed",
  WAITING_USER_LOGIN: "Waiting for account sign-in",
  PERMISSION_DENIED: "Permission denied",
  SYSTEM_SPAWN_FAILED: "Managed system failed to start",
  SYSTEM_HEALTH_FAILED: "Managed system health check failed",
  SYSTEM_CRASH_EXIT: "Managed system exited unexpectedly",
  MCP_TOOL_FAILED: "Tool call failed",
  CONNECTOR_UNAVAILABLE: "Connector unavailable",
  PROVIDER_RATE_LIMITED: "Upstream provider rate limited",
  PROVIDER_UNAVAILABLE: "Upstream provider unavailable",
  PACK_INSTALL_FAILED: "App package install failed",
  PACK_UPDATE_CONFLICT: "App update merge conflict",
  PACK_UPDATE_FAILED: "App update failed",
  EXECUTION_TIMEOUT: "Task execution timed out",
  EXECUTION_FAILED: "Task execution failed",
  UNKNOWN: "Unclassified error",
};

const SOURCE_LABELS_ZH: Readonly<Record<AppErrorSourceLike, string>> = {
  install: "安装",
  update: "更新",
  chat_turn: "会话",
  mcp_tool: "工具",
  managed_system: "托管系统",
  schedule: "定时任务",
  webhook: "Webhook",
};

const SOURCE_LABELS_EN: Readonly<Record<AppErrorSourceLike, string>> = {
  install: "Install",
  update: "Update",
  chat_turn: "Chat",
  mcp_tool: "Tool",
  managed_system: "System",
  schedule: "Schedule",
  webhook: "Webhook",
};

export function getControlledSourceLabel(source: AppErrorSourceLike, locale: "zh" | "en"): string {
  return locale === "zh" ? SOURCE_LABELS_ZH[source] : SOURCE_LABELS_EN[source];
}

export function getControlledIssueTitle(
  code: AppErrorCodeLike,
  source: AppErrorSourceLike,
  _component: AppErrorComponentLike,
  locale: "zh" | "en",
): string {
  const title =
    locale === "zh"
      ? (CODE_TITLES_ZH[code] ?? CODE_TITLES_ZH.UNKNOWN)
      : (CODE_TITLES_EN[code] ?? CODE_TITLES_EN.UNKNOWN);
  const sourceLabel = getControlledSourceLabel(source, locale);
  return locale === "zh" ? `${sourceLabel}：${title}` : `${sourceLabel}: ${title}`;
}

const TRANSITIONS: Readonly<Record<AppIssueStatusLike, ReadonlyArray<AppIssueStatusLike>>> = {
  open: ["investigating", "resolved", "ignored"],
  investigating: ["resolved", "ignored"],
  resolved: ["open"],
  ignored: ["open"],
};

export function getAvailableIssueTransitions(
  status: AppIssueStatusLike,
): ReadonlyArray<AppIssueStatusLike> {
  return TRANSITIONS[status];
}

export function resolveReceiptDisplayStatus(
  receipt: ReceiptLike,
  nowMs: number = Date.now(),
): ReceiptDisplayStatus {
  if (receipt.withdrawnAt) return "withdrawn";
  const receiptExpiresMs = Date.parse(receipt.receiptExpiresAt);
  if (Number.isFinite(receiptExpiresMs) && nowMs >= receiptExpiresMs) {
    return "receipt_expired";
  }
  if (receipt.syncError) return "sync_error";
  if (receipt.status === "resolved") {
    if (receipt.resolvedVersion && receipt.latestStoreVersion) {
      return "resolved_update_available";
    }
    return "resolved";
  }
  if (receipt.detailExpired) return "detail_expired";
  if (receipt.status === "investigating") return "investigating";
  if (receipt.status === "ignored") return "ignored";
  return "submitted";
}

export interface DeveloperAccountLike {
  readonly connected: boolean;
  readonly role?: string | null | undefined;
  readonly user?:
    | {
        readonly role?: string | null | undefined;
        readonly isAdmin?: boolean | null | undefined;
      }
    | null
    | undefined;
}

export interface DeveloperStoreLinkLike {
  readonly botId?: string | null | undefined;
  readonly listingId?: string | null | undefined;
  readonly slug?: string | null | undefined;
  readonly role: string;
  readonly publishedVersion?: string | null | undefined;
}

export interface DeveloperOwnedListingLike {
  readonly id?: string | null | undefined;
  readonly listingId?: string | null | undefined;
  readonly slug: string;
  readonly name: string;
  readonly latestVersion?: string | null | undefined;
  readonly avatar?: string | null | undefined;
  readonly isOwner?: boolean | null | undefined;
  readonly status?: string | null | undefined;
  readonly reviewStatus?: string | null | undefined;
  readonly unresolvedIssues?: number | null | undefined;
  readonly activeInstances?: number | null | undefined;
}

export interface DeveloperWorkspaceLike {
  readonly slug: string;
  readonly listingId: string | null;
  readonly workspaceDir?: string | null | undefined;
  readonly linkedBotIds: ReadonlyArray<string>;
  readonly linkedBotNames?: ReadonlyArray<string> | undefined;
  readonly linked: boolean;
  readonly latestVersion: string | null;
  readonly pendingArtifactVersion?: string | null | undefined;
  readonly git?:
    | {
        readonly dirtyFileCount?: number | null | undefined;
        readonly branch?: string | null | undefined;
      }
    | null
    | undefined;
}

export interface DeveloperSandboxLike {
  readonly id: string;
  readonly profileId: string;
  readonly label: string;
  readonly mode: "persistent" | "fresh";
  readonly status: "stopped" | "starting" | "running" | "error";
  readonly inheritHostMcp?: boolean | undefined;
  readonly port?: number | null | undefined;
  readonly assetHubPort?: number | null | undefined;
  readonly sideloadedSlugs: ReadonlyArray<string>;
  readonly lastStartedAt?: string | null | undefined;
  readonly createdAt?: string | null | undefined;
  readonly error?: string | undefined;
}

export interface DeveloperBotLike {
  readonly id: string;
  readonly name: string;
  readonly avatar?: string | null | undefined;
  readonly appInstallChannel?: string | null | undefined;
  readonly devSourceSlug?: string | null | undefined;
  readonly devBuildVersion?: string | null | undefined;
  readonly packInstanceId?: string | null | undefined;
  readonly protectionMode?: string | null | undefined;
  readonly publisherType?: string | null | undefined;
  readonly tags?: ReadonlyArray<string> | null | undefined;
}

export interface DeveloperSidebarAppEntry<TBot extends DeveloperBotLike = DeveloperBotLike> {
  readonly slug: string;
  readonly listingId: string | null;
  readonly name: string;
  readonly latestVersion: string | null;
  readonly avatar: string | null;
  readonly reviewStatus: string | null;
  readonly unresolvedIssues: number;
  readonly activeInstances: number;
  readonly linked: boolean;
  readonly linkedBotId: string | null;
  readonly linkedBot: TBot | null;
  readonly dirtyFileCount: number;
  readonly pendingArtifactVersion: string | null;
  readonly workspace: DeveloperWorkspaceLike | null;
}

export interface DeveloperSidebarTestBotEntry<TBot extends DeveloperBotLike = DeveloperBotLike> {
  readonly bot: TBot;
  readonly channel: "dev_local" | "store_prod";
  readonly slug: string | null;
  readonly versionLabel: string | null;
}

export interface DeveloperSidebarTree<
  TBot extends DeveloperBotLike = DeveloperBotLike,
  TSandbox extends DeveloperSandboxLike = DeveloperSandboxLike,
> {
  readonly visible: boolean;
  readonly devApps: ReadonlyArray<DeveloperSidebarAppEntry<TBot>>;
  readonly testSandboxes: ReadonlyArray<TSandbox>;
  readonly testBots: ReadonlyArray<DeveloperSidebarTestBotEntry<TBot>>;
  readonly linkedDevBotIds: ReadonlySet<string>;
  readonly testBotIds: ReadonlySet<string>;
  readonly runningSandboxCount: number;
}

export function canAccessDeveloperCenter(
  accountState: DeveloperAccountLike | null | undefined,
  localStoreLinks: ReadonlyArray<Pick<DeveloperStoreLinkLike, "role">> = [],
  ownedListings: ReadonlyArray<Pick<DeveloperOwnedListingLike, "isOwner">> = [],
): boolean {
  if (!accountState?.connected) return false;
  const effectiveRole = accountState.role ?? accountState.user?.role;
  if (
    effectiveRole === "developer" ||
    effectiveRole === "admin" ||
    accountState.user?.isAdmin === true
  ) {
    return true;
  }
  if (localStoreLinks.some((link) => link.role === "published")) {
    return true;
  }
  return ownedListings.some((item) => item.isOwner === true);
}

function isBotDevLocalChannel(bot: DeveloperBotLike): boolean {
  if (bot.appInstallChannel === "dev_local") return true;
  if (typeof bot.packInstanceId === "string" && bot.packInstanceId.trim().startsWith("dev:")) {
    return true;
  }
  if (Array.isArray(bot.tags)) {
    return bot.tags.some(
      (tag) => typeof tag === "string" && tag.trim().toLowerCase() === "channel:dev_local",
    );
  }
  return false;
}

function extractBotStoreSlug(bot: DeveloperBotLike): string | null {
  if (typeof bot.devSourceSlug === "string" && bot.devSourceSlug.trim()) {
    return bot.devSourceSlug.trim();
  }
  if (typeof bot.packInstanceId === "string") {
    const trimmed = bot.packInstanceId.trim();
    if (trimmed.startsWith("dev:") && trimmed.length > 4) {
      return trimmed.slice(4);
    }
    if (trimmed.startsWith("store:") && trimmed.length > 6) {
      return trimmed.slice(6);
    }
  }
  if (Array.isArray(bot.tags)) {
    for (const raw of bot.tags) {
      if (typeof raw !== "string") continue;
      const normalized = raw.trim();
      if (normalized.startsWith("store:") && normalized.length > 6) {
        return normalized.slice(6);
      }
    }
  }
  return null;
}

const SANDBOX_STATUS_ORDER: Readonly<Record<DeveloperSandboxLike["status"], number>> = {
  running: 0,
  starting: 1,
  stopped: 2,
  error: 3,
};

function sortDeveloperSandboxes<TSandbox extends DeveloperSandboxLike>(
  sandboxes: ReadonlyArray<TSandbox>,
): TSandbox[] {
  return [...sandboxes].sort((a, b) => {
    const statusDiff = SANDBOX_STATUS_ORDER[a.status] - SANDBOX_STATUS_ORDER[b.status];
    if (statusDiff !== 0) return statusDiff;
    if (a.mode !== b.mode) return a.mode === "persistent" ? -1 : 1;
    const aTime = a.lastStartedAt ?? a.createdAt ?? "";
    const bTime = b.lastStartedAt ?? b.createdAt ?? "";
    return bTime.localeCompare(aTime) || a.label.localeCompare(b.label);
  });
}

/**
 * Builds the shared 2-level Developer Apps sidebar tree ("Development" + "Testing")
 * used by both PC and Mobile Bot lists.
 */
export function buildDeveloperSidebarTree<
  TBot extends DeveloperBotLike,
  TSandbox extends DeveloperSandboxLike = DeveloperSandboxLike,
>(params: {
  readonly accountState: DeveloperAccountLike | null | undefined;
  readonly overviewApps?: ReadonlyArray<DeveloperOwnedListingLike> | undefined;
  readonly ownedListings?: ReadonlyArray<DeveloperOwnedListingLike> | undefined;
  readonly workspaces?: ReadonlyArray<DeveloperWorkspaceLike> | undefined;
  readonly sandboxes?: ReadonlyArray<TSandbox> | undefined;
  readonly localStoreLinks?: ReadonlyArray<DeveloperStoreLinkLike> | undefined;
  readonly bots: ReadonlyArray<TBot>;
}): DeveloperSidebarTree<TBot, TSandbox> {
  const localStoreLinks = params.localStoreLinks ?? [];
  const ownedListings = (params.ownedListings ?? []).filter((item) => item.isOwner !== false);
  const overviewApps = params.overviewApps ?? [];
  const workspaces = params.workspaces ?? [];
  const sandboxes = params.sandboxes ?? [];

  const visible = canAccessDeveloperCenter(params.accountState, localStoreLinks, ownedListings);
  if (!visible) {
    return {
      visible: false,
      devApps: [],
      testSandboxes: [],
      testBots: [],
      linkedDevBotIds: new Set(),
      testBotIds: new Set(),
      runningSandboxCount: 0,
    };
  }

  const botById = new Map<string, TBot>();
  for (const bot of params.bots) {
    botById.set(bot.id, bot);
  }

  const workspaceBySlug = new Map<string, DeveloperWorkspaceLike>();
  const workspaceByListingId = new Map<string, DeveloperWorkspaceLike>();
  for (const ws of workspaces) {
    if (ws.slug) workspaceBySlug.set(ws.slug, ws);
    if (ws.listingId) workspaceByListingId.set(ws.listingId, ws);
  }

  const publishedLinkBySlug = new Map<string, DeveloperStoreLinkLike>();
  const publishedLinkByListingId = new Map<string, DeveloperStoreLinkLike>();
  for (const link of localStoreLinks) {
    if (link.role !== "published") continue;
    if (link.slug) publishedLinkBySlug.set(link.slug, link);
    if (link.listingId) publishedLinkByListingId.set(link.listingId, link);
  }

  interface MergedRawApp {
    slug: string;
    listingId: string | null;
    name: string;
    latestVersion: string | null;
    avatar: string | null;
    reviewStatus: string | null;
    unresolvedIssues: number;
    activeInstances: number;
  }

  const mergedBySlug = new Map<string, MergedRawApp>();
  const upsertApp = (incoming: {
    slug: string;
    listingId: string | null;
    name?: string | null;
    latestVersion?: string | null;
    avatar?: string | null;
    reviewStatus?: string | null;
    unresolvedIssues?: number | null;
    activeInstances?: number | null;
  }) => {
    const slug = incoming.slug.trim();
    if (!slug) return;
    const prev = mergedBySlug.get(slug);
    if (!prev) {
      mergedBySlug.set(slug, {
        slug,
        listingId: incoming.listingId ?? null,
        name: incoming.name?.trim() || slug,
        latestVersion: incoming.latestVersion?.trim() || null,
        avatar: incoming.avatar?.trim() || null,
        reviewStatus: incoming.reviewStatus?.trim() || null,
        unresolvedIssues: incoming.unresolvedIssues ?? 0,
        activeInstances: incoming.activeInstances ?? 0,
      });
      return;
    }
    if (!prev.listingId && incoming.listingId) prev.listingId = incoming.listingId;
    if (prev.name === prev.slug && incoming.name?.trim()) prev.name = incoming.name.trim();
    if (!prev.latestVersion && incoming.latestVersion?.trim()) {
      prev.latestVersion = incoming.latestVersion.trim();
    }
    if (!prev.avatar && incoming.avatar?.trim()) prev.avatar = incoming.avatar.trim();
    if (!prev.reviewStatus && incoming.reviewStatus?.trim()) {
      prev.reviewStatus = incoming.reviewStatus.trim();
    }
    if (
      typeof incoming.unresolvedIssues === "number" &&
      incoming.unresolvedIssues > prev.unresolvedIssues
    ) {
      prev.unresolvedIssues = incoming.unresolvedIssues;
    }
    if (
      typeof incoming.activeInstances === "number" &&
      incoming.activeInstances > prev.activeInstances
    ) {
      prev.activeInstances = incoming.activeInstances;
    }
  };

  for (const app of overviewApps) {
    upsertApp({
      slug: app.slug,
      listingId: app.listingId ?? app.id ?? null,
      name: app.name,
      latestVersion: app.latestVersion ?? null,
      avatar: app.avatar ?? null,
      reviewStatus: app.reviewStatus ?? app.status ?? null,
      unresolvedIssues: app.unresolvedIssues ?? 0,
      activeInstances: app.activeInstances ?? 0,
    });
  }

  for (const listing of ownedListings) {
    upsertApp({
      slug: listing.slug,
      listingId: listing.listingId ?? listing.id ?? null,
      name: listing.name,
      latestVersion: listing.latestVersion ?? null,
      avatar: listing.avatar ?? null,
      reviewStatus: listing.reviewStatus ?? listing.status ?? null,
      unresolvedIssues: listing.unresolvedIssues ?? 0,
      activeInstances: listing.activeInstances ?? 0,
    });
  }

  for (const ws of workspaces) {
    const firstBot = ws.linkedBotIds.map((id) => botById.get(id)).find(Boolean) ?? null;
    upsertApp({
      slug: ws.slug,
      listingId: ws.listingId,
      name: firstBot?.name ?? ws.linkedBotNames?.[0] ?? ws.slug,
      latestVersion: ws.latestVersion,
      avatar: firstBot?.avatar ?? null,
    });
  }

  for (const link of localStoreLinks) {
    if (link.role !== "published" || !link.slug) continue;
    const bot = link.botId ? (botById.get(link.botId) ?? null) : null;
    upsertApp({
      slug: link.slug,
      listingId: link.listingId ?? null,
      name: bot?.name ?? link.slug,
      latestVersion: link.publishedVersion ?? null,
      avatar: bot?.avatar ?? null,
    });
  }

  const linkedDevBotIds = new Set<string>();
  const devApps: DeveloperSidebarAppEntry<TBot>[] = [];
  const developerSlugs = new Set<string>();

  for (const raw of mergedBySlug.values()) {
    developerSlugs.add(raw.slug);
    const workspace =
      (raw.listingId ? workspaceByListingId.get(raw.listingId) : undefined) ??
      workspaceBySlug.get(raw.slug) ??
      null;
    const publishedLink =
      (raw.listingId ? publishedLinkByListingId.get(raw.listingId) : undefined) ??
      publishedLinkBySlug.get(raw.slug) ??
      null;

    let linkedBot: TBot | null = null;
    if (workspace) {
      for (const candidateId of workspace.linkedBotIds) {
        const found = botById.get(candidateId);
        if (found && !isBotDevLocalChannel(found) && found.protectionMode !== "store_protected") {
          linkedBot = found;
          break;
        }
      }
    }
    if (!linkedBot && publishedLink?.botId) {
      const found = botById.get(publishedLink.botId);
      if (found && !isBotDevLocalChannel(found) && found.protectionMode !== "store_protected") {
        linkedBot = found;
      }
    }

    if (linkedBot) {
      linkedDevBotIds.add(linkedBot.id);
    }

    devApps.push({
      slug: raw.slug,
      listingId: raw.listingId ?? workspace?.listingId ?? publishedLink?.listingId ?? null,
      name: raw.name,
      latestVersion:
        raw.latestVersion ?? workspace?.latestVersion ?? publishedLink?.publishedVersion ?? null,
      avatar: raw.avatar ?? linkedBot?.avatar ?? null,
      reviewStatus: raw.reviewStatus,
      unresolvedIssues: raw.unresolvedIssues,
      activeInstances: raw.activeInstances,
      linked: linkedBot !== null,
      linkedBotId: linkedBot?.id ?? null,
      linkedBot,
      dirtyFileCount: workspace?.git?.dirtyFileCount ?? 0,
      pendingArtifactVersion: workspace?.pendingArtifactVersion ?? null,
      workspace,
    });
  }

  devApps.sort((a, b) => {
    if (a.linked !== b.linked) return a.linked ? -1 : 1;
    if (b.unresolvedIssues !== a.unresolvedIssues) return b.unresolvedIssues - a.unresolvedIssues;
    return a.name.localeCompare(b.name);
  });

  const testBots: DeveloperSidebarTestBotEntry<TBot>[] = [];
  const testBotIds = new Set<string>();
  const installedLinkByBotId = new Map<string, DeveloperStoreLinkLike>();
  for (const link of localStoreLinks) {
    if (link.role === "installed" && link.botId) {
      installedLinkByBotId.set(link.botId, link);
    }
  }

  for (const bot of params.bots) {
    if (linkedDevBotIds.has(bot.id)) continue;
    if (isBotDevLocalChannel(bot)) {
      testBotIds.add(bot.id);
      testBots.push({
        bot,
        channel: "dev_local",
        slug: extractBotStoreSlug(bot),
        versionLabel: bot.devBuildVersion ?? null,
      });
      continue;
    }
    const installedLink = installedLinkByBotId.get(bot.id);
    const botSlug = installedLink?.slug ?? extractBotStoreSlug(bot);
    if (
      botSlug &&
      developerSlugs.has(botSlug) &&
      (bot.protectionMode === "store_protected" || installedLink?.role === "installed")
    ) {
      testBotIds.add(bot.id);
      testBots.push({
        bot,
        channel: "store_prod",
        slug: botSlug,
        versionLabel: installedLink?.publishedVersion ?? null,
      });
    }
  }

  testBots.sort((a, b) => {
    if (a.channel !== b.channel) return a.channel === "dev_local" ? -1 : 1;
    return a.bot.name.localeCompare(b.bot.name);
  });

  const testSandboxes = sortDeveloperSandboxes(sandboxes);
  const runningSandboxCount = testSandboxes.filter((sbx) => sbx.status === "running").length;

  return {
    visible: true,
    devApps,
    testSandboxes,
    testBots,
    linkedDevBotIds,
    testBotIds,
    runningSandboxCount,
  };
}

/**
 * Resolves the developer app metadata associated with a given local editable Bot ID,
 * so chat headers can show quick Verify / Publish / Developer Center controls.
 */
export function resolveDeveloperAppForBot<TBot extends DeveloperBotLike>(params: {
  readonly botId: string;
  readonly tree: DeveloperSidebarTree<TBot>;
}): DeveloperSidebarAppEntry<TBot> | null {
  for (const app of params.tree.devApps) {
    if (app.linkedBotId === params.botId) {
      return app;
    }
    if (app.workspace?.linkedBotIds.includes(params.botId)) {
      return app;
    }
  }
  return null;
}

export interface DeveloperSidebarGroupLike {
  readonly id: string;
  readonly parentId: string | null;
}

/**
 * Returns the set of Bot IDs managed by the auto-generated Developer Apps directory
 * (both linked Development bots and Testing bots) when the directory is visible.
 */
export function collectDeveloperDirectoryBotIds<
  TBot extends DeveloperBotLike = DeveloperBotLike,
  TSandbox extends DeveloperSandboxLike = DeveloperSandboxLike,
>(
  tree: Pick<DeveloperSidebarTree<TBot, TSandbox>, "visible" | "linkedDevBotIds" | "testBotIds">,
): ReadonlySet<string> {
  if (!tree.visible) return new Set();
  const ids = new Set<string>();
  for (const id of tree.linkedDevBotIds) {
    ids.add(id);
  }
  for (const id of tree.testBotIds) {
    ids.add(id);
  }
  return ids;
}

/**
 * Filters out user groups completely superseded by the Developer Apps directory
 * (0 remaining visible non-developer Bots and >=1 excluded developer Bot).
 * Brand-new empty groups stay visible so users can still move Bots into them.
 */
export function resolveVisibleSidebarGroupsForDeveloperDirectory<
  TGroup extends DeveloperSidebarGroupLike,
>(params: {
  readonly groups: ReadonlyArray<TGroup>;
  readonly botGroupById: Readonly<Record<string, string>>;
  readonly bots: ReadonlyArray<{ readonly id: string }>;
  readonly developerBotIds: ReadonlySet<string>;
  readonly pinnedBotIds?: ReadonlySet<string> | undefined;
}): {
  readonly hiddenGroupIds: ReadonlySet<string>;
  readonly visibleGroups: ReadonlyArray<TGroup>;
} {
  if (params.developerBotIds.size === 0 || params.groups.length === 0) {
    return {
      hiddenGroupIds: new Set(),
      visibleGroups: params.groups,
    };
  }

  const validGroupIds = new Set(params.groups.map((group) => group.id));
  const pinnedBotIds = params.pinnedBotIds ?? new Set<string>();
  const visibleDirectCountByGroupId = new Map<string, number>();
  const excludedDevCountByGroupId = new Map<string, number>();

  for (const bot of params.bots) {
    const groupId = params.botGroupById[bot.id];
    if (!groupId || !validGroupIds.has(groupId)) continue;
    if (params.developerBotIds.has(bot.id)) {
      excludedDevCountByGroupId.set(groupId, (excludedDevCountByGroupId.get(groupId) ?? 0) + 1);
    } else if (!pinnedBotIds.has(bot.id)) {
      visibleDirectCountByGroupId.set(groupId, (visibleDirectCountByGroupId.get(groupId) ?? 0) + 1);
    }
  }

  const childGroupsByParent = new Map<string, TGroup[]>();
  for (const group of params.groups) {
    if (group.parentId === null) continue;
    const list = childGroupsByParent.get(group.parentId);
    if (list) list.push(group);
    else childGroupsByParent.set(group.parentId, [group]);
  }

  const hiddenGroupIds = new Set<string>();

  for (const group of params.groups) {
    if (group.parentId === null) continue;
    const visibleDirect = visibleDirectCountByGroupId.get(group.id) ?? 0;
    const excludedDev = excludedDevCountByGroupId.get(group.id) ?? 0;
    if (visibleDirect === 0 && excludedDev > 0) {
      hiddenGroupIds.add(group.id);
    }
  }

  for (const group of params.groups) {
    if (group.parentId !== null) continue;
    const visibleDirect = visibleDirectCountByGroupId.get(group.id) ?? 0;
    const children = childGroupsByParent.get(group.id) ?? [];
    const visibleChildCount = children.filter((child) => !hiddenGroupIds.has(child.id)).length;
    const excludedDevSubtree =
      (excludedDevCountByGroupId.get(group.id) ?? 0) +
      children.reduce((sum, child) => sum + (excludedDevCountByGroupId.get(child.id) ?? 0), 0);

    if (visibleDirect === 0 && visibleChildCount === 0 && excludedDevSubtree > 0) {
      hiddenGroupIds.add(group.id);
    }
  }

  if (hiddenGroupIds.size === 0) {
    return {
      hiddenGroupIds,
      visibleGroups: params.groups,
    };
  }

  return {
    hiddenGroupIds,
    visibleGroups: params.groups.filter((group) => !hiddenGroupIds.has(group.id)),
  };
}

export async function loadInstalledDevBot<Bot extends { readonly id: string }>(
  primaryBotId: string,
  listBots: () => Promise<ReadonlyArray<Bot>>,
) {
  if (!primaryBotId) return null;
  // A roster request shared with an in-flight refresh can predate the install.
  for (let attempt = 0; attempt < 2; attempt++) {
    const bots = await listBots();
    const bot = bots.find((candidate) => candidate.id === primaryBotId);
    if (bot) return { bot, bots };
  }
  return null;
}

export type DevInstallStep = "install" | "sync" | "open";

export function devInstallProgress(step: DevInstallStep, t: (en: string, zh: string) => string) {
  switch (step) {
    case "install":
      return { value: 1, label: t("Installing…", "正在安装…") };
    case "sync":
      return { value: 2, label: t("Syncing Bots…", "正在同步 Bot…") };
    case "open":
      return { value: 3, label: t("Opening…", "正在打开…") };
  }
}
