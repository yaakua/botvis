import { LegendList } from "@legendapp/list/react-native";
import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/shell";
import * as Haptics from "expo-haptics";
import { useEffect, useState } from "react";
import {
  Animated,
  Easing,
  Modal,
  Pressable,
  StyleSheet,
  View,
  useWindowDimensions,
} from "react-native";
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";

import { ProjectFavicon } from "../../components/ProjectFavicon";
import { StatusPill } from "../../components/StatusPill";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { Chip } from "../../components/ui/Chip";
import { EmptyState } from "../../components/ui/EmptyState";
import { cn } from "../../lib/cn";
import { formatWorkspacePathTail } from "./ProjectSessionsSheet";
import { formatRelativeTime, useBotvisMobileLocale, useBotvisMobileText } from "./i18n";
import {
  buildProjectInlineSessionsSummary,
  isProjectSessionPriority,
  resolveProjectSessionStatusTone,
  resolveProjectSessionTitlePresentation,
} from "./projectSessions.logic";

type DrawerFilterMode = "all" | "priority";

export interface ProjectSessionsDrawerProps {
  readonly visible: boolean;
  readonly project: EnvironmentProject | null;
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly currentThreadId: string | null;
  readonly onClose: () => void;
  readonly onSelectThread: (thread: EnvironmentThreadShell) => void;
  readonly onStartNewSession: (project: EnvironmentProject) => void;
}

export function ProjectSessionsDrawer(props: ProjectSessionsDrawerProps) {
  const t = useBotvisMobileText();
  const locale = useBotvisMobileLocale();
  const { width: windowWidth } = useWindowDimensions();
  const drawerWidth = Math.min(Math.round(windowWidth * 0.84), 340);

  const [mounted, setMounted] = useState(props.visible);
  const [filterMode, setFilterMode] = useState<DrawerFilterMode>("all");
  const [progress] = useState(() => new Animated.Value(props.visible ? 1 : 0));

  if (props.visible && !mounted) {
    setMounted(true);
  }

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- drives drawer slide animation and unmounts on close completion
  useEffect(() => {
    if (props.visible) {
      Animated.timing(progress, {
        toValue: 1,
        duration: 220,
        easing: Easing.out(Easing.cubic),
        useNativeDriver: true,
      }).start();
    } else if (mounted) {
      Animated.timing(progress, {
        toValue: 0,
        duration: 180,
        easing: Easing.in(Easing.cubic),
        useNativeDriver: true,
      }).start(({ finished }) => {
        if (finished) {
          setMounted(false);
        }
      });
    }
  }, [mounted, progress, props.visible]);

  if (!mounted || !props.project) {
    return null;
  }

  const project = props.project;
  const summary = buildProjectInlineSessionsSummary(props.threads);
  const visibleThreads =
    filterMode === "priority"
      ? summary.sortedThreads.filter((thread) => isProjectSessionPriority(thread))
      : summary.sortedThreads;
  const pathTail = formatWorkspacePathTail(project.workspaceRoot);

  const backdropOpacity = progress.interpolate({
    inputRange: [0, 1],
    outputRange: [0, 1],
  });
  const translateX = progress.interpolate({
    inputRange: [0, 1],
    outputRange: [drawerWidth, 0],
  });

  return (
    <Modal
      visible={mounted}
      transparent
      animationType="none"
      statusBarTranslucent
      onRequestClose={props.onClose}
    >
      <SafeAreaProvider style={{ flex: 1 }}>
        <View className="flex-1 flex-row justify-end">
          <Animated.View
            style={[
              StyleSheet.absoluteFill,
              { backgroundColor: "rgba(0, 0, 0, 0.42)", opacity: backdropOpacity },
            ]}
          >
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t("Close project sessions drawer", "关闭项目会话抽屉")}
              onPress={props.onClose}
              style={StyleSheet.absoluteFill}
            />
          </Animated.View>

          <Animated.View
            style={{
              width: drawerWidth,
              transform: [{ translateX }],
            }}
            className="h-full border-l border-border bg-sheet shadow-2xl"
          >
            <SafeAreaView style={{ flex: 1 }} edges={["top", "bottom", "right"]}>
              <View className="flex-row items-center gap-2.5 border-b border-border-subtle px-4 py-3">
                <ProjectFavicon
                  environmentId={project.environmentId}
                  size={34}
                  projectTitle={project.title}
                  workspaceRoot={project.workspaceRoot}
                  faviconPath={project.faviconPath}
                  projectIcon={project.projectIcon}
                />
                <View className="min-w-0 flex-1">
                  <Text
                    textRole="headline"
                    className="font-t3-bold text-foreground"
                    numberOfLines={1}
                  >
                    {project.title}
                  </Text>
                  {pathTail.length > 0 ? (
                    <Text className="font-mono text-2xs text-foreground-muted" numberOfLines={1}>
                      {pathTail}
                    </Text>
                  ) : null}
                </View>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={t("Close", "关闭")}
                  onPress={props.onClose}
                  className="size-8 items-center justify-center rounded-full bg-grouped-card active:opacity-70"
                >
                  <SymbolView
                    name="xmark"
                    size={14}
                    tintColorClassName="accent-foreground"
                    type="monochrome"
                  />
                </Pressable>
              </View>

              <View className="flex-row flex-wrap items-center gap-2 border-b border-border-subtle px-4 py-2.5">
                <Chip
                  label={t(
                    `All (${summary.sortedThreads.length})`,
                    `全部 (${summary.sortedThreads.length})`,
                  )}
                  selected={filterMode === "all"}
                  onPress={() => {
                    void Haptics.selectionAsync().catch(() => {});
                    setFilterMode("all");
                  }}
                />
                {summary.priorityCount > 0 ? (
                  <Chip
                    label={t(
                      `Active & Unread (${summary.priorityCount})`,
                      `运行/未读/异常 (${summary.priorityCount})`,
                    )}
                    selected={filterMode === "priority"}
                    onPress={() => {
                      void Haptics.selectionAsync().catch(() => {});
                      setFilterMode("priority");
                    }}
                  />
                ) : null}
              </View>

              {/* oxlint-disable-next-line t3code/require-registered-list-scroll -- drawer modal renders its own scroll surface */}
              <LegendList
                data={visibleThreads}
                extraData={{ filterMode, locale, currentThreadId: props.currentThreadId }}
                keyExtractor={(item) => `${item.environmentId}:${item.id}`}
                className="flex-1"
                contentContainerStyle={{ paddingHorizontal: 12, paddingTop: 10, paddingBottom: 16 }}
                renderItem={({ item }) => {
                  const isCurrent = props.currentThreadId === item.id;
                  const tone = resolveProjectSessionStatusTone(item, t);
                  const preview = item.source.latestVisibleMessage?.text.trim() ?? "";

                  return (
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={item.title || t("Untitled session", "未命名会话")}
                      accessibilityState={{ selected: isCurrent }}
                      onPress={() => {
                        void Haptics.selectionAsync().catch(() => {});
                        if (isCurrent) {
                          props.onClose();
                        } else {
                          props.onSelectThread(item);
                        }
                      }}
                      className={cn(
                        "mb-2 gap-1.5 rounded-[16px] border p-3 active:opacity-75",
                        isCurrent ? "border-primary bg-primary/10" : "border-border-subtle bg-card",
                      )}
                    >
                      <View className="flex-row items-center justify-between gap-2">
                        <View className="flex-row items-center gap-1.5">
                          <StatusPill {...tone} size="compact" />
                          {isCurrent ? (
                            <StatusPill
                              size="compact"
                              label={t("Current", "当前")}
                              pillClassName="bg-primary"
                              textClassName="text-primary-foreground"
                            />
                          ) : null}
                        </View>
                        <Text className="text-2xs tabular-nums text-foreground-muted">
                          {formatRelativeTime(item.updatedAt, locale)}
                        </Text>
                      </View>

                      {(() => {
                        const titlePresentation = resolveProjectSessionTitlePresentation(item, {
                          selected: isCurrent,
                        });
                        return (
                          <Text
                            textRole="footnote"
                            className={cn(
                              isCurrent
                                ? "font-t3-bold text-primary-text"
                                : cn(
                                    titlePresentation.bold && "font-t3-medium",
                                    titlePresentation.colorClassName,
                                  ),
                            )}
                            numberOfLines={1}
                          >
                            {item.title || t("Untitled session", "未命名会话")}
                          </Text>
                        );
                      })()}

                      {item.branch || preview.length > 0 ? (
                        <View className="flex-row items-center gap-1.5">
                          {item.branch ? (
                            <View className="flex-row items-center gap-1 rounded bg-grouped-card px-1.5 py-0.5">
                              <SymbolView
                                name="arrow.branch"
                                size={10}
                                tintColorClassName="accent-icon-muted"
                              />
                              <Text
                                className="max-w-24 text-2xs text-foreground-muted"
                                numberOfLines={1}
                              >
                                {item.branch}
                              </Text>
                            </View>
                          ) : null}
                          {preview.length > 0 ? (
                            <Text
                              textRole="caption"
                              className="min-w-0 flex-1 text-foreground-muted"
                              numberOfLines={1}
                            >
                              {preview}
                            </Text>
                          ) : null}
                        </View>
                      ) : null}
                    </Pressable>
                  );
                }}
                ListEmptyComponent={
                  <View className="pt-8">
                    <EmptyState
                      variant="plain"
                      title={
                        filterMode === "priority"
                          ? t("No active, unread, or error sessions", "暂无运行中、未读或异常会话")
                          : t("No sessions in this project", "该项目暂无会话")
                      }
                      detail={
                        filterMode === "priority"
                          ? t(
                              "Switch to All to see other sessions.",
                              "切换到「全部」查看其他会话。",
                            )
                          : t("Start a new session below.", "点击下方按钮发起新会话。")
                      }
                    />
                  </View>
                }
              />

              <View className="border-t border-border-subtle px-4 pt-3 pb-3">
                <Button
                  tone="primary"
                  fullWidth
                  icon="plus"
                  label={t("New session", "在此项目发起新会话")}
                  onPress={() => {
                    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
                    props.onStartNewSession(project);
                  }}
                />
              </View>
            </SafeAreaView>
          </Animated.View>
        </View>
      </SafeAreaProvider>
    </Modal>
  );
}
