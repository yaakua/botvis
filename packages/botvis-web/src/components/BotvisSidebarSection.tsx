import { filterStoreAppVersions } from "@t3tools/client-runtime/bot-store";
import {
  type DragEvent as ReactDragEvent,
  lazy,
  type MouseEvent as ReactMouseEvent,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { useLocation, useNavigate } from "@tanstack/react-router";
import { isDevLocalAiApp, isStoreInstalledAiApp } from "@t3tools/client-runtime/bot-source";
import { pickRecommendedStoreApps, type StoreCatalogItem } from "@t3tools/client-runtime/bot-store";
import {
  collectDeveloperDirectoryBotIds,
  resolveVisibleSidebarGroupsForDeveloperDirectory,
} from "@t3tools/client-runtime/developer-center";
import { collectUnreadConversationCountByBotId } from "@t3tools/client-runtime/state/session-center";
import { useGT } from "gt-react";
import {
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  Code2Icon,
  FolderIcon,
  FolderOpenIcon,
  FolderPlusIcon,
  PanelLeftOpenIcon,
  PinIcon,
  PinOffIcon,
  PlusIcon,
  SearchIcon,
  StoreIcon,
} from "lucide-react";

import {
  expandCompactSidebar,
  SidebarCompactTooltip,
  useSidebarCompact,
} from "~/adaptiveSidebar/adaptiveSidebar";
import { openCommandPalette } from "~/commandPaletteBus";
import { clearSessionNavStack } from "~/state/sessionNavStack";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "~/components/ui/alert-dialog";
import { Button } from "~/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
import { Input } from "~/components/ui/input";
import { ScrollArea } from "~/components/ui/scroll-area";
import { useSidebarCreateBot } from "~/components/sidebar/useSidebarCreateBot";
import { useSidebar } from "~/components/ui/sidebar";
import { BotvisMoreActionsButton } from "~/components/sidebar/BotvisMoreActionsButton";
import { SidebarInboxButton, SidebarVersionBadge } from "~/components/sidebar/SidebarVersionBadge";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { isElectron } from "~/env";
import { useClientSettings } from "~/hooks/useSettings";
import { cn, isMacPlatform } from "~/lib/utils";
import { observeVisibleAnimation } from "~/lib/visibleAnimation";
import { readLocalApi } from "~/localApi";
import { useSidebarViewMode } from "~/sidebarViewMode/sidebarViewMode";
import { useUiStateStore } from "~/uiStateStore";

import type { BotRosterItem } from "../api.ts";
import { pickConversationForBot } from "../hubSelection.ts";
import { BotvisBotAvatar, StoreSourceLabel } from "./BotvisBotAvatar.tsx";

const LazyBotvisTasksSidebarSection = lazy(() =>
  import("./BotvisTasksSidebarSection.tsx").then((module) => ({
    default: module.BotvisTasksSidebarSection,
  })),
);
import {
  type BotSidebarGroup,
  type BotSidebarLayout,
  buildBotContextMenuItems,
  buildBotGroupContextMenuItems,
  buildSidebarPanelContextMenuItems,
  createBotGroup,
  createBotGroupId,
  deleteBotGroup,
  formatSidebarPreviewText,
  getBotGroupDepth,
  isBotCompletionUnread,
  moveBotToGroup,
  normalizeBotSidebarLayout,
  orderBotsStably,
  readStoredBotSidebarLayout,
  renameBotGroup,
  reorderBotGroup,
  reorderBotInLayout,
  reorderPinnedBotIds,
  resolveBotCharacterState,
  resolveBotSidebarPreview,
  resolveBotSidebarStatus,
  resolveMarkReadTimestamp,
  toggleBotGroupCollapsed,
  writeStoredBotSidebarLayout,
} from "./BotvisSidebarSection.logic.ts";
import {
  type BotvisBotSettingsSection,
  bumpBotvisEventVersion,
  markBotvisBotReadOptimistic,
  markBotvisBotUnreadOptimistic,
  openBotvisAttentionDrawer,
  openBotvisBotSettings,
  selectBotvisBot,
  selectBotvisConversation,
  setBotvisDraftConversation,
  setBotvisSettingsOpen,
  startBotvisNewChat,
  syncBotvisBots,
  syncBotvisSidebarLayout,
  useBotvisApi,
  useBotvisEnvironmentId,
  useBotvisRefreshEffect,
  useBotvisStore,
} from "../context/BotvisContext.tsx";
import { localizeBuiltInBotRoleLabel, useBotvisLocale, useBotvisText } from "../i18n.ts";
import { conversationIdForHostThread } from "../scheduledTasksAdapter.ts";
import {
  getSilentScheduleConversationIds,
  subscribeSilentScheduleTargets,
} from "@t3tools/client-runtime/state/task-run-badges";
import { resolveActiveConversationForBot } from "./botLiveStatus.logic.ts";
import { DeveloperAppsSidebarDirectory } from "./DeveloperAppsSidebarDirectory.tsx";
import { SessionCenterCompactButton, SessionCenterMenu } from "./SessionCenterMenu.tsx";
import { handlePrimaryBotSwitched } from "./sessionCenterStore.ts";
import { BreathingStatusDot, SidebarStatusPill } from "./StatusBadges.tsx";
import { useDeveloperAppsDirectory } from "./useDeveloperAppsDirectory.ts";
import { useLiveBotRoster } from "./useLiveBotRoster.ts";

const DEFAULT_BOT_ID = "bot-default";
const PINNED_BOTS_STORAGE_KEY = "botvis:pinned-bots";

type DragPayload =
  | { readonly kind: "bot"; readonly botId: string }
  | { readonly kind: "pinned-bot"; readonly botId: string }
  | { readonly kind: "group"; readonly groupId: string; readonly parentId: string | null };

type DropIndicator =
  | { readonly kind: "bot"; readonly botId: string; readonly position: "before" | "after" }
  | { readonly kind: "pinned-bot"; readonly botId: string; readonly position: "before" | "after" }
  | { readonly kind: "group-into"; readonly groupId: string }
  | {
      readonly kind: "group-order";
      readonly groupId: string;
      readonly position: "before" | "after";
    }
  | { readonly kind: "root-ungrouped" };

type GroupDialogState =
  | { readonly mode: "create"; readonly parentId: string | null; readonly parentName?: string }
  | { readonly mode: "rename"; readonly groupId: string; readonly initialName: string };

function normalizePinnedBotIds(ids: ReadonlyArray<string>): string[] {
  const seen = new Set<string>([DEFAULT_BOT_ID]);
  const result = [DEFAULT_BOT_ID];
  for (const id of ids) {
    if (typeof id === "string" && id.length > 0 && !seen.has(id)) {
      seen.add(id);
      result.push(id);
    }
  }
  return result;
}

function readStoredPinnedBotIds(): string[] {
  if (typeof window === "undefined") return [DEFAULT_BOT_ID];
  try {
    const raw = window.localStorage.getItem(PINNED_BOTS_STORAGE_KEY);
    if (!raw) return [DEFAULT_BOT_ID];
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return normalizePinnedBotIds(parsed);
    }
  } catch {
    // Ignore storage read failures.
  }
  return [DEFAULT_BOT_ID];
}

function writeStoredPinnedBotIds(ids: ReadonlyArray<string>): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(
      PINNED_BOTS_STORAGE_KEY,
      JSON.stringify(normalizePinnedBotIds(ids)),
    );
  } catch {
    // Ignore storage write failures.
  }
}

const activityCorner =
  "absolute -top-0.5 -right-0.5 group-has-[[data-botvis-store-update]]/avatar:top-auto group-has-[[data-botvis-store-update]]/avatar:-bottom-0.5";

function BotActivityDot({
  kind,
  className = "",
  dotClassName = "",
  label,
}: {
  readonly kind: "running" | "waiting";
  readonly className?: string;
  readonly dotClassName?: string;
  readonly label?: string | null;
}) {
  if (kind === "running") {
    return (
      <BreathingStatusDot
        label={label}
        className={cn("size-2", className)}
        dotClassName={cn("bg-sky-500", dotClassName)}
        haloClassName="bg-sky-500/45"
      />
    );
  }
  return (
    <span
      aria-label={label ?? undefined}
      aria-hidden={label ? undefined : true}
      className={cn(
        "inline-flex size-2 shrink-0 rounded-full bg-muted-foreground",
        dotClassName,
        className,
      )}
    />
  );
}

export function BotvisSidebarSection() {
  const [sidebarViewMode] = useSidebarViewMode();
  if (sidebarViewMode === "tasks") {
    return (
      <Suspense fallback={null}>
        <LazyBotvisTasksSidebarSection />
      </Suspense>
    );
  }
  return <BotvisBotsSidebarSection />;
}

function BotvisBotsSidebarSection() {
  const api = useBotvisApi();
  const activeEnvironmentId = useBotvisEnvironmentId();
  const navigate = useNavigate();
  const pathname = useLocation({ select: (location) => location.pathname });
  const compact = useSidebarCompact();
  const { isMobile, setOpenMobile } = useSidebar();
  const {
    botSettingsOpen,
    localBotReadState,
    selectedBotId,
    selectedConversationByBot,
    workspaceMode,
  } = useBotvisStore();
  const { bots, conversations, threads } = useLiveBotRoster();
  const devDirectory = useDeveloperAppsDirectory(bots);
  const sidebarBotLayout = useClientSettings((settings) => settings.sidebarBotLayout);
  const threadLastVisitedAtById = useUiStateStore((state) => state.threadLastVisitedAtById);
  const silentConversationIds = useSyncExternalStore(
    subscribeSilentScheduleTargets,
    getSilentScheduleConversationIds,
    getSilentScheduleConversationIds,
  );
  const unreadCountByBotId = useMemo(
    () =>
      collectUnreadConversationCountByBotId({
        bots,
        conversations,
        threads,
        extractConversationId: conversationIdForHostThread,
        localThreadVisitedAtByKey: threadLastVisitedAtById,
        localBotReadState,
        silentConversationIds,
      }),
    [
      bots,
      conversations,
      localBotReadState,
      silentConversationIds,
      threadLastVisitedAtById,
      threads,
    ],
  );
  const gt = useGT();
  const t = useBotvisText();
  const locale = useBotvisLocale();

  const [pinnedIds, setPinnedIds] = useState<string[]>(() => readStoredPinnedBotIds());
  const [layout, setLayout] = useState<BotSidebarLayout>(() => readStoredBotSidebarLayout());
  const pinnedIdsRef = useRef(pinnedIds);
  const layoutRef = useRef(layout);
  const seededServerRef = useRef(false);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps latest pinned/layout refs for async server preference sync and shares them with SessionCenterSidebar
  useEffect(() => {
    pinnedIdsRef.current = pinnedIds;
    layoutRef.current = layout;
    syncBotvisSidebarLayout({ pinnedBotIds: pinnedIds, layout });
  }, [layout, pinnedIds]);

  const syncSidebarPreferences = useCallback(async () => {
    try {
      const prefs = await api.getBotSidebarPreferences();
      const normalizedPinned = normalizePinnedBotIds(prefs.pinnedBotIds);
      const normalizedLayout = normalizeBotSidebarLayout(prefs.layout);
      if (prefs.updatedAt !== null) {
        setPinnedIds(normalizedPinned);
        setLayout(normalizedLayout);
        writeStoredPinnedBotIds(normalizedPinned);
        writeStoredBotSidebarLayout(normalizedLayout);
        return;
      }
      if (seededServerRef.current) return;
      const localPinned = pinnedIdsRef.current;
      const localLayout = layoutRef.current;
      const hasLocalCustomization =
        localPinned.some((id) => id !== DEFAULT_BOT_ID) ||
        localLayout.groups.length > 0 ||
        Object.keys(localLayout.botGroupById).length > 0 ||
        localLayout.botOrder.length > 0;
      if (hasLocalCustomization) {
        seededServerRef.current = true;
        void api
          .updateBotSidebarPreferences({
            pinnedBotIds: localPinned,
            layout: localLayout,
          })
          .catch(() => {
            seededServerRef.current = false;
          });
      }
    } catch {
      // Leave current sidebar preferences intact when backend is unavailable.
    }
  }, [api]);
  useBotvisRefreshEffect(syncSidebarPreferences, undefined, {
    eventTypes: ["bot.sidebar_preferences_updated"],
  });
  const [dragPayload, setDragPayload] = useState<DragPayload | null>(null);
  const [dropIndicator, setDropIndicator] = useState<DropIndicator | null>(null);
  const [groupDialog, setGroupDialog] = useState<GroupDialogState | null>(null);
  const [groupNameInput, setGroupNameInput] = useState("");
  const [moveBotTarget, setMoveBotTarget] = useState<BotRosterItem | null>(null);
  const [confirmDeleteBot, setConfirmDeleteBot] = useState<BotRosterItem | null>(null);
  const [deletingBot, setDeletingBot] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const updateLayout = (updater: (prev: BotSidebarLayout) => BotSidebarLayout) => {
    setLayout((prev) => {
      const next = updater(prev);
      if (next !== prev) {
        writeStoredBotSidebarLayout(next);
        void api.updateBotSidebarPreferences({ layout: next }).catch(() => {});
      }
      return next;
    });
  };

  const clearDragState = () => {
    setDragPayload(null);
    setDropIndicator(null);
  };

  const openCreateGroupDialog = (parentId: string | null) => {
    const parentName = parentId
      ? layout.groups.find((group) => group.id === parentId)?.name
      : undefined;
    setGroupNameInput("");
    setGroupDialog({
      mode: "create",
      parentId,
      ...(parentName ? { parentName } : {}),
    });
  };

  const openRenameGroupDialog = (group: BotSidebarGroup) => {
    setGroupNameInput(group.name);
    setGroupDialog({
      mode: "rename",
      groupId: group.id,
      initialName: group.name,
    });
  };

  const handleSubmitGroupDialog = () => {
    if (!groupDialog) return;
    const trimmed = groupNameInput.trim();
    if (!trimmed) return;
    if (groupDialog.mode === "create") {
      updateLayout((prev) =>
        createBotGroup(prev, {
          id: createBotGroupId(),
          name: trimmed,
          parentId: groupDialog.parentId,
        }),
      );
    } else {
      updateLayout((prev) => renameBotGroup(prev, groupDialog.groupId, trimmed));
    }
    setGroupDialog(null);
    setGroupNameInput("");
  };

  const handleSidebarPanelContextMenu = async (event: ReactMouseEvent) => {
    event.preventDefault();
    const localApi = readLocalApi();
    if (!localApi) return;
    const selected = await localApi.contextMenu.show(
      buildSidebarPanelContextMenuItems(t),
      { x: event.clientX, y: event.clientY },
      "mouse",
    );
    if (!selected) return;
    if (selected === "new-group") {
      openCreateGroupDialog(null);
    } else if (selected === "new-bot") {
      createBot();
    }
  };

  const handleGroupContextMenu = async (event: ReactMouseEvent, group: BotSidebarGroup) => {
    event.preventDefault();
    event.stopPropagation();
    const localApi = readLocalApi();
    if (!localApi) return;
    const depth = getBotGroupDepth(layout.groups, group.id);
    if (!depth) return;
    const selected = await localApi.contextMenu.show(
      buildBotGroupContextMenuItems({ depth, collapsed: group.collapsed, t }),
      { x: event.clientX, y: event.clientY },
      "mouse",
    );
    if (!selected) return;
    switch (selected) {
      case "new-subgroup":
        if (depth === 1) {
          openCreateGroupDialog(group.id);
        }
        break;
      case "rename-group":
        openRenameGroupDialog(group);
        break;
      case "toggle-collapse":
        updateLayout((prev) => toggleBotGroupCollapsed(prev, group.id));
        break;
      case "delete-group":
        updateLayout((prev) => deleteBotGroup(prev, group.id));
        break;
    }
  };

  const markReadNow = (
    bot: BotRosterItem | undefined,
    options?: {
      readonly conversationId?: string | null | undefined;
      readonly syncThreads?: boolean | undefined;
    },
  ) => {
    if (!bot) return;
    const isUnread =
      (unreadCountByBotId.get(bot.id) ?? 0) > 0 ||
      isBotCompletionUnread(bot, localBotReadState[bot.id]);
    const hasUnreadOverride = localBotReadState[bot.id]?.mode === "unread";
    if (!isUnread && !hasUnreadOverride) return;
    const readAt = resolveMarkReadTimestamp(bot.lastCompletedAt);
    markBotvisBotReadOptimistic(bot.id, readAt);
    void api
      .markBotRead(bot.id, {
        readAt,
        ...(options?.conversationId ? { conversationId: options.conversationId } : {}),
        ...(options?.syncThreads !== undefined ? { syncThreads: options.syncThreads } : {}),
      })
      .catch(() => {});
  };

  const markUnreadNow = (bot: BotRosterItem) => {
    if (!bot.lastCompletedAt) return;
    markBotvisBotUnreadOptimistic(bot.id, bot.lastCompletedAt);
    void api.markBotRead(bot.id, { unread: true }).catch(() => {});
  };

  const openBot = (botId: string) => {
    handlePrimaryBotSwitched();
    const clickedBot = bots.find((entry) => entry.id === botId);
    const currentConvId = selectedConversationByBot[botId] ?? null;
    const isAlreadyViewingBot =
      pathname === "/botvis" &&
      workspaceMode === "bot" &&
      !botSettingsOpen &&
      selectedBotId === botId;
    const activeConvIdOnScreen = isAlreadyViewingBot
      ? (currentConvId ??
        pickConversationForBot(conversations, botId, null, { botName: clickedBot?.name }))
      : null;
    const pendingConfirmConvIds = clickedBot?.pendingConfirmationConversationIds?.length
      ? new Set(clickedBot.pendingConfirmationConversationIds)
      : undefined;
    const targetConvId = resolveActiveConversationForBot({
      botId,
      conversations,
      threads,
      currentConversationId: currentConvId,
      activeConversationId: activeConvIdOnScreen,
      threadLastVisitedAtById,
      silentConversationIds: getSilentScheduleConversationIds(),
      pendingConfirmationConversationIds: pendingConfirmConvIds,
    });
    const scopedReadConvId = targetConvId ?? currentConvId;
    markReadNow(
      clickedBot,
      scopedReadConvId ? { conversationId: scopedReadConvId } : { syncThreads: false },
    );
    clearSessionNavStack();
    if (targetConvId) {
      setBotvisDraftConversation(botId, false);
      selectBotvisConversation(botId, targetConvId);
    }
    selectBotvisBot(botId);
    if (pathname !== "/botvis") {
      void navigate({ to: "/$", params: { _splat: "botvis" } });
    }
  };

  const openBotAttention = (bot: BotRosterItem) => {
    selectBotvisBot(bot.id);
    if (pathname !== "/botvis") {
      void navigate({ to: "/$", params: { _splat: "botvis" } });
    }
    const pendingConfirmConvId = bot.pendingConfirmationConversationIds?.[0];
    if ((bot.pendingConfirmations ?? 0) > 0 && pendingConfirmConvId) {
      setBotvisDraftConversation(bot.id, false);
      selectBotvisConversation(bot.id, pendingConfirmConvId);
      setBotvisSettingsOpen(false);
      return;
    }
    if (bot.approvals > 0) {
      const botConvIds = new Set(
        conversations.filter((conv) => conv.botId === bot.id).map((conv) => conv.id),
      );
      const pendingThread = threads.find((thread) => {
        if (thread.archivedAt !== null || thread.deletedAt !== null) return false;
        if (!thread.hasPendingApprovals && !thread.hasPendingUserInput) return false;
        const convId = conversationIdForHostThread(thread);
        return convId !== null && botConvIds.has(convId);
      });
      if (pendingThread) {
        const convId = conversationIdForHostThread(pendingThread);
        if (convId) {
          setBotvisDraftConversation(bot.id, false);
          selectBotvisConversation(bot.id, convId);
          setBotvisSettingsOpen(false);
          return;
        }
      }
      openBotvisAttentionDrawer();
      return;
    }
    if (bot.needsAction > 0) {
      openBotvisBotSettings(bot.id, "tasks");
    }
  };

  const createBot = useSidebarCreateBot();

  const developerBotIds = useMemo(
    () => collectDeveloperDirectoryBotIds(devDirectory.tree),
    [devDirectory.tree],
  );
  const visibleRosterBots = useMemo(() => filterStoreAppVersions(bots), [bots]);
  const { visibleGroups } = useMemo(
    () =>
      resolveVisibleSidebarGroupsForDeveloperDirectory({
        groups: layout.groups,
        botGroupById: layout.botGroupById,
        bots: visibleRosterBots,
        developerBotIds,
        pinnedBotIds: new Set(normalizePinnedBotIds(pinnedIds)),
      }),
    [developerBotIds, layout.botGroupById, layout.groups, pinnedIds, visibleRosterBots],
  );

  const togglePin = (botId: string) => {
    if (botId === DEFAULT_BOT_ID || developerBotIds.has(botId)) return;
    setPinnedIds((prev) => {
      const next = normalizePinnedBotIds(
        prev.includes(botId) ? prev.filter((id) => id !== botId) : [...prev, botId],
      );
      writeStoredPinnedBotIds(next);
      void api.updateBotSidebarPreferences({ pinnedBotIds: next }).catch(() => {});
      return next;
    });
  };

  const openBotSection = (botId: string, section: BotvisBotSettingsSection) => {
    openBotvisBotSettings(botId, section);
    if (pathname !== "/botvis") {
      void navigate({ to: "/$", params: { _splat: "botvis" } });
    }
  };

  const startNewChatForBot = (bot: BotRosterItem) => {
    markReadNow(bot, { syncThreads: false });
    clearSessionNavStack();
    startBotvisNewChat(bot.id);
    if (pathname !== "/botvis") {
      void navigate({ to: "/$", params: { _splat: "botvis" } });
    }
  };

  const handleBotContextMenu = async (event: ReactMouseEvent, bot: BotRosterItem) => {
    event.preventDefault();
    event.stopPropagation();
    const localApi = readLocalApi();
    if (!localApi) return;

    const isDefaultBot = bot.id === DEFAULT_BOT_ID;
    const isDeveloperApp = developerBotIds.has(bot.id);
    const isPinned = isDefaultBot || (!isDeveloperApp && pinnedIds.includes(bot.id));
    const unreadCount = unreadCountByBotId.get(bot.id) ?? 0;
    const isUnread = unreadCount > 0;
    const status = resolveBotSidebarStatus(bot, t, { isUnread, unreadCount });
    const canMarkUnread =
      !isUnread &&
      status.kind !== "attention" &&
      status.kind !== "running" &&
      status.kind !== "waiting" &&
      Boolean(bot.lastCompletedAt);

    const items = buildBotContextMenuItems({
      isDefaultBot,
      isPinned,
      isUnread,
      canMarkUnread,
      hasGroups: !isDeveloperApp && visibleGroups.length > 0,
      inGroup: !isDeveloperApp && Boolean(layout.botGroupById[bot.id]),
      t,
    });

    const selected = await localApi.contextMenu.show(
      items,
      { x: event.clientX, y: event.clientY },
      "mouse",
    );
    if (!selected) return;

    switch (selected) {
      case "new-chat":
        startNewChatForBot(bot);
        break;
      case "pin":
      case "unpin":
        togglePin(bot.id);
        break;
      case "mark-read":
        markReadNow(bot);
        break;
      case "mark-unread":
        markUnreadNow(bot);
        break;
      case "move-to-group":
        if (!isDeveloperApp) {
          setMoveBotTarget(bot);
        }
        break;
      case "remove-from-group":
        if (!isDeveloperApp) {
          updateLayout((prev) => moveBotToGroup(prev, bot.id, null));
        }
        break;
      case "settings":
        openBotSection(bot.id, "defaults");
        break;
      case "schedules":
        openBotSection(bot.id, "schedules");
        break;
      case "tasks":
        openBotSection(bot.id, "tasks");
        break;
      case "projects":
        openBotSection(bot.id, "projects");
        break;
      case "memories":
        openBotSection(bot.id, "memories");
        break;
      case "skills":
        openBotSection(bot.id, "skills");
        break;
      case "delete":
        if (!isDefaultBot) {
          setDeleteError(null);
          setConfirmDeleteBot(bot);
        }
        break;
    }
  };

  const handleConfirmDeleteBot = async () => {
    if (!confirmDeleteBot || confirmDeleteBot.id === DEFAULT_BOT_ID || deletingBot) return;
    const target = confirmDeleteBot;
    setDeletingBot(true);
    setDeleteError(null);
    try {
      await api.deleteBot(target.id);
      setPinnedIds((prev) => {
        if (!prev.includes(target.id)) return prev;
        const next = normalizePinnedBotIds(prev.filter((id) => id !== target.id));
        writeStoredPinnedBotIds(next);
        void api.updateBotSidebarPreferences({ pinnedBotIds: next }).catch(() => {});
        return next;
      });
      updateLayout((prev) => {
        const nextGroupById = { ...prev.botGroupById };
        delete nextGroupById[target.id];
        return {
          ...prev,
          botGroupById: nextGroupById,
          botOrder: prev.botOrder.filter((id) => id !== target.id),
        };
      });
      syncBotvisBots(
        bots.filter((entry) => entry.id !== target.id),
        activeEnvironmentId,
      );
      bumpBotvisEventVersion();
      setConfirmDeleteBot(null);
    } catch (err) {
      setDeleteError(
        err instanceof Error ? err.message : t("Failed to delete Bot", "删除 Bot 失败"),
      );
    } finally {
      setDeletingBot(false);
    }
  };

  const deleteBotDialog = (
    <AlertDialog
      open={confirmDeleteBot !== null}
      onOpenChange={(open) => {
        if (!open && !deletingBot) {
          setConfirmDeleteBot(null);
          setDeleteError(null);
        }
      }}
    >
      <AlertDialogPopup>
        <AlertDialogHeader>
          <AlertDialogTitle>
            {t(
              `Delete Bot "${confirmDeleteBot?.name ?? ""}"?`,
              `删除 Bot「${confirmDeleteBot?.name ?? ""}」？`,
            )}
          </AlertDialogTitle>
          <AlertDialogDescription>
            {t(
              "This permanently removes the Bot configuration and cannot be undone.",
              "删除后将永久移除该 Bot 的配置，此操作无法撤销。",
            )}
          </AlertDialogDescription>
        </AlertDialogHeader>
        {deleteError ? (
          <div className="px-6 pb-2 text-xs text-destructive-foreground">{deleteError}</div>
        ) : null}
        <AlertDialogFooter>
          <AlertDialogClose render={<Button variant="outline" size="sm" disabled={deletingBot} />}>
            {t("Cancel", "取消")}
          </AlertDialogClose>
          <Button
            variant="destructive"
            size="sm"
            disabled={deletingBot}
            onClick={() => void handleConfirmDeleteBot()}
          >
            {deletingBot ? t("Deleting...", "删除中...") : t("Delete", "删除")}
          </Button>
        </AlertDialogFooter>
      </AlertDialogPopup>
    </AlertDialog>
  );

  const level1Groups = useMemo(
    () => visibleGroups.filter((group) => group.parentId === null),
    [visibleGroups],
  );

  const childGroupsByParent = useMemo(() => {
    const map = new Map<string, BotSidebarGroup[]>();
    for (const group of visibleGroups) {
      if (group.parentId === null) continue;
      const list = map.get(group.parentId);
      if (list) {
        list.push(group);
      } else {
        map.set(group.parentId, [group]);
      }
    }
    return map;
  }, [visibleGroups]);

  const groupDialogElement = (
    <Dialog
      open={groupDialog !== null}
      onOpenChange={(open) => {
        if (!open) {
          setGroupDialog(null);
          setGroupNameInput("");
        }
      }}
    >
      <DialogPopup className="max-w-sm">
        <form
          onSubmit={(event) => {
            event.preventDefault();
            handleSubmitGroupDialog();
          }}
        >
          <DialogHeader>
            <DialogTitle>
              {groupDialog?.mode === "rename"
                ? t("Rename Group", "重命名分组")
                : groupDialog?.parentId
                  ? t("New Subgroup", "新建子分组")
                  : t("New Group", "新建分组")}
            </DialogTitle>
            <DialogDescription>
              {groupDialog?.mode === "rename"
                ? t("Enter a new name for this group.", "输入该分组的新名称。")
                : groupDialog?.parentId && groupDialog.parentName
                  ? t(
                      `Create a level-2 subgroup inside "${groupDialog.parentName}".`,
                      `在「${groupDialog.parentName}」下新建二级子分组。`,
                    )
                  : t(
                      "Organize your Bots into groups (up to 2 levels).",
                      "使用分组管理你的 Bot（最多支持 2 层）。",
                    )}
            </DialogDescription>
          </DialogHeader>
          <div className="px-6 py-2">
            <Input
              autoFocus
              value={groupNameInput}
              onChange={(event) => setGroupNameInput(event.target.value)}
              placeholder={t("Group name", "分组名称")}
              maxLength={40}
            />
          </div>
          <DialogFooter>
            <DialogClose render={<Button type="button" variant="outline" size="sm" />}>
              {t("Cancel", "取消")}
            </DialogClose>
            <Button type="submit" size="sm" disabled={groupNameInput.trim().length === 0}>
              {groupDialog?.mode === "rename" ? t("Save", "保存") : t("Create", "创建")}
            </Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );

  const moveBotDialogElement = (
    <Dialog
      open={moveBotTarget !== null}
      onOpenChange={(open) => {
        if (!open) setMoveBotTarget(null);
      }}
    >
      <DialogPopup className="max-w-sm">
        <DialogHeader>
          <DialogTitle>
            {t(
              `Move "${moveBotTarget?.name ?? ""}" to Group`,
              `将「${moveBotTarget?.name ?? ""}」移至分组`,
            )}
          </DialogTitle>
          <DialogDescription>
            {t("Choose a destination group for this Bot.", "选择该 Bot 所属的分组。")}
          </DialogDescription>
        </DialogHeader>
        <div className="flex max-h-72 flex-col gap-0.5 overflow-y-auto px-4 pb-3">
          {(() => {
            const currentGroupId = moveBotTarget
              ? (layout.botGroupById[moveBotTarget.id] ?? null)
              : null;
            return (
              <>
                <button
                  type="button"
                  onClick={() => {
                    if (moveBotTarget) {
                      updateLayout((prev) => moveBotToGroup(prev, moveBotTarget.id, null));
                    }
                    setMoveBotTarget(null);
                  }}
                  className="flex cursor-pointer items-center justify-between rounded-lg px-2.5 py-2 text-left text-xs transition-colors hover:bg-accent"
                >
                  <span className="text-muted-foreground">{t("Ungrouped", "未分组")}</span>
                  {currentGroupId === null ? <CheckIcon className="size-3.5 text-primary" /> : null}
                </button>
                {level1Groups.map((group) => {
                  const children = childGroupsByParent.get(group.id) ?? [];
                  return (
                    <div key={group.id} className="flex flex-col gap-0.5">
                      <button
                        type="button"
                        onClick={() => {
                          if (moveBotTarget) {
                            updateLayout((prev) =>
                              moveBotToGroup(prev, moveBotTarget.id, group.id),
                            );
                          }
                          setMoveBotTarget(null);
                        }}
                        className="flex cursor-pointer items-center justify-between rounded-lg px-2.5 py-2 text-left text-xs transition-colors hover:bg-accent"
                      >
                        <span className="flex min-w-0 items-center gap-2">
                          <FolderIcon className="size-3.5 shrink-0 text-muted-foreground" />
                          <span className="truncate font-medium">{group.name}</span>
                        </span>
                        {currentGroupId === group.id ? (
                          <CheckIcon className="size-3.5 shrink-0 text-primary" />
                        ) : null}
                      </button>
                      {children.map((child) => (
                        <button
                          key={child.id}
                          type="button"
                          onClick={() => {
                            if (moveBotTarget) {
                              updateLayout((prev) =>
                                moveBotToGroup(prev, moveBotTarget.id, child.id),
                              );
                            }
                            setMoveBotTarget(null);
                          }}
                          className="flex cursor-pointer items-center justify-between rounded-lg py-1.5 pr-2.5 pl-7 text-left text-xs transition-colors hover:bg-accent"
                        >
                          <span className="flex min-w-0 items-center gap-2">
                            <FolderIcon className="size-3 shrink-0 text-muted-foreground" />
                            <span className="truncate">{child.name}</span>
                          </span>
                          {currentGroupId === child.id ? (
                            <CheckIcon className="size-3.5 shrink-0 text-primary" />
                          ) : null}
                        </button>
                      ))}
                    </div>
                  );
                })}
              </>
            );
          })()}
        </div>
        <DialogFooter>
          <DialogClose render={<Button type="button" variant="outline" size="sm" />}>
            {t("Cancel", "取消")}
          </DialogClose>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );

  const allDialogs = (
    <>
      {deleteBotDialog}
      {groupDialogElement}
      {moveBotDialogElement}
    </>
  );

  const isOnBotWorkspace = pathname === "/botvis" && workspaceMode === "bot";

  const { pinnedBots, listBots } = useMemo(() => {
    const normalizedPinned = normalizePinnedBotIds(pinnedIds);
    const pinnedSet = new Set(normalizedPinned);
    const pinned: BotRosterItem[] = [];
    const rest: BotRosterItem[] = [];
    for (const bot of visibleRosterBots) {
      if (developerBotIds.has(bot.id)) {
        // Shown exclusively inside the auto-generated Developer Apps directory (Development / Testing)
        continue;
      }
      if (pinnedSet.has(bot.id)) {
        pinned.push(bot);
      } else {
        rest.push(bot);
      }
    }
    pinned.sort((a, b) => normalizedPinned.indexOf(a.id) - normalizedPinned.indexOf(b.id));
    return {
      pinnedBots: pinned,
      listBots: orderBotsStably(rest, layout.botOrder),
    };
  }, [developerBotIds, layout.botOrder, pinnedIds, visibleRosterBots]);

  const { botsByGroupId, ungroupedBots } = useMemo(() => {
    const validGroupIds = new Set(visibleGroups.map((group) => group.id));
    const grouped = new Map<string, BotRosterItem[]>();
    const ungrouped: BotRosterItem[] = [];
    for (const bot of listBots) {
      if (developerBotIds.has(bot.id)) continue;
      const assigned = layout.botGroupById[bot.id];
      if (assigned && validGroupIds.has(assigned)) {
        const list = grouped.get(assigned);
        if (list) {
          list.push(bot);
        } else {
          grouped.set(assigned, [bot]);
        }
      } else {
        ungrouped.push(bot);
      }
    }
    return { botsByGroupId: grouped, ungroupedBots: ungrouped };
  }, [developerBotIds, layout.botGroupById, listBots, visibleGroups]);

  const hasCustomBots = useMemo(() => bots.some((bot) => bot.id !== DEFAULT_BOT_ID), [bots]);
  const hasMacTrafficLights =
    isElectron && typeof navigator !== "undefined" && isMacPlatform(navigator.platform);

  if (compact) {
    const renderCompactBotTile = (bot: BotRosterItem, hero = false) => {
      const active = isOnBotWorkspace && selectedBotId === bot.id;
      const unreadCount = unreadCountByBotId.get(bot.id) ?? 0;
      const isUnread = unreadCount > 0;
      const status = resolveBotSidebarStatus(bot, t, { isUnread, unreadCount });
      const tooltipLabel = [
        bot.name,
        isStoreInstalledAiApp(bot) && gt("From Store"),
        status.fullLabel,
      ]
        .filter(Boolean)
        .join(" · ");
      return (
        <SidebarCompactTooltip key={bot.id} label={tooltipLabel}>
          <button
            type="button"
            aria-label={tooltipLabel}
            data-track={`nav.bot.${bot.id}`}
            data-bot-status={status.kind}
            data-bot-interactive=""
            data-active={active ? "true" : undefined}
            onClick={() => openBot(bot.id)}
            onContextMenu={(event) => void handleBotContextMenu(event, bot)}
            className={cn(
              "relative flex w-full cursor-pointer select-none items-center justify-center rounded-xl transition-[background-color,box-shadow,transform] duration-150 outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring active:scale-95",
              hero ? "h-10" : "h-9",
              active
                ? "bg-sidebar-row-selected text-sidebar-foreground ring-1 ring-inset ring-primary/15"
                : "text-sidebar-foreground/85 hover:bg-sidebar-row-hover/80 hover:text-sidebar-foreground",
            )}
          >
            <span className="group/avatar relative inline-flex items-center justify-center">
              <BotvisBotAvatar
                avatar={bot.avatar}
                botId={bot.id}
                state={resolveBotCharacterState(bot)}
                active={active}
                size={hero ? 30 : 26}
                devApp={isDevLocalAiApp(bot)}
                devBadgeLabel={t("DEV build (local sideload)", "开发版（本机侧载）")}
                storeApp={isStoreInstalledAiApp(bot)}
                storeBadgeRingClassName="ring-sidebar"
                decorative
              />
              {status.kind === "running" || status.kind === "waiting" ? (
                <BotActivityDot
                  kind={status.kind}
                  className={activityCorner}
                  dotClassName="ring-2 ring-sidebar"
                />
              ) : status.kind === "attention" ? (
                <span
                  aria-hidden="true"
                  className={cn(
                    activityCorner,
                    "size-2 rounded-full bg-[var(--botvis-signal,#e54826)] ring-2 ring-sidebar",
                  )}
                />
              ) : status.kind === "unread" ? (
                <span
                  aria-hidden="true"
                  className={cn(
                    activityCorner,
                    "size-2 rounded-full bg-emerald-500 ring-2 ring-sidebar",
                  )}
                />
              ) : null}
            </span>
          </button>
        </SidebarCompactTooltip>
      );
    };

    return (
      <div
        className="flex min-h-0 flex-1 flex-col overflow-hidden"
        data-botvis-sidebar-bots=""
        data-botvis-sidebar-compact=""
        onContextMenu={(event) => void handleSidebarPanelContextMenu(event)}
      >
        {/* Fixed 2×2 quick-action dock below the macOS traffic-lights clearance */}
        <div
          data-botvis-compact-dock=""
          className={cn(
            "shrink-0 border-b border-sidebar-border/60 px-1.5 pb-2",
            hasMacTrafficLights ? "pt-0.5" : "pt-2",
          )}
        >
          <div className="grid grid-cols-2 gap-1">
            <SidebarCompactTooltip label={gt("Toggle main sidebar")}>
              <button
                type="button"
                aria-label={gt("Toggle main sidebar")}
                data-track="sidebar.expand"
                onClick={expandCompactSidebar}
                className="inline-flex h-8 w-full cursor-pointer items-center justify-center rounded-lg border border-sidebar-border/60 bg-sidebar-row-hover/35 text-sidebar-muted-foreground transition-[background-color,border-color,color,transform] duration-150 outline-none hover:border-sidebar-border hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring active:scale-95"
              >
                <PanelLeftOpenIcon className="size-3.5" />
              </button>
            </SidebarCompactTooltip>
            <SidebarCompactTooltip
              label={t("Search Bots, projects, threads...", "搜索 Bot、项目、会话...")}
            >
              <button
                type="button"
                aria-label={t("Search", "搜索")}
                data-track="sidebar.botvis.search"
                onClick={() => openCommandPalette()}
                className="inline-flex h-8 w-full cursor-pointer items-center justify-center rounded-lg border border-sidebar-border/60 bg-sidebar-row-hover/35 text-sidebar-muted-foreground transition-[background-color,border-color,color,transform] duration-150 outline-none hover:border-sidebar-border hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring active:scale-95"
              >
                <SearchIcon className="size-3.5" />
              </button>
            </SidebarCompactTooltip>
            <SessionCenterCompactButton />
            <SidebarInboxButton variant="compact-tile" />
          </div>
        </div>

        {/* Independently scrollable 2-column Bot avatar rail */}
        <ScrollArea
          hideScrollbars
          scrollFade
          scrollFadePadding={false}
          viewportTabIndex={-1}
          className="h-auto min-h-0 flex-1 [&>[data-slot=scroll-area-viewport]]:[--fade-size:0.75rem]"
        >
          <div className="flex flex-col px-1.5 py-2" data-botvis-compact-bot-grid="">
            {pinnedBots.length > 0 ? (
              <div
                className={cn(pinnedBots.length === 1 ? "flex flex-col" : "grid grid-cols-2 gap-1")}
                data-botvis-compact-pinned=""
              >
                {pinnedBots.map((bot) => renderCompactBotTile(bot, pinnedBots.length === 1))}
              </div>
            ) : null}

            {pinnedBots.length > 0 && listBots.length > 0 ? (
              <div aria-hidden="true" className="mx-1.5 my-1.5 h-px bg-sidebar-border/60" />
            ) : null}

            {listBots.length > 0 ? (
              <div className="grid grid-cols-2 gap-1" data-botvis-compact-list="">
                {listBots.map((bot) => renderCompactBotTile(bot, false))}
              </div>
            ) : null}

            {devDirectory.tree.visible ? (
              <SidebarCompactTooltip label={t("Developer Apps", "开发者应用")}>
                <button
                  type="button"
                  aria-label={t("Developer Apps", "开发者应用")}
                  data-track="nav.botvis.developer_directory"
                  onClick={expandCompactSidebar}
                  className="mt-1.5 inline-flex h-8 w-full cursor-pointer items-center justify-center rounded-lg border border-sidebar-border/75 bg-sidebar-row-hover/35 text-primary transition-[background-color,border-color,color,transform] duration-150 outline-none hover:border-primary/40 hover:bg-sidebar-row-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring active:scale-95"
                >
                  <Code2Icon className="size-3.5" />
                </button>
              </SidebarCompactTooltip>
            ) : null}

            <SidebarCompactTooltip label={t("New Bot", "新建 Bot")}>
              <button
                type="button"
                aria-label={t("New Bot", "新建 Bot")}
                data-track="nav.botvis.new_bot"
                onClick={createBot}
                className="mt-1.5 inline-flex h-8 w-full cursor-pointer items-center justify-center rounded-lg border border-dashed border-sidebar-border/75 text-sidebar-muted-foreground transition-[background-color,border-color,color,transform] duration-150 outline-none hover:border-sidebar-border hover:bg-sidebar-row-hover/70 hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring active:scale-95"
              >
                <PlusIcon className="size-3.5" />
              </button>
            </SidebarCompactTooltip>
          </div>
        </ScrollArea>
        {allDialogs}
      </div>
    );
  }

  const allBotIds = bots.map((entry) => entry.id);

  const renderBotRow = (
    bot: BotRosterItem,
    groupId: string | null,
    options?: { readonly isPinned?: boolean },
  ) => {
    const isPinned = options?.isPinned === true;
    const isDefaultBot = bot.id === DEFAULT_BOT_ID;
    const active = isOnBotWorkspace && selectedBotId === bot.id;
    const unreadCount = unreadCountByBotId.get(bot.id) ?? 0;
    const isUnread = unreadCount > 0;
    const status = resolveBotSidebarStatus(bot, t, { isUnread, unreadCount });
    const preview =
      status.kind === "running"
        ? (formatSidebarPreviewText(bot.lastMessagePreview) ??
          status.fullLabel ??
          resolveBotSidebarPreview(bot, t("Ready to chat...", "已就绪，点击开始对话..."), locale))
        : resolveBotSidebarPreview(bot, t("Ready to chat...", "已就绪，点击开始对话..."), locale);
    const accessibleLabel = status.fullLabel ? `${bot.name} · ${status.fullLabel}` : bot.name;
    const dragKind = isPinned ? "pinned-bot" : "bot";
    const isDragging = dragPayload?.kind === dragKind && dragPayload.botId === bot.id;
    const dropPosition =
      dropIndicator?.kind === dragKind && dropIndicator.botId === bot.id
        ? dropIndicator.position
        : null;

    const handleDragStart = (event: ReactDragEvent<HTMLDivElement>) => {
      if (isPinned && isDefaultBot) return;
      event.stopPropagation();
      event.dataTransfer.effectAllowed = "move";
      event.dataTransfer.setData("text/plain", `${isPinned ? "pinned" : "bot"}:${bot.id}`);
      setDragPayload({ kind: dragKind, botId: bot.id });
    };

    const handleDragOver = (event: ReactDragEvent<HTMLDivElement>) => {
      if (dragPayload?.kind !== dragKind || dragPayload.botId === bot.id) return;
      event.preventDefault();
      event.stopPropagation();
      event.dataTransfer.dropEffect = "move";
      const rect = event.currentTarget.getBoundingClientRect();
      const position: "before" | "after" =
        event.clientY < rect.top + rect.height / 2 ? "before" : "after";
      setDropIndicator((prev) =>
        prev?.kind === dragKind && prev.botId === bot.id && prev.position === position
          ? prev
          : { kind: dragKind, botId: bot.id, position },
      );
    };

    const handleDrop = (event: ReactDragEvent<HTMLDivElement>) => {
      if (dragPayload?.kind !== dragKind || dragPayload.botId === bot.id) return;
      event.preventDefault();
      event.stopPropagation();
      const rect = event.currentTarget.getBoundingClientRect();
      const position: "before" | "after" =
        event.clientY < rect.top + rect.height / 2 ? "before" : "after";
      if (isPinned) {
        setPinnedIds((prev) => {
          const next = reorderPinnedBotIds(prev, {
            defaultBotId: DEFAULT_BOT_ID,
            draggedBotId: dragPayload.botId,
            targetBotId: bot.id,
            position,
          });
          writeStoredPinnedBotIds(next);
          void api.updateBotSidebarPreferences({ pinnedBotIds: next }).catch(() => {});
          return next;
        });
      } else {
        updateLayout((prev) =>
          reorderBotInLayout(prev, {
            allBotIds,
            draggedBotId: dragPayload.botId,
            targetBotId: bot.id,
            position,
            targetGroupId: groupId,
          }),
        );
      }
      clearDragState();
    };

    return (
      <div
        key={bot.id}
        draggable={!isPinned || !isDefaultBot}
        onDragStart={handleDragStart}
        onDragOver={handleDragOver}
        onDrop={handleDrop}
        onDragEnd={clearDragState}
        onContextMenu={(event) => void handleBotContextMenu(event, bot)}
        className={`group/bot-row relative flex items-center ${isDragging ? "opacity-45" : ""}`}
      >
        {dropPosition === "before" ? (
          <span
            aria-hidden="true"
            className="pointer-events-none absolute top-0 right-2 left-2 z-10 h-0.5 rounded-full bg-primary"
          />
        ) : null}
        {dropPosition === "after" ? (
          <span
            aria-hidden="true"
            className="pointer-events-none absolute right-2 bottom-0 left-2 z-10 h-0.5 rounded-full bg-primary"
          />
        ) : null}
        <button
          type="button"
          aria-label={accessibleLabel}
          data-track={`nav.bot.${bot.id}`}
          data-bot-status={status.kind}
          data-bot-pinned={isPinned ? "true" : undefined}
          data-bot-interactive=""
          data-active={active ? "true" : undefined}
          onClick={() => openBot(bot.id)}
          className={`relative flex min-w-0 flex-1 cursor-pointer select-none items-center gap-3 rounded-xl p-2 text-left transition-[background-color,transform] duration-150 outline-none focus-visible:ring-2 focus-visible:ring-ring active:scale-[0.985] ${
            active
              ? "bg-sidebar-row-selected text-sidebar-foreground ring-1 ring-inset ring-primary/15"
              : "text-sidebar-foreground hover:bg-sidebar-row-hover/75"
          }`}
        >
          <div className="group/avatar relative flex size-10 shrink-0 items-center justify-center">
            <BotvisBotAvatar
              avatar={bot.avatar}
              botId={bot.id}
              state={resolveBotCharacterState(bot)}
              active={active}
              size={40}
              devApp={isDevLocalAiApp(bot)}
              devBadgeLabel={t("DEV build (local sideload)", "开发版（本机侧载）")}
              storeApp={isStoreInstalledAiApp(bot)}
              storeBadgeRingClassName="ring-sidebar"
              decorative
            />
            {status.kind === "running" ? (
              <BotActivityDot
                kind="running"
                label={status.fullLabel}
                className={activityCorner}
                dotClassName="ring-2 ring-sidebar"
              />
            ) : status.kind === "waiting" ? (
              <BotActivityDot
                kind="waiting"
                label={status.fullLabel}
                className={activityCorner}
                dotClassName="ring-2 ring-sidebar"
              />
            ) : status.kind === "attention" ? (
              <span
                aria-label={status.fullLabel ?? undefined}
                className={cn(
                  activityCorner,
                  "size-2.5 rounded-full bg-amber-500 ring-2 ring-sidebar",
                )}
              />
            ) : status.kind === "unread" ? (
              <span
                aria-label={status.fullLabel ?? undefined}
                className={cn(
                  activityCorner,
                  "size-2.5 rounded-full bg-emerald-500 ring-2 ring-sidebar",
                )}
              />
            ) : null}
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex items-center justify-between gap-1.5">
              <span className="flex min-w-0 items-center gap-1">
                {isPinned ? (
                  <PinIcon
                    aria-hidden="true"
                    data-botvis-pinned-row-icon=""
                    className="size-3 shrink-0 text-sidebar-muted-foreground/80"
                  />
                ) : null}
                <span
                  className={`truncate text-[14px] leading-snug text-sidebar-foreground ${
                    active || status.kind === "unread" ? "font-semibold" : "font-medium"
                  }`}
                >
                  {bot.name}
                </span>
                {isDevLocalAiApp(bot) ? (
                  <span
                    data-botvis-dev-app-pill=""
                    className="inline-flex shrink-0 items-center rounded-full border border-amber-500/40 bg-amber-500/15 px-1.5 py-0.5 text-[9.5px] leading-none font-bold tracking-tight text-amber-800 dark:text-amber-200"
                  >
                    {t("DEV", "开发版")}
                  </span>
                ) : null}
              </span>
              {status.kind !== "idle" && status.compactLabel ? (
                <span className="inline-flex shrink-0 transition-opacity group-hover/bot-row:opacity-0">
                  <SidebarStatusPill kind={status.kind} label={status.compactLabel} />
                </span>
              ) : null}
            </div>
            <p className="mt-0.5 flex min-w-0 items-center gap-1 text-xs leading-snug text-sidebar-muted-foreground">
              {isStoreInstalledAiApp(bot) ? <StoreSourceLabel /> : null}
              <span className="truncate">
                {!hasCustomBots && status.kind === "idle" && !bot.lastMessagePreview
                  ? (localizeBuiltInBotRoleLabel(bot.customRoleLabel, locale) ?? preview)
                  : preview}
              </span>
            </p>
          </div>
        </button>

        {status.kind === "attention" || !isPinned || !isDefaultBot ? (
          <div className="pointer-events-none absolute top-2 right-2 hidden items-center gap-0.5 rounded-md bg-sidebar/95 p-0.5 shadow-2xs group-hover/bot-row:pointer-events-auto group-hover/bot-row:flex">
            {status.kind === "attention" ? (
              <Tooltip>
                <TooltipTrigger
                  render={
                    <button
                      type="button"
                      aria-label={status.fullLabel ?? status.compactLabel ?? undefined}
                      onClick={(e) => {
                        e.stopPropagation();
                        openBotAttention(bot);
                      }}
                      className="inline-flex h-5 cursor-pointer items-center gap-1 rounded-full bg-[var(--botvis-signal,#e54826)]/15 px-1.5 text-[10px] leading-none font-medium text-[var(--botvis-signal,#e54826)] transition-colors hover:bg-[var(--botvis-signal,#e54826)]/25"
                    >
                      <span
                        aria-hidden="true"
                        className="size-1.5 shrink-0 rounded-full bg-[var(--botvis-signal,#e54826)]"
                      />
                      <span className="tabular-nums">{status.compactLabel}</span>
                    </button>
                  }
                />
                <TooltipPopup side="right">
                  {status.fullLabel} · {t("Click to resolve", "点击处理")}
                </TooltipPopup>
              </Tooltip>
            ) : null}
            {!isPinned || !isDefaultBot ? (
              <button
                type="button"
                aria-label={isPinned ? t("Unpin Bot", "取消置顶") : t("Pin Bot", "置顶 Bot")}
                onClick={(e) => {
                  e.stopPropagation();
                  togglePin(bot.id);
                }}
                className="inline-flex size-5 cursor-pointer items-center justify-center rounded text-sidebar-muted-foreground transition-colors hover:bg-sidebar-row-hover hover:text-sidebar-foreground"
              >
                {isPinned ? <PinOffIcon className="size-3" /> : <PinIcon className="size-3" />}
              </button>
            ) : null}
          </div>
        ) : null}
      </div>
    );
  };

  const renderBotCard = (
    bot: BotRosterItem,
    options: {
      readonly isPinned: boolean;
      readonly groupId: string | null;
      readonly showPinBadge?: boolean;
    },
  ) => {
    const { isPinned, groupId, showPinBadge = false } = options;
    const active = isOnBotWorkspace && selectedBotId === bot.id;
    const unreadCount = unreadCountByBotId.get(bot.id) ?? 0;
    const isUnread = unreadCount > 0;
    const status = resolveBotSidebarStatus(bot, t, { isUnread, unreadCount });
    const isDefaultBot = bot.id === DEFAULT_BOT_ID;
    const accessibleLabel = status.fullLabel ? `${bot.name} · ${status.fullLabel}` : bot.name;
    const dragKind = isPinned ? "pinned-bot" : "bot";
    const isDraggingCard = dragPayload?.kind === dragKind && dragPayload.botId === bot.id;
    const cardDropPos =
      dropIndicator?.kind === dragKind && dropIndicator.botId === bot.id
        ? dropIndicator.position
        : null;

    return (
      <div
        key={bot.id}
        draggable={!isPinned || !isDefaultBot}
        onDragStart={(event) => {
          if (isPinned && isDefaultBot) return;
          event.stopPropagation();
          event.dataTransfer.effectAllowed = "move";
          event.dataTransfer.setData("text/plain", `${isPinned ? "pinned" : "bot"}:${bot.id}`);
          setDragPayload({ kind: dragKind, botId: bot.id });
        }}
        onDragOver={(event) => {
          if (dragPayload?.kind !== dragKind || dragPayload.botId === bot.id) return;
          event.preventDefault();
          event.stopPropagation();
          event.dataTransfer.dropEffect = "move";
          const rect = event.currentTarget.getBoundingClientRect();
          const position: "before" | "after" =
            event.clientX < rect.left + rect.width / 2 ? "before" : "after";
          setDropIndicator((prev) =>
            prev?.kind === dragKind && prev.botId === bot.id && prev.position === position
              ? prev
              : { kind: dragKind, botId: bot.id, position },
          );
        }}
        onDrop={(event) => {
          if (dragPayload?.kind !== dragKind || dragPayload.botId === bot.id) return;
          event.preventDefault();
          event.stopPropagation();
          const rect = event.currentTarget.getBoundingClientRect();
          const position: "before" | "after" =
            event.clientX < rect.left + rect.width / 2 ? "before" : "after";
          if (isPinned) {
            setPinnedIds((prev) => {
              const next = reorderPinnedBotIds(prev, {
                defaultBotId: DEFAULT_BOT_ID,
                draggedBotId: dragPayload.botId,
                targetBotId: bot.id,
                position,
              });
              writeStoredPinnedBotIds(next);
              void api.updateBotSidebarPreferences({ pinnedBotIds: next }).catch(() => {});
              return next;
            });
          } else {
            updateLayout((prev) =>
              reorderBotInLayout(prev, {
                allBotIds,
                draggedBotId: dragPayload.botId,
                targetBotId: bot.id,
                position,
                targetGroupId: groupId,
              }),
            );
          }
          clearDragState();
        }}
        onDragEnd={clearDragState}
        className={`group/pinned-bot relative min-w-0 ${isDraggingCard ? "opacity-45" : ""}`}
        onContextMenu={(event) => void handleBotContextMenu(event, bot)}
      >
        {cardDropPos === "before" ? (
          <span
            aria-hidden="true"
            className="pointer-events-none absolute top-1 bottom-1 left-0 z-10 w-0.5 rounded-full bg-primary"
          />
        ) : null}
        {cardDropPos === "after" ? (
          <span
            aria-hidden="true"
            className="pointer-events-none absolute top-1 right-0 bottom-1 z-10 w-0.5 rounded-full bg-primary"
          />
        ) : null}
        <button
          type="button"
          aria-label={accessibleLabel}
          data-track={`nav.bot.${bot.id}`}
          data-bot-status={status.kind}
          data-bot-pinned={isPinned ? "true" : undefined}
          data-bot-interactive=""
          data-active={active ? "true" : undefined}
          onClick={() => openBot(bot.id)}
          className={`relative flex h-full w-full cursor-pointer select-none flex-col items-center gap-1 rounded-2xl px-1 py-2 text-center transition-[background-color,color,transform] duration-150 outline-none focus-visible:ring-2 focus-visible:ring-ring active:scale-[0.97] ${
            active
              ? "bg-sidebar-row-selected text-sidebar-foreground ring-1 ring-inset ring-primary/15"
              : "bg-card/55 text-sidebar-foreground/85 ring-1 ring-inset ring-sidebar-border/60 hover:bg-sidebar-row-hover hover:text-sidebar-foreground"
          }`}
        >
          {showPinBadge && isPinned ? (
            <PinIcon
              aria-hidden="true"
              data-botvis-pinned-card-icon=""
              className="pointer-events-none absolute top-1.5 left-1.5 size-2.5 text-sidebar-muted-foreground/75"
            />
          ) : null}
          <div className="group/avatar relative flex size-[44px] items-center justify-center">
            <BotvisBotAvatar
              avatar={bot.avatar}
              botId={bot.id}
              state={resolveBotCharacterState(bot)}
              active={active}
              size={42}
              devApp={isDevLocalAiApp(bot)}
              devBadgeLabel={t("DEV build (local sideload)", "开发版（本机侧载）")}
              storeApp={isStoreInstalledAiApp(bot)}
              storeBadgeRingClassName="ring-sidebar"
              decorative
            />
            {status.kind === "running" ? (
              <BotActivityDot
                kind="running"
                label={status.fullLabel}
                className={activityCorner}
                dotClassName="ring-2 ring-sidebar"
              />
            ) : status.kind === "waiting" ? (
              <BotActivityDot
                kind="waiting"
                label={status.fullLabel}
                className={activityCorner}
                dotClassName="ring-2 ring-sidebar"
              />
            ) : status.kind === "attention" ? (
              <span
                aria-label={status.fullLabel ?? undefined}
                className={cn(
                  activityCorner,
                  "flex min-w-4 items-center justify-center rounded-full bg-[var(--botvis-signal,#e54826)] px-1 font-mono text-[9px] font-semibold text-white ring-2 ring-sidebar",
                )}
              >
                {status.count}
              </span>
            ) : status.kind === "unread" ? (
              <span
                aria-label={status.fullLabel ?? undefined}
                className={cn(
                  activityCorner,
                  "size-2.5 rounded-full bg-emerald-500 ring-2 ring-sidebar",
                )}
              />
            ) : null}
          </div>
          <span
            className={`w-full truncate text-[11.5px] leading-tight ${
              active || status.kind === "unread"
                ? "font-semibold text-sidebar-foreground"
                : "font-medium"
            }`}
          >
            {bot.name}
          </span>
          {isStoreInstalledAiApp(bot) ? <StoreSourceLabel /> : null}
          {isDevLocalAiApp(bot) ? (
            <span
              data-botvis-dev-app-pill=""
              className="inline-flex max-w-full items-center rounded-full border border-amber-500/40 bg-amber-500/15 px-1.5 py-0.5 text-[9px] leading-none font-bold tracking-tight text-amber-800 dark:text-amber-200"
            >
              {t("DEV", "开发版")}
            </span>
          ) : null}
          {status.kind === "running" ? (
            <span
              ref={observeVisibleAnimation}
              data-visible-animation=""
              data-botvis-status-pill="running"
              className="inline-flex min-w-0 max-w-full items-center gap-1 text-[10px] leading-tight font-medium text-sky-700 motion-safe:animate-status-breathe dark:text-sky-400"
            >
              <BreathingStatusDot
                observe={false}
                className="size-1.5"
                dotClassName="bg-sky-500"
                haloClassName="bg-sky-500/45"
              />
              <span className="truncate">{status.compactLabel}</span>
            </span>
          ) : status.kind === "waiting" ? (
            <span className="inline-flex max-w-full items-center gap-1 truncate text-[10px] leading-tight font-medium text-muted-foreground">
              <span
                aria-hidden="true"
                className="size-1.5 shrink-0 rounded-full bg-muted-foreground"
              />
              <span className="truncate">{status.compactLabel}</span>
            </span>
          ) : status.kind === "attention" ? (
            <span className="inline-flex max-w-full items-center gap-1 truncate text-[10px] leading-tight font-medium text-amber-700 dark:text-amber-300">
              <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-amber-500" />
              <span className="truncate">{status.compactLabel}</span>
            </span>
          ) : status.kind === "unread" ? (
            <span className="inline-flex max-w-full items-center gap-1 truncate text-[10px] leading-tight font-medium text-emerald-600 dark:text-emerald-400">
              <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-emerald-500" />
              <span className="truncate">{status.compactLabel}</span>
            </span>
          ) : null}
        </button>

        {!isPinned || !isDefaultBot ? (
          <button
            type="button"
            aria-label={isPinned ? t("Unpin Bot", "取消置顶") : t("Pin Bot", "置顶 Bot")}
            onClick={(e) => {
              e.stopPropagation();
              togglePin(bot.id);
            }}
            className="pointer-events-none absolute top-1 right-1 inline-flex size-5 scale-90 cursor-pointer items-center justify-center rounded-full bg-sidebar/90 text-sidebar-muted-foreground opacity-0 transition-[opacity,transform,background-color,color] duration-150 group-hover/pinned-bot:pointer-events-auto group-hover/pinned-bot:scale-100 group-hover/pinned-bot:opacity-100 hover:bg-sidebar-row-hover hover:text-sidebar-foreground"
          >
            {isPinned ? <PinOffIcon className="size-2.5" /> : <PinIcon className="size-2.5" />}
          </button>
        ) : null}
      </div>
    );
  };

  const renderGroupNode = (group: BotSidebarGroup, depth: 1 | 2) => {
    const directBots = botsByGroupId.get(group.id) ?? [];
    const childGroups = depth === 1 ? (childGroupsByParent.get(group.id) ?? []) : [];
    const subtreeBots =
      depth === 1
        ? [...directBots, ...childGroups.flatMap((child) => botsByGroupId.get(child.id) ?? [])]
        : directBots;
    const totalCount = subtreeBots.length;
    const hasAttention = subtreeBots.some(
      (b) => (b.pendingConfirmations ?? 0) > 0 || b.approvals > 0 || b.needsAction > 0,
    );
    const hasRunning = !hasAttention && subtreeBots.some((b) => b.running > 0);
    const hasWaiting = !hasAttention && !hasRunning && subtreeBots.some((b) => b.waiting > 0);
    const hasUnread =
      !hasAttention &&
      !hasRunning &&
      !hasWaiting &&
      subtreeBots.some((b) => (unreadCountByBotId.get(b.id) ?? 0) > 0);

    const isDraggingGroup = dragPayload?.kind === "group" && dragPayload.groupId === group.id;
    const isBotDropTarget =
      dropIndicator?.kind === "group-into" && dropIndicator.groupId === group.id;
    const groupOrderPos =
      dropIndicator?.kind === "group-order" && dropIndicator.groupId === group.id
        ? dropIndicator.position
        : null;

    const handleGroupDragStart = (event: ReactDragEvent<HTMLDivElement>) => {
      event.stopPropagation();
      event.dataTransfer.effectAllowed = "move";
      event.dataTransfer.setData("text/plain", `group:${group.id}`);
      setDragPayload({ kind: "group", groupId: group.id, parentId: group.parentId });
    };

    const handleGroupDragOver = (event: ReactDragEvent<HTMLDivElement>) => {
      if (!dragPayload) return;
      if (dragPayload.kind === "bot") {
        event.preventDefault();
        event.stopPropagation();
        event.dataTransfer.dropEffect = "move";
        setDropIndicator((prev) =>
          prev?.kind === "group-into" && prev.groupId === group.id
            ? prev
            : { kind: "group-into", groupId: group.id },
        );
        return;
      }
      if (
        dragPayload.kind === "group" &&
        dragPayload.groupId !== group.id &&
        dragPayload.parentId === group.parentId
      ) {
        event.preventDefault();
        event.stopPropagation();
        event.dataTransfer.dropEffect = "move";
        const rect = event.currentTarget.getBoundingClientRect();
        const position: "before" | "after" =
          event.clientY < rect.top + rect.height / 2 ? "before" : "after";
        setDropIndicator((prev) =>
          prev?.kind === "group-order" && prev.groupId === group.id && prev.position === position
            ? prev
            : { kind: "group-order", groupId: group.id, position },
        );
      }
    };

    const handleGroupDrop = (event: ReactDragEvent<HTMLDivElement>) => {
      if (!dragPayload) return;
      if (dragPayload.kind === "bot") {
        event.preventDefault();
        event.stopPropagation();
        if (!developerBotIds.has(dragPayload.botId)) {
          updateLayout((prev) => moveBotToGroup(prev, dragPayload.botId, group.id));
        }
        clearDragState();
        return;
      }
      if (
        dragPayload.kind === "group" &&
        dragPayload.groupId !== group.id &&
        dragPayload.parentId === group.parentId
      ) {
        event.preventDefault();
        event.stopPropagation();
        const rect = event.currentTarget.getBoundingClientRect();
        const position: "before" | "after" =
          event.clientY < rect.top + rect.height / 2 ? "before" : "after";
        updateLayout((prev) =>
          reorderBotGroup(prev, {
            draggedGroupId: dragPayload.groupId,
            targetGroupId: group.id,
            position,
          }),
        );
        clearDragState();
      }
    };

    return (
      <div
        key={group.id}
        data-botvis-group={group.id}
        data-botvis-group-depth={depth}
        className={`relative flex flex-col ${isDraggingGroup ? "opacity-45" : ""}`}
      >
        <div
          draggable
          onDragStart={handleGroupDragStart}
          onDragOver={handleGroupDragOver}
          onDrop={handleGroupDrop}
          onDragEnd={clearDragState}
          onContextMenu={(event) => void handleGroupContextMenu(event, group)}
          className="group/bot-group relative flex items-center"
        >
          {groupOrderPos === "before" ? (
            <span
              aria-hidden="true"
              className="pointer-events-none absolute top-0 right-1.5 left-1.5 z-10 h-0.5 rounded-full bg-primary"
            />
          ) : null}
          {groupOrderPos === "after" ? (
            <span
              aria-hidden="true"
              className="pointer-events-none absolute right-1.5 bottom-0 left-1.5 z-10 h-0.5 rounded-full bg-primary"
            />
          ) : null}
          <button
            type="button"
            onClick={() => updateLayout((prev) => toggleBotGroupCollapsed(prev, group.id))}
            className={`flex min-w-0 flex-1 cursor-pointer select-none items-center gap-1.5 rounded-lg px-2 py-1.5 text-left text-xs transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring ${
              isBotDropTarget
                ? "bg-primary/12 text-sidebar-foreground ring-1 ring-primary/50"
                : "text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground"
            }`}
          >
            {group.collapsed ? (
              <ChevronRightIcon className="size-3.5 shrink-0 opacity-75" />
            ) : (
              <ChevronDownIcon className="size-3.5 shrink-0 opacity-75" />
            )}
            {group.collapsed ? (
              <FolderIcon className="size-3.5 shrink-0 opacity-80" />
            ) : (
              <FolderOpenIcon className="size-3.5 shrink-0 opacity-80" />
            )}
            <span className="min-w-0 flex-1 truncate font-medium">{group.name}</span>
            {group.collapsed && hasAttention ? (
              <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-amber-500" />
            ) : group.collapsed && hasRunning ? (
              <BreathingStatusDot
                className="size-1.5"
                dotClassName="bg-sky-500"
                haloClassName="bg-sky-500/45"
              />
            ) : group.collapsed && hasWaiting ? (
              <span
                aria-hidden="true"
                className="size-1.5 shrink-0 rounded-full bg-muted-foreground"
              />
            ) : group.collapsed && hasUnread ? (
              <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-emerald-500" />
            ) : null}
            <span className="shrink-0 font-mono text-[10px] tabular-nums opacity-65">
              {totalCount}
            </span>
          </button>
        </div>

        {!group.collapsed ? (
          <div
            className={`flex flex-col gap-0.5 ${
              depth === 1
                ? "ml-2.5 border-l border-sidebar-border/60 pl-1.5"
                : "ml-2 border-l border-sidebar-border/40 pl-1.5"
            }`}
          >
            {sidebarBotLayout === "cards" && directBots.length > 0 ? (
              <div
                className="grid grid-cols-[repeat(auto-fill,minmax(4.5rem,1fr))] gap-1.5 py-1"
                data-botvis-group-card-grid=""
              >
                {directBots.map((bot) =>
                  renderBotCard(bot, { isPinned: false, groupId: group.id }),
                )}
              </div>
            ) : (
              directBots.map((bot) => renderBotRow(bot, group.id))
            )}
            {childGroups.map((child) => renderGroupNode(child, 2))}
            {directBots.length === 0 && childGroups.length === 0 ? (
              <div
                onDragOver={handleGroupDragOver}
                onDrop={handleGroupDrop}
                className={`rounded-lg px-2 py-1.5 text-[11px] transition-colors ${
                  isBotDropTarget
                    ? "bg-primary/10 text-sidebar-foreground"
                    : "text-sidebar-muted-foreground/70"
                }`}
              >
                {t("Drag Bots here", "拖入 Bot 到此分组")}
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
    );
  };

  return (
    <div
      className="flex min-h-0 flex-1 flex-col overflow-hidden"
      data-botvis-sidebar-bots=""
      data-botvis-bot-layout={sidebarBotLayout}
      onContextMenu={(event) => void handleSidebarPanelContextMenu(event)}
    >
      {/* Fixed header: titlebar action row (aligned after macOS traffic lights when present) + pinned bots grid */}
      <div
        className="@container/sidebar-header flex shrink-0 flex-col"
        data-botvis-sidebar-fixed=""
      >
        {/* Top action bar: single row when wide, wraps action icons cleanly onto a second row when narrow */}
        <div
          className={cn(
            "relative z-20 flex shrink-0 flex-col",
            hasMacTrafficLights
              ? "@[256px]/sidebar-header:flex-row @[256px]/sidebar-header:items-center @[256px]/sidebar-header:gap-2 @[256px]/sidebar-header:pr-3"
              : "@[184px]/sidebar-header:flex-row @[184px]/sidebar-header:items-center @[184px]/sidebar-header:gap-2 @[184px]/sidebar-header:pr-3",
          )}
          data-botvis-sidebar-header=""
        >
          <div
            className={cn(
              "flex h-11 min-w-0 shrink-0 items-center pr-3 md:h-[var(--workspace-topbar-height)]",
              isElectron && "drag-region",
              hasMacTrafficLights
                ? "pl-3 md:pl-21.5 @[256px]/sidebar-header:flex-1 @[256px]/sidebar-header:pr-0"
                : "pl-3 @[184px]/sidebar-header:flex-1 @[184px]/sidebar-header:pr-0",
            )}
          >
            <div
              className={cn(
                "flex min-w-0 items-center",
                hasMacTrafficLights && "md:translate-y-0.5",
              )}
            >
              <SidebarVersionBadge showInbox={false} />
            </div>
          </div>

          <div
            data-botvis-sidebar-actions=""
            className={cn(
              "flex shrink-0 flex-wrap items-center gap-1 px-3 pb-2 [-webkit-app-region:no-drag]",
              hasMacTrafficLights
                ? "@[256px]/sidebar-header:flex-nowrap @[256px]/sidebar-header:px-0 @[256px]/sidebar-header:pb-0"
                : "@[184px]/sidebar-header:flex-nowrap @[184px]/sidebar-header:px-0 @[184px]/sidebar-header:pb-0",
            )}
          >
            <SidebarInboxButton size="sm" />

            <BotvisMoreActionsButton placement="header" size="sm" />
          </div>
        </div>

        <SessionCenterMenu />
        <h2 className="mt-3 mb-1 px-5 text-xs font-semibold text-sidebar-muted-foreground">
          {gt("My Bots")}
        </h2>

        {/* Adaptive Pinned Bots Grid (hybrid layout: fixed above the scrollable bot list) */}
        {sidebarBotLayout === "hybrid" && pinnedBots.length > 0 ? (
          <div
            className={cn(
              "grid max-h-[30dvh] gap-1.5 overflow-y-auto px-2.5 pt-1 pb-2",
              hasCustomBots ? "grid-cols-[repeat(auto-fill,minmax(4.5rem,1fr))]" : "grid-cols-1",
            )}
            data-botvis-pinned-grid=""
          >
            {pinnedBots.map((bot) =>
              hasCustomBots
                ? renderBotCard(bot, { isPinned: true, groupId: null })
                : renderBotRow(bot, null, { isPinned: true }),
            )}
          </div>
        ) : null}
      </div>

      {/* Scrollable Bot List: only this region scrolls */}
      <ScrollArea
        hideScrollbars
        scrollFade
        scrollFadePadding={false}
        viewportTabIndex={-1}
        className="h-auto min-h-0 flex-1 [&>[data-slot=scroll-area-viewport]]:[--fade-size:0.75rem]"
      >
        <div
          className="flex min-h-full flex-col px-2 pt-0.5 pb-[calc(var(--sidebar-scroll-bottom,0px)+0.5rem)]"
          data-botvis-bot-list-scroll-content=""
          onDragOver={(event) => {
            if (dragPayload?.kind !== "bot" || !layout.botGroupById[dragPayload.botId]) return;
            event.preventDefault();
            event.dataTransfer.dropEffect = "move";
            setDropIndicator((prev) =>
              prev?.kind === "root-ungrouped" ? prev : { kind: "root-ungrouped" },
            );
          }}
          onDrop={(event) => {
            if (dragPayload?.kind !== "bot" || !layout.botGroupById[dragPayload.botId]) return;
            event.preventDefault();
            updateLayout((prev) => moveBotToGroup(prev, dragPayload.botId, null));
            clearDragState();
          }}
        >
          {/* List layout: pinned Bots render at the top of the list with a pin icon */}
          {sidebarBotLayout === "list" && pinnedBots.length > 0 ? (
            <div
              className={cn(
                "flex flex-col gap-1",
                (devDirectory.tree.visible ||
                  level1Groups.length > 0 ||
                  ungroupedBots.length > 0) &&
                  "mb-1.5 border-b border-sidebar-border/50 pb-1.5",
              )}
              data-botvis-pinned-list=""
            >
              {pinnedBots.map((bot) => renderBotRow(bot, null, { isPinned: true }))}
            </div>
          ) : null}

          {/* Cards layout: pinned Bots render as the top card grid inside the unified scroll area */}
          {sidebarBotLayout === "cards" && pinnedBots.length > 0 ? (
            <div
              className={cn(
                "grid grid-cols-[repeat(auto-fill,minmax(4.5rem,1fr))] gap-1.5 px-0.5 pt-0.5",
                (devDirectory.tree.visible ||
                  level1Groups.length > 0 ||
                  ungroupedBots.length > 0) &&
                  "mb-1.5 border-b border-sidebar-border/50 pb-2",
              )}
              data-botvis-pinned-grid=""
            >
              {pinnedBots.map((bot) =>
                renderBotCard(bot, { isPinned: true, groupId: null, showPinBadge: true }),
              )}
            </div>
          ) : null}

          {/* Auto-generated Developer Apps 2-level directory (Development + Testing) for developers/admins */}
          {devDirectory.tree.visible ? (
            <DeveloperAppsSidebarDirectory
              tree={devDirectory.tree}
              allBots={bots}
              activeBotId={selectedBotId}
              isOnBotWorkspace={isOnBotWorkspace}
              unreadCountByBotId={unreadCountByBotId}
              onOpenBot={openBot}
              onRefresh={devDirectory.refresh}
            />
          ) : null}

          {/* Groups (up to 2 levels; empty by default) */}
          {level1Groups.length > 0 ? (
            <div className="mb-1.5 flex flex-col gap-1" data-botvis-bot-groups="">
              {level1Groups.map((group) => renderGroupNode(group, 1))}
            </div>
          ) : null}

          {/* Remaining Ungrouped Bots */}
          {ungroupedBots.length > 0 ? (
            sidebarBotLayout === "cards" ? (
              <div
                className={cn(
                  "grid grid-cols-[repeat(auto-fill,minmax(4.5rem,1fr))] gap-1.5 px-0.5",
                  level1Groups.length > 0 && "border-t border-sidebar-border/50 pt-2",
                  dropIndicator?.kind === "root-ungrouped" &&
                    "rounded-xl bg-primary/6 ring-1 ring-primary/40",
                )}
                data-botvis-bot-list=""
                data-botvis-bot-card-grid=""
              >
                {ungroupedBots.map((bot) => renderBotCard(bot, { isPinned: false, groupId: null }))}
              </div>
            ) : (
              <div
                className={`flex flex-col gap-1 ${
                  level1Groups.length > 0 ? "border-t border-sidebar-border/50 pt-1.5" : ""
                } ${
                  dropIndicator?.kind === "root-ungrouped"
                    ? "rounded-xl bg-primary/6 ring-1 ring-primary/40"
                    : ""
                }`}
                data-botvis-bot-list=""
              >
                {ungroupedBots.map((bot) => renderBotRow(bot, null))}
              </div>
            )
          ) : level1Groups.length > 0 &&
            dragPayload?.kind === "bot" &&
            layout.botGroupById[dragPayload.botId] ? (
            <div
              className={`mt-1 rounded-lg border border-dashed px-2 py-2 text-center text-[11px] transition-colors ${
                dropIndicator?.kind === "root-ungrouped"
                  ? "border-primary/60 bg-primary/10 text-sidebar-foreground"
                  : "border-sidebar-border/70 text-sidebar-muted-foreground"
              }`}
            >
              {t("Drop here to ungroup", "拖到此处移出分组")}
            </div>
          ) : null}

          {bots.length > 0 && !hasCustomBots ? (
            <SidebarNewUserGuide
              hasGroups={level1Groups.length > 0}
              onCreateBot={createBot}
              onImportProject={() => {
                if (isMobile) setOpenMobile(false);
                openCommandPalette({ open: "add-project" });
              }}
              onOpenStore={(templateId) => {
                if (isMobile) setOpenMobile(false);
                if (templateId) {
                  void navigate({
                    to: "/$",
                    params: { _splat: "bot-store" },
                    state: { botStoreTemplateId: templateId },
                  });
                } else {
                  void navigate({ to: "/$", params: { _splat: "bot-store" } });
                }
              }}
            />
          ) : null}

          {bots.length === 0 ? (
            <div className="flex justify-center px-2 py-6">
              <Button type="button" size="sm" variant="outline" onClick={createBot}>
                <PlusIcon aria-hidden />
                {gt("Create Bot")}
              </Button>
            </div>
          ) : null}
        </div>
      </ScrollArea>
      {allDialogs}
    </div>
  );
}

function SidebarNewUserGuide(props: {
  readonly hasGroups: boolean;
  readonly onCreateBot: () => void;
  readonly onImportProject: () => void;
  readonly onOpenStore: (templateId?: string) => void;
}) {
  const api = useBotvisApi();
  const gt = useGT();
  const locale = useBotvisLocale();
  const [recommendedApps, setRecommendedApps] = useState<ReadonlyArray<StoreCatalogItem>>([]);
  const [loadedLocale, setLoadedLocale] = useState<string | null>(null);
  const loadingApps = loadedLocale !== locale;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads live Store catalog recommendations from the backend when the new-user onboarding card mounts
  useEffect(() => {
    let active = true;
    const load = api.listCloudBotStoreListings
      ? api.listCloudBotStoreListings({ limit: 12 }).catch(() => null)
      : Promise.resolve(null);
    void load.then((result) => {
      if (!active) return;
      const items = result?.items
        ? pickRecommendedStoreApps(result.items, { locale, limit: 3 })
        : [];
      setRecommendedApps(items);
      setLoadedLocale(locale);
    });
    return () => {
      active = false;
    };
  }, [api, locale]);

  return (
    <div
      data-botvis-empty-custom-bots=""
      className={cn(
        "@container/guide mx-3 flex flex-col gap-4 text-left",
        props.hasGroups ? "mt-6" : "mt-4",
      )}
    >
      <div className="flex flex-col gap-2">
        <button
          type="button"
          data-testid="botvis-sidebar-empty-open-store"
          data-track="sidebar.botvis.empty_open_store"
          onClick={() => props.onOpenStore()}
          className="flex min-h-7 w-full cursor-pointer items-center justify-between gap-2 rounded-md text-left text-xs font-semibold text-sidebar-foreground hover:text-primary focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:min-h-11"
        >
          <span className="flex min-w-0 items-center gap-2">
            <StoreIcon className="size-4 shrink-0 text-sidebar-muted-foreground" />
            <span className="hidden @[170px]/guide:inline">{gt("Ready-to-Use Apps")}</span>
            <span className="@[170px]/guide:hidden">{gt("Browse App Store")}</span>
          </span>
          <span className="flex shrink-0 items-center font-medium text-sidebar-muted-foreground">
            <span className="hidden @[170px]/guide:inline">{gt("All")}</span>
            <ChevronRightIcon className="size-3.5" />
          </span>
        </button>
        <p className="text-xs leading-relaxed text-sidebar-muted-foreground">
          {gt("Install from the App Store and open to use right away.")}
        </p>

        {loadingApps ? (
          <div className="flex flex-col gap-1.5" aria-hidden="true">
            <div className="h-11 animate-pulse rounded-lg bg-sidebar-row-hover/70" />
            <div className="h-11 animate-pulse rounded-lg bg-sidebar-row-hover/50" />
          </div>
        ) : recommendedApps.length > 0 ? (
          <div className="flex flex-col gap-1.5" data-testid="botvis-sidebar-recommended-apps">
            {recommendedApps.map((app) => (
              <button
                key={app.id}
                type="button"
                data-testid="botvis-sidebar-recommended-app"
                data-track={`sidebar.botvis.recommended_app.${app.storeSlug}`}
                onClick={() => props.onOpenStore(app.id)}
                className="group -mx-2 flex cursor-pointer items-center gap-2 rounded-lg px-2 py-2 text-left transition-colors hover:bg-sidebar-row-hover focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
              >
                <BotvisBotAvatar
                  avatar={app.avatar}
                  botId={app.id}
                  size={32}
                  state="idle"
                  decorative
                />
                <div className="min-w-0 flex-1">
                  <div className="truncate text-xs font-medium text-sidebar-foreground">
                    {app.name}
                  </div>
                  <div className="truncate text-[11px] text-sidebar-muted-foreground">
                    {app.description || app.customRoleLabel || gt("Open and use right away")}
                  </div>
                </div>
                <ChevronRightIcon className="size-3.5 shrink-0 text-sidebar-muted-foreground/60 transition-transform group-hover:translate-x-0.5 group-hover:text-sidebar-foreground" />
              </button>
            ))}
          </div>
        ) : null}
      </div>

      <div className="border-t border-sidebar-border/60" />

      <div className="flex flex-col gap-2">
        <div className="space-y-1">
          <div className="flex items-center gap-2 text-xs font-semibold text-sidebar-foreground">
            <Code2Icon className="size-4 shrink-0 text-sidebar-muted-foreground" />
            <span>{gt("For Developers")}</span>
          </div>
          <p className="text-xs leading-relaxed text-sidebar-muted-foreground">
            {gt("Create a custom Bot or import your own project.")}
          </p>
        </div>
        <div className="-mx-2 flex flex-col gap-1">
          <Button
            type="button"
            size="sm"
            variant="ghost"
            data-testid="botvis-sidebar-empty-create-bot"
            data-track="sidebar.botvis.empty_create_bot"
            onClick={props.onCreateBot}
            className="w-full justify-start"
          >
            <PlusIcon className="size-3.5 shrink-0 text-sidebar-muted-foreground" />
            <span>{gt("Create Bot")}</span>
          </Button>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            data-testid="botvis-sidebar-empty-import-project"
            data-track="sidebar.botvis.empty_import_project"
            onClick={props.onImportProject}
            className="w-full justify-start"
          >
            <FolderPlusIcon className="size-3.5 shrink-0 text-sidebar-muted-foreground" />
            <span>{gt("Import Project")}</span>
          </Button>
        </div>
      </div>
    </div>
  );
}
