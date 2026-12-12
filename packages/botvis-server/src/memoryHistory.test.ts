// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { BotvisControlPlane } from "./runtime.ts";
import type { MemoryHistoryMessage } from "../../../apps/server/src/extensionApi.ts";

const fixture = () => {
  const dataDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "botvis-memory-upgrade-"));
  const cp = new BotvisControlPlane({ dataDir });
  const bot = cp.store.saveBot({ id: "ops", name: "Ops", enabled: true });
  const conv = cp.store.inbox.createConversation({ botId: bot.id, scope: "bot", title: "Legacy" });
  const say = (content: string, metadata?: Record<string, unknown>) =>
    cp.store.inbox.addConversationMessage({
      senderType: "user",
      senderId: "local-user",
      conversationId: conv.id,
      kind: "text",
      content,
      ...(metadata ? { metadata } : {}),
    });
  return {
    dataDir,
    cp,
    bot,
    conv,
    say,
    dispose() {
      cp.close();
      NodeFS.rmSync(dataDir, { recursive: true, force: true });
    },
  };
};
const page = (messages: MemoryHistoryMessage[] = []) =>
  Effect.succeed({ messages, nextCursor: null });
describe("one-time memory history optimization", () => {
  it.effect(
    "merges both sources, keeps project entries gated and rolls back only untouched imports",
    () =>
      Effect.gen(function* () {
        const { cp, bot, conv, say, dispose, dataDir } = fixture();
        try {
          const root = NodePath.join(dataDir, "repo");
          NodeFS.mkdirSync(root);
          const project = cp
            .syncWorkspaceProjects([{ name: "Atlas", path: root }])
            .projects.find((p) => p.name === "Atlas")!;
          const env = cp.store.ontology.upsertEntity({
            kind: "project",
            refType: "project",
            refId: project.id,
            name: "Atlas",
          });
          const threadId = "botvis:conv:" + conv.id;
          const host = {
            threadId,
            messageId: "mirrored",
            projectId: "botvis-chat-project",
            workspaceRoot: dataDir,
            role: "user" as const,
            text: "记住：发布使用灰度切换",
            createdAt: "2021-01-01T00:00:00.000Z",
          };
          cp.store.inbox.upsertThreadTurnContext({
            threadId,
            messageId: host.messageId,
            botId: bot.id,
            projectId: project.id,
            patch: { referencedProjectIds: [project.id] },
          });
          const prior = cp.store.governance.saveBotMemory({
            botId: bot.id,
            scope: "bot",
            content: "上一个默认格式",
            contentRef: "inline:legacy",
            sourceRef: "conversation:" + conv.id,
          });
          cp.store.governance.deleteBotMemory(prior.id);
          say("默认使用上一个默认格式");
          say(host.text, { threadId, hostMessageId: host.messageId });
          cp.store.inbox.addConversationMessage({
            conversationId: conv.id,
            senderType: "bot",
            senderId: bot.id,
            kind: "text",
            runId: "plan-run",
            content: "最终决策：这是尚未完成的计划",
            metadata: { threadId, runId: "plan-run", status: "completed" },
          });
          cp.store.saveBot({
            id: "agent",
            name: "synced",
            enabled: true,
            tags: ["host-thread:agent-thread", "source:tasks-bot"],
          });

          say("我偏好用中文回复");
          say("记住：部署必须审批");
          say("记住：@Atlas 备份文件按月归档");
          say("记住：@Unknown 未授权项目");
          say("全局记住：跨 Bot 的通知格式统一使用纯文本");
          say("我偏好用中文回复");
          say("记住：不可恢复的旧要求", { source: "schedule" });
          say("记住：password=never-save-this");
          const disabled = cp.store.saveBot({
            id: "private",
            name: "Private",
            enabled: true,
            memoryPolicy: {
              autoRecordRoutineFacts: false,
              confirmOnConflictUpdate: true,
              confirmOnForget: true,
              confirmOnCrossProjectPromote: true,
            },
          });
          const privateChat = cp.store.inbox.createConversation({
            botId: disabled.id,
            title: "Private",
          });
          const old = cp.store.inbox.listConversationMessages(conv.id);
          const fromProject = {
            ...host,
            threadId: "project-thread",
            workspaceRoot: root,
            projectId: "host-project",
            messageId: "project-user",
            text: "记住：备份文件保留七天",
          };
          const status = yield* cp.memoryHistory.run(() =>
            page([
              {
                ...host,
                threadId: "botvis:conv:" + privateChat.id,
                messageId: "private",
                text: "我偏好英文回复",
              },
              host,
              {
                ...host,
                threadId: "agent-thread",
                messageId: "remember",
                text: "remember: This belongs only to the agent",
              },
              {
                ...host,
                threadId: "bot-chat:hidden",
                projectId: "legacy",
                messageId: "private-agent",
                text: "记住：这是独立助手的内容",
              },
              fromProject,
              {
                ...fromProject,
                role: "assistant",
                messageId: "reply",
                text: "最终决策：采用分批更新索引的方案",
              },
              {
                ...fromProject,
                role: "assistant",
                messageId: "code",
                text: "~~~\n最终决策：代码示例不要提取\n~~~",
              },
            ]),
          );
          expect(status).toMatchObject({
            status: "completed",
            saved: 1,
            proposed: 6,
            canRollback: true,
          });
          const saved = cp.store.governance.listBotMemories({ botId: bot.id, scope: "bot" });
          expect(saved.map((m) => m.content)).toEqual(["用中文回复"]);
          const pending = cp.store.governance.listMemoryProposals({ status: "pending" });
          expect(
            pending
              .filter((p) => p.proposedContent === "发布使用灰度切换")
              .map((p) => p.targetScope),
          ).toEqual(["bot"]);
          expect(pending.some((p) => p.category === "constraint")).toBe(true);
          expect(pending.find((p) => p.proposedContent.includes("跨 Bot"))?.targetScope).toBe(
            "global",
          );
          expect(pending.find((p) => p.proposedContent.includes("按月归档"))?.targetProjectId).toBe(
            project.id,
          );
          expect(pending.some((p) => p.proposedContent.includes("未授权项目"))).toBe(false);
          expect(saved[0]?.linkedEntityIds).toEqual([
            cp.store.ontology.getEntityByRef("bot", bot.id)?.id,
          ]);
          const projectNote = pending.find((p) => p.proposedContent.includes("保留七天"))!;
          expect(projectNote).toMatchObject({
            targetScope: "project",
            targetProjectId: project.id,
          });
          const accepted = cp.store.governance.resolveMemoryProposal(projectNote.id, {
            decision: "accept",
          }).memory!;
          expect(accepted).toMatchObject({
            scope: "project",
            projectId: project.id,
            linkedEntityIds: [env.id],
          });
          expect(cp.store.inbox.listConversationMessages(conv.id)).toEqual(old);
          const again = yield* cp.memoryHistory.run(() => Effect.die("completed backfill re-ran"));
          expect(again).toEqual(status);
          cp.store.governance.updateBotMemory(saved[0]!.id, { content: "用户编辑后的中文偏好" });
          expect(cp.memoryHistory.control("rollback").status).toBe("rolled_back");
          expect(cp.store.governance.getBotMemory(accepted.id)).toBeTruthy();
          expect(cp.store.governance.getBotMemory(saved[0]!.id)?.content).toContain("用户编辑后");
          expect(cp.store.governance.listMemoryProposals({ status: "pending" })).toHaveLength(0);
          expect((yield* cp.memoryHistory.run(() => Effect.die("rollback re-ran"))).status).toBe(
            "rolled_back",
          );
        } finally {
          dispose();
        }
      }),
  );
  it.effect(
    "checkpoints pages across a failed scan and restart, honors the cutoff and skips deleted sources",
    () =>
      Effect.gen(function* () {
        const { cp, bot, conv, say, dataDir, dispose } = fixture();
        try {
          const gone = say("记住：曾经存在的签名流程");
          const memory = cp.store.governance.saveBotMemory({
            botId: bot.id,
            scope: "bot",
            sourceRef: "conversation:" + conv.id + ":" + gone.id,
            content: "曾经存在的签名流程",
            contentRef: "inline:gone",
          });
          cp.store.governance.deleteBotMemory(memory.id);
          say("我偏好用中文回复");
          for (let i = 0; i < 515; i++) say("普通交流 " + i);
          let cutoff = "";
          const failed = yield* cp.memoryHistory.run((input) => {
            if (input.cursor) return Effect.fail("unavailable");
            cutoff = input.cutoff;
            return page();
          });
          expect(failed.status).toBe("failed");
          expect(failed.scanned).toBeGreaterThan(0);
          const reopened = new BotvisControlPlane({ dataDir });
          try {
            expect(reopened.memoryHistory.control("resume").status).toBe("pending");
            let first = true;
            const result = yield* reopened.memoryHistory.run((input) => {
              if (first) {
                expect(input.cursor).toBeTruthy();
                first = false;
              }
              expect(input.cutoff).toBe(cutoff);
              return page();
            });
            expect(result).toMatchObject({
              status: "completed",
              saved: 1,
              proposed: 0,
              scanned: 517,
            });
            expect(reopened.memoryHistory.control("rollback").canRollback).toBe(false);
            expect(
              reopened.store.governance.listBotMemories({ botId: bot.id, scope: "bot" }),
            ).toHaveLength(0);
            expect(reopened.store.inbox.listConversationMessages(conv.id, 600)).toHaveLength(517);
          } finally {
            reopened.close();
          }
        } finally {
          dispose();
        }
      }),
  );
  it.effect(
    "keeps both sides of a page boundary including a filtered host page and preserves locked rules",
    () =>
      Effect.gen(function* () {
        const { cp, say, conv, bot, dispose, dataDir } = fixture();
        try {
          cp.store.governance.saveBotMemory({
            botId: bot.id,
            scope: "bot",
            category: "constraint",
            userLocked: true,
            content: "保留原有回复语言",
            contentRef: "inline:locked",
            sourceRef: "manual",
          });
          const local = say("我偏好用中文回复");
          const cursor = { createdAt: local.createdAt, messageId: "zzzzzz" };
          const message = {
            threadId: "botvis:conv:" + conv.id,
            messageId: "a",
            createdAt: local.createdAt,
            projectId: "botvis-chat-project",
            workspaceRoot: dataDir,
            role: "user" as const,
            text: "记住：仓库路径由管理员维护",
          };
          yield* cp.memoryHistory.watch((input) =>
            input.cursor ? page([message]) : Effect.succeed({ messages: [], nextCursor: cursor }),
          );
          expect(cp.memoryHistory.status()).toMatchObject({
            status: "completed",
            scanned: 2,
            saved: 0,
            proposed: 2,
          });
          const pending = cp.store.governance.listMemoryProposals({ status: "pending" });
          expect(pending.map((p) => p.proposedContent).sort()).toEqual(
            ["用中文回复", "仓库路径由管理员维护"].sort(),
          );
          cp.store.governance.resolveMemoryProposal(pending[0]!.id, { decision: "reject" });
          cp.memoryHistory.control("rollback");
          expect(cp.store.governance.getMemoryProposal(pending[0]!.id)?.status).toBe("rejected");
          expect(
            cp.store.governance.listBotMemories({ botId: bot.id, scope: "bot" })[0]?.userLocked,
          ).toBe(true);
        } finally {
          dispose();
        }
      }),
  );
});
