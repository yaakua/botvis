// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { it as effectIt } from "@effect/vitest";
import type { DomainEvent } from "@botvis/contracts";
import { MessageId, ProjectId, RunId, ThreadId } from "@t3tools/contracts";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { describe, expect, it, vi } from "vite-plus/test";
import { forgetBotvisMemory, saveBotvisMemory } from "./memoryTools.ts";
import { memorySources } from "./turnWorkingMemory.ts";
import { directoryLines, recallMemory, resetRecall, providerReceipt } from "./semanticMemory.ts";
import { ThreadManagementService } from "../../../apps/server/src/extensionApi.ts";
import {
  turnContextFor,
  type TurnContextInput,
} from "../../../apps/server/src/orchestration-v2/TurnContext.ts";
import {
  BotvisTurnContextLive,
  isBotvisTurnContextRegistered,
  lookupThreadMemories,
  resolveBotvisTurnContext,
  searchThreadMemories,
  type TurnContextProjectStoreLike,
  type TurnContextThreadsLike,
} from "./turnContext.ts";
import { BotvisControlPlane, makeBotvisControlPlaneLayer } from "./runtime.ts";
import { renderWorkingMemory } from "./turnWorkingMemory.ts";

function setupHarness() {
  const tmpDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "botvis-turn-ctx-"));
  const cp = new BotvisControlPlane({ dataDir: tmpDir });
  const alphaPath = NodePath.join(tmpDir, "alpha-web");
  const betaPath = NodePath.join(tmpDir, "beta-api");
  NodeFS.mkdirSync(alphaPath, { recursive: true });
  NodeFS.mkdirSync(betaPath, { recursive: true });
  cp.syncWorkspaceProjects([
    { name: "alpha-web", path: alphaPath },
    { name: "beta-api", path: betaPath },
  ]);
  const projects = cp.store.listProjects();
  const alpha = projects.find((p) => p.name === "alpha-web")!;
  const beta = projects.find((p) => p.name === "beta-api")!;
  return { tmpDir, cp, alpha, beta };
}

function makeTurnInput(
  overrides: {
    readonly [K in keyof TurnContextInput]?: TurnContextInput[K] | undefined;
  } = {},
): TurnContextInput {
  return {
    threadId: overrides.threadId ?? ThreadId.make("thread-1"),
    projectId: overrides.projectId ?? ProjectId.make("proj-1"),
    messageId: overrides.messageId ?? MessageId.make("msg-1"),
    text: overrides.text ?? "Check status",
    createdBy: overrides.createdBy ?? "user",
    ...(overrides.interactionMode !== undefined
      ? { interactionMode: overrides.interactionMode }
      : {}),
    ...(overrides.deliveredMarker !== undefined
      ? { deliveredMarker: overrides.deliveredMarker }
      : {}),
  };
}

describe("BotvisTurnContextLive & resolveBotvisTurnContext", () => {
  effectIt.effect(
    "registers and unregisters BotvisTurnContextLive cleanly through TurnContext",
    () =>
      Effect.gen(function* () {
        const tmpDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "botvis-turn-live-"));
        try {
          expect(isBotvisTurnContextRegistered()).toBe(false);
          const cpLayer = makeBotvisControlPlaneLayer({ dataDir: tmpDir });
          const fullLayer = Layer.mergeAll(
            cpLayer,
            BotvisTurnContextLive.pipe(Layer.provide(cpLayer)),
          );

          yield* Effect.scoped(
            Effect.gen(function* () {
              yield* Layer.build(fullLayer);
              expect(isBotvisTurnContextRegistered()).toBe(true);
              const emptyRes = yield* turnContextFor(
                makeTurnInput({ threadId: ThreadId.make("botvis:task:t1") }),
              );
              expect(emptyRes).toEqual({ text: "" });
            }),
          );

          expect(isBotvisTurnContextRegistered()).toBe(false);
        } finally {
          NodeFS.rmSync(tmpDir, { recursive: true, force: true });
        }
      }),
  );

  effectIt.effect(
    "assembles Bot thread context, detects global memory intent, persists enrichments, and emits deltas",
    () =>
      Effect.gen(function* () {
        const { tmpDir, cp, alpha, beta } = setupHarness();
        const events: DomainEvent[] = [];
        const unsubscribe = cp.subscribe((evt) => events.push(evt));

        try {
          const bot = cp.store.saveBot({
            id: "bot-ops",
            name: "Ops Bot",
            enabled: true,
            instructions: "Coordinate deployments and verify CI.",
            projectScope: { mode: "all" },
            tags: ["host-thread:bot-chat:ops-host"],
          });

          cp.store.governance.saveBotMemory({
            botId: null,
            scope: "global",
            category: "constraint",
            summary: "Never force push main",
            sourceRef: "seed:1",
            contentRef: "inline:1",
            content: "Never force push to main.",
            userLocked: true,
          });
          cp.store.governance.saveBotMemory({
            botId: bot.id,
            scope: "bot",
            category: "preference",
            summary: "Prefer Canary",
            sourceRef: "seed:2",
            contentRef: "inline:2",
            content: "Prefer Canary rollouts before production.",
          });

          const conv = cp.store.inbox.createConversation({
            id: "conv-ops-1",
            botId: bot.id,
            title: "Ops Session",
          });

          // First turn: @beta-api mention + explicit global memory intent
          const first = yield* resolveBotvisTurnContext(
            cp,
            makeTurnInput({
              threadId: ThreadId.make(`botvis:conv:${conv.id}`),
              projectId: ProjectId.make("botvis-chat-project"),
              messageId: MessageId.make("user-msg-1"),
              text: "全局记住: Always run smoke tests after deployment @beta-api",
            }),
          );

          expect(first.text).toContain("[Botvis Layered Memory]");
          expect(first.text).toContain("[Botvis Local Data Hub]");
          expect(first.text).toContain("Save-data routing & disambiguation");
          expect(first.text).toContain("DO NOT silently save to a default target");
          expect(first.text).toContain("botvis_save_memory");
          expect(first.text).toContain("[Botvis Memory Note]");
          expect(first.text).toContain("[Role: Ops Bot]");
          expect(first.text).toContain("Coordinate deployments and verify CI.");
          expect(first.text).toContain("Never force push to main.");
          expect(first.text).toContain("Prefer Canary");
          expect(first.text).not.toContain("Prefer Canary rollouts before production.");
          expect(first.text).toContain(`beta-api (${beta.id}`);
          expect(first.marker).toBeTruthy();
          expect(first.update).toBeUndefined();

          const globalMemories = cp.store.governance.listBotMemories({
            scope: "global",
            status: "active",
          });
          const capturedGlobal = globalMemories.find((m) =>
            m.content?.includes("Always run smoke tests after deployment"),
          );
          expect(capturedGlobal).toBeDefined();
          expect(capturedGlobal?.recallMode).toBe("on_demand");
          expect(
            cp.store.governance.listMemoryProposals({ botId: bot.id, status: "pending" }),
          ).toHaveLength(0);

          const enrichments = cp.store.inbox.listThreadTurnContexts(`botvis:conv:${conv.id}`);
          expect(enrichments).toHaveLength(1);
          expect(enrichments[0]?.messageId).toBe("user-msg-1");
          expect(enrichments[0]?.botId).toBe(bot.id);
          expect(enrichments[0]?.citations?.length).toBeGreaterThanOrEqual(1);
          expect(enrichments[0]?.projectHints?.map((h) => h.id)).toEqual([beta.id]);
          expect(enrichments[0]?.autoRecordedMemoryIds).toEqual([capturedGlobal!.id]);

          expect(events.some((e) => e.type === "thread.context_updated")).toBe(true);
          expect(events.some((e) => e.type === "memory.saved")).toBe(true);

          // Unchanged follow-up turn returns update: ""
          const second = yield* resolveBotvisTurnContext(
            cp,
            makeTurnInput({
              threadId: ThreadId.make(`botvis:conv:${conv.id}`),
              projectId: ProjectId.make("botvis-chat-project"),
              messageId: MessageId.make("user-msg-2"),
              text: "全局记住: Always run smoke tests after deployment @beta-api",
              deliveredMarker: first.marker,
            }),
          );
          expect(second.update).toBe("");

          const swarm = yield* resolveBotvisTurnContext(
            cp,
            makeTurnInput({
              threadId: ThreadId.make(`botvis:conv:${conv.id}`),
              projectId: ProjectId.make("botvis-chat-project"),
              messageId: MessageId.make("user-swarm"),
              text: "/fleet Compare both projects",
              deliveredMarker: first.marker,
            }),
          );
          expect(swarm.update).toContain("botvis_swarm");
          for (const command of ["/swarm", "/team", "/fleetwide"]) {
            const other = yield* resolveBotvisTurnContext(
              cp,
              makeTurnInput({
                threadId: ThreadId.make(`botvis:conv:${conv.id}`),
                projectId: ProjectId.make("botvis-chat-project"),
                messageId: MessageId.make("other-" + command.slice(1)),
                text: command + " Compare both projects",
                deliveredMarker: first.marker,
              }),
            );
            expect(other.update ?? "").not.toContain("Fleet requested");
          }

          // /publish-bot and Chinese alias /上架 trigger built-in Bot Store publish workflow targeting this Bot
          for (const cmd of ["/publish-bot", "/上架"]) {
            const publishRes = yield* resolveBotvisTurnContext(
              cp,
              makeTurnInput({
                threadId: ThreadId.make(`botvis:conv:${conv.id}`),
                projectId: ProjectId.make("botvis-chat-project"),
                messageId: MessageId.make("user-publish-" + cmd.length),
                text: cmd,
                deliveredMarker: first.marker,
              }),
            );
            expect(publishRes.update).toContain(
              "[Botvis Bot Store Publish Command (/publish-bot)]",
            );
            expect(publishRes.update).toContain(`botId: ${bot.id}`);
            expect(publishRes.update).toContain("botvis_store_publish_guide");
            expect(publishRes.update).toContain("botvis_store_submit");
          }

          // /update-bot, /更新, and /发新版 resolve linked cloudSlug when this Bot was previously published
          cp.store.setMeta(
            "botvis.bot_store.links.v1",
            JSON.stringify([
              {
                botId: bot.id,
                role: "published",
                listingId: "listing_ops_1",
                slug: "ops-cloud-bot",
                version: "1.2.0",
                syncedAt: "2026-12-24T00:00:00.000Z",
              },
            ]),
          );
          for (const cmd of ["/update-bot", "/更新", "/发新版 补充安全规则"]) {
            const updateRes = yield* resolveBotvisTurnContext(
              cp,
              makeTurnInput({
                threadId: ThreadId.make(`botvis:conv:${conv.id}`),
                projectId: ProjectId.make("botvis-chat-project"),
                messageId: MessageId.make("user-update-" + cmd.length),
                text: cmd,
                deliveredMarker: first.marker,
              }),
            );
            expect(updateRes.update).toContain(
              "[Botvis Bot Store Auto-Update Command (/update-bot)]",
            );
            expect(updateRes.update).toContain('cloudSlug: "ops-cloud-bot"');
            expect(updateRes.update).toContain("botvis_store_inspect_bot");
          }

          const dev = cp.store.saveBot({
            id: "dev-ops",
            name: "New Ops",
            enabled: true,
            appInstallChannel: "dev_local",
            devSourceSlug: "ops-cloud-bot",
          });
          const devConv = cp.store.inbox.createConversation({ botId: dev.id, title: "DEV" });
          const devUpdate = yield* resolveBotvisTurnContext(
            cp,
            makeTurnInput({
              threadId: ThreadId.make(`botvis:conv:${devConv.id}`),
              projectId: ProjectId.make("botvis-chat-project"),
              messageId: MessageId.make("dev-publish"),
              text: "/publish-bot",
            }),
          );
          expect(devUpdate.text).toContain('cloudSlug: "ops-cloud-bot"');
          expect(devUpdate.text).toContain('mode: "update"');

          // Unrelated slash commands do not trigger Bot Store publish/update workflows
          for (const cmd of ["/publish-draft", "/update-deps"]) {
            const unrelated = yield* resolveBotvisTurnContext(
              cp,
              makeTurnInput({
                threadId: ThreadId.make(`botvis:conv:${conv.id}`),
                projectId: ProjectId.make("botvis-chat-project"),
                messageId: MessageId.make("user-unrelated-" + cmd.slice(1)),
                text: cmd,
                deliveredMarker: first.marker,
              }),
            );
            expect(unrelated.update ?? "").not.toContain("Botvis Bot Store");
          }

          // Changing @Project hint emits dynamic delta without repeating [Role: ...]
          const third = yield* resolveBotvisTurnContext(
            cp,
            makeTurnInput({
              threadId: ThreadId.make(`botvis:conv:${conv.id}`),
              projectId: ProjectId.make("botvis-chat-project"),
              messageId: MessageId.make("user-msg-3"),
              text: `Also inspect @${alpha.name}`,
              deliveredMarker: first.marker,
            }),
          );
          expect(third.update).toBeDefined();
          expect(third.update).not.toContain("[Role: Ops Bot]");
          expect(third.update).toContain(alpha.name);

          // Host-thread tag on bot also resolves cleanly as a Bot thread
          const hostRes = yield* resolveBotvisTurnContext(
            cp,
            makeTurnInput({
              threadId: ThreadId.make("bot-chat:ops-host"),
              projectId: ProjectId.make("botvis-chat-project"),
              messageId: MessageId.make("user-msg-host"),
              text: "Status check",
            }),
          );
          expect(hostRes.text).toContain("[Role: Ops Bot]");
        } finally {
          unsubscribe();
          cp.close();
          NodeFS.rmSync(tmpDir, { recursive: true, force: true });
        }
      }),
  );

  effectIt.effect(
    "rebuilds a scoped working block from the user's runs, including after compaction",
    () =>
      Effect.gen(function* () {
        const { tmpDir, cp, alpha } = setupHarness();
        try {
          const bot = cp.store.saveBot({
            id: "web",
            name: "Web",
            enabled: true,
            projectScope: { mode: "all" },
          });
          const conv = cp.store.inbox.createConversation({ botId: bot.id, title: "Site" });
          const projectId = ProjectId.make(alpha.id);
          const siteRule = cp.store.governance.saveBotMemory({
            scope: "global",
            botId: null,
            recallMode: "on_demand",
            topics: ["网站"],
            category: "preference",
            sourceRef: "synthetic",
            contentRef: "inline:website",
            summary: "Site guidelines",
            content: "Synthetic site guidelines",
          });
          for (const threadId of [
            ThreadId.make("web-project"),
            ThreadId.make(`botvis:conv:${conv.id}`),
          ]) {
            const inputs: TurnContextInput[] = [];
            const linked = new Set<MessageId>();
            const fresh = new Set<MessageId>();
            const threads: TurnContextThreadsLike = {
              getThreadShell: () => Effect.succeed({ projectId, worktreePath: null }),
              getThreadRecords: (_, __, { latestRunLimit }) =>
                Effect.succeed({
                  runs: inputs
                    .map((input, i) => ({
                      ordinal: i + 1,
                      freshContext: fresh.has(input.messageId),
                      userMessageId: input.messageId,
                      status: "completed" as const,
                    }))
                    .slice(-latestRunLimit),
                }),
              getMessagesById: (_, ids) =>
                Effect.succeed(
                  new Map(
                    inputs
                      .filter((input) => ids.includes(input.messageId))
                      .map((input) => [
                        input.messageId,
                        {
                          ...input,
                          role: "user" as const,
                          ...(linked.has(input.messageId)
                            ? { senderThreadId: ThreadId.make("sender") }
                            : {}),
                        },
                      ]),
                  ),
                ),
            };
            const turn = (
              text: string,
              deliveredMarker?: string,
              createdBy: TurnContextInput["createdBy"] = "user",
            ) => {
              const input = makeTurnInput({
                threadId,
                projectId,
                text,
                deliveredMarker,
                createdBy,
                messageId: MessageId.make(`m-${inputs.length}`),
              });
              inputs.push(input);
              return resolveBotvisTurnContext(cp, input, Option.none(), Option.some(threads));
            };
            const first = yield* turn("做个图片压缩网站，本次默认浅色，token=mock-secret");
            expect(first.text).toContain("[Working memory");
            expect(first.text).toContain("图片压缩");
            expect(first.text).toContain("choice=浅色");
            expect(first.text).toContain(siteRule.id);
            expect(first.text).toContain(siteRule.content);
            expect(first.text).not.toContain("mock-secret");
            const edit = yield* turn("按钮改圆角", first.marker);
            expect(edit.text).toContain("choice=浅色");
            expect(edit.text).toContain(siteRule.id);
            expect(edit.update).toBe("");
            const rebuilt = yield* turn("继续建站");
            expect(rebuilt.update).toBeUndefined();
            expect(rebuilt.text).toContain("图片压缩");
            expect(rebuilt.text).toContain(siteRule.id);
            expect(rebuilt.text).toContain("choice=浅色");
            const deploy = yield* turn("部署一下", rebuilt.marker);
            expect(deploy.text).toContain("图片压缩");
            expect(deploy.text).not.toContain(siteRule.id);
            const resume = yield* turn("继续", deploy.marker);
            expect(resume.text).toContain("图片压缩");
            expect(resume.text.slice(resume.text.indexOf("[Working memory"))).not.toMatch(
              /deploy|部署|mock-secret/iu,
            );
            const other = yield* turn("new_task:写一首诗", resume.marker);
            const retry = yield* resolveBotvisTurnContext(
              cp,
              inputs[1]!,
              Option.none(),
              Option.some(threads),
            );
            expect(retry.marker).toBe(first.marker);
            expect(other.update).toContain("Clear the previous memories");
            expect(other.text).not.toContain("[Working memory");
            expect((yield* turn("继续", other.marker)).text).not.toContain("[Working memory");
            for (const text of [
              "不要建网站，只解释图片压缩原理",
              "解释一下网站为什么要做多语言",
              "网站是什么",
              "无需建站",
              "我不打算做网站",
            ]) {
              expect((yield* turn(text)).text).not.toContain("[Working memory");
            }
            const rejected = yield* turn("按钮改圆角");
            expect(rejected.text).not.toContain(siteRule.content);
            for (const request of ["搭建一个落地页", "做网站，不要部署", "Create a landing page"]) {
              const created = yield* turn(request);
              expect(created.text).not.toContain("next: verify target environment");
              const followUp = yield* turn("按钮改圆角");
              expect(followUp.text, request).toContain(siteRule.content);
              expect(followUp.text).not.toContain("next: verify target environment");
            }
            yield* turn("做网站", undefined, "agent");
            expect((yield* turn("按钮改圆角")).text).not.toContain("[Working memory");
            yield* turn("帮我搭一个在线图片瘦身站点");
            const changed = yield* turn("主题改成深色");
            expect(changed.text).toContain("choice=深色");
            expect(changed.text).not.toContain("choice=浅色");
            const next = yield* turn("新任务：做网站", changed.marker);
            expect(next.text).not.toContain("choice=深色");
            expect(next.text).not.toContain("图片压缩");
            linked.add(MessageId.make(`m-${inputs.length}`));
            expect((yield* turn("按钮改圆角")).text).not.toContain("[Working memory");
            expect((yield* turn("继续")).text).not.toContain("[Working memory");
            yield* turn("做网站");
            fresh.add(MessageId.make(`m-${inputs.length}`));
            expect((yield* turn("继续")).text).not.toContain("[Working memory");
            expect((yield* turn("按钮改圆角")).text).not.toContain("[Working memory");
            if (threadId.startsWith("botvis:conv:")) {
              const selected = yield* turn("@alpha-web 做网站，本次默认浅色");
              const scopedEdit = yield* turn("按钮改圆角", selected.marker);
              expect(scopedEdit.text).toContain("choice=浅色");
              expect(
                cp.store.inbox.getThreadTurnProjectId(threadId, inputs.at(-1)!.messageId),
              ).toBe(alpha.id);
              const switched = yield* turn("@beta-api 按钮改圆角");
              expect(switched.text).not.toContain("[Working memory");
              const ambiguous = yield* turn("@alpha-web @beta-api 做网站");
              expect(ambiguous.text).not.toContain("[Working memory");
            }
          }
          expect(cp.store.governance.listBotMemories({ includeAll: true })).toHaveLength(1);
          const off = yield* resolveBotvisTurnContext(
            cp,
            makeTurnInput({ projectId, text: "做网站" }),
          ).pipe(
            Effect.provide(
              ConfigProvider.layer(ConfigProvider.fromUnknown({ BOTVIS_MEMORY_TURN_HINTS: "0" })),
            ),
          );
          expect(off.text).not.toContain("[Working memory");
          expect(off.text).not.toContain(siteRule.content);
        } finally {
          cp.close();
          NodeFS.rmSync(tmpDir, { recursive: true, force: true });
        }
      }),
  );

  effectIt("counts separators and preserves the original render when L1 cannot fit", () => {
    for (const limit of [3000, 6000] as const) {
      const rendered = { stableText: "x".repeat(limit - 10), dynamicText: "rule" };
      expect(renderWorkingMemory(rendered, "ab", limit)).toBe("ab\n\nrule");
      expect(renderWorkingMemory(rendered, "abc", limit)).toBe("rule");
      expect(
        renderWorkingMemory({ stableText: "", dynamicText: "" }, "x".repeat(limit / 10 + 1), limit),
      ).toBe("");
    }
  });

  effectIt.effect("cites the full rendered clause while keeping ordinary references brief", () =>
    Effect.gen(function* () {
      const { tmpDir, cp, alpha } = setupHarness();
      try {
        const threadId = ThreadId.make("clause-thread");
        const projectId = ProjectId.make(alpha.id);
        const memory = cp.store.governance.saveBotMemory({
          scope: "project",
          projectId,
          botId: null,
          sourceRef: "synthetic",
          contentRef: "inline:test",
          recallMode: "on_demand",
          content: "Bilingual pages with a dark default.",
          summary: "Website preference",
        });
        const long = cp.store.governance.saveBotMemory({
          scope: "project",
          projectId,
          botId: null,
          sourceRef: "synthetic",
          contentRef: "inline:long",
          recallMode: "on_demand",
          content: "Long clause ".repeat(100),
          summary: "建站规范",
        });
        const first = yield* resolveBotvisTurnContext(
          cp,
          makeTurnInput({ threadId, projectId, text: "做网站" }),
        );
        expect(first.text).toContain(memory.content);
        expect(first.text).not.toContain(long.content);
        const citations = cp.store.inbox.listThreadTurnContexts(threadId)[0]?.citations;
        expect(citations?.find((row) => row.id === memory.id)).toMatchObject({
          id: memory.id,
          content: memory.content,
          summary: memory.summary,
          recallReason: "clause:intent",
        });
        expect(citations?.find((row) => row.id === long.id)).toMatchObject({
          content: long.summary,
          recallReason: "summary:intent",
        });
      } finally {
        cp.close();
        NodeFS.rmSync(tmpDir, { recursive: true, force: true });
      }
    }),
  );

  effectIt.effect(
    "uses the task's scope and respects scheduled memory opt-out without learning from prompts",
    () =>
      Effect.gen(function* () {
        const { tmpDir, cp, alpha } = setupHarness();
        try {
          const bot = cp.store.saveBot({ id: "sched-bot", name: "Recurring", enabled: true });
          const schedule = cp.store.schedules.createSchedule({
            botId: bot.id,
            name: "Checks",
            cron: "10 9 * * *",
            timezone: "UTC",
            enabled: false,
            promptTemplate: "记住：所有 checks 任务都要重试",
            inheritBotMemory: false,
          });
          const task = cp.store.inbox.createTask({
            title: "做个图片压缩网站",
            scope: "project",
            primaryProjectId: alpha.id,
            assignedBotId: bot.id,
            scheduleId: schedule.id,
            source: "schedule",
          });
          const conv = cp.store.inbox.createConversation({
            id: `conv_sched_${task.id}`,
            botId: bot.id,
            title: "Run checks",
          });
          cp.store.governance.saveBotMemory({
            scope: "task",
            taskId: task.id,
            botId: bot.id,
            category: "constraint",
            content: "Run task checks",
            sourceRef: "manual",
            contentRef: "inline:task",
          });
          cp.store.governance.saveBotMemory({
            scope: "project",
            projectId: alpha.id,
            botId: bot.id,
            category: "constraint",
            content: "Read project checks",
            sourceRef: "manual",
            contentRef: "inline:proj",
          });
          const delegated = cp.store.inbox.createTask({
            title: "Check one project",
            scope: "project",
            primaryProjectId: alpha.id,
            assignedBotId: bot.id,
            sourceConversationId: conv.id,
            source: "chat",
          });
          const child = cp.store.inbox.createTask({
            title: "Verify",
            scope: "project",
            primaryProjectId: alpha.id,
            assignedBotId: bot.id,
            parentTaskId: delegated.id,
            source: "chat",
          });
          for (const id of [
            `botvis:conv:${conv.id}`,
            `botvis:task:${task.id}`,
            `botvis:task:${child.id}`,
          ]) {
            const input = makeTurnInput({
              threadId: ThreadId.make(id),
              text: schedule.promptTemplate,
            });
            cp.store.schedules.updateSchedule(schedule.id, { inheritBotMemory: false });
            const off = yield* resolveBotvisTurnContext(cp, input);
            expect(
              (yield* resolveBotvisTurnContext(cp, { ...input, text: "做网站" })).text,
            ).not.toContain("[Working memory");
            expect(off.text).not.toContain("Run task checks");
            expect(off.text).not.toContain("Read project checks");
            expect(yield* searchThreadMemories(cp, id, "checks")).toHaveLength(0);
            expect((yield* lookupThreadMemories(cp, id, { kind: "list" })).items).toEqual([]);
            cp.store.schedules.updateSchedule(schedule.id, { inheritBotMemory: true });
            const on = yield* resolveBotvisTurnContext(cp, input);
            expect(on.text.includes("Run task checks")).toBe(!id.endsWith(child.id));
            expect(on.text).toContain("Read project checks");
          }
          const taskTurn = makeTurnInput({
            threadId: ThreadId.make(`botvis:task:${task.id}`),
            text: "继续",
          });
          const active = yield* resolveBotvisTurnContext(cp, taskTurn);
          expect(active.text).toContain("图片压缩");
          cp.store.inbox.transitionTask(task.id, "cancel");
          const ended = yield* resolveBotvisTurnContext(cp, {
            ...taskTurn,
            deliveredMarker: active.marker!,
          });
          expect(ended.text).not.toContain("[Working memory");
          const other = cp.store.inbox.createConversation({
            botId: bot.id,
            title: "Existing thread",
          });
          const reply = cp.store.inbox.addConversationMessage({
            conversationId: other.id,
            senderType: "bot",
            senderId: bot.id,
            taskId: child.id,
            kind: "text",
            content: "",
          });
          const privateTask = cp.store.inbox.createTask({
            title: "做网站",
            assignedBotId: bot.id,
            primaryProjectId: alpha.id,
            metadata: { includeMemories: false },
            source: "chat",
          });
          const privateReply = cp.store.inbox.addConversationMessage({
            conversationId: other.id,
            senderType: "bot",
            senderId: bot.id,
            taskId: privateTask.id,
            kind: "text",
            content: "",
          });
          const isolated = yield* resolveBotvisTurnContext(
            cp,
            makeTurnInput({
              threadId: ThreadId.make(`botvis:conv:${other.id}`),
              messageId: MessageId.make(`botvis:msg:${privateReply.id}`),
              text: "做网站 checks",
              deliveredMarker: active.marker,
            }),
          );
          expect(isolated.text).not.toContain("Read project checks");
          expect(isolated.text).not.toContain("[Working memory");
          const activeRunId = RunId.make("run:delegate");
          const mock = Layer.mock(ThreadManagementService)({
            getThreadShell: () => Effect.succeed({ activeRunId } as never),
            getThreadRecords: () =>
              Effect.succeed({
                runs: [{ id: activeRunId, userMessageId: `botvis:msg:${reply.id}` }],
              } as never),
          });
          const search = searchThreadMemories(cp, `botvis:conv:${other.id}`, "checks").pipe(
            Effect.provide(mock),
          );
          expect(yield* search).toMatchObject([{ content: "Read project checks" }]);
          cp.store.schedules.updateSchedule(schedule.id, { inheritBotMemory: false });
          expect(yield* search).toEqual([]);
          expect(cp.store.governance.listBotMemories({ includeAll: true })).toHaveLength(2);
        } finally {
          cp.close();
          NodeFS.rmSync(tmpDir, { recursive: true, force: true });
        }
      }),
  );

  effectIt.effect(
    "records only explicit user requests and recalls scoped knowledge when relevant",
    () =>
      Effect.gen(function* () {
        const { tmpDir, cp, alpha } = setupHarness();
        try {
          const bot = cp.store.saveBot({ id: "ops", name: "Ops", enabled: true });
          const open = () =>
            cp.store.inbox.createConversation({ botId: bot.id, title: "Ops", scope: "bot" });
          const first = open();
          const next = open();
          const ask = (id: string, text: string, conversationId = first.id) =>
            makeTurnInput({
              threadId: ThreadId.make(`botvis:conv:${conversationId}`),
              messageId: MessageId.make(id),
              text,
            });
          const explicit = ask("pref", "我偏好用中文写周报");
          yield* resolveBotvisTurnContext(cp, explicit);
          yield* resolveBotvisTurnContext(cp, explicit);
          yield* resolveBotvisTurnContext(cp, {
            ...ask("agent", "记住：来自其他代理"),
            createdBy: "agent",
          });
          yield* resolveBotvisTurnContext(
            cp,
            ask("question", "你还记得我说过全局记住是什么意思吗？"),
          );
          yield* resolveBotvisTurnContext(cp, ask("negation", "不要全局记住这些内容"));
          yield* resolveBotvisTurnContext(cp, ask("no", "记住了吗？"));
          yield* resolveBotvisTurnContext(cp, ask("botvis:msg:generated", "请记住：系统调度"));
          yield* resolveBotvisTurnContext(cp, ask("scheduled-task-message:id", "记住：定时任务"));
          yield* resolveBotvisTurnContext(cp, ask("ambiguous", "记住：@Unknown 需要单独部署"));
          expect(cp.store.governance.listMemoryProposals()).toHaveLength(0);
          expect(cp.store.governance.listBotMemories({ botId: bot.id })).toMatchObject([
            { category: "preference", content: "用中文写周报" },
          ]);
          yield* resolveBotvisTurnContext(cp, ask("fact", "记住：部署使用蓝绿切换"));
          const plain = yield* resolveBotvisTurnContext(cp, ask("plain", "你好", next.id));
          expect(plain.text).not.toContain("用中文写周报");
          expect(plain.text).not.toContain("部署使用蓝绿切换");
          expect(plain.text).not.toContain("[Relevant memories ·");
          const legacy = yield* resolveBotvisTurnContext(cp, {
            ...ask("legacy", "你好", next.id),
            deliveredMarker: "oldStable:oldDynamic",
          });
          expect(legacy.update).toContain(plain.text);
          expect(legacy.marker).toBe(plain.marker);
          const match = yield* resolveBotvisTurnContext(cp, {
            ...ask("query", "帮我发布版本", next.id),
            deliveredMarker: plain.marker!,
          });
          expect(match.update).toContain("[Relevant memories ·");
          expect(match.update).toContain("蓝绿切换");
          expect(match.update).not.toContain("用中文写周报");
          const fleet = yield* resolveBotvisTurnContext(cp, {
            ...ask("fleet", "/fleet 帮我发布版本", next.id),
            deliveredMarker: match.marker!,
          });
          expect(fleet.text).toContain("蓝绿切换");
          expect(fleet.update).toContain("botvis_swarm");
          expect(fleet.update).not.toContain("蓝绿切换");
          const back = yield* resolveBotvisTurnContext(cp, {
            ...ask("back", "帮我发布版本", next.id),
            deliveredMarker: fleet.marker!,
          });
          expect(back.update).toContain("fleet");
          expect(back.update).not.toContain("蓝绿切换");
          expect(back.marker).toBe(match.marker);
          const cleared = yield* resolveBotvisTurnContext(cp, {
            ...ask("clear", "你好", next.id),
            deliveredMarker: match.marker!,
          });
          expect(cleared.update).toContain("memories");
          expect(cleared.text).not.toContain("[Relevant memories ·");
          const citations = cp.store.inbox.listThreadTurnContexts(`botvis:conv:${next.id}`);
          expect(
            citations.find((row) => row.messageId === "plain")?.citations?.map((c) => c.content) ??
              [],
          ).toEqual([]);
          expect(
            citations.find((row) => row.messageId === "query")?.citations?.map((c) => c.content),
          ).toEqual(["部署使用蓝绿切换"]);
          yield* resolveBotvisTurnContext(
            cp,
            ask("proj", `记住：@${alpha.name} 通过 Windmill 生成地图`),
          );
          expect(
            cp.store.governance.listBotMemories({ scope: "project", projectId: alpha.id }),
          ).toHaveLength(1);
          const threadId = `botvis:conv:${next.id}`;
          const hidden = cp.store.governance.saveBotMemory({
            botId: "private",
            scope: "bot",
            content: "Windmill private",
            sourceRef: "private",
            contentRef: "inline:private",
          });
          const scoped = yield* searchThreadMemories(cp, threadId, `@${alpha.name} Windmill`);
          expect(scoped.map((m) => m.content)).toEqual([`@${alpha.name} 通过 Windmill 生成地图`]);
          yield* resolveBotvisTurnContext(cp, ask("current", `@${alpha.name} Windmill`, next.id));
          const activeRunId = RunId.make("run:current");
          const currentTurn = Layer.mock(ThreadManagementService)({
            getThreadShell: () => Effect.succeed({ activeRunId } as never),
            getThreadRecords: () =>
              Effect.succeed({ runs: [{ id: activeRunId, userMessageId: "current" }] } as never),
          });
          const readById = lookupThreadMemories(cp, threadId, { kind: "read", id: scoped[0]!.id });
          expect((yield* readById.pipe(Effect.provide(currentTurn))).items).toMatchObject([
            { content: scoped[0]!.content },
          ]);
          expect((yield* readById).items).toHaveLength(0);
          expect(yield* searchThreadMemories(cp, "botvis:conv:missing", "Windmill")).toEqual([]);
          expect(
            (yield* lookupThreadMemories(cp, threadId, { kind: "read", id: hidden.id })).items,
          ).toEqual([]);
          const entity = cp.store.ontology.upsertEntity({ kind: "environment", name: "Oriole" });
          const note = cp.store.governance.saveBotMemory({
            botId: bot.id,
            scope: "bot",
            summary: "签名流程",
            content: "正文".repeat(2001) + "仅详情可见",
            sourceRef: "ops",
            contentRef: "inline:ops",
            topics: ["发布/商店", "发布/手机"],
            linkedEntityIds: [entity.id],
          });
          const list = yield* lookupThreadMemories(cp, threadId, { kind: "list" });
          expect(list.items).toContainEqual(
            expect.objectContaining({ topic: "发布", count: 1, hasChildren: true }),
          );
          const topic = yield* lookupThreadMemories(cp, threadId, { kind: "topic", topic: "发布" });
          expect(topic.items).toMatchObject([
            { id: note.id, summary: "签名流程", entities: [{ id: entity.id }] },
          ]);
          expect(JSON.stringify(topic)).not.toContain("仅详情可见");
          const related = yield* lookupThreadMemories(cp, threadId, {
            kind: "related",
            entityId: entity.id,
          });
          expect(related.items).toMatchObject([{ id: note.id }]);
          const page = yield* lookupThreadMemories(cp, threadId, { kind: "read", id: note.id });
          expect(page).toMatchObject({
            nextOffset: 4000,
            items: [{ content: "正文".repeat(2000) }],
          });
          const tail = yield* lookupThreadMemories(cp, threadId, {
            kind: "read",
            id: note.id,
            offset: 4000,
          });
          expect(tail.items).toMatchObject([{ content: "正文仅详情可见" }]);
          const batch = yield* lookupThreadMemories(cp, threadId, {
            kind: "read",
            ids: [note.id, hidden.id],
          });
          expect(batch.items).toHaveLength(1);
          expect(batch.items[0]).toMatchObject({ id: note.id, truncated: true });
          cp.store.governance.deleteBotMemory(note.id);
          expect(
            (yield* lookupThreadMemories(cp, threadId, { kind: "read", id: note.id })).items,
          ).toEqual([]);
          const global = ask("global", "全局记住：默认使用中文");
          yield* resolveBotvisTurnContext(cp, global);
          yield* resolveBotvisTurnContext(cp, global);
          const globalSaved = cp.store.governance.listBotMemories({
            scope: "global",
            status: "active",
          });
          expect(globalSaved).toHaveLength(1);
          expect(globalSaved[0]?.recallMode).toBe("on_demand");
          expect(cp.store.governance.listMemoryProposals()).toHaveLength(0);

          // Colloquial Chinese "你帮我记住..." saves into the current Bot's memory (not global)
          // and notifies the turn context so the model confirms or refines in place without duplicating.
          const colloquial = yield* resolveBotvisTurnContext(
            cp,
            ask(
              "colloquial",
              "你帮我记住，以后打开页面制作录屏的话，全部在 ego-lite 里面操作，不要新开浏览器",
            ),
          );
          const botMems = cp.store.governance.listBotMemories({
            botId: bot.id,
            scope: "bot",
            status: "active",
          });
          const egoMem = botMems.find((m) => m.content?.includes("ego-lite"));
          expect(egoMem).toBeDefined();
          expect(egoMem?.scope).toBe("bot");
          expect(egoMem?.category).toBe("preference");
          expect(colloquial.text).toContain("[Botvis Memory Note]");
          expect(colloquial.text).toContain(egoMem!.id);
          expect(colloquial.text).toContain("do not write it to global `instructions_update`");
          expect(
            cp.store.governance.listBotMemories({ scope: "global", status: "active" }),
          ).toHaveLength(1);
          expect(cp.store.governance.listMemoryProposals()).toHaveLength(0);
        } finally {
          cp.close();
          NodeFS.rmSync(tmpDir, { recursive: true, force: true });
        }
      }),
  );

  effectIt.effect(
    "assembles Project View context with botId=null, matches by normalized workspaceRoot, emits hash marker & update='' on unchanged follow-ups",
    () =>
      Effect.gen(function* () {
        const { tmpDir, cp, alpha, beta } = setupHarness();
        const events: DomainEvent[] = [];
        const unsubscribe = cp.subscribe((evt) => events.push(evt));

        try {
          // Seed global, project, ontology-related, and unrelated bot-private memories
          cp.store.governance.saveBotMemory({
            botId: null,
            scope: "global",
            category: "constraint",
            summary: "Run vp lint",
            sourceRef: "seed:g1",
            contentRef: "inline:g1",
            content: "Always run vp lint before finishing.",
          });
          cp.store.governance.saveBotMemory({
            botId: null,
            scope: "project",
            projectId: alpha.id,
            category: "fact",
            summary: "Alpha uses Astro",
            sourceRef: "seed:p1",
            contentRef: "inline:p1",
            content: "alpha-web is built with Astro and Vite.",
          });
          cp.store.governance.saveBotMemory({
            botId: "bot-private",
            scope: "bot",
            category: "preference",
            summary: "Secret bot preference",
            sourceRef: "seed:b1",
            contentRef: "inline:b1",
            content: "Private bot-only instruction should not leak into Project View.",
          });

          const externalProjectId = ProjectId.make("t3-proj-external");
          const threadId = ThreadId.make("proj-thread-1");

          const projectStoreOpt: Option.Option<TurnContextProjectStoreLike> = Option.some({
            get: (projectId) =>
              Effect.succeed(
                projectId === externalProjectId
                  ? Option.some({ workspaceRoot: `${alpha.realPath}/`, title: "Alpha Web" })
                  : Option.none(),
              ),
          });
          const threadsOpt: Option.Option<TurnContextThreadsLike> = Option.some({
            getThreadShell: (id) =>
              Effect.succeed(
                id === threadId ? { id, projectId: externalProjectId, worktreePath: null } : null,
              ),
          });

          const first = yield* resolveBotvisTurnContext(
            cp,
            makeTurnInput({
              threadId,
              projectId: externalProjectId,
              messageId: MessageId.make("proj-msg-1"),
              text: `remember globally: check Astro with pnpm test when checking @${beta.name}`,
            }),
            projectStoreOpt,
            threadsOpt,
          );

          expect(first.text).toContain(
            "[Botvis Project Memory, Ontology & Cross-Project Dispatch]",
          );
          expect(first.text).toContain(`Project: alpha-web (${alpha.id}`);
          expect(first.text).toContain("botvis_list_projects");
          expect(first.text).toContain("botvis_list_bots");
          expect(first.text).toContain("botvis_dispatch_project_task");
          expect(first.text).toContain("botvis_dispatch_bot_task");
          expect(first.text).toContain("botvis_list_quick_commands");
          expect(first.text).toContain("botvis_propose_quick_commands");
          expect(first.text).toContain("botvis_save_memory");
          expect(first.text).toContain("botvis_forget_memory");
          expect(first.text).not.toContain("Run vp lint");
          expect(first.text).not.toContain("Always run vp lint before finishing.");
          expect(first.text).toContain("Alpha uses Astro");
          expect(first.text).not.toContain("alpha-web is built with Astro and Vite.");
          expect(first.text).toContain(beta.name);
          expect(first.text).not.toContain("Private bot-only instruction");
          expect(first.marker).toBeTruthy();
          expect(first.update).toBeUndefined();

          const enrichments = cp.store.inbox.listThreadTurnContexts(String(threadId));
          expect(enrichments).toHaveLength(1);
          expect(enrichments[0]?.botId).toBeNull();
          expect(enrichments[0]?.projectId).toBe(alpha.id);
          expect(enrichments[0]?.citations?.find((c) => c.scope === "project")).toMatchObject({
            content: "Alpha uses Astro",
            recallReason: "text",
          });
          expect(enrichments[0]?.autoRecordedMemoryIds).toHaveLength(1);
          expect(enrichments[0]?.projectHints?.map((p) => p.id)).toEqual([beta.id]);
          expect(events.some((e) => e.type === "thread.context_updated")).toBe(true);

          // Unchanged follow-up turn yields deterministic hash marker match and update: ""
          const second = yield* resolveBotvisTurnContext(
            cp,
            makeTurnInput({
              threadId,
              projectId: externalProjectId,
              messageId: MessageId.make("proj-msg-2"),
              text: `follow up on Astro @${beta.name}`,
              deliveredMarker: first.marker,
            }),
            projectStoreOpt,
            threadsOpt,
          );
          expect(second.marker).toBe(first.marker);
          expect(second.update).toBe("");
          const lint = yield* resolveBotvisTurnContext(
            cp,
            makeTurnInput({
              threadId,
              projectId: externalProjectId,
              messageId: MessageId.make("proj-lint"),
              text: `lint @${beta.name}`,
              deliveredMarker: second.marker,
            }),
            projectStoreOpt,
            threadsOpt,
          );
          expect(lint.update).toContain("Run vp lint");
          expect(lint.update).not.toContain("Cross-Project Reference");

          const fleet = yield* resolveBotvisTurnContext(
            cp,
            makeTurnInput({
              threadId,
              projectId: externalProjectId,
              messageId: MessageId.make("proj-fleet"),
              text: "/fleet 增加批量导入，补充导出测试",
              deliveredMarker: first.marker,
            }),
            projectStoreOpt,
            threadsOpt,
          );
          expect(first.text).toContain("[Smart Dispatch Decision (Project View)]");
          expect(first.text).toContain("[Botvis Local Data Hub]");
          expect(first.text).toContain("DO NOT silently save to a default target");
          expect(fleet.update).toContain("botvis_swarm");
          expect(fleet.update).toContain("omit projectId");
          expect(fleet.update).not.toContain("botvis_list_projects");

          // Project View also supports /publish-bot and /update-bot slash commands
          const projPublish = yield* resolveBotvisTurnContext(
            cp,
            makeTurnInput({
              threadId,
              projectId: externalProjectId,
              messageId: MessageId.make("proj-publish-bot"),
              text: "/publish-bot",
              deliveredMarker: first.marker,
            }),
            projectStoreOpt,
            threadsOpt,
          );
          expect(projPublish.update).toContain("[Botvis Bot Store Publish Command (/publish-bot)]");
          expect(projPublish.update).toContain("botvis_store_status");

          const projUpdate = yield* resolveBotvisTurnContext(
            cp,
            makeTurnInput({
              threadId,
              projectId: externalProjectId,
              messageId: MessageId.make("proj-update-bot"),
              text: "/update-bot ops-cloud-bot",
              deliveredMarker: first.marker,
            }),
            projectStoreOpt,
            threadsOpt,
          );
          expect(projUpdate.update).toContain(
            "[Botvis Bot Store Auto-Update Command (/update-bot)]",
          );

          // Mentioning an enabled Bot injects [Mentioned Bot Context] so the active agent decides whether to sync/delegate
          const seoBot = cp.createBot({
            id: "bot-seo-sync",
            name: "关键词和网站分析助手",
            description: "负责关键词调研与站点评估",
            enabled: true,
          });
          const withBotMention = yield* resolveBotvisTurnContext(
            cp,
            makeTurnInput({
              threadId,
              projectId: externalProjectId,
              messageId: MessageId.make("proj-msg-3"),
              text: `@"${seoBot.name}" 记录这些评审点，参考 @${beta.name} 的实现`,
            }),
            projectStoreOpt,
            threadsOpt,
          );
          expect(withBotMention.text).toContain(
            `${beta.name} (${beta.id}, path: ${beta.realPath})`,
          );
          expect(withBotMention.text).toContain("Treat mentioned projects as context first");
          expect(withBotMention.text).toContain("[Mentioned Bot Context]");
          expect(withBotMention.text).toContain(seoBot.name);
          expect(withBotMention.text).toContain(seoBot.id);
          expect(withBotMention.text).toContain("botvis_dispatch_bot_task");

          // Mentioning a scheduled task managed by the active Bot injects [Mentioned Schedule Context]
          const botConv = cp.store.inbox.createConversation({
            title: "服务器监控对话",
            botId: seoBot.id,
            scope: "bot",
            projectId: null,
          });
          const botSchedule = cp.store.schedules.createSchedule({
            name: "服务器监控 · 每月 CDN/SSL 核对",
            promptTemplate: "先运行 ./check_certificates.py，然后核对 CDN 与 SSL 证书。",
            cron: "0 10 1 * *",
            timezone: "Asia/Shanghai",
            botId: seoBot.id,
            enabled: false,
          });
          const withScheduleMention = yield* resolveBotvisTurnContext(
            cp,
            makeTurnInput({
              threadId: ThreadId.make(`botvis:conv:${botConv.id}`),
              projectId: ProjectId.make("botvis-chat-project"),
              messageId: MessageId.make("bot-msg-sched-1"),
              text: '帮我把 @"服务器监控 · 每月 CDN/SSL 核对" 改成每月 15 号早上 9 点执行并启用',
            }),
            projectStoreOpt,
            threadsOpt,
          );
          expect(withScheduleMention.text).toContain("[Smart Dispatch Decision (Bot View)]");
          expect(withScheduleMention.text).toContain(seoBot.id);
          expect(withScheduleMention.text).toContain("[Mentioned Schedule Context]");
          expect(withScheduleMention.text).toContain(botSchedule.id);
          expect(withScheduleMention.text).toContain(botSchedule.name);
          expect(withScheduleMention.text).toContain("0 10 1 * *");
          expect(withScheduleMention.text).toContain("./check_certificates.py");
          expect(withScheduleMention.text).toContain("botvis_update_schedule");

          cp.vault.createSecret({
            key: "tencent/edgeone-secret-id",
            label: "Tencent EdgeOne SecretId",
            value: "SUPER_SECRET_EDGEONE_VALUE_123",
            kind: "api_key",
            scope: "global",
          });
          cp.vault.createSecret({
            key: "other-bot/private-token",
            label: "Other Bot Private Token",
            value: "OTHER_BOT_SECRET_VALUE_456",
            kind: "token",
            scope: "bot",
            botId: "bot-completely-different",
          });
          cp.vault.createSecret({
            key: "npm/old-publish-token",
            label: "Old npm Token",
            value: "NPM_OLD_SECRET_789",
            kind: "token",
            scope: "global",
            expiresAt: "2020-03-01",
          });
          cp.store.database.handle
            .prepare(
              `INSERT INTO secret_metadata
                (id, key, secret_ref, label, kind, scope, created_at, updated_at)
               VALUES ('sec_missing_ctx', 'empty/missing-key', 'secret://empty/missing-key', 'Empty Key', 'api_key', 'global', '2026-12-04T09:00:00.000Z', '2026-12-04T09:00:00.000Z')`,
            )
            .run();
          const withVaultContext = yield* resolveBotvisTurnContext(
            cp,
            makeTurnInput({
              threadId: ThreadId.make(`botvis:conv:${botConv.id}`),
              projectId: ProjectId.make("botvis-chat-project"),
              messageId: MessageId.make("bot-msg-vault-1"),
              text: "检查一下 EdgeOne 站点配置",
            }),
            projectStoreOpt,
            threadsOpt,
          );
          expect(withVaultContext.text).toContain("botvis_save_secret");
          expect(withVaultContext.text).toContain("botvis_resolve_secret");
          const projectVaultContext = yield* resolveBotvisTurnContext(
            cp,
            makeTurnInput({
              threadId,
              projectId: externalProjectId,
              messageId: MessageId.make("project-vault"),
              text: "检查一下 EdgeOne 站点配置",
            }),
            projectStoreOpt,
            threadsOpt,
          );
          for (const result of [withVaultContext, projectVaultContext]) {
            expect(result.text).toContain("botvis_list_secrets");
            expect(result.text).not.toContain("[Botvis Secret Vault Index");
            expect(result.text).not.toContain("secret://");
            expect(result.text).not.toContain("Tencent EdgeOne SecretId");
            expect(result.text).not.toContain("SUPER_SECRET_EDGEONE_VALUE_123");
          }

          // Synthetic bot host project without matching bot/conversation returns empty
          const orphanHost = yield* resolveBotvisTurnContext(
            cp,
            makeTurnInput({
              threadId: ThreadId.make("unknown-host-thread"),
              projectId: ProjectId.make("botvis-chat-project"),
              messageId: MessageId.make("proj-msg-3"),
              text: "Hello",
            }),
          );
          expect(orphanHost).toEqual({ text: "" });
        } finally {
          unsubscribe();
          cp.close();
          NodeFS.rmSync(tmpDir, { recursive: true, force: true });
        }
      }),
  );

  effectIt.effect(
    "T04: keeps stable prompt invariant across 0/10/100/1000 managed connectors and affinity updates; emits bounded dynamic hint only on unique explicit mention",
    () =>
      Effect.gen(function* () {
        const { tmpDir, cp, alpha } = setupHarness();
        try {
          const bot = cp.createBot({
            name: "Catalog Bot",
            instructions: "General ops assistant.",
            autoOnboard: false,
          });
          const conv = cp.store.inbox.createConversation({
            botId: bot.id,
            title: "Catalog invariance",
          });
          const threadId = ThreadId.make(`botvis:conv:${conv.id}`);

          const seedConnectors = (targetCount: number) => {
            const existing = cp.store.toolGateway.listManagedConnectors().length;
            for (let i = existing; i < targetCount; i += 1) {
              const name = `synconn-${String(i).padStart(4, "0")}`;
              const conn = cp.store.toolGateway.upsertManagedConnector({
                name,
                displayName: `Synthetic Connector ${i}`,
                transport: "stdio",
                command: "fake",
                args: [],
                enabled: true,
                trusted: true,
              });
              const scopeKey = `local::default::workspace`;
              cp.store.toolGateway.commitConnectorIndexGeneration({
                scopeKey,
                connectorId: conn.id,
                expectedConfigRevision: conn.configRevision,
                expectedScopeRevision: conn.scopeRevision,
                refreshedAt: "2026-12-25T00:00:00.000Z",
                expiresAt: "2026-12-26T00:00:00.000Z",
                tools: Array.from({ length: 10 }, (_, t) => ({
                  upstreamName: `op_${t}`,
                  schemaVersion: "v1_syn",
                  descriptor: {
                    toolId: "",
                    name: `op_${t}`,
                    description: `Synthetic tool ${t} for ${name}`,
                    source: name,
                    domain: "other",
                    signature: "(id)",
                    schemaVersion: "v1_syn",
                  },
                  inputSchema: { type: "object", properties: { id: { type: "string" } } },
                })),
              });
            }
          };

          const first0 = yield* resolveBotvisTurnContext(
            cp,
            makeTurnInput({
              threadId,
              projectId: ProjectId.make(alpha.id),
              messageId: MessageId.make("t04-m0"),
              text: "What is our product positioning?",
            }),
          );
          const baselineBytes = Buffer.byteLength(first0.text, "utf8");
          const baselineMarker = first0.marker;

          for (const scale of [10, 100, 1000] as const) {
            seedConnectors(scale);
            const res = yield* resolveBotvisTurnContext(
              cp,
              makeTurnInput({
                threadId,
                projectId: ProjectId.make(alpha.id),
                messageId: MessageId.make(`t04-m-${scale}`),
                text: "What is our product positioning?",
                deliveredMarker: baselineMarker,
              }),
            );
            // No change -> empty delta and invariant marker.
            expect(res.marker).toBe(baselineMarker);
            expect(res.update).toBe("");
          }

          // Recording affinity must NOT change stable marker or re-inject full context.
          cp.store.toolGateway.recordToolSuccess({
            scopeKey: "local::default::workspace",
            threadId: String(threadId),
            botId: bot.id,
            toolId: "ext_syn_0",
            schemaVersion: "v1_syn",
            callId: "t04-call-1",
          });
          const afterAffinity = yield* resolveBotvisTurnContext(
            cp,
            makeTurnInput({
              threadId,
              projectId: ProjectId.make(alpha.id),
              messageId: MessageId.make("t04-m-aff"),
              text: "What is our product positioning?",
              deliveredMarker: baselineMarker,
            }),
          );
          expect(afterAffinity.marker).toBe(baselineMarker);
          expect(afterAffinity.update).toBe("");

          // Fresh turn with no explicit mention has exact same byte length as 0-connector baseline.
          const freshAt1000 = yield* resolveBotvisTurnContext(
            cp,
            makeTurnInput({
              threadId: ThreadId.make(`botvis:conv:${conv.id}`),
              projectId: ProjectId.make(alpha.id),
              messageId: MessageId.make("t04-m-fresh"),
              text: "What is our product positioning?",
            }),
          );
          expect(Buffer.byteLength(freshAt1000.text, "utf8")).toBe(baselineBytes);

          const url = yield* resolveBotvisTurnContext(
            cp,
            makeTurnInput({
              threadId,
              projectId: ProjectId.make(alpha.id),
              messageId: MessageId.make("t04-url"),
              text: "https://x.com/Shijie_synconn-0042/status/123",
              deliveredMarker: baselineMarker,
            }),
          );
          expect(url.update).toBe("");
          // Unique explicit mention emits compact dynamic hint without changing stable section.
          const mentioned = yield* resolveBotvisTurnContext(
            cp,
            makeTurnInput({
              threadId,
              projectId: ProjectId.make(alpha.id),
              messageId: MessageId.make("t04-m-mention"),
              text: "Please check data via synconn-0042",
              deliveredMarker: baselineMarker,
            }),
          );
          expect(mentioned.update).toContain("Explicit Connector Target");
          expect(mentioned.update).toContain("synconn-0042");
          expect(mentioned.update).not.toContain("synconn-0043");
          expect(mentioned.update).not.toContain("[Progressive Tool Discovery]");
        } finally {
          cp.close();
          NodeFS.rmSync(tmpDir, { recursive: true, force: true });
        }
      }),
  );
});

effectIt.effect(
  "learns a standing preference from personal turns and recalls in a fresh Bot conversation",
  () =>
    Effect.gen(function* () {
      const { tmpDir, cp } = setupHarness();
      try {
        const bot = cp.store.saveBot({ id: "learner", name: "Learner", enabled: true });
        const chat = () =>
          ThreadId.make(
            "botvis:conv:" + cp.store.inbox.createConversation({ botId: bot.id, title: "new" }).id,
          );
        let threadId = chat();
        const inputs: TurnContextInput[] = [];
        const turns = (text: string, extra: Partial<TurnContextInput> = {}) => {
          const input = makeTurnInput({
            text,
            threadId,
            messageId: MessageId.make("learn-" + inputs.length),
            ...extra,
          });
          inputs.push(input);
          const history: TurnContextThreadsLike = {
            getThreadShell: () =>
              Effect.succeed({ projectId: input.projectId, worktreePath: null }),
            getThreadRecords: () =>
              Effect.succeed({
                runs: inputs
                  .filter((x) => x.threadId === threadId)
                  .map((x, i) => ({
                    ordinal: i + 1,
                    freshContext: false,
                    userMessageId: x.messageId,
                    status: "completed" as const,
                  })),
              }),
            getMessagesById: (_, ids) =>
              Effect.succeed(
                new Map(
                  inputs
                    .filter((x) => ids.includes(x.messageId))
                    .map((x) => [x.messageId, { ...x, role: "user" as const }]),
                ),
              ),
          };
          return resolveBotvisTurnContext(cp, input, Option.none(), Option.some(history));
        };
        const rows = () => cp.store.governance.listBotMemories({ includeAll: true });
        expect(rows()).toHaveLength(0);
        yield* turns("帮我做一份陶片拓印记录");
        yield* turns("这次陶片拓印记录用靛青色编号");
        expect(rows()).toHaveLength(0);
        yield* turns("以后都按这个习惯来");
        expect(rows()).toHaveLength(1);
        const saved = rows()[0]!;
        expect(saved).toMatchObject({
          scope: "bot",
          botId: bot.id,
          recallMode: "on_demand",
          createdBy: "bot_auto",
        });
        expect(saved.content).toContain("靛青色编号");
        expect(saved.content).not.toContain("这次");
        threadId = chat();
        expect((yield* turns("做一份陶片拓印记录")).text).toContain(saved.content);
        expect((yield* turns("改成两列")).text).toContain(saved.content);
        expect((yield* turns("写一首诗")).text).not.toContain(saved.content);
        yield* turns("以后整理渔获日志时，默认按潮位分组");
        expect(rows()).toHaveLength(2);
        threadId = chat();
        expect((yield* turns("制作渔获日志")).text).toContain("按潮位分组");
        for (const text of [
          "以后做风筝时默认用红色吗？",
          "这次做风筝时默认用红色",
          "以后做风筝时，默认密码为 xyz",
          "不要记住：以后做风筝时默认用红色",
        ])
          yield* turns(text);
        yield* turns("以后做风筝时默认用红色", { createdBy: "agent" });
        expect(rows()).toHaveLength(2);
        threadId = chat();
        yield* turns("帮我整理漆器年表");
        yield* turns("这次按窑口排序");
        expect(rows()).toHaveLength(2);
        yield* turns("以后都这样做");
        expect(rows()).toHaveLength(3);
        threadId = chat();
        expect((yield* turns("编制漆器年表")).text).toContain("按窑口排序");
        threadId = chat();
        yield* turns("When preparing field samples, I always label them by tide");
        threadId = chat();
        yield* turns("Prepare field samples");
        expect((yield* turns("改成两列")).text).toContain("label them by tide");
      } finally {
        cp.close();
        NodeFS.rmSync(tmpDir, { recursive: true, force: true });
      }
    }),
);

describe("model-selected memory directory", () => {
  function trial() {
    const { cp, tmpDir, alpha, beta } = setupHarness();
    const bot = cp.store.saveBot({
      id: "trial",
      name: "Trial",
      enabled: true,
      projectScope: { mode: "all" },
    });
    const conv = cp.store.inbox.createConversation({ botId: bot.id, title: "Trial" });
    const threadId = ThreadId.make("botvis:conv:" + conv.id);
    const scope = {
      bot,
      conversationId: conv.id,
      semanticDirectory: true,
      allowedProjectIds: new Set([alpha.id, beta.id]),
    };
    const save = (content: string, topics: string[] = [], projectId?: string) =>
      cp.store.governance.saveBotMemory({
        botId: bot.id,
        scope: projectId ? "project" : "bot",
        projectId,
        content,
        contentRef: "fixture",
        topics,
        sourceRef: "fixture",
        recallMode: "on_demand",
      });
    const turn = (text: string, deliveredMarker?: string) =>
      resolveBotvisTurnContext(
        cp,
        makeTurnInput({ text, threadId, deliveredMarker }),
        Option.none(),
        Option.none(),
      );
    const read = (args: Record<string, unknown>, provider = "p") =>
      recallMemory(cp, threadId, provider, scope, args);
    const group = (label: string) =>
      [...directoryLines(cp.contextAssembler.directory(scope))].find(([, s]) =>
        s.line.includes('"' + label + '"'),
      )![0];
    return {
      cp,
      threadId,
      scope,
      save,
      turn,
      read,
      group,
      alpha,
      beta,
      close() {
        cp.close();
        NodeFS.rmSync(tmpDir, { recursive: true, force: true });
      },
    };
  }
  effectIt.effect(
    "emits only directory deltas and restores the current directory after compaction",
    () =>
      Effect.gen(function* () {
        vi.stubEnv("BOTVIS_MEMORY_V3", "1");
        const t = trial();
        try {
          const empty = yield* t.turn("以后制作网站时，默认使用双语导航");
          expect(t.cp.contextAssembler.directory(t.scope)).toEqual([]);
          expect(empty.text).not.toContain("[Memory directory]");
          const a = t.save("网站使用双语导航", ["Sites/Navigation"]);
          const first = yield* t.turn("制作网站", empty.marker);
          expect(first.update).toContain('"Sites"');
          expect(first.text).not.toContain("双语导航");
          expect(first.marker).not.toContain("Sites");
          let previous = first;
          for (const text of ["继续", "改一下标题", "换个字体"]) {
            previous = yield* t.turn(text, previous.marker);
            expect(previous.update).not.toMatch(
              /Memory directory|Clear the previous memories|双语导航/,
            );
          }
          t.save("15 %", ["Quotations"]);
          const next = yield* t.turn("补报价", previous.marker);
          expect(next.update).toContain('"Quotations"');
          expect(next.update).not.toContain('"Sites"');
          const result = t.read({ memoryIds: [a.id] });
          const receipt = result.receipt;
          const restored = yield* t.turn("继续");
          expect(restored.text).toContain(a.id);
          expect(restored.text).not.toContain("双语导航");
          expect(t.read({ memoryIds: [a.id], receipt }).items).toHaveLength(1);
          t.cp.store.governance.revertBotMemory(a.id);
          const forgotten = yield* t.turn("继续", next.marker);
          expect(forgotten.update).toContain("Retire memory groups");
          expect(forgotten.update).toContain(result.items[0]!.revision);
          expect((yield* t.turn("继续", forgotten.marker)).update).not.toContain(
            result.items[0]!.revision,
          );
          expect(forgotten.update).not.toContain("双语导航");
          expect(t.read({ memoryIds: [a.id], receipt }).items).toEqual([]);
          const rebuilt = yield* t.turn("继续");
          expect(rebuilt.text).toContain('"Quotations"');
          expect(rebuilt.text).not.toContain('"Sites"');
        } finally {
          t.close();
          vi.unstubAllEnvs();
        }
      }),
  );
  effectIt.effect(
    "learns only user excerpts within one personal episode and rejects fabricated values",
    () =>
      Effect.gen(function* () {
        vi.stubEnv("BOTVIS_MEMORY_V3", "1");
        const t = trial();
        try {
          const threadId = t.threadId;
          const texts = ["矿晶标本", "孔雀蓝色标签，右上角标 37", "以后按刚才的标签习惯做。"];
          const ids = texts.map((_, i) => MessageId.make("user-" + i));
          const current = ids[2]!;
          const history = {
            getThreadRecords: () =>
              Effect.succeed({
                runs: ids.map((userMessageId, ordinal) => ({
                  ordinal,
                  userMessageId,
                  status: "completed" as const,
                  freshContext: false,
                  delegatedTaskId: undefined,
                })),
              }),
            getMessagesById: () =>
              Effect.succeed(
                new Map(
                  ids.map((id, i) => [
                    id,
                    {
                      threadId,
                      text: texts[i]!,
                      role: "user" as const,
                      createdBy: "user" as const,
                    },
                  ]),
                ),
              ),
          };
          const userSources = yield* memorySources(history, threadId, current, () => true);
          expect(userSources).toHaveLength(3);
          expect(
            yield* memorySources(history, threadId, current, (id) => id !== ids[1]),
          ).toHaveLength(1);
          const caller = {
            threadId,
            botId: t.scope.bot.id,
            conversationId: t.scope.conversationId,
            projectId: null,
            isProjectThread: false,
            parentTaskId: null,
            userSources,
          };
          const args = {
            content: texts.join("\n"),
            topics: ["Mineral specimens/Labels"],
            summary: "Mineral label preference",
          };
          expect(() =>
            saveBotvisMemory(t.cp, caller, { ...args, content: "孔雀蓝 #0E7A8C" }),
          ).toThrow(/exact user excerpts/);
          expect(() => saveBotvisMemory(t.cp, caller, { ...args, content: texts[1]! })).toThrow(
            /confirmation/,
          );
          expect(() =>
            saveBotvisMemory(t.cp, { ...caller, parentTaskId: "delegated" }, args),
          ).toThrow(/disabled/);
          expect(t.cp.contextAssembler.directory(t.scope)).toHaveLength(0);
          const instruction = "标签统一左上角。只保留这条新规则。";
          const isolated = { ...caller, userSources: [{ id: "user-4", text: instruction }] };
          expect(() => saveBotvisMemory(t.cp, isolated, { content: instruction })).toThrow(
            /summary.*topics/,
          );
          const clean = saveBotvisMemory(t.cp, isolated, { ...args, content: instruction });
          expect(t.cp.store.governance.getBotMemory(clean.memory.id)?.content).toBe(
            "标签统一左上角。",
          );
          t.cp.store.governance.revertBotMemory(clean.memory.id);
          const written = saveBotvisMemory(t.cp, caller, args);
          const repeated = saveBotvisMemory(
            t.cp,
            {
              ...caller,
              userSources: [...userSources, { id: "user-3", text: texts[2]! }],
            },
            { ...args, content: texts[2]! },
          );
          expect(t.cp.store.governance.getBotMemory(repeated.memory.id)?.sourceRef).toMatch(
            /#user-3$/u,
          );
          t.cp.store.governance.revertBotMemory(repeated.memory.id);
          expect(written.status).toBe("saved");
          expect(t.cp.store.governance.getBotMemory(written.memory.id)?.sourceRef).toContain(
            "user-0,user-1,user-2",
          );
          expect(saveBotvisMemory(t.cp, caller, args).status).toBe("unchanged");
          expect(t.cp.contextAssembler.directory(t.scope)).toHaveLength(1);
        } finally {
          t.close();
          vi.unstubAllEnvs();
        }
      }),
  );
  effectIt.effect(
    "limits a project view to the active workspace and restores just the current directory",
    () =>
      Effect.gen(function* () {
        vi.stubEnv("BOTVIS_MEMORY_V3", "1");
        const t = trial();
        try {
          t.save("Amber original", ["Amber"], t.alpha.id);
          t.save("Opal original", ["Opal"], t.beta.id);
          const projectId = ProjectId.make(t.alpha.id);
          const input = makeTurnInput({
            projectId,
            threadId: ThreadId.make("project-trial"),
            text: "Opal",
          });
          const context = yield* resolveBotvisTurnContext(
            t.cp,
            input,
            Option.some({
              get: () => Effect.succeedSome({ workspaceRoot: t.alpha.realPath }),
            }),
            Option.none(),
          );
          expect(context.text).toContain('"Amber"');
          expect(context.text).not.toContain('"Opal"');
          expect(context.text).not.toContain("Amber original");
          expect(context.text).not.toContain("when/<specific subject>");

          // Host-only workspace project (registered in ProjectStoreV2, not in cp.store.projects)
          const hostOnlyId = "proj-host-only-memtest";
          t.save("HostOnly startup pnpm dev --port 4120", ["HostStartup"], hostOnlyId);
          const hostInput = makeTurnInput({
            projectId: ProjectId.make(hostOnlyId),
            threadId: ThreadId.make("project-host-only-trial"),
            text: "startup",
          });
          const hostContext = yield* resolveBotvisTurnContext(
            t.cp,
            hostInput,
            Option.some({
              get: () => Effect.succeedSome({ workspaceRoot: "/tmp/host-only-workspace" }),
            }),
            Option.none(),
          );
          expect(hostContext.text).toContain('"HostStartup"');
          expect(hostContext.text).not.toContain('"Amber"');
          expect(hostContext.text).not.toContain('"Opal"');

          // Secret-bearing turn gives a clear non-retryable rejection instead of an excerpt error
          expect(() =>
            saveBotvisMemory(
              t.cp,
              {
                threadId: t.threadId,
                botId: t.scope.bot.id,
                conversationId: t.scope.conversationId,
                projectId: null,
                isProjectThread: false,
                parentTaskId: null,
                userSources: [],
                secretInActiveTurn: true,
              },
              {
                content: "以后发版直接用。",
                summary: "Release preference",
                topics: ["Release/Deploy"],
              },
            ),
          ).toThrow(/plaintext secret/iu);
        } finally {
          t.close();
          vi.unstubAllEnvs();
        }
      }),
  );
  it("uses an observed transport receipt only in its original context", () => {
    const t = trial();
    try {
      const a = t.save("item", ["Rules"]);
      const request = { memoryIds: [a.id] };
      const delivered = t.read(request);
      const output = { content: [{ type: "text", text: JSON.stringify(delivered) }] };
      expect(providerReceipt({ ...output, isError: true })).toBeUndefined();
      expect(providerReceipt({ content: [{ text: "{" }] })).toBeUndefined();
      const receipt = providerReceipt(output)!;
      expect(receipt).toEqual(delivered.receipt);
      expect(
        recallMemory(t.cp, t.threadId, "other", t.scope, request, [receipt]).items,
      ).toHaveLength(1);
      expect(recallMemory(t.cp, t.threadId, "p", t.scope, request, [receipt]).items).toEqual([]);
      expect(t.read(request).items).toEqual([]);
      expect(t.read({ ...request, reread: true }).items).toHaveLength(1);
    } finally {
      t.close();
    }
  });
  it("overlapping groups and unconfirmed, forged, stale and foreign receipts", () => {
    const t = trial();
    try {
      const a = t.save("A", ["Design"]),
        b = t.save("B", ["Design", "Pricing"]),
        c = t.save("C", ["Pricing"]);
      const design = t.group("Design"),
        pricing = t.group("Pricing");
      expect(t.read({ query: design }).items).toHaveLength(2);
      expect(t.read({ groupIds: [a.id] }).items.map((item) => item.id)).toEqual([a.id]);
      expect(t.read({ groupIds: [a.id], memoryIds: [] }).items).toEqual([]);
      expect(t.read({ groupIds: ["mem_00000000-0000-0000-0000-000000000000"] }).items).toEqual([]);
      expect(t.read({ query: "Design " + design })).toMatchObject({
        items: [],
        status: "missing_selection",
        hint: expect.stringContaining("groupIds"),
      });
      expect(
        t
          .read({ query: pricing, groupIds: [design] })
          .items.map((i) => i.id)
          .sort(),
      ).toEqual([a.id, b.id].sort());
      expect(t.read({ query: pricing, groupIds: [] }).items).toEqual([]);
      const ab = t.read({ groupIds: [design], intent: "Pricing" });
      expect(ab.items.map((i) => i.id).sort()).toEqual([a.id, b.id].sort());
      for (const receipt of [undefined, "forged"])
        expect(t.read({ groupIds: [design], receipt }).items).toHaveLength(2);
      expect(t.read({ groupIds: [design], receipt: ab.receipt }, "handoff").items).toHaveLength(2);
      const delta = t.read({ groupIds: [pricing], receipt: ab.receipt });
      expect(delta.items.map((i) => i.id)).toEqual([c.id]);
      expect(t.read({ groupIds: [pricing, design], receipt: delta.receipt }).items).toEqual([]);
      expect(
        t.read({ memoryIds: [b.id], reread: true, receipt: delta.receipt }).items,
      ).toHaveLength(1);
      t.cp.store.governance.updateBotMemory(b.id, { content: "B2" });
      expect(
        t.read({ groupIds: [pricing, design], receipt: delta.receipt }).items.map((i) => i.content),
      ).toEqual(["B2"]);
      resetRecall(t.cp, t.threadId);
      expect(t.read({ groupIds: [pricing], receipt: delta.receipt }).items).toHaveLength(2);
    } finally {
      t.close();
    }
  });
  it("supports legacy entries, root overflow, scoped cursors and versioned large groups", () => {
    const t = trial();
    try {
      t.save("旧库");
      expect(t.read({ groupIds: [t.group("Unclassified")] }).items[0]?.content).toBe("旧库");
      const large = Array.from({ length: 9 }, (_, i) => t.save("row" + i, ["Ledger/Reports"]));
      const ledger = t.group("Ledger");
      const first = t.read({ groupIds: [ledger] });
      expect(first.items).toHaveLength(8);
      expect(first.items.every((i) => i.level === "summary")).toBe(true);
      expect(t.read({ cursor: first.nextCursor }).items).toHaveLength(1);
      expect(t.read({ cursor: first.nextCursor }, "other").status).toBe("stale_cursor");
      const detail = t.read({ memoryIds: [first.items[0]!.id], receipt: first.receipt });
      expect(detail.items[0]?.level).toBe("full");
      t.cp.store.governance.updateBotMemory(large[0]!.id, { content: "changed" });
      expect(t.read({ cursor: first.nextCursor }).status).toBe("stale_cursor");
      for (let i = 0; i < 22; i++) t.save("rule" + i, ["topic" + i]);
      const lines = directoryLines(t.cp.contextAssembler.directory(t.scope));
      expect(lines.has("more")).toBe(true);
      expect(lines.get("more")?.line).toContain('{"groupIds":["more"]}');
      expect([...lines.values()].map((group) => group.line).join("\n").length).toBeLessThan(800);
      const page = t.read({ groupIds: ["more"] });
      expect(page.items).toHaveLength(8);
      t.save("new", ["Another"]);
      expect(t.read({ cursor: page.nextCursor }).status).toBe("stale_cursor");
    } finally {
      t.close();
    }
  });
  it("narrows detail reads by ID without changing permissions, group membership or summary level", () => {
    const t = trial();
    try {
      const local = t.save("local", ["Mixed"]);
      const foreign = t.save("other project", ["Mixed"], t.beta.id);
      for (let i = 0; i < 8; i++) t.save("row" + i, ["Mixed"]);
      const scope = { ...t.scope, projectId: t.alpha.id, allowedProjectIds: new Set([t.alpha.id]) };
      expect(t.cp.contextAssembler.directory(scope, [])).toEqual([]);
      const requested = [local.id, foreign.id, local.id, "not-found"];
      expect(t.cp.contextAssembler.directory(scope, requested).map((m) => m.id)).toEqual([
        local.id,
      ]);
      const mixed = recallMemory(t.cp, t.threadId, "p", scope, {
        groupIds: [t.group("Mixed")],
        memoryIds: requested,
      });
      const items = [
        ...mixed.items,
        ...recallMemory(t.cp, t.threadId, "p", scope, {
          cursor: mixed.nextCursor,
          receipt: mixed.receipt,
        }).items,
      ];
      expect(items).toHaveLength(9);
      expect(items.filter((item) => item.level === "full").map((item) => item.content)).toEqual([
        "local",
      ]);
      expect(items.some((item) => item.id === foreign.id)).toBe(false);
    } finally {
      t.close();
    }
  });
  it("rejects cross-conversation edits and stale retries after forgetting", () => {
    const t = trial();
    try {
      const caller = {
        threadId: t.threadId,
        botId: t.scope.bot.id,
        conversationId: t.scope.conversationId,
        projectId: null,
        isProjectThread: false,
        parentTaskId: null,
      };
      const args = { content: "private note", scope: "conversation" as const };
      const saved = saveBotvisMemory(t.cp, caller, args);
      const id = saved.memory.id;
      const other = { ...caller, conversationId: "other", threadId: "botvis:conv:other" };
      expect(() => saveBotvisMemory(t.cp, other, { ...args, memoryId: id })).toThrow(
        /conversation/iu,
      );
      expect(() => forgetBotvisMemory(t.cp, other, { id })).toThrow(/conversation/iu);
      forgetBotvisMemory(t.cp, caller, { id });
      expect(() => saveBotvisMemory(t.cp, caller, { ...args, memoryId: id })).toThrow(/inactive/iu);
      expect(t.cp.contextAssembler.directory(t.scope)).toEqual([]);
    } finally {
      t.close();
    }
  });
  it("continues confirmed partial pages by ID after losing the page cursor", () => {
    const t = trial();
    try {
      const text = "x".repeat(3999) + "🌎" + "y".repeat(4001);
      const m = t.save(text, ["Manual"]);
      const request = { memoryIds: [m.id] };
      const first = t.read(request);
      const second = t.read({ ...request, receipt: first.receipt });
      expect(second.items[0]?.offset).toBe(3999);
      const last = t.read({ ...request, receipt: second.receipt });
      expect([first, second, last].map((r) => r.items[0]?.content).join("")).toBe(text);
      expect(t.read({ ...request, receipt: last.receipt }).items).toEqual([]);
      for (let i = 0; i < 8; i++) t.save("short" + i, ["Manual"]);
      const grouped = t.read({ groupIds: [t.group("Manual")] });
      const remaining = grouped.nextCursor ? t.read({ cursor: grouped.nextCursor }).items : [];
      expect([...grouped.items, ...remaining].some((item) => item.id === m.id)).toBe(false);
      expect(t.read({ ...request, reread: true }).items[0]?.offset).toBe(0);
      expect(t.read({ ...request, reread: true }, "other").items[0]?.offset).toBe(0);
    } finally {
      t.close();
    }
  });
  it("keeps legacy batched detail previews well formed at a surrogate boundary", () => {
    const t = trial();
    try {
      const a = t.save("x".repeat(3999) + "🌎");
      const b = t.save("ok");
      const batch = t.cp.contextAssembler.lookup(t.scope, { kind: "read", ids: [a.id, b.id] });
      expect(batch.items[0]).toMatchObject({ content: "x".repeat(3999), truncated: true });
    } finally {
      t.close();
    }
  });
  it("isolates projects, denies disabled inheritance, validates body pages and discards stale cursors", () => {
    const t = trial();
    try {
      const a = t.save("Project A", ["Deploy"], t.alpha.id);
      t.save("Project B", ["Deploy"], t.beta.id);
      expect(t.read({ memoryIds: [a.id] }).items).toEqual([]);
      expect(
        t.cp.contextAssembler.directory({ ...t.scope, projectId: t.alpha.id }).map((x) => x.id),
      ).toEqual([a.id]);
      const text = "x".repeat(3999) + "🌎" + "y".repeat(100);
      const m = t.save(text, ["Manual"]);
      expect(
        recallMemory(
          t.cp,
          t.threadId,
          "p",
          { ...t.scope, includeMemories: false },
          { memoryIds: [m.id] },
        ),
      ).toEqual({ items: [] });
      const first = t.read({ memoryIds: [m.id] });
      const cursor = first.items[0]!.cursor;
      expect(cursor).toBeTruthy();
      expect(String(first.items[0]!.content).isWellFormed()).toBe(true);
      const next = t.read({ cursor, receipt: first.receipt });
      expect(String(first.items[0]!.content) + String(next.items[0]!.content)).toEqual(text);
      t.cp.store.governance.updateBotMemory(m.id, { content: "new" });
      expect(t.read({ cursor }).status).toBe("stale_cursor");
    } finally {
      t.close();
    }
  });
});
