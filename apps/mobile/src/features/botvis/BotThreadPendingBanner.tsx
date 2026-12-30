import { proactiveChatDraft, type ProactiveChatItem } from "@t3tools/shared/botvisProactive";
import * as Haptics from "expo-haptics";
import { useState } from "react";
import { Modal, Platform, Pressable, ScrollView, useWindowDimensions, View } from "react-native";
import {
  SafeAreaProvider,
  SafeAreaView,
  initialWindowMetrics,
} from "react-native-safe-area-context";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { cn } from "../../lib/cn";
import { computePendingBannerMaxListHeight } from "./botPendingActions.logic";
import { useBotvisMobileText } from "./i18n";
import type { PendingThreadProjectAction } from "./threadContext.logic";
import type { BotMemoryProposal } from "./types";

export interface BotThreadPendingBannerProps {
  readonly proactiveItems?: readonly ProactiveChatItem[] | undefined;
  readonly onNewChat?: ((prompt: string) => void) | undefined;
  readonly pendingInboxCount?: number | undefined;
  readonly onOpenPendingInbox?: (() => void) | undefined;
  readonly pendingProjectActions: ReadonlyArray<PendingThreadProjectAction>;
  readonly pendingMemoryProposals: ReadonlyArray<BotMemoryProposal>;
  readonly busyKey: string | null;
  readonly canOperateThread: boolean;
  readonly onOpenProjectAction: (action: PendingThreadProjectAction) => void;
  readonly onCancelProjectAction: (action: PendingThreadProjectAction) => void;
  readonly onResolveMemoryProposal: (
    proposal: BotMemoryProposal,
    decision: "accept" | "reject",
  ) => void;
}

function memoryScopeLabel(
  scope: BotMemoryProposal["targetScope"],
  t: (en: string, zh: string) => string,
): string {
  switch (scope) {
    case "global":
      return t("Global", "全局");
    case "bot":
      return t("Bot", "Bot");
    case "skill":
      return t("Skill", "技能");
    default:
      return t("Project", "项目");
  }
}

export function BotThreadPendingBanner({
  proactiveItems = [],
  onNewChat,
  pendingInboxCount = 0,
  onOpenPendingInbox,
  pendingProjectActions,
  pendingMemoryProposals,
  busyKey,
  canOperateThread,
  onOpenProjectAction,
  onCancelProjectAction,
  onResolveMemoryProposal,
}: BotThreadPendingBannerProps) {
  const t = useBotvisMobileText();
  const { height: windowHeight } = useWindowDimensions();
  const maxListHeight = computePendingBannerMaxListHeight(windowHeight);
  const [proactiveSheetOpen, setProactiveSheetOpen] = useState(false);
  const [attachedFollowUp, setAttachedFollowUp] = useState<ProactiveChatItem | null>(null);

  const hasMergedAttention = pendingInboxCount > 0 || proactiveItems.length > 0;
  const hasInlineProposals = pendingProjectActions.length > 0 || pendingMemoryProposals.length > 0;

  if (!hasMergedAttention && !hasInlineProposals && attachedFollowUp === null) {
    return null;
  }

  const mergedPillLabel = (() => {
    const parts: string[] = [];
    if (pendingInboxCount > 0) {
      parts.push(t(`${pendingInboxCount} pending`, `${pendingInboxCount} 项待处理`));
    }
    if (proactiveItems.length > 0) {
      const firstTitle = proactiveItems[0]?.title?.trim();
      parts.push(
        pendingInboxCount === 0 && proactiveItems.length === 1 && firstTitle
          ? t(`Follow-up: ${firstTitle}`, `跟进建议：${firstTitle}`)
          : t(`${proactiveItems.length} follow-up`, `${proactiveItems.length} 条跟进建议`),
      );
    }
    return parts.join(" · ");
  })();

  const handlePressMergedPill = () => {
    void Haptics.selectionAsync();
    if (pendingInboxCount > 0 && proactiveItems.length === 0 && onOpenPendingInbox) {
      onOpenPendingInbox();
      return;
    }
    setProactiveSheetOpen(true);
  };

  return (
    <View className="shrink-0 gap-1.5 px-4 pb-2">
      {hasInlineProposals ? (
        <ScrollView
          style={{ maxHeight: maxListHeight }}
          contentContainerClassName="gap-2"
          nestedScrollEnabled
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator
        >
          {pendingProjectActions.map((item) => {
            const isBusy = busyKey === `project-action:${item.messageId}`;
            return (
              <View
                key={item.messageId}
                className="gap-2 rounded-2xl border border-amber-500/40 bg-card px-3.5 py-2.5"
              >
                <View className="flex-row items-center justify-between gap-2">
                  <View className="min-w-0 flex-1 flex-row items-center gap-2">
                    <View className="size-2 shrink-0 rounded-full bg-amber-500" />
                    <Text
                      textRole="footnote"
                      numberOfLines={1}
                      className="min-w-0 flex-1 font-t3-semibold text-foreground"
                    >
                      {item.proposal.title}
                    </Text>
                  </View>
                  <View className="shrink-0 rounded-full bg-adaptive-amber-500-a12-a16 px-2 py-0.5">
                    <Text textRole="micro" className="font-t3-medium text-adaptive-amber-700-300">
                      {t("Needs confirmation", "待确认项目")}
                    </Text>
                  </View>
                </View>
                <View className="flex-row items-center gap-2">
                  <Pressable
                    accessibilityRole="button"
                    disabled={!canOperateThread || busyKey !== null}
                    onPress={() => {
                      void Haptics.selectionAsync();
                      onOpenProjectAction(item);
                    }}
                    className={cn(
                      "flex-row items-center gap-1.5 rounded-xl bg-amber-500 px-3 py-1.5 active:opacity-80",
                      (!canOperateThread || busyKey !== null) && "opacity-50",
                    )}
                  >
                    <SymbolView name="folder.fill" size={12} tintColor="#ffffff" />
                    <Text textRole="micro" className="font-t3-bold text-white">
                      {isBusy
                        ? t("Working…", "处理中…")
                        : t("Select & Confirm Projects", "确认要操作的项目")}
                    </Text>
                  </Pressable>
                  <Pressable
                    accessibilityRole="button"
                    disabled={!canOperateThread || busyKey !== null}
                    onPress={() => {
                      void Haptics.selectionAsync();
                      onCancelProjectAction(item);
                    }}
                    className={cn(
                      "rounded-xl border border-border bg-subtle px-3 py-1.5 active:opacity-80",
                      (!canOperateThread || busyKey !== null) && "opacity-50",
                    )}
                  >
                    <Text textRole="micro" className="font-t3-medium text-foreground">
                      {t("Cancel", "取消")}
                    </Text>
                  </Pressable>
                </View>
              </View>
            );
          })}

          {pendingMemoryProposals.map((proposal) => {
            const isBusy = busyKey === `memory:${proposal.id}`;
            return (
              <View
                key={proposal.id}
                className="gap-2 rounded-2xl border border-border-subtle bg-card px-3.5 py-2.5"
              >
                <View className="flex-row items-center justify-between gap-2">
                  <Text textRole="footnote" className="font-t3-semibold text-foreground">
                    {t("Memory proposal", "待确认记忆提议")}
                  </Text>
                  <View className="rounded-full bg-subtle px-2 py-0.5">
                    <Text textRole="micro" className="font-t3-medium text-foreground-secondary">
                      {memoryScopeLabel(proposal.targetScope, t)}
                    </Text>
                  </View>
                </View>
                <Text
                  textRole="micro"
                  numberOfLines={2}
                  className="leading-4 text-foreground-secondary"
                >
                  {proposal.proposedSummary || proposal.proposedContent}
                </Text>
                <View className="flex-row items-center gap-2">
                  <Pressable
                    accessibilityRole="button"
                    disabled={!canOperateThread || busyKey !== null}
                    onPress={() => {
                      void Haptics.selectionAsync();
                      onResolveMemoryProposal(proposal, "accept");
                    }}
                    className={cn(
                      "rounded-xl bg-amber-500 px-3 py-1.5 active:opacity-80",
                      (!canOperateThread || busyKey !== null) && "opacity-50",
                    )}
                  >
                    <Text textRole="micro" className="font-t3-bold text-white">
                      {isBusy ? t("Working…", "处理中…") : t("Approve", "同意")}
                    </Text>
                  </Pressable>
                  <Pressable
                    accessibilityRole="button"
                    disabled={!canOperateThread || busyKey !== null}
                    onPress={() => {
                      void Haptics.selectionAsync();
                      onResolveMemoryProposal(proposal, "reject");
                    }}
                    className={cn(
                      "rounded-xl border border-border bg-subtle px-3 py-1.5 active:opacity-80",
                      (!canOperateThread || busyKey !== null) && "opacity-50",
                    )}
                  >
                    <Text textRole="micro" className="font-t3-medium text-foreground">
                      {t("Reject", "拒绝")}
                    </Text>
                  </Pressable>
                </View>
              </View>
            );
          })}
        </ScrollView>
      ) : null}

      {/* Compact Follow-up Context Chip (replaces dumping 6 lines of draft text into the editor) */}
      {attachedFollowUp ? (
        <View className="min-h-10 flex-row items-center gap-2 rounded-2xl border border-primary/35 bg-primary/10 px-3 py-1.5">
          <SymbolView
            name="arrow.right.circle"
            size={12}
            tintColorClassName="accent-primary-text"
          />
          <Text
            textRole="caption"
            numberOfLines={1}
            className="min-w-0 flex-1 font-t3-medium text-primary-text"
          >
            {t(`Follow-up: ${attachedFollowUp.title}`, `跟进：${attachedFollowUp.title}`)}
          </Text>
          <Pressable
            accessibilityRole="button"
            disabled={!canOperateThread || !onNewChat}
            onPress={() => {
              void Haptics.selectionAsync();
              const target = attachedFollowUp;
              setAttachedFollowUp(null);
              onNewChat?.(proactiveChatDraft(target));
            }}
            className={cn(
              "rounded-full bg-primary px-2.5 py-1 active:opacity-80",
              (!canOperateThread || !onNewChat) && "opacity-50",
            )}
          >
            <Text textRole="micro" className="font-t3-bold text-primary-foreground">
              {t("Start", "新建发送")}
            </Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t("Remove follow-up", "移除跟进")}
            hitSlop={6}
            onPress={() => setAttachedFollowUp(null)}
            className="p-0.5 active:opacity-70"
          >
            <SymbolView name="xmark" size={12} tintColorClassName="accent-primary-text" />
          </Pressable>
        </View>
      ) : null}

      {/* Single compact 1-line merged pill for Pending Inbox + Proactive Follow-ups */}
      {hasMergedAttention ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={mergedPillLabel}
          onPress={handlePressMergedPill}
          className={cn(
            "min-h-9 flex-row items-center gap-2 rounded-full border px-3.5 py-1.5 active:opacity-80",
            pendingInboxCount > 0
              ? "border-amber-500/35 bg-adaptive-amber-500-a12-a16"
              : "border-border-subtle bg-card",
          )}
        >
          <View
            className={cn(
              "size-2 shrink-0 rounded-full",
              pendingInboxCount > 0 ? "bg-adaptive-amber-700-400" : "bg-primary",
            )}
          />
          <Text
            textRole="caption"
            numberOfLines={1}
            className={cn(
              "min-w-0 flex-1 font-t3-semibold",
              pendingInboxCount > 0 ? "text-adaptive-amber-700-300" : "text-foreground",
            )}
          >
            {mergedPillLabel}
          </Text>
          <SymbolView
            name="chevron.right"
            size={11}
            tintColorClassName={
              pendingInboxCount > 0 ? "accent-adaptive-amber-700-400" : "accent-icon-muted"
            }
          />
        </Pressable>
      ) : null}

      {/* Compact Proactive & Attention Sheet */}
      <Modal
        visible={proactiveSheetOpen}
        animationType="slide"
        presentationStyle={Platform.OS === "ios" ? "pageSheet" : "fullScreen"}
        onRequestClose={() => setProactiveSheetOpen(false)}
      >
        {proactiveSheetOpen ? (
          <SafeAreaProvider initialMetrics={initialWindowMetrics} style={{ flex: 1 }}>
            <View className="flex-1 bg-sheet">
              <SafeAreaView
                edges={Platform.OS === "ios" ? ["bottom"] : ["top", "bottom"]}
                style={{ flex: 1 }}
              >
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={t("Close", "关闭")}
                  onPress={() => setProactiveSheetOpen(false)}
                  className="items-center pt-2.5 pb-1"
                >
                  <View className="h-1 w-9 rounded-full bg-border" />
                </Pressable>
                <View className="flex-row items-center justify-between border-b border-border-subtle px-4 pt-1 pb-3">
                  <Text textRole="title" className="font-t3-bold text-foreground">
                    {t("Attention & Follow-ups", "待处理与跟进建议")}
                  </Text>
                  <Pressable
                    accessibilityRole="button"
                    onPress={() => setProactiveSheetOpen(false)}
                    className="min-h-9 items-center justify-center rounded-full bg-subtle px-3.5 active:opacity-75"
                  >
                    <Text textRole="caption" className="font-t3-semibold text-foreground">
                      {t("Done", "完成")}
                    </Text>
                  </Pressable>
                </View>

                <ScrollView
                  className="flex-1"
                  contentContainerClassName="gap-3 px-4 pt-4 pb-8"
                  showsVerticalScrollIndicator={false}
                >
                  {pendingInboxCount > 0 && onOpenPendingInbox ? (
                    <Pressable
                      accessibilityRole="button"
                      onPress={() => {
                        setProactiveSheetOpen(false);
                        onOpenPendingInbox();
                      }}
                      className="flex-row items-center gap-3 rounded-2xl border border-amber-500/35 bg-adaptive-amber-500-a12-a16 p-3.5 active:opacity-80"
                    >
                      <View className="size-2.5 shrink-0 rounded-full bg-adaptive-amber-700-400" />
                      <View className="min-w-0 flex-1">
                        <Text
                          textRole="footnote"
                          className="font-t3-bold text-adaptive-amber-700-300"
                        >
                          {t(
                            `Quick triage ${pendingInboxCount} pending items`,
                            `快速连清 ${pendingInboxCount} 项待处理`,
                          )}
                        </Text>
                        <Text textRole="caption" className="text-foreground-muted">
                          {t(
                            "Clear insights & approvals one by one without switching chats",
                            "逐条确认或忽略洞察与审批，支持 3 秒撤销",
                          )}
                        </Text>
                      </View>
                      <SymbolView
                        name="chevron.right"
                        size={13}
                        tintColorClassName="accent-adaptive-amber-700-400"
                      />
                    </Pressable>
                  ) : null}

                  {proactiveItems.map((item) => (
                    <View
                      key={item.id}
                      className="gap-2 rounded-2xl border border-border-subtle bg-card p-3.5"
                    >
                      <Text textRole="footnote" className="font-t3-bold text-foreground">
                        {item.position ? `${item.position}. ` : ""}
                        {item.title}
                      </Text>
                      <Text
                        textRole="footnote"
                        className="leading-relaxed text-foreground-secondary"
                      >
                        {item.whatFound}
                      </Text>
                      {item.whatCanDo ? (
                        <Text textRole="caption" className="text-foreground-muted">
                          {item.whatCanDo}
                        </Text>
                      ) : null}
                      <View className="flex-row items-center justify-end gap-2 pt-1">
                        <Pressable
                          accessibilityRole="button"
                          disabled={!canOperateThread || !onNewChat}
                          onPress={() => {
                            void Haptics.selectionAsync();
                            setAttachedFollowUp(item);
                            setProactiveSheetOpen(false);
                          }}
                          className={cn(
                            "min-h-9 items-center justify-center rounded-xl border border-border bg-subtle px-3 active:opacity-80",
                            (!canOperateThread || !onNewChat) && "opacity-50",
                          )}
                        >
                          <Text textRole="caption" className="font-t3-semibold text-foreground">
                            {t("Attach chip", "挂到输入框")}
                          </Text>
                        </Pressable>
                        <Pressable
                          accessibilityRole="button"
                          disabled={!canOperateThread || !onNewChat}
                          onPress={() => {
                            void Haptics.selectionAsync();
                            setProactiveSheetOpen(false);
                            onNewChat?.(proactiveChatDraft(item));
                          }}
                          className={cn(
                            "min-h-9 items-center justify-center rounded-xl bg-primary px-3.5 active:opacity-80",
                            (!canOperateThread || !onNewChat) && "opacity-50",
                          )}
                        >
                          <Text
                            textRole="caption"
                            className="font-t3-semibold text-primary-foreground"
                          >
                            {t("Start new chat", "新建会话")}
                          </Text>
                        </Pressable>
                      </View>
                    </View>
                  ))}
                </ScrollView>
              </SafeAreaView>
            </View>
          </SafeAreaProvider>
        ) : null}
      </Modal>
    </View>
  );
}
