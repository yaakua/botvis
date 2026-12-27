import { LegendList } from "@legendapp/list/react-native";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import * as Haptics from "expo-haptics";
import { useGT } from "gt-react-native";
import { useMemo, useState } from "react";
import { Modal, Platform, Pressable, TextInput, View } from "react-native";
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";

import { ProjectFavicon } from "../../components/ProjectFavicon";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { EmptyState } from "../../components/ui/EmptyState";
import { cn } from "../../lib/cn";
import { useBotvisMobileText } from "../botvis/i18n";
import { formatWorkspacePathTail } from "../botvis/ProjectSessionsSheet";
import type { HomeListFilterMenuProject } from "./home-list-filter-menu";
import {
  BOT_SESSIONS_FILTER_KEY,
  filterProjectFilterOptions,
  sortProjectFilterOptions,
  type BotFilterOptionSummary,
} from "./projectFilterSheet.logic";

type ProjectFilterTab = "all" | "active";

type ProjectFilterRowItem =
  | { readonly kind: "all"; readonly key: "__all__"; readonly totalSessions: number }
  | {
      readonly kind: "bots";
      readonly key: typeof BOT_SESSIONS_FILTER_KEY;
      readonly summary: BotFilterOptionSummary;
    }
  | { readonly kind: "project"; readonly key: string; readonly project: HomeListFilterMenuProject };

export interface ProjectFilterSheetProps {
  readonly visible: boolean;
  readonly projects: ReadonlyArray<HomeListFilterMenuProject>;
  readonly botSummary?: BotFilterOptionSummary | undefined;
  readonly selectedProjectKey: string | null;
  readonly onSelect: (projectKey: string | null) => void;
  readonly onNewThreadInProject?: ((project: EnvironmentProject) => void) | undefined;
  readonly onClose: () => void;
}

export function ProjectFilterSheet(props: ProjectFilterSheetProps) {
  const gt = useGT();
  const t = useBotvisMobileText();
  const [query, setQuery] = useState("");
  const [filterTab, setFilterTab] = useState<ProjectFilterTab>("all");

  const sortedProjects = useMemo(() => sortProjectFilterOptions(props.projects), [props.projects]);

  const botSummary: BotFilterOptionSummary = props.botSummary ?? {
    sessionCount: 0,
    activeCount: 0,
    abnormalCount: 0,
    unreadCount: 0,
  };
  const botHasActivity =
    botSummary.abnormalCount + botSummary.activeCount + botSummary.unreadCount > 0;
  const activeProjectsCount = useMemo(
    () =>
      sortedProjects.filter(
        (project) =>
          (project.abnormalCount ?? 0) + (project.activeCount ?? 0) + (project.unreadCount ?? 0) >
          0,
      ).length + (botHasActivity ? 1 : 0),
    [botHasActivity, sortedProjects],
  );

  const totalSessions = useMemo(
    () =>
      sortedProjects.reduce((sum, project) => sum + (project.sessionCount ?? 0), 0) +
      botSummary.sessionCount,
    [botSummary.sessionCount, sortedProjects],
  );

  const scopedProjects = useMemo(
    () =>
      filterTab === "active" && activeProjectsCount > 0
        ? sortedProjects.filter(
            (project) =>
              (project.abnormalCount ?? 0) +
                (project.activeCount ?? 0) +
                (project.unreadCount ?? 0) >
              0,
          )
        : sortedProjects,
    [activeProjectsCount, filterTab, sortedProjects],
  );

  const filteredProjects = useMemo(
    () => filterProjectFilterOptions(scopedProjects, query),
    [scopedProjects, query],
  );

  const botRowMatchesQuery = useMemo(() => {
    const normalized = query.trim().toLowerCase();
    if (!normalized) return true;
    return (
      "bot".includes(normalized) ||
      "bot sessions".includes(normalized) ||
      "bot 会话".includes(normalized) ||
      "机器人".includes(normalized) ||
      "ai".includes(normalized)
    );
  }, [query]);

  const hasBotRowInAll =
    botSummary.sessionCount > 0 ||
    props.selectedProjectKey === BOT_SESSIONS_FILTER_KEY ||
    props.botSummary !== undefined;
  const totalFilterItems = sortedProjects.length + (hasBotRowInAll ? 1 : 0);

  const rows = useMemo<ReadonlyArray<ProjectFilterRowItem>>(() => {
    const items: ProjectFilterRowItem[] = [];
    if (query.trim().length === 0 && filterTab === "all") {
      items.push({ kind: "all", key: "__all__", totalSessions });
    }
    const showBotRow =
      botRowMatchesQuery && (filterTab === "all" || botHasActivity) && hasBotRowInAll;
    if (showBotRow) {
      items.push({ kind: "bots", key: BOT_SESSIONS_FILTER_KEY, summary: botSummary });
    }
    for (const project of filteredProjects) {
      items.push({ kind: "project", key: project.key, project });
    }
    return items;
  }, [
    botHasActivity,
    botRowMatchesQuery,
    botSummary,
    filterTab,
    filteredProjects,
    hasBotRowInAll,
    query,
    totalSessions,
  ]);

  const handleClose = () => {
    setQuery("");
    setFilterTab("all");
    props.onClose();
  };

  const handlePick = (projectKey: string | null) => {
    void Haptics.selectionAsync().catch(() => {});
    props.onSelect(projectKey);
    setQuery("");
    setFilterTab("all");
    props.onClose();
  };

  const handleNewThread = (project: EnvironmentProject) => {
    void Haptics.selectionAsync().catch(() => {});
    setQuery("");
    setFilterTab("all");
    props.onClose();
    props.onNewThreadInProject?.(project);
  };

  if (!props.visible) {
    return null;
  }

  return (
    <Modal
      visible
      animationType="slide"
      presentationStyle={Platform.OS === "ios" ? "pageSheet" : "fullScreen"}
      onRequestClose={handleClose}
    >
      <SafeAreaProvider style={{ flex: 1 }}>
        <View className="flex-1 bg-sheet">
          <SafeAreaView style={{ flex: 1 }}>
            <View className="flex-row items-center gap-3 px-4 pt-3 pb-2.5">
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t("Close project filter", "关闭项目筛选")}
                hitSlop={8}
                onPress={handleClose}
                className="size-9 items-center justify-center rounded-full bg-subtle active:opacity-70"
              >
                <SymbolView name="xmark" size={14} tintColorClassName="accent-icon" />
              </Pressable>
              <View className="min-w-0 flex-1">
                <Text
                  textRole="headline"
                  numberOfLines={1}
                  className="font-t3-bold text-foreground"
                >
                  {t("Filter by project or Bot", "选择项目或 Bot")}
                </Text>
                <Text textRole="micro" numberOfLines={1} className="text-foreground-muted">
                  {t(
                    `Bots + ${props.projects.length} projects · Tap to filter or + to start a session`,
                    `Bot 会话 + ${props.projects.length} 个项目 · 点击筛选，点 + 直接新建`,
                  )}
                </Text>
              </View>
            </View>

            <View className="gap-2 border-b border-border-subtle px-4 pb-3">
              <View className="flex-row items-center gap-2 rounded-xl bg-subtle px-3 py-2">
                <SymbolView
                  name="magnifyingglass"
                  size={15}
                  tintColorClassName="accent-foreground-tertiary"
                />
                <TextInput
                  value={query}
                  onChangeText={setQuery}
                  placeholder={t("Search projects by name or path...", "搜索项目名称或路径…")}
                  placeholderTextColorClassName="accent-foreground-tertiary"
                  returnKeyType="search"
                  autoCapitalize="none"
                  autoCorrect={false}
                  clearButtonMode="never"
                  className="flex-1 text-[15px] text-foreground"
                />
                {query.length > 0 ? (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={t("Clear search", "清空搜索")}
                    hitSlop={8}
                    onPress={() => setQuery("")}
                  >
                    <SymbolView
                      name="xmark.circle.fill"
                      size={16}
                      tintColorClassName="accent-foreground-tertiary"
                    />
                  </Pressable>
                ) : null}
              </View>

              {activeProjectsCount > 0 && activeProjectsCount < totalFilterItems ? (
                <View className="flex-row items-center gap-1.5">
                  <Pressable
                    accessibilityRole="button"
                    accessibilityState={{ selected: filterTab === "all" }}
                    onPress={() => {
                      void Haptics.selectionAsync().catch(() => {});
                      setFilterTab("all");
                    }}
                    className={cn(
                      "rounded-full border px-2.5 py-1 active:opacity-75",
                      filterTab === "all"
                        ? "border-primary/40 bg-primary/10"
                        : "border-border-subtle bg-card",
                    )}
                  >
                    <Text
                      textRole="micro"
                      className={cn(
                        "font-t3-medium",
                        filterTab === "all" ? "text-primary" : "text-foreground-secondary",
                      )}
                    >
                      {t(`All (${totalFilterItems})`, `全部 (${totalFilterItems})`)}
                    </Text>
                  </Pressable>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityState={{ selected: filterTab === "active" }}
                    onPress={() => {
                      void Haptics.selectionAsync().catch(() => {});
                      setFilterTab("active");
                    }}
                    className={cn(
                      "rounded-full border px-2.5 py-1 active:opacity-75",
                      filterTab === "active"
                        ? "border-adaptive-sky-600-400 bg-adaptive-sky-500-a12-a16"
                        : "border-border-subtle bg-card",
                    )}
                  >
                    <Text
                      textRole="micro"
                      className={cn(
                        "font-t3-medium",
                        filterTab === "active"
                          ? "text-adaptive-sky-700-300"
                          : "text-foreground-secondary",
                      )}
                    >
                      {t(`Active (${activeProjectsCount})`, `有动态 (${activeProjectsCount})`)}
                    </Text>
                  </Pressable>
                </View>
              ) : null}
            </View>

            {rows.length === 0 ? (
              <View className="flex-1 items-center justify-center px-6">
                <EmptyState
                  title={t("No matching projects", "未找到匹配的项目")}
                  detail={t(
                    "Try a different project name or path keyword.",
                    "换一个项目名称或路径关键词试试。",
                  )}
                />
              </View>
            ) : (
              /* oxlint-disable-next-line t3code/require-registered-list-scroll -- Modal sheet with inline SheetHeader; no navigation header to register with. */
              <LegendList
                data={rows}
                extraData={{ selectedProjectKey: props.selectedProjectKey, query }}
                keyExtractor={(item) => item.key}
                estimatedItemSize={60}
                recycleItems
                keyboardDismissMode="on-drag"
                keyboardShouldPersistTaps="handled"
                className="flex-1"
                contentContainerStyle={{ paddingHorizontal: 14, paddingTop: 8, paddingBottom: 28 }}
                renderItem={({ item }) => {
                  if (item.kind === "all") {
                    const selected = props.selectedProjectKey === null;
                    return (
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={gt("All projects")}
                        accessibilityState={{ selected }}
                        onPress={() => handlePick(null)}
                        className={cn(
                          "mb-1.5 flex-row items-center gap-3 rounded-xl px-3 py-2.5 active:opacity-75",
                          selected ? "bg-subtle-strong" : "bg-transparent",
                        )}
                      >
                        <View className="size-8 items-center justify-center rounded-lg bg-subtle">
                          <SymbolView
                            name="square.grid.2x2"
                            size={16}
                            tintColorClassName={
                              selected ? "accent-primary" : "accent-foreground-muted"
                            }
                          />
                        </View>
                        <View className="min-w-0 flex-1">
                          <Text
                            textRole="body"
                            className={cn(
                              "text-[15px]",
                              selected
                                ? "font-t3-semibold text-foreground"
                                : "font-t3-medium text-foreground",
                            )}
                            numberOfLines={1}
                          >
                            {t("All · Bots & Projects", "全部（Bot + 项目）")}
                          </Text>
                        </View>
                        {item.totalSessions > 0 ? (
                          <Text
                            textRole="caption"
                            className="tabular-nums text-foreground-tertiary"
                          >
                            {item.totalSessions}
                          </Text>
                        ) : null}
                        {selected ? (
                          <SymbolView
                            name="checkmark.circle.fill"
                            size={18}
                            tintColorClassName="accent-primary"
                          />
                        ) : null}
                      </Pressable>
                    );
                  }

                  if (item.kind === "bots") {
                    const selected = props.selectedProjectKey === BOT_SESSIONS_FILTER_KEY;
                    const { abnormalCount, activeCount, unreadCount, sessionCount } = item.summary;
                    return (
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={t("Bot Sessions", "Bot 会话")}
                        accessibilityState={{ selected }}
                        onPress={() => handlePick(BOT_SESSIONS_FILTER_KEY)}
                        className={cn(
                          "mb-1.5 flex-row items-center gap-3 rounded-xl px-3 py-2.5 active:opacity-75",
                          selected ? "bg-subtle-strong" : "bg-transparent",
                        )}
                      >
                        <View className="size-8 items-center justify-center rounded-lg bg-primary/10">
                          <SymbolView name="robot" size={16} tintColorClassName="accent-primary" />
                        </View>
                        <View className="min-w-0 flex-1 gap-0.5">
                          <Text
                            textRole="body"
                            className={cn(
                              "text-[15px]",
                              selected
                                ? "font-t3-semibold text-foreground"
                                : "font-t3-medium text-foreground",
                            )}
                            numberOfLines={1}
                          >
                            {t("Bot Sessions", "Bot 会话")}
                          </Text>
                          <Text
                            textRole="micro"
                            className="text-foreground-tertiary"
                            numberOfLines={1}
                          >
                            {t("All Bot conversations & tasks", "查看全部 Bot 对话与运行中会话")}
                          </Text>
                        </View>
                        <View className="shrink-0 flex-row items-center gap-1.5">
                          {abnormalCount > 0 ? (
                            <View className="flex-row items-center gap-1 rounded-full bg-adaptive-amber-500-a12-a16 px-1.5 py-0.5">
                              <View className="size-1.5 rounded-full bg-adaptive-amber-700-400" />
                              <Text
                                textRole="micro"
                                className="font-t3-semibold tabular-nums text-adaptive-amber-700-300"
                              >
                                {abnormalCount}
                              </Text>
                            </View>
                          ) : null}
                          {unreadCount > 0 ? (
                            <View className="flex-row items-center gap-1 rounded-full bg-adaptive-emerald-500-a12-a16 px-1.5 py-0.5">
                              <View className="size-1.5 rounded-full bg-adaptive-emerald-600-400" />
                              <Text
                                textRole="micro"
                                className="font-t3-semibold tabular-nums text-adaptive-emerald-700-300"
                              >
                                {unreadCount}
                              </Text>
                            </View>
                          ) : null}
                          {activeCount > 0 ? (
                            <View className="flex-row items-center gap-1 rounded-full bg-adaptive-sky-500-a12-a16 px-1.5 py-0.5">
                              <View className="size-1.5 rounded-full bg-adaptive-sky-600-400" />
                              <Text
                                textRole="micro"
                                className="font-t3-semibold tabular-nums text-adaptive-sky-700-300"
                              >
                                {activeCount}
                              </Text>
                            </View>
                          ) : null}
                          {sessionCount > 0 ? (
                            <Text
                              textRole="caption"
                              className="min-w-[16px] text-right tabular-nums text-foreground-tertiary"
                            >
                              {sessionCount}
                            </Text>
                          ) : null}
                          {selected ? (
                            <SymbolView
                              name="checkmark.circle.fill"
                              size={18}
                              tintColorClassName="accent-primary"
                            />
                          ) : null}
                        </View>
                      </Pressable>
                    );
                  }

                  const { project } = item;
                  const selected = project.key === props.selectedProjectKey;
                  const pathTail =
                    !project.isScratch && project.representative?.workspaceRoot
                      ? formatWorkspacePathTail(project.representative.workspaceRoot)
                      : "";
                  const abnormalCount = project.abnormalCount ?? 0;
                  const activeCount = project.activeCount ?? 0;
                  const unreadCount = project.unreadCount ?? 0;
                  const sessionCount = project.sessionCount ?? 0;
                  const canCreateInProject =
                    Boolean(props.onNewThreadInProject) &&
                    Boolean(project.representative) &&
                    !project.isScratch;

                  return (
                    <View
                      className={cn(
                        "mb-1 flex-row items-center gap-2 rounded-xl pr-1.5",
                        selected ? "bg-subtle-strong" : "bg-transparent",
                      )}
                    >
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={project.label}
                        accessibilityState={{ selected }}
                        onPress={() => handlePick(project.key)}
                        className="min-w-0 flex-1 flex-row items-center gap-3 px-3 py-2.5 active:opacity-75"
                      >
                        {project.representative && !project.isScratch ? (
                          <ProjectFavicon
                            environmentId={project.representative.environmentId}
                            faviconPath={project.representative.faviconPath}
                            projectIcon={project.representative.projectIcon}
                            size={32}
                            projectTitle={project.label}
                            workspaceRoot={project.representative.workspaceRoot}
                          />
                        ) : (
                          <View className="size-8 items-center justify-center rounded-lg bg-subtle">
                            <SymbolView
                              name="folder"
                              size={16}
                              tintColorClassName="accent-foreground-muted"
                            />
                          </View>
                        )}

                        <View className="min-w-0 flex-1 gap-0.5">
                          <Text
                            textRole="body"
                            className={cn(
                              "text-[15px]",
                              selected
                                ? "font-t3-semibold text-foreground"
                                : "font-t3-medium text-foreground",
                            )}
                            numberOfLines={1}
                          >
                            {project.label}
                          </Text>
                          {pathTail.length > 0 ? (
                            <Text
                              className="font-mono text-2xs text-foreground-tertiary"
                              numberOfLines={1}
                            >
                              {pathTail}
                            </Text>
                          ) : null}
                        </View>

                        <View className="shrink-0 flex-row items-center gap-1.5">
                          {abnormalCount > 0 ? (
                            <View className="flex-row items-center gap-1 rounded-full bg-adaptive-amber-500-a12-a16 px-1.5 py-0.5">
                              <View className="size-1.5 rounded-full bg-adaptive-amber-700-400" />
                              <Text
                                textRole="micro"
                                className="font-t3-semibold tabular-nums text-adaptive-amber-700-300"
                              >
                                {abnormalCount}
                              </Text>
                            </View>
                          ) : null}
                          {unreadCount > 0 ? (
                            <View className="flex-row items-center gap-1 rounded-full bg-adaptive-emerald-500-a12-a16 px-1.5 py-0.5">
                              <View className="size-1.5 rounded-full bg-adaptive-emerald-600-400" />
                              <Text
                                textRole="micro"
                                className="font-t3-semibold tabular-nums text-adaptive-emerald-700-300"
                              >
                                {unreadCount}
                              </Text>
                            </View>
                          ) : null}
                          {activeCount > 0 ? (
                            <View className="flex-row items-center gap-1 rounded-full bg-adaptive-sky-500-a12-a16 px-1.5 py-0.5">
                              <View className="size-1.5 rounded-full bg-adaptive-sky-600-400" />
                              <Text
                                textRole="micro"
                                className="font-t3-semibold tabular-nums text-adaptive-sky-700-300"
                              >
                                {activeCount}
                              </Text>
                            </View>
                          ) : null}
                          {sessionCount > 0 ? (
                            <Text
                              textRole="caption"
                              className="min-w-[16px] text-right tabular-nums text-foreground-tertiary"
                            >
                              {sessionCount}
                            </Text>
                          ) : null}
                          {selected ? (
                            <SymbolView
                              name="checkmark.circle.fill"
                              size={18}
                              tintColorClassName="accent-primary"
                            />
                          ) : null}
                        </View>
                      </Pressable>

                      {canCreateInProject && project.representative ? (
                        <Pressable
                          accessibilityRole="button"
                          accessibilityLabel={t(
                            `New session in ${project.label}`,
                            `在 ${project.label} 中新建会话`,
                          )}
                          hitSlop={6}
                          onPress={() => handleNewThread(project.representative!)}
                          className="size-8 shrink-0 items-center justify-center rounded-full bg-subtle active:opacity-70"
                        >
                          <SymbolView name="plus" size={14} tintColorClassName="accent-icon" />
                        </Pressable>
                      ) : null}
                    </View>
                  );
                }}
              />
            )}
          </SafeAreaView>
        </View>
      </SafeAreaProvider>
    </Modal>
  );
}
