import { ChildThreadApprovals } from "./ChildThreadApprovals";
import { markMobileThreadVisited } from "../botvis/state";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import { useOpenThreadInspector } from "./thread-inspector-navigation";
import { useSidebarWorkspaceTabs } from "../layout/workspace/useSystemWorkspaceTabBar";
import { useWorkspaceTabs } from "../layout/workspace/WorkspaceTabsContext";
import {
  isAtomCommandInterrupted,
  settlePromise,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { AsyncResult, Atom } from "effect/reactivity";
import * as Dialog from "../../components/ui/Dialog";
import { useAtomMount, useAtomValue } from "@effect/atom-react";
import { mobilePreferencesAtom } from "../../state/preferences";
import { parseThreadKey, threadKey } from "@t3tools/client-runtime/state/entities";
import { createThreadVisitTracker } from "@t3tools/client-runtime/state/thread-visits";
import { useChildThreadInputs, useThreadReportedModelSelection } from "../../state/entities";
import { UsageLimitRecoveryCard } from "./UsageLimitRecoveryCard";
import type { ExistingThreadSettingsRouteParams } from "./ThreadSettingsSheet";
import { StackActions, useFocusEffect, useNavigation } from "@react-navigation/native";
import { updateComposerDraftSettings } from "../../state/use-composer-drafts";
import {
  effectiveSnoozed,
  threadWokeAt,
  isThreadWokeUnseen,
  snoozeWakeLabel,
} from "@t3tools/client-runtime/state/thread-settled";
import type { WorktreeSetupCardProps } from "./worktree-setup-card";
import type { ComposerTextPaste } from "../../native/T3ComposerEditor.types";
import { type EnvironmentConnectionPhase } from "@t3tools/client-runtime/connection";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import type { HandoffEndpoints } from "@t3tools/client-runtime/handoff";
import { queuedRunEditBlockedReason } from "@t3tools/client-runtime/queued-run-edit";
import {
  childThreadInputsTitle,
  type CodexFeedbackSubmission,
} from "@t3tools/client-runtime/state/threads";
import { useKeyboardScrollToEnd } from "@legendapp/list/keyboard";
import { resolveProviderSkillsForCwd } from "@t3tools/client-runtime/providerSkills";
import type { LegendListRef } from "@legendapp/list/react-native";
import { NativeLayoutObserver } from "../../native/NativeLayoutObserver";
import {
  deriveBottomControlInsets,
  deriveContentSideInsets,
  type NativeLayoutMetrics,
} from "../../lib/reserved-regions";
import type {
  EnvironmentId,
  OrchestrationV2PendingBackgroundTask,
  RuntimeRequestId,
  ScopedThreadRef,
  ServerConfig as T3ServerConfig,
  UsageLimitsReport,
  RunId,
} from "@t3tools/contracts";
import {
  appendCodexArtifactTemplateUsePrompt,
  type CodexArtifactTemplate,
} from "@t3tools/shared/codexArtifactTemplates";
import {
  declinePendingApprovals,
  sendApprovalFeedback,
  type ApprovalResponder,
  type ThreadUserInputQuestion,
} from "@t3tools/client-runtime/state/thread-requests";
import { useDeadlinePassed } from "../../lib/clock";
import {
  BACKGROUND_WORK_STOP_RETRY_AFTER_MS,
  type BackgroundWorkStopRequest,
  isBackgroundWorkStopPending,
  limitRecoveryOwnsSnooze,
  presentPendingBackgroundWork,
  presentProviderGoal,
} from "@t3tools/client-runtime/state/thread-execution";
import { resolveSubagentPillSegment } from "@t3tools/client-runtime/state/thread-subagents";
import {
  formatModelSelectionEffort,
  type ProviderSubagentStatus,
} from "@t3tools/client-runtime/state/thread-execution";
import { formatModelSlugName, resolveSelectableModel } from "@t3tools/shared/model";
import { isProviderNativeSubagentThread, MessageId } from "@t3tools/contracts";
import type { QueuedRunEdit } from "../../state/queued-run-edit";
import type { FollowUpBehavior } from "../../lib/followUpBehavior";
import type { ActiveTurnComposerAction } from "@t3tools/client-runtime/state/composer-dispatch";
import * as Haptics from "expo-haptics";
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { useGT, useMessages } from "gt-react-native";
import { m } from "../../i18n/messages";
import {
  AppState,
  Keyboard,
  Platform,
  Pressable,
  useWindowDimensions,
  View,
  type GestureResponderEvent,
  type LayoutChangeEvent,
} from "react-native";
import { AppText } from "../../components/ui/AppText";
import {
  KeyboardController,
  KeyboardStickyView,
  useKeyboardState,
  useReanimatedKeyboardAnimation,
} from "react-native-keyboard-controller";
import Animated, {
  Easing,
  FadeInDown,
  FadeOut,
  ReduceMotion,
  useAnimatedReaction,
  useAnimatedStyle,
  useDerivedValue,
  useReducedMotion,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";
import { useBarOverlap } from "../../components/ui/useBarInset";
import {
  useWorkspaceContentWidth,
  WorkspaceSettledContentWidthContext,
  useWorkspaceSettledContentWidth,
} from "../layout/workspace-content-width";
import { useNativeWorkspaceColumnsSupported } from "../../native/NativeWorkspaceColumns";
import { useDeviceType, useNativeColumnLayoutMetrics } from "../../native/native-layout-metrics";
import { useAppearancePreferences } from "../settings/appearance/AppearancePreferencesProvider";
import { collectProviderUsageLimits } from "@t3tools/shared/usageLimits";
import type { ComposerEditorHandle } from "../../components/ComposerEditor";
import type { StatusTone } from "../../components/StatusPill";
import {
  captureComposerDraftInsertion,
  getComposerDraftSnapshot,
  setFreshSessionPending,
  insertComposerDraftText,
} from "../../state/use-composer-drafts";
import { assistantCitationDraftWithinLimit } from "../../lib/composerContext";
import { serializeAssistantCitation } from "@t3tools/shared/assistantCitations";
import type { AssistantCitation } from "@t3tools/contracts";
import { RenderErrorBoundary, RenderFailureView } from "../../components/RenderErrorBoundary";
import {
  ANDROID_READING_MAX_WIDTH,
  CHAT_CONTENT_MAX_WIDTH,
  type LayoutVariant,
} from "../../lib/layout";
import { editPendingThreadMessage } from "../../state/edit-pending-thread-message";
import { environmentCatalog } from "../../connection/catalog";
import { deviceEnvironment } from "../../state/device";
import { useEnvironmentQuery } from "../../state/query";
import { threadDevicePreviews } from "../devices/threadDevicePreviews";
import { ThreadBrowserFloat } from "../browser/ThreadBrowserFloat";
import { useThreadServerBrowserTabs } from "../../state/preview";
import type { QueuedThreadMessage } from "../../state/thread-outbox-model";
import { scopedThreadKey } from "../../lib/scopedEntities";
import {
  extractLatestReplyFromTurnItems,
  hasNewerReplyThanBookmark,
  type ExtractedReplyInfo,
} from "@t3tools/client-runtime/state/read-later";
import {
  finishThreadMessageJump,
  pendingThreadMessageJump,
  requestThreadMessageJump,
  subscribeThreadMessageJump,
} from "./threadMessageJump";
import {
  mobileReadLaterStore,
  useMobileAnchoredSavedView,
  useMobileIsVisitWatermarkSuppressed,
  useMobileSavedBookmark,
} from "../botvis/readLaterStore";
import {
  clearThreadComposerError,
  threadComposerErrorsAtom,
} from "../../state/thread-composer-error";
import {
  environmentThreadDetails,
  environmentThreadShells,
  threadEnvironment,
} from "../../state/threads";
import { appAtomRegistry } from "../../state/atom-registry";
import { threadStreamHaptics } from "./threadStreamHaptics";
import { useAtomCommand } from "../../state/use-atom-command";
import { orchestrationEnvironment } from "../../state/orchestration";
import type { PendingUserInputDraftAnswer } from "@t3tools/client-runtime/state/pending-user-input";
import type { RunStopPresentation } from "@t3tools/client-runtime/state/thread-execution";
import type {
  PendingApproval,
  PendingUserInput,
  ThreadFeedEntry,
  ThreadFeedLatestRun,
} from "../../lib/threadActivity";
import { PendingApprovalCard } from "./PendingApprovalCard";
import { ComposerErrorNotice } from "./ComposerErrorNotice";
import { botvisMobileApi } from "../botvis/api";
import { AppDiagnosticsSheet } from "../botvis/AppDiagnosticsSheet";
import { useBotvisMobileText } from "../botvis/i18n";
import { SymbolView } from "../../components/ui/AppSymbol";
import { ManagedRuntimeModeNotice } from "./ManagedRuntimeModeNotice";
import { FreshSessionNotice } from "./FreshSessionNotice";
import { ComposerFeedback } from "./ComposerFeedback";
import { ComposerUsageLimits } from "./ComposerUsageLimits";
import { PendingUserInputCard } from "./PendingUserInputCard";
import { ProviderSubagentBar } from "./ProviderSubagentBar";
import { ThreadCreationFailedCard } from "./ThreadCreationFailedCard";
import {
  FLOATING_WORKING_CONTROL_COVERAGE,
  FloatingWorkingControl,
} from "./floating-working-control";
import {
  connectionFloatingStatus,
  type FloatingStatusAction,
  type FloatingWorkingStatus,
} from "./floating-working-status";
import type { ThreadStatusLineModel } from "./thread-context-divider";
import {
  derivePendingUserInputMaxHeight,
  ESTIMATED_KEYBOARD_HEIGHT,
  USER_INPUT_TOGGLE_DURATION_MS,
} from "./pendingUserInputLayout";
import { useComposerBottomInset } from "../../components/ComposerSurface";
import {
  COMPOSER_COLLAPSED_CHROME,
  ThreadComposer,
  type ThreadComposerProps,
} from "./ThreadComposer";
import { ThreadFeed, type ThreadFeedHistoryControls, type ThreadFeedProps } from "./ThreadFeed";
import {
  resolveComposerOverlayInsetHeight,
  shouldQuarantineAndroidResumeKeyboard,
} from "./threadFeedHydration.logic";
import { WorkspaceMutationIdProvider } from "./WorkspaceMutationIdProvider";
import { useThreadTurnSubagents } from "./ThreadAgentsSheet";
import { ComposerQueuedEditBanner } from "./ComposerQueuedEdit";
import { useThreadQueuedCount } from "./ThreadQueueControl";
import { ThreadGuestShareBar } from "./ThreadGuestShareBar";
import { ThreadSideChatsRow } from "./ThreadSideChatsRow";
import type {
  ThreadContentPresentation,
  ThreadLoadingDiagnosticDisplay,
} from "./threadContentPresentation";
import { resolveThreadFeedSubmissionAnchor } from "./thread-feed-scroll-position";
import { useOpenLinkedThread } from "./useOpenLinkedThread";
import { MultiProjectComposerBar } from "../botvis/MultiProjectComposerBar";
import { useGlobalVoiceInput } from "../voice-input/VoiceInputProvider";
import type { OrchestrationV2ProviderSession } from "@t3tools/contracts";
import { voiceInputBlocksSubmission } from "@t3tools/client-runtime/voice-input";

export interface ThreadDetailScreenProps {
  readonly header?: React.ReactNode;
  /** Optional compact banner pinned directly below the navigation header, above the conversation feed. */
  readonly topBanner?: React.ReactNode;
  /** Optional floating control rendered directly above `FloatingWorkingControl` in the thumb zone when idle. */
  readonly floatingTopAccessory?: React.ReactNode;
  /** Optional compact one-hand dock rendered below the composer when keyboard is hidden. */
  readonly bottomQuickDock?: React.ReactNode;
  readonly onLatestReplyChange?: (reply: ExtractedReplyInfo | null) => void;
  readonly draftMode?: {
    /** viewportHeight excludes the composer so draft chrome can resize it without feedback. */
    readonly content: (
      headerInset: number,
      bottomInset: number,
      viewportHeight: number,
    ) => React.ReactNode;
    readonly controls: (viewportHeight: number) => React.ReactNode;
    readonly editorRef: React.RefObject<ComposerEditorHandle | null>;
    readonly sendBlockedReason: string | null;
    readonly interactionLocked: boolean;
  };
  readonly worktreeSetup?: WorktreeSetupCardProps | null;
  readonly canOperateThread: boolean;
  readonly selectedThread: EnvironmentThreadShell;
  /** Server thread model selection before local draft overrides (for usage-limit recovery). */
  readonly serverModelSelection?: EnvironmentThreadShell["modelSelection"] | null;
  /** Use this for detail reads; it stays null until queued creation reaches the server. */
  readonly selectedThreadDetailRef: ScopedThreadRef | null;
  readonly contentPresentation: ThreadContentPresentation;
  readonly loadingDiagnostic?: ThreadLoadingDiagnosticDisplay | null | undefined;
  readonly screenTone: StatusTone;
  readonly connectionError: string | null;
  readonly environmentLabel: string | null;
  readonly feedbackSubmissions: ReadonlyArray<CodexFeedbackSubmission>;
  readonly onDismissFeedback: (id: MessageId) => void;
  readonly selectedThreadFeed: ReadonlyArray<ThreadFeedEntry>;
  readonly pendingHandoff?: HandoffEndpoints | null;
  readonly activityRun: ThreadFeedLatestRun | null;
  readonly activeWorkStartedAt: string | null;
  readonly runlessWorkActive?: boolean;
  readonly providerSubagentStatus?: ProviderSubagentStatus | null;
  readonly extensionStatuses?: NonNullable<OrchestrationV2ProviderSession["extensionStatuses"]>;
  readonly isCompacting: boolean;
  /** Set while the next send compacts the thread first. */
  readonly compactBeforeSend?: ThreadComposerProps["compactBeforeSend"];
  readonly creationState:
    | {
        readonly kind: "preparing";
        readonly preparingWorktree: boolean;
        readonly serverOwned: boolean;
      }
    | { readonly kind: "failed"; readonly reason: string; readonly onEditTask: () => void }
    | null;
  readonly activePendingApproval: PendingApproval | null;
  readonly activePendingApprovals: ReadonlyArray<PendingApproval>;
  readonly respondingApprovalId: RuntimeRequestId | null;
  readonly activePendingUserInput: PendingUserInput | null;
  readonly activePendingUserInputDrafts: Record<string, PendingUserInputDraftAnswer>;
  readonly activePendingUserInputAnswers: Record<string, string | ReadonlyArray<string>> | null;
  readonly respondingUserInputId: RuntimeRequestId | null;
  readonly connectionStateLabel: EnvironmentConnectionPhase;
  readonly historyControls?: ThreadFeedHistoryControls;
  readonly activeThreadBusy: boolean;
  readonly canStopThread: boolean;
  readonly queuedRunEdit: QueuedRunEdit | null;
  readonly composerDraftKey: string | null;
  readonly followUpBehavior: FollowUpBehavior;
  readonly canSteerActiveTurn: boolean;
  readonly isSavingQueuedEdit: boolean;
  readonly onCancelQueuedRunEdit: () => void;
  readonly onRemoveQueuedEditAttachment: (attachmentId: string) => void;
  readonly environmentId: EnvironmentId;
  readonly projectWorkspaceRoot: string | null;
  readonly threadCwd: string | null;
  readonly selectedThreadQueueCount: number;
  readonly queuedMessages: ReadonlyArray<QueuedThreadMessage>;
  readonly dispatchingMessageId: MessageId | null;
  readonly serverConfig: T3ServerConfig | null;
  readonly layoutVariant?: LayoutVariant;
  readonly usesAutomaticContentInsets?: boolean;
  readonly onHeaderMaterialVisibilityChange?: (visible: boolean) => void;
  readonly onOpenConnectionEditor: () => void;
  readonly onChangeDraftMessage: (value: string) => void;
  readonly onPickDraftMedia: () => Promise<void>;
  readonly onPickDraftFiles: () => Promise<void>;
  readonly onNativePasteImages: (uris: ReadonlyArray<string>) => Promise<boolean>;
  readonly onNativePasteText: (paste: ComposerTextPaste) => Promise<void>;
  readonly onRemoveDraftImage: (imageId: string) => void;
  readonly onStopThread: () => void;
  /** Present while the thread's queue is held. */
  readonly onResumeQueue: (() => Promise<void>) | null;
  readonly offersSideChat: boolean;
  readonly botId?: string | null | undefined;
  readonly botConversationId?: string | null | undefined;
  readonly botPreselectProjects?: string | undefined;
  readonly botMentionPicker?: string | undefined;
  readonly botPendingActions?: React.ReactNode;
  readonly renderAssistantMessageFooter?: ThreadFeedProps["renderAssistantMessageFooter"];
  readonly assistantMessageFooterVersion?: ThreadFeedProps["assistantMessageFooterVersion"];
  readonly onSendMessage: (
    followUp?: ActiveTurnComposerAction,
    beforeDispatch?: (
      text: string,
      hasAttachmentsOrContext: boolean,
    ) => Promise<boolean | "responded">,
    onWillEnqueue?: (messageId: MessageId) => void,
  ) => Promise<MessageId | null>;
  /** Queues a standalone text command, such as `/goal clear`, without touching the draft. */
  readonly onSendCommand: (text: string) => Promise<MessageId | null>;
  readonly onReconnectEnvironment: () => void;
  readonly canSwitchThreadProvider: boolean;
  readonly onRespondToApproval: ApprovalResponder;
  readonly onSelectUserInputOption: (
    requestId: RuntimeRequestId,
    question: ThreadUserInputQuestion,
    value: string,
  ) => void;
  readonly onChangeUserInputCustomAnswer: (
    requestId: RuntimeRequestId,
    questionId: string,
    customAnswer: string,
  ) => void;
  readonly onSubmitUserInput: () => Promise<unknown>;
  readonly onDismissUserInput: () => Promise<unknown>;
  readonly showContent?: boolean;
  readonly emptyPlaceholder?: React.ReactNode;
}

// iOS questions overlay the controls; Android questions stack with child approvals.
const ComposerPanels = Platform.OS === "android" ? Animated.ScrollView : Animated.View;

/**
 * Hands the feed the screen width measured for a native column; elsewhere keeps the inherited one.
 * Always the same element, so the feed below is not remounted when the width arrives.
 */
function ColumnWidth(props: { readonly width: number | null; readonly children: React.ReactNode }) {
  const inherited = useWorkspaceSettledContentWidth();
  return (
    <WorkspaceSettledContentWidthContext value={props.width ?? inherited}>
      {props.children}
    </WorkspaceSettledContentWidthContext>
  );
}
const USAGE_LIMITS_PANEL_GAP = 12;
const FEED_END_GAP = 12;
const USAGE_LIMITS_PANEL_MIN_HEIGHT = 44;

const USER_INPUT_TOGGLE_TIMING = {
  duration: USER_INPUT_TOGGLE_DURATION_MS,
  easing: Easing.out(Easing.cubic),
};

// A scheduled wake can happen without a newer server update, so the tracker
// is told when one takes effect. The shell's updatedAt ticks while a run
// streams; the tracker follows it outside React.
const wakeAwareVisitShell = Atom.family((key: string) => {
  const ref = parseThreadKey(key);
  return Atom.make((get) => {
    const shell = get(environmentThreadShells.threadShellAtom(ref));
    if (shell === null) return null;
    const nowMs = Date.now();
    const wokeAt = threadWokeAt(shell, { now: new Date(nowMs).toISOString() });
    const wakeAtMs = shell.snoozedUntil == null ? NaN : Date.parse(shell.snoozedUntil);
    if (wokeAt === null && wakeAtMs > nowMs) {
      const timer = setTimeout(
        () => get.refreshSelf(),
        Math.min(wakeAtMs - nowMs + 50, 2_147_483_647),
      );
      get.addFinalizer(() => clearTimeout(timer));
    }
    return { ...shell, wokeAt };
  }).pipe(Atom.withLabel(`mobile-thread-visit-shell:${key}`));
});

const optimisticVisit: typeof threadEnvironment.visit = {
  label: threadEnvironment.visit.label,
  run: (registry, target) => {
    markMobileThreadVisited(
      target.environmentId,
      String(target.input.threadId),
      target.input.visitedAt,
    );
    return threadEnvironment.visit.run(registry, target);
  },
};

const threadVisitTracker = createThreadVisitTracker({
  threadShellAtom: (ref) => wakeAwareVisitShell(threadKey(ref)),
  sessionGenerationAtom: environmentCatalog.sessionGenerationAtom,
  visit: optimisticVisit,
  markLocalVisit: (ref, visitedAt) => {
    markMobileThreadVisited(ref.environmentId, String(ref.threadId), visitedAt);
  },
});

// Past the composer's 180 ms height animation.
const COMPOSER_HEIGHT_SETTLE_MS = 220;
const NO_RUN_STOP_ATOM = Atom.make<RunStopPresentation | null>(null).pipe(
  Atom.withLabel("mobile-thread-run-stop:empty"),
);
const NO_PENDING_BACKGROUND_TASKS_ATOM =
  Atom.make<ReadonlyArray<OrchestrationV2PendingBackgroundTask> | null>(null).pipe(
    Atom.withLabel("mobile-thread-pending-background:empty"),
  );

// Anchors, the submitted message, follow state and pending scrolls belong to
// one thread, so the body remounts when the thread changes.
export function ThreadDetailScreen(props: ThreadDetailScreenProps) {
  const [statusRequests, setStatusRequests] = useState<
    Record<string, BackgroundWorkStopRequest | undefined>
  >({});
  return (
    <ThreadDetailBody
      key={scopedThreadKey(props.environmentId, props.selectedThread.id)}
      {...props}
      statusRequests={statusRequests}
      setStatusRequests={setStatusRequests}
    />
  );
}

function ThreadDetailBody(
  props: ThreadDetailScreenProps & {
    statusRequests: Record<string, BackgroundWorkStopRequest | undefined>;
    setStatusRequests: React.Dispatch<
      React.SetStateAction<Record<string, BackgroundWorkStopRequest | undefined>>
    >;
  },
) {
  const gt = useGT();
  const messages = useMessages();
  const usesNativeWorkspaceColumns = useNativeWorkspaceColumnsSupported();
  const deviceType = useDeviceType();
  const workspace = useWorkspaceTabs();
  const sidebarSearchActive =
    deviceType === "duo-unfolded" &&
    workspace?.state.tabs[workspace.state.selectedTab].searchMode === "active";
  // Keep the last input owner through keyboard dismissal, so closing sidebar
  // search cannot briefly lift the composer into the keyboard's closing frame.
  const [composerOwnsKeyboard, setComposerOwnsKeyboard] = useState(false);
  const [mentionPickerSignal, setMentionPickerSignal] = useState(0);
  if (sidebarSearchActive && composerOwnsKeyboard) setComposerOwnsKeyboard(false);
  const navigation = useNavigation();
  const openLinkedThread = useOpenLinkedThread();
  const openInspector = useOpenThreadInspector();
  const { session: voiceInputSession } = useGlobalVoiceInput();
  const reportedModelSelection = useThreadReportedModelSelection(props.selectedThreadDetailRef);
  const deviceState = useEnvironmentQuery(
    deviceEnvironment.state({ environmentId: props.environmentId, input: {} }),
  );
  const devicePreviews = threadDevicePreviews(deviceState.data, props.selectedThread.id);
  const openDevicePreview = () => {
    Keyboard.dismiss();
    if (
      openInspector(
        { environmentId: props.environmentId, threadId: props.selectedThread.id },
        { type: "device", environmentId: props.environmentId, threadId: props.selectedThread.id },
      )
    )
      return;
    navigation.navigate("ThreadDevicePreview", {
      environmentId: props.environmentId,
      threadId: props.selectedThread.id,
    });
  };
  const browserTabs = useThreadServerBrowserTabs({
    environmentId: props.environmentId,
    threadId: props.selectedThread.id,
    enabled:
      !props.draftMode &&
      props.contentPresentation.kind === "ready" &&
      props.serverConfig?.environment.capabilities.serverBrowser === true,
  });
  const openBrowserPreview = (tabId?: string) => {
    Keyboard.dismiss();
    navigation.navigate("ThreadBrowserPreview", {
      environmentId: props.environmentId,
      threadId: props.selectedThread.id,
      ...(tabId === undefined ? {} : { tabId }),
    });
  };
  const isKeyboardVisible = useKeyboardState((state) => state.isVisible);
  const liveKeyboardHeight = useKeyboardState((state) => state.height);
  const [ownedInputFocused, setOwnedInputFocused] = useState(false);
  const isKeyboardVisibleRef = useRef(isKeyboardVisible);
  const liveKeyboardHeightRef = useRef(liveKeyboardHeight);
  // Android can lose IME hide callbacks on backgrounding. Quarantine translation on resume only
  // when a keyboard is still reported open without an owned focused input.
  const [keyboardStateSuspect, setKeyboardStateSuspect] = useState(false);
  const ownedInputFocusedRef = useRef(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to AppState on Android to mark keyboard state suspect when the app resumes with a stale keyboard
  useEffect(() => {
    if (Platform.OS !== "android") {
      return;
    }
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") {
        setKeyboardStateSuspect(
          shouldQuarantineAndroidResumeKeyboard({
            ownedInputFocused: ownedInputFocusedRef.current,
            keyboardVisible: isKeyboardVisibleRef.current || KeyboardController.isVisible(),
            liveKeyboardHeight: Math.max(
              liveKeyboardHeightRef.current,
              KeyboardController.state().height,
            ),
          }),
        );
      }
    });
    return () => {
      subscription.remove();
    };
  }, []);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- clears the suspect flag and mirrors latest keyboard state refs whenever native keyboard reports change
  useEffect(() => {
    isKeyboardVisibleRef.current = isKeyboardVisible;
    liveKeyboardHeightRef.current = liveKeyboardHeight;
    // oxlint-disable-next-line react/set-state-in-effect -- Any native keyboard report clears the suspect flag set when the app resumed.
    setKeyboardStateSuspect(false);
  }, [isKeyboardVisible, liveKeyboardHeight]);
  const handleOwnedInputFocusChange = (focused: boolean) => {
    ownedInputFocusedRef.current = focused;
    setOwnedInputFocused(focused);
    if (focused) {
      if (deviceType === "duo-folded" || deviceType === "duo-unfolded")
        setComposerOwnsKeyboard(true);
      setKeyboardStateSuspect(false);
    }
  };
  const windowHeight = useWindowDimensions().height;
  const navigationHeaderHeight = useBarOverlap();
  const [screenMetrics, setScreenMetrics] = useState<NativeLayoutMetrics | null>(null);
  const columnMetrics = useNativeColumnLayoutMetrics();
  const nativeMetrics = usesNativeWorkspaceColumns ? columnMetrics : screenMetrics;
  const controlInsets = deriveBottomControlInsets(nativeMetrics);
  const selectedThreadKey = scopedThreadKey(props.environmentId, props.selectedThread.id);
  const childThreadInputs = useChildThreadInputs({
    environmentId: props.environmentId,
    threadId: props.selectedThread.id,
  });
  const composerError = useAtomValue(threadComposerErrorsAtom)[selectedThreadKey]?.message ?? null;
  const preferences = useAtomValue(mobilePreferencesAtom);
  const toolCallVisibility = AsyncResult.isSuccess(preferences)
    ? (preferences.value.toolCallVisibility ?? "showAll")
    : "showAll";
  const queuedCount = useThreadQueuedCount(props.selectedThreadDetailRef);
  const turnSubagents = useThreadTurnSubagents(props.selectedThreadDetailRef);
  const agentsSegment = resolveSubagentPillSegment(turnSubagents, messages);
  const defaultComposerEditorRef = useRef<ComposerEditorHandle>(null);
  const composerEditorRef = props.draftMode?.editorRef ?? defaultComposerEditorRef;
  const isProviderSubagent = isProviderNativeSubagentThread(props.selectedThread.source);
  const editingRunId = props.queuedRunEdit?.runId ?? null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- focuses the composer editor on the next animation frame when a queued run edit starts
  useEffect(() => {
    if (editingRunId === null) return;
    const frame = requestAnimationFrame(() => composerEditorRef.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [editingRunId, composerEditorRef]);
  const listRef = useRef<LegendListRef>(null);
  const feedTouchStartRef = useRef<{ pageX: number; pageY: number } | null>(null);
  // Aborted when this thread's body unmounts, so async work started for it
  // stops touching a list or composer that now shows another thread.
  // Aborted when the screen hides or unmounts; a hidden Activity pane keeps its state but re-runs
  // effects when shown, so each show arms a fresh scope.
  const threadScope = useRef(new AbortController());
  const [composerHeight, setComposerHeight] = useState<number | null>(null);
  const [measuredOverlayHeight, setMeasuredOverlayHeight] = useState<number | null>(null);
  // The composer animates its height and reports a layout every frame. The feed follows those
  // frames on the UI thread through onComposerLayout; this is only an estimate, so committing
  // each frame would re-render the whole screen for the length of the animation.
  const composerHeightSettle = useRef<ReturnType<typeof setTimeout> | null>(null);
  const overlayHeightSettle = useRef<ReturnType<typeof setTimeout> | null>(null);
  const handleComposerHeightChange = (height: number) => {
    setComposerHeight((current) => current ?? height);
    if (composerHeightSettle.current !== null) clearTimeout(composerHeightSettle.current);
    composerHeightSettle.current = setTimeout(() => {
      composerHeightSettle.current = null;
      setComposerHeight(height);
    }, COMPOSER_HEIGHT_SETTLE_MS);
  };
  const [anchorMessageId, setAnchorMessageId] = useState<MessageId | null>(null);
  const [isAtEnd, setIsAtEnd] = useState(true);
  const [sendingWithKeyboard, setSendingWithKeyboard] = useState(false);
  if (sendingWithKeyboard && !isKeyboardVisible) setSendingWithKeyboard(false);
  const hasSidebarTabBar = useSidebarWorkspaceTabs() === "picker";
  const composerBottomInset = useComposerBottomInset();
  const composerKeyboardOffset = composerBottomInset;
  const contentPresentationKind = props.contentPresentation.kind;
  const interruptThreadTurn = useAtomCommand(threadEnvironment.interruptTurn, {
    reportFailure: false,
  });
  const unsnoozeThread = useAtomCommand(threadEnvironment.unsnooze, { reportFailure: false });
  const unsettleThread = useAtomCommand(threadEnvironment.unsettle, { reportFailure: false });
  const updateMetadata = useAtomCommand(threadEnvironment.updateMetadata, { reportFailure: false });
  const visitThread = useAtomCommand(threadEnvironment.visit, { reportFailure: false });
  const anyRunStop = useAtomValue(
    props.selectedThreadDetailRef === null
      ? NO_RUN_STOP_ATOM
      : environmentThreadDetails.runStopAtom(props.selectedThreadDetailRef),
  );
  const detailPendingBackgroundTasks = useAtomValue(
    props.selectedThreadDetailRef === null
      ? NO_PENDING_BACKGROUND_TASKS_ATOM
      : environmentThreadDetails.pendingBackgroundTasksAtom(props.selectedThreadDetailRef),
  );
  const effectivePendingBackgroundTasks =
    detailPendingBackgroundTasks ?? props.selectedThread.pendingBackgroundTasks;
  // A background Stop matters only while that work is still pending.
  const runStop =
    anyRunStop?.background && effectivePendingBackgroundTasks.length === 0 ? null : anyRunStop;
  const forceStopThread = useAtomCommand(orchestrationEnvironment.forceStopThread, {
    reportFailure: false,
  });
  const canForceStop =
    useAtomValue(orchestrationEnvironment.forceStopThread.permissionAtom(props.environmentId)) &&
    props.serverConfig?.environment.capabilities.threadForceStop === true;
  const [forceStoppingKey, setForceStoppingKey] = useState<string | null>(null);
  // The run that ignored Stop, so a confirmation left open cannot hit a newer run.
  const forceStop = async (runId: RunId | undefined) => {
    const threadKey = selectedThreadKey;
    setForceStoppingKey(threadKey);
    const result = await forceStopThread({
      environmentId: props.environmentId,
      input:
        runId === undefined
          ? { threadId: props.selectedThread.id }
          : { threadId: props.selectedThread.id, runId },
    });
    setForceStoppingKey((current) => (current === threadKey ? null : current));
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) Dialog.alert(gt("Could not force stop the agent"));
      return;
    }
    const others = result.value.sharedWithThreadIds.length;
    if (result.value.outcome === "releasing") {
      Dialog.alert(gt("Turn stopped; the agent is still shutting down"));
    }
    if (result.value.outcome === "shared") {
      Dialog.alert(
        gt("Turn stopped; the agent process kept running"),
        gt(
          "{count, plural, =0 {It is shared with other working threads. Stop those to free it.} one {It is shared with {count} working thread. Stop those to free it.} other {It is shared with {count} working threads. Stop those to free it.}}",
          { count: others },
        ),
      );
    }
  };
  const statusRequest = props.statusRequests[selectedThreadKey] ?? null;
  const statusPending = isBackgroundWorkStopPending(
    statusRequest,
    selectedThreadKey,
    effectivePendingBackgroundTasks,
    useDeadlinePassed(statusRequest?.retryAt ?? null),
  );
  const [lifecycleNow, setLifecycleNow] = useState(() => new Date().toISOString());
  const tBotvis = useBotvisMobileText();
  const [storeIncidentProbe, setStoreIncidentProbe] = useState<{
    readonly key: string;
    readonly canReport: boolean;
  } | null>(null);
  const [reportSheetOpen, setReportSheetOpen] = useState(false);
  const threadRuntimeFailed =
    props.selectedThread.runtime?.status === "failed" &&
    props.selectedThread.runtime.lastErrorClass !== "usage_limit";
  const incidentProbeKey = threadRuntimeFailed
    ? `${props.environmentId}\u0000${props.selectedThread.id}`
    : null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- probes store app incident eligibility for failed thread
  useEffect(() => {
    if (!incidentProbeKey) return;
    let cancelled = false;
    void botvisMobileApi
      .resolveBotStoreIncident(props.environmentId, { threadId: props.selectedThread.id })
      .then((incident) => {
        if (!cancelled) {
          setStoreIncidentProbe({
            key: incidentProbeKey,
            canReport: incident.canReportToDeveloper,
          });
        }
      })
      .catch(() => {
        if (!cancelled) {
          setStoreIncidentProbe({ key: incidentProbeKey, canReport: false });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [incidentProbeKey, props.environmentId, props.selectedThread.id]);
  const canReportStoreIncident =
    incidentProbeKey !== null &&
    storeIncidentProbe?.key === incidentProbeKey &&
    storeIncidentProbe.canReport;
  useFocusEffect(
    useCallback(() => {
      setLifecycleNow(new Date().toISOString());
      const timer = setInterval(() => setLifecycleNow(new Date().toISOString()), 60_000);
      return () => clearInterval(timer);
    }, []),
  );
  const configLoaded = props.serverConfig !== null;
  const snoozed = configLoaded && effectiveSnoozed(props.selectedThread, { now: lifecycleNow });
  const snoozedUntil = props.selectedThread.snoozedUntil;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- arms a timer that refreshes the lifecycle clock when the thread's snooze expires
  useEffect(() => {
    if (!snoozed || snoozedUntil === null) return;
    const timer = setTimeout(
      () => setLifecycleNow(new Date().toISOString()),
      Math.min(Math.max(0, Date.parse(snoozedUntil) - Date.now()) + 50, 2_147_483_647),
    );
    return () => clearTimeout(timer);
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- Re-arm if timer clamping fires before the wake time.
  }, [snoozed, snoozedUntil, lifecycleNow]);
  // The usage-limit recovery card shows this snooze and its Wake now.
  const lifecycleSnoozed =
    snoozed &&
    !limitRecoveryOwnsSnooze({
      runId:
        props.selectedThread.runtime?.status === "failed" &&
        props.selectedThread.runtime.lastErrorClass === "usage_limit"
          ? props.selectedThread.latestRun?.runId
          : null,
      resetAt: props.selectedThread.runtime?.usageLimitResetAt,
      recovery: props.selectedThread.limitRecovery,
      snoozedUntil,
    });
  const settled = configLoaded && props.selectedThread.settledOverride === "settled";
  const wokeAt = configLoaded ? threadWokeAt(props.selectedThread, { now: lifecycleNow }) : null;
  const woke = isThreadWokeUnseen({
    wokeAt,
    settled,
    lastVisitedAt: props.selectedThread.lastVisitedAt,
    latestRunCompletedAt: props.selectedThread.latestRun?.completedAt ?? null,
  });
  const runStatusAction = async (action: "stop" | "wake" | "unsettle" | "dismiss") => {
    if (statusPending || !props.canOperateThread) return;
    const request: BackgroundWorkStopRequest = {
      threadKey: selectedThreadKey,
      taskIds: action === "stop" ? effectivePendingBackgroundTasks.map((task) => task.taskId) : [],
      retryAt: null,
    };
    props.setStatusRequests((current) => ({ ...current, [request.threadKey]: request }));
    const target = {
      environmentId: props.environmentId,
      input: { threadId: props.selectedThread.id },
    };
    const recovery = props.selectedThread.limitRecovery;
    const recoveryOwnsSnooze =
      recovery?.snooze === true &&
      recovery.runId === props.selectedThread.latestRun?.runId &&
      snoozedUntil !== null &&
      Date.parse(snoozedUntil) === Date.parse(recovery.resetAt);
    const result =
      action === "stop"
        ? await interruptThreadTurn(target)
        : action === "wake"
          ? recoveryOwnsSnooze
            ? await updateMetadata({
                ...target,
                input: {
                  ...target.input,
                  limitRecovery: {
                    runId: recovery.runId,
                    resetAt: recovery.resetAt,
                    snooze: false,
                  },
                },
              })
            : await unsnoozeThread({ ...target, input: { ...target.input, reason: "user" } })
          : action === "unsettle"
            ? await unsettleThread({ ...target, input: { ...target.input, reason: "user" } })
            : await visitThread({
                ...target,
                input: { ...target.input, visitedAt: wokeAt ?? lifecycleNow },
              });
    props.setStatusRequests((current) =>
      current[request.threadKey] !== request
        ? current
        : {
            ...current,
            [request.threadKey]:
              action === "stop" && result._tag !== "Failure"
                ? { ...request, retryAt: Date.now() + BACKGROUND_WORK_STOP_RETRY_AFTER_MS }
                : undefined,
          },
    );
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      Dialog.alert(
        gt("Could not update thread"),
        errorDisplayMessage(error, m) ?? gt("Try again."),
      );
    }
  };
  const [goalCommandPending, setGoalCommandPending] = useState(false);
  const runGoalCommand = async (command: string) => {
    if (goalCommandPending || !props.canOperateThread) return;
    setGoalCommandPending(true);
    // No `finally`: React Compiler cannot lower it.
    try {
      await props.onSendCommand(command);
    } catch (error) {
      Dialog.alert(
        gt("Could not update goal"),
        error instanceof Error ? error.message : gt("Try again."),
      );
    }
    setGoalCommandPending(false);
  };
  const pendingBackgroundWork = presentPendingBackgroundWork(
    effectivePendingBackgroundTasks,
    messages,
  );
  const extensionStatus = props.extensionStatuses?.length
    ? {
        label: `Pi · ${props.extensionStatuses.map((status) => status.text).join(" · ")}`,
        onPress: () =>
          Dialog.alert("Pi", props.extensionStatuses?.map((status) => status.text).join("\n\n")),
      }
    : null;
  const backgroundLine = ((): ThreadStatusLineModel | null => {
    if (pendingBackgroundWork === null || contentPresentationKind !== "ready") return null;
    return {
      key: "background",
      icon: pendingBackgroundWork.items.every((item) => item.kind !== "subagent")
        ? "terminal"
        : "person.2",
      label: pendingBackgroundWork.title,
      accessibilityLabel: `${pendingBackgroundWork.title}: ${pendingBackgroundWork.items
        .map((item) => item.label)
        .join(", ")}`,
      onOpen: () => {
        Keyboard.dismiss();
        navigation.navigate("ThreadBackgroundWork", {
          environmentId: props.environmentId,
          threadId: props.selectedThread.id,
        });
      },
      action: {
        label: statusPending ? gt("Stopping...") : gt("Stop", { $context: "verb, button" }),
        accessibilityLabel: gt("Stop background work"),
        disabled: !props.canOperateThread || statusPending,
        onPress: () => void runStatusAction("stop"),
      },
    };
  })();
  const lifecycleLine = ((): ThreadStatusLineModel | null => {
    if (contentPresentationKind !== "ready" || !(lifecycleSnoozed || settled || woke)) return null;
    const actionLabel = lifecycleSnoozed
      ? gt("Wake now")
      : settled
        ? gt("Un-settle", { $context: "verb, thread action" })
        : gt("Dismiss");
    const wake =
      lifecycleSnoozed &&
      snoozedUntil !== null &&
      Date.parse(snoozedUntil) > Date.parse(lifecycleNow)
        ? snoozeWakeLabel(snoozedUntil, { now: lifecycleNow }, messages)
        : null;
    return {
      key: "lifecycle",
      icon: settled && !lifecycleSnoozed ? "checkmark.circle" : "alarm",
      label: lifecycleSnoozed
        ? wake === null
          ? gt("Snoozed", { $context: "thread state" })
          : gt("Snoozed, {time} left", { time: wake })
        : settled
          ? gt("Settled", { $context: "thread state" })
          : gt("Woke from snooze"),
      action: {
        label: statusPending
          ? lifecycleSnoozed
            ? gt("Waking...")
            : settled
              ? gt("Un-settling...")
              : gt("Dismissing...")
          : actionLabel,
        accessibilityLabel: actionLabel,
        disabled: !props.canOperateThread || statusPending,
        onPress: () =>
          void runStatusAction(lifecycleSnoozed ? "wake" : settled ? "unsettle" : "dismiss"),
      },
    };
  })();
  const statusLines = [backgroundLine, lifecycleLine].filter((line) => line !== null);
  const floatingStatus = ((): FloatingWorkingStatus | null => {
    const connectionStatus = connectionFloatingStatus(
      {
        connectionError: props.connectionError,
        connectionState: props.connectionStateLabel,
        environmentLabel: props.environmentLabel,
        onReconnect: props.onReconnectEnvironment,
      },
      messages,
    );
    if (connectionStatus !== null && !props.draftMode) {
      return connectionStatus;
    }
    // Before the request check: an agent stuck on an approval may also ignore Stop.
    if (runStop !== null && contentPresentationKind === "ready") {
      const unresponsive = runStop.state === "unresponsive";
      return {
        kind: "stop",
        unresponsive,
        label: unresponsive ? gt("Not responding to Stop") : gt("Stopping…"),
        action:
          unresponsive && canForceStop
            ? {
                label:
                  forceStoppingKey === selectedThreadKey
                    ? gt("Force stopping...")
                    : gt("Force stop"),
                accessibilityLabel: gt("Force stop the agent"),
                disabled: forceStoppingKey === selectedThreadKey,
                onPress: () =>
                  Dialog.confirm({
                    title: gt("Force stop the agent?"),
                    message: gt(
                      "It has not answered Stop. Force stop ends the turn and kills the agent's processes, unless other working threads share them.",
                    ),
                    confirmText: gt("Force stop"),
                    destructive: true,
                    onConfirm: () => void forceStop(runStop.runId),
                  }),
              }
            : null,
      };
    }
    if (props.activePendingApproval !== null || props.activePendingUserInput !== null) {
      return null;
    }
    if (props.creationState?.kind === "preparing") {
      // The feed shows worktree setup in place, so only a plain start needs the pill.
      if (props.worktreeSetup || props.creationState.preparingWorktree) return null;
      return { kind: "preparing", label: gt("Starting…") };
    }
    if (props.creationState?.kind === "failed") {
      return null;
    }
    const childInput = childThreadInputs[0];
    if (childInput && contentPresentationKind === "ready") {
      return {
        kind: "child-input",
        label: childThreadInputsTitle(childThreadInputs, messages),
        accessibilityLabel: childInput.hasPendingApprovals
          ? gt("Open approval from {title}", { title: childInput.title })
          : gt("Open question from {title}", { title: childInput.title }),
        onPress: () => {
          Keyboard.dismiss();
          openLinkedThread({ environmentId: childInput.environmentId, threadId: childInput.id });
        },
      };
    }
    if (props.selectedThread.goal !== null && contentPresentationKind === "ready") {
      const goal = presentProviderGoal(props.selectedThread.goal, false, messages);
      const goalDriver = props.serverConfig?.providers.find(
        (provider) => provider.instanceId === props.selectedThread.modelSelection.instanceId,
      )?.driver;
      const goalAction = (
        label: string,
        accessibilityLabel: string,
        command: string,
      ): FloatingStatusAction => ({
        label,
        accessibilityLabel,
        disabled: !props.canOperateThread || goalCommandPending,
        onPress: () => void runGoalCommand(command),
      });
      // The server rejects Antigravity goal controls and Claude resume. Resume would stop
      // unrelated work, so it waits for the thread to go idle.
      const goalActions =
        goalDriver === "antigravity"
          ? []
          : [
              ...(goal.canResume && goalDriver !== "claudeAgent" && !props.activeThreadBusy
                ? [goalAction(gt("Resume"), gt("Resume goal"), "/goal resume")]
                : []),
              goalAction(gt("Clear"), gt("Clear goal"), "/goal clear"),
            ];
      return {
        kind: "goal",
        label: goal.title,
        accessibilityLabel: `${goal.title}: ${goal.objective}`,
        actions: goalActions,
      };
    }
    if (extensionStatus !== null && contentPresentationKind === "ready") {
      return { kind: "extension", ...extensionStatus };
    }
    return null;
  })();
  const showWorkingControl = floatingStatus !== null;
  const showFloatingStatus =
    showWorkingControl ||
    queuedCount > 0 ||
    agentsSegment !== null ||
    devicePreviews.length > 0 ||
    browserTabs.tabs.length > 0;
  const selectedThreadFeed = props.selectedThreadFeed;
  // A palette message result opens the thread at that message: earlier
  // history loads until the message is in the feed, which then scrolls to it.
  const jumpMessageId = useSyncExternalStore(subscribeThreadMessageJump, () =>
    pendingThreadMessageJump(selectedThreadKey),
  );
  const jumpMessageLoaded =
    jumpMessageId !== null &&
    selectedThreadFeed.some((entry) => entry.type === "message" && entry.id === jumpMessageId);
  const historyForJump = props.historyControls;
  // History down to the message in one request; another page if it is not
  // there yet.
  const loadEarlierForJump = useEffectEvent(() => {
    if (jumpMessageId !== null) historyForJump?.onLoadThrough(jumpMessageId);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- requests earlier history from the server until the jump target message loads, or ends the jump
  useEffect(() => {
    if (jumpMessageId === null || jumpMessageLoaded || contentPresentationKind !== "ready") return;
    if (historyForJump?.loading) return;
    if (!historyForJump?.hasMoreHistory || historyForJump.error !== null) {
      finishThreadMessageJump(selectedThreadKey);
      return;
    }
    loadEarlierForJump();
  }, [
    contentPresentationKind,
    historyForJump?.error,
    historyForJump?.hasMoreHistory,
    historyForJump?.loading,
    jumpMessageId,
    jumpMessageLoaded,
    selectedThreadKey,
  ]);
  // A queued-run edit, question or approval owns the composer, and its send carries no fresh session.
  const freshSessionAvailable =
    !props.draftMode &&
    props.canOperateThread &&
    props.queuedRunEdit === null &&
    props.activePendingApproval === null &&
    props.activePendingUserInput === null &&
    props.selectedThread.latestRun != null &&
    props.serverConfig?.environment.capabilities.freshContext === true;
  const hasCompactableConversation =
    selectedThreadFeed.some(
      (entry) =>
        entry.type === "message" &&
        entry.message.role === "user" &&
        ((entry.message.attachments?.length ?? 0) > 0 ||
          entry.message.text.trim().toLowerCase() !== "/compact"),
    ) ||
    (props.historyControls?.hasMoreHistory === true &&
      props.selectedThread.latestUserMessageAt !== null);
  const showBottomQuickDock =
    Boolean(props.bottomQuickDock) &&
    !props.draftMode &&
    !isKeyboardVisible &&
    !ownedInputFocused &&
    !props.activePendingApproval &&
    !props.activePendingUserInput &&
    props.queuedRunEdit === null;
  const composerOverlapHeight =
    composerHeight ??
    COMPOSER_COLLAPSED_CHROME +
      (!isProviderSubagent && (deviceType === "pad" || hasSidebarTabBar) ? 14 : 0) +
      (showBottomQuickDock ? 48 : 0) +
      composerBottomInset;
  // The last collapse toggle; it only applies to the request it was made on.
  const [userInputToggle, setUserInputToggle] = useState<{
    readonly requestId: RuntimeRequestId;
    readonly collapsed: boolean;
  } | null>(null);
  const activeUserInputRequestId = props.activePendingUserInput?.requestId ?? null;
  const questionInFlow = Platform.OS === "android" && activeUserInputRequestId !== null;
  const composerSlotHidden =
    activeUserInputRequestId !== null || props.creationState?.kind === "failed";
  const pendingMessageEditBlocked =
    queuedRunEditBlockedReason(
      { openQuestionCount: activeUserInputRequestId === null ? 0 : 1 },
      messages,
    ) !== null;
  const [usageLimitsPanel, setUsageLimitsPanel] = useState<{
    readonly key: string;
    readonly threadKey: string;
    readonly now: number;
  } | null>(null);
  // Approval/question identity invalidates quota: answering on any client resumes spending.
  const usageLimitsKey = [
    selectedThreadKey,
    props.selectedThread.modelSelection.instanceId,
    props.selectedThread.latestRun?.runId ?? "",
    props.activePendingApproval?.requestId ?? props.activePendingUserInput?.requestId ?? "",
  ].join(":");
  if (usageLimitsPanel !== null && usageLimitsPanel.key !== usageLimitsKey) {
    setUsageLimitsPanel(null);
  }
  const usageLimitsReport =
    usageLimitsPanel !== null && usageLimitsPanel.key === usageLimitsKey
      ? collectProviderUsageLimits(
          props.selectedThread.modelSelection.instanceId,
          props.serverConfig?.providers ?? [],
          props.serverConfig?.usageLimitSources ?? [],
          usageLimitsPanel.now,
        )
      : null;
  const showUsageLimits = (report: UsageLimitsReport | null) =>
    setUsageLimitsPanel(
      report === null
        ? null
        : {
            key: usageLimitsKey,
            threadKey: selectedThreadKey,
            now: Date.parse(report.createdAt),
          },
    );
  const dismissUsageLimits = () => setUsageLimitsPanel(null);
  // Late sends clear only their originating thread's limits panel.
  const clearUsageLimitsFor = (threadKey: string) =>
    setUsageLimitsPanel((current) =>
      current !== null && current.threadKey === threadKey ? null : current,
    );
  const userInputToggled =
    userInputToggle !== null && userInputToggle.requestId === activeUserInputRequestId;
  const userInputCollapsed = userInputToggled && userInputToggle.collapsed;
  // A height React sets from keyboard state lags the sticky translation by a Yoga pass and
  // flashes over the nav header on the way up, so the usage panel reserves the keyboard instead.
  const [lastKnownKeyboardHeight, setLastKnownKeyboardHeight] = useState(0);
  if (liveKeyboardHeight > 0 && liveKeyboardHeight !== lastKnownKeyboardHeight) {
    setLastKnownKeyboardHeight(liveKeyboardHeight);
  }
  const reservedKeyboardHeight =
    lastKnownKeyboardHeight > 0 ? lastKnownKeyboardHeight : ESTIMATED_KEYBOARD_HEIGHT;
  // Waiting for a visibility render misses the first keyboard frames.
  const keyboardStickyEnabled =
    Platform.OS === "ios"
      ? deviceType !== "duo-unfolded" || (composerOwnsKeyboard && !sidebarSearchActive)
      : !keyboardStateSuspect;
  const estimatedOverlayHeight = composerOverlapHeight;
  const contentInsetEndAdjustment = useSharedValue(estimatedOverlayHeight);
  const onComposerLayout = useCallback(
    (event: LayoutChangeEvent) => {
      // Round and ignore sub-pixel Android layout jitter so extraContentPadding does not oscillate.
      const current = contentInsetEndAdjustment.get();
      const next = resolveComposerOverlayInsetHeight(current, event.nativeEvent.layout.height);
      if (next !== current) {
        contentInsetEndAdjustment.set(next);
      }
    },
    [contentInsetEndAdjustment],
  );
  // Android lays the screen out below its opaque header and reports a zero
  // header height, so the window height overstates the room by the header.
  const [screenHeight, setScreenHeight] = useState<number | null>(null);
  const [screenWidth, setScreenWidth] = useState<number | null>(null);
  const handleScreenLayout = (event: LayoutChangeEvent) => {
    setScreenHeight(event.nativeEvent.layout.height);
    const width = Math.round(event.nativeEvent.layout.width);
    setScreenWidth((current) =>
      current !== null && Math.abs(current - width) <= 1 ? current : width,
    );
  };
  const screenAreaHeight = screenHeight ?? windowHeight;
  const draftViewportHeight = screenAreaHeight - navigationHeaderHeight - liveKeyboardHeight;
  // The question card reads the keyboard frame on the UI thread, in the same frame the sticky
  // view translates, so it gets the full height while the keyboard is closed and never crosses
  // the header while the keyboard moves.
  const { height: keyboardTranslation } = useReanimatedKeyboardAnimation();
  const pendingUserInputMaxHeight = useDerivedValue(() =>
    derivePendingUserInputMaxHeight({
      windowHeight: screenAreaHeight,
      keyboardHeight: keyboardStickyEnabled ? -keyboardTranslation.value : 0,
      navigationHeaderHeight,
      // An in-flow question shares the room above it with the floating control.
      composerOverlapHeight:
        composerBottomInset +
        (questionInFlow && showFloatingStatus ? FLOATING_WORKING_CONTROL_COVERAGE : 0),
    }),
  );
  // A question pads itself clear of the bottom inset, below the card's own height limit.
  const questionBottomInset = activeUserInputRequestId !== null ? composerBottomInset : 0;
  const composerPanelsHeightStyle = useAnimatedStyle(() => ({
    maxHeight: pendingUserInputMaxHeight.value + questionBottomInset,
    flexGrow: 0,
  }));
  // Questions overlay the composer on iOS; an approval sits above it, so it gives up its height.
  const approvalHeightStyle = useAnimatedStyle(() => ({
    maxHeight: derivePendingUserInputMaxHeight({
      windowHeight: screenAreaHeight,
      keyboardHeight: keyboardStickyEnabled ? -keyboardTranslation.value : 0,
      navigationHeaderHeight,
      composerOverlapHeight,
    }),
    flexGrow: 0,
  }));
  // The usage panel stacks with the composer and any approval card, so it gets
  // whatever room they leave below the header. Measured only while it is open
  // so typing in the composer does not re-render the screen.
  const usageLimitsOpen = usageLimitsReport !== null && activeUserInputRequestId === null;
  const [usageLimitsLayout, setUsageLimitsLayout] = useState({ overlay: 0, panel: 0 });
  const handleComposerOverlayLayout = (event: LayoutChangeEvent) => {
    const overlay = event.nativeEvent.layout.height;
    if (!questionInFlow) {
      onComposerLayout(event);
      setMeasuredOverlayHeight((current) =>
        current === null || overlay > current + 1 ? overlay : current,
      );
      if (overlayHeightSettle.current !== null) clearTimeout(overlayHeightSettle.current);
      overlayHeightSettle.current = setTimeout(() => {
        overlayHeightSettle.current = null;
        setMeasuredOverlayHeight((current) =>
          current !== null && Math.abs(current - overlay) <= 1 ? current : overlay,
        );
      }, COMPOSER_HEIGHT_SETTLE_MS);
    }
    if (!usageLimitsOpen) return;
    setUsageLimitsLayout((current) =>
      current.overlay === overlay ? current : { ...current, overlay },
    );
  };
  const handleUsageLimitsLayout = (event: LayoutChangeEvent) => {
    const panel = event.nativeEvent.layout.height;
    setUsageLimitsLayout((current) => (current.panel === panel ? current : { ...current, panel }));
  };
  const overlayBesideUsageLimits =
    usageLimitsLayout.overlay > 0
      ? usageLimitsLayout.overlay - usageLimitsLayout.panel
      : composerOverlapHeight;
  // The floor keeps the close row on screen when the stack below leaves no room at all.
  const usageLimitsMaxHeight = Math.max(
    USAGE_LIMITS_PANEL_MIN_HEIGHT,
    Math.min(
      Math.round(screenAreaHeight * 0.4),
      screenAreaHeight -
        navigationHeaderHeight -
        reservedKeyboardHeight -
        overlayBesideUsageLimits -
        USAGE_LIMITS_PANEL_GAP * 2,
    ),
  );
  // A toggle animates the card; a new request starts expanded at once.
  const userInputMotion = !userInputToggled
    ? "fresh"
    : userInputCollapsed
      ? "collapsed"
      : "expanded";
  const userInputCardProgress = useDerivedValue<number>(
    () =>
      userInputMotion === "fresh"
        ? 1
        : withTiming(userInputMotion === "collapsed" ? 0 : 1, USER_INPUT_TOGGLE_TIMING),
    [userInputMotion],
  );
  // Collapsing the inset is instant: the sinking card still covers the strip
  // being revealed, and animating the inset downward drifted the short-content
  // end anchor.
  const userInputInsetProgress = useDerivedValue<number>(() => {
    if (userInputMotion === "collapsed") return 0;
    return userInputMotion === "fresh" ? 1 : withTiming(1, USER_INPUT_TOGGLE_TIMING);
  }, [userInputMotion]);
  const userInputCardCoverage = useSharedValue(0);
  const { freeze, scrollMessageToEnd } = useKeyboardScrollToEnd({ listRef });
  const reduceMotion = useReducedMotion();
  const floatingCoverageTarget = showFloatingStatus ? FLOATING_WORKING_CONTROL_COVERAGE : 0;
  const floatingControlCoverage = useDerivedValue(
    () => withTiming(floatingCoverageTarget, { duration: 180, reduceMotion: ReduceMotion.System }),
    [floatingCoverageTarget],
  );
  const userInputCoverageApplies = Platform.OS === "ios" && activeUserInputRequestId !== null;
  const questionStatusSpace = useAnimatedStyle(() => ({ height: floatingControlCoverage.value }));
  const combinedContentInsetEndAdjustment = useSharedValue(estimatedOverlayHeight);
  useAnimatedReaction(
    () =>
      questionInFlow
        ? 0
        : contentInsetEndAdjustment.value +
          // The feed's last row keeps a gap above the composer; the status row grows from it.
          Math.max(FEED_END_GAP, floatingControlCoverage.value) +
          (userInputCoverageApplies
            ? userInputInsetProgress.value * userInputCardCoverage.value
            : 0),
    (value) => {
      combinedContentInsetEndAdjustment.set(value);
    },
    [questionInFlow, userInputCoverageApplies],
  );
  const floatingControlLift = useDerivedValue(
    () =>
      userInputCoverageApplies ? userInputCardProgress.value * userInputCardCoverage.value : 0,
    [userInputCoverageApplies],
  );
  // A jump this thread never reached lets go when it closes.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- aborts the thread scope, clears its timers and ends a pending message jump when the thread changes
  useEffect(() => {
    if (threadScope.current.signal.aborted) threadScope.current = new AbortController();
    const scope = threadScope.current;
    return () => {
      scope.abort();
      if (composerHeightSettle.current !== null) clearTimeout(composerHeightSettle.current);
      if (overlayHeightSettle.current !== null) clearTimeout(overlayHeightSettle.current);
      finishThreadMessageJump(selectedThreadKey);
    };
  }, [selectedThreadKey]);
  const handleToggleUserInputCollapsed = () => {
    if (activeUserInputRequestId === null) {
      return;
    }
    if (userInputCollapsed) {
      setUserInputToggle({ requestId: activeUserInputRequestId, collapsed: false });
    } else {
      Keyboard.dismiss();
      setUserInputToggle({ requestId: activeUserInputRequestId, collapsed: true });
    }
  };
  const showContent = props.showContent ?? true;
  const suppressVisitForSavedReply = useMobileIsVisitWatermarkSuppressed(
    props.draftMode ? null : selectedThreadKey,
  );
  const savedBookmark = useMobileSavedBookmark(props.draftMode ? null : selectedThreadKey);
  const anchoredSavedView = useMobileAnchoredSavedView(props.draftMode ? null : selectedThreadKey);

  // Scan backwards for the latest settled assistant reply so streaming chunks at the tail
  // keep the exact same inputs and skip regex normalization + effect churn.
  let latestAssistantId: string | null = null;
  let latestAssistantRunId: string | null = null;
  let latestAssistantText = "";
  let latestAssistantCreatedAt: string | null = null;
  let precedingUserText: string | null = null;
  for (let i = props.selectedThreadFeed.length - 1; i >= 0; i -= 1) {
    const entry = props.selectedThreadFeed[i];
    if (
      !entry ||
      entry.type !== "message" ||
      entry.message.role !== "assistant" ||
      entry.message.streaming === true
    ) {
      continue;
    }
    if (entry.message.text.trim().length === 0) continue;
    latestAssistantId = String(entry.message.id);
    latestAssistantRunId = entry.message.runId;
    latestAssistantText = entry.message.text;
    latestAssistantCreatedAt = entry.message.createdAt;
    for (let j = i - 1; j >= 0; j -= 1) {
      const prev = props.selectedThreadFeed[j];
      if (!prev || prev.type !== "message" || prev.message.role !== "user") continue;
      if (prev.message.text.trim().length > 0) {
        precedingUserText = prev.message.text;
        break;
      }
    }
    break;
  }

  const latestReplyInfo = useMemo<ExtractedReplyInfo | null>(() => {
    if (!latestAssistantId) return null;
    const projected = [];
    if (precedingUserText !== null) {
      projected.push({
        item: {
          type: "user_message",
          text: precedingUserText,
        },
      });
    }
    projected.push({
      item: {
        type: "assistant_message",
        messageId: latestAssistantId,
        runId: latestAssistantRunId,
        text: latestAssistantText,
        streaming: false,
        updatedAt: latestAssistantCreatedAt,
        createdAt: latestAssistantCreatedAt,
      },
    });
    return extractLatestReplyFromTurnItems(projected);
  }, [
    latestAssistantCreatedAt,
    latestAssistantId,
    latestAssistantRunId,
    latestAssistantText,
    precedingUserText,
  ]);

  const reportLatestReplyChange = props.onLatestReplyChange;
  const lastReportedReplySigRef = useRef<string | null>(null);
  const lastRecordedViewRef = useRef<string | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reports settled latest reply identity to optional bottom quick dock and records Recently Viewed
  useEffect(() => {
    const reportSig = latestReplyInfo
      ? `${selectedThreadKey}:${latestReplyInfo.messageId}:${latestReplyInfo.replyAt ?? ""}:${latestReplyInfo.replyText.length > 0 ? 1 : 0}`
      : `${selectedThreadKey}:none`;
    if (lastReportedReplySigRef.current !== reportSig) {
      lastReportedReplySigRef.current = reportSig;
      reportLatestReplyChange?.(latestReplyInfo);
    }
    if (!showContent || props.draftMode || !latestReplyInfo) return;
    const signature = `${selectedThreadKey}:${latestReplyInfo.messageId}:${latestReplyInfo.replyText.length}`;
    if (lastRecordedViewRef.current === signature) return;
    lastRecordedViewRef.current = signature;
    mobileReadLaterStore.recordRecentlyViewed({
      threadKey: selectedThreadKey,
      environmentId: String(props.environmentId),
      threadId: String(props.selectedThread.id),
      conversationId: props.botConversationId ?? null,
      botId: props.botId ?? null,
      botName: null,
      projectId: String(props.selectedThread.projectId),
      projectName: null,
      title: props.selectedThread.title,
      messageId: latestReplyInfo.messageId,
      promptText: latestReplyInfo.promptText,
      replyText: latestReplyInfo.replyText,
      replyAt: latestReplyInfo.replyAt,
    });
  }, [
    latestReplyInfo,
    props.botConversationId,
    props.botId,
    props.draftMode,
    props.environmentId,
    reportLatestReplyChange,
    props.selectedThread.id,
    props.selectedThread.projectId,
    props.selectedThread.title,
    selectedThreadKey,
    showContent,
  ]);

  // Showing the thread counts as viewing it, before its live shell arrives too —
  // unless anchored on an older saved reply while a newer reply exists.
  useAtomMount(
    threadVisitTracker(
      showContent && !props.draftMode && !suppressVisitForSavedReply
        ? { environmentId: props.environmentId, threadId: props.selectedThread.id }
        : null,
    ),
  );
  const layoutVariant = props.layoutVariant ?? "compact";
  const isSplitLayout = layoutVariant !== "compact";
  const contentMaxWidth =
    Platform.OS === "android"
      ? ANDROID_READING_MAX_WIDTH
      : isSplitLayout
        ? CHAT_CONTENT_MAX_WIDTH
        : undefined;
  const providerSubagentProvider = props.serverConfig?.providers.find(
    (provider) => provider.instanceId === props.selectedThread.modelSelection.instanceId,
  );
  const providerSubagentModelSlug = providerSubagentProvider
    ? resolveSelectableModel(
        providerSubagentProvider.driver,
        props.selectedThread.modelSelection.model,
        providerSubagentProvider.models,
      )
    : null;
  const providerSubagentCatalogModel = providerSubagentProvider?.models.find(
    (model) => model.slug === providerSubagentModelSlug,
  );
  const workspaceContentWidth = useWorkspaceContentWidth();
  // Clearing animated width can retain the unfolded width after Android resumes folded.
  const composerWidthStyle = useAnimatedStyle(() =>
    isSplitLayout && workspaceContentWidth !== null
      ? {
          width: Math.max(
            0,
            workspaceContentWidth.value - controlInsets.left - controlInsets.right,
          ),
          right: undefined,
        }
      : { width: "auto", right: controlInsets.right },
  );
  // A native column resizes the screen before JS hears of it. The feed and the composer take the
  // measured width in one render, so they change size together rather than the composer first.
  const columnWidth = usesNativeWorkspaceColumns && isSplitLayout ? screenWidth : null;
  const columnComposerWidthStyle =
    columnWidth === null
      ? null
      : { width: Math.max(0, columnWidth - controlInsets.left - controlInsets.right) };
  const selectedInstanceId = props.selectedThread.modelSelection.instanceId;
  useAtomMount(threadStreamHaptics(props.selectedThreadDetailRef));
  const selectedProviderSkills = (() => {
    const provider = props.serverConfig?.providers.find(
      (candidate) => candidate.instanceId === selectedInstanceId,
    );
    return provider
      ? resolveProviderSkillsForCwd(provider, props.threadCwd ?? props.projectWorkspaceRoot)
      : [];
  })();

  const currentPendingApprovals = () =>
    props.selectedThreadDetailRef === null
      ? []
      : (appAtomRegistry.get(
          environmentThreadDetails.pendingRequestsAtom(props.selectedThreadDetailRef),
        )?.approvals ?? []);
  const handleSendMessage = async (
    followUp?: ActiveTurnComposerAction,
    stillSendable?: () => boolean,
  ) => {
    mobileReadLaterStore.exitAnchoredSavedView(selectedThreadKey);
    const scope = threadScope.current.signal;
    const targetThreadKey = selectedThreadKey;
    const hasUserMessage = selectedThreadFeed.some(
      (entry) => entry.type === "message" && entry.message.role === "user",
    );
    // Runs only once the send path has validated the draft and is about to deliver it, so an
    // empty submit, a queued-message edit, or `/feedback` leaves approvals alone.
    const approvalsToDecline = props.activePendingApprovals;
    const declineBeforeDispatch =
      approvalsToDecline.length > 0 && props.activePendingUserInput === null
        ? async (text: string, hasAttachmentsOrContext: boolean) => {
            if (scope.aborted || stillSendable?.() === false || props.respondingApprovalId !== null)
              return false;
            const feedbackTarget = approvalsToDecline[0];
            if (feedbackTarget?.supportsFeedback) {
              if (hasAttachmentsOrContext) {
                Dialog.alert(
                  gt("Approval feedback"),
                  gt("Send approval feedback without attachments or added context."),
                );
                return false;
              }
              return (await sendApprovalFeedback(feedbackTarget, text, props.onRespondToApproval))
                ? ("responded" as const)
                : false;
            }
            return (
              props.respondingApprovalId === null &&
              (await declinePendingApprovals(approvalsToDecline, props.onRespondToApproval)) &&
              !scope.aborted &&
              // A draft edited or pasted into during the decline isn't what the user sent.
              stillSendable?.() !== false &&
              // An approval that arrived during the decline would block the redirect; the draft
              // stays so the next send declines it too.
              !currentPendingApprovals().some(
                (approval) =>
                  !approvalsToDecline.some((declined) => declined.requestId === approval.requestId),
              )
            );
          }
        : undefined;
    let dismissingKeyboard = false;
    let appliedAnchorMessageId: MessageId | null | undefined;
    const applySubmissionAnchor = (submittedMessageId: MessageId) => {
      clearUsageLimitsFor(targetThreadKey);
      const nextAnchorMessageId = resolveThreadFeedSubmissionAnchor({
        currentAnchorMessageId: anchorMessageId,
        submittedMessageId,
        hasStartedTurn: props.selectedThread.latestRun !== null,
        hasUserMessage,
        queuedMessageCount: props.selectedThreadQueueCount,
        deliveryDeferred: props.connectionStateLabel !== "connected",
      });
      appliedAnchorMessageId = nextAnchorMessageId;
      setAnchorMessageId(nextAnchorMessageId);
      return nextAnchorMessageId;
    };
    const messageId = await props.onSendMessage(
      followUp,
      declineBeforeDispatch,
      (submittedMessageId) => {
        if (scope.aborted) return;
        // Anchor in the same React batch as enqueue so LegendList lays out once with anchoredEndSpace.
        applySubmissionAnchor(submittedMessageId);
        if (Platform.OS !== "ios" || !hasUserMessage || !KeyboardController.isVisible()) return;
        setSendingWithKeyboard(true);
        dismissingKeyboard = true;
      },
    );
    if (messageId === null || scope.aborted) {
      return messageId;
    }

    const nextAnchorMessageId =
      appliedAnchorMessageId !== undefined
        ? appliedAnchorMessageId
        : applySubmissionAnchor(messageId);
    if (!dismissingKeyboard) composerEditorRef.current?.blur();
    const followSubmission =
      contentPresentationKind === "ready" &&
      (dismissingKeyboard || nextAnchorMessageId === messageId);
    if (dismissingKeyboard || followSubmission) {
      // Commit the optimistic row before UIKit chooses the closing scroll offset.
      requestAnimationFrame(() => {
        if (scope.aborted) return;
        // Scrolling freezes the keyboard inset, so wait until dismissal has removed it.
        void KeyboardController.dismiss()
          .then(() => {
            if (!followSubmission || scope.aborted) return;
            return scrollMessageToEnd({ animated: !reduceMotion, closeKeyboard: false });
          })
          .catch(() => {
            if (!scope.aborted) freeze.set(false);
          });
      });
    }
    return messageId;
  };

  const handleEditPendingMessage = async (message: QueuedThreadMessage) => {
    if (pendingMessageEditBlocked) return;
    const scope = threadScope.current.signal;
    const edited = await settlePromise(() => editPendingThreadMessage(message));
    if (AsyncResult.isFailure(edited)) {
      const error = squashAtomCommandFailure(edited);
      Dialog.alert(
        gt("Could not edit message"),
        errorDisplayMessage(error, m) ?? gt("Please try again."),
      );
      return;
    }
    if (
      edited.value &&
      !scope.aborted &&
      selectedThreadKey === scopedThreadKey(message.environmentId, message.threadId)
    ) {
      composerEditorRef.current?.focus();
    }
  };

  const collapseComposer = () => {
    composerEditorRef.current?.blur();
  };

  const canCiteAssistantText =
    props.composerDraftKey !== null &&
    !isProviderSubagent &&
    !composerSlotHidden &&
    !props.isSavingQueuedEdit &&
    !props.draftMode?.interactionLocked &&
    !(
      voiceInputSession.ownerKey === props.composerDraftKey &&
      voiceInputBlocksSubmission(voiceInputSession.controller.currentState)
    );
  const handleCiteAssistantText = (citation: AssistantCitation) => {
    if (!canCiteAssistantText || props.composerDraftKey === null) return;
    const target = captureComposerDraftInsertion(props.composerDraftKey);
    const prefix = target.start > 0 && !/\s/.test(target.text[target.start - 1]!) ? " " : "";
    const value = `${prefix}${serializeAssistantCitation(citation)} `;
    const text = target.text.slice(0, target.start) + value + target.text.slice(target.end);
    if (!assistantCitationDraftWithinLimit(text)) {
      Dialog.alert(
        gt("Could not add quote"),
        gt(
          "This quote would make the message too long to send. Shorten the draft or select less text.",
        ),
      );
      return;
    }
    insertComposerDraftText(props.composerDraftKey, value, target);
    composerEditorRef.current?.focus();
  };

  const handleUseArtifactTemplate = (template: CodexArtifactTemplate) => {
    const draftMessage =
      props.composerDraftKey === null ? "" : getComposerDraftSnapshot(props.composerDraftKey).text;
    const nextDraft = appendCodexArtifactTemplateUsePrompt(draftMessage, template);
    if (nextDraft !== draftMessage) props.onChangeDraftMessage(nextDraft);
    requestAnimationFrame(() => {
      composerEditorRef.current?.focus();
      composerEditorRef.current?.setSelection({ start: nextDraft.length, end: nextDraft.length });
    });
  };

  const handleScrollToEnd = () => {
    void Haptics.selectionAsync();
    void scrollMessageToEnd({ animated: !reduceMotion, closeKeyboard: false }).catch(() => {
      freeze.set(false);
    });
  };

  const showScrollToEndButton = !props.draftMode && contentPresentationKind === "ready" && !isAtEnd;
  const { themeAppearance } = useAppearancePreferences();
  const isDarkMode = themeAppearance === "dark";

  const handleFeedTouchStart = (event: GestureResponderEvent) => {
    feedTouchStartRef.current = {
      pageX: event.nativeEvent.pageX,
      pageY: event.nativeEvent.pageY,
    };
  };

  const handleFeedTouchMove = (event: GestureResponderEvent) => {
    const start = feedTouchStartRef.current;
    if (!start) {
      return;
    }
    const deltaX = event.nativeEvent.pageX - start.pageX;
    const deltaY = event.nativeEvent.pageY - start.pageY;
    if (Math.hypot(deltaX, deltaY) > 8) {
      feedTouchStartRef.current = null;
    }
  };

  const handleFeedTouchEnd = () => {
    if (feedTouchStartRef.current) {
      collapseComposer();
    }
    feedTouchStartRef.current = null;
  };

  const handleFeedTouchCancel = () => {
    feedTouchStartRef.current = null;
  };

  return (
    <View className="flex-1" onLayout={handleScreenLayout}>
      {!usesNativeWorkspaceColumns ? <NativeLayoutObserver onChange={setScreenMetrics} /> : null}
      {props.draftMode ? (
        props.draftMode.content(
          navigationHeaderHeight,
          liveKeyboardHeight + estimatedOverlayHeight + 24,
          draftViewportHeight,
        )
      ) : showContent ? (
        <View
          style={{ flex: 1 }}
          onTouchStart={handleFeedTouchStart}
          onTouchMove={handleFeedTouchMove}
          onTouchEnd={handleFeedTouchEnd}
          onTouchCancel={handleFeedTouchCancel}
        >
          <View
            pointerEvents="none"
            className={
              Platform.OS === "android"
                ? "absolute inset-0 bg-thread-canvas"
                : "absolute inset-0 bg-screen"
            }
          />
          {props.topBanner ? (
            <View
              style={
                navigationHeaderHeight > 0 ? { paddingTop: navigationHeaderHeight } : undefined
              }
            >
              {props.topBanner}
            </View>
          ) : null}
          <View className="min-h-0 flex-1">
            <RenderErrorBoundary
              key={selectedThreadKey}
              resetKeys={[props.threadCwd]}
              renderFallback={(fallback) => (
                <RenderFailureView
                  {...fallback}
                  title={gt("The conversation couldn't be displayed")}
                  bottomInset={estimatedOverlayHeight}
                />
              )}
            >
              <WorkspaceMutationIdProvider threadRef={props.selectedThreadDetailRef}>
                <ColumnWidth width={columnWidth}>
                  <ThreadFeed
                    toolCallVisibility={toolCallVisibility}
                    environmentId={props.environmentId}
                    threadId={props.selectedThread.id}
                    detailRef={props.selectedThreadDetailRef}
                    workspaceRoot={props.threadCwd}
                    feed={props.selectedThreadFeed}
                    pendingHandoff={props.pendingHandoff}
                    statusLines={statusLines}
                    worktreeSetup={props.worktreeSetup}
                    preparingWorktree={
                      props.creationState?.kind === "preparing" &&
                      props.creationState.preparingWorktree &&
                      !props.worktreeSetup
                    }
                    queuedMessages={props.queuedMessages}
                    dispatchingMessageId={props.dispatchingMessageId}
                    // A native subagent has no composer to edit a pending message in;
                    // Cancel on the edit banner would discard it.
                    onEditPendingMessage={
                      isProviderSubagent || pendingMessageEditBlocked
                        ? null
                        : handleEditPendingMessage
                    }
                    contentPresentation={props.contentPresentation}
                    loadingDiagnostic={props.loadingDiagnostic}
                    threadTitle={props.selectedThread.title}
                    latestRun={props.activityRun}
                    activeWorkStartedAt={props.activeWorkStartedAt}
                    runlessWorkActive={props.runlessWorkActive ?? false}
                    listRef={listRef}
                    freeze={freeze}
                    anchorMessageId={anchorMessageId}
                    jumpToMessageId={jumpMessageLoaded ? jumpMessageId : null}
                    onJumpedToMessage={() => finishThreadMessageJump(selectedThreadKey)}
                    contentInsetEndAdjustment={combinedContentInsetEndAdjustment}
                    keyboardOffset={composerKeyboardOffset}
                    sendingWithKeyboard={sendingWithKeyboard}
                    fitShortFeedToViewport={questionInFlow && !isKeyboardVisible}
                    contentBottomInset={
                      questionInFlow
                        ? 0
                        : Math.max(estimatedOverlayHeight, measuredOverlayHeight ?? 0) +
                          (showFloatingStatus ? FLOATING_WORKING_CONTROL_COVERAGE : FEED_END_GAP)
                    }
                    contentMaxWidth={contentMaxWidth}
                    historyControls={props.historyControls}
                    contentSideInsets={deriveContentSideInsets(nativeMetrics)}
                    layoutVariant={layoutVariant}
                    usesAutomaticContentInsets={props.usesAutomaticContentInsets}
                    suppressTopContentInset={Boolean(props.topBanner)}
                    onHeaderMaterialVisibilityChange={props.onHeaderMaterialVisibilityChange}
                    onIsAtEndChange={setIsAtEnd}
                    skills={selectedProviderSkills}
                    onCiteAssistantText={canCiteAssistantText ? handleCiteAssistantText : undefined}
                    onUseArtifactTemplate={handleUseArtifactTemplate}
                    isBotMode={Boolean(props.botConversationId)}
                    renderAssistantMessageFooter={props.renderAssistantMessageFooter}
                    assistantMessageFooterVersion={props.assistantMessageFooterVersion}
                    emptyPlaceholder={props.emptyPlaceholder}
                  />
                </ColumnWidth>
              </WorkspaceMutationIdProvider>
            </RenderErrorBoundary>
          </View>
        </View>
      ) : (
        <View className="flex-1" />
      )}

      {showContent ? (
        <ThreadBrowserFloat
          key={selectedThreadKey}
          environmentId={props.environmentId}
          threadId={props.selectedThread.id}
          tabs={browserTabs.tabs}
          loaded={browserTabs.loaded}
          top={navigationHeaderHeight + 8}
          onOpen={openBrowserPreview}
        />
      ) : null}

      {showContent ? (
        <KeyboardStickyView
          enabled={keyboardStickyEnabled}
          pointerEvents="box-none"
          style={
            questionInFlow
              ? {
                  marginLeft: controlInsets.left,
                  marginRight: controlInsets.right,
                  marginBottom: controlInsets.bottom,
                }
              : { position: "absolute", bottom: 0, left: 0, right: 0, top: 0 }
          }
          offset={{ closed: 0, opened: composerKeyboardOffset }}
        >
          {questionInFlow ? (
            <Animated.View pointerEvents="none" style={questionStatusSpace} />
          ) : null}
          {/* The fixed sticky host gives this bottom-anchored child a stable
            coordinate space. Its top and height can then animate together
            instead of the auto-sized host jumping to Yoga's destination. */}
          <Animated.View
            pointerEvents="box-none"
            style={
              questionInFlow
                ? (columnComposerWidthStyle ?? (isSplitLayout ? composerWidthStyle : undefined))
                : columnComposerWidthStyle
                  ? [
                      {
                        position: "absolute",
                        bottom: controlInsets.bottom,
                        left: controlInsets.left,
                      },
                      columnComposerWidthStyle,
                    ]
                  : [
                      {
                        position: "absolute",
                        bottom: controlInsets.bottom,
                        left: controlInsets.left,
                        right: controlInsets.right,
                      },
                      composerWidthStyle,
                    ]
            }
          >
            {/* Keep transient floating accessories outside the measured composer overlay
                so their delayed mount or keyboard show/hide toggle does not mutate the
                list's bottom inset mid-keyboard-transition. */}
            {props.floatingTopAccessory &&
            !props.draftMode &&
            !isKeyboardVisible &&
            !props.activePendingApproval &&
            !props.activePendingUserInput &&
            props.queuedRunEdit === null ? (
              <View
                pointerEvents="box-none"
                className="w-full self-center"
                style={{
                  maxWidth: contentMaxWidth,
                  marginBottom: showFloatingStatus ? FLOATING_WORKING_CONTROL_COVERAGE : 0,
                }}
              >
                {props.floatingTopAccessory}
              </View>
            ) : null}
            {/* No paddingTop here: the overlay's measured height becomes the
                list's bottom inset, so any padding above the pill/composer
                pushes the resting content floor up by the same amount. */}
            <View onLayout={handleComposerOverlayLayout} className="w-full">
              <View className="w-full self-center" style={{ maxWidth: contentMaxWidth }}>
                <FloatingWorkingControl
                  colorScheme={isDarkMode ? "dark" : "light"}
                  status={floatingStatus}
                  extensionStatus={
                    floatingStatus !== null && floatingStatus.kind === "goal"
                      ? extensionStatus
                      : null
                  }
                  lift={floatingControlLift}
                  devicePreview={
                    devicePreviews.length > 0
                      ? { count: devicePreviews.length, onPress: openDevicePreview }
                      : null
                  }
                  browserPreview={
                    browserTabs.tabs.length > 0
                      ? { count: browserTabs.tabs.length, onPress: () => openBrowserPreview() }
                      : null
                  }
                  showScrollToEnd={showScrollToEndButton}
                  onScrollToEnd={handleScrollToEnd}
                  agents={agentsSegment}
                  onOpenAgents={() => {
                    Keyboard.dismiss();
                    navigation.navigate("ThreadAgents", {
                      environmentId: props.environmentId,
                      threadId: props.selectedThread.id,
                    });
                  }}
                  queuedCount={queuedCount}
                  onOpenQueue={() => {
                    Keyboard.dismiss();
                    navigation.navigate("ThreadQueue", {
                      environmentId: props.environmentId,
                      threadId: props.selectedThread.id,
                    });
                  }}
                />
                <ComposerPanels
                  className="w-full"
                  style={Platform.OS === "android" ? composerPanelsHeightStyle : undefined}
                  keyboardShouldPersistTaps="handled"
                  nestedScrollEnabled
                >
                  {props.queuedRunEdit !== null ? (
                    <Animated.View
                      className="shrink-0"
                      entering={FadeInDown.duration(180)}
                      exiting={FadeOut.duration(120)}
                    >
                      <ComposerQueuedEditBanner
                        saving={props.isSavingQueuedEdit}
                        onCancel={() => {
                          voiceInputSession.cancel(props.composerDraftKey);
                          props.onCancelQueuedRunEdit();
                        }}
                      />
                    </Animated.View>
                  ) : null}
                  <UsageLimitRecoveryCard
                    key={props.selectedThread.latestRun?.runId}
                    thread={props.selectedThread}
                    environmentId={props.environmentId}
                    serverConfig={props.serverConfig}
                    rateLimitedModelSelection={
                      props.serverModelSelection ?? props.selectedThread.modelSelection
                    }
                    draftModelSelection={props.selectedThread.modelSelection}
                    canSwitchAccount={
                      props.canOperateThread &&
                      props.canSwitchThreadProvider &&
                      !props.activePendingApproval &&
                      !props.activePendingUserInput
                    }
                    onChooseAccount={() => {
                      const rateLimitedSelection =
                        props.serverModelSelection ?? props.selectedThread.modelSelection;
                      Keyboard.dismiss();
                      navigation.dispatch(
                        StackActions.push("ThreadSettingsSheet", {
                          environmentId: props.environmentId,
                          threadId: props.selectedThread.id,
                          draftKey: props.composerDraftKey ?? selectedThreadKey,
                          initialOpenAccountSwitcher: true,
                          initialAgentInstanceId: rateLimitedSelection.instanceId,
                          initialPreferredModel: rateLimitedSelection.model,
                        } satisfies ExistingThreadSettingsRouteParams),
                      );
                    }}
                    onAccountSwitched={(modelSelection) =>
                      updateComposerDraftSettings(selectedThreadKey, { modelSelection })
                    }
                  />
                  <ChildThreadApprovals
                    threadRef={props.selectedThreadDetailRef}
                    maxHeight={pendingUserInputMaxHeight}
                  />
                  <ThreadGuestShareBar
                    threadRef={props.selectedThreadDetailRef}
                    canOperateThread={props.canOperateThread}
                  />
                  {props.draftMode ? null : (
                    <ThreadSideChatsRow
                      environmentId={props.environmentId}
                      threadId={props.selectedThread.id}
                    />
                  )}
                  {props.feedbackSubmissions.map((submission) => (
                    <ComposerFeedback
                      key={submission.id}
                      submission={submission}
                      onDismiss={() => props.onDismissFeedback(submission.id)}
                    />
                  ))}
                  {freshSessionAvailable ? (
                    <FreshSessionNotice threadKey={selectedThreadKey} />
                  ) : null}
                  {props.canOperateThread ? (
                    <ManagedRuntimeModeNotice
                      threadKey={selectedThreadKey}
                      threadRuntimeMode={props.selectedThread.runtimeMode}
                      supportedRuntimeModes={
                        props.serverConfig?.providers.find(
                          (provider) =>
                            provider.instanceId === props.selectedThread.modelSelection.instanceId,
                        )?.supportedRuntimeModes
                      }
                      policy={props.serverConfig?.managedPolicy}
                    />
                  ) : null}
                  {composerError !== null ? (
                    <Animated.View
                      className="shrink-0"
                      entering={FadeInDown.duration(180)}
                      exiting={FadeOut.duration(120)}
                    >
                      <ComposerErrorNotice
                        message={composerError}
                        onDismiss={() => clearThreadComposerError(selectedThreadKey)}
                      />
                    </Animated.View>
                  ) : null}
                  {threadRuntimeFailed && canReportStoreIncident ? (
                    <View className="shrink-0 flex-row justify-end px-4 pb-2">
                      <Pressable
                        testID="mobile-thread-report-developer"
                        accessibilityRole="button"
                        onPress={() => setReportSheetOpen(true)}
                        className="rounded-full border border-border-subtle bg-card px-3 py-1.5 active:opacity-75"
                      >
                        <AppText textRole="caption" className="font-t3-medium text-foreground">
                          {tBotvis("Report to Developer", "上报给开发者")}
                        </AppText>
                      </Pressable>
                    </View>
                  ) : null}
                  <AppDiagnosticsSheet
                    visible={reportSheetOpen}
                    mode="report"
                    environmentId={props.environmentId}
                    threadId={props.selectedThread.id}
                    onClose={() => setReportSheetOpen(false)}
                  />
                  {usageLimitsReport && activeUserInputRequestId === null ? (
                    <Animated.View
                      className="shrink-0 px-4"
                      style={{ paddingBottom: USAGE_LIMITS_PANEL_GAP }}
                      onLayout={handleUsageLimitsLayout}
                      entering={FadeInDown.duration(220)}
                      exiting={FadeOut.duration(140)}
                    >
                      <ComposerUsageLimits
                        report={usageLimitsReport}
                        environmentId={props.environmentId}
                        selectedInstanceId={props.selectedThread.modelSelection.instanceId}
                        maxHeight={usageLimitsMaxHeight}
                        onClose={dismissUsageLimits}
                      />
                    </Animated.View>
                  ) : null}
                  {props.creationState?.kind === "failed" ? (
                    <Animated.View
                      className="shrink-0 px-4"
                      style={{ paddingBottom: composerBottomInset }}
                      entering={FadeInDown.duration(220)}
                      exiting={FadeOut.duration(140)}
                    >
                      <ThreadCreationFailedCard
                        reason={props.creationState.reason}
                        onEditTask={props.creationState.onEditTask}
                      />
                    </Animated.View>
                  ) : null}
                  {props.botPendingActions}
                  {props.activePendingApproval || props.activePendingUserInput ? (
                    <Animated.View
                      className="shrink-0 gap-3 px-4 pb-3"
                      style={
                        activeUserInputRequestId !== null
                          ? { paddingBottom: composerBottomInset }
                          : undefined
                      }
                      entering={FadeInDown.duration(220)}
                      exiting={FadeOut.duration(140)}
                    >
                      {props.activePendingApproval ? (
                        <Animated.ScrollView
                          key={props.activePendingApproval.requestId}
                          style={approvalHeightStyle}
                          keyboardShouldPersistTaps="handled"
                          nestedScrollEnabled
                        >
                          <PendingApprovalCard
                            canOperateThread={props.canOperateThread}
                            approval={props.activePendingApproval}
                            respondingApprovalId={props.respondingApprovalId}
                            onRespond={props.onRespondToApproval}
                          />
                        </Animated.ScrollView>
                      ) : null}
                      {props.activePendingUserInput ? (
                        <PendingUserInputCard
                          environmentId={props.environmentId}
                          threadId={props.selectedThread.id}
                          workspaceRoot={props.threadCwd}
                          canOperateThread={props.canOperateThread}
                          pendingUserInput={props.activePendingUserInput}
                          maxHeight={pendingUserInputMaxHeight}
                          collapsed={userInputCollapsed}
                          onToggleCollapsed={handleToggleUserInputCollapsed}
                          onStopThread={props.onStopThread}
                          cardProgress={userInputCardProgress}
                          cardCoverage={userInputCardCoverage}
                          onInputFocusChange={handleOwnedInputFocusChange}
                          drafts={props.activePendingUserInputDrafts}
                          answers={props.activePendingUserInputAnswers}
                          respondingUserInputId={props.respondingUserInputId}
                          onSelectOption={props.onSelectUserInputOption}
                          onChangeCustomAnswer={props.onChangeUserInputCustomAnswer}
                          onSubmit={props.onSubmitUserInput}
                          onDismiss={props.onDismissUserInput}
                        />
                      ) : null}
                    </Animated.View>
                  ) : null}
                </ComposerPanels>
                {!props.draftMode && anchoredSavedView?.hasNewerReply && showContent ? (
                  <View className="items-center px-3 pb-1.5">
                    <Pressable
                      testID="mobile-saved-reply-jump-latest"
                      accessibilityRole="button"
                      onPress={() => {
                        mobileReadLaterStore.exitAnchoredSavedView(selectedThreadKey);
                        void scrollMessageToEnd({ animated: !reduceMotion, closeKeyboard: false });
                      }}
                      className="min-h-[38px] flex-row items-center gap-1.5 rounded-full border border-emerald-500/40 bg-adaptive-emerald-500-a12-a16 px-3.5 py-1.5 active:opacity-75"
                    >
                      <SymbolView
                        name="arrow.down"
                        size={13}
                        tintColorClassName="accent-emerald-600"
                      />
                      <AppText
                        allowFontScaling={false}
                        className="text-[12.5px] font-t3-medium text-adaptive-emerald-700-300"
                      >
                        {tBotvis("New reply, view latest", "有新回复，查看最新")}
                      </AppText>
                    </Pressable>
                  </View>
                ) : !props.draftMode &&
                  savedBookmark &&
                  savedBookmark.messageId &&
                  hasNewerReplyThanBookmark(savedBookmark, {
                    messageId: latestReplyInfo?.messageId,
                    replyAt: latestReplyInfo?.replyAt,
                    lastCompletedAt: props.selectedThread.latestRun?.completedAt ?? null,
                  }) ? (
                  <View className="items-center px-3 pb-1.5">
                    <Pressable
                      testID="mobile-saved-reply-jump-bookmark"
                      accessibilityRole="button"
                      onPress={() => {
                        mobileReadLaterStore.enterAnchoredSavedView(savedBookmark, true);
                        if (savedBookmark.messageId)
                          requestThreadMessageJump(
                            selectedThreadKey,
                            MessageId.make(savedBookmark.messageId),
                          );
                      }}
                      className="min-h-[36px] flex-row items-center gap-1.5 rounded-full border border-primary/35 bg-primary/10 px-3 py-1 active:opacity-75"
                    >
                      <SymbolView
                        name="bookmark.fill"
                        size={12}
                        tintColorClassName="accent-primary"
                      />
                      <AppText
                        allowFontScaling={false}
                        className="text-[12px] font-t3-medium text-primary"
                      >
                        {tBotvis("Back to saved reply", "回到标记的回复")}
                      </AppText>
                    </Pressable>
                  </View>
                ) : null}
              </View>

              {/* Soft top fade into the solid bottom chrome on iOS so scrolling messages never peek behind the composer or dock. */}
              {!composerSlotHidden && Platform.OS !== "android" ? (
                <View
                  pointerEvents="none"
                  className="h-3 w-full bg-linear-to-b from-screen/0 to-screen"
                />
              ) : null}
              <View
                className={
                  Platform.OS === "android"
                    ? "w-full border-t border-border-subtle/40 bg-thread-canvas"
                    : "w-full bg-screen"
                }
                style={composerSlotHidden ? { display: "none" } : undefined}
              >
                {isProviderSubagent ? (
                  <View
                    className="self-center px-3 pt-1.5"
                    style={{
                      width: "100%",
                      maxWidth: contentMaxWidth,
                      paddingBottom: composerBottomInset + 6,
                    }}
                  >
                    <ProviderSubagentBar
                      provider={providerSubagentProvider ?? null}
                      modelLabel={
                        providerSubagentCatalogModel?.name ??
                        formatModelSlugName(props.selectedThread.modelSelection.model)
                      }
                      effortLabel={formatModelSelectionEffort(
                        props.selectedThread.modelSelection,
                        providerSubagentProvider?.models,
                        reportedModelSelection,
                      )}
                      status={props.providerSubagentStatus ?? null}
                      inspect={
                        providerSubagentProvider?.driver === "antigravity"
                          ? {
                              environmentId: props.environmentId,
                              threadId: props.selectedThread.id,
                            }
                          : null
                      }
                      onOpenParent={
                        props.selectedThread.lineage.parentThreadId === null
                          ? null
                          : () =>
                              openLinkedThread({
                                environmentId: String(props.environmentId),
                                threadId: String(props.selectedThread.lineage.parentThreadId),
                              })
                      }
                    />
                  </View>
                ) : (
                  <>
                    {!isProviderSubagent && props.composerDraftKey !== null ? (
                      <View className="w-full">
                        <View
                          className="self-center"
                          style={{ width: "100%", maxWidth: contentMaxWidth }}
                        >
                          <MultiProjectComposerBar
                            environmentId={props.environmentId}
                            threadId={props.selectedThread.id}
                            draftKey={props.composerDraftKey}
                            conversationId={props.botConversationId}
                            botId={props.botId}
                            currentProjectId={props.selectedThread.projectId}
                            currentProjectWorkspaceRoot={
                              props.threadCwd ?? props.projectWorkspaceRoot
                            }
                            hasMessages={props.selectedThreadFeed.length > 0}
                            hideStarterPrompts={
                              Boolean(props.draftMode) || Boolean(props.emptyPlaceholder)
                            }
                            disabled={
                              !props.canOperateThread ||
                              props.isSavingQueuedEdit ||
                              props.draftMode?.interactionLocked === true
                            }
                            preselectProjects={props.botPreselectProjects}
                            mentionPicker={props.botMentionPicker}
                            openPickerSignal={mentionPickerSignal}
                            onInsertPrompt={props.onChangeDraftMessage}
                          />
                        </View>
                      </View>
                    ) : null}
                    <ThreadComposer
                      isDraft={Boolean(props.draftMode)}
                      canOperateThread={props.canOperateThread}
                      reportedModelSelection={reportedModelSelection}
                      editorRef={composerEditorRef}
                      placeholder={
                        props.activePendingApproval
                          ? props.activePendingApproval.supportsFeedback
                            ? gt("Send feedback to decline this request")
                            : gt("Send a message to decline and redirect the agent")
                          : gt("Ask anything")
                      }
                      contentMaxWidth={contentMaxWidth}
                      draftControls={props.draftMode?.controls(draftViewportHeight)}
                      connectionState={props.connectionStateLabel}
                      environmentLabel={props.environmentLabel}
                      selectedThread={props.selectedThread}
                      compactBeforeSend={props.compactBeforeSend ?? null}
                      hasCompactableConversation={hasCompactableConversation && !props.isCompacting}
                      {...(freshSessionAvailable
                        ? {
                            onFreshSession: () => setFreshSessionPending(selectedThreadKey, true),
                          }
                        : {})}
                      offersSideChat={
                        props.offersSideChat &&
                        !props.draftMode &&
                        props.canOperateThread &&
                        props.queuedRunEdit === null &&
                        props.activePendingApproval === null &&
                        props.activePendingUserInput === null
                      }
                      serverConfig={props.serverConfig}
                      queueCount={props.selectedThreadQueueCount}
                      activeThreadBusy={props.activeThreadBusy}
                      redirectsApproval={
                        props.activePendingApprovals.length > 0 &&
                        props.activePendingUserInput === null
                      }
                      canStopThread={props.canStopThread}
                      environmentId={props.environmentId}
                      botId={props.botId}
                      projectCwd={props.threadCwd ?? props.projectWorkspaceRoot}
                      // Keep follow-ups in the draft until server creation succeeds, or rejection strands them in the outbox.
                      sendBlockedReason={
                        props.draftMode
                          ? props.draftMode.sendBlockedReason
                          : props.creationState?.kind === "preparing" &&
                              !props.creationState.serverOwned
                            ? gt("Starting the task…")
                            : null
                      }
                      interactionLocked={props.draftMode?.interactionLocked}
                      draftKey={props.composerDraftKey ?? undefined}
                      followUpBehavior={
                        props.activePendingApprovals.length > 0 &&
                        props.activePendingUserInput === null
                          ? "steer"
                          : props.followUpBehavior
                      }
                      canSteerActiveTurn={props.canSteerActiveTurn}
                      hidden={composerSlotHidden}
                      queuedEdit={
                        props.queuedRunEdit === null
                          ? null
                          : {
                              existingAttachments: props.queuedRunEdit.existingAttachments,
                              saving: props.isSavingQueuedEdit,
                              onRemoveExistingAttachment: props.onRemoveQueuedEditAttachment,
                            }
                      }
                      bottomInset={showBottomQuickDock ? 0 : composerBottomInset}
                      onChangeDraftMessage={props.onChangeDraftMessage}
                      onPickDraftMedia={props.onPickDraftMedia}
                      onPickDraftFiles={props.onPickDraftFiles}
                      onNativePasteImages={props.onNativePasteImages}
                      onNativePasteText={props.onNativePasteText}
                      onRemoveDraftImage={props.onRemoveDraftImage}
                      onStopThread={props.onStopThread}
                      onResumeQueue={props.onResumeQueue}
                      onSendMessage={handleSendMessage}
                      onShowUsageLimits={showUsageLimits}
                      onOpenMentionPicker={
                        !isProviderSubagent && props.composerDraftKey !== null
                          ? () => setMentionPickerSignal((n) => n + 1)
                          : undefined
                      }
                      canSwitchProvider={props.canSwitchThreadProvider}
                      onHeightChange={handleComposerHeightChange}
                      onEditorFocusChange={handleOwnedInputFocusChange}
                    />
                  </>
                )}
                {showBottomQuickDock ? (
                  <View
                    className="w-full self-center"
                    style={{
                      maxWidth: contentMaxWidth,
                      paddingBottom: Math.max(composerBottomInset, 6),
                    }}
                  >
                    {props.bottomQuickDock}
                  </View>
                ) : null}
              </View>
            </View>
          </Animated.View>
        </KeyboardStickyView>
      ) : null}
    </View>
  );
}
