import { describe, expect, it } from "vite-plus/test";

import {
  selectCoreProjectTags,
  selectWorkspaceProjectsNeedingSync,
} from "./projectIdentity.logic.ts";

describe("selectCoreProjectTags", () => {
  it("prioritizes userTags and core framework tags over generic tags", () => {
    expect(
      selectCoreProjectTags(
        {
          kind: "web",
          userTags: ["core"],
          derivedTags: ["git", "web", "nextjs", "workspace"],
        },
        3,
      ),
    ).toEqual(["core", "nextjs", "web"]);
  });

  it("excludes unknown and empty tags", () => {
    expect(
      selectCoreProjectTags(
        {
          kind: "unknown",
          userTags: ["", "unknown"],
          derivedTags: ["unknown", "astro", "git"],
        },
        3,
      ),
    ).toEqual(["astro", "git"]);
  });

  it("caps tags at the requested limit", () => {
    expect(
      selectCoreProjectTags(
        {
          kind: "app",
          userTags: [],
          derivedTags: ["python", "django", "ios", "android"],
        },
        2,
      ),
    ).toEqual(["django", "ios"]);
  });

  it("demotes redundant parent tags when child framework tags are present", () => {
    expect(
      selectCoreProjectTags(
        {
          kind: "web",
          userTags: [],
          derivedTags: ["react", "nextjs", "typescript", "web"],
        },
        3,
      ),
    ).toEqual(["nextjs", "typescript", "web"]);

    expect(
      selectCoreProjectTags(
        {
          kind: "app",
          userTags: [],
          derivedTags: ["apple", "ios", "swift"],
        },
        3,
      ),
    ).toEqual(["ios", "swift", "app"]);

    expect(
      selectCoreProjectTags(
        {
          kind: "app",
          userTags: [],
          derivedTags: ["apple", "ios", "swift"],
        },
        2,
      ),
    ).toEqual(["ios", "swift"]);
  });

  it("identifies missing and unenriched workspace projects needing sync", () => {
    const candidates = [
      { name: "missing-proj", path: "/repos/missing/" },
      { name: "legacy-proj", path: "/repos/legacy" },
      { name: "enriched-proj", path: "/repos/enriched" },
      { name: "Botvis", path: "/Users/dev/.botvis/botvis-chat" },
      { name: "Botvis", path: "/Users/dev/workspace/botvis/.botvis-verify/botvis-chat" },
    ];
    const existing = [
      {
        realPath: "/repos/legacy",
        scanFingerprint: "workspace:abc123",
        kind: "unknown" as const,
        derivedTags: ["workspace"],
      },
      {
        realPath: "/repos/enriched",
        scanFingerprint: "deadbeef",
        kind: "web" as const,
        derivedTags: ["nextjs", "web"],
      },
    ];
    expect(selectWorkspaceProjectsNeedingSync(existing, candidates)).toEqual([
      { name: "missing-proj", path: "/repos/missing/" },
      { name: "legacy-proj", path: "/repos/legacy" },
    ]);
  });
});
