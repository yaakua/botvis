export type StoreArtifactKind = "source" | "release";

export interface DeveloperVersionArtifactSummary {
  readonly available: boolean;
  readonly sha256: string | null;
  readonly sizeBytes: number | null;
  readonly fileCount: number | null;
  readonly includedSystems: ReadonlyArray<string>;
  readonly uploadedAt: string | null;
}

export interface DeveloperAppVersionItem {
  readonly versionId: string;
  readonly version: string;
  readonly changelog: string;
  readonly reviewStatus: string;
  readonly createdAt: string;
  readonly artifacts: {
    readonly source: DeveloperVersionArtifactSummary;
    readonly release: DeveloperVersionArtifactSummary;
  };
}

export interface DeveloperAppVersionsResponse {
  readonly listingId: string;
  readonly slug: string;
  readonly versions: ReadonlyArray<DeveloperAppVersionItem>;
}

export interface DeveloperWorkspaceGitStatus {
  readonly engine?: "system" | "builtin";
  readonly gitAvailable: boolean;
  readonly initialized: boolean;
  readonly branch: string | null;
  readonly headCommit: string | null;
  readonly headTag: string | null;
  readonly dirtyFileCount: number;
  readonly changedFiles: ReadonlyArray<string>;
  readonly lastSnapshotAt: string | null;
}

export interface DeveloperAppWorkspaceStatus {
  readonly slug: string;
  readonly listingId: string | null;
  readonly workspaceDir: string;
  readonly linkedBotIds: ReadonlyArray<string>;
  readonly linkedBotNames: ReadonlyArray<string>;
  readonly linked: boolean;
  readonly latestVersion: string | null;
  readonly pendingArtifactVersion: string | null;
  readonly lastArtifactError: string | null;
  readonly git: DeveloperWorkspaceGitStatus;
  readonly updatedAt: string | null;
}

export interface DeveloperWorkspaceSyncInput {
  readonly commitMessage?: string | undefined;
  readonly tagVersion?: string | undefined;
  readonly botIds?: ReadonlyArray<string> | undefined;
  readonly listingId?: string | undefined;
}

export interface DeveloperWorkspaceSyncResult {
  readonly ok: boolean;
  readonly workspace: DeveloperAppWorkspaceStatus;
  readonly committed: boolean;
  readonly commitHash: string | null;
  readonly snapshotId: string | null;
  readonly gitAvailable: boolean;
}

export interface DeveloperWorkspaceCheckoutInput {
  readonly gitRef?: string | undefined;
  readonly listingId: string;
  readonly slug: string;
  readonly version?: string | undefined;
}

export interface DeveloperWorkspaceCheckoutResult {
  readonly ok: boolean;
  readonly workspace: DeveloperAppWorkspaceStatus;
  readonly version: string;
  readonly sha256: string;
  readonly restoredBotIds: ReadonlyArray<string>;
  readonly restoredSystemSlugs: ReadonlyArray<string>;
  readonly warnings: ReadonlyArray<string>;
}

export interface DeveloperWorkspaceRelinkInput {
  readonly listingId: string;
  readonly slug: string;
  readonly botIds: ReadonlyArray<string>;
}

export interface DeveloperWorkspaceRelinkResult {
  readonly ok: boolean;
  readonly workspace: DeveloperAppWorkspaceStatus;
}

export interface DeveloperBundleSecretFinding {
  readonly file: string;
  readonly line: number;
  readonly rule: string;
  readonly message: string;
}

export interface DeveloperWorkspaceBundlePreview {
  readonly slug: string;
  readonly version: string;
  readonly sourceSha256: string;
  readonly sourceSizeBytes: number;
  readonly sourceFiles: ReadonlyArray<string>;
  readonly releaseSha256: string;
  readonly releaseSizeBytes: number;
  readonly releaseFiles: ReadonlyArray<string>;
  readonly excludedCount: number;
  readonly secretScanPassed: boolean;
  readonly secretFindings: ReadonlyArray<DeveloperBundleSecretFinding>;
}

export type SandboxEnvironmentMode = "persistent" | "fresh";

export type SandboxEnvironmentStatus = "stopped" | "starting" | "running" | "error";

export interface SandboxRuntimeBannerInfo {
  readonly isSandbox: boolean;
  readonly mode: SandboxEnvironmentMode | null;
  readonly profileId: string | null;
  readonly inheritHostMcp: boolean;
  readonly assetHubPort: number | null;
  readonly dataDir: string | null;
}

export interface SandboxEnvironmentInstance {
  readonly id: string;
  readonly profileId: string;
  readonly label: string;
  readonly mode: SandboxEnvironmentMode;
  readonly status: SandboxEnvironmentStatus;
  readonly inheritHostMcp: boolean;
  readonly port: number | null;
  readonly assetHubPort: number | null;
  readonly url: string | null;
  readonly dataDir: string;
  readonly pid: number | null;
  readonly sideloadedSlugs: ReadonlyArray<string>;
  readonly createdAt: string;
  readonly lastStartedAt: string | null;
  readonly error?: string | undefined;
}

export interface StartSandboxEnvironmentInput {
  readonly mode: SandboxEnvironmentMode;
  readonly profileId?: string | undefined;
  readonly label?: string | undefined;
  readonly inheritHostMcp?: boolean | undefined;
  readonly autoSideloadSlug?: string | undefined;
}

export interface SideloadSandboxAppInput {
  readonly slug: string;
  readonly botIds?: ReadonlyArray<string> | undefined;
  readonly versionLabel?: string | undefined;
}

export interface SideloadSandboxAppResult {
  readonly ok: boolean;
  readonly sandboxId: string;
  readonly slug: string;
  readonly packInstanceId: string;
  readonly installedBotIds: ReadonlyArray<string>;
  readonly devBuildVersion: string;
  readonly systemSlugs: ReadonlyArray<string>;
}

export interface InstallLocalDevAppInput {
  readonly botIds?: ReadonlyArray<string> | undefined;
  readonly versionLabel?: string | undefined;
  readonly autoStartSystems?: boolean | undefined;
}

export interface InstallLocalDevAppResult {
  readonly ok: true;
  readonly slug: string;
  readonly packInstanceId: string;
  readonly primaryBotId: string;
  readonly installedBotIds: ReadonlyArray<string>;
  readonly devBuildVersion: string;
  readonly systemSlugs: ReadonlyArray<string>;
  readonly updated: boolean;
  readonly warnings: ReadonlyArray<string>;
}

export interface UninstallLocalDevAppResult {
  readonly ok: true;
  readonly slug: string;
  readonly packInstanceId: string;
  readonly deletedBotIds: ReadonlyArray<string>;
  readonly deletedSystemSlugs: ReadonlyArray<string>;
}
