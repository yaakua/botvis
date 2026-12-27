import { describe, expect, it, vi } from "vite-plus/test";

vi.mock("expo-constants", () => ({
  default: { expoConfig: { extra: {} } },
}));

vi.mock("react-native", () => ({
  Platform: { OS: "ios" },
}));

import { isLegalDocumentUrl, resolveLegalDocumentUrls } from "./legal-document-url";

describe("isLegalDocumentUrl", () => {
  it.each(["https://example.com/legal", "javascript:alert(1)"])(
    "rejects a URL outside the legal-document allowlist: %s",
    (url) => {
      expect(isLegalDocumentUrl(url)).toBe(false);
    },
  );

  it("allows China Android legal document URLs and avoids Apple EULA on Android", () => {
    const cnUrls = resolveLegalDocumentUrls({ platform: "android", chinaAndroidBuild: true });
    expect(cnUrls.privacyPolicyUrl).toBe("https://botvis.dev/zh/privacy");
    expect(cnUrls.termsOfServiceUrl).toBe("https://botvis.dev/zh/terms");
    expect(cnUrls.termsOfServiceUrl).not.toContain("apple.com");
    expect(isLegalDocumentUrl(cnUrls.privacyPolicyUrl)).toBe(true);
    expect(isLegalDocumentUrl(cnUrls.termsOfServiceUrl)).toBe(true);

    const globalAndroid = resolveLegalDocumentUrls({
      platform: "android",
      chinaAndroidBuild: false,
    });
    expect(globalAndroid.termsOfServiceUrl).toBe("https://botvis.dev/terms");
    expect(globalAndroid.termsOfServiceUrl).not.toContain("apple.com");
  });
});
