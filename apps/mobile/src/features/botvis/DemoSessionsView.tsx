import { LegendList } from "@legendapp/list/react-native";
import { useNavigation } from "@react-navigation/native";
import * as Haptics from "expo-haptics";
import { useState } from "react";
import { Platform, Pressable, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { StatusPill } from "../../components/StatusPill";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { EmptyState } from "../../components/ui/EmptyState";
import { useBarOverlap } from "../../components/ui/useBarInset";
import { NativeScrollView } from "../../native/NativeScrollViewMarker";
import { useNativeColumnLayoutMetrics } from "../../native/native-layout-metrics";
import { useWorkspaceTabs } from "../layout/workspace/WorkspaceTabsContext";
import { openSettings } from "../settings/settings-navigation";
import { BotvisMobileBotAvatar } from "./BotvisMobileBotAvatar";
import { DemoConversationModal } from "./DemoConversationModal";
import { DemoModeBanner } from "./DemoModeBanner";
import {
  type DemoProjectSession,
  type DemoProjectSessionStatus,
  disableBotvisDemoMode,
  getDemoBots,
  getDemoProjects,
  getDemoProjectSessions,
  useDemoWorkspaceRevision,
} from "./demoWorkspace";
import { formatRelativeTime, useBotvisMobileLocale, useBotvisMobileText } from "./i18n";

type DemoSessionStatusFilter = "all" | "attention" | "running" | "unread";

function statusMeta(
  status: DemoProjectSessionStatus,
  t: (en: string, zh: string) => string,
): {
  readonly label: string;
  readonly dotClassName: string;
  readonly pillClassName: string;
  readonly textClassName: string;
  readonly breathing?: boolean;
} {
  switch (status) {
    case "running":
      return {
        label: t("Running", "运行中"),
        dotClassName: "bg-adaptive-sky-600-400",
        pillClassName: "bg-adaptive-sky-500-a12-a16",
        textClassName: "text-adaptive-sky-700-300",
        breathing: true,
      };
    case "attention":
      return {
        label: t("Approval", "待审批"),
        dotClassName: "bg-adaptive-amber-700-400",
        pillClassName: "bg-adaptive-amber-500-a12-a16",
        textClassName: "text-adaptive-amber-700-300",
      };
    case "unread":
      return {
        label: t("Unread", "未读"),
        dotClassName: "bg-adaptive-emerald-600-400",
        pillClassName: "bg-adaptive-emerald-500-a12-a16",
        textClassName: "text-adaptive-emerald-700-300",
      };
    default:
      return {
        label: t("Done", "已完成"),
        dotClassName: "bg-foreground-tertiary",
        pillClassName: "bg-subtle",
        textClassName: "text-foreground-muted",
      };
  }
}

export function DemoSessionsView(props: { readonly searchQuery: string }) {
  const t = useBotvisMobileText();
  const locale = useBotvisMobileLocale();
  const navigation = useNavigation();
  const workspace = useWorkspaceTabs();
  const insets = useSafeAreaInsets();
  const barOverlap = useBarOverlap();
  const columnSafeBottom = useNativeColumnLayoutMetrics()?.safeArea.bottom;
  const bottomSafeArea =
    Platform.OS === "ios" ? (columnSafeBottom ?? insets.bottom) : insets.bottom;
  const revision = useDemoWorkspaceRevision();

  const [statusFilter, setStatusFilter] = useState<DemoSessionStatusFilter>("all");
  const [activeSession, setActiveSession] = useState<DemoProjectSession | null>(null);

  const sessions = revision >= 0 ? getDemoProjectSessions() : [];
  const bots = revision >= 0 ? getDemoBots() : [];
  const projects = getDemoProjects();
  const botById = new Map(bots.map((bot) => [bot.id, bot]));
  const projectById = new Map(projects.map((proj) => [proj.id, proj]));

  const normalizedQuery = props.searchQuery.trim().toLowerCase();
  const attentionCount = sessions.filter((s) => s.status === "attention").length;
  const runningCount = sessions.filter((s) => s.status === "running").length;
  const unreadCount = sessions.filter((s) => s.status === "unread").length;

  const filtered = sessions.filter((session) => {
    if (statusFilter !== "all" && session.status !== statusFilter) return false;
    if (!normalizedQuery) return true;
    const project = projectById.get(session.projectId);
    const bot = botById.get(session.botId);
    return (
      session.title.toLowerCase().includes(normalizedQuery) ||
      session.branch.toLowerCase().includes(normalizedQuery) ||
      session.preview.toLowerCase().includes(normalizedQuery) ||
      (project?.name.toLowerCase().includes(normalizedQuery) ?? false) ||
      (bot?.name.toLowerCase().includes(normalizedQuery) ?? false)
    );
  });

  const activeBot = activeSession ? (botById.get(activeSession.botId) ?? bots[0] ?? null) : null;
  const activeProject = activeSession ? (projectById.get(activeSession.projectId) ?? null) : null;

  return (
    <View className="flex-1 bg-screen">
      <View
        style={{ paddingTop: barOverlap + 10 }}
        className="border-b border-border-subtle bg-screen px-3.5 pb-2"
      >
        <View className="flex-row flex-wrap items-center justify-between gap-2">
          <Text textRole="caption" className="text-foreground-muted">
            {t("{count} sample sessions", "{count} 个示例会话").replace(
              "{count}",
              String(sessions.length),
            )}
          </Text>
          <View className="flex-row flex-wrap items-center gap-1.5">
            {attentionCount > 0 || statusFilter === "attention" ? (
              <StatusPill
                size="compact"
                dotClassName="bg-adaptive-amber-700-400"
                label={t(`Alert ${attentionCount}`, `待处理 ${attentionCount}`)}
                pillClassName="bg-adaptive-amber-500-a12-a16"
                textClassName="text-adaptive-amber-700-300"
                selected={statusFilter === "attention"}
                selectedClassName="border border-adaptive-amber-700-400"
                onPress={() => {
                  void Haptics.selectionAsync().catch(() => {});
                  setStatusFilter((curr) => (curr === "attention" ? "all" : "attention"));
                }}
              />
            ) : null}
            {unreadCount > 0 || statusFilter === "unread" ? (
              <StatusPill
                size="compact"
                dotClassName="bg-adaptive-emerald-600-400"
                label={t(`Unread ${unreadCount}`, `未读 ${unreadCount}`)}
                pillClassName="bg-adaptive-emerald-500-a12-a16"
                textClassName="text-adaptive-emerald-700-300"
                selected={statusFilter === "unread"}
                selectedClassName="border border-adaptive-emerald-600-400"
                onPress={() => {
                  void Haptics.selectionAsync().catch(() => {});
                  setStatusFilter((curr) => (curr === "unread" ? "all" : "unread"));
                }}
              />
            ) : null}
            {runningCount > 0 || statusFilter === "running" ? (
              <StatusPill
                size="compact"
                dotClassName="bg-adaptive-sky-600-400"
                breathing={runningCount > 0}
                label={t(`Running ${runningCount}`, `运行中 ${runningCount}`)}
                pillClassName="bg-adaptive-sky-500-a12-a16"
                textClassName="text-adaptive-sky-700-300"
                selected={statusFilter === "running"}
                selectedClassName="border border-adaptive-sky-600-400"
                onPress={() => {
                  void Haptics.selectionAsync().catch(() => {});
                  setStatusFilter((curr) => (curr === "running" ? "all" : "running"));
                }}
              />
            ) : null}
          </View>
        </View>
      </View>

      <LegendList
        style={{ flex: 1 }}
        data={filtered}
        extraData={{ locale, statusFilter, revision }}
        keyExtractor={(item) => item.id}
        estimatedItemSize={120}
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
          const project = projectById.get(item.projectId);
          const bot = botById.get(item.botId);
          const tone = statusMeta(item.status, t);
          return (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={item.title}
              onPress={() => {
                void Haptics.selectionAsync().catch(() => {});
                setActiveSession(item);
              }}
              className="mb-2.5 gap-2 rounded-[18px] border border-border-subtle bg-card p-3.5 active:opacity-75"
            >
              <View className="flex-row items-center justify-between gap-2">
                <View className="min-w-0 flex-1 flex-row items-center gap-1.5">
                  <StatusPill
                    size="compact"
                    label={tone.label}
                    dotClassName={tone.dotClassName}
                    pillClassName={tone.pillClassName}
                    textClassName={tone.textClassName}
                  />
                  {bot ? (
                    <View className="min-w-0 shrink flex-row items-center gap-1">
                      <BotvisMobileBotAvatar avatar={bot.avatar} botId={bot.id} size={18} />
                      <Text
                        className="shrink text-2xs font-t3-medium text-foreground-muted"
                        numberOfLines={1}
                      >
                        {bot.name}
                      </Text>
                    </View>
                  ) : null}
                </View>
                <Text className="shrink-0 text-2xs tabular-nums text-foreground-tertiary">
                  {formatRelativeTime(item.updatedAt, locale)}
                </Text>
              </View>

              <View className="flex-row items-center justify-between gap-2">
                <Text
                  textRole="body"
                  className="min-w-0 flex-1 font-t3-semibold text-foreground"
                  numberOfLines={1}
                >
                  {item.title}
                </Text>
                <SymbolView
                  name="chevron.right"
                  size={12}
                  tintColorClassName="accent-chevron"
                  type="monochrome"
                />
              </View>

              <Text textRole="caption" className="text-foreground-muted" numberOfLines={2}>
                {item.preview}
              </Text>

              <View className="flex-row flex-wrap items-center gap-2 pt-0.5">
                {project ? (
                  <View className="flex-row items-center gap-1 rounded-md bg-subtle px-2 py-0.5">
                    <SymbolView name="folder" size={10} tintColorClassName="accent-icon-muted" />
                    <Text
                      className="font-mono text-2xs text-foreground-secondary"
                      numberOfLines={1}
                    >
                      {project.name}
                    </Text>
                  </View>
                ) : null}
                <View className="flex-row items-center gap-1 rounded-md bg-subtle px-2 py-0.5">
                  <SymbolView
                    name="arrow.branch"
                    size={10}
                    tintColorClassName="accent-icon-muted"
                  />
                  <Text
                    className="max-w-40 font-mono text-2xs text-foreground-muted"
                    numberOfLines={1}
                  >
                    {item.branch}
                  </Text>
                </View>
                {item.fileCount > 0 ? (
                  <View className="flex-row items-center gap-1 rounded-md bg-subtle px-2 py-0.5">
                    <SymbolView name="file.diff" size={10} tintColorClassName="accent-icon-muted" />
                    <Text className="text-2xs text-foreground-muted">
                      {t("{count} files", "{count} 个文件").replace(
                        "{count}",
                        String(item.fileCount),
                      )}
                    </Text>
                  </View>
                ) : null}
              </View>
            </Pressable>
          );
        }}
        ListEmptyComponent={
          <View className="pt-8">
            <EmptyState
              variant="plain"
              title={t("No matching sample sessions", "未找到匹配的示例会话")}
              detail={t(
                "Reset the filter or search keyword to view all sample sessions.",
                "重置筛选或清空搜索关键词后可查看全部示例会话。",
              )}
              actionLabel={statusFilter !== "all" ? t("Show all", "查看全部") : undefined}
              onAction={statusFilter !== "all" ? () => setStatusFilter("all") : undefined}
            />
          </View>
        }
      />

      <DemoConversationModal
        visible={activeSession !== null}
        botId={activeBot?.id ?? null}
        botAvatar={activeBot?.avatar}
        conversationId={activeSession?.conversationId ?? null}
        title={activeBot?.name ?? "Botvis"}
        subtitle={
          activeProject && activeSession
            ? `${activeProject.name} · ${activeSession.branch}`
            : activeSession?.title
        }
        onClose={() => setActiveSession(null)}
        onConnectHost={() => openSettings(navigation, "SettingsEnvironmentNew")}
      />
    </View>
  );
}
