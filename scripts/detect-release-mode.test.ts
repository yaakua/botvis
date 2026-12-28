import { describe, expect, it } from "vite-plus/test";

import { classifyChangedFiles } from "./detect-release-mode.mjs";

describe("classifyChangedFiles", () => {
  it("classifies web/mobile JS-only edits as ota without forcing shell rebuilds", () => {
    const result = classifyChangedFiles([
      "apps/web/src/components/ChatView.tsx",
      "apps/mobile/src/features/home/HomeScreen.tsx",
    ]);
    expect(result.desktopMode).toBe("ota");
    expect(result.mobileMode).toBe("ota");
  });

  it("classifies Go desktop and native mobile module edits as shell", () => {
    const result = classifyChangedFiles([
      "apps/desktop-wails/internal/updater/web_ota.go",
      "apps/mobile/modules/t3-native-controls/ios/T3NativeControlsModule.swift",
    ]);
    expect(result.desktopMode).toBe("shell");
    expect(result.mobileMode).toBe("shell");
  });

  it.each([
    "apps/server/src/scheduledTasks/ScheduledTaskService.ts",
    "packages/botvis-server/src/botWebhooks.ts",
  ])("delivers %s via desktop OTA without rebuilding native shells", (file) => {
    const result = classifyChangedFiles([
      file,
      "apps/mobile/src/features/botvis/QuickSettingsDrawer.tsx",
    ]);
    expect(result.desktopMode).toBe("ota");
    expect(result.reasons.desktopOtaFiles).toEqual([file]);
    expect(result.mobileMode).toBe("ota");
  });

  it.each([
    "pnpm-lock.yaml",
    "pnpm-workspace.yaml",
    "patches/node-pty@1.2.0-beta.15.patch",
    "scripts/lib/cli-external-packages.ts",
    "apps/server/vite.config.ts",
  ])(
    "triggers a desktop shell build when external/native runtime packaging changes (%s)",
    (file) => {
      const result = classifyChangedFiles([file]);
      expect(result.desktopMode).toBe("shell");
      expect(result.reasons.desktopShellFiles).toEqual([file]);
    },
  );

  it("keeps desktop as ota when only mobile native code changed", () => {
    const result = classifyChangedFiles([
      "apps/web/src/App.tsx",
      "apps/mobile/plugins/withDynamicUpdatesUrl.cjs",
    ]);
    expect(result.desktopMode).toBe("ota");
    expect(result.mobileMode).toBe("shell");
  });

  it("does not trigger mobile OTA when only release version metadata package.json files change", () => {
    const result = classifyChangedFiles([
      "apps/server/package.json",
      "apps/web/package.json",
      "packages/contracts/package.json",
      "packages/botvis-server/src/chatBridge.ts",
    ]);
    expect(result.desktopMode).toBe("ota");
    expect(result.mobileMode).toBe("none");
  });

  it.each([
    "apps/mobile/scripts/build-relay-catalog.mjs",
    "apps/mobile/scripts/verified-relay-runtimes.mjs",
  ])("publishes a mobile-only OTA for %s", (file) => {
    const result = classifyChangedFiles([file]);
    expect(result.desktopMode).toBe("none");
    expect(result.mobileMode).toBe("ota");
  });

  it("ignores native test files but keeps production changes in the same diff", () => {
    const tests = [
      "apps/desktop-wails/internal/updater/updater_test.go",
      "apps/mobile/plugins/withNative.test.ts",
      "apps/mobile/src/home.spec.tsx",
      "packages/shared/src/home.test.ts",
    ];
    expect(classifyChangedFiles(tests)).toMatchObject({ desktopMode: "none", mobileMode: "none" });
    expect(classifyChangedFiles([...tests, "apps/mobile/plugins/withNative.cjs"])).toMatchObject({
      desktopMode: "none",
      mobileMode: "shell",
      reasons: { mobileShellFiles: ["apps/mobile/plugins/withNative.cjs"] },
    });
  });

  it("returns none for docs-only changes", () => {
    const result = classifyChangedFiles(["README.md", "docs/user/getting-started.md"]);
    expect(result.desktopMode).toBe("none");
    expect(result.mobileMode).toBe("none");
  });
});
