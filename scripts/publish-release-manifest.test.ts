import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { collectArtifacts, shouldSkipFile } from "./publish-release-manifest.mjs";

it.layer(NodeServices.layer)("publish-release-manifest", (it) => {
  it.effect("skips headless botvis-server binaries and extensionless binary files", () =>
    Effect.gen(function* () {
      expect(shouldSkipFile("botvis-server-darwin-arm64")).toBe(true);
      expect(shouldSkipFile("botvis-server-darwin-amd64")).toBe(true);
      expect(shouldSkipFile("botvis-server-linux-amd64")).toBe(true);
      expect(shouldSkipFile("Botvis-26.1228.1-darwin-arm64.dmg")).toBe(false);

      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const dir = yield* fs.makeTempDirectoryScoped({ prefix: "botvis-manifest-" });
      yield* fs.writeFileString(path.join(dir, "botvis-server-darwin-arm64"), "elf-or-macho");
      yield* fs.writeFileString(path.join(dir, "botvis-server-linux-amd64"), "elf");
      yield* fs.writeFileString(path.join(dir, "Botvis-26.1228.1-android-universal.apk"), "apk");
      yield* fs.writeFileString(path.join(dir, "Botvis-26.1228.1-android-arm64.apk"), "apk-arm64");
      yield* fs.writeFileString(path.join(dir, "helper-darwin-arm64"), "raw-binary");

      const artifacts = collectArtifacts(dir, "https://downloads.botvis.dev/v26.1228.1");
      expect(Object.keys(artifacts).toSorted()).toEqual(["android-arm64", "android-universal"]);
      expect(artifacts).toMatchObject({
        "android-arm64": { filename: "Botvis-26.1228.1-android-arm64.apk" },
        "android-universal": { filename: "Botvis-26.1228.1-android-universal.apk" },
      });
    }),
  );
});
