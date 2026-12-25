import type {
  BotMemoryCategory,
  BotMemoryRecallMode,
  MemoryProposal,
  MemoryProposalTargetScope,
  ProjectInstance,
} from "@botvis/contracts";

import type { ResolveMemoryProposalRequest } from "../api.ts";

export interface MemoryProposalDraft {
  readonly content: string;
  readonly summary: string;
  readonly category: BotMemoryCategory;
  readonly recallMode: BotMemoryRecallMode;
  readonly targetScope: MemoryProposalTargetScope;
  readonly targetProjectId: string | null;
  readonly skillName: string;
}

export const MEMORY_PROPOSAL_CATEGORIES: ReadonlyArray<BotMemoryCategory> = [
  "constraint",
  "preference",
  "fact",
  "lesson",
];

export function isHistoryBackfillProposal(proposal: Pick<MemoryProposal, "id">): boolean {
  return proposal.id.startsWith("history_v1_proposal_");
}

export function isAnomalyMemoryProposal(proposal: Pick<MemoryProposal, "diagnostic">): boolean {
  return proposal.diagnostic?.kind === "session_anomaly";
}

export function shouldUseGlobalProposalResolve(proposal: Pick<MemoryProposal, "botId">): boolean {
  return !proposal.botId || proposal.botId === "global";
}

export function buildMemoryProposalDraft(
  proposal: MemoryProposal,
  fallbackProjectId?: string | null,
): MemoryProposalDraft {
  return {
    content: proposal.proposedContent,
    summary: proposal.proposedSummary ?? "",
    category: proposal.category ?? "fact",
    recallMode: proposal.proposedRecallMode ?? "auto",
    targetScope: proposal.targetScope,
    targetProjectId: proposal.targetProjectId ?? fallbackProjectId ?? null,
    skillName: proposal.proposedSkillName ?? "",
  };
}

export function canEditProposalScope(proposal: Pick<MemoryProposal, "action">): boolean {
  return proposal.action === "add" || proposal.action === "promote_memory";
}

export function getEditableProposalScopes(input: {
  readonly proposal: Pick<MemoryProposal, "action" | "botId" | "targetScope">;
  readonly hasProjects: boolean;
}): ReadonlyArray<MemoryProposalTargetScope> {
  if (!canEditProposalScope(input.proposal)) {
    return [input.proposal.targetScope];
  }
  const hasBot = Boolean(input.proposal.botId && input.proposal.botId !== "global");
  const scopes: MemoryProposalTargetScope[] = [];
  if (hasBot) scopes.push("bot");
  if (input.hasProjects || input.proposal.targetScope === "project") {
    scopes.push("project");
  }
  scopes.push("global");
  if (input.proposal.targetScope === "conversation" && !scopes.includes("conversation") && hasBot) {
    scopes.push("conversation");
  }
  return scopes;
}

export function buildResolveInputFromDraft(
  proposal: MemoryProposal,
  draft: MemoryProposalDraft,
): ResolveMemoryProposalRequest {
  const trimmedContent = draft.content.trim();
  const trimmedSummary = draft.summary.trim();
  const trimmedSkillName = draft.skillName.trim();
  const origSummary = (proposal.proposedSummary ?? "").trim();
  const origSkillName = (proposal.proposedSkillName ?? "").trim();
  const origCategory = proposal.category ?? "fact";
  const origRecallMode: BotMemoryRecallMode = proposal.proposedRecallMode ?? "auto";
  const effectiveTargetProjectId =
    draft.targetScope === "project" ? draft.targetProjectId?.trim() || null : null;
  const origTargetProjectId =
    proposal.targetScope === "project" ? (proposal.targetProjectId ?? null) : null;

  const contentChanged = trimmedContent !== proposal.proposedContent.trim();
  const summaryChanged = trimmedSummary !== origSummary;
  const categoryChanged =
    proposal.action !== "forget" &&
    proposal.action !== "promote_to_skill" &&
    draft.category !== origCategory;
  const recallModeChanged =
    proposal.action !== "forget" &&
    proposal.action !== "promote_to_skill" &&
    draft.recallMode !== origRecallMode;
  const scopeChanged =
    canEditProposalScope(proposal) &&
    (draft.targetScope !== proposal.targetScope ||
      effectiveTargetProjectId !== origTargetProjectId);
  const skillNameChanged =
    proposal.action === "promote_to_skill" && trimmedSkillName !== origSkillName;

  if (
    !contentChanged &&
    !summaryChanged &&
    !categoryChanged &&
    !recallModeChanged &&
    !scopeChanged &&
    !skillNameChanged
  ) {
    return { decision: "accept" };
  }

  return {
    decision: "edit",
    editedContent: trimmedContent || proposal.proposedContent,
    ...(summaryChanged && trimmedSummary ? { editedSummary: trimmedSummary } : {}),
    ...(skillNameChanged && trimmedSkillName ? { editedSkillName: trimmedSkillName } : {}),
    ...(categoryChanged ? { editedCategory: draft.category } : {}),
    ...(recallModeChanged ? { editedRecallMode: draft.recallMode } : {}),
    ...(scopeChanged
      ? {
          editedTargetScope: draft.targetScope,
          editedTargetProjectId: effectiveTargetProjectId,
        }
      : {}),
  };
}

export function isDraftValidForSave(
  proposal: MemoryProposal,
  draft: MemoryProposalDraft,
  projects: ReadonlyArray<Pick<ProjectInstance, "id" | "status">>,
): boolean {
  if (proposal.action !== "forget" && !draft.content.trim()) {
    return false;
  }
  if (proposal.action === "promote_to_skill" && !draft.skillName.trim() && !draft.summary.trim()) {
    return false;
  }
  if (canEditProposalScope(proposal) && draft.targetScope === "project") {
    const activeProjects = projects.filter((p) => p.status === "active");
    if (activeProjects.length > 0 && !draft.targetProjectId?.trim()) {
      return false;
    }
  }
  return true;
}

export function pickAutoOpenMemoryProposal(
  proposals: ReadonlyArray<MemoryProposal>,
  dismissedIds: ReadonlySet<string>,
): MemoryProposal | null {
  for (const proposal of proposals) {
    if (proposal.status !== "pending") continue;
    if (isHistoryBackfillProposal(proposal)) continue;
    if (isAnomalyMemoryProposal(proposal)) continue;
    if (dismissedIds.has(proposal.id)) continue;
    return proposal;
  }
  return null;
}

export function resolveMessageMemoryProposals(
  proposalIds: ReadonlyArray<string> | undefined,
  allProposals: ReadonlyArray<MemoryProposal>,
): MemoryProposal[] {
  if (!proposalIds || proposalIds.length === 0) return [];
  const byId = new Map(allProposals.map((p) => [p.id, p] as const));
  const out: MemoryProposal[] = [];
  const seen = new Set<string>();
  for (const id of proposalIds) {
    if (seen.has(id)) continue;
    seen.add(id);
    const found = byId.get(id);
    if (found) out.push(found);
  }
  return out;
}

// Lightweight session-scoped dismissal + explicit open signal shared between
// ThreadMessageFooterView and BotvisThreadComposerOverlay in the same thread.
export interface MemoryProposalDialogSessionState {
  readonly dismissedIds: ReadonlySet<string>;
  readonly requestedProposalId: string | null;
}

let sessionState: MemoryProposalDialogSessionState = {
  dismissedIds: new Set<string>(),
  requestedProposalId: null,
};
const sessionListeners = new Set<() => void>();

function emitSessionState(): void {
  for (const listener of sessionListeners) {
    listener();
  }
}

export function subscribeMemoryProposalDialogSession(listener: () => void): () => void {
  sessionListeners.add(listener);
  return () => {
    sessionListeners.delete(listener);
  };
}

export function getMemoryProposalDialogSessionSnapshot(): MemoryProposalDialogSessionState {
  return sessionState;
}

export function markMemoryProposalDismissedInSession(proposalId: string): void {
  const nextDismissed = new Set(sessionState.dismissedIds);
  nextDismissed.add(proposalId);
  sessionState = {
    dismissedIds: nextDismissed,
    requestedProposalId:
      sessionState.requestedProposalId === proposalId ? null : sessionState.requestedProposalId,
  };
  emitSessionState();
}

export function clearRequestedMemoryProposalDialog(proposalId: string): void {
  if (sessionState.requestedProposalId !== proposalId) return;
  sessionState = {
    ...sessionState,
    requestedProposalId: null,
  };
  emitSessionState();
}

export function requestOpenMemoryProposalDialog(proposalId: string): void {
  sessionState = {
    ...sessionState,
    requestedProposalId: proposalId,
  };
  emitSessionState();
}
