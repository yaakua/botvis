import { describe, expect, it, vi } from "vite-plus/test";

vi.mock("expo-constants", () => ({
  default: {
    expoConfig: {
      extra: {},
    },
  },
}));

vi.mock("react-native", () => ({
  Platform: { OS: "android" },
}));

import {
  CN_ICP_FILING_NUMBER,
  CN_OPERATOR_NAME,
  CN_PRIVACY_CONSENT_VERSION,
  hasSatisfiedChinaPrivacyConsent,
  isChinaAndroidBuild,
} from "./cnCompliance";

describe("cnCompliance", () => {
  it("detects China Android builds only on Android when androidCnBuild flag or env is enabled", () => {
    expect(
      isChinaAndroidBuild({ platform: "android", extra: { androidCnBuild: true }, env: {} }),
    ).toBe(true);
    expect(
      isChinaAndroidBuild({
        platform: "android",
        extra: {},
        env: { BOTVIS_ANDROID_CN: "1" },
      }),
    ).toBe(true);
    expect(
      isChinaAndroidBuild({
        platform: "ios",
        extra: { androidCnBuild: true },
        env: { BOTVIS_ANDROID_CN: "1" },
      }),
    ).toBe(false);
    expect(isChinaAndroidBuild({ platform: "android", extra: {}, env: {} })).toBe(false);
  });

  it("checks persisted China privacy consent version accurately", () => {
    expect(hasSatisfiedChinaPrivacyConsent(undefined)).toBe(false);
    expect(hasSatisfiedChinaPrivacyConsent(0)).toBe(false);
    expect(hasSatisfiedChinaPrivacyConsent(CN_PRIVACY_CONSENT_VERSION)).toBe(true);
    expect(hasSatisfiedChinaPrivacyConsent(CN_PRIVACY_CONSENT_VERSION + 1)).toBe(true);
  });

  it("exposes verified operator entity and ICP filing metadata", () => {
    expect(CN_OPERATOR_NAME).toBe("广州优易点智能科技有限公司");
    expect(CN_ICP_FILING_NUMBER).toBe("粤ICP备2021106824号-18A");
  });
});
