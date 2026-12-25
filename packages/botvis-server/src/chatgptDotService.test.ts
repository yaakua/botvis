// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import type { ChatGptDotBinding } from "@botvis/contracts";
import { BotvisProjectionsStore } from "@botvis/execution";
import { describe, expect, it } from "vite-plus/test";
import type {
  ChatGptDotBrowserDriver,
  DotDriverActionResult,
  DotDriverSendInput,
} from "./chatgptDotBrowser.ts";
import { ChatGptDotService } from "./chatgptDotService.ts";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

class FakeDotBrowserDriver implements ChatGptDotBrowserDriver {
  awaiting = new Set<string>();
  open = new Set<string>();
  disconnected: string[] = [];
  cleared: string[] = [];
  prepareCalls: ChatGptDotBinding[] = [];
  verifyCalls: ChatGptDotBinding[] = [];
  sentCalls: DotDriverSendInput[] = [];
  verifyResult: DotDriverActionResult = {
    ok: true,
    boundUrl: "https://chatgpt.com/dots/test-dot-1",
    verifiedEmail: "alice@example.com",
    browserName: "chrome",
  };
  sendHandler: (input: DotDriverSendInput) => Promise<DotDriverActionResult> = async (input) => ({
    ok: true,
    messages: [{ id: `r-${this.sentCalls.length}`, mine: true, text: input.wireText }],
    before: [],
    sentId: `r-${this.sentCalls.length}`,
    activity: null,
    browserName: "chrome",
  });

  async getBrowserAvailability() {
    return {
      managedChromeInstalled: true,
      browserName: "chrome" as const,
      egoBrowserInstalled: false,
    };
  }
  isBrowserOpen(bindingId: string) {
    return this.open.has(bindingId);
  }
  isAwaitingLogin(bindingId: string) {
    return this.awaiting.has(bindingId);
  }
  async prepareLogin(binding: ChatGptDotBinding) {
    this.prepareCalls.push(binding);
    this.open.add(binding.id);
    this.awaiting.add(binding.id);
    return { ok: true, browserName: "chrome" as const };
  }
  async verifyAndBind(binding: ChatGptDotBinding) {
    this.verifyCalls.push(binding);
    if (this.verifyResult.ok) this.awaiting.delete(binding.id);
    return this.verifyResult;
  }
  async sync() {
    return { ok: true, messages: [], activity: null, browserName: "chrome" as const };
  }
  async send(input: DotDriverSendInput) {
    this.sentCalls.push(input);
    return this.sendHandler(input);
  }
  async disconnect(bindingId: string) {
    this.open.delete(bindingId);
    this.awaiting.delete(bindingId);
    this.disconnected.push(bindingId);
  }
  async clearProfileData(binding: ChatGptDotBinding) {
    this.cleared.push(binding.id);
    await NodeFS.promises.rm(binding.profilePath, { recursive: true, force: true });
  }
  async dispose() {
    this.open.clear();
  }
}

describe("ChatGptDotService", () => {
  it("runs prepare -> email-checked verify -> companion bot -> pause -> immutable snapshot handoff -> restart reconciliation -> clearProfile delete", async () => {
    const tmpDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "botvis-dot-svc-"));
    const store = new BotvisProjectionsStore({ dbPath: ":memory:" });
    const driver = new FakeDotBrowserDriver();
    const events: string[] = [];
    const service = new ChatGptDotService({
      dataDir: tmpDir,
      store,
      browserDriver: driver,
      disableBackgroundPolling: true,
      onEvent: (_aggId, type) => events.push(type),
    });

    try {
      // 1. Create and prepare login
      const created = service.createBinding({
        displayName: "Dot Maintenance",
        codexInstanceId: "codex",
        expectedEmail: "alice@example.com",
      });
      const prepared = await service.prepareLogin(created.id);
      expect(prepared.runtime.status).toBe("awaiting_login");

      // Sync and send are blocked while awaiting login.
      await expect(service.enqueueMessage(created.id, { text: "blocked" })).rejects.toThrow();

      // 2. Reject mismatched email during verify
      driver.verifyResult = {
        ok: false,
        error: "Signed-in email does not match paired Codex account.",
      };
      await expect(service.verifyAndBind(created.id)).rejects.toThrow(/does not match/);
      expect(store.getBot(created.companionBotId)).toBeNull();

      // 3. Succeed with matching email -> provisions companion Bot & singleton conversation
      driver.verifyResult = {
        ok: true,
        boundUrl: "https://chatgpt.com/dots/test-dot-1",
        verifiedEmail: "alice@example.com",
        browserName: "chrome",
      };
      const bound = await service.verifyAndBind(created.id);
      expect(bound.enabled).toBe(true);
      expect(bound.dotUrl).toBe("https://chatgpt.com/dots/test-dot-1");
      expect(store.getBot(bound.companionBotId)?.tags).toContain("chatgpt-dot");
      expect(store.inbox.getConversation(bound.companionConversationId)).not.toBeNull();
      expect(events).toContain("bot.updated");

      // 4. Pausing stops queued items without discarding history or binding.
      const firstSendStarted = deferred<void>();
      const releaseFirstSend = deferred<DotDriverActionResult>();
      driver.sendHandler = async (input) => {
        firstSendStarted.resolve();
        if (driver.sentCalls.length === 1) {
          return releaseFirstSend.promise;
        }
        return {
          ok: true,
          messages: [{ id: "r-2", mine: true, text: input.wireText }],
          before: [],
          sentId: "r-2",
        };
      };

      await service.enqueueMessage(bound.id, { text: "first" });
      await service.enqueueMessage(bound.id, { text: "second" });
      await firstSendStarted.promise;

      const paused = await service.setEnabled(bound.id, false);
      expect(paused.enabled).toBe(false);
      expect(driver.disconnected).toContain(bound.id);

      releaseFirstSend.resolve({
        ok: true,
        messages: [{ id: "r-1", mine: true, text: "first" }],
        before: [],
        sentId: "r-1",
      });
      await new Promise<void>((r) => queueMicrotask(() => r()));

      const afterPause = service.getMessages(bound.id);
      const secondMsg = afterPause.find((m) => m.text === "second");
      expect(secondMsg?.deliveryState).toBe("unsent");
      expect(driver.sentCalls).toHaveLength(1);

      // 5. Resume and forward immutable 0600 local snapshot
      await service.setEnabled(bound.id, true);
      const fwd = await service.forwardToBinding(bound.id, {
        sourceTitle: "Release Review",
        sourceSessionId: "thread-abc",
        mode: "local_reference",
        messages: [{ role: "user", text: "Check build status" }],
      });
      expect(fwd.snapshotPath).toBeTruthy();
      expect(NodeFS.existsSync(fwd.snapshotPath!)).toBe(true);
      expect(NodeFS.readFileSync(fwd.snapshotPath!, "utf8")).toContain("Check build status");
      const mode = NodeFS.statSync(fwd.snapshotPath!).mode & 0o777;
      expect(mode).toBe(0o600);

      // 6. Restart reconciliation turns sending -> unconfirmed and queued -> unsent
      const rawKey = `botvis.chatgpt_dot.messages.v1:${bound.id}`;
      const seeded = [
        {
          id: "inflight-1",
          bindingId: bound.id,
          remoteId: null,
          role: "user",
          text: "crash test",
          images: [],
          deliveryState: "sending",
          error: false,
          streaming: false,
          createdAt: "2026-12-25T00:00:00.000Z",
          updatedAt: "2026-12-25T00:00:00.000Z",
        },
        {
          id: "queued-1",
          bindingId: bound.id,
          remoteId: null,
          role: "user",
          text: "queued crash test",
          images: [],
          deliveryState: "queued",
          error: false,
          streaming: false,
          createdAt: "2026-12-25T00:00:00.000Z",
          updatedAt: "2026-12-25T00:00:00.000Z",
        },
      ];
      store.setMeta(rawKey, JSON.stringify(seeded));

      const restarted = new ChatGptDotService({
        dataDir: tmpDir,
        store,
        browserDriver: driver,
        disableBackgroundPolling: true,
      });
      const reconciled = restarted.getMessages(bound.id);
      expect(reconciled.find((m) => m.id === "inflight-1")?.deliveryState).toBe("unconfirmed");
      expect(reconciled.find((m) => m.id === "queued-1")?.deliveryState).toBe("unsent");

      // 7. Delete with clearProfile removes companion Bot and profile dir
      NodeFS.mkdirSync(bound.profilePath, { recursive: true });
      await restarted.deleteBinding(bound.id, { clearProfile: true });
      expect(driver.cleared).toContain(bound.id);
      expect(NodeFS.existsSync(bound.profilePath)).toBe(false);
      expect(store.getBot(bound.companionBotId)).toBeNull();
      restarted.dispose();
    } finally {
      service.dispose();
      store.close();
      NodeFS.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("disconnects prior browser engine and uses switched transport for login and direct verification", async () => {
    const tmpDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "botvis-dot-switch-"));
    const store = new BotvisProjectionsStore({ dbPath: ":memory:" });
    const driver = new FakeDotBrowserDriver();
    const service = new ChatGptDotService({
      dataDir: tmpDir,
      store,
      browserDriver: driver,
      disableBackgroundPolling: true,
    });

    try {
      const created = service.createBinding({
        displayName: "ChatGPT Dot",
        transport: "managed_chrome",
      });

      const preparedManaged = await service.prepareLogin(created.id);
      expect(preparedManaged.runtime.status).toBe("awaiting_login");
      expect(driver.prepareCalls.at(-1)?.transport).toBe("managed_chrome");

      // Switch engine to ego_browser: old driver is disconnected and awaiting_login clears.
      const switched = await service.updateBinding(created.id, { transport: "ego_browser" });
      expect(switched.transport).toBe("ego_browser");
      expect(switched.runtime.status).toBe("unbound");
      expect(driver.disconnected).toContain(created.id);

      // Subsequent prepareLogin uses ego_browser.
      const preparedEgo = await service.prepareLogin(created.id);
      expect(preparedEgo.transport).toBe("ego_browser");
      expect(preparedEgo.runtime.status).toBe("awaiting_login");
      expect(driver.prepareCalls.at(-1)?.transport).toBe("ego_browser");

      // Direct verify after switching back to managed_chrome (already signed in) uses managed_chrome.
      const switchedBack = await service.updateBinding(created.id, { transport: "managed_chrome" });
      expect(switchedBack.runtime.status).toBe("unbound");
      const bound = await service.verifyAndBind(created.id);
      expect(bound.enabled).toBe(true);
      expect(bound.transport).toBe("managed_chrome");
      expect(driver.verifyCalls.at(-1)?.transport).toBe("managed_chrome");
    } finally {
      service.dispose();
      store.close();
      NodeFS.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
