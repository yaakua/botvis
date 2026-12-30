import type {
  CloudStoreListingLike,
  StoreInstalledPackLike,
  StoreProtectionMode,
  StorePublisherType,
} from "@t3tools/client-runtime/bot-store";

export type MobileCloudBotStoreListing = CloudStoreListingLike;

export interface MobileCloudBotStoreVersion {
  readonly id: string;
  readonly listingId: string;
  readonly version: string;
  readonly changelog: string;
  readonly reviewStatus?: string | undefined;
  readonly reviewNote?: string | null | undefined;
  readonly reviewedAt?: string | null | undefined;
  readonly createdAt: string;
}

export interface MobileLocalBotStoreLink {
  readonly botId: string;
  readonly role: "published" | "installed";
  readonly listingId: string;
  readonly slug: string;
  readonly version: string;
  readonly syncedAt: string;
}

export interface MobileCloudBotStoreListResult {
  readonly items: ReadonlyArray<MobileCloudBotStoreListing>;
  readonly total: number;
  readonly localLinks: ReadonlyArray<MobileLocalBotStoreLink>;
  readonly remoteError: string | null;
}

export interface MobileBotPackCapabilitySlotCandidate {
  readonly source: string;
  readonly id: string;
  readonly label: string;
  readonly detail?: string | undefined;
  readonly domain?: string | undefined;
  readonly compatibility?: "exact" | "same_domain" | "cross_domain" | undefined;
  readonly toolNames?: ReadonlyArray<string> | undefined;
}

export interface MobileBotPackCapabilitySlotProbe {
  readonly slotKey: string;
  readonly preferredCapabilityCode?: string | undefined;
  readonly label: string;
  readonly required: boolean;
  readonly description: string;
  readonly status: "reusable" | "ready" | "missing_required" | "lazy_optional";
  readonly reusable: boolean;
  readonly reusableMessage: string | null;
  readonly candidates: ReadonlyArray<MobileBotPackCapabilitySlotCandidate>;
  readonly recommendedCandidateId: string | null;
}

export interface MobileBotPackCapabilitySlotBinding {
  readonly slotKey: string;
  readonly mode: "reused_local" | "official_gateway" | "deferred_lazy" | "custom";
  readonly targetSource?: string | undefined;
  readonly targetId?: string | undefined;
  readonly targetLabel?: string | undefined;
  readonly targetDomain?: string | undefined;
  readonly targetToolNames?: ReadonlyArray<string> | undefined;
  readonly isCrossDomainOverride?: boolean | undefined;
}

export interface MobileBotPackDependencyItem {
  readonly id: string;
  readonly name: string;
  readonly required: boolean;
  readonly installed: boolean;
  readonly version?: string | null | undefined;
  readonly reason?: string | undefined;
  readonly installHint?: string | undefined;
}

export interface MobileBotPackDependencyCheckResult {
  readonly allSatisfied: boolean;
  readonly requiredSatisfied: boolean;
  readonly items: ReadonlyArray<MobileBotPackDependencyItem>;
}

export interface MobileBotPackPermissionManifest {
  readonly filesystem?: ReadonlyArray<string> | undefined;
  readonly network?: ReadonlyArray<string> | undefined;
  readonly shell?: ReadonlyArray<string> | undefined;
  readonly connectors?: ReadonlyArray<unknown> | undefined;
  readonly secrets?: ReadonlyArray<string> | undefined;
}

export interface MobileBotPackPreflightReport {
  readonly slug: string;
  readonly name: string;
  readonly version: string;
  readonly kind: "single" | "cluster";
  readonly currentOs: string;
  readonly supportedOs: ReadonlyArray<string>;
  readonly osCompatible: boolean;
  readonly osWarning: string | null;
  readonly recommendedModelTier: string;
  readonly currentModelTier: string;
  readonly modelTierWarning: string | null;
  readonly permissions: MobileBotPackPermissionManifest;
  readonly capabilitySlots: ReadonlyArray<MobileBotPackCapabilitySlotProbe>;
  readonly dependencies: MobileBotPackDependencyCheckResult;
  readonly requiredSlotsReady: boolean;
  readonly requiredDepsReady: boolean;
  readonly canInstall: boolean;
}

export interface MobileBotPackMemberLockEntry {
  readonly logicalKey: string;
  readonly botId: string;
  readonly installedName: string;
  readonly upstreamRemoved?: boolean | undefined;
}

export interface MobileBotPackRollbackSnapshotMeta {
  readonly snapshotId: string;
  readonly fromVersion: string;
  readonly toVersion: string;
  readonly createdAt: string;
}

export interface MobileBotPackLockRecord extends StoreInstalledPackLike {
  readonly source: "cloud" | "builtin" | "file";
  readonly name: string;
  readonly kind: "single" | "cluster";
  readonly installedAt: string;
  readonly updatedAt: string;
  readonly protectionMode?: StoreProtectionMode | undefined;
  readonly publisherType?: StorePublisherType | null | undefined;
  readonly dataDir: string;
  readonly memberMap: Readonly<Record<string, MobileBotPackMemberLockEntry>>;
  readonly rollbackSnapshots: ReadonlyArray<MobileBotPackRollbackSnapshotMeta>;
}

export interface MobileBotPackInstallInput {
  readonly cloudSlug?: string | undefined;
  readonly templateId?: string | undefined;
  readonly source?: "cloud" | "builtin" | "file" | undefined;
  readonly listingId?: string | null | undefined;
  readonly acceptPermissions?: boolean | undefined;
  readonly allowIncompatibleOs?: boolean | undefined;
  readonly slotBindings?: Readonly<Record<string, MobileBotPackCapabilitySlotBinding>> | undefined;
  readonly locale?: "zh" | "en" | undefined;
  readonly autoBindDataModels?: boolean | undefined;
  readonly enableAppTelemetry?: boolean | undefined;
  readonly attemptId?: string | undefined;
}

export interface MobileBotPackInstallResult {
  readonly pack: MobileBotPackLockRecord;
  readonly primaryBotId: string;
  readonly createdScheduleCount: number;
  readonly createdWebhookCount: number;
  readonly createdQuickCommandCount: number;
  readonly warnings: ReadonlyArray<string>;
}

export interface MobileBotPackMergeConflict {
  readonly id: string;
  readonly memberLogicalKey: string;
  readonly botId: string;
  readonly botName: string;
  readonly field: string;
  readonly itemKey: string;
  readonly sectionHeading: string;
  readonly reason: string;
}

export interface MobileBotPackStructuralChangeSummary {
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

export interface MobileBotPackUpdatePlan {
  readonly packInstanceId: string;
  readonly slug: string;
  readonly currentVersion: string;
  readonly targetVersion: string;
  readonly detached: boolean;
  readonly protectionMode?: StoreProtectionMode | undefined;
  readonly userPrivateProtected: ReadonlyArray<string>;
  readonly autoMergedSectionsCount: number;
  readonly conflicts: ReadonlyArray<MobileBotPackMergeConflict>;
  readonly structuralChanges: MobileBotPackStructuralChangeSummary;
  readonly targetManifest?:
    | {
        readonly dataModels?: ReadonlyArray<unknown> | undefined;
      }
    | undefined;
}

export interface MobileCloudBotStorePullResult {
  readonly action: "installed" | "updated";
  readonly installedVersion: string;
  readonly bot: {
    readonly id: string;
    readonly name: string;
  };
}

export interface MobileBotPackUpdateApplyResult {
  readonly pack: MobileBotPackLockRecord;
  readonly migrationNotes: ReadonlyArray<string>;
}

export interface MobileBotPackSmokeTestStep {
  readonly id: string;
  readonly label: string;
  readonly status: "pass" | "warn" | "fail";
  readonly detail: string;
}

export interface MobileBotPackSmokeTestResult {
  readonly packInstanceId: string;
  readonly ok: boolean;
  readonly ranAt: string;
  readonly durationMs: number;
  readonly steps: ReadonlyArray<MobileBotPackSmokeTestStep>;
}

export interface MobileBotPackUninstallPlan {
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
}

export interface MobileBotPackUninstallResult {
  readonly packInstanceId: string;
  readonly deletedBotIds: ReadonlyArray<string>;
  readonly backupDir: string | null;
  readonly purgedDataDir: boolean;
  readonly purgedMemoryCount: number;
}
