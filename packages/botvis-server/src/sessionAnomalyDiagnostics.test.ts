// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import type { BotMemoryEntry } from "@botvis/contracts";
import { describe, expect, it } from "vite-plus/test";
import { BotvisControlPlane } from "./runtime.ts";
import {
  analyzeRunForMemoryAnomalies,
  diagnoseRunAndProposeMemoryOptimization,
} from "./sessionAnomalyDiagnostics.ts";

function makeMemory(overrides: Partial<BotMemoryEntry> = {}): BotMemoryEntry {
  const nowIso = "2026-12-21T08:00:00.000Z";
  return {
    id: "mem_ui_screenshot",
    botId: null,
    scope: "project",
    projectId: "proj_botvis",
    taskId: null,
    category: "preference",
    recallMode: "always",
    summary: "UI 改动交付前必须截图",
    sourceRef: "user:test",
    contentRef: "inline:mem_ui_screenshot",
    content: "涉及到 UI 改动时，交付前必须截图并展示给用户看最终效果，不能只做文字说明。",
    userLocked: false,
    status: "active",
    topics: ["UI/Verification"],
    createdAt: nowIso,
    updatedAt: nowIso,
    ...overrides,
  };
}

function makeHeavyScreenshotItems(runId: string) {
  return [
    {
      id: "item-1",
      runId,
      type: "command_execution",
      title: "Ran browser screenshot test",
      input: "SCREENSHOT_DIR=/tmp/shots vp test run McpStatusBanner.browser.test.tsx",
    },
    {
      id: "item-2",
      runId,
      type: "command_execution",
      title: "Ran playwright capture",
      input: "TMP_SHOT_DIR=/tmp/shots npx playwright test",
    },
    {
      id: "item-3",
      runId,
      type: "command_execution",
      title: "Retried chromium capture",
      input: "chromium screenshot capture rerun",
    },
  ];
}

describe("sessionAnomalyDiagnostics", () => {
  it("returns null for a normal short run", () => {
    const start = Date.parse("2026-12-25T07:00:00.000Z");
    const result = analyzeRunForMemoryAnomalies({
      threadId: "thread-short",
      run: {
        id: "run-short",
        status: "completed",
        startedAt: start,
        completedAt: start + 25_000,
      },
      userPrompt: "修一下逻辑 bug",
      turnItems: [
        {
          id: "item-1",
          runId: "run-short",
          type: "command_execution",
          title: "Ran grep",
          input: "rg foo src/",
        },
      ],
      injectedMemories: [makeMemory()],
    });
    expect(result).toBeNull();
  });

  it("flags an abnormally long run with unrequested browser screenshot commands", () => {
    const start = Date.parse("2026-12-25T07:00:00.000Z");
    const result = analyzeRunForMemoryAnomalies({
      threadId: "thread-slow",
      run: {
        id: "run-slow",
        status: "completed",
        startedAt: start,
        completedAt: start + 11 * 60_000,
      },
      userPrompt: "这边加一个跳转链接，帮我改一下逻辑",
      turnItems: [
        ...makeHeavyScreenshotItems("run-slow"),
        {
          id: "msg-1",
          runId: "run-slow",
          type: "assistant_message",
          text: "已完成修改",
          updatedAt: start + 8 * 60_000,
        },
      ],
      injectedMemories: [
        makeMemory({
          id: "mem_unrelated",
          summary: "默认用中文回复",
          content: "一律使用中文回复用户。",
          topics: [],
        }),
        makeMemory(),
      ],
    });

    expect(result).not.toBeNull();
    expect(result?.culprit.id).toBe("mem_ui_screenshot");
    expect(result?.action).toBe("update");
    expect(result?.proposedRecallMode).toBe("on_demand");
    expect(result?.diagnostic.heavyActivities).toEqual(["browser_screenshot"]);
    expect(result?.diagnostic.signals).toContain("long_duration");
    expect(result?.diagnostic.signals).toContain("heavy_unrequested_activity");
    expect(result?.reason).toContain("浏览器截图测试");
    expect(result?.reason).not.toContain("—");
  });

  it("does not trigger a false alarm when the user explicitly requested screenshots", () => {
    const start = Date.parse("2026-12-25T07:00:00.000Z");
    const result = analyzeRunForMemoryAnomalies({
      threadId: "thread-requested",
      run: {
        id: "run-requested",
        status: "completed",
        startedAt: start,
        completedAt: start + 10 * 60_000,
      },
      userPrompt: "改完界面顺便截个图给我看效果",
      turnItems: makeHeavyScreenshotItems("run-requested"),
      injectedMemories: [makeMemory()],
    });
    expect(result).toBeNull();
  });

  it("persists a proposal, links it to turn enrichment, respects cooldowns, and honors LLM refinement/veto", async () => {
    const dataDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "botvis-diag-test-"));
    const cp = new BotvisControlPlane({ dataDir });
    try {
      const repoDir = NodePath.join(dataDir, "botvis-repo");
      NodeFS.mkdirSync(repoDir);
      const project = cp
        .syncWorkspaceProjects([{ name: "botvis", path: repoDir }])
        .projects.find((p) => p.name === "botvis")!;
      const savedMem = cp.store.governance.saveBotMemory({
        botId: null,
        scope: "project",
        projectId: project.id,
        category: "preference",
        recallMode: "always",
        summary: "UI 改动必须截图",
        sourceRef: "user:test",
        contentRef: "inline:diag-mem-1",
        content: "涉及到 UI 改动时，交付前必须截图并展示给用户看最终效果。",
        topics: ["UI/Verification"],
      });

      const start = Date.parse("2026-12-25T07:00:00.000Z");
      const baseInput = {
        threadId: "thread-diag-1",
        run: {
          id: "run-diag-1",
          status: "completed",
          startedAt: start,
          completedAt: start + 12 * 60_000,
        },
        userPrompt: "帮我修一下 MCP 提示文案",
        turnItems: makeHeavyScreenshotItems("run-diag-1"),
        injectedMemories: [savedMem],
        botId: null,
        projectId: project.id,
        conversationId: null,
        messageId: "msg-user-1",
      };

      // LLM veto suppresses proposal creation.
      const vetoed = await diagnoseRunAndProposeMemoryOptimization(cp, {
        ...baseInput,
        refineWithLlm: async () => ({
          culpritMemoryId: null,
          confidence: "low",
        }),
      });
      expect(vetoed).toBeNull();
      expect(cp.store.governance.listMemoryProposals({ status: "pending" })).toHaveLength(0);

      // LLM refinement customizes wording and auto-applies non-destructive supersede + turn enrichment link.
      const optimized = await diagnoseRunAndProposeMemoryOptimization(cp, {
        ...baseInput,
        refineWithLlm: async () => ({
          culpritMemoryId: savedMem.id,
          confidence: "high",
          proposedRecallMode: "on_demand",
          proposedSummary: "按需截 1 张 UI 最终图",
          proposedContent: "仅在涉及明显 UI 调整时最后截 1 张图，纯逻辑改动跳过浏览器测试。",
          reason: "AI 旁路分析：本轮耗时 12 分钟主要用于未请求的截图测试。",
        }),
      });
      expect(optimized).not.toBeNull();
      expect(optimized?.summary).toBe("按需截 1 张 UI 最终图");
      expect(optimized?.recallMode).toBe("on_demand");
      expect(optimized?.supersedesMemoryId).toBe(savedMem.id);
      expect(cp.store.governance.getBotMemory(savedMem.id)?.status).toBe("superseded");
      expect(cp.store.governance.listMemoryProposals({ status: "pending" })).toHaveLength(0);

      const enrichments = cp.store.inbox.listThreadTurnContexts("thread-diag-1");
      expect(enrichments[0]?.autoRecordedMemoryIds).toContain(optimized!.id);

      // One-click revert restores the original memory, and the reject cooldown prevents re-triggering.
      const reverted = cp.store.governance.revertBotMemory(optimized!.id);
      expect(reverted.restoredMemory?.id).toBe(savedMem.id);
      expect(reverted.restoredMemory?.status).toBe("active");

      const duplicateAfterRevert = await diagnoseRunAndProposeMemoryOptimization(cp, {
        ...baseInput,
        run: { ...baseInput.run, id: "run-diag-2" },
        messageId: "msg-user-2",
      });
      expect(duplicateAfterRevert).toBeNull();

      // Locked memories are never auto-modified even when an anomaly is detected.
      const lockedMem = cp.store.governance.saveBotMemory({
        botId: null,
        scope: "project",
        projectId: project.id,
        category: "constraint",
        recallMode: "always",
        summary: "锁定 UI 截图规则",
        sourceRef: "user:locked",
        contentRef: "inline:diag-locked",
        content: "涉及到 UI 改动时，交付前必须截图并展示给用户看最终效果。",
        userLocked: true,
      });
      const skippedLocked = await diagnoseRunAndProposeMemoryOptimization(cp, {
        ...baseInput,
        run: { ...baseInput.run, id: "run-diag-3" },
        messageId: "msg-user-3",
        injectedMemories: [lockedMem],
      });
      expect(skippedLocked).toBeNull();
      expect(cp.store.governance.getBotMemory(lockedMem.id)?.status).toBe("active");
    } finally {
      cp.close();
      NodeFS.rmSync(dataDir, { recursive: true, force: true });
    }
  });
});
