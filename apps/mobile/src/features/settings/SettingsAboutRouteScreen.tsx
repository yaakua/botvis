import { useAtomValue } from "@effect/atom-react";
import { useNavigation } from "@react-navigation/native";
import { settlePromise } from "@t3tools/client-runtime/state/runtime";
import * as Application from "expo-application";
import { useGT, useLocale } from "gt-react-native";
import { useRef } from "react";
import { Linking } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { BrandMark } from "../../components/BrandMark";
import * as Dialog from "../../components/ui/Dialog";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListRowLayout } from "../../components/ui/ListRowLayout";
import { Progress } from "../../components/ui/Progress";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import { serverEnvironment } from "../../state/server";
import { useBotvisMobileLocale } from "../botvis/i18n";
import { usePrimaryBotvisEnvironment } from "../botvis/state";
import {
  CN_ICP_FILING_NUMBER,
  CN_ICP_QUERY_URL,
  CN_OPERATOR_NAME,
  CN_PRIVACY_POLICY_URL,
  CN_TERMS_OF_SERVICE_URL,
  isChinaAndroidBuild,
} from "../compliance/cnCompliance";
import { revokeChinaPrivacyConsent } from "../compliance/ChinaPrivacyConsentGate";
import { runAppUpdateCheck } from "../updates/app-updates";
import {
  checkForNativeAppUpdate,
  isGooglePlayAndroidBuild,
  isNativeAppUpdateCheckSupported,
  openNativeAppUpdate,
} from "../updates/native-app-updates";
import { useAppUpdateStatus } from "../updates/useAppUpdateStatus";
import { useNativeAppUpdate } from "../updates/useNativeAppUpdate";
import { SettingsRow } from "./components/SettingsRow";
import { SettingsSection } from "./components/SettingsSection";
import { SettingsScreen } from "./components/SettingsScreen";

export function SettingsAboutRouteScreen() {
  const gt = useGT();
  const insets = useSafeAreaInsets();

  return (
    <SettingsScreen title={gt("About")}>
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        showsVerticalScrollIndicator={false}
        className="flex-1"
        contentContainerClassName="gap-6 px-5 pt-4"
        contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}
      >
        <BrandMark compact stageLabel={Application.nativeApplicationVersion ?? gt("Unavailable")} />
        <UpdatesSection />
        <RemoteHostVersionSection />
        <AppSettingsSection />
        {isChinaAndroidBuild() ? <ChinaComplianceSection /> : null}
      </ScrollView>
    </SettingsScreen>
  );
}

function UpdatesSection() {
  const gt = useGT();
  const locale = useLocale();
  const mobileLocale = useBotvisMobileLocale();
  const changelogAddress =
    mobileLocale === "zh" ? "botvis.dev/zh/changelog" : "botvis.dev/changelog";
  const { versionLabel, status, statusLabel, lastChecked, progress } = useAppUpdateStatus();
  const nativeUpdate = useNativeAppUpdate();
  const googlePlayAndroid = isGooglePlayAndroidBuild();
  const nativeCheckSupported = isNativeAppUpdateCheckSupported();
  const otaBusy = status === "checking" || status === "downloading" || status === "restarting";
  const busy = otaBusy || nativeUpdate.status === "checking";
  const checksUnavailable = status === "disabled" && !nativeCheckSupported;
  const updateInFlight = useRef(false);
  const native = Application.nativeApplicationVersion;
  const build = Application.nativeBuildVersion;
  const nativeLabel = native && build ? `${native} (${build})` : (native ?? gt("Unavailable"));
  const nativeDescription = nativeUpdate.available
    ? gt("Version v{version} available", { version: nativeUpdate.available.latestVersion })
    : nativeUpdate.status === "checking"
      ? gt("Checking…")
      : nativeUpdate.status === "current" && (status === "current" || status === "disabled")
        ? gt("Up to date")
        : undefined;
  const effectiveLastChecked =
    lastChecked && nativeUpdate.checkedAt
      ? lastChecked.getTime() >= nativeUpdate.checkedAt.getTime()
        ? lastChecked
        : nativeUpdate.checkedAt
      : (lastChecked ?? nativeUpdate.checkedAt);

  async function checkForUpdate() {
    if (updateInFlight.current || busy || checksUnavailable) return;
    updateInFlight.current = true;
    const otaPromise =
      status === "disabled"
        ? Promise.resolve(null)
        : settlePromise(() =>
            runAppUpdateCheck({
              applyMode: status === "ready" ? "immediate" : "background",
              nativeUpdatePending: status === "ready",
              onFailure: (message) => Dialog.alert(gt("Update failed"), message),
              onManualRestartRequired: (message) => Dialog.alert(gt("Restart required"), message),
            }),
          );
    const nativePromise =
      status === "ready" || !nativeCheckSupported
        ? Promise.resolve(null)
        : checkForNativeAppUpdate({ force: true, prompt: "always" });
    const result = await Promise.allSettled([otaPromise, nativePromise]);
    updateInFlight.current = false;
    const otaSettled = result[0];
    if (
      otaSettled.status === "fulfilled" &&
      otaSettled.value &&
      otaSettled.value._tag === "Failure"
    ) {
      Dialog.alert(gt("Update failed"));
    }
    if (otaSettled.status === "rejected") throw otaSettled.reason;
    if (result[1].status === "rejected") throw result[1].reason;
  }

  async function installNativeUpdate() {
    if (!nativeUpdate.available) return;
    const opened = await openNativeAppUpdate(nativeUpdate.available);
    if (!opened) {
      Dialog.alert(gt("Could not open the download link."));
    }
  }

  return (
    <SettingsSection title={gt("This mobile app")}>
      <ListRowLayout
        icon="info.circle"
        label={gt("Running version")}
        detail={versionLabel}
        description={statusLabel}
        meta={
          status === "downloading" ? <Progress value={progress} label={statusLabel} /> : undefined
        }
      />
      <ListRowLayout
        icon="internaldrive"
        label={gt("Installed app version")}
        detail={nativeLabel}
        description={nativeDescription}
      />
      {nativeUpdate.available && !googlePlayAndroid ? (
        <ListActionRow
          icon={nativeUpdate.available.platform === "ios" ? "arrow.up.circle" : "arrow.down.circle"}
          label={
            nativeUpdate.available.platform === "ios"
              ? gt("Update in App Store (v{version})", {
                  version: nativeUpdate.available.latestVersion,
                })
              : gt("Download app v{version}", {
                  version: nativeUpdate.available.latestVersion,
                })
          }
          onPress={() => void installNativeUpdate()}
        />
      ) : null}
      <ListRowLayout
        icon="clock"
        label={gt("Last checked")}
        description={
          effectiveLastChecked
            ? effectiveLastChecked.toLocaleString(locale, {
                dateStyle: "medium",
                timeStyle: "short",
              })
            : gt("Not checked yet")
        }
      />
      <ListActionRow
        icon="arrow.clockwise"
        label={status === "ready" ? gt("Install Now") : gt("Check for updates")}
        loading={busy}
        disabled={checksUnavailable}
        onPress={() => void checkForUpdate()}
      />
      <SettingsRow
        icon="arrow.up.right"
        label={gt("Release notes")}
        value={changelogAddress}
        onPress={() => {
          void Linking.openURL(`https://${changelogAddress}`).catch(() =>
            Dialog.alert(gt("Could not open release notes.")),
          );
        }}
      />
    </SettingsSection>
  );
}

function RemoteHostVersionSection() {
  const gt = useGT();
  const navigation = useNavigation();
  const primaryEnv = usePrimaryBotvisEnvironment();
  const serverConfig = useAtomValue(serverEnvironment.configValueAtom(primaryEnv.environmentId));
  if (!primaryEnv.environmentId) return null;

  const hostLabel = primaryEnv.label?.trim() || gt("Remote host");
  const rawServerVersion = serverConfig?.environment.serverVersion?.trim() ?? "";
  const versionValue = rawServerVersion
    ? `v${rawServerVersion.replace(/^[vV]/u, "")}`
    : primaryEnv.isConnected
      ? gt("Connected")
      : primaryEnv.isConnecting
        ? gt("Connecting…")
        : gt("Offline");

  return (
    <SettingsSection title={gt("Remote host")}>
      <SettingsRow
        icon="desktopcomputer"
        label={hostLabel}
        value={versionValue}
        onPress={() => {
          if (primaryEnv.environmentId) {
            navigation.navigate("SettingsEnvironmentDetail", {
              environmentId: primaryEnv.environmentId,
            });
          }
        }}
      />
    </SettingsSection>
  );
}

function AppSettingsSection() {
  const gt = useGT();
  const docsAddress = useBotvisMobileLocale() === "zh" ? "botvis.dev/zh/docs" : "botvis.dev/docs";
  return (
    <SettingsSection title={gt("App", { $context: "settings section about this mobile app" })}>
      <SettingsRow
        icon="doc.text"
        label={gt("Documentation")}
        value={docsAddress}
        onPress={() => {
          void Linking.openURL(`https://${docsAddress}`).catch(() => undefined);
        }}
      />
      <SettingsRow
        icon="internaldrive"
        label={gt("Client Storage")}
        target="SettingsClientStorage"
      />
      <SettingsRow icon="stethoscope" label={gt("Diagnostics")} target="SettingsDiagnostics" />
      <SettingsRow
        icon="doc.on.doc"
        label={gt("Open source licenses")}
        target="SettingsOpenSourceLicenses"
      />
      <SettingsRow icon="doc.text" label={gt("Legal")} fullScreenTarget="SettingsLegal" />
    </SettingsSection>
  );
}

// oxlint-disable t3code/no-untranslated-copy -- China Mainland statutory compliance section (CN-only build)
function ChinaComplianceSection() {
  const confirmRevokeConsent = () => {
    Dialog.alert(
      "撤回隐私同意",
      "撤回后将重新显示《用户协议与隐私保护提示》，在您再次同意前不会继续使用本应用。",
      [
        { text: "取消", style: "cancel" },
        {
          text: "确认撤回",
          style: "destructive",
          onPress: () => {
            void revokeChinaPrivacyConsent();
          },
        },
      ],
    );
  };

  return (
    <SettingsSection title="合规与备案信息">
      <ListRowLayout icon="info.circle" label="运营主体" description={CN_OPERATOR_NAME} />
      <SettingsRow
        icon="checkmark.circle"
        label="ICP 备案号"
        value={CN_ICP_FILING_NUMBER}
        onPress={() => {
          void Linking.openURL(CN_ICP_QUERY_URL).catch(() => undefined);
        }}
      />
      <SettingsRow
        icon="doc.text"
        label="隐私政策"
        value="botvis.dev/zh/privacy"
        onPress={() => {
          void Linking.openURL(CN_PRIVACY_POLICY_URL).catch(() => undefined);
        }}
      />
      <SettingsRow
        icon="doc.on.doc"
        label="用户协议"
        value="botvis.dev/zh/terms"
        onPress={() => {
          void Linking.openURL(CN_TERMS_OF_SERVICE_URL).catch(() => undefined);
        }}
      />
      <ListActionRow
        icon="exclamationmark.shield"
        label="撤回隐私同意"
        onPress={confirmRevokeConsent}
      />
    </SettingsSection>
  );
}
// oxlint-enable t3code/no-untranslated-copy
