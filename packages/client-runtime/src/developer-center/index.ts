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

export function canAccessDeveloperCenter(
  accountState:
    | {
        readonly connected: boolean;
        readonly role?: string | null | undefined;
      }
    | null
    | undefined,
  localStoreLinks: ReadonlyArray<{ readonly role: string }>,
): boolean {
  if (!accountState?.connected) return false;
  if (accountState.role === "developer" || accountState.role === "admin") return true;
  return localStoreLinks.some((link) => link.role === "published");
}
