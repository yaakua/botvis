import { resolveBotEmptyWelcomeState } from "@t3tools/client-runtime/bot-welcome";
import type { ComposerEnvironmentCandidate } from "@t3tools/client-runtime/composerThreadItems";
import {
  COMPOSER_CONTEXT_MAX_RECORDS,
  type EnvironmentId,
  type ProjectIconOverride,
  type ThreadId,
} from "@t3tools/contracts";
import { formatComposerContextReference } from "@t3tools/shared/composerContextReferences";
import * as Haptics from "expo-haptics";
import { useEffect, useMemo, useRef, useState } from "react";
import { Linking, Modal, Pressable, ScrollView, type TextInputInstance, View } from "react-native";
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";

import { ENVIRONMENT_MACHINE_SYMBOLS } from "../../components/EnvironmentMachineSymbol";
import { ProjectFavicon } from "../../components/ProjectFavicon";
import { StatusPill } from "../../components/StatusPill";
import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { EmptyState } from "../../components/ui/EmptyState";
import { SearchField } from "../../components/ui/SearchField";
import { SegmentedControl } from "../../components/ui/SegmentedControl";
import { SheetHeader } from "../../components/ui/SheetHeader";
import { cn } from "../../lib/cn";
import { environmentComposerContext } from "../../lib/composerContext";
import { scopedThreadKey } from "../../lib/scopedEntities";
import { useProjects } from "../../state/entities";
import { useMentionableEnvironments } from "../../state/environments";
import {
  getComposerDraftSnapshot,
  setComposerDraftContext,
  useComposerDraft,
} from "../../state/use-composer-drafts";
import { ActionPillButton } from "./ActionPillButton";
import { BotvisMobileBotAvatar } from "./BotvisMobileBotAvatar";
import { isBotModeThreadId } from "./composerRecipients.logic";
import { DrawerSafeHorizontalScrollView } from "./PhoneDrawerHorizontalScrollGuard";
import { localizeBuiltInBotDescription, resolveBotRoleLabel, useBotvisMobileText } from "./i18n";
import {
  addInlineMention,
  clearSelectedProjectMentions,
  filterBotsByQuery,
  filterProjectsByQuery,
  filterSchedulesByQuery,
  getProjectPathTail,
  hasInlineMention,
  partitionManagedProjects,
  setSelectedProjectMentions,
  toggleProjectMention,
  useSelectedProjectMentions,
} from "./multiProjectComposer.logic";
import {
  extractBotConversationIdFromThreadId,
  normalizeProjectRootPath,
  selectCoreProjectTags,
} from "./projectIdentity";
import {
  useBotManagedProjects,
  useBotvisWorkspaceSnapshotView,
  useEnsureBotvisProjects,
} from "./state";
import type { BotRosterItem, ProjectInstance, Schedule } from "./types";

export interface MultiProjectComposerBarProps {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  /** Draft storage key (differs from scopedThreadKey in new-task draft sessions). */
  readonly draftKey?: string | null | undefined;
  readonly conversationId?: string | null | undefined;
  readonly botId?: string | null | undefined;
  readonly currentProjectId?: string | null | undefined;
  readonly currentProjectWorkspaceRoot?: string | null | undefined;
  readonly hasMessages: boolean;
  readonly hideStarterPrompts?: boolean | undefined;
  readonly disabled?: boolean | undefined;
  readonly preselectProjects?: string | undefined;
  readonly mentionPicker?: string | undefined;
  /** Incrementing signal from the composer + menu to open the @ mention picker on demand. */
  readonly openPickerSignal?: number | undefined;
  /** Receives the full updated draft prompt string. */
  readonly onInsertPrompt: (prompt: string) => void;
}

function parseMentionDeepLinkParams(url: string): {
  readonly preselectProjects: string | null;
  readonly mentionPicker: string | null;
} {
  const queryIndex = url.indexOf("?");
  if (queryIndex < 0) return { preselectProjects: null, mentionPicker: null };
  const query = url.slice(queryIndex + 1).split("#")[0] ?? "";
  const params = new URLSearchParams(query);
  return {
    preselectProjects: params.get("preselectProjects"),
    mentionPicker: params.get("mentionPicker"),
  };
}

type MentionPickerTab = "projects" | "bots" | "computers" | "schedules";

function PickerProjectRow(props: {
  readonly environmentId: EnvironmentId;
  readonly project: ProjectInstance;
  readonly faviconPath?: string | null | undefined;
  readonly projectIcon?: ProjectIconOverride | null | undefined;
  readonly workspaceRoot?: string | null | undefined;
  readonly selected: boolean;
  readonly managed: boolean;
  readonly onToggle: () => void;
}) {
  const t = useBotvisMobileText();
  const pathTail = getProjectPathTail(props.project);
  const tags = selectCoreProjectTags(props.project, 3);

  return (
    <Pressable
      accessibilityRole="checkbox"
      accessibilityLabel={props.project.name}
      accessibilityState={{ checked: props.selected }}
      onPress={props.onToggle}
      className={cn(
        "flex-row items-center gap-3 rounded-2xl border p-3.5 active:opacity-80",
        props.selected ? "border-primary bg-primary/10" : "border-border-subtle bg-grouped-card",
      )}
    >
      <View className="min-w-0 flex-1 gap-1">
        <View className="flex-row items-center gap-2">
          <ProjectFavicon
            environmentId={props.environmentId}
            size={18}
            projectTitle={props.project.name}
            workspaceRoot={
              props.workspaceRoot ?? props.project.workspaceRoot ?? props.project.realPath
            }
            faviconPath={props.faviconPath ?? props.project.userLogoRef ?? props.project.logoRef}
            projectIcon={props.projectIcon}
          />
          <Text
            textRole="footnote"
            numberOfLines={1}
            className={cn(
              "min-w-0 shrink font-t3-bold",
              props.selected ? "text-primary-text" : "text-foreground",
            )}
          >
            {props.project.name}
          </Text>
          {!props.managed ? (
            <View className="rounded-md bg-subtle px-1.5 py-0.5">
              <Text textRole="micro" className="text-foreground-muted">
                {t("Outside scope", "未直接管辖")}
              </Text>
            </View>
          ) : null}
        </View>

        {pathTail ? (
          <Text
            textRole="caption"
            numberOfLines={1}
            ellipsizeMode="head"
            className="text-foreground-muted"
          >
            {pathTail}
          </Text>
        ) : null}

        {tags.length > 0 ? (
          <View className="mt-0.5 flex-row flex-wrap gap-1.5">
            {tags.map((tag) => (
              <View key={tag} className="rounded-md bg-subtle px-1.5 py-0.5">
                <Text textRole="micro" className="font-t3-medium text-foreground-muted">
                  {tag}
                </Text>
              </View>
            ))}
          </View>
        ) : null}
      </View>

      <SymbolView
        name={props.selected ? "checkmark.circle.fill" : "circle"}
        size={20}
        tintColorClassName={props.selected ? "accent-primary-text" : "accent-icon-muted"}
      />
    </Pressable>
  );
}

function PickerBotRow(props: {
  readonly bot: BotRosterItem;
  readonly mentioned: boolean;
  readonly onSelect: () => void;
}) {
  const t = useBotvisMobileText();
  const localizedDescription = props.bot.description
    ? localizeBuiltInBotDescription(props.bot.description, t).trim()
    : "";
  const customRole = props.bot.customRoleLabel?.trim() ?? "";
  const roleFallback = customRole ? (resolveBotRoleLabel(props.bot, t) ?? customRole) : "";
  const descriptionText =
    localizedDescription ||
    roleFallback ||
    t("Mention this Bot to collaborate or delegate", "提及此 Bot 协作或同步任务");

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`@${props.bot.name}`}
      onPress={props.onSelect}
      className={cn(
        "flex-row items-center gap-3 rounded-2xl border p-3.5 active:opacity-80",
        props.mentioned ? "border-primary bg-primary/10" : "border-border-subtle bg-grouped-card",
      )}
    >
      <View className="size-9 shrink-0 items-center justify-center rounded-xl bg-subtle">
        <BotvisMobileBotAvatar
          botId={props.bot.id}
          avatar={props.bot.avatar}
          size={28}
          state="idle"
        />
      </View>
      <View className="min-w-0 flex-1 gap-0.5">
        <Text textRole="footnote" className="font-t3-bold text-foreground">
          {`@${props.bot.name}`}
        </Text>
        <Text textRole="caption" numberOfLines={1} className="text-foreground-muted">
          {descriptionText}
        </Text>
      </View>
      <SymbolView
        name={props.mentioned ? "checkmark.circle.fill" : "plus.bubble"}
        size={18}
        tintColorClassName={props.mentioned ? "accent-primary-text" : "accent-icon-muted"}
      />
    </Pressable>
  );
}

function PickerScheduleRow(props: {
  readonly schedule: Schedule;
  readonly owned: boolean;
  readonly mentioned: boolean;
  readonly onSelect: () => void;
}) {
  const t = useBotvisMobileText();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`@${props.schedule.name}`}
      onPress={props.onSelect}
      className={cn(
        "flex-row items-center gap-3 rounded-2xl border p-3.5 active:opacity-80",
        props.mentioned ? "border-primary bg-primary/10" : "border-border-subtle bg-grouped-card",
      )}
    >
      <View className="size-9 items-center justify-center rounded-xl bg-subtle">
        <SymbolView name="calendar.badge.clock" size={18} tintColorClassName="accent-icon-muted" />
      </View>
      <View className="min-w-0 flex-1 gap-0.5">
        <View className="flex-row items-center gap-2">
          <Text
            textRole="footnote"
            numberOfLines={1}
            className="shrink font-t3-bold text-foreground"
          >
            {`@${props.schedule.name}`}
          </Text>
          <StatusPill
            size="compact"
            label={props.schedule.enabled ? t("Enabled", "已启用") : t("Paused", "已暂停")}
            pillClassName={props.schedule.enabled ? "bg-primary/15" : "bg-subtle"}
            textClassName={props.schedule.enabled ? "text-primary-text" : "text-foreground-muted"}
          />
        </View>
        <Text textRole="caption" numberOfLines={1} className="text-foreground-muted">
          {props.schedule.cron
            ? `${props.schedule.cron}${props.owned ? "" : ` (${t("Other Bot", "其他 Bot")})`}`
            : t("Scheduled task", "定时任务")}
        </Text>
      </View>
      <SymbolView
        name={props.mentioned ? "checkmark.circle.fill" : "plus"}
        size={18}
        tintColorClassName={props.mentioned ? "accent-primary-text" : "accent-icon-muted"}
      />
    </Pressable>
  );
}

export function MultiProjectComposerBar(props: MultiProjectComposerBarProps) {
  const t = useBotvisMobileText();
  const threadKey = props.draftKey ?? scopedThreadKey(props.environmentId, props.threadId);
  const selectedProjectNames = useSelectedProjectMentions(threadKey);

  const [pickerVisible, setPickerVisible] = useState(props.mentionPicker === "1");
  const [initialPickerTab, setInitialPickerTab] = useState<MentionPickerTab>("projects");
  const [handledPickerSignal, setHandledPickerSignal] = useState(props.openPickerSignal ?? 0);
  const incomingPickerSignal = props.openPickerSignal ?? 0;
  if (incomingPickerSignal > handledPickerSignal) {
    setHandledPickerSignal(incomingPickerSignal);
    if (!props.disabled) {
      setInitialPickerTab("projects");
      setPickerVisible(true);
    }
  }
  const snapshot = useBotvisWorkspaceSnapshotView(props.environmentId, {
    deferInitialFetch: !pickerVisible,
  });
  const projectsLoader = useEnsureBotvisProjects(props.environmentId, pickerVisible, {
    maxAgeMs: 5 * 60_000,
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- apply deep-link preselected @project chips from route query params
  useEffect(() => {
    if (!props.preselectProjects) return;
    const names = props.preselectProjects
      .split(",")
      .map((item) => item.trim())
      .filter((item) => item.length > 0);
    if (names.length > 0) {
      setSelectedProjectMentions(threadKey, names);
    }
  }, [props.preselectProjects, threadKey]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- apply warm URL deep-link updates to @project chips and picker visibility
  useEffect(() => {
    const subscription = Linking.addEventListener("url", ({ url }) => {
      if (
        !url.includes(String(props.threadId)) &&
        !url.includes(encodeURIComponent(String(props.threadId)))
      ) {
        return;
      }
      const parsed = parseMentionDeepLinkParams(url);
      if (parsed.preselectProjects) {
        const names = parsed.preselectProjects
          .split(",")
          .map((item) => item.trim())
          .filter((item) => item.length > 0);
        if (names.length > 0) {
          setSelectedProjectMentions(threadKey, names);
        }
      }
      if (parsed.mentionPicker === "1") {
        setInitialPickerTab("projects");
        setPickerVisible(true);
      } else if (parsed.mentionPicker === "0") {
        setPickerVisible(false);
      }
    });
    return () => subscription.remove();
  }, [props.threadId, threadKey]);

  const resolvedBot = useMemo<BotRosterItem | null>(() => {
    const rawThreadId = String(props.threadId);
    const convId = props.conversationId ?? extractBotConversationIdFromThreadId(rawThreadId);
    const matchedConv = snapshot.conversations.find(
      (candidate) => (convId !== null && candidate.id === convId) || candidate.id === rawThreadId,
    );
    const effectiveBotId = props.botId ?? matchedConv?.botId ?? null;
    if (!effectiveBotId) return null;
    return snapshot.bots.find((bot) => bot.id === effectiveBotId) ?? null;
  }, [props.botId, props.conversationId, props.threadId, snapshot.bots, snapshot.conversations]);

  const isBotMode = Boolean(
    props.botId || props.conversationId || resolvedBot || isBotModeThreadId(String(props.threadId)),
  );

  const { projects: managedProjects, isLoading: isLoadingManagedProjects } = useBotManagedProjects(
    props.environmentId,
    isBotMode ? resolvedBot : null,
    snapshot.projects,
    { enabled: pickerVisible && isBotMode },
  );

  const normalizedCurrentRoot = useMemo(
    () => normalizeProjectRootPath(props.currentProjectWorkspaceRoot),
    [props.currentProjectWorkspaceRoot],
  );

  const { managed: partitionedManaged, unmanaged: partitionedUnmanaged } = useMemo(() => {
    const excludeCurrentProject = !isBotMode
      ? (project: ProjectInstance) => {
          if (props.currentProjectId && project.id === props.currentProjectId) return true;
          if (!normalizedCurrentRoot) return false;
          return (
            normalizeProjectRootPath(project.workspaceRoot) === normalizedCurrentRoot ||
            normalizeProjectRootPath(project.realPath) === normalizedCurrentRoot
          );
        }
      : undefined;

    if (!isBotMode) {
      const { unmanaged } = partitionManagedProjects({
        allProjects: snapshot.projects,
        managedProjects: [],
        ...(excludeCurrentProject ? { excludeInternal: excludeCurrentProject } : {}),
      });
      return { managed: unmanaged, unmanaged: [] };
    }

    return partitionManagedProjects({
      allProjects: snapshot.projects,
      managedProjects,
    });
  }, [
    isBotMode,
    managedProjects,
    normalizedCurrentRoot,
    props.currentProjectId,
    snapshot.projects,
  ]);

  const starterPrompts = useMemo(() => {
    if (props.hasMessages || props.hideStarterPrompts || !resolvedBot) return [];
    return resolveBotEmptyWelcomeState({ bot: resolvedBot }).starterPrompts;
  }, [props.hasMessages, props.hideStarterPrompts, resolvedBot]);

  const openPicker = (tab: MentionPickerTab = "projects") => {
    if (props.disabled) return;
    void Haptics.selectionAsync();
    setInitialPickerTab(tab);
    setPickerVisible(true);
  };

  const handleToggleProject = (projectName: string) => {
    if (props.disabled) return;
    void Haptics.selectionAsync();
    toggleProjectMention(threadKey, projectName);
  };

  const pickerBadgeText =
    selectedProjectNames.length > 0
      ? t("@Projects ({count})", "@项目 ({count})").replace(
          "{count}",
          String(selectedProjectNames.length),
        )
      : t("@Projects", "@项目");

  const showSelectedStrip = selectedProjectNames.length > 0;
  const showBarContent = starterPrompts.length > 0 || showSelectedStrip;

  return (
    <>
      {showBarContent ? (
        <View className="gap-1.5 pb-1.5">
          {starterPrompts.length > 0 ? (
            <DrawerSafeHorizontalScrollView
              keyboardShouldPersistTaps="always"
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={{ alignItems: "center", gap: 6, paddingHorizontal: 4 }}
            >
              {starterPrompts.map((starter) => (
                <Pressable
                  key={`${starter.label}:${starter.prompt}`}
                  accessibilityRole="button"
                  accessibilityLabel={starter.label}
                  disabled={props.disabled}
                  onPress={() => {
                    if (props.disabled) return;
                    void Haptics.selectionAsync();
                    props.onInsertPrompt(starter.prompt);
                  }}
                  className={cn(
                    "min-h-8 flex-row items-center gap-1.5 rounded-2xl border border-border-subtle bg-card px-3 py-1.5 active:opacity-75",
                    props.disabled && "opacity-45",
                  )}
                >
                  <SymbolView
                    name="text.bubble"
                    size={13}
                    tintColorClassName="accent-primary-text"
                  />
                  <Text
                    textRole="caption"
                    numberOfLines={1}
                    className="max-w-[200px] font-t3-medium text-foreground"
                  >
                    {starter.label}
                  </Text>
                </Pressable>
              ))}
            </DrawerSafeHorizontalScrollView>
          ) : null}

          {showSelectedStrip ? (
            <DrawerSafeHorizontalScrollView
              keyboardShouldPersistTaps="always"
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={{ alignItems: "center", gap: 6, paddingHorizontal: 4 }}
            >
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t(
                  "Select projects or collaboration targets",
                  "选择项目或协作对象",
                )}
                disabled={props.disabled}
                onPress={() => openPicker("projects")}
                className={cn(
                  "min-h-8 flex-row items-center gap-1 rounded-full border border-primary bg-primary/12 px-2.5 py-1 active:opacity-75",
                  props.disabled && "opacity-45",
                )}
              >
                <Text textRole="caption" className="font-t3-bold text-primary-text">
                  {pickerBadgeText}
                </Text>
                <SymbolView
                  name="chevron.down"
                  size={10}
                  tintColorClassName="accent-primary-text"
                />
              </Pressable>

              {selectedProjectNames.map((projectName) => (
                <Pressable
                  key={`selected:${projectName.toLowerCase()}`}
                  accessibilityRole="button"
                  accessibilityLabel={t("Remove @{name}", "移除 @{name}").replace(
                    "{name}",
                    projectName,
                  )}
                  disabled={props.disabled}
                  onPress={() => handleToggleProject(projectName)}
                  className={cn(
                    "min-h-8 flex-row items-center gap-1 rounded-full bg-primary px-2.5 py-1 active:opacity-80",
                    props.disabled && "opacity-45",
                  )}
                >
                  <Text
                    textRole="caption"
                    numberOfLines={1}
                    className="max-w-[140px] font-t3-medium text-primary-foreground"
                  >
                    {`@${projectName}`}
                  </Text>
                  <SymbolView
                    name="xmark"
                    size={11}
                    tintColorClassName="accent-primary-foreground"
                  />
                </Pressable>
              ))}
            </DrawerSafeHorizontalScrollView>
          ) : null}
        </View>
      ) : null}

      <Modal
        visible={pickerVisible}
        animationType="slide"
        presentationStyle="pageSheet"
        onRequestClose={() => setPickerVisible(false)}
      >
        {pickerVisible ? (
          <MentionPickerModalContent
            environmentId={props.environmentId}
            threadKey={threadKey}
            initialTab={initialPickerTab}
            isBotMode={isBotMode}
            disabled={props.disabled}
            resolvedBot={resolvedBot}
            selectedProjectNames={selectedProjectNames}
            partitionedManaged={partitionedManaged}
            partitionedUnmanaged={partitionedUnmanaged}
            isLoadingProjects={projectsLoader.isLoading || (isBotMode && isLoadingManagedProjects)}
            bots={snapshot.bots}
            schedules={snapshot.schedules}
            refreshMentionSnapshot={snapshot.silentRefresh}
            onToggleProject={handleToggleProject}
            onInsertPrompt={props.onInsertPrompt}
            onClose={() => setPickerVisible(false)}
          />
        ) : null}
      </Modal>
    </>
  );
}

function MentionPickerModalContent(props: {
  readonly environmentId: EnvironmentId;
  readonly threadKey: string;
  readonly initialTab: MentionPickerTab;
  readonly isBotMode: boolean;
  readonly disabled?: boolean | undefined;
  readonly resolvedBot: BotRosterItem | null;
  readonly selectedProjectNames: ReadonlyArray<string>;
  readonly partitionedManaged: ReadonlyArray<ProjectInstance>;
  readonly partitionedUnmanaged: ReadonlyArray<ProjectInstance>;
  readonly isLoadingProjects: boolean;
  readonly bots: ReadonlyArray<BotRosterItem>;
  readonly schedules: ReadonlyArray<Schedule>;
  readonly refreshMentionSnapshot: (options?: {
    readonly maxAgeMs?: number | undefined;
  }) => Promise<void>;
  readonly onToggleProject: (projectName: string) => void;
  readonly onInsertPrompt: (prompt: string) => void;
  readonly onClose: () => void;
}) {
  const t = useBotvisMobileText();
  const {
    environmentId,
    threadKey,
    isBotMode,
    resolvedBot,
    selectedProjectNames,
    partitionedManaged,
    partitionedUnmanaged,
    isLoadingProjects,
    bots,
    schedules,
    refreshMentionSnapshot,
    onToggleProject,
    onInsertPrompt,
    onClose,
  } = props;
  const draft = useComposerDraft(threadKey);
  const allWorkspaceProjects = useProjects();
  const workspaceProjectByRoot = useMemo(() => {
    const map = new Map<
      string,
      {
        readonly workspaceRoot: string;
        readonly faviconPath?: string | null | undefined;
        readonly projectIcon?: ProjectIconOverride | null | undefined;
      }
    >();
    for (const wp of allWorkspaceProjects) {
      if (wp.environmentId !== environmentId) continue;
      const key = normalizeProjectRootPath(wp.workspaceRoot);
      if (key) map.set(key, wp);
    }
    return map;
  }, [allWorkspaceProjects, environmentId]);
  const resolveWorkspaceProjectMeta = (project: ProjectInstance) =>
    workspaceProjectByRoot.get(normalizeProjectRootPath(project.workspaceRoot)) ??
    workspaceProjectByRoot.get(normalizeProjectRootPath(project.realPath)) ??
    null;

  const [activeTab, setActiveTab] = useState<MentionPickerTab>(
    !isBotMode && props.initialTab === "schedules" ? "projects" : props.initialTab,
  );
  const effectiveActiveTab: MentionPickerTab =
    !isBotMode && activeTab === "schedules" ? "projects" : activeTab;
  const [pickerQuery, setPickerQuery] = useState("");
  const searchInputRef = useRef<TextInputInstance>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- refresh Botvis bots/projects/schedules whenever the mobile @ mention picker opens
  useEffect(() => {
    void refreshMentionSnapshot({ maxAgeMs: 1_000 });
  }, [refreshMentionSnapshot]);

  const selectedNameKeys = useMemo(
    () => new Set(selectedProjectNames.map((name) => name.trim().toLowerCase())),
    [selectedProjectNames],
  );

  const filteredManagedProjects = useMemo(
    () => filterProjectsByQuery(partitionedManaged, pickerQuery),
    [partitionedManaged, pickerQuery],
  );
  const filteredUnmanagedProjects = useMemo(
    () => filterProjectsByQuery(partitionedUnmanaged, pickerQuery),
    [partitionedUnmanaged, pickerQuery],
  );
  const mentionableEnvironments = useMentionableEnvironments();
  const remoteComputers = useMemo(
    () => mentionableEnvironments.filter((env) => env.environmentId !== environmentId),
    [mentionableEnvironments, environmentId],
  );
  const filteredRemoteComputers = useMemo(() => {
    const q = pickerQuery.trim().toLowerCase();
    if (!q) return remoteComputers;
    return remoteComputers.filter(
      (env) =>
        env.label.toLowerCase().includes(q) || String(env.environmentId).toLowerCase().includes(q),
    );
  }, [pickerQuery, remoteComputers]);
  const filteredBots = useMemo(
    () =>
      filterBotsByQuery(bots, pickerQuery, {
        excludeBotId: resolvedBot?.id ?? null,
      }),
    [pickerQuery, resolvedBot?.id, bots],
  );
  const filteredSchedules = useMemo(
    () =>
      filterSchedulesByQuery(schedules, pickerQuery, {
        currentBotId: resolvedBot?.id ?? null,
      }),
    [pickerQuery, resolvedBot?.id, schedules],
  );

  const handleSelectInlineMention = (targetName: string) => {
    if (props.disabled) return;
    void Haptics.selectionAsync();
    const nextPrompt = addInlineMention(draft.text, targetName);
    onInsertPrompt(nextPrompt);
    onClose();
  };

  const handleSelectRemoteComputer = (computer: ComposerEnvironmentCandidate) => {
    if (props.disabled) return;
    void Haptics.selectionAsync();
    const record = environmentComposerContext(computer.environmentId, computer.label);
    const currentDraft = getComposerDraftSnapshot(threadKey);
    const existing = currentDraft.context?.records ?? [];
    const alreadyAttached = existing.some((entry) => entry.contextId === record.contextId);
    if (!alreadyAttached && existing.length < COMPOSER_CONTEXT_MAX_RECORDS) {
      setComposerDraftContext(threadKey, {
        version: 1,
        records: [...existing, record],
      });
    }
    const refToken = formatComposerContextReference(record);
    const trimmed = currentDraft.text.trimEnd();
    const nextPrompt = trimmed.length === 0 ? `${refToken} ` : `${trimmed} ${refToken} `;
    onInsertPrompt(nextPrompt);
    onClose();
  };

  const handleSelectAllManaged = () => {
    void Haptics.selectionAsync();
    setSelectedProjectMentions(
      threadKey,
      partitionedManaged.map((project) => project.name),
    );
  };

  const handleClearProjects = () => {
    void Haptics.selectionAsync();
    clearSelectedProjectMentions(threadKey);
  };

  const hasAnyProjects = partitionedManaged.length > 0 || partitionedUnmanaged.length > 0;

  return (
    <SafeAreaProvider style={{ flex: 1 }}>
      <View className="flex-1 bg-sheet">
        <SafeAreaView style={{ flex: 1 }} edges={["top", "bottom", "left", "right"]}>
          <SheetHeader
            presentation="inline"
            title={t("@Projects & Collaboration", "@项目 / 协作")}
            subtitle={resolvedBot?.name}
            onClose={onClose}
            confirm={{
              label: t("Done", "完成"),
              onPress: onClose,
            }}
          />

          <View className="gap-3 px-4 pb-3">
            <SegmentedControl<MentionPickerTab>
              variant="card"
              selected={effectiveActiveTab}
              onSelect={(tab) => {
                void Haptics.selectionAsync();
                setActiveTab(tab);
              }}
              options={[
                { value: "projects", label: t("Projects", "项目") },
                { value: "bots", label: t("Bots", "Bot") },
                { value: "computers", label: t("Computers", "远程电脑") },
                ...(isBotMode
                  ? [{ value: "schedules" as const, label: t("Schedules", "定时") }]
                  : []),
              ]}
            />

            <View className="flex-row items-center">
              <SearchField
                autoFocus={false}
                inputRef={searchInputRef}
                value={pickerQuery}
                onChangeText={setPickerQuery}
                placeholder={
                  effectiveActiveTab === "projects"
                    ? t("Search projects, paths, or tags", "搜索项目、路径或技术栈")
                    : effectiveActiveTab === "bots"
                      ? t("Search Bots by name or role", "搜索 Bot 名称或角色")
                      : effectiveActiveTab === "computers"
                        ? t("Search connected remote computers", "搜索已连接的远程电脑")
                        : t("Search schedules or cron", "搜索定时任务或 Cron")
                }
                accessibilityLabel={t("Search mentions", "搜索可提及对象")}
                clearAccessibilityLabel={t("Clear search", "清空搜索")}
              />
            </View>

            {effectiveActiveTab === "projects" && hasAnyProjects ? (
              <View className="flex-row items-center justify-between">
                <Text textRole="caption" className="text-foreground-muted">
                  {selectedProjectNames.length > 0
                    ? t("{count} selected", "已选 {count} 个项目").replace(
                        "{count}",
                        String(selectedProjectNames.length),
                      )
                    : t("Tap projects to attach @mentions", "点击项目即可附带 @项目")}
                </Text>
                <View className="flex-row items-center gap-2">
                  {isBotMode && partitionedManaged.length > 0 ? (
                    <ActionPillButton
                      tone="secondary"
                      label={t("Select managed", "全选管辖项目")}
                      onPress={handleSelectAllManaged}
                    />
                  ) : null}
                  {selectedProjectNames.length > 0 ? (
                    <ActionPillButton
                      tone="secondary"
                      label={t("Clear", "清空")}
                      onPress={handleClearProjects}
                    />
                  ) : null}
                </View>
              </View>
            ) : null}
          </View>

          <ScrollView
            className="flex-1"
            keyboardShouldPersistTaps="handled"
            contentContainerClassName="gap-2.5 px-4 pb-8 pt-1"
          >
            {effectiveActiveTab === "projects" ? (
              filteredManagedProjects.length === 0 && filteredUnmanagedProjects.length === 0 ? (
                isLoadingProjects ? (
                  <View className="items-center justify-center gap-2 py-12">
                    <AppActivityIndicator size="small" />
                    <Text textRole="caption" className="text-foreground-muted">
                      {t("Loading projects…", "正在加载项目…")}
                    </Text>
                  </View>
                ) : (
                  <EmptyState
                    title={t("No matching projects", "未找到匹配项目")}
                    detail={t(
                      "Try a different search keyword or sync workspace projects.",
                      "请尝试其他搜索关键词或先同步工作区项目。",
                    )}
                  />
                )
              ) : (
                <>
                  {filteredManagedProjects.map((project) => {
                    const meta = resolveWorkspaceProjectMeta(project);
                    return (
                      <PickerProjectRow
                        key={project.id}
                        environmentId={environmentId}
                        project={project}
                        workspaceRoot={meta?.workspaceRoot}
                        faviconPath={meta?.faviconPath}
                        projectIcon={meta?.projectIcon}
                        managed
                        selected={selectedNameKeys.has(project.name.trim().toLowerCase())}
                        onToggle={() => onToggleProject(project.name)}
                      />
                    );
                  })}

                  {filteredUnmanagedProjects.length > 0 ? (
                    <>
                      <Text textRole="caption" className="pt-2 font-t3-bold text-foreground-muted">
                        {t("Other Workspace Projects", "其他工作区项目")}
                      </Text>
                      {filteredUnmanagedProjects.map((project) => {
                        const meta = resolveWorkspaceProjectMeta(project);
                        return (
                          <PickerProjectRow
                            key={project.id}
                            environmentId={environmentId}
                            project={project}
                            workspaceRoot={meta?.workspaceRoot}
                            faviconPath={meta?.faviconPath}
                            projectIcon={meta?.projectIcon}
                            managed={false}
                            selected={selectedNameKeys.has(project.name.trim().toLowerCase())}
                            onToggle={() => onToggleProject(project.name)}
                          />
                        );
                      })}
                    </>
                  ) : null}
                </>
              )
            ) : effectiveActiveTab === "bots" ? (
              filteredBots.length === 0 ? (
                <EmptyState
                  title={t("No collaborator Bots found", "暂无匹配的协作 Bot")}
                  detail={t(
                    "Other enabled Bots on this host will appear here for @mentioning.",
                    "当前主机中已启用的其他 Bot 将显示在这里，点击即可在对话中 @ 协作。",
                  )}
                />
              ) : (
                filteredBots.map((bot) => (
                  <PickerBotRow
                    key={bot.id}
                    bot={bot}
                    mentioned={hasInlineMention(draft.text, bot.name)}
                    onSelect={() => handleSelectInlineMention(bot.name)}
                  />
                ))
              )
            ) : effectiveActiveTab === "computers" ? (
              filteredRemoteComputers.length === 0 ? (
                <EmptyState
                  title={t("No remote computers found", "暂无已连接的远程电脑")}
                  detail={t(
                    "Connect another computer in Settings to @mention it here.",
                    "在设置中添加并连接其他电脑后，可在此快速 @ 远程电脑。",
                  )}
                />
              ) : (
                filteredRemoteComputers.map((computer) => {
                  const record = environmentComposerContext(computer.environmentId, computer.label);
                  const attached = (draft.context?.records ?? []).some(
                    (entry) => entry.contextId === record.contextId,
                  );
                  return (
                    <Pressable
                      key={computer.environmentId}
                      accessibilityRole="button"
                      accessibilityLabel={`@${computer.label}`}
                      onPress={() => handleSelectRemoteComputer(computer)}
                      className={cn(
                        "flex-row items-center gap-3 rounded-2xl border p-3.5 active:opacity-80",
                        attached
                          ? "border-primary bg-primary/10"
                          : "border-border-subtle bg-grouped-card",
                      )}
                    >
                      <SymbolView
                        name={ENVIRONMENT_MACHINE_SYMBOLS[computer.machine]}
                        size={18}
                        tintColorClassName={attached ? "accent-primary-text" : "accent-icon-muted"}
                      />
                      <View className="min-w-0 flex-1 gap-0.5">
                        <Text
                          textRole="footnote"
                          numberOfLines={1}
                          className="font-t3-bold text-foreground"
                        >
                          {computer.label}
                        </Text>
                        <Text
                          textRole="caption"
                          numberOfLines={1}
                          className="text-foreground-muted"
                        >
                          {t("Remote computer", "远程电脑")}
                        </Text>
                      </View>
                      {attached ? (
                        <StatusPill
                          label={t("Added", "已附带")}
                          pillClassName="bg-primary/15"
                          textClassName="text-primary-text"
                        />
                      ) : null}
                    </Pressable>
                  );
                })
              )
            ) : filteredSchedules.owned.length === 0 && filteredSchedules.other.length === 0 ? (
              <EmptyState
                title={t("No matching schedules", "暂无匹配的定时任务")}
                detail={t(
                  "Schedules configured for your Bots can be referenced directly via @ScheduleName.",
                  "为 Bot 配置的定时任务会显示在这里，点击即可插入 @定时任务名称。",
                )}
              />
            ) : (
              <>
                {filteredSchedules.owned.map((schedule) => (
                  <PickerScheduleRow
                    key={schedule.id}
                    schedule={schedule}
                    owned
                    mentioned={hasInlineMention(draft.text, schedule.name)}
                    onSelect={() => handleSelectInlineMention(schedule.name)}
                  />
                ))}
                {filteredSchedules.other.length > 0 ? (
                  <>
                    <Text textRole="caption" className="pt-2 font-t3-bold text-foreground-muted">
                      {t("Other Bot Schedules", "其他 Bot 定时任务")}
                    </Text>
                    {filteredSchedules.other.map((schedule) => (
                      <PickerScheduleRow
                        key={schedule.id}
                        schedule={schedule}
                        owned={false}
                        mentioned={hasInlineMention(draft.text, schedule.name)}
                        onSelect={() => handleSelectInlineMention(schedule.name)}
                      />
                    ))}
                  </>
                ) : null}
              </>
            )}
          </ScrollView>
        </SafeAreaView>
      </View>
    </SafeAreaProvider>
  );
}
