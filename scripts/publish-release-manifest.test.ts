import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { collectArtifacts, shouldSkipFile } from "./publish-release-manifest.mjs";

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      NodeFS.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("publish-release-manifest", () => {
  it("skips headless botvis-server binaries and extensionless binary files", () => {
    expect(shouldSkipFile("botvis-server-darwin-arm64")).toBe(true);
    expect(shouldSkipFile("botvis-server-darwin-amd64")).toBe(true);
    expect(shouldSkipFile("botvis-server-linux-amd64")).toBe(true);
    expect(shouldSkipFile("Botvis-26.1228.1-darwin-arm64.dmg")).toBe(false);

    const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "botvis-manifest-"));
    tempDirs.push(dir);
    NodeFS.writeFileSync(NodePath.join(dir, "botvis-server-darwin-arm64"), "elf-or-macho");
    NodeFS.writeFileSync(NodePath.join(dir, "botvis-server-linux-amd64"), "elf");
    NodeFS.writeFileSync(NodePath.join(dir, "Botvis-26.1228.1-android-universal.apk"), "apk");
    NodeFS.writeFileSync(NodePath.join(dir, "helper-darwin-arm64"), "raw-binary");

    const artifacts = collectArtifacts(dir, "https://downloads.botvis.dev/v26.1228.1");
    expect(Object.keys(artifacts)).toEqual(["android-universal"]);
    expect(artifacts["android-universal"]?.filename).toBe("Botvis-26.1228.1-android-universal.apk");
  });
});
