import Constants from "expo-constants";
import { Platform } from "react-native";

export const CN_OPERATOR_NAME = "广州优易点智能科技有限公司";
export const CN_ICP_FILING_NUMBER = "粤ICP备2021106824号-18A";
export const CN_ICP_QUERY_URL = "https://beian.miit.gov.cn/";
export const CN_PRIVACY_POLICY_URL = "https://botvis.dev/zh/privacy";
export const CN_TERMS_OF_SERVICE_URL = "https://botvis.dev/zh/terms";
export const CN_PRIVACY_CONSENT_VERSION = 1;

export interface ChinaAndroidBuildInput {
  readonly platform?: string;
  readonly extra?: Readonly<Record<string, unknown>> | null;
  readonly env?: Readonly<Record<string, string | undefined>>;
}

export function isChinaAndroidBuild(input?: ChinaAndroidBuildInput): boolean {
  const platform = input?.platform ?? Platform.OS;
  if (platform !== "android") return false;

  const extra =
    input && "extra" in input
      ? input.extra
      : (Constants.expoConfig?.extra as Readonly<Record<string, unknown>> | null | undefined);
  if (extra?.androidCnBuild === true) return true;

  const env = input?.env ?? process.env;
  return env.EXPO_PUBLIC_BOTVIS_ANDROID_CN === "1" || env.BOTVIS_ANDROID_CN === "1";
}

export function hasSatisfiedChinaPrivacyConsent(version: number | null | undefined): boolean {
  return (
    typeof version === "number" && Number.isFinite(version) && version >= CN_PRIVACY_CONSENT_VERSION
  );
}

type ConsentListener = (consented: boolean) => void;
const consentListeners = new Set<ConsentListener>();
let currentConsentState: boolean | null = null;

export function notifyChinaPrivacyConsentChanged(consented: boolean): void {
  currentConsentState = consented;
  for (const listener of Array.from(consentListeners)) {
    listener(consented);
  }
}

export function subscribeChinaPrivacyConsent(listener: ConsentListener): () => void {
  consentListeners.add(listener);
  if (currentConsentState !== null) {
    listener(currentConsentState);
  }
  return () => {
    consentListeners.delete(listener);
  };
}
