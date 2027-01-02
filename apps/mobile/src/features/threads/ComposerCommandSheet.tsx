import {
  resolveProviderSkillSourceKind,
  type ProviderSkillSourceKind,
} from "@t3tools/client-runtime/providerSkills";
import type {
  EnvironmentId,
  EnvironmentMachineKind,
  ProjectIconOverride,
  PullRequestContextMetadata,
  ScopedThreadRef,
  ServerProviderSkill,
  ServerProviderSlashCommand,
} from "@t3tools/contracts";
import type { ComposerTriggerKind } from "@t3tools/shared/composerTrigger";
import * as Haptics from "expo-haptics";
import { memo, useRef, useState } from "react";
import {
  Modal,
  Pressable,
  ScrollView,
  type TextInputInstance,
  useWindowDimensions,
  View,
} from "react-native";
import { KeyboardAvoidingView } from "react-native-keyboard-controller";
import { SafeAreaProvider, SafeAreaView, useSafeAreaInsets } from "react-native-safe-area-context";

import { ENVIRONMENT_MACHINE_SYMBOLS } from "../../components/EnvironmentMachineSymbol";
import { PierreEntryIcon } from "../../components/PierreEntryIcon";
import { ProjectFavicon } from "../../components/ProjectFavicon";
import { ProviderIcon } from "../../components/ProviderIcon";
import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { SymbolView, type AppSymbolName } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { EmptyState } from "../../components/ui/EmptyState";
import { SearchField } from "../../components/ui/SearchField";
import { SegmentedControl } from "../../components/ui/SegmentedControl";
import { cn } from "../../lib/cn";
import type { ModelOption } from "../../lib/modelOptions";
import { BotvisMobileBotAvatar } from "../botvis/BotvisMobileBotAvatar";
import type { MobileComposerRecipientGroup } from "../botvis/composerRecipients.logic";
import { useBotvisMobileText } from "../botvis/i18n";
import { PullRequestGlyph } from "../pull-requests/pullRequestGlyphs";
import { pullRequestStatus } from "../pull-requests/pullRequestStatus";
import {
  buildMentionSheetTabs,
  filterMentionSheetItemsByCategory,
  groupMentionSheetItems,
  resolveActiveMentionCategory,
  type MentionSheetCategory,
} from "./composerMentionCategories.logic";
import {
  countSlashCommandCategories,
  filterSlashItemsByCategory,
  rankMobileSlashCommandItems,
  type SlashCommandCategory,
  type SlashMenuItem,
} from "./composerSlashCommandSearch";

export type ComposerCommandItem =
  | {
      readonly id: string;
      readonly type: "pull-request";
      readonly pullRequest: PullRequestContextMetadata;
      readonly label: string;
      readonly description: string;
    }
  | {
      readonly id: string;
      readonly type: "path";
      readonly path: string;
      readonly kind: "file" | "directory";
      readonly label: string;
      readonly description: string;
    }
  | {
      readonly id: string;
      readonly type: "thread";
      readonly thread: ScopedThreadRef;
      readonly label: string;
      readonly description: string;
    }
  | {
      readonly id: string;
      readonly type: "environment";
      readonly environmentId: EnvironmentId;
      readonly machine: EnvironmentMachineKind;
      readonly label: string;
      readonly description: string;
    }
  | {
      readonly id: string;
      readonly type: "slash-command";
      readonly command: string;
      readonly label: string;
      readonly description: string;
    }
  | {
      readonly id: string;
      readonly type: "provider-slash-command";
      readonly command: ServerProviderSlashCommand;
      readonly label: string;
      readonly description: string;
    }
  | {
      readonly id: string;
      readonly type: "skill";
      readonly skill: ServerProviderSkill;
      readonly label: string;
      readonly description: string;
    }
  | {
      readonly id: string;
      readonly type: "model";
      readonly option: ModelOption;
      readonly label: string;
      readonly description: string;
    }
  | {
      readonly id: string;
      readonly type: "recipient";
      readonly recipientId: string;
      readonly targetId?: string | undefined;
      readonly name: string;
      readonly group: MobileComposerRecipientGroup;
      readonly label: string;
      readonly description: string;
      readonly disabled?: boolean | undefined;
      readonly disabledReason?: string | undefined;
      readonly botAvatar?: string | null | undefined;
      readonly environmentId?: EnvironmentId | null | undefined;
      readonly projectWorkspaceRoot?: string | null | undefined;
      readonly projectFaviconPath?: string | null | undefined;
      readonly projectIcon?: ProjectIconOverride | null | undefined;
    };

const SKILL_SOURCE_SYMBOL_BY_KIND: Record<ProviderSkillSourceKind, AppSymbolName> = {
  app: "square.grid.2x2",
  repo: "folder",
  project: "folder",
  personal: "person.crop.circle",
  system: "gearshape",
  other: "cube",
};

const RECIPIENT_GROUP_SYMBOL: Record<MobileComposerRecipientGroup, AppSymbolName> = {
  bot: "robot",
  project: "folder",
  schedule: "calendar.badge.clock",
};

function resolveCommandSymbol(item: ComposerCommandItem): {
  readonly icon: AppSymbolName | null;
  readonly accent: "primary" | "subtle";
} {
  if (item.type === "slash-command") {
    switch (item.command) {
      case "fleet":
        return { icon: "point.3.connected.trianglepath.dotted", accent: "primary" };
      case "publish-bot":
        return { icon: "tray.and.arrow.up", accent: "primary" };
      case "update-bot":
        return { icon: "arrow.up.circle", accent: "primary" };
      case "model":
        return { icon: "slider.horizontal.3", accent: "primary" };
      case "clear":
        return { icon: "arrow.clockwise", accent: "subtle" };
      case "side":
      case "btw":
        return { icon: "bubble.left.and.bubble.right", accent: "subtle" };
      default:
        return { icon: "terminal", accent: "primary" };
    }
  }
  if (item.type === "provider-slash-command") {
    return { icon: "bolt.circle", accent: "subtle" };
  }
  if (item.type === "skill") {
    return {
      icon: SKILL_SOURCE_SYMBOL_BY_KIND[resolveProviderSkillSourceKind(item.skill)],
      accent: "subtle",
    };
  }
  if (item.type === "pull-request") {
    return { icon: pullRequestStatus(item.pullRequest).icon, accent: "subtle" };
  }
  if (item.type === "thread") {
    return { icon: "text.bubble", accent: "subtle" };
  }
  if (item.type === "environment") {
    return { icon: ENVIRONMENT_MACHINE_SYMBOLS[item.machine], accent: "subtle" };
  }
  if (item.type === "recipient") {
    return { icon: RECIPIENT_GROUP_SYMBOL[item.group], accent: "subtle" };
  }
  return { icon: null, accent: "subtle" };
}

function resolveSkillSourceTag(
  kind: ProviderSkillSourceKind,
  t: (en: string, zh: string) => string,
): string {
  switch (kind) {
    case "app":
      return t("App", "内置");
    case "repo":
      return t("Repo", "仓库");
    case "project":
      return t("Project", "项目");
    case "personal":
      return t("Personal", "个人");
    case "system":
      return t("System", "系统");
    case "other":
      return t("Skill", "技能");
  }
}

function resolveItemBadgeLabel(
  item: ComposerCommandItem,
  t: (en: string, zh: string) => string,
): { readonly label: string; readonly highlighted: boolean } | null {
  switch (item.type) {
    case "slash-command":
      return { label: t("Botvis", "Botvis"), highlighted: true };
    case "provider-slash-command":
      return { label: t("Native", "原生"), highlighted: false };
    case "skill":
      return {
        label: resolveSkillSourceTag(resolveProviderSkillSourceKind(item.skill), t),
        highlighted: false,
      };
    case "model":
      return { label: t("Model", "模型"), highlighted: false };
    case "environment":
      return { label: t("Device", "设备"), highlighted: false };
    case "thread":
      return { label: t("Thread", "会话"), highlighted: false };
    case "recipient":
      return {
        label:
          item.group === "bot"
            ? t("Bot", "Bot")
            : item.group === "project"
              ? t("Project", "项目")
              : t("Schedule", "定时"),
        highlighted: false,
      };
    default:
      return null;
  }
}

function resolveItemDisplayLabel(item: ComposerCommandItem): string {
  if (item.type === "skill") {
    return item.skill.displayName ?? item.skill.name;
  }
  return item.label;
}

function CommandLeadingVisual(props: { readonly item: ComposerCommandItem }) {
  const { item } = props;

  if (item.type === "path") {
    return (
      <View className="size-9 shrink-0 items-center justify-center rounded-xl bg-subtle">
        <PierreEntryIcon path={item.path} kind={item.kind} size={17} />
      </View>
    );
  }
  if (item.type === "model") {
    return (
      <View className="size-9 shrink-0 items-center justify-center rounded-xl bg-subtle">
        <ProviderIcon
          iconUrl={item.option.providerIconUrl}
          provider={item.option.providerDriver}
          size={17}
        />
      </View>
    );
  }
  if (item.type === "recipient" && item.group === "bot") {
    return (
      <View className="size-9 shrink-0 items-center justify-center rounded-xl bg-subtle">
        <BotvisMobileBotAvatar
          botId={item.targetId ?? item.recipientId}
          avatar={item.botAvatar}
          size={26}
          state="idle"
        />
      </View>
    );
  }
  if (item.type === "recipient" && item.group === "project" && item.environmentId) {
    return (
      <View className="size-9 shrink-0 items-center justify-center rounded-xl bg-subtle">
        <ProjectFavicon
          environmentId={item.environmentId}
          size={20}
          projectTitle={item.name}
          workspaceRoot={item.projectWorkspaceRoot}
          faviconPath={item.projectFaviconPath}
          projectIcon={item.projectIcon}
        />
      </View>
    );
  }

  const symbol = resolveCommandSymbol(item);
  if (!symbol.icon) return null;

  const isPrimary = symbol.accent === "primary";
  const tintColorClassName =
    item.type === "pull-request"
      ? pullRequestStatus(item.pullRequest).tint
      : isPrimary
        ? "accent-primary-text"
        : "accent-icon-subtle";

  return (
    <View
      className={cn(
        "size-9 shrink-0 items-center justify-center rounded-xl",
        isPrimary ? "bg-primary/14" : "bg-subtle",
      )}
    >
      <SymbolView
        name={symbol.icon}
        size={17}
        tintColorClassName={tintColorClassName}
        type="monochrome"
      />
    </View>
  );
}

const SheetCommandRow = memo(function SheetCommandRow(props: {
  readonly item: ComposerCommandItem;
  readonly onPress: () => void;
}) {
  const t = useBotvisMobileText();
  const isDisabled = props.item.type === "recipient" && props.item.disabled === true;
  const displayLabel = resolveItemDisplayLabel(props.item);
  const displayDescription =
    isDisabled && props.item.type === "recipient" && props.item.disabledReason
      ? props.item.disabledReason
      : props.item.description;
  const badge = resolveItemBadgeLabel(props.item, t);

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={displayLabel}
      accessibilityState={{ disabled: isDisabled }}
      disabled={isDisabled}
      onPress={() => {
        if (isDisabled) return;
        void Haptics.selectionAsync();
        props.onPress();
      }}
      className={cn(
        "min-h-[60px] flex-row items-center gap-3 rounded-2xl border border-border-subtle bg-grouped-card px-3.5 py-3",
        isDisabled ? "opacity-45" : "active:opacity-75",
      )}
    >
      <CommandLeadingVisual item={props.item} />
      <View className="min-w-0 flex-1 gap-1">
        <View className="flex-row items-center gap-2">
          <Text numberOfLines={1} className="min-w-0 shrink text-sm font-t3-bold text-foreground">
            {displayLabel}
          </Text>
          {badge ? (
            <View
              className={cn(
                "shrink-0 rounded-md px-1.5 py-0.5",
                badge.highlighted ? "bg-primary/14" : "bg-subtle",
              )}
            >
              <Text
                numberOfLines={1}
                className={cn(
                  "text-[10px] font-t3-medium",
                  badge.highlighted ? "text-primary-text" : "text-foreground-muted",
                )}
              >
                {badge.label}
              </Text>
            </View>
          ) : null}
        </View>
        {displayDescription ? (
          <Text numberOfLines={2} className="text-xs leading-4 text-foreground-muted">
            {displayDescription}
          </Text>
        ) : null}
      </View>
      <SymbolView
        name="chevron.right"
        size={13}
        tintColorClassName="accent-icon-muted"
        type="monochrome"
      />
    </Pressable>
  );
});

export interface ComposerCommandSheetProps {
  readonly visible: boolean;
  readonly mode: "slash" | ComposerTriggerKind;
  readonly searchQuery: string;
  readonly onSearchQueryChange: (query: string) => void;
  readonly providerLabel?: string | null;
  readonly isBotMode?: boolean | undefined;
  readonly isLoadingProjects?: boolean | undefined;
  readonly isMidMessageSlash: boolean;
  /** Full unfiltered slash catalog when browsing slash commands. */
  readonly allSlashItems: ReadonlyArray<SlashMenuItem>;
  /** Trigger-backed items when browsing `@`, `$`, or `#`. */
  readonly triggerItems: ReadonlyArray<ComposerCommandItem>;
  readonly isLoading: boolean;
  readonly error?: string | null;
  readonly onSelectItem: (item: ComposerCommandItem) => void;
  readonly onClose: () => void;
}

/**
 * Mobile bottom-sheet popup for composer slash commands, skills, mentions, and PRs.
 * Presents over the viewport with a dimmed backdrop and KeyboardAvoidingView so IME
 * keyboards never push command choices off-screen.
 */
export function ComposerCommandSheet(props: ComposerCommandSheetProps) {
  return (
    <Modal
      visible={props.visible}
      transparent
      animationType="slide"
      statusBarTranslucent
      onRequestClose={props.onClose}
    >
      {props.visible ? (
        <SafeAreaProvider style={{ flex: 1 }}>
          <ComposerCommandSheetContent {...props} />
        </SafeAreaProvider>
      ) : null}
    </Modal>
  );
}

function ComposerCommandSheetContent(props: ComposerCommandSheetProps) {
  const t = useBotvisMobileText();
  const insets = useSafeAreaInsets();
  const { height: windowHeight } = useWindowDimensions();
  const [selectedCategory, setSelectedCategory] = useState<SlashCommandCategory>("all");
  const [selectedMentionCategory, setSelectedMentionCategory] =
    useState<MentionSheetCategory>("all");
  const searchInputRef = useRef<TextInputInstance>(null);

  const isSlashMode = props.mode === "slash" || props.mode === "slash-command";
  const isMentionMode = props.mode === "path";
  const isBotMode = props.isBotMode === true;
  const isLoadingProjects = props.isLoadingProjects === true;
  const hasSearchQuery = props.searchQuery.trim().length > 0;
  const rankedSlashItems = isSlashMode
    ? rankMobileSlashCommandItems(props.allSlashItems, props.searchQuery)
    : [];
  const counts = isSlashMode ? countSlashCommandCategories(rankedSlashItems) : null;
  const activeCategory: SlashCommandCategory =
    isSlashMode && selectedCategory !== "all" && counts !== null && counts[selectedCategory] > 0
      ? selectedCategory
      : "all";

  const groupedMentions = isMentionMode ? groupMentionSheetItems(props.triggerItems) : null;
  const mentionTabs =
    isMentionMode && groupedMentions
      ? buildMentionSheetTabs({
          grouped: groupedMentions,
          isBotMode,
          isLoadingProjects,
          t,
        })
      : [];
  const activeMentionCategory: MentionSheetCategory = isMentionMode
    ? resolveActiveMentionCategory(selectedMentionCategory, mentionTabs)
    : "all";

  const filteredItems: ReadonlyArray<ComposerCommandItem> = (() => {
    if (isSlashMode) {
      return filterSlashItemsByCategory(rankedSlashItems, activeCategory);
    }
    if (isMentionMode && groupedMentions) {
      return filterMentionSheetItemsByCategory(groupedMentions, activeMentionCategory);
    }
    return props.triggerItems;
  })();

  const builtinItems = isSlashMode
    ? filteredItems.filter((item) => item.type === "slash-command")
    : [];
  const providerItems = isSlashMode
    ? filteredItems.filter((item) => item.type === "provider-slash-command")
    : [];
  const skillItems = isSlashMode ? filteredItems.filter((item) => item.type === "skill") : [];

  const sheetTitle = (() => {
    if (isSlashMode) return t("Commands & Skills", "命令与技能");
    switch (props.mode) {
      case "skill":
        return t("Skills", "技能列表");
      case "pull-request":
        return t("Pull Requests", "Pull Requests");
      case "path":
        return isBotMode
          ? t("@Projects & Collaboration", "@项目 / 协作")
          : t("@Projects, Files & Mentions", "@项目 / 文件 / 提及");
    }
  })();

  const headerIcon: AppSymbolName = (() => {
    if (isSlashMode) return "terminal";
    switch (props.mode) {
      case "skill":
        return "square.grid.2x2";
      case "pull-request":
        return PullRequestGlyph.pullRequest;
      case "path":
        return "at";
    }
  })();

  const mentionSearchPlaceholder = (() => {
    switch (activeMentionCategory) {
      case "project":
        return t("Search projects by name, path, or alias…", "按名称、路径或别名搜索项目…");
      case "bot":
        return t("Search Bots…", "搜索 Bot…");
      case "file":
        return t("Search files and folders…", "搜索当前项目文件或目录…");
      case "schedule":
        return t("Search schedules or cron…", "搜索定时任务或 Cron…");
      case "more":
        return isBotMode
          ? t("Search connected remote computers…", "搜索已连接的远程电脑…")
          : t("Search threads, computers, or models…", "搜索会话、远程电脑或模型…");
      case "all":
      default:
        return isBotMode
          ? t(
              "Search projects, Bots, schedules, or computers…",
              "搜索项目、Bot、定时任务或远程电脑…",
            )
          : t("Search projects, files, Bots, or models…", "搜索项目、文件、Bot 或模型…");
    }
  })();

  const segmentedOptions: Array<{ readonly value: SlashCommandCategory; readonly label: string }> =
    isSlashMode && counts
      ? [
          { value: "all", label: `${t("All", "全部")} (${counts.all})` },
          ...(counts.builtin > 0 ? [{ value: "builtin" as const, label: "Botvis" }] : []),
          ...(counts.provider > 0
            ? [{ value: "provider" as const, label: t("Agent", "智能体") }]
            : []),
          ...(counts.skill > 0 ? [{ value: "skill" as const, label: t("Skills", "技能") }] : []),
        ]
      : [];

  const topSafePadding = Math.max(insets.top, 24) + 12;
  const sheetMaxHeight = Math.max(320, Math.round((windowHeight - topSafePadding) * 0.86));

  return (
    <KeyboardAvoidingView
      behavior="padding"
      className="flex-1 justify-end bg-backdrop"
      style={{ paddingTop: topSafePadding }}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={t("Close command palette", "关闭命令弹窗")}
        className="flex-1"
        onPress={props.onClose}
      />

      <View
        className="w-full shrink overflow-hidden rounded-t-[26px] border-t border-border bg-screen"
        style={{ maxHeight: sheetMaxHeight }}
      >
        <SafeAreaView edges={["bottom", "left", "right"]} style={{ flexShrink: 1 }}>
          {/* Drag handle */}
          <View className="items-center pt-2.5 pb-1">
            <View className="h-1 w-9 rounded-full bg-border-subtle" />
          </View>

          {/* Header */}
          <View className="flex-row items-center justify-between gap-2 px-4 pt-1 pb-3">
            <View className="min-w-0 flex-1 flex-row items-center gap-2.5">
              <View className="size-8 shrink-0 items-center justify-center rounded-xl bg-primary/14">
                <SymbolView
                  name={headerIcon}
                  size={16}
                  tintColorClassName="accent-primary-text"
                  type="monochrome"
                />
              </View>
              <View className="min-w-0 flex-1">
                <Text
                  textRole="headline"
                  numberOfLines={1}
                  className="font-t3-bold text-foreground"
                >
                  {sheetTitle}
                </Text>
                {props.providerLabel && isSlashMode ? (
                  <Text textRole="caption" numberOfLines={1} className="text-foreground-muted">
                    {props.providerLabel}
                  </Text>
                ) : null}
              </View>
            </View>

            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t("Close", "关闭")}
              hitSlop={8}
              onPress={props.onClose}
              className="size-8 shrink-0 items-center justify-center rounded-full bg-subtle active:opacity-70"
            >
              <SymbolView name="xmark" size={13} tintColorClassName="accent-icon-muted" />
            </Pressable>
          </View>

          {/* Controls */}
          <View className="gap-2.5 border-b border-border-subtle px-4 pb-3">
            {segmentedOptions.length > 2 ? (
              <SegmentedControl<SlashCommandCategory>
                variant="card"
                selected={activeCategory}
                onSelect={(tab) => {
                  void Haptics.selectionAsync();
                  setSelectedCategory(tab);
                }}
                options={segmentedOptions}
              />
            ) : isMentionMode && mentionTabs.length > 2 ? (
              <SegmentedControl<MentionSheetCategory>
                variant="card"
                selected={activeMentionCategory}
                onSelect={(tab) => {
                  void Haptics.selectionAsync();
                  setSelectedMentionCategory(tab);
                }}
                options={mentionTabs}
              />
            ) : null}

            <SearchField
              autoFocus={false}
              inputRef={searchInputRef}
              value={props.searchQuery}
              onChangeText={props.onSearchQueryChange}
              placeholder={
                isSlashMode
                  ? t("Search /commands, skills, or keywords…", "搜索 /命令、技能或中文关键词…")
                  : isMentionMode
                    ? mentionSearchPlaceholder
                    : props.mode === "pull-request"
                      ? t("Search pull requests by # or title…", "按编号或标题搜索 PR…")
                      : t("Search skills…", "搜索技能…")
              }
              accessibilityLabel={t("Search commands and skills", "搜索命令与技能")}
              clearAccessibilityLabel={t("Clear search", "清空搜索")}
            />

            {isSlashMode && props.isMidMessageSlash ? (
              <View className="flex-row items-center gap-2 rounded-xl bg-primary/10 px-3 py-2">
                <SymbolView
                  name="info.circle"
                  size={14}
                  tintColorClassName="accent-primary-text"
                  type="monochrome"
                />
                <Text className="min-w-0 flex-1 text-2xs text-foreground-muted">
                  {t(
                    "Selecting a slash command automatically moves it to the start of your message; skills insert inline.",
                    "选中斜杠命令会自动置顶到消息开头，选中技能将直接插入到光标位置。",
                  )}
                </Text>
              </View>
            ) : null}
          </View>

          {/* Results */}
          <ScrollView
            className="shrink"
            style={{ minHeight: 220 }}
            keyboardShouldPersistTaps="handled"
            contentContainerClassName="gap-4 px-4 pt-3 pb-6"
          >
            {(props.isLoading ||
              (isMentionMode && activeMentionCategory === "project" && isLoadingProjects)) &&
            filteredItems.length === 0 ? (
              <View className="items-center justify-center gap-2 py-12">
                <AppActivityIndicator size="small" />
                <Text textRole="caption" className="text-foreground-muted">
                  {isMentionMode && activeMentionCategory === "project" && isLoadingProjects
                    ? t("Loading projects…", "正在加载项目…")
                    : t("Searching…", "正在搜索…")}
                </Text>
              </View>
            ) : filteredItems.length === 0 ? (
              <EmptyState
                title={props.error ? props.error : t("No matching items", "没有找到匹配项")}
                detail={
                  isSlashMode
                    ? t(
                        "Try another keyword or clear the search box to browse all commands and skills.",
                        "换个关键词或清空搜索框，即可浏览全部可用命令和技能。",
                      )
                    : t("Try a different keyword.", "换个关键词试试。")
                }
              />
            ) : isMentionMode &&
              activeMentionCategory === "all" &&
              !hasSearchQuery &&
              groupedMentions ? (
              <>
                {groupedMentions.projects.length > 0 || isLoadingProjects ? (
                  <View className="gap-2">
                    <Text className="px-1 text-xs font-t3-bold text-foreground-muted">
                      {t("Projects ({count})", "项目 ({count})").replace(
                        "{count}",
                        String(groupedMentions.projects.length),
                      )}
                    </Text>
                    {groupedMentions.projects.length === 0 && isLoadingProjects ? (
                      <View className="flex-row items-center gap-2 rounded-2xl border border-border-subtle bg-grouped-card px-3.5 py-3">
                        <AppActivityIndicator size="small" />
                        <Text textRole="caption" className="text-foreground-muted">
                          {t("Loading projects…", "正在加载项目…")}
                        </Text>
                      </View>
                    ) : (
                      groupedMentions.projects.map((item) => (
                        <SheetCommandRow
                          key={item.id}
                          item={item}
                          onPress={() => props.onSelectItem(item)}
                        />
                      ))
                    )}
                  </View>
                ) : null}

                {groupedMentions.bots.length > 0 ? (
                  <View className="gap-2">
                    <Text className="px-1 text-xs font-t3-bold text-foreground-muted">
                      {t("Bots ({count})", "Bot ({count})").replace(
                        "{count}",
                        String(groupedMentions.bots.length),
                      )}
                    </Text>
                    {groupedMentions.bots.map((item) => (
                      <SheetCommandRow
                        key={item.id}
                        item={item}
                        onPress={() => props.onSelectItem(item)}
                      />
                    ))}
                  </View>
                ) : null}

                {!isBotMode && groupedMentions.files.length > 0 ? (
                  <View className="gap-2">
                    <Text className="px-1 text-xs font-t3-bold text-foreground-muted">
                      {t("Project Files ({count})", "当前项目文件 ({count})").replace(
                        "{count}",
                        String(groupedMentions.files.length),
                      )}
                    </Text>
                    {groupedMentions.files.map((item) => (
                      <SheetCommandRow
                        key={item.id}
                        item={item}
                        onPress={() => props.onSelectItem(item)}
                      />
                    ))}
                  </View>
                ) : null}

                {isBotMode && groupedMentions.schedules.length > 0 ? (
                  <View className="gap-2">
                    <Text className="px-1 text-xs font-t3-bold text-foreground-muted">
                      {t("Schedules ({count})", "定时任务 ({count})").replace(
                        "{count}",
                        String(groupedMentions.schedules.length),
                      )}
                    </Text>
                    {groupedMentions.schedules.map((item) => (
                      <SheetCommandRow
                        key={item.id}
                        item={item}
                        onPress={() => props.onSelectItem(item)}
                      />
                    ))}
                  </View>
                ) : null}

                {groupedMentions.environments.length > 0 ? (
                  <View className="gap-2">
                    <Text className="px-1 text-xs font-t3-bold text-foreground-muted">
                      {t("Remote Computers ({count})", "远程电脑 ({count})").replace(
                        "{count}",
                        String(groupedMentions.environments.length),
                      )}
                    </Text>
                    {groupedMentions.environments.map((item) => (
                      <SheetCommandRow
                        key={item.id}
                        item={item}
                        onPress={() => props.onSelectItem(item)}
                      />
                    ))}
                  </View>
                ) : null}

                {groupedMentions.threads.length > 0 ? (
                  <View className="gap-2">
                    <Text className="px-1 text-xs font-t3-bold text-foreground-muted">
                      {t("Threads ({count})", "历史会话 ({count})").replace(
                        "{count}",
                        String(groupedMentions.threads.length),
                      )}
                    </Text>
                    {groupedMentions.threads.map((item) => (
                      <SheetCommandRow
                        key={item.id}
                        item={item}
                        onPress={() => props.onSelectItem(item)}
                      />
                    ))}
                  </View>
                ) : null}

                {groupedMentions.models.length > 0 ? (
                  <View className="gap-2">
                    <Text className="px-1 text-xs font-t3-bold text-foreground-muted">
                      {t("Models ({count})", "模型 ({count})").replace(
                        "{count}",
                        String(groupedMentions.models.length),
                      )}
                    </Text>
                    {groupedMentions.models.map((item) => (
                      <SheetCommandRow
                        key={item.id}
                        item={item}
                        onPress={() => props.onSelectItem(item)}
                      />
                    ))}
                  </View>
                ) : null}
              </>
            ) : isSlashMode && activeCategory === "all" && !hasSearchQuery ? (
              <>
                {builtinItems.length > 0 ? (
                  <View className="gap-2">
                    <Text className="px-1 text-xs font-t3-bold text-foreground-muted">
                      {t("Botvis Commands ({count})", "Botvis 内置命令 ({count})").replace(
                        "{count}",
                        String(builtinItems.length),
                      )}
                    </Text>
                    {builtinItems.map((item) => (
                      <SheetCommandRow
                        key={item.id}
                        item={item}
                        onPress={() => props.onSelectItem(item)}
                      />
                    ))}
                  </View>
                ) : null}

                {providerItems.length > 0 ? (
                  <View className="gap-2">
                    <Text className="px-1 text-xs font-t3-bold text-foreground-muted">
                      {props.providerLabel
                        ? t("{provider} Commands ({count})", "{provider} 原生命令 ({count})")
                            .replace("{provider}", props.providerLabel)
                            .replace("{count}", String(providerItems.length))
                        : t("Agent Commands ({count})", "智能体原生命令 ({count})").replace(
                            "{count}",
                            String(providerItems.length),
                          )}
                    </Text>
                    {providerItems.map((item) => (
                      <SheetCommandRow
                        key={item.id}
                        item={item}
                        onPress={() => props.onSelectItem(item)}
                      />
                    ))}
                  </View>
                ) : null}

                {skillItems.length > 0 ? (
                  <View className="gap-2">
                    <Text className="px-1 text-xs font-t3-bold text-foreground-muted">
                      {t("Skills ({count})", "可用技能 ({count})").replace(
                        "{count}",
                        String(skillItems.length),
                      )}
                    </Text>
                    {skillItems.map((item) => (
                      <SheetCommandRow
                        key={item.id}
                        item={item}
                        onPress={() => props.onSelectItem(item)}
                      />
                    ))}
                  </View>
                ) : null}
              </>
            ) : (
              <View className="gap-2">
                {filteredItems.map((item) => (
                  <SheetCommandRow
                    key={item.id}
                    item={item}
                    onPress={() => props.onSelectItem(item)}
                  />
                ))}
              </View>
            )}
          </ScrollView>
        </SafeAreaView>
      </View>
    </KeyboardAvoidingView>
  );
}
