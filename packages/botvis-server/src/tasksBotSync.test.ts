// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import {
  publishExternalBotsSnapshot,
  registerExternalBotSyncListener,
  type ExternalBotSnapshotEntry,
} from "../../../apps/server/src/extensionApi.ts";
import { BotvisControlPlane } from "./runtime.ts";
import { DEFAULT_BOT_ID } from "./seed.ts";
import {
  HOST_THREAD_TAG_PREFIX,
  TASKS_BOT_SOURCE_TAG,
  syncExternalBotsToBotvis,
} from "./tasksBotSync.ts";

function makeExternalBot(
  overrides: Partial<ExternalBotSnapshotEntry> & { id: string; name: string },
): ExternalBotSnapshotEntry {
  return {
    isDefault: false,
    enabled: true,
    role: "Specialist",
    instructions: "Handle assigned work.",
    provider: "claude",
    model: "claude-sonnet-4-5",
    threadId: `bot-chat:${overrides.id}`,
    projectId: "botvis-chat-project",
    allowedProjectIds: ["botvis-chat-project"],
    ...overrides,
  };
}

describe("tasksBotSync", () => {
  it("idempotently syncs non-default tasks-server bots, preserves user bots, and deletes removed synced bots", () => {
    const tmpDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "botvis-tasks-bot-sync-"));
    const cp = new BotvisControlPlane({ dataDir: tmpDir });
    try {
      const manualBot = cp.createBot({
        id: "bot-manual",
        name: "Manual Bot",
        instructions: "Created in Botvis UI",
        autoOnboard: false,
      });

      const first = syncExternalBotsToBotvis(cp, [
        makeExternalBot({ id: "botvis-default", name: "Botvis", isDefault: true }),
        makeExternalBot({ id: "youtube-ops", name: "YouTube与内容推广运营", role: "Content Ops" }),
        makeExternalBot({ id: "game-dev", name: "游戏开发", role: "Game Dev" }),
      ]);
      expect(first).toEqual({ created: 2, updated: 0, deleted: 0, unchanged: 0 });

      const allBots = cp.store.listBots();
      // Default Botvis + Manual Bot + 2 synced bots (no duplicate Botvis)
      expect(allBots.map((b) => b.id).sort()).toEqual([
        DEFAULT_BOT_ID,
        manualBot.id,
        "game-dev",
        "youtube-ops",
      ]);

      const ytBot = cp.store.getBot("youtube-ops");
      expect(ytBot?.name).toBe("YouTube与内容推广运营");
      expect(ytBot?.customRoleLabel).toBe("Content Ops");
      expect(ytBot?.tags).toContain(TASKS_BOT_SOURCE_TAG);
      expect(ytBot?.tags).toContain(`${HOST_THREAD_TAG_PREFIX}bot-chat:youtube-ops`);

      // Each synced bot gets a ready bot conversation without triggering onboarding clutter
      const ytConvs = cp.store.inbox
        .listConversations()
        .filter((c) => c.botId === "youtube-ops" && c.scope === "bot");
      expect(ytConvs).toHaveLength(1);

      // Re-running with identical snapshot is a complete no-op
      const second = syncExternalBotsToBotvis(cp, [
        makeExternalBot({ id: "botvis-default", name: "Botvis", isDefault: true }),
        makeExternalBot({ id: "youtube-ops", name: "YouTube与内容推广运营", role: "Content Ops" }),
        makeExternalBot({ id: "game-dev", name: "游戏开发", role: "Game Dev" }),
      ]);
      expect(second).toEqual({ created: 0, updated: 0, deleted: 0, unchanged: 2 });

      // Updating one and removing another updates only the changed bot and removes only the deleted synced bot
      const third = syncExternalBotsToBotvis(cp, [
        makeExternalBot({ id: "botvis-default", name: "Botvis", isDefault: true }),
        makeExternalBot({
          id: "youtube-ops",
          name: "YouTube 运营升级版",
          role: "Growth",
          instructions: "Updated instructions",
        }),
      ]);
      expect(third).toEqual({ created: 0, updated: 1, deleted: 1, unchanged: 0 });

      expect(cp.store.getBot("youtube-ops")?.name).toBe("YouTube 运营升级版");
      expect(cp.store.getBot("game-dev")).toBeNull();
      // Manual bot and default bot remain untouched
      expect(cp.store.getBot(manualBot.id)?.name).toBe("Manual Bot");
      expect(cp.store.getBot(DEFAULT_BOT_ID)?.name).toBe("Botvis");
    } finally {
      cp.close();
      NodeFS.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("refuses to mass-delete multiple synced bots when a default-only snapshot arrives", () => {
    const tmpDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "botvis-tasks-bot-guard-"));
    const cp = new BotvisControlPlane({ dataDir: tmpDir });
    try {
      syncExternalBotsToBotvis(cp, [
        makeExternalBot({ id: "botvis-default", name: "Botvis", isDefault: true }),
        makeExternalBot({ id: "youtube-ops", name: "YouTube与内容推广运营" }),
        makeExternalBot({ id: "reddit-nurture", name: "reddit养号" }),
      ]);

      const defaultOnly = syncExternalBotsToBotvis(cp, [
        makeExternalBot({ id: "botvis-default", name: "Botvis", isDefault: true }),
      ]);
      expect(defaultOnly).toEqual({ created: 0, updated: 0, deleted: 0, unchanged: 0 });
      expect(cp.store.getBot("youtube-ops")?.name).toBe("YouTube与内容推广运营");
      expect(cp.store.getBot("reddit-nurture")?.name).toBe("reddit养号");
    } finally {
      cp.close();
      NodeFS.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it.effect("replays the latest published snapshot when a listener registers later and unsubscribes on scope exit", () =>
    Effect.gen(function* () {
      const received: Array<number> = [];
      publishExternalBotsSnapshot([
        makeExternalBot({ id: "ob-my-domains", name: "我的域名" }),
      ]);

      yield* Effect.scoped(
        Effect.gen(function* () {
          yield* registerExternalBotSyncListener((bots) => {
            received.push(bots.length);
          });
          // Replayed immediately on registration
          expect(received).toEqual([1]);

          publishExternalBotsSnapshot([
            makeExternalBot({ id: "ob-my-domains", name: "我的域名" }),
            makeExternalBot({ id: "ob-adsense-manager", name: "Google Adsense管理" }),
          ]);
          expect(received).toEqual([1, 2]);
        }),
      );

      // After scope exit, listener is removed and receives no further updates
      publishExternalBotsSnapshot([]);
      expect(received).toEqual([1, 2]);
    }),
  );
});
