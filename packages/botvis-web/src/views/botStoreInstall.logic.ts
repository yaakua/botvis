import type {
  BotPackCapabilitySlotBinding,
  BotPackCapabilitySlotProbe,
  BotPackInstallInput,
  BotPackLockRecord,
  BotPackPreflightReport,
  BotTemplate,
  BotvisAccountState,
  BotvisCapabilityConfigMap,
  McpConnectorCompatibility,
  McpConnectorDomain,
} from "@botvis/contracts";

import {
  describeStoreSlotBindingSummary,
  isBotStoreAuthRequiredError,
  isStoreOfficialGatewaySlotKey,
  pickDefaultStoreSlotCandidate,
  requiresBotvisAccountLoginForStoreInstall,
  type StoreSlotBindingDisplaySummary,
} from "@t3tools/client-runtime/bot-store";

import { getMcpDomainLabel } from "./botvisConnectors.logic.ts";

export {
  describeStoreSlotBindingSummary,
  isBotStoreAuthRequiredError,
  requiresBotvisAccountLoginForStoreInstall,
  type StoreSlotBindingDisplaySummary,
};

export interface BotStoreDeployOptions extends Pick<
  BotPackInstallInput,
  "dataBindings" | "acceptedDataModels"
> {
  readonly acceptPermissions: boolean;
  readonly allowIncompatibleOs: boolean;
  readonly enableAppTelemetry?: boolean | undefined;
  readonly attemptId?: string | undefined;
  readonly slotBindings?: Readonly<Record<string, BotPackCapabilitySlotBinding>> | undefined;
}

export type BotStoreSlotReadinessReasonCode =
  | "ready_local"
  | "ready_byok"
  | "ready_gateway"
  | "deferred_lazy"
  | "not_logged_in"
  | "missing_local"
  | "mcp_offline";

export interface BotStoreSlotReadinessItem {
  readonly slotKey: string;
  readonly label: string;
  readonly required: boolean;
  readonly ready: boolean;
  readonly reasonCode: BotStoreSlotReadinessReasonCode;
  readonly reasonText: string;
  readonly bindingMode?: BotPackCapabilitySlotBinding["mode"] | undefined;
  readonly targetLabel?: string | undefined;
}

export interface BotStoreSlotReadinessSummary {
  readonly totalCount: number;
  readonly readyCount: number;
  readonly gapCount: number;
  readonly requiredGapCount: number;
  readonly optionalGapCount: number;
  readonly items: ReadonlyArray<BotStoreSlotReadinessItem>;
  readonly gaps: ReadonlyArray<BotStoreSlotReadinessItem>;
  readonly bySlotKey: Readonly<Record<string, BotStoreSlotReadinessItem>>;
}

export interface SlotBindingOption {
  readonly value: string;
  readonly label: string;
  readonly group: "recommended" | "fallback" | "cross_domain";
  readonly compatibility: McpConnectorCompatibility;
  readonly domain?: McpConnectorDomain | undefined;
  readonly binding: BotPackCapabilitySlotBinding;
}

export interface BotStoreCapabilityTableRowInput {
  readonly code: string;
  readonly slotKey: string;
  readonly label: string;
  readonly description: string;
  readonly required: boolean;
}

export interface BotStoreMergedCapabilityRow {
  readonly code: string;
  readonly slotKey: string;
  readonly label: string;
  readonly description: string;
  readonly required: boolean;
  readonly slot: BotPackCapabilitySlotProbe | null;
}

export type BotStoreCardPrimaryAction =
  | { readonly kind: "open_update_merge"; readonly pack: BotPackLockRecord }
  | { readonly kind: "open_detail_modal" };

/**
 * Finds an active (non-detached) installed Bot Pack corresponding to a cloud store template.
 */
export function findMatchingInstalledPack(
  tpl: BotTemplate,
  installedPacks: ReadonlyArray<BotPackLockRecord>,
): BotPackLockRecord | null {
  if (tpl.source !== "cloud") return null;
  const slug = tpl.storeSlug?.trim();
  const listingId = tpl.storeListingId?.trim();
  if (!slug && !listingId) return null;

  return (
    installedPacks.find(
      (pack) =>
        !pack.detached &&
        pack.installChannel !== "dev_local" &&
        !pack.packInstanceId.trim().startsWith("dev:") &&
        ((Boolean(slug) && pack.slug === slug) ||
          (Boolean(listingId) && pack.listingId === listingId)),
    ) ?? null
  );
}

/**
 * Determines what happens when clicking the primary action button on a Bot Store card:
 * - Cloud card with an existing non-detached installed pack -> open 3-way semantic merge modal (B2).
 * - All new installs (builtin single/cluster, cloud new install, detached re-install) ->
 *   open BotStoreDetailModal first so permissions checklist, OS guard, and slot bindings are enforced (B1 + B3 + B5).
 */
export function resolveBotStoreCardAction(
  tpl: BotTemplate,
  installedPacks: ReadonlyArray<BotPackLockRecord>,
): BotStoreCardPrimaryAction {
  const matchingPack = findMatchingInstalledPack(tpl, installedPacks);
  if (matchingPack) {
    return { kind: "open_update_merge", pack: matchingPack };
  }
  return { kind: "open_detail_modal" };
}

/**
 * Determines whether the confirm-install button in Bot Store detail view can be enabled.
 * Blocks when preflight is still running, permissions are not accepted, OS is incompatible
 * without an explicit user override checkbox, or connector/capability gaps exist without
 * explicit user acknowledgment.
 */
export function canConfirmBotPackInstall(params: {
  readonly checkingDeps: boolean;
  readonly preflight: BotPackPreflightReport | null;
  readonly permissionsAccepted: boolean;
  readonly allowIncompatibleOs: boolean;
  readonly requiresLogin?: boolean | undefined;
  readonly connectorGapCount?: number | undefined;
  readonly connectorGapsAcknowledged?: boolean | undefined;
}): boolean {
  if (params.requiresLogin) return false;
  if (params.checkingDeps) return false;
  if (params.preflight && !params.permissionsAccepted) return false;
  if (params.preflight && !params.preflight.osCompatible && !params.allowIncompatibleOs) {
    return false;
  }
  if ((params.connectorGapCount ?? 0) > 0 && params.connectorGapsAcknowledged === false) {
    return false;
  }
  return true;
}

function isLocalByokConfigured(
  capabilityCode: string,
  capabilityConfigs: BotvisCapabilityConfigMap | null | undefined,
): boolean {
  const slot =
    capabilityConfigs?.slots?.[capabilityCode as keyof BotvisCapabilityConfigMap["slots"]];
  return Boolean(slot && slot.mode === "byok" && slot.byok.hasApiKey && slot.byok.baseUrl.trim());
}

/**
 * Evaluates live local readiness and gaps for every declared capability slot / connector.
 * Combines live local probe results (MCP, BYOK, Feishu, Asset Hub, Vault), user-selected
 * slot bindings, and Botvis Official Account login / BYOK state.
 */
export function summarizeSlotReadiness(params: {
  readonly capabilitySlots?: ReadonlyArray<BotPackCapabilitySlotProbe> | undefined;
  readonly fallbackSlotKeys?: ReadonlyArray<string> | undefined;
  readonly slotBindings?: Readonly<Record<string, BotPackCapabilitySlotBinding>> | undefined;
  readonly accountState?: BotvisAccountState | null | undefined;
  readonly capabilityConfigs?: BotvisCapabilityConfigMap | null | undefined;
  readonly locale: "zh" | "en";
}): BotStoreSlotReadinessSummary {
  const {
    capabilitySlots = [],
    fallbackSlotKeys = [],
    slotBindings = {},
    accountState = null,
    capabilityConfigs = null,
    locale,
  } = params;
  const isZh = locale === "zh";
  const accountConnected = accountState?.connected === true;
  const items: BotStoreSlotReadinessItem[] = [];
  const bySlotKey: Record<string, BotStoreSlotReadinessItem> = {};

  if (capabilitySlots.length > 0) {
    for (const slot of capabilitySlots) {
      const binding = slotBindings[slot.slotKey];
      const byokReady = isLocalByokConfigured(slot.slotKey, capabilityConfigs);
      let ready = false;
      let reasonCode: BotStoreSlotReadinessReasonCode = "missing_local";
      let reasonText = isZh
        ? "本机未检测到可用连接器 / MCP，请在连接器页完成配置"
        : "No local connector/MCP detected; configure it in Connectors";
      let targetLabel = binding?.targetLabel;

      if (binding?.mode === "reused_local") {
        const matchedCandidate = binding.targetId
          ? slot.candidates.find((c) => c.id === binding.targetId)
          : undefined;
        if (binding.targetSource === "mcp" && binding.targetId && !matchedCandidate) {
          ready = false;
          reasonCode = "mcp_offline";
          reasonText = isZh
            ? `绑定的本机 MCP「${binding.targetLabel || binding.targetId}」当前不可用或已停用`
            : `Bound local MCP "${binding.targetLabel || binding.targetId}" is offline or disabled`;
        } else if (binding.targetSource === "byok" && capabilityConfigs && !byokReady) {
          ready = false;
          reasonCode = "not_logged_in";
          reasonText = isZh
            ? "自定义连接器接口未填写完整密钥或地址"
            : "Custom connector endpoint is missing an API key or base URL";
        } else {
          ready = true;
          reasonCode = binding.targetSource === "byok" ? "ready_byok" : "ready_local";
          targetLabel = matchedCandidate?.label ?? binding.targetLabel ?? binding.targetId;
          reasonText = isZh
            ? `已满足 · 复用本机：${targetLabel || slot.slotKey}`
            : `Ready · Local: ${targetLabel || slot.slotKey}`;
        }
      } else if (binding?.mode === "official_gateway") {
        if (slot.slotKey === "model.standard") {
          ready = true;
          reasonCode = "ready_gateway";
          reasonText = isZh ? "已满足 · 本机默认智能体模型" : "Ready · Local default agent model";
        } else if (byokReady) {
          ready = true;
          reasonCode = "ready_byok";
          reasonText = isZh ? "已满足 · 自定义连接器" : "Ready · Custom Connector";
        } else if (accountConnected) {
          ready = true;
          reasonCode = "ready_gateway";
          reasonText = isZh ? "已满足 · Botvis 官方连接器" : "Ready · Botvis Official Connector";
        } else {
          ready = false;
          reasonCode = "not_logged_in";
          reasonText = isZh
            ? "登录官方连接器后自动启用，或点击「更改」选用本机替代"
            : "Sign in to enable automatically, or click Change to pick a local option";
        }
      } else if (binding?.mode === "deferred_lazy") {
        ready = false;
        reasonCode = "deferred_lazy";
        reasonText = isZh
          ? "延迟绑定（未配置，安装后运行相关能力前需先补齐）"
          : "Deferred lazy binding (configure before running this capability)";
      } else if (binding?.mode === "custom") {
        ready = Boolean(binding.targetId || binding.targetLabel);
        reasonCode = ready ? "ready_local" : "missing_local";
        reasonText = ready
          ? isZh
            ? `已满足 · 自定义连接器：${binding.targetLabel || binding.targetId}`
            : `Ready · Custom connector: ${binding.targetLabel || binding.targetId}`
          : reasonText;
      } else if (slot.status === "reusable") {
        ready = true;
        reasonCode = byokReady ? "ready_byok" : "ready_local";
        targetLabel = slot.candidates[0]?.label;
        reasonText =
          slot.reusableMessage ||
          (isZh ? "已满足 · 可复用本机已有能力" : "Ready · Reusing local capability");
      } else if (slot.status === "ready") {
        if (slot.slotKey === "model.standard" || accountConnected || byokReady) {
          ready = true;
          reasonCode = byokReady ? "ready_byok" : "ready_gateway";
          reasonText = byokReady
            ? isZh
              ? "已满足 · 自定义连接器"
              : "Ready · Custom Connector"
            : isZh
              ? "已满足 · Botvis 官方连接器"
              : "Ready · Botvis Official Connector";
        } else {
          ready = false;
          reasonCode = "not_logged_in";
          reasonText = isZh
            ? "请前往连接器页配置或登录官方连接器"
            : "Configure in Connectors or sign in to Official Connector";
        }
      } else {
        ready = false;
        reasonCode = slot.status === "missing_required" ? "missing_local" : "not_logged_in";
        reasonText = isZh
          ? "未检测到匹配本地连接器 / MCP，请前往连接器页配置"
          : "No matching local connector/MCP detected; configure in Connectors";
      }

      const item: BotStoreSlotReadinessItem = {
        slotKey: slot.slotKey,
        label: slot.label,
        required: slot.required,
        ready,
        reasonCode,
        reasonText,
        bindingMode: binding?.mode,
        targetLabel,
      };
      items.push(item);
      bySlotKey[slot.slotKey] = item;
    }
  } else {
    for (const rawKey of fallbackSlotKeys) {
      const slotKey = rawKey.trim();
      if (!slotKey || bySlotKey[slotKey]) continue;
      const byokReady = isLocalByokConfigured(slotKey, capabilityConfigs);
      const ready = slotKey === "model.standard" || accountConnected || byokReady;
      const item: BotStoreSlotReadinessItem = {
        slotKey,
        label: slotKey,
        required: false,
        ready,
        reasonCode: ready ? (byokReady ? "ready_byok" : "ready_gateway") : "not_logged_in",
        reasonText: ready
          ? byokReady
            ? isZh
              ? "已满足 · 自定义连接器"
              : "Ready · Custom Connector"
            : isZh
              ? "已满足 · 官方通道"
              : "Ready · Official channel"
          : isZh
            ? "待前往连接器页配置"
            : "Configure in Connectors",
      };
      items.push(item);
      bySlotKey[slotKey] = item;
    }
  }

  const gaps = items.filter((item) => !item.ready);
  const requiredGapCount = gaps.filter((item) => item.required).length;
  const optionalGapCount = gaps.length - requiredGapCount;

  return {
    totalCount: items.length,
    readyCount: items.length - gaps.length,
    gapCount: gaps.length,
    requiredGapCount,
    optionalGapCount,
    items,
    gaps,
    bySlotKey,
  };
}

/**
 * Builds selectable capability slot binding options for a preflight slot probe (B5).
 * Groups compatible candidates (exact + same-domain) separately from cross-domain MCPs
 * so users are protected against accidentally binding an unrelated MCP (e.g. image -> audio).
 */
export function buildSlotBindingOptions(
  slot: BotPackCapabilitySlotProbe,
  locale: "zh" | "en",
  optionsConfig?: { readonly includeCrossDomain?: boolean | undefined },
): SlotBindingOption[] {
  const includeCrossDomain = optionsConfig?.includeCrossDomain === true;
  const options: SlotBindingOption[] = [];
  let hasGatewayCandidate = false;

  for (const candidate of slot.candidates) {
    const compatibility: McpConnectorCompatibility = candidate.compatibility ?? "exact";
    const isCrossDomain = compatibility === "cross_domain";
    if (isCrossDomain && !includeCrossDomain) {
      continue;
    }

    const isGateway = candidate.source === "gateway";
    if (isGateway) hasGatewayCandidate = true;
    const mode: BotPackCapabilitySlotBinding["mode"] = isGateway
      ? "official_gateway"
      : "reused_local";

    const domainTag = candidate.domain ? getMcpDomainLabel(candidate.domain, locale) : null;
    let label: string;
    if (isGateway) {
      label =
        locale === "zh"
          ? candidate.label.includes("官方") || candidate.label.includes("默认")
            ? candidate.label
            : `Botvis 官方连接器 · ${candidate.label}`
          : `Botvis Official Connector · ${candidate.label}`;
    } else if (isCrossDomain) {
      label =
        locale === "zh"
          ? `[${domainTag ?? "其他分类"}] 跨分类替代 · ${candidate.label}`
          : `[${domainTag ?? "Other"}] Cross-domain · ${candidate.label}`;
    } else if (candidate.source === "mcp") {
      label =
        locale === "zh"
          ? compatibility === "exact"
            ? `复用本机 MCP · ${candidate.label}`
            : `同类 MCP 替代 · ${candidate.label}`
          : compatibility === "exact"
            ? `Reuse Local MCP · ${candidate.label}`
            : `Compatible MCP · ${candidate.label}`;
    } else {
      label =
        locale === "zh" ? `复用本机能力 · ${candidate.label}` : `Reuse Local · ${candidate.label}`;
    }

    options.push({
      value: `candidate:${candidate.id}`,
      label,
      group: isCrossDomain ? "cross_domain" : "recommended",
      compatibility,
      ...(candidate.domain ? { domain: candidate.domain } : {}),
      binding: {
        slotKey: slot.slotKey,
        mode,
        targetSource: candidate.source,
        targetId: candidate.id,
        targetLabel: candidate.label,
        ...(candidate.domain ? { targetDomain: candidate.domain } : {}),
        ...(candidate.toolNames && candidate.toolNames.length > 0
          ? { targetToolNames: [...candidate.toolNames] }
          : {}),
        ...(isCrossDomain ? { isCrossDomainOverride: true } : {}),
      },
    });
  }

  const hasCompatibleCandidate = slot.candidates.some((c) => c.compatibility !== "cross_domain");
  const isOfficialGatewaySlot = isStoreOfficialGatewaySlotKey(
    slot.slotKey,
    slot.preferredCapabilityCode,
  );
  const shouldIncludeSyntheticGateway =
    !hasGatewayCandidate &&
    (isOfficialGatewaySlot || (hasCompatibleCandidate && !slot.slotKey.startsWith("mcp.")));

  if (shouldIncludeSyntheticGateway) {
    const label =
      slot.slotKey === "model.standard"
        ? locale === "zh"
          ? "本机默认智能体模型"
          : "Local Default Agent Model"
        : locale === "zh"
          ? "Botvis 官方连接器"
          : "Botvis Official Connector";
    const gatewayOption: SlotBindingOption = {
      value: "official_gateway",
      label,
      group: isOfficialGatewaySlot ? "recommended" : "fallback",
      compatibility: "exact",
      ...(slot.expectedDomain ? { domain: slot.expectedDomain } : {}),
      binding: {
        slotKey: slot.slotKey,
        mode: "official_gateway",
        targetSource: "gateway",
        targetId: `gateway:${slot.slotKey}`,
        targetLabel: label,
        ...(slot.expectedDomain ? { targetDomain: slot.expectedDomain } : {}),
      },
    };
    const firstNonExactIdx = options.findIndex((o) => o.compatibility !== "exact");
    if (isOfficialGatewaySlot && firstNonExactIdx >= 0) {
      options.splice(firstNonExactIdx, 0, gatewayOption);
    } else {
      options.push(gatewayOption);
    }
  }

  const hasExactCandidate = slot.candidates.some(
    (c) => c.compatibility !== "cross_domain" && c.compatibility !== "same_domain",
  );
  if (!slot.required || !hasExactCandidate) {
    const label =
      locale === "zh"
        ? slot.required
          ? "先跳过（安装后在连接器页补绑）"
          : "延迟绑定 (Lazy Binding)"
        : slot.required
          ? "Skip for now (bind later in Connectors)"
          : "Deferred (Lazy Binding)";
    options.push({
      value: "deferred_lazy",
      label,
      group: "fallback",
      compatibility: "same_domain",
      binding: {
        slotKey: slot.slotKey,
        mode: "deferred_lazy",
        targetLabel: label,
      },
    });
  }

  return options;
}

/**
 * Computes default slot bindings from a preflight probe list:
 * prioritizes exact local reuse (BYOK, exact local connector/MCP), then exact official gateway.
 * Fuzzy same-domain MCP replacements are never auto-selected by default.
 */
export function buildDefaultSlotBindings(
  slots: ReadonlyArray<BotPackCapabilitySlotProbe>,
  locale: "zh" | "en",
): Record<string, BotPackCapabilitySlotBinding> {
  const result: Record<string, BotPackCapabilitySlotBinding> = {};

  for (const slot of slots) {
    const options = buildSlotBindingOptions(slot, locale, { includeCrossDomain: false });
    if (options.length === 0) continue;

    const preferredCandidate = pickDefaultStoreSlotCandidate(slot);
    const preferredOption = preferredCandidate
      ? options.find((opt) => opt.value === `candidate:${preferredCandidate.id}`)
      : isStoreOfficialGatewaySlotKey(slot.slotKey, slot.preferredCapabilityCode)
        ? options.find((opt) => opt.binding.mode === "official_gateway")
        : options.find((opt) => opt.binding.mode === "deferred_lazy");
    const chosen = preferredOption ?? options[0]!;
    result[slot.slotKey] = chosen.binding;
  }

  return result;
}

/**
 * Resolves the active option `value` for a slot's `<select>` element.
 */
export function resolveSelectedSlotOptionValue(
  binding: BotPackCapabilitySlotBinding | undefined,
  options: ReadonlyArray<SlotBindingOption>,
): string {
  if (options.length === 0) return "";
  if (!binding) return options[0]!.value;

  if (binding.targetId) {
    const exactCandidate = options.find((opt) => opt.value === `candidate:${binding.targetId}`);
    if (exactCandidate) return exactCandidate.value;
  }
  const byMode = options.find((opt) => opt.binding.mode === binding.mode);
  return byMode?.value ?? options[0]!.value;
}

/**
 * Merges declared template capability rows with live preflight capability slot probes
 * into a single deduplicated list so each capability renders once with inline binding controls.
 */
export function mergeCapabilityTableRows(
  capabilityRows: ReadonlyArray<BotStoreCapabilityTableRowInput>,
  preflightSlots: ReadonlyArray<BotPackCapabilitySlotProbe> | undefined,
): BotStoreMergedCapabilityRow[] {
  const slots = preflightSlots ?? [];
  const slotByKey = new Map<string, BotPackCapabilitySlotProbe>();
  for (const slot of slots) {
    slotByKey.set(slot.slotKey, slot);
  }

  const matchedSlotKeys = new Set<string>();
  const merged: BotStoreMergedCapabilityRow[] = capabilityRows.map((item) => {
    const slot = slotByKey.get(item.slotKey) ?? slotByKey.get(item.code) ?? null;
    if (slot) {
      matchedSlotKeys.add(slot.slotKey);
    }
    return {
      code: item.code,
      slotKey: slot?.slotKey ?? item.slotKey,
      label: item.label || slot?.label || item.code,
      description: item.description || slot?.description || "",
      required: slot ? slot.required : item.required,
      slot,
    };
  });

  for (const slot of slots) {
    if (matchedSlotKeys.has(slot.slotKey)) continue;
    merged.push({
      code: slot.slotKey,
      slotKey: slot.slotKey,
      label: slot.label || slot.slotKey,
      description: slot.description || "",
      required: slot.required,
      slot,
    });
  }

  return merged;
}

/**
 * Builds the unified `api.installBotPack(...)` payload for both built-in and cloud templates.
 */
export function buildBotPackInstallPayload(
  tpl: BotTemplate,
  options: BotStoreDeployOptions & { readonly locale: "zh" | "en" },
): BotPackInstallInput {
  const slotBindings =
    options.slotBindings && Object.keys(options.slotBindings).length > 0
      ? options.slotBindings
      : undefined;

  if (tpl.source === "cloud" && tpl.storeSlug) {
    return {
      dataBindings: options.dataBindings,
      acceptedDataModels: options.acceptedDataModels,
      cloudSlug: tpl.storeSlug,
      source: "cloud",
      listingId: tpl.storeListingId ?? null,
      acceptPermissions: options.acceptPermissions,
      allowIncompatibleOs: options.allowIncompatibleOs,
      enableAppTelemetry: options.enableAppTelemetry ?? false,
      ...(options.attemptId ? { attemptId: options.attemptId } : {}),
      slotBindings,
      locale: options.locale,
    };
  }

  return {
    dataBindings: options.dataBindings,
    acceptedDataModels: options.acceptedDataModels,
    templateId: tpl.id,
    source: "builtin",
    acceptPermissions: options.acceptPermissions,
    allowIncompatibleOs: options.allowIncompatibleOs,
    slotBindings,
    locale: options.locale,
  };
}
