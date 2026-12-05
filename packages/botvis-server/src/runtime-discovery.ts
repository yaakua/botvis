// @effect-diagnostics globalDate:off
import * as NodePath from "node:path";
import type {
  ProjectCandidate,
  ProjectInstance,
  ProjectRootGroup,
  ScanCheckpoint,
} from "@botvis/contracts";
import {
  ProjectDiscovery,
  mergeIncrementalProject,
  stableId,
  stableProjectKey,
  type ArtifactStore,
} from "@botvis/discovery";
import type { BotvisProjectionsStore } from "@botvis/execution";
import { NotFoundError, ValidationError } from "./errors.ts";

export interface DiscoveryScanContext {
  readonly store: BotvisProjectionsStore;
  readonly artifacts: ArtifactStore;
  readonly activeScans: Map<string, AbortController>;
  readonly scanCheckpoints: Map<string, ScanCheckpoint>;
  readonly saveProjectFull: (project: ProjectInstance) => ProjectInstance;
  readonly publishDomainEvent: (
    aggregateType: string,
    aggregateId: string,
    type: string,
    payload: Record<string, unknown>,
  ) => void;
}

export async function runIncrementalRootGroupScan(
  ctx: DiscoveryScanContext,
  rootGroupId: string,
): Promise<{
  rootGroup: ProjectRootGroup;
  checkpoint: ScanCheckpoint;
  candidates: ProjectCandidate[];
  promotedProjects: ProjectInstance[];
  missingProjectIds: string[];
  processedDirectories: number;
}> {
  const group = ctx.store.listRootGroups().find((g) => g.id === rootGroupId);
  if (!group) throw new NotFoundError(`Project root group "${rootGroupId}" not found`);

  const controller = new AbortController();
  ctx.activeScans.set(rootGroupId, controller);
  ctx.store.saveRootGroup({ ...group, status: "scanning" });

  try {
    const existingCandidates = new Map(
      ctx.store
        .listCandidates()
        .filter((c) => c.rootGroupId === rootGroupId)
        .map((c) => [c.realPath, c]),
    );
    const existingProjects = ctx.store.listProjects();
    const result = await new ProjectDiscovery(group).scan({
      existingProjects,
      artifactStore: ctx.artifacts,
      signal: controller.signal,
      onCheckpoint: (cp) => {
        ctx.scanCheckpoints.set(rootGroupId, cp);
      },
    });

    const mergedCandidates: ProjectCandidate[] = result.candidates.map((cand) => {
      const prev = existingCandidates.get(cand.realPath);
      if (prev && (prev.reviewState === "ignored" || prev.reviewState === "confirmed_folder")) {
        return { ...cand, reviewState: prev.reviewState };
      }
      return cand;
    });
    ctx.store.saveCandidates(mergedCandidates);

    const promotedProjects: ProjectInstance[] = [];
    for (const cand of mergedCandidates) {
      if (cand.reviewState !== "confirmed_project") continue;
      const stableKey = stableProjectKey(group.hostId, cand.realPath, cand.gitCommonDir ?? null);
      const existing = existingProjects.find(
        (p) => p.stableKey === stableKey || p.realPath === cand.realPath,
      );
      const project = existing
        ? mergeIncrementalProject(existing, cand)
        : ProjectDiscovery.toProject(cand, group);
      promotedProjects.push(ctx.saveProjectFull(project));
    }

    for (const missingId of result.missingProjectIds) {
      const missingProj = ctx.store.getProject(missingId);
      if (missingProj && missingProj.status !== "missing") {
        const updated: ProjectInstance = {
          ...missingProj,
          status: "missing",
          updatedAt: new Date().toISOString(),
        };
        ctx.saveProjectFull(updated);
        ctx.publishDomainEvent("project", updated.id, "project.marked_missing", {
          project: updated,
        });
      }
    }

    const hasPending = mergedCandidates.some((c) => c.reviewState === "pending");
    const updatedGroup = ctx.store.saveRootGroup({
      ...group,
      status: result.aborted ? "idle" : hasPending ? "needs_review" : "idle",
      lastScanAt: new Date().toISOString(),
    });
    ctx.scanCheckpoints.set(rootGroupId, result.checkpoint);
    ctx.publishDomainEvent("root_group", rootGroupId, "scan.completed", {
      rootGroupId,
      candidateCount: mergedCandidates.length,
      promotedCount: promotedProjects.length,
      missingProjectIds: result.missingProjectIds,
    });

    return {
      rootGroup: updatedGroup,
      checkpoint: result.checkpoint,
      candidates: mergedCandidates,
      promotedProjects,
      missingProjectIds: result.missingProjectIds,
      processedDirectories: result.processedDirectories,
    };
  } finally {
    ctx.activeScans.delete(rootGroupId);
  }
}

export function confirmProjectCandidate(
  ctx: Pick<DiscoveryScanContext, "store" | "saveProjectFull" | "publishDomainEvent">,
  candidateId: string,
  input: {
    decision: "confirmed_project" | "confirmed_folder";
    name?: string | undefined;
    userTags?: string[] | undefined;
    aliases?: string[] | undefined;
    userLogoRef?: string | null | undefined;
  },
): { candidate: ProjectCandidate; project: ProjectInstance | null } {
  if (input.decision !== "confirmed_project" && input.decision !== "confirmed_folder") {
    throw new ValidationError(`Invalid candidate decision "${String(input.decision)}"`);
  }
  const candidate = ctx.store.listCandidates().find((c) => c.id === candidateId);
  if (!candidate) throw new NotFoundError(`Project candidate "${candidateId}" not found`);

  const updatedCandidate: ProjectCandidate = { ...candidate, reviewState: input.decision };
  ctx.store.saveCandidates([updatedCandidate]);

  let project: ProjectInstance | null = null;
  if (input.decision === "confirmed_project") {
    const group = ctx.store.listRootGroups().find((g) => g.id === candidate.rootGroupId);
    if (!group) throw new NotFoundError(`Project root group "${candidate.rootGroupId}" not found`);
    const next = ProjectDiscovery.toProject(updatedCandidate, group, {
      ...(input.name !== undefined ? { name: input.name } : {}),
      ...(input.userTags !== undefined ? { userTags: input.userTags } : {}),
      ...(input.aliases !== undefined ? { aliases: input.aliases } : {}),
      ...(input.userLogoRef !== undefined ? { userLogoRef: input.userLogoRef } : {}),
    });
    project = ctx.saveProjectFull(next);
    ctx.publishDomainEvent("project", project.id, "project.confirmed", { project });
  }
  return { candidate: updatedCandidate, project };
}

export function saveProjectFullRecord(
  store: BotvisProjectionsStore,
  project: ProjectInstance,
): ProjectInstance {
  const saved = store.saveProject(project);
  store.sqliteHandle
    .prepare(
      `UPDATE projects
       SET aliases = ?, user_logo_ref = ?, logo_ref = ?, kind = ?, scan_fingerprint = ?, last_seen_at = ?
       WHERE id = ?`,
    )
    .run(
      JSON.stringify(saved.aliases),
      saved.userLogoRef,
      saved.logoRef,
      saved.kind,
      saved.scanFingerprint,
      saved.lastSeenAt,
      saved.id,
    );
  return store.getProject(saved.id) ?? saved;
}

export function updateProjectRecord(
  ctx: Pick<DiscoveryScanContext, "store" | "saveProjectFull" | "publishDomainEvent">,
  projectId: string,
  patch: {
    name?: string | undefined;
    userTags?: string[] | undefined;
    aliases?: string[] | undefined;
    userLogoRef?: string | null | undefined;
    resetAutoDetection?: boolean | undefined;
  },
): ProjectInstance {
  const existing = ctx.store.getProject(projectId);
  if (!existing) throw new NotFoundError(`Project "${projectId}" not found`);
  let next: ProjectInstance = {
    ...existing,
    name: patch.name !== undefined ? patch.name.trim() || existing.name : existing.name,
    userTags: patch.userTags !== undefined ? [...patch.userTags] : existing.userTags,
    aliases: patch.aliases !== undefined ? [...patch.aliases] : existing.aliases,
    userLogoRef: patch.userLogoRef !== undefined ? patch.userLogoRef : existing.userLogoRef,
    updatedAt: new Date().toISOString(),
  };
  if (patch.resetAutoDetection) {
    const candidate = ctx.store.listCandidates().find((c) => c.realPath === existing.realPath);
    if (candidate) next = mergeIncrementalProject(next, candidate, { resetAutoDetection: true });
  }
  const saved = ctx.saveProjectFull(next);
  ctx.publishDomainEvent("project", saved.id, "project.updated", { project: saved });
  return saved;
}

export interface WorkspaceProjectSyncInput {
  readonly name?: string | undefined;
  readonly path: string;
  readonly defaultBranch?: string | null | undefined;
}

export function syncWorkspaceProjectRecords(
  ctx: Pick<DiscoveryScanContext, "store" | "saveProjectFull" | "publishDomainEvent">,
  items: ReadonlyArray<WorkspaceProjectSyncInput>,
): { syncedCount: number; projects: ProjectInstance[] } {
  const existing = ctx.store.listProjects();
  const existingPaths = new Set(existing.map((project) => NodePath.resolve(project.realPath)));
  const existingKeys = new Set(existing.map((project) => project.stableKey));
  const now = new Date().toISOString();
  let syncedCount = 0;

  for (const item of items) {
    const trimmedPath = item.path.trim();
    if (!trimmedPath) continue;
    const normalizedPath = NodePath.resolve(trimmedPath);
    const stableKey = stableProjectKey("local", normalizedPath, null);
    if (existingPaths.has(normalizedPath) || existingKeys.has(stableKey)) continue;

    const project: ProjectInstance = {
      id: stableId("project", stableKey),
      rootGroupId: "workspace",
      hostId: "local",
      stableKey,
      name: item.name?.trim() || NodePath.basename(normalizedPath) || normalizedPath,
      realPath: normalizedPath,
      workspaceRoot: normalizedPath,
      gitCommonDir: null,
      remoteUrl: null,
      defaultBranch: item.defaultBranch?.trim() || null,
      scanFingerprint: `workspace:${stableKey}`,
      kind: "unknown",
      derivedTags: ["workspace"],
      userTags: [],
      aliases: [],
      logoRef: null,
      userLogoRef: null,
      logoArtifactId: null,
      status: "active",
      healthStatus: "unknown",
      healthSource: null,
      healthSummary: null,
      healthObservedAt: null,
      lastSeenAt: now,
      createdAt: now,
      updatedAt: now,
    };
    ctx.saveProjectFull(project);
    existingPaths.add(normalizedPath);
    existingKeys.add(stableKey);
    syncedCount += 1;
  }

  if (syncedCount > 0) {
    ctx.publishDomainEvent("project", "workspace", "projects.synced", { syncedCount });
  }
  return { syncedCount, projects: ctx.store.listProjects() };
}
