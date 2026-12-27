import { isStoreInstalledAiApp } from "@t3tools/client-runtime/bot-source";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import { StackActions, useNavigation, type StaticScreenProps } from "@react-navigation/native";
import * as Haptics from "expo-haptics";
import { useMessages } from "gt-react-native";
import { useEffect, useMemo, useRef, useState } from "react";
import { Platform, Pressable, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { AppBar } from "../../components/ui/AppBar";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { NavigationRow } from "../../components/ui/NavigationRow";
import { ScreenContent } from "../../components/ui/ScreenContent";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import { cn } from "../../lib/cn";
import { BotvisMobileBotAvatar } from "../botvis/BotvisMobileBotAvatar";
import {
  localizeBuiltInBotDescription,
  resolveBotRoleLabel,
  useBotvisMobileText,
} from "../botvis/i18n";
import {
  useBotvisMobileSidebarPreferences,
  useBotvisWorkspaceSnapshot,
  useOpenBotConversation,
  usePrimaryBotvisEnvironment,
} from "../botvis/state";
import type { BotRosterItem } from "../botvis/types";
import { useSelectWorkspaceDetail } from "../layout/workspace/useSelectWorkspaceDetail";
import {
  deliverIncomingShareToThread,
  discardIncomingShare,
  useIncomingShare,
} from "./IncomingShareProvider";
import {
  formatIncomingShareBytes,
  isArchiveAttachment,
  rankAndFilterShareTargetBots,
  summarizeIncomingShare,
} from "./incoming-share-target.logic";

type IncomingShareTargetRouteParams = {
  readonly incomingShareId?: string | string[];
};

type BotDeliveryMode = "latest" | "new";

async function openBotAndDeliverShare(input: {
  readonly bot: BotRosterItem;
  readonly botMode: BotDeliveryMode;
  readonly shareId: string;
  readonly openLatestOrCreateBotConversation: ReturnType<
    typeof useOpenBotConversation
  >["openLatestOrCreateBotConversation"];
  readonly startNewBotConversation: ReturnType<
    typeof useOpenBotConversation
  >["startNewBotConversation"];
}): Promise<
  | {
      readonly status: "delivered";
      readonly environmentId: NonNullable<
        Awaited<ReturnType<ReturnType<typeof useOpenBotConversation>["startNewBotConversation"]>>
      >["environmentId"];
      readonly threadId: NonNullable<
        Awaited<ReturnType<ReturnType<typeof useOpenBotConversation>["startNewBotConversation"]>>
      >["threadId"];
    }
  | { readonly status: "unavailable" }
  | { readonly status: "failed"; readonly error: unknown }
> {
  try {
    const opened =
      input.botMode === "new"
        ? await input.startNewBotConversation(input.bot)
        : await input.openLatestOrCreateBotConversation(input.bot);
    if (!opened) {
      return { status: "unavailable" };
    }
    await deliverIncomingShareToThread({
      shareId: input.shareId,
      environmentId: opened.environmentId,
      threadId: opened.threadId,
    });
    return {
      status: "delivered",
      environmentId: opened.environmentId,
      threadId: opened.threadId,
    };
  } catch (error) {
    return { status: "failed", error };
  }
}

export function IncomingShareTargetScreen({
  route,
}: StaticScreenProps<IncomingShareTargetRouteParams | undefined>) {
  const t = useBotvisMobileText();
  const m = useMessages();
  const navigation = useNavigation();
  const selectDetail = useSelectWorkspaceDetail();
  const insets = useSafeAreaInsets();

  const routeShareId = Array.isArray(route.params?.incomingShareId)
    ? route.params.incomingShareId[0]
    : route.params?.incomingShareId;
  const { getShare, isLoading: isShareInboxLoading } = useIncomingShare();
  const incomingShare = routeShareId ? getShare(routeShareId) : null;

  const primaryEnv = usePrimaryBotvisEnvironment();
  const snapshot = useBotvisWorkspaceSnapshot(primaryEnv.environmentId);
  const sidebarPreferences = useBotvisMobileSidebarPreferences(primaryEnv.environmentId);
  const { openLatestOrCreateBotConversation, startNewBotConversation } = useOpenBotConversation();

  const [searchText, setSearchText] = useState("");
  const [botMode, setBotMode] = useState<BotDeliveryMode>("latest");
  const [busyBotId, setBusyBotId] = useState<string | null>(null);
  const transferredRef = useRef(false);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- discards unchosen incoming share on back/swipe dismissal so re-opening the same file works immediately
  useEffect(() => {
    return () => {
      if (!transferredRef.current && routeShareId) {
        void discardIncomingShare(routeShareId);
      }
    };
  }, [routeShareId]);

  const summary = useMemo(
    () => (incomingShare ? summarizeIncomingShare(incomingShare) : null),
    [incomingShare],
  );

  const visibleBots = useMemo(
    () =>
      rankAndFilterShareTargetBots({
        bots: snapshot.bots,
        pinnedBotIds: sidebarPreferences.pinnedBotIds,
        query: searchText,
      }),
    [searchText, sidebarPreferences.pinnedBotIds, snapshot.bots],
  );

  const screenTitle =
    summary && summary.fileCount > 0 ? t("Open file", "打开文件") : t("Send to", "发送到");

  const screenSubtitle = useMemo(() => {
    if (!summary) return undefined;
    const totalAttachments = summary.fileCount + summary.imageCount;
    if (totalAttachments === 1 && summary.primaryName) {
      return `${summary.primaryName} · ${formatIncomingShareBytes(summary.totalSizeBytes)}`;
    }
    if (totalAttachments > 1) {
      return t(
        `${totalAttachments} items · ${formatIncomingShareBytes(summary.totalSizeBytes)}`,
        `${totalAttachments} 个项目 · ${formatIncomingShareBytes(summary.totalSizeBytes)}`,
      );
    }
    return t("Choose a new session or a Bot", "选择新建会话或发送给 Bot");
  }, [summary, t]);

  const goBack = () => {
    if (routeShareId && !transferredRef.current) {
      transferredRef.current = true;
      void discardIncomingShare(routeShareId);
    }
    if (navigation.canGoBack()) navigation.goBack();
    else navigation.getParent()?.goBack();
  };

  const handleChooseNewSession = () => {
    if (!incomingShare || busyBotId !== null) return;
    void Haptics.selectionAsync().catch(() => {});
    transferredRef.current = true;
    navigation.dispatch(
      StackActions.replace("NewTaskProject", {
        incomingShareId: incomingShare.id,
      }),
    );
  };

  const handleChooseBot = async (bot: BotRosterItem) => {
    if (!incomingShare || busyBotId !== null) return;
    void Haptics.selectionAsync().catch(() => {});
    setBusyBotId(bot.id);
    const outcome = await openBotAndDeliverShare({
      bot,
      botMode,
      shareId: incomingShare.id,
      openLatestOrCreateBotConversation,
      startNewBotConversation,
    });
    setBusyBotId(null);
    if (outcome.status === "unavailable") {
      Dialog.alert(
        t("Environment unavailable", "环境未连接"),
        t(
          "Connect an environment before sending files to a Bot.",
          "请先连接环境，再将文件发送给 Bot。",
        ),
      );
      return;
    }
    if (outcome.status === "failed") {
      Dialog.alert(
        t("Could not open with Bot", "无法发送到 Bot"),
        (outcome.error instanceof Error
          ? (errorDisplayMessage(outcome.error, m) ?? outcome.error.message)
          : null) ?? t("Please try again.", "请稍后重试。"),
      );
      return;
    }
    transferredRef.current = true;
    selectDetail({
      name: "Thread",
      params: {
        environmentId: outcome.environmentId,
        threadId: outcome.threadId,
      },
    });
  };

  const isSearching = searchText.trim().length > 0;
  const cardRadiusClass = Platform.OS === "android" ? "rounded-[28px]" : "rounded-[24px]";

  return (
    <View collapsable={false} className="flex-1 bg-sheet">
      <AppBar
        title={screenTitle}
        subtitle={screenSubtitle}
        hideBottomBorder
        onBack={goBack}
        search={{
          value: searchText,
          onChangeText: setSearchText,
          placeholder: t("Search Bots", "搜索 Bot"),
        }}
      />

      <ScreenContent>
        <ScrollView
          contentInsetAdjustmentBehavior="automatic"
          showsVerticalScrollIndicator={false}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
          className="flex-1"
          contentContainerStyle={{
            gap: Platform.OS === "android" ? 12 : 16,
            paddingBottom: Math.max(insets.bottom, 18) + 18,
            paddingHorizontal: Platform.OS === "android" ? 16 : 20,
            paddingTop: Platform.OS === "android" ? 12 : 8,
          }}
        >
          {!incomingShare ? (
            <View
              className={cn("items-center gap-3 px-6 py-10", cardRadiusClass, "bg-grouped-card")}
            >
              {isShareInboxLoading ? (
                <AppActivityIndicator colorClassName="accent-icon-muted" />
              ) : null}
              <Text className="text-center text-base font-t3-bold text-foreground">
                {isShareInboxLoading
                  ? t("Preparing file...", "正在准备文件...")
                  : t("File no longer available", "文件已失效或已处理")}
              </Text>
              {!isShareInboxLoading ? (
                <Button label={t("Close", "关闭")} tone="secondary" onPress={goBack} />
              ) : null}
            </View>
          ) : (
            <>
              {!isSearching ? (
                <View
                  collapsable={false}
                  className={cn("gap-2.5 px-4 py-3.5 bg-grouped-card", cardRadiusClass)}
                >
                  {incomingShare.attachments.slice(0, 3).map((attachment) => {
                    const iconName =
                      attachment.type === "image"
                        ? "photo"
                        : isArchiveAttachment(attachment)
                          ? "archivebox"
                          : "doc.text";
                    return (
                      <View key={attachment.id} className="flex-row items-center gap-3">
                        <View className="h-9 w-9 items-center justify-center rounded-xl bg-surface-subtle">
                          <SymbolView
                            name={iconName}
                            size={18}
                            tintColorClassName="accent-foreground"
                            type="monochrome"
                          />
                        </View>
                        <View className="min-w-0 flex-1">
                          <Text
                            className="text-sm font-t3-bold text-foreground"
                            numberOfLines={1}
                            ellipsizeMode="middle"
                          >
                            {attachment.name}
                          </Text>
                          <Text className="text-xs text-foreground-muted" numberOfLines={1}>
                            {formatIncomingShareBytes(attachment.sizeBytes)} · {attachment.mimeType}
                          </Text>
                        </View>
                      </View>
                    );
                  })}
                  {incomingShare.attachments.length > 3 ? (
                    <Text className="text-xs text-foreground-muted">
                      {t(
                        `+${incomingShare.attachments.length - 3} more attachments`,
                        `另有 ${incomingShare.attachments.length - 3} 个附件`,
                      )}
                    </Text>
                  ) : null}
                  {summary?.textSnippet ? (
                    <Text
                      className="text-xs leading-relaxed text-foreground-muted"
                      numberOfLines={3}
                    >
                      {summary.textSnippet}
                    </Text>
                  ) : null}
                </View>
              ) : null}

              {!isSearching ? (
                <View className="gap-2">
                  <Text className="px-1 text-xs font-t3-bold uppercase tracking-wider text-foreground-muted">
                    {t("New session", "新建会话")}
                  </Text>
                  <View
                    collapsable={false}
                    className={cn("overflow-hidden bg-grouped-card", cardRadiusClass)}
                  >
                    {Platform.OS === "android" ? (
                      <NavigationRow
                        className="bg-grouped-card"
                        title={t("Start new session", "新建会话")}
                        subtitle={t(
                          "Choose a project or start without a project",
                          "选择项目或直接新建无项目对话",
                        )}
                        disabled={busyBotId !== null}
                        onPress={handleChooseNewSession}
                        leading={
                          <SymbolView
                            name="square.and.pencil"
                            size={22}
                            tintColorClassName="accent-foreground"
                            type="monochrome"
                          />
                        }
                      />
                    ) : (
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={t("Start new session", "新建会话")}
                        disabled={busyBotId !== null}
                        onPress={handleChooseNewSession}
                        className={cn(
                          "flex-row items-center gap-3 bg-grouped-card px-4 py-3.5",
                          busyBotId !== null && "opacity-45",
                        )}
                      >
                        <View className="h-9 w-9 items-center justify-center rounded-xl bg-surface-subtle">
                          <SymbolView
                            name="square.and.pencil"
                            size={18}
                            tintColorClassName="accent-foreground"
                            type="monochrome"
                          />
                        </View>
                        <View className="min-w-0 flex-1">
                          <Text className="text-base font-t3-bold leading-snug text-foreground">
                            {t("Start new session", "新建会话")}
                          </Text>
                          <Text
                            className="text-xs leading-snug text-foreground-muted"
                            numberOfLines={1}
                          >
                            {t(
                              "Choose a project or start without a project",
                              "选择项目或直接新建无项目对话",
                            )}
                          </Text>
                        </View>
                        <SymbolView
                          name="chevron.right"
                          size={14}
                          tintColorClassName="accent-chevron"
                          type="monochrome"
                        />
                      </Pressable>
                    )}
                  </View>
                </View>
              ) : null}

              <View className="gap-2">
                <View className="flex-row items-center justify-between px-1">
                  <Text className="text-xs font-t3-bold uppercase tracking-wider text-foreground-muted">
                    {t("Send to a Bot", "发送给 Bot")}
                  </Text>
                  <View className="flex-row items-center rounded-full bg-surface-subtle p-0.5">
                    <Pressable
                      accessibilityRole="button"
                      onPress={() => setBotMode("latest")}
                      className={cn(
                        "rounded-full px-2.5 py-1",
                        botMode === "latest" && "bg-grouped-card",
                      )}
                    >
                      <Text
                        className={cn(
                          "text-xs",
                          botMode === "latest"
                            ? "font-t3-bold text-foreground"
                            : "text-foreground-muted",
                        )}
                      >
                        {t("Continue", "继续对话")}
                      </Text>
                    </Pressable>
                    <Pressable
                      accessibilityRole="button"
                      onPress={() => setBotMode("new")}
                      className={cn(
                        "rounded-full px-2.5 py-1",
                        botMode === "new" && "bg-grouped-card",
                      )}
                    >
                      <Text
                        className={cn(
                          "text-xs",
                          botMode === "new"
                            ? "font-t3-bold text-foreground"
                            : "text-foreground-muted",
                        )}
                      >
                        {t("New chat", "新建对话")}
                      </Text>
                    </Pressable>
                  </View>
                </View>

                {!primaryEnv.hasConnections ? (
                  <View
                    className={cn("items-center gap-2 px-5 py-6 bg-grouped-card", cardRadiusClass)}
                  >
                    <Text className="text-center text-sm font-t3-bold text-foreground">
                      {t("No environment connected", "尚未连接环境")}
                    </Text>
                    <Text className="text-center text-xs text-foreground-muted">
                      {t(
                        "Connect a Botvis server to send files to your Bots.",
                        "连接 Botvis 服务端后即可选择 Bot 发送文件。",
                      )}
                    </Text>
                  </View>
                ) : snapshot.isLoading && visibleBots.length === 0 ? (
                  <View
                    className={cn("items-center gap-2 px-5 py-8 bg-grouped-card", cardRadiusClass)}
                  >
                    <AppActivityIndicator colorClassName="accent-icon-muted" />
                    <Text className="text-xs text-foreground-muted">
                      {t("Loading Bots...", "正在加载 Bot 列表...")}
                    </Text>
                  </View>
                ) : visibleBots.length === 0 ? (
                  <View
                    className={cn("items-center gap-2 px-5 py-6 bg-grouped-card", cardRadiusClass)}
                  >
                    <Text className="text-center text-sm font-t3-bold text-foreground">
                      {isSearching
                        ? t("No matching Bots", "没有匹配的 Bot")
                        : t("No Bots available", "暂无可用的 Bot")}
                    </Text>
                    <Text className="text-center text-xs text-foreground-muted">
                      {isSearching
                        ? t("Try another name or role.", "换个名称或角色关键词试试。")
                        : t(
                            "You can still start a new session above.",
                            "你仍然可以通过上方「新建会话」打开该文件。",
                          )}
                    </Text>
                  </View>
                ) : (
                  <View
                    collapsable={false}
                    className={cn("overflow-hidden bg-grouped-card", cardRadiusClass)}
                  >
                    {visibleBots.map((bot, index) => {
                      const roleLabel = resolveBotRoleLabel(bot, t);
                      const localizedDescription = bot.description
                        ? localizeBuiltInBotDescription(bot.description, t)
                        : null;
                      const subtitle = localizedDescription || roleLabel || undefined;
                      const isOpeningThisBot = busyBotId === bot.id;
                      const rowDisabled = busyBotId !== null || !primaryEnv.isConnected;

                      return (
                        <View
                          key={bot.id}
                          className={cn(index > 0 && "border-t border-border-subtle")}
                        >
                          <Pressable
                            accessibilityRole="button"
                            accessibilityLabel={bot.name}
                            disabled={rowDisabled}
                            onPress={() => void handleChooseBot(bot)}
                            className={cn(
                              "flex-row items-center gap-3 bg-grouped-card px-4 py-3",
                              rowDisabled && !isOpeningThisBot && "opacity-45",
                            )}
                          >
                            <BotvisMobileBotAvatar
                              botId={bot.id}
                              avatar={bot.avatar}
                              size={36}
                              state="idle"
                              storeApp={isStoreInstalledAiApp(bot)}
                              storeBadgeBorderClassName="border-grouped-card"
                            />
                            <View className="min-w-0 flex-1">
                              <View className="flex-row items-center gap-2">
                                <Text
                                  className="shrink text-base font-t3-bold leading-snug text-foreground"
                                  numberOfLines={1}
                                >
                                  {bot.name}
                                </Text>
                                {roleLabel ? (
                                  <View className="rounded-md bg-surface-subtle px-1.5 py-0.5">
                                    <Text
                                      className="text-[11px] text-foreground-muted"
                                      numberOfLines={1}
                                    >
                                      {roleLabel}
                                    </Text>
                                  </View>
                                ) : null}
                              </View>
                              {subtitle ? (
                                <Text
                                  className="text-xs leading-snug text-foreground-muted"
                                  numberOfLines={1}
                                >
                                  {subtitle}
                                </Text>
                              ) : null}
                            </View>
                            {isOpeningThisBot ? (
                              <AppActivityIndicator
                                size="small"
                                colorClassName="accent-icon-muted"
                              />
                            ) : (
                              <SymbolView
                                name="chevron.right"
                                size={14}
                                tintColorClassName="accent-chevron"
                                type="monochrome"
                              />
                            )}
                          </Pressable>
                        </View>
                      );
                    })}
                  </View>
                )}
              </View>
            </>
          )}
        </ScrollView>
      </ScreenContent>
    </View>
  );
}
