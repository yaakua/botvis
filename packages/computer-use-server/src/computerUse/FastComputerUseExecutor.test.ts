import { describe, expect, it } from "@effect/vitest";

import type {
  FastCuActionRequest,
  FastCuCaptureJpegResponse,
  FastCuDaemonDriver,
  FastCuSnapshotResponse,
} from "./FastComputerUseDaemon.ts";
import {
  executeFastComputerUseGoal,
  parseDslLine,
  shuffleCandidates,
} from "./FastComputerUseExecutor.ts";
import type { FastComputerUseModelTarget } from "./FastComputerUseModelResolver.ts";

function makeFakeDaemon(
  snapshot: Partial<FastCuSnapshotResponse> = {},
  capture?: FastCuCaptureJpegResponse,
): { readonly daemon: FastCuDaemonDriver; readonly actions: FastCuActionRequest[] } {
  const actions: FastCuActionRequest[] = [];
  const baseSnapshot: FastCuSnapshotResponse = {
    ok: true,
    version: 1,
    app: "Notes",
    bundleId: "com.apple.Notes",
    pid: 1001,
    windowTitle: "All iCloud",
    elapsedMs: 4.2,
    nodesVisited: 120,
    axCount: 28,
    ocrCount: 0,
    windows: [],
    candidates: [
      {
        cid: "c1",
        action: "click",
        kind: "button",
        label: "新建备忘录",
        score: 1.35,
        elementId: "e0",
        x: 340,
        y: 52,
        secure: false,
      },
      {
        cid: "c2",
        action: "click",
        kind: "button",
        label: "发送",
        score: 0.15,
        elementId: "e1",
        x: 790,
        y: 690,
        secure: false,
      },
    ],
    payloadBytesEstimate: 420,
    note: null,
    ...snapshot,
  };
  return {
    actions,
    daemon: {
      ping: async () => ({ ok: true, axTrusted: true, screenCapture: true, elapsedMs: 0.2 }),
      snapshot: async () => baseSnapshot,
      captureWindowJpeg: async () =>
        capture ?? {
          ok: true,
          app: baseSnapshot.app,
          bundleId: baseSnapshot.bundleId,
          jpegBase64: "ZmFrZQ==",
          x: 100,
          y: 200,
          width: 1000,
          height: 500,
          elapsedMs: 12.5,
          note: null,
        },
      act: async (req) => {
        actions.push(req);
        return {
          ok: true,
          dryRun: Boolean(req.dryRun),
          blocked: false,
          action: req.action,
          verified: true,
          elapsedMs: 8.5,
        };
      },
      stop: async () => undefined,
    },
  };
}

function sseResponse(lines: ReadonlyArray<string>): Response {
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const line of lines) {
        const chunk = JSON.stringify({ choices: [{ delta: { content: line } }] });
        controller.enqueue(encoder.encode(`data: ${chunk}\n\n`));
      }
      controller.enqueue(encoder.encode("data: [DONE]\n\n"));
      controller.close();
    },
  });
  return new Response(body, {
    status: 200,
    headers: { "Content-Type": "text/event-stream" },
  });
}

describe("FastComputerUseExecutor", () => {
  it("shuffles candidates deterministically and parses Tier-2 DSL lines", () => {
    const items = ["c1", "c2", "c3", "c4", "c5"];
    expect(shuffleCandidates(items, 42)).toEqual(shuffleCandidates(items, 42));
    expect(parseDslLine("OPEN Notes")).toEqual({ kind: "open", app: "Notes" });
    expect(parseDslLine("URL https://example.com")).toEqual({
      kind: "url",
      url: "https://example.com",
    });
    expect(parseDslLine("URL javascript:alert(1)")).toBeNull();
    expect(parseDslLine("MAIL a@b.com | Hi | Line1\\nLine2")).toEqual({
      kind: "mail",
      to: "a@b.com",
      subject: "Hi",
      body: "Line1\nLine2",
    });
    expect(parseDslLine("KEY cmd+shift+s")).toEqual({
      kind: "key",
      key: "s",
      modifiers: ["cmd", "shift"],
    });
    expect(parseDslLine("DONE")).toEqual({ kind: "done" });
  });

  it("executes Tier-0 deterministic exact AX click with zero LLM calls", async () => {
    const { daemon, actions } = makeFakeDaemon();
    let fetchCalled = false;
    const result = await executeFastComputerUseGoal({
      goal: "点击 新建备忘录",
      daemon,
      modelTarget: {
        transport: "tier0_only",
        source: "tier0_only",
        providerLabel: "Local Tier-0 Reflex",
        reason: "test",
      },
      fetchImpl: (async () => {
        fetchCalled = true;
        throw new Error("should not call fetch");
      }) as typeof fetch,
    });

    expect(result.ok).toBe(true);
    expect(result.status).toBe("completed");
    expect(result.steps).toHaveLength(1);
    expect(result.steps[0]?.tier).toBe(0);
    expect(actions[0]?.action).toBe("click");
    expect(actions[0]?.x).toBe(340);
    expect(fetchCalled).toBe(false);
  });

  it("routes fuzzy goal through Tier-1 OpenAI-compatible fast brain and executes picked candidate", async () => {
    const { daemon, actions } = makeFakeDaemon();
    const target: FastComputerUseModelTarget = {
      transport: "openai_compatible",
      source: "caller_provider_http",
      providerLabel: "User Fast Relay",
      baseUrl: "https://relay.example.com/v1",
      apiKey: "sk-test",
      fastModel: "hy4-flash",
      slowModel: "hy4-flash",
      reason: "test",
    };
    const fakeFetch = (async () =>
      new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: '{"choice":"c1","confidence":0.94,"risky":0.05,"single":0.95}',
              },
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      )) as unknown as typeof fetch;

    const result = await executeFastComputerUseGoal({
      goal: "我想开始写一条新的记录",
      daemon,
      modelTarget: target,
      fetchImpl: fakeFetch,
    });

    expect(result.ok).toBe(true);
    expect(result.status).toBe("completed");
    expect(result.steps[0]?.tier).toBe(1);
    expect(actions[0]?.action).toBe("click");
    expect(actions[0]?.x).toBe(340);
  });

  it("streams Tier-2 DSL instructions (MAIL, TYPE, KEY, DONE) over SSE", async () => {
    const { daemon, actions } = makeFakeDaemon();
    let callCount = 0;
    const fakeFetch = (async () => {
      callCount += 1;
      if (callCount === 1) {
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: { content: '{"choice":"write","confidence":0.92,"risky":0,"single":0}' },
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return sseResponse([
        "MAIL client@example.com | Progress | Hello\\n",
        "World\n",
        "TYPE extra note\n",
        "KEY cmd+s\n",
        "DONE\n",
      ]);
    }) as unknown as typeof fetch;

    const result = await executeFastComputerUseGoal({
      goal: "draft an email to client@example.com",
      daemon,
      modelTarget: {
        transport: "openai_compatible",
        source: "user_text_generator",
        providerLabel: "TokenHub",
        baseUrl: "https://tokenhub.tencentmaas.com/v1",
        apiKey: "sk-test",
        fastModel: "hy4-flash",
        slowModel: "hy4-flash",
        reason: "test",
      },
      fetchImpl: fakeFetch,
    });

    expect(result.ok).toBe(true);
    expect(result.status).toBe("completed");
    expect(result.steps.map((s) => s.tier)).toEqual([2, 2, 2]);
    expect(actions[0]?.action).toBe("open_url");
    expect(actions[0]?.url).toContain("mailto:client%40example.com");
    expect(actions[1]).toMatchObject({ action: "type_text", text: "extra note" });
    expect(actions[2]).toMatchObject({ action: "key_combo", key: "s", modifiers: ["cmd"] });
  });

  it("delegates Tier-2 STEP back to Tier-1 selection", async () => {
    const { daemon, actions } = makeFakeDaemon();
    let callCount = 0;
    const fakeFetch = (async () => {
      callCount += 1;
      if (callCount === 1) {
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: { content: '{"choice":"plan","confidence":0.9,"risky":0,"single":0}' },
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (callCount === 2) {
        return sseResponse(["STEP click new note button\n", "DONE\n"]);
      }
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: { content: '{"choice":"c1","confidence":0.96,"risky":0,"single":1}' },
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }) as unknown as typeof fetch;

    const result = await executeFastComputerUseGoal({
      goal: "prepare a blank workspace note",
      daemon,
      modelTarget: {
        transport: "openai_compatible",
        source: "user_text_generator",
        providerLabel: "TokenHub",
        baseUrl: "https://tokenhub.tencentmaas.com/v1",
        apiKey: "sk-test",
        fastModel: "hy4-flash",
        slowModel: "hy4-flash",
        reason: "test",
      },
      fetchImpl: fakeFetch,
    });

    expect(result.ok).toBe(true);
    expect(actions[0]).toMatchObject({ action: "click", x: 340, y: 52 });
  });

  it("localizes unlabeled targets via Tier-2 vision JPEG permille coordinates", async () => {
    const { daemon, actions } = makeFakeDaemon();
    let callCount = 0;
    const fakeFetch = (async () => {
      callCount += 1;
      if (callCount === 1) {
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: { content: '{"choice":"look","confidence":0.88,"risky":0,"single":1}' },
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: { content: '{"found":true,"name":"plus icon","x":250,"y":600}' },
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }) as unknown as typeof fetch;

    const result = await executeFastComputerUseGoal({
      goal: "click the unlabeled plus icon",
      daemon,
      modelTarget: {
        transport: "openai_compatible",
        source: "user_text_generator",
        providerLabel: "TokenHub",
        baseUrl: "https://tokenhub.tencentmaas.com/v1",
        apiKey: "sk-test",
        fastModel: "hy4-flash",
        slowModel: "hy4-flash",
        reason: "test",
      },
      fetchImpl: fakeFetch,
    });

    expect(result.ok).toBe(true);
    expect(result.steps[0]?.tier).toBe(2);
    // Window frame: x=100, y=200, width=1000, height=500 -> permille (250, 600) => (350, 500)
    expect(actions[0]).toMatchObject({ action: "click", x: 350, y: 500 });
  });

  it("stops consecutive identical Tier-1 actions via the anti-loop guard", async () => {
    const { daemon, actions } = makeFakeDaemon();
    const fakeFetch = (async () =>
      new Response(
        JSON.stringify({
          choices: [
            {
              message: { content: '{"choice":"c1","confidence":0.9,"risky":0,"single":0.2}' },
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      )) as unknown as typeof fetch;

    const result = await executeFastComputerUseGoal({
      goal: "keep preparing a multi-step note",
      maxSteps: 4,
      daemon,
      modelTarget: {
        transport: "openai_compatible",
        source: "user_text_generator",
        providerLabel: "TokenHub",
        baseUrl: "https://tokenhub.tencentmaas.com/v1",
        apiKey: "sk-test",
        fastModel: "hy4-flash",
        slowModel: "hy4-flash",
        reason: "test",
      },
      fetchImpl: fakeFetch,
    });

    expect(result.ok).toBe(false);
    expect(result.status).toBe("needs_agent_fallback");
    expect(actions).toHaveLength(1);
    expect(result.summary).toContain("repeated action");
  });

  it("blocks unrequested risky button click even when model picks it", async () => {
    const { daemon, actions } = makeFakeDaemon();
    const target: FastComputerUseModelTarget = {
      transport: "openrouter_decisions",
      source: "openrouter_text_generator",
      providerLabel: "OpenRouter",
      baseUrl: "https://openrouter.ai/api/v1",
      apiKey: "sk-or",
      fastModel: "perplexity/guardian-1-decider",
      reason: "test",
    };
    const fakeFetch = (async () =>
      new Response(
        JSON.stringify({
          answers: {
            next: { choice: "c2", confidence: 0.91 },
            risky: { noul: 0.88 },
            single: { noul: 0.95 },
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      )) as unknown as typeof fetch;

    const result = await executeFastComputerUseGoal({
      goal: "检查当前窗口状态",
      daemon,
      modelTarget: target,
      fetchImpl: fakeFetch,
    });

    expect(result.ok).toBe(false);
    expect(result.status).toBe("needs_confirmation");
    expect(actions).toHaveLength(0);
  });

  it("returns pruned candidates for needs_agent_fallback when no HTTP fast model exists", async () => {
    const { daemon } = makeFakeDaemon();
    const result = await executeFastComputerUseGoal({
      goal: "帮我处理一下这个复杂表单",
      daemon,
      modelTarget: {
        transport: "tier0_only",
        source: "tier0_only",
        providerLabel: "Local Tier-0 Reflex",
        reason: "no direct http",
      },
    });

    expect(result.ok).toBe(false);
    expect(result.status).toBe("needs_agent_fallback");
    expect(result.fallbackCandidates).toHaveLength(2);
  });
});
