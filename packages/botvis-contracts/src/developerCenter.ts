export const DEV_CENTER_PROTOCOL_VERSION = 1 as const;
export const DEV_CENTER_MAX_EVENT_BATCH_SIZE = 50 as const;
export const DEV_CENTER_MAX_REQUEST_BYTES = 65_536 as const;
export const DEV_CENTER_MAX_LOG_TAIL_BYTES = 16_384 as const;
export const DEV_CENTER_MAX_LOG_TAIL_LINES = 80 as const;
export const DEV_CENTER_MAX_USER_NOTE_CHARS = 500 as const;
export const DEV_CENTER_MIN_SAMPLE_INSTANCES = 5 as const;

export const APP_EVENT_KINDS = [
  "instance_observed",
  "lifecycle_result",
  "readiness_changed",
  "run_result",
  "system_start_result",
] as const;
export type AppEventKind = (typeof APP_EVENT_KINDS)[number];

export const APP_LIFECYCLE_OPERATIONS = ["install", "update", "rollback", "uninstall"] as const;
export type AppLifecycleOperation = (typeof APP_LIFECYCLE_OPERATIONS)[number];

export const APP_EVENT_OUTCOMES = ["ok", "failed", "cancelled", "blocked"] as const;
export type AppEventOutcome = (typeof APP_EVENT_OUTCOMES)[number];

export const APP_READINESS_STATES = [
  "checking",
  "missing_dependency",
  "waiting_login",
  "waiting_permission",
  "system_unhealthy",
  "ready",
  "unknown",
] as const;
export type AppReadinessState = (typeof APP_READINESS_STATES)[number];

export const APP_RUN_TRIGGERS = ["interactive", "schedule", "webhook"] as const;
export type AppRunTrigger = (typeof APP_RUN_TRIGGERS)[number];

export const APP_ERROR_SOURCES = [
  "install",
  "update",
  "chat_turn",
  "mcp_tool",
  "managed_system",
  "schedule",
  "webhook",
] as const;
export type AppErrorSource = (typeof APP_ERROR_SOURCES)[number];

export const APP_ERROR_COMPONENTS = [
  "runtime",
  "dependency",
  "connector",
  "managed_system",
  "auth",
  "provider",
  "storage",
  "unknown",
] as const;
export type AppErrorComponent = (typeof APP_ERROR_COMPONENTS)[number];

export const APP_ERROR_CATEGORIES = [
  "app",
  "platform",
  "provider",
  "environment",
  "action_required",
  "unknown",
] as const;
export type AppErrorCategory = (typeof APP_ERROR_CATEGORIES)[number];

export const APP_ERROR_CODES = [
  "DEPENDENCY_MISSING",
  "DEPENDENCY_INSTALL_FAILED",
  "WAITING_USER_LOGIN",
  "PERMISSION_DENIED",
  "SYSTEM_SPAWN_FAILED",
  "SYSTEM_HEALTH_FAILED",
  "SYSTEM_CRASH_EXIT",
  "MCP_TOOL_FAILED",
  "CONNECTOR_UNAVAILABLE",
  "PROVIDER_RATE_LIMITED",
  "PROVIDER_UNAVAILABLE",
  "PACK_INSTALL_FAILED",
  "PACK_UPDATE_CONFLICT",
  "PACK_UPDATE_FAILED",
  "EXECUTION_TIMEOUT",
  "EXECUTION_FAILED",
  "UNKNOWN",
] as const;
export type AppErrorCode = (typeof APP_ERROR_CODES)[number];

export const APP_ISSUE_SEVERITIES = ["critical", "error", "warning", "info"] as const;
export type AppIssueSeverity = (typeof APP_ISSUE_SEVERITIES)[number];

export const APP_ISSUE_STATUSES = ["open", "investigating", "resolved", "ignored"] as const;
export type AppIssueStatus = (typeof APP_ISSUE_STATUSES)[number];

export const APP_OS_VALUES = ["darwin", "win32", "linux", "other"] as const;
export type AppOsValue = (typeof APP_OS_VALUES)[number];

export const APP_ARCH_VALUES = ["arm64", "x64", "other"] as const;
export type AppArchValue = (typeof APP_ARCH_VALUES)[number];

export const APP_ANALYTICS_RANGES = ["7d", "30d", "90d"] as const;
export type AppAnalyticsRange = (typeof APP_ANALYTICS_RANGES)[number];

export const CONTROLLED_DEPENDENCY_NAMES = [
  "node",
  "npm",
  "pnpm",
  "bun",
  "python",
  "uv",
  "ffmpeg",
  "git",
  "docker",
  "ego-browser",
  "playwright",
  "other",
] as const;
export type ControlledDependencyName = (typeof CONTROLLED_DEPENDENCY_NAMES)[number];

export const DEPENDENCY_HEALTH_STATES = ["ready", "missing", "outdated", "unknown"] as const;
export type DependencyHealthState = (typeof DEPENDENCY_HEALTH_STATES)[number];

export const ISSUE_RESOLUTION_CODES = [
  "fixed_in_version",
  "config_or_upstream_resolved",
  "cannot_reproduce",
  "working_as_intended",
] as const;
export type IssueResolutionCode = (typeof ISSUE_RESOLUTION_CODES)[number];

export interface DiagnosticDependencyItem {
  readonly name: ControlledDependencyName;
  readonly state: DependencyHealthState;
  readonly version?: string | undefined;
}

export interface BotStoreDeveloperCenterMeta {
  readonly protocolVersions: readonly [1];
  readonly recipientRevision: string;
  readonly capabilities: {
    readonly events: boolean;
    readonly diagnostics: boolean;
    readonly developerRead: boolean;
  };
}

export interface AppEventBase {
  readonly eventId: string;
  readonly sequence: number;
  readonly occurredAt: string;
  readonly appVersion: string;
  readonly os?: AppOsValue | undefined;
}

export type AppEventInput =
  | (AppEventBase & {
      readonly kind: "instance_observed";
      readonly instanceKey: string;
    })
  | (AppEventBase & {
      readonly kind: "lifecycle_result";
      readonly instanceKey?: string | undefined;
      readonly operation: AppLifecycleOperation;
      readonly attemptId: string;
      readonly outcome: AppEventOutcome;
      readonly fromVersion?: string | undefined;
      readonly targetVersion?: string | undefined;
      readonly source?: AppErrorSource | undefined;
      readonly code?: AppErrorCode | undefined;
      readonly durationMs?: number | undefined;
    })
  | (AppEventBase & {
      readonly kind: "readiness_changed";
      readonly instanceKey: string;
      readonly state: AppReadinessState;
      readonly code?: AppErrorCode | undefined;
    })
  | (AppEventBase & {
      readonly kind: "run_result";
      readonly instanceKey: string;
      readonly runId: string;
      readonly trigger: AppRunTrigger;
      readonly outcome: AppEventOutcome;
      readonly isFirstRun?: boolean | undefined;
      readonly source?: AppErrorSource | undefined;
      readonly code?: AppErrorCode | undefined;
      readonly durationMs?: number | undefined;
    })
  | (AppEventBase & {
      readonly kind: "system_start_result";
      readonly instanceKey: string;
      readonly attemptId: string;
      readonly component: AppErrorComponent;
      readonly outcome: AppEventOutcome;
      readonly code?: AppErrorCode | undefined;
      readonly durationMs?: number | undefined;
    });

export interface AppDiagnosticSubmitPayload {
  readonly schemaVersion: 1;
  readonly submissionId: string;
  readonly recipientRevision: string;
  readonly appVersion: string;
  readonly botvisVersion: string;
  readonly occurredAt: string;
  readonly source: AppErrorSource;
  readonly component: AppErrorComponent;
  readonly category: AppErrorCategory;
  readonly code: AppErrorCode;
  readonly os: AppOsValue;
  readonly arch: AppArchValue;
  readonly dependencies?: ReadonlyArray<DiagnosticDependencyItem> | undefined;
  readonly userNote?: string | undefined;
  readonly logTail?: string | undefined;
}

export interface AppListingPrivacyEntry {
  readonly listingId: string;
  readonly slug: string;
  readonly appName: string;
  readonly version: string;
  readonly enabled: boolean;
  readonly consentEpoch: number;
  readonly pendingEventCount: number;
  readonly readinessState: AppReadinessState | null;
  readonly lastSyncedAt: string | null;
  readonly lastError: string | null;
}

export interface AppTelemetryPrivacyState {
  readonly globalTelemetryEnabled: boolean;
  readonly orgPolicyDisabled: boolean;
  readonly disabledReason: string | null;
  readonly environmentLabel: string;
  readonly totalPendingEvents: number;
  readonly droppedEventCount: number;
  readonly lastFlushAt: string | null;
  readonly listings: ReadonlyArray<AppListingPrivacyEntry>;
}

export interface AppDiagnosticIncidentSummary {
  readonly incidentRef: string | null;
  readonly canReportToDeveloper: boolean;
  readonly disallowReason: string | null;
  readonly listingId: string | null;
  readonly slug: string | null;
  readonly appName: string | null;
  readonly appVersion: string | null;
  readonly source: AppErrorSource | null;
  readonly component: AppErrorComponent | null;
  readonly category: AppErrorCategory;
  readonly code: AppErrorCode;
  readonly occurredAt: string | null;
  readonly hasLogBuffer: boolean;
  readonly hasDependencies: boolean;
  readonly recoveryAction:
    | "retry"
    | "check_dependencies"
    | "sign_in_account"
    | "restart_system"
    | "open_platform_feedback";
}

export interface AppDiagnosticPreviewSnapshot {
  readonly snapshotId: string;
  readonly submissionId: string;
  readonly listingId: string;
  readonly slug: string;
  readonly appName: string;
  readonly publisherName: string;
  readonly environmentLabel: string;
  readonly isRemoteEnvironment: boolean;
  readonly recipientRevision: string;
  readonly detailRetentionDays: number;
  readonly receiptRetentionDays: number;
  readonly payload: AppDiagnosticSubmitPayload;
  readonly includedFields: ReadonlyArray<string>;
  readonly omittedReasons: ReadonlyArray<string>;
  readonly byteLength: number;
  readonly maxByteLength: number;
  readonly expiresAt: string;
}

export type AppDiagnosticReceiptStatus = "open" | "investigating" | "resolved" | "ignored";

export interface AppDiagnosticReceiptRecord {
  readonly receiptRef: string;
  readonly reportId: string;
  readonly submissionId: string;
  readonly listingId: string;
  readonly slug: string;
  readonly appName: string;
  readonly appVersion: string;
  readonly source: AppErrorSource;
  readonly component: AppErrorComponent;
  readonly code: AppErrorCode;
  readonly status: AppDiagnosticReceiptStatus;
  readonly resolvedVersion: string | null;
  readonly resolutionCode: IssueResolutionCode | null;
  readonly latestStoreVersion: string | null;
  readonly detailExpired: boolean;
  readonly detailExpiresAt: string;
  readonly receiptExpiresAt: string;
  readonly withdrawnAt: string | null;
  readonly createdAt: string;
  readonly lastSyncedAt: string | null;
  readonly syncError: string | null;
}

export interface DeveloperCenterRatioMetric {
  readonly numerator: number;
  readonly denominator: number;
  readonly ratio: number | null;
}

export interface DeveloperAppOverviewItem {
  readonly listingId: string;
  readonly slug: string;
  readonly name: string;
  readonly latestVersion: string;
  readonly status: string;
  readonly reviewStatus: string;
  readonly publishedAt?: string | null | undefined;
  readonly historicalPullCount: number;
  readonly collectionStartedAt: string | null;
  readonly newInstalls: number;
  readonly installSuccess: DeveloperCenterRatioMetric;
  readonly activeInstances: number;
  readonly scheduledActiveInstances: number;
  readonly readinessRate: DeveloperCenterRatioMetric;
  readonly firstRunSuccess: DeveloperCenterRatioMetric;
  readonly interactiveFailureRate: DeveloperCenterRatioMetric;
  readonly reportsReceived: number;
  readonly unresolvedIssues: number;
  readonly hasManagedSystems: boolean;
}

export interface DeveloperOverviewResponse {
  readonly range: AppAnalyticsRange;
  readonly timezone: "UTC";
  readonly fromUtc: string;
  readonly toUtc: string;
  readonly asOf: string;
  readonly todayIncomplete: boolean;
  readonly coverage: "opted_in_instances";
  readonly collectionStartedAt: string | null;
  readonly totals: {
    readonly appCount: number;
    readonly newInstalls: number;
    readonly installSuccess: DeveloperCenterRatioMetric;
    readonly activeInstances: number;
    readonly scheduledActiveInstances: number;
    readonly interactiveFailureRate: DeveloperCenterRatioMetric;
    readonly reportsReceived: number;
    readonly unresolvedIssues: number;
  };
  readonly apps: ReadonlyArray<DeveloperAppOverviewItem>;
}

export interface DeveloperDailyMetricPoint {
  readonly dayUtc: string;
  readonly pulls?: number | undefined;
  readonly newInstalls: number;
  readonly installAttempts: number;
  readonly installOk: number;
  readonly installFailed: number;
  readonly updatesOk: number;
  readonly activeInstances: number;
  readonly scheduledActiveInstances: number;
  readonly interactiveOk: number;
  readonly interactiveFailed: number;
  readonly autoOk: number;
  readonly autoFailed: number;
  readonly systemStartOk: number;
  readonly systemStartFailed: number;
  readonly uninstalls: number;
  readonly reportsReceived: number;
}

export interface DeveloperVersionBreakdownItem {
  readonly version: string;
  readonly activeInstances: number;
  readonly share: number | null;
  readonly installSuccess: DeveloperCenterRatioMetric;
  readonly firstRunSuccess: DeveloperCenterRatioMetric;
  readonly interactiveFailureRate: DeveloperCenterRatioMetric;
  readonly systemStartFailure: DeveloperCenterRatioMetric;
  readonly reportsReceived: number;
  readonly reviewStatus: string | null;
}

export interface DeveloperFailureCodeBreakdown {
  readonly source: AppErrorSource | null;
  readonly code: AppErrorCode;
  readonly count: number;
}

export interface DeveloperAppAnalyticsResponse {
  readonly listingId: string;
  readonly slug: string;
  readonly name: string;
  readonly latestVersion: string;
  readonly range: AppAnalyticsRange;
  readonly timezone: "UTC";
  readonly fromUtc: string;
  readonly toUtc: string;
  readonly asOf: string;
  readonly todayIncomplete: boolean;
  readonly coverage: "opted_in_instances";
  readonly publishedAt?: string | null | undefined;
  readonly collectionStartedAt: string | null;
  readonly historicalPullCount: number;
  readonly hasManagedSystems: boolean;
  readonly newInstalls: number;
  readonly updatesOk: number;
  readonly rollbacksOk: number;
  readonly uninstalls: number;
  readonly installSuccess: DeveloperCenterRatioMetric;
  readonly installCancelled: number;
  readonly readinessRate: DeveloperCenterRatioMetric;
  readonly readinessBreakdown: Readonly<Record<AppReadinessState, number>>;
  readonly firstRunSuccess: DeveloperCenterRatioMetric;
  readonly awaitingFirstRunCount: number;
  readonly activeInstances: number;
  readonly dau: number;
  readonly wau: number;
  readonly mau: number;
  readonly scheduledActiveInstances: number;
  readonly interactiveFailureRate: DeveloperCenterRatioMetric;
  readonly autoFailureRate: DeveloperCenterRatioMetric;
  readonly systemStartFailure: DeveloperCenterRatioMetric;
  readonly reportsReceived: number;
  readonly unresolvedIssues: number;
  readonly daily: ReadonlyArray<DeveloperDailyMetricPoint>;
  readonly versions: ReadonlyArray<DeveloperVersionBreakdownItem>;
  readonly failureCodes: ReadonlyArray<DeveloperFailureCodeBreakdown>;
  readonly osBreakdown: ReadonlyArray<{ readonly os: AppOsValue; readonly count: number }> | null;
  readonly suppressedDimensions: ReadonlyArray<string>;
}

export interface DeveloperIssueSummary {
  readonly groupId: string;
  readonly listingId: string;
  readonly source: AppErrorSource;
  readonly component: AppErrorComponent;
  readonly code: AppErrorCode;
  readonly severity: AppIssueSeverity;
  readonly status: AppIssueStatus;
  readonly reportCount: number;
  readonly revision: number;
  readonly latestVersion: string | null;
  readonly versionsSeen: ReadonlyArray<string>;
  readonly resolvedVersionId: string | null;
  readonly resolvedVersion: string | null;
  readonly resolutionCode: IssueResolutionCode | null;
  readonly resolvedAt: string | null;
  readonly firstSeenAt: string;
  readonly lastSeenAt: string;
}

export interface DeveloperIssuesListResponse {
  readonly listingId: string;
  readonly range: AppAnalyticsRange | null;
  readonly items: ReadonlyArray<DeveloperIssueSummary>;
  readonly nextCursor: string | null;
  readonly filters: {
    readonly status: AppIssueStatus | null;
    readonly source: AppErrorSource | null;
    readonly severity: AppIssueSeverity | null;
    readonly version: string | null;
  };
}

export interface DeveloperIssueSampleMetadata {
  readonly reportId: string;
  readonly appVersion: string;
  readonly botvisVersion: string;
  readonly os: AppOsValue;
  readonly arch: AppArchValue;
  readonly occurredAt: string;
  readonly createdAt: string;
  readonly expiresAt: string;
  readonly hasUserNote: boolean;
  readonly hasLogTail: boolean;
  readonly hasDependencies: boolean;
}

export interface DeveloperApprovedVersionOption {
  readonly id: string;
  readonly version: string;
  readonly createdAt: string;
}

export interface DeveloperIssueDetailResponse {
  readonly issue: DeveloperIssueSummary;
  readonly versionBreakdown: ReadonlyArray<{ readonly version: string; readonly count: number }>;
  readonly samples: ReadonlyArray<DeveloperIssueSampleMetadata>;
  readonly approvedVersions: ReadonlyArray<DeveloperApprovedVersionOption>;
}

export interface DeveloperErrorReportSample {
  readonly reportId: string;
  readonly groupId: string;
  readonly listingId: string;
  readonly appVersion: string;
  readonly botvisVersion: string;
  readonly os: AppOsValue;
  readonly arch: AppArchValue;
  readonly occurredAt: string;
  readonly createdAt: string;
  readonly expiresAt: string;
  readonly source: AppErrorSource;
  readonly component: AppErrorComponent;
  readonly category: AppErrorCategory;
  readonly code: AppErrorCode;
  readonly dependencies: ReadonlyArray<DiagnosticDependencyItem>;
  readonly userNote: string | null;
  readonly logTail: string | null;
}

export interface DeveloperIssuePatchInput {
  readonly status: AppIssueStatus;
  readonly expectedRevision: number;
  readonly resolvedVersionId?: string | undefined;
  readonly resolutionCode?: IssueResolutionCode | undefined;
}
