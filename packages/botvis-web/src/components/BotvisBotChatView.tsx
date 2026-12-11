import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { SparklesIcon } from "lucide-react";
import type { BotStarterPrompt, Conversation, ProjectInstance } from "@botvis/contracts";
import {
  ProviderInstanceId,
  ThreadId,
  type ModelSelection,
  type RuntimeMode,
} from "@t3tools/contracts";

import ChatView, { type ChatViewBotModeConfig } from "~/components/ChatView";
import { SessionErrorBoundary } from "~/components/SessionErrorBoundary";
import { DraftId, useComposerDraftStore } from "~/composerDraftStore";
import { useQuietThreadProjection } from "~/state/entities";

import type { BotRosterItem } from "../api.ts";
import { useBotvisApi, useBotvisEnvironmentId } from "../context/BotvisContext.tsx";
import { isScheduleChildConversationId } from "../hubSelection.ts";
import { BOTVIS_V02_LABELS, useBotvisLocale, useBotvisText } from "../i18n.ts";
import { BotChatChangedFilesDrawer } from "./BotChatChangedFilesDrawer.tsx";
import { aggregateThreadChangedFiles } from "./BotChatChangedFilesDrawer.logic.ts";
import { BotvisBotAvatar } from "./BotvisBotAvatar.tsx";
import { resolveBotCharacterState } from "./BotvisSidebarSection.logic.ts";
import { BotModeSidebarStatusPanel, useBotvisThreadContext } from "./BotvisThreadIntegration.tsx";
import {
  convertLegacyMessagesToTimelineEntries,
  filterUnmigratedLegacyMessages,
  summarizeThreadOverlayContext,
} from "./BotvisThreadIntegration.logic.ts";
import { useScheduleExecutorContext } from "./ScheduleExecutorControls.tsx";
import { ScheduleRunContextBanner } from "./ScheduleRunContextBanner.tsx";
import { resolveBotRuntimeMode } from "../permissionMode.ts";
import { findProviderEntryForSelection } from "./scheduleExecutor.logic.ts";

export interface BotvisBotChatViewProps {
  readonly activeBot: BotRosterItem;
  readonly bots?: ReadonlyArray<BotRosterItem> | undefined;
  readonly projects?: ReadonlyArray<ProjectInstance> | undefined;
  readonly conversations: ReadonlyArray<Conversation>;
  readonly selectedConversationId: string | null;
  readonly isDraftConversation: boolean;
  readonly onSelectConversation: (conversationId: string | null) => void;
  readonly onConversationCreated: (conversation: Conversation) => void;
  readonly composerText: string;
  readonly onComposerTextChange: (text: string) => void;
  readonly onRefreshHub: () => void | Promise<void>;
  readonly changedFilesOpen: boolean;
  readonly onChangedFilesOpenChange: (open: boolean) => void;
  readonly onConversationInteract?: (() => void) | undefined;
}

export function BotvisBotChatView({
  activeBot,
  projects,
  conversations,
  selectedConversationId,
  isDraftConversation,
  onConversationCreated,
  composerText,
  onComposerTextChange,
  onRefreshHub,
  changedFilesOpen,
  onChangedFilesOpenChange,
  onConversationInteract,
}: BotvisBotChatViewProps) {
  const t = useBotvisText();
  const locale = useBotvisLocale();
  const api = useBotvisApi();
  const primaryEnvId = useBotvisEnvironmentId();
  const executorCtx = useScheduleExecutorContext();

  const [ensuredThreadByConv, setEnsuredThreadByConv] = useState<Readonly<Record<string, string>>>(
    {},
  );
  const ensuringConvsRef = useRef<Set<string>>(new Set());
  const createdConversationsRef = useRef<Map<string, Conversation>>(new Map());

  const [generatedChatProfileByBot, setGeneratedChatProfileByBot] = useState<
    Readonly<
      Record<
        string,
        {
          readonly chatIntro: string | null;
          readonly starterPrompts: ReadonlyArray<BotStarterPrompt>;
        }
      >
    >
  >({});
  const requestedChatProfileBotsRef = useRef<Set<string>>(new Set());

  const isDraft = isDraftConversation || !selectedConversationId;
  const effectiveConversationId = isDraft ? null : selectedConversationId;

  const resolvedServerThreadId = useMemo(() => {
    if (!effectiveConversationId) return null;
    const rawId =
      ensuredThreadByConv[effectiveConversationId] ?? `botvis:conv:${effectiveConversationId}`;
    return ThreadId.make(rawId);
  }, [effectiveConversationId, ensuredThreadByConv]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- ensures selected Bot conversation has a materialized host ThreadId
  useEffect(() => {
    if (!effectiveConversationId) return;
    if (ensuredThreadByConv[effectiveConversationId]) return;
    if (ensuringConvsRef.current.has(effectiveConversationId)) return;
    ensuringConvsRef.current.add(effectiveConversationId);
    let cancelled = false;
    void api
      .ensureConversationThread(effectiveConversationId)
      .then((res) => {
        if (cancelled) return;
        setEnsuredThreadByConv((prev) =>
          prev[effectiveConversationId] === res.threadId
            ? prev
            : { ...prev, [effectiveConversationId]: res.threadId },
        );
      })
      .catch(() => {
        // ChatView stays interactive via botMode fallback and retries on first send.
      })
      .finally(() => {
        ensuringConvsRef.current.delete(effectiveConversationId);
      });
    return () => {
      cancelled = true;
    };
  }, [api, effectiveConversationId, ensuredThreadByConv]);

  const botProfileCacheKey = useMemo(() => {
    const visibleTags = (activeBot.tags ?? [])
      .map((tag) => tag.trim())
      .filter((tag) => tag.length > 0 && !tag.startsWith("host-thread:"));
    return JSON.stringify([
      activeBot.id,
      activeBot.name.trim(),
      (activeBot.description ?? "").trim(),
      (activeBot.instructions ?? "").trim(),
      (activeBot.customRoleLabel ?? "").trim(),
      (activeBot.role ?? "").trim(),
      activeBot.capabilities ?? [],
      visibleTags,
      activeBot.skillIds ?? [],
      activeBot.projectScope ?? null,
    ]);
  }, [
    activeBot.capabilities,
    activeBot.customRoleLabel,
    activeBot.description,
    activeBot.id,
    activeBot.instructions,
    activeBot.name,
    activeBot.projectScope,
    activeBot.role,
    activeBot.skillIds,
    activeBot.tags,
  ]);

  const localChatProfile = generatedChatProfileByBot[botProfileCacheKey];
  const effectiveChatIntro =
    (typeof activeBot.chatIntro === "string" && activeBot.chatIntro.trim()
      ? activeBot.chatIntro.trim()
      : null) ??
    localChatProfile?.chatIntro ??
    null;

  const effectiveStarterPrompts = useMemo<ReadonlyArray<BotStarterPrompt>>(() => {
    const fromBot = (activeBot.starterPrompts ?? []).filter(
      (item) => item.label.trim().length > 0 && item.prompt.trim().length > 0,
    );
    if (fromBot.length >= 2) return fromBot.slice(0, 2);
    const fromLocal = (localChatProfile?.starterPrompts ?? []).filter(
      (item) => item.label.trim().length > 0 && item.prompt.trim().length > 0,
    );
    if (fromLocal.length >= 2) return fromLocal.slice(0, 2);
    return fromBot.length > 0 ? fromBot : fromLocal;
  }, [activeBot.starterPrompts, localChatProfile]);

  const hasCompleteChatProfile = Boolean(effectiveChatIntro && effectiveStarterPrompts.length >= 2);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- lazily fetches intro and starter prompts for Bots without a complete chat profile
  useEffect(() => {
    if (hasCompleteChatProfile) return;
    if (requestedChatProfileBotsRef.current.has(botProfileCacheKey)) return;
    requestedChatProfileBotsRef.current.add(botProfileCacheKey);
    let cancelled = false;
    void api
      .ensureBotChatProfile(activeBot.id, { locale })
      .then((res) => {
        if (cancelled) return;
        setGeneratedChatProfileByBot((prev) => ({
          ...prev,
          [botProfileCacheKey]: {
            chatIntro: res.bot.chatIntro ?? null,
            starterPrompts: res.bot.starterPrompts ?? [],
          },
        }));
        if (res.generated) {
          void onRefreshHub();
        }
      })
      .catch(() => {
        // Fallback welcome copy renders if profile generation is unavailable.
      });
    return () => {
      cancelled = true;
    };
  }, [activeBot.id, api, botProfileCacheKey, hasCompleteChatProfile, locale, onRefreshHub]);

  const draftId = useMemo(() => DraftId.make(`botvis:draft:${activeBot.id}`), [activeBot.id]);
  const draftThreadId = useMemo(
    () => ThreadId.make(`botvis:draft:${activeBot.id}`),
    [activeBot.id],
  );

  const activeThreadId = isDraft ? draftThreadId : resolvedServerThreadId!;

  const composerDraftTarget = useMemo(
    () =>
      isDraft || !primaryEnvId
        ? draftId
        : {
            environmentId: primaryEnvId,
            threadId: activeThreadId,
          },
    [activeThreadId, draftId, isDraft, primaryEnvId],
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- forwards external prompt prefills (e.g. from drawers or quick triggers) into ChatView's composer draft store
  useEffect(() => {
    if (!composerText) return;
    useComposerDraftStore.getState().setPrompt(composerDraftTarget, composerText);
    queueMicrotask(() => {
      onComposerTextChange("");
    });
  }, [composerDraftTarget, composerText, onComposerTextChange]);

  const applyStarterPrompt = useCallback(
    (prompt: string) => {
      useComposerDraftStore.getState().setPrompt(composerDraftTarget, prompt);
    },
    [composerDraftTarget],
  );

  const { context: threadContext, refresh: refreshThreadContext } = useBotvisThreadContext(
    isDraft ? null : String(activeThreadId),
    null,
    primaryEnvId,
  );

  const projectsById = useMemo(
    () => new Map((projects ?? []).map((project) => [project.id, project] as const)),
    [projects],
  );
  const threadOverlaySummary = useMemo(
    () => summarizeThreadOverlayContext(threadContext),
    [threadContext],
  );

  const serverProjection =
    useQuietThreadProjection(
      isDraft || !primaryEnvId ? null : { environmentId: primaryEnvId, threadId: activeThreadId },
    )?.projection ?? null;

  const leadingEntries = useMemo(() => {
    if (isDraft) return null;
    const unmigrated = filterUnmigratedLegacyMessages({
      legacyMessages: threadContext?.legacyMessages ?? [],
      serverMessages: serverProjection?.messages ?? [],
      serverRuns: serverProjection?.runs,
    });
    if (unmigrated.length === 0) return null;
    return convertLegacyMessagesToTimelineEntries(unmigrated);
  }, [isDraft, serverProjection?.messages, serverProjection?.runs, threadContext?.legacyMessages]);

  const changedFiles = useMemo(
    () =>
      aggregateThreadChangedFiles({
        turnItems: serverProjection?.turnItems ?? [],
        legacyMessages: threadContext?.legacyMessages ?? [],
      }),
    [serverProjection?.turnItems, threadContext?.legacyMessages],
  );

  const handleEnsureBotThreadForFirstSend = useCallback(
    async (firstMessageText: string) => {
      if (effectiveConversationId) {
        const ensured = await api.ensureConversationThread(effectiveConversationId);
        setEnsuredThreadByConv((prev) => ({
          ...prev,
          [effectiveConversationId]: ensured.threadId,
        }));
        return {
          conversationId: effectiveConversationId,
          threadId: ThreadId.make(ensured.threadId),
        };
      }
      const trimmedTitle = firstMessageText.trim().slice(0, 60);
      const conv = await api.createConversation({
        botId: activeBot.id,
        title: trimmedTitle || activeBot.name,
        scope: "bot",
      });
      createdConversationsRef.current.set(conv.id, conv);
      const ensured = await api.ensureConversationThread(conv.id);
      setEnsuredThreadByConv((prev) => ({
        ...prev,
        [conv.id]: ensured.threadId,
      }));
      return {
        conversationId: conv.id,
        threadId: ThreadId.make(ensured.threadId),
      };
    },
    [activeBot.id, activeBot.name, api, effectiveConversationId],
  );

  const handleFirstSendCompleted = useCallback(
    (conversationId: string) => {
      const created =
        createdConversationsRef.current.get(conversationId) ??
        conversations.find((item) => item.id === conversationId);
      if (created) {
        onConversationCreated(created);
      }
      void onRefreshHub();
    },
    [conversations, onConversationCreated, onRefreshHub],
  );

  const activeBotCharacterState = resolveBotCharacterState(activeBot);

  const customEmptyState = useMemo(
    () => (
      <div className="flex min-h-full flex-1 flex-col items-center px-4 text-center">
        <div className="flex flex-1 flex-col items-center justify-center gap-3.5 py-8">
          <BotvisBotAvatar
            avatar={activeBot.avatar}
            botId={activeBot.id}
            state={activeBotCharacterState}
            active
            size={76}
          />
          <div className="max-w-xl space-y-1.5">
            <h2 className="text-base font-semibold tracking-tight text-foreground">
              {activeBot.name}
            </h2>
            <p className="text-xs leading-relaxed text-muted-foreground">
              {effectiveChatIntro ??
                activeBot.description ??
                t(BOTVIS_V02_LABELS.hub.unboundHint[0], BOTVIS_V02_LABELS.hub.unboundHint[1])}
            </p>
          </div>
        </div>
        {effectiveStarterPrompts.length > 0 ? (
          <div className="mx-auto flex w-full max-w-(--chat-content-max-width) flex-wrap items-center justify-center gap-2 pt-2 pb-3">
            {effectiveStarterPrompts.map((item) => (
              <button
                key={item.label}
                type="button"
                onClick={() => applyStarterPrompt(item.prompt)}
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-border/80 bg-card/80 px-3 py-1.5 text-xs font-medium text-foreground transition-colors hover:border-primary/40 hover:bg-primary/5"
              >
                <SparklesIcon className="size-3.5 text-primary" />
                <span>{item.label}</span>
              </button>
            ))}
          </div>
        ) : null}
      </div>
    ),
    [
      activeBot.avatar,
      activeBot.description,
      activeBot.id,
      activeBot.name,
      activeBotCharacterState,
      applyStarterPrompt,
      effectiveChatIntro,
      effectiveStarterPrompts,
      t,
    ],
  );

  const botDefaultModelSelection = useMemo<ModelSelection | null>(() => {
    const instanceId = activeBot.defaultInstanceId?.trim() || undefined;
    const provider = activeBot.defaultProvider?.trim() || activeBot.provider?.trim() || undefined;
    const model = activeBot.defaultModel?.trim() || activeBot.model?.trim() || "";
    if (!instanceId && !provider && !model) return null;
    const entry = findProviderEntryForSelection(
      { instanceId, provider, model },
      executorCtx.entries,
    );
    const resolvedInstanceId =
      entry?.instanceId ?? (instanceId ? ProviderInstanceId.make(instanceId) : null);
    const resolvedModel = model || entry?.models[0]?.slug || "";
    if (!resolvedInstanceId || !resolvedModel) return null;
    const options =
      activeBot.defaultModelOptions && activeBot.defaultModelOptions.length > 0
        ? activeBot.defaultModelOptions.map((item) => ({ id: item.id, value: item.value }))
        : undefined;
    return {
      instanceId: resolvedInstanceId,
      model: resolvedModel,
      ...(options ? { options } : {}),
    };
  }, [
    activeBot.defaultInstanceId,
    activeBot.defaultModel,
    activeBot.defaultModelOptions,
    activeBot.defaultProvider,
    activeBot.model,
    activeBot.provider,
    executorCtx.entries,
  ]);

  const botDefaultRuntimeMode: RuntimeMode = resolveBotRuntimeMode(
    activeBot.permissionMode,
    executorCtx.primarySettings.defaultRuntimeMode,
  );

  const botModeConfig = useMemo<ChatViewBotModeConfig>(
    () => ({
      botId: activeBot.id,
      conversationId: effectiveConversationId,
      botName: activeBot.name,
      defaultModelSelection: botDefaultModelSelection,
      defaultRuntimeMode: botDefaultRuntimeMode,
      hideHeader: true,
      hideSingleRepoControls: true,
      customEmptyState,
      leadingEntries,
      onEnsureBotThreadForFirstSend: handleEnsureBotThreadForFirstSend,
      onFirstSendCompleted: handleFirstSendCompleted,
      onOpenChangedFiles: () => onChangedFilesOpenChange(true),
    }),
    [
      activeBot.id,
      activeBot.name,
      botDefaultModelSelection,
      botDefaultRuntimeMode,
      customEmptyState,
      effectiveConversationId,
      handleEnsureBotThreadForFirstSend,
      handleFirstSendCompleted,
      leadingEntries,
      onChangedFilesOpenChange,
    ],
  );

  const handleJumpToMessage = useCallback(
    (messageId: string) => {
      onChangedFilesOpenChange(false);
      if (typeof document === "undefined") return;
      queueMicrotask(() => {
        const escaped =
          typeof CSS !== "undefined" && typeof CSS.escape === "function"
            ? CSS.escape(messageId)
            : messageId.replace(/"/g, '\\"');
        const target = document.querySelector(`[data-message-id="${escaped}"]`);
        target?.scrollIntoView({ behavior: "smooth", block: "center" });
      });
    },
    [onChangedFilesOpenChange],
  );

  if (!primaryEnvId) {
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center p-6 text-xs text-muted-foreground">
        {t("Connecting to Botvis environment...", "正在连接 Botvis 运行环境...")}
      </div>
    );
  }

  return (
    <div
      className="flex min-h-0 flex-1 overflow-hidden"
      onPointerDownCapture={onConversationInteract}
      onKeyDownCapture={onConversationInteract}
    >
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        {effectiveConversationId && isScheduleChildConversationId(effectiveConversationId) ? (
          <ScheduleRunContextBanner
            conversationId={effectiveConversationId}
            botName={activeBot.name}
          />
        ) : null}
        <SessionErrorBoundary
          resetKeys={[
            activeBot.id,
            effectiveConversationId,
            isDraft ? `draft:${draftId}` : `server:${activeThreadId}`,
          ]}
        >
          {isDraft ? (
            <ChatView
              environmentId={primaryEnvId}
              threadId={draftThreadId}
              draftId={draftId}
              routeKind="draft"
              botMode={botModeConfig}
            />
          ) : (
            <ChatView
              environmentId={primaryEnvId}
              threadId={activeThreadId}
              routeKind="server"
              botMode={botModeConfig}
            />
          )}
        </SessionErrorBoundary>
      </div>

      <BotModeSidebarStatusPanel
        environmentId={primaryEnvId}
        threadId={activeThreadId}
        botId={activeBot.id}
        conversationId={effectiveConversationId}
        conversations={conversations}
        context={threadContext}
        projects={projects ?? []}
        projectsById={projectsById}
        pendingProposalCount={threadOverlaySummary.pendingProjectActions.length}
        pendingApprovalCount={threadOverlaySummary.pendingApprovalsCount}
        onInsertPrompt={applyStarterPrompt}
        onOpenChangedFiles={() => onChangedFilesOpenChange(true)}
        onRefreshContext={refreshThreadContext}
      />

      <BotChatChangedFilesDrawer
        open={changedFilesOpen}
        changes={changedFiles}
        onOpenChange={onChangedFilesOpenChange}
        onJumpToMessage={handleJumpToMessage}
        t={t}
      />
    </div>
  );
}
