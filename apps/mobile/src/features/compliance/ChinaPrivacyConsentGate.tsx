import { useEffect, useState } from "react";
import { BackHandler, Linking, Pressable, ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { loadPreferences, savePreferencesPatch } from "../../persistence/imperative";
import { settleLaunchSplashHomeRows } from "../home/home-launch-splash";
import {
  CN_ICP_FILING_NUMBER,
  CN_OPERATOR_NAME,
  CN_PRIVACY_CONSENT_VERSION,
  CN_PRIVACY_POLICY_URL,
  CN_TERMS_OF_SERVICE_URL,
  hasSatisfiedChinaPrivacyConsent,
  isChinaAndroidBuild,
  notifyChinaPrivacyConsentChanged,
  subscribeChinaPrivacyConsent,
} from "./cnCompliance";

export async function revokeChinaPrivacyConsent(): Promise<void> {
  await savePreferencesPatch({ cnPrivacyConsentVersion: 0 }).catch(() => undefined);
  notifyChinaPrivacyConsentChanged(false);
}

export function useChinaPrivacyConsentGate(): {
  readonly required: boolean;
  readonly ready: boolean;
  readonly consented: boolean;
  readonly accept: () => Promise<void>;
  readonly declineAndExit: () => void;
} {
  const required = isChinaAndroidBuild();
  const [ready, setReady] = useState(!required);
  const [consented, setConsented] = useState(!required);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads persisted local consent state before allowing network startup in CN Android builds
  useEffect(() => {
    if (!required) return;
    let active = true;
    const unsubscribe = subscribeChinaPrivacyConsent((next) => {
      if (!active) return;
      setConsented(next);
      setReady(true);
    });
    void loadPreferences()
      .then((preferences) => {
        if (!active) return;
        const ok = hasSatisfiedChinaPrivacyConsent(preferences.cnPrivacyConsentVersion);
        setConsented(ok);
        setReady(true);
        notifyChinaPrivacyConsentChanged(ok);
        if (!ok) settleLaunchSplashHomeRows();
      })
      .catch(() => {
        if (!active) return;
        setConsented(false);
        setReady(true);
        notifyChinaPrivacyConsentChanged(false);
        settleLaunchSplashHomeRows();
      });
    return () => {
      active = false;
      unsubscribe();
    };
  }, [required]);

  const accept = async () => {
    await savePreferencesPatch({ cnPrivacyConsentVersion: CN_PRIVACY_CONSENT_VERSION }).catch(
      () => undefined,
    );
    setConsented(true);
    setReady(true);
    notifyChinaPrivacyConsentChanged(true);
  };

  const declineAndExit = () => {
    BackHandler.exitApp();
  };

  return { required, ready, consented, accept, declineAndExit };
}

export function ChinaPrivacyConsentScreen(props: {
  readonly onAccept: () => void;
  readonly onDeclineAndExit: () => void;
}) {
  const insets = useSafeAreaInsets();
  const [submitting, setSubmitting] = useState(false);

  const openExternal = (url: string) => {
    void Linking.openURL(url).catch(() => undefined);
  };

  const handleAccept = () => {
    if (submitting) return;
    setSubmitting(true);
    props.onAccept();
  };

  return (
    <View
      className="flex-1 bg-screen px-6"
      style={{
        paddingTop: Math.max(insets.top, 24) + 16,
        paddingBottom: Math.max(insets.bottom, 20) + 16,
      }}
    >
      <View className="flex-1 justify-center">
        <View className="max-h-full rounded-3xl border border-border bg-sheet p-6">
          <ScrollView showsVerticalScrollIndicator={false}>
            <Text className="font-t3-bold text-xl text-foreground">
              {/* oxlint-disable-next-line t3code/no-untranslated-copy -- China Mainland statutory privacy notice */}
              用户协议与隐私保护提示
            </Text>
            <Text className="mt-3 text-sm leading-6 text-foreground-muted">
              {/* oxlint-disable-next-line t3code/no-untranslated-copy -- China Mainland statutory privacy notice */}
              {`欢迎使用 Botvis（运营主体：${CN_OPERATOR_NAME}，备案号：${CN_ICP_FILING_NUMBER}）。在您点击「同意并继续」前，本应用不会发起任何联网统计请求、不会读取设备标识，也不会申请相机或麦克风权限。`}
            </Text>
            <View className="mt-4 gap-2 rounded-2xl bg-subtle p-4">
              <Text className="text-xs leading-5 text-foreground-muted">
                {/* oxlint-disable-next-line t3code/no-untranslated-copy -- China Mainland statutory privacy notice */}
                •
                本地优先架构：您的工作区、对话和凭据仅在您自行配置的桌面端或中继服务之间传输，不接入第三方广告
                SDK，不做跨应用追踪。
              </Text>
              <Text className="text-xs leading-5 text-foreground-muted">
                {/* oxlint-disable-next-line t3code/no-untranslated-copy -- China Mainland statutory privacy notice */}
                •
                按需权限申请：相机仅用于扫描配对二维码，麦克风仅用于语音输入，通知仅用于任务状态提醒，均为使用对应功能时单独征得同意。
              </Text>
              <Text className="text-xs leading-5 text-foreground-muted">
                {/* oxlint-disable-next-line t3code/no-untranslated-copy -- China Mainland statutory privacy notice */}
                • 撤回与权利：您可随时在「设置 → 关于 → 撤回隐私同意」中撤回同意。
              </Text>
            </View>
            <View className="mt-4 flex-row flex-wrap items-center justify-center gap-4">
              <Pressable
                accessibilityRole="link"
                onPress={() => openExternal(CN_PRIVACY_POLICY_URL)}
                className="rounded-lg px-2 py-1 active:opacity-70"
              >
                <Text className="font-t3-medium text-sm text-primary-text underline">
                  {/* oxlint-disable-next-line t3code/no-untranslated-copy -- China Mainland statutory privacy link */}
                  《隐私政策》
                </Text>
              </Pressable>
              <Pressable
                accessibilityRole="link"
                onPress={() => openExternal(CN_TERMS_OF_SERVICE_URL)}
                className="rounded-lg px-2 py-1 active:opacity-70"
              >
                <Text className="font-t3-medium text-sm text-primary-text underline">
                  {/* oxlint-disable-next-line t3code/no-untranslated-copy -- China Mainland statutory terms link */}
                  《用户协议》
                </Text>
              </Pressable>
            </View>
          </ScrollView>
          <View className="mt-5 gap-3">
            {/* oxlint-disable t3code/no-untranslated-copy -- China Mainland statutory consent actions */}
            <Button
              label="同意并继续"
              tone="contrast"
              fullWidth
              loading={submitting}
              onPress={handleAccept}
            />
            <Button
              label="不同意并退出"
              tone="secondary"
              fullWidth
              onPress={props.onDeclineAndExit}
            />
            {/* oxlint-enable t3code/no-untranslated-copy */}
          </View>
        </View>
      </View>
    </View>
  );
}
