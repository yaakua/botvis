import type {
  AppErrorCodeLike,
  AppErrorComponentLike,
  AppErrorSourceLike,
  AppIssueStatusLike,
  RatioMetricLike,
} from "@t3tools/client-runtime/developer-center";

export type MobileAppAnalyticsRange = "7d" | "30d" | "90d";

export interface MobileAppListingPrivacyEntry {
  readonly listingId: string;
  readonly slug: string;
  readonly appName: string;
  readonly version: string;
  readonly enabled: boolean;
  readonly consentEpoch: number;
  readonly pendingEventCount: number;
  readonly readinessState: string | null;
  readonly lastSyncedAt: string | null;
  readonly lastError: string | null;
}

export interface MobileAppTelemetryPrivacyState {
  readonly globalTelemetryEnabled: boolean;
  readonly orgPolicyDisabled: boolean;
  readonly disabledReason: string | null;
  readonly environmentLabel: string;
  readonly totalPendingEvents: number;
  readonly droppedEventCount: number;
  readonly lastFlushAt: string | null;
  readonly listings: ReadonlyArray<MobileAppListingPrivacyEntry>;
}

export interface MobileAppDiagnosticIncidentSummary {
  readonly incidentRef: string | null;
  readonly canReportToDeveloper: boolean;
  readonly disallowReason: string | null;
  readonly listingId: string | null;
  readonly slug: string | null;
  readonly appName: string | null;
  readonly appVersion: string | null;
  readonly source: AppErrorSourceLike | null;
  readonly component: AppErrorComponentLike | null;
  readonly category: string;
  readonly code: AppErrorCodeLike;
  readonly occurredAt: string | null;
  readonly hasLogBuffer: boolean;
  readonly hasDependencies: boolean;
  readonly recoveryAction: string;
}

export interface MobileAppDiagnosticPreviewSnapshot {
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
  readonly payload: Record<string, unknown>;
  readonly includedFields: ReadonlyArray<string>;
  readonly omittedReasons: ReadonlyArray<string>;
  readonly byteLength: number;
  readonly maxByteLength: number;
  readonly expiresAt: string;
}

export interface MobileAppDiagnosticReceiptRecord {
  readonly receiptRef: string;
  readonly reportId: string;
  readonly submissionId: string;
  readonly listingId: string;
  readonly slug: string;
  readonly appName: string;
  readonly appVersion: string;
  readonly source: AppErrorSourceLike;
  readonly component: AppErrorComponentLike;
  readonly code: AppErrorCodeLike;
  readonly status: AppIssueStatusLike;
  readonly resolvedVersion: string | null;
  readonly resolutionCode: string | null;
  readonly latestStoreVersion: string | null;
  readonly detailExpired: boolean;
  readonly detailExpiresAt: string;
  readonly receiptExpiresAt: string;
  readonly withdrawnAt: string | null;
  readonly createdAt: string;
  readonly lastSyncedAt: string | null;
  readonly syncError: string | null;
}

export interface MobileDeveloperAppOverviewItem {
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
  readonly installSuccess: RatioMetricLike;
  readonly activeInstances: number;
  readonly scheduledActiveInstances: number;
  readonly readinessRate: RatioMetricLike;
  readonly firstRunSuccess: RatioMetricLike;
  readonly interactiveFailureRate: RatioMetricLike;
  readonly reportsReceived: number;
  readonly unresolvedIssues: number;
  readonly hasManagedSystems: boolean;
}

export interface MobileDeveloperOverviewResponse {
  readonly range: MobileAppAnalyticsRange;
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
    readonly installSuccess: RatioMetricLike;
    readonly activeInstances: number;
    readonly scheduledActiveInstances: number;
    readonly interactiveFailureRate: RatioMetricLike;
    readonly reportsReceived: number;
    readonly unresolvedIssues: number;
  };
  readonly apps: ReadonlyArray<MobileDeveloperAppOverviewItem>;
}

export interface MobileDeveloperVersionBreakdownItem {
  readonly version: string;
  readonly activeInstances: number;
  readonly share: number | null;
  readonly installSuccess: RatioMetricLike;
  readonly firstRunSuccess: RatioMetricLike;
  readonly interactiveFailureRate: RatioMetricLike;
  readonly systemStartFailure: RatioMetricLike;
  readonly reportsReceived: number;
  readonly reviewStatus: string | null;
}

export interface MobileDeveloperDailyMetricPoint {
  readonly dayUtc: string;
  readonly pulls?: number | undefined;
  readonly newInstalls: number;
  readonly activeInstances: number;
  readonly interactiveOk: number;
  readonly interactiveFailed: number;
  readonly autoOk: number;
  readonly autoFailed: number;
  readonly reportsReceived: number;
}

export interface MobileDeveloperAppAnalyticsResponse {
  readonly listingId: string;
  readonly slug: string;
  readonly name: string;
  readonly latestVersion: string;
  readonly range: MobileAppAnalyticsRange;
  readonly todayIncomplete: boolean;
  readonly publishedAt?: string | null | undefined;
  readonly historicalPullCount?: number | undefined;
  readonly newInstalls: number;
  readonly updatesOk: number;
  readonly uninstalls: number;
  readonly installSuccess: RatioMetricLike;
  readonly readinessRate: RatioMetricLike;
  readonly firstRunSuccess: RatioMetricLike;
  readonly activeInstances: number;
  readonly dau: number;
  readonly wau: number;
  readonly mau: number;
  readonly scheduledActiveInstances: number;
  readonly interactiveFailureRate: RatioMetricLike;
  readonly autoFailureRate: RatioMetricLike;
  readonly systemStartFailure: RatioMetricLike;
  readonly reportsReceived: number;
  readonly unresolvedIssues: number;
  readonly daily?: ReadonlyArray<MobileDeveloperDailyMetricPoint> | undefined;
  readonly versions: ReadonlyArray<MobileDeveloperVersionBreakdownItem>;
  readonly suppressedDimensions: ReadonlyArray<string>;
}

export interface MobileDeveloperIssueSummary {
  readonly groupId: string;
  readonly listingId: string;
  readonly source: AppErrorSourceLike;
  readonly component: AppErrorComponentLike;
  readonly code: AppErrorCodeLike;
  readonly severity: "critical" | "error" | "warning" | "info";
  readonly status: AppIssueStatusLike;
  readonly reportCount: number;
  readonly revision: number;
  readonly latestVersion: string | null;
  readonly versionsSeen: ReadonlyArray<string>;
  readonly resolvedVersionId: string | null;
  readonly resolvedVersion: string | null;
  readonly resolutionCode: string | null;
  readonly resolvedAt: string | null;
  readonly firstSeenAt: string;
  readonly lastSeenAt: string;
}

export interface MobileDeveloperIssuesListResponse {
  readonly listingId: string;
  readonly range: MobileAppAnalyticsRange | null;
  readonly items: ReadonlyArray<MobileDeveloperIssueSummary>;
  readonly nextCursor: string | null;
}

export interface MobileDeveloperIssueSampleMetadata {
  readonly reportId: string;
  readonly appVersion: string;
  readonly botvisVersion: string;
  readonly os: string;
  readonly arch: string;
  readonly occurredAt: string;
  readonly createdAt: string;
  readonly expiresAt: string;
  readonly hasUserNote: boolean;
  readonly hasLogTail: boolean;
  readonly hasDependencies: boolean;
}

export interface MobileDeveloperApprovedVersionOption {
  readonly id: string;
  readonly version: string;
  readonly createdAt: string;
}

export interface MobileDeveloperIssueDetailResponse {
  readonly issue: MobileDeveloperIssueSummary;
  readonly versionBreakdown: ReadonlyArray<{ readonly version: string; readonly count: number }>;
  readonly samples: ReadonlyArray<MobileDeveloperIssueSampleMetadata>;
  readonly approvedVersions: ReadonlyArray<MobileDeveloperApprovedVersionOption>;
}

export interface MobileDeveloperErrorReportSample {
  readonly reportId: string;
  readonly groupId: string;
  readonly listingId: string;
  readonly appVersion: string;
  readonly botvisVersion: string;
  readonly os: string;
  readonly arch: string;
  readonly occurredAt: string;
  readonly source: AppErrorSourceLike;
  readonly component: AppErrorComponentLike;
  readonly category: string;
  readonly code: AppErrorCodeLike;
  readonly dependencies: ReadonlyArray<{
    readonly name: string;
    readonly state: string;
    readonly version?: string | undefined;
  }>;
  readonly userNote: string | null;
  readonly logTail: string | null;
}

export interface MobileDeveloperIssuePatchInput {
  readonly status: AppIssueStatusLike;
  readonly expectedRevision: number;
  readonly resolvedVersionId?: string | undefined;
  readonly resolutionCode?: string | undefined;
}

export interface MobileDeveloperAccountState {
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

export interface MobileDeveloperWorkspaceStatus {
  readonly slug: string;
  readonly listingId: string | null;
  readonly workspaceDir: string;
  readonly linkedBotIds: ReadonlyArray<string>;
  readonly linkedBotNames: ReadonlyArray<string>;
  readonly linked: boolean;
  readonly latestVersion: string | null;
  readonly pendingArtifactVersion: string | null;
  readonly git: {
    readonly dirtyFileCount: number;
    readonly branch: string | null;
  };
}

export interface MobileSandboxEnvironmentInstance {
  readonly id: string;
  readonly profileId: string;
  readonly label: string;
  readonly mode: "persistent" | "fresh";
  readonly status: "stopped" | "starting" | "running" | "error";
  readonly inheritHostMcp: boolean;
  readonly port: number | null;
  readonly assetHubPort: number | null;
  readonly sideloadedSlugs: ReadonlyArray<string>;
  readonly createdAt: string;
  readonly lastStartedAt: string | null;
  readonly error?: string | undefined;
}
