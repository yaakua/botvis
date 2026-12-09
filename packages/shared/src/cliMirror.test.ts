import { describe, expect, it } from "vite-plus/test";
import {
  antigravityMirrorArchivePrefix,
  antigravityMirrorManifestUrl,
  buildDownloadCandidateUrls,
  claudeMirrorChannelUrl,
  claudeMirrorInstallScriptUrl,
  codexMirrorArchiveUrl,
  codexMirrorInstallScriptUrl,
  codexMirrorLatestUrl,
  DEFAULT_CLI_MIRROR_BASE_URL,
  opencodeMirrorArchiveUrl,
  opencodeMirrorLatestUrl,
  resolveCliMirrorBaseUrl,
} from "./cliMirror.ts";

describe("cliMirror", () => {
  it("defaults to downloads.botvis.dev/cli and supports override or disabling", () => {
    expect(resolveCliMirrorBaseUrl({})).toBe(DEFAULT_CLI_MIRROR_BASE_URL);
    expect(resolveCliMirrorBaseUrl({ BOTVIS_CLI_MIRROR_URL: "  " })).toBe(
      DEFAULT_CLI_MIRROR_BASE_URL,
    );
    expect(
      resolveCliMirrorBaseUrl({ BOTVIS_CLI_MIRROR_URL: "https://cdn.example.com/cli///" }),
    ).toBe("https://cdn.example.com/cli");
    expect(resolveCliMirrorBaseUrl({ BOTVIS_CLI_MIRROR_URL: "off" })).toBeNull();
    expect(resolveCliMirrorBaseUrl({ BOTVIS_CLI_MIRROR_URL: "FALSE" })).toBeNull();
    expect(resolveCliMirrorBaseUrl({ BOTVIS_CLI_MIRROR_URL: "0" })).toBeNull();
    expect(resolveCliMirrorBaseUrl({ BOTVIS_CLI_MIRROR_URL: "ftp://invalid.example" })).toBe(
      DEFAULT_CLI_MIRROR_BASE_URL,
    );
  });

  it("builds mirror URLs for every managed CLI provider", () => {
    const base = "https://downloads.botvis.dev/cli";
    expect(codexMirrorLatestUrl(base)).toBe("https://downloads.botvis.dev/cli/codex/latest.json");
    expect(codexMirrorArchiveUrl(base, "0.166.0", "aarch64-apple-darwin")).toBe(
      "https://downloads.botvis.dev/cli/codex/v0.166.0/codex-package-aarch64-apple-darwin.tar.gz",
    );
    expect(codexMirrorInstallScriptUrl(base, "posix")).toBe(
      "https://downloads.botvis.dev/cli/codex/install.sh",
    );
    expect(codexMirrorInstallScriptUrl(base, "windows")).toBe(
      "https://downloads.botvis.dev/cli/codex/install.ps1",
    );
    expect(opencodeMirrorLatestUrl(base)).toBe(
      "https://downloads.botvis.dev/cli/opencode/latest.json",
    );
    expect(opencodeMirrorArchiveUrl(base, "1.19.3", "opencode-darwin-arm64.zip")).toBe(
      "https://downloads.botvis.dev/cli/opencode/v1.19.3/opencode-darwin-arm64.zip",
    );
    expect(antigravityMirrorManifestUrl(base, "darwin_arm64")).toBe(
      "https://downloads.botvis.dev/cli/antigravity/manifests/darwin_arm64.json",
    );
    expect(antigravityMirrorArchivePrefix(base, "1.5.7")).toBe(
      "https://downloads.botvis.dev/cli/antigravity/v1.5.7/",
    );
    expect(claudeMirrorChannelUrl(base, "latest")).toBe(
      "https://downloads.botvis.dev/cli/claude/claude-code-releases/latest",
    );
    expect(claudeMirrorInstallScriptUrl(base, "posix")).toBe(
      "https://downloads.botvis.dev/cli/claude/install.sh",
    );
    expect(claudeMirrorInstallScriptUrl(base, "windows")).toBe(
      "https://downloads.botvis.dev/cli/claude/install.ps1",
    );
  });

  it("deduplicates candidate URLs with mirror first and upstream fallback", () => {
    expect(
      buildDownloadCandidateUrls(
        "https://downloads.botvis.dev/cli/codex/v0.166.0/codex-package-aarch64-apple-darwin.tar.gz",
        "https://github.com/openai/codex/releases/download/rust-v0.166.0/codex-package-aarch64-apple-darwin.tar.gz",
      ),
    ).toEqual([
      "https://downloads.botvis.dev/cli/codex/v0.166.0/codex-package-aarch64-apple-darwin.tar.gz",
      "https://github.com/openai/codex/releases/download/rust-v0.166.0/codex-package-aarch64-apple-darwin.tar.gz",
    ]);
    expect(
      buildDownloadCandidateUrls(null, "https://github.com/openai/codex/releases/download/x"),
    ).toEqual(["https://github.com/openai/codex/releases/download/x"]);
    expect(
      buildDownloadCandidateUrls(
        "https://downloads.botvis.dev/cli/codex/v0.166.0/a.tar.gz",
        "https://downloads.botvis.dev/cli/codex/v0.166.0/a.tar.gz",
      ),
    ).toEqual(["https://downloads.botvis.dev/cli/codex/v0.166.0/a.tar.gz"]);
  });
});
