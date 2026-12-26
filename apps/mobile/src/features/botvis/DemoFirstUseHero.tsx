import * as Haptics from "expo-haptics";
import { useWindowDimensions, View } from "react-native";
import Svg from "react-native-svg";

import { BotvisLogoMark } from "../../components/BotvisLogoMark";
import { WorkspaceHalo } from "../../components/WorkspaceHalo";
import { SymbolView, type AppSymbolName } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { useControlTheme } from "../../components/ui/useControlTheme";
import { BOTVIS_BRAND_AVATAR, BotvisMobileBotAvatar } from "./BotvisMobileBotAvatar";
import { useBotvisMobileText } from "./i18n";

export type DemoFirstUseTab = "bots" | "projects" | "sessions" | "schedules";

interface PreviewHighlight {
  readonly icon: AppSymbolName;
  readonly title: string;
  readonly subtitle: string;
}

const PREVIEW_BOTS = [
  {
    id: "demo-bot-botvis",
    avatar: BOTVIS_BRAND_AVATAR,
    dotClassName: "bg-adaptive-emerald-600-400",
  },
  { id: "demo-bot-release", avatar: "squircle:orange", dotClassName: "bg-adaptive-amber-700-400" },
  { id: "demo-bot-frontend", avatar: "cloud:blue", dotClassName: "bg-adaptive-sky-600-400" },
  { id: "demo-bot-infra", avatar: "diamond:teal", dotClassName: "bg-adaptive-emerald-600-400" },
] as const;

export function DemoFirstUseHero(props: {
  readonly tab: DemoFirstUseTab;
  readonly onAddEnvironment: () => void;
  readonly onExploreDemo: () => void;
}) {
  const t = useBotvisMobileText();
  const { colors } = useControlTheme();
  const { height } = useWindowDimensions();
  const compactHeight = height < 740;
  const accent = colors["--color-primary"];

  const title =
    props.tab === "projects"
      ? t("Pair your repositories", "连接你的代码仓库")
      : props.tab === "schedules"
        ? t("Monitor automated runs", "掌控定时自动化任务")
        : props.tab === "sessions"
          ? t("Continue sessions anywhere", "随时随地衔接代理会话")
          : t("Your mobile control plane", "移动端多代理指挥台");

  const subtitle =
    props.tab === "projects"
      ? t(
          "Connect a Botvis host to browse repositories and branches, or test-drive the offline Demo Workspace.",
          "连接桌面主机即可同步项目与分支会话，或立即体验内置离线演示空间。",
        )
      : props.tab === "schedules"
        ? t(
            "Connect a Botvis host to track cron history and trigger runs, or explore realistic sample schedules offline.",
            "连接桌面主机即可查看定时执行历史与手动触发任务，或先离线体验示例任务。",
          )
        : props.tab === "sessions"
          ? t(
              "Pair your desktop host over LAN, Tailnet, or Relay, or explore interactive sample sessions offline.",
              "通过局域网、Tailnet 或 Relay 配对桌面主机，或先离线体验可交互示例会话。",
            )
          : t(
              "Steer coding Bots across repositories over LAN, Tailnet, or Relay, or explore the offline Demo Workspace first.",
              "通过局域网、Tailnet 或 Relay 指挥跨仓库 Bot 协作，也可零配置先体验离线演示空间。",
            );

  const highlights: ReadonlyArray<PreviewHighlight> = [
    {
      icon: "robot",
      title: t("4 Sample AI Apps & Approvals", "4 个示例 AI 应用与本地审批"),
      subtitle: t(
        "Inspect diffs, run quick prompts, and test approvals",
        "查看文件差异、快捷提问并体验审批确认",
      ),
    },
    {
      icon: "folder",
      title: t("5 Repositories & Branches", "5 个示例仓库与分支会话"),
      subtitle: t(
        "Browse active sessions, tags, and file previews",
        "浏览活跃会话、技术栈标签与代码文件预览",
      ),
    },
    {
      icon: "calendar.badge.clock",
      title: t("Scheduled Runs & History", "定时任务与近 7 天记录"),
      subtitle: t(
        "Trigger simulated runs and review recent timelines",
        "支持立即模拟触发与查看执行时间线",
      ),
    },
  ];

  return (
    <View
      className={`w-full max-w-[420px] self-center px-4 ${
        compactHeight ? "pt-1 pb-16" : "pt-3 pb-8"
      }`}
    >
      <View className="items-center">
        <View
          className={`${compactHeight ? "h-[82px]" : "h-[116px]"} w-[220px] items-center justify-center`}
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
          pointerEvents="none"
        >
          <Svg
            width={220}
            height={compactHeight ? 82 : 116}
            viewBox="0 0 232 164"
            style={{ position: "absolute" }}
          >
            <WorkspaceHalo accent={accent} />
          </Svg>
          <View className="flex-row items-center gap-2 rounded-full border border-border-subtle bg-card px-3.5 py-2 shadow-sm">
            <BotvisLogoMark size={26} />
            <View className="h-4 w-px bg-border-subtle" />
            <View className="flex-row items-center gap-1.5">
              {PREVIEW_BOTS.map((bot) => (
                <View key={bot.id} className="relative">
                  <BotvisMobileBotAvatar
                    avatar={bot.avatar}
                    botId={bot.id}
                    size={26}
                    state="idle"
                  />
                  <View
                    className={`absolute -right-0.5 -bottom-0.5 size-2 rounded-full border border-card ${bot.dotClassName}`}
                  />
                </View>
              ))}
            </View>
          </View>
        </View>

        <Text
          textRole="title"
          className="mt-1 text-center font-t3-bold tracking-tight text-foreground"
        >
          {title}
        </Text>
        <Text
          textRole="footnote"
          className={`${compactHeight ? "mt-1" : "mt-1.5"} max-w-[340px] text-center leading-relaxed text-foreground-muted`}
        >
          {subtitle}
        </Text>
      </View>

      <View
        className={`${compactHeight ? "mt-2.5" : "mt-4"} overflow-hidden rounded-[18px] border border-border-subtle bg-card`}
      >
        {highlights.map((item, idx) => (
          <View
            key={item.title}
            className={`flex-row items-center gap-3 px-3.5 ${compactHeight ? "py-2" : "py-2.5"} ${
              idx < highlights.length - 1 ? "border-b border-border-subtle" : ""
            }`}
          >
            <View className="size-8 shrink-0 items-center justify-center rounded-xl bg-subtle">
              <SymbolView name={item.icon} size={15} tintColorClassName="accent-primary-text" />
            </View>
            <View className="min-w-0 flex-1 gap-0.5">
              <Text
                textRole="footnote"
                numberOfLines={1}
                className="font-t3-semibold text-foreground"
              >
                {item.title}
              </Text>
              <Text textRole="caption" numberOfLines={1} className="text-foreground-muted">
                {item.subtitle}
              </Text>
            </View>
          </View>
        ))}
      </View>

      <View className={`${compactHeight ? "mt-2.5 gap-2" : "mt-4 gap-2.5"}`}>
        <Button
          tone="primary"
          fullWidth
          icon="plus"
          label={t("Add environment", "添加运行环境")}
          onPress={() => {
            void Haptics.selectionAsync().catch(() => {});
            props.onAddEnvironment();
          }}
        />
        <Button
          tone="secondary"
          fullWidth
          icon="play"
          label={t("Explore Demo Workspace", "体验离线演示空间")}
          onPress={() => {
            void Haptics.selectionAsync().catch(() => {});
            props.onExploreDemo();
          }}
        />
      </View>

      <Text
        textRole="micro"
        className={`${compactHeight ? "mt-2" : "mt-3"} text-center text-foreground-tertiary`}
      >
        {t(
          "Offline sample data stays on device · No account required",
          "离线示例数据仅保留在本地设备 · 无需登录即可体验",
        )}
      </Text>
    </View>
  );
}
