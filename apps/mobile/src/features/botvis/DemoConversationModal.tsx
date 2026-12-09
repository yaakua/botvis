import { StackActions, useNavigation, type StaticScreenProps } from "@react-navigation/native";
import * as Haptics from "expo-haptics";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  type ScrollViewInstance,
  TextInput,
  View,
} from "react-native";
import { SafeAreaView, useSafeAreaInsets } from "react-native-safe-area-context";

import { AppBar } from "../../components/ui/AppBar";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { ScreenContent } from "../../components/ui/ScreenContent";
import { cn } from "../../lib/cn";
import { CHAT_CONTENT_MAX_WIDTH } from "../../lib/layout";
import { useAdaptiveWorkspaceLayout } from "../layout/AdaptiveWorkspaceLayout";
import { openSettings } from "../settings/settings-navigation";
import { BotvisMobileBotAvatar } from "./BotvisMobileBotAvatar";
import {
  appendDemoMessage,
  type DemoChatMessage,
  getDemoBots,
  getDemoMessagesForBot,
  setDemoChatBotId,
} from "./demoWorkspace";
import { useBotvisMobileText } from "./i18n";

export type DemoConversationRouteParams = {
  readonly botId: string;
};

function DemoConversationContent(props: {
  readonly botId: string | null;
  readonly botName: string;
  readonly onConnectHost: () => void;
  readonly bottomInset?: number;
}) {
  const t = useBotvisMobileText();
  const [messages, setMessages] = useState<DemoChatMessage[]>(() =>
    props.botId ? getDemoMessagesForBot(props.botId) : [],
  );
  const [draft, setDraft] = useState("");
  const scrollRef = useRef<ScrollViewInstance>(null);

  useEffect(() => {
    if (props.botId) {
      setMessages(getDemoMessagesForBot(props.botId));
      setDraft("");
    }
  }, [props.botId]);

  const handleSend = () => {
    const trimmed = draft.trim();
    if (!trimmed || !props.botId) return;
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
    setMessages(appendDemoMessage(props.botId, trimmed));
    setDraft("");
    requestAnimationFrame(() => {
      scrollRef.current?.scrollToEnd({ animated: true });
    });
  };

  return (
    <KeyboardAvoidingView
      style={{ flex: 1 }}
      behavior={Platform.OS === "ios" ? "padding" : undefined}
    >
      <ScrollView
        ref={scrollRef}
        style={{ flex: 1 }}
        contentInsetAdjustmentBehavior="automatic"
        contentContainerStyle={{
          paddingHorizontal: 16,
          paddingVertical: 16,
          gap: 12,
          width: "100%",
          maxWidth: CHAT_CONTENT_MAX_WIDTH,
          alignSelf: "center",
        }}
        keyboardShouldPersistTaps="handled"
      >
        <View className="flex-row items-center justify-between rounded-2xl border border-border-subtle bg-card px-3.5 py-2.5">
          <View className="min-w-0 flex-1 flex-row items-center gap-2.5 pr-3">
            {props.botId ? (
              <BotvisMobileBotAvatar botId={props.botId} size={30} state="idle" />
            ) : null}
            <View className="min-w-0 flex-1">
              <Text textRole="footnote" numberOfLines={1} className="font-t3-medium text-foreground">
                {t("Demo Workspace · Offline preview", "演示空间 · 离线预览")}
              </Text>
              <Text textRole="caption" numberOfLines={1} className="text-foreground-muted">
                {t(
                  "Replies below are simulated locally. Connect a host to run live agents.",
                  "当前回复为本地模拟预览，连接桌面主机后即可实时驱动代理。",
                )}
              </Text>
            </View>
          </View>
          <Pressable
            accessibilityRole="button"
            onPress={props.onConnectHost}
            className="shrink-0 rounded-full bg-[#e54826] px-3 py-1.5 active:opacity-80"
          >
            <Text textRole="micro" className="font-t3-medium text-white">
              {t("Connect Host", "连接主机")}
            </Text>
          </Pressable>
        </View>

        {messages.map((msg) => {
          const isUser = msg.role === "user";
          return (
            <View
              key={msg.id}
              className={cn(
                "max-w-[85%] rounded-[18px] px-3.5 py-2.5",
                isUser
                  ? "self-end bg-[#e54826]"
                  : "self-start border border-border-subtle bg-card",
              )}
            >
              {msg.badge ? (
                <Text
                  textRole="micro"
                  className={cn(
                    "mb-1 font-t3-medium",
                    isUser ? "text-white/80" : "text-foreground-tertiary",
                  )}
                >
                  {msg.badge}
                </Text>
              ) : null}
              <Text
                textRole="body"
                className={cn("leading-relaxed", isUser ? "text-white" : "text-foreground")}
              >
                {msg.text}
              </Text>
              <Text
                textRole="micro"
                className={cn(
                  "mt-1 self-end",
                  isUser ? "text-white/75" : "text-foreground-tertiary",
                )}
              >
                {msg.timestamp}
              </Text>
            </View>
          );
        })}
      </ScrollView>

      <View
        className="border-t border-border-subtle bg-screen px-4 pt-2.5"
        style={{ paddingBottom: Math.max(props.bottomInset ?? 0, 12) }}
      >
        <View
          className="w-full flex-row items-center gap-2 self-center"
          style={{ maxWidth: CHAT_CONTENT_MAX_WIDTH }}
        >
          <TextInput
            value={draft}
            onChangeText={setDraft}
            placeholder={t(
              "Try asking {bot} in demo mode...",
              "在演示模式中向 {bot} 发一条消息...",
            ).replace("{bot}", props.botName)}
            placeholderTextColor="#8e8e93"
            returnKeyType="send"
            onSubmitEditing={handleSend}
            className="flex-1 rounded-full border border-border-subtle bg-card px-4 py-2.5 text-[15px] text-foreground"
          />
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t("Send", "发送")}
            onPress={handleSend}
            disabled={!draft.trim()}
            className={cn(
              "size-10 items-center justify-center rounded-full",
              draft.trim() ? "bg-[#e54826]" : "bg-surface-subtle",
            )}
          >
            <SymbolView
              name={{ ios: "arrow.up", android: "bolt" }}
              size={16}
              tintColor={draft.trim() ? "#ffffff" : "#8e8e93"}
            />
          </Pressable>
        </View>
      </View>
    </KeyboardAvoidingView>
  );
}

/**
 * Full-page Demo Conversation screen rendered directly inside the right detail column on iPad
 * split view (just like PC) and pushed onto the navigation stack on iPhone.
 */
export function DemoConversationRouteScreen({
  route,
}: StaticScreenProps<DemoConversationRouteParams>) {
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const { layout } = useAdaptiveWorkspaceLayout();
  const t = useBotvisMobileText();
  const botId = route.params?.botId ?? "demo-bot-botvis";
  const bot = useMemo(
    () => getDemoBots().find((candidate) => candidate.id === botId) ?? getDemoBots()[0] ?? null,
    [botId],
  );
  const title = bot?.name ?? "Botvis";
  const subtitle = bot?.customRoleLabel
    ? `${bot.customRoleLabel} · ${t("Demo Workspace", "演示空间")}`
    : t("Demo Workspace · Offline preview", "演示空间 · 离线预览");

  return (
    <View collapsable={false} className="flex-1 bg-screen">
      <AppBar
        title={title}
        subtitle={subtitle}
        onBack={
          layout.usesSplitView
            ? undefined
            : () => {
                setDemoChatBotId(null);
                if (navigation.canGoBack()) navigation.goBack();
                else navigation.dispatch(StackActions.replace("Home"));
              }
        }
      />
      <ScreenContent surface="screen">
        <DemoConversationContent
          botId={bot?.id ?? botId}
          botName={title}
          bottomInset={insets.bottom}
          onConnectHost={() => openSettings(navigation, "SettingsEnvironmentNew")}
        />
      </ScreenContent>
    </View>
  );
}

export function DemoConversationModal(props: {
  readonly visible: boolean;
  readonly botId: string | null;
  readonly title: string;
  readonly subtitle?: string;
  readonly onClose: () => void;
  readonly onConnectHost: () => void;
}) {
  const t = useBotvisMobileText();

  return (
    <Modal
      visible={props.visible}
      animationType="slide"
      presentationStyle="pageSheet"
      onRequestClose={props.onClose}
    >
      <View className="flex-1 bg-screen">
        <SafeAreaView style={{ flex: 1 }} edges={["top", "bottom"]}>
          <View className="flex-row items-center justify-between border-b border-border-subtle px-4 py-3">
            <View className="min-w-0 flex-1 pr-3">
              <Text textRole="headline" numberOfLines={1} className="font-t3-bold text-foreground">
                {props.title}
              </Text>
              <Text textRole="caption" numberOfLines={1} className="text-foreground-muted">
                {props.subtitle ?? t("Demo Workspace · Offline preview", "演示空间 · 离线预览")}
              </Text>
            </View>
            <Pressable
              onPress={props.onClose}
              accessibilityRole="button"
              accessibilityLabel={t("Close", "关闭")}
              className="size-8 items-center justify-center rounded-full bg-surface-subtle"
            >
              <SymbolView
                name={{ ios: "xmark", android: "close" }}
                size={14}
                tintColor="#8e8e93"
              />
            </Pressable>
          </View>
          <DemoConversationContent
            botId={props.botId}
            botName={props.title}
            onConnectHost={() => {
              props.onClose();
              props.onConnectHost();
            }}
          />
        </SafeAreaView>
      </View>
    </Modal>
  );
}
