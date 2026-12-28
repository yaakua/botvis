import { useMemo, useState } from "react";
import {
  BellOffIcon,
  BellRingIcon,
  CheckCircle2Icon,
  ChevronDownIcon,
  ChevronRightIcon,
  ClipboardCheckIcon,
  ClockIcon,
  CoffeeIcon,
  Link2Icon,
  PauseCircleIcon,
  MessageSquarePlusIcon,
  RotateCcwIcon,
  Settings2Icon,
  SparklesIcon,
  TriangleAlertIcon,
  XIcon,
} from "lucide-react";
import type {
  ProactiveBriefingCard,
  ProactiveCategory,
  ProactiveFeedbackAction,
  ProactiveSourceRef,
  ProactiveSuggestion,
} from "@botvis/contracts";

import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { useBotvisText } from "../i18n.ts";
import {
  computeSnoozePresets,
  getReverseActionForSuggestionStatus,
  PROACTIVE_CATEGORY_LABELS,
  PROACTIVE_PASS_LABELS,
  PROACTIVE_STATUS_LABELS,
  resolveProactiveEvidenceTarget,
} from "./ProactiveBriefingCard.logic.ts";

function CategoryIcon({ category }: { readonly category: ProactiveCategory }) {
  switch (category) {
    case "forgotten_followup":
      return <BellRingIcon className="size-3.5 shrink-0 text-amber-500" />;
    case "progress_followup":
      return <ClipboardCheckIcon className="size-3.5 shrink-0 text-sky-500" />;
    case "risk_warning":
      return <TriangleAlertIcon className="size-3.5 shrink-0 text-destructive" />;
    case "behavior_efficiency":
      return <SparklesIcon className="size-3.5 shrink-0 text-primary" />;
    case "cross_project_opportunity":
      return <Link2Icon className="size-3.5 shrink-0 text-emerald-500" />;
    case "personal_care":
      return <CoffeeIcon className="size-3.5 shrink-0 text-violet-500" />;
  }
}

export interface ProactiveBriefingCardViewProps {
  readonly card: ProactiveBriefingCard;
  readonly busySuggestionId?: string | null | undefined;
  readonly onResolve: (
    suggestion: ProactiveSuggestion,
    action: ProactiveFeedbackAction,
    options?: { readonly snoozedUntil?: string | null | undefined },
  ) => void | Promise<void>;
  readonly onNewChat: (suggestion: ProactiveSuggestion) => void;
  readonly onExecuteAccepted?: ((suggestion: ProactiveSuggestion) => void) | undefined;
  readonly onOpenEvidence?: ((ref: ProactiveSourceRef) => void) | undefined;
  readonly onOpenSettings?: (() => void) | undefined;
}

export function ProactiveBriefingCardView({
  card,
  busySuggestionId,
  onResolve,
  onExecuteAccepted,
  onNewChat,
  onOpenEvidence,
  onOpenSettings,
}: ProactiveBriefingCardViewProps) {
  const t = useBotvisText();
  const [expandedWhyIds, setExpandedWhyIds] = useState<ReadonlySet<string>>(() => new Set());
  const [snoozeOpenId, setSnoozeOpenId] = useState<string | null>(null);
  const snoozePresets = useMemo(() => computeSnoozePresets(), []);
  const circled = ["①", "②", "③", "④", "⑤", "⑥", "⑦", "⑧", "⑨", "⑩"];

  const toggleWhy = (id: string) => {
    setExpandedWhyIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  return (
    <div
      className="mt-2.5 space-y-2 workspace-card p-3 text-xs"
      data-botvis-proactive-card={card.briefingId}
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/60 pb-2">
        <div className="flex items-center gap-1.5 font-semibold text-foreground">
          <SparklesIcon className="size-3.5 shrink-0 text-primary" />
          <span>{t("Proactive Briefing", "主动助手提醒")}</span>
          <Badge variant="secondary" size="sm">
            {t(
              `${card.items.length} item${card.items.length === 1 ? "" : "s"}`,
              `${card.items.length} 项`,
            )}
          </Badge>
        </div>
        {onOpenSettings ? (
          <button
            type="button"
            onClick={onOpenSettings}
            className="inline-flex cursor-pointer items-center gap-1 text-[11px] text-muted-foreground hover:text-foreground"
          >
            <Settings2Icon className="size-3" />
            <span>{t("Proactive settings", "主动助手设置")}</span>
          </button>
        ) : null}
      </div>

      <div className="space-y-2.5">
        {card.items.map((item, idx) => {
          const isBusy = busySuggestionId != null;
          const isPending = item.status === "pending";
          const reverse = getReverseActionForSuggestionStatus(item.status);
          const catLabel = PROACTIVE_CATEGORY_LABELS[item.category];
          const statusLabel = PROACTIVE_STATUS_LABELS[item.status];
          const passLabel = PROACTIVE_PASS_LABELS[item.analysisMeta.passKind] ?? [
            item.analysisMeta.passKind,
            item.analysisMeta.passKind,
          ];
          const whyExpanded = expandedWhyIds.has(item.id);
          const snoozeOpen = snoozeOpenId === item.id;

          return (
            <div
              key={item.id}
              data-botvis-proactive-suggestion={item.id}
              className={`space-y-2 rounded-lg border p-2.5 ${
                isPending
                  ? item.priority === "urgent"
                    ? "border-destructive/40 bg-destructive/5"
                    : "border-border/80 bg-background/60"
                  : "border-border/50 bg-muted/25 opacity-85"
              }`}
            >
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="flex min-w-0 flex-1 items-center gap-1.5">
                  {card.items.length > 1 ? (
                    <span className="shrink-0 font-semibold text-primary">
                      {circled[idx] ?? `${idx + 1}.`}
                    </span>
                  ) : null}
                  <CategoryIcon category={item.category} />
                  <span className="min-w-0 truncate font-semibold text-foreground">
                    {item.title}
                  </span>
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  <Badge variant="outline" size="sm">
                    {t(catLabel[0], catLabel[1])}
                  </Badge>
                  {!isPending ? (
                    <Badge variant="secondary" size="sm">
                      {t(statusLabel[0], statusLabel[1])}
                    </Badge>
                  ) : item.priority === "urgent" ? (
                    <Badge variant="destructive" size="sm">
                      {t("Urgent", "紧急")}
                    </Badge>
                  ) : null}
                </div>
              </div>

              <div className="space-y-1 text-[11.5px] leading-relaxed text-muted-foreground">
                <p>
                  <span className="font-medium text-foreground">{t("Found: ", "发现：")}</span>
                  {item.whatFound}
                </p>
                {item.whyNow ? (
                  <p>
                    <span className="font-medium text-foreground">{t("Why now: ", "时机：")}</span>
                    {item.whyNow}
                  </p>
                ) : null}
                {item.whatCanDo ? (
                  <p>
                    <span className="font-medium text-foreground">
                      {t("Suggestion: ", "建议：")}
                    </span>
                    {item.whatCanDo}
                  </p>
                ) : null}
              </div>

              <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                {isPending ? (
                  <>
                    <Button
                      type="button"
                      size="xs"
                      variant="default"
                      disabled={isBusy}
                      onClick={() => {
                        void Promise.resolve(onResolve(item, "accept")).then(() => {
                          onExecuteAccepted?.(item);
                        });
                      }}
                    >
                      {item.primaryActionLabel || t("Handle it", "帮我处理")}
                    </Button>
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      disabled={isBusy}
                      title={t("Open a draft with this Bot", "带上这条提醒，在当前 Bot 中打开草稿")}
                      onClick={() => onNewChat(item)}
                    >
                      <MessageSquarePlusIcon className="size-3" />
                      {t("New chat", "新建会话")}
                    </Button>
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      disabled={isBusy}
                      onClick={() => setSnoozeOpenId(snoozeOpen ? null : item.id)}
                    >
                      <ClockIcon className="size-3" />
                      {t("Snooze", "稍后提醒")}
                    </Button>
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      disabled={isBusy}
                      onClick={() => void onResolve(item, "complete")}
                    >
                      <CheckCircle2Icon className="size-3" />
                      {t("Done", "已完成")}
                    </Button>
                    <Button
                      type="button"
                      size="xs"
                      variant="ghost"
                      disabled={isBusy}
                      onClick={() => void onResolve(item, "pause")}
                    >
                      <PauseCircleIcon className="size-3" />
                      {t("Pause", "搁置")}
                    </Button>
                    <Button
                      type="button"
                      size="xs"
                      variant="ghost"
                      disabled={isBusy}
                      onClick={() => void onResolve(item, "dismiss")}
                    >
                      <XIcon className="size-3" />
                      {t("Dismiss", "忽略")}
                    </Button>
                    <Button
                      type="button"
                      size="xs"
                      variant="ghost"
                      disabled={isBusy}
                      onClick={() => void onResolve(item, "mute_category")}
                    >
                      <BellOffIcon className="size-3" />
                      {t("Mute type", "不再提醒此类")}
                    </Button>
                  </>
                ) : reverse ? (
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    disabled={isBusy}
                    onClick={() => void onResolve(item, reverse.action)}
                  >
                    <RotateCcwIcon className="size-3" />
                    {t(reverse.labelEn, reverse.labelZh)}
                  </Button>
                ) : null}

                <button
                  type="button"
                  onClick={() => toggleWhy(item.id)}
                  aria-expanded={whyExpanded}
                  className="ml-auto inline-flex cursor-pointer items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] text-muted-foreground hover:bg-accent/50 hover:text-foreground"
                >
                  {whyExpanded ? (
                    <ChevronDownIcon className="size-3" />
                  ) : (
                    <ChevronRightIcon className="size-3" />
                  )}
                  <span>{t("Why this reminder?", "为什么提醒我")}</span>
                </button>
              </div>

              {isPending && snoozeOpen ? (
                <div className="flex flex-wrap items-center gap-1.5 rounded-md border border-border/60 bg-muted/40 px-2 py-1.5">
                  <span className="text-[11px] text-muted-foreground">
                    {t("Remind me:", "稍后提醒时间：")}
                  </span>
                  {snoozePresets.map((preset) => (
                    <Button
                      key={preset.id}
                      type="button"
                      size="xs"
                      variant="outline"
                      disabled={isBusy}
                      onClick={() => {
                        setSnoozeOpenId(null);
                        void onResolve(item, "snooze", { snoozedUntil: preset.untilIso });
                      }}
                    >
                      {t(preset.labelEn, preset.labelZh)}
                    </Button>
                  ))}
                </div>
              ) : null}

              {whyExpanded ? (
                <div className="space-y-2 rounded-md border border-border/60 bg-muted/30 p-2 text-[11px]">
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-muted-foreground">
                    <span>
                      {t("Trigger: ", "触发方式：")}
                      <strong className="font-medium text-foreground">
                        {t(passLabel[0], passLabel[1])}
                      </strong>
                    </span>
                    <span>
                      {t("Confidence: ", "可信度：")}
                      <strong className="font-medium text-foreground tabular-nums">
                        {Math.round(item.analysisMeta.confidence * 100)}%
                      </strong>
                    </span>
                    <span>
                      {t("Model: ", "分析模型：")}
                      <strong className="font-medium text-foreground">
                        {item.analysisMeta.modelLabel ||
                          t("Local rules (0 tokens)", "本地规则 (0 tokens)")}
                      </strong>
                    </span>
                    {item.analysisMeta.estimatedTokens > 0 ? (
                      <span>
                        {t("Tokens: ", "估算消耗：")}
                        <strong className="font-medium text-foreground tabular-nums">
                          {item.analysisMeta.estimatedTokens}
                        </strong>
                      </span>
                    ) : null}
                  </div>
                  {item.analysisMeta.dataScopes.length > 0 ? (
                    <div className="text-muted-foreground">
                      {t("Analyzed scope: ", "分析范围：")}
                      {item.analysisMeta.dataScopes.join(", ")}
                    </div>
                  ) : null}
                  {item.evidence.length > 0 ? (
                    <div className="space-y-1">
                      <div className="font-medium text-foreground">
                        {t("Sources & evidence", "原始依据")}
                      </div>
                      <div className="space-y-1">
                        {item.evidence.map((ref) => {
                          const target = resolveProactiveEvidenceTarget(ref);
                          const clickable = target.kind !== "none" && Boolean(onOpenEvidence);
                          return (
                            <div
                              key={`${ref.kind}:${ref.refId}:${ref.messageId ?? ""}:${ref.occurredAt ?? ""}:${ref.label ?? ""}`}
                              className="flex flex-wrap items-start gap-1.5 rounded border border-border/50 bg-background/70 px-2 py-1"
                            >
                              <Badge variant="outline" size="sm">
                                {ref.kind}
                              </Badge>
                              <div className="min-w-0 flex-1">
                                {clickable ? (
                                  <button
                                    type="button"
                                    onClick={() => onOpenEvidence?.(ref)}
                                    className="cursor-pointer text-left font-medium text-primary hover:underline"
                                  >
                                    {ref.label || ref.refId}
                                  </button>
                                ) : (
                                  <span className="font-medium text-foreground">
                                    {ref.label || ref.refId}
                                  </span>
                                )}
                                {ref.excerpt ? (
                                  <p className="mt-0.5 line-clamp-2 text-muted-foreground">
                                    {ref.excerpt}
                                  </p>
                                ) : null}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  ) : null}
                </div>
              ) : null}
            </div>
          );
        })}
      </div>
    </div>
  );
}
