import * as Haptics from "expo-haptics";
import { Pressable, View } from "react-native";

import { SymbolView, type AppSymbolName } from "../../../../components/ui/AppSymbol";
import { AppText as Text } from "../../../../components/ui/AppText";
import { ListChoiceRow } from "../../../../components/ui/ListChoiceRow";
import { cn } from "../../../../lib/cn";
import { useBotvisMobileText } from "../../../botvis/i18n";
import {
  ALL_PC_SIDEBAR_VIEW_TABS,
  resolveMobileSidebarViewPlacement,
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
    const nextHidden = hiddenSet.has(tab)
      ? appearance.hiddenViewModes.filter((entry) => entry !== tab)
      : [...appearance.hiddenViewModes, tab];
    patchAppearance({ hiddenViewModes: nextHidden });
  };

  const viewTabMeta: Record<
    BotSidebarViewTab,
    { readonly icon: AppSymbolName; readonly label: string }
  > = {
    bots: { icon: "robot", label: t("Bots", "Bot") },
    projects: { icon: "folder", label: t("Projects & Sessions", "项目与会话") },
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
            "Show workspace view tabs at the bottom. Hidden views automatically move into Quick Settings.",
            "在底部显示工作区视图切换栏；关闭或隐藏的视图会自动收进左上角快捷抽屉。",
          )}
          value={appearance.viewSwitcherEnabled}
          disabled={disabled}
          onValueChange={(value) => patchAppearance({ viewSwitcherEnabled: value })}
        />

        {appearance.viewSwitcherEnabled ? (
          <View className="gap-2.5 border-t border-border-subtle px-4 py-3">
            <View className="flex-row flex-wrap gap-2">
              {ALL_PC_SIDEBAR_VIEW_TABS.map((tab) => {
                const { icon, label } = viewTabMeta[tab];
                const shown = !hiddenSet.has(tab);
                return (
                  <Pressable
                    key={tab}
                    accessibilityRole="switch"
                    accessibilityState={{ checked: shown, disabled }}
                    disabled={disabled}
                    onPress={() => toggleViewTab(tab)}
                    className={cn(
                      "flex-row items-center gap-1.5 rounded-xl border px-3 py-2 active:opacity-75",
                      shown
                        ? "border-primary/50 bg-primary/10"
                        : "border-border-subtle bg-subtle/60",
                      disabled && "opacity-50",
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
                    {shown ? (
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
              {!placement.showBottomBar
                ? t(
                    "Fewer than two tabs are selected, so the bottom bar is hidden and all views appear in Quick Settings.",
                    "已勾选少于 2 个视图，底部导航栏会自动隐藏，全部视图收进左上角快捷抽屉。",
                  )
                : placement.drawerTabs.length > 0
                  ? t(
                      "Hidden views automatically move into Quick Settings.",
                      "已隐藏的视图会自动收进左上角快捷抽屉。",
                    )
                  : t(
                      "Turn off individual views to move them into Quick Settings without losing access.",
                      "可取消勾选任意视图，将其移入左上角快捷抽屉，仍可随时访问。",
                    )}
            </Text>
          </View>
        ) : null}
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
