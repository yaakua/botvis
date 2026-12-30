import { useCallback, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { AlertTriangleIcon, PlugIcon, RefreshCwIcon, XIcon } from "lucide-react";

import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";

import type { BotRosterItem } from "../api.ts";
import { useBotvisApi, useBotvisRefreshEffect } from "../context/BotvisContext.tsx";
import { useBotvisLocale, useBotvisText } from "../i18n.ts";
import {
  collectBotConnectorSlots,
  fetchBotConnectorReadiness,
  type BotConnectorReadinessSnapshot,
} from "./botConnectorReadiness.logic.ts";

export interface BotConnectorGapBannerProps {
  readonly bot: BotRosterItem;
  readonly onOpenConnectorsPanel?: (() => void) | undefined;
}

export function BotConnectorGapBanner({ bot, onOpenConnectorsPanel }: BotConnectorGapBannerProps) {
  const api = useBotvisApi();
  const navigate = useNavigate();
  const locale = useBotvisLocale();
  const t = useBotvisText();
  const uiLocale: "zh" | "en" = locale === "zh" ? "zh" : "en";

  const [snapshot, setSnapshot] = useState<BotConnectorReadinessSnapshot | null>(null);
  const [checking, setChecking] = useState(false);
  const [loadedBotId, setLoadedBotId] = useState<string | null>(null);
  const [dismissedBotIds, setDismissedBotIds] = useState<ReadonlySet<string>>(() => new Set());

  const hasDeclaredSlots = collectBotConnectorSlots(bot).hasDeclaredSlots;

  const checkReadiness = useCallback(async () => {
    if (!hasDeclaredSlots) return;
    setChecking(true);
    const result = await fetchBotConnectorReadiness(api, bot, uiLocale).catch(() => null);
    if (result) {
      setSnapshot(result);
      setLoadedBotId(bot.id);
    }
    setChecking(false);
  }, [api, bot, hasDeclaredSlots, uiLocale]);

  useBotvisRefreshEffect(checkReadiness, undefined, {
    aggregateTypes: ["bot", "connector", "secret", "account", "pack"],
  });

  const readiness = snapshot?.readiness ?? null;

  if (!hasDeclaredSlots || loadedBotId !== bot.id || dismissedBotIds.has(bot.id) || !readiness) {
    return null;
  }
  if (readiness.requiredGapCount === 0) {
    return null;
  }

  return (
    <div
      data-bot-connector-gap-banner=""
      className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-amber-500/35 bg-amber-500/8 px-3 py-2 text-xs"
    >
      <div className="min-w-0 flex-1 space-y-1">
        <div className="flex flex-wrap items-center gap-1.5 font-medium text-amber-900 dark:text-amber-200">
          <AlertTriangleIcon className="size-3.5 shrink-0 text-amber-600 dark:text-amber-400" />
          <span>
            {t(
              `Connector Readiness Notice: ${readiness.gapCount} of ${readiness.totalCount} capability slot(s) not configured yet`,
              `连接器缺口提醒：当前 Bot 仍有 ${readiness.gapCount}/${readiness.totalCount} 项能力或连接器未就绪`,
            )}
          </span>
          <Badge variant="warning" size="sm">
            {t(
              `Required ${readiness.requiredGapCount} · Optional ${readiness.optionalGapCount}`,
              `必选缺口 ${readiness.requiredGapCount} · 可选缺口 ${readiness.optionalGapCount}`,
            )}
          </Badge>
        </div>
        <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
          {readiness.gaps.map((gap) => (
            <span
              key={gap.slotKey}
              className="rounded border border-amber-500/35 bg-background/80 px-1.5 py-0.5 text-foreground"
            >
              {gap.label === gap.slotKey ? gap.slotKey : `${gap.label} (${gap.slotKey})`}
            </span>
          ))}
          <span>
            {t(
              "You can chat normally; if a run invokes an unmet capability, Botvis will intercept the error and prompt setup.",
              "你仍可正常对话；运行中若触发未配置能力，框架会自动拦截报错并引导补齐。",
            )}
          </span>
        </div>
      </div>

      <div className="flex shrink-0 flex-wrap items-center gap-1.5">
        <Button
          type="button"
          size="xs"
          variant="outline"
          onClick={() => {
            if (onOpenConnectorsPanel) {
              onOpenConnectorsPanel();
            } else {
              void navigate({ to: "/connectors" as never });
            }
          }}
        >
          <PlugIcon className="size-3" />
          <span>
            {onOpenConnectorsPanel
              ? t("Quick Configure", "快速配置连接器")
              : t("Configure Connectors", "前往连接器设置")}
          </span>
        </Button>
        <Button
          type="button"
          size="xs"
          variant="ghost"
          disabled={checking}
          onClick={() => void checkReadiness()}
        >
          <RefreshCwIcon className={`size-3 ${checking ? "animate-spin" : ""}`} />
          <span>{t("Re-check", "重检")}</span>
        </Button>
        <Button
          type="button"
          size="icon-xs"
          variant="ghost"
          aria-label={t("Dismiss notice", "暂时收起提醒")}
          onClick={() =>
            setDismissedBotIds((prev) => {
              const next = new Set(prev);
              next.add(bot.id);
              return next;
            })
          }
        >
          <XIcon className="size-3.5" />
        </Button>
      </div>
    </div>
  );
}
