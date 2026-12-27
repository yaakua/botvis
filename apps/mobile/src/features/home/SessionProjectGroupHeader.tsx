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
  const displayTitle = group.kind === "bots" ? t("Bot Sessions", "Bot 会话") : group.title;
  const latestLabel =
    !group.expanded && group.latestActivityIso
      ? formatRelativeTime(group.latestActivityIso, locale)
      : null;

  return (
    <View
      className={cn(
        "flex-row items-center gap-1.5",
        isSidebar ? "px-2" : "px-3.5",
        first ? "pt-2 pb-1" : "mt-1.5 border-t border-border-subtle/70 pt-2.5 pb-1",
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
        className="min-h-[36px] min-w-0 flex-1 flex-row items-center gap-2 rounded-xl py-1 active:opacity-75"
      >
        <View className="w-3.5 shrink-0 items-center justify-center">
          {canToggle ? (
            <SymbolView
              name={group.expanded ? "chevron.down" : "chevron.right"}
              size={10}
              tintColorClassName="accent-foreground-tertiary"
              type="monochrome"
            />
          ) : null}
        </View>

        {group.kind === "bots" ? (
          <View className="size-6 shrink-0 items-center justify-center rounded-lg bg-primary/12">
            <SymbolView name="robot" size={13} tintColorClassName="accent-primary" />
          </View>
        ) : group.representative && !group.isScratch ? (
          <ProjectFavicon
            environmentId={group.representative.environmentId}
            faviconPath={group.representative.faviconPath}
            projectIcon={group.representative.projectIcon}
            size={22}
            projectTitle={group.title}
            workspaceRoot={group.representative.workspaceRoot}
          />
        ) : (
          <View className="size-6 shrink-0 items-center justify-center rounded-lg bg-subtle">
            <SymbolView name="folder" size={13} tintColorClassName="accent-foreground-muted" />
          </View>
        )}

        <View className="min-w-0 flex-1 flex-row items-center gap-1.5">
          <Text
            textRole="body"
            numberOfLines={1}
            className={cn(
              "shrink text-[14px]",
              group.hasPriority
                ? "font-t3-bold text-foreground"
                : "font-t3-semibold text-foreground-secondary",
            )}
          >
            {displayTitle}
          </Text>
          {group.totalCount > 0 ? (
            <Text textRole="micro" className="shrink-0 tabular-nums text-foreground-tertiary">
              {group.totalCount}
            </Text>
          ) : (
            <Text textRole="micro" className="shrink-0 text-foreground-tertiary">
              {t("Empty", "暂无")}
            </Text>
          )}
        </View>

        <View className="shrink-0 flex-row items-center gap-1">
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
            "size-7 shrink-0 items-center justify-center rounded-full bg-subtle active:opacity-70",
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
      className={cn(
        "flex-row items-center gap-1.5 py-2 active:opacity-70",
        isSidebar ? "px-6" : "px-8",
      )}
    >
      <SymbolView name="chevron.down" size={10} tintColorClassName="accent-foreground-tertiary" />
      <Text textRole="caption" className="font-t3-medium text-foreground-muted">
        {t(`Show ${props.hiddenCount} more`, `展开其余 ${props.hiddenCount} 条`)}
      </Text>
    </Pressable>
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
        "mt-2 flex-row items-center justify-between border-t border-border-subtle/70 py-2.5 active:opacity-70",
        isSidebar ? "px-2.5" : "px-4",
      )}
    >
      <View className="flex-row items-center gap-1.5">
        <SymbolView
          name={props.expanded ? "chevron.down" : "chevron.right"}
          size={10}
          tintColorClassName="accent-foreground-tertiary"
          type="monochrome"
        />
        <Text textRole="caption" className="font-t3-medium text-foreground-muted">
          {t("Projects without recent sessions", "无会话项目")}
        </Text>
      </View>
      <Text textRole="micro" className="tabular-nums text-foreground-tertiary">
        {props.count}
      </Text>
    </Pressable>
  );
}
