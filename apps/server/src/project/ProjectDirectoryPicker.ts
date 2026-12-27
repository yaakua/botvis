// @effect-diagnostics nodeBuiltinImport:off -- node:child_process and node:fs/promises invoke the host OS folder dialog.
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";

import {
  ProjectDiscoveryError,
  type ProjectDiscoveryPickDirectoryInput,
  type ProjectDiscoveryPickDirectoryResult,
} from "@t3tools/contracts";
import { expandHomePath } from "@t3tools/provider-core/server/pathExpansion";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Path from "effect/Path";

const MACOS_PICK_FOLDER_SCRIPT = [
  "on run argv",
  "  set defaultLoc to missing value",
  '  if (count of argv) > 0 and item 1 of argv is not "" then',
  "    try",
  "      set defaultLoc to POSIX file (item 1 of argv) as alias",
  "    end try",
  "  end if",
  "  activate",
  "  if defaultLoc is not missing value then",
  "    POSIX path of (choose folder default location defaultLoc)",
  "  else",
  "    POSIX path of (choose folder)",
  "  end if",
  "end run",
].join("\n");

const WINDOWS_PICK_FOLDER_SCRIPT = [
  "Add-Type -AssemblyName System.Windows.Forms",
  "$dialog = New-Object System.Windows.Forms.FolderBrowserDialog",
  "$dialog.ShowNewFolderButton = $true",
  "$initial = $env:T3_PICK_INITIAL_PATH",
  "if ($initial -and (Test-Path -LiteralPath $initial -PathType Container)) {",
  "  $dialog.SelectedPath = $initial",
  "}",
  "$result = $dialog.ShowDialog()",
  "if ($result -eq [System.Windows.Forms.DialogResult]::OK) {",
  "  [Console]::Out.Write($dialog.SelectedPath)",
  "}",
].join("; ");

export interface PickerCommandResult {
  readonly exitCode: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly errorCode?: string;
}

export type PickerCommandRunner = (
  command: string,
  args: ReadonlyArray<string>,
  options?: { readonly env?: NodeJS.ProcessEnv },
) => Promise<PickerCommandResult>;

export interface PickProjectDirectoryOptions {
  readonly platform?: NodeJS.Platform;
  readonly homeDir?: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly runCommand?: PickerCommandRunner;
  readonly isDirectory?: (candidate: string) => Promise<boolean>;
}

export function normalizePickedDirectoryPath(rawPath: string): string | null {
  const trimmed = rawPath.trim();
  if (trimmed.length === 0) return null;
  if (trimmed === "/" || /^[A-Za-z]:[\\/]?$/u.test(trimmed)) {
    return trimmed;
  }
  const stripped = trimmed.replace(/[\\/]+$/u, "");
  return stripped.length > 0 ? stripped : "/";
}

function defaultRunCommand(
  command: string,
  args: ReadonlyArray<string>,
  options?: { readonly env?: NodeJS.ProcessEnv },
): Promise<PickerCommandResult> {
  return new Promise((resolve) => {
    const child = NodeChildProcess.spawn(command, [...args], {
      env: options?.env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout?.setEncoding("utf8");
    child.stderr?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr?.on("data", (chunk: string) => {
      stderr += chunk;
    });
    child.on("error", (error: NodeJS.ErrnoException) => {
      resolve({
        exitCode: null,
        stdout,
        stderr: stderr || error.message,
        ...(error.code ? { errorCode: error.code } : {}),
      });
    });
    child.on("close", (code) => {
      resolve({ exitCode: code, stdout, stderr });
    });
  });
}

async function defaultIsDirectory(candidate: string): Promise<boolean> {
  try {
    const stats = await NodeFSP.stat(candidate);
    return stats.isDirectory();
  } catch {
    return false;
  }
}

async function resolveInitialDirectory(
  initialPath: string | undefined,
  homeDir: string,
  path: Path.Path,
  isDirectory: (candidate: string) => Promise<boolean>,
): Promise<string | undefined> {
  const trimmed = initialPath?.trim();
  if (!trimmed) return undefined;
  const expanded = expandHomePath(trimmed, homeDir);
  if (await isDirectory(expanded)) {
    return expanded;
  }
  const parent = path.dirname(expanded);
  if (parent !== expanded && (await isDirectory(parent))) {
    return parent;
  }
  return undefined;
}

export const pickProjectDirectory = Effect.fn("ProjectDirectoryPicker.pickDirectory")(function* (
  input: ProjectDiscoveryPickDirectoryInput,
  options?: PickProjectDirectoryOptions,
) {
  const path = yield* Path.Path;
  const platform = options?.platform ?? (yield* HostProcess.Platform);
  const homeDir = options?.homeDir ?? (yield* HostProcess.HomeDirectory);
  const env = options?.env ?? (yield* HostProcess.Environment);
  const runCommand = options?.runCommand ?? defaultRunCommand;
  const isDirectory = options?.isDirectory ?? defaultIsDirectory;

  const initialDir = yield* Effect.promise(() =>
    resolveInitialDirectory(input.initialPath, homeDir, path, isDirectory),
  );

  if (platform === "darwin") {
    const args = initialDir
      ? ["-e", MACOS_PICK_FOLDER_SCRIPT, "--", initialDir]
      : ["-e", MACOS_PICK_FOLDER_SCRIPT];
    const result = yield* Effect.promise(() => runCommand("osascript", args, { env }));
    if (result.exitCode === 0) {
      return {
        path: normalizePickedDirectoryPath(result.stdout),
      } satisfies ProjectDiscoveryPickDirectoryResult;
    }
    if (result.stderr.includes("-128") || /user canceled/iu.test(result.stderr)) {
      return { path: null } satisfies ProjectDiscoveryPickDirectoryResult;
    }
    return yield* new ProjectDiscoveryError({
      message:
        result.stderr.trim() ||
        "Could not open the folder picker on macOS. Enter a folder path manually.",
    });
  }

  if (platform === "win32") {
    const result = yield* Effect.promise(() =>
      runCommand(
        "powershell.exe",
        ["-NoProfile", "-NonInteractive", "-STA", "-Command", WINDOWS_PICK_FOLDER_SCRIPT],
        {
          env: {
            ...env,
            T3_PICK_INITIAL_PATH: initialDir ?? "",
          },
        },
      ),
    );
    if (result.exitCode === 0) {
      return {
        path: normalizePickedDirectoryPath(result.stdout),
      } satisfies ProjectDiscoveryPickDirectoryResult;
    }
    return yield* new ProjectDiscoveryError({
      message:
        result.stderr.trim() ||
        "Could not open the folder picker on Windows. Enter a folder path manually.",
    });
  }

  if (platform === "linux") {
    if (!env.DISPLAY && !env.WAYLAND_DISPLAY) {
      return yield* new ProjectDiscoveryError({
        message:
          "Native folder picker is not available in a headless environment. Enter a folder path manually.",
      });
    }

    const zenityArgs = [
      "--file-selection",
      "--directory",
      ...(initialDir
        ? [`--filename=${initialDir.endsWith("/") ? initialDir : `${initialDir}/`}`]
        : []),
    ];
    const zenityResult = yield* Effect.promise(() => runCommand("zenity", zenityArgs, { env }));
    if (zenityResult.errorCode !== "ENOENT") {
      if (zenityResult.exitCode === 0) {
        return {
          path: normalizePickedDirectoryPath(zenityResult.stdout),
        } satisfies ProjectDiscoveryPickDirectoryResult;
      }
      if (zenityResult.exitCode === 1) {
        return { path: null } satisfies ProjectDiscoveryPickDirectoryResult;
      }
      return yield* new ProjectDiscoveryError({
        message:
          zenityResult.stderr.trim() ||
          "Could not open the folder picker. Enter a folder path manually.",
      });
    }

    const kdialogResult = yield* Effect.promise(() =>
      runCommand("kdialog", ["--getexistingdirectory", initialDir ?? homeDir], { env }),
    );
    if (kdialogResult.errorCode !== "ENOENT") {
      if (kdialogResult.exitCode === 0) {
        return {
          path: normalizePickedDirectoryPath(kdialogResult.stdout),
        } satisfies ProjectDiscoveryPickDirectoryResult;
      }
      if (kdialogResult.exitCode === 1) {
        return { path: null } satisfies ProjectDiscoveryPickDirectoryResult;
      }
      return yield* new ProjectDiscoveryError({
        message:
          kdialogResult.stderr.trim() ||
          "Could not open the folder picker. Enter a folder path manually.",
      });
    }

    return yield* new ProjectDiscoveryError({
      message:
        "Native folder picker requires zenity or kdialog on Linux. Enter a folder path manually.",
    });
  }

  return yield* new ProjectDiscoveryError({
    message:
      "Native folder picker is not supported on this platform. Enter a folder path manually.",
  });
});
