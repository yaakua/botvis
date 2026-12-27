import { describe, expect, it } from "vite-plus/test";

import {
  filterAndSortProjectActionProjects,
  formatChoiceCardSubmission,
  hasThreadContextInteractiveCards,
  normalizeBotvisMessageIdCandidates,
  resolveInitialProjectActionSelection,
  resolveMessageInteractiveCards,
  summarizeThreadPendingActions,
} from "./threadContext.logic";
import type { BotThreadContextResponse, ProjectInstance } from "./types";

function makeProject(
  overrides: Partial<ProjectInstance> & { id: string; name: string },
): ProjectInstance {
  return {
    rootGroupId: "rg-1",
    hostId: "host-1",
    realPath: `/workspace/${overrides.name}`,
    workspaceRoot: `/workspace/${overrides.name}`,
    gitCommonDir: null,
    remoteUrl: null,
    defaultBranch: "main",
    scanFingerprint: "fp",
    kind: "web",
    derivedTags: [],
    userTags: [],
    aliases: [],
    logoRef: null,
    userLogoRef: null,
    status: "active",
    lastSeenAt: null,
    ...overrides,
  };
}

function makeEmptyContext(overrides?: Partial<BotThreadContextResponse>): BotThreadContextResponse {
  return {
    mode: "project",
    bot: null,
    project: null,
    conversationId: null,
    tasks: [],
    approvals: [],
    memoryProposals: [],
    quickCommandProposals: [],
    turnEnrichments: [],
    legacyMessages: [],
    ...overrides,
  };
}

describe("threadContext.logic", () => {
  it("normalizes botvis message id prefixes and attempt suffixes", () => {
    expect(normalizeBotvisMessageIdCandidates("botvis:msg:msg-123:a2")).toEqual(
      expect.arrayContaining([
        "botvis:msg:msg-123:a2",
        "msg-123:a2",
        "msg-123",
        "botvis:msg:msg-123",
      ]),
    );
  });

  it("matches Project View projectAction enrichments via direct messageId or run userMessageId", () => {
    const context = makeEmptyContext({
      turnEnrichments: [
        {
          threadId: "thread-1",
          messageId: "user-msg-1",
          botId: null,
          projectId: "proj-a",
          projectAction: {
            title: "Sync release links and docs",
            reason: "Needs updates in marketing site and docs",
            taskPrompt: "Update download links and docs",
            selectionMode: "multiple",
            executionMode: "per_project",
            suggestedProjectIds: ["proj-a", "proj-b"],
            status: "pending",
          },
          createdAt: "2026-12-19T14:44:00.000Z",
          updatedAt: "2026-12-19T14:44:00.000Z",
        },
      ],
    });

    const resolved = resolveMessageInteractiveCards({
      context,
      messageId: "assistant-msg-1",
      runId: "run-1",
      runs: [{ id: "run-1", userMessageId: "user-msg-1" }],
    });

    expect(resolved).not.toBeNull();
    expect(resolved?.targetActionMessageId).toBe("user-msg-1");
    expect(resolved?.projectAction?.status).toBe("pending");
    expect(resolved?.projectAction?.suggestedProjectIds).toEqual(["proj-a", "proj-b"]);

    const intermediate = resolveMessageInteractiveCards({
      context,
      messageId: "assistant-msg-intermediate",
      runId: "run-1",
      runs: [{ id: "run-1", userMessageId: "user-msg-1" }],
      allowRunCorrelation: false,
    });
    expect(intermediate).toBeNull();
  });

  it("resolves Bot View legacy projectAction and prefers confirmed enrichment status", () => {
    const baseProposal = {
      title: "Deploy release",
      taskPrompt: "Run deploy",
      selectionMode: "multiple" as const,
      executionMode: "per_project" as const,
      suggestedProjectIds: ["proj-a"],
    };

    const pendingContext = makeEmptyContext({
      mode: "bot",
      conversationId: "conv-1",
      legacyMessages: [
        {
          id: "legacy-1",
          conversationId: "conv-1",
          senderType: "bot",
          runId: "run-2",
          metadata: {
            hostMessageId: "host-assistant-2",
            projectAction: { ...baseProposal, status: "pending" },
          },
        },
      ],
    });

    const pendingResolved = resolveMessageInteractiveCards({
      context: pendingContext,
      messageId: "host-assistant-2",
      runId: "run-2",
    });
    expect(pendingResolved?.targetActionMessageId).toBe("legacy-1");
    expect(pendingResolved?.projectAction?.status).toBe("pending");

    const confirmedContext = makeEmptyContext({
      ...pendingContext,
      turnEnrichments: [
        {
          threadId: "botvis:conv:conv-1",
          messageId: "legacy-1",
          botId: "bot-1",
          projectId: null,
          projectAction: {
            ...baseProposal,
            status: "confirmed",
            confirmedProjectIds: ["proj-a"],
            createdTaskId: "task-99",
          },
          createdAt: "2026-12-19T14:44:00.000Z",
          updatedAt: "2026-12-19T14:45:00.000Z",
        },
      ],
    });

    const confirmedResolved = resolveMessageInteractiveCards({
      context: confirmedContext,
      messageId: "host-assistant-2",
      runId: "run-2",
    });
    expect(confirmedResolved?.projectAction?.status).toBe("confirmed");
    expect(confirmedResolved?.projectAction?.createdTaskId).toBe("task-99");
  });

  it("summarizes pending project actions, memory proposals, and quick command proposals without duplicates", () => {
    const context = makeEmptyContext({
      mode: "bot",
      conversationId: "conv-1",
      legacyMessages: [
        {
          id: "legacy-pending",
          conversationId: "conv-1",
          senderType: "bot",
          metadata: {
            hostMessageId: "host-msg-1",
            projectAction: {
              title: "Pending legacy action",
              taskPrompt: "Do X",
              selectionMode: "single",
              executionMode: "single_session",
              suggestedProjectIds: ["proj-a"],
              status: "pending",
            },
          },
        },
      ],
      turnEnrichments: [
        {
          threadId: "botvis:conv:conv-1",
          messageId: "host-msg-1",
          botId: "bot-1",
          projectId: null,
          projectAction: {
            title: "Pending legacy action",
            taskPrompt: "Do X",
            selectionMode: "single",
            executionMode: "single_session",
            suggestedProjectIds: ["proj-a"],
            status: "pending",
          },
          createdAt: "2026-12-19T14:44:00.000Z",
          updatedAt: "2026-12-19T14:44:00.000Z",
        },
        {
          threadId: "botvis:conv:conv-1",
          messageId: "host-msg-2",
          botId: "bot-1",
          projectId: null,
          projectAction: {
            title: "Already cancelled",
            taskPrompt: "Do Y",
            selectionMode: "single",
            executionMode: "single_session",
            suggestedProjectIds: ["proj-a"],
            status: "cancelled",
          },
          createdAt: "2026-12-19T14:44:00.000Z",
          updatedAt: "2026-12-19T14:44:00.000Z",
        },
      ],
      memoryProposals: [
        {
          id: "mp-1",
          botId: "bot-1",
          targetScope: "global",
          action: "create",
          proposedSummary: "Remember rule",
          proposedContent: "Full rule content",
          status: "pending",
          createdAt: "2026-12-19T14:44:00.000Z",
        },
        {
          id: "mp-2",
          botId: "bot-1",
          targetScope: "project",
          action: "create",
          proposedSummary: "Already accepted",
          proposedContent: "Done",
          status: "accepted",
          createdAt: "2026-12-19T14:44:00.000Z",
        },
      ],
      quickCommandProposals: [
        {
          id: "qc-1",
          scope: "project",
          botId: null,
          projectId: "proj-a",
          title: "Add release check",
          items: [{ name: "Check", command: "pnpm check" }],
          status: "pending",
          createdAt: "2026-12-19T14:44:00.000Z",
        },
      ],
    });

    const summary = summarizeThreadPendingActions(context);
    expect(summary.pendingProjectActions).toHaveLength(1);
    expect(summary.pendingProjectActions[0]?.proposal.title).toBe("Pending legacy action");
    expect(summary.pendingMemoryProposals.map((p) => p.id)).toEqual(["mp-1"]);
    expect(summary.pendingQuickCommandProposals.map((p) => p.id)).toEqual(["qc-1"]);
  });

  it("formats choice card submissions for single, multiple, and custom notes", () => {
    const card = {
      question: "Pick targets",
      selectionMode: "multiple" as const,
      options: [
        { id: "a", label: "Web", description: "Astro marketing site" },
        { id: "b", label: "Mobile" },
      ],
    };

    expect(formatChoiceCardSubmission(card, ["a"], "", true)).toBe("Web：Astro marketing site");
    expect(formatChoiceCardSubmission(card, ["a", "b"], "优先上线", true)).toBe(
      "- Web：Astro marketing site\n- Mobile\n补充：优先上线",
    );
    expect(formatChoiceCardSubmission(card, [], "Custom only", false)).toBe("Custom only");
  });

  it("filters active projects, sorts AI-suggested first, and initializes single/multi selection", () => {
    const projects = [
      makeProject({ id: "p-z", name: "zeta", userTags: ["docs"] }),
      makeProject({ id: "p-a", name: "alpha" }),
      makeProject({ id: "p-b", name: "beta" }),
      makeProject({ id: "p-ignored", name: "archived-site", status: "ignored" }),
    ];

    const sorted = filterAndSortProjectActionProjects({
      projects,
      suggestedProjectIds: ["p-z"],
      filterText: "",
    });
    expect(sorted.map((p) => p.id)).toEqual(["p-z", "p-a", "p-b"]);

    const filtered = filterAndSortProjectActionProjects({
      projects,
      suggestedProjectIds: ["p-z"],
      filterText: "docs",
    });
    expect(filtered.map((p) => p.id)).toEqual(["p-z"]);

    expect(
      resolveInitialProjectActionSelection({
        projects,
        suggestedProjectIds: ["p-ignored", "p-z", "p-a"],
        selectionMode: "single",
      }),
    ).toEqual(["p-z"]);

    expect(
      resolveInitialProjectActionSelection({
        projects,
        suggestedProjectIds: ["p-ignored", "p-z", "p-a"],
        selectionMode: "multiple",
      }),
    ).toEqual(["p-z", "p-a"]);
  });

  it("reports whether a thread context contains any interactive message cards", () => {
    expect(hasThreadContextInteractiveCards(null)).toBe(false);
    expect(hasThreadContextInteractiveCards(makeEmptyContext())).toBe(false);
    expect(
      hasThreadContextInteractiveCards(
        makeEmptyContext({
          legacyMessages: [
            {
              id: "legacy-1",
              conversationId: "conv-1",
              senderType: "bot",
              runId: "run-1",
              metadata: { hostMessageId: "msg-1" },
            },
          ],
        }),
      ),
    ).toBe(false);
    expect(
      hasThreadContextInteractiveCards(
        makeEmptyContext({
          turnEnrichments: [
            {
              threadId: "t-1",
              messageId: "msg-1",
              botId: "bot-1",
              projectId: null,
              choiceCard: {
                question: "Pick one",
                selectionMode: "single",
                options: [{ id: "a", label: "A" }],
              },
              createdAt: "2026-12-21T00:00:00.000Z",
              updatedAt: "2026-12-21T00:00:00.000Z",
            },
          ],
        }),
      ),
    ).toBe(true);
    expect(
      hasThreadContextInteractiveCards(
        makeEmptyContext({
          turnEnrichments: [
            {
              threadId: "t-1",
              messageId: "user-1",
              botId: "bot-1",
              projectId: null,
              formCard: {
                id: "form-yt-auth",
                title: "YouTube 频道授权方案",
                fields: [
                  {
                    name: "plan",
                    label: "方案",
                    type: "select",
                    options: [{ value: "all_5", label: "全矩阵5频道统一授权" }],
                  },
                ],
              },
              createdAt: "2026-12-26T07:13:00.000Z",
              updatedAt: "2026-12-26T07:13:00.000Z",
            },
          ],
        }),
      ),
    ).toBe(true);
  });

  it("resolves formCard from run-correlated turnEnrichments and prefers submitted state on merge", () => {
    const context = makeEmptyContext({
      turnEnrichments: [
        {
          threadId: "t-1",
          messageId: "user-msg-1",
          botId: "bot-1",
          projectId: null,
          formCard: {
            id: "form-yt-auth",
            title: "YouTube 频道授权方案",
            presets: [
              {
                id: "all_5",
                label: "全矩阵5频道统一授权",
                values: { plan: "all_5" },
              },
            ],
            fields: [
              {
                name: "plan",
                label: "方案",
                type: "select",
                required: true,
                options: [
                  { value: "all_5", label: "全矩阵5频道统一授权" },
                  { value: "per_channel", label: "按频道单独确认" },
                ],
              },
            ],
          },
          createdAt: "2026-12-26T07:13:00.000Z",
          updatedAt: "2026-12-26T07:13:00.000Z",
        },
        {
          threadId: "t-1",
          messageId: "assistant-msg-1",
          botId: "bot-1",
          projectId: null,
          formCard: {
            id: "form-yt-auth",
            title: "YouTube 频道授权方案",
            submitted: true,
            submittedValues: { plan: "all_5" },
            submissionSummary: "Submitted",
            fields: [
              {
                name: "plan",
                label: "方案",
                type: "select",
                required: true,
                options: [
                  { value: "all_5", label: "全矩阵5频道统一授权" },
                  { value: "per_channel", label: "按频道单独确认" },
                ],
              },
            ],
          },
          createdAt: "2026-12-26T07:13:00.000Z",
          updatedAt: "2026-12-26T07:14:00.000Z",
        },
      ],
    });

    const resolved = resolveMessageInteractiveCards({
      context,
      messageId: "assistant-msg-1",
      runId: "run-1",
      runs: [{ id: "run-1", userMessageId: "user-msg-1" }],
      allowRunCorrelation: true,
    });
    expect(resolved?.formCard?.id).toBe("form-yt-auth");
    expect(resolved?.formCard?.submitted).toBe(true);
    expect(resolved?.targetFormMessageId).toBe("assistant-msg-1");
  });

  it("resolves auto-recorded memories for mobile inline undo strips", () => {
    const context = makeEmptyContext({
      autoRecordedMemories: [
        {
          id: "mem-global-1",
          scope: "global",
          summary: "全局使用 Secret Vault 保存凭据",
          status: "active",
          recallMode: "on_demand",
        },
      ],
      turnEnrichments: [
        {
          threadId: "botvis:conv:c1",
          messageId: "user-msg-1",
          botId: "bot-1",
          projectId: null,
          autoRecordedMemoryIds: ["mem-global-1"],
          createdAt: "2026-12-27T08:00:00.000Z",
          updatedAt: "2026-12-27T08:00:01.000Z",
        },
      ],
    });

    expect(hasThreadContextInteractiveCards(context)).toBe(true);
    const resolved = resolveMessageInteractiveCards({
      context,
      messageId: "assistant-msg-1",
      runId: "run-1",
      runs: [{ id: "run-1", userMessageId: "user-msg-1" }],
      allowRunCorrelation: true,
    });
    expect(resolved?.autoRecordedMemories).toHaveLength(1);
    expect(resolved?.autoRecordedMemories[0]?.id).toBe("mem-global-1");
  });
});
