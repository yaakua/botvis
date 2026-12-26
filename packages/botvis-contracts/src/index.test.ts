import { describe, expect, it } from "vite-plus/test";
import {
  BOTVIS_BRAND,
  BOTVIS_CAPABILITY_CODES,
  BOTVIS_EXTENSION_OWNER_ID,
  BOTVIS_HTTP_BASE_PATH,
  BOTVIS_HTTP_ROUTES,
  BOTVIS_RPC_CAPABILITY,
  BOTVIS_RPC_METHODS,
  BOTVIS_RPC_NAMESPACE,
  BOT_ASSET_KINDS,
  BOT_ASSET_STATUSES,
  INBOX_STATUS_RANK,
  SUPERVISOR_TOOL_NAMES,
  isReservedBotvisInternalSecretKey,
  resolveMemoryRecallMode,
} from "./index.ts";

describe("@botvis/contracts", () => {
  it("uses Botvis / botvis.dev branding consistently", () => {
    expect(BOTVIS_BRAND.name).toBe("Botvis");
    expect(BOTVIS_BRAND.domain).toBe("botvis.dev");
    expect(BOTVIS_BRAND.homeDirName).toBe(".botvis");
    expect(BOTVIS_BRAND.backupFormat).toBe("botvis-backup-v1");
    expect(JSON.stringify(BOTVIS_BRAND).toLowerCase()).not.toContain("botvais");
  });

  it("namespaces all RPC methods under botvis.*", () => {
    expect(BOTVIS_RPC_NAMESPACE).toBe("botvis");
    expect(BOTVIS_RPC_CAPABILITY.id).toBe("botvis.rpc.v1");
    const values = Object.values(BOTVIS_RPC_METHODS);
    expect(values.length).toBeGreaterThan(20);
    for (const method of values) {
      expect(method.startsWith("botvis.")).toBe(true);
    }
    expect(new Set(values).size).toBe(values.length);
  });

  it("namespaces all HTTP routes under /api/extensions/botvis.core/*", () => {
    expect(BOTVIS_EXTENSION_OWNER_ID).toBe("botvis.core");
    expect(BOTVIS_HTTP_BASE_PATH).toBe("/api/extensions/botvis.core");
    const routes = Object.values(BOTVIS_HTTP_ROUTES);
    expect(routes.length).toBeGreaterThan(20);
    for (const route of routes) {
      expect(route.startsWith("/api/extensions/botvis.core/")).toBe(true);
    }
    expect(new Set(routes).size).toBe(routes.length);
    expect(BOTVIS_HTTP_ROUTES.conversationEnsureThread).toBe(
      "/api/extensions/botvis.core/conversations/:conversationId/ensure-thread",
    );
    expect(BOTVIS_HTTP_ROUTES.threadContext).toBe(
      "/api/extensions/botvis.core/threads/:threadId/context",
    );
    expect(BOTVIS_HTTP_ROUTES.threadDispatchMention).toBe(
      "/api/extensions/botvis.core/threads/:threadId/dispatch-mention",
    );
    expect(BOTVIS_HTTP_ROUTES.threadProjectAction).toBe(
      "/api/extensions/botvis.core/threads/:threadId/project-action",
    );
  });

  it("exposes all 9 canonical Supervisor tools and strict Inbox status ordering", () => {
    expect(SUPERVISOR_TOOL_NAMES).toEqual([
      "project_search",
      "project_get",
      "project_health",
      "project_sessions",
      "task_route",
      "task_create_child",
      "bot_delegate",
      "run_status",
      "usage_summary",
    ]);
    expect(INBOX_STATUS_RANK.needs_user).toBeLessThan(INBOX_STATUS_RANK.approval);
    expect(INBOX_STATUS_RANK.approval).toBeLessThan(INBOX_STATUS_RANK.blocked);
    expect(INBOX_STATUS_RANK.blocked).toBeLessThan(INBOX_STATUS_RANK.failed);
    expect(INBOX_STATUS_RANK.failed).toBeLessThan(INBOX_STATUS_RANK.in_progress);
    expect(INBOX_STATUS_RANK.in_progress).toBeLessThan(INBOX_STATUS_RANK.done);
  });

  it("defines gateway capability slots, Asset Hub enums, and internal vault secret isolation", () => {
    expect(BOTVIS_CAPABILITY_CODES).toEqual([
      "image.generate",
      "video.generate",
      "video.parse",
      "audio.vocal_separate",
      "audio.tts",
      "audio.voice_clone",
      "audio.asr",
      "audio.sfx",
      "model.standard",
      "ecommerce.white_background",
      "ecommerce.pose_change",
    ]);
    expect(BOT_ASSET_KINDS).toContain("image");
    expect(BOT_ASSET_KINDS).toContain("video");
    expect(BOT_ASSET_KINDS).toContain("audio");
    expect(BOT_ASSET_KINDS).toContain("document");
    expect(BOT_ASSET_KINDS).toContain("copy");
    expect(BOT_ASSET_KINDS).toContain("markdown");
    expect(BOT_ASSET_STATUSES).toEqual(["draft", "starred", "approved"]);
    expect(isReservedBotvisInternalSecretKey("botvis/gateway/access_token")).toBe(true);
    expect(isReservedBotvisInternalSecretKey("secret://botvis/byok/image.generate/api_key")).toBe(
      true,
    );
    expect(isReservedBotvisInternalSecretKey("botvis/gettoken/api_key")).toBe(true);
    expect(isReservedBotvisInternalSecretKey("user/openai/key")).toBe(false);
  });

  it("defaults auto recallMode to on_demand and only inlines locked constraints or explicit always", () => {
    expect(resolveMemoryRecallMode({})).toBe("on_demand");
    expect(resolveMemoryRecallMode({ category: "fact", recallMode: "auto" })).toBe("on_demand");
    expect(resolveMemoryRecallMode({ category: "lesson", recallMode: "auto" })).toBe("on_demand");
    expect(resolveMemoryRecallMode({ category: "preference", recallMode: "auto" })).toBe(
      "on_demand",
    );
    expect(resolveMemoryRecallMode({ category: "constraint", recallMode: "auto" })).toBe(
      "on_demand",
    );
    expect(
      resolveMemoryRecallMode({ category: "fact", userLocked: true, recallMode: "auto" }),
    ).toBe("on_demand");
    expect(
      resolveMemoryRecallMode({ category: "preference", userLocked: true, recallMode: "auto" }),
    ).toBe("on_demand");
    expect(resolveMemoryRecallMode({ category: "fact", recallMode: "always" })).toBe("always");
    expect(
      resolveMemoryRecallMode({ category: "constraint", userLocked: true, recallMode: "auto" }),
    ).toBe("always");
    expect(
      resolveMemoryRecallMode({
        category: "constraint",
        userLocked: true,
        recallMode: "on_demand",
      }),
    ).toBe("always");
  });
});
