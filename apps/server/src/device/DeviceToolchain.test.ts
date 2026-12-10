import * as PlatformError from "effect/PlatformError";
import { expect, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as ProcessRunner from "../processRunner.ts";
import {
  deviceToolVersions,
  DEVICE_HUB_VERSION,
  ensureDeviceHub,
  isDeviceHubInstalled,
} from "./DeviceToolchain.ts";

it.effect("failed installation cleans staging and exposes only a safe failure message", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-device-install-" });
    const result = {
      code: ChildProcessSpawner.ExitCode(1),
      stdout: "",
      stderr: "registry rejected https://private:credential@example.test/package",
      timedOut: false,
      stdoutTruncated: false,
      stderrTruncated: false,
      stdoutInvalidUtf8: false,
      stderrInvalidUtf8: false,
    };
    const error = yield* ensureDeviceHub(baseDir, { mirrorBaseUrl: null }).pipe(
      Effect.provideService(ProcessRunner.ProcessRunner, {
        run: () => Effect.succeed(result),
      }),
      Effect.flip,
    );
    expect(error.message).toBe(
      "Installing expo-device-hub failed while running npm install (exit code 1).",
    );
    expect(error.cause).toBe(result);
    expect(yield* isDeviceHubInstalled(baseDir)).toBe(false);
    expect(yield* fs.readDirectory(path.join(baseDir, "tools", "expo-device-hub"))).toEqual([]);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("inventory reports only completed versions without installing the required version", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const base = yield* fs.makeTempDirectoryScoped();
    for (const [version, sentinel] of [
      ["0.9.0", "0.9.0"],
      [DEVICE_HUB_VERSION, "wrong"],
      [".staging-123", ".staging-123"],
    ]) {
      const dir = path.join(base, "tools", "expo-device-hub", version!);
      yield* fs.makeDirectory(path.join(dir, "node_modules/expo-device-hub/dist/server"), {
        recursive: true,
      });
      yield* fs.writeFileString(
        path.join(dir, "node_modules/expo-device-hub/dist/server/cli.mjs"),
        "",
      );
      yield* fs.writeFileString(path.join(dir, ".install-complete"), sentinel!);
    }
    const tools = yield* deviceToolVersions(base);
    expect(tools?.hub).toEqual({
      requiredVersion: DEVICE_HUB_VERSION,
      installedVersions: ["0.9.0"],
      runningVersion: null,
    });
    expect(tools?.agent.installedVersions).toEqual([]);
    expect(yield* isDeviceHubInstalled(base)).toBe(false);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("unreadable inventory stays unknown instead of reporting no installs", () =>
  Effect.gen(function* () {
    const tools = yield* deviceToolVersions("/unreadable");
    expect(tools).toBeUndefined();
  }).pipe(
    Effect.provideService(
      FileSystem.FileSystem,
      FileSystem.makeNoop({
        readDirectory: () =>
          Effect.fail(
            PlatformError.systemError({
              _tag: "PermissionDenied",
              module: "FileSystem",
              method: "readDirectory",
              description: "denied",
            }),
          ),
      }),
    ),
    Effect.provide(NodeServices.layer),
  ),
);

it.effect("installs from R2 mirror without invoking npm", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const realRunner = yield* ProcessRunner.ProcessRunner;
    const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-device-mirror-" });
    const fixtureDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-device-fixture-" });

    const entryDir = path.join(fixtureDir, "node_modules", "expo-device-hub", "dist", "server");
    yield* fs.makeDirectory(entryDir, { recursive: true });
    yield* fs.writeFileString(path.join(entryDir, "cli.mjs"), "console.log('ok');\n");

    const archivePath = path.join(fixtureDir, "bundle.tar.gz");
    const tar = yield* realRunner.run({
      command: "tar",
      args: ["-czf", archivePath, "-C", fixtureDir, "node_modules"],
    });
    expect(tar.code).toBe(0);
    const archiveBytes = yield* fs.readFile(archivePath);
    const copy = new Uint8Array(archiveBytes.byteLength);
    copy.set(archiveBytes);
    const digest = yield* Effect.promise(() => globalThis.crypto.subtle.digest("SHA-256", copy));
    const sha256 = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join(
      "",
    );

    const hostPlatform = yield* HostProcess.Platform;
    const hostArch = yield* HostProcess.Architecture;
    const mirrorBaseUrl = "https://mirror.example.test/cli";
    const archiveUrl = `${mirrorBaseUrl}/device-tools/expo-device-hub/v${DEVICE_HUB_VERSION}/expo-device-hub-${DEVICE_HUB_VERSION}-${hostPlatform}-${hostArch}.tar.gz`;
    const manifestUrl = `${mirrorBaseUrl}/device-tools/expo-device-hub/v${DEVICE_HUB_VERSION}/manifest.json`;

    const fetchImpl: typeof fetch = async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url === manifestUrl) {
        return new Response(
          JSON.stringify({
            name: "expo-device-hub",
            version: DEVICE_HUB_VERSION,
            targets: {
              [`${hostPlatform}-${hostArch}`]: {
                target: `${hostPlatform}-${hostArch}`,
                fileName: path.basename(archiveUrl),
                url: archiveUrl,
                sha256,
                archiveBytes: archiveBytes.byteLength,
              },
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url === archiveUrl) {
        return new Response(copy, { status: 200 });
      }
      return new Response("not found", { status: 404 });
    };

    const commands: string[] = [];
    const paths = yield* ensureDeviceHub(baseDir, { mirrorBaseUrl, fetchImpl }).pipe(
      Effect.provideService(ProcessRunner.ProcessRunner, {
        run: (input) => {
          commands.push(input.command);
          return realRunner.run(input);
        },
      }),
    );

    expect(commands.every((cmd) => cmd !== "npm" && cmd !== "pnpm")).toBe(true);
    expect(yield* isDeviceHubInstalled(baseDir)).toBe(true);
    expect(yield* fs.exists(paths.entryPath)).toBe(true);
  }).pipe(Effect.scoped, Effect.provide(ProcessRunner.layer), Effect.provide(NodeServices.layer)),
);

it.effect("falls back to npm install when R2 mirror fails SHA-256 verification", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-device-mirror-fallback-" });
    const mirrorBaseUrl = "https://mirror.example.test/cli";
    const archiveUrl = `${mirrorBaseUrl}/device-tools/expo-device-hub/v${DEVICE_HUB_VERSION}/expo-device-hub-${DEVICE_HUB_VERSION}-any.tar.gz`;

    const fetchImpl: typeof fetch = async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.endsWith("/manifest.json")) {
        return new Response(
          JSON.stringify({
            name: "expo-device-hub",
            version: DEVICE_HUB_VERSION,
            targets: {
              any: {
                target: "any",
                fileName: "bundle.tar.gz",
                url: archiveUrl,
                sha256: "a".repeat(64),
                archiveBytes: 4,
              },
            },
          }),
          { status: 200 },
        );
      }
      return new Response(Buffer.from("bad!"), { status: 200 });
    };

    const commands: string[] = [];
    const error = yield* ensureDeviceHub(baseDir, { mirrorBaseUrl, fetchImpl }).pipe(
      Effect.provideService(ProcessRunner.ProcessRunner, {
        run: (input) => {
          commands.push(input.command);
          return Effect.succeed({
            code: ChildProcessSpawner.ExitCode(1),
            stdout: "",
            stderr: "npm failed",
            timedOut: false,
            stdoutTruncated: false,
            stderrTruncated: false,
            stdoutInvalidUtf8: false,
            stderrInvalidUtf8: false,
          });
        },
      }),
      Effect.flip,
    );

    expect(commands).toContain("npm");
    expect(error.message).toBe(
      "Installing expo-device-hub failed while running npm install (exit code 1).",
    );
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
