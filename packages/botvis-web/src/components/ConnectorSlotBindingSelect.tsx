import { useState } from "react";
import { AlertTriangleIcon, ExternalLinkIcon, PlugIcon, SparklesIcon } from "lucide-react";
import type {
  BotConnectorSlotBinding,
  BotPackCapabilitySlotProbe,
  McpConnectorDomain,
} from "@botvis/contracts";

import { Badge } from "~/components/ui/badge";
import {
  getMcpDomainLabel,
  inferClientSlotExpectedDomain,
} from "../views/botvisConnectors.logic.ts";
import {
  buildSlotBindingOptions,
  resolveSelectedSlotOptionValue,
} from "../views/botStoreInstall.logic.ts";

export interface ConnectorSlotBindingCardProps {
  readonly slot: BotPackCapabilitySlotProbe;
  readonly binding: BotConnectorSlotBinding | undefined;
  readonly locale: "zh" | "en";
  readonly isUnavailable?: boolean | undefined;
  readonly onChange: (next: BotConnectorSlotBinding) => void;
  readonly onOpenConnectors?: (() => void) | undefined;
}

export function ConnectorSlotBindingCard({
  slot,
  binding,
  locale,
  isUnavailable = false,
  onChange,
  onOpenConnectors,
}: ConnectorSlotBindingCardProps) {
  const isZh = locale === "zh";
  const t = (en: string, zh: string) => (isZh ? zh : en);

  const expectedDomain: McpConnectorDomain =
    slot.expectedDomain ?? inferClientSlotExpectedDomain(slot.slotKey);
  const expectedDomainLabel = getMcpDomainLabel(expectedDomain, locale);

  const crossDomainCount = slot.candidates.filter((c) => c.compatibility === "cross_domain").length;
  const compatibleCount = slot.candidates.filter((c) => c.compatibility !== "cross_domain").length;
  const isCurrentlyCrossDomain = Boolean(binding?.isCrossDomainOverride);

  const [showCrossDomain, setShowCrossDomain] = useState(isCurrentlyCrossDomain);
  const includeCrossDomain = showCrossDomain || isCurrentlyCrossDomain;

  const options = buildSlotBindingOptions(slot, locale, { includeCrossDomain });
  const selectedValue = resolveSelectedSlotOptionValue(binding, options);

  const recommendedOptions = options.filter((o) => o.group === "recommended");
  const fallbackOptions = options.filter((o) => o.group === "fallback");
  const crossDomainOptions = options.filter((o) => o.group === "cross_domain");

  const effectiveMode = binding?.mode;
  const badgeVariant = isCurrentlyCrossDomain
    ? "warning"
    : isUnavailable
      ? "warning"
      : effectiveMode === "reused_local" || effectiveMode === "official_gateway"
        ? "success"
        : effectiveMode === "deferred_lazy"
          ? "secondary"
          : slot.status === "reusable" || slot.status === "ready"
            ? "success"
            : slot.status === "lazy_optional"
              ? "secondary"
              : "warning";

  const badgeLabel = isCurrentlyCrossDomain
    ? t("Cross-Domain", "跨分类替代")
    : isUnavailable
      ? effectiveMode === "reused_local" && binding?.targetSource === "mcp"
        ? t("MCP Offline", "MCP 不可用")
        : effectiveMode === "deferred_lazy"
          ? t("Not Bound", "未配置")
          : t("Needs Setup", "待配置")
      : effectiveMode === "reused_local"
        ? binding?.targetSource === "mcp"
          ? t("Local MCP", "本机 MCP")
          : t("Reuse Local", "复用本机能力")
        : effectiveMode === "official_gateway"
          ? t("Official", "官方连接器")
          : effectiveMode === "deferred_lazy"
            ? t("Lazy Binding", "延迟绑定")
            : slot.status === "reusable"
              ? t("Reuse Local", "可复用本机")
              : slot.status === "ready"
                ? t("Ready", "已就绪")
                : slot.status === "lazy_optional"
                  ? t("Lazy Binding", "延迟绑定")
                  : t("Missing", "缺失待配置");

  const selectedDomainLabel = binding?.targetDomain
    ? getMcpDomainLabel(binding.targetDomain, locale)
    : null;

  return (
    <div
      data-capability-slot={slot.slotKey}
      className="space-y-2 rounded-lg border border-border/80 bg-card px-3 py-2.5"
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0 space-y-0.5">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="truncate text-xs font-medium text-foreground">{slot.label}</span>
            <span className="font-mono text-[10px] text-muted-foreground">
              ({slot.required ? t("Required", "必选") : t("Optional", "可选")})
            </span>
            <span className="inline-flex items-center gap-1 rounded bg-primary/8 px-1.5 py-0.5 text-[10px] font-medium text-primary">
              <SparklesIcon className="size-2.5" />
              {t(`Class: ${expectedDomainLabel}`, `分类：${expectedDomainLabel}`)}
            </span>
          </div>
          {slot.reusableMessage ? (
            <div className="truncate text-[11px] text-emerald-600 dark:text-emerald-400">
              {slot.reusableMessage}
            </div>
          ) : compatibleCount === 0 ? (
            <div className="text-[11px] text-amber-600 dark:text-amber-400">
              {t(
                `No "${expectedDomainLabel}" MCP detected locally.`,
                `本机未检测到「${expectedDomainLabel}」类连接器。`,
              )}
            </div>
          ) : null}
        </div>
        <Badge variant={badgeVariant} size="sm" className="shrink-0">
          {badgeLabel}
        </Badge>
      </div>

      {options.length > 0 ? (
        <select
          aria-label={t(`Binding for ${slot.label}`, `${slot.label} 能力槽位绑定方式`)}
          data-slot-binding-select={slot.slotKey}
          value={selectedValue}
          onChange={(e) => {
            const picked = options.find((opt) => opt.value === e.target.value);
            if (!picked) return;
            onChange(picked.binding);
          }}
          className="w-full rounded-md border border-border bg-background px-2 py-1.5 text-[11px] text-foreground"
        >
          {recommendedOptions.length > 0 ? (
            <optgroup
              label={t(
                `Recommended (${expectedDomainLabel})`,
                `推荐匹配（同类：${expectedDomainLabel}）`,
              )}
            >
              {recommendedOptions.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </optgroup>
          ) : null}
          {fallbackOptions.length > 0 ? (
            <optgroup label={t("Fallback / Defer", "官方兜底 / 暂缓绑定")}>
              {fallbackOptions.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </optgroup>
          ) : null}
          {crossDomainOptions.length > 0 ? (
            <optgroup
              label={t(
                "Other Categories (Verify Compatibility)",
                "其他分类 MCP（跨分类，请核对兼容性）",
              )}
            >
              {crossDomainOptions.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </optgroup>
          ) : null}
        </select>
      ) : null}

      {/* Cross-domain mismatch guard warning */}
      {isCurrentlyCrossDomain ? (
        <div
          data-cross-domain-warning={slot.slotKey}
          className="flex items-start gap-1.5 rounded-md border border-amber-500/40 bg-amber-500/10 px-2 py-1.5 text-[11px] text-amber-800 dark:text-amber-300"
        >
          <AlertTriangleIcon className="mt-0.5 size-3.5 shrink-0" />
          <span>
            {t(
              `Category mismatch: this slot expects "${expectedDomainLabel}", while the selected MCP belongs to "${selectedDomainLabel ?? "Other"}". Tool invocation may fail if capabilities do not overlap.`,
              `跨分类错配提醒：该槽位期望「${expectedDomainLabel}」能力，当前选中的连接器属于「${selectedDomainLabel ?? "其他分类"}」，若功能不匹配可能导致调用失败。`,
            )}
          </span>
        </div>
      ) : null}

      {/* Footer helper: opt-in toggle for cross-domain MCPs + shortcut to install missing MCP */}
      <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5 text-[11px] text-muted-foreground">
        {crossDomainCount > 0 ? (
          <label className="inline-flex cursor-pointer items-center gap-1.5 select-none hover:text-foreground">
            <input
              type="checkbox"
              checked={includeCrossDomain}
              onChange={(e) => setShowCrossDomain(e.target.checked)}
              className="size-3 rounded border-border"
            />
            <span>
              {t(
                `Show other categories (${crossDomainCount})`,
                `显示其他分类 MCP (${crossDomainCount})`,
              )}
            </span>
          </label>
        ) : (
          <span className="inline-flex items-center gap-1 text-[10px]">
            <PlugIcon className="size-3 opacity-70" />
            {slot.installHint ? (
              <code className="max-w-[200px] truncate font-mono">{slot.installHint}</code>
            ) : (
              <span>{t("Filtered by capability class", "已按能力分类防错选")}</span>
            )}
          </span>
        )}

        {onOpenConnectors && compatibleCount === 0 ? (
          <button
            type="button"
            onClick={onOpenConnectors}
            className="inline-flex cursor-pointer items-center gap-1 font-medium text-primary hover:underline"
          >
            <span>{t("Add in Connectors", "前往连接器添加")}</span>
            <ExternalLinkIcon className="size-3" />
          </button>
        ) : null}
      </div>
    </div>
  );
}
