import { useAtomValue } from "@effect/atom-react";
import { LegendList, type LegendListRef } from "@legendapp/list/react-native";
import { useNavigation } from "@react-navigation/native";
import { isScratchProject } from "@t3tools/client-runtime/state/projects";
import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/shell";
import * as Haptics from "expo-haptics";
import { useRef, useState } from "react";
import { Platform, Pressable, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { ProjectFavicon } from "../../components/ProjectFavicon";
import { StatusPill } from "../../components/StatusPill";
import { AppBar } from "../../components/ui/AppBar";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Chip } from "../../components/ui/Chip";
import { EmptyState } from "../../components/ui/EmptyState";
import { RefreshControl } from "../../components/ui/RefreshControl";
import { useBarOverlap } from "../../components/ui/useBarInset";
import { uuidv4 } from "../../lib/uuid";
import { NativeScrollView } from "../../native/NativeScrollViewMarker";
import { useNativeColumnLayoutMetrics } from "../../native/native-layout-metrics";
import { useProjects, useServerConfigs } from "../../state/entities";
import { steadyNavigationThreadShellsAtom } from "../../state/threads";
import { WorkspaceListHeader } from "../layout/workspace/WorkspaceListHeader";
import type { WorkspaceListHeaderProps } from "../layout/workspace/WorkspaceListHeader.types";
import {
  useWorkspaceTabScrollToTop,
  useWorkspaceTabs,
} from "../layout/workspace/WorkspaceTabsContext";
import { useSelectWorkspaceDetail } from "../layout/workspace/useSelectWorkspaceDetail";
import { useSelectWorkspaceTab } from "../layout/workspace/useSelectWorkspaceTab";
import { openSettings } from "../settings/settings-navigation";
import { ActionPillButton } from "./ActionPillButton";
import { BotsHeaderControls } from "./BotsHeaderControls";
import { SessionsViewModeToggle } from "./SessionsViewModeToggle";
import type { SessionsViewMode } from "./use-sessions-view-mode";
import {
  ProjectSessionsSheet,
  formatWorkspacePathTail,
  type ProjectSessionsSheetTarget,
} from "./ProjectSessionsSheet";
import { DemoConversationModal } from "./DemoConversationModal";
import { DemoFirstUseHero } from "./DemoFirstUseHero";
import { DemoModeBanner } from "./DemoModeBanner";
import {
  createDemoConversation,
  type DemoProjectSession,
  disableBotvisDemoMode,
  enableBotvisDemoMode,
  getDemoBots,
  getDemoProjects,
  getDemoProjectSessions,
  isBotvisDemoEnvironmentId,
  useDemoWorkspaceRevision,
} from "./demoWorkspace";
import { formatRelativeTime, useBotvisMobileLocale, useBotvisMobileText } from "./i18n";
import {
  isBotConversationThread,
  isInternalBotvisChatProject,
  normalizeProjectRootPath,
  selectCoreProjectTags,
} from "./projectIdentity";
import {
  buildProjectInlineSessionsSummary,
  resolveProjectSessionDotClassName,
  resolveProjectSessionTitlePresentation,
} from "./projectSessions.logic";
import {
  useBotvisWorkspaceSnapshot,
  useEnsureBotvisProjects,
  usePrimaryBotvisEnvironment,
} from "./state";
import type { ProjectInstance } from "./types";

type ProjectsFilterMode = "all" | "active" | "abnormal" | "running" | "unread";

interface ProjectCardEntry extends ProjectSessionsSheetTarget {
  readonly key: string;
  readonly tags: ReadonlyArray<string>;
  readonly inlineThreads: ReadonlyArray<EnvironmentThreadShell>;
  readonly abnormalCount: number;
  readonly unreadCount: number;
  readonly hiddenPriorityCount: number;
  readonly hasMoreSessions: boolean;
  readonly latestThread: EnvironmentThreadShell | null;
  readonly latestUpdatedMs: number;
}

function parseMs(iso: string | null | undefined): number {
  if (!iso) return 0;
  const parsed = Date.parse(iso);
  return Number.isFinite(parsed) ? parsed : 0;
}

function buildProjectCardEntries(input: {
  readonly workspaceProjects: ReadonlyArray<EnvironmentProject>;
  readonly botvisProjects: ReadonlyArray<ProjectInstance>;
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly scratchRootsByEnv: ReadonlyMap<string, string | undefined>;
  readonly primaryEnvId: string | null;
}): ProjectCardEntry[] {
  const botvisById = new Map<string, ProjectInstance>();
  const botvisByPath = new Map<string, ProjectInstance>();
  for (const bp of input.botvisProjects) {
    if (isInternalBotvisChatProject(bp)) continue;
    botvisById.set(bp.id, bp);
    const rootKey = normalizeProjectRootPath(bp.workspaceRoot);
    if (rootKey) botvisByPath.set(rootKey, bp);
    const realKey = normalizeProjectRootPath(bp.realPath);
    if (realKey) botvisByPath.set(realKey, bp);
  }

  const visibleThreads = input.threads.filter(
    (thread) =>
      thread.deletedAt === null && thread.archivedAt === null && !isBotConversationThread(thread),
  );

  const entries: ProjectCardEntry[] = [];
  for (const project of input.workspaceProjects) {
    if (input.primaryEnvId !== null && project.environmentId !== input.primaryEnvId) continue;
    const scratchRoot = input.scratchRootsByEnv.get(project.environmentId);
    if (isScratchProject(project, scratchRoot)) continue;
    if (
      isInternalBotvisChatProject({
        id: project.id,
        title: project.title,
        workspaceRoot: project.workspaceRoot,
      })
    ) {
      continue;
    }

    const normalizedPath = normalizeProjectRootPath(project.workspaceRoot);
    const botvisProject =
      (input.primaryEnvId === null || project.environmentId === input.primaryEnvId
        ? botvisById.get(project.id)
        : undefined) ??
      (normalizedPath ? botvisByPath.get(normalizedPath) : undefined) ??
      null;

    const matchingThreads = visibleThreads.filter(
      (thread) =>
        thread.environmentId === project.environmentId &&
        (thread.projectId === project.id ||
          (thread.linkedProjectIds?.includes(project.id) ?? false)),
    );

    const summary = buildProjectInlineSessionsSummary(matchingThreads);

    let latestThread: EnvironmentThreadShell | null = null;
    let latestThreadMs = 0;
    for (const thread of summary.sortedThreads) {
      const updatedMs = parseMs(thread.updatedAt);
      if (latestThread === null || updatedMs > latestThreadMs) {
        latestThread = thread;
        latestThreadMs = updatedMs;
      }
    }

    const tags = botvisProject ? selectCoreProjectTags(botvisProject, 3) : [];
    const latestUpdatedMs = Math.max(
      latestThreadMs,
      parseMs(project.updatedAt ?? project.createdAt),
    );

    entries.push({
      key: `${project.environmentId}:${project.id}`,
      project,
      botvisProject,
      threads: summary.sortedThreads,
      inlineThreads: summary.inlineThreads,
      activeCount: summary.activeCount,
      abnormalCount: summary.abnormalCount,
      unreadCount: summary.unreadCount,
      priorityCount: summary.priorityCount,
      hiddenPriorityCount: summary.hiddenPriorityCount,
      hasMoreSessions: summary.hasMoreSessions,
      tags,
      latestThread,
      latestUpdatedMs,
    });
  }

  return entries.sort((left, right) => {
    if (left.priorityCount > 0 !== right.priorityCount > 0) {
      return left.priorityCount > 0 ? -1 : 1;
    }
    if (left.activeCount !== right.activeCount) {
      return right.activeCount - left.activeCount;
    }
    if (left.priorityCount !== right.priorityCount) {
      return right.priorityCount - left.priorityCount;
    }
    if (left.latestUpdatedMs !== right.latestUpdatedMs) {
      return right.latestUpdatedMs - left.latestUpdatedMs;
    }
    return left.project.title.localeCompare(right.project.title);
  });
}

export function ProjectsTabScreen(
  props: {
    readonly sidebar?: WorkspaceListHeaderProps["sidebar"];
    readonly hostTab?: "projects" | "threads";
    readonly viewMode?: SessionsViewMode;
    readonly onChangeViewMode?: (mode: SessionsViewMode) => void;
  } = {},
) {
  const hostTab = props.hostTab ?? "projects";
  const t = useBotvisMobileText();
  const locale = useBotvisMobileLocale();
  const navigation = useNavigation();
  const workspace = useWorkspaceTabs();
  const selectDetail = useSelectWorkspaceDetail();
  const selectTab = useSelectWorkspaceTab();
  const insets = useSafeAreaInsets();
  const barOverlap = useBarOverlap();
  const columnSafeBottom = useNativeColumnLayoutMetrics()?.safeArea.bottom;
  const bottomSafeArea =
    Platform.OS === "ios" ? (columnSafeBottom ?? insets.bottom) : insets.bottom;

  const workspaceProjects = useProjects();
  const serverConfigs = useServerConfigs();
  const allThreads = useAtomValue(steadyNavigationThreadShellsAtom);
  const primaryEnv = usePrimaryBotvisEnvironment();
  const snapshot = useBotvisWorkspaceSnapshot(primaryEnv.environmentId);
  const isDemoMode = isBotvisDemoEnvironmentId(primaryEnv.environmentId);
  const demoRevision = useDemoWorkspaceRevision();

  const [localSearchQuery, setLocalSearchQuery] = useState("");
  const [filterMode, setFilterMode] = useState<ProjectsFilterMode>("all");
  const projectsLoader = useEnsureBotvisProjects(primaryEnv.environmentId, filterMode === "all", {
    maxAgeMs: 5 * 60_000,
  });
  const [selectedProjectKey, setSelectedProjectKey] = useState<string | null>(null);
  const [demoModalSession, setDemoModalSession] = useState<{
    readonly botId: string;
    readonly botAvatar?: string | null | undefined;
    readonly botName: string;
    readonly conversationId: string;
    readonly subtitle: string;
  } | null>(null);
  const listRef = useRef<LegendListRef>(null);
  useWorkspaceTabScrollToTop(hostTab, () => {
    void listRef.current?.scrollToOffset({ offset: 0, animated: true });
  });

  const searchQuery =
    Platform.OS === "android"
      ? localSearchQuery
      : (workspace?.state.tabs[hostTab].query ?? localSearchQuery);
  const setSearchQuery = (query: string) => {
    if (Platform.OS !== "android" && workspace) {
      workspace.dispatch({ type: "query", query, tab: hostTab });
    } else {
      setLocalSearchQuery(query);
    }
  };

  const scratchRootsByEnv = new Map<string, string | undefined>();
  for (const [envId, config] of serverConfigs.entries()) {
    scratchRootsByEnv.set(String(envId), config.scratchWorkspaceRoot);
  }

  const allEntries = buildProjectCardEntries({
    workspaceProjects,
    botvisProjects: snapshot.projects,
    threads: allThreads,
    scratchRootsByEnv,
    primaryEnvId: primaryEnv.environmentId,
  });

  const normalizedQuery = searchQuery.trim().toLowerCase();
  const filteredEntries = allEntries.filter((entry) => {
    if (filterMode === "active" && entry.priorityCount === 0) return false;
    if (filterMode === "abnormal" && entry.abnormalCount === 0) return false;
    if (filterMode === "running" && entry.activeCount === 0) return false;
    if (filterMode === "unread" && entry.unreadCount === 0) return false;
    if (!normalizedQuery) return true;
    const title = entry.project.title.toLowerCase();
    const dirName = (
      entry.project.workspaceRoot
        .trim()
        .replace(/[\\/]+$/, "")
        .split(/[\\/]+/)
        .filter(Boolean)
        .at(-1) ?? ""
    ).toLowerCase();
    const tagsMatch = entry.tags.some((tag) => {
      const lowerTag = tag.toLowerCase();
      return (
        lowerTag.startsWith(normalizedQuery) ||
        lowerTag.split(/[\s_-]+/u).some((word) => word.startsWith(normalizedQuery))
      );
    });
    const sessionMatch = entry.threads.some((thread) =>
      thread.title.toLowerCase().includes(normalizedQuery),
    );
    return (
      title.includes(normalizedQuery) ||
      dirName.includes(normalizedQuery) ||
      tagsMatch ||
      sessionMatch
    );
  });

  const activeProjectsCount = allEntries.filter((entry) => entry.priorityCount > 0).length;
  const totalActiveSessions = allEntries.reduce((sum, entry) => sum + entry.activeCount, 0);
  const totalAbnormalSessions = allEntries.reduce((sum, entry) => sum + entry.abnormalCount, 0);
  const totalUnreadSessions = allEntries.reduce((sum, entry) => sum + entry.unreadCount, 0);
  const selectedTarget =
    selectedProjectKey === null
      ? null
      : (allEntries.find((entry) => entry.key === selectedProjectKey) ?? null);
  const openEnvironments = () => openSettings(navigation, "SettingsEnvironments");

  const startNewSessionInProject = (project: EnvironmentProject) => {
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
    setSelectedProjectKey(null);
    selectDetail({
      name: "Thread",
      params: {
        draft: {
          requestId: uuidv4(),
          environmentId: String(project.environmentId),
          projectId: String(project.id),
        },
      },
    });
  };

  const openProjectThread = (thread: EnvironmentThreadShell) => {
    void Haptics.selectionAsync().catch(() => {});
    setSelectedProjectKey(null);
    selectDetail({
      name: "Thread",
      params: {
        environmentId: String(thread.environmentId),
        threadId: String(thread.id),
      },
    });
  };

  if (isDemoMode) {
    const demoProjects = getDemoProjects();
    const demoBots = demoRevision >= 0 ? getDemoBots() : [];
    const demoBotById = new Map(demoBots.map((bot) => [bot.id, bot]));
    const demoSessionsAll = demoRevision >= 0 ? getDemoProjectSessions() : [];

    const openDemoSession = (project: ProjectInstance, session: DemoProjectSession) => {
      void Haptics.selectionAsync().catch(() => {});
      const bot = demoBotById.get(session.botId) ?? demoBots[0];
      setDemoModalSession({
        botId: bot?.id ?? session.botId,
        botAvatar: bot?.avatar,
        botName: bot?.name ?? "Botvis",
        conversationId: session.conversationId,
        subtitle: `${project.name} · ${session.branch}`,
      });
    };

    const startNewDemoProjectSession = (project: ProjectInstance) => {
      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
      const created = createDemoConversation({
        botId: "demo-bot-botvis",
        projectId: project.id,
      });
      const bot = demoBotById.get("demo-bot-botvis") ?? demoBots[0];
      setDemoModalSession({
        botId: bot?.id ?? "demo-bot-botvis",
        botAvatar: bot?.avatar,
        botName: bot?.name ?? "Botvis",
        conversationId: created.id,
        subtitle: `${project.name} · ${project.defaultBranch ?? "main"}`,
      });
    };

    const demoEntries = demoProjects.map((project) => {
      const sessions = demoSessionsAll.filter((session) => session.projectId === project.id);
      const activeCount = sessions.filter((s) => s.status === "running").length;
      const abnormalCount = sessions.filter((s) => s.status === "attention").length;
      const unreadCount = sessions.filter((s) => s.status === "unread").length;
      const priorityCount = activeCount + abnormalCount + unreadCount;
      const tags = selectCoreProjectTags(project, 3);
      return {
        project,
        sessions,
        activeCount,
        abnormalCount,
        unreadCount,
        priorityCount,
        tags,
      };
    });

    const filteredDemoEntries = demoEntries.filter((entry) => {
      if (filterMode === "active" && entry.priorityCount === 0) return false;
      if (filterMode === "abnormal" && entry.abnormalCount === 0) return false;
      if (filterMode === "running" && entry.activeCount === 0) return false;
      if (filterMode === "unread" && entry.unreadCount === 0) return false;
      if (!normalizedQuery) return true;
      return (
        entry.project.name.toLowerCase().includes(normalizedQuery) ||
        entry.tags.some((tag) => tag.toLowerCase().includes(normalizedQuery)) ||
        entry.sessions.some(
          (session) =>
            session.title.toLowerCase().includes(normalizedQuery) ||
            session.branch.toLowerCase().includes(normalizedQuery),
        )
      );
    });

    const demoActiveProjects = demoEntries.filter((e) => e.priorityCount > 0).length;
    const demoRunningTotal = demoEntries.reduce((sum, e) => sum + e.activeCount, 0);
    const demoAbnormalTotal = demoEntries.reduce((sum, e) => sum + e.abnormalCount, 0);
    const demoUnreadTotal = demoEntries.reduce((sum, e) => sum + e.unreadCount, 0);

    return (
      <View className="flex-1 bg-screen">
        {Platform.OS === "android" ? (
          <AppBar
            title={t("Botvis, Projects", "Botvis, 项目")}
            titleContent={
              <BotsHeaderControls mode="projects" onOpenEnvironments={openEnvironments} />
            }
            search={{
              value: searchQuery,
              onChangeText: setSearchQuery,
              placeholder: t("Search projects", "搜索项目"),
              accessibilityLabel: t("Search projects", "搜索项目"),
            }}
          />
        ) : (
          <WorkspaceListHeader
            accessibilityLabel={t("Botvis, Projects", "Botvis, 项目")}
            tab={hostTab}
            onOpenEnvironments={openEnvironments}
            onOpenSettings={workspace ? () => selectTab("settings") : undefined}
            sidebar={props.sidebar}
            search={{
              value: searchQuery,
              onChangeText: setSearchQuery,
              placeholder: t("Search projects", "搜索项目"),
              accessibilityLabel: t("Search projects", "搜索项目"),
            }}
            filter={{
              customized: filterMode !== "all",
              items: [
                {
                  id: "all",
                  title: t("All projects", "全部项目"),
                  selected: filterMode === "all",
                  onPress: () => setFilterMode("all"),
                },
                {
                  id: "active",
                  title: t("Active / Unread / Alert", "运行中 / 未读 / 异常"),
                  selected: filterMode === "active",
                  onPress: () => setFilterMode("active"),
                },
              ],
            }}
          />
        )}

        <View
          style={{ paddingTop: barOverlap + 10 }}
          className="border-b border-border-subtle bg-screen px-3.5 pb-2"
        >
          <View className="flex-row flex-wrap items-center justify-between gap-1.5">
            <View className="max-w-full flex-row flex-wrap items-center gap-2">
              {props.viewMode && props.onChangeViewMode ? (
                <SessionsViewModeToggle value={props.viewMode} onChange={props.onChangeViewMode} />
              ) : null}
              <View className="flex-row flex-wrap items-center gap-1">
                <Chip
                  variant="neutral"
                  label={t(`All (${demoEntries.length})`, `全部项目 ${demoEntries.length}`)}
                  selected={filterMode === "all"}
                  onPress={() => {
                    void Haptics.selectionAsync().catch(() => {});
                    setFilterMode("all");
                  }}
                />
                <Chip
                  variant="neutral"
                  label={t(`Active ${demoActiveProjects}`, `有动态 ${demoActiveProjects}`)}
                  selected={filterMode === "active"}
                  onPress={() => {
                    void Haptics.selectionAsync().catch(() => {});
                    setFilterMode("active");
                  }}
                />
              </View>
            </View>
            {demoAbnormalTotal > 0 || demoRunningTotal > 0 || demoUnreadTotal > 0 ? (
              <View className="flex-row flex-wrap items-center gap-1.5">
                {demoAbnormalTotal > 0 || filterMode === "abnormal" ? (
                  <StatusPill
                    size="compact"
                    dotClassName="bg-adaptive-amber-700-400"
                    label={t(`Alert ${demoAbnormalTotal}`, `待处理 ${demoAbnormalTotal}`)}
                    pillClassName="bg-adaptive-amber-500-a12-a16"
                    textClassName="text-adaptive-amber-700-300"
                    selected={filterMode === "abnormal"}
                    selectedClassName="border border-adaptive-amber-700-400"
                    onPress={() => {
                      void Haptics.selectionAsync().catch(() => {});
                      setFilterMode((c) => (c === "abnormal" ? "all" : "abnormal"));
                    }}
                  />
                ) : null}
                {demoRunningTotal > 0 || filterMode === "running" ? (
                  <StatusPill
                    size="compact"
                    dotClassName="bg-adaptive-sky-600-400"
                    label={t(`Running ${demoRunningTotal}`, `运行中 ${demoRunningTotal}`)}
                    pillClassName="bg-adaptive-sky-500-a12-a16"
                    textClassName="text-adaptive-sky-700-300"
                    selected={filterMode === "running"}
                    selectedClassName="border border-adaptive-sky-600-400"
                    onPress={() => {
                      void Haptics.selectionAsync().catch(() => {});
                      setFilterMode((c) => (c === "running" ? "all" : "running"));
                    }}
                  />
                ) : null}
                {demoUnreadTotal > 0 || filterMode === "unread" ? (
                  <StatusPill
                    size="compact"
                    dotClassName="bg-adaptive-emerald-600-400"
                    label={t(`Unread ${demoUnreadTotal}`, `未读 ${demoUnreadTotal}`)}
                    pillClassName="bg-adaptive-emerald-500-a12-a16"
                    textClassName="text-adaptive-emerald-700-300"
                    selected={filterMode === "unread"}
                    selectedClassName="border border-adaptive-emerald-600-400"
                    onPress={() => {
                      void Haptics.selectionAsync().catch(() => {});
                      setFilterMode((c) => (c === "unread" ? "all" : "unread"));
                    }}
                  />
                ) : null}
              </View>
            ) : null}
          </View>
        </View>

        <LegendList
          ref={listRef}
          style={{ flex: 1 }}
          data={filteredDemoEntries}
          extraData={{ locale, filterMode, demoRevision }}
          keyExtractor={(item) => item.project.id}
          estimatedItemSize={152}
          recycleItems
          alwaysBounceVertical
          renderScrollComponent={NativeScrollView}
          contentInsetAdjustmentBehavior="never"
          contentContainerStyle={{
            paddingHorizontal: 14,
            paddingTop: 10,
            paddingBottom: Math.max(bottomSafeArea, workspace?.bottomClearance ?? 0) + 18,
          }}
          ListHeaderComponent={
            <DemoModeBanner
              className="mb-3 flex-row items-center justify-between gap-2 rounded-[16px] border border-border-subtle bg-card px-3 py-2"
              onConnectHost={() => openSettings(navigation, "SettingsEnvironmentNew")}
              onExitDemo={() => disableBotvisDemoMode()}
            />
          }
          renderItem={({ item }) => {
            const pathTail = formatWorkspacePathTail(item.project.workspaceRoot);
            const subtitleParts = [pathTail, ...item.tags].filter((part) => part.length > 0);
            const compactSubtitle = subtitleParts.join(" · ");
            const firstSession = item.sessions[0] ?? null;

            return (
              <View className="mb-3 overflow-hidden rounded-[18px] border border-border-subtle bg-card">
                <View className="flex-row items-center gap-2.5 px-3.5 py-3.5">
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={item.project.name}
                    onPress={() => {
                      if (firstSession) openDemoSession(item.project, firstSession);
                      else startNewDemoProjectSession(item.project);
                    }}
                    className="min-w-0 flex-1 flex-row items-center gap-2.5 active:opacity-75"
                  >
                    <View className="size-9 shrink-0 items-center justify-center rounded-xl bg-subtle">
                      <SymbolView
                        name="folder"
                        size={16}
                        tintColorClassName="accent-primary-text"
                      />
                    </View>
                    <View className="min-w-0 flex-1 gap-0.5">
                      <View className="flex-row items-center gap-1.5">
                        <Text
                          textRole="body"
                          className="shrink font-t3-bold text-foreground"
                          numberOfLines={1}
                        >
                          {item.project.name}
                        </Text>
                        {item.abnormalCount > 0 ? (
                          <View className="flex-row items-center gap-1 rounded-full bg-adaptive-amber-500-a12-a16 px-1.5 py-0.5">
                            <View className="size-1.5 rounded-full bg-adaptive-amber-700-400" />
                            <Text
                              textRole="micro"
                              className="font-t3-semibold text-adaptive-amber-700-300"
                            >
                              {item.abnormalCount}
                            </Text>
                          </View>
                        ) : null}
                        {item.activeCount > 0 ? (
                          <View className="flex-row items-center gap-1 rounded-full bg-adaptive-sky-500-a12-a16 px-1.5 py-0.5">
                            <View className="size-1.5 rounded-full bg-adaptive-sky-600-400" />
                            <Text
                              textRole="micro"
                              className="font-t3-semibold text-adaptive-sky-700-300"
                            >
                              {item.activeCount}
                            </Text>
                          </View>
                        ) : null}
                        {item.unreadCount > 0 ? (
                          <View className="flex-row items-center gap-1 rounded-full bg-adaptive-emerald-500-a12-a16 px-1.5 py-0.5">
                            <View className="size-1.5 rounded-full bg-adaptive-emerald-600-400" />
                            <Text
                              textRole="micro"
                              className="font-t3-semibold text-adaptive-emerald-700-300"
                            >
                              {item.unreadCount}
                            </Text>
                          </View>
                        ) : null}
                      </View>
                      {compactSubtitle.length > 0 ? (
                        <Text
                          className="font-mono text-2xs text-foreground-tertiary"
                          numberOfLines={1}
                        >
                          {compactSubtitle}
                        </Text>
                      ) : null}
                    </View>
                  </Pressable>

                  <ActionPillButton
                    tone="secondary"
                    size="sm"
                    icon="plus"
                    label={t("New", "新会话")}
                    accessibilityLabel={t(
                      `New session in ${item.project.name}`,
                      `在 ${item.project.name} 发起新会话`,
                    )}
                    onPress={() => startNewDemoProjectSession(item.project)}
                  />
                </View>

                {item.sessions.length > 0 ? (
                  <View className="border-t border-border-subtle bg-screen">
                    {item.sessions.map((session, idx) => {
                      const dotClassName =
                        session.status === "attention"
                          ? "bg-adaptive-amber-700-400"
                          : session.status === "running"
                            ? "bg-adaptive-sky-600-400"
                            : session.status === "unread"
                              ? "bg-adaptive-emerald-600-400"
                              : "bg-foreground-tertiary";
                      const isLast = idx === item.sessions.length - 1;
                      return (
                        <Pressable
                          key={session.id}
                          accessibilityRole="button"
                          accessibilityLabel={session.title}
                          onPress={() => openDemoSession(item.project, session)}
                          className={`min-h-[44px] flex-row items-center gap-2.5 px-3.5 py-2.5 active:bg-subtle/70 ${
                            isLast ? "" : "border-b border-border-subtle"
                          }`}
                        >
                          <View className={`size-1.5 shrink-0 rounded-full ${dotClassName}`} />
                          <View className="min-w-0 flex-1 gap-0.5">
                            <Text
                              textRole="footnote"
                              className={
                                session.status === "idle"
                                  ? "text-foreground-secondary"
                                  : "font-t3-medium text-foreground"
                              }
                              numberOfLines={1}
                            >
                              {session.title}
                            </Text>
                            <Text
                              className="font-mono text-2xs text-foreground-tertiary"
                              numberOfLines={1}
                            >
                              {session.branch}
                              {session.fileCount > 0
                                ? ` · ${t("{count} files", "{count} 文件").replace("{count}", String(session.fileCount))}`
                                : ""}
                            </Text>
                          </View>
                          <Text className="shrink-0 text-2xs tabular-nums text-foreground-tertiary">
                            {formatRelativeTime(session.updatedAt, locale)}
                          </Text>
                          <SymbolView
                            name="chevron.right"
                            size={10}
                            tintColorClassName="accent-chevron"
                            type="monochrome"
                          />
                        </Pressable>
                      );
                    })}
                  </View>
                ) : null}
              </View>
            );
          }}
          ListEmptyComponent={
            <View className="pt-8">
              <EmptyState
                variant="plain"
                title={t("No matching sample projects", "未找到匹配的示例项目")}
                detail={t(
                  "Switch back to All or clear the search filter.",
                  "可切回「全部项目」或清空搜索关键词。",
                )}
                actionLabel={
                  filterMode !== "all" ? t("Show all projects", "显示全部项目") : undefined
                }
                onAction={filterMode !== "all" ? () => setFilterMode("all") : undefined}
              />
            </View>
          }
        />

        <DemoConversationModal
          visible={demoModalSession !== null}
          botId={demoModalSession?.botId ?? null}
          botAvatar={demoModalSession?.botAvatar}
          conversationId={demoModalSession?.conversationId ?? null}
          title={demoModalSession?.botName ?? "Botvis"}
          subtitle={demoModalSession?.subtitle}
          onClose={() => setDemoModalSession(null)}
          onConnectHost={() => openSettings(navigation, "SettingsEnvironmentNew")}
        />
      </View>
    );
  }

  return (
    <View className="flex-1 bg-screen">
      {Platform.OS === "android" ? (
        <AppBar
          title={t("Botvis, Projects", "Botvis, 项目")}
          titleContent={
            <BotsHeaderControls mode="projects" onOpenEnvironments={openEnvironments} />
          }
          search={{
            value: searchQuery,
            onChangeText: setSearchQuery,
            placeholder: t("Search projects", "搜索项目"),
            accessibilityLabel: t("Search projects", "搜索项目"),
          }}
        />
      ) : (
        <WorkspaceListHeader
          accessibilityLabel={t("Botvis, Projects", "Botvis, 项目")}
          tab={hostTab}
          onOpenEnvironments={openEnvironments}
          onOpenSettings={workspace ? () => selectTab("settings") : undefined}
          sidebar={props.sidebar}
          search={{
            value: searchQuery,
            onChangeText: setSearchQuery,
            placeholder: t("Search projects", "搜索项目"),
            accessibilityLabel: t("Search projects", "搜索项目"),
          }}
          filter={{
            customized: filterMode !== "all",
            items: [
              {
                id: "all",
                title: t("All projects", "全部项目"),
                selected: filterMode === "all",
                onPress: () => setFilterMode("all"),
              },
              {
                id: "active",
                title: t("Active / Unread / Alert", "运行中 / 未读 / 异常"),
                selected: filterMode === "active",
                onPress: () => setFilterMode("active"),
              },
            ],
          }}
        />
      )}

      {/* Fixed filter & status toolbar pinned below the top header; only the list below scrolls. */}
      <View
        style={{ paddingTop: barOverlap + 10 }}
        className="border-b border-border-subtle bg-screen px-3.5 pb-2"
      >
        <View className="flex-row flex-wrap items-center justify-between gap-1.5">
          <View className="max-w-full flex-row flex-wrap items-center gap-2">
            {props.viewMode && props.onChangeViewMode ? (
              <SessionsViewModeToggle value={props.viewMode} onChange={props.onChangeViewMode} />
            ) : null}
            <View className="flex-row flex-wrap items-center gap-1">
              <Chip
                variant="neutral"
                label={t(`All (${allEntries.length})`, `全部项目 ${allEntries.length}`)}
                selected={filterMode === "all"}
                onPress={() => {
                  void Haptics.selectionAsync().catch(() => {});
                  setFilterMode("all");
                }}
              />
              <Chip
                variant="neutral"
                label={t(`Active ${activeProjectsCount}`, `有动态 ${activeProjectsCount}`)}
                selected={filterMode === "active"}
                onPress={() => {
                  void Haptics.selectionAsync().catch(() => {});
                  setFilterMode("active");
                }}
              />
            </View>
          </View>
          {totalAbnormalSessions > 0 ||
          totalActiveSessions > 0 ||
          totalUnreadSessions > 0 ||
          filterMode === "abnormal" ||
          filterMode === "running" ||
          filterMode === "unread" ? (
            <View className="flex-row flex-wrap items-center gap-1.5">
              {totalAbnormalSessions > 0 || filterMode === "abnormal" ? (
                <StatusPill
                  size="compact"
                  dotClassName="bg-adaptive-amber-700-400"
                  label={t(`Alert ${totalAbnormalSessions}`, `待处理 ${totalAbnormalSessions}`)}
                  pillClassName="bg-adaptive-amber-500-a12-a16"
                  textClassName="text-adaptive-amber-700-300"
                  selected={filterMode === "abnormal"}
                  selectedClassName="border border-adaptive-amber-700-400"
                  accessibilityHint={t("Filter projects needing attention", "切换仅看待处理项目")}
                  onPress={() => {
                    void Haptics.selectionAsync().catch(() => {});
                    setFilterMode((current) => (current === "abnormal" ? "all" : "abnormal"));
                  }}
                />
              ) : null}
              {totalActiveSessions > 0 || filterMode === "running" ? (
                <StatusPill
                  size="compact"
                  dotClassName="bg-adaptive-sky-600-400"
                  label={t(`Running ${totalActiveSessions}`, `运行中 ${totalActiveSessions}`)}
                  pillClassName="bg-adaptive-sky-500-a12-a16"
                  textClassName="text-adaptive-sky-700-300"
                  selected={filterMode === "running"}
                  selectedClassName="border border-adaptive-sky-600-400"
                  accessibilityHint={t(
                    "Filter projects with running sessions",
                    "切换仅看运行中项目",
                  )}
                  onPress={() => {
                    void Haptics.selectionAsync().catch(() => {});
                    setFilterMode((current) => (current === "running" ? "all" : "running"));
                  }}
                />
              ) : null}
              {totalUnreadSessions > 0 || filterMode === "unread" ? (
                <StatusPill
                  size="compact"
                  dotClassName="bg-adaptive-emerald-600-400"
                  label={t(`Unread ${totalUnreadSessions}`, `未读 ${totalUnreadSessions}`)}
                  pillClassName="bg-adaptive-emerald-500-a12-a16"
                  textClassName="text-adaptive-emerald-700-300"
                  selected={filterMode === "unread"}
                  selectedClassName="border border-adaptive-emerald-600-400"
                  accessibilityHint={t("Filter projects with unread sessions", "切换仅看未读项目")}
                  onPress={() => {
                    void Haptics.selectionAsync().catch(() => {});
                    setFilterMode((current) => (current === "unread" ? "all" : "unread"));
                  }}
                />
              ) : null}
            </View>
          ) : null}
        </View>
        {snapshot.error ? (
          <Text textRole="caption" className="mt-1.5 text-danger-foreground">
            {snapshot.error}
          </Text>
        ) : null}
      </View>

      <LegendList
        ref={listRef}
        style={{ flex: 1 }}
        data={filteredEntries}
        extraData={{ locale, filterMode, selectedProjectKey }}
        keyExtractor={(item) => item.key}
        estimatedItemSize={148}
        recycleItems
        alwaysBounceVertical
        renderScrollComponent={NativeScrollView}
        contentInsetAdjustmentBehavior="never"
        refreshControl={
          <RefreshControl
            refreshing={snapshot.isRefreshing || projectsLoader.isLoading}
            onRefresh={() =>
              void Promise.all([
                snapshot.refresh(),
                filterMode === "all" ? projectsLoader.refresh() : Promise.resolve(),
              ])
            }
          />
        }
        contentContainerStyle={{
          paddingHorizontal: 14,
          paddingTop: 12,
          paddingBottom: Math.max(bottomSafeArea, workspace?.bottomClearance ?? 0) + 16,
        }}
        keyboardDismissMode="on-drag"
        keyboardShouldPersistTaps="handled"
        renderItem={({ item }) => {
          const pathTail = formatWorkspacePathTail(item.project.workspaceRoot);
          const subtitleParts = [pathTail, ...item.tags].filter((part) => part.length > 0);
          const compactSubtitle = subtitleParts.join(" · ");
          const moreLabel =
            item.hiddenPriorityCount > 0
              ? t(
                  `More (+${item.hiddenPriorityCount} active · ${item.threads.length})`,
                  `查看全部（+${item.hiddenPriorityCount} 活跃 · 共 ${item.threads.length}）`,
                )
              : t(`View all`, `查看全部`);

          return (
            <View className="mb-3 overflow-hidden rounded-[18px] border border-border-subtle bg-card">
              <View className="flex-row items-center gap-2.5 px-3.5 py-3.5">
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={item.project.title}
                  onPress={() => {
                    void Haptics.selectionAsync().catch(() => {});
                    setSelectedProjectKey(item.key);
                  }}
                  className="min-w-0 flex-1 flex-row items-center gap-2.5 active:opacity-75"
                >
                  <ProjectFavicon
                    environmentId={item.project.environmentId}
                    size={34}
                    projectTitle={item.project.title}
                    workspaceRoot={item.project.workspaceRoot}
                    faviconPath={item.project.faviconPath}
                    projectIcon={item.project.projectIcon}
                  />
                  <View className="min-w-0 flex-1 gap-0.5">
                    <View className="flex-row items-center gap-1.5">
                      <Text
                        textRole="body"
                        className="shrink font-t3-bold text-foreground"
                        numberOfLines={1}
                      >
                        {item.project.title}
                      </Text>
                      {item.abnormalCount > 0 ? (
                        <View className="flex-row items-center gap-1 rounded-full bg-adaptive-amber-500-a12-a16 px-1.5 py-0.5">
                          <View className="size-1.5 rounded-full bg-adaptive-amber-700-400" />
                          <Text
                            textRole="micro"
                            className="font-t3-semibold text-adaptive-amber-700-300"
                          >
                            {item.abnormalCount}
                          </Text>
                        </View>
                      ) : null}
                      {item.activeCount > 0 ? (
                        <View className="flex-row items-center gap-1 rounded-full bg-adaptive-sky-500-a12-a16 px-1.5 py-0.5">
                          <View className="size-1.5 rounded-full bg-adaptive-sky-600-400" />
                          <Text
                            textRole="micro"
                            className="font-t3-semibold text-adaptive-sky-700-300"
                          >
                            {item.activeCount}
                          </Text>
                        </View>
                      ) : null}
                      {item.unreadCount > 0 ? (
                        <View className="flex-row items-center gap-1 rounded-full bg-adaptive-emerald-500-a12-a16 px-1.5 py-0.5">
                          <View className="size-1.5 rounded-full bg-adaptive-emerald-600-400" />
                          <Text
                            textRole="micro"
                            className="font-t3-semibold text-adaptive-emerald-700-300"
                          >
                            {item.unreadCount}
                          </Text>
                        </View>
                      ) : null}
                    </View>
                    {compactSubtitle.length > 0 ? (
                      <Text
                        className="font-mono text-2xs text-foreground-tertiary"
                        numberOfLines={1}
                      >
                        {compactSubtitle}
                      </Text>
                    ) : null}
                  </View>
                </Pressable>

                <ActionPillButton
                  tone="secondary"
                  size="sm"
                  icon="plus"
                  label={t("New", "新会话")}
                  accessibilityLabel={t(
                    `New session in ${item.project.title}`,
                    `在 ${item.project.title} 发起新会话`,
                  )}
                  onPress={() => startNewSessionInProject(item.project)}
                />
              </View>

              {item.inlineThreads.length > 0 ? (
                <View className="border-t border-border-subtle bg-screen">
                  {item.inlineThreads.map((thread, index) => {
                    const dotClassName = resolveProjectSessionDotClassName(thread);
                    const titlePresentation = resolveProjectSessionTitlePresentation(thread);
                    const isLast = index === item.inlineThreads.length - 1;
                    return (
                      <Pressable
                        key={`${thread.environmentId}:${thread.id}`}
                        accessibilityRole="button"
                        accessibilityLabel={thread.title || t("Untitled session", "未命名会话")}
                        onPress={() => openProjectThread(thread)}
                        className={`min-h-[44px] flex-row items-center gap-2.5 px-3.5 py-2.5 active:bg-subtle/70 ${
                          isLast ? "" : "border-b border-border-subtle"
                        }`}
                      >
                        <View className={`size-1.5 shrink-0 rounded-full ${dotClassName}`} />
                        <Text
                          textRole="footnote"
                          className={`min-w-0 flex-1 ${titlePresentation.bold ? "font-t3-medium" : ""} ${titlePresentation.colorClassName}`}
                          numberOfLines={1}
                        >
                          {thread.title || t("Untitled session", "未命名会话")}
                        </Text>
                        <Text className="shrink-0 text-2xs tabular-nums text-foreground-tertiary">
                          {formatRelativeTime(thread.updatedAt, locale)}
                        </Text>
                        <SymbolView
                          name="chevron.right"
                          size={10}
                          tintColorClassName="accent-chevron"
                          type="monochrome"
                        />
                      </Pressable>
                    );
                  })}
                </View>
              ) : null}

              {item.hasMoreSessions || item.inlineThreads.length === 0 ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={t(
                    `Open sessions for ${item.project.title}`,
                    `查看 ${item.project.title} 的会话列表`,
                  )}
                  onPress={() => {
                    void Haptics.selectionAsync().catch(() => {});
                    setSelectedProjectKey(item.key);
                  }}
                  className="min-h-[44px] flex-row items-center justify-between border-t border-border-subtle px-3.5 py-2 active:bg-subtle/60"
                >
                  <Text textRole="caption" className="text-foreground-tertiary">
                    {item.threads.length === 0
                      ? t("No sessions yet", "暂无会话")
                      : item.latestThread
                        ? `${t(`${item.threads.length} sessions`, `${item.threads.length} 个会话`)} · ${formatRelativeTime(item.latestThread.updatedAt, locale)}`
                        : t(`${item.threads.length} sessions`, `${item.threads.length} 个会话`)}
                  </Text>
                  {item.threads.length > 0 ? (
                    <View className="flex-row items-center gap-1">
                      <Text textRole="caption" className="font-t3-medium text-primary-text">
                        {moreLabel}
                      </Text>
                      <SymbolView
                        name="chevron.right"
                        size={11}
                        tintColorClassName="accent-chevron"
                        type="monochrome"
                      />
                    </View>
                  ) : null}
                </Pressable>
              ) : null}
            </View>
          );
        }}
        ListEmptyComponent={
          !primaryEnv.hasConnections ? (
            <DemoFirstUseHero
              tab="projects"
              onAddEnvironment={() => openSettings(navigation, "SettingsEnvironmentNew")}
              onExploreDemo={() => enableBotvisDemoMode()}
            />
          ) : (
            <View className="pt-8">
              <EmptyState
                variant="plain"
                title={
                  filterMode === "active"
                    ? t("No projects with active sessions", "暂无有动态会话的项目")
                    : normalizedQuery
                      ? t("No matching projects", "未找到匹配项目")
                      : t("No projects found", "暂无项目")
                }
                detail={
                  filterMode === "active"
                    ? t(
                        "Switch to All projects or start a new session from any project card.",
                        "可切换到「全部项目」，或在项目卡片中发起新会话。",
                      )
                    : normalizedQuery
                      ? t("Try another project name or tag.", "请尝试更换项目名称或技术栈关键词。")
                      : t(
                          "Projects synced from your connected environment will appear here.",
                          "连接环境同步后的项目会显示在这里。",
                        )
                }
                actionLabel={
                  filterMode === "active" ? t("Show all projects", "显示全部项目") : undefined
                }
                onAction={filterMode === "active" ? () => setFilterMode("all") : undefined}
              />
            </View>
          )
        }
      />

      <ProjectSessionsSheet
        target={selectedTarget}
        onClose={() => setSelectedProjectKey(null)}
        onSelectThread={openProjectThread}
        onStartNewSession={startNewSessionInProject}
      />
    </View>
  );
}
