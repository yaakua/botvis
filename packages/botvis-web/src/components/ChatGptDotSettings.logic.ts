import type {
  BotProfile,
  ChatGptDotBindingWithRuntime,
  ChatGptDotConnectionStatus,
  ChatGptDotDeliveryMode,
  ChatGptDotMessage,
  ChatGptDotTransport,
  UpdateChatGptDotBindingInput,
} from "@botvis/contracts";
import type { MessageId } from "@t3tools/contracts";
import type { TimelineEntry } from "~/session-logic";
import type { ChatMessage } from "~/types";
import type { BotvisLocale } from "../i18n.ts";

export const CHATGPT_DOT_TAG = "chatgpt-dot";
export const CHATGPT_DOT_BINDING_TAG_PREFIX = "chatgpt-dot-binding:";
export const CHATGPT_DOT_BOT_ID_PREFIX = "bot-chatgpt-dot-";

export function isChatGptDotCompanionBot(
  bot: Pick<BotProfile, "id" | "tags"> | null | undefined,
): boolean {
  if (!bot) return false;
  if (bot.id.startsWith(CHATGPT_DOT_BOT_ID_PREFIX)) return true;
  return Array.isArray(bot.tags) && bot.tags.includes(CHATGPT_DOT_TAG);
}

export function extractChatGptDotBindingId(
  bot: Pick<BotProfile, "id" | "tags"> | null | undefined,
): string | null {
  if (!bot) return null;
  if (Array.isArray(bot.tags)) {
    for (const tag of bot.tags) {
      if (tag.startsWith(CHATGPT_DOT_BINDING_TAG_PREFIX)) {
        const value = tag.slice(CHATGPT_DOT_BINDING_TAG_PREFIX.length).trim();
        if (value) return value;
      }
    }
  }
  if (bot.id.startsWith(CHATGPT_DOT_BOT_ID_PREFIX)) {
    const value = bot.id.slice(CHATGPT_DOT_BOT_ID_PREFIX.length).trim();
    if (value) return value;
  }
  return null;
}

export interface OfficialChatGptCodexCheckInput {
  readonly instanceId: string;
  readonly driver: string;
  readonly enabled?: boolean | undefined;
  readonly config?: unknown;
  readonly authType?: string | undefined;
  readonly authLabel?: string | undefined;
  readonly authEmail?: string | undefined;
}

/**
 * Matches server-side eligibility: only official ChatGPT OAuth Codex instances
 * (never API Key, Bedrock, Botvis official gateway, GetToken, or custom endpoints).
 */
export function isOfficialChatGptCodexInstance(input: OfficialChatGptCodexCheckInput): boolean {
  if (input.driver !== "codex") return false;
  if (input.enabled === false) return false;
  if (input.instanceId === "codex_botvis_official") return false;

  const cfg =
    input.config && typeof input.config === "object"
      ? (input.config as Record<string, unknown>)
      : null;
  if (cfg) {
    const relayProvider =
      typeof cfg.relayProvider === "string" ? cfg.relayProvider.trim().toLowerCase() : "";
    if (relayProvider === "botvis" || relayProvider === "gettoken") return false;
    const apiBaseUrl = typeof cfg.apiBaseUrl === "string" ? cfg.apiBaseUrl.trim() : "";
    if (apiBaseUrl.length > 0) return false;
    const authMode = typeof cfg.authMode === "string" ? cfg.authMode.trim().toLowerCase() : "";
    if (authMode === "apikey" || authMode === "api_key" || authMode === "bedrock") return false;
  }

  const authType = input.authType?.trim().toLowerCase() ?? "";
  if (
    authType === "apikey" ||
    authType === "api_key" ||
    authType === "amazonbedrock" ||
    authType === "bedrock"
  ) {
    return false;
  }
  const authLabel = input.authLabel?.trim().toLowerCase() ?? "";
  if (authLabel.includes("api key") || authLabel.includes("bedrock")) return false;

  const hasEmail = Boolean(
    input.authEmail && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(input.authEmail.trim()),
  );
  const looksChatGpt = authType === "chatgpt" || authLabel.includes("chatgpt");
  return hasEmail || looksChatGpt;
}

export interface DotStatusBadgeMeta {
  readonly label: string;
  readonly variant: "success" | "warning" | "secondary" | "destructive";
}

export function resolveDotStatusMeta(
  status: ChatGptDotConnectionStatus,
  locale: BotvisLocale,
): DotStatusBadgeMeta {
  const zh = locale === "zh";
  switch (status) {
    case "connected":
      return { label: zh ? "已连接" : "Connected", variant: "success" };
    case "connecting":
      return { label: zh ? "连接中" : "Connecting", variant: "secondary" };
    case "awaiting_login":
      return { label: zh ? "待验证登录" : "Awaiting sign-in", variant: "warning" };
    case "paused":
      return { label: zh ? "已暂停" : "Paused", variant: "secondary" };
    case "error":
      return { label: zh ? "连接异常" : "Error", variant: "destructive" };
    case "unbound":
      return { label: zh ? "未绑定" : "Unbound", variant: "warning" };
  }
}

export function formatDotDeliveryStateLabel(
  state: ChatGptDotMessage["deliveryState"],
  locale: BotvisLocale,
): string | null {
  if (!state || state === "sent") return null;
  const zh = locale === "zh";
  switch (state) {
    case "queued":
      return zh ? "排队待发送" : "Queued";
    case "sending":
      return zh ? "发送中…" : "Sending…";
    case "unconfirmed":
      return zh
        ? "发送未确认（请先检查官方网页，避免重复执行）"
        : "Unconfirmed (check chatgpt.com first)";
    case "unsent":
      return zh ? "未发送（已保留本地记录）" : "Not sent (kept locally)";
  }
}

export function convertChatGptDotMessagesToTimelineEntries(
  messages: ReadonlyArray<ChatGptDotMessage>,
  options: {
    readonly bindingId: string;
    readonly getImageUrl: (bindingId: string, imageName: string) => string;
    readonly locale: BotvisLocale;
  },
): TimelineEntry[] {
  return messages.map((msg) => {
    const imageMarkdown = msg.images
      .map((img) => `![${img.name}](${options.getImageUrl(options.bindingId, img.name)})`)
      .join("\n\n");
    const stateNote = formatDotDeliveryStateLabel(msg.deliveryState, options.locale);
    const bodyParts = [msg.text.trim(), imageMarkdown, stateNote ? `_${stateNote}_` : ""].filter(
      Boolean,
    );
    const chatMessage: ChatMessage = {
      id: msg.id as MessageId,
      role: msg.role,
      text: bodyParts.join("\n\n"),
      runId: null,
      streaming: msg.streaming,
      createdAt: msg.createdAt,
      updatedAt: msg.updatedAt,
    };
    return {
      id: `chatgpt-dot:${msg.id}`,
      kind: "message" as const,
      createdAt: msg.createdAt,
      message: chatMessage,
    };
  });
}

export function findMatchingDotBindingForCodex(
  bindings: ReadonlyArray<ChatGptDotBindingWithRuntime>,
  codexInstanceId: string,
  accountEmail?: string | null,
): ChatGptDotBindingWithRuntime | null {
  const byInstance = bindings.find((b) => b.codexInstanceId === codexInstanceId);
  if (byInstance) return byInstance;
  const normalized = accountEmail?.trim().toLowerCase();
  if (!normalized) return null;
  return (
    bindings.find(
      (b) =>
        b.verifiedEmail?.toLowerCase() === normalized ||
        b.expectedEmail?.toLowerCase() === normalized,
    ) ?? null
  );
}

export function getChatGptDotBindingSyncPatch(
  binding: Pick<ChatGptDotBindingWithRuntime, "displayName" | "transport" | "deliveryMode">,
  draft: {
    readonly displayName: string;
    readonly transport: ChatGptDotTransport;
    readonly deliveryMode: ChatGptDotDeliveryMode;
  },
): UpdateChatGptDotBindingInput | null {
  const nextDisplayName = draft.displayName.trim() || binding.displayName;
  const patch: {
    displayName?: string;
    transport?: ChatGptDotTransport;
    deliveryMode?: ChatGptDotDeliveryMode;
  } = {};
  if (nextDisplayName !== binding.displayName) {
    patch.displayName = nextDisplayName;
  }
  if (draft.transport !== binding.transport) {
    patch.transport = draft.transport;
  }
  if (draft.deliveryMode !== binding.deliveryMode) {
    patch.deliveryMode = draft.deliveryMode;
  }
  return Object.keys(patch).length > 0 ? patch : null;
}
