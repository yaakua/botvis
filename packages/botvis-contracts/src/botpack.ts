import type { DataModel, DataBindings } from "./data-hub.ts";
import type { BotUiSurfaceConfig, ManagedSystem } from "./os-platform.ts";
import type {
  BotAppInstallChannel,
  BotCapabilityModelOverrides,
  BotMemoryCategory,
  BotProfile,
  BotStarterPrompt,
  BotStoreI18n,
  BotTemplateDemoVideo,
  BotTemplateDependency,
  BotTemplateDependencyCheckResult,
  BotvisBotRole,
  BotvisCapabilityCode,
  McpConnectorCompatibility,
  McpConnectorDomain,
  PermissionMode,
  QuickCommandCategory,
  ScheduleNotifyPolicy,
} from "./domain.ts";

export type BotPackOsTarget = "darwin" | "win32" | "linux";

export type BotPackModelTier = "reasoning" | "coding" | "fast";

export type BotPackProtectionMode = "local_share" | "store_protected";

export type BotPackPublisherType = "official" | "developer";

export const BOTVIS_STORE_PROPRIETARY_LICENSE = "botvis-store-proprietary" as const;

export const PROTECTED_STORE_PACK_NON_EXPORTABLE_CODE =
  "PROTECTED_STORE_PACK_NON_EXPORTABLE" as const;

export const DEVELOPER_ROLE_REQUIRED_CODE = "DEVELOPER_ROLE_REQUIRED" as const;

export interface BotPackSecretRequirement {
  readonly key: string;
  readonly label?: string | undefined;
  readonly description?: string | undefined;
  readonly required: boolean;
}

export interface BotPackPermissionManifest {
  readonly directories: ReadonlyArray<string>;
  readonly outboundDomains: ReadonlyArray<string>;
  readonly secrets: ReadonlyArray<BotPackSecretRequirement>;
  readonly connectors: ReadonlyArray<string>;
  readonly defaultPermissionMode: PermissionMode;
}

export interface BotPackCapabilitySlotSpec {
  readonly slotKey: string;
  readonly label: string;
  readonly category: string;
  readonly required: boolean;
  readonly description?: string | undefined;
  readonly preferredCapabilityCode?: BotvisCapabilityCode | string | undefined;
  readonly expectedDomain?: McpConnectorDomain | undefined;
  readonly recommendedMcpName?: string | undefined;
  readonly installHint?: string | undefined;
  readonly toolNames?: ReadonlyArray<string> | undefined;
}

export interface BotPackSkillSpec {
  readonly slug: string;
  readonly name: string;
  readonly description?: string | undefined;
  readonly content: string;
}

export interface BotPackManagedFileSpec {
  readonly path: string;
  readonly content: string;
  readonly executable?: boolean | undefined;
}

export interface BotPackScheduleSpec {
  readonly logicalKey: string;
  readonly name: string;
  readonly cron: string;
  readonly timezone?: string | undefined;
  readonly promptTemplate: string;
  readonly notifyPolicy?: ScheduleNotifyPolicy | undefined;
}

export interface BotPackWebhookSpec {
  readonly logicalKey: string;
  readonly name: string;
  readonly promptTemplate: string;
  readonly concurrency?: "queue" | "skip" | "allow" | undefined;
  readonly replayKey?: string | undefined;
}

export interface BotPackQuickCommandSpec {
  readonly logicalKey: string;
  readonly name: string;
  readonly description?: string | undefined;
  readonly command: string;
  readonly category?: QuickCommandCategory | undefined;
  readonly confirmBeforeRun?: boolean | undefined;
}

export interface BotPackSeedMemorySpec {
  readonly summary: string;
  readonly content: string;
  readonly category?: BotMemoryCategory | undefined;
  readonly topics?: ReadonlyArray<string> | undefined;
}

export interface BotPackGuardrailDefaults {
  readonly maxTurnsPerRun: number;
  readonly maxSubtasksPerRun: number;
  readonly scheduleConsecutiveFailureLimit: number;
}

export const DEFAULT_BOT_PACK_GUARDRAILS: BotPackGuardrailDefaults = {
  maxTurnsPerRun: 12,
  maxSubtasksPerRun: 6,
  scheduleConsecutiveFailureLimit: 3,
};

export interface BotPackMemberSpec {
  readonly logicalKey: string;
  readonly name: string;
  readonly customRoleLabel?: string | undefined;
  readonly avatar?: string | undefined;
  readonly description?: string | undefined;
  readonly role?: BotvisBotRole | undefined;
  readonly order?: number | undefined;
  readonly responsibility?: string | undefined;
  readonly handoffTo?: string | undefined;
  readonly instructions: string;
  readonly chatIntro?: string | null | undefined;
  readonly starterPrompts?: ReadonlyArray<BotStarterPrompt> | undefined;
  readonly skills?: ReadonlyArray<BotPackSkillSpec> | undefined;
  readonly managedFiles?: ReadonlyArray<BotPackManagedFileSpec> | undefined;
  readonly schedules?: ReadonlyArray<BotPackScheduleSpec> | undefined;
  readonly webhooks?: ReadonlyArray<BotPackWebhookSpec> | undefined;
  readonly quickCommands?: ReadonlyArray<BotPackQuickCommandSpec> | undefined;
  readonly seedMemories?: ReadonlyArray<BotPackSeedMemorySpec> | undefined;
  readonly linkedCapabilities?: ReadonlyArray<string> | undefined;
  readonly capabilitySlotKeys?: ReadonlyArray<string> | undefined;
  readonly capabilityModelOverrides?: BotCapabilityModelOverrides | undefined;
  readonly toolWhitelist?: ReadonlyArray<string> | undefined;
  readonly suggestedTags?: ReadonlyArray<string> | undefined;
  readonly permissionMode?: PermissionMode | undefined;
  readonly guardrails?: Partial<BotPackGuardrailDefaults> | undefined;
  readonly uiSurface?: BotUiSurfaceConfig | null | undefined;
}

export interface BotPackCloudEmbeddedSystemSpec {
  readonly slug: string;
  readonly name: string;
  readonly description?: string | undefined;
  readonly version?: string | undefined;
  readonly stack?: "botvis-golden-v1" | "custom" | undefined;
  readonly distributionMode?: "forkable_source" | "managed_prebuilt" | undefined;
  readonly healthPath?: string | undefined;
  readonly mcpPath?: string | undefined;
  readonly startCommand?: string | undefined;
  readonly buildCommand?: string | undefined;
  readonly schemaName?: string | undefined;
  readonly embeddable?: boolean | undefined;
  readonly autoStart?: boolean | undefined;
  readonly lanExposed?: boolean | undefined;
  readonly ownerLogicalKey?: string | undefined;
  readonly archiveBase64?: string | undefined;
  readonly archiveUrl?: string | undefined;
}

export interface BotPackTopologyEdge {
  readonly from: string;
  readonly to: string;
  readonly label?: string | undefined;
}

export interface BotPackMigrationHook {
  readonly fromVersion: string;
  readonly toVersion: string;
  readonly description: string;
  readonly script?: string | undefined;
}

export interface BotPackSecurityAuditSummary {
  readonly badge?: "official" | "verified" | "community" | undefined;
  readonly riskLevel?: "low" | "medium" | "high" | undefined;
  readonly findings?: ReadonlyArray<string> | undefined;
}

export interface BotPackManifestV2 {
  readonly dataModels?: DataModel[] | undefined;
  readonly embeddedSystems?: ReadonlyArray<BotPackCloudEmbeddedSystemSpec> | undefined;
  readonly schemaVersion: 2;
  readonly slug: string;
  readonly name: string;
  readonly version: string;
  readonly description: string;
  readonly overview?: string | undefined;
  readonly category: string;
  readonly kind: "single" | "cluster";
  readonly avatar?: string | undefined;
  readonly customRoleLabel?: string | undefined;
  readonly authorName?: string | undefined;
  readonly changelog?: string | undefined;
  readonly highlights?: ReadonlyArray<string> | undefined;
  readonly os: ReadonlyArray<BotPackOsTarget>;
  readonly recommendedModelTier: BotPackModelTier;
  readonly recommendedModelHint?: string | undefined;
  readonly permissions: BotPackPermissionManifest;
  readonly capabilitySlots: ReadonlyArray<BotPackCapabilitySlotSpec>;
  readonly dependencies: ReadonlyArray<BotTemplateDependency>;
  readonly bots: ReadonlyArray<BotPackMemberSpec>;
  readonly topology?: ReadonlyArray<BotPackTopologyEdge> | undefined;
  readonly migrations?: ReadonlyArray<BotPackMigrationHook> | undefined;
  readonly demoVideo?: BotTemplateDemoVideo | undefined;
  readonly supportedLocales?: ReadonlyArray<string> | undefined;
  readonly i18n?: BotStoreI18n | undefined;
  readonly tags?: ReadonlyArray<string> | undefined;
  readonly securityAudit?: BotPackSecurityAuditSummary | undefined;
  readonly protectionMode?: BotPackProtectionMode | undefined;
  readonly publisherType?: BotPackPublisherType | undefined;
  readonly licenseType?: string | undefined;
}

export interface BotPackFileBundle {
  readonly format: "botvis-botpack-v2";
  readonly exportedAt: string;
  readonly checksumSha256: string;
  readonly manifest: BotPackManifestV2;
}

export interface BotPackCapabilitySlotCandidate {
  readonly source: "byok" | "gateway" | "vault" | "connector" | "local_asset_hub" | "mcp";
  readonly id: string;
  readonly label: string;
  readonly detail: string;
  readonly domain?: McpConnectorDomain | undefined;
  readonly domains?: ReadonlyArray<McpConnectorDomain> | undefined;
  readonly compatibility?: McpConnectorCompatibility | undefined;
  readonly connectorId?: string | undefined;
  readonly toolNames?: ReadonlyArray<string> | undefined;
}

export interface BotPackCapabilitySlotProbe {
  readonly slotKey: string;
  readonly preferredCapabilityCode?: string | undefined;
  readonly label: string;
  readonly category: string;
  readonly expectedDomain?: McpConnectorDomain | undefined;
  readonly recommendedMcpName?: string | undefined;
  readonly installHint?: string | undefined;
  readonly required: boolean;
  readonly description: string;
  readonly status: "reusable" | "ready" | "missing_required" | "lazy_optional";
  readonly reusable: boolean;
  readonly reusableMessage: string | null;
  readonly candidates: ReadonlyArray<BotPackCapabilitySlotCandidate>;
  readonly recommendedCandidateId: string | null;
}

export interface BotPackCapabilitySlotBinding {
  readonly slotKey: string;
  readonly mode: "reused_local" | "official_gateway" | "deferred_lazy" | "custom";
  readonly targetSource?: BotPackCapabilitySlotCandidate["source"] | undefined;
  readonly targetId?: string | undefined;
  readonly targetLabel?: string | undefined;
  readonly targetDomain?: McpConnectorDomain | undefined;
  readonly targetToolNames?: ReadonlyArray<string> | undefined;
  readonly isCrossDomainOverride?: boolean | undefined;
  readonly note?: string | undefined;
  readonly boundAt?: string | undefined;
}

export interface BotPackPreflightReport {
  readonly slug: string;
  readonly name: string;
  readonly version: string;
  readonly kind: "single" | "cluster";
  readonly currentOs: BotPackOsTarget;
  readonly supportedOs: ReadonlyArray<BotPackOsTarget>;
  readonly osCompatible: boolean;
  readonly osWarning: string | null;
  readonly recommendedModelTier: BotPackModelTier;
  readonly currentModelTier: BotPackModelTier;
  readonly modelTierWarning: string | null;
  readonly permissions: BotPackPermissionManifest;
  readonly capabilitySlots: ReadonlyArray<BotPackCapabilitySlotProbe>;
  readonly dependencies: BotTemplateDependencyCheckResult;
  readonly requiredSlotsReady: boolean;
  readonly requiredDepsReady: boolean;
  readonly canInstall: boolean;
  readonly manifest: BotPackManifestV2;
}

export interface BotPackMemberLockEntry {
  readonly logicalKey: string;
  readonly botId: string;
  readonly installedName: string;
  readonly upstreamRemoved?: boolean | undefined;
  readonly upstreamRemovedAt?: string | undefined;
  readonly baseHashes: {
    readonly instructions: string;
    readonly starterPrompts: string;
    readonly skills: Readonly<Record<string, string>>;
    readonly managedFiles: Readonly<Record<string, string>>;
    readonly schedulePrompts: Readonly<Record<string, string>>;
  };
}

export interface BotPackRollbackSnapshotMeta {
  readonly snapshotId: string;
  readonly fromVersion: string;
  readonly toVersion: string;
  readonly createdAt: string;
  readonly path: string;
}

export interface BotPackLockRecord {
  readonly dataBindings?: DataBindings | undefined;
  readonly dataModels?: DataModel[] | undefined;
  readonly dataBotId?: string | undefined;
  readonly packInstanceId: string;
  readonly slug: string;
  readonly listingId: string | null;
  readonly source: "cloud" | "builtin" | "file";
  readonly name: string;
  readonly kind: "single" | "cluster";
  readonly version: string;
  readonly installedAt: string;
  readonly updatedAt: string;
  readonly detached: boolean;
  readonly installChannel?: BotAppInstallChannel | undefined;
  readonly protectionMode?: BotPackProtectionMode | undefined;
  readonly publisherType?: BotPackPublisherType | null | undefined;
  readonly licenseType?: string | null | undefined;
  readonly protectedContainerPath?: string | null | undefined;
  readonly dataDir: string;
  readonly baseSnapshotDir: string;
  readonly memberMap: Readonly<Record<string, BotPackMemberLockEntry>>;
  readonly scheduleIds: ReadonlyArray<string>;
  readonly webhookIds: ReadonlyArray<string>;
  readonly quickCommandIds: ReadonlyArray<string>;
  readonly connectorRefs: ReadonlyArray<string>;
  readonly slotBindings: Readonly<Record<string, BotPackCapabilitySlotBinding>>;
  readonly permissionsAccepted: BotPackPermissionManifest;
  readonly guardrails: BotPackGuardrailDefaults;
  readonly rollbackSnapshots: ReadonlyArray<BotPackRollbackSnapshotMeta>;
}

export interface BotPackInstallInput {
  readonly dataBindings?: DataBindings | undefined;
  readonly acceptedDataModels?: DataModel[] | undefined;
  readonly manifest?: BotPackManifestV2 | undefined;
  readonly templateId?: string | undefined;
  readonly cloudSlug?: string | undefined;
  readonly source?: "cloud" | "builtin" | "file" | undefined;
  readonly listingId?: string | null | undefined;
  readonly acceptPermissions?: boolean | undefined;
  readonly allowIncompatibleOs?: boolean | undefined;
  readonly slotBindings?: Readonly<Record<string, BotPackCapabilitySlotBinding>> | undefined;
  readonly locale?: "zh" | "en" | undefined;
  readonly autoBindDataModels?: boolean | undefined;
  readonly protectionMode?: BotPackProtectionMode | undefined;
  readonly publisherType?: BotPackPublisherType | undefined;
  readonly licenseType?: string | undefined;
  readonly enableAppTelemetry?: boolean | undefined;
  readonly attemptId?: string | undefined;
}

export interface BotPackInstallResult {
  readonly pack: BotPackLockRecord;
  readonly bots: ReadonlyArray<BotProfile>;
  readonly primaryBotId: string;
  readonly createdScheduleCount: number;
  readonly createdWebhookCount: number;
  readonly createdQuickCommandCount: number;
  readonly installedSystems?: ReadonlyArray<ManagedSystem> | undefined;
  readonly warnings: ReadonlyArray<string>;
}

export type BotPackMergeConflictResolution =
  | "keep_local"
  | "use_upstream"
  | "merge_both"
  | "custom";

export interface BotPackMergeConflict {
  readonly id: string;
  readonly memberLogicalKey: string;
  readonly botId: string;
  readonly botName: string;
  readonly field: "instructions" | "skill" | "starter_prompts" | "schedule_prompt" | "managed_file";
  readonly itemKey: string;
  readonly sectionHeading: string;
  readonly baseText: string;
  readonly localText: string;
  readonly upstreamText: string;
  readonly suggestedMergeText: string;
  readonly reason: string;
}

export interface BotPackMergeResolutionChoice {
  readonly conflictId: string;
  readonly resolution: BotPackMergeConflictResolution;
  readonly customText?: string | undefined;
}

export interface BotPackManagedFilePlanItem {
  readonly memberLogicalKey: string;
  readonly path: string;
  readonly action: "silent_update" | "three_way_merge" | "add" | "unchanged";
  readonly localModified: boolean;
}

export interface BotPackStructuralChangeSummary {
  readonly addedRequiredConnectors: ReadonlyArray<string>;
  readonly addedPermissions: ReadonlyArray<string>;
  readonly addedMembers: ReadonlyArray<{ readonly logicalKey: string; readonly name: string }>;
  readonly upstreamRemovedMembers: ReadonlyArray<{
    readonly logicalKey: string;
    readonly botId: string;
    readonly name: string;
  }>;
  readonly requiresExplicitConfirm: boolean;
}

export interface BotPackUpdatePlan {
  readonly packInstanceId: string;
  readonly slug: string;
  readonly currentVersion: string;
  readonly targetVersion: string;
  readonly detached: boolean;
  readonly protectionMode?: BotPackProtectionMode | undefined;
  readonly userPrivateProtected: ReadonlyArray<string>;
  readonly managedFiles: ReadonlyArray<BotPackManagedFilePlanItem>;
  readonly autoMergedSectionsCount: number;
  readonly mergeEngine: "llm_semantic" | "deterministic_section_3way";
  readonly conflicts: ReadonlyArray<BotPackMergeConflict>;
  readonly structuralChanges: BotPackStructuralChangeSummary;
  readonly mergedMemberPreview: Readonly<
    Record<
      string,
      {
        readonly instructions: string;
        readonly starterPrompts: ReadonlyArray<BotStarterPrompt>;
        readonly skills: Readonly<Record<string, string>>;
        readonly schedulePrompts: Readonly<Record<string, string>>;
        readonly managedFiles: Readonly<Record<string, string>>;
      }
    >
  >;
  readonly targetManifest: BotPackManifestV2;
}

export interface BotPackUpdateApplyInput {
  readonly targetManifest?: BotPackManifestV2 | undefined;
  readonly cloudSlug?: string | undefined;
  readonly resolutions?: ReadonlyArray<BotPackMergeResolutionChoice> | undefined;
  readonly confirmStructuralChanges?: boolean | undefined;
  readonly acceptedDataModels?: DataModel[] | undefined;
}

export interface BotPackUpdateApplyResult {
  readonly pack: BotPackLockRecord;
  readonly rollbackSnapshot: BotPackRollbackSnapshotMeta;
  readonly updatedBots: ReadonlyArray<BotProfile>;
  readonly upstreamRemovedBotIds: ReadonlyArray<string>;
  readonly migrationNotes: ReadonlyArray<string>;
}

export interface BotPackSmokeTestStep {
  readonly id: string;
  readonly label: string;
  readonly status: "pass" | "warn" | "fail";
  readonly detail: string;
}

export interface BotPackSmokeTestResult {
  readonly packInstanceId: string;
  readonly ok: boolean;
  readonly ranAt: string;
  readonly durationMs: number;
  readonly steps: ReadonlyArray<BotPackSmokeTestStep>;
}

export interface BotPackUninstallConnectorDisposition {
  readonly connectorRef: string;
  readonly totalRefCount: number;
  readonly action: "remove_exclusive" | "keep_shared";
  readonly sharedWith: ReadonlyArray<string>;
}

export interface BotPackUninstallPlan {
  readonly packInstanceId: string;
  readonly packName: string;
  readonly botIds: ReadonlyArray<string>;
  readonly botNames: ReadonlyArray<string>;
  readonly scheduleCount: number;
  readonly quickCommandCount: number;
  readonly webhookCount: number;
  readonly memoryCount: number;
  readonly dataDir: string;
  readonly dataDirBytes: number;
  readonly connectors: ReadonlyArray<BotPackUninstallConnectorDisposition>;
}

export interface BotPackUninstallInput {
  readonly dataDisposition: "backup" | "purge";
  readonly memoryDisposition: "backup" | "purge";
}

export interface BotPackUninstallResult {
  readonly packInstanceId: string;
  readonly deletedBotIds: ReadonlyArray<string>;
  readonly deletedScheduleIds: ReadonlyArray<string>;
  readonly deletedQuickCommandIds: ReadonlyArray<string>;
  readonly deletedWebhookIds: ReadonlyArray<string>;
  readonly removedConnectors: ReadonlyArray<string>;
  readonly preservedSharedConnectors: ReadonlyArray<string>;
  readonly backupDir: string | null;
  readonly purgedDataDir: boolean;
  readonly purgedMemoryCount: number;
}

export type BotPackSanitizeCategory =
  | "personal_path"
  | "private_project"
  | "internal_url"
  | "email"
  | "secret_token"
  | "model_abstraction";

export interface BotPackSanitizeFinding {
  readonly id: string;
  readonly category: BotPackSanitizeCategory;
  readonly memberLogicalKey: string;
  readonly field: string;
  readonly original: string;
  readonly replacement: string;
  readonly reason: string;
}

export interface BotPackBundlePathSpec {
  readonly sourcePath: string;
  readonly targetPath?: string | undefined;
  readonly botId?: string | undefined;
  readonly executable?: boolean | undefined;
}

export interface BotPackPortabilityReport {
  readonly bundleableLocalRefs: ReadonlyArray<string>;
  readonly detectedRuntimeDependencies: ReadonlyArray<string>;
  readonly bundledFileCount: number;
  readonly bundledTotalBytes: number;
  readonly danglingLocalRefs: ReadonlyArray<string>;
}

export interface BotPackSanitizePreviewInput {
  readonly botIds: ReadonlyArray<string>;
  readonly slug?: string | undefined;
  readonly name?: string | undefined;
  readonly customRoleLabel?: string | undefined;
  readonly avatar?: string | undefined;
  readonly description?: string | undefined;
  readonly overview?: string | undefined;
  readonly category?: string | undefined;
  readonly version?: string | undefined;
  readonly changelog?: string | undefined;
  readonly highlights?: ReadonlyArray<string> | undefined;
  readonly tags?: ReadonlyArray<string> | undefined;
  readonly demoVideo?: BotTemplateDemoVideo | undefined;
  readonly supportedLocales?: ReadonlyArray<string> | undefined;
  readonly i18n?: BotStoreI18n | undefined;
  readonly dependencies?: ReadonlyArray<BotTemplateDependency> | undefined;
  readonly os?: ReadonlyArray<BotPackOsTarget> | undefined;
  readonly includeSchedules?: boolean | undefined;
  readonly includeQuickCommands?: boolean | undefined;
  readonly includeSkills?: boolean | undefined;
  readonly includeManagedSystems?: boolean | undefined;
  readonly dataModels?: DataModel[] | undefined;
  readonly managedFiles?: ReadonlyArray<BotPackManagedFileSpec> | undefined;
  readonly managedFilesByBotId?:
    | Readonly<Record<string, ReadonlyArray<BotPackManagedFileSpec>>>
    | undefined;
  readonly bundlePaths?: ReadonlyArray<BotPackBundlePathSpec> | undefined;
}

export interface BotPackSanitizePreviewResult {
  readonly manifest: BotPackManifestV2;
  readonly findings: ReadonlyArray<BotPackSanitizeFinding>;
  readonly abstractedModelTier: BotPackModelTier;
  readonly detectedCapabilities: ReadonlyArray<string>;
  readonly detectedSecrets: ReadonlyArray<BotPackSecretRequirement>;
}

// B6 · Feishu Real Open API Connector Configuration & Sync Result

export type FeishuAuthMode = "app_credentials" | "oauth";
export type FeishuTargetType = "bitable" | "docx";

export interface FeishuConnectorConfig {
  readonly configured: boolean;
  readonly authMode: FeishuAuthMode;
  readonly appId: string;
  readonly hasAppSecret: boolean;
  readonly hasOAuthToken: boolean;
  readonly targetType: FeishuTargetType;
  readonly appToken: string;
  readonly tableId: string;
  readonly docToken: string;
  readonly baseUrl: string;
  readonly fieldMapping: {
    readonly titleField: string;
    readonly kindField: string;
    readonly contentField: string;
    readonly sourceUrlField: string;
    readonly attachmentField: string;
  };
  readonly updatedAt: string | null;
}

export interface FeishuConnectorConfigPatch {
  readonly authMode?: FeishuAuthMode | undefined;
  readonly appId?: string | undefined;
  readonly appSecret?: string | undefined;
  readonly clearAppSecret?: boolean | undefined;
  readonly oauthAccessToken?: string | undefined;
  readonly clearOAuthToken?: boolean | undefined;
  readonly targetType?: FeishuTargetType | undefined;
  readonly appToken?: string | undefined;
  readonly tableId?: string | undefined;
  readonly docToken?: string | undefined;
  readonly baseUrl?: string | undefined;
  readonly fieldMapping?: Partial<FeishuConnectorConfig["fieldMapping"]> | undefined;
}

export interface FeishuSyncAssetResult {
  readonly ok: boolean;
  readonly recordId: string | null;
  readonly fileToken: string | null;
  readonly targetUrl: string | null;
  readonly error: string | null;
}
