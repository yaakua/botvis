import { GlobeIcon } from "lucide-react";

import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/components/ui/select";
import { updateClientSettings, useClientSettings } from "~/hooks/useSettings";
import { nativeLanguageName, SUPPORTED_LOCALES, SYSTEM_LANGUAGE } from "~/i18n/locales";

import { useBotvisText } from "../i18n.ts";

const QUICK_LOCALES = ["en", "zh"] as const;

export function BotvisLanguageSettingCard() {
  const t = useBotvisText();
  const language = useClientSettings((settings) => settings.language);
  const languageValue = SUPPORTED_LOCALES.includes(language) ? language : SYSTEM_LANGUAGE;

  const extraLocales = SUPPORTED_LOCALES.filter(
    (locale) => !QUICK_LOCALES.includes(locale as (typeof QUICK_LOCALES)[number]),
  );
  const isExtraLocaleActive = extraLocales.includes(languageValue);

  const quickOptions: ReadonlyArray<{
    readonly value: string;
    readonly label: string;
  }> = [
    { value: SYSTEM_LANGUAGE, label: t("System", "系统默认") },
    { value: "en", label: "English" },
    { value: "zh", label: "简体中文" },
  ];

  const handleSelectLanguage = (value: string) => {
    void updateClientSettings({ language: value });
  };

  return (
    <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-card px-4 py-3">
      <div className="min-w-0 space-y-0.5">
        <div className="flex items-center gap-2 text-[13px] font-medium text-foreground">
          <GlobeIcon className="size-3.5 text-muted-foreground" />
          <span>{t("Interface Language", "界面语言")}</span>
        </div>
        <p className="text-xs text-muted-foreground">
          {t(
            "System default follows your computer language and falls back to English.",
            "系统默认会跟随您的电脑语言自动切换，未匹配时默认使用英文。",
          )}
        </p>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <div
          role="radiogroup"
          aria-label={t("Language", "语言")}
          className="inline-flex items-center gap-0.5 rounded-lg border border-border bg-muted/40 p-0.5"
        >
          {quickOptions.map((option) => {
            const active = languageValue === option.value;
            return (
              <button
                key={option.value}
                type="button"
                role="radio"
                aria-checked={active}
                onClick={() => handleSelectLanguage(option.value)}
                className={`inline-flex h-6.5 cursor-pointer items-center rounded-md px-2.5 text-xs transition-colors ${
                  active
                    ? "bg-background font-medium text-foreground shadow-2xs ring-1 ring-border/70"
                    : "text-muted-foreground hover:text-foreground"
                }`}
              >
                {option.label}
              </button>
            );
          })}
        </div>

        {extraLocales.length > 0 ? (
          <div className="w-32">
            <Select
              value={isExtraLocaleActive ? languageValue : ""}
              onValueChange={(value) => {
                if (value) {
                  handleSelectLanguage(value);
                }
              }}
            >
              <SelectTrigger size="compact" aria-label={t("More languages", "更多语言")}>
                <SelectValue>
                  {isExtraLocaleActive
                    ? nativeLanguageName(languageValue)
                    : t("More...", "更多语言")}
                </SelectValue>
              </SelectTrigger>
              <SelectPopup align="end" alignItemWithTrigger={false}>
                {extraLocales.map((locale) => (
                  <SelectItem hideIndicator key={locale} value={locale}>
                    {nativeLanguageName(locale)}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          </div>
        ) : null}
      </div>
    </div>
  );
}
