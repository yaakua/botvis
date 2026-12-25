export type ChatGptDotTransport = "managed_chrome" | "ego_browser";

export type ChatGptDotDeliveryMode = "local_reference" | "inline_text";

export type ChatGptDotMessageDeliveryState =
  | "queued"
  | "sending"
  | "sent"
  | "unconfirmed"
  | "unsent";

export type ChatGptDotConnectionStatus =
  | "unbound"
  | "awaiting_login"
  | "paused"
  | "connecting"
  | "connected"
  | "error";

export type ChatGptDotForwardMode = "local_reference" | "full" | "recent" | "reference";

export interface ChatGptDotBinding {
  readonly id: string;
  readonly displayName: string;
  readonly enabled: boolean;
  readonly transport: ChatGptDotTransport;
  readonly deliveryMode: ChatGptDotDeliveryMode;
  readonly profileId: string;
  readonly profilePath: string;
  readonly dotUrl: string | null;
  readonly codexInstanceId: string | null;
  readonly expectedEmail: string | null;
  readonly verifiedEmail: string | null;
  readonly accountHash: string | null;
  readonly companionBotId: string;
  readonly companionConversationId: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface ChatGptDotRuntimeState {
  readonly status: ChatGptDotConnectionStatus;
  readonly connected: boolean;
  readonly awaitingLogin: boolean;
  readonly syncing: boolean;
  readonly sending: boolean;
  readonly activity: string | null;
  readonly lastSyncAt: string | null;
  readonly lastError: string | null;
  readonly queuedCount: number;
  readonly browserOpen: boolean;
  readonly browserName: "chrome" | "msedge" | null;
}

export interface ChatGptDotBindingWithRuntime extends ChatGptDotBinding {
  readonly runtime: ChatGptDotRuntimeState;
}

export interface ChatGptDotMessageImage {
  readonly name: string;
  readonly mimeType?: string | undefined;
  readonly sizeBytes?: number | undefined;
}

export interface ChatGptDotMessage {
  readonly id: string;
  readonly bindingId: string;
  readonly remoteId: string | null;
  readonly role: "user" | "assistant" | "system";
  readonly text: string;
  readonly images: ReadonlyArray<ChatGptDotMessageImage>;
  readonly deliveryState: ChatGptDotMessageDeliveryState | null;
  readonly error: boolean;
  readonly streaming: boolean;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface ChatGptDotDetectedCodexAccount {
  readonly instanceId: string;
  readonly displayName: string;
  readonly email: string | null;
  readonly planLabel: string | null;
  readonly rateLimited: boolean;
  readonly bindingId: string | null;
}

export interface ChatGptDotBrowserAvailability {
  readonly managedChromeInstalled: boolean;
  readonly browserName: "chrome" | "msedge" | null;
  readonly egoBrowserInstalled: boolean;
}

export interface ChatGptDotStatusResponse {
  readonly bindings: ChatGptDotBindingWithRuntime[];
  readonly detectedCodexAccounts: ChatGptDotDetectedCodexAccount[];
  readonly browserAvailability: ChatGptDotBrowserAvailability;
}

export interface CreateChatGptDotBindingInput {
  readonly displayName?: string | undefined;
  readonly codexInstanceId?: string | null | undefined;
  readonly expectedEmail?: string | null | undefined;
  readonly transport?: ChatGptDotTransport | undefined;
  readonly deliveryMode?: ChatGptDotDeliveryMode | undefined;
}

export interface UpdateChatGptDotBindingInput {
  readonly displayName?: string | undefined;
  readonly transport?: ChatGptDotTransport | undefined;
  readonly deliveryMode?: ChatGptDotDeliveryMode | undefined;
}

export interface SendChatGptDotImagePayload {
  readonly dataBase64: string;
  readonly mimeType: string;
  readonly name?: string | undefined;
}

export interface SendChatGptDotMessageInput {
  readonly text: string;
  readonly images?: ReadonlyArray<SendChatGptDotImagePayload> | undefined;
}

export interface ChatGptDotMessagesResponse {
  readonly binding: ChatGptDotBindingWithRuntime;
  readonly messages: ChatGptDotMessage[];
}

export interface ForwardToChatGptDotInput {
  readonly sourceTitle: string;
  readonly sourceSessionId?: string | null | undefined;
  readonly sourceWorkspaceRoot?: string | null | undefined;
  readonly mode: ChatGptDotForwardMode;
  readonly messages?:
    | ReadonlyArray<{
        readonly role: "user" | "assistant" | "system";
        readonly text: string;
        readonly createdAt?: string | undefined;
        readonly error?: boolean | undefined;
      }>
    | undefined;
}

export interface ForwardToChatGptDotResult {
  readonly binding: ChatGptDotBindingWithRuntime;
  readonly message: ChatGptDotMessage;
  readonly snapshotPath: string | null;
  readonly companionBotId: string;
  readonly companionConversationId: string;
}
