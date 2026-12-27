import * as Haptics from "expo-haptics";
import { Pressable, View } from "react-native";

import { SymbolView, type AppSymbolName } from "../../../../components/ui/AppSymbol";
import { AppText as Text } from "../../../../components/ui/AppText";
import { ListChoiceRow } from "../../../../components/ui/ListChoiceRow";
import { cn } from "../../../../lib/cn";
import { useBotvisMobileText } from "../../../botvis/i18n";
import {
  ALL_PC_SIDEBAR_VIEW_TABS,
  isMobileRequiredPcViewTab,
  resolveMobileSidebarViewPlacement,
  toggleMobileHiddenViewMode,
} from "../../../botvis/sidebarAppearance.logic";
import {
  updateBotvisMobileSidebarPreferences,
  useBotvisMobileAppearance,
  usePrimaryBotvisEnvironment,
} from "../../../botvis/state";
import type {
  BotSidebarAppearancePatch,
  BotSidebarBotLayoutMode,
  BotSidebarSessionCenterMode,
  BotSidebarViewTab,
} from "../../../botvis/types";
import { SettingsSection } from "../../components/SettingsSection";
import { SettingsSwitchRow } from "../../components/SettingsSwitchRow";

const BOT_LAYOUT_OPTIONS: ReadonlyArray<{
  readonly value: BotSidebarBotLayoutMode;
  readonly labelEn: string;
  readonly labelZh: string;
  readonly detailEn: string;
  readonly detailZh: string;
}> = [
  {
    value: "hybrid",
    labelEn: "Pinned cards + list",
    labelZh: "置顶卡片 + 列表",
    detailEn: "Pinned Bots as top cards, others as list rows.",
    detailZh: "置顶 Bot 显示为顶部卡片，其余显示为列表行。",
  },
  {
    value: "list",
    labelEn: "List only",
    labelZh: "纯列表",
    detailEn: "All Bots as rows; pinned Bots stay on top with a pin icon.",
    detailZh: "全部 Bot 按行显示；置顶项固定在最上方并带图钉标识。",
  },
  {
    value: "cards",
    labelEn: "Cards only",
    labelZh: "纯卡片网格",
    detailEn: "Show all Bots as compact grid cards.",
    detailZh: "全部 Bot 以紧凑网格卡片展示。",
  },
];

const SESSION_CENTER_MODE_OPTIONS: ReadonlyArray<{
  readonly value: BotSidebarSessionCenterMode;
  readonly labelEn: string;
  readonly labelZh: string;
  readonly detailEn: string;
  readonly detailZh: string;
}> = [
  {
    value: "status_bar",
    labelEn: "Status reminders",
    labelZh: "状态提醒",
    detailEn: "Show compact reminder pills that open Session Center.",
    detailZh: "顶部显示紧凑动态提醒，点击打开会话中心。",
  },
  {
    value: "inline",
    labelEn: "Inline list",
    labelZh: "原地列表",
    detailEn: "Keep the Recent Sessions card inside the Bot list.",
    detailZh: "在 Bot 列表顶部保留最近会话卡片。",
  },
  {
    value: "hidden",
    labelEn: "Hide reminders",
    labelZh: "隐藏提醒",
    detailEn: "Hide the dynamic row; Session Center stays in the toolbar.",
    detailZh: "仅隐藏动态提醒行，工具栏常驻会话中心入口。",
  },
];

export function WorkspaceLayoutAppearanceSection() {
  const t = useBotvisMobileText();
  const primaryEnv = usePrimaryBotvisEnvironment();
  const appearance = useBotvisMobileAppearance(primaryEnv.environmentId);
  const disabled = primaryEnv.environmentId === null;
  const hiddenSet = new Set<BotSidebarViewTab>(appearance.hiddenViewModes);
  const placement = resolveMobileSidebarViewPlacement(appearance);

  const patchAppearance = (patch: BotSidebarAppearancePatch) => {
    if (!primaryEnv.environmentId) return;
    void Haptics.selectionAsync().catch(() => {});
    updateBotvisMobileSidebarPreferences(primaryEnv.environmentId, () => ({
      appearance: patch,
    }));
  };

  const toggleViewTab = (tab: BotSidebarViewTab) => {
    if (isMobileRequiredPcViewTab(tab)) return;
    const nextHidden = toggleMobileHiddenViewMode(appearance.hiddenViewModes, tab);
    patchAppearance({ hiddenViewModes: nextHidden });
  };

  const viewTabMeta: Record<
    BotSidebarViewTab,
    { readonly icon: AppSymbolName; readonly label: string }
  > = {
    bots: { icon: "robot", label: t("Bots", "Bot") },
    projects: { icon: "text.bubble", label: t("Sessions", "会话") },
    tasks: { icon: "calendar.badge.clock", label: t("Schedules", "定时任务") },
  };

  const hostLabel = primaryEnv.label?.trim();

  return (
    <View className="gap-3">
      <SettingsSection title={t("Workspace layout", "工作区布局")}>
        {BOT_LAYOUT_OPTIONS.map((option, index) => (
          <ListChoiceRow
            key={option.value}
            label={t(option.labelEn, option.labelZh)}
            description={t(option.detailEn, option.detailZh)}
            selected={appearance.botLayout === option.value}
            separated={index > 0}
            disabled={disabled}
            onPress={() => patchAppearance({ botLayout: option.value })}
          />
        ))}
      </SettingsSection>

      <SettingsSection title={t("Session Center reminders", "会话中心提醒方式")}>
        {SESSION_CENTER_MODE_OPTIONS.map((option, index) => {
          const currentMode: BotSidebarSessionCenterMode =
            appearance.sessionCenterMode ??
            (appearance.recentSessionsEnabled ? "status_bar" : "hidden");
          return (
            <ListChoiceRow
              key={option.value}
              label={t(option.labelEn, option.labelZh)}
              description={t(option.detailEn, option.detailZh)}
              selected={currentMode === option.value}
              separated={index > 0}
              disabled={disabled}
              onPress={() =>
                patchAppearance({
                  sessionCenterMode: option.value,
                  recentSessionsEnabled: option.value !== "hidden",
                })
              }
            />
          );
        })}
      </SettingsSection>

      <SettingsSection title={t("Feature visibility", "功能显示与隐藏")}>
        <SettingsSwitchRow
          label={t("Header host switcher", "顶栏主机切换器")}
          subtitle={t(
            "Pin the host switcher pill in the top bar. When off, switch hosts from Quick Settings.",
            "在顶部标题栏常驻显示主机切换胶囊；关闭后可在左上角快捷抽屉中切换。",
          )}
          value={appearance.hostSwitcherEnabled}
          disabled={disabled}
          onValueChange={(value) => patchAppearance({ hostSwitcherEnabled: value })}
        />
        <SettingsSwitchRow
          label={t("Bottom navigation tabs", "底部导航栏")}
          subtitle={t(
            "Syncs with PC. Mobile always keeps Bots and Sessions in the bottom bar; turning this off moves extra views into Quick Settings.",
            "与 PC 端同步。移动端底部始终保留「Bot」与「会话」，关闭后将其余视图收进左上角快捷抽屉。",
          )}
          value={appearance.viewSwitcherEnabled}
          disabled={disabled}
          onValueChange={(value) => patchAppearance({ viewSwitcherEnabled: value })}
        />

        <View className="gap-2.5 border-t border-border-subtle px-4 py-3">
          <View className="flex-row flex-wrap gap-2">
            {ALL_PC_SIDEBAR_VIEW_TABS.map((tab) => {
              const { icon, label } = viewTabMeta[tab];
              const required = isMobileRequiredPcViewTab(tab);
              const shown = required || (appearance.viewSwitcherEnabled && !hiddenSet.has(tab));
              const tabDisabled = disabled || required || !appearance.viewSwitcherEnabled;
              return (
                <Pressable
                  key={tab}
                  accessibilityRole="switch"
                  accessibilityState={{ checked: shown, disabled: tabDisabled }}
                  accessibilityHint={
                    required
                      ? t(
                          "Always kept in the mobile bottom bar",
                          "移动端底部导航栏默认必显，不可隐藏",
                        )
                      : undefined
                  }
                  disabled={tabDisabled}
                  onPress={() => toggleViewTab(tab)}
                  className={cn(
                    "flex-row items-center gap-1.5 rounded-xl border px-3 py-2 active:opacity-75",
                    shown ? "border-primary/50 bg-primary/10" : "border-border-subtle bg-subtle/60",
                    (disabled || (!required && !appearance.viewSwitcherEnabled)) && "opacity-50",
                  )}
                >
                  <SymbolView
                    name={icon}
                    size={14}
                    tintColorClassName={shown ? "accent-primary-text" : "accent-icon-muted"}
                  />
                  <Text
                    textRole="footnote"
                    className={cn(
                      shown ? "font-t3-semibold text-foreground" : "text-foreground-muted",
                    )}
                  >
                    {label}
                  </Text>
                  {required ? (
                    <SymbolView
                      name={{ ios: "lock", android: "lock" }}
                      size={11}
                      tintColorClassName="accent-primary-text"
                    />
                  ) : shown ? (
                    <SymbolView
                      name="checkmark"
                      size={11}
                      tintColorClassName="accent-primary-text"
                    />
                  ) : null}
                </Pressable>
              );
            })}
          </View>
          <Text textRole="caption" className="text-foreground-muted">
            {!appearance.viewSwitcherEnabled
              ? t(
                  "PC sidebar view tabs are off. Mobile still keeps Bots and Sessions in the bottom bar, and moves Schedules into Quick Settings.",
                  "已关闭 PC 端底部视图栏，移动端仍默认保留「Bot」与「会话」，「定时任务」已收进左上角快捷抽屉。",
                )
              : placement.drawerTabs.length > 0
                ? t(
                    "Bots and Sessions always stay in the bottom bar on mobile. Hidden views move into Quick Settings.",
                    "移动端底部始终保留「Bot」与「会话」，已隐藏的视图会自动收进左上角快捷抽屉。",
                  )
                : t(
                    "Bots and Sessions always stay in the bottom bar on mobile. Turn off Schedules to move it into Quick Settings.",
                    "移动端底部始终保留「Bot」与「会话」，可取消勾选「定时任务」将其收进左上角快捷抽屉。",
                  )}
          </Text>
        </View>
      </SettingsSection>

      <Text className="px-2 text-sm text-foreground-muted">
        {hostLabel
          ? t(
              "Synced two-way with PC Appearance settings on {host}.",
              "与 {host} 的 PC 端外观设置双向同步。",
            ).replace("{host}", hostLabel)
          : t(
              "Connect a PC host to sync workspace layout and visibility settings.",
              "连接 PC 主机后，工作区布局与功能显隐会自动与 PC 外观设置保持同步。",
            )}
      </Text>
    </View>
  );
}
