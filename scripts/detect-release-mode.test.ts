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

  it("keeps desktop as ota when only mobile native code changed", () => {
    const result = classifyChangedFiles([
      "apps/web/src/App.tsx",
      "apps/mobile/plugins/withDynamicUpdatesUrl.cjs",
    ]);
    expect(result.desktopMode).toBe("ota");
    expect(result.mobileMode).toBe("shell");
  });

  it("returns none for docs-only changes", () => {
    const result = classifyChangedFiles(["README.md", "docs/user/getting-started.md"]);
    expect(result.desktopMode).toBe("none");
    expect(result.mobileMode).toBe("none");
  });
});
