import { useCallback, useState } from "react";
import { CalendarClockIcon, ExternalLinkIcon, PlayIcon, PlusIcon, Trash2Icon } from "lucide-react";
import type {
  ProjectInstance,
  Schedule,
  ScheduleConcurrencyPolicy,
  ScheduleMisfirePolicy,
  ScheduleOccurrence,
  ScheduleProjectScopeMode,
} from "@botvis/contracts";

import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Switch } from "~/components/ui/switch";
import { Textarea } from "~/components/ui/textarea";

import { BotvisProjectPicker } from "./BotvisProjectPicker.tsx";
import { OccurrenceStatusBadge } from "./StatusBadges.tsx";
import {
  bumpBotvisEventVersion,
  openBotvisTaskDrawer,
  useBotvisApi,
  useBotvisRefreshEffect,
} from "../context/BotvisContext.tsx";
import { useBotvisText } from "../i18n.ts";
import { formatRelativeTime, formatShortTimestamp, parseCsvTokens } from "../sorting.ts";

export interface BotSchedulesTabProps {
  readonly botId: string;
  readonly botName: string;
  readonly projects: ReadonlyArray<ProjectInstance>;
  readonly defaultConversationId: string | null;
}

export function BotSchedulesTab({
  botId,
  botName,
  projects,
  defaultConversationId,
}: BotSchedulesTabProps) {
  const api = useBotvisApi();
  const t = useBotvisText();

  const [schedules, setSchedules] = useState<Schedule[]>([]);
  const [selectedScheduleId, setSelectedScheduleId] = useState<string | null>(null);
  const [occurrences, setOccurrences] = useState<ScheduleOccurrence[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [showCreate, setShowCreate] = useState(false);
  const [name, setName] = useState("");
  const [promptTemplate, setPromptTemplate] = useState(
    "Check managed projects for git status, build health, and deployment anomalies.",
  );
  const [cron, setCron] = useState("0 9 * * 1-5");
  const [timezone, setTimezone] = useState(
    () => new Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
  );
  const [projectScopeMode, setProjectScopeMode] = useState<ScheduleProjectScopeMode>("none");
  const [filterTagsCsv, setFilterTagsCsv] = useState("");
  const [targetProjectIds, setTargetProjectIds] = useState<string[]>([]);
  const [inheritBotMemory, setInheritBotMemory] = useState(true);
  const [inheritBotSkills, setInheritBotSkills] = useState(true);
  const [concurrencyPolicy, setConcurrencyPolicy] = useState<ScheduleConcurrencyPolicy>("skip");
  const [misfirePolicy, setMisfirePolicy] = useState<ScheduleMisfirePolicy>("run_once");

  const loadSchedules = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const list = await api.listBotSchedules(botId);
      setSchedules(list);
      setSelectedScheduleId((prev) =>
        prev && list.some((s) => s.id === prev) ? prev : (list[0]?.id ?? null),
      );
    } catch (err) {
      setError(
        err instanceof Error ? err.message : t("Failed to load schedules", "加载定时任务失败"),
      );
    } finally {
      setLoading(false);
    }
  }, [api, botId, t]);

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

  const handleCreate = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!name.trim() || !cron.trim() || !promptTemplate.trim()) return;
    setBusyKey("create");
    setError(null);
    try {
      const created = await api.createBotSchedule(botId, {
        name: name.trim(),
        promptTemplate: promptTemplate.trim(),
        cron: cron.trim(),
        timezone: timezone.trim() || "UTC",
        targetScope:
          projectScopeMode === "none"
            ? "bot"
            : projectScopeMode === "explicit" && targetProjectIds.length === 1
              ? "project"
              : "portfolio",
        projectScopeMode,
        filterTags: projectScopeMode === "filter" ? parseCsvTokens(filterTagsCsv) : undefined,
        targetProjectIds: projectScopeMode === "explicit" ? targetProjectIds : [],
        inheritBotMemory,
        inheritBotSkills,
        reportConversationId: defaultConversationId,
        concurrencyPolicy,
        misfirePolicy,
        maxActiveOccurrences: 1,
        enabled: true,
      });
      setName("");
      setShowCreate(false);
      setSelectedScheduleId(created.id);
      bumpBotvisEventVersion();
      await loadSchedules();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : t("Failed to create schedule", "创建定时任务失败"),
      );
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
      setError(
        err instanceof Error ? err.message : t("Failed to update schedule", "更新定时任务失败"),
      );
    } finally {
      setBusyKey(null);
    }
  };

  const handleDelete = async (scheduleId: string) => {
    setBusyKey(`delete:${scheduleId}`);
    setError(null);
    try {
      await api.deleteSchedule(scheduleId);
      bumpBotvisEventVersion();
      await loadSchedules();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : t("Failed to delete schedule", "删除定时任务失败"),
      );
    } finally {
      setBusyKey(null);
    }
  };

  const handleTrigger = async (scheduleId: string) => {
    setBusyKey(`trigger:${scheduleId}`);
    setError(null);
    try {
      const res = await api.triggerSchedule(scheduleId);
      setSelectedScheduleId(scheduleId);
      bumpBotvisEventVersion();
      await loadSchedules();
      await loadOccurrences();
      const rootTaskId = res.occurrence?.rootTaskId ?? res.rootTask?.id ?? res.task?.id;
      if (rootTaskId) {
        openBotvisTaskDrawer(rootTaskId);
      }
    } catch (err) {
      setError(
        err instanceof Error ? err.message : t("Failed to trigger schedule", "立即触发失败"),
      );
    } finally {
      setBusyKey(null);
    }
  };

  return (
    <div className="space-y-4 p-4 text-xs">
      {error ? (
        <div className="rounded-lg border border-destructive/30 bg-destructive/8 px-3 py-2 text-destructive-foreground">
          {error}
        </div>
      ) : null}

      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-muted-foreground">
          {t(
            `Schedules owned by ${botName}. By default each run dynamically inherits this Bot's managed projects, latest memories, and enabled skills.`,
            `归属于 ${botName} 的专属定时任务。默认每次触发自动继承该 Bot 最新的管辖项目、分层记忆与启用技能。`,
          )}
        </p>
        <Button size="xs" variant="outline" onClick={() => setShowCreate((prev) => !prev)}>
          <PlusIcon className="size-3.5" />
          {t("New Bot Schedule", "新建 Bot 定时任务")}
        </Button>
      </div>

      {showCreate ? (
        <form
          onSubmit={(e) => void handleCreate(e)}
          className="grid gap-3 rounded-xl border border-border bg-background p-3.5 sm:grid-cols-2"
        >
          <label className="space-y-1">
            <span className="font-medium text-foreground">
              {t("Schedule Name", "定时任务名称")}
            </span>
            <Input
              size="sm"
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={t("Daily Morning Site Audit", "每日早间站点巡检")}
            />
          </label>

          <label className="space-y-1">
            <span className="font-medium text-foreground">
              {t("Project Scope Mode", "项目范围策略")}
            </span>
            <select
              className="h-8 w-full rounded-md border border-input bg-card px-2 text-xs text-foreground"
              value={projectScopeMode}
              onChange={(e) => setProjectScopeMode(e.target.value as ScheduleProjectScopeMode)}
            >
              <option value="none">
                {t("none (Bot only, no project fan-out)", "none（仅 Bot 执行，不拆分项目子任务）")}
              </option>
              <option value="explicit">
                {t("explicit (Selected Projects)", "explicit（指定项目列表）")}
              </option>
              <option value="filter">
                {t("filter (Narrow by Tags)", "filter（在管辖范围内按标签细化）")}
              </option>
              <option value="inherit_bot">
                {t(
                  "inherit_bot (Fan-out to All Managed Projects)",
                  "inherit_bot（按 Bot 管辖全部项目拆分）",
                )}
              </option>
            </select>
          </label>

          <label className="space-y-1">
            <span className="font-medium text-foreground">
              {t("Cron Expression", "Cron 表达式")}
            </span>
            <Input
              size="sm"
              font="mono"
              required
              value={cron}
              onChange={(e) => setCron(e.target.value)}
              placeholder="0 9 * * 1-5"
            />
          </label>

          <label className="space-y-1">
            <span className="font-medium text-foreground">{t("Timezone", "时区")}</span>
            <Input
              size="sm"
              font="mono"
              required
              value={timezone}
              onChange={(e) => setTimezone(e.target.value)}
              placeholder="Asia/Shanghai"
            />
          </label>

          {projectScopeMode === "filter" ? (
            <label className="space-y-1 sm:col-span-2">
              <span className="font-medium text-foreground">
                {t("Filter Tags (CSV)", "附加过滤标签（逗号分隔）")}
              </span>
              <Input
                size="sm"
                value={filterTagsCsv}
                onChange={(e) => setFilterTagsCsv(e.target.value)}
                placeholder="web, production"
              />
            </label>
          ) : null}

          {projectScopeMode === "explicit" && projects.length > 0 ? (
            <div className="space-y-1.5 sm:col-span-2">
              <span className="font-medium text-foreground">
                {t(
                  `Explicit Target Projects (${targetProjectIds.length} selected)`,
                  `指定目标项目（已选 ${targetProjectIds.length} 个）`,
                )}
              </span>
              <BotvisProjectPicker
                projects={projects}
                mode="multiple"
                compact
                suggestionsPlacement="inline"
                selectedIds={targetProjectIds}
                onChange={setTargetProjectIds}
                ariaLabel={t("Explicit Target Projects", "指定目标项目")}
                placeholder={t(
                  "Type keywords to pick target projects...",
                  "输入关键词搜索并选择目标项目...",
                )}
              />
            </div>
          ) : null}

          <div className="grid gap-2 sm:col-span-2 sm:grid-cols-2">
            <div className="flex items-center justify-between gap-2 rounded-md border border-border bg-card px-2.5 py-2">
              <span className="font-medium text-foreground">
                {t("Inherit Bot Memory", "动态继承 Bot 分层记忆")}
              </span>
              <Switch size="sm" checked={inheritBotMemory} onCheckedChange={setInheritBotMemory} />
            </div>

            <div className="flex items-center justify-between gap-2 rounded-md border border-border bg-card px-2.5 py-2">
              <span className="font-medium text-foreground">
                {t("Inherit Bot Skills", "动态继承 Bot Skills")}
              </span>
              <Switch size="sm" checked={inheritBotSkills} onCheckedChange={setInheritBotSkills} />
            </div>
          </div>

          <div className="grid gap-2 sm:col-span-2 sm:grid-cols-2">
            <label className="space-y-1">
              <span className="font-medium text-foreground">{t("Concurrency", "并发策略")}</span>
              <select
                className="h-8 w-full rounded-md border border-input bg-card px-2 text-xs text-foreground"
                value={concurrencyPolicy}
                onChange={(e) => setConcurrencyPolicy(e.target.value as ScheduleConcurrencyPolicy)}
              >
                <option value="skip">skip</option>
                <option value="queue">queue</option>
                <option value="allow">allow</option>
              </select>
            </label>

            <label className="space-y-1">
              <span className="font-medium text-foreground">{t("Misfire", "错失补偿")}</span>
              <select
                className="h-8 w-full rounded-md border border-input bg-card px-2 text-xs text-foreground"
                value={misfirePolicy}
                onChange={(e) => setMisfirePolicy(e.target.value as ScheduleMisfirePolicy)}
              >
                <option value="run_once">run_once</option>
                <option value="skip">skip</option>
                <option value="catch_up">catch_up</option>
              </select>
            </label>
          </div>

          <label className="space-y-1 sm:col-span-2">
            <span className="font-medium text-foreground">
              {t("Prompt Template", "定时指令模板")}
            </span>
            <Textarea
              rows={2}
              required
              value={promptTemplate}
              onChange={(e) => setPromptTemplate(e.target.value)}
            />
          </label>

          <div className="flex items-center justify-end gap-1.5 sm:col-span-2">
            <Button type="button" size="xs" variant="ghost" onClick={() => setShowCreate(false)}>
              {t("Cancel", "取消")}
            </Button>
            <Button type="submit" size="xs" disabled={busyKey === "create"}>
              {busyKey === "create"
                ? t("Creating...", "创建中...")
                : t("Create Schedule", "创建定时任务")}
            </Button>
          </div>
        </form>
      ) : null}

      {loading && schedules.length === 0 ? (
        <div className="py-10 text-center text-muted-foreground">
          {t("Loading Bot schedules...", "正在加载定时任务...")}
        </div>
      ) : schedules.length === 0 ? (
        <div className="flex flex-col items-center gap-2 rounded-xl border border-border bg-background py-10 text-center text-muted-foreground">
          <CalendarClockIcon className="size-5" />
          <p>{t("No schedules owned by this Bot yet.", "该 Bot 还没有配置专属定时任务。")}</p>
        </div>
      ) : (
        <div className="space-y-2.5">
          {schedules.map((schedule) => {
            const selected = schedule.id === selectedScheduleId;
            return (
              <div
                key={schedule.id}
                onClick={() => setSelectedScheduleId(schedule.id)}
                className={`cursor-pointer space-y-2 rounded-lg border p-3 transition-colors ${
                  selected
                    ? "border-primary bg-accent/40"
                    : "border-border bg-background hover:bg-accent/20"
                }`}
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <CalendarClockIcon className="size-3.5 text-muted-foreground" />
                      <span className="text-sm font-semibold text-foreground">{schedule.name}</span>
                      <Badge size="sm" variant={schedule.enabled ? "success" : "outline"}>
                        {schedule.enabled ? t("Enabled", "已启用") : t("Paused", "已暂停")}
                      </Badge>
                    </div>
                    <div className="font-mono text-[11px] text-muted-foreground">
                      {schedule.cron} · {schedule.timezone} · {t("Next:", "下次:")}{" "}
                      {formatRelativeTime(schedule.nextRunAt)}
                    </div>
                  </div>

                  <div className="flex items-center gap-1.5">
                    <Button
                      size="xs"
                      variant="outline"
                      disabled={busyKey !== null}
                      onClick={(e) => {
                        e.stopPropagation();
                        void handleToggleEnabled(schedule);
                      }}
                    >
                      {schedule.enabled ? t("Pause", "暂停") : t("Enable", "启用")}
                    </Button>
                    <Button
                      size="xs"
                      disabled={busyKey !== null}
                      onClick={(e) => {
                        e.stopPropagation();
                        void handleTrigger(schedule.id);
                      }}
                    >
                      <PlayIcon className="size-3" />
                      {t("Trigger", "立即触发")}
                    </Button>
                    <Button
                      size="xs"
                      variant="ghost-destructive"
                      disabled={busyKey !== null}
                      onClick={(e) => {
                        e.stopPropagation();
                        void handleDelete(schedule.id);
                      }}
                    >
                      <Trash2Icon className="size-3" />
                    </Button>
                  </div>
                </div>

                <p className="text-muted-foreground">{schedule.promptTemplate}</p>

                <div className="flex flex-wrap items-center gap-1.5">
                  <Badge size="sm" variant="info">
                    {t("scope:", "范围:")} {schedule.projectScopeMode ?? "inherit_bot"}
                  </Badge>
                  <Badge
                    size="sm"
                    variant={schedule.inheritBotMemory !== false ? "success" : "outline"}
                  >
                    {schedule.inheritBotMemory !== false
                      ? t("Memory: Inherited", "记忆: 动态继承")
                      : t("Memory: Off", "记忆: 关闭")}
                  </Badge>
                  <Badge
                    size="sm"
                    variant={schedule.inheritBotSkills !== false ? "success" : "outline"}
                  >
                    {schedule.inheritBotSkills !== false
                      ? t("Skills: Inherited", "技能: 动态继承")
                      : t("Skills: Off", "技能: 关闭")}
                  </Badge>
                </div>

                {selected && occurrences.length > 0 ? (
                  <div className="space-y-1.5 border-t border-border pt-2">
                    <div className="font-medium text-foreground">
                      {t(
                        `Recent Occurrences (${occurrences.length})`,
                        `最近触发记录（${occurrences.length}）`,
                      )}
                    </div>
                    {occurrences.slice(0, 4).map((occ) => (
                      <div
                        key={occ.id}
                        className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border bg-card px-2.5 py-1.5"
                      >
                        <div className="space-y-0.5">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <OccurrenceStatusBadge status={occ.status} />
                            <span className="text-[11px] text-muted-foreground">
                              {formatShortTimestamp(occ.scheduledAt)}
                            </span>
                            {occ.resolvedProjectIds ? (
                              <Badge size="sm" variant="secondary">
                                {t(
                                  `${occ.resolvedProjectIds.length} projects`,
                                  `${occ.resolvedProjectIds.length} 个项目`,
                                )}
                              </Badge>
                            ) : null}
                          </div>
                          {occ.contextSummary ? (
                            <div className="text-[11px] text-muted-foreground">
                              {occ.contextSummary}
                            </div>
                          ) : null}
                        </div>
                        {occ.rootTaskId ? (
                          <Button
                            size="xs"
                            variant="outline"
                            onClick={(e) => {
                              e.stopPropagation();
                              openBotvisTaskDrawer(occ.rootTaskId);
                            }}
                          >
                            <ExternalLinkIcon className="size-3" />
                            {t("Task Tree", "查看任务树")}
                          </Button>
                        ) : null}
                      </div>
                    ))}
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
