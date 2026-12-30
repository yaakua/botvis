import type { ComponentType, ReactNode } from "react";
import type {
  EnvironmentId,
  MessageId,
  OrchestrationV2NotificationSource,
  OrchestrationV2TurnItem,
  ProjectId,
  RunId,
  ScopedThreadRef,
  ThreadId,
} from "@t3tools/contracts";
import type { TimestampFormat } from "@t3tools/contracts/settings";
import type { NavigateOptions } from "@tanstack/react-router";
import * as Schema from "effect/Schema";
import type * as RpcGroup from "effect/rpc/RpcGroup";

const STABLE_ID = /^[a-z0-9]+(?:[._-][a-z0-9]+)*$/;
const ROUTE_PATH = /^\/[a-z0-9][a-z0-9._-]*$/;
const SETTINGS_ROUTE_PATH = /^\/settings\/[a-z0-9][a-z0-9._-]*$/;
// Top-level paths core routes own. A feature route there would never render.
const RESERVED_ROUTE_PATHS = new Set([
  "/connect",
  "/draft",
  "/pair",
  "/projects",
  "/pull-requests",
  "/settings",
  "/usage",
  "/welcome",
]);
// Letters core's right-panel launcher already uses (`RightPanelTabs.tsx`).
const CORE_RIGHT_PANEL_SHORTCUTS = new Set(["B", "T", "F", "D", "P", "L", "M"]);

export interface ExperimentalWebPageModule {
  readonly default: ComponentType;
}

/** A page at a top-level path, inside the app shell. */
export interface ExperimentalWebRouteContribution {
  readonly id: string;
  readonly path: `/${string}`;
  readonly load: () => Promise<ExperimentalWebPageModule>;
}

/** An entry in the sidebar's primary navigation, below the thread header. */
export interface ExperimentalWebNavigationContribution {
  readonly id: string;
  readonly label: string;
  readonly path: `/${string}`;
  readonly order?: number;
  readonly icon?: ComponentType<{ readonly className?: string }>;
  /** Compact status after the label, such as a count. The host owns placement. */
  readonly accessory?: ComponentType;
  /** `footer`: an icon button in the sidebar footer, after Settings, instead of a row. */
  readonly placement?: "footer";
}

/** A section of the settings shell, listed after core's sections. */
export interface ExperimentalWebSettingsPageContribution {
  readonly id: string;
  readonly label: string;
  readonly path: `/settings/${string}`;
  readonly order?: number;
  readonly icon?: ComponentType<{ readonly className?: string }>;
  readonly load: () => Promise<ExperimentalWebPageModule>;
}

export interface ExperimentalWebThreadAccessoryProps {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}

export interface ExperimentalWebChatEmptyStateProps extends ExperimentalWebThreadAccessoryProps {
  readonly onSendPrompt?: (prompt: string) => void;
  readonly onInsertPrompt?: (prompt: string) => void;
}

export interface ExperimentalWebChatComposerAccessoryProps {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  /** Null while the thread is still a local draft without a server shell; see resolveThreadDetailRef. */
  readonly threadDetailRef?: ScopedThreadRef | null | undefined;
  readonly projectId: ProjectId | null;
  readonly workspaceRoot: string | null;
  readonly isBotMode: boolean;
  readonly botId?: string | null | undefined;
  readonly conversationId?: string | null | undefined;
  readonly onSendPrompt: (text: string) => void;
  readonly onInsertPrompt: (text: string) => void;
  readonly onOpenChangedFiles?: (() => void) | undefined;
}

export interface ExperimentalWebChatMessageFooterProps {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly messageId: MessageId;
  readonly runId: RunId | null;
  readonly isBotMode: boolean;
  readonly onSendPrompt: (text: string, attachments?: File[]) => void;
}

/** What a feature's thread action can do when chosen. */
export interface ExperimentalWebThreadActionContext {
  readonly navigate: (options: NavigateOptions) => Promise<void>;
}

/** An entry a feature adds to a thread's action menu. */
export interface ExperimentalWebThreadAction {
  /** Unique within the feature. */
  readonly id: string;
  readonly label: string;
  /** A context menu icon name, such as "bot"; desktop menus show none. */
  readonly icon?: string;
  /** Makes the entry a submenu; `run` receives the chosen id. */
  readonly choices?: ReadonlyArray<{
    readonly id: string;
    readonly label: string;
    /** The label is `msg()` text to translate, not a name. */
    readonly message?: boolean;
  }>;
  /** Why the action cannot run now, shown greyed out in its submenu instead of choices. */
  readonly unavailableReason?: string;
  readonly run: (context: ExperimentalWebThreadActionContext, choiceId?: string) => void;
}

/** The chat whose composer asks; `threadId` is null to name every recipient, as a chip does. */
export interface ExperimentalWebComposerRecipientContext {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId | null;
}

/** Who a composer message can go to instead of the open chat, such as a bot. */
export interface ExperimentalWebComposerRecipient {
  /** Unique within the feature. */
  readonly id: string;
  /**
   * A message goes to the recipient when it opens with `@` and this name, or holds the recipient
   * picked from the `@` menu.
   */
  readonly name: string;
  readonly description: string;
  readonly icon?: ComponentType<{ readonly className?: string }>;
  /** Optional category key (e.g. "bot" | "project") for balanced per-group `@` menu quotas. */
  readonly group?: string | undefined;
  /** Additional search terms (e.g. ids, aliases, paths) matched by the `@` picker. */
  readonly searchTerms?: ReadonlyArray<string> | undefined;
  /** The recipient's own chat, which `@` then offers only as the recipient, not as a thread. */
  readonly chatThreadId?: ThreadId;
  /**
   * How mentioning this recipient behaves on submit: `"reroute"` (default) intercepts and sends
   * through `recipient.send`, whereas `"inline-mention"` inserts `@Name ` and submits normally.
   */
  readonly behavior?: "reroute" | "inline-mention" | undefined;
  /** When true, stays searchable in `@` menu but is greyed out and cannot be selected. */
  readonly disabled?: boolean | undefined;
  /** Tooltip shown on hover when `disabled` is true. */
  readonly disabledReason?: string | undefined;
  /**
   * Sends the text as the person's own message; rejects with the reason it was not sent.
   * `repliesHere` says the answer comes back to the open chat.
   */
  readonly send: (text: string) => Promise<{ readonly repliesHere: boolean }>;
  /** Opens where the message went. */
  readonly open: (context: ExperimentalWebThreadActionContext) => void;
}

export interface ExperimentalWebCommandPaletteContext {
  readonly locale?: string | undefined;
  readonly environmentHttpBaseUrl: string | null;
}

/** A searchable item a feature contributes to the global Command Palette. */
export interface ExperimentalWebCommandPaletteItem {
  readonly id: string;
  readonly groupId: string;
  readonly groupLabel: string;
  /** When true, also shown in the palette's root list before typing a query. */
  readonly showInRoot?: boolean | undefined;
  readonly title: string;
  readonly description?: string | undefined;
  readonly searchTerms: ReadonlyArray<string>;
  readonly timestamp?: string | undefined;
  readonly icon?: ReactNode;
  readonly run: (context: ExperimentalWebThreadActionContext) => void | Promise<void>;
}

/** A feature-rendered timeline card for its own notification kinds, such as bot mentions. */
export interface ExperimentalWebNotificationCardProps {
  readonly environmentId: EnvironmentId;
  readonly notification: Extract<OrchestrationV2TurnItem, { type: "notification" }>;
  readonly createdAt: string;
  readonly timestampFormat: TimestampFormat;
  readonly onOpenThread: (threadId: ThreadId) => void;
  readonly renderMarkdown: (text: string) => ReactNode;
}

export interface ExperimentalWebNotificationCardContribution {
  readonly kinds: ReadonlyArray<OrchestrationV2NotificationSource["kind"]>;
  readonly component: ComponentType<ExperimentalWebNotificationCardProps>;
}

export interface ExperimentalWebChatTopBannerProps {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly isBotMode: boolean;
  readonly botId?: string | null | undefined;
  readonly conversationId?: string | null | undefined;
  readonly botName?: string | null | undefined;
  readonly threadTitle?: string | null | undefined;
  readonly projectName?: string | null | undefined;
  readonly projectId?: ProjectId | null | undefined;
}

export interface ExperimentalWebThreadRowAccessoryProps extends ExperimentalWebThreadAccessoryProps {
  /** The row's timestamp. Render it when there is nothing to show instead. */
  readonly fallback: ReactNode;
}

export interface ExperimentalWebRightPanelSurfaceProps {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  /** The thread's project, null while it has none. */
  readonly projectId: ProjectId | null;
}

/**
 * A surface in the right panel beside a thread: an entry in the panel's
 * launcher and "+" menu, and at most one tab per thread.
 */
export interface ExperimentalWebRightPanelSurfaceContribution {
  readonly id: string;
  /** The launcher entry and the tab title. */
  readonly label: string;
  /** One line under the label in Settings, where the entry can be turned off. */
  readonly description?: string;
  /** One letter that opens the surface from the launcher; core's letters are taken. */
  readonly shortcut: string;
  readonly icon: ComponentType<{ readonly className?: string }>;
  readonly load: () => Promise<{
    readonly default: ComponentType<ExperimentalWebRightPanelSurfaceProps>;
  }>;
}

/**
 * Trusted, build-time web feature. Each slot is optional; the host owns
 * placement and layout, the feature owns content.
 */
export interface ExperimentalWebFeatureContribution {
  readonly id: string;
  readonly version: number;
  readonly routes?: ReadonlyArray<ExperimentalWebRouteContribution>;
  readonly navigation?: ReadonlyArray<ExperimentalWebNavigationContribution>;
  readonly settings?: ReadonlyArray<ExperimentalWebSettingsPageContribution>;
  /** Replaces a sidebar thread row's timestamp. */
  readonly threadRowAccessory?: ComponentType<ExperimentalWebThreadRowAccessoryProps>;
  /** Follows the open thread's title in the chat header. */
  readonly chatHeaderAccessory?: ComponentType<ExperimentalWebThreadAccessoryProps>;
  /** Renders directly below the chat header (or at the top of Bot View) across both views. */
  readonly chatTopBanner?: ComponentType<ExperimentalWebChatTopBannerProps>;
  /** Follows the workspace controls inside the thread details panel. */
  readonly threadDetailsAccessory?: ComponentType<ExperimentalWebRightPanelSurfaceProps>;
  /** Replaces the generic empty-thread placeholder for threads this feature owns. */
  readonly chatEmptyState?: ComponentType<ExperimentalWebChatEmptyStateProps>;
  /** Renders inside the composer stack above the shell across Project View and Bot View. */
  readonly chatComposerAccessory?: ComponentType<ExperimentalWebChatComposerAccessoryProps>;
  /** Renders below individual assistant messages in the timeline. */
  readonly chatMessageFooter?: ComponentType<ExperimentalWebChatMessageFooterProps>;
  /** Synchronously checks whether `chatEmptyState` owns the given thread. */
  readonly matchesChatEmptyState?: (thread: ExperimentalWebThreadAccessoryProps) => boolean;
  /**
   * Entries for a thread's action menu, asked each time it opens. The menu shows at once, so
   * answer from state the feature already holds. Like the menu's other thread changes they
   * need the operate scope.
   */
  readonly threadActions?: (
    thread: ExperimentalWebThreadAccessoryProps,
  ) => ReadonlyArray<ExperimentalWebThreadAction>;
  /**
   * Recipients the open thread's composer offers after `@`, asked as the person types and
   * sends, so answer from state the feature already holds.
   */
  readonly composerRecipients?: (
    context: ExperimentalWebComposerRecipientContext,
  ) => ReadonlyArray<ExperimentalWebComposerRecipient>;
  /**
   * Called while a composer of the environment is mounted, to load and follow what
   * `composerRecipients` answers from; `onChange` asks again. Returns the unsubscribe.
   */
  readonly subscribeComposerRecipients?: (
    environmentId: EnvironmentId,
    onChange: () => void,
  ) => () => void;
  /**
   * Searchable items (such as Bots, Bot conversations, and feature actions) contributed
   * to the global Command Palette. Answered from state the feature already holds.
   */
  readonly commandPaletteItems?: (
    context: ExperimentalWebCommandPaletteContext,
  ) => ReadonlyArray<ExperimentalWebCommandPaletteItem>;
  /**
   * Called while the Command Palette is open to load and follow what `commandPaletteItems`
   * answers from; `onChange` asks again. Returns the unsubscribe.
   */
  readonly subscribeCommandPaletteItems?: (
    context: ExperimentalWebCommandPaletteContext,
    onChange: () => void,
  ) => () => void;
  /** Renders timeline cards for the declared notification source kinds. */
  readonly notificationCard?: ExperimentalWebNotificationCardContribution;
  readonly sidebarSection?: ComponentType;
  readonly secondarySidebar?: ComponentType;
  /**
   * Mounted once in the app shell while the primary environment is signed in,
   * next to core's notification coordinators. It shows nothing of its own;
   * use it for toasts and notifications the feature raises from anywhere.
   */
  readonly coordinator?: ComponentType;
  readonly rightPanelSurfaces?: ReadonlyArray<ExperimentalWebRightPanelSurfaceContribution>;
  /** RPC groups the feature's server counterpart adds to the WebSocket transport. */
  readonly rpcGroups?: ReadonlyArray<RpcGroup.Any>;
}

export class WebFeatureInvariantError extends Schema.TaggedError<WebFeatureInvariantError>()(
  "WebFeatureInvariantError",
  {
    code: Schema.Literals([
      "invalid-id",
      "invalid-version",
      "invalid-route",
      "duplicate-feature",
      "duplicate-route",
      "duplicate-navigation",
      "duplicate-settings",
      "invalid-shortcut",
      "duplicate-right-panel-surface",
      "duplicate-rpc-method",
    ]),
    message: Schema.String,
  },
) {}

function assertStableId(value: string, field: string): void {
  if (!STABLE_ID.test(value)) {
    throw new WebFeatureInvariantError({
      code: "invalid-id",
      message: `${field} '${value}' must be a lowercase dot, dash, or underscore separated id.`,
    });
  }
}

function assertLabel(label: string, field: string): void {
  if (label.trim().length === 0) {
    throw new WebFeatureInvariantError({
      code: "invalid-id",
      message: `${field} must have a non-empty label.`,
    });
  }
}

function assertRoutePath(path: string): void {
  if (!ROUTE_PATH.test(path) || RESERVED_ROUTE_PATHS.has(path)) {
    throw new WebFeatureInvariantError({
      code: "invalid-route",
      message: `Web feature route '${path}' must be an unreserved top-level application path.`,
    });
  }
}

function assertSettingsPath(path: string): void {
  if (!SETTINGS_ROUTE_PATH.test(path)) {
    throw new WebFeatureInvariantError({
      code: "invalid-route",
      message: `Web feature settings path '${path}' must be a direct child of /settings.`,
    });
  }
}

function assertShortcut(shortcut: string, field: string): void {
  if (!/^[A-Z]$/.test(shortcut) || CORE_RIGHT_PANEL_SHORTCUTS.has(shortcut)) {
    throw new WebFeatureInvariantError({
      code: "invalid-shortcut",
      message: `${field} shortcut '${shortcut}' must be one uppercase letter core's launcher does not use.`,
    });
  }
}

export function defineExperimentalWebFeature<
  const Feature extends ExperimentalWebFeatureContribution,
>(feature: Feature): Feature {
  assertStableId(feature.id, "Web feature id");
  if (!Number.isSafeInteger(feature.version) || feature.version < 1) {
    throw new WebFeatureInvariantError({
      code: "invalid-version",
      message: `Web feature '${feature.id}' must have a positive safe-integer version.`,
    });
  }
  for (const route of feature.routes ?? []) {
    assertStableId(route.id, `Route id for '${feature.id}'`);
    assertRoutePath(route.path);
  }
  for (const item of feature.navigation ?? []) {
    assertStableId(item.id, `Navigation id for '${feature.id}'`);
    assertRoutePath(item.path);
    assertLabel(item.label, `Navigation '${item.id}'`);
  }
  for (const page of feature.settings ?? []) {
    assertStableId(page.id, `Settings page id for '${feature.id}'`);
    assertSettingsPath(page.path);
    assertLabel(page.label, `Settings page '${page.id}'`);
  }
  for (const surface of feature.rightPanelSurfaces ?? []) {
    assertStableId(surface.id, `Right-panel surface id for '${feature.id}'`);
    assertLabel(surface.label, `Right-panel surface '${surface.id}'`);
    assertShortcut(surface.shortcut, `Right-panel surface '${surface.id}'`);
  }
  return feature;
}
