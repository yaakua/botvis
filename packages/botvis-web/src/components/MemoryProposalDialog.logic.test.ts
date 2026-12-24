import { describe, expect, it } from "vite-plus/test";
import type { MemoryProposal, ProjectInstance } from "@botvis/contracts";

import {
  buildMemoryProposalDraft,
  buildResolveInputFromDraft,
  getEditableProposalScopes,
  isDraftValidForSave,
  pickAutoOpenMemoryProposal,
  resolveMessageMemoryProposals,
  shouldUseGlobalProposalResolve,
} from "./MemoryProposalDialog.logic.ts";

function makeProposal(overrides: Partial<MemoryProposal> = {}): MemoryProposal {
  return {
    id: "mprop_1",
    botId: "bot_video",
    conversationId: "conv_1",
    taskId: null,
    action: "add",
    targetScope: "bot",
    targetProjectId: null,
    targetMemoryId: null,
    targetSkillId: null,
    proposedContent: "竖屏 App 演示一律采用 756x1644 Hero 全画幅大手机布局（禁小框分栏）",
    proposedSummary: "竖屏 App 演示布局规范",
    proposedSkillName: null,
    category: "constraint",
    reason: "建议将本次验证过的布局规范保存为长期记忆",
    status: "pending",
    createdAt: "2026-12-24T09:00:00.000Z",
    resolvedAt: null,
    ...overrides,
  };
}

const activeProject: Pick<ProjectInstance, "id" | "status"> = {
  id: "proj_1",
  status: "active",
};

describe("MemoryProposalDialog logic", () => {
  it("returns decision accept when user saves without changing any fields", () => {
    const proposal = makeProposal();
    const draft = buildMemoryProposalDraft(proposal);
    expect(buildResolveInputFromDraft(proposal, draft)).toEqual({ decision: "accept" });
  });

  it("returns decision edit with only changed fields when user tweaks content, category, or scope", () => {
    const proposal = makeProposal();
    const draft = {
      ...buildMemoryProposalDraft(proposal),
      content: "竖屏 App 演示统一采用 756x1644 全画幅大手机布局",
      summary: "竖屏大手机规范",
      category: "preference" as const,
      targetScope: "project" as const,
      targetProjectId: "proj_1",
    };

    expect(buildResolveInputFromDraft(proposal, draft)).toEqual({
      decision: "edit",
      editedContent: "竖屏 App 演示统一采用 756x1644 全画幅大手机布局",
      editedSummary: "竖屏大手机规范",
      editedCategory: "preference",
      editedTargetScope: "project",
      editedTargetProjectId: "proj_1",
    });
  });

  it("computes editable scope options based on action, bot ownership, and project availability", () => {
    expect(
      getEditableProposalScopes({
        proposal: makeProposal({ action: "add", botId: "bot_video", targetScope: "bot" }),
        hasProjects: true,
      }),
    ).toEqual(["bot", "project", "global"]);

    expect(
      getEditableProposalScopes({
        proposal: makeProposal({ action: "add", botId: "global", targetScope: "project" }),
        hasProjects: true,
      }),
    ).toEqual(["project", "global"]);

    expect(
      getEditableProposalScopes({
        proposal: makeProposal({ action: "update", botId: "bot_video", targetScope: "bot" }),
        hasProjects: true,
      }),
    ).toEqual(["bot"]);
  });

  it("validates required content and project selection before enabling save", () => {
    const proposal = makeProposal();
    expect(isDraftValidForSave(proposal, buildMemoryProposalDraft(proposal), [activeProject])).toBe(
      true,
    );
    expect(
      isDraftValidForSave(proposal, { ...buildMemoryProposalDraft(proposal), content: "   " }, [
        activeProject,
      ]),
    ).toBe(false);
    expect(
      isDraftValidForSave(
        proposal,
        {
          ...buildMemoryProposalDraft(proposal),
          targetScope: "project",
          targetProjectId: null,
        },
        [activeProject],
      ),
    ).toBe(false);
  });

  it("picks the first non-history, non-dismissed pending proposal for auto-open", () => {
    const historyProp = makeProposal({ id: "history_v1_proposal_1" });
    const rejectedProp = makeProposal({ id: "mprop_rejected", status: "rejected" });
    const dismissedProp = makeProposal({ id: "mprop_dismissed" });
    const freshProp = makeProposal({ id: "mprop_fresh" });

    expect(
      pickAutoOpenMemoryProposal(
        [historyProp, rejectedProp, dismissedProp, freshProp],
        new Set(["mprop_dismissed"]),
      )?.id,
    ).toBe("mprop_fresh");

    expect(
      pickAutoOpenMemoryProposal(
        [historyProp, rejectedProp, dismissedProp],
        new Set(["mprop_dismissed"]),
      ),
    ).toBeNull();
  });

  it("routes global or bot-less proposals to the global resolve endpoint", () => {
    expect(shouldUseGlobalProposalResolve({ botId: "global" })).toBe(true);
    expect(shouldUseGlobalProposalResolve({ botId: "" })).toBe(true);
    expect(shouldUseGlobalProposalResolve({ botId: "bot_video" })).toBe(false);
  });

  it("resolves linked message memory proposals in order without duplicates", () => {
    const p1 = makeProposal({ id: "mprop_1" });
    const p2 = makeProposal({ id: "mprop_2", status: "accepted" });
    expect(
      resolveMessageMemoryProposals(["mprop_2", "missing", "mprop_1", "mprop_2"], [p1, p2]).map(
        (p) => p.id,
      ),
    ).toEqual(["mprop_2", "mprop_1"]);
  });
});
