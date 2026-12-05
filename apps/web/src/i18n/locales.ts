import gtConfig from "../../gt.config.json";

export { nativeLanguageName, SYSTEM_LANGUAGE } from "@t3tools/client-runtime/locales";
export const DEFAULT_LOCALE = gtConfig.defaultLocale;
export const SUPPORTED_LOCALES: ReadonlyArray<string> = [DEFAULT_LOCALE, ...gtConfig.locales];
