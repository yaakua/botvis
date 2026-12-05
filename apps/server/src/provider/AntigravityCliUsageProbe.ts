// @effect-diagnostics-next-line nodeBuiltinImport:off -- Windows directory junctions require node:fs/promises symlink type argument.
import * as NodeFSP from "node:fs/promises";

import type { AntigravitySettings, ServerProviderUsageWindow } from "@t3tools/contracts";
import { collectUint8StreamText } from "@t3tools/provider-core/server/collectStreamText";
import {
  makeUnavailableUsageLimits,
  makeUsageLimits,
} from "@t3tools/provider-core/server/usageLimits";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Clock from "effect/Clock";
import * as Digest from "effect/crypto/Digest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

/**
 * Antigravity usage MUST be queried exclusively through the official `agy usage --json` CLI.
 * Never call Google's internal CloudCode HTTP endpoints directly with extracted OAuth tokens,
 * as direct token-based internal API probing risks Google account suspension.
 */

const CLI_USAGE_TIMEOUT = "30 seconds";
const MAX_CLI_OUTPUT_BYTES = 2 * 1024 * 1024;
const SUMMARY_WINDOW_MINS = new Map<string, number>([
  ["5h", 5 * 60],
  ["weekly", 7 * 24 * 60],
]);

const CliUsageBucket = Schema.Struct({
  id: Schema.NonEmptyString,
  name: Schema.optional(Schema.String),
  description: Schema.optional(Schema.String),
  window: Schema.optional(Schema.String),
  remaining_fraction: Schema.optional(Schema.Number),
  reset_time: Schema.optional(Schema.String),
  disabled: Schema.optional(Schema.Boolean),
});

const CliUsageGroup = Schema.Struct({
  name: Schema.optional(Schema.String),
  description: Schema.optional(Schema.String),
  buckets: Schema.optional(Schema.Array(CliUsageBucket)),
});

const CliUsagePayload = Schema.Struct({
  status: Schema.optional(Schema.String),
  error: Schema.optional(Schema.String),
  command: Schema.optional(
    Schema.Struct({
      name: Schema.optional(Schema.String),
      data: Schema.optional(
        Schema.Struct({
          groups: Schema.optional(Schema.Array(CliUsageGroup)),
          buckets: Schema.optional(Schema.Array(CliUsageBucket)),
        }),
      ),
    }),
  ),
});

const decodeCliUsagePayload = Schema.decodeUnknownOption(CliUsagePayload);
const decodeUnknownJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));

function normalizeResetIso(
  resetTime: string | undefined,
  remainingFraction: number,
  description: string | undefined,
  windowDurationMins: number | undefined,
  requestedAt: number,
): string | undefined {
  if (!resetTime) return undefined;
  const parsedMs = Date.parse(resetTime);
  // `agy usage --json` emits 1970-01-01T00:00:00Z for untouched buckets with no active window.
  if (!Number.isFinite(parsedMs) || parsedMs <= 0) return undefined;
  const untouched =
    remainingFraction >= 1 &&
    description === undefined &&
    windowDurationMins !== undefined &&
    Math.abs(parsedMs - requestedAt - windowDurationMins * 60_000) <= 60_000;
  if (untouched) return undefined;
  const parsed = DateTime.make(resetTime);
  return Option.isSome(parsed) ? DateTime.formatIso(parsed.value) : undefined;
}

function parseJsonFromCliStdout(stdout: string): unknown | undefined {
  const trimmed = stdout.trim();
  if (!trimmed) return undefined;
  const direct = Option.getOrUndefined(decodeUnknownJson(trimmed));
  if (direct !== undefined) return direct;
  // Tolerate any leading diagnostic lines before the final JSON object.
  const lines = trimmed.split(/\r?\n/);
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const line = lines[index]?.trim();
    if (!line || !line.startsWith("{")) continue;
    const candidate = Option.getOrUndefined(decodeUnknownJson(line));
    if (candidate !== undefined) return candidate;
  }
  return undefined;
}

export function parseAntigravityCliUsageOutput(
  stdout: string,
  requestedAt: number,
): ReadonlyArray<ServerProviderUsageWindow> | null {
  const raw = parseJsonFromCliStdout(stdout);
  if (raw === undefined) return null;
  const decoded = Option.getOrUndefined(decodeCliUsagePayload(raw));
  if (!decoded) return null;
  if (decoded.status && decoded.status.toUpperCase() !== "SUCCESS") return null;

  const data = decoded.command?.data;
  if (!data) return null;
  const groups = data.groups?.some((group) => (group.buckets?.length ?? 0) > 0)
    ? data.groups
    : [{ name: undefined, buckets: data.buckets }];

  const windows = new Map<string, ServerProviderUsageWindow>();
  for (const group of groups ?? []) {
    for (const bucket of group.buckets ?? []) {
      if (bucket.disabled) continue;
      if (bucket.remaining_fraction === undefined || !Number.isFinite(bucket.remaining_fraction)) {
        continue;
      }
      const clampedRemaining = Math.max(0, Math.min(1, bucket.remaining_fraction));
      const family = bucket.id.startsWith("gemini-argon-")
        ? group.name?.trim() || "Gemini Argon"
        : bucket.id.startsWith("gemini-carbon-")
          ? group.name?.trim() || "Gemini Carbon"
          : bucket.id.startsWith("gemini-")
            ? "Gemini"
            : bucket.id.startsWith("3p-")
              ? "Claude & GPT (shared)"
              : group.name?.trim() || bucket.id;
      const weekly = bucket.window === "weekly";
      const session = bucket.window === "5h";
      const windowDurationMins = SUMMARY_WINDOW_MINS.get(bucket.window ?? "");
      const resetsAt = normalizeResetIso(
        bucket.reset_time,
        clampedRemaining,
        bucket.description,
        windowDurationMins,
        requestedAt,
      );
      const window: ServerProviderUsageWindow = {
        id: bucket.id,
        label: `${family} · ${weekly ? "Weekly" : session ? "5-hour" : bucket.name?.trim() || "Quota"}`,
        kind: weekly ? "weekly" : session ? "session" : "other",
        usedPercent: (1 - clampedRemaining) * 100,
        ...(resetsAt !== undefined ? { resetsAt } : {}),
        ...(windowDurationMins !== undefined ? { windowDurationMins } : {}),
      };
      windows.set(window.id, window);
    }
  }
  return [...windows.values()];
}

function isSignInRequiredOutput(text: string): boolean {
  return /please sign in|not authenticated|unauthenticated|login required/i.test(text);
}

const sha256Hex = Effect.fnUntraced(function* (text: string) {
  const digest = yield* (yield* Digest.Digest).digest(
    Digest.sha256,
    new TextEncoder().encode(text),
  );
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("");
});

function nonEmptyString(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function decodeJwtEmail(token: string | undefined): string | undefined {
  if (!token) return undefined;
  const parts = token.split(".");
  if (parts.length < 2) return undefined;
  try {
    const parsed: unknown = JSON.parse(Buffer.from(parts[1]!, "base64url").toString("utf8"));
    return isRecord(parsed) ? nonEmptyString(parsed.email) : undefined;
  } catch {
    return undefined;
  }
}

/** Reads local-only account email from profile metadata (never makes HTTP requests). */
const readLocalProfileEmail = Effect.fn("AntigravityCliUsageProbe.readLocalProfileEmail")(
  function* (profileDirectory: string) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    for (const candidate of [
      path.join(profileDirectory, "antigravity-acp", "antigravity-oauth-token"),
      path.join(profileDirectory, "antigravity-cli", "antigravity-oauth-token"),
      path.join(profileDirectory, "google_accounts.json"),
    ]) {
      const content = yield* fs
        .readFileString(candidate)
        .pipe(Effect.orElseSucceed(() => undefined));
      if (!content) continue;
      const parsed = Option.getOrUndefined(decodeUnknownJson(content));
      if (!isRecord(parsed)) continue;
      const tokenInner = isRecord(parsed.token) ? parsed.token : undefined;
      const email =
        nonEmptyString(parsed.id_token_email) ??
        nonEmptyString(parsed.email) ??
        nonEmptyString(parsed.active) ??
        decodeJwtEmail(nonEmptyString(tokenInner?.id_token));
      if (email) return email;
    }
    return undefined;
  },
);

class AntigravityCliUsageSymlinkError extends Schema.TaggedError<AntigravityCliUsageSymlinkError>()(
  "AntigravityCliUsageSymlinkError",
  { linkPath: Schema.String, cause: Schema.Defect() },
) {
  override get message(): string {
    return `Could not link Antigravity usage profile at ${this.linkPath}.`;
  }
}

const symlinkDirectory = Effect.fn("AntigravityCliUsageProbe.symlinkDirectory")(function* (
  target: string,
  linkPath: string,
  platform: NodeJS.Platform,
) {
  yield* Effect.tryPromise({
    try: () => NodeFSP.symlink(target, linkPath, platform === "win32" ? "junction" : "dir"),
    catch: (cause) => new AntigravityCliUsageSymlinkError({ linkPath, cause }),
  });
});

interface CliUsageRunSpec {
  readonly homeDirectory: string;
  readonly isolateFromKeyring: boolean;
}

/**
 * `agy usage --json` resolves credentials under `$HOME/.gemini/antigravity-cli/antigravity-oauth-token`
 * (or the OS keyring when not over SSH). Map each isolated Botvis/Mira/Paseo profile to a scoped HOME.
 */
const prepareCliUsageHome = Effect.fn("AntigravityCliUsageProbe.prepareCliUsageHome")(
  function* (input: {
    readonly profileDirectory: string;
    readonly userHome: string;
    readonly runtimeTempDirectory?: string | undefined;
    readonly allowKeyring: boolean;
    readonly authMethod: AntigravitySettings["authMethod"];
    readonly platform: NodeJS.Platform;
  }) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const cliDir = path.join(input.profileDirectory, "antigravity-cli");
    const acpDir = path.join(input.profileDirectory, "antigravity-acp");
    const hasCliToken = yield* fs
      .exists(path.join(cliDir, "antigravity-oauth-token"))
      .pipe(Effect.orElseSucceed(() => false));
    const hasAcpToken =
      !hasCliToken &&
      (yield* fs
        .exists(path.join(acpDir, "antigravity-oauth-token"))
        .pipe(Effect.orElseSucceed(() => false)));

    const makeStagingRoot = Effect.fn("AntigravityCliUsageProbe.makeStagingRoot")(function* () {
      if (input.runtimeTempDirectory) {
        yield* fs.makeDirectory(input.runtimeTempDirectory, { recursive: true });
        return yield* fs.makeTempDirectoryScoped({
          directory: input.runtimeTempDirectory,
          prefix: "usage-",
        });
      }
      return yield* fs.makeTempDirectoryScoped({ prefix: "agy-usage-" });
    });

    if (hasCliToken) {
      if (path.basename(input.profileDirectory) === ".gemini") {
        return {
          homeDirectory: path.dirname(input.profileDirectory),
          isolateFromKeyring: true,
        } satisfies CliUsageRunSpec;
      }
      const staging = yield* makeStagingRoot();
      yield* symlinkDirectory(
        input.profileDirectory,
        path.join(staging, ".gemini"),
        input.platform,
      );
      return {
        homeDirectory: staging,
        isolateFromKeyring: true,
      } satisfies CliUsageRunSpec;
    }

    if (hasAcpToken) {
      const staging = yield* makeStagingRoot();
      const geminiDir = path.join(staging, ".gemini");
      yield* fs.makeDirectory(geminiDir, { recursive: true });
      yield* symlinkDirectory(acpDir, path.join(geminiDir, "antigravity-cli"), input.platform);
      return {
        homeDirectory: staging,
        isolateFromKeyring: true,
      } satisfies CliUsageRunSpec;
    }

    if (input.allowKeyring || input.authMethod === "oauth-business") {
      return {
        homeDirectory: input.userHome,
        isolateFromKeyring: false,
      } satisfies CliUsageRunSpec;
    }

    return null;
  },
);

function buildCliUsageEnvironment(input: {
  readonly baseEnv: NodeJS.ProcessEnv;
  readonly spec: CliUsageRunSpec;
  readonly platform: NodeJS.Platform;
}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...input.baseEnv };
  if (input.platform === "win32") {
    env.USERPROFILE = input.spec.homeDirectory;
    env.HOME = input.spec.homeDirectory;
  } else {
    env.HOME = input.spec.homeDirectory;
  }
  if (input.spec.isolateFromKeyring) {
    // Forces agy 1.5.24+ to read the profile's antigravity-oauth-token file instead of the shared OS keyring.
    env.SSH_CONNECTION = input.baseEnv.SSH_CONNECTION || "127.0.0.1 0 127.0.0.1 0";
    env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE = "1";
  } else {
    delete env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE;
  }
  return env;
}

export const makeAntigravityCliUsageProbe = Effect.fn("makeAntigravityCliUsageProbe")(
  function* (input: {
    readonly profileDirectory: string;
    readonly userHome: string;
    readonly runtimeTempDirectory?: string | undefined;
    readonly authMethod: AntigravitySettings["authMethod"];
    readonly allowKeyring?: boolean | undefined;
    readonly baseEnv?: NodeJS.ProcessEnv | undefined;
    readonly resolveExecutable: Effect.Effect<string | undefined>;
  }) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const crypto = yield* Digest.Digest;
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const platform = yield* HostProcess.Platform;

    const read = Effect.gen(function* () {
      const checkedAt = DateTime.formatIso(yield* DateTime.now);
      if (input.authMethod !== "oauth-personal" && input.authMethod !== "oauth-business") {
        return makeUnavailableUsageLimits({ checkedAt, reason: "unsupported" });
      }

      const executablePath = yield* input.resolveExecutable.pipe(
        Effect.orElseSucceed(() => undefined),
      );
      if (!executablePath) {
        return makeUnavailableUsageLimits({
          checkedAt,
          reason: "probeFailed",
          message: "Antigravity CLI is not available to read usage limits.",
        });
      }

      const result = yield* Effect.scoped(
        Effect.gen(function* () {
          const spec = yield* prepareCliUsageHome({
            profileDirectory: input.profileDirectory,
            userHome: input.userHome,
            runtimeTempDirectory: input.runtimeTempDirectory,
            allowKeyring: input.allowKeyring === true,
            authMethod: input.authMethod,
            platform,
          });
          if (spec === null) {
            return makeUnavailableUsageLimits({
              checkedAt,
              reason: "unsupported",
              message: "Sign in with Google to see Antigravity limits.",
            });
          }

          const requestedAt = yield* Clock.currentTimeMillis;
          const env = buildCliUsageEnvironment({
            baseEnv: input.baseEnv ?? process.env,
            spec,
            platform,
          });
          const child = yield* spawner.spawn(
            ChildProcess.make(executablePath, ["usage", "--json"], {
              env,
              extendEnv: false,
              shell: false,
            }),
          );
          const [stdout, stderr, exitCode] = yield* Effect.all(
            [
              collectUint8StreamText({ stream: child.stdout, maxBytes: MAX_CLI_OUTPUT_BYTES }),
              collectUint8StreamText({ stream: child.stderr, maxBytes: 64 * 1024 }),
              child.exitCode,
            ],
            { concurrency: "unbounded" },
          );

          const combined = `${stdout.text}\n${stderr.text}`;
          if (Number(exitCode) !== 0) {
            if (isSignInRequiredOutput(combined)) {
              return makeUnavailableUsageLimits({
                checkedAt,
                reason: "unsupported",
                message: "Sign in with Google to see Antigravity limits.",
              });
            }
            return makeUnavailableUsageLimits({
              checkedAt,
              reason: "probeFailed",
              message:
                "Could not read Antigravity limits via agy CLI. Refresh provider status to retry.",
            });
          }

          const windows = parseAntigravityCliUsageOutput(stdout.text, requestedAt);
          if (!windows || windows.length === 0) {
            return makeUnavailableUsageLimits({
              checkedAt,
              reason: "probeFailed",
              message: "Antigravity CLI did not return usable quota information.",
            });
          }

          const localEmail = yield* readLocalProfileEmail(input.profileDirectory);
          const fingerprint = yield* sha256Hex(
            localEmail
              ? `antigravity-email\0${localEmail.toLowerCase()}`
              : `antigravity-profile\0${input.profileDirectory}`,
          );
          return {
            ...makeUsageLimits({ checkedAt, windows }),
            credentialFingerprint: fingerprint,
          };
        }),
      );

      return result;
    });

    const probe = read.pipe(
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.provideService(Path.Path, path),
      Effect.provideService(Digest.Digest, crypto),
      Effect.timeout(CLI_USAGE_TIMEOUT),
      Effect.catch(() =>
        Effect.gen(function* () {
          return makeUnavailableUsageLimits({
            checkedAt: DateTime.formatIso(yield* DateTime.now),
            reason: "probeFailed",
            message:
              "Could not read Antigravity limits via agy CLI. Refresh provider status to retry.",
          });
        }),
      ),
    );

    return {
      probe,
      clear: Effect.void,
    };
  },
);
