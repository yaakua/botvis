import { describe, expect, it } from "vite-plus/test";
import type { DeveloperAppVersionItem, DeveloperAppWorkspaceStatus } from "@botvis/contracts";
import {
  buildStartSandboxInput,
  DEFAULT_DEVELOPER_ISSUE_FILTERS,
  filterRelinkableBots,
  formatArtifactBytes,
  formatIssueHeadline,
  formatMetricRatio,
  formatSha256Prefix,
  isWorkspaceLocallyLinked,
  issueStatusLabel,
  resetFiltersForAppSwitch,
  resolveDefaultCheckoutVersion,
  resolveSelectedAppWorkspace,
  sandboxModeLabel,
  sandboxStatusLabel,
  shouldShowSystemStartMetric,
} from "./developerCenter.logic.ts";

describe("developerCenter.logic", () => {
  it("resets filters on app switch and hides empty system start card", () => {
    expect(resetFiltersForAppSwitch()).toEqual(DEFAULT_DEVELOPER_ISSUE_FILTERS);
    expect(shouldShowSystemStartMetric({ hasManagedSystems: false, denominator: 0 })).toBe(false);
    expect(shouldShowSystemStartMetric({ hasManagedSystems: true, denominator: 0 })).toBe(true);
    expect(shouldShowSystemStartMetric({ hasManagedSystems: false, denominator: 2 })).toBe(true);
  });

  it("formats zero denominators, controlled titles, and status labels", () => {
    expect(formatMetricRatio({ numerator: 0, denominator: 0, ratio: null }, "暂无数据")).toBe(
      "暂无数据",
    );
    expect(
      formatIssueHeadline(
        { code: "SYSTEM_HEALTH_FAILED", source: "managed_system", component: "managed_system" },
        "zh",
      ),
    ).toBe("托管系统：托管系统健康检查失败");
    expect(issueStatusLabel("investigating", "zh")).toBe("排查中");
    expect(issueStatusLabel("resolved", "en")).toBe("Resolved");
  });

  it("formats artifact metadata and filters relinkable local bots", () => {
    expect(formatArtifactBytes(null)).toBe("-");
    expect(formatArtifactBytes(512)).toBe("512 B");
    expect(formatArtifactBytes(2048)).toBe("2.0 KB");
    expect(formatArtifactBytes(2 * 1024 * 1024)).toBe("2.00 MB");
    expect(formatSha256Prefix("abcdef0123456789")).toBe("abcdef01");
    expect(formatSha256Prefix(null)).toBe("-");

    const bots = filterRelinkableBots([
      { id: "local-1", name: "My Bot", protectionMode: "local_share" },
      { id: "store-1", name: "Store Bot", protectionMode: "store_protected" },
      {
        id: "dev-1",
        name: "Dev Channel",
        protectionMode: "local_share",
        appInstallChannel: "dev_local",
      },
      {
        id: "dev-2",
        name: "Dev Prefix",
        protectionMode: "local_share",
        packInstanceId: "dev:demo",
      },
      { id: "dev-3", name: "Dev Tag", protectionMode: "local_share", tags: ["channel:dev_local"] },
    ]);
    expect(bots.map((b) => b.id)).toEqual(["local-1"]);
  });

  it("resolves workspace linkage, checkout version, and sandbox launch payloads", () => {
    const ws: DeveloperAppWorkspaceStatus = {
      slug: "demo-app",
      listingId: "lst-1",
      workspaceDir: "/tmp/ws/demo-app",
      linkedBotIds: ["bot-1"],
      linkedBotNames: ["Demo"],
      linked: true,
      latestVersion: "1.2.0",
      pendingArtifactVersion: null,
      lastArtifactError: null,
      git: {
        gitAvailable: true,
        initialized: true,
        branch: "main",
        headCommit: "a3f9c12deadbeef",
        headTag: "v1.2.0",
        dirtyFileCount: 1,
        changedFiles: ["members/main/instructions.md"],
        lastSnapshotAt: null,
      },
      updatedAt: "2026-12-28T00:00:00.000Z",
    };
    expect(resolveSelectedAppWorkspace([ws], { listingId: "lst-1", slug: "other" })).toBe(ws);
    expect(resolveSelectedAppWorkspace([ws], { listingId: "lst-x", slug: "demo-app" })).toBe(ws);
    expect(resolveSelectedAppWorkspace([ws], { listingId: "lst-x", slug: "none" })).toBeNull();
    expect(isWorkspaceLocallyLinked(ws)).toBe(true);
    expect(isWorkspaceLocallyLinked({ ...ws, linked: false })).toBe(false);

    const versions: DeveloperAppVersionItem[] = [
      {
        versionId: "v2",
        version: "2.0.0",
        changelog: "",
        reviewStatus: "pending_review",
        createdAt: "2026-12-28T00:00:00.000Z",
        artifacts: {
          source: {
            available: false,
            sha256: null,
            sizeBytes: null,
            fileCount: null,
            includedSystems: [],
            uploadedAt: null,
          },
          release: {
            available: false,
            sha256: null,
            sizeBytes: null,
            fileCount: null,
            includedSystems: [],
            uploadedAt: null,
          },
        },
      },
      {
        versionId: "v1",
        version: "1.0.0",
        changelog: "",
        reviewStatus: "approved",
        createdAt: "2026-12-27T00:00:00.000Z",
        artifacts: {
          source: {
            available: true,
            sha256: "deadbeef1234",
            sizeBytes: 1024,
            fileCount: 3,
            includedSystems: [],
            uploadedAt: "2026-12-27T00:00:00.000Z",
          },
          release: {
            available: true,
            sha256: "cafebabe5678",
            sizeBytes: 2048,
            fileCount: 4,
            includedSystems: [],
            uploadedAt: "2026-12-27T00:00:00.000Z",
          },
        },
      },
    ];
    expect(resolveDefaultCheckoutVersion(versions)).toBe("1.0.0");

    expect(
      buildStartSandboxInput({
        mode: "fresh",
        inheritHostMcp: false,
        autoSideload: true,
        slug: "demo-app",
      }),
    ).toEqual({
      mode: "fresh",
      inheritHostMcp: false,
      autoSideloadSlug: "demo-app",
    });

    expect(
      buildStartSandboxInput({
        mode: "persistent",
        inheritHostMcp: true,
        autoSideload: false,
        slug: "demo-app",
      }),
    ).toEqual({
      mode: "persistent",
      inheritHostMcp: true,
    });

    expect(sandboxModeLabel("persistent", "zh")).toBe("复用模式");
    expect(sandboxModeLabel("fresh", "en")).toBe("Fresh");
    expect(sandboxStatusLabel("running", "zh")).toBe("运行中");
    expect(sandboxStatusLabel("error", "en")).toBe("Error");
  });
});
