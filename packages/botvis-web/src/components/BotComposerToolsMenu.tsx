import { useMemo, useState, useSyncExternalStore } from "react";
import { useGT } from "gt-react";
import {
  ActivityIcon,
  CalendarClockIcon,
  CircleHelpIcon,
  FileDiffIcon,
  FolderOpenIcon,
  GlobeIcon,
  ListTodoIcon,
  Loader2Icon,
  NetworkIcon,
  PlugIcon,
  ServerIcon,
  Settings2Icon,
  SparklesIcon,
  TerminalIcon,
} from "lucide-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import type {
  InboxTask,
  QuickCommand,
  QuickCommandProposal,
  QuickCommandRun,
  Schedule,
  ScheduleOccurrence,
} from "@botvis/contracts";

import { isBrowserSettingsReadError } from "~/browser/openFileInPreview";
import { Dialog, DialogHeader, DialogPopup, DialogTitle } from "~/components/ui/dialog";
import { ThreadPerformanceDetails } from "~/components/chat/ThreadDetailsUsage";
import { ChatComposerToolsMenu } from "~/components/chat/ChatComposerToolsMenu";
import type {
  ChatToolsMenuGroup,
  ChatToolsMenuItem,
} from "~/components/chat/ChatComposerToolsMenu.logic";
import { swarmBatches, swarmLabels } from "~/components/chat/fleet";
import { addBrowserSurface } from "~/components/preview/addBrowserSurface";
import { stackedThreadToast, toastManager } from "~/components/ui/toast";
import { readThreadPreviewState } from "~/previewStateStore";
import { selectThreadRightPanelState, useRightPanelStore } from "~/rightPanelStore";
import { useQuietThreadProjection, useQuietThreadShell } from "~/state/entities";
import { previewEnvironment } from "~/state/preview";
import { useAtomCommand } from "~/state/use-atom-command";

import { resolveBotvisDocsUrl } from "../docsLinks.ts";
import { openBotvisBotSettings } from "../context/BotvisContext.tsx";
import { useBotvisLocale, useBotvisText } from "../i18n.ts";
import { openExternalUrl } from "../openExternalUrl.ts";
import { sortHostScheduledTasks, type HostScheduledTaskLike } from "../scheduledTasksAdapter.ts";
import { EMPTY_BOT_CONNECTOR_RAIL_STATUS } from "./botConnectorReadiness.logic.ts";
import {
  formatBotQuickCommandsMenuBadge,
  resolveBotToolsTriggerIndicator,
} from "./BotComposerToolsMenu.logic.ts";
import {
  useBotRightPanelBridgeState,
  type BotRightPanelBridgeState,
} from "./botRightPanelBridge.ts";
import {
  buildCollapsedRailTabItems,
  getDismissedScheduleAlertKeysSnapshot,
  hasBotScheduleAlert,
  isActivityRailTargetActive,
  partitionBotTasksForStatusBar,
  resolveActivityRailAction,
  subscribeDismissedScheduleAlertKeys,
  summarizeBotQuickCommandsStatus,
  summarizeBotSchedulesForStatusBar,
  type BotActivityRailTarget,
  type BotTaskStatusBarTab,
} from "./BotTaskStatusBar.logic.ts";
import type { SessionBackgroundTaskItem } from "./sessionBackgroundTasks.logic.ts";

const EMPTY_TASKS: ReadonlyArray<InboxTask> = [];
const EMPTY_SCHEDULES: ReadonlyArray<Schedule> = [];
const EMPTY_HOST_TASKS: ReadonlyArray<HostScheduledTaskLike> = [];
const EMPTY_OCCURRENCES_MAP: ReadonlyMap<string, ReadonlyArray<ScheduleOccurrence>> = new Map();
const EMPTY_QUICK_COMMANDS: ReadonlyArray<QuickCommand> = [];
const EMPTY_QUICK_COMMAND_RUNS: ReadonlyArray<QuickCommandRun> = [];
const EMPTY_QUICK_COMMAND_PROPOSALS: ReadonlyArray<QuickCommandProposal> = [];
const EMPTY_SESSION_BG_TASKS: ReadonlyArray<SessionBackgroundTaskItem> = [];
const EMPTY_DISMISSED_ALERT_KEYS: ReadonlySet<string> = new Set();

function useDismissedScheduleAlertKeys(): ReadonlySet<string> {
  return useSyncExternalStore(
    subscribeDismissedScheduleAlertKeys,
    getDismissedScheduleAlertKeysSnapshot,
    () => EMPTY_DISMISSED_ALERT_KEYS,
  );
}

export interface BotComposerToolsMenuProps {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly botId?: string | undefined;
  readonly onOpenChangedFiles?: (() => void) | undefined;
  readonly onOpenBotSettings?: (() => void) | undefined;
  readonly onOpenOntology?: (() => void) | undefined;
  readonly onOpenHelp?: (() => void) | undefined;
  readonly bridgeOverride?: Partial<BotRightPanelBridgeState> | undefined;
}

export function BotComposerToolsMenu(props: BotComposerToolsMenuProps) {
  const gt = useGT();
  const t = useBotvisText();
  const locale = useBotvisLocale();

  const liveBridge = useBotRightPanelBridgeState(props.environmentId, props.threadId);
  const bridge: Partial<BotRightPanelBridgeState> = props.bridgeOverride
    ? { ...liveBridge, ...props.bridgeOverride }
    : (liveBridge ?? {});

  const effectiveBotId = props.botId ?? bridge.botId;
  const effectiveOnOpenChangedFiles = props.onOpenChangedFiles ?? bridge.onOpenChangedFiles;
  const botTasks = bridge.botTasks ?? EMPTY_TASKS;
  const botSchedules = bridge.botSchedules ?? EMPTY_SCHEDULES;
  const hostScheduledTasks = bridge.hostScheduledTasks ?? EMPTY_HOST_TASKS;
  const scheduleOccurrencesById = bridge.scheduleOccurrencesById ?? EMPTY_OCCURRENCES_MAP;
  const pendingProposalCount = bridge.pendingProposalCount ?? 0;
  const pendingApprovalCount = bridge.pendingApprovalCount ?? 0;
  const quickCommands = bridge.quickCommands ?? EMPTY_QUICK_COMMANDS;
  const activeQuickCommandRuns = bridge.activeQuickCommandRuns ?? EMPTY_QUICK_COMMAND_RUNS;
  const pendingQuickCommandProposals =
    bridge.pendingQuickCommandProposals ?? EMPTY_QUICK_COMMAND_PROPOSALS;
  const sessionBackgroundTasks = bridge.sessionBackgroundTasks ?? EMPTY_SESSION_BG_TASKS;
  const connectorStatus = bridge.connectorStatus ?? EMPTY_BOT_CONNECTOR_RAIL_STATUS;

  const threadRef = useMemo(
    () => scopeThreadRef(props.environmentId, props.threadId),
    [props.environmentId, props.threadId],
  );
  const threadShell = useQuietThreadShell(threadRef);
  const rightPanelState = useRightPanelStore((state) =>
    selectThreadRightPanelState(state.byThreadKey, threadRef),
  );
  const projection = useQuietThreadProjection(threadShell ? threadRef : null)?.projection;
  const threadSubagents = projection?.subagents;
  const [performanceThread, setPerformanceThread] = useState<ThreadId | null>(null);
  const fleetBatch = threadSubagents ? swarmBatches(threadSubagents)[0] : undefined;
  const openPreview = useAtomCommand(previewEnvironment.open, { reportFailure: false });
  const dismissedScheduleAlertKeys = useDismissedScheduleAlertKeys();

  const isRightPanelOpen = rightPanelState.isOpen;
  const activeRightPanelSurface = isRightPanelOpen
    ? (rightPanelState.surfaces.find((surface) => surface.id === rightPanelState.activeSurfaceId) ??
      null)
    : null;

  const qcSummary = useMemo(
    () =>
      summarizeBotQuickCommandsStatus(
        quickCommands,
        activeQuickCommandRuns,
        pendingQuickCommandProposals,
        sessionBackgroundTasks.length,
      ),
    [
      activeQuickCommandRuns,
      pendingQuickCommandProposals,
      quickCommands,
      sessionBackgroundTasks.length,
    ],
  );

  const taskSummary = useMemo(
    () => partitionBotTasksForStatusBar(botTasks, pendingProposalCount),
    [botTasks, pendingProposalCount],
  );

  const scheduleItems = useMemo(
    () => summarizeBotSchedulesForStatusBar(botSchedules, scheduleOccurrencesById),
    [botSchedules, scheduleOccurrencesById],
  );

  const sortedHostTasks = useMemo(
    () => sortHostScheduledTasks(hostScheduledTasks),
    [hostScheduledTasks],
  );

  const totalScheduleCount = scheduleItems.length + sortedHostTasks.length;
  const scheduleHasAlert = useMemo(
    () => hasBotScheduleAlert(scheduleItems, sortedHostTasks, dismissedScheduleAlertKeys),
    [dismissedScheduleAlertKeys, scheduleItems, sortedHostTasks],
  );

  const activeRailBotTab: BotTaskStatusBarTab | null = isActivityRailTargetActive(
    "tasks",
    isRightPanelOpen,
    activeRightPanelSurface,
  )
    ? "tasks"
    : isActivityRailTargetActive("schedules", isRightPanelOpen, activeRightPanelSurface)
      ? "schedules"
      : isActivityRailTargetActive("commands", isRightPanelOpen, activeRightPanelSurface)
        ? "commands"
        : null;

  const collapsedRailItems = buildCollapsedRailTabItems({
    activeTab: activeRailBotTab,
    hasBot: Boolean(effectiveBotId),
    taskSummary,
    totalTasksCount: botTasks.length,
    totalScheduleCount,
    hasScheduleAlert: scheduleHasAlert,
    quickCommandSummary: qcSummary,
  });

  const handleRailAction = (target: BotActivityRailTarget) => {
    const action = resolveActivityRailAction(target, isRightPanelOpen, activeRightPanelSurface);
    const store = useRightPanelStore.getState();
    switch (action.kind) {
      case "close":
        store.close(threadRef);
        return;
      case "toggleVisibility":
        store.toggleVisibility(threadRef);
        return;
      case "openFiles":
        store.open(threadRef, "files");
        return;
      case "openFleet":
        store.open(threadRef, "fleet");
        return;
      case "openBrowser": {
        const activeTabId = readThreadPreviewState(threadRef).activeTabId;
        if (activeTabId) {
          store.openBrowser(threadRef, activeTabId);
          return;
        }
        void addBrowserSurface({
          threadRef,
          openPreview,
        }).then((result) => {
          if (result._tag !== "Failure" || isAtomCommandInterrupted(result)) return;
          const error = squashAtomCommandFailure(result);
          if (isBrowserSettingsReadError(error)) {
            toastManager.add(
              stackedThreadToast({
                type: "error",
                title: gt("Unable to open browser"),
                description: error.message,
              }),
            );
          }
        });
        return;
      }
      case "openFeature":
        store.openFeature(threadRef, action.featureSurfaceId);
        return;
    }
  };

  const filesActive = isActivityRailTargetActive(
    "files",
    isRightPanelOpen,
    activeRightPanelSurface,
  );
  const browserActive = isActivityRailTargetActive(
    "browser",
    isRightPanelOpen,
    activeRightPanelSurface,
  );
  const fleetActive = isActivityRailTargetActive(
    "fleet",
    isRightPanelOpen,
    activeRightPanelSurface,
  );
  const connectorsActive = isActivityRailTargetActive(
    "connectors",
    isRightPanelOpen,
    activeRightPanelSurface,
  );
  const systemsActive = isActivityRailTargetActive(
    "systems",
    isRightPanelOpen,
    activeRightPanelSurface,
  );

  const currentChatItems: ChatToolsMenuItem[] = [
    {
      id: "files",
      label: gt("Files"),
      icon: FolderOpenIcon,
      shortcut: "F",
      active: filesActive,
      onSelect: () => handleRailAction("files"),
      dataAttributes: { "data-botvis-rail-item": "files" },
    },
    ...(effectiveOnOpenChangedFiles
      ? [
          {
            id: "changed-files",
            label: gt("Changed files"),
            icon: FileDiffIcon,
            onSelect: effectiveOnOpenChangedFiles,
            dataAttributes: { "data-botvis-rail-item": "changed-files" },
          } satisfies ChatToolsMenuItem,
        ]
      : []),
    {
      id: "browser",
      label: gt("Browser"),
      icon: GlobeIcon,
      shortcut: "B",
      active: browserActive,
      onSelect: () => handleRailAction("browser"),
      dataAttributes: { "data-botvis-rail-item": "browser" },
    },
  ];

  if (projection?.runs.length)
    currentChatItems.push({
      id: "performance",
      label: t("Conversation performance", "会话性能"),
      icon: ActivityIcon,
      onSelect: () => setPerformanceThread(props.threadId),
    });
  const taskAndCommandItems: ChatToolsMenuItem[] = [];

  if (fleetBatch) {
    const phaseText = swarmLabels(gt)[fleetBatch.phase];
    const badgeTone =
      fleetBatch.phase === "blocked"
        ? "destructive"
        : fleetBatch.phase === "waiting"
          ? "warning"
          : fleetBatch.phase === "working"
            ? "running"
            : "muted";
    taskAndCommandItems.push({
      id: "fleet",
      label: gt("Fleet Board"),
      icon: NetworkIcon,
      shortcut: "Alt+S",
      active: fleetActive,
      badgeLabel: `${fleetBatch.done}/${fleetBatch.count}`,
      badgeTone,
      onSelect: () => handleRailAction("fleet"),
      dataAttributes: {
        "data-botvis-rail-item": "fleet",
        "aria-label": `${gt("Fleet Board")} (Alt+S) · ${phaseText} · ${fleetBatch.done}/${fleetBatch.count}`,
      },
    });
  }

  for (const item of collapsedRailItems) {
    const isRunningTasks = item.tab === "tasks" && taskSummary.runningCount > 0;
    const Icon =
      item.tab === "tasks"
        ? isRunningTasks
          ? Loader2Icon
          : ListTodoIcon
        : item.tab === "schedules"
          ? CalendarClockIcon
          : TerminalIcon;
    const label =
      item.tab === "tasks"
        ? gt("Bot Tasks")
        : item.tab === "schedules"
          ? gt("Schedules")
          : gt("Quick Commands");
    const shortcut = item.tab === "tasks" ? "J" : item.tab === "schedules" ? "C" : "Q";
    const qcBadge = item.tab === "commands" ? formatBotQuickCommandsMenuBadge(qcSummary, t) : null;
    const badgeLabel =
      item.tab === "commands"
        ? (qcBadge?.label ?? null)
        : item.badgeCount !== null
          ? String(item.badgeCount)
          : null;
    const badgeTone = item.tab === "commands" ? qcBadge?.tone : item.badgeTone;

    taskAndCommandItems.push({
      id: item.tab,
      label,
      icon: Icon,
      iconClassName: isRunningTasks ? "animate-spin" : undefined,
      shortcut,
      active: item.active,
      badgeLabel,
      badgeTone,
      badgeDataAttributes:
        badgeLabel && badgeTone ? { "data-botvis-rail-badge-tone": badgeTone } : undefined,
      onSelect: () => handleRailAction(item.tab),
      dataAttributes: {
        "data-botvis-rail-item": item.tab,
        "data-botvis-rail-tab": item.tab,
        ...(item.tab === "commands" ? { "data-botvis-rail-quick-commands": "" } : {}),
      },
    });
  }

  const botItems: ChatToolsMenuItem[] = [];

  if (props.onOpenOntology) {
    botItems.push({
      id: "ontology",
      label: gt("Ontology & Memory"),
      icon: NetworkIcon,
      onSelect: props.onOpenOntology,
      dataAttributes: { "data-botvis-rail-item": "ontology" },
    });
  }

  if (effectiveBotId) {
    botItems.push({
      id: "connectors",
      label: gt("Connectors"),
      icon: PlugIcon,
      shortcut: "N",
      active: connectorsActive,
      badgeLabel: connectorStatus.badgeCount !== null ? String(connectorStatus.badgeCount) : null,
      badgeTone: connectorStatus.badgeTone,
      badgeDataAttributes:
        connectorStatus.badgeCount !== null
          ? { "data-botvis-rail-badge-tone": connectorStatus.badgeTone }
          : undefined,
      onSelect: () => handleRailAction("connectors"),
      dataAttributes: {
        "data-botvis-rail-item": "connectors",
        ...(connectorStatus.gapCount > 0
          ? { "data-botvis-connector-warning-count": connectorStatus.gapCount }
          : {}),
      },
    });
    botItems.push({
      id: "systems",
      label: gt("Managed Systems"),
      icon: ServerIcon,
      shortcut: "S",
      active: systemsActive,
      onSelect: () => handleRailAction("systems"),
      dataAttributes: { "data-botvis-rail-item": "systems" },
    });
  }

  if (effectiveBotId === "bot-default") {
    botItems.push({
      id: "proactive",
      label: t("Proactive Assistant", "主动助手"),
      icon: SparklesIcon,
      onSelect: () => openBotvisBotSettings("bot-default", "proactive"),
      dataAttributes: { "data-botvis-rail-item": "proactive" },
    });
  }

  const footerItems: ChatToolsMenuItem[] = [
    ...(props.onOpenBotSettings
      ? [
          {
            id: "settings",
            label: gt("Bot Settings"),
            icon: Settings2Icon,
            onSelect: props.onOpenBotSettings,
            dataAttributes: { "data-botvis-rail-item": "settings" },
          } satisfies ChatToolsMenuItem,
        ]
      : []),
    {
      id: "help",
      label: gt("Help"),
      icon: CircleHelpIcon,
      onSelect: () => {
        if (props.onOpenHelp) {
          props.onOpenHelp();
          return;
        }
        void openExternalUrl(resolveBotvisDocsUrl("hub", locale));
      },
      dataAttributes: { "data-botvis-rail-item": "help" },
    },
  ];

  const groups: ChatToolsMenuGroup[] = [
    { id: "current", label: gt("Current chat"), items: currentChatItems },
    { id: "tasks", label: gt("Tasks & commands"), items: taskAndCommandItems },
    ...(botItems.length > 0 ? [{ id: "bot", label: gt("Bot"), items: botItems }] : []),
    { id: "footer", items: footerItems },
  ];

  const indicator = resolveBotToolsTriggerIndicator({
    hasScheduleAlert: scheduleHasAlert,
    pendingApprovalCount,
    needsConfirmTaskCount: taskSummary.needsConfirmCount,
    connectorGapCount: connectorStatus.gapCount,
    pendingQuickCommandProposalCount: qcSummary.pendingProposalCount,
    runningTaskCount: taskSummary.runningCount,
    runningQuickCommandCount: qcSummary.runningCount,
    fleetBatch,
  });

  const label = gt("Chat tools");

  return (
    <>
      <ChatComposerToolsMenu
        label={label}
        tooltipLabel={label}
        groups={groups}
        indicator={indicator}
      />
      {projection && (
        <Dialog
          open={performanceThread === props.threadId}
          onOpenChange={(open) => setPerformanceThread(open ? props.threadId : null)}
        >
          <DialogPopup>
            <DialogHeader>
              <DialogTitle>{t("Conversation performance", "会话性能")}</DialogTitle>
            </DialogHeader>
            <ThreadPerformanceDetails projection={projection} threadRef={threadRef} />
          </DialogPopup>
        </Dialog>
      )}
    </>
  );
}
