import type { ProjectInstance } from "@botvis/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  buildMentionActivityIndex,
  rankProjectCandidates,
  recordMentionUsage,
  type MentionRankingContext,
} from "./mentionRanking.logic.ts";

function makeProject(id: string, name: string, createdAt: string): ProjectInstance {
  return {
    id,
    rootGroupId: "workspace",
    hostId: "local",
    name,
    realPath: `/repos/${name}`,
    workspaceRoot: `/repos/${name}`,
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
    lastSeenAt: createdAt,
    createdAt,
    updatedAt: createdAt,
  };
}

describe("mentionRanking", () => {
  const now = Date.parse("2026-12-06T12:00:00.000Z");

  it("ranks frequently and recently mentioned projects above alphabetically earlier ones", () => {
    const oldA = makeProject("p-a", "alpha", "2026-01-01T00:00:00.000Z");
    const usedZ = makeProject("p-z", "zeta", "2026-01-01T00:00:00.000Z");

    let usage = {};
    usage = recordMentionUsage(usage, "project", "p-z", now - 60_000);
    usage = recordMentionUsage(usage, "project", "p-z", now - 10_000);

    const ctx: MentionRankingContext = { usage, tasks: [], conversations: [], now };
    const { projectActivityScore } = buildMentionActivityIndex(ctx);
    const ranked = rankProjectCandidates([oldA, usedZ], ctx, projectActivityScore);

    expect(ranked.map((r) => r.project.id)).toEqual(["p-z", "p-a"]);
  });

  it("boosts newly added projects above older unused ones", () => {
    const oldA = makeProject("p-a", "alpha", "2026-06-01T00:00:00.000Z");
    const brandNewZ = makeProject("p-new", "z-new-app", "2026-12-06T10:00:00.000Z");

    const ctx: MentionRankingContext = { usage: {}, tasks: [], conversations: [], now };
    const { projectActivityScore } = buildMentionActivityIndex(ctx);
    const ranked = rankProjectCandidates([oldA, brandNewZ], ctx, projectActivityScore);

    expect(ranked.map((r) => r.project.id)).toEqual(["p-new", "p-a"]);
  });

  it("boosts projects with recent task activity", () => {
    const idleA = makeProject("p-a", "alpha", "2026-06-01T00:00:00.000Z");
    const activeM = makeProject("p-m", "middle", "2026-06-01T00:00:00.000Z");

    const ctx: MentionRankingContext = {
      usage: {},
      tasks: [
        {
          assignedBotId: null,
          primaryProjectId: "p-m",
          linkedProjectIds: ["p-m"],
          createdAt: "2026-12-06T11:30:00.000Z",
          updatedAt: "2026-12-06T11:45:00.000Z",
        },
      ],
      conversations: [],
      now,
    };
    const { projectActivityScore } = buildMentionActivityIndex(ctx);
    const ranked = rankProjectCandidates([idleA, activeM], ctx, projectActivityScore);

    expect(ranked.map((r) => r.project.id)).toEqual(["p-m", "p-a"]);
  });
});
