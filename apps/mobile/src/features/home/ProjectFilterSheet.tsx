import { LegendList } from "@legendapp/list/react-native";
import * as Haptics from "expo-haptics";
import { useGT } from "gt-react-native";
import { useMemo, useState } from "react";
import { Modal, Platform, Pressable, TextInput, View } from "react-native";
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";

import { ProjectFavicon } from "../../components/ProjectFavicon";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { EmptyState } from "../../components/ui/EmptyState";
import { SheetHeader } from "../../components/ui/SheetHeader";
import { cn } from "../../lib/cn";
import { useBotvisMobileText } from "../botvis/i18n";
import { formatWorkspacePathTail } from "../botvis/ProjectSessionsSheet";
import type { HomeListFilterMenuProject } from "./home-list-filter-menu";
import { filterProjectFilterOptions } from "./projectFilterSheet.logic";

type ProjectFilterRowItem =
  | { readonly kind: "all"; readonly key: "__all__"; readonly totalSessions: number }
  | { readonly kind: "project"; readonly key: string; readonly project: HomeListFilterMenuProject };

export interface ProjectFilterSheetProps {
  readonly visible: boolean;
  readonly projects: ReadonlyArray<HomeListFilterMenuProject>;
  readonly selectedProjectKey: string | null;
  readonly onSelect: (projectKey: string | null) => void;
  readonly onClose: () => void;
}

export function ProjectFilterSheet(props: ProjectFilterSheetProps) {
  const gt = useGT();
  const t = useBotvisMobileText();
  const [query, setQuery] = useState("");

  const totalSessions = useMemo(
    () => props.projects.reduce((sum, project) => sum + (project.sessionCount ?? 0), 0),
    [props.projects],
  );

  const filteredProjects = useMemo(
    () => filterProjectFilterOptions(props.projects, query),
    [props.projects, query],
  );

  const rows = useMemo<ReadonlyArray<ProjectFilterRowItem>>(() => {
    const items: ProjectFilterRowItem[] = [];
    if (query.trim().length === 0) {
      items.push({ kind: "all", key: "__all__", totalSessions });
    }
    for (const project of filteredProjects) {
      items.push({ kind: "project", key: project.key, project });
    }
    return items;
  }, [filteredProjects, query, totalSessions]);

  const handleClose = () => {
    setQuery("");
    props.onClose();
  };

  const handlePick = (projectKey: string | null) => {
    void Haptics.selectionAsync().catch(() => {});
    props.onSelect(projectKey);
    setQuery("");
    props.onClose();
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
            <SheetHeader
              presentation="inline"
              title={gt("Filter threads by project")}
              subtitle={t(
                `${props.projects.length} projects`,
                `共 ${props.projects.length} 个项目`,
              )}
              onClose={handleClose}
              accessibilityLabel={t("Close project filter", "关闭项目筛选")}
            />

            <View className="border-b border-border-subtle px-4 pb-3">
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
                            {gt("All projects")}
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

                  return (
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={project.label}
                      accessibilityState={{ selected }}
                      onPress={() => handlePick(project.key)}
                      className={cn(
                        "mb-1 flex-row items-center gap-3 rounded-xl px-3 py-2.5 active:opacity-75",
                        selected ? "bg-subtle-strong" : "bg-transparent",
                      )}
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
                }}
              />
            )}
          </SafeAreaView>
        </View>
      </SafeAreaProvider>
    </Modal>
  );
}
