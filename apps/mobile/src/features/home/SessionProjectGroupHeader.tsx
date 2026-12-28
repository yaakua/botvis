import * as Haptics from "expo-haptics";
import { Pressable, View } from "react-native";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { ProjectFavicon } from "../../components/ProjectFavicon";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { cn } from "../../lib/cn";
import { formatRelativeTime, useBotvisMobileLocale, useBotvisMobileText } from "../botvis/i18n";
import type { GroupedSessionGroup } from "./groupedSessionList.logic";

export function SessionProjectGroupHeader(props: {
  readonly group: GroupedSessionGroup;
  readonly first: boolean;
  readonly pane?: "screen" | "sidebar";
  readonly onToggleExpand: (groupKey: string, nextExpanded: boolean) => void;
  readonly onCreateSession?: (() => void) | undefined;
  readonly creatingSession?: boolean | undefined;
}) {
  const t = useBotvisMobileText();
  const locale = useBotvisMobileLocale();
  const { group, first } = props;
  const isSidebar = props.pane === "sidebar";
  const canToggle = group.totalCount > 0;
  const isOpenCard = group.expanded && group.totalCount > 0;
  const displayTitle = group.kind === "bots" ? t("Bot Sessions", "Bot 会话") : group.title;
  const latestLabel =
    !group.expanded && group.latestActivityIso
      ? formatRelativeTime(group.latestActivityIso, locale)
      : null;

  return (
    <View
      className={cn(
        "border-border-subtle bg-card",
        isSidebar ? "mx-2" : "mx-3.5",
        first ? "mt-3" : "mt-3",
        isOpenCard
          ? isSidebar
            ? "rounded-t-xl border-x border-t"
            : "rounded-t-[18px] border-x border-t"
          : isSidebar
            ? "rounded-xl border"
            : "rounded-[18px] border",
      )}
    >
      <View
        className={cn(
          "flex-row items-center gap-2",
          isSidebar ? "px-2.5 py-2" : "px-3.5 py-3",
          isOpenCard && "border-b border-border-subtle",
        )}
      >
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={
            canToggle
              ? `${displayTitle}, ${group.totalCount} ${t("sessions", "个会话")}`
              : displayTitle
          }
          accessibilityState={canToggle ? { expanded: group.expanded } : undefined}
          disabled={!canToggle}
          onPress={() => {
            if (!canToggle) return;
            void Haptics.selectionAsync().catch(() => {});
            props.onToggleExpand(group.key, !group.expanded);
          }}
          className="min-h-[34px] min-w-0 flex-1 flex-row items-center gap-2.5 active:opacity-75"
        >
          {group.kind === "bots" ? (
            <View
              className={cn(
                "shrink-0 items-center justify-center rounded-[9px] bg-primary/14",
                isSidebar ? "size-[22px]" : "size-[28px]",
              )}
            >
              <SymbolView
                name="robot"
                size={isSidebar ? 13 : 15}
                tintColorClassName="accent-primary"
              />
            </View>
          ) : group.representative && !group.isScratch ? (
            <View className="shrink-0 items-center justify-center">
              <ProjectFavicon
                environmentId={group.representative.environmentId}
                faviconPath={group.representative.faviconPath}
                projectIcon={group.representative.projectIcon}
                size={isSidebar ? 22 : 28}
                projectTitle={group.title}
                workspaceRoot={group.representative.workspaceRoot}
              />
            </View>
          ) : (
            <View
              className={cn(
                "shrink-0 items-center justify-center rounded-[9px] border border-border-subtle/55 bg-card-alt",
                isSidebar ? "size-[22px]" : "size-[28px]",
              )}
            >
              <SymbolView
                name="folder"
                size={isSidebar ? 12 : 14}
                tintColorClassName="accent-foreground-muted"
              />
            </View>
          )}

          <View className="min-w-0 flex-1 flex-row items-center gap-2">
            <Text
              textRole="footnote"
              numberOfLines={1}
              className={cn(
                "shrink text-[15px]",
                group.hasPriority
                  ? "font-t3-bold text-foreground"
                  : "font-t3-semibold text-foreground",
              )}
            >
              {displayTitle}
            </Text>
            {group.totalCount > 0 ? (
              <View className="shrink-0 rounded-full border border-border-subtle/55 bg-card-alt px-2 py-[1px]">
                <Text
                  textRole="micro"
                  className="font-t3-medium tabular-nums text-foreground-muted"
                >
                  {group.totalCount}
                </Text>
              </View>
            ) : (
              <Text textRole="micro" className="shrink-0 text-foreground-tertiary">
                {t("Empty", "暂无")}
              </Text>
            )}
          </View>

          <View className="shrink-0 flex-row items-center gap-1.5">
            {group.abnormalCount > 0 ? (
              <View className="flex-row items-center gap-1 rounded-full bg-adaptive-amber-500-a12-a16 px-1.5 py-0.5">
                <View className="size-1.5 rounded-full bg-adaptive-amber-700-400" />
                <Text
                  textRole="micro"
                  className="font-t3-semibold tabular-nums text-adaptive-amber-700-300"
                >
                  {group.abnormalCount}
                </Text>
              </View>
            ) : null}
            {group.unreadCount > 0 ? (
              <View className="flex-row items-center gap-1 rounded-full bg-adaptive-emerald-500-a12-a16 px-1.5 py-0.5">
                <View className="size-1.5 rounded-full bg-adaptive-emerald-600-400" />
                <Text
                  textRole="micro"
                  className="font-t3-semibold tabular-nums text-adaptive-emerald-700-300"
                >
                  {group.unreadCount}
                </Text>
              </View>
            ) : null}
            {group.runningCount > 0 ? (
              <View className="flex-row items-center gap-1 rounded-full bg-adaptive-sky-500-a12-a16 px-1.5 py-0.5">
                <View className="size-1.5 rounded-full bg-adaptive-sky-600-400" />
                <Text
                  textRole="micro"
                  className="font-t3-semibold tabular-nums text-adaptive-sky-700-300"
                >
                  {group.runningCount}
                </Text>
              </View>
            ) : null}
            {latestLabel && !group.hasPriority ? (
              <Text textRole="micro" className="tabular-nums text-foreground-tertiary">
                {latestLabel}
              </Text>
            ) : null}
            {canToggle ? (
              <View className="w-4 items-center justify-center">
                <SymbolView
                  name={group.expanded ? "chevron.down" : "chevron.right"}
                  size={10}
                  tintColorClassName="accent-foreground-tertiary"
                  type="monochrome"
                />
              </View>
            ) : null}
          </View>
        </Pressable>

        {props.onCreateSession ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={
              group.kind === "bots"
                ? t("New Bot conversation", "发起新的 Bot 对话")
                : t(`New session in ${group.title}`, `在 ${group.title} 中新建会话`)
            }
            accessibilityState={{
              disabled: props.creatingSession === true,
              busy: props.creatingSession === true,
            }}
            disabled={props.creatingSession === true}
            hitSlop={6}
            onPress={() => {
              if (props.creatingSession) return;
              void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
              props.onCreateSession?.();
            }}
            className={cn(
              "size-7 shrink-0 items-center justify-center rounded-full border border-border-subtle/75 bg-card-alt/90 active:opacity-70",
              props.creatingSession && "opacity-60",
            )}
          >
            {props.creatingSession ? (
              <AppActivityIndicator size="small" colorClassName="accent-icon" />
            ) : (
              <SymbolView name="plus" size={12} tintColorClassName="accent-icon" />
            )}
          </Pressable>
        ) : null}
      </View>
    </View>
  );
}

export function SessionProjectGroupShowMoreRow(props: {
  readonly hiddenCount: number;
  readonly pane?: "screen" | "sidebar";
  readonly onPress: () => void;
}) {
  const t = useBotvisMobileText();
  const isSidebar = props.pane === "sidebar";
  return (
    <View
      className={cn(
        "overflow-hidden border-x border-b border-t border-border-subtle bg-card",
        isSidebar ? "mx-2 rounded-b-xl" : "mx-3.5 rounded-b-[18px]",
      )}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={t(
          `Show ${props.hiddenCount} more sessions`,
          `展开其余 ${props.hiddenCount} 条会话`,
        )}
        onPress={() => {
          void Haptics.selectionAsync().catch(() => {});
          props.onPress();
        }}
        className="min-h-[42px] flex-row items-center justify-between px-3.5 py-2 active:bg-subtle/60"
      >
        <Text textRole="caption" className="text-foreground-tertiary">
          {t(`${props.hiddenCount} more sessions`, `还有 ${props.hiddenCount} 条会话`)}
        </Text>
        <View className="flex-row items-center gap-1">
          <Text textRole="caption" className="font-t3-medium text-foreground-secondary">
            {t("Show all", "展开全部")}
          </Text>
          <SymbolView name="chevron.down" size={10} tintColorClassName="accent-chevron" />
        </View>
      </Pressable>
    </View>
  );
}

export function SessionEmptyProjectsToggleRow(props: {
  readonly count: number;
  readonly expanded: boolean;
  readonly pane?: "screen" | "sidebar";
  readonly onToggle: () => void;
}) {
  const t = useBotvisMobileText();
  const isSidebar = props.pane === "sidebar";
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ expanded: props.expanded }}
      accessibilityLabel={t(
        `${props.count} projects without sessions`,
        `${props.count} 个暂无会话的项目`,
      )}
      onPress={() => {
        void Haptics.selectionAsync().catch(() => {});
        props.onToggle();
      }}
      className={cn(
        "mt-3 flex-row items-center justify-between border border-border-subtle bg-card active:opacity-75",
        isSidebar ? "mx-2 rounded-xl px-2.5 py-2" : "mx-3.5 rounded-[18px] px-3.5 py-2.5",
      )}
    >
      <View className="flex-row items-center gap-2">
        <SymbolView name="folder" size={13} tintColorClassName="accent-foreground-tertiary" />
        <Text textRole="caption" className="font-t3-medium text-foreground-secondary">
          {t("Projects without recent sessions", "无会话项目")}
        </Text>
      </View>
      <View className="flex-row items-center gap-1.5">
        <View className="rounded-full border border-border-subtle/55 bg-card-alt px-2 py-[1px]">
          <Text textRole="micro" className="font-t3-medium tabular-nums text-foreground-muted">
            {props.count}
          </Text>
        </View>
        <SymbolView
          name={props.expanded ? "chevron.down" : "chevron.right"}
          size={10}
          tintColorClassName="accent-foreground-tertiary"
          type="monochrome"
        />
      </View>
    </Pressable>
  );
}
