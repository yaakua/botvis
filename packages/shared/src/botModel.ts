import type { ModelSelection, ServerProvider } from "@t3tools/contracts";
import { isClaudeModelSlug, isSelectableChatModelSlug } from "./model.ts";
import { exhaustedUsageWindow, usageWindowAppliesToModel } from "./usageLimits.ts";
import { isBotvisRelay } from "./providerAccountSwitch.ts";

function usable(provider: ServerProvider) {
  return (
    provider.enabled &&
    provider.installed &&
    provider.status !== "disabled" &&
    provider.status !== "error" &&
    provider.auth.status !== "unauthenticated" &&
    !provider.usageLimits?.unavailable?.verificationRequired
  );
}

function available(provider: ServerProvider, model: ServerProvider["models"][number]) {
  return (
    isSelectableChatModelSlug(model.slug) &&
    !model.isLegacy &&
    !provider.subProviders?.some(
      (sub) => sub.name === model.subProvider && sub.unavailableReason !== undefined,
    )
  );
}

export function botvisPublishingModels(providers: readonly ServerProvider[]) {
  const choices = new Map<string, string>();
  for (const provider of providers) {
    if (!isBotvisRelay(provider) || !usable(provider)) continue;
    for (const model of provider.models) {
      if (available(provider, model) && !model.isCustom) choices.set(model.slug, model.name);
    }
  }
  return choices;
}

export function resolveBotInitialModel(
  providers: readonly ServerProvider[],
  bot: {
    defaultInstanceId?: string | null | undefined;
    defaultModel?: string | undefined;
    model?: string | undefined;
    defaultModelOptions?: ModelSelection["options"] | null | undefined;
  },
  fallback: ModelSelection | null | undefined,
  now: number,
): ModelSelection | null {
  const target = (bot.defaultModel?.trim() || bot.model?.trim())?.toLowerCase();
  const usableProviders = providers.filter((p) => usable(p) && p.driver !== "devReplay");
  const fallbackProvider = usableProviders.find((p) => p.instanceId === fallback?.instanceId);
  const system =
    fallback && fallbackProvider && !exhaustedUsageWindow(fallbackProvider, now, fallback.model)
      ? fallback
      : null;
  const officialModel =
    target &&
    usableProviders
      .filter(isBotvisRelay)
      .flatMap((p) => p.models)
      .find((m) => m.slug.toLowerCase() === target);
  const base = officialModel ? officialModel.channelBaseModel?.toLowerCase() : undefined;
  const candidates = usableProviders.flatMap((provider) => {
    const official = isBotvisRelay(provider);
    return provider.models.flatMap((model) => {
      if (!available(provider, model) || exhaustedUsageWindow(provider, now, model.slug)) return [];
      const exact = model.slug.toLowerCase() === target;
      const matches =
        exact ||
        [model.slug, model.channelBaseModel, model.name, ...(model.aliases ?? [])].some(
          (value) => value && (value.toLowerCase() === target || value.toLowerCase() === base),
        );
      const pinned = provider.instanceId === bot.defaultInstanceId;
      const knownQuota =
        !provider.usageLimits?.unavailable &&
        provider.usageLimits?.windows.some(
          (w) =>
            w.usedPercent < 100 &&
            (!w.resetsAt || Date.parse(w.resetsAt) > now) &&
            usageWindowAppliesToModel(provider, w, model.slug),
        );
      const isSystem = system?.instanceId === provider.instanceId && system.model === model.slug;
      const options =
        matches && (!bot.defaultInstanceId || pinned) && bot.defaultModelOptions?.length
          ? bot.defaultModelOptions
          : isSystem
            ? system.options
            : undefined;
      const selection: ModelSelection = {
        instanceId: provider.instanceId,
        model: model.slug,
        ...(options?.length ? { options } : {}),
      };
      return [
        {
          selection,
          matches,
          exact,
          pinned,
          official,
          preferredDriver:
            official &&
            provider.driver === (isClaudeModelSlug(model.slug) ? "claudeAgent" : "codex"),
          knownQuota,
          isSystem,
          isDefault: model.isDefault,
        },
      ];
    });
  });
  const preferred = candidates.filter((c) => c.matches || !target);
  const choose = (pool: typeof candidates) => {
    const personal = pool.filter((c) => !c.official && c.knownQuota);
    const relay = pool.filter((c) => c.official);
    const group = personal.length ? personal : relay.length ? relay : pool;
    return (
      group.find((c) => c.pinned && c.exact) ??
      group.find((c) => c.exact && c.preferredDriver) ??
      group.find((c) => c.exact) ??
      group.find((c) => c.pinned) ??
      group.find((c) => c.isSystem) ??
      group.find((c) => c.isDefault) ??
      group[0]
    )?.selection;
  };
  return choose(preferred) ?? system ?? choose(candidates) ?? null;
}
