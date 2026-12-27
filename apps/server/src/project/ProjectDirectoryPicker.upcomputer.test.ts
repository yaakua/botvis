import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import {
  normalizePickedDirectoryPath,
  pickProjectDirectory,
  type PickerCommandResult,
} from "./ProjectDirectoryPicker.ts";

describe("normalizePickedDirectoryPath", () => {
  it("strips trailing separators while preserving filesystem roots", () => {
    expect(normalizePickedDirectoryPath("/Users/demo/workspace/\n")).toBe("/Users/demo/workspace");
    expect(normalizePickedDirectoryPath("/")).toBe("/");
    expect(normalizePickedDirectoryPath("C:\\")).toBe("C:\\");
    expect(normalizePickedDirectoryPath("   ")).toBeNull();
  });
});

describe("pickProjectDirectory", () => {
  it.effect("uses osascript on macOS, expands ~ initialPath, and handles cancellation", () =>
    Effect.gen(function* () {
      const calls: Array<{ command: string; args: ReadonlyArray<string> }> = [];
      const selected = yield* pickProjectDirectory(
        { initialPath: "~/workspace" },
        {
          platform: "darwin",
          homeDir: "/Users/demo",
          isDirectory: async (candidate) => candidate === "/Users/demo/workspace",
          runCommand: async (command, args): Promise<PickerCommandResult> => {
            calls.push({ command, args });
            return { exitCode: 0, stdout: "/Users/demo/workspace/app/\n", stderr: "" };
          },
        },
      );

      expect(selected).toEqual({ path: "/Users/demo/workspace/app" });
      expect(calls[0]?.command).toBe("osascript");
      expect(calls[0]?.args.slice(-2)).toEqual(["--", "/Users/demo/workspace"]);

      const cancelled = yield* pickProjectDirectory(
        {},
        {
          platform: "darwin",
          homeDir: "/Users/demo",
          runCommand: async (): Promise<PickerCommandResult> => ({
            exitCode: 1,
            stdout: "",
            stderr: "execution error: User canceled. (-128)",
          }),
        },
      );
      expect(cancelled).toEqual({ path: null });
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("uses powershell FolderBrowserDialog on Windows", () =>
    Effect.gen(function* () {
      let seenEnvInitialPath: string | undefined;
      const selected = yield* pickProjectDirectory(
        { initialPath: "C:\\work" },
        {
          platform: "win32",
          homeDir: "C:\\Users\\demo",
          isDirectory: async (candidate) => candidate === "C:\\work",
          runCommand: async (command, _args, options): Promise<PickerCommandResult> => {
            expect(command).toBe("powershell.exe");
            seenEnvInitialPath = options?.env?.T3_PICK_INITIAL_PATH;
            return { exitCode: 0, stdout: "C:\\work\\repo", stderr: "" };
          },
        },
      );

      expect(seenEnvInitialPath).toBe("C:\\work");
      expect(selected).toEqual({ path: "C:\\work\\repo" });
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("fails clearly on headless Linux and falls back from zenity to kdialog", () =>
    Effect.gen(function* () {
      const headlessError = yield* pickProjectDirectory(
        {},
        {
          platform: "linux",
          homeDir: "/home/demo",
          env: {},
        },
      ).pipe(Effect.flip);
      expect(headlessError._tag).toBe("ProjectDiscoveryError");
      expect(headlessError.message).toContain("headless");

      const commands: Array<string> = [];
      const fallback = yield* pickProjectDirectory(
        {},
        {
          platform: "linux",
          homeDir: "/home/demo",
          env: { DISPLAY: ":0" },
          runCommand: async (command): Promise<PickerCommandResult> => {
            commands.push(command);
            if (command === "zenity") {
              return {
                exitCode: null,
                stdout: "",
                stderr: "spawn zenity ENOENT",
                errorCode: "ENOENT",
              };
            }
            return { exitCode: 0, stdout: "/home/demo/src\n", stderr: "" };
          },
        },
      );
      expect(commands).toEqual(["zenity", "kdialog"]);
      expect(fallback).toEqual({ path: "/home/demo/src" });
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});
