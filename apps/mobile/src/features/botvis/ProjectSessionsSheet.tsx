import { LegendList } from "@legendapp/list/react-native";
import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/shell";
import { isThreadWorking } from "@t3tools/client-runtime/state/thread-inbox";
import * as Haptics from "expo-haptics";
import { useState } from "react";
import { Modal, Platform, Pressable, View } from "react-native";
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";

import { StatusPill, type StatusTone } from "../../components/StatusPill";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { Chip } from "../../components/ui/Chip";
import { EmptyState } from "../../components/ui/EmptyState";
import { SheetHeader } from "../../components/ui/SheetHeader";
import { resolveThreadListV2Status } from "../threads/threadListV2";
import { formatRelativeTime, useBotvisMobileLocale, useBotvisMobileText } from "./i18n";
import type { ProjectInstance } from "./types";

const ACTIVE_RUNTIME_STATUSES = new Set(["preparing", "queued", "starting", "running", "waiting"]);

export function isProjectThreadActive(thread: EnvironmentThreadShell): boolean {
  if (isThreadWorking(thread)) {
    return true;
  }
  if (thread.runtime !== null && ACTIVE_RUNTIME_STATUSES.has(thread.runtime.status)) {
    return true;
  }
  const latestRunStatus = thread.latestRun?.status;
  return (
    latestRunStatus === "preparing" ||
    latestRunStatus === "queued" ||
    latestRunStatus === "starting" ||
    latestRunStatus === "running" ||
    latestRunStatus === "waiting"
  );
}

export function formatWorkspacePathTail(workspaceRoot: string): string {
  const normalized = workspaceRoot.trim().replace(/[\\/]+$/, "");
  if (!normalized) return "";
  const segments = normalized.split(/[\\/]+/).filter(Boolean);
  if (segments.length <= 1) return normalized;
  const tail = segments[segments.length - 1] ?? "";
  return `.../${tail}`;
}

export interface ProjectSessionsSheetTarget {
  readonly project: EnvironmentProject;
  readonly botvisProject: ProjectInstance | null;
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly activeCount: number;
}

export interface ProjectSessionsSheetProps {
  readonly target: ProjectSessionsSheetTarget | null;
  readonly onClose: () => void;
  readonly onSelectThread: (thread: EnvironmentThreadShell) => void;
  readonly onStartNewSession: (project: EnvironmentProject) => void;
}

type SessionFilterMode = "all" | "active";

function sessionStatusTone(
  thread: EnvironmentThreadShell,
  t: (en: string, zh: string) => string,
): StatusTone {
  const status = resolveThreadListV2Status(thread);
  if (status === "approval") {
    return {
      label: t("Approval", "待审批"),
      pillClassName: "bg-warning",
      textClassName: "text-warning-foreground",
    };
  }
  if (status === "input") {
    return {
      label: t("Input", "待输入"),
      pillClassName: "bg-warning",
      textClassName: "text-warning-foreground",
    };
  }
  if (status === "working" || isProjectThreadActive(thread)) {
    return {
      label: t("Running", "运行中"),
      pillClassName: "bg-primary/15",
      textClassName: "text-primary-text",
    };
  }
  if (status === "failed" || status === "limited") {
    return {
      label: status === "limited" ? t("Limited", "受限") : t("Failed", "失败"),
      pillClassName: "bg-danger",
      textClassName: "text-danger-foreground",
    };
  }
  return {
    label: t("Idle", "空闲"),
    pillClassName: "bg-subtle",
    textClassName: "text-foreground-muted",
  };
}

export function ProjectSessionsSheet(props: ProjectSessionsSheetProps) {
  const t = useBotvisMobileText();
  const locale = useBotvisMobileLocale();
  const [filterMode, setFilterMode] = useState<SessionFilterMode>("all");

  if (!props.target) {
    return null;
  }

  const { project, threads, activeCount } = props.target;
  const visibleThreads =
    filterMode === "active" ? threads.filter((thread) => isProjectThreadActive(thread)) : threads;
  const pathTail = formatWorkspacePathTail(project.workspaceRoot);

  return (
    <Modal
      visible
      animationType="slide"
      presentationStyle={Platform.OS === "ios" ? "pageSheet" : "fullScreen"}
      onRequestClose={props.onClose}
    >
      <SafeAreaProvider style={{ flex: 1 }}>
        <View className="flex-1 bg-sheet">
          <SafeAreaView style={{ flex: 1 }}>
            <SheetHeader
              presentation="inline"
              title={project.title}
              subtitle={pathTail || undefined}
              onClose={props.onClose}
              accessibilityLabel={t("Close project sessions", "关闭项目会话")}
            />

            <View className="flex-row items-center gap-2 border-b border-border-subtle px-4 pb-3">
              <Chip
                label={t(`All (${threads.length})`, `全部 (${threads.length})`)}
                selected={filterMode === "all"}
                onPress={() => {
                  void Haptics.selectionAsync().catch(() => {});
                  setFilterMode("all");
                }}
              />
              <Chip
                label={t(`Running (${activeCount})`, `运行中 (${activeCount})`)}
                selected={filterMode === "active"}
                onPress={() => {
                  void Haptics.selectionAsync().catch(() => {});
                  setFilterMode("active");
                }}
              />
            </View>

            {/* oxlint-disable-next-line t3code/require-registered-list-scroll -- Modal sheet with inline SheetHeader; no navigation header to register with. */}
            <LegendList
              data={visibleThreads}
              extraData={{ filterMode, locale }}
              keyExtractor={(item) => `${item.environmentId}:${item.id}`}
              estimatedItemSize={86}
              recycleItems
              className="flex-1"
              contentContainerStyle={{ paddingHorizontal: 16, paddingTop: 12, paddingBottom: 24 }}
              renderItem={({ item }) => {
                const tone = sessionStatusTone(item, t);
                const preview = item.source.latestVisibleMessage?.text.trim() ?? "";
                return (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={item.title}
                    onPress={() => {
                      void Haptics.selectionAsync().catch(() => {});
                      props.onSelectThread(item);
                    }}
                    className="mb-2.5 gap-2 rounded-[18px] border border-border bg-card p-3.5 active:opacity-75"
                  >
                    <View className="flex-row items-center justify-between gap-2">
                      <StatusPill {...tone} size="compact" />
                      <View className="flex-row items-center gap-1.5">
                        {item.branch ? (
                          <View className="flex-row items-center gap-1 rounded-md bg-grouped-card px-2 py-0.5">
                            <SymbolView
                              name="arrow.branch"
                              size={11}
                              tintColorClassName="accent-icon-muted"
                            />
                            <Text
                              className="max-w-32 text-2xs text-foreground-muted"
                              numberOfLines={1}
                            >
                              {item.branch}
                            </Text>
                          </View>
                        ) : null}
                        <Text className="text-2xs tabular-nums text-foreground-muted">
                          {formatRelativeTime(item.updatedAt, locale)}
                        </Text>
                      </View>
                    </View>

                    <View className="flex-row items-center justify-between gap-2">
                      <Text
                        textRole="body"
                        className="min-w-0 flex-1 font-t3-medium text-foreground"
                        numberOfLines={1}
                      >
                        {item.title || t("Untitled session", "未命名会话")}
                      </Text>
                      <SymbolView
                        name="chevron.right"
                        size={14}
                        tintColorClassName="accent-chevron"
                        type="monochrome"
                      />
                    </View>

                    {preview.length > 0 ? (
                      <Text textRole="caption" className="text-foreground-muted" numberOfLines={2}>
                        {preview}
                      </Text>
                    ) : null}
                  </Pressable>
                );
              }}
              ListEmptyComponent={
                <View className="pt-8">
                  <EmptyState
                    variant="plain"
                    title={
                      filterMode === "active"
                        ? t("No running sessions", "暂无运行中的会话")
                        : t("No sessions in this project", "该项目暂无会话")
                    }
                    detail={
                      filterMode === "active"
                        ? t(
                            "Switch to All or start a new session in this project.",
                            "可切换到「全部」查看历史会话，或直接发起新会话。",
                          )
                        : t(
                            "Start a new coding session inside this project workspace.",
                            "在该项目工作区中发起一个新的代码会话。",
                          )
                    }
                  />
                </View>
              }
            />

            <View className="border-t border-border-subtle bg-sheet px-4 pt-3 pb-3">
              <Button
                tone="primary"
                fullWidth
                icon="plus"
                label={t("Start new session in this project", "在此项目发起新会话")}
                onPress={() => {
                  void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
                  props.onStartNewSession(project);
                }}
              />
            </View>
          </SafeAreaView>
        </View>
      </SafeAreaProvider>
    </Modal>
  );
}
