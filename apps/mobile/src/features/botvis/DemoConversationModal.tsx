import * as Haptics from "expo-haptics";
import { useEffect, useState } from "react";
import {
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  TextInput,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { cn } from "../../lib/cn";
import {
  appendDemoMessage,
  type DemoChatMessage,
  getDemoMessagesForBot,
} from "./demoWorkspace";
import { useBotvisMobileText } from "./i18n";

export function DemoConversationModal(props: {
  readonly visible: boolean;
  readonly botId: string | null;
  readonly title: string;
  readonly subtitle?: string;
  readonly onClose: () => void;
  readonly onConnectHost: () => void;
}) {
  const t = useBotvisMobileText();
  const [messages, setMessages] = useState<DemoChatMessage[]>([]);
  const [draft, setDraft] = useState("");

  useEffect(() => {
    if (props.visible && props.botId) {
      setMessages(getDemoMessagesForBot(props.botId));
      setDraft("");
    }
  }, [props.visible, props.botId]);

  const handleSend = () => {
    const trimmed = draft.trim();
    if (!trimmed || !props.botId) return;
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
    setMessages(appendDemoMessage(props.botId, trimmed));
    setDraft("");
  };

  return (
    <Modal
      visible={props.visible}
      animationType="slide"
      presentationStyle="pageSheet"
      onRequestClose={props.onClose}
    >
      <SafeAreaView className="flex-1 bg-screen" edges={["top", "bottom"]}>
        <KeyboardAvoidingView
          className="flex-1"
          behavior={Platform.OS === "ios" ? "padding" : undefined}
        >
          <View className="flex-row items-center justify-between border-b border-border-subtle px-4 py-3">
            <View className="min-w-0 flex-1 pr-3">
              <Text textRole="headline" numberOfLines={1} className="font-t3-bold text-foreground">
                {props.title}
              </Text>
              <Text textRole="caption" numberOfLines={1} className="text-foreground-muted">
                {props.subtitle ?? t("Demo Workspace · Offline preview", "演示空间 · 离线预览")}
              </Text>
            </View>
            <View className="flex-row items-center gap-2">
              <Pressable
                onPress={() => {
                  props.onClose();
                  props.onConnectHost();
                }}
                className="rounded-full bg-surface-subtle px-3 py-1.5"
              >
                <Text textRole="caption" className="font-t3-medium text-foreground">
                  {t("Connect Host", "连接主机")}
                </Text>
              </Pressable>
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
          </View>

          <ScrollView
            className="flex-1"
            contentContainerClassName="gap-3 px-4 py-4"
            keyboardShouldPersistTaps="handled"
          >
            {messages.map((msg) => {
              const isUser = msg.role === "user";
              return (
                <View
                  key={msg.id}
                  className={cn(
                    "max-w-[88%] rounded-[18px] px-3.5 py-2.5",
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

          <View className="flex-row items-center gap-2 border-t border-border-subtle px-4 py-2.5">
            <TextInput
              value={draft}
              onChangeText={setDraft}
              placeholder={t("Try asking this Bot in demo mode...", "在演示模式中试着发一条消息...")}
              placeholderTextColor="#8e8e93"
              returnKeyType="send"
              onSubmitEditing={handleSend}
              className="flex-1 rounded-full border border-border-subtle bg-card px-4 py-2.5 text-[15px] text-foreground"
            />
            <Pressable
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
        </KeyboardAvoidingView>
      </SafeAreaView>
    </Modal>
  );
}
