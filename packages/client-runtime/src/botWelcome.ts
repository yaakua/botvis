import type { BotFormCard } from "./botFormCard.ts";
import { resolveBotOriginKind, type BotOriginKind, type BotOriginLike } from "./botSource.ts";

export const MAX_BOT_STARTER_PROMPTS = 4 as const;

export interface BotWelcomeStarterPrompt {
  readonly label: string;
  readonly prompt: string;
}

export interface BotWelcomeManagedSystemLike {
  readonly id: string;
  readonly slug: string;
  readonly name: string;
  readonly description?: string | null | undefined;
  readonly status?: string | null | undefined;
  readonly embeddable?: boolean | null | undefined;
  readonly proxyBasePath?: string | null | undefined;
}

export interface BotWelcomeUiSurfaceLike {
  readonly kind?: string | null | undefined;
  readonly embeddedAppSlug?: string | null | undefined;
  readonly declarativeSchema?:
    | {
        readonly tabs?: ReadonlyArray<unknown> | null | undefined;
      }
    | null
    | undefined;
}

export interface BotWelcomeProfileLike extends BotOriginLike {
  readonly description?: string | null | undefined;
  readonly chatIntro?: string | null | undefined;
  readonly starterPrompts?: ReadonlyArray<BotWelcomeStarterPrompt> | null | undefined;
  readonly uiSurface?: BotWelcomeUiSurfaceLike | null | undefined;
}

export type BotEmptyWelcomeMode =
  | "builtin_default"
  | "store_embedded_app"
  | "store_app_launcher"
  | "store_quick_entries"
  | "local_bot";

export interface ResolvedBotEmptyWelcomeState<
  TSystem extends BotWelcomeManagedSystemLike = BotWelcomeManagedSystemLike,
> {
  readonly mode: BotEmptyWelcomeMode;
  readonly originKind: BotOriginKind;
  readonly showIntroText: boolean;
  readonly introText: string | null;
  readonly starterPrompts: ReadonlyArray<BotWelcomeStarterPrompt>;
  readonly hasAssociatedApp: boolean;
  readonly embeddedKind: "declarative_schema" | null;
  readonly embeddedSystem: TSystem | null;
  readonly systems: ReadonlyArray<TSystem>;
  readonly shouldAutoEnsureChatProfile: boolean;
  readonly hasLegacyBoilerplate: boolean;
}

export function buildBotWelcomeForm(
  tags: BotOriginLike["tags"],
  state: ResolvedBotEmptyWelcomeState,
  t: (en: string, zh: string) => string = (en) => en,
  botName?: string | null,
) {
  if (!tags?.includes("welcome:form") || !state.showIntroText || !state.starterPrompts.length)
    return null;
  const parsed =
    state.introText
      ?.split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean) ?? [];
  const messages = [...parsed];
  let title = messages.pop();
  if (!title) {
    const cleanName = typeof botName === "string" ? botName.trim() : "";
    if (cleanName) {
      messages.push(t(`Hi, I'm ${cleanName}.`, `你好，我是${cleanName}。`));
    }
    messages.push(
      t(
        "Pick one and click Continue, and I'll guide you step by step.",
        "选一项，点「继续」，我会一步步带你做。",
      ),
    );
    title = t("What would you like to do today?", "今天想先做什么？");
  }
  const card: BotFormCard = {
    id: "welcome",
    title,
    fields: [
      {
        name: "intent",
        type: "select",
        label: t("Select one", "请选择一项"),
        required: true,
        options: state.starterPrompts.map(({ label, prompt }) => ({ label, value: prompt })),
      },
    ],
    submitLabel: t("Continue", "继续"),
  };
  return { messages: [...new Set(messages)], card };
}

const LEGACY_INTRO_PATTERNS: ReadonlyArray<RegExp> = [
  /关联项目覆盖\s*\S/,
  /managed projects include\s+\S/i,
  /重点覆盖：/,
  /Core focus:\s/i,
  /可协助你梳理当前状态、排查潜在风险与问题，并结合上下文给出可执行的处理与优化方案。/,
  /I can help review current status, diagnose risks or blockers, and propose concrete next steps and improvements\./i,
];

const LEGACY_STARTER_LABEL_PATTERNS: ReadonlyArray<RegExp> = [
  /^梳理「.+」当前重点事项$/,
  /^排查「.+」潜在问题与优化项$/,
  /^Outline priorities for .+$/i,
  /^Review risks & quick wins for .+$/i,
];

export function isLegacyBoilerplateChatIntro(intro: string | null | undefined): boolean {
  if (typeof intro !== "string") return false;
  const trimmed = intro.trim();
  if (!trimmed) return false;
  return LEGACY_INTRO_PATTERNS.some((pattern) => pattern.test(trimmed));
}

export function isLegacyBoilerplateStarterPrompt(
  item: Pick<BotWelcomeStarterPrompt, "label" | "prompt"> | null | undefined,
): boolean {
  if (!item) return false;
  const label = typeof item.label === "string" ? item.label.trim() : "";
  if (!label) return false;
  return LEGACY_STARTER_LABEL_PATTERNS.some((pattern) => pattern.test(label));
}

export function hasLegacyBoilerplateChatProfile(
  bot:
    | {
        readonly chatIntro?: string | null | undefined;
        readonly starterPrompts?: ReadonlyArray<BotWelcomeStarterPrompt> | null | undefined;
      }
    | null
    | undefined,
): boolean {
  if (!bot) return false;
  if (isLegacyBoilerplateChatIntro(bot.chatIntro)) return true;
  if (Array.isArray(bot.starterPrompts) && bot.starterPrompts.length > 0) {
    return bot.starterPrompts.some((item) => isLegacyBoilerplateStarterPrompt(item));
  }
  return false;
}

export function sanitizeBotStarterPrompts(
  prompts: ReadonlyArray<BotWelcomeStarterPrompt> | null | undefined,
  maxCount: number = MAX_BOT_STARTER_PROMPTS,
): BotWelcomeStarterPrompt[] {
  if (!Array.isArray(prompts) || prompts.length === 0 || maxCount <= 0) return [];
  const result: BotWelcomeStarterPrompt[] = [];
  const seen = new Set<string>();
  for (const item of prompts) {
    if (!item) continue;
    const label = typeof item.label === "string" ? item.label.trim() : "";
    const prompt = typeof item.prompt === "string" ? item.prompt.trim() : "";
    if (!label || !prompt) continue;
    if (isLegacyBoilerplateStarterPrompt({ label, prompt })) continue;
    const key = `${label.toLowerCase()}::${prompt.toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    result.push({ label, prompt });
    if (result.length >= maxCount) break;
  }
  return result;
}

export function sanitizeBotChatIntro(
  intro: string | null | undefined,
  fallbackDescription?: string | null | undefined,
): string | null {
  if (typeof intro === "string") {
    const trimmed = intro.trim();
    if (trimmed.length > 0 && !isLegacyBoilerplateChatIntro(trimmed)) {
      return trimmed;
    }
  }
  if (typeof fallbackDescription === "string") {
    const trimmedFallback = fallbackDescription.trim();
    if (trimmedFallback.length > 0 && !isLegacyBoilerplateChatIntro(trimmedFallback)) {
      return trimmedFallback;
    }
  }
  return null;
}

export function resolveBotEmptyWelcomeState<
  TSystem extends BotWelcomeManagedSystemLike = BotWelcomeManagedSystemLike,
>(input: {
  readonly bot: BotWelcomeProfileLike;
  readonly isBuiltInDefaultBot?: boolean | undefined;
  readonly botSystems?: ReadonlyArray<TSystem> | undefined;
  readonly overrideChatIntro?: string | null | undefined;
  readonly overrideStarterPrompts?: ReadonlyArray<BotWelcomeStarterPrompt> | null | undefined;
  readonly localizedFallbackDescription?: string | null | undefined;
}): ResolvedBotEmptyWelcomeState<TSystem> {
  const { bot } = input;
  const systems = input.botSystems ?? [];
  const originKind: BotOriginKind = input.isBuiltInDefaultBot
    ? "builtin"
    : resolveBotOriginKind(bot);

  if (originKind === "builtin") {
    return {
      mode: "builtin_default",
      originKind,
      showIntroText: true,
      introText: null,
      starterPrompts: [],
      hasAssociatedApp: false,
      embeddedKind: null,
      embeddedSystem: null,
      systems,
      shouldAutoEnsureChatProfile: false,
      hasLegacyBoilerplate: false,
    };
  }

  const hasLegacyBoilerplate = hasLegacyBoilerplateChatProfile(bot);
  const hasDeclarativeSchema =
    bot.uiSurface?.kind === "declarative_schema" &&
    Array.isArray(bot.uiSurface.declarativeSchema?.tabs) &&
    bot.uiSurface.declarativeSchema.tabs.length > 0;

  const preferredEmbeddedSystem =
    (bot.uiSurface?.kind === "embedded_app" && bot.uiSurface.embeddedAppSlug
      ? systems.find((s) => s.slug === bot.uiSurface?.embeddedAppSlug)
      : undefined) ??
    systems.find((s) => Boolean(s.embeddable) && s.status === "running") ??
    systems.find((s) => Boolean(s.embeddable)) ??
    systems[0] ??
    null;

  const hasDeclaredEmbeddedApp = bot.uiSurface?.kind === "embedded_app";
  const hasAssociatedApp = hasDeclarativeSchema || hasDeclaredEmbeddedApp || systems.length > 0;

  const fromBotPrompts = sanitizeBotStarterPrompts(bot.starterPrompts, MAX_BOT_STARTER_PROMPTS);
  const fromOverridePrompts = sanitizeBotStarterPrompts(
    input.overrideStarterPrompts,
    MAX_BOT_STARTER_PROMPTS,
  );
  const starterPrompts = fromBotPrompts.length > 0 ? fromBotPrompts : fromOverridePrompts;

  if (originKind === "store_app") {
    if (hasAssociatedApp) {
      if (hasDeclarativeSchema) {
        return {
          mode: "store_embedded_app",
          originKind,
          showIntroText: false,
          introText: null,
          starterPrompts: [],
          hasAssociatedApp: true,
          embeddedKind: "declarative_schema",
          embeddedSystem: null,
          systems,
          shouldAutoEnsureChatProfile: false,
          hasLegacyBoilerplate,
        };
      }
      const savedIntro =
        sanitizeBotChatIntro(bot.chatIntro) ?? sanitizeBotChatIntro(input.overrideChatIntro);
      const hasWelcomeForm =
        Boolean(bot.tags?.includes("welcome:form")) && starterPrompts.length > 0;
      return {
        mode: "store_app_launcher",
        originKind,
        showIntroText: hasWelcomeForm,
        introText: hasWelcomeForm ? savedIntro : null,
        starterPrompts,
        hasAssociatedApp: true,
        embeddedKind: null,
        embeddedSystem: preferredEmbeddedSystem,
        systems,
        shouldAutoEnsureChatProfile: false,
        hasLegacyBoilerplate,
      };
    }

    const savedIntro =
      sanitizeBotChatIntro(bot.chatIntro) ?? sanitizeBotChatIntro(input.overrideChatIntro);
    const hasWelcomeForm = Boolean(bot.tags?.includes("welcome:form")) && starterPrompts.length > 0;
    const hasNoPersistedProfile = !savedIntro && starterPrompts.length === 0;
    return {
      mode: "store_quick_entries",
      originKind,
      showIntroText: (Boolean(savedIntro) || hasWelcomeForm) && starterPrompts.length > 0,
      introText: starterPrompts.length > 0 ? savedIntro : null,
      starterPrompts,
      hasAssociatedApp: false,
      embeddedKind: null,
      embeddedSystem: null,
      systems,
      shouldAutoEnsureChatProfile: hasLegacyBoilerplate || hasNoPersistedProfile,
      hasLegacyBoilerplate,
    };
  }

  const cleanSavedIntro =
    sanitizeBotChatIntro(bot.chatIntro) ?? sanitizeBotChatIntro(input.overrideChatIntro);
  const introText =
    cleanSavedIntro ??
    sanitizeBotChatIntro(input.localizedFallbackDescription, bot.description) ??
    null;

  const hasAnySavedProfile = Boolean(cleanSavedIntro) || starterPrompts.length > 0;
  return {
    mode: "local_bot",
    originKind,
    showIntroText: true,
    introText,
    starterPrompts,
    hasAssociatedApp,
    embeddedKind: null,
    embeddedSystem: preferredEmbeddedSystem,
    systems,
    shouldAutoEnsureChatProfile: hasLegacyBoilerplate || !hasAnySavedProfile,
    hasLegacyBoilerplate,
  };
}
