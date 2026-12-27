import { useCallback, useMemo, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import {
  ArrowUpRightIcon,
  CalendarClockIcon,
  CheckCircle2Icon,
  ExternalLinkIcon,
  MessageSquareIcon,
  PauseIcon,
  PencilIcon,
  PlayIcon,
  RefreshCwIcon,
  SaveIcon,
  Settings2Icon,
  Trash2Icon,
  XIcon,
} from "lucide-react";
import type {
  DynamicExecutorSpec,
  ProjectInstance,
  Schedule,
  ScheduleConcurrencyPolicy,
  ScheduleMisfirePolicy,
  ScheduleNotifyPolicy,
  ScheduleOccurrence,
  ScheduleProjectScopeMode,
} from "@botvis/contracts";

import { Badge } from "~/components/ui/badge";
import { SessionErrorBoundary } from "~/components/SessionErrorBoundary";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import {
  Sheet,
  SheetDescription,
  SheetHeader,
  SheetPopup,
  SheetTitle,
} from "~/components/ui/sheet";
import { Switch } from "~/components/ui/switch";
import { Textarea } from "~/components/ui/textarea";
import { useProjects } from "~/state/entities";
import { useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { useAtomCommand } from "~/state/use-atom-command";

import {
  bumpBotvisEventVersion,
  closeBotvisScheduleDrawer,
  openBotvisTaskDrawer,
  selectBotvisBot,
  selectBotvisConversation,
  setBotvisDraftConversation,
  setBotvisSettingsOpen,
  setBotvisWorkspaceMode,
  startBotvisNewChatWithPromptDraft,
  upsertBotvisConversation,
  useBotvisApi,
  useBotvisRefreshEffect,
  useBotvisStore,
  type BotvisScheduleDrawerTarget,
} from "../context/BotvisContext.tsx";
import { buildScheduleChildConversationId } from "./BotvisTasksSidebarSection.logic.ts";
import { localizeBotvisError, useBotvisLocale, useBotvisText } from "../i18n.ts";
import {
  formatHostScheduleSummary,
  type HostScheduledTaskRunStatus,
} from "../scheduledTasksAdapter.ts";
import { formatRelativeTime, formatShortTimestamp, parseCsvTokens } from "../sorting.ts";
import { BotvisProjectPicker } from "./BotvisProjectPicker.tsx";
import { OccurrenceStatusBadge } from "./StatusBadges.tsx";
import { dismissScheduleAlertKeys, getBotvisScheduleAlertKey } from "./BotTaskStatusBar.logic.ts";
import { upsertBotvisScheduleOccurrence } from "./taskRunReadStateStore.ts";
import { SchedulePromptPreview } from "./SchedulePromptPreview.tsx";
import {
  ScheduleExecutorBadge,
  ScheduleExecutorPicker,
  useScheduleExecutorContext,
} from "./ScheduleExecutorControls.tsx";
import {
  applySchedulePermissionToExecutorOverride,
  executorSpecToSchedulePermission,
  executorSpecToSelection,
  formatSchedulePermissionLabel,
  hostModelSelectionToSelection,
  selectionToExecutorOverride,
  type ScheduleExecutorSelection,
  type SchedulePermissionSelectValue,
} from "./scheduleExecutor.logic.ts";

function mapHostRunStatusToOccurrenceStatus(
  status: HostScheduledTaskRunStatus,
): "pending" | "running" | "completed" | "failed" | "skipped" {
  switch (status) {
    case "running":
      return "running";
    case "succeeded":
      return "completed";
    case "failed":
      return "failed";
    default:
      return "pending";
  }
}

interface BotvisScheduleEditFormProps {
  readonly schedule: Schedule;
  readonly projects: ReadonlyArray<ProjectInstance>;
  readonly busy: boolean;
  readonly onCancel: () => void;
  readonly onSave: (patch: {
    readonly name: string;
    readonly promptTemplate: string;
    readonly cron: string;
    readonly timezone: string;
    readonly enabled: boolean;
    readonly targetScope: "project" | "portfolio";
    readonly projectScopeMode: ScheduleProjectScopeMode;
    readonly filterTags: string[];
    readonly targetProjectIds: string[];
    readonly inheritBotMemory: boolean;
    readonly inheritBotSkills: boolean;
    readonly executorOverride: DynamicExecutorSpec | null;
    readonly notifyPolicy: ScheduleNotifyPolicy;
    readonly concurrencyPolicy: ScheduleConcurrencyPolicy;
    readonly misfirePolicy: ScheduleMisfirePolicy;
  }) => Promise<void>;
  readonly onValidationError: (message: string) => void;
}

function BotvisScheduleEditForm({
  schedule,
  projects,
  busy,
  onCancel,
  onSave,
  onValidationError,
}: BotvisScheduleEditFormProps) {
  const t = useBotvisText();
  const executorCtx = useScheduleExecutorContext();
  const [draftName, setDraftName] = useState(schedule.name);
  const [draftCron, setDraftCron] = useState(schedule.cron);
  const [draftTimezone, setDraftTimezone] = useState(schedule.timezone);
  const [draftPrompt, setDraftPrompt] = useState(schedule.promptTemplate);
  const [draftEnabled, setDraftEnabled] = useState(schedule.enabled);
  const [draftExecutorSelection, setDraftExecutorSelection] =
    useState<ScheduleExecutorSelection | null>(() =>
      executorSpecToSelection(schedule.executorOverride),
    );
  const [draftPermissionMode, setDraftPermissionMode] = useState<SchedulePermissionSelectValue>(
    () => executorSpecToSchedulePermission(schedule.executorOverride),
  );
  const [draftScopeMode, setDraftScopeMode] = useState<ScheduleProjectScopeMode>(
    () =>
      schedule.projectScopeMode ??
      (schedule.targetProjectIds.length > 0 ? "explicit" : "inherit_bot"),
  );
  const [draftFilterTagsCsv, setDraftFilterTagsCsv] = useState(() =>
    (schedule.filterTags ?? []).join(", "),
  );
  const [draftTargetProjectIds, setDraftTargetProjectIds] = useState<string[]>(() => [
    ...schedule.targetProjectIds,
  ]);
  const [draftInheritMemory, setDraftInheritMemory] = useState(schedule.inheritBotMemory !== false);
  const [draftInheritSkills, setDraftInheritSkills] = useState(schedule.inheritBotSkills !== false);
  const [draftNotifyPolicy, setDraftNotifyPolicy] = useState<ScheduleNotifyPolicy>(
    schedule.notifyPolicy ?? "always",
  );
  const [draftConcurrency, setDraftConcurrency] = useState<ScheduleConcurrencyPolicy>(
    schedule.concurrencyPolicy,
  );
  const [draftMisfire, setDraftMisfire] = useState<ScheduleMisfirePolicy>(schedule.misfirePolicy);

  const handleSubmit = (event: React.FormEvent) => {
    event.preventDefault();
    const trimmedName = draftName.trim();
    const trimmedCron = draftCron.trim();
    const trimmedPrompt = draftPrompt.trim();
    const trimmedTimezone = draftTimezone.trim() || "UTC";
    if (!trimmedName || !trimmedCron || !trimmedPrompt) {
      onValidationError(
        t(
          "Name, cron expression, and prompt template are required.",
          "名称、Cron 表达式和定时指令模板不能为空。",
        ),
      );
      return;
    }
    void onSave({
      name: trimmedName,
      promptTemplate: trimmedPrompt,
      cron: trimmedCron,
      timezone: trimmedTimezone,
      enabled: draftEnabled,
      targetScope:
        draftScopeMode === "explicit" && draftTargetProjectIds.length === 1
          ? "project"
          : "portfolio",
      projectScopeMode: draftScopeMode,
      filterTags: draftScopeMode === "filter" ? parseCsvTokens(draftFilterTagsCsv) : [],
      targetProjectIds: draftScopeMode === "explicit" ? draftTargetProjectIds : [],
      inheritBotMemory: draftInheritMemory,
      inheritBotSkills: draftInheritSkills,
      executorOverride: applySchedulePermissionToExecutorOverride(
        selectionToExecutorOverride(
          draftExecutorSelection,
          executorCtx.entries,
          schedule.executorOverride,
        ),
        draftPermissionMode,
      ),
      notifyPolicy: draftNotifyPolicy,
      concurrencyPolicy: draftConcurrency,
      misfirePolicy: draftMisfire,
    });
  };

  return (
    <form onSubmit={handleSubmit} className="space-y-4 py-1 text-xs">
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="space-y-1 sm:col-span-2">
          <span className="font-medium text-foreground">{t("Name", "定时任务名称")}</span>
          <Input
            size="sm"
            required
            value={draftName}
            onChange={(e) => setDraftName(e.target.value)}
            placeholder={t("Schedule name", "输入定时任务名称")}
          />
        </label>

        <label className="space-y-1">
          <span className="font-medium text-foreground">{t("Cron Expression", "Cron 表达式")}</span>
          <Input
            size="sm"
            font="mono"
            required
            value={draftCron}
            onChange={(e) => setDraftCron(e.target.value)}
            placeholder="0 9 * * 1-5"
          />
        </label>

        <label className="space-y-1">
          <span className="font-medium text-foreground">{t("Timezone", "时区")}</span>
          <Input
            size="sm"
            font="mono"
            required
            value={draftTimezone}
            onChange={(e) => setDraftTimezone(e.target.value)}
            placeholder="Asia/Shanghai"
          />
        </label>

        <div className="space-y-1.5 sm:col-span-2">
          <span className="font-medium text-foreground">{t("Agent & Model", "智能体与模型")}</span>
          <ScheduleExecutorPicker
            value={draftExecutorSelection}
            onChange={setDraftExecutorSelection}
            disabled={busy}
          />
        </div>

        <label className="space-y-1 sm:col-span-2">
          <span className="font-medium text-foreground">{t("Project Scope", "项目范围")}</span>
          <select
            className="h-8 w-full rounded-md border border-input bg-card px-2 text-xs text-foreground"
            value={draftScopeMode}
            onChange={(e) => setDraftScopeMode(e.target.value as ScheduleProjectScopeMode)}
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

        {draftScopeMode === "filter" ? (
          <label className="space-y-1 sm:col-span-2">
            <span className="font-medium text-foreground">
              {t("Filter Tags (CSV)", "附加过滤标签（逗号分隔）")}
            </span>
            <Input
              size="sm"
              value={draftFilterTagsCsv}
              onChange={(e) => setDraftFilterTagsCsv(e.target.value)}
              placeholder="web, production"
            />
          </label>
        ) : null}

        {draftScopeMode === "explicit" && projects.length > 0 ? (
          <div className="space-y-1.5 sm:col-span-2">
            <span className="font-medium text-foreground">
              {t(
                `Explicit Target Projects (${draftTargetProjectIds.length} selected)`,
                `指定目标项目（已选 ${draftTargetProjectIds.length} 个）`,
              )}
            </span>
            <BotvisProjectPicker
              projects={projects}
              mode="multiple"
              compact
              suggestionsPlacement="inline"
              selectedIds={draftTargetProjectIds}
              onChange={setDraftTargetProjectIds}
              ariaLabel={t("Explicit Target Projects", "指定目标项目")}
              placeholder={t(
                "Type keywords to pick target projects...",
                "输入关键词搜索并选择目标项目...",
              )}
            />
          </div>
        ) : null}

        <div className="flex items-center justify-between gap-2 rounded-md border border-border bg-card px-2.5 py-2">
          <span className="font-medium text-foreground">{t("Enabled", "启用调度")}</span>
          <Switch size="sm" checked={draftEnabled} onCheckedChange={setDraftEnabled} />
        </div>

        <div className="flex items-center justify-between gap-2 rounded-md border border-border bg-card px-2.5 py-2">
          <span className="font-medium text-foreground">
            {t("Inherit Bot Memory", "动态继承记忆")}
          </span>
          <Switch size="sm" checked={draftInheritMemory} onCheckedChange={setDraftInheritMemory} />
        </div>

        <div className="flex items-center justify-between gap-2 rounded-md border border-border bg-card px-2.5 py-2 sm:col-span-2">
          <span className="font-medium text-foreground">
            {t("Inherit Bot Skills", "动态继承 Skills")}
          </span>
          <Switch size="sm" checked={draftInheritSkills} onCheckedChange={setDraftInheritSkills} />
        </div>

        <label className="space-y-1 sm:col-span-2">
          <span className="font-medium text-foreground">
            {t("Execution Permission", "执行权限策略")}
          </span>
          <select
            className="h-8 w-full rounded-md border border-input bg-card px-2 text-xs text-foreground"
            value={draftPermissionMode}
            onChange={(e) =>
              setDraftPermissionMode(e.target.value as SchedulePermissionSelectValue)
            }
          >
            <option value="full-access">{formatSchedulePermissionLabel("full-access", t)}</option>
            <option value="inherit_bot">{formatSchedulePermissionLabel("inherit_bot", t)}</option>
            <option value="auto-accept-edits">
              {formatSchedulePermissionLabel("auto-accept-edits", t)}
            </option>
            <option value="approval-required">
              {formatSchedulePermissionLabel("approval-required", t)}
            </option>
          </select>
        </label>

        <label className="space-y-1">
          <span className="font-medium text-foreground">{t("Concurrency", "并发策略")}</span>
          <select
            className="h-8 w-full rounded-md border border-input bg-card px-2 text-xs text-foreground"
            value={draftConcurrency}
            onChange={(e) => setDraftConcurrency(e.target.value as ScheduleConcurrencyPolicy)}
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
            value={draftMisfire}
            onChange={(e) => setDraftMisfire(e.target.value as ScheduleMisfirePolicy)}
          >
            <option value="run_once">run_once</option>
            <option value="skip">skip</option>
            <option value="catch_up">catch_up</option>
          </select>
        </label>

        <label className="space-y-1 sm:col-span-2">
          <span className="font-medium text-foreground">{t("Notification Mode", "提醒方式")}</span>
          <select
            className="h-8 w-full rounded-md border border-input bg-card px-2 text-xs text-foreground"
            value={draftNotifyPolicy}
            onChange={(e) => setDraftNotifyPolicy(e.target.value as ScheduleNotifyPolicy)}
          >
            <option value="always">
              {t("Always notify & log in Runs", "每次执行都提醒并进入执行记录")}
            </option>
            <option value="on_report">
              {t(
                "Silent unless issue or report (recommended for checks)",
                "静默执行：仅异常/有汇报时提醒（推荐巡检）",
              )}
            </option>
            <option value="on_failure">
              {t("Silent unless failed or needs approval", "完全静默：仅失败或需审批时提醒")}
            </option>
          </select>
        </label>

        <label className="space-y-1 sm:col-span-2">
          <span className="font-medium text-foreground">
            {t("Prompt Template", "定时指令模板")}
          </span>
          <Textarea
            rows={5}
            required
            value={draftPrompt}
            onChange={(e) => setDraftPrompt(e.target.value)}
            placeholder={t("Prompt template...", "输入定时触发时要执行的指令模板...")}
          />
        </label>
      </div>

      <div className="flex items-center justify-end gap-2 border-t border-border pt-3">
        <Button type="button" size="sm" variant="outline" disabled={busy} onClick={onCancel}>
          {t("Cancel", "取消")}
        </Button>
        <Button type="submit" size="sm" variant="default" disabled={busy}>
          <SaveIcon className="size-3.5" />
          {busy ? t("Saving...", "保存中...") : t("Save Changes", "保存修改")}
        </Button>
      </div>
    </form>
  );
}

export function ScheduleDetailDrawer() {
  const api = useBotvisApi();
  const t = useBotvisText();
  const locale = useBotvisLocale();
  const navigate = useNavigate();
  const { activeScheduleTarget, bots, conversations } = useBotvisStore();
  const hostProjects = useProjects();
  const executorCtx = useScheduleExecutorContext();

  const botvisScheduleId =
    activeScheduleTarget?.kind === "botvis" ? activeScheduleTarget.scheduleId : null;
  const botvisInitialMode =
    activeScheduleTarget?.kind === "botvis" ? activeScheduleTarget.initialMode : undefined;
  const hostTarget = activeScheduleTarget?.kind === "host" ? activeScheduleTarget : null;

  const hostTasksQuery = useEnvironmentQuery(
    hostTarget
      ? serverEnvironment.scheduledTasksLive({
          environmentId: hostTarget.environmentId as never,
          input: {},
        })
      : null,
  );
  const setHostTaskEnabled = useAtomCommand(serverEnvironment.setScheduledTaskEnabled, {
    label: "botvis schedule drawer toggle",
  });
  const runHostTaskNow = useAtomCommand(serverEnvironment.runScheduledTaskNow, {
    label: "botvis schedule drawer run now",
  });
  const deleteHostTask = useAtomCommand(serverEnvironment.deleteScheduledTask, {
    label: "botvis schedule drawer delete",
  });

  const [schedule, setSchedule] = useState<Schedule | null>(null);
  const [occurrences, setOccurrences] = useState<ScheduleOccurrence[]>([]);
  const [projects, setProjects] = useState<ProjectInstance[]>([]);
  const [loading, setLoading] = useState(false);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [updatingOccurrenceId, setUpdatingOccurrenceId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editOverride, setEditOverride] = useState<{
    readonly target: BotvisScheduleDrawerTarget;
    readonly editing: boolean;
  } | null>(null);

  const editing =
    activeScheduleTarget?.kind === "botvis"
      ? editOverride?.target === activeScheduleTarget
        ? editOverride.editing
        : botvisInitialMode === "edit"
      : false;

  const loadBotvisDetail = useCallback(async () => {
    if (!botvisScheduleId) {
      setSchedule(null);
      setOccurrences([]);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const [allSchedules, occList, projectList] = await Promise.all([
        api.listSchedules(),
        api.listScheduleOccurrences(botvisScheduleId).catch(() => [] as ScheduleOccurrence[]),
        api.searchProjects().catch(() => [] as ProjectInstance[]),
      ]);
      const matched = allSchedules.find((item) => item.id === botvisScheduleId) ?? null;
      setSchedule(matched);
      setOccurrences([...occList].sort((a, b) => b.scheduledAt.localeCompare(a.scheduledAt)));
      setProjects(projectList);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : t("Failed to load schedule details", "加载定时任务详情失败"),
      );
    } finally {
      setLoading(false);
    }
  }, [api, botvisScheduleId, t]);

  useBotvisRefreshEffect(loadBotvisDetail);

  const hostTask = useMemo(() => {
    if (!hostTarget) return null;
    return hostTasksQuery.data?.tasks.find((item) => item.id === hostTarget.taskId) ?? null;
  }, [hostTarget, hostTasksQuery.data?.tasks]);

  const hostTimeZone = hostTasksQuery.data?.timeZone;

  const hostProjectName = useMemo(() => {
    if (!hostTask) return null;
    return hostProjects.find((p) => p.id === hostTask.projectId)?.title ?? hostTask.projectId;
  }, [hostProjects, hostTask]);

  const botName = useMemo(() => {
    if (!schedule) return "";
    return bots.find((bot) => bot.id === schedule.botId)?.name ?? schedule.botId;
  }, [bots, schedule]);

  const projectsById = useMemo(
    () => new Map(projects.map((project) => [project.id, project])),
    [projects],
  );

  const handleToggleEnabled = async () => {
    if (hostTarget && hostTask) {
      setBusyAction("toggle");
      setError(null);
      try {
        await setHostTaskEnabled({
          environmentId: hostTarget.environmentId as never,
          input: { id: hostTask.id, enabled: !hostTask.enabled },
        });
      } catch (err) {
        setError(
          err instanceof Error
            ? err.message
            : t("Failed to update schedule", "更新定时任务状态失败"),
        );
      } finally {
        setBusyAction(null);
      }
      return;
    }
    if (!schedule) return;
    setBusyAction("toggle");
    setError(null);
    try {
      await api.updateSchedule(schedule.id, { enabled: !schedule.enabled });
      bumpBotvisEventVersion();
      await loadBotvisDetail();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : t("Failed to update schedule", "更新定时任务状态失败"),
      );
    } finally {
      setBusyAction(null);
    }
  };

  const handleTriggerNow = async () => {
    if (hostTarget && hostTask) {
      setBusyAction("trigger");
      setError(null);
      try {
        await runHostTaskNow({
          environmentId: hostTarget.environmentId as never,
          input: { id: hostTask.id },
        });
      } catch (err) {
        setError(
          err instanceof Error ? err.message : t("Failed to trigger schedule", "立即触发失败"),
        );
      } finally {
        setBusyAction(null);
      }
      return;
    }
    if (!schedule) return;
    setBusyAction("trigger");
    setError(null);
    try {
      const res = await api.triggerSchedule(schedule.id);
      bumpBotvisEventVersion();
      await loadBotvisDetail();
      if (res.skipped) {
        setError(
          localizeBotvisError(res.occurrence?.error, locale) ??
            t(
              "Schedule trigger was skipped due to concurrency policy.",
              "本次触发因并发策略被跳过。",
            ),
        );
      }
    } catch (err) {
      setError(
        err instanceof Error
          ? (localizeBotvisError(err.message, locale) ?? err.message)
          : t("Failed to trigger schedule", "立即触发失败"),
      );
    } finally {
      setBusyAction(null);
    }
  };

  const handleMarkOccurrenceCompleted = async (occ: ScheduleOccurrence) => {
    if (updatingOccurrenceId) return;
    setUpdatingOccurrenceId(occ.id);
    setError(null);
    try {
      const updated = await api.updateScheduleOccurrence(occ.id, { status: "completed" });
      setOccurrences((prev) => prev.map((item) => (item.id === updated.id ? updated : item)));
      upsertBotvisScheduleOccurrence(updated);
      dismissScheduleAlertKeys([getBotvisScheduleAlertKey(updated.scheduleId, updated.id)]);
      bumpBotvisEventVersion();
    } catch (err) {
      setError(
        err instanceof Error
          ? (localizeBotvisError(err.message, locale) ?? err.message)
          : t("Failed to update execution status", "更新执行状态失败"),
      );
    } finally {
      setUpdatingOccurrenceId(null);
    }
  };

  const handleDelete = async () => {
    if (hostTarget && hostTask) {
      setBusyAction("delete");
      setError(null);
      try {
        await deleteHostTask({
          environmentId: hostTarget.environmentId as never,
          input: { id: hostTask.id },
        });
        closeBotvisScheduleDrawer();
      } catch (err) {
        setError(
          err instanceof Error ? err.message : t("Failed to delete schedule", "删除定时任务失败"),
        );
      } finally {
        setBusyAction(null);
      }
      return;
    }
    if (!schedule) return;
    setBusyAction("delete");
    setError(null);
    try {
      await api.deleteSchedule(schedule.id);
      bumpBotvisEventVersion();
      closeBotvisScheduleDrawer();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : t("Failed to delete schedule", "删除定时任务失败"),
      );
    } finally {
      setBusyAction(null);
    }
  };

  const handleStartEdit = () => {
    if (!schedule || !activeScheduleTarget) return;
    setError(null);
    setEditOverride({ target: activeScheduleTarget, editing: true });
  };

  const handleCancelEdit = () => {
    if (!activeScheduleTarget) return;
    setError(null);
    setEditOverride({ target: activeScheduleTarget, editing: false });
  };

  const handleSaveEdit: BotvisScheduleEditFormProps["onSave"] = async (patch) => {
    if (!schedule || !activeScheduleTarget) return;
    setBusyAction("save");
    setError(null);
    try {
      await api.updateSchedule(schedule.id, patch);
      bumpBotvisEventVersion();
      setEditOverride({ target: activeScheduleTarget, editing: false });
      await loadBotvisDetail();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : t("Failed to save schedule", "保存定时任务修改失败"),
      );
    } finally {
      setBusyAction(null);
    }
  };

  const handleOpenAllSchedules = () => {
    closeBotvisScheduleDrawer();
    void navigate({ to: "/$", params: { _splat: "schedules" } });
  };

  const handleOpenHostSettings = () => {
    if (!hostTarget) return;
    closeBotvisScheduleDrawer();
    void navigate({
      to: "/settings/scheduled-tasks",
      search: {
        environmentId: hostTarget.environmentId as never,
        taskId: hostTarget.taskId as never,
      },
    });
  };

  const isHost = hostTarget !== null;
  const activeEnabled = isHost ? hostTask?.enabled : schedule?.enabled;
  const hasRecord = isHost ? hostTask !== null : schedule !== null;
  const isLoading = isHost ? hostTasksQuery.isPending && !hostTask : loading && !schedule;
  const scopeMode = schedule?.projectScopeMode ?? schedule?.targetScope ?? "inherit_bot";

  return (
    <Sheet
      open={activeScheduleTarget !== null}
      onOpenChange={(open) => {
        if (!open) closeBotvisScheduleDrawer();
      }}
    >
      <SheetPopup side="right" data-botvis-detail="" className="w-full max-w-2xl">
        <SheetHeader className="shrink-0 border-b border-border pb-4">
          <div className="flex flex-wrap items-center gap-2 pr-8">
            <CalendarClockIcon className="size-5 shrink-0 text-primary" />
            <SheetTitle>
              {isHost
                ? (hostTask?.title ?? t("Schedule Details", "定时任务详情"))
                : (schedule?.name ??
                  (botvisScheduleId
                    ? t(`Schedule ${botvisScheduleId}`, `定时任务 ${botvisScheduleId}`)
                    : t("Schedule Details", "定时任务详情")))}
            </SheetTitle>
            {hasRecord ? (
              <Badge size="sm" variant={activeEnabled ? "success" : "outline"}>
                {activeEnabled ? t("Enabled", "已启用") : t("Paused", "已暂停")}
              </Badge>
            ) : null}
          </div>

          <SheetDescription>
            <span className="inline-flex max-w-full flex-wrap items-center gap-x-2 gap-y-1 text-xs leading-5 tabular-nums">
              {isHost && hostTask ? (
                <>
                  <span>{formatHostScheduleSummary(hostTask.schedule, locale)}</span>
                  {hostTimeZone && hostTask.schedule.type !== "webhook" ? (
                    <span>· {hostTimeZone}</span>
                  ) : null}
                  {hostTask.schedule.type === "webhook" && hostTask.schedule.bot ? (
                    <span>
                      {t("Bot", "Bot")} · {hostTask.schedule.bot.id}
                    </span>
                  ) : hostProjectName ? (
                    <span>
                      · {t("Project", "项目")}: {hostProjectName}
                    </span>
                  ) : null}
                </>
              ) : schedule ? (
                <>
                  <span>{schedule.cron}</span>
                  <span>· {schedule.timezone}</span>
                  <span>
                    · {t("Bot", "Bot")}: {botName}
                  </span>
                </>
              ) : (
                <span>{botvisScheduleId ?? hostTarget?.taskId ?? ""}</span>
              )}
            </span>
          </SheetDescription>

          {hasRecord ? (
            <div className="flex flex-wrap items-center gap-2 pt-2">
              {hostTask?.schedule.type !== "webhook" && (
                <Button
                  size="xs"
                  variant="default"
                  disabled={busyAction !== null}
                  onClick={() => void handleTriggerNow()}
                >
                  <PlayIcon className="size-3.5" />
                  {busyAction === "trigger"
                    ? t("Running...", "执行中...")
                    : t("Run Now", "立即触发")}
                </Button>
              )}
              <Button
                size="xs"
                variant="outline"
                disabled={busyAction !== null}
                onClick={() => void handleToggleEnabled()}
              >
                {activeEnabled ? (
                  <PauseIcon className="size-3.5" />
                ) : (
                  <PlayIcon className="size-3.5" />
                )}
                {activeEnabled ? t("Pause", "暂停") : t("Enable", "启用")}
              </Button>
              {isHost ? (
                <Button size="xs" variant="outline" onClick={handleOpenHostSettings}>
                  <Settings2Icon className="size-3.5" />
                  {t("Edit", "编辑配置")}
                </Button>
              ) : editing ? (
                <Button
                  size="xs"
                  variant="outline"
                  disabled={busyAction !== null}
                  onClick={handleCancelEdit}
                >
                  <XIcon className="size-3.5" />
                  {t("Cancel Edit", "取消编辑")}
                </Button>
              ) : (
                <Button
                  size="xs"
                  variant="outline"
                  disabled={busyAction !== null}
                  onClick={handleStartEdit}
                >
                  <PencilIcon className="size-3.5" />
                  {t("Edit", "编辑")}
                </Button>
              )}
              <Button size="xs" variant="outline" onClick={handleOpenAllSchedules}>
                {t("All Schedules", "全部定时任务")}
                <ArrowUpRightIcon className="size-3.5" />
              </Button>
              <Button
                size="xs"
                variant="ghost"
                disabled={isLoading}
                onClick={() => (isHost ? hostTasksQuery.refresh() : void loadBotvisDetail())}
              >
                <RefreshCwIcon className="size-3.5" />
                {t("Refresh", "刷新")}
              </Button>
              <Button
                size="xs"
                variant="ghost-destructive"
                disabled={busyAction !== null}
                onClick={() => void handleDelete()}
              >
                <Trash2Icon className="size-3.5" />
                {t("Delete", "删除")}
              </Button>
            </div>
          ) : null}
        </SheetHeader>

        <SessionErrorBoundary
          resetKeys={[
            activeScheduleTarget?.kind ?? null,
            botvisScheduleId ?? hostTarget?.taskId ?? null,
          ]}
          compact
        >
          <div className="min-h-0 flex-1 overflow-y-auto px-6 py-4 text-sm">
            {error || hostTasksQuery.error ? (
              <div className="mb-4 rounded-lg border border-destructive/30 bg-destructive/8 px-3 py-2 text-xs text-destructive-foreground">
                {error ?? hostTasksQuery.error}
              </div>
            ) : null}

            {isLoading ? (
              <div className="py-10 text-center text-xs text-muted-foreground">
                {t("Loading schedule details...", "正在加载定时任务详情...")}
              </div>
            ) : null}

            {!isLoading && !hasRecord ? (
              <div className="py-10 text-center text-xs text-muted-foreground">
                {t("Schedule not found or has been deleted.", "未找到该定时任务，可能已被删除。")}
              </div>
            ) : null}

            {isHost && hostTask ? (
              <div className="botvis-detail-sections divide-y divide-border">
                <section className="py-4 first:pt-1">
                  <SchedulePromptPreview
                    key={hostTask.id}
                    label={t("Prompt", "定时指令内容")}
                    prompt={hostTask.prompt}
                  />
                </section>

                <section className="space-y-2.5 py-4">
                  <h3 className="text-xs font-semibold text-foreground">
                    {t("Schedule Configuration", "调度配置")}
                  </h3>

                  <div className="grid gap-2 workspace-card p-3 text-xs sm:grid-cols-2">
                    <div className="space-y-0.5">
                      <div className="text-[11px] text-muted-foreground">
                        {t("Schedule", "触发频率")}
                      </div>
                      <div className="font-mono text-foreground">
                        {formatHostScheduleSummary(hostTask.schedule, locale)}
                      </div>
                    </div>

                    <div className="space-y-0.5">
                      <div className="text-[11px] text-muted-foreground">
                        {t("Next Run", "下次执行")}
                      </div>
                      <div className="font-mono tabular-nums text-foreground">
                        {hostTask.nextRunAt
                          ? `${formatShortTimestamp(hostTask.nextRunAt)} (${formatRelativeTime(hostTask.nextRunAt)})`
                          : "-"}
                      </div>
                    </div>

                    <div className="space-y-0.5">
                      <div className="text-[11px] text-muted-foreground">
                        {t("Last Run", "上次执行")}
                      </div>
                      <div className="font-mono tabular-nums text-foreground">
                        {hostTask.lastRunAt
                          ? `${formatShortTimestamp(hostTask.lastRunAt)} (${formatRelativeTime(hostTask.lastRunAt)})`
                          : t("Never", "尚未执行")}
                      </div>
                    </div>

                    <div className="space-y-0.5">
                      <div className="text-[11px] text-muted-foreground">
                        {t("Run Count", "累计执行次数")}
                      </div>
                      <div className="font-mono tabular-nums text-foreground">
                        {hostTask.runCount}
                      </div>
                    </div>

                    <div className="space-y-1 sm:col-span-2">
                      <div className="text-[11px] text-muted-foreground">
                        {t("Agent & Model", "智能体与模型")}
                      </div>
                      <div>
                        <ScheduleExecutorBadge
                          selection={hostModelSelectionToSelection(hostTask.modelSelection)}
                          entries={executorCtx.entries}
                          systemDefaultSelection={executorCtx.systemDefaultSelection}
                          fallbackEntry={executorCtx.fallbackEntry}
                          fallbackModel={executorCtx.fallbackModel}
                        />
                      </div>
                    </div>
                  </div>
                </section>

                <section className="space-y-2.5 py-4">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="text-xs font-semibold text-foreground">
                      {t("Latest Execution", "最近执行记录")}
                    </h3>
                    <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
                      {hostTask.runCount}
                    </span>
                  </div>

                  {hostTask.lastRunStatus === "never" && !hostTask.lastRunAt ? (
                    <div className="rounded-lg border border-dashed border-border px-3 py-6 text-center text-xs text-muted-foreground">
                      {t(
                        "No execution records yet. Click Run Now to trigger immediately.",
                        "暂无执行记录。点击「立即触发」可手动执行一次。",
                      )}
                    </div>
                  ) : (
                    <div className="workspace-card px-3.5 py-3 text-xs">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <OccurrenceStatusBadge
                            status={mapHostRunStatusToOccurrenceStatus(hostTask.lastRunStatus)}
                          />
                          {hostTask.lastRunAt ? (
                            <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
                              {formatShortTimestamp(hostTask.lastRunAt)}
                            </span>
                          ) : null}
                        </div>
                        {hostTask.threadId && hostTarget ? (
                          <Button
                            size="xs"
                            variant="outline"
                            onClick={() => {
                              closeBotvisScheduleDrawer();
                              void navigate({
                                to: "/$environmentId/$threadId",
                                params: {
                                  environmentId: hostTarget.environmentId as never,
                                  threadId: hostTask.threadId as never,
                                },
                              });
                            }}
                          >
                            <ExternalLinkIcon className="size-3" />
                            {t("Open Thread", "进入会话")}
                          </Button>
                        ) : null}
                      </div>

                      {hostTask.lastRunError ? (
                        <p className="mt-2 text-[11px] leading-relaxed text-destructive-foreground">
                          {hostTask.lastRunError}
                        </p>
                      ) : null}
                    </div>
                  )}
                </section>
              </div>
            ) : null}

            {!isHost && schedule && editing ? (
              <BotvisScheduleEditForm
                key={`${schedule.id}:${schedule.updatedAt}`}
                schedule={schedule}
                projects={projects}
                busy={busyAction !== null}
                onCancel={handleCancelEdit}
                onSave={handleSaveEdit}
                onValidationError={setError}
              />
            ) : null}

            {!isHost && schedule && !editing ? (
              <div className="botvis-detail-sections divide-y divide-border">
                {/* Prompt Template */}
                <section className="py-4 first:pt-1">
                  <SchedulePromptPreview
                    key={schedule.id}
                    label={t("Prompt Template", "定时指令模板")}
                    prompt={schedule.promptTemplate}
                  />
                </section>

                {/* Schedule Policy & Scope */}
                <section className="space-y-2.5 py-4">
                  <h3 className="text-xs font-semibold text-foreground">
                    {t("Schedule Configuration", "调度配置")}
                  </h3>

                  <div className="grid gap-2 workspace-card p-3 text-xs sm:grid-cols-2">
                    <div className="space-y-0.5">
                      <div className="text-[11px] text-muted-foreground">
                        {t("Next Run", "下次执行")}
                      </div>
                      <div className="font-mono tabular-nums text-foreground">
                        {schedule.nextRunAt
                          ? `${formatShortTimestamp(schedule.nextRunAt)} (${formatRelativeTime(schedule.nextRunAt)})`
                          : "-"}
                      </div>
                    </div>

                    <div className="space-y-0.5">
                      <div className="text-[11px] text-muted-foreground">
                        {t("Last Run", "上次执行")}
                      </div>
                      <div className="font-mono tabular-nums text-foreground">
                        {schedule.lastRunAt
                          ? `${formatShortTimestamp(schedule.lastRunAt)} (${formatRelativeTime(schedule.lastRunAt)})`
                          : t("Never", "尚未执行")}
                      </div>
                    </div>

                    <div className="space-y-0.5">
                      <div className="text-[11px] text-muted-foreground">
                        {t("Project Scope", "项目范围")}
                      </div>
                      <div className="font-mono text-foreground">{scopeMode}</div>
                    </div>

                    <div className="space-y-0.5">
                      <div className="text-[11px] text-muted-foreground">
                        {t("Concurrency / Misfire", "并发 / 错峰策略")}
                      </div>
                      <div className="font-mono text-foreground">
                        {schedule.concurrencyPolicy} / {schedule.misfirePolicy}
                      </div>
                    </div>

                    <div className="space-y-1 sm:col-span-2">
                      <div className="text-[11px] text-muted-foreground">
                        {t("Agent & Model", "智能体与模型")}
                      </div>
                      <div>
                        <ScheduleExecutorBadge
                          selection={executorSpecToSelection(schedule.executorOverride)}
                          entries={executorCtx.entries}
                          systemDefaultSelection={executorCtx.systemDefaultSelection}
                          fallbackEntry={executorCtx.fallbackEntry}
                          fallbackModel={executorCtx.fallbackModel}
                        />
                      </div>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    <Badge
                      size="sm"
                      variant={
                        executorSpecToSchedulePermission(schedule.executorOverride) ===
                        "full-access"
                          ? "success"
                          : "warning"
                      }
                    >
                      {t("Permission:", "权限:")}{" "}
                      {formatSchedulePermissionLabel(
                        executorSpecToSchedulePermission(schedule.executorOverride),
                        t,
                      )}
                    </Badge>
                    <Badge
                      size="sm"
                      variant={
                        (schedule.notifyPolicy ?? "always") === "always" ? "outline" : "secondary"
                      }
                    >
                      {schedule.notifyPolicy === "on_report"
                        ? t("Notify: Issue/Report only", "提醒: 仅异常或有汇报时")
                        : schedule.notifyPolicy === "on_failure"
                          ? t("Notify: Failure only", "提醒: 仅失败或需审批时")
                          : t("Notify: Always", "提醒: 每次执行")}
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
                    {schedule.filterTags && schedule.filterTags.length > 0 ? (
                      <Badge size="sm" variant="secondary">
                        {t("Tags:", "标签:")} {schedule.filterTags.join(", ")}
                      </Badge>
                    ) : null}
                    {schedule.targetProjectIds.length > 0 ? (
                      <Badge size="sm" variant="secondary">
                        {t("Projects:", "指定项目:")}{" "}
                        {schedule.targetProjectIds
                          .map((id) => projectsById.get(id)?.name ?? id)
                          .join(", ")}
                      </Badge>
                    ) : null}
                  </div>
                </section>

                {/* Recent Execution Records */}
                <section className="space-y-2.5 py-4">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="text-xs font-semibold text-foreground">
                      {t("Execution History", "执行记录")}
                    </h3>
                    <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
                      {occurrences.length}
                    </span>
                  </div>

                  {occurrences.length === 0 ? (
                    <div className="rounded-lg border border-dashed border-border px-3 py-6 text-center text-xs text-muted-foreground">
                      {t(
                        "No execution records yet. Click Run Now to trigger immediately.",
                        "暂无执行记录。点击「立即触发」可手动执行一次。",
                      )}
                    </div>
                  ) : (
                    <div className="divide-y divide-border overflow-hidden workspace-card">
                      {occurrences.map((occ) => (
                        <div
                          key={occ.id}
                          className="flex flex-wrap items-start justify-between gap-2.5 px-3.5 py-2.5 text-xs"
                        >
                          <div className="min-w-0 flex-1 space-y-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <OccurrenceStatusBadge status={occ.status} />
                              {occ.silent && occ.status !== "failed" ? (
                                <Badge size="sm" variant="outline">
                                  {t("Silent", "静默")}
                                </Badge>
                              ) : null}
                              <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
                                {formatShortTimestamp(occ.scheduledAt)}
                              </span>
                              {occ.completedAt ? (
                                <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
                                  → {formatShortTimestamp(occ.completedAt)}
                                </span>
                              ) : null}
                              {occ.resolvedProjectIds && occ.resolvedProjectIds.length > 0 ? (
                                <Badge size="sm" variant="secondary">
                                  {t(
                                    `${occ.resolvedProjectIds.length} projects`,
                                    `${occ.resolvedProjectIds.length} 个项目`,
                                  )}
                                </Badge>
                              ) : null}
                            </div>

                            {occ.contextSummary ? (
                              <p className="text-[11px] leading-relaxed text-muted-foreground">
                                {occ.contextSummary}
                              </p>
                            ) : null}

                            {occ.error ? (
                              <p className="text-[11px] leading-relaxed text-destructive-foreground">
                                {localizeBotvisError(occ.error, locale)}
                              </p>
                            ) : null}
                          </div>

                          <div className="flex shrink-0 items-center gap-1">
                            {occ.status === "failed" ? (
                              <Button
                                size="xs"
                                variant="outline"
                                disabled={updatingOccurrenceId === occ.id}
                                onClick={() => void handleMarkOccurrenceCompleted(occ)}
                              >
                                <CheckCircle2Icon className="size-3" />
                                <span>{t("Mark Done", "标记完成")}</span>
                              </Button>
                            ) : null}
                            <Button
                              size="xs"
                              variant="outline"
                              onClick={() => {
                                void (async () => {
                                  const existingConvId = occ.rootTaskId
                                    ? buildScheduleChildConversationId(occ.rootTaskId)
                                    : null;
                                  if (
                                    existingConvId &&
                                    schedule?.botId &&
                                    conversations.some((c) => c.id === existingConvId)
                                  ) {
                                    setBotvisSettingsOpen(false);
                                    setBotvisWorkspaceMode("bot");
                                    setBotvisDraftConversation(schedule.botId, false);
                                    selectBotvisBot(schedule.botId);
                                    selectBotvisConversation(schedule.botId, existingConvId);
                                    closeBotvisScheduleDrawer();
                                    void navigate({ to: "/$", params: { _splat: "botvis" } });
                                    return;
                                  }
                                  try {
                                    const ensured = await api.ensureScheduleOccurrenceSession(
                                      occ.id,
                                    );
                                    upsertBotvisConversation(ensured.conversation);
                                    bumpBotvisEventVersion();
                                    setBotvisSettingsOpen(false);
                                    setBotvisWorkspaceMode("bot");
                                    setBotvisDraftConversation(ensured.botId, false);
                                    selectBotvisBot(ensured.botId);
                                    selectBotvisConversation(
                                      ensured.botId,
                                      ensured.conversation.id,
                                    );
                                    closeBotvisScheduleDrawer();
                                    void navigate({ to: "/$", params: { _splat: "botvis" } });
                                  } catch {
                                    if (occ.rootTaskId) openBotvisTaskDrawer(occ.rootTaskId);
                                  }
                                })();
                              }}
                            >
                              <MessageSquareIcon className="size-3" />
                              {t("Session", "查看会话")}
                            </Button>
                            {occ.rootTaskId ? (
                              <Button
                                size="xs"
                                variant="outline"
                                onClick={() => openBotvisTaskDrawer(occ.rootTaskId)}
                              >
                                <ExternalLinkIcon className="size-3" />
                                {t("View Task", "查看任务")}
                              </Button>
                            ) : null}
                            {schedule?.botId ? (
                              <Button
                                size="xs"
                                variant="ghost"
                                onClick={() => {
                                  const summaryLines = [
                                    t(
                                      `Follow up on scheduled run "${schedule.name}" (${formatShortTimestamp(occ.scheduledAt)}, status: ${occ.status}).`,
                                      `围绕定时任务「${schedule.name}」（${formatShortTimestamp(occ.scheduledAt)}，状态：${occ.status}）的执行结果继续讨论：`,
                                    ),
                                    ...(occ.contextSummary ? [occ.contextSummary] : []),
                                    ...(occ.error ? [occ.error] : []),
                                  ];
                                  startBotvisNewChatWithPromptDraft(
                                    schedule.botId,
                                    `${summaryLines.join("\n")}\n\n`,
                                  );
                                  closeBotvisScheduleDrawer();
                                  void navigate({ to: "/$", params: { _splat: "botvis" } });
                                }}
                              >
                                <MessageSquareIcon className="size-3" />
                                {t("New chat from result", "围绕本次结果新建会话")}
                              </Button>
                            ) : null}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </section>
              </div>
            ) : null}
          </div>
        </SessionErrorBoundary>
      </SheetPopup>
    </Sheet>
  );
}
