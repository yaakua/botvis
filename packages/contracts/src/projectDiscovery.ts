import * as Schema from "effect/Schema";
import { ProjectId, TrimmedNonEmptyString } from "./baseSchemas.ts";

export const ExternalProjectSource = Schema.Literals([
  "t3code",
  "upcomputer",
  "paseo",
  "orca",
  "codex",
  "claudeCode",
  "opencode",
  "botvais",
  "vscode",
  "cursor",
]);
export type ExternalProjectSource = typeof ExternalProjectSource.Type;

export const DiscoveredDirectoryProjectKind = Schema.Literals([
  "git",
  "git-worktree",
  "monorepo",
  "multi-platform",
  "package",
  "project",
]);
export type DiscoveredDirectoryProjectKind = typeof DiscoveredDirectoryProjectKind.Type;

const DiscoveredDirectoryProjectFields = {
  path: TrimmedNonEmptyString,
  displayPath: TrimmedNonEmptyString,
  suggestedTitle: TrimmedNonEmptyString,
  directoryName: Schema.optional(TrimmedNonEmptyString),
  packageName: Schema.optional(TrimmedNonEmptyString),
  kind: DiscoveredDirectoryProjectKind,
  markers: Schema.Array(Schema.String),
  confidence: Schema.Number,
  gitRemoteUrl: Schema.optional(Schema.String),
  alreadyAdded: Schema.Boolean,
  existingProjectId: Schema.optional(ProjectId),
};

export const DiscoveredDirectorySubproject = Schema.Struct(DiscoveredDirectoryProjectFields);
export type DiscoveredDirectorySubproject = typeof DiscoveredDirectorySubproject.Type;

export const DiscoveredDirectoryProject = Schema.Struct({
  ...DiscoveredDirectoryProjectFields,
  subprojects: Schema.optional(Schema.Array(DiscoveredDirectorySubproject)),
});
export type DiscoveredDirectoryProject = typeof DiscoveredDirectoryProject.Type;

export const ProjectDiscoveryScanDirectoryInput = Schema.Struct({
  rootPath: TrimmedNonEmptyString,
  maxDepth: Schema.optional(Schema.Number),
  excludeDirectories: Schema.optional(Schema.Array(Schema.String)),
});
export type ProjectDiscoveryScanDirectoryInput = typeof ProjectDiscoveryScanDirectoryInput.Type;

export const ProjectDiscoveryScanDirectoryResult = Schema.Struct({
  rootPath: TrimmedNonEmptyString,
  scannedDirectories: Schema.Number,
  truncated: Schema.Boolean,
  candidates: Schema.Array(DiscoveredDirectoryProject),
});
export type ProjectDiscoveryScanDirectoryResult = typeof ProjectDiscoveryScanDirectoryResult.Type;

export const DiscoveredExternalProject = Schema.Struct({
  path: TrimmedNonEmptyString,
  displayPath: TrimmedNonEmptyString,
  suggestedTitle: TrimmedNonEmptyString,
  sources: Schema.Array(ExternalProjectSource),
  existsOnDisk: Schema.Boolean,
  isGitRepo: Schema.Boolean,
  alreadyAdded: Schema.Boolean,
  existingProjectId: Schema.optional(ProjectId),
});
export type DiscoveredExternalProject = typeof DiscoveredExternalProject.Type;

export const ProjectDiscoveryDiscoverExternalInput = Schema.Struct({
  sources: Schema.optional(Schema.Array(ExternalProjectSource)),
});
export type ProjectDiscoveryDiscoverExternalInput =
  typeof ProjectDiscoveryDiscoverExternalInput.Type;

export const ProjectDiscoveryDiscoverExternalResult = Schema.Struct({
  projects: Schema.Array(DiscoveredExternalProject),
  detectedSources: Schema.Array(ExternalProjectSource),
});
export type ProjectDiscoveryDiscoverExternalResult =
  typeof ProjectDiscoveryDiscoverExternalResult.Type;

export const ProjectDiscoveryPickDirectoryInput = Schema.Struct({
  initialPath: Schema.optional(Schema.String),
});
export type ProjectDiscoveryPickDirectoryInput = typeof ProjectDiscoveryPickDirectoryInput.Type;

export const ProjectDiscoveryPickDirectoryResult = Schema.Struct({
  path: Schema.NullOr(TrimmedNonEmptyString),
});
export type ProjectDiscoveryPickDirectoryResult = typeof ProjectDiscoveryPickDirectoryResult.Type;

export class ProjectDiscoveryError extends Schema.TaggedError<ProjectDiscoveryError>()(
  "ProjectDiscoveryError",
  {
    message: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {}
