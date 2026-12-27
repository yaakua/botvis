import { Platform } from "react-native";

import {
  CN_PRIVACY_POLICY_URL,
  CN_TERMS_OF_SERVICE_URL,
  isChinaAndroidBuild,
} from "../../compliance/cnCompliance";

const DEFAULT_MARKETING_SITE_URL = "https://botvis.dev";
const DEFAULT_PRIVACY_POLICY_URL = "https://7c99a98423.htmlurl.page";
const APPLE_STANDARD_EULA_URL = "https://www.apple.com/legal/internet-services/itunes/dev/stdeula/";

function resolveMarketingSiteUrl(override: string | undefined): URL {
  try {
    const url = new URL(override?.trim() || DEFAULT_MARKETING_SITE_URL);
    if (url.protocol !== "https:" && url.protocol !== "http:") {
      return new URL(DEFAULT_MARKETING_SITE_URL);
    }

    url.search = "";
    url.hash = "";
    url.pathname = `${url.pathname.replace(/\/+$/, "")}/`;
    return url;
  } catch {
    return new URL(DEFAULT_MARKETING_SITE_URL);
  }
}

const MARKETING_SITE_URL = resolveMarketingSiteUrl(process.env.EXPO_PUBLIC_MARKETING_SITE_URL);

function marketingSiteDocumentUrl(path: string): string {
  return new URL(path, MARKETING_SITE_URL).toString();
}

const WEB_PRIVACY_POLICY_URL = marketingSiteDocumentUrl("privacy");
const WEB_TERMS_OF_SERVICE_URL = marketingSiteDocumentUrl("terms");
const SECURITY_POLICY_URL = marketingSiteDocumentUrl("security-policy");

export function resolveLegalDocumentUrls(options?: {
  readonly platform?: string;
  readonly chinaAndroidBuild?: boolean;
}): {
  readonly legalUrl: string;
  readonly privacyPolicyUrl: string;
  readonly termsOfServiceUrl: string;
} {
  const platform = options?.platform ?? Platform.OS;
  const chinaAndroid = options?.chinaAndroidBuild ?? isChinaAndroidBuild({ platform });

  if (chinaAndroid) {
    return {
      legalUrl: CN_PRIVACY_POLICY_URL,
      privacyPolicyUrl: CN_PRIVACY_POLICY_URL,
      termsOfServiceUrl: CN_TERMS_OF_SERVICE_URL,
    };
  }
  if (platform === "android") {
    return {
      legalUrl: DEFAULT_PRIVACY_POLICY_URL,
      privacyPolicyUrl: DEFAULT_PRIVACY_POLICY_URL,
      termsOfServiceUrl: WEB_TERMS_OF_SERVICE_URL,
    };
  }
  return {
    legalUrl: DEFAULT_PRIVACY_POLICY_URL,
    privacyPolicyUrl: DEFAULT_PRIVACY_POLICY_URL,
    termsOfServiceUrl: APPLE_STANDARD_EULA_URL,
  };
}

const resolvedLegalUrls = resolveLegalDocumentUrls();
export const PRIVACY_POLICY_URL = resolvedLegalUrls.privacyPolicyUrl;
export const TERMS_OF_SERVICE_URL = resolvedLegalUrls.termsOfServiceUrl;
export const LEGAL_URL = resolvedLegalUrls.legalUrl;

const ALLOWED_LEGAL_DOCUMENT_URLS = [
  DEFAULT_PRIVACY_POLICY_URL,
  APPLE_STANDARD_EULA_URL,
  WEB_PRIVACY_POLICY_URL,
  WEB_TERMS_OF_SERVICE_URL,
  CN_PRIVACY_POLICY_URL,
  CN_TERMS_OF_SERVICE_URL,
  SECURITY_POLICY_URL,
] as const;

function webDocumentIdentity(value: string): string | null {
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;

    const pathname = url.pathname.replace(/\/+$/, "") || "/";
    return `${url.origin}${pathname}`;
  } catch {
    return null;
  }
}

const ALLOWED_LEGAL_DOCUMENT_IDENTITIES = new Set(
  ALLOWED_LEGAL_DOCUMENT_URLS.map(webDocumentIdentity).filter(
    (value): value is string => value !== null,
  ),
);

export function isLegalDocumentUrl(value: string): boolean {
  const identity = webDocumentIdentity(value);
  return identity !== null && ALLOWED_LEGAL_DOCUMENT_IDENTITIES.has(identity);
}
