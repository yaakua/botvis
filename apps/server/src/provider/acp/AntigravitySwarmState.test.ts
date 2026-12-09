// @effect-diagnostics-next-line nodeBuiltinImport:off - Test fixture creates a temporary directory on disk.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
// @effect-diagnostics-next-line nodeBuiltinImport:off - Test fixture joins temporary directory paths.
import * as NodePath from "node:path";

import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { describe, expect } from "vite-plus/test";

import { readAntigravitySwarmState } from "./AntigravitySwarmState.ts";

describe("readAntigravitySwarmState", () => {
  it.live("reads swarm metadata, members, plan, and board messages from antigravity-acp", () =>
    Effect.gen(function* () {
      const root = yield* Effect.promise(() =>
        NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "botvis-swarm-")),
      );
      yield* Effect.addFinalizer(() =>
        Effect.promise(() => NodeFSP.rm(root, { recursive: true, force: true })),
      );
      const sessionId = "sess-swarm-1";
      const swarmDir = NodePath.join(
        root,
        "antigravity-acp",
        "brain",
        sessionId,
        ".system_generated",
        "swarm",
      );
      yield* Effect.promise(() => NodeFSP.mkdir(swarmDir, { recursive: true }));
      yield* Effect.promise(() =>
        Promise.all([
          NodeFSP.writeFile(
            NodePath.join(swarmDir, "swarm.json"),
            JSON.stringify({
              version: 1,
              backend: "local",
              swarm_id: sessionId,
              created_at: "2026-12-09T03:00:00Z",
            }),
          ),
          NodeFSP.writeFile(
            NodePath.join(swarmDir, "members.json"),
            JSON.stringify({
              title: "Project Asset Hub v1.2",
              members: {
                backend: {
                  conversation_id: "c-backend",
                  role: "worker",
                  phase: "RUNNING",
                  wake_mode: "working",
                  model: "gemini-4-carbon",
                  workspace_mode: "share",
                  killed: false,
                },
                coordinator: {
                  conversation_id: sessionId,
                  role: "coordinator",
                  phase: "RUNNING",
                  wake_mode: "mentions",
                  model: "gemini-4-carbon",
                  workspace_mode: "inherit",
                  killed: false,
                },
                verifier: {
                  conversation_id: "c-verifier",
                  role: "worker",
                  phase: "KILLED",
                  desired_state: "KILLED",
                  killed: true,
                },
              },
            }),
          ),
          NodeFSP.writeFile(
            NodePath.join(swarmDir, "plan.json"),
            JSON.stringify({
              goal: { title: "Ship Asset Hub", line: "Build API, UI, and deploy." },
              tasks: { backend: "REST API and MCP tools" },
              threads: [{ id: "t-api", title: "Backend API", tasks: ["backend"] }],
            }),
          ),
          NodeFSP.writeFile(
            NodePath.join(swarmDir, "board.jsonl"),
            [
              JSON.stringify({
                seq: 1,
                agent: "coordinator",
                text: "@backend build API",
                time: "2026-12-09 11:47:00",
                kind: "brief",
              }),
              JSON.stringify({
                seq: 2,
                agent: "backend",
                text: "Done with REST endpoints",
                time: "2026-12-09 11:50:00",
              }),
              "{incomplete-trailing-line",
            ].join("\n"),
          ),
        ]),
      );

      const swarm = yield* readAntigravitySwarmState({
        profileDirectory: root,
        rootSessionId: sessionId,
      });

      expect(swarm).toEqual({
        swarmId: sessionId,
        title: "Project Asset Hub v1.2",
        createdAt: "2026-12-09T03:00:00Z",
        members: [
          {
            name: "coordinator",
            conversationId: sessionId,
            role: "coordinator",
            phase: "waiting",
            model: "gemini-4-carbon",
            workspaceMode: "inherit",
          },
          {
            name: "backend",
            conversationId: "c-backend",
            role: "worker",
            phase: "working",
            model: "gemini-4-carbon",
            workspaceMode: "share",
            task: "REST API and MCP tools",
          },
          {
            name: "verifier",
            conversationId: "c-verifier",
            role: "worker",
            phase: "killed",
          },
        ],
        plan: {
          goalTitle: "Ship Asset Hub",
          goalLine: "Build API, UI, and deploy.",
          threads: [{ id: "t-api", title: "Backend API", tasks: ["backend"] }],
        },
        messages: [
          {
            seq: 1,
            agent: "coordinator",
            text: "@backend build API",
            time: "2026-12-09 11:47:00",
            kind: "brief",
          },
          {
            seq: 2,
            agent: "backend",
            text: "Done with REST endpoints",
            time: "2026-12-09 11:50:00",
          },
        ],
        totalMessageCount: 2,
      });
    }),
  );

  it.live("marks lingering members done after coordinator posts [done]", () =>
    Effect.gen(function* () {
      const root = yield* Effect.promise(() =>
        NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "botvis-swarm-done-")),
      );
      yield* Effect.addFinalizer(() =>
        Effect.promise(() => NodeFSP.rm(root, { recursive: true, force: true })),
      );
      const sessionId = "sess-swarm-done";
      const swarmDir = NodePath.join(
        root,
        "antigravity-acp",
        "brain",
        sessionId,
        ".system_generated",
        "swarm",
      );
      yield* Effect.promise(() => NodeFSP.mkdir(swarmDir, { recursive: true }));
      yield* Effect.promise(() =>
        Promise.all([
          NodeFSP.writeFile(
            NodePath.join(swarmDir, "members.json"),
            JSON.stringify({
              title: "Finished Swarm",
              members: {
                coordinator: { role: "coordinator", phase: "RUNNING", wake_mode: "mentions" },
                monitor: { role: "worker", phase: "RUNNING", wake_mode: "working" },
              },
            }),
          ),
          NodeFSP.writeFile(
            NodePath.join(swarmDir, "board.jsonl"),
            JSON.stringify({ seq: 1, agent: "coordinator", text: "[done] All tasks shipped." }),
          ),
        ]),
      );
      const swarm = yield* readAntigravitySwarmState({
        profileDirectory: root,
        rootSessionId: sessionId,
      });
      expect(swarm?.members.map((m) => [m.name, m.phase])).toEqual([
        ["coordinator", "killed"],
        ["monitor", "killed"],
      ]);
    }),
  );

  it.live("returns null when no swarm directory exists", () =>
    Effect.gen(function* () {
      const root = yield* Effect.promise(() =>
        NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "botvis-swarm-empty-")),
      );
      yield* Effect.addFinalizer(() =>
        Effect.promise(() => NodeFSP.rm(root, { recursive: true, force: true })),
      );
      const swarm = yield* readAntigravitySwarmState({
        profileDirectory: root,
        rootSessionId: "missing-session",
      });
      expect(swarm).toBeNull();
    }),
  );
});
