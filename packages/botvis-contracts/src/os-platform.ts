// Botvis OS Phase 1, Phase 2 & Phase 3 contracts: BotFormCard, UI hot-reload bundles,
// resumable run streams, Multi-Schema business DB, Golden App Stack, Managed Systems,
// Hybrid AI App uiSurface + botvisBridge, Dual-Artifact Bot Pack v2, Git 3-Way Upgrade & Eject.

import type { BotvisCapabilityCode } from "./domain.ts";

export type BotFormFieldType =
  | "text"
  | "textarea"
  | "number"
  | "date"
  | "select"
  | "multi_select"
  | "toggle"
  | "file_upload"
  | "csv_import"
  | "data_table"
  | "export_action";

export interface BotFormOption {
  value: string;
  label: string;
  description?: string | undefined;
}

export interface BotFormTableColumn {
  key: string;
  label: string;
  align?: "left" | "center" | "right" | undefined;
}

export type BotFormTableRow = Record<string, unknown> & {
  id: string;
};

export interface BotFormPreset {
  id: string;
  label: string;
  description?: string | undefined;
  values: Record<string, unknown>;
}

export interface BotFormField {
  name: string;
  label: string;
  type: BotFormFieldType;
  description?: string | undefined;
  placeholder?: string | undefined;
  required?: boolean | undefined;
  defaultValue?: unknown;
  options?: BotFormOption[] | undefined;
  min?: number | undefined;
  max?: number | undefined;
  step?: number | undefined;
  accept?: string | undefined;
  multiple?: boolean | undefined;
  columns?: BotFormTableColumn[] | undefined;
  rows?: BotFormTableRow[] | undefined;
  selectable?: boolean | undefined;
  exportFormats?: Array<"csv" | "json"> | undefined;
  exportFileName?: string | undefined;
  maxPreviewRows?: number | undefined;
}

export type BotFormSubmitTarget =
  | {
      mode: "chat";
    }
  | {
      mode: "mcp_tool";
      appSlug: string;
      toolName: string;
      alsoNotifyChat?: boolean | undefined;
    };

export interface BotFormCard {
  id: string;
  title: string;
  description?: string | undefined;
  fields: BotFormField[];
  presets?: BotFormPreset[] | undefined;
  submitLabel?: string | undefined;
  cancelLabel?: string | undefined;
  submitTarget?: BotFormSubmitTarget | undefined;
  submitted?: boolean | undefined;
  submittedAt?: string | null | undefined;
  submittedValues?: Record<string, unknown> | null | undefined;
  submissionSummary?: string | null | undefined;
}

export interface BotFormUploadedFileValue {
  name: string;
  size: number;
  mimeType: string;
  contentText?: string | undefined;
  dataBase64?: string | undefined;
}

export interface BotFormCsvImportValue {
  fileName: string | null;
  delimiter: "," | "\t" | ";";
  headers: string[];
  rows: Record<string, string>[];
  totalRows: number;
}

export interface UiBundleEntry {
  version: string;
  dir: string;
  installedAt: string;
  active: boolean;
  assetCount: number;
  hasManifest: boolean;
  metadata?: Record<string, unknown> | undefined;
}

export interface UiBundleState {
  bundlesDir: string;
  currentPointerPath: string;
  activeVersion: string | null;
  activeStaticDir: string | null;
  updatedAt: string | null;
  bundles: UiBundleEntry[];
}

export interface RunStreamEvent {
  runId: string;
  eventSeq: number;
  kind: string;
  status?: string | undefined;
  message?: string | undefined;
  payload: Record<string, unknown>;
  occurredAt: string;
}

export interface RunStreamResumeSnapshot {
  runId: string;
  status: string;
  lastEventSeq: number;
  events: RunStreamEvent[];
  active: boolean;
}

export type BusinessDatabaseDriver = "postgresql" | "local_isolated";

export interface BusinessDatabaseSchemaRecord {
  slug: string;
  schemaName: string;
  roleName: string;
  appId: string | null;
  botId: string | null;
  driver: BusinessDatabaseDriver;
  secretKey: string;
  databaseUrlPreview: string;
  searchPath: string;
  createdAt: string;
  updatedAt: string;
}

export interface BusinessDatabaseBackupRecord {
  id: string;
  scope: "schema" | "full";
  schemaName: string | null;
  slug: string | null;
  driver: BusinessDatabaseDriver;
  filePath: string;
  fileName: string;
  byteSize: number;
  compressed: boolean;
  createdAt: string;
  metadata?: Record<string, unknown> | undefined;
}

export interface BusinessDatabaseStatus {
  driver: BusinessDatabaseDriver;
  postgresAvailable: boolean;
  postgresBinary: string | null;
  pgDumpBinary: string | null;
  backupsDir: string;
  retentionCount: number;
  autoBackupEnabled: boolean;
  autoBackupIntervalHours: number;
  lastBackupAt: string | null;
  schemas: BusinessDatabaseSchemaRecord[];
  recentBackups: BusinessDatabaseBackupRecord[];
}

export type ManagedSystemStack = "botvis-golden-v1" | "custom";
export type ManagedSystemStatus = "stopped" | "starting" | "running" | "unhealthy" | "error";
export type ManagedSystemMcpAccessPolicy = "workspace" | "owner_only" | "allowlist";
export type ManagedSystemDistributionMode = "forkable_source" | "managed_prebuilt";

export interface BotvisAppManifest {
  slug: string;
  name: string;
  description?: string | undefined;
  version?: string | undefined;
  stack: ManagedSystemStack;
  schema: string;
  buildCommand: string;
  startCommand: string;
  typecheckCommand?: string | undefined;
  testCommand?: string | undefined;
  healthPath: string;
  mcpPath: string;
  lanExposed: boolean;
  embeddable: boolean;
  autoStart: boolean;
  distributionMode?: ManagedSystemDistributionMode | undefined;
}

export interface ManagedSystemMcpTool {
  appSlug: string;
  qualifiedName: string;
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  mutatesData?: boolean | undefined;
}

export interface ManagedSystem {
  id: string;
  botId: string;
  slug: string;
  name: string;
  description?: string | null | undefined;
  stack: ManagedSystemStack;
  rootDir: string;
  schemaName: string;
  databaseSecretKey: string | null;
  mcpTokenSecretKey: string | null;
  buildCommand: string;
  startCommand: string;
  healthPath: string;
  mcpPath: string;
  port: number | null;
  pid: number | null;
  status: ManagedSystemStatus;
  reattached: boolean;
  embeddable: boolean;
  autoStart: boolean;
  lanExposed: boolean;
  lanPasscodeEnabled: boolean;
  mcpAccessPolicy: ManagedSystemMcpAccessPolicy;
  mcpAllowedBotIds: string[];
  discoveredTools: ManagedSystemMcpTool[];
  proxyBasePath: string;
  lanUrls: string[];
  lastError: string | null;
  lastHealthAt: string | null;
  startedAt: string | null;
  createdAt: string;
  updatedAt: string;
  activeReleaseId?: string | null | undefined;
  activeReleaseCommitSha?: string | null | undefined;
  hasUnreleasedChanges?: boolean | undefined;
  unreleasedFileCount?: number | undefined;
  distributionMode?: ManagedSystemDistributionMode | undefined;
  upstreamVersion?: string | null | undefined;
  detachedFromUpstream?: boolean | undefined;
  pendingUpgradeSessionId?: string | null | undefined;
}

export interface ManagedSystemReleaseMetadata {
  releaseId: string;
  commitSha: string;
  releasedAt: string;
  previousReleaseId: string | null;
  slug: string;
  healthPath: string;
  buildSkipped?: boolean | undefined;
  verifiedPort?: number | undefined;
  preUpgradeBackupId?: string | null | undefined;
  upstreamVersion?: string | null | undefined;
  distributionMode?: ManagedSystemDistributionMode | undefined;
}

export interface ManagedSystemRepoDirtyStatus {
  systemId: string;
  slug: string;
  name: string;
  repoDir: string;
  activeReleaseId: string | null;
  activeReleaseCommitSha: string | null;
  headCommitSha: string | null;
  hasUncommittedChanges: boolean;
  hasUnreleasedCommits: boolean;
  dirty: boolean;
  changedFiles: string[];
  summary: string;
}

export interface ManagedSystemRepoDiff extends ManagedSystemRepoDirtyStatus {
  diffText: string;
  statText: string;
}

export interface ManagedSystemReleaseResult {
  system: ManagedSystem;
  release: ManagedSystemReleaseMetadata;
  previousReleaseId: string | null;
  commitSha: string;
  verifiedHealth: boolean;
  restarted: boolean;
  buildOutput?: string | undefined;
  restoredBackupId?: string | null | undefined;
  restoredSchema?: string | null | undefined;
  revertedGitCommitSha?: string | null | undefined;
}

export interface BotSystemReleaseCardItem {
  systemId: string;
  slug: string;
  name: string;
  changedFiles: string[];
  hasUncommittedChanges: boolean;
  hasUnreleasedCommits: boolean;
  activeReleaseId: string | null;
  summary: string;
}

export interface BotSystemReleaseCard {
  id: string;
  systems: BotSystemReleaseCardItem[];
  detectedAt: string;
  resolvedAction?: "released" | "reverted" | "dismissed" | null | undefined;
  resolvedAt?: string | null | undefined;
  resolvedSummary?: string | null | undefined;
}

export interface ManagedSystemGuardDecision {
  allowed: boolean;
  code?: "managed_system_releases_readonly" | "managed_system_supervisor_bypass" | undefined;
  reasonZh?: string | undefined;
  reasonEn?: string | undefined;
  message?: string | undefined;
}

export interface ManagedSystemStackPolicyDecision {
  allowed: boolean;
  requiresConfirmation: boolean;
  stack: ManagedSystemStack;
  warning?: string | undefined;
}

export interface ManagedSystemLogEntry {
  seq: number;
  stream: "stdout" | "stderr" | "system";
  line: string;
  timestamp: string;
}

export interface ManagedSystemRuntimeProcessState {
  systemId: string;
  slug: string;
  botId: string;
  pid: number;
  pgid: number | null;
  port: number;
  healthPath: string;
  mcpPath: string;
  rootDir: string;
  gatewayProxyUrl?: string | null | undefined;
  startedAt: string;
  updatedAt: string;
}

export interface EmbeddedAppSendToAiPayload {
  type: "botvis:send-to-ai";
  appSlug: string;
  prompt?: string | undefined;
  summary?: string | undefined;
  records?: ReadonlyArray<Record<string, unknown>> | undefined;
  autoSend?: boolean | undefined;
}

export interface EmbeddedAppRefreshPayload {
  type: "botvis:refresh-data";
  appSlug: string;
  toolName?: string | undefined;
  reason?: string | undefined;
  timestamp: string;
}

export type BotUiSurfaceMode = "chat" | "workspace_app" | "split";
export type BotUiSurfaceKind = "declarative_schema" | "embedded_app";

export interface BotDeclarativeStyleCardOption {
  id: string;
  label: string;
  description?: string | undefined;
  promptFragment?: string | undefined;
  badge?: string | undefined;
  previewColor?: string | undefined;
  values?: Record<string, unknown> | undefined;
}

export interface BotDeclarativeWorkbenchTab {
  id: string;
  label: string;
  description?: string | undefined;
  capabilityCode?: BotvisCapabilityCode | undefined;
  mcpTarget?:
    | {
        appSlug: string;
        toolName: string;
      }
    | undefined;
  estimatedCredits?: number | undefined;
  modelCreditsMap?: Record<string, number> | undefined;
  resolutionCreditsMap?: Record<string, number> | undefined;
  styleCards?: BotDeclarativeStyleCardOption[] | undefined;
  fields: BotFormField[];
  presets?: BotFormPreset[] | undefined;
  submitLabel?: string | undefined;
  assetFilterKinds?: ReadonlyArray<string> | undefined;
}

export interface BotDeclarativeWorkbenchSchema {
  title: string;
  subtitle?: string | undefined;
  tabs: BotDeclarativeWorkbenchTab[];
  showAssetGallery?: boolean | undefined;
  chatDrawerTitle?: string | undefined;
}

export interface BotUiSurfaceConfig {
  defaultView: BotUiSurfaceMode;
  kind?: BotUiSurfaceKind | undefined;
  declarativeSchema?: BotDeclarativeWorkbenchSchema | undefined;
  embeddedAppSlug?: string | undefined;
  allowViewSwitch?: boolean | undefined;
}

export type BotvisBridgeAction =
  | "capability.estimate"
  | "capability.invoke"
  | "mcp.list_tools"
  | "mcp.call_tool"
  | "send_to_ai";

export interface BotvisBridgeRequestMessage {
  type: "botvis:bridge-request";
  requestId: string;
  appSlug: string;
  action: BotvisBridgeAction;
  payload?: Record<string, unknown> | undefined;
}

export interface BotvisBridgeResponseMessage {
  type: "botvis:bridge-response";
  requestId: string;
  appSlug: string;
  ok: boolean;
  data?: unknown;
  error?: string | undefined;
  code?: string | undefined;
}

export interface BotvisBridgeValidationResult {
  allowed: boolean;
  request?: BotvisBridgeRequestMessage | undefined;
  code?:
    | "invalid_origin"
    | "invalid_format"
    | "app_slug_mismatch"
    | "action_not_whitelisted"
    | "forbidden_privilege"
    | "cross_system_denied"
    | undefined;
  reason?: string | undefined;
}

export interface BotPackEmbeddedSystemPermissions {
  startsLocalDaemon: true;
  allocatesDatabaseSchema: true;
  schemaName: string;
  lanExposed: boolean;
  embeddable: boolean;
  healthPath: string;
  mcpPath: string;
}

export interface BotPackEmbeddedSystemManifest {
  slug: string;
  name: string;
  description?: string | undefined;
  version: string;
  stack: ManagedSystemStack;
  distributionMode: ManagedSystemDistributionMode;
  includeSource: boolean;
  hasDist: boolean;
  hasRepo: boolean;
  migrations: string[];
  manifest: BotvisAppManifest;
  permissions: BotPackEmbeddedSystemPermissions;
}

export interface BotPackBotSnapshot {
  id?: string | undefined;
  name: string;
  avatar?: string | null | undefined;
  description?: string | undefined;
  instructions?: string | undefined;
  chatIntro?: string | null | undefined;
  starterPrompts?: Array<{ label: string; prompt: string }> | undefined;
  customRoleLabel?: string | null | undefined;
  tags?: string[] | undefined;
  capabilities?: string[] | undefined;
  defaultProvider?: string | undefined;
  defaultModel?: string | undefined;
  tapFirstInteractive?: boolean | undefined;
  uiSurface?: BotUiSurfaceConfig | null | undefined;
}

export interface OsBotPackManifestV2 {
  schemaVersion: 2;
  packId: string;
  name: string;
  version: string;
  description?: string | undefined;
  createdAt: string;
  bot: BotPackBotSnapshot;
  uiSurface?: BotUiSurfaceConfig | null | undefined;
  embeddedSystems: BotPackEmbeddedSystemManifest[];
}

export interface BotPackPreviewResult {
  manifest: OsBotPackManifestV2;
  requiresPermissionConfirmation: boolean;
  permissionSummary: {
    startsLocalDaemon: boolean;
    allocatesDatabaseSchemas: string[];
    lanExposedByDefault: boolean;
    systems: BotPackEmbeddedSystemManifest[];
  };
  archiveFiles: string[];
}

export type BotPackInstallPipelineStepKey =
  | "provision_schema"
  | "run_migrations"
  | "allocate_port_and_env"
  | "extract_dist_and_repo"
  | "start_probe_and_register";

export interface BotPackInstallPipelineStep {
  step: 1 | 2 | 3 | 4 | 5;
  key: BotPackInstallPipelineStepKey;
  status: "completed" | "failed" | "skipped";
  detail: string;
}

export interface BotPackInstalledSystemReport {
  slug: string;
  systemId: string;
  distributionMode: ManagedSystemDistributionMode;
  steps: BotPackInstallPipelineStep[];
  migrationsApplied: string[];
  upstreamTag: string | null;
  activeReleaseId: string | null;
  discoveredToolCount: number;
}

export interface OsBotPackInstallResult {
  botId: string;
  botName: string;
  uiSurface: BotUiSurfaceConfig | null;
  systems: ManagedSystem[];
  pipelines: BotPackInstalledSystemReport[];
}

export interface DdlSafetyAuditBlockedItem {
  file: string;
  statement: string;
  reason: string;
}

export interface DdlSafetyAuditResult {
  safe: boolean;
  blockedStatements: DdlSafetyAuditBlockedItem[];
}

export interface ManagedSystemMergeConflictBlock {
  file: string;
  ours: string;
  theirs: string;
  rawConflictText: string;
}

export type ManagedSystemUpgradeGateName =
  | "ddl_audit"
  | "typecheck_syntax"
  | "test"
  | "build"
  | "shadow_health"
  | "shadow_mcp";

export interface ManagedSystemUpgradeGateResult {
  gate: ManagedSystemUpgradeGateName;
  passed: boolean;
  output?: string | undefined;
  error?: string | undefined;
}

export type ManagedSystemUpgradeDecisionChoice =
  | "ai_intent_replay"
  | "manual_diff_resolve"
  | "defer_or_detach";

export interface ManagedSystemUpgradeDecisionOption {
  choice: ManagedSystemUpgradeDecisionChoice;
  label: string;
  description: string;
}

export type ManagedSystemUpgradeSessionStatus =
  | "completed"
  | "awaiting_decision"
  | "aborted"
  | "deferred"
  | "detached";

export interface ManagedSystemUpgradeSession {
  id: string;
  systemId: string;
  slug: string;
  distributionMode: ManagedSystemDistributionMode;
  fromVersion: string | null;
  targetVersion: string;
  status: ManagedSystemUpgradeSessionStatus;
  preUpgradeBackupId: string | null;
  ddlAudit: DdlSafetyAuditResult;
  conflicts: ManagedSystemMergeConflictBlock[];
  gates: ManagedSystemUpgradeGateResult[];
  decisionOptions: ManagedSystemUpgradeDecisionOption[];
  shadowStagingDir?: string | null | undefined;
  releaseId?: string | null | undefined;
  error?: string | null | undefined;
  createdAt: string;
  updatedAt: string;
}

export interface ManagedSystemSyncUpstreamResult {
  session: ManagedSystemUpgradeSession;
  system: ManagedSystem;
  rolledOver: boolean;
  release?: ManagedSystemReleaseMetadata | undefined;
  requiresUserDecision: boolean;
}

export interface ManagedSystemStandaloneExportResult {
  systemId: string;
  slug: string;
  format: "zip" | "directory";
  outputPath: string;
  zipFileName: string;
  byteSize: number;
  includedFiles: string[];
  schemaDumpFile: string;
  redactedSecretsCount: number;
  exportedAt: string;
}
