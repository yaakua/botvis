import { proactiveChatDraft, type ProactiveChatItem } from "@t3tools/shared/botvisProactive";
import * as Haptics from "expo-haptics";
import { Pressable, ScrollView, useWindowDimensions, View } from "react-native";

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

  if (
    !proactiveItems.length &&
    pendingProjectActions.length === 0 &&
    pendingMemoryProposals.length === 0
  ) {
    return null;
  }

  return (
    <View className="shrink-0 px-4 pb-2.5">
      <ScrollView
        style={{ maxHeight: maxListHeight }}
        contentContainerClassName="gap-2"
        nestedScrollEnabled
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator
      >
        {proactiveItems.map((item) => (
          <View
            key={item.id}
            className="gap-1.5 rounded-2xl border border-border-subtle bg-card px-3.5 py-2.5"
          >
            <Text textRole="footnote" className="font-t3-semibold text-foreground">
              {item.position ? item.position + ". " : ""}
              {item.title}
            </Text>
            <Text textRole="footnote" className="text-foreground">
              {item.whatFound}
            </Text>
            {item.whatCanDo ? (
              <Text textRole="footnote" className="text-muted-foreground">
                {item.whatCanDo}
              </Text>
            ) : null}
            <View className="flex-row items-center gap-2">
              <Text textRole="caption" className="flex-1 text-muted-foreground">
                {t("Reply here to continue", "直接回复即可在这里继续")}
              </Text>
              <Pressable
                accessibilityRole="button"
                disabled={!canOperateThread || !onNewChat}
                className="rounded-xl border border-border-subtle px-3 py-2 active:opacity-75 disabled:opacity-50"
                onPress={() => onNewChat?.(proactiveChatDraft(item))}
              >
                <Text textRole="caption" className="font-t3-semibold text-foreground">
                  {t("New chat", "新建会话")}
                </Text>
              </Pressable>
            </View>
          </View>
        ))}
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
    </View>
  );
}
