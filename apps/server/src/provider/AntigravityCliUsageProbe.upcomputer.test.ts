import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Stream from "effect/Stream";

import {
  makeAntigravityCliUsageProbe,
  parseAntigravityCliUsageOutput,
} from "./AntigravityCliUsageProbe.ts";

const SAMPLE_CLI_OUTPUT = JSON.stringify({
  conversation_id: "",
  status: "SUCCESS",
  duration_seconds: 0,
  num_turns: 0,
  command: {
    name: "usage",
    data: {
      groups: [
        {
          name: "Gemini Models",
          buckets: [
            {
              id: "gemini-weekly",
              name: "Weekly Limit Remaining",
              description: "You have used some of your weekly limit.",
              window: "weekly",
              remaining_fraction: 0.71,
              reset_time: "2026-12-10T06:40:53Z",
            },
            {
              id: "gemini-5h",
              name: "Five Hour Limit Remaining",
              description: "You have used some of your 5-hour limit.",
              window: "5h",
              remaining_fraction: 0.85,
              reset_time: "2026-12-05T02:23:05Z",
            },
          ],
        },
        {
          name: "Claude and GPT models",
          buckets: [
            {
              id: "3p-weekly",
              name: "Weekly Limit Remaining",
              window: "weekly",
              remaining_fraction: 0.97,
              reset_time: "2026-12-10T07:05:50Z",
            },
            {
              id: "3p-5h",
              name: "Five Hour Limit Remaining",
              window: "5h",
              remaining_fraction: 1,
              reset_time: "1970-01-01T00:00:00Z",
            },
          ],
        },
      ],
    },
  },
});

function makeMockSpawner(
  handler: (input: {
    readonly command: string;
    readonly args: ReadonlyArray<string>;
    readonly env: Record<string, string | undefined>;
  }) => Effect.Effect<{
    readonly stdout: string;
    readonly stderr?: string;
    readonly exitCode: number;
  }>,
) {
  const encoder = new TextEncoder();
  return Layer.succeed(
    ChildProcessSpawner.ChildProcessSpawner,
    ChildProcessSpawner.make((command) =>
      Effect.gen(function* () {
        const standard = command as unknown as {
          readonly command: string;
          readonly args: ReadonlyArray<string>;
          readonly options: { readonly env?: Record<string, string | undefined> };
        };
        const result = yield* handler({
          command: standard.command,
          args: standard.args,
          env: standard.options.env ?? {},
        });
        return {
          stdout: Stream.make(encoder.encode(result.stdout)),
          stderr: Stream.make(encoder.encode(result.stderr ?? "")),
          exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(result.exitCode)),
          kill: () => Effect.void,
          isRunning: Effect.succeed(false),
        } as unknown as ChildProcessSpawner.ChildProcessHandle;
      }),
    ),
  );
}

describe("parseAntigravityCliUsageOutput", () => {
  it("parses buckets from `agy usage --json` and omits epoch-zero reset times", () => {
    const windows = parseAntigravityCliUsageOutput(
      SAMPLE_CLI_OUTPUT,
      Date.parse("2026-12-05T00:00:00Z"),
    );
    assert.isNotNull(windows);
    expect(windows).toEqual([
      {
        id: "gemini-weekly",
        label: "Gemini · Weekly",
        kind: "weekly",
        usedPercent: expect.closeTo(29, 5),
        resetsAt: "2026-12-10T06:40:53.000Z",
        windowDurationMins: 10080,
      },
      {
        id: "gemini-5h",
        label: "Gemini · 5-hour",
        kind: "session",
        usedPercent: expect.closeTo(15, 5),
        resetsAt: "2026-12-05T02:23:05.000Z",
        windowDurationMins: 300,
      },
      {
        id: "3p-weekly",
        label: "Claude & GPT (shared) · Weekly",
        kind: "weekly",
        usedPercent: expect.closeTo(3, 5),
        resetsAt: "2026-12-10T07:05:50.000Z",
        windowDurationMins: 10080,
      },
      {
        id: "3p-5h",
        label: "Claude & GPT (shared) · 5-hour",
        kind: "session",
        usedPercent: 0,
        windowDurationMins: 300,
      },
    ]);
  });
});

describe("makeAntigravityCliUsageProbe", () => {
  it.effect(
    "runs `agy usage --json` with isolated HOME and SSH_CONNECTION for a profile token",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped();
        const profileDir = path.join(root, ".gemini");
        const cliDir = path.join(profileDir, "antigravity-cli");
        yield* fs.makeDirectory(cliDir, { recursive: true });
        yield* fs.writeFileString(
          path.join(cliDir, "antigravity-oauth-token"),
          JSON.stringify({
            id_token_email: "alice@example.com",
            token: { access_token: "unused" },
          }),
        );

        const calls: Array<{
          command: string;
          args: ReadonlyArray<string>;
          env: Record<string, string | undefined>;
        }> = [];

        const usage = yield* makeAntigravityCliUsageProbe({
          profileDirectory: profileDir,
          userHome: "/real/home",
          authMethod: "oauth-personal",
          allowKeyring: false,
          baseEnv: { PATH: "/usr/bin" },
          resolveExecutable: Effect.succeed("/usr/local/bin/agy"),
        }).pipe(
          Effect.provide(
            makeMockSpawner((call) =>
              Effect.sync(() => {
                calls.push(call);
                return { stdout: SAMPLE_CLI_OUTPUT, exitCode: 0 };
              }),
            ),
          ),
        );

        const limits = yield* usage.probe;
        expect(calls).toHaveLength(1);
        expect(calls[0]?.command).toBe("/usr/local/bin/agy");
        expect(calls[0]?.args).toEqual(["usage", "--json"]);
        expect(calls[0]?.env.HOME).toBe(root);
        expect(calls[0]?.env.SSH_CONNECTION).toBeTruthy();
        expect(calls[0]?.env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE).toBe("1");
        expect(limits.unavailable).toBeUndefined();
        expect(limits.windows).toHaveLength(4);
        expect(limits.credentialFingerprint).toBeTruthy();
      }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
  );

  it.effect(
    "maps antigravity-acp token profiles into a scoped staging HOME without touching OS keyring",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const profileDir = yield* fs.makeTempDirectoryScoped();
        const acpDir = path.join(profileDir, "antigravity-acp");
        yield* fs.makeDirectory(acpDir, { recursive: true });
        yield* fs.writeFileString(
          path.join(acpDir, "antigravity-oauth-token"),
          JSON.stringify({ email: "bob@example.com", token: { access_token: "unused" } }),
        );

        let observedLinkedTokenExists = false;
        const usage = yield* makeAntigravityCliUsageProbe({
          profileDirectory: profileDir,
          userHome: "/real/home",
          authMethod: "oauth-personal",
          allowKeyring: false,
          baseEnv: {},
          resolveExecutable: Effect.succeed("/usr/local/bin/agy"),
        }).pipe(
          Effect.provide(
            makeMockSpawner((call) =>
              Effect.gen(function* () {
                const stagedHome = call.env.HOME;
                if (stagedHome) {
                  const linkedPath = path.join(
                    stagedHome,
                    ".gemini",
                    "antigravity-cli",
                    "antigravity-oauth-token",
                  );
                  observedLinkedTokenExists = yield* fs
                    .exists(linkedPath)
                    .pipe(Effect.orElseSucceed(() => false));
                }
                return { stdout: SAMPLE_CLI_OUTPUT, exitCode: 0 };
              }),
            ),
          ),
        );

        const limits = yield* usage.probe;
        expect(observedLinkedTokenExists).toBe(true);
        expect(limits.unavailable).toBeUndefined();
        expect(limits.windows).toHaveLength(4);
      }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
  );

  it.effect("does not spawn agy when an isolated profile has no stored token", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const profileDir = yield* fs.makeTempDirectoryScoped();
      let spawned = 0;

      const usage = yield* makeAntigravityCliUsageProbe({
        profileDirectory: profileDir,
        userHome: "/real/home",
        authMethod: "oauth-personal",
        allowKeyring: false,
        resolveExecutable: Effect.succeed("/usr/local/bin/agy"),
      }).pipe(
        Effect.provide(
          makeMockSpawner(() =>
            Effect.sync(() => {
              spawned += 1;
              return { stdout: SAMPLE_CLI_OUTPUT, exitCode: 0 };
            }),
          ),
        ),
      );

      const limits = yield* usage.probe;
      expect(spawned).toBe(0);
      expect(limits.unavailable?.reason).toBe("unsupported");
    }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
  );
});
