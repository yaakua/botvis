import { describe, expect, it } from "vite-plus/test";
import type { ProjectInstance } from "@botvis/contracts";

import {
  addProjectSelection,
  filterExtraOptionsByKeyword,
  filterProjectsByKeyword,
  formatProjectPathTail,
  removeProjectSelection,
  toggleProjectSelection,
} from "./botvisProjectPicker.logic.ts";

function makeProject(
  id: string,
  name: string,
  overrides: Partial<ProjectInstance> = {},
): ProjectInstance {
  return {
    id,
    rootGroupId: "rg-1",
    hostId: "local",
    name,
    realPath: `/Users/dev/workspace/${id}`,
    workspaceRoot: `/Users/dev/workspace/${id}`,
    gitCommonDir: null,
    remoteUrl: null,
    defaultBranch: null,
    scanFingerprint: `fp-${id}`,
    kind: "app",
    derivedTags: [],
    userTags: [],
    aliases: [],
    logoRef: null,
    userLogoRef: null,
    status: "active",
    lastSeenAt: "2026-12-06T00:00:00Z",
    createdAt: "2026-12-06T00:00:00Z",
    updatedAt: "2026-12-06T00:00:00Z",
    ...overrides,
  };
}

describe("botvisProjectPicker.logic", () => {
  it("formats trailing path segments cleanly", () => {
    expect(formatProjectPathTail("/Users/dev/workspace/botvis/")).toBe("workspace/botvis");
    expect(formatProjectPathTail("C:\\work\\apps\\api", 2)).toBe("apps/api");
    expect(formatProjectPathTail(null)).toBe("");
  });

  it("ranks exact, prefix, substring, alias, tag, and path matches by keyword tokens", () => {
    const projects: ProjectInstance[] = [
      makeProject("p-sub", "my-web-portal", { derivedTags: ["frontend"] }),
      makeProject("p-prefix", "web-admin", { userTags: ["internal"] }),
      makeProject("p-exact", "web"),
      makeProject("p-tag", "gateway", {
        userTags: ["edge", "web"],
        realPath: "/srv/infra/edge-gateway",
      }),
    ];

    const singleToken = filterProjectsByKeyword(projects, "web");
    expect(singleToken.totalMatches).toBe(4);
    expect(singleToken.matches.map((p) => p.id)).toEqual(["p-exact", "p-prefix", "p-sub", "p-tag"]);

    const multiToken = filterProjectsByKeyword(projects, "edge gateway");
    expect(multiToken.matches.map((p) => p.id)).toEqual(["p-tag"]);
  });

  it("respects excludeIds and truncates to limit while reporting totalMatches", () => {
    const projects = Array.from({ length: 15 }, (_, idx) =>
      makeProject(`p-${String(idx).padStart(2, "0")}`, `Service ${String(idx).padStart(2, "0")}`),
    );

    const result = filterProjectsByKeyword(projects, "", {
      excludeIds: new Set(["p-00", "p-01"]),
      limit: 5,
    });

    expect(result.totalMatches).toBe(13);
    expect(result.matches).toHaveLength(5);
    expect(result.matches[0]?.id).toBe("p-02");
  });

  it("filters extra options and updates single/multiple selections", () => {
    const extras = [
      { id: "__bot__", label: "Bot Global", description: "Global bot ops" },
      { id: "__all__", label: "All Projects" },
    ];
    expect(filterExtraOptionsByKeyword(extras, "global").map((item) => item.id)).toEqual([
      "__bot__",
    ]);

    expect(addProjectSelection(["p1"], "p2", "single")).toEqual(["p2"]);
    expect(addProjectSelection(["p1"], "p2", "multiple")).toEqual(["p1", "p2"]);
    expect(addProjectSelection(["p1", "p2"], "p2", "multiple")).toEqual(["p1", "p2"]);
    expect(toggleProjectSelection(["p1", "p2"], "p2", "multiple")).toEqual(["p1"]);
    expect(removeProjectSelection(["p1", "p2"], "p1")).toEqual(["p2"]);
  });
});
