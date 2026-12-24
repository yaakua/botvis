import { describe, expect, it } from "vite-plus/test";

import {
  isProjectActivityRailTargetActive,
  resolveProjectActivityRailAction,
  type ProjectActivityRailSurfaceLike,
} from "./ProjectRightActivityRail.logic";

describe("ProjectRightActivityRail.logic", () => {
  const surfaces: ReadonlyArray<ProjectActivityRailSurfaceLike> = [
    { id: "browser:tab-1", kind: "preview" },
    { id: "terminal:term-1", kind: "terminal" },
    { id: "file:src/index.ts", kind: "file" },
    { id: "files", kind: "files" },
    { id: "diff", kind: "diff" },
    { id: "fleet", kind: "fleet" },
    {
      id: "feature:botvis.quick-commands",
      kind: "feature",
      featureSurfaceId: "botvis.quick-commands",
    },
  ];

  it("marks matching active surfaces as active only while the panel is open", () => {
    expect(isProjectActivityRailTargetActive({ kind: "files" }, true, surfaces[2])).toBe(true);
    expect(isProjectActivityRailTargetActive({ kind: "files" }, true, surfaces[3])).toBe(true);
    expect(isProjectActivityRailTargetActive({ kind: "files" }, false, surfaces[3])).toBe(false);
    expect(isProjectActivityRailTargetActive({ kind: "fleet" }, true, surfaces[5])).toBe(true);
    expect(isProjectActivityRailTargetActive({ kind: "fleet" }, false, surfaces[5])).toBe(false);
    expect(
      isProjectActivityRailTargetActive(
        { kind: "feature", featureSurfaceId: "botvis.quick-commands" },
        true,
        surfaces[6],
      ),
    ).toBe(true);
    expect(
      isProjectActivityRailTargetActive(
        { kind: "feature", featureSurfaceId: "botvis.handoff" },
        true,
        surfaces[6],
      ),
    ).toBe(false);
  });

  it("closes the panel when clicking the already-active target", () => {
    expect(
      resolveProjectActivityRailAction({ kind: "terminal" }, true, surfaces[1], surfaces),
    ).toEqual({ kind: "close" });
    expect(
      resolveProjectActivityRailAction({ kind: "fleet" }, true, surfaces[5], surfaces),
    ).toEqual({ kind: "close" });
  });

  it("activates an existing matching tab instead of creating a duplicate", () => {
    expect(
      resolveProjectActivityRailAction({ kind: "terminal" }, true, surfaces[0], surfaces),
    ).toEqual({ kind: "activate", surfaceId: "terminal:term-1" });
    expect(
      resolveProjectActivityRailAction({ kind: "files" }, false, surfaces[0], surfaces),
    ).toEqual({ kind: "activate", surfaceId: "files" });
    expect(
      resolveProjectActivityRailAction({ kind: "fleet" }, false, surfaces[0], surfaces),
    ).toEqual({ kind: "activate", surfaceId: "fleet" });
    expect(
      resolveProjectActivityRailAction(
        { kind: "feature", featureSurfaceId: "botvis.quick-commands" },
        false,
        null,
        surfaces,
      ),
    ).toEqual({ kind: "activate", surfaceId: "feature:botvis.quick-commands" });
  });

  it("opens a new surface when no matching tab is currently open", () => {
    expect(resolveProjectActivityRailAction({ kind: "device" }, false, null, surfaces)).toEqual({
      kind: "open",
      target: { kind: "device" },
    });
    expect(
      resolveProjectActivityRailAction(
        { kind: "feature", featureSurfaceId: "botvis.handoff" },
        true,
        surfaces[0],
        surfaces,
      ),
    ).toEqual({
      kind: "open",
      target: { kind: "feature", featureSurfaceId: "botvis.handoff" },
    });
  });
});
