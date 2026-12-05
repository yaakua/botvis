import { useCallback, useMemo, useState } from "react";
import {
  CalendarClockIcon,
  ExternalLinkIcon,
  PlayIcon,
  PlusIcon,
  RefreshCwIcon,
} from "lucide-react";
import type {
  ConversationScope,
  ProjectInstance,
  Schedule,
  ScheduleConcurrencyPolicy,
  ScheduleMisfirePolicy,
  ScheduleOccurrence,
  ScheduleOccurrenceStatus,
  ScheduleProjectScopeMode,
} from "@botvis/contracts";

import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/components/ui/select";
import { Switch } from "~/components/ui/switch";
import { Textarea } from "~/components/ui/textarea";

import type { BotRosterItem } from "../api.ts";
import { BotvisShell } from "../components/BotvisShell.tsx";
import { OccurrenceStatusBadge } from "../components/StatusBadges.tsx";
import {
  bumpBotvisEventVersion,
  openBotvisTaskDrawer,
  useBotvisApi,
  useBotvisRefreshEffect,
} from "../context/BotvisContext.tsx";
import { useBotvisText } from "../i18n.ts";
import { formatRelativeTime, formatShortTimestamp } from "../sorting.ts";

function occurrenceDotClass(status: ScheduleOccurrenceStatus): string {
  switch (status) {
    case "completed":
      return "bg-emerald-600 dark:bg-emerald-500";
    case "running":
      return "bg-foreground";
    case "failed":
      return "bg-[#E54826] dark:bg-[#FF5A36]";
    case "pending":
      return "bg-amber-500 dark:bg-amber-400";
    default:
      return "bg-muted-foreground/45";
  }
}

export function BotvisSchedulesContent({ embedded = true }: { readonly embedded?: boolean }) {
  const api = useBotvisApi();
  const t = useBotvisText();

  const [schedules, setSchedules] = useState<Schedule[]>([]);
  const [projects, setProjects] = useState<ProjectInstance[]>([]);
  const [bots, setBots] = useState<BotRosterItem[]>([]);
  const [selectedScheduleId, setSelectedScheduleId] = useState<string | null>(null);
  const [occurrences, setOccurrences] = useState<ScheduleOccurrence[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [showCreate, setShowCreate] = useState(false);
  const [name, setName] = useState("");
  const [promptTemplate, setPromptTemplate] = useState(
    "Check repository git status, failing tests, and report summary.",
  );
  const [cron, setCron] = useState("0 9 * * 1-5");
  const [timezone, setTimezone] = useState(
    () => new Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
  );
  const [botId, setBotId] = useState("");
  const [targetScope, setTargetScope] = useState<ConversationScope>("portfolio");
  const [projectScopeMode, setProjectScopeMode] = useState<ScheduleProjectScopeMode>("inherit_bot");
  const [inheritBotMemory, setInheritBotMemory] = useState(true);
  const [inheritBotSkills, setInheritBotSkills] = useState(true);
  const [selectedProjectIds, setSelectedProjectIds] = useState<string[]>([]);
  const [concurrencyPolicy, setConcurrencyPolicy] = useState<ScheduleConcurrencyPolicy>("skip");
  const [misfirePolicy, setMisfirePolicy] = useState<ScheduleMisfirePolicy>("run_once");
  const [maxActiveOccurrences, setMaxActiveOccurrences] = useState(1);

  const loadSchedules = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [scheduleList, projectList, botList] = await Promise.all([
        api.listSchedules().catch(() => [] as Schedule[]),
        api.searchProjects().catch(() => [] as ProjectInstance[]),
        api.listBots().catch(() => [] as BotRosterItem[]),
      ]);
      setSchedules(scheduleList);
      setProjects(projectList);
      setBots(botList);
      setBotId((prev) =>
        prev && botList.some((b) => b.id === prev) ? prev : (botList[0]?.id ?? ""),
      );
      setSelectedScheduleId((prev) =>
        prev && scheduleList.some((s) => s.id === prev) ? prev : (scheduleList[0]?.id ?? null),
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load schedules");
    } finally {
      setLoading(false);
    }
  }, [api]);

  useBotvisRefreshEffect(loadSchedules);

  const loadOccurrences = useCallback(async () => {
    if (!selectedScheduleId) {
      setOccurrences([]);
      return;
    }
    try {
      const list = await api.listScheduleOccurrences(selectedScheduleId);
      setOccurrences(list);
    } catch {
      setOccurrences([]);
    }
  }, [api, selectedScheduleId]);

  useBotvisRefreshEffect(loadOccurrences);

  const botNameById = useMemo(() => {
    const map = new Map<string, string>();
    for (const bot of bots) {
      map.set(bot.id, bot.name);
    }
    return map;
  }, [bots]);

  const handleCreateSchedule = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!name.trim() || !cron.trim() || !promptTemplate.trim() || !botId) return;
    setBusyKey("create");
    setError(null);
    try {
      const created = await api.createSchedule({
        name: name.trim(),
        promptTemplate: promptTemplate.trim(),
        cron: cron.trim(),
        timezone: timezone.trim() || "UTC",
        botId,
        targetScope,
        projectScopeMode,
        targetProjectIds: projectScopeMode === "explicit" ? selectedProjectIds : [],
        inheritBotMemory,
        inheritBotSkills,
        concurrencyPolicy,
        misfirePolicy,
        maxActiveOccurrences: Math.max(1, Math.trunc(maxActiveOccurrences)),
        enabled: true,
      });
      setName("");
      setShowCreate(false);
      setSelectedScheduleId(created.id);
      bumpBotvisEventVersion();
      await loadSchedules();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to create schedule");
    } finally {
      setBusyKey(null);
    }
  };

  const handleToggleEnabled = async (schedule: Schedule) => {
    setBusyKey(`toggle:${schedule.id}`);
    setError(null);
    try {
      await api.updateSchedule(schedule.id, { enabled: !schedule.enabled });
      bumpBotvisEventVersion();
      await loadSchedules();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to toggle schedule");
    } finally {
      setBusyKey(null);
    }
  };

  const handleTriggerNow = async (scheduleId: string) => {
    setBusyKey(`trigger:${scheduleId}`);
    setError(null);
    try {
      const res = await api.triggerSchedule(scheduleId);
      setSelectedScheduleId(scheduleId);
      bumpBotvisEventVersion();
      await loadSchedules();
      await loadOccurrences();
      if (res.occurrence?.rootTaskId) {
        openBotvisTaskDrawer(res.occurrence.rootTaskId);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to trigger schedule");
    } finally {
      setBusyKey(null);
    }
  };

  const toggleProjectTarget = (projectId: string) => {
    setSelectedProjectIds((prev) =>
      prev.includes(projectId) ? prev.filter((id) => id !== projectId) : [...prev, projectId],
    );
  };

  const selectedSchedule = schedules.find((s) => s.id === selectedScheduleId) ?? null;

  const formatScopeMode = (mode: ScheduleProjectScopeMode): string => {
    switch (mode) {
      case "inherit_bot":
        return t("Inherit bot scope", "继承 Bot 范围");
      case "filter":
        return t("Filter match", "条件筛选");
      case "explicit":
        return t("Explicit projects", "指定项目");
    }
  };

  const formatConcurrency = (policy: ScheduleConcurrencyPolicy): string => {
    switch (policy) {
      case "skip":
        return t("Skip overlap", "跳过重叠");
      case "queue":
        return t("Queue", "排队执行");
      case "allow":
        return t("Allow parallel", "允许并行");
    }
  };

  const formatMisfire = (policy: ScheduleMisfirePolicy): string => {
    switch (policy) {
      case "run_once":
        return t("Run once", "补跑一次");
      case "skip":
        return t("Skip", "跳过");
      case "catch_up":
        return t("Catch up", "逐次补跑");
    }
  };

  const selectedBotLabel = useMemo(() => {
    const bot = bots.find((b) => b.id === botId);
    if (!bot) return t("Create a Bot first", "请先创建一个 Bot");
    const roleLabel = bot.customRoleLabel ?? bot.role;
    return roleLabel ? `${bot.name} (${roleLabel})` : bot.name;
  }, [botId, bots, t]);

  const headerActions = (
    <div className="flex items-center gap-1.5">
      <Button size="xs" variant="outline" onClick={() => setShowCreate((prev) => !prev)}>
        <PlusIcon className="size-3.5" />
        {t("New Schedule", "新建定时任务")}
      </Button>
      <Button size="xs" variant="ghost" disabled={loading} onClick={() => void loadSchedules()}>
        <RefreshCwIcon className="size-3.5" />
        {t("Refresh", "刷新")}
      </Button>
    </div>
  );

  const body = (
    <div className="mx-auto flex max-w-7xl flex-col gap-3.5">
      {embedded ? (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold text-foreground">
              {t("Bot Schedules", "定时任务")}
            </h2>
            <p className="text-xs text-muted-foreground">
              {t(
                "Manage recurring Cron schedules across all Bots.",
                "集中管理所有 Bot 的 Cron 定时任务与执行记录。",
              )}
            </p>
          </div>
          {headerActions}
        </div>
      ) : null}
      {error ? (
        <div className="rounded-lg border border-destructive/30 bg-destructive/8 px-3 py-2 text-xs text-destructive-foreground">
          {error}
        </div>
      ) : null}

      {/* Structured New Schedule Form */}
      {showCreate ? (
        <form
          onSubmit={(e) => void handleCreateSchedule(e)}
          className="overflow-hidden rounded-lg border border-border bg-card text-xs"
        >
          <div className="flex items-center justify-between border-b border-border px-4 py-2.5">
            <div className="flex items-center gap-2">
              <CalendarClockIcon className="size-3.5 text-muted-foreground" />
              <span className="font-semibold text-foreground">
                {t("Create Recurring Schedule", "新建定时任务")}
              </span>
            </div>
            <span className="font-mono text-[11px] text-muted-foreground">
              {t("Cron-driven workflow", "基于 Cron 定时触发")}
            </span>
          </div>

          <div className="grid gap-3 bg-background p-4 sm:grid-cols-2">
            <label className="space-y-1">
              <span className="text-[11px] font-medium text-foreground">
                {t("Schedule Name", "任务名称")}
              </span>
              <Input
                size="compact"
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder={t("Morning Portfolio Health Check", "每日项目健康巡检")}
              />
            </label>

            <div className="space-y-1">
              <span className="block text-[11px] font-medium text-foreground">
                {t("Target Bot", "执行 Bot")}
              </span>
              <Select
                value={botId}
                onValueChange={(value) => {
                  if (value !== null) setBotId(value);
                }}
              >
                <SelectTrigger size="compact" aria-label={t("Target Bot", "执行 Bot")}>
                  <SelectValue>{selectedBotLabel}</SelectValue>
                </SelectTrigger>
                <SelectPopup align="start" alignItemWithTrigger={false}>
                  {bots.length === 0 ? (
                    <SelectItem hideIndicator value="" disabled>
                      {t("Create a Bot first", "请先创建一个 Bot")}
                    </SelectItem>
                  ) : (
                    bots.map((bot) => (
                      <SelectItem hideIndicator key={bot.id} value={bot.id}>
                        {bot.name}
                        {bot.customRoleLabel || bot.role
                          ? ` (${bot.customRoleLabel ?? bot.role})`
                          : ""}
                      </SelectItem>
                    ))
                  )}
                </SelectPopup>
              </Select>
            </div>

            <label className="space-y-1">
              <span className="text-[11px] font-medium text-foreground">
                {t("Cron Expression", "Cron 表达式")}
              </span>
              <Input
                size="compact"
                font="mono"
                required
                value={cron}
                onChange={(e) => setCron(e.target.value)}
                placeholder="0 9 * * 1-5"
              />
            </label>

            <label className="space-y-1">
              <span className="text-[11px] font-medium text-foreground">
                {t("Timezone", "时区")}
              </span>
              <Input
                size="compact"
                font="mono"
                required
                value={timezone}
                onChange={(e) => setTimezone(e.target.value)}
                placeholder="Asia/Shanghai or UTC"
              />
            </label>

            <div className="space-y-1">
              <span className="block text-[11px] font-medium text-foreground">
                {t("Project Scope Mode", "项目范围策略")}
              </span>
              <Select
                value={projectScopeMode}
                onValueChange={(value) => {
                  if (!value) return;
                  const next = value as ScheduleProjectScopeMode;
                  setProjectScopeMode(next);
                  setTargetScope(next === "explicit" ? "project" : "portfolio");
                }}
              >
                <SelectTrigger size="compact" aria-label={t("Project Scope Mode", "项目范围策略")}>
                  <SelectValue>{formatScopeMode(projectScopeMode)}</SelectValue>
                </SelectTrigger>
                <SelectPopup align="start" alignItemWithTrigger={false}>
                  <SelectItem hideIndicator value="inherit_bot">
                    {formatScopeMode("inherit_bot")}
                  </SelectItem>
                  <SelectItem hideIndicator value="filter">
                    {formatScopeMode("filter")}
                  </SelectItem>
                  <SelectItem hideIndicator value="explicit">
                    {formatScopeMode("explicit")}
                  </SelectItem>
                </SelectPopup>
              </Select>
            </div>

            <div className="grid grid-cols-2 gap-2 self-end">
              <div className="flex h-7 items-center justify-between gap-2 rounded-md border border-border bg-card px-2.5">
                <span className="text-[11px] font-medium text-foreground">
                  {t("Inherit Memory", "继承记忆")}
                </span>
                <Switch
                  size="sm"
                  checked={inheritBotMemory}
                  onCheckedChange={setInheritBotMemory}
                />
              </div>
              <div className="flex h-7 items-center justify-between gap-2 rounded-md border border-border bg-card px-2.5">
                <span className="text-[11px] font-medium text-foreground">
                  {t("Inherit Skills", "继承技能")}
                </span>
                <Switch
                  size="sm"
                  checked={inheritBotSkills}
                  onCheckedChange={setInheritBotSkills}
                />
              </div>
            </div>

            <div className="grid grid-cols-3 gap-2 sm:col-span-2">
              <div className="space-y-1">
                <span className="block text-[11px] font-medium text-foreground">
                  {t("Concurrency", "并发策略")}
                </span>
                <Select
                  value={concurrencyPolicy}
                  onValueChange={(value) => {
                    if (value) setConcurrencyPolicy(value as ScheduleConcurrencyPolicy);
                  }}
                >
                  <SelectTrigger size="compact" aria-label={t("Concurrency", "并发策略")}>
                    <SelectValue>{formatConcurrency(concurrencyPolicy)}</SelectValue>
                  </SelectTrigger>
                  <SelectPopup align="start" alignItemWithTrigger={false}>
                    <SelectItem hideIndicator value="skip">
                      {formatConcurrency("skip")}
                    </SelectItem>
                    <SelectItem hideIndicator value="queue">
                      {formatConcurrency("queue")}
                    </SelectItem>
                    <SelectItem hideIndicator value="allow">
                      {formatConcurrency("allow")}
                    </SelectItem>
                  </SelectPopup>
                </Select>
              </div>

              <div className="space-y-1">
                <span className="block text-[11px] font-medium text-foreground">
                  {t("Misfire Policy", "错峰补跑")}
                </span>
                <Select
                  value={misfirePolicy}
                  onValueChange={(value) => {
                    if (value) setMisfirePolicy(value as ScheduleMisfirePolicy);
                  }}
                >
                  <SelectTrigger size="compact" aria-label={t("Misfire Policy", "错峰补跑")}>
                    <SelectValue>{formatMisfire(misfirePolicy)}</SelectValue>
                  </SelectTrigger>
                  <SelectPopup align="start" alignItemWithTrigger={false}>
                    <SelectItem hideIndicator value="run_once">
                      {formatMisfire("run_once")}
                    </SelectItem>
                    <SelectItem hideIndicator value="skip">
                      {formatMisfire("skip")}
                    </SelectItem>
                    <SelectItem hideIndicator value="catch_up">
                      {formatMisfire("catch_up")}
                    </SelectItem>
                  </SelectPopup>
                </Select>
              </div>

              <label className="space-y-1">
                <span className="text-[11px] font-medium text-foreground">
                  {t("Max Active", "最大并发数")}
                </span>
                <Input
                  size="compact"
                  type="number"
                  min={1}
                  max={10}
                  value={String(maxActiveOccurrences)}
                  onChange={(e) => setMaxActiveOccurrences(Number(e.target.value) || 1)}
                />
              </label>
            </div>

            <label className="space-y-1 sm:col-span-2">
              <span className="text-[11px] font-medium text-foreground">
                {t("Prompt Template", "执行指令模板")}
              </span>
              <Textarea
                size="sm"
                rows={2}
                required
                value={promptTemplate}
                onChange={(e) => setPromptTemplate(e.target.value)}
              />
            </label>

            {projects.length > 0 ? (
              <div className="space-y-1.5 sm:col-span-2">
                <div className="flex items-center justify-between text-[11px]">
                  <span className="font-medium text-foreground">
                    {t("Target Projects", "目标项目")}
                  </span>
                  <span className="font-mono tabular-nums text-muted-foreground">
                    {t(
                      `${selectedProjectIds.length} selected`,
                      `已选 ${selectedProjectIds.length} 项`,
                    )}
                  </span>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {projects.map((project) => {
                    const checked = selectedProjectIds.includes(project.id);
                    return (
                      <Button
                        key={project.id}
                        type="button"
                        size="xs"
                        variant={checked ? "default" : "outline"}
                        onClick={() => toggleProjectTarget(project.id)}
                      >
                        {project.name}
                      </Button>
                    );
                  })}
                </div>
              </div>
            ) : null}

            <div className="flex items-center justify-end gap-1.5 border-t border-border pt-3 sm:col-span-2">
              <Button type="button" size="xs" variant="ghost" onClick={() => setShowCreate(false)}>
                {t("Cancel", "取消")}
              </Button>
              <Button type="submit" size="xs" disabled={busyKey === "create" || !botId}>
                {busyKey === "create"
                  ? t("Creating...", "创建中...")
                  : t("Create Schedule", "创建定时任务")}
              </Button>
            </div>
          </div>
        </form>
      ) : null}

      {/* Split Layout: Schedule List + Occurrence History Table */}
      <div className="grid overflow-hidden rounded-lg border border-border bg-background lg:grid-cols-[minmax(0,24rem)_minmax(0,1fr)]">
        {/* Left Pane: Hairline-Divided Schedule List */}
        <section
          aria-label={t("Schedule list", "定时任务列表")}
          className="border-b border-border lg:border-r lg:border-b-0"
        >
          <div className="flex items-center justify-between border-b border-border bg-card px-3.5 py-2 text-xs">
            <span className="font-medium text-foreground">
              {t("Configured Schedules", "已配置任务")}
            </span>
            <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
              {schedules.length}
            </span>
          </div>

          {schedules.length === 0 ? (
            <div className="px-4 py-14 text-center text-xs text-muted-foreground">
              {loading
                ? t("Loading schedules...", "正在加载定时任务...")
                : t(
                    "No schedules configured yet. Create one to run recurring workflows.",
                    "暂未配置定时任务。新建一个计划以自动执行例行工作流。",
                  )}
            </div>
          ) : (
            <div className="divide-y divide-border">
              {schedules.map((schedule) => {
                const selected = schedule.id === selectedScheduleId;
                const resolvedBot = botNameById.get(schedule.botId) ?? schedule.botId;
                return (
                  <div
                    key={schedule.id}
                    onClick={() => setSelectedScheduleId(schedule.id)}
                    className={`relative cursor-pointer space-y-2 px-3.5 py-3 text-xs transition-colors ${
                      selected ? "bg-muted/55" : "hover:bg-muted/30"
                    }`}
                  >
                    {selected ? (
                      <span aria-hidden className="absolute inset-y-0 left-0 w-0.5 bg-foreground" />
                    ) : null}

                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0 space-y-0.5">
                        <div className="flex items-center gap-2">
                          <span
                            className={`size-1.5 shrink-0 rounded-full ${
                              schedule.enabled
                                ? "bg-emerald-600 dark:bg-emerald-500"
                                : "bg-muted-foreground/45"
                            }`}
                          />
                          <span className="truncate text-[13px] font-medium text-foreground">
                            {schedule.name}
                          </span>
                        </div>
                        <div className="flex flex-wrap items-center gap-1.5 pl-3.5 font-mono text-[11px] text-muted-foreground">
                          <code className="rounded border border-border bg-card px-1.5 py-px text-foreground">
                            {schedule.cron}
                          </code>
                          <span>{schedule.timezone}</span>
                        </div>
                      </div>

                      <div
                        onClick={(e) => e.stopPropagation()}
                        className="flex shrink-0 items-center gap-2 pt-0.5"
                      >
                        <Switch
                          size="sm"
                          aria-label={
                            schedule.enabled
                              ? t("Pause schedule", "暂停定时任务")
                              : t("Enable schedule", "启用定时任务")
                          }
                          disabled={busyKey !== null}
                          checked={schedule.enabled}
                          onCheckedChange={() => void handleToggleEnabled(schedule)}
                        />
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 pl-3.5 text-[11px] text-muted-foreground">
                      <span className="truncate font-mono">
                        {resolvedBot} · {schedule.projectScopeMode ?? schedule.targetScope}
                      </span>
                      <div className="flex shrink-0 items-center gap-2">
                        <span className="font-mono tabular-nums">
                          {t("Next", "下次")} {formatRelativeTime(schedule.nextRunAt)}
                        </span>
                        <Button
                          size="xs"
                          variant="outline"
                          disabled={busyKey !== null}
                          onClick={(e) => {
                            e.stopPropagation();
                            void handleTriggerNow(schedule.id);
                          }}
                        >
                          <PlayIcon className="size-3" />
                          {busyKey === `trigger:${schedule.id}`
                            ? t("Running...", "执行中...")
                            : t("Run Now", "立即运行")}
                        </Button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>

        {/* Right Pane: Schedule Detail + Hairline Occurrence History Table */}
        <section
          aria-label={t("Occurrence history", "执行记录")}
          className="min-w-0 bg-background text-xs"
        >
          {!selectedSchedule ? (
            <div className="px-6 py-16 text-center text-muted-foreground">
              {t(
                "Select a schedule to inspect its policy and occurrence history.",
                "选择一个定时任务以查看策略详情与历史执行记录。",
              )}
            </div>
          ) : (
            <div className="flex flex-col">
              <div className="space-y-2.5 border-b border-border p-4">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0 space-y-1">
                    <div className="flex items-center gap-2">
                      <span
                        className={`size-2 shrink-0 rounded-full ${
                          selectedSchedule.enabled
                            ? "bg-emerald-600 dark:bg-emerald-500"
                            : "bg-muted-foreground/45"
                        }`}
                      />
                      <h3 className="text-[15px] font-semibold tracking-tight text-foreground">
                        {selectedSchedule.name}
                      </h3>
                      <span className="font-mono text-[11px] text-muted-foreground">
                        {selectedSchedule.enabled ? t("Enabled", "已启用") : t("Paused", "已暂停")}
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 font-mono text-[11px] text-muted-foreground">
                      <span className="text-foreground">{selectedSchedule.cron}</span>
                      <span>{selectedSchedule.timezone}</span>
                      <span>
                        {t("Bot", "Bot")}:{" "}
                        {botNameById.get(selectedSchedule.botId) ?? selectedSchedule.botId}
                      </span>
                      <span>
                        {t("Scope", "范围")}:{" "}
                        {selectedSchedule.projectScopeMode ?? selectedSchedule.targetScope}
                      </span>
                      <span className="tabular-nums">
                        {t("Projects", "项目")}: {selectedSchedule.targetProjectIds.length}
                      </span>
                    </div>
                  </div>

                  <div className="flex shrink-0 items-center gap-1.5">
                    <Button
                      size="xs"
                      variant="outline"
                      disabled={busyKey !== null}
                      onClick={() => void handleToggleEnabled(selectedSchedule)}
                    >
                      {selectedSchedule.enabled ? t("Pause", "暂停") : t("Enable", "启用")}
                    </Button>
                    <Button
                      size="xs"
                      disabled={busyKey !== null}
                      onClick={() => void handleTriggerNow(selectedSchedule.id)}
                    >
                      <PlayIcon className="size-3" />
                      {busyKey === `trigger:${selectedSchedule.id}`
                        ? t("Running...", "执行中...")
                        : t("Run Now", "立即运行")}
                    </Button>
                  </div>
                </div>

                <div className="rounded-md border border-border bg-card px-3 py-2 text-xs leading-relaxed text-foreground/90">
                  {selectedSchedule.promptTemplate}
                </div>

                <div className="flex flex-wrap items-center gap-x-4 gap-y-1 font-mono text-[11px] text-muted-foreground">
                  <span>
                    {t("concurrency", "并发")}: {selectedSchedule.concurrencyPolicy}
                  </span>
                  <span>
                    {t("misfire", "错峰")}: {selectedSchedule.misfirePolicy}
                  </span>
                  <span className="tabular-nums">
                    {t("next run", "下次触发")}: {formatRelativeTime(selectedSchedule.nextRunAt)}
                  </span>
                </div>
              </div>

              {/* Occurrence History Table */}
              <div className="flex items-center justify-between border-b border-border bg-card px-4 py-2">
                <span className="font-medium text-foreground">
                  {t("Occurrence History", "历史执行记录")}
                </span>
                <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
                  {occurrences.length}
                </span>
              </div>

              {occurrences.length === 0 ? (
                <div className="px-4 py-12 text-center text-muted-foreground">
                  {t(
                    "No occurrences recorded yet. Click Run Now to execute immediately.",
                    "暂无执行记录。点击「立即运行」可手动触发一次执行。",
                  )}
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full border-collapse text-left text-xs">
                    <thead>
                      <tr className="border-b border-border bg-card/50 text-[11px] text-muted-foreground">
                        <th className="py-2 pr-3 pl-4 font-medium">{t("Status", "状态")}</th>
                        <th className="py-2 pr-3 font-medium">{t("Key", "去重键")}</th>
                        <th className="py-2 pr-3 font-medium">{t("Scheduled", "计划时间")}</th>
                        <th className="py-2 pr-3 font-medium">{t("Completed", "完成时间")}</th>
                        <th className="py-2 pr-4 text-right font-medium">
                          {t("Task", "关联任务")}
                        </th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border">
                      {occurrences.map((occ) => (
                        <tr key={occ.id} className="transition-colors hover:bg-muted/25">
                          <td className="whitespace-nowrap py-2.5 pr-3 pl-4">
                            <div className="flex items-center gap-2">
                              <span
                                className={`size-1.5 shrink-0 rounded-full ${occurrenceDotClass(occ.status)}`}
                              />
                              <OccurrenceStatusBadge status={occ.status} />
                            </div>
                          </td>
                          <td className="max-w-52 py-2.5 pr-3">
                            <div className="truncate font-mono text-[11px] text-foreground">
                              {occ.dedupeKey}
                            </div>
                            {occ.error ? (
                              <div className="mt-0.5 truncate text-[11px] text-destructive-foreground">
                                {occ.error}
                              </div>
                            ) : null}
                          </td>
                          <td className="whitespace-nowrap py-2.5 pr-3 font-mono text-[11px] tabular-nums text-muted-foreground">
                            {formatShortTimestamp(occ.scheduledAt)}
                          </td>
                          <td className="whitespace-nowrap py-2.5 pr-3 font-mono text-[11px] tabular-nums text-muted-foreground">
                            {occ.completedAt ? formatShortTimestamp(occ.completedAt) : "-"}
                          </td>
                          <td className="whitespace-nowrap py-2.5 pr-4 text-right">
                            {occ.rootTaskId ? (
                              <Button
                                size="xs"
                                variant="outline"
                                onClick={() => openBotvisTaskDrawer(occ.rootTaskId)}
                              >
                                <ExternalLinkIcon className="size-3" />
                                {t("Task Tree", "查看任务")}
                              </Button>
                            ) : (
                              <span className="font-mono text-[11px] text-muted-foreground">-</span>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}
        </section>
      </div>
    </div>
  );

  if (embedded) return body;

  return (
    <BotvisShell section="schedules" title={t("Schedules", "定时任务")} actions={headerActions}>
      {body}
    </BotvisShell>
  );
}

export default function BotvisSchedulesView() {
  return <BotvisSchedulesContent embedded={false} />;
}

export function BotvisSchedulesSettingsPage() {
  return (
    <div className="p-4 sm:p-6">
      <BotvisSchedulesContent embedded />
    </div>
  );
}
