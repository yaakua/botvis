import { useCallback, useMemo, useState } from "react";
import {
  BellOffIcon,
  CheckCircle2Icon,
  ClockIcon,
  PauseCircleIcon,
  PlayIcon,
  PlusIcon,
  RefreshCwIcon,
  RotateCcwIcon,
  SparklesIcon,
  Trash2Icon,
} from "lucide-react";
import {
  PROACTIVE_CATEGORIES,
  type ProactiveAssistantConfigPatch,
  type ProactiveAssistantSnapshot,
  type ProactiveCategory,
  type ProactiveOpenLoop,
  type ProactiveOpenLoopKind,
} from "@botvis/contracts";

import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Switch } from "~/components/ui/switch";
import {
  bumpBotvisEventVersion,
  useBotvisApi,
  useBotvisRefreshEffect,
} from "../context/BotvisContext.tsx";
import { useBotvisLocale, useBotvisText } from "../i18n.ts";
import { formatRelativeTime } from "../sorting.ts";
import {
  filterProactiveOpenLoops,
  formatFeedbackWeightLabel,
  formatQuietHoursSummary,
  PROACTIVE_CATEGORY_DESCRIPTIONS,
  PROACTIVE_LEVEL_OPTIONS,
  type ProactiveLoopFilterTab,
} from "./BotProactiveTab.logic.ts";
import { PROACTIVE_CATEGORY_LABELS, PROACTIVE_PASS_LABELS } from "./ProactiveBriefingCard.logic.ts";
import { ScheduleExecutorPicker } from "./ScheduleExecutorControls.tsx";
import type { ScheduleExecutorSelection } from "./scheduleExecutor.logic.ts";

function modelSpecToSelection(
  spec: ProactiveAssistantSnapshot["config"]["routineModel"],
): ScheduleExecutorSelection | null {
  if (!spec) return null;
  if (!spec.instanceId && !spec.provider && !spec.model) return null;
  return {
    ...(spec.instanceId ? { instanceId: spec.instanceId } : {}),
    ...(spec.provider ? { provider: spec.provider } : {}),
    model: spec.model ?? "",
    ...(spec.modelOptions && spec.modelOptions.length > 0
      ? { modelOptions: [...spec.modelOptions] }
      : {}),
  };
}

function selectionToModelSpec(
  selection: ScheduleExecutorSelection | null,
): ProactiveAssistantSnapshot["config"]["routineModel"] {
  if (!selection) return null;
  if (!selection.instanceId && !selection.provider && !selection.model) return null;
  return {
    ...(selection.instanceId ? { instanceId: selection.instanceId } : {}),
    ...(selection.provider ? { provider: selection.provider } : {}),
    ...(selection.model ? { model: selection.model } : {}),
    ...(selection.modelOptions && selection.modelOptions.length > 0
      ? { modelOptions: [...selection.modelOptions] }
      : {}),
  };
}

export function BotProactiveTab({ botId }: { readonly botId: string }) {
  const api = useBotvisApi();
  const locale = useBotvisLocale();
  const isZh = locale === "zh";
  const t = useBotvisText();

  const [snapshot, setSnapshot] = useState<ProactiveAssistantSnapshot | null>(null);
  const [loops, setLoops] = useState<ProactiveOpenLoop[]>([]);
  const [loopTab, setLoopTab] = useState<ProactiveLoopFilterTab>("active");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [analyzing, setAnalyzing] = useState<"incremental" | "deep" | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [newLoopTitle, setNewLoopTitle] = useState("");
  const [newLoopKind, setNewLoopKind] = useState<ProactiveOpenLoopKind>("open_loop");
  const [newLoopCreating, setNewLoopCreating] = useState(false);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [snap, loopRes] = await Promise.all([
        api.getProactiveSnapshot(botId),
        api.listProactiveOpenLoops({ botId, limit: 200 }),
      ]);
      setSnapshot(snap);
      setLoops(loopRes.items);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : t("Failed to load Proactive Assistant state", "加载主动助手状态失败"),
      );
    } finally {
      setLoading(false);
    }
  }, [api, botId, t]);

  useBotvisRefreshEffect(loadData, undefined, { aggregateTypes: ["proactive"] });

  const patchConfig = async (
    patch: ProactiveAssistantConfigPatch & {
      readonly resetFeedbackCategory?: ProactiveCategory | "all";
    },
  ) => {
    setSaving(true);
    setError(null);
    try {
      const res = await api.updateProactiveConfig({ botId, ...patch });
      setSnapshot(res.snapshot);
      bumpBotvisEventVersion();
    } catch (err) {
      setError(err instanceof Error ? err.message : t("Failed to save setting", "保存设置失败"));
    } finally {
      setSaving(false);
    }
  };

  const handleAnalyze = async (deep: boolean) => {
    setAnalyzing(deep ? "deep" : "incremental");
    setError(null);
    setNotice(null);
    try {
      const res = await api.runProactiveAnalysis({
        botId,
        passKind: "manual",
        forceDeliver: true,
        deep,
        locale,
      });
      setSnapshot(res.snapshot);
      const loopRes = await api.listProactiveOpenLoops({ botId, limit: 200 });
      setLoops(loopRes.items);
      bumpBotvisEventVersion();
      if (res.deliveredChatCount + res.deliveredInboxCount === 0) {
        setNotice(
          t(
            "Analysis finished. Nothing urgent needs your attention right now.",
            "分析完成，目前没有需要打扰你的遗漏或风险。",
          ),
        );
      } else {
        setNotice(
          t(
            `Analysis finished: ${res.deliveredChatCount} chat briefing item(s), ${res.deliveredInboxCount} Inbox suggestion(s).`,
            `分析完成：已推送 ${res.deliveredChatCount} 条对话提醒，${res.deliveredInboxCount} 条收件箱建议。`,
          ),
        );
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : t("Analysis failed", "分析失败"));
    } finally {
      setAnalyzing(null);
    }
  };

  const handleCreateLoop = async () => {
    const title = newLoopTitle.trim();
    if (!title) return;
    setNewLoopCreating(true);
    setError(null);
    try {
      await api.createProactiveOpenLoop({
        botId,
        kind: newLoopKind,
        category: newLoopKind === "long_term_goal" ? "progress_followup" : "forgotten_followup",
        title,
        summary: title,
        userIntent: title,
        triggerType: "time_due",
      });
      setNewLoopTitle("");
      await loadData();
      bumpBotvisEventVersion();
    } catch (err) {
      setError(err instanceof Error ? err.message : t("Failed to create item", "创建失败"));
    } finally {
      setNewLoopCreating(false);
    }
  };

  const handleLoopAction = async (
    loopId: string,
    action: "complete" | "snooze" | "unsnooze" | "pause" | "dismiss" | "reopen",
  ) => {
    try {
      await api.updateProactiveOpenLoop(loopId, { action });
      await loadData();
      bumpBotvisEventVersion();
    } catch (err) {
      setError(err instanceof Error ? err.message : t("Update failed", "操作失败"));
    }
  };

  const handleDeleteLoop = async (loopId: string) => {
    try {
      await api.deleteProactiveOpenLoop(loopId);
      await loadData();
      bumpBotvisEventVersion();
    } catch (err) {
      setError(err instanceof Error ? err.message : t("Delete failed", "删除失败"));
    }
  };

  const handleClear = async () => {
    setSaving(true);
    setError(null);
    try {
      const res = await api.clearProactiveHistory({
        botId,
        keepConfig: true,
        keepLongTermGoals: false,
      });
      setSnapshot(res.snapshot);
      setLoops([]);
      setConfirmClear(false);
      setNotice(
        t(
          `Cleared ${res.deletedOpenLoops} open loops, ${res.deletedSuggestions} suggestions, and ${res.deletedRuns} analysis runs.`,
          `已清除 ${res.deletedOpenLoops} 条待跟进事项、${res.deletedSuggestions} 条建议和 ${res.deletedRuns} 条分析记录。`,
        ),
      );
      bumpBotvisEventVersion();
    } catch (err) {
      setError(err instanceof Error ? err.message : t("Clear failed", "清除失败"));
    } finally {
      setSaving(false);
    }
  };

  const filteredLoops = useMemo(() => filterProactiveOpenLoops(loops, loopTab), [loopTab, loops]);
  const feedbackByCat = useMemo(
    () => new Map((snapshot?.feedbackStats ?? []).map((s) => [s.category, s] as const)),
    [snapshot?.feedbackStats],
  );

  if (loading && !snapshot) {
    return (
      <div className="py-10 text-center text-xs text-muted-foreground">
        {t("Loading Proactive Assistant...", "正在加载主动助手...")}
      </div>
    );
  }

  const config = snapshot?.config;
  const stats = snapshot?.stats;
  if (!config || !stats) return null;

  return (
    <div className="space-y-4 text-xs" data-botvis-proactive-tab="">
      {error ? (
        <div className="rounded-lg border border-destructive/30 bg-destructive/8 px-3 py-2 text-destructive-foreground">
          {error}
        </div>
      ) : null}
      {notice ? (
        <div className="rounded-lg border border-emerald-500/25 bg-emerald-500/8 px-3 py-2 text-emerald-700 dark:text-emerald-300">
          {notice}
        </div>
      ) : null}

      {/* Section 1: Overview & Controls */}
      <section className="workspace-card space-y-3 p-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1">
            <div className="flex items-center gap-2 text-sm font-semibold text-foreground">
              <SparklesIcon className="size-4 text-primary" />
              <span>{t("Proactive Assistant", "主动助手")}</span>
              <Badge variant={config.enabled ? "default" : "secondary"} size="sm">
                {config.enabled ? t("Active", "已开启") : t("Paused", "已关闭")}
              </Badge>
            </div>
            <p className="max-w-xl text-muted-foreground">
              {t(
                "Continuously tracks unfinished commitments, stalled tasks, risks, repeated workflows, and cross-project opportunities inside authorized scope. Proactive discovery, cautious notifications, confirm before acting.",
                "在授权范围内持续识别遗忘事项、停滞任务、潜在风险、重复流程与跨项目机会。坚持：主动发现，谨慎提醒，确认后执行。",
              )}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Switch
              checked={config.enabled}
              disabled={saving}
              onCheckedChange={(checked) =>
                void patchConfig({ enabled: checked, onboardingCompleted: true })
              }
            />
            <Button
              type="button"
              size="xs"
              variant="default"
              disabled={analyzing !== null}
              onClick={() => void handleAnalyze(false)}
            >
              <RefreshCwIcon
                className={`size-3 ${analyzing === "incremental" ? "animate-spin" : ""}`}
              />
              {t("Analyze now", "立即分析")}
            </Button>
            <Button
              type="button"
              size="xs"
              variant="outline"
              disabled={analyzing !== null}
              onClick={() => void handleAnalyze(true)}
            >
              <SparklesIcon className="size-3" />
              {t("Deep pass", "深度分析")}
            </Button>
            {confirmClear ? (
              <div className="flex items-center gap-1">
                <Button
                  type="button"
                  size="xs"
                  variant="destructive"
                  disabled={saving}
                  onClick={() => void handleClear()}
                >
                  {t("Confirm clear", "确认清除")}
                </Button>
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  onClick={() => setConfirmClear(false)}
                >
                  {t("Cancel", "取消")}
                </Button>
              </div>
            ) : (
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={saving}
                onClick={() => setConfirmClear(true)}
              >
                <Trash2Icon className="size-3" />
                {t("Clear history", "清除记录")}
              </Button>
            )}
          </div>
        </div>

        <div className="grid grid-cols-2 gap-2 pt-1 sm:grid-cols-4">
          <div className="rounded-lg border border-border/70 bg-background/60 p-2.5">
            <div className="text-[11px] text-muted-foreground">{t("Open Loops", "待跟进事项")}</div>
            <div className="mt-0.5 text-base font-semibold tabular-nums text-foreground">
              {stats.activeOpenLoopsCount}
            </div>
          </div>
          <div className="rounded-lg border border-border/70 bg-background/60 p-2.5">
            <div className="text-[11px] text-muted-foreground">
              {t("Long-Term Goals", "长期目标")}
            </div>
            <div className="mt-0.5 text-base font-semibold tabular-nums text-foreground">
              {stats.longTermGoalsCount}
            </div>
          </div>
          <div className="rounded-lg border border-border/70 bg-background/60 p-2.5">
            <div className="text-[11px] text-muted-foreground">
              {t("Today Reminders", "今日提醒")}
            </div>
            <div className="mt-0.5 text-base font-semibold tabular-nums text-foreground">
              {stats.todayDeliveredChatCount} / {config.dailyMessageLimit}
            </div>
          </div>
          <div className="rounded-lg border border-border/70 bg-background/60 p-2.5">
            <div className="text-[11px] text-muted-foreground">
              {t("Estimated Tokens", "累计估算 Token")}
            </div>
            <div className="mt-0.5 text-base font-semibold tabular-nums text-foreground">
              {stats.totalEstimatedTokens}
            </div>
          </div>
        </div>
      </section>

      {/* Section 2: Open Loops & Long-Term Goals */}
      <section className="workspace-card space-y-3 p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-[13px] font-semibold text-foreground">
            {t("Open Loops & Long-Term Goals", "待跟进事项与长期目标")}
          </h3>
          <div className="flex flex-wrap gap-1">
            {(
              [
                ["active", "Active", "待跟进"],
                ["goals", "Goals", "长期目标"],
                ["snoozed", "Snoozed/Paused", "已推迟/搁置"],
                ["closed", "Closed", "已关闭"],
              ] as const
            ).map(([id, en, zh]) => (
              <Button
                key={id}
                type="button"
                size="xs"
                variant={loopTab === id ? "default" : "outline"}
                onClick={() => setLoopTab(id)}
              >
                {t(en, zh)}
              </Button>
            ))}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Input
            size="sm"
            className="min-w-52 flex-1"
            value={newLoopTitle}
            onChange={(e) => setNewLoopTitle(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                e.preventDefault();
                void handleCreateLoop();
              }
            }}
            placeholder={
              newLoopKind === "long_term_goal"
                ? t("Add a long-term goal to track...", "添加一个需要持续跟进的长期目标...")
                : t("Add a follow-up item manually...", "手动添加一条待跟进事项...")
            }
          />
          <Button
            type="button"
            size="xs"
            variant={newLoopKind === "long_term_goal" ? "secondary" : "outline"}
            onClick={() =>
              setNewLoopKind((prev) => (prev === "open_loop" ? "long_term_goal" : "open_loop"))
            }
          >
            {newLoopKind === "long_term_goal"
              ? t("Type: Goal", "类型：长期目标")
              : t("Type: Follow-up", "类型：待跟进")}
          </Button>
          <Button
            type="button"
            size="xs"
            variant="default"
            disabled={newLoopCreating || !newLoopTitle.trim()}
            onClick={() => void handleCreateLoop()}
          >
            <PlusIcon className="size-3" />
            {t("Add", "添加")}
          </Button>
        </div>

        {filteredLoops.length === 0 ? (
          <div className="rounded-lg border border-dashed border-border/80 px-3 py-6 text-center text-muted-foreground">
            {t("No items in this view.", "当前分组暂无事项。")}
          </div>
        ) : (
          <div className="space-y-2">
            {filteredLoops.map((loop) => {
              const cat = PROACTIVE_CATEGORY_LABELS[loop.category];
              return (
                <div
                  key={loop.id}
                  className="flex flex-wrap items-start justify-between gap-2 rounded-lg border border-border/70 bg-background/60 p-2.5"
                >
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-medium text-foreground">{loop.title}</span>
                      <Badge variant="outline" size="sm">
                        {t(cat[0], cat[1])}
                      </Badge>
                      {loop.kind === "long_term_goal" ? (
                        <Badge variant="secondary" size="sm">
                          {t("Goal", "长期目标")}
                        </Badge>
                      ) : null}
                      <span className="text-[11px] text-muted-foreground tabular-nums">
                        {Math.round(loop.confidence * 100)}%
                      </span>
                    </div>
                    {loop.summary && loop.summary !== loop.title ? (
                      <p className="line-clamp-2 text-[11px] text-muted-foreground">
                        {loop.summary}
                      </p>
                    ) : null}
                    <div className="flex flex-wrap gap-x-3 gap-y-0.5 text-[11px] text-muted-foreground">
                      {loop.dueAt ? (
                        <span>
                          {t("Due: ", "目标时间：")}
                          {new Date(loop.dueAt).toLocaleDateString()}
                        </span>
                      ) : null}
                      {loop.triggerCondition?.description ? (
                        <span>
                          {t("Trigger: ", "触发条件：")}
                          {loop.triggerCondition.description}
                        </span>
                      ) : null}
                      {loop.snoozedUntil ? (
                        <span>
                          {t("Snoozed until: ", "推迟至：")}
                          {new Date(loop.snoozedUntil).toLocaleString()}
                        </span>
                      ) : null}
                      {loop.resolutionNote ? <span>{loop.resolutionNote}</span> : null}
                    </div>
                  </div>
                  <div className="flex shrink-0 flex-wrap items-center gap-1">
                    {loop.status === "open" || loop.status === "reminded" ? (
                      <>
                        <Button
                          type="button"
                          size="xs"
                          variant="outline"
                          onClick={() => void handleLoopAction(loop.id, "complete")}
                        >
                          <CheckCircle2Icon className="size-3" />
                          {t("Done", "完成")}
                        </Button>
                        <Button
                          type="button"
                          size="xs"
                          variant="ghost"
                          onClick={() => void handleLoopAction(loop.id, "snooze")}
                        >
                          <ClockIcon className="size-3" />
                          {t("Snooze", "推迟")}
                        </Button>
                        <Button
                          type="button"
                          size="xs"
                          variant="ghost"
                          onClick={() => void handleLoopAction(loop.id, "pause")}
                        >
                          <PauseCircleIcon className="size-3" />
                          {t("Pause", "搁置")}
                        </Button>
                      </>
                    ) : loop.status === "snoozed" ? (
                      <Button
                        type="button"
                        size="xs"
                        variant="outline"
                        onClick={() => void handleLoopAction(loop.id, "unsnooze")}
                      >
                        <PlayIcon className="size-3" />
                        {t("Unsnooze", "取消推迟")}
                      </Button>
                    ) : (
                      <Button
                        type="button"
                        size="xs"
                        variant="outline"
                        onClick={() => void handleLoopAction(loop.id, "reopen")}
                      >
                        <RotateCcwIcon className="size-3" />
                        {t("Reopen", "重新开启")}
                      </Button>
                    )}
                    <Button
                      type="button"
                      size="icon-xs"
                      variant="ghost"
                      aria-label={t("Delete item", "删除事项")}
                      onClick={() => void handleDeleteLoop(loop.id)}
                    >
                      <Trash2Icon className="size-3 text-muted-foreground" />
                    </Button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Section 3: Strategy, Privacy & Model Settings */}
      <section className="workspace-card space-y-4 p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-[13px] font-semibold text-foreground">
            {t("Strategy, Privacy & Feedback Learning", "主动策略、隐私边界与偏好学习")}
          </h3>
          <Button
            type="button"
            size="xs"
            variant="ghost"
            disabled={saving}
            onClick={() => void patchConfig({ resetFeedbackCategory: "all" })}
          >
            <RotateCcwIcon className="size-3" />
            {t("Reset learned weights", "重置学习权重")}
          </Button>
        </div>

        <div className="grid gap-2 sm:grid-cols-3">
          {PROACTIVE_LEVEL_OPTIONS.map((opt) => {
            const active = config.proactivityLevel === opt.value;
            return (
              <button
                key={opt.value}
                type="button"
                disabled={saving}
                onClick={() => void patchConfig({ proactivityLevel: opt.value })}
                className={`cursor-pointer rounded-lg border p-2.5 text-left transition-colors ${
                  active
                    ? "border-primary/60 bg-primary/6"
                    : "border-border/70 bg-background/50 hover:bg-accent/40"
                }`}
              >
                <div className="font-semibold text-foreground">{t(opt.labelEn, opt.labelZh)}</div>
                <div className="mt-0.5 text-[11px] text-muted-foreground">
                  {t(opt.descEn, opt.descZh)}
                </div>
              </button>
            );
          })}
        </div>

        <div className="space-y-2 border-t border-border/60 pt-3">
          {PROACTIVE_CATEGORIES.map((category) => {
            const label = PROACTIVE_CATEGORY_LABELS[category];
            const desc = PROACTIVE_CATEGORY_DESCRIPTIONS[category];
            const stat = feedbackByCat.get(category);
            return (
              <div
                key={category}
                className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-border/60 bg-background/40 px-3 py-2"
              >
                <div className="min-w-0 flex-1 space-y-0.5">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="font-medium text-foreground">{t(label[0], label[1])}</span>
                    {category === "personal_care" ? (
                      <Badge variant="outline" size="sm">
                        {t("Opt-in", "需主动开启")}
                      </Badge>
                    ) : null}
                    {stat ? (
                      <Badge variant={stat.muted ? "destructive" : "secondary"} size="sm">
                        {formatFeedbackWeightLabel(stat, isZh)}
                      </Badge>
                    ) : null}
                  </div>
                  <div className="text-[11px] text-muted-foreground">{t(desc[0], desc[1])}</div>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  {stat?.muted ? (
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      onClick={() => void patchConfig({ resetFeedbackCategory: category })}
                    >
                      <BellOffIcon className="size-3" />
                      {t("Unmute", "恢复提醒")}
                    </Button>
                  ) : null}
                  <Switch
                    size="sm"
                    checked={config.categories[category]}
                    disabled={saving}
                    onCheckedChange={(checked) =>
                      void patchConfig({ categories: { [category]: checked } })
                    }
                  />
                </div>
              </div>
            );
          })}
        </div>

        <div className="grid gap-3 border-t border-border/60 pt-3 sm:grid-cols-2">
          <div className="space-y-1.5">
            <span className="font-medium text-foreground">
              {t("Daily chat reminder limit", "每日对话提醒上限")}
            </span>
            <div className="flex items-center gap-2">
              <Input
                type="number"
                size="sm"
                min={1}
                max={10}
                className="w-24"
                value={config.dailyMessageLimit}
                onChange={(e) => {
                  const val = Math.max(1, Math.min(10, Math.round(Number(e.target.value) || 3)));
                  void patchConfig({ dailyMessageLimit: val });
                }}
              />
              <span className="text-[11px] text-muted-foreground">
                {t("Overflow goes to Decision Inbox", "超出上限将自动归入收件箱")}
              </span>
            </div>
          </div>

          <div className="flex items-center justify-between gap-3">
            <div>
              <div className="font-medium text-foreground">
                {t("Desktop notifications", "高优先级桌面通知")}
              </div>
              <div className="text-[11px] text-muted-foreground">
                {t("Urgent risks and important omissions only.", "仅针对紧急风险与高优遗漏触发。")}
              </div>
            </div>
            <Switch
              size="sm"
              checked={config.desktopNotifications}
              disabled={saving}
              onCheckedChange={(checked) => void patchConfig({ desktopNotifications: checked })}
            />
          </div>

          <div className="space-y-1.5 sm:col-span-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <span className="font-medium text-foreground">
                  {t("Quiet hours", "免打扰时间")}
                </span>
                <span className="ml-2 text-[11px] text-muted-foreground">
                  {formatQuietHoursSummary(config.quietHours, isZh)}
                </span>
              </div>
              <Switch
                size="sm"
                checked={config.quietHours.enabled}
                disabled={saving}
                onCheckedChange={(checked) =>
                  void patchConfig({ quietHours: { enabled: checked } })
                }
              />
            </div>
            {config.quietHours.enabled ? (
              <div className="flex flex-wrap items-center gap-2">
                <Input
                  type="time"
                  size="sm"
                  className="w-32"
                  value={config.quietHours.start}
                  onChange={(e) => void patchConfig({ quietHours: { start: e.target.value } })}
                />
                <span className="text-muted-foreground">-</span>
                <Input
                  type="time"
                  size="sm"
                  className="w-32"
                  value={config.quietHours.end}
                  onChange={(e) => void patchConfig({ quietHours: { end: e.target.value } })}
                />
                <span className="text-[11px] text-muted-foreground">
                  {t(
                    "Queued items flush when quiet hours end.",
                    "免打扰期间的提醒将在结束后合并发送。",
                  )}
                </span>
              </div>
            ) : null}
          </div>

          <div className="space-y-1.5">
            <span className="font-medium text-foreground">
              {t("Routine analysis model", "日常提取模型（建议低成本）")}
            </span>
            <ScheduleExecutorPicker
              value={modelSpecToSelection(config.routineModel)}
              onChange={(sel) => void patchConfig({ routineModel: selectionToModelSpec(sel) })}
              triggerAriaLabel={t("Select routine proactive model", "选择日常提取模型")}
              systemDefaultDescription={t(
                "Follows Bot/system default model:",
                "默认跟随 Bot 或系统模型：",
              )}
            />
          </div>

          <div className="space-y-1.5">
            <span className="font-medium text-foreground">
              {t("Daily deep analysis model", "每日深度分析模型")}
            </span>
            <ScheduleExecutorPicker
              value={modelSpecToSelection(config.deepModel)}
              onChange={(sel) => void patchConfig({ deepModel: selectionToModelSpec(sel) })}
              triggerAriaLabel={t("Select deep proactive model", "选择深度分析模型")}
              systemDefaultDescription={t(
                "Follows routine/system default model:",
                "默认跟随日常或系统模型：",
              )}
            />
          </div>
        </div>
      </section>

      {/* Section 4: Transparency & Cost Ledger */}
      <section className="workspace-card space-y-2.5 p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-[13px] font-semibold text-foreground">
            {t("Analysis Log & Cost Transparency", "分析日志与消耗透明")}
          </h3>
          <span className="text-[11px] text-muted-foreground">
            {t(
              `${stats.totalRunsCount} total runs · ${stats.totalEstimatedTokens} est. tokens`,
              `共 ${stats.totalRunsCount} 次分析 · 累计估算 ${stats.totalEstimatedTokens} tokens`,
            )}
          </span>
        </div>

        {snapshot.recentRuns.length === 0 ? (
          <div className="rounded-lg border border-dashed border-border/80 px-3 py-5 text-center text-muted-foreground">
            {t("No proactive analysis runs yet.", "暂无分析记录。")}
          </div>
        ) : (
          <div className="space-y-1.5">
            {snapshot.recentRuns.slice(0, 12).map((run) => {
              const passLabel = PROACTIVE_PASS_LABELS[run.passKind] ?? [run.passKind, run.passKind];
              return (
                <div
                  key={run.id}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border/60 bg-background/40 px-2.5 py-1.5 text-[11px]"
                >
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Badge
                      variant={
                        run.status === "completed"
                          ? "secondary"
                          : run.status === "failed"
                            ? "destructive"
                            : "outline"
                      }
                      size="sm"
                    >
                      {run.status}
                    </Badge>
                    <span className="font-medium text-foreground">
                      {t(passLabel[0], passLabel[1])}
                    </span>
                    <span className="text-muted-foreground">
                      {run.modelLabel || t("Local rules", "本地规则")}
                    </span>
                    {run.skipReason ? (
                      <span className="text-muted-foreground">({run.skipReason})</span>
                    ) : null}
                  </div>
                  <div className="flex flex-wrap items-center gap-3 text-muted-foreground tabular-nums">
                    <span>
                      {t(`${run.scannedMessages} msgs`, `扫描 ${run.scannedMessages} 条`)}
                    </span>
                    <span>
                      {t(`${run.deliveredCount} delivered`, `触达 ${run.deliveredCount} 项`)}
                    </span>
                    <span>{run.estimatedTokens} tok</span>
                    <span>{formatRelativeTime(run.startedAt)}</span>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
