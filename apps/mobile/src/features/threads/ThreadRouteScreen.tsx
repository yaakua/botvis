import { StoreSourceLabel } from "../botvis/BotvisMobileBotAvatar";
import { PhoneSessionDrawer } from "../botvis/PhoneSessionDrawer";
import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/shell";
import * as Dialog from "../../components/ui/Dialog";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import { useRememberThreadProject } from "./useRememberThreadProject";
import { useOpenPullRequest } from "../../native/useOpenPullRequest";
import { makeTurnCommandMetadata } from "../../lib/commandMetadata";
import { buildProjectThreadStartTurnInput } from "../../lib/projectThreadStartTurn";
import { useWorktreeSetup } from "./use-worktree-setup";
import { worktreeSetupAgentStarted } from "@t3tools/client-runtime/worktree-setup";
import { AppBar } from "../../components/ui/AppBar";
import {
  StackActions,
  useFocusEffect,
  useNavigation,
  useRoute,
  type StaticScreenProps,
} from "@react-navigation/native";
import {
  createContext,
  use,
  useCallback,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import * as Haptics from "expo-haptics";
import { Pressable, View } from "react-native";
import { AppText as Text } from "../../components/ui/AppText";
import { formatStoreVersion } from "@t3tools/client-runtime/bot-store";
import { isStoreInstalledAiApp } from "@t3tools/client-runtime/bot-source";
import { useGT, useMessages } from "gt-react-native";
import * as Option from "effect/Option";
import {
  AuthOrchestrationOperateScope,
  AuthTerminalOperateScope,
  AuthTerminalReadScope,
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  isProviderNativeSubagentThread,
  MessageId,
  ThreadId,
  type ProjectScript,
} from "@t3tools/contracts";
import {
  projectScriptCwd,
  projectScriptRuntimeEnv,
  projectScriptTerminalInput,
  resolveProjectScripts,
} from "@t3tools/shared/projectScripts";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import { useConnectionsReady } from "../../state/workspace";
import { useEnvironmentShellReadiness } from "../../state/shell";
import { restoredNewTaskDraftKey } from "../../state/new-task-draft-key";
import { clearPendingThreadCreationOutcome } from "../../state/pending-thread-creation";
import { recoverFailedThreadDraft } from "../../state/recover-failed-thread-draft";
import { useEnvironmentQuery } from "../../state/query";
import { dismissGitActionResult, useGitActionProgress } from "../../state/use-vcs-action-state";
import { vcsEnvironment } from "../../state/vcs";
import { EmptyState } from "../../components/ui/EmptyState";
import { LoadingScreen } from "../../components/LoadingScreen";
import { scopedThreadKey } from "../../lib/scopedEntities";
import { useDelayedStatus } from "../../lib/useDelayedStatus";
import { connectionRetryLabel } from "./floating-working-status";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { useThreadShell } from "../../state/entities";
import { NATIVE_LIQUID_GLASS_SUPPORTED } from "../../native/native-glass";
import { connectionTone } from "../connection/connectionTone";
import { runtimeConnectionErrorText } from "../connection/environmentStatusText";
import {
  useRemoteConnections,
  useRemoteConnectionStatus,
  useRemoteEnvironmentRuntime,
} from "../../state/use-remote-environment-registry";
import { useKnownTerminalSessions } from "../../state/use-terminal-session";
import { uuidv4 } from "../../lib/uuid";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { readEnvironmentScope, useEnvironmentScope } from "../../state/session";
import { useSelectedThreadDetailState } from "../../state/use-thread-detail";
import { useThreadSelection } from "../../state/use-thread-selection";
import { GitActionProgressOverlay } from "./GitActionProgressOverlay";
import {
  buildTerminalMenuSessions,
  nextOpenTerminalId,
  resolveProjectScriptTerminalId,
} from "../terminal/terminalMenu";
import {
  resolvePreferredThreadWorktreePath,
  stagePendingTerminalLaunch,
} from "../terminal/terminalLaunchContext";
import type { ThreadDetailScreenProps } from "./ThreadDetailScreen";
import { ThreadScreenBinding, ThreadScreenFallback, ThreadScreenHost } from "./ThreadScreenHost";
import { draftRouteIdentity } from "./thread-route-state";
import { NewTaskDraftRouteScreen, type NewTaskDraftRouteParams } from "./NewTaskDraftRouteScreen";
import { GitOverviewSheet } from "./git/GitOverviewSheet";
import { useAtomCommand } from "../../state/use-atom-command";
import { useSelectedThreadGitActions } from "../../state/use-selected-thread-git-actions";
import { useSelectedThreadGitState } from "../../state/use-selected-thread-git-state";
import { useSelectedThreadRequests } from "../../state/use-selected-thread-requests";
import { useSelectedThreadWorktree } from "../../state/use-selected-thread-worktree";
import { useThreadComposerState } from "../../state/use-thread-composer-state";
import { resolveMergeBackTargetThreadId } from "@t3tools/client-runtime/state/thread-relationships";
import { resolveLatestMergeBackRun } from "@t3tools/client-runtime/state/thread-workflows";
import {
  cancelOpeningEnvironmentThread,
  startOpeningEnvironmentThread,
  steadyNavigationThreadShellsAtom,
  threadEnvironment,
} from "../../state/threads";
import {
  EMPTY_ENVIRONMENT_THREAD_STATE,
  hasVisibleConversationAnchor,
  threadErrorText,
} from "@t3tools/client-runtime/state/threads";
import { useProjects } from "../../state/entities";
import {
  formatThreadSyncDiagnostic,
  projectThreadContentPresentation,
  threadSyncStatusLabel,
} from "./threadContentPresentation";
import {
  Inspector,
  useAdaptiveWorkspaceLayout,
  useWorkspacePaneState,
} from "../layout/AdaptiveWorkspaceLayout";
import { ThreadFileNavigatorPane } from "../files/thread-file-navigator-pane";
import { InspectorSheetContext } from "../layout/workspace-inspector-sheet";
import type { InspectorContent } from "../layout/inspector-panes";
import {
  threadDetailErrorIsCurrent,
  threadRouteIsHydrating,
  threadRouteOpensDraft,
} from "./thread-route-hydration";
import { useMobileSessionTabs } from "./SessionTabs";
import { ThreadHeader } from "./ThreadHeader";
import { buildThreadHeaderActions } from "./threadHeader.logic";
import { botvisMobileApi } from "../botvis/api";
import { StoreAppAvatar } from "../botvis/StoreAppAvatar";
import { StoreAppConversationBar } from "../botvis/StoreAppConversationBar";
import { BotConversationsDrawer } from "../botvis/BotConversationsDrawer";
import { resolveActiveBotForThread } from "../botvis/botConversations.logic";
import {
  BotPendingTaskDetailSheet,
  type BotPendingDetailTarget,
} from "../botvis/BotPendingTaskDetailSheet";
import { PendingInboxTriageSheet } from "../botvis/PendingInboxTriageSheet";
import type { BotPendingTaskSessionTarget } from "../botvis/botPendingActions.logic";
import { BotProjectActionSheet } from "../botvis/BotProjectActionSheet";
import { formatMcpFormSubmissionForChat } from "@t3tools/client-runtime/bot-form-card";
import {
  buildBotWelcomeForm,
  resolveBotEmptyWelcomeState,
} from "@t3tools/client-runtime/bot-welcome";
import { BotFormCardMobile } from "../botvis/BotFormCardMobile";
import {
  BotAutoMemoryStripMobile,
  BotChoiceCardMobile,
  BotProjectActionInlineCardMobile,
  BotQuickCommandProposalCardMobile,
} from "../botvis/BotThreadMessageCards";
import { BotThreadPendingBanner } from "../botvis/BotThreadPendingBanner";
import { useAtomValueWhileVisible } from "../home/home-route-visibility";
import { useBotvisMobileText } from "../botvis/i18n";
import { ProjectSessionsDrawer } from "../botvis/ProjectSessionsDrawer";
import {
  markQuickSwitchThreadSkipped,
  resolveQuickSwitchActivityAtMs,
  shouldSkipThreadOnQuickSwitch,
} from "@t3tools/client-runtime/state/session-quick-switch";
import {
  resolveThreadMarkVisitedTimestamp,
  useMobileSessionQuickSwitch,
  type MobileQuickSwitchItem,
} from "../botvis/useMobileSessionQuickSwitch";
import {
  hasThreadContextInteractiveCards,
  resolveMessageInteractiveCards,
  summarizeThreadPendingActions,
  type PendingThreadProjectAction,
} from "../botvis/threadContext.logic";
import type {
  BotAutoMemoryEntry,
  BotMemoryProposal,
  BotProjectActionProposal,
  BotProjectExecutionMode,
  BotQuickCommandProposal,
} from "../botvis/types";
import {
  hasNewerReplyThanBookmark,
  type ExtractedReplyInfo,
  type SavedReplyBookmark,
} from "@t3tools/client-runtime/state/read-later";
import { showMobileActionToast } from "../botvis/MobileActionToast";
import {
  mobileReadLaterStore,
  useMobileAnchoredSavedView,
  useMobileSavedBookmark,
} from "../botvis/readLaterStore";
import { SessionChatBottomDock } from "../botvis/SessionChatBottomDock";
import {
  SessionQuickSwitchSheet,
  type QuickSwitchSheetCategory,
} from "../botvis/SessionQuickSwitchSheet";
import { requestThreadMessageJump } from "./threadMessageJump";
import { useAfterModalDismiss } from "../botvis/useAfterModalDismiss";
import { useBotvisThreadContext } from "../botvis/useBotvisThreadContext";
import {
  extractBotConversationIdFromThread,
  extractBotConversationIdFromThreadId,
  isBotConversationThread,
  isLegacyBotForkId,
} from "../botvis/projectIdentity";
import {
  bumpBotvisMobileRefresh,
  markBotvisMobileBotReadOptimistic,
  markMobileThreadVisited,
  useBotvisWorkspaceSnapshotView,
  useEnsureBotvisProjects,
  useOpenBotConversation,
} from "../botvis/state";
import { resumeThread } from "./resume-thread";
import {
  useAndroidWorkspaceBack,
  useWorkspaceBackNavigation,
} from "../layout/workspace/useAndroidWorkspaceNavigation";
import { openSettings } from "../settings/settings-navigation";
import {
  InspectorContentScope,
  ThreadInspectorHeader,
  ThreadInspectorPreview,
  type ThreadInspectorPresentation,
} from "./thread-inspector-preview";
import { useStartSideChat } from "./useStartSideChat";
import { useThreadStatusAnnouncements } from "./useThreadStatusAnnouncements";
import type { ThreadInspectorMode, ThreadInspectorTarget } from "./thread-inspector-navigation";
import { useSelectWorkspaceDetail } from "../layout/workspace/useSelectWorkspaceDetail";

function firstRouteParam(value: string | string[] | undefined): string | null {
  const first = Array.isArray(value) ? value[0] : value;
  return first === undefined || first.trim().length === 0 ? null : first;
}

const RECONNECT_ERROR_DELAY_MS = 5_000;
const THREAD_ROUTE_WORKSPACE_REFRESH_MAX_AGE_MS = 60_000;

// The inspector pane's bar belongs to ThreadInspectorHeader; the fallback must not draw its own.
const InspectorHeaderShownContext = createContext(false);

async function runBotConversationAction<T>(
  action: () => Promise<T | null>,
  options: {
    readonly canNavigate: () => boolean;
    readonly onOpened: (result: T) => void;
    readonly errorTitle: string;
    readonly fallbackError: string;
  },
): Promise<void> {
  try {
    const opened = await action();
    if (opened !== null && options.canNavigate()) {
      options.onOpened(opened);
    }
  } catch (error) {
    if (options.canNavigate()) {
      Dialog.alert(
        options.errorTitle,
        error instanceof Error ? error.message : options.fallbackError,
      );
    }
  }
}

function ThreadRouteFallbackLayout(props: {
  readonly children: ReactNode;
  readonly header?: ReactNode;
}) {
  const gt = useGT();
  const navigateBack = useWorkspaceBackNavigation();
  const goBack = () => {
    cancelOpeningEnvironmentThread();
    navigateBack();
  };
  const inspectorHeaderShown = use(InspectorHeaderShownContext);
  return (
    <ThreadScreenFallback
      header={
        inspectorHeaderShown
          ? undefined
          : (props.header ?? <AppBar title={gt("Thread")} onBackToList={goBack} hideBottomBorder />)
      }
    >
      {props.children}
    </ThreadScreenFallback>
  );
}

function OpeningThreadLoadingScreen(props: {
  readonly environmentId?: EnvironmentId | null;
  readonly threadId?: string | null;
  readonly diagnosticMessage?: string | null;
}) {
  const gt = useGT();
  const navigation = useNavigation();
  const tBotvis = useBotvisMobileText();
  const navigateBack = useWorkspaceBackNavigation();
  const [botConversationsVisible, setBotConversationsVisible] = useState(false);
  const [botConversationsFastClose, setBotConversationsFastClose] = useState(false);
  const botDrawerDismiss = useAfterModalDismiss(300);

  const environmentId = props.environmentId ?? null;
  const threadId = props.threadId ?? null;
  const botWorkspace = useBotvisWorkspaceSnapshotView(environmentId, {
    deferInitialFetch: true,
  });
  const directConvId = threadId ? extractBotConversationIdFromThreadId(threadId) : null;
  const matchedConversation =
    threadId === null
      ? null
      : (botWorkspace.conversations.find(
          (item) => (directConvId !== null && item.id === directConvId) || item.id === threadId,
        ) ?? null);
  const botConversationId =
    directConvId ?? (matchedConversation?.botId ? matchedConversation.id : null);
  const isBotThread = environmentId !== null && botConversationId !== null;
  const activeBot = resolveActiveBotForThread({
    isBotThread,
    bots: botWorkspace.bots,
    activeBotConversation: matchedConversation,
  });
  const openBotConversation = useOpenBotConversation(environmentId);
  const creatingNewBotConversation =
    isBotThread && activeBot !== null && openBotConversation.openingBotId === activeBot.id;

  const goBack = () => {
    cancelOpeningEnvironmentThread();
    navigateBack();
  };

  const handleOpenBotThreadById = (nextThreadId: ThreadId) => {
    if (!environmentId || !navigation.isFocused()) return;
    startOpeningEnvironmentThread(environmentId, nextThreadId);
    const replaceThread = () => {
      if (!navigation.isFocused()) return;
      navigation.dispatch(
        StackActions.replace("Thread", {
          environmentId: String(environmentId),
          threadId: nextThreadId,
        }),
      );
    };
    if (botConversationsVisible) {
      setBotConversationsFastClose(true);
      setBotConversationsVisible(false);
      botDrawerDismiss.schedule(replaceThread);
      return;
    }
    replaceThread();
  };

  const handleCreateNewBotConversation = () => {
    if (!activeBot || !environmentId || openBotConversation.openingBotId === activeBot.id) return;
    cancelOpeningEnvironmentThread();
    return runBotConversationAction(() => openBotConversation.startNewBotConversation(activeBot), {
      canNavigate: () => navigation.isFocused(),
      onOpened: (opened) => handleOpenBotThreadById(opened.threadId),
      errorTitle: tBotvis("Could not start conversation", "无法新建对话"),
      fallbackError: tBotvis("Request failed", "请求失败"),
    });
  };

  const actions = isBotThread
    ? buildThreadHeaderActions({
        botMode: true,
        botSessionsLabel: gt("Conversations"),
        newBotConversationLabel: gt("New conversation"),
        projectSessionsLabel: gt("Project sessions"),
        botConversationsOpen: botConversationsVisible,
        creatingNewBotConversation,
        onCreateNewBotConversation: activeBot
          ? () => {
              void handleCreateNewBotConversation();
            }
          : undefined,
        onOpenBotConversations: activeBot
          ? () => {
              setBotConversationsFastClose(false);
              setBotConversationsVisible(true);
            }
          : undefined,
      })
    : [];

  return (
    <>
      <ThreadRouteFallbackLayout
        header={
          <AppBar
            title={isBotThread ? (activeBot?.name ?? gt("Thread")) : gt("Thread")}
            subtitle={isBotThread ? (matchedConversation?.title ?? undefined) : undefined}
            onBackToList={goBack}
            actions={actions}
            hideBottomBorder
          />
        }
      >
        <LoadingScreen
          message={props.diagnosticMessage ?? gt("Opening thread…")}
          messagePlacement="above-spinner"
          embedded
        />
      </ThreadRouteFallbackLayout>
      {isBotThread ? (
        <BotConversationsDrawer
          visible={botConversationsVisible}
          dismissImmediately={botConversationsFastClose}
          bot={activeBot}
          botId={activeBot?.id ?? null}
          botName={activeBot?.name ?? gt("Thread")}
          currentConversationId={botConversationId}
          environmentId={environmentId}
          onClose={() => {
            setBotConversationsFastClose(false);
            setBotConversationsVisible(false);
          }}
          onDismiss={botDrawerDismiss.onDismiss}
          onSelectConversation={(conversation) => {
            cancelOpeningEnvironmentThread();
            return runBotConversationAction(
              () => openBotConversation.openExistingConversation(conversation),
              {
                canNavigate: () => navigation.isFocused(),
                onOpened: (opened) => handleOpenBotThreadById(opened.threadId),
                errorTitle: tBotvis("Could not open conversation", "无法打开对话"),
                fallbackError: tBotvis("Request failed", "请求失败"),
              },
            );
          }}
          onNewConversation={handleCreateNewBotConversation}
        />
      ) : null}
    </>
  );
}

type ThreadRouteScreenRouteProps = StaticScreenProps<{
  readonly environmentId?: string;
  readonly threadId?: string;
  readonly draft?: NewTaskDraftRouteParams;
  readonly inspector?: ThreadInspectorTarget;
  readonly prompt?: string | string[];
  readonly preselectProjects?: string | string[];
  readonly mentionPicker?: string | string[];
}>;

interface ThreadRouteScreenProps extends ThreadRouteScreenRouteProps {
  readonly inspectorPresentation?: ThreadInspectorPresentation;
  readonly onReturnToThread?: () => void;
  readonly renderInspector?: () => ReactNode;
}

function ThreadUnavailableScreen(props: {
  readonly actionLabel: string;
  readonly onAction: () => void;
}) {
  const gt = useGT();
  return (
    <ThreadRouteFallbackLayout>
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        contentContainerStyle={{
          flexGrow: 1,
          justifyContent: "center",
          paddingHorizontal: 24,
          paddingVertical: 32,
        }}
        className="bg-screen flex-1 android:bg-transparent"
      >
        <EmptyState
          title={gt("Thread unavailable")}
          detail={gt("This thread is not available in the current mobile snapshot.")}
          actionLabel={props.actionLabel}
          onAction={props.onAction}
        />
      </ScrollView>
    </ThreadRouteFallbackLayout>
  );
}

/** A thread that can't load opens a new task in its environment instead of a dead end. */
function UnavailableThreadDraftRedirect(props: { readonly environmentId: EnvironmentId }) {
  const navigation = useNavigation();
  const projects = useProjects();
  const openDraft = useEffectEvent(() => {
    const project = projects.find((candidate) => candidate.environmentId === props.environmentId);
    navigation.dispatch(
      StackActions.replace("Thread", {
        draft: project
          ? {
              requestId: uuidv4(),
              environmentId: String(project.environmentId),
              projectId: String(project.id),
            }
          : { requestId: uuidv4() },
      }),
    );
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- replaces this route with a new draft thread route for the environment's project on mount
  useEffect(() => {
    openDraft();
  }, []);
  return <OpeningThreadLoadingScreen />;
}

export function ThreadRouteScreen(props: ThreadRouteScreenProps) {
  const { layout } = useAdaptiveWorkspaceLayout();
  const content = (
    <ThreadScreenHost>
      {props.route.params?.draft ? (
        <NewTaskDraftRouteScreen
          key={draftRouteIdentity(props.route.params.draft)}
          route={{ ...props.route, params: props.route.params.draft }}
        />
      ) : (
        <LiveThreadRouteController {...props} />
      )}
    </ThreadScreenHost>
  );
  return layout.variant === "compact" ? (
    <PhoneSessionDrawer
      environmentId={firstRouteParam(props.route.params?.environmentId)}
      threadId={firstRouteParam(props.route.params?.threadId)}
    >
      {content}
    </PhoneSessionDrawer>
  ) : (
    content
  );
}

function LiveThreadRouteController(props: ThreadRouteScreenProps) {
  const gt = useGT();
  const m = useMessages();
  useAndroidWorkspaceBack();
  const connectionsReady = useConnectionsReady();
  const { connectionState } = useRemoteConnectionStatus();
  const { selectedThread } = useThreadSelection();
  const params = props.route.params ?? {};
  const environmentIdRaw = firstRouteParam(params.environmentId);
  const threadIdRaw = firstRouteParam(params.threadId);
  const environmentId = environmentIdRaw ? EnvironmentId.make(environmentIdRaw) : null;
  const routeEnvironmentRuntime = useRemoteEnvironmentRuntime(environmentId);
  const routeEnvironmentShellState = useEnvironmentShellReadiness(environmentId);
  const { onReconnectEnvironment } = useRemoteConnections();
  const navigation = useNavigation();
  const routeName = useRoute().name;
  const routeConnectionState =
    routeEnvironmentRuntime?.connectionState ?? (environmentId ? "available" : connectionState);
  const routeThreadKey =
    environmentId !== null && threadIdRaw !== null
      ? scopedThreadKey(environmentId, ThreadId.make(threadIdRaw))
      : null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- releases this route's opening-thread hold on unmount so leaving a slow-loading thread cancels its background fetch
  useEffect(() => {
    if (environmentId === null || threadIdRaw === null) return;
    const threadId = ThreadId.make(threadIdRaw);
    return () => {
      cancelOpeningEnvironmentThread({ environmentId, threadId });
    };
  }, [environmentId, threadIdRaw]);
  const selectedThreadKey =
    selectedThread === null
      ? null
      : scopedThreadKey(selectedThread.environmentId, selectedThread.id);
  const selectedThreadDetailState = useSelectedThreadDetailState();
  const detailError = selectedThreadDetailState.error;
  const [errorBeforeConnected, setErrorBeforeConnected] = useState(() =>
    routeConnectionState === "connected" ? Option.none<string>() : detailError,
  );
  if (routeConnectionState !== "connected" && errorBeforeConnected !== detailError) {
    setErrorBeforeConnected(detailError);
  }
  const withInspectorHeader = (content: ReactNode) =>
    props.inspectorPresentation ? (
      <InspectorHeaderShownContext value>
        <ThreadInspectorHeader
          title={selectedThread?.title ?? gt("Thread")}
          {...props.inspectorPresentation}
        />
        {content}
      </InspectorHeaderShownContext>
    ) : (
      content
    );

  if (environmentId === null || threadIdRaw === null) {
    return withInspectorHeader(<OpeningThreadLoadingScreen />);
  }

  if (selectedThread !== null && selectedThreadKey === routeThreadKey) {
    // ThreadRouteContent draws its own inspector header so it can show the sync status.
    return (
      <InspectorHeaderShownContext value={props.inspectorPresentation !== undefined}>
        <ThreadRouteContent {...props} selectedThreadDetailState={selectedThreadDetailState} />
      </InspectorHeaderShownContext>
    );
  }

  const stillHydrating = threadRouteIsHydrating({
    isLoadingConnections: !connectionsReady,
    environmentRegistered: routeEnvironmentRuntime !== null,
    localCacheRead:
      routeEnvironmentShellState.cacheRead &&
      selectedThreadDetailState !== EMPTY_ENVIRONMENT_THREAD_STATE,
    connectionState: routeConnectionState,
    shellStatus: routeEnvironmentShellState.status,
    shellHasError: routeEnvironmentShellState.hasError,
    detailStatus: selectedThreadDetailState.status,
    detailHasError: threadDetailErrorIsCurrent({
      connectionState: routeConnectionState,
      error: detailError,
      errorBeforeConnected,
    }),
  });

  if (stillHydrating) {
    const openingDiagnostic = formatThreadSyncDiagnostic(
      {
        status: selectedThreadDetailState.status,
        hasDetail: Option.isSome(selectedThreadDetailState.data),
        connectionState: routeConnectionState,
        connectionAwaitingApproval: routeEnvironmentRuntime?.connectionAwaitingApproval === true,
        syncDiagnostics: selectedThreadDetailState.syncDiagnostics,
      },
      m,
    );
    const openingMessage = openingDiagnostic
      ? `${openingDiagnostic.label} (${openingDiagnostic.causeLabel})`
      : gt("Opening thread…");
    return withInspectorHeader(
      <OpeningThreadLoadingScreen
        environmentId={environmentId}
        threadId={threadIdRaw}
        diagnosticMessage={openingMessage}
      />,
    );
  }

  if (
    routeName === "Thread" &&
    !props.inspectorPresentation &&
    threadRouteOpensDraft({
      connectionState: routeConnectionState,
      detailStatus: selectedThreadDetailState.status,
    })
  ) {
    return <UnavailableThreadDraftRedirect environmentId={environmentId} />;
  }

  return withInspectorHeader(
    <ThreadUnavailableScreen
      actionLabel={
        routeEnvironmentRuntime === null ? gt("Manage environments") : gt("Reconnect environment")
      }
      onAction={() => {
        if (routeEnvironmentRuntime !== null) {
          onReconnectEnvironment(environmentId);
          return;
        }
        openSettings(navigation, "SettingsEnvironments");
      }}
    />,
  );
}

function ThreadRouteContent(
  props: ThreadRouteScreenProps & {
    readonly selectedThreadDetailState: ReturnType<typeof useSelectedThreadDetailState>;
  },
) {
  const gt = useGT();
  const m = useMessages();
  const { layout, showInspector, toggleAuxiliaryPane } = useAdaptiveWorkspaceLayout();
  const { connectionState } = useRemoteConnectionStatus();
  const { onReconnectEnvironment } = useRemoteConnections();
  const {
    selectedThread,
    selectedThreadCreation,
    selectedThreadDetailRef,
    selectedThreadProject,
    selectedEnvironmentConnection,
  } = useThreadSelection();
  useRememberThreadProject(selectedThreadProject);
  const [botConversationsVisible, setBotConversationsVisible] = useState(false);
  const [botTriageVisible, setBotTriageVisible] = useState(false);
  const [botConversationsFastClose, setBotConversationsFastClose] = useState(false);
  const [botDrawerInitialScope, setBotDrawerInitialScope] = useState<"global" | "current">(
    "current",
  );
  const [projectSessionsVisible, setProjectSessionsVisible] = useState(false);
  const [projectSessionsFastClose, setProjectSessionsFastClose] = useState(false);
  const [latestReplyForDock, setLatestReplyForDock] = useState<ExtractedReplyInfo | null>(null);
  const [projectDrawerInitialScope, setProjectDrawerInitialScope] = useState<"global" | "current">(
    "current",
  );
  const botDrawerDismiss = useAfterModalDismiss(300);
  const projectDrawerDismiss = useAfterModalDismiss(300);
  const directBotConversationId = extractBotConversationIdFromThread(
    selectedThread,
    selectedThreadProject,
  );
  const selectedThreadDetailState = props.selectedThreadDetailState;
  const selectedThreadDetail = Option.getOrNull(selectedThreadDetailState.data);
  const threadReadyForBackgroundWorkspaceRefresh =
    selectedThreadDetailState.status === "live" ||
    selectedThreadDetailState.status === "deleted" ||
    Option.isSome(selectedThreadDetailState.error);
  const botWorkspace = useBotvisWorkspaceSnapshotView(selectedThread?.environmentId ?? null, {
    deferInitialFetch: !threadReadyForBackgroundWorkspaceRefresh,
  });
  const { silentRefresh: refreshBotWorkspace } = botWorkspace;
  // Wait until the opened thread finishes syncing before silently refreshing the
  // shared workspace roster/projects/conversations so those 5 HTTP requests never
  // compete with subscribeThread over a shared mobile relay tunnel.
  useFocusEffect(
    useCallback(() => {
      if (!threadReadyForBackgroundWorkspaceRefresh) return;
      void refreshBotWorkspace({ maxAgeMs: THREAD_ROUTE_WORKSPACE_REFRESH_MAX_AGE_MS });
    }, [refreshBotWorkspace, threadReadyForBackgroundWorkspaceRefresh]),
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- refresh Botvis bot roster only after the active thread settles so switching conversations does not contend with message loading
  useEffect(() => {
    if (!selectedThread?.id || !threadReadyForBackgroundWorkspaceRefresh) return;
    void refreshBotWorkspace({ maxAgeMs: THREAD_ROUTE_WORKSPACE_REFRESH_MAX_AGE_MS });
  }, [refreshBotWorkspace, selectedThread?.id, threadReadyForBackgroundWorkspaceRefresh]);
  const matchedBotConversation =
    selectedThread === null
      ? null
      : (botWorkspace.conversations.find(
          (item) => item.id === directBotConversationId || item.id === String(selectedThread.id),
        ) ?? null);
  const botConversationId =
    directBotConversationId ?? (matchedBotConversation?.botId ? matchedBotConversation.id : null);
  const isBotThread = botConversationId !== null;
  const handleSwitchProjectThread = (thread: EnvironmentThreadShell) => {
    startOpeningEnvironmentThread(thread.environmentId, thread.id);
    const replaceThread = () => {
      navigation.dispatch(
        StackActions.replace("Thread", {
          environmentId: String(thread.environmentId),
          threadId: String(thread.id),
        }),
      );
    };
    if (projectSessionsVisible) {
      setProjectSessionsFastClose(true);
      setProjectSessionsVisible(false);
      projectDrawerDismiss.schedule(replaceThread);
      return;
    }
    replaceThread();
  };
  const handleQuickSwitchToGlobalSession = (item: MobileQuickSwitchItem) => {
    if (!navigation.isFocused()) return;
    if (selectedThread) {
      const currentKey = scopedThreadKey(selectedThread.environmentId, selectedThread.id);
      if (!mobileReadLaterStore.isVisitWatermarkSuppressed(currentKey)) {
        const visitedAt = resolveThreadMarkVisitedTimestamp(selectedThread);
        markMobileThreadVisited(selectedThread.environmentId, selectedThread.id, visitedAt);
        if (isBotThread && activeBot) {
          markBotvisMobileBotReadOptimistic(selectedThread.environmentId, activeBot.id, visitedAt);
        }
      }
      if (shouldSkipThreadOnQuickSwitch(selectedThread)) {
        markQuickSwitchThreadSkipped(currentKey, resolveQuickSwitchActivityAtMs(selectedThread));
      }
    }
    const targetThread = item.entry.thread;
    const targetVisitedAt = resolveThreadMarkVisitedTimestamp(targetThread);
    markMobileThreadVisited(targetThread.environmentId, targetThread.id, targetVisitedAt);
    if (item.entry.sourceKind === "bot" && item.bot) {
      markBotvisMobileBotReadOptimistic(targetThread.environmentId, item.bot.id, targetVisitedAt);
    }
    startOpeningEnvironmentThread(targetThread.environmentId, targetThread.id);
    const replaceThread = () => {
      if (!navigation.isFocused()) return;
      navigation.dispatch(
        StackActions.replace("Thread", {
          environmentId: String(targetThread.environmentId),
          threadId: String(targetThread.id),
        }),
      );
    };
    if (botConversationsVisible) {
      setBotConversationsFastClose(true);
      setBotConversationsVisible(false);
      botDrawerDismiss.schedule(replaceThread);
      return;
    }
    if (projectSessionsVisible) {
      setProjectSessionsFastClose(true);
      setProjectSessionsVisible(false);
      projectDrawerDismiss.schedule(replaceThread);
      return;
    }
    replaceThread();
  };
  const handleStartNewProjectSession = (project: EnvironmentProject) => {
    cancelOpeningEnvironmentThread();
    const replaceDraft = () => {
      navigation.dispatch(
        StackActions.replace("Thread", {
          draft: {
            requestId: uuidv4(),
            environmentId: String(project.environmentId),
            projectId: String(project.id),
          },
        }),
      );
    };
    if (projectSessionsVisible) {
      setProjectSessionsFastClose(true);
      setProjectSessionsVisible(false);
      projectDrawerDismiss.schedule(replaceDraft);
      return;
    }
    replaceDraft();
  };
  const openBotConversation = useOpenBotConversation(selectedThread?.environmentId ?? null);
  const fallbackLineageConvId =
    selectedThread === null
      ? null
      : (extractBotConversationIdFromThreadId(selectedThread.lineage?.parentThreadId) ??
        extractBotConversationIdFromThreadId(selectedThread.lineage?.rootThreadId) ??
        (isLegacyBotForkId(selectedThread.lineage?.parentThreadId)
          ? String(selectedThread.lineage?.parentThreadId)
          : null) ??
        (isLegacyBotForkId(selectedThread.lineage?.rootThreadId)
          ? String(selectedThread.lineage?.rootThreadId)
          : null));
  const activeBotConversation =
    matchedBotConversation ??
    (fallbackLineageConvId
      ? (botWorkspace.conversations.find((item) => item.id === fallbackLineageConvId) ?? null)
      : null);
  const handleOpenBotThreadById = (nextThreadId: ThreadId) => {
    if (!selectedThread || !navigation.isFocused()) return;
    startOpeningEnvironmentThread(selectedThread.environmentId, nextThreadId);
    const replaceThread = () => {
      if (!navigation.isFocused()) return;
      navigation.dispatch(
        StackActions.replace("Thread", {
          environmentId: String(selectedThread.environmentId),
          threadId: nextThreadId,
        }),
      );
    };
    if (botConversationsVisible) {
      setBotConversationsFastClose(true);
      setBotConversationsVisible(false);
      botDrawerDismiss.schedule(replaceThread);
      return;
    }
    replaceThread();
  };
  const handleOpenPendingTaskSession = async (target: BotPendingTaskSessionTarget) => {
    if (!selectedThread) return;
    if (target.kind === "thread") {
      handleOpenBotThreadById(ThreadId.make(target.threadId));
      return;
    }
    const existingConv = botWorkspace.conversations.find(
      (item) => item.id === target.conversationId,
    );
    if (existingConv) {
      const opened = await openBotConversation.openExistingConversation(existingConv);
      if (opened) {
        handleOpenBotThreadById(opened.threadId);
      }
      return;
    }
    try {
      const ensured = await botvisMobileApi.ensureConversationThread(
        selectedThread.environmentId,
        target.conversationId,
      );
      handleOpenBotThreadById(ThreadId.make(ensured.threadId));
    } catch {
      // Ignore transient lookup failures; the user stays on the current conversation.
    }
  };
  const canOperateThread = useEnvironmentScope(
    selectedThread?.environmentId ?? null,
    AuthOrchestrationOperateScope,
  );
  const canReadTerminal = useEnvironmentScope(
    selectedThread?.environmentId ?? null,
    AuthTerminalReadScope,
  );
  const canOperateTerminal = useEnvironmentScope(
    selectedThread?.environmentId ?? null,
    AuthTerminalOperateScope,
  );
  const { selectedThreadCwd } = useSelectedThreadWorktree();
  const startSideChat = useStartSideChat();
  const composer = useThreadComposerState({ startSideChat });
  const gitState = useSelectedThreadGitState({ enabled: !isBotThread });
  const gitActions = useSelectedThreadGitActions();
  const requests = useSelectedThreadRequests();
  const tBotvis = useBotvisMobileText();
  const [activeProjectActionSheet, setActiveProjectActionSheet] = useState<{
    readonly threadId: string;
    readonly messageId: string;
    readonly proposal: BotProjectActionProposal;
  } | null>(null);
  const [threadContextBusyKey, setThreadContextBusyKey] = useState<string | null>(null);
  const [inlineTaskDetailState, setInlineTaskDetailState] = useState<{
    readonly threadId: string;
    readonly target: BotPendingDetailTarget;
  } | null>(null);
  const activeThreadIdString = selectedThread ? String(selectedThread.id) : null;
  const visibleProjectActionSheet =
    activeProjectActionSheet !== null &&
    activeThreadIdString !== null &&
    activeProjectActionSheet.threadId === activeThreadIdString
      ? activeProjectActionSheet
      : null;
  const visibleInlineTaskDetailTarget =
    inlineTaskDetailState !== null &&
    activeThreadIdString !== null &&
    inlineTaskDetailState.threadId === activeThreadIdString
      ? inlineTaskDetailState.target
      : null;

  const latestRun = selectedThread?.latestRun;
  // Paging older rows and streaming tool output do not change the current turn's cards.
  const threadContextSyncSignal = `${latestRun?.runId ?? ""}:${latestRun?.status ?? ""}:${selectedThreadDetail?.messages.at(-1)?.id ?? ""}:${activeBotConversation?.updatedAt ?? ""}`;
  const botvisThreadContext = useBotvisThreadContext({
    enabled:
      selectedThreadDetailState.status === "live" || Option.isSome(selectedThreadDetailState.error),
    environmentId: selectedThread?.environmentId ?? null,
    threadId: selectedThread ? String(selectedThread.id) : null,
    projectId: selectedThreadProject?.id ? String(selectedThreadProject.id) : null,
    isWorking: composer.activeWorkStartedAt !== null,
    syncSignal: threadContextSyncSignal,
  });

  const activeBot = resolveActiveBotForThread({
    isBotThread,
    bots: botWorkspace.bots,
    activeBotConversation,
    contextBot: botvisThreadContext.context?.bot ?? null,
  });
  const welcome =
    activeBot && isBotThread
      ? buildBotWelcomeForm(
          activeBot.tags,
          resolveBotEmptyWelcomeState({ bot: activeBot }),
          tBotvis,
        )
      : null;
  const creatingNewBotConversation =
    isBotThread && activeBot !== null && openBotConversation.openingBotId === activeBot.id;
  const handleCreateNewBotConversation = (initialPrompt?: string) => {
    if (!activeBot || !selectedThread || openBotConversation.openingBotId === activeBot.id) return;
    cancelOpeningEnvironmentThread();
    return runBotConversationAction(
      () => openBotConversation.startNewBotConversation(activeBot, { initialPrompt }),
      {
        canNavigate: () => navigation.isFocused(),
        onOpened: (opened) => handleOpenBotThreadById(opened.threadId),
        errorTitle: tBotvis("Could not start conversation", "无法新建对话"),
        fallbackError: tBotvis("Request failed", "请求失败"),
      },
    );
  };

  const effectiveBotvisProjects = useMemo(() => {
    const contextProject = botvisThreadContext.context?.project;
    if (
      contextProject &&
      !botWorkspace.projects.some((project) => project.id === contextProject.id)
    ) {
      return [contextProject, ...botWorkspace.projects];
    }
    return botWorkspace.projects;
  }, [botWorkspace.projects, botvisThreadContext.context?.project]);

  const botvisProjectsById = useMemo(
    () => new Map(effectiveBotvisProjects.map((project) => [project.id, project] as const)),
    [effectiveBotvisProjects],
  );

  const threadPendingSummary = summarizeThreadPendingActions(
    botvisThreadContext.context,
    selectedThreadDetail?.messages,
  );

  const projectActionActorName = isBotThread
    ? (botvisThreadContext.context?.bot?.name ?? activeBot?.name ?? "Bot")
    : (botvisThreadContext.context?.project?.name ?? selectedThreadProject?.title ?? "Botvis");

  const handleResolveProjectAction = async (
    messageId: string,
    decision: "confirm" | "cancel",
    projectIds?: ReadonlyArray<string>,
    executionMode?: BotProjectExecutionMode,
  ) => {
    if (!selectedThread || !canOperateThread || threadContextBusyKey !== null) return;
    const busyKey = `project-action:${messageId}`;
    const requestPayload = {
      messageId,
      decision,
      ...(projectIds ? { projectIds } : {}),
      ...(executionMode ? { executionMode } : {}),
    };
    const fallbackError = tBotvis("Request failed", "请求失败");
    setThreadContextBusyKey(busyKey);
    try {
      await botvisMobileApi.resolveThreadProjectAction(
        selectedThread.environmentId,
        String(selectedThread.id),
        requestPayload,
      );
      setActiveProjectActionSheet(null);
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      bumpBotvisMobileRefresh();
      await Promise.all([botvisThreadContext.refresh(), botWorkspace.silentRefresh()]);
    } catch (error) {
      Dialog.alert(
        tBotvis("Action failed", "操作失败"),
        error instanceof Error ? error.message : fallbackError,
      );
    }
    setThreadContextBusyKey(null);
  };

  const handleResolveMemoryProposal = async (
    proposal: BotMemoryProposal,
    decision: "accept" | "reject",
  ) => {
    if (!selectedThread || !canOperateThread || threadContextBusyKey !== null) return;
    const fallbackError = tBotvis("Request failed", "请求失败");
    setThreadContextBusyKey(`memory:${proposal.id}`);
    try {
      await botvisMobileApi.resolveMemoryProposal(selectedThread.environmentId, proposal, decision);
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      bumpBotvisMobileRefresh();
      await botvisThreadContext.refresh();
    } catch (error) {
      Dialog.alert(
        tBotvis("Action failed", "操作失败"),
        error instanceof Error ? error.message : fallbackError,
      );
    }
    setThreadContextBusyKey(null);
  };

  const handleRevertAutoMemory = async (memory: BotAutoMemoryEntry) => {
    if (!selectedThread || !canOperateThread || threadContextBusyKey !== null) return;
    const fallbackError = tBotvis("Request failed", "请求失败");
    setThreadContextBusyKey(`auto-memory:${memory.id}`);
    try {
      await botvisMobileApi.revertMemory(selectedThread.environmentId, memory.id);
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      bumpBotvisMobileRefresh();
      await botvisThreadContext.refresh();
    } catch (error) {
      Dialog.alert(
        tBotvis("Action failed", "操作失败"),
        error instanceof Error ? error.message : fallbackError,
      );
    }
    setThreadContextBusyKey(null);
  };

  const handleRestoreAutoMemory = async (memory: BotAutoMemoryEntry) => {
    if (!selectedThread || !canOperateThread || threadContextBusyKey !== null) return;
    const fallbackError = tBotvis("Request failed", "请求失败");
    setThreadContextBusyKey(`auto-memory:${memory.id}`);
    try {
      await botvisMobileApi.restoreMemory(selectedThread.environmentId, memory.id);
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      bumpBotvisMobileRefresh();
      await botvisThreadContext.refresh();
    } catch (error) {
      Dialog.alert(
        tBotvis("Action failed", "操作失败"),
        error instanceof Error ? error.message : fallbackError,
      );
    }
    setThreadContextBusyKey(null);
  };

  const handleResolveQuickCommandProposal = async (
    proposal: BotQuickCommandProposal,
    decision: "accept" | "reject",
  ) => {
    if (!selectedThread || !canOperateThread || threadContextBusyKey !== null) return;
    const requestPayload = {
      decision,
      ...(decision === "accept" ? { items: proposal.items } : {}),
    };
    const fallbackError = tBotvis("Request failed", "请求失败");
    setThreadContextBusyKey(`qc:${proposal.id}`);
    try {
      await botvisMobileApi.resolveQuickCommandProposal(
        selectedThread.environmentId,
        proposal.id,
        requestPayload,
      );
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      bumpBotvisMobileRefresh();
      await botvisThreadContext.refresh();
    } catch (error) {
      Dialog.alert(
        tBotvis("Action failed", "操作失败"),
        error instanceof Error ? error.message : fallbackError,
      );
    }
    setThreadContextBusyKey(null);
  };

  const handleOpenCreatedTask = (taskId: string) => {
    if (!activeThreadIdString) return;
    const matched = botvisThreadContext.context?.tasks.find((task) => task.id === taskId);
    setInlineTaskDetailState({
      threadId: activeThreadIdString,
      target: {
        kind: "task",
        task: matched ?? {
          id: taskId,
          title: tBotvis("Task details", "任务详情"),
          status: "in_progress",
          needsAction: false,
          assignedBotId: isBotThread ? (activeBot?.id ?? null) : null,
          primaryProjectId: botvisThreadContext.context?.project?.id ?? null,
          updatedAt: "",
        },
      },
    });
  };

  const hasInteractiveMessageCards = useMemo(
    () => hasThreadContextInteractiveCards(botvisThreadContext.context),
    [botvisThreadContext.context],
  );
  useEnsureBotvisProjects(
    selectedThread?.environmentId ?? null,
    visibleProjectActionSheet !== null || hasInteractiveMessageCards,
    { maxAgeMs: 5 * 60_000 },
  );

  const renderAssistantMessageFooter = (msg: {
    readonly id: MessageId;
    readonly runId?: string | null;
    readonly isTerminalForRun: boolean;
  }) => {
    if (!hasInteractiveMessageCards) return null;
    const cards = resolveMessageInteractiveCards({
      context: botvisThreadContext.context,
      messageId: String(msg.id),
      runId: msg.runId ? String(msg.runId) : null,
      runs: selectedThreadDetail?.runs,
      allowRunCorrelation: msg.isTerminalForRun,
    });
    if (!cards) return null;

    return (
      <View className="gap-1">
        {cards.choiceCard ? (
          <BotChoiceCardMobile
            card={cards.choiceCard}
            disabled={!canOperateThread}
            onSubmit={(reply) => {
              void composer.onSendCommand(reply);
            }}
          />
        ) : null}
        {cards.formCard ? (
          <BotFormCardMobile
            key={cards.formCard.id}
            card={cards.formCard}
            disabled={!canOperateThread}
            onSubmitChat={async (reply, submittedValues, attachments) => {
              if (selectedThread && activeThreadIdString) {
                try {
                  await botvisMobileApi.submitThreadForm(
                    selectedThread.environmentId,
                    activeThreadIdString,
                    {
                      messageId: cards.targetFormMessageId,
                      formId: cards.formCard!.id,
                      values: submittedValues,
                      card: cards.formCard!,
                    },
                  );
                  bumpBotvisMobileRefresh();
                  await botvisThreadContext.refresh();
                } catch {
                  // Still deliver reply to chat even if context persistence fails transiently.
                }
              }
              if (!(await composer.onSendCommand(reply, attachments)))
                throw new Error(tBotvis("Thread unavailable", "当前对话不可用"));
            }}
            onSubmitMcpTool={async ({ card, values }) => {
              if (!selectedThread || !activeThreadIdString) {
                throw new Error(tBotvis("Thread unavailable", "当前对话不可用"));
              }
              const res = await botvisMobileApi.submitThreadForm(
                selectedThread.environmentId,
                activeThreadIdString,
                {
                  messageId: cards.targetFormMessageId,
                  formId: card.id,
                  values,
                  card,
                },
              );
              bumpBotvisMobileRefresh();
              await botvisThreadContext.refresh();
              return {
                summary: res.summary,
                notifyChatText: formatMcpFormSubmissionForChat(
                  card,
                  res.summary,
                  res.mcpResult ?? values,
                  tBotvis("en", "zh") === "zh",
                  values,
                ),
              };
            }}
          />
        ) : null}
        {cards.quickCommandProposal ? (
          <BotQuickCommandProposalCardMobile
            proposal={cards.quickCommandProposal}
            busy={threadContextBusyKey === `qc:${cards.quickCommandProposal.id}`}
            canOperateThread={canOperateThread}
            onResolve={(decision) => {
              void handleResolveQuickCommandProposal(cards.quickCommandProposal!, decision);
            }}
          />
        ) : null}
        {cards.autoRecordedMemories.length > 0 ? (
          <BotAutoMemoryStripMobile
            memories={cards.autoRecordedMemories}
            busyMemoryId={
              threadContextBusyKey?.startsWith("auto-memory:")
                ? threadContextBusyKey.slice("auto-memory:".length)
                : null
            }
            canOperateThread={canOperateThread}
            onRevert={(memory) => {
              void handleRevertAutoMemory(memory);
            }}
            onRestore={(memory) => {
              void handleRestoreAutoMemory(memory);
            }}
          />
        ) : null}
        {cards.projectAction ? (
          <BotProjectActionInlineCardMobile
            proposal={cards.projectAction}
            projectsById={botvisProjectsById}
            busy={threadContextBusyKey === `project-action:${cards.targetActionMessageId}`}
            canOperateThread={canOperateThread}
            onOpenSheet={() => {
              if (!activeThreadIdString) return;
              setActiveProjectActionSheet({
                threadId: activeThreadIdString,
                messageId: cards.targetActionMessageId,
                proposal: cards.projectAction!,
              });
            }}
            onCancel={() => {
              void handleResolveProjectAction(cards.targetActionMessageId, "cancel");
            }}
            onOpenTask={handleOpenCreatedTask}
          />
        ) : null}
      </View>
    );
  };

  const assistantMessageFooterVersion = hasInteractiveMessageCards
    ? `${botvisThreadContext.contextVersion}:${threadContextBusyKey ?? ""}:${effectiveBotvisProjects.length}`
    : "none";
  useThreadStatusAnnouncements({
    threadKey:
      selectedThread === null || isProviderNativeSubagentThread(selectedThread.source)
        ? null
        : scopedThreadKey(selectedThread.environmentId, selectedThread.id),
    // A preview beside its host names its thread, so the two threads' statuses can't be confused.
    subject:
      props.inspectorPresentation !== undefined && "onMaximize" in props.inspectorPresentation
        ? (selectedThread?.title ?? null)
        : null,
    approvalRequestId: requests.activePendingApproval?.requestId ?? null,
    userInputRequestId: requests.activePendingUserInput?.requestId ?? null,
    shellRequestId: selectedThread?.source.pendingRuntimeRequest?.id ?? null,
    shellPendingUserInput: selectedThread?.hasPendingUserInput === true,
    working: composer.activeWorkStartedAt !== null || composer.isCompacting,
    run: composer.selectedThreadAnnouncedRun,
    detailBehind: composer.selectedThreadDetailBehindShell,
  });
  const interruptThreadTurn = useAtomCommand(threadEnvironment.interruptTurn, "thread interrupt");
  const resumeThreadQueue = useAtomCommand(threadEnvironment.resumeThreadQueue, {
    label: "resume queue",
    reportFailure: false,
  });
  const continueThreadRun = useAtomCommand(threadEnvironment.startTurn, {
    label: "continue thread",
    reportFailure: false,
  });
  const setThreadRuntimeMode = useAtomCommand(threadEnvironment.setRuntimeMode, {
    label: "set thread runtime mode",
    reportFailure: false,
  });
  const setThreadInteractionMode = useAtomCommand(threadEnvironment.setInteractionMode, {
    label: "set thread interaction mode",
    reportFailure: false,
  });
  const loadEarlierHistory = useAtomCommand(threadEnvironment.loadEarlierHistory, {
    label: "load earlier thread history",
    reportFailure: false,
  });
  const historyControls = (() => {
    const history = selectedThreadDetailState.history;
    if (!selectedThread) {
      return undefined;
    }
    if (!history.hasMoreHistory && history.error === null) {
      return undefined;
    }
    return {
      hasMoreHistory: history.hasMoreHistory,
      historyCursor: history.historyCursor,
      canAutoLoad: selectedThreadDetailState.status === "live",
      hasConversationAnchor:
        selectedThreadDetail !== null &&
        hasVisibleConversationAnchor(selectedThreadDetail.visibleTurnItems),
      loading: history.loading,
      error: history.error === null ? null : threadErrorText(history.error, m),
      onLoadEarlier: () => {
        void loadEarlierHistory({
          environmentId: selectedThread.environmentId,
          input: { threadId: selectedThread.id },
        });
      },
      onLoadThrough: (throughEntryId: string) => {
        void loadEarlierHistory({
          environmentId: selectedThread.environmentId,
          input: { threadId: selectedThread.id, throughEntryId },
        });
      },
    };
  })();
  const navigation = useNavigation();
  const selectDetail = useSelectWorkspaceDetail();
  const openPullRequest = useOpenPullRequest();
  const mergeBack = useAtomCommand(threadEnvironment.mergeBack, "merge thread back");
  const mergeBackTargetThreadId = resolveMergeBackTargetThreadId(selectedThreadDetail);
  const mergeBackRun =
    selectedThreadDetail === null ? null : resolveLatestMergeBackRun(selectedThreadDetail);
  const mergeBackBusyRef = useRef(false);
  const handleMergeBack = async () => {
    if (
      mergeBackBusyRef.current ||
      !selectedThread ||
      mergeBackTargetThreadId === null ||
      mergeBackRun === null
    ) {
      return;
    }
    mergeBackBusyRef.current = true;
    const result = await mergeBack({
      environmentId: selectedThread.environmentId,
      input: {
        sourceThreadId: selectedThread.id,
        targetThreadId: mergeBackTargetThreadId,
        runId: mergeBackRun.id,
        creationSource: "mobile",
      },
    });
    mergeBackBusyRef.current = false;
    if (result._tag !== "Success") return;
    selectDetail({
      name: "Thread",
      params: { environmentId: selectedThread.environmentId, threadId: mergeBackTargetThreadId },
    });
  };
  const params = props.route.params ?? {};
  const environmentIdRaw = firstRouteParam(params.environmentId);
  const environmentId = environmentIdRaw ? EnvironmentId.make(environmentIdRaw) : null;
  const threadId = firstRouteParam(params.threadId);
  const routeThreadIdentity =
    environmentIdRaw !== null && threadId !== null ? `${environmentIdRaw}:${threadId}` : null;
  // The chosen mode survives thread switches; "route" only applies while the route
  // supplies an inspector, which is also the default whenever it does.
  const [chosenInspectorMode, setChosenInspectorMode] = useState<ThreadInspectorMode | null>(null);
  const previewTarget = props.inspectorPresentation ? undefined : params.inspector;
  const inspectorMode = (() => {
    if (previewTarget) return "preview";
    const mode =
      props.renderInspector === undefined
        ? chosenInspectorMode === "route"
          ? null
          : chosenInspectorMode
        : chosenInspectorMode === null || chosenInspectorMode === "route"
          ? "route"
          : chosenInspectorMode;
    return mode === "files" && selectedThreadCwd === null ? null : mode;
  })();
  const revealPreview = useEffectEvent(() => showInspector());
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- opens the workspace navigator's inspector pane when route params bring a preview target
  useEffect(() => {
    if (previewTarget) revealPreview();
  }, [previewTarget]);
  const routeEnvironmentRuntime = useRemoteEnvironmentRuntime(environmentId);
  const routeConnectionState =
    routeEnvironmentRuntime?.connectionState ?? (environmentId ? "available" : connectionState);
  const routeConnectionError = routeEnvironmentRuntime
    ? runtimeConnectionErrorText(routeEnvironmentRuntime, m)
    : null;
  const selectedThreadWithDraftSettings = selectedThread
    ? {
        ...selectedThread,
        modelSelection: composer.modelSelection ?? selectedThread.modelSelection,
        runtimeMode: composer.runtimeMode ?? selectedThread.runtimeMode,
        interactionMode: composer.interactionMode ?? selectedThread.interactionMode,
      }
    : null;

  const usesNativeHeaderGlass = NATIVE_LIQUID_GLASS_SUPPORTED;
  const delegatedFrom = selectedThread?.delegatedFrom ?? null;
  const delegatedFromRef =
    delegatedFrom === null
      ? null
      : scopeThreadRef(delegatedFrom.environmentId, delegatedFrom.threadId);
  // The title it had at delegation, until this client sees the parent itself.
  const delegatedFromThread = useThreadShell(delegatedFromRef);
  const headerSubtitle = [
    selectedThreadProject?.title ?? null,
    // A linked environment's delegated task names its parent; other linked work its origin.
    delegatedFrom !== null
      ? gt("Subagent of {title}", { title: delegatedFromThread?.title ?? delegatedFrom.title })
      : selectedThread?.linkOrigin
        ? gt("From {origin}", { origin: selectedThread.linkOrigin.label })
        : null,
  ]
    .filter(Boolean)
    .join(" · ");
  const gitStatus = useEnvironmentQuery(
    !isBotThread && selectedThread !== null && selectedThreadCwd !== null
      ? vcsEnvironment.status({
          environmentId: selectedThread.environmentId,
          input: { cwd: selectedThreadCwd },
        })
      : null,
  );
  const { sessions: knownTerminalSessions } = useKnownTerminalSessions({
    environmentId: isBotThread ? null : (selectedThread?.environmentId ?? null),
    threadId: isBotThread ? null : (selectedThread?.id ?? null),
  });
  const terminalMenuSessions = buildTerminalMenuSessions(
    {
      knownSessions: knownTerminalSessions ?? [],
      workspaceRoot: selectedThreadProject?.workspaceRoot ?? null,
    },
    m,
  );
  const selectedThreadDetailWorktreePath = selectedThreadDetail?.thread.worktreePath ?? null;
  const handleReconnectEnvironment = () => {
    if (!environmentId) {
      return;
    }
    onReconnectEnvironment(environmentId);
  };

  const gitActionProgressTarget = {
    environmentId: selectedThread?.environmentId ?? null,
    cwd: selectedThreadCwd,
  };
  const gitActionProgress = useGitActionProgress(gitActionProgressTarget);

  const handleOpenGitInspector = () => {
    navigation.setParams({ inspector: undefined });
    setChosenInspectorMode("git");
    showInspector();
  };
  const handleOpenFilesInspector = () => {
    if (selectedThread === null || selectedThreadCwd === null) {
      return;
    }
    navigation.setParams({ inspector: undefined });
    setChosenInspectorMode(props.renderInspector === undefined ? "files" : "route");
    showInspector();
  };
  const handleSelectInspectorFile = (path: string) => {
    if (selectedThread === null) {
      return;
    }
    const params = {
      environmentId: String(selectedThread.environmentId),
      threadId: String(selectedThread.id),
      path: path.split("/").filter((segment) => segment.length > 0),
    };
    navigation.navigate("ThreadFile", params);
  };
  const renderGitInspector = () => (
    <GitOverviewSheet
      presentation="inspector"
      route={{ params: { environmentId: environmentId!, threadId: threadId! } }}
    />
  );
  const renderFilesInspector = () =>
    selectedThread !== null && selectedThreadCwd !== null ? (
      <InspectorSheetContext.Consumer>
        {(closeInspectorSheet) => (
          <ThreadFileNavigatorPane
            cwd={selectedThreadCwd}
            environmentId={selectedThread.environmentId}
            projectName={selectedThreadProject?.title ?? gt("Files")}
            selectedPath={null}
            onSelectFile={(path) =>
              closeInspectorSheet
                ? closeInspectorSheet(() => handleSelectInspectorFile(path))
                : handleSelectInspectorFile(path)
            }
          />
        )}
      </InspectorSheetContext.Consumer>
    ) : null;
  const renderPreviewInspector = () =>
    previewTarget ? (
      <ThreadInspectorPreviewWhileVisible
        target={previewTarget}
        renderThread={(screen) => <ThreadRouteScreen {...screen} />}
        onClose={toggleAuxiliaryPane}
        onOpen={(inspector) => {
          if (
            inspector.type === "thread" &&
            inspector.environmentId === environmentId &&
            inspector.threadId === threadId
          ) {
            toggleAuxiliaryPane();
            return;
          }
          navigation.setParams({ inspector });
        }}
      />
    ) : null;
  const inspectorContent: InspectorContent | null =
    inspectorMode === null
      ? null
      : {
          active: inspectorMode,
          resetKeys: [routeThreadIdentity, selectedThreadCwd],
          panes: [
            ...(inspectorMode === "preview"
              ? [
                  {
                    key: "preview",
                    render: renderPreviewInspector,
                  },
                ]
              : []),
            { key: "files", render: renderFilesInspector, prewarm: true },
            { key: "git", render: renderGitInspector, prewarm: true },
            ...(props.renderInspector ? [{ key: "route", render: props.renderInspector }] : []),
          ],
        };

  const handleOpenConnectionEditor = () => {
    void navigation.navigate("Connections");
  };
  const handleStopThread = () => {
    if (
      !selectedThread ||
      !readEnvironmentScope(selectedThread.environmentId, AuthOrchestrationOperateScope) ||
      composer.interruptibleRunId === null
    ) {
      return;
    }
    return interruptThreadTurn({
      environmentId: selectedThread.environmentId,
      input: {
        threadId: selectedThread.id,
        runId: composer.interruptibleRunId,
      },
    });
  };

  const handleResumeQueue = async () => {
    if (!selectedThread) return;
    const result = await resumeThread({
      thread: selectedThread,
      resumableRunId: composer.resumableRunId,
      queueHeld: composer.queueHeld,
      runtimeMode: composer.runtimeMode ?? selectedThread.runtimeMode,
      interactionMode: composer.interactionMode ?? selectedThread.interactionMode,
      modelSelection: composer.modelSelection,
      messageId: MessageId.make(uuidv4()),
      createdAt: new Date().toISOString(),
      setRuntimeMode: setThreadRuntimeMode,
      setInteractionMode: setThreadInteractionMode,
      startTurn: continueThreadRun,
      resumeQueue: resumeThreadQueue,
    });
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      Dialog.alert(
        gt("Could not resume thread"),
        errorDisplayMessage(error, m) ?? gt("Try again."),
      );
    }
  };

  const handleOpenTerminal = (nextTerminalId?: string | null) => {
    if (
      !selectedThread ||
      !selectedThreadProject?.workspaceRoot ||
      (!readEnvironmentScope(selectedThread.environmentId, AuthTerminalReadScope) &&
        !readEnvironmentScope(selectedThread.environmentId, AuthTerminalOperateScope))
    ) {
      return;
    }

    void navigation.navigate("ThreadTerminal", {
      environmentId: String(selectedThread.environmentId),
      threadId: String(selectedThread.id),
      ...(nextTerminalId ? { terminalId: nextTerminalId } : {}),
    });
  };

  const handleOpenNewTerminal = () => {
    if (
      !selectedThread ||
      !selectedThreadProject?.workspaceRoot ||
      !readEnvironmentScope(selectedThread.environmentId, AuthTerminalOperateScope)
    ) {
      return;
    }

    const nextId = nextOpenTerminalId({
      listedTerminalIds: terminalMenuSessions.map((session) => session.terminalId),
      ...(knownTerminalSessions === null ||
      !readEnvironmentScope(selectedThread.environmentId, AuthTerminalReadScope)
        ? { uniqueSuffix: uuidv4() }
        : {}),
    });
    void navigation.navigate("ThreadTerminal", {
      environmentId: String(selectedThread.environmentId),
      threadId: String(selectedThread.id),
      terminalId: nextId,
    });
  };

  const handleRunProjectScript = async (script: ProjectScript) => {
    if (
      !selectedThread ||
      !selectedThreadProject?.workspaceRoot ||
      !readEnvironmentScope(selectedThread.environmentId, AuthTerminalOperateScope)
    ) {
      return;
    }

    const targetTerminalId = resolveProjectScriptTerminalId({
      existingTerminalIds: terminalMenuSessions.map((session) => session.terminalId),
      ...(knownTerminalSessions === null ||
      !readEnvironmentScope(selectedThread.environmentId, AuthTerminalReadScope)
        ? { uniqueSuffix: uuidv4() }
        : {}),
      hasRunningTerminal: terminalMenuSessions.some(
        (session) => session.status === "running" || session.status === "starting",
      ),
    });
    const preferredWorktreePath = resolvePreferredThreadWorktreePath({
      threadShellWorktreePath: selectedThread.worktreePath ?? null,
      threadDetailWorktreePath: selectedThreadDetailWorktreePath,
    });
    const cwd = projectScriptCwd({
      project: { cwd: selectedThreadProject.workspaceRoot },
      worktreePath: preferredWorktreePath,
    });
    const env = projectScriptRuntimeEnv({
      project: { cwd: selectedThreadProject.workspaceRoot },
      worktreePath: preferredWorktreePath,
    });
    stagePendingTerminalLaunch({
      target: {
        environmentId: selectedThread.environmentId,
        threadId: selectedThread.id,
        terminalId: targetTerminalId,
      },
      launch: {
        cwd,
        worktreePath: preferredWorktreePath,
        env,
        initialInput: projectScriptTerminalInput(script.command),
        stopOnSettle: script.stopOnSettle ?? false,
      },
    });

    void navigation.navigate("ThreadTerminal", {
      environmentId: String(selectedThread.environmentId),
      threadId: String(selectedThread.id),
      terminalId: targetTerminalId,
    });
  };
  const threadGitControlProps = {
    environmentId: environmentIdRaw ?? "",
    threadId: threadId ?? "",
    onOpenFilesInspector: selectedThreadCwd !== null ? handleOpenFilesInspector : undefined,
    onOpenGitInspector: handleOpenGitInspector,
    onMergeBack:
      mergeBackTargetThreadId !== null && mergeBackRun !== null
        ? () => void handleMergeBack()
        : undefined,
    currentBranch: selectedThread?.branch ?? null,
    gitStatus: gitStatus.data,
    gitOperationLabel: gitState.gitOperationLabel,
    canOpenTerminal:
      Boolean(selectedThreadProject?.workspaceRoot) && (canReadTerminal || canOperateTerminal),
    canOperateTerminal,
    canOpenFiles: Boolean(selectedThreadProject?.workspaceRoot),
    projectScripts: selectedThreadProject
      ? resolveProjectScripts(
          routeEnvironmentRuntime?.serverConfig?.settings ?? DEFAULT_SERVER_SETTINGS,
          selectedThreadProject,
        )
      : [],
    terminalSessions: terminalMenuSessions,
    onOpenTerminal: handleOpenTerminal,
    onOpenNewTerminal: handleOpenNewTerminal,
    onRunProjectScript: handleRunProjectScript,
    onPull: gitActions.onPullSelectedThreadBranch,
    onRunAction: gitActions.onRunSelectedThreadGitAction,
  };
  const handleEditFailedCreation = async () => {
    const creation = selectedThreadCreation?.message;
    if (!creation?.creation || routeThreadIdentity === null) {
      return;
    }
    // Open recovery by draft id or the sheet creates an empty draft and strands restored content.
    try {
      await recoverFailedThreadDraft(creation);
    } catch (error) {
      Dialog.alert(gt("Could not restore draft"), errorDisplayMessage(error, m) ?? String(error));
      return;
    }
    clearPendingThreadCreationOutcome(routeThreadIdentity);
    navigation.dispatch(
      StackActions.replace("Thread", {
        draft: {
          draftId: restoredNewTaskDraftKey(creation.messageId),
          environmentId: String(creation.environmentId),
          projectId: String(creation.creation.projectId),
          ...(selectedThreadProject ? { title: selectedThreadProject.title } : {}),
        },
      }),
    );
  };
  const setupTurnStartedAt = composer.selectedThreadActivityRun?.startedAt ?? null;
  const { visible: worktreeSetup } = useWorktreeSetup({
    environmentId: selectedThread?.environmentId ?? null,
    threadId: selectedThread?.id ?? null,
    preparing:
      composer.selectedThreadActivityRun?.status === "preparing" ||
      selectedThread?.runtime?.status === "preparing" ||
      selectedThread?.worktreePath != null ||
      (selectedThreadCreation?.message.creation?.workspaceMode === "worktree" &&
        selectedThreadCreation.outcome == null),
    runs: selectedThreadDetail?.runs ?? [],
    followUpSent:
      composer.selectedThreadFeed.filter(
        (entry) => entry.type === "message" && entry.message.role === "user",
      ).length +
        composer.selectedThreadQueueCount >
      1,
  });
  const awaitingBootstrapTurn =
    worktreeSetup !== null
      ? worktreeSetup.phase === "running" && !worktreeSetupAgentStarted(worktreeSetup)
      : (selectedThreadDetail?.runs.some((run) => run.status === "preparing") ?? false);
  const cancelWorktreeSetup = useAtomCommand(vcsEnvironment.cancelWorktreeSetup);
  const handleCancelWorktreeSetup = () => {
    if (!selectedThread) return;
    void cancelWorktreeSetup({
      environmentId: selectedThread.environmentId,
      input: { threadId: selectedThread.id },
    });
  };
  const startLocalThread = useAtomCommand(threadEnvironment.startTurn, "work locally");
  const localResendBusy = useRef(false);
  const setupMessage = selectedThreadDetail?.messages.find((message) => message.role === "user");
  const handleWorkLocally = async () => {
    if (!selectedThread || !selectedThreadProject || !setupMessage || localResendBusy.current)
      return;
    localResendBusy.current = true;
    const result = await cancelWorktreeSetup({
      environmentId: selectedThread.environmentId,
      input: { threadId: selectedThread.id },
    });
    if (result._tag !== "Success" || !result.value.cancelled) {
      localResendBusy.current = false;
      return;
    }
    // V2 accepts launch before setup; cancellation cannot reject that delivery, so reuse server-owned prompt and uploads.
    const metadata = makeTurnCommandMetadata();
    const launched = await startLocalThread({
      environmentId: selectedThread.environmentId,
      input: buildProjectThreadStartTurnInput({
        ...metadata,
        projectId: selectedThread.projectId,
        projectCwd: selectedThreadProject.workspaceRoot,
        text: setupMessage.text,
        titleText: selectedThread.title,
        ...(setupMessage.context ? { context: setupMessage.context } : {}),
        uploadedAttachments: setupMessage.attachments,
        modelSelection: selectedThread.modelSelection,
        runtimeMode: selectedThread.runtimeMode,
        interactionMode: selectedThread.interactionMode,
        workspaceMode: "local",
        branch: null,
        worktreePath: null,
        startFromOrigin: false,
        worktreeBranchName: "",
      }),
    });
    localResendBusy.current = false;
    if (launched._tag !== "Success") return;
    navigation.dispatch(
      StackActions.replace("Thread", {
        environmentId: String(selectedThread.environmentId),
        threadId: metadata.threadId,
      }),
    );
  };
  const creationState = ((): ThreadDetailScreenProps["creationState"] => {
    if (selectedThreadCreation === null) {
      return awaitingBootstrapTurn
        ? { kind: "preparing", preparingWorktree: true, serverOwned: true }
        : null;
    }
    if (selectedThreadCreation.outcome?.kind === "failed") {
      return {
        kind: "failed",
        reason: selectedThreadCreation.outcome.reason,
        onEditTask: handleEditFailedCreation,
      };
    }
    return {
      kind: "preparing",
      preparingWorktree: selectedThreadCreation.message.creation?.workspaceMode === "worktree",
      serverOwned: false,
    };
  })();
  // Queued creation displays its prompt before server creation; temporary not-found is expected.
  const contentPresentation =
    creationState !== null
      ? { kind: "ready" as const }
      : projectThreadContentPresentation({
          hasDetail: selectedThreadDetail !== null,
          detailError: Option.getOrNull(selectedThreadDetailState.error),
          detailDeleted: selectedThreadDetailState.status === "deleted",
          connectionState: routeConnectionState,
          resolve: m,
        });
  const connectionRetrying =
    routeConnectionState === "connecting" || routeConnectionState === "reconnecting";
  // Connection failures survive retries and app suspension.
  const retryConnectionError = useDelayedStatus(
    `${environmentId}:${connectionRetrying && routeConnectionError !== null}`,
    connectionRetrying ? routeConnectionError : null,
    RECONNECT_ERROR_DELAY_MS,
  );
  const connectionStatusLabel = connectionRetryLabel(
    {
      connectionError: retryConnectionError,
      connectionState: routeConnectionState,
      connectionAwaitingApproval: routeEnvironmentRuntime?.connectionAwaitingApproval === true,
    },
    m,
  );
  const loadingDiagnostic =
    creationState === null
      ? formatThreadSyncDiagnostic(
          {
            status: selectedThreadDetailState.status,
            hasDetail: contentPresentation.kind === "ready",
            connectionState: routeConnectionState,
            connectionAwaitingApproval:
              routeEnvironmentRuntime?.connectionAwaitingApproval === true,
            syncDiagnostics: selectedThreadDetailState.syncDiagnostics,
          },
          m,
        )
      : null;
  // A thread this client is creating has nothing older to sync.
  const threadSyncLabel =
    creationState === null
      ? threadSyncStatusLabel(selectedThreadDetailState.status, contentPresentation.kind, m, {
          connectionState: routeConnectionState,
          connectionAwaitingApproval: routeEnvironmentRuntime?.connectionAwaitingApproval === true,
          syncDiagnostics: selectedThreadDetailState.syncDiagnostics,
        })
      : null;
  // Transient states go in the header subtitle so the composer's status slot doesn't jump.
  const threadStatusLabel = useDelayedStatus(
    selectedThread === null ? "" : scopedThreadKey(selectedThread.environmentId, selectedThread.id),
    connectionStatusLabel !== null ? connectionStatusLabel : threadSyncLabel,
  );
  const conversationTitle = isBotThread ? activeBotConversation?.title?.trim() : undefined;
  const sessionStrip = useMobileSessionTabs({
    thread:
      !props.inspectorPresentation && selectedThread
        ? { environmentId: selectedThread.environmentId, threadId: selectedThread.id }
        : null,
    title: conversationTitle || selectedThread?.title || gt("Thread"),
    owner: botConversationId ? (activeBot?.name ?? "") : (selectedThreadProject?.title ?? ""),
    conversationId: botConversationId,
    botId: activeBot?.id,
  });
  const chatSubtitle =
    isBotThread &&
    activeBot?.storeApp?.version &&
    (!conversationTitle || conversationTitle === activeBot.name)
      ? formatStoreVersion(activeBot.storeApp.version)
      : conversationTitle || headerSubtitle;
  const inspectorHeader = props.inspectorPresentation ? (
    <ThreadInspectorHeader
      title={selectedThread?.title ?? gt("Thread")}
      subtitle={threadStatusLabel ?? undefined}
      {...props.inspectorPresentation}
    />
  ) : null;
  if (!environmentId || !threadId || !selectedThread) {
    return (
      <>
        {inspectorHeader}
        <OpeningThreadLoadingScreen environmentId={environmentId} threadId={threadId} />
      </>
    );
  }

  const serverConfig = routeEnvironmentRuntime?.serverConfig ?? null;
  const renderThreadRouteBody = () => (
    <>
      <GitActionProgressOverlay
        progress={gitActionProgress}
        onDismiss={dismissGitActionResult}
        onOpenPullRequest={openPullRequest}
      />

      <>
        <ThreadScreenBinding
          header={
            props.inspectorPresentation ? null : (
              <ThreadHeader
                title={
                  isBotThread ? (activeBot?.name ?? selectedThread.title) : selectedThread.title
                }
                subtitle={threadStatusLabel ?? chatSubtitle}
                environmentLabel={selectedEnvironmentConnection?.environmentLabel ?? null}
                connectionState={routeConnectionState}
                gitControls={threadGitControlProps}
                hasThreadCwd={isBotThread ? false : selectedThreadCwd !== null}
                inspectorMode={inspectorMode}
                onOpenFilesInspector={handleOpenFilesInspector}
                onReturnToThread={props.onReturnToThread}
                botMode={isBotThread}
                appAvatar={
                  isBotThread && activeBot?.storeApp ? (
                    <StoreAppAvatar
                      key={activeBot.id}
                      app={activeBot.storeApp}
                      name={activeBot.name}
                      environmentId={environmentId}
                      botId={activeBot.id}
                      avatar={activeBot.avatar}
                      size={32}
                    />
                  ) : null
                }
                onCreateNewBotConversation={
                  isBotThread && activeBot
                    ? () => {
                        void handleCreateNewBotConversation();
                      }
                    : undefined
                }
                creatingNewBotConversation={creatingNewBotConversation}
                onOpenBotConversations={
                  isBotThread && activeBot
                    ? () => {
                        setBotDrawerInitialScope("current");
                        setBotConversationsFastClose(false);
                        setBotConversationsVisible(true);
                      }
                    : undefined
                }
                botConversationsOpen={botConversationsVisible}
                onCreateNewProjectSession={
                  !isBotThread && selectedThreadProject
                    ? () => {
                        handleStartNewProjectSession(selectedThreadProject);
                      }
                    : undefined
                }
                onOpenProjectSessions={
                  !isBotThread && selectedThreadProject
                    ? () => {
                        setProjectDrawerInitialScope("current");
                        setProjectSessionsFastClose(false);
                        setProjectSessionsVisible(true);
                      }
                    : undefined
                }
                projectSessionsOpen={projectSessionsVisible}
              />
            )
          }
          topBanner={
            !props.inspectorPresentation &&
            isBotThread &&
            activeBot &&
            isStoreInstalledAiApp(activeBot) ? (
              <>
                {sessionStrip}
                <StoreAppConversationBar
                  key={activeBot.id}
                  environmentId={environmentId}
                  bot={activeBot}
                />
              </>
            ) : (
              sessionStrip
            )
          }
          onLatestReplyChange={setLatestReplyForDock}
          bottomQuickDock={
            props.inspectorPresentation ? undefined : (
              <SessionChatBottomDockHost
                environmentId={selectedThread.environmentId}
                currentThreadId={selectedThread.id}
                title={selectedThread.title}
                conversationId={botConversationId}
                botId={activeBot?.id ?? null}
                botName={activeBot?.name ?? null}
                projectId={selectedThreadProject ? String(selectedThreadProject.id) : null}
                projectName={selectedThreadProject?.title ?? null}
                latestRunCompletedAt={selectedThread.latestRun?.completedAt ?? null}
                latestReply={latestReplyForDock}
                ready={threadReadyForBackgroundWorkspaceRefresh}
                onSelectGlobalSession={handleQuickSwitchToGlobalSession}
                onSelectSavedBookmark={(bookmark) => {
                  const targetThreadKey = scopedThreadKey(
                    EnvironmentId.make(bookmark.environmentId),
                    ThreadId.make(bookmark.threadId),
                  );
                  const hasNewer =
                    bookmark.threadKey ===
                    scopedThreadKey(selectedThread.environmentId, selectedThread.id)
                      ? hasNewerReplyThanBookmark(bookmark, {
                          messageId: latestReplyForDock?.messageId,
                          replyAt: latestReplyForDock?.replyAt,
                          lastCompletedAt: selectedThread.latestRun?.completedAt ?? null,
                        })
                      : true;
                  if (hasNewer) {
                    mobileReadLaterStore.enterAnchoredSavedView(bookmark, true);
                  } else {
                    mobileReadLaterStore.exitAnchoredSavedView(targetThreadKey);
                  }
                  if (bookmark.messageId) {
                    requestThreadMessageJump(targetThreadKey, MessageId.make(bookmark.messageId));
                  }
                  if (
                    bookmark.environmentId !== String(selectedThread.environmentId) ||
                    bookmark.threadId !== String(selectedThread.id)
                  ) {
                    startOpeningEnvironmentThread(
                      bookmark.environmentId as EnvironmentId,
                      bookmark.threadId as ThreadId,
                    );
                    navigation.dispatch(
                      StackActions.replace("Thread", {
                        environmentId: bookmark.environmentId,
                        threadId: bookmark.threadId,
                      }),
                    );
                  }
                }}
              />
            )
          }
          canOperateThread={canOperateThread}
          selectedThread={selectedThreadWithDraftSettings ?? selectedThread}
          serverModelSelection={selectedThread.modelSelection}
          selectedThreadDetailRef={selectedThreadDetailRef}
          contentPresentation={contentPresentation}
          loadingDiagnostic={loadingDiagnostic}
          screenTone={connectionTone(
            routeConnectionState,
            routeEnvironmentRuntime?.connectionAwaitingApproval === true,
            m,
          )}
          connectionError={routeConnectionError}
          environmentLabel={selectedEnvironmentConnection?.environmentLabel ?? null}
          feedbackSubmissions={composer.feedbackSubmissions}
          onDismissFeedback={composer.dismissFeedback}
          selectedThreadFeed={composer.selectedThreadFeed}
          pendingHandoff={composer.pendingHandoff}
          activityRun={composer.selectedThreadActivityRun}
          activeWorkStartedAt={
            creationState?.kind === "preparing" ||
            (worktreeSetup !== null && setupTurnStartedAt === null)
              ? null
              : composer.activeWorkStartedAt
          }
          isCompacting={composer.isCompacting}
          compactBeforeSend={composer.compactBeforeSend}
          runlessWorkActive={composer.runlessWorkActive}
          extensionStatuses={composer.extensionStatuses}
          providerSubagentStatus={composer.providerSubagentStatus}
          creationState={creationState}
          worktreeSetup={
            worktreeSetup
              ? {
                  snapshot: worktreeSetup,
                  turnStarted: setupTurnStartedAt !== null,
                  onCancel: handleCancelWorktreeSetup,
                  onWorkLocally: setupMessage && selectedThreadProject ? handleWorkLocally : null,
                }
              : null
          }
          activePendingApproval={requests.activePendingApproval}
          activePendingApprovals={requests.activePendingApprovals}
          respondingApprovalId={requests.respondingApprovalId}
          activePendingUserInput={requests.activePendingUserInput}
          activePendingUserInputDrafts={requests.activePendingUserInputDrafts}
          activePendingUserInputAnswers={requests.activePendingUserInputAnswers}
          respondingUserInputId={requests.respondingUserInputId}
          connectionStateLabel={routeConnectionState}
          historyControls={historyControls}
          activeThreadBusy={composer.activeThreadBusy}
          canStopThread={awaitingBootstrapTurn || composer.interruptibleRunId !== null}
          queuedRunEdit={composer.queuedRunEdit}
          composerDraftKey={composer.composerDraftKey}
          followUpBehavior={composer.followUpBehavior}
          canSteerActiveTurn={composer.canSteerActiveTurn}
          isSavingQueuedEdit={composer.isSavingQueuedEdit}
          onCancelQueuedRunEdit={composer.cancelQueuedRunEdit}
          onRemoveQueuedEditAttachment={composer.onRemoveQueuedEditAttachment}
          environmentId={selectedThread.environmentId}
          projectWorkspaceRoot={selectedThreadProject?.workspaceRoot ?? null}
          threadCwd={selectedThreadCwd}
          selectedThreadQueueCount={composer.selectedThreadQueueCount}
          queuedMessages={
            selectedThreadCreation && selectedThreadCreation.outcome?.kind !== "delivered"
              ? [selectedThreadCreation.message, ...composer.selectedThreadQueuedMessages]
              : composer.selectedThreadQueuedMessages
          }
          dispatchingMessageId={composer.dispatchingQueuedMessageId}
          layoutVariant={layout.variant}
          usesAutomaticContentInsets={usesNativeHeaderGlass}
          onOpenConnectionEditor={handleOpenConnectionEditor}
          onChangeDraftMessage={composer.onChangeDraftMessage}
          onPickDraftMedia={composer.onPickDraftMedia}
          onPickDraftFiles={composer.onPickDraftFiles}
          onNativePasteImages={composer.onNativePasteImages}
          onNativePasteText={composer.onNativePasteText}
          onRemoveDraftImage={composer.onRemoveDraftImage}
          serverConfig={serverConfig}
          onStopThread={awaitingBootstrapTurn ? handleCancelWorktreeSetup : handleStopThread}
          onResumeQueue={composer.canResume ? handleResumeQueue : null}
          onSendMessage={composer.onSendMessage}
          offersSideChat={composer.sideChatUnavailableReason === null}
          botId={isBotThread ? (activeBot?.id ?? null) : null}
          botConversationId={botConversationId}
          botPreselectProjects={firstRouteParam(props.route.params?.preselectProjects) ?? undefined}
          botMentionPicker={firstRouteParam(props.route.params?.mentionPicker) ?? undefined}
          renderAssistantMessageFooter={
            hasInteractiveMessageCards ? renderAssistantMessageFooter : undefined
          }
          assistantMessageFooterVersion={assistantMessageFooterVersion}
          emptyPlaceholder={
            welcome && activeBot ? (
              <View className="w-full gap-2 px-3 py-4">
                <View className="flex-row items-center gap-2">
                  <StoreAppAvatar
                    key={activeBot.id}
                    name={activeBot.name}
                    environmentId={environmentId}
                    app={activeBot.storeApp}
                    botId={activeBot.id}
                    avatar={activeBot.avatar}
                    size={32}
                    state="idle"
                    active
                    storeApp={isStoreInstalledAiApp(activeBot)}
                  />
                  <Text
                    textRole="footnote"
                    className="shrink font-t3-bold text-foreground"
                    numberOfLines={1}
                  >
                    {activeBot.name}
                  </Text>
                  {isStoreInstalledAiApp(activeBot) ? <StoreSourceLabel /> : null}
                </View>
                {welcome.messages.map((message) => (
                  <Text
                    key={message}
                    textRole="footnote"
                    className="self-start rounded-xl bg-subtle px-3 py-2 text-foreground"
                  >
                    {message}
                  </Text>
                ))}
                <BotFormCardMobile
                  key={botConversationId}
                  card={welcome.card}
                  onSubmitChat={async (_, values) => {
                    if (!(await composer.onSendCommand(String(values.intent))))
                      throw new Error(tBotvis("Thread unavailable", "当前对话不可用"));
                  }}
                />
              </View>
            ) : isBotThread && activeBot ? (
              <View className="items-center px-3 py-4">
                <StoreAppAvatar
                  key={activeBot.id}
                  name={activeBot.name}
                  environmentId={environmentId}
                  app={activeBot.storeApp}
                  botId={activeBot.id}
                  avatar={activeBot.avatar}
                  size={68}
                  state="idle"
                  active
                  storeApp={isStoreInstalledAiApp(activeBot)}
                />
                <View className="mt-3 flex-row items-center gap-1">
                  <Text
                    textRole="title"
                    numberOfLines={1}
                    className="shrink text-center font-t3-bold text-foreground"
                  >
                    {activeBot.name}
                  </Text>
                  {isStoreInstalledAiApp(activeBot) ? <StoreSourceLabel /> : null}
                </View>
                {activeBot.customRoleLabel ? (
                  <View className="mt-1 rounded-full bg-subtle px-2.5 py-0.5">
                    <Text textRole="micro" className="font-t3-medium text-foreground-secondary">
                      {activeBot.customRoleLabel}
                    </Text>
                  </View>
                ) : null}
                {activeBot.chatIntro || activeBot.description ? (
                  <Text
                    textRole="footnote"
                    numberOfLines={3}
                    className="mt-2 max-w-[300px] text-center leading-relaxed text-foreground-muted"
                  >
                    {activeBot.chatIntro || activeBot.description}
                  </Text>
                ) : null}
                {activeBot.starterPrompts && activeBot.starterPrompts.length > 0 ? (
                  <View className="mt-4 w-full max-w-[360px] flex-row flex-wrap justify-center gap-2">
                    {activeBot.starterPrompts.slice(0, 4).map((starter) => (
                      <Pressable
                        key={`${starter.label}:${starter.prompt}`}
                        accessibilityRole="button"
                        onPress={() => {
                          void Haptics.selectionAsync();
                          composer.onChangeDraftMessage(starter.prompt);
                        }}
                        className="w-[48%] rounded-2xl border border-border-subtle bg-card px-3 py-2.5 active:bg-subtle"
                      >
                        <Text
                          textRole="caption"
                          numberOfLines={2}
                          className="font-t3-medium leading-snug text-foreground"
                        >
                          {starter.label}
                        </Text>
                      </Pressable>
                    ))}
                  </View>
                ) : null}
              </View>
            ) : undefined
          }
          botPendingActions={
            <BotThreadPendingBanner
              proactiveItems={
                isBotThread && activeBot && botvisThreadContext.context?.bot?.id === activeBot.id
                  ? botvisThreadContext.context.proactiveItems
                  : undefined
              }
              onNewChat={creatingNewBotConversation ? undefined : handleCreateNewBotConversation}
              pendingInboxCount={
                isBotThread && activeBot
                  ? Math.max(0, activeBot.needsAction) + Math.max(0, activeBot.approvals)
                  : 0
              }
              onOpenPendingInbox={
                isBotThread && activeBot ? () => setBotTriageVisible(true) : undefined
              }
              pendingProjectActions={threadPendingSummary.pendingProjectActions}
              pendingMemoryProposals={threadPendingSummary.pendingMemoryProposals}
              busyKey={threadContextBusyKey}
              canOperateThread={canOperateThread}
              onOpenProjectAction={(item: PendingThreadProjectAction) => {
                if (!activeThreadIdString) return;
                setActiveProjectActionSheet({
                  threadId: activeThreadIdString,
                  messageId: item.messageId,
                  proposal: item.proposal,
                });
              }}
              onCancelProjectAction={(item: PendingThreadProjectAction) => {
                void handleResolveProjectAction(item.messageId, "cancel");
              }}
              onResolveMemoryProposal={(proposal, decision) => {
                void handleResolveMemoryProposal(proposal, decision);
              }}
            />
          }
          onSendCommand={composer.onSendCommand}
          onReconnectEnvironment={handleReconnectEnvironment}
          canSwitchThreadProvider={composer.canSwitchThreadProvider}
          onRespondToApproval={requests.onRespondToApproval}
          onSelectUserInputOption={requests.onSelectUserInputOption}
          onChangeUserInputCustomAnswer={requests.onChangeUserInputCustomAnswer}
          onSubmitUserInput={requests.onSubmitUserInput}
          onDismissUserInput={requests.onDismissUserInput}
        />
      </>
    </>
  );

  return (
    <>
      {inspectorHeader}
      {!props.inspectorPresentation && inspectorContent ? (
        <Inspector
          // A route's own inspector (files) opens once per thread; going back keeps the user's choice.
          revealKey={
            props.renderInspector !== undefined && selectedThreadCwd !== null
              ? (routeThreadIdentity ?? undefined)
              : undefined
          }
          content={inspectorContent}
        />
      ) : null}

      {renderThreadRouteBody()}
      {isBotThread && selectedThread ? (
        <BotConversationsDrawer
          visible={botConversationsVisible}
          dismissImmediately={botConversationsFastClose}
          bot={activeBot}
          botId={activeBot?.id ?? null}
          botName={activeBot?.name ?? selectedThread.title}
          currentConversationId={botConversationId}
          currentThreadId={selectedThread.id}
          initialScope={botDrawerInitialScope}
          environmentId={selectedThread.environmentId}
          onClose={() => {
            setBotConversationsFastClose(false);
            setBotConversationsVisible(false);
          }}
          onDismiss={botDrawerDismiss.onDismiss}
          onSelectConversation={(conversation) => {
            cancelOpeningEnvironmentThread();
            return runBotConversationAction(
              () => openBotConversation.openExistingConversation(conversation),
              {
                canNavigate: () => navigation.isFocused(),
                onOpened: (opened) => handleOpenBotThreadById(opened.threadId),
                errorTitle: tBotvis("Could not open conversation", "无法打开对话"),
                fallbackError: tBotvis("Request failed", "请求失败"),
              },
            );
          }}
          onSelectGlobalSession={handleQuickSwitchToGlobalSession}
          onNewConversation={() => handleCreateNewBotConversation()}
        />
      ) : null}
      {!isBotThread && selectedThread && selectedThreadProject ? (
        <ProjectSessionsDrawerHost
          visible={projectSessionsVisible}
          dismissImmediately={projectSessionsFastClose}
          project={selectedThreadProject}
          currentThreadId={selectedThread.id}
          initialScope={projectDrawerInitialScope}
          onClose={() => {
            setProjectSessionsFastClose(false);
            setProjectSessionsVisible(false);
          }}
          onDismiss={projectDrawerDismiss.onDismiss}
          onSelectThread={handleSwitchProjectThread}
          onSelectGlobalSession={handleQuickSwitchToGlobalSession}
          onStartNewSession={handleStartNewProjectSession}
        />
      ) : null}
      {selectedThread ? (
        <>
          <BotProjectActionSheet
            visible={visibleProjectActionSheet !== null}
            actorName={projectActionActorName}
            proposal={visibleProjectActionSheet?.proposal ?? null}
            messageId={visibleProjectActionSheet?.messageId ?? null}
            projects={effectiveBotvisProjects}
            submitting={
              visibleProjectActionSheet !== null &&
              threadContextBusyKey === `project-action:${visibleProjectActionSheet.messageId}`
            }
            canOperateThread={canOperateThread}
            onClose={() => setActiveProjectActionSheet(null)}
            onConfirm={(projectIds, executionMode) => {
              if (!visibleProjectActionSheet) return;
              void handleResolveProjectAction(
                visibleProjectActionSheet.messageId,
                "confirm",
                projectIds,
                executionMode,
              );
            }}
            onCancelAction={() => {
              if (!visibleProjectActionSheet) return;
              void handleResolveProjectAction(visibleProjectActionSheet.messageId, "cancel");
            }}
          />
          {isBotThread && activeBot ? (
            <PendingInboxTriageSheet
              visible={botTriageVisible}
              environmentId={selectedThread.environmentId}
              botId={activeBot.id}
              currentConversationId={botConversationId}
              canOperate={canOperateThread}
              onClose={() => setBotTriageVisible(false)}
              onOpenSession={(target) => {
                setBotTriageVisible(false);
                void handleOpenPendingTaskSession(target);
              }}
              onMutated={() => {
                bumpBotvisMobileRefresh();
                void Promise.all([botvisThreadContext.refresh(), botWorkspace.silentRefresh()]);
              }}
            />
          ) : null}
          <BotPendingTaskDetailSheet
            visible={visibleInlineTaskDetailTarget !== null}
            environmentId={selectedThread.environmentId}
            currentConversationId={botConversationId}
            target={visibleInlineTaskDetailTarget}
            canOperateThread={canOperateThread}
            onClose={() => setInlineTaskDetailState(null)}
            onOpenSession={(target) => {
              setInlineTaskDetailState(null);
              void handleOpenPendingTaskSession(target);
            }}
            onMutated={() => {
              bumpBotvisMobileRefresh();
              void Promise.all([botvisThreadContext.refresh(), botWorkspace.silentRefresh()]);
            }}
          />
        </>
      ) : null}
    </>
  );
}

export function FullscreenThreadRouteScreen(
  props: StaticScreenProps<{
    readonly environmentId: string;
    readonly threadId: string;
  }>,
) {
  const navigation = useNavigation();
  return (
    <InspectorContentScope>
      <ThreadRouteScreen
        route={props.route}
        inspectorPresentation={{ onClose: () => navigation.goBack() }}
      />
    </InspectorContentScope>
  );
}

/** Reads the pane state itself, so a sidebar toggle doesn't re-render the whole thread screen. */
function ThreadInspectorPreviewWhileVisible(props: Parameters<typeof ThreadInspectorPreview>[0]) {
  const { panes } = useWorkspacePaneState();
  return panes.auxiliaryPaneVisible ? <ThreadInspectorPreview {...props} /> : null;
}

/** Isolates workspace-wide thread subscriptions so background unread changes only update the chat bottom dock and quick-switch sheet. */
function SessionChatBottomDockHost(props: {
  readonly environmentId: EnvironmentId;
  readonly currentThreadId: ThreadId;
  readonly title: string;
  readonly conversationId: string | null;
  readonly botId: string | null;
  readonly botName: string | null;
  readonly projectId: string | null;
  readonly projectName: string | null;
  readonly latestRunCompletedAt: string | null;
  readonly latestReply: ExtractedReplyInfo | null;
  readonly ready: boolean;
  readonly onSelectGlobalSession: (item: MobileQuickSwitchItem) => void;
  readonly onSelectSavedBookmark: (bookmark: SavedReplyBookmark) => void;
}) {
  const t = useBotvisMobileText();
  const targetKey = scopedThreadKey(props.environmentId, props.currentThreadId);
  const [activatedKey, setActivatedKey] = useState<string | null>(null);
  const [sheetVisible, setSheetVisible] = useState(false);
  const [sheetFastClose, setSheetFastClose] = useState(false);
  const [sheetCategory, setSheetCategory] = useState<QuickSwitchSheetCategory>("unread");
  const sheetDismiss = useAfterModalDismiss();

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- defers quick-switch queue calculation until after thread navigation transition settles
  useEffect(() => {
    if (!props.ready) return;
    const timer = setTimeout(() => {
      setActivatedKey(targetKey);
    }, 250);
    return () => clearTimeout(timer);
  }, [props.ready, targetKey]);

  // Read in-memory cached threads/bots immediately so the bottom-left dock never flashes 0
  // while connecting or offline; defer only the live scheduled-tasks RPC subscription until ready.
  const quickSwitch = useMobileSessionQuickSwitch({
    environmentId: props.environmentId,
    allEnvironments: true,
    currentThreadId: props.currentThreadId,
    enabled: true,
    subscribeLiveTasks: props.ready && activatedKey === targetKey,
  });

  const savedBookmark = useMobileSavedBookmark(targetKey);
  const anchoredView = useMobileAnchoredSavedView(targetKey);
  const hasOlderWithNewer = savedBookmark
    ? hasNewerReplyThanBookmark(savedBookmark, {
        messageId: props.latestReply?.messageId,
        replyAt: props.latestReply?.replyAt,
        lastCompletedAt: props.latestRunCompletedAt,
      })
    : false;

  const handleToggleSave = () => {
    if (savedBookmark) {
      const undo = mobileReadLaterStore.markDone(targetKey, { hasNewerReply: hasOlderWithNewer });
      if (undo) {
        showMobileActionToast({
          message: t("Removed from Read Later", "已移出「稍后看」"),
          tone: "success",
          actionLabel: t("Undo", "撤销"),
          onAction: () => {
            mobileReadLaterStore.restoreBookmark(undo);
          },
        });
      }
      return;
    }
    if (!props.latestReply) return;
    mobileReadLaterStore.saveForLater({
      threadKey: targetKey,
      environmentId: String(props.environmentId),
      threadId: String(props.currentThreadId),
      conversationId: props.conversationId,
      botId: props.botId,
      botName: props.botName,
      projectId: props.projectId,
      projectName: props.projectName,
      title: props.title,
      messageId: props.latestReply.messageId,
      turnId: props.latestReply.turnId,
      replyAt: props.latestReply.replyAt,
      promptText: props.latestReply.promptText,
      replyText: props.latestReply.replyText,
    });
    showMobileActionToast({
      message: t("Saved for later", "已加入「稍后看」"),
      tone: "success",
    });
  };

  return (
    <>
      <SessionChatBottomDock
        unreadCount={quickSwitch.unreadItems.length}
        runningCount={quickSwitch.runningItems.length}
        pendingApprovalCount={quickSwitch.pendingApprovalItems.length}
        isSaved={savedBookmark !== null}
        hasOlderBookmarkWithNewerReply={hasOlderWithNewer}
        isViewingOlderBookmark={anchoredView !== null}
        canSaveReply={props.latestReply !== null}
        onOpenSwitcher={(category) => {
          setSheetCategory(category);
          setSheetFastClose(false);
          setSheetVisible(true);
        }}
        onToggleSave={handleToggleSave}
        onJumpToBookmark={() => {
          if (savedBookmark && savedBookmark.messageId) {
            mobileReadLaterStore.enterAnchoredSavedView(savedBookmark, true);
            requestThreadMessageJump(targetKey, MessageId.make(savedBookmark.messageId));
          }
        }}
      />
      <SessionQuickSwitchSheet
        visible={sheetVisible}
        dismissImmediately={sheetFastClose}
        initialCategory={sheetCategory}
        quickSwitch={quickSwitch}
        onClose={() => {
          setSheetFastClose(false);
          setSheetVisible(false);
        }}
        onDismiss={sheetDismiss.onDismiss}
        onSelectSession={(item) => {
          setSheetFastClose(true);
          setSheetVisible(false);
          sheetDismiss.schedule(() => {
            props.onSelectGlobalSession(item);
          });
        }}
        onSelectSavedBookmark={(bookmark) => {
          setSheetFastClose(true);
          setSheetVisible(false);
          sheetDismiss.schedule(() => {
            props.onSelectSavedBookmark(bookmark);
          });
        }}
      />
    </>
  );
}

/** Isolates the workspace-wide thread shell subscription so Bot and idle Project threads don't re-render on unrelated thread updates or while the drawer is closed. */
function ProjectSessionsDrawerHost(props: {
  readonly visible: boolean;
  readonly dismissImmediately: boolean;
  readonly project: EnvironmentProject;
  readonly currentThreadId: ThreadId;
  readonly initialScope?: "global" | "current" | undefined;
  readonly onClose: () => void;
  readonly onDismiss?: (() => void) | undefined;
  readonly onSelectThread: (thread: EnvironmentThreadShell) => void;
  readonly onSelectGlobalSession?: ((item: MobileQuickSwitchItem) => void) | undefined;
  readonly onStartNewSession: (project: EnvironmentProject) => void;
}) {
  const allThreadShells = useAtomValueWhileVisible(steadyNavigationThreadShellsAtom, props.visible);
  const projectThreads = useMemo(
    () =>
      props.visible
        ? allThreadShells.filter(
            (thread) =>
              thread.deletedAt === null &&
              thread.archivedAt === null &&
              !isBotConversationThread(thread) &&
              thread.environmentId === props.project.environmentId &&
              (thread.projectId === props.project.id ||
                (thread.linkedProjectIds?.includes(props.project.id) ?? false)),
          )
        : [],
    [allThreadShells, props.project.environmentId, props.project.id, props.visible],
  );
  return <ProjectSessionsDrawer {...props} threads={projectThreads} />;
}
