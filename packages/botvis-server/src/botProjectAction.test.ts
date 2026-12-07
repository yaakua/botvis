import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { describe, expect, it } from "vite-plus/test";
import {
  buildBotProjectActionGuidance,
  extractBotProjectAction,
  stripIncompleteProjectActionBlock,
} from "./botProjectAction.ts";
import { BotvisControlPlane } from "./runtime.ts";

describe("botProjectAction", () => {
  it("builds guidance and extracts structured project action proposals", () => {
    const tmpDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "botvis-proj-action-"));
    const cp = new BotvisControlPlane({ dataDir: tmpDir });
    try {
      const dirA = NodePath.join(tmpDir, "adventbuds");
      const dirB = NodePath.join(tmpDir, "apbtweaks");
      NodeFS.mkdirSync(dirA, { recursive: true });
      NodeFS.mkdirSync(dirB, { recursive: true });
      cp.syncWorkspaceProjects([
        { name: "adventbuds.com", path: dirA },
        { name: "apbtweaks", path: dirB },
      ]);
      const projects = cp.store.listProjects();
      const projA = projects.find((p) => p.name === "adventbuds.com")!;
      const projB = projects.find((p) => p.name === "apbtweaks")!;

      const guidance = buildBotProjectActionGuidance(projects);
      expect(guidance).toContain("[Workspace Context Note]");
      expect(guidance).toContain("2 local workspace project(s)");
      expect(guidance).toContain("@project");
      expect(guidance).toContain("botvis_list_projects");
      expect(guidance).toContain("botvis_dispatch_project_task");
      expect(guidance).toContain("botvis_list_quick_commands");
      expect(guidance).toContain("botvis_propose_quick_commands");
      // Never dump full project catalog or force ```botvis-project-action JSON blocks into prompts
      expect(guidance).not.toContain("```botvis-project-action");
      expect(guidance).not.toContain("```botvis-quick-command");
      expect(guidance).not.toContain(projA.id);

      const guidanceWithHints = buildBotProjectActionGuidance(projects, { hintProjects: [projA] });
      expect(guidanceWithHints).toContain("Optional reference project hint(s):");
      expect(guidanceWithHints).toContain("adventbuds.com");
      expect(guidanceWithHints).toContain(`path: ${projA.realPath}`);
      expect(guidanceWithHints).not.toContain("apbtweaks");

      const raw = [
        "这需要进入站点仓库排查死链和 sitemap，请确认要操作的项目。",
        "",
        "```botvis-project-action",
        JSON.stringify({
          title: "多站点 SEO 与死链巡检",
          reason: "需要分别在对应仓库检查构建产物与页面链接",
          taskPrompt: "检查死链、sitemap 与 meta 配置",
          selectionMode: "multiple",
          suggestedProjectIds: [projA.id, "apbtweaks"],
        }),
        "```",
      ].join("\n");

      const parsed = extractBotProjectAction(raw, projects);
      expect(parsed.text).toBe("这需要进入站点仓库排查死链和 sitemap，请确认要操作的项目。");
      expect(parsed.projectAction?.title).toBe("多站点 SEO 与死链巡检");
      expect(parsed.projectAction?.selectionMode).toBe("multiple");
      expect(parsed.projectAction?.status).toBe("pending");
      expect(parsed.projectAction?.suggestedProjectIds).toEqual([projA.id, projB.id]);

      const partial = '正在准备确认...\n\n```botvis-project-action\n{"title":"巡检';
      expect(stripIncompleteProjectActionBlock(partial)).toBe("正在准备确认...");

      // End-to-end confirm (multi-project) and cancel flows on BotvisControlPlane
      const conv = cp.store.inbox.createConversation({
        title: "统一网站运营",
        botId: "bot-default",
        scope: "bot",
        projectId: null,
      });
      const msg = cp.store.inbox.addConversationMessage({
        conversationId: conv.id,
        senderType: "bot",
        senderId: "bot-default",
        taskId: null,
        kind: "text",
        content: parsed.text,
        metadata: {
          status: "completed",
          projectAction: parsed.projectAction,
        },
      });

      const confirmed = cp.resolveProjectAction(conv.id, msg.id, {
        decision: "confirm",
        projectIds: [projA.id, projB.id],
        executionMode: "per_project",
      });
      expect(confirmed.task?.scope).toBe("portfolio");
      expect(confirmed.childTasks).toHaveLength(2);
      expect(confirmed.dispatchTargets).toHaveLength(2);
      expect((confirmed.message.metadata?.projectAction as { status?: string })?.status).toBe(
        "confirmed",
      );

      // Single-session mode across multiple projects creates 1 combined task in a new Bot conversation
      const msgSingle = cp.store.inbox.addConversationMessage({
        conversationId: conv.id,
        senderType: "bot",
        senderId: "bot-default",
        taskId: null,
        kind: "text",
        content: parsed.text,
        metadata: {
          status: "completed",
          projectAction: { ...parsed.projectAction, executionMode: "single_session" },
        },
      });
      const confirmedSingle = cp.resolveProjectAction(conv.id, msgSingle.id, {
        decision: "confirm",
        projectIds: [projA.id, projB.id],
        executionMode: "single_session",
      });
      expect(confirmedSingle.task).not.toBeNull();
      expect(confirmedSingle.task?.scope).toBe("portfolio");
      expect(confirmedSingle.task?.primaryProjectId).toBeNull();
      expect(confirmedSingle.targetConversation).not.toBeNull();
      expect(confirmedSingle.targetConversation?.botId).toBe("bot-default");
      expect(confirmedSingle.targetConversation?.projectId).toBeNull();
      expect(confirmedSingle.targetConversation?.id).not.toBe(conv.id);
      expect(confirmedSingle.task?.metadata?.targetConversationId).toBe(
        confirmedSingle.targetConversation?.id,
      );
      expect(confirmedSingle.childTasks).toHaveLength(0);
      expect(confirmedSingle.dispatchTargets).toHaveLength(1);
      expect(confirmedSingle.dispatchTargets[0]?.projects).toHaveLength(2);
      expect(confirmedSingle.dispatchTargets[0]?.targetConversationId).toBe(
        confirmedSingle.targetConversation?.id,
      );

      const msg2 = cp.store.inbox.addConversationMessage({
        conversationId: conv.id,
        senderType: "bot",
        senderId: "bot-default",
        taskId: null,
        kind: "text",
        content: parsed.text,
        metadata: {
          status: "completed",
          projectAction: parsed.projectAction,
        },
      });
      const cancelled = cp.resolveProjectAction(conv.id, msg2.id, { decision: "cancel" });
      expect(cancelled.task).toBeNull();
      expect((cancelled.message.metadata?.projectAction as { status?: string })?.status).toBe(
        "cancelled",
      );
    } finally {
      cp.close();
      NodeFS.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
