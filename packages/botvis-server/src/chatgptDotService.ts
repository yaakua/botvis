// @effect-diagnostics nodeBuiltinImport:off globalDate:off globalTimers:off
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import type {
  BotProfile,
  ChatGptDotBinding,
  ChatGptDotBindingWithRuntime,
  ChatGptDotBrowserAvailability,
  ChatGptDotConnectionStatus,
  ChatGptDotDeliveryMode,
  ChatGptDotMessage,
  ChatGptDotMessageImage,
  ChatGptDotRuntimeState,
  ChatGptDotTransport,
  CreateChatGptDotBindingInput,
  ForwardToChatGptDotInput,
  ForwardToChatGptDotResult,
  SendChatGptDotImagePayload,
  SendChatGptDotMessageInput,
  UpdateChatGptDotBindingInput,
} from "@botvis/contracts";
import type { BotvisProjectionsStore } from "@botvis/execution";
import {
  CompositeChatGptDotBrowserDriver,
  type ChatGptDotBrowserDriver,
} from "./chatgptDotBrowser.ts";
import {
  buildDotForwardPayload,
  buildDotForwardSnapshotMessage,
  canBindChatGptDot,
  CHATGPT_DOT_MAX_IMAGE_BYTES,
  CHATGPT_DOT_MAX_IMAGES,
  encodeDotLocalImagesWire,
  hashChatGptEmail,
  isValidChatGptDotUrl,
  isValidDotLocalImageName,
  mergeDotWebMessages,
  normalizeChatGptEmail,
  pickSafeBindingDisplayName,
  reconcileDotMessagesOnStartup,
} from "./chatgptDotProtocol.ts";
import { ConflictError, NotFoundError, ValidationError } from "./errors.ts";

const META_BINDINGS_KEY = "botvis.chatgpt_dot.bindings.v1";
const META_MESSAGES_PREFIX = "botvis.chatgpt_dot.messages.v1:";
const ACTIVE_SYNC_INTERVAL_MS = 1_500;
const IDLE_SYNC_INTERVAL_MS = 6_000;

export const CHATGPT_DOT_BOT_ID_PREFIX = "bot-chatgpt-dot-";
export const CHATGPT_DOT_CONV_ID_PREFIX = "conv-chatgpt-dot-";

export interface ChatGptDotServiceOptions {
  readonly dataDir: string;
  readonly store: BotvisProjectionsStore;
  readonly browserDriver?: ChatGptDotBrowserDriver | undefined;
  readonly now?: (() => Date) | undefined;
  readonly disableBackgroundPolling?: boolean | undefined;
  readonly onEvent?:
    | ((aggregateId: string, eventType: string, payload: Record<string, unknown>) => void)
    | undefined;
}

interface BindingRuntimeInternal {
  connected: boolean;
  syncing: boolean;
  sending: boolean;
  activity: string | null;
  lastSyncAt: string | null;
  lastError: string | null;
  awaitingReply: boolean;
  initialized: boolean;
  seenIds: Set<string>;
  queue: string[];
  lastPollAtMs: number;
  browserName: "chrome" | "msedge" | null;
}

function detectImageExtension(
  bytes: Buffer,
  fallbackMime: string,
): { ext: string; mime: string } | null {
  if (
    bytes.length >= 8 &&
    bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
  ) {
    return { ext: "png", mime: "image/png" };
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return { ext: "jpg", mime: "image/jpeg" };
  }
  if (
    bytes.length >= 12 &&
    bytes.subarray(0, 4).toString("ascii") === "RIFF" &&
    bytes.subarray(8, 12).toString("ascii") === "WEBP"
  ) {
    return { ext: "webp", mime: "image/webp" };
  }
  if (
    bytes.length >= 6 &&
    (bytes.subarray(0, 6).toString("ascii") === "GIF87a" ||
      bytes.subarray(0, 6).toString("ascii") === "GIF89a")
  ) {
    return { ext: "gif", mime: "image/gif" };
  }
  const cleanMime = fallbackMime.trim().toLowerCase();
  if (cleanMime === "image/png") return { ext: "png", mime: "image/png" };
  if (cleanMime === "image/jpeg" || cleanMime === "image/jpg")
    return { ext: "jpg", mime: "image/jpeg" };
  if (cleanMime === "image/webp") return { ext: "webp", mime: "image/webp" };
  if (cleanMime === "image/gif") return { ext: "gif", mime: "image/gif" };
  return null;
}

function sanitizeDataUrlBase64(raw: string): string {
  const trimmed = raw.trim();
  const commaIdx = trimmed.indexOf(",");
  if (trimmed.startsWith("data:") && commaIdx !== -1) {
    return trimmed.slice(commaIdx + 1);
  }
  return trimmed;
}

function normalizeTransport(raw: unknown): ChatGptDotTransport {
  return raw === "ego_browser" ? "ego_browser" : "managed_chrome";
}

function normalizeDeliveryMode(raw: unknown): ChatGptDotDeliveryMode {
  return raw === "inline_text" ? "inline_text" : "local_reference";
}

export class ChatGptDotService {
  readonly rootDir: string;
  readonly profilesDir: string;
  readonly imagesDir: string;
  readonly handoffsDir: string;
  private readonly store: BotvisProjectionsStore;
  private readonly browserDriver: ChatGptDotBrowserDriver;
  private readonly now: () => Date;
  private readonly disableBackgroundPolling: boolean;
  private readonly onEvent?: ChatGptDotServiceOptions["onEvent"];

  private bindings = new Map<string, ChatGptDotBinding>();
  private messages = new Map<string, ChatGptDotMessage[]>();
  private runtime = new Map<string, BindingRuntimeInternal>();
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private disposed = false;

  constructor(options: ChatGptDotServiceOptions) {
    this.rootDir = NodePath.join(options.dataDir, "chatgpt-dot");
    this.profilesDir = NodePath.join(this.rootDir, "profiles");
    this.imagesDir = NodePath.join(this.rootDir, "images");
    this.handoffsDir = NodePath.join(this.rootDir, "handoffs");
    this.store = options.store;
    this.browserDriver =
      options.browserDriver ?? new CompositeChatGptDotBrowserDriver(this.profilesDir);
    this.now = options.now ?? (() => new Date());
    this.disableBackgroundPolling = options.disableBackgroundPolling === true;
    this.onEvent = options.onEvent;

    this.loadFromStore();
    this.reconcilePollingTimer();
  }

  private nowIso(): string {
    return this.now().toISOString();
  }

  private emit(bindingId: string, eventType: string, payload: Record<string, unknown> = {}): void {
    this.onEvent?.(bindingId, eventType, { bindingId, ...payload });
  }

  private getOrCreateRuntime(bindingId: string): BindingRuntimeInternal {
    let state = this.runtime.get(bindingId);
    if (!state) {
      state = {
        connected: false,
        syncing: false,
        sending: false,
        activity: null,
        lastSyncAt: null,
        lastError: null,
        awaitingReply: false,
        initialized: false,
        seenIds: new Set<string>(),
        queue: [],
        lastPollAtMs: 0,
        browserName: null,
      };
      this.runtime.set(bindingId, state);
    }
    return state;
  }

  private loadFromStore(): void {
    const raw = this.store.getMeta(META_BINDINGS_KEY);
    if (!raw) return;
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (!Array.isArray(parsed)) return;
      for (const item of parsed) {
        if (!item || typeof item !== "object") continue;
        const binding = item as ChatGptDotBinding;
        if (!binding.id || !binding.profileId || !binding.profilePath) continue;
        this.bindings.set(binding.id, binding);
        const rt = this.getOrCreateRuntime(binding.id);
        const rawMsgs = this.store.getMeta(`${META_MESSAGES_PREFIX}${binding.id}`);
        if (rawMsgs) {
          try {
            const parsedMsgs = JSON.parse(rawMsgs) as unknown;
            if (Array.isArray(parsedMsgs)) {
              const reconciled = reconcileDotMessagesOnStartup(parsedMsgs as ChatGptDotMessage[]);
              this.messages.set(binding.id, reconciled.messages);
              for (const m of reconciled.messages) {
                if (m.remoteId?.startsWith("web:")) {
                  rt.seenIds.add(m.remoteId.slice(4));
                }
              }
              if (reconciled.changed) {
                this.persistMessages(binding.id);
              }
            }
          } catch {
            this.messages.set(binding.id, []);
          }
        } else {
          this.messages.set(binding.id, []);
        }
      }
    } catch {
      // Ignore malformed stored bindings
    }
  }

  private persistBindings(): void {
    this.store.setMeta(META_BINDINGS_KEY, JSON.stringify(Array.from(this.bindings.values())));
  }

  private persistMessages(bindingId: string): void {
    const list = this.messages.get(bindingId) ?? [];
    this.store.setMeta(`${META_MESSAGES_PREFIX}${bindingId}`, JSON.stringify(list));
  }

  private resolveStatus(
    binding: ChatGptDotBinding,
    rt: BindingRuntimeInternal,
  ): ChatGptDotConnectionStatus {
    if (this.browserDriver.isAwaitingLogin(binding.id)) return "awaiting_login";
    if (!binding.dotUrl) return "unbound";
    if (!binding.enabled) return "paused";
    if (rt.connected) return "connected";
    if (rt.lastError) return "error";
    return "connecting";
  }

  private toRuntimeState(binding: ChatGptDotBinding): ChatGptDotRuntimeState {
    const rt = this.getOrCreateRuntime(binding.id);
    const awaitingLogin = this.browserDriver.isAwaitingLogin(binding.id);
    return {
      status: this.resolveStatus(binding, rt),
      connected: rt.connected && binding.enabled && Boolean(binding.dotUrl),
      awaitingLogin,
      syncing: rt.syncing,
      sending: rt.sending,
      activity: rt.activity ?? (rt.awaitingReply ? "已发送，等待 Dot 回复…" : null),
      lastSyncAt: rt.lastSyncAt,
      lastError: rt.lastError,
      queuedCount: rt.queue.length,
      browserOpen: this.browserDriver.isBrowserOpen(binding.id),
      browserName: rt.browserName,
    };
  }

  private toView(binding: ChatGptDotBinding): ChatGptDotBindingWithRuntime {
    return { ...binding, runtime: this.toRuntimeState(binding) };
  }

  private requireBinding(bindingId: string): ChatGptDotBinding {
    const binding = this.bindings.get(bindingId);
    if (!binding) {
      throw new NotFoundError(`ChatGPT Dot binding "${bindingId}" not found`);
    }
    return binding;
  }

  private bindingImageDir(bindingId: string): string {
    return NodePath.join(this.imagesDir, bindingId);
  }

  private ensureCompanionBot(binding: ChatGptDotBinding): void {
    if (!binding.dotUrl) return;
    const nowIso = this.nowIso();
    const displayName = pickSafeBindingDisplayName(binding);
    const tags = [
      "chatgpt-dot",
      "companion",
      `chatgpt-dot-binding:${binding.id}`,
      ...(binding.codexInstanceId ? [`codex:${binding.codexInstanceId}`] : []),
    ];
    const existingBot = this.store.getBot(binding.companionBotId);
    const botProfile: BotProfile = {
      ...existingBot,
      id: binding.companionBotId,
      name: displayName,
      enabled: true,
      role: existingBot?.role ?? "domain",
      avatar: existingBot?.avatar ?? null,
      description: binding.verifiedEmail
        ? `ChatGPT Dot 网页伴生助手（${binding.verifiedEmail} · 独立额度）`
        : "ChatGPT Dot 网页伴生助手（独立额度）",
      tags,
      capabilities: existingBot?.capabilities ?? ["chat", "handoff"],
      projectScope: existingBot?.projectScope ?? { mode: "all" },
      memoryPolicy: existingBot?.memoryPolicy ?? {
        autoRecordRoutineFacts: false,
        confirmOnConflictUpdate: true,
        confirmOnForget: true,
        confirmOnCrossProjectPromote: true,
      },
      createdAt: existingBot?.createdAt ?? nowIso,
      updatedAt: nowIso,
    };
    this.store.saveBot(botProfile);
    this.store.inbox.createConversation({
      id: binding.companionConversationId,
      botId: binding.companionBotId,
      title: displayName,
      scope: "bot",
      projectId: null,
      createdAt: existingBot?.createdAt ?? nowIso,
      updatedAt: nowIso,
    });
  }

  private reconcilePollingTimer(): void {
    if (this.disableBackgroundPolling || this.disposed) return;
    const hasActive = Array.from(this.bindings.values()).some(
      (b) => b.enabled && Boolean(b.dotUrl) && !this.browserDriver.isAwaitingLogin(b.id),
    );
    if (hasActive && !this.pollTimer) {
      this.pollTimer = setInterval(() => {
        void this.pollTick();
      }, ACTIVE_SYNC_INTERVAL_MS);
      this.pollTimer.unref?.();
    } else if (!hasActive && this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
  }

  private async pollTick(): Promise<void> {
    if (this.disposed) return;
    const nowMs = this.now().getTime();
    for (const binding of this.bindings.values()) {
      if (!binding.enabled || !binding.dotUrl) continue;
      if (this.browserDriver.isAwaitingLogin(binding.id)) continue;
      const rt = this.getOrCreateRuntime(binding.id);
      if (rt.syncing || rt.sending) continue;
      const interval =
        rt.awaitingReply || rt.activity ? ACTIVE_SYNC_INTERVAL_MS : IDLE_SYNC_INTERVAL_MS;
      if (nowMs - rt.lastPollAtMs < interval) continue;
      rt.lastPollAtMs = nowMs;
      await this.syncBinding(binding.id).catch(() => undefined);
    }
  }

  async getBrowserAvailability(): Promise<ChatGptDotBrowserAvailability> {
    return this.browserDriver.getBrowserAvailability();
  }

  listBindings(): ChatGptDotBindingWithRuntime[] {
    return Array.from(this.bindings.values()).map((b) => this.toView(b));
  }

  getBinding(bindingId: string): ChatGptDotBindingWithRuntime {
    return this.toView(this.requireBinding(bindingId));
  }

  findBindingByCodexInstanceId(instanceId: string): ChatGptDotBindingWithRuntime | null {
    for (const b of this.bindings.values()) {
      if (b.codexInstanceId === instanceId) return this.toView(b);
    }
    return null;
  }

  getMessages(bindingId: string): ChatGptDotMessage[] {
    this.requireBinding(bindingId);
    return (this.messages.get(bindingId) ?? []).map((m) => ({ ...m, images: [...m.images] }));
  }

  createBinding(input: CreateChatGptDotBindingInput): ChatGptDotBindingWithRuntime {
    const codexInstanceId = input.codexInstanceId?.trim() || null;
    const expectedEmail = normalizeChatGptEmail(input.expectedEmail);
    const accountHash = expectedEmail ? hashChatGptEmail(expectedEmail) : null;
    const bindingId = `dot_${NodeCrypto.randomBytes(6).toString("hex")}`;
    const profileId = `chatgpt-dot-${bindingId}`;
    const profilePath = NodePath.join(this.profilesDir, profileId);
    const check = canBindChatGptDot(
      {
        id: bindingId,
        profileId,
        dotUrl: null,
        codexInstanceId,
        accountHash,
      },
      Array.from(this.bindings.values()),
    );
    if (!check.ok) {
      throw new ConflictError(check.reason ?? "Cannot create duplicate ChatGPT Dot binding.");
    }
    const nowIso = this.nowIso();
    const displayName =
      input.displayName?.trim() ||
      (expectedEmail ? `ChatGPT Dot (${expectedEmail})` : "ChatGPT Dot");
    const binding: ChatGptDotBinding = {
      id: bindingId,
      displayName,
      enabled: false,
      transport: normalizeTransport(input.transport),
      deliveryMode: normalizeDeliveryMode(input.deliveryMode),
      profileId,
      profilePath,
      dotUrl: null,
      codexInstanceId,
      expectedEmail,
      verifiedEmail: null,
      accountHash,
      companionBotId: `${CHATGPT_DOT_BOT_ID_PREFIX}${bindingId}`,
      companionConversationId: `${CHATGPT_DOT_CONV_ID_PREFIX}${bindingId}`,
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    this.bindings.set(bindingId, binding);
    this.messages.set(bindingId, []);
    this.getOrCreateRuntime(bindingId);
    this.persistBindings();
    this.persistMessages(bindingId);
    this.emit(bindingId, "chatgpt_dot.updated", { binding: this.toView(binding) });
    return this.toView(binding);
  }

  async updateBinding(
    bindingId: string,
    patch: UpdateChatGptDotBindingInput,
  ): Promise<ChatGptDotBindingWithRuntime> {
    const existing = this.requireBinding(bindingId);
    const nextTransport = patch.transport
      ? normalizeTransport(patch.transport)
      : existing.transport;
    const transportChanged = nextTransport !== existing.transport;
    const next: ChatGptDotBinding = {
      ...existing,
      displayName: patch.displayName?.trim() || existing.displayName,
      transport: nextTransport,
      deliveryMode: patch.deliveryMode
        ? normalizeDeliveryMode(patch.deliveryMode)
        : existing.deliveryMode,
      updatedAt: this.nowIso(),
    };
    this.bindings.set(bindingId, next);
    this.persistBindings();
    if (transportChanged) {
      const rt = this.getOrCreateRuntime(bindingId);
      rt.connected = false;
      rt.browserName = null;
      rt.lastError = null;
      rt.activity = null;
      rt.awaitingReply = false;
      await this.browserDriver.disconnect(bindingId).catch(() => undefined);
      this.reconcilePollingTimer();
    }
    if (next.dotUrl) {
      this.ensureCompanionBot(next);
    }
    const view = this.toView(next);
    this.emit(bindingId, "chatgpt_dot.updated", { binding: view });
    return view;
  }

  async deleteBinding(
    bindingId: string,
    options?: { readonly clearProfile?: boolean | undefined },
  ): Promise<{ readonly ok: true; readonly deletedId: string }> {
    const binding = this.requireBinding(bindingId);
    const rt = this.getOrCreateRuntime(bindingId);
    rt.queue = [];
    if (options?.clearProfile) {
      await this.browserDriver.clearProfileData(binding).catch(() => undefined);
      await NodeFSP.rm(this.bindingImageDir(bindingId), { recursive: true, force: true }).catch(
        () => undefined,
      );
    } else {
      await this.browserDriver.disconnect(bindingId).catch(() => undefined);
    }
    this.bindings.delete(bindingId);
    this.messages.delete(bindingId);
    this.runtime.delete(bindingId);
    this.persistBindings();
    this.store.setMeta(`${META_MESSAGES_PREFIX}${bindingId}`, "[]");
    this.store.deleteBot(binding.companionBotId);
    this.reconcilePollingTimer();
    this.emit(bindingId, "chatgpt_dot.deleted", { deletedId: bindingId });
    this.emit(binding.companionBotId, "bot.deleted", { deletedId: binding.companionBotId });
    return { ok: true, deletedId: bindingId };
  }

  async prepareLogin(bindingId: string): Promise<ChatGptDotBindingWithRuntime> {
    const binding = this.requireBinding(bindingId);
    const rt = this.getOrCreateRuntime(bindingId);
    rt.lastError = null;
    const res = await this.browserDriver.prepareLogin(binding);
    if (!res.ok) {
      rt.lastError = res.error ?? "Failed to open login browser window.";
    } else if (res.browserName) {
      rt.browserName = res.browserName;
    }
    this.reconcilePollingTimer();
    const view = this.toView(binding);
    this.emit(bindingId, "chatgpt_dot.updated", { binding: view });
    return view;
  }

  async verifyAndBind(bindingId: string): Promise<ChatGptDotBindingWithRuntime> {
    const binding = this.requireBinding(bindingId);
    const rt = this.getOrCreateRuntime(bindingId);
    rt.lastError = null;
    const res = await this.browserDriver.verifyAndBind(binding);
    if (!res.ok || !res.boundUrl || !isValidChatGptDotUrl(res.boundUrl)) {
      rt.lastError = res.error ?? "Could not verify ChatGPT Dot binding.";
      const view = this.toView(binding);
      this.emit(bindingId, "chatgpt_dot.updated", { binding: view });
      throw new ValidationError(rt.lastError);
    }
    const verifiedEmail = normalizeChatGptEmail(res.verifiedEmail);
    const accountHash = verifiedEmail ? hashChatGptEmail(verifiedEmail) : binding.accountHash;
    const check = canBindChatGptDot(
      {
        id: binding.id,
        profileId: binding.profileId,
        dotUrl: res.boundUrl,
        codexInstanceId: binding.codexInstanceId,
        accountHash,
      },
      Array.from(this.bindings.values()),
    );
    if (!check.ok) {
      rt.lastError = check.reason ?? "Binding conflict detected.";
      this.emit(bindingId, "chatgpt_dot.updated", { binding: this.toView(binding) });
      throw new ConflictError(rt.lastError);
    }
    const updated: ChatGptDotBinding = {
      ...binding,
      dotUrl: res.boundUrl,
      verifiedEmail: verifiedEmail ?? binding.verifiedEmail,
      accountHash,
      enabled: true,
      displayName:
        binding.displayName === "ChatGPT Dot" && verifiedEmail
          ? `ChatGPT Dot (${verifiedEmail})`
          : binding.displayName,
      updatedAt: this.nowIso(),
    };
    this.bindings.set(bindingId, updated);
    if (res.browserName) rt.browserName = res.browserName;
    rt.connected = true;
    rt.lastError = null;
    this.persistBindings();
    this.ensureCompanionBot(updated);
    this.reconcilePollingTimer();
    const view = this.toView(updated);
    this.emit(bindingId, "chatgpt_dot.updated", { binding: view });
    this.emit(updated.companionBotId, "bot.updated", { botId: updated.companionBotId });
    void this.syncBinding(bindingId).catch(() => undefined);
    return view;
  }

  async setEnabled(bindingId: string, enabled: boolean): Promise<ChatGptDotBindingWithRuntime> {
    const binding = this.requireBinding(bindingId);
    if (enabled && !binding.dotUrl) {
      throw new ValidationError("Verify and bind this ChatGPT Dot before enabling it.");
    }
    const rt = this.getOrCreateRuntime(bindingId);
    const updated: ChatGptDotBinding = { ...binding, enabled, updatedAt: this.nowIso() };
    this.bindings.set(bindingId, updated);
    this.persistBindings();
    rt.lastError = null;

    if (!enabled) {
      rt.connected = false;
      rt.activity = null;
      rt.awaitingReply = false;
      const queuedSet = new Set(rt.queue);
      rt.queue = [];
      if (queuedSet.size > 0) {
        const current = this.messages.get(bindingId) ?? [];
        const next = current.map((m) =>
          queuedSet.has(m.id) ? { ...m, deliveryState: "unsent" as const } : m,
        );
        this.messages.set(bindingId, next);
        this.persistMessages(bindingId);
      }
      await this.browserDriver.disconnect(bindingId).catch(() => undefined);
    } else {
      this.ensureCompanionBot(updated);
    }

    this.reconcilePollingTimer();
    const view = this.toView(updated);
    this.emit(bindingId, "chatgpt_dot.updated", { binding: view });
    return view;
  }

  async syncBinding(bindingId: string): Promise<{
    readonly binding: ChatGptDotBindingWithRuntime;
    readonly messages: ChatGptDotMessage[];
  }> {
    const binding = this.requireBinding(bindingId);
    const rt = this.getOrCreateRuntime(bindingId);
    if (!binding.enabled || !binding.dotUrl || rt.syncing || rt.sending) {
      return { binding: this.toView(binding), messages: this.getMessages(bindingId) };
    }
    if (this.browserDriver.isAwaitingLogin(bindingId)) {
      return { binding: this.toView(binding), messages: this.getMessages(bindingId) };
    }

    rt.syncing = true;
    try {
      const res = await this.browserDriver.sync(binding);
      const current = this.bindings.get(bindingId);
      if (!current || !current.enabled) {
        return { binding: this.toView(current ?? binding), messages: this.getMessages(bindingId) };
      }
      if (res.browserName) rt.browserName = res.browserName;
      if (res.ok) {
        rt.connected = true;
        rt.lastError = null;
        rt.lastSyncAt = this.nowIso();
        const existing = this.messages.get(bindingId) ?? [];
        const merged = mergeDotWebMessages({
          bindingId,
          existing,
          incoming: res.messages ?? [],
          seenIds: rt.seenIds,
          initialized: rt.initialized,
          streaming: Boolean(res.activity),
          nowIso: this.nowIso(),
          hasLocalImage: (name) =>
            isValidDotLocalImageName(name) &&
            NodeFS.existsSync(NodePath.join(this.bindingImageDir(bindingId), name)),
        });
        rt.initialized = true;
        rt.seenIds = merged.seenIds;
        if (merged.sawAssistantReply) {
          rt.awaitingReply = false;
        }
        rt.activity = res.activity ?? null;
        if (merged.changed) {
          this.messages.set(bindingId, merged.messages);
          this.persistMessages(bindingId);
          this.emit(bindingId, "chatgpt_dot.messages_updated", { bindingId });
        } else {
          this.emit(bindingId, "chatgpt_dot.updated", { binding: this.toView(current) });
        }
      } else {
        rt.connected = false;
        rt.lastError = res.error ?? "Failed to sync ChatGPT Dot web page.";
        this.emit(bindingId, "chatgpt_dot.updated", { binding: this.toView(current) });
      }
      return { binding: this.toView(current), messages: this.getMessages(bindingId) };
    } finally {
      rt.syncing = false;
    }
  }

  private async storeInboundImages(
    bindingId: string,
    payloads: ReadonlyArray<SendChatGptDotImagePayload> | undefined,
  ): Promise<{ readonly images: ChatGptDotMessageImage[]; readonly paths: string[] }> {
    if (!payloads || payloads.length === 0) return { images: [], paths: [] };
    if (payloads.length > CHATGPT_DOT_MAX_IMAGES) {
      throw new ValidationError(`At most ${CHATGPT_DOT_MAX_IMAGES} images per message.`);
    }
    const dir = this.bindingImageDir(bindingId);
    await NodeFSP.mkdir(dir, { recursive: true, mode: 0o700 });
    const images: ChatGptDotMessageImage[] = [];
    const paths: string[] = [];
    for (const item of payloads) {
      const b64 = sanitizeDataUrlBase64(item.dataBase64);
      const bytes = Buffer.from(b64, "base64");
      if (bytes.length === 0 || bytes.length > CHATGPT_DOT_MAX_IMAGE_BYTES) {
        throw new ValidationError("Image must be non-empty and at most 20 MB.");
      }
      const detected = detectImageExtension(bytes, item.mimeType);
      if (!detected) {
        throw new ValidationError("Unsupported image format. Use PNG, JPEG, WebP, or GIF.");
      }
      const filename = `${NodeCrypto.randomUUID()}.${detected.ext}`;
      const fullPath = NodePath.join(dir, filename);
      await NodeFSP.writeFile(fullPath, bytes, { mode: 0o600 });
      images.push({ name: filename, mimeType: detected.mime, sizeBytes: bytes.length });
      paths.push(fullPath);
    }
    return { images, paths };
  }

  async enqueueMessage(
    bindingId: string,
    input: SendChatGptDotMessageInput,
  ): Promise<{
    readonly binding: ChatGptDotBindingWithRuntime;
    readonly message: ChatGptDotMessage;
  }> {
    const binding = this.requireBinding(bindingId);
    if (!binding.dotUrl) {
      throw new ValidationError("Verify and bind this ChatGPT Dot before sending messages.");
    }
    if (!binding.enabled) {
      throw new ValidationError("This ChatGPT Dot is paused. Resume it in settings to send.");
    }
    if (this.browserDriver.isAwaitingLogin(bindingId)) {
      throw new ValidationError("Finish signing in and verify binding before sending.");
    }
    const text = (input.text ?? "").trim();
    const stored = await this.storeInboundImages(bindingId, input.images);
    if (!text && stored.images.length === 0) {
      throw new ValidationError("Message text or at least one image is required.");
    }

    const nowIso = this.nowIso();
    const message: ChatGptDotMessage = {
      id: `dotmsg_${NodeCrypto.randomUUID()}`,
      bindingId,
      remoteId: null,
      role: "user",
      text,
      images: stored.images,
      deliveryState: "queued",
      error: false,
      streaming: false,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    const current = this.messages.get(bindingId) ?? [];
    current.push(message);
    this.messages.set(bindingId, current);
    this.persistMessages(bindingId);

    const rt = this.getOrCreateRuntime(bindingId);
    rt.lastError = null;
    rt.queue.push(message.id);
    this.emit(bindingId, "chatgpt_dot.messages_updated", { bindingId });
    this.kickDrain(bindingId);
    return { binding: this.toView(binding), message };
  }

  private kickDrain(bindingId: string): void {
    const rt = this.getOrCreateRuntime(bindingId);
    if (rt.sending) return;
    rt.sending = true;
    void this.drainQueue(bindingId).finally(() => {
      rt.sending = false;
      const b = this.bindings.get(bindingId);
      if (b) {
        this.emit(bindingId, "chatgpt_dot.updated", { binding: this.toView(b) });
      }
    });
  }

  private async drainQueue(bindingId: string): Promise<void> {
    const rt = this.getOrCreateRuntime(bindingId);
    while (rt.queue.length > 0 && !this.disposed) {
      const binding = this.bindings.get(bindingId);
      if (!binding || !binding.enabled || !binding.dotUrl) {
        rt.queue = [];
        break;
      }
      const msgId = rt.queue.shift()!;
      const list = this.messages.get(bindingId) ?? [];
      const idx = list.findIndex((m) => m.id === msgId);
      if (idx === -1) continue;
      const msg = list[idx]!;

      list[idx] = { ...msg, deliveryState: "sending", updatedAt: this.nowIso() };
      this.messages.set(bindingId, list);
      this.persistMessages(bindingId);
      this.emit(bindingId, "chatgpt_dot.messages_updated", { bindingId });

      const imageDir = this.bindingImageDir(bindingId);
      const imageNames = msg.images.map((i) => i.name);
      const localImagePaths = imageNames.map((name) => NodePath.join(imageDir, name));
      const useLocalRef = binding.deliveryMode === "local_reference";
      const wireText =
        useLocalRef && imageNames.length > 0
          ? encodeDotLocalImagesWire({ text: msg.text, imageNames, imageDir })
          : msg.text;

      const res = await this.browserDriver.send({
        binding,
        wireText,
        localImagePaths,
        uploadInlineImages: !useLocalRef && localImagePaths.length > 0,
      });

      const latestList = this.messages.get(bindingId) ?? [];
      if (res.browserName) rt.browserName = res.browserName;

      if (res.ok && res.sentId) {
        rt.connected = true;
        rt.lastError = null;
        rt.awaitingReply = true;
        rt.lastSyncAt = this.nowIso();
        const merged = mergeDotWebMessages({
          bindingId,
          existing: latestList,
          incoming: res.messages ?? [],
          seenIds: rt.seenIds,
          initialized: rt.initialized,
          initialIds: res.before,
          sentLocalId: msg.id,
          sentRemoteId: res.sentId,
          streaming: Boolean(res.activity),
          nowIso: this.nowIso(),
          hasLocalImage: (name) =>
            isValidDotLocalImageName(name) && NodeFS.existsSync(NodePath.join(imageDir, name)),
        });
        rt.initialized = true;
        rt.seenIds = merged.seenIds;
        if (merged.sawAssistantReply) rt.awaitingReply = false;
        rt.activity = res.activity ?? null;
        this.messages.set(bindingId, merged.messages);
        this.persistMessages(bindingId);
        this.emit(bindingId, "chatgpt_dot.messages_updated", { bindingId });
      } else {
        // Never silently retry an unconfirmed send; preserve remaining queue as unsent.
        const reason =
          res.error ?? "Web send was not confirmed. Check chatgpt.com directly before resending.";
        rt.connected = res.ok;
        rt.lastError = reason;
        const remainingIds = new Set(rt.queue);
        const remainingCount = remainingIds.size;
        rt.queue = [];
        const updated = latestList.map((m) => {
          if (m.id === msg.id) {
            return { ...m, deliveryState: "unconfirmed" as const, updatedAt: this.nowIso() };
          }
          if (remainingIds.has(m.id)) {
            return { ...m, deliveryState: "unsent" as const, updatedAt: this.nowIso() };
          }
          return m;
        });
        updated.push({
          id: `dotmsg_${NodeCrypto.randomUUID()}`,
          bindingId,
          remoteId: null,
          role: "system",
          text:
            remainingCount > 0
              ? `${reason} 后续 ${remainingCount} 条消息未发送，已保留在本地。`
              : reason,
          images: [],
          deliveryState: null,
          error: true,
          streaming: false,
          createdAt: this.nowIso(),
          updatedAt: this.nowIso(),
        });
        this.messages.set(bindingId, updated);
        this.persistMessages(bindingId);
        this.emit(bindingId, "chatgpt_dot.messages_updated", { bindingId });
        break;
      }
    }
  }

  clearLocalHistory(bindingId: string): ChatGptDotBindingWithRuntime {
    const binding = this.requireBinding(bindingId);
    const rt = this.getOrCreateRuntime(bindingId);
    this.messages.set(bindingId, []);
    rt.awaitingReply = false;
    rt.activity = null;
    rt.queue = [];
    this.persistMessages(bindingId);
    this.emit(bindingId, "chatgpt_dot.messages_updated", { bindingId });
    return this.toView(binding);
  }

  async forwardToBinding(
    bindingId: string,
    input: ForwardToChatGptDotInput,
  ): Promise<ForwardToChatGptDotResult> {
    const binding = this.requireBinding(bindingId);
    const payloadText = buildDotForwardPayload({
      sourceTitle: input.sourceTitle,
      sourceReference: input.sourceSessionId,
      workspaceRoot: input.sourceWorkspaceRoot,
      messages: input.messages,
      mode: input.mode,
    });

    let wireText = payloadText;
    let snapshotPath: string | null = null;
    if (input.mode === "local_reference") {
      const safeSession = (input.sourceSessionId || NodeCrypto.randomUUID())
        .replace(/[^a-zA-Z0-9_-]/g, "_")
        .slice(0, 64);
      const sessionDir = NodePath.join(this.handoffsDir, safeSession);
      await NodeFSP.mkdir(sessionDir, { recursive: true, mode: 0o700 });
      snapshotPath = NodePath.join(sessionDir, `${NodeCrypto.randomUUID()}.md`);
      await NodeFSP.writeFile(snapshotPath, payloadText, { encoding: "utf8", mode: 0o600 });
      wireText = buildDotForwardSnapshotMessage({
        localSessionId: input.sourceSessionId || safeSession,
        snapshotPath,
        sourceTitle: input.sourceTitle,
      });
    }

    const enqueued = await this.enqueueMessage(bindingId, { text: wireText });
    return {
      binding: enqueued.binding,
      message: enqueued.message,
      snapshotPath,
      companionBotId: binding.companionBotId,
      companionConversationId: binding.companionConversationId,
    };
  }

  readLocalImage(bindingId: string, imageName: string): { path: string; mimeType: string } {
    this.requireBinding(bindingId);
    if (!isValidDotLocalImageName(imageName)) {
      throw new ValidationError("Invalid image file name.");
    }
    const dir = NodePath.resolve(this.bindingImageDir(bindingId));
    const fullPath = NodePath.resolve(dir, imageName);
    if (!fullPath.startsWith(`${dir}${NodePath.sep}`)) {
      throw new ValidationError("Invalid image path.");
    }
    const stat = NodeFS.lstatSync(fullPath, { throwIfNoEntry: false });
    if (
      !stat ||
      !stat.isFile() ||
      stat.isSymbolicLink() ||
      stat.size > CHATGPT_DOT_MAX_IMAGE_BYTES
    ) {
      throw new NotFoundError("ChatGPT Dot image not found.");
    }
    const ext = NodePath.extname(imageName).slice(1).toLowerCase();
    const mimeMap: Record<string, string> = {
      png: "image/png",
      jpg: "image/jpeg",
      jpeg: "image/jpeg",
      webp: "image/webp",
      gif: "image/gif",
    };
    return { path: fullPath, mimeType: mimeMap[ext] ?? "application/octet-stream" };
  }

  dispose(): void {
    this.disposed = true;
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    void this.browserDriver.dispose().catch(() => undefined);
  }
}
