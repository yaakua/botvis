import { useCallback, useMemo, useRef, useState } from "react";
import { useLocation, useNavigate } from "@tanstack/react-router";
import {
  BotIcon,
  CalendarClockIcon,
  CheckIcon,
  ExternalLinkIcon,
  HistoryIcon,
  PauseIcon,
  PencilIcon,
  PlayIcon,
  PlusIcon,
  RefreshCwIcon,
  SearchIcon,
  Settings2Icon,
  SparklesIcon,
  Trash2Icon,
  XIcon,
} from "lucide-react";
import type {
  Conversation,
  ConversationScope,
  ProjectInstance,
  Schedule,
  ScheduleConcurrencyPolicy,
  ScheduleMisfirePolicy,
  ScheduleNotifyPolicy,
  ScheduleOccurrence,
  ScheduleOccurrenceStatus,
  ScheduleProjectScopeMode,
} from "@botvis/contracts";

import type {
  EnvironmentId,
  ModelSelection,
  ScheduledTask,
  ScheduledTaskId,
} from "@t3tools/contracts";

import { requestConfirmDialog } from "~/confirmDialog";
import { useEnvironment } from "~/state/environments";
import { isProductFeatureShown } from "~/product/productFlags";
import {
  ScheduledTaskEditorDialog,
  WebhookEndpointField,
  WebhookDeliveriesDialog,
} from "~/components/settings/ScheduledTasksSettings";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { useOptionalSidebar } from "~/components/ui/sidebar";
import { getClientSettings } from "~/hooks/useSettings";
import {
  resolveSidebarCategoryBadgeDisplay,
  setSidebarViewMode,
  useSidebarViewUnreadCounts,
} from "~/sidebarViewMode/sidebarViewMode";
import { openSessionCenter } from "../components/sessionCenterStore.ts";
import { Checkbox } from "~/components/ui/checkbox";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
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
import { useProjects } from "~/state/entities";
import { useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { useAtomCommand } from "~/state/use-atom-command";

import type { BotRosterItem, ScheduleAiRefinePatch } from "../api.ts";
import { BotvisProjectPicker } from "../components/BotvisProjectPicker.tsx";
import { BotvisShell } from "../components/BotvisShell.tsx";
import { ScheduleAiRefinePanel } from "../components/ScheduleAiRefinePanel.tsx";
import { SchedulePromptPreview } from "../components/SchedulePromptPreview.tsx";
import {
  ScheduleExecutorBadge,
  ScheduleExecutorPicker,
  useScheduleExecutorContext,
} from "../components/ScheduleExecutorControls.tsx";
import {
  applySchedulePermissionToExecutorOverride,
  executorSpecToSchedulePermission,
  executorSpecToSelection,
  formatSchedulePermissionLabel,
  hostModelSelectionToSelection,
  selectionToExecutorOverride,
  selectionToHostModelSelection,
  type ScheduleExecutorSelection,
  type SchedulePermissionSelectValue,
} from "../components/scheduleExecutor.logic.ts";
import { OccurrenceStatusBadge } from "../components/StatusBadges.tsx";
import {
  bumpBotvisEventVersion,
  openBotvisTaskDrawer,
  useBotvisApi,
  useBotvisEnvironmentId,
  useBotvisRefreshEffect,
} from "../context/BotvisContext.tsx";
import { localizeBotvisError, useBotvisLocale, useBotvisText } from "../i18n.ts";
import {
  formatHostScheduleSummary,
  resolveHostScheduledTaskAssociation,
  sortHostScheduledTasks,
  type HostScheduledTaskLike,
  type HostScheduledTaskRunStatus,
} from "../scheduledTasksAdapter.ts";
import { formatRelativeTime, formatShortTimestamp, parseCsvTokens } from "../sorting.ts";
import {
  applyAiPatchToHostTaskDraft,
  applyAiPatchToScheduleDraft,
  createHostTaskEditDraft,
  createScheduleEditDraft,
  filterSchedulesByBot,
  matchesScheduleFilter,
  parseSchedulesBotFilterFromSearch,
  partitionBatchScheduleKeys,
  toggleCheckAllVisibleKeys,
  toggleCheckedKey,
  type HostTaskEditDraft,
  type ScheduleEditDraft,
  type ScheduleStatusFilter,
} from "./botvisSchedules.logic.ts";

function hostRunStatusToOccurrenceStatus(
  status: HostScheduledTaskRunStatus,
): ScheduleOccurrenceStatus {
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

export function BotvisSchedulesContent({
  embedded = true,
  initialEnvironmentId,
  initialTaskId,
}: {
  readonly embedded?: boolean;
  readonly initialEnvironmentId?: EnvironmentId | undefined;
  readonly initialTaskId?: ScheduledTaskId | undefined;
}) {
  const api = useBotvisApi(initialEnvironmentId);
  const t = useBotvisText();
  const locale = useBotvisLocale();
  const navigate = useNavigate();
  const optionalSidebar = useOptionalSidebar();
  const taskViewBadge = resolveSidebarCategoryBadgeDisplay(useSidebarViewUnreadCounts().tasks);
  const currentEnvironmentId = useBotvisEnvironmentId();
  const activeEnvironmentId = initialEnvironmentId ?? currentEnvironmentId;
  const supportsBotHooks =
    useEnvironment(activeEnvironmentId)?.serverConfig?.environment.capabilities.botWebhooks &&
    isProductFeatureShown("scheduledTaskWebhooks");
  const [deliveriesId, setDeliveriesId] = useState<string | null>(null);
  const hostProjects = useProjects();
  const executorCtx = useScheduleExecutorContext();

  const hostTasksQuery = useEnvironmentQuery(
    activeEnvironmentId
      ? serverEnvironment.scheduledTasksLive({ environmentId: activeEnvironmentId, input: {} })
      : null,
  );
  const setHostTaskEnabled = useAtomCommand(serverEnvironment.setScheduledTaskEnabled, {
    label: "botvis schedules view toggle host task",
  });
  const runHostTaskNow = useAtomCommand(serverEnvironment.runScheduledTaskNow, {
    label: "botvis schedules view run host task",
  });
  const deleteHostTask = useAtomCommand(serverEnvironment.deleteScheduledTask, {
    label: "botvis schedules view delete host task",
  });
  const upsertHostTask = useAtomCommand(serverEnvironment.upsertScheduledTask, {
    label: "botvis schedules view upsert host task",
  });

  const [schedules, setSchedules] = useState<Schedule[]>([]);
  const [projects, setProjects] = useState<ProjectInstance[]>([]);
  const [bots, setBots] = useState<BotRosterItem[]>([]);
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [selectedScheduleKey, setSelectedScheduleKey] = useState<string | null>(() =>
    initialTaskId ? `host:${initialTaskId}` : null,
  );
  const [editorDialog, setEditorDialog] = useState<
    | {
        readonly kind: "bot";
        readonly environmentId: EnvironmentId;
        readonly schedule: Schedule | null;
        readonly webhook?: boolean;
      }
    | {
        readonly kind: "project";
        readonly environmentId: EnvironmentId;
        readonly task: ScheduledTask | null;
      }
    | null
  >(null);
  const [occurrences, setOccurrences] = useState<ScheduleOccurrence[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [statusFilter, setStatusFilter] = useState<ScheduleStatusFilter>("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [checkedKeys, setCheckedKeys] = useState<Set<string>>(() => new Set());
  const [embeddedBotFilterId, setEmbeddedBotFilterId] = useState<string | null>(null);
  const locationSearchStr = useLocation({ select: (location) => location.searchStr });
  const botFilterId = embedded
    ? embeddedBotFilterId
    : parseSchedulesBotFilterFromSearch(locationSearchStr);
  const handleBotFilterChange = useCallback(
    (nextBotId: string | null) => {
      const normalized = nextBotId && nextBotId !== "__all__" ? nextBotId : null;
      setCheckedKeys(new Set());
      if (embedded) {
        setEmbeddedBotFilterId(normalized);
      } else {
        void navigate({
          to: "/$",
          params: { _splat: "schedules" },
          search: normalized ? ({ botId: normalized } as never) : ({} as never),
          replace: true,
        });
      }
    },
    [embedded, navigate],
  );

  const [editingKey, setEditingKey] = useState<string | null>(null);
  const [botvisEditDraft, setBotvisEditDraft] = useState<ScheduleEditDraft | null>(null);
  const [hostEditDraft, setHostEditDraft] = useState<HostTaskEditDraft | null>(null);
  const detailPaneRef = useRef<HTMLElement | null>(null);
  const handleSelectScheduleRow = useCallback(
    (rowKey: string) => {
      setSelectedScheduleKey(rowKey);
      if (editingKey && editingKey !== rowKey) {
        setEditingKey(null);
        setBotvisEditDraft(null);
        setHostEditDraft(null);
      }
      detailPaneRef.current?.scrollTo({ top: 0 });
    },
    [editingKey],
  );
  const [aiPanelKey, setAiPanelKey] = useState<string | null>(null);
  const [batchModelDialogOpen, setBatchModelDialogOpen] = useState(false);
  const [batchModelSelection, setBatchModelSelection] = useState<ScheduleExecutorSelection | null>(
    null,
  );

  const [showCreate, setShowCreate] = useState(false);
  const [createExecutorSelection, setCreateExecutorSelection] =
    useState<ScheduleExecutorSelection | null>(null);
  const [createPermissionMode, setCreatePermissionMode] =
    useState<SchedulePermissionSelectValue>("full-access");
  const [name, setName] = useState("");
  const [promptTemplate, setPromptTemplate] = useState(
    "Check repository git status, failing tests, and report summary.",
  );
  const [cron, setCron] = useState("0 9 * * 1-5");
  const [timezone, setTimezone] = useState(
    () => new Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
  );
  const [botId, setBotId] = useState("");
  const [targetScope, setTargetScope] = useState<ConversationScope>("bot");
  const [projectScopeMode, setProjectScopeMode] = useState<ScheduleProjectScopeMode>("none");
  const [inheritBotMemory, setInheritBotMemory] = useState(true);
  const [inheritBotSkills, setInheritBotSkills] = useState(true);
  const [selectedProjectIds, setSelectedProjectIds] = useState<string[]>([]);
  const [notifyPolicy, setNotifyPolicy] = useState<ScheduleNotifyPolicy>("always");
  const [concurrencyPolicy, setConcurrencyPolicy] = useState<ScheduleConcurrencyPolicy>("skip");
  const [misfirePolicy, setMisfirePolicy] = useState<ScheduleMisfirePolicy>("run_once");
  const [maxActiveOccurrences, setMaxActiveOccurrences] = useState(1);

  const loadSchedules = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [scheduleList, projectList, botList, convList] = await Promise.all([
        api.listSchedules().catch(() => [] as Schedule[]),
        api.searchProjects().catch(() => [] as ProjectInstance[]),
        api.listBots().catch(() => [] as BotRosterItem[]),
        api.listConversations().catch(() => [] as Conversation[]),
      ]);
      setSchedules(scheduleList);
      setProjects(projectList);
      setBots(botList);
      setConversations(convList);
      setBotId((prev) =>
        prev && botList.some((b) => b.id === prev) ? prev : (botList[0]?.id ?? ""),
      );
      setSelectedScheduleKey((prev) => {
        if (prev?.startsWith("host:")) return prev;
        if (prev?.startsWith("botvis:")) {
          const prevId = prev.slice("botvis:".length);
          if (scheduleList.some((s) => s.id === prevId)) return prev;
        }
        return scheduleList[0] ? `botvis:${scheduleList[0].id}` : prev;
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load schedules");
    } finally {
      setLoading(false);
    }
  }, [api]);

  useBotvisRefreshEffect(loadSchedules, activeEnvironmentId);

  const hostTasks = useMemo(
    () => sortHostScheduledTasks(hostTasksQuery.data?.tasks ?? []),
    [hostTasksQuery.data?.tasks],
  );
  const hostTimeZone = hostTasksQuery.data?.timeZone;

  const { schedules: scopedSchedules, hostTasks: scopedHostTasks } = useMemo(
    () =>
      filterSchedulesByBot(schedules, hostTasks, botFilterId, {
        bots,
        conversations,
        hostProjects,
        botvisProjects: projects,
      }),
    [botFilterId, bots, conversations, hostProjects, hostTasks, projects, schedules],
  );

  const effectiveSelectedKey = useMemo(() => {
    if (selectedScheduleKey) {
      if (selectedScheduleKey.startsWith("botvis:")) {
        const id = selectedScheduleKey.slice("botvis:".length);
        if (scopedSchedules.some((s) => s.id === id)) return selectedScheduleKey;
      } else if (selectedScheduleKey.startsWith("host:")) {
        const id = selectedScheduleKey.slice("host:".length);
        if (scopedHostTasks.some((task) => task.id === id)) return selectedScheduleKey;
      }
    }
    if (scopedSchedules[0]) return `botvis:${scopedSchedules[0].id}`;
    if (scopedHostTasks[0]) return `host:${scopedHostTasks[0].id}`;
    return null;
  }, [scopedHostTasks, scopedSchedules, selectedScheduleKey]);

  const selectedBotvisScheduleId = effectiveSelectedKey?.startsWith("botvis:")
    ? effectiveSelectedKey.slice("botvis:".length)
    : null;
  const selectedHostTaskId = effectiveSelectedKey?.startsWith("host:")
    ? effectiveSelectedKey.slice("host:".length)
    : null;

  const loadOccurrences = useCallback(async () => {
    if (!selectedBotvisScheduleId) {
      setOccurrences([]);
      return;
    }
    try {
      const list = await api.listScheduleOccurrences(selectedBotvisScheduleId);
      setOccurrences(list);
    } catch {
      setOccurrences([]);
    }
  }, [api, selectedBotvisScheduleId]);

  useBotvisRefreshEffect(loadOccurrences, activeEnvironmentId);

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
        executorOverride: applySchedulePermissionToExecutorOverride(
          selectionToExecutorOverride(createExecutorSelection, executorCtx.entries, null),
          createPermissionMode,
        ),
        notifyPolicy,
        concurrencyPolicy,
        misfirePolicy,
        maxActiveOccurrences: Math.max(1, Math.trunc(maxActiveOccurrences)),
        enabled: true,
      });
      setName("");
      setCreateExecutorSelection(null);
      setCreatePermissionMode("full-access");
      setShowCreate(false);
      setSelectedScheduleKey(`botvis:${created.id}`);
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
    setNotice(null);
    try {
      const res = await api.triggerSchedule(scheduleId);
      setSelectedScheduleKey(`botvis:${scheduleId}`);
      bumpBotvisEventVersion();
      await loadSchedules();
      await loadOccurrences();
      if (res.skipped) {
        setError(
          localizeBotvisError(res.occurrence?.error, locale) ??
            t(
              "Skipped because the previous run is still in progress.",
              "上一次任务仍在运行中，本次定时执行已自动跳过。",
            ),
        );
      } else {
        setNotice(t("Schedule triggered.", "已触发定时任务执行。"));
        if (res.occurrence?.rootTaskId) {
          openBotvisTaskDrawer(res.occurrence.rootTaskId);
        }
      }
    } catch (err) {
      setError(
        err instanceof Error
          ? (localizeBotvisError(err.message, locale) ?? err.message)
          : t("Failed to trigger schedule", "立即触发失败"),
      );
    } finally {
      setBusyKey(null);
    }
  };

  const handleToggleHostTask = async (task: HostScheduledTaskLike) => {
    if (!activeEnvironmentId) return;
    setBusyKey(`host-toggle:${task.id}`);
    setError(null);
    try {
      await setHostTaskEnabled({
        environmentId: activeEnvironmentId,
        input: { id: task.id as never, enabled: !task.enabled },
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to toggle scheduled task");
    } finally {
      setBusyKey(null);
    }
  };

  const handleRunHostTaskNow = async (taskId: string) => {
    if (!activeEnvironmentId) return;
    setBusyKey(`host-trigger:${taskId}`);
    setError(null);
    try {
      setSelectedScheduleKey(`host:${taskId}`);
      await runHostTaskNow({
        environmentId: activeEnvironmentId,
        input: { id: taskId as never },
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to run scheduled task");
    } finally {
      setBusyKey(null);
    }
  };

  const confirmAction = useCallback(async (message: string): Promise<boolean> => {
    const dialog = requestConfirmDialog(message, { variant: "destructive" });
    if (dialog) return dialog;
    return typeof window !== "undefined" ? window.confirm(message) : true;
  }, []);

  const handleDeleteSchedule = async (schedule: Schedule) => {
    const confirmed = await confirmAction(
      t(
        `Delete schedule "${schedule.name}"? This cannot be undone.`,
        `确定要删除定时任务「${schedule.name}」吗？删除后无法恢复。`,
      ),
    );
    if (!confirmed) return;
    setBusyKey(`delete:${schedule.id}`);
    setError(null);
    setNotice(null);
    try {
      await api.deleteSchedule(schedule.id);
      setCheckedKeys((prev) => {
        const next = new Set(prev);
        next.delete(`botvis:${schedule.id}`);
        return next;
      });
      if (editingKey === `botvis:${schedule.id}`) {
        setEditingKey(null);
        setBotvisEditDraft(null);
      }
      if (aiPanelKey === `botvis:${schedule.id}`) {
        setAiPanelKey(null);
      }
      bumpBotvisEventVersion();
      await loadSchedules();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to delete schedule");
    } finally {
      setBusyKey(null);
    }
  };

  const handleDeleteHostTask = async (taskId: string, taskTitle?: string) => {
    if (!activeEnvironmentId) return;
    const confirmed = await confirmAction(
      t(
        `Delete scheduled task "${taskTitle ?? taskId}"? This cannot be undone.`,
        `确定要删除定时任务「${taskTitle ?? taskId}」吗？删除后无法恢复。`,
      ),
    );
    if (!confirmed) return;
    setBusyKey(`host-delete:${taskId}`);
    setError(null);
    setNotice(null);
    try {
      await deleteHostTask({
        environmentId: activeEnvironmentId,
        input: { id: taskId as never },
      });
      setCheckedKeys((prev) => {
        const next = new Set(prev);
        next.delete(`host:${taskId}`);
        return next;
      });
      if (editingKey === `host:${taskId}`) {
        setEditingKey(null);
        setHostEditDraft(null);
      }
      if (aiPanelKey === `host:${taskId}`) {
        setAiPanelKey(null);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to delete scheduled task");
    } finally {
      setBusyKey(null);
    }
  };

  const startEditingBotvisSchedule = (schedule: Schedule, patch?: ScheduleAiRefinePatch) => {
    const base = createScheduleEditDraft(schedule);
    setBotvisEditDraft(patch ? applyAiPatchToScheduleDraft(base, patch) : base);
    setHostEditDraft(null);
    setEditingKey(`botvis:${schedule.id}`);
  };

  const startEditingHostTask = (task: HostScheduledTaskLike, patch?: ScheduleAiRefinePatch) => {
    const base = createHostTaskEditDraft(task);
    setHostEditDraft(patch ? applyAiPatchToHostTaskDraft(base, patch) : base);
    setBotvisEditDraft(null);
    setEditingKey(`host:${task.id}`);
  };

  const handleSaveBotvisEdit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!selectedSchedule || !botvisEditDraft) return;
    if (
      !botvisEditDraft.name.trim() ||
      !botvisEditDraft.cron.trim() ||
      !botvisEditDraft.promptTemplate.trim()
    ) {
      return;
    }
    setBusyKey(`save:${selectedSchedule.id}`);
    setError(null);
    setNotice(null);
    try {
      await api.updateSchedule(selectedSchedule.id, {
        name: botvisEditDraft.name.trim(),
        botId: botvisEditDraft.botId || selectedSchedule.botId,
        cron: botvisEditDraft.cron.trim(),
        timezone: botvisEditDraft.timezone.trim() || "UTC",
        promptTemplate: botvisEditDraft.promptTemplate.trim(),
        projectScopeMode: botvisEditDraft.projectScopeMode,
        filterTags:
          botvisEditDraft.projectScopeMode === "filter"
            ? parseCsvTokens(botvisEditDraft.filterTagsCsv)
            : [],
        targetProjectIds:
          botvisEditDraft.projectScopeMode === "explicit"
            ? [...botvisEditDraft.targetProjectIds]
            : [],
        inheritBotMemory: botvisEditDraft.inheritBotMemory,
        inheritBotSkills: botvisEditDraft.inheritBotSkills,
        executorOverride: botvisEditDraft.executorOverride,
        notifyPolicy: botvisEditDraft.notifyPolicy,
        concurrencyPolicy: botvisEditDraft.concurrencyPolicy,
        misfirePolicy: botvisEditDraft.misfirePolicy,
        maxActiveOccurrences: Math.max(1, Math.trunc(botvisEditDraft.maxActiveOccurrences)),
        enabled: botvisEditDraft.enabled,
      });
      setEditingKey(null);
      setBotvisEditDraft(null);
      setNotice(t("Schedule saved.", "定时任务已保存。"));
      bumpBotvisEventVersion();
      await loadSchedules();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save schedule");
    } finally {
      setBusyKey(null);
    }
  };

  const handleApplyAiPatchToBotvis = async (schedule: Schedule, patch: ScheduleAiRefinePatch) => {
    setBusyKey(`ai-save:${schedule.id}`);
    setError(null);
    setNotice(null);
    try {
      const updated = await api.updateSchedule(schedule.id, {
        ...(patch.name !== undefined ? { name: patch.name } : {}),
        ...(patch.cron !== undefined ? { cron: patch.cron } : {}),
        ...(patch.timezone !== undefined ? { timezone: patch.timezone } : {}),
        ...(patch.promptTemplate !== undefined ? { promptTemplate: patch.promptTemplate } : {}),
        ...(patch.enabled !== undefined ? { enabled: patch.enabled } : {}),
      });
      if (editingKey === `botvis:${schedule.id}`) {
        setBotvisEditDraft(createScheduleEditDraft(updated));
      }
      setNotice(t("AI adjustments saved.", "AI 调整已保存。"));
      bumpBotvisEventVersion();
      await loadSchedules();
    } finally {
      setBusyKey(null);
    }
  };

  const saveHostTaskPatch = async (
    task: (typeof hostTasks)[number],
    next: {
      readonly title: string;
      readonly prompt: string;
      readonly enabled: boolean;
      readonly modelSelection?: ModelSelection | null | undefined;
    },
  ) => {
    if (!activeEnvironmentId) return;
    const fallbackSystemModelSelection: ModelSelection | null =
      executorCtx.systemDefaultSelection ??
      (executorCtx.fallbackEntry && executorCtx.fallbackModel
        ? {
            instanceId: executorCtx.fallbackEntry.instanceId,
            model: executorCtx.fallbackModel,
          }
        : null);
    const resolvedModelSelection: ModelSelection =
      next.modelSelection !== undefined
        ? (next.modelSelection ?? fallbackSystemModelSelection ?? task.modelSelection)
        : task.modelSelection;
    const nextFollowSystemDefault =
      next.modelSelection !== undefined
        ? next.modelSelection === null
        : (task.followSystemDefault ?? false);
    const result = await upsertHostTask({
      environmentId: activeEnvironmentId,
      input: {
        id: task.id,
        requireExisting: true,
        title: next.title.trim(),
        prompt: next.prompt.trim(),
        enabled: next.enabled,
        schedule:
          task.schedule.type === "webhook" && task.schedule.bot && next.modelSelection !== undefined
            ? {
                ...task.schedule,
                bot: { ...task.schedule.bot, useBotModel: next.modelSelection === null },
              }
            : task.schedule,
        projectId: task.projectId,
        threadId: task.threadId,
        ...(task.threadMode !== undefined ? { threadMode: task.threadMode } : {}),
        workspaceStrategy: task.workspaceStrategy,
        modelSelection: resolvedModelSelection,
        followSystemDefault: nextFollowSystemDefault,
        runtimeMode: task.runtimeMode,
        interactionMode: task.interactionMode,
      },
    });
    if (result._tag === "Failure") throw new Error(t("Could not save task", "任务保存失败"));
  };

  const handleSaveHostEdit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!selectedHostTask || !hostEditDraft) return;
    if (!hostEditDraft.title.trim() || !hostEditDraft.prompt.trim()) return;
    setBusyKey(`host-save:${selectedHostTask.id}`);
    setError(null);
    setNotice(null);
    try {
      await saveHostTaskPatch(selectedHostTask, hostEditDraft);
      setEditingKey(null);
      setHostEditDraft(null);
      setNotice(t("Scheduled task saved.", "定时任务已保存。"));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save scheduled task");
    } finally {
      setBusyKey(null);
    }
  };

  const handleApplyAiPatchToHost = async (
    task: (typeof hostTasks)[number],
    patch: ScheduleAiRefinePatch,
  ) => {
    setBusyKey(`host-ai-save:${task.id}`);
    setError(null);
    setNotice(null);
    try {
      const next = {
        title: patch.name ?? task.title,
        prompt: patch.promptTemplate ?? task.prompt,
        enabled: patch.enabled ?? task.enabled,
      };
      await saveHostTaskPatch(task, next);
      if (editingKey === `host:${task.id}`) {
        setHostEditDraft((prev) => ({
          ...next,
          modelSelection:
            prev !== null
              ? prev.modelSelection
              : task.followSystemDefault
                ? null
                : (task.modelSelection ?? null),
        }));
      }
      setNotice(t("AI adjustments saved.", "AI 调整已保存。"));
    } finally {
      setBusyKey(null);
    }
  };

  const handleBatchSetEnabled = async (enabled: boolean) => {
    const validKeySet = new Set([
      ...schedules.map((s) => `botvis:${s.id}`),
      ...hostTasks.map((task) => `host:${task.id}`),
    ]);
    const activeKeys = [...checkedKeys].filter((k) => validKeySet.has(k));
    if (activeKeys.length === 0) return;

    const { botvisIds, hostIds } = partitionBatchScheduleKeys(activeKeys);
    setBusyKey(enabled ? "batch-enable" : "batch-pause");
    setError(null);
    setNotice(null);

    const results = await Promise.allSettled([
      ...botvisIds.map((id) => api.updateSchedule(id, { enabled })),
      ...(activeEnvironmentId
        ? hostIds.map((id) =>
            setHostTaskEnabled({
              environmentId: activeEnvironmentId,
              input: { id: id as never, enabled },
            }),
          )
        : []),
    ]);

    const failed = results.filter((r) => r.status === "rejected").length;
    const succeeded = results.length - failed;
    if (botvisIds.length > 0) {
      bumpBotvisEventVersion();
      await loadSchedules();
    }
    if (failed > 0) {
      setError(
        t(
          `${succeeded} updated, ${failed} failed.`,
          `批量操作完成：成功 ${succeeded} 项，失败 ${failed} 项。`,
        ),
      );
    } else {
      setNotice(
        enabled
          ? t(`Enabled ${succeeded} schedules.`, `已批量启用 ${succeeded} 个定时任务。`)
          : t(`Paused ${succeeded} schedules.`, `已批量暂停 ${succeeded} 个定时任务。`),
      );
    }
    setBusyKey(null);
  };

  const handleBatchUpdateModel = async () => {
    const validKeySet = new Set([
      ...schedules.map((s) => `botvis:${s.id}`),
      ...hostTasks.map((task) => `host:${task.id}`),
    ]);
    const activeKeys = [...checkedKeys].filter((k) => validKeySet.has(k));
    if (activeKeys.length === 0) return;

    const { botvisIds, hostIds } = partitionBatchScheduleKeys(activeKeys);
    const scheduleById = new Map(schedules.map((s) => [s.id, s]));
    const hostTaskById = new Map(hostTasks.map((task) => [String(task.id), task]));
    const nextHostModelSelection = selectionToHostModelSelection(batchModelSelection);

    setBusyKey("batch-model");
    setError(null);
    setNotice(null);

    const results = await Promise.allSettled([
      ...botvisIds.map((id) => {
        const existing = scheduleById.get(id);
        return api.updateSchedule(id, {
          executorOverride: selectionToExecutorOverride(
            batchModelSelection,
            executorCtx.entries,
            existing?.executorOverride ?? null,
          ),
        });
      }),
      ...hostIds.flatMap((id) => {
        const task = hostTaskById.get(id);
        if (!task) return [];
        return [
          saveHostTaskPatch(task, {
            title: task.title,
            prompt: task.prompt,
            enabled: task.enabled,
            modelSelection: nextHostModelSelection,
          }),
        ];
      }),
    ]);

    const failed = results.filter((r) => r.status === "rejected").length;
    const succeeded = results.length - failed;
    if (botvisIds.length > 0) {
      bumpBotvisEventVersion();
      await loadSchedules();
    }
    setBatchModelDialogOpen(false);
    if (failed > 0) {
      setError(
        t(
          `${succeeded} updated, ${failed} failed.`,
          `批量修改模型完成：成功 ${succeeded} 项，失败 ${failed} 项。`,
        ),
      );
    } else {
      setNotice(
        batchModelSelection
          ? t(
              `Updated agent & model for ${succeeded} schedules.`,
              `已批量更新 ${succeeded} 个定时任务的智能体与模型。`,
            )
          : t(
              `Reset ${succeeded} schedules to follow system default model.`,
              `已将 ${succeeded} 个定时任务恢复为跟随系统默认模型。`,
            ),
      );
    }
    setBusyKey(null);
  };

  const handleBatchDelete = async () => {
    const validKeySet = new Set([
      ...schedules.map((s) => `botvis:${s.id}`),
      ...hostTasks.map((task) => `host:${task.id}`),
    ]);
    const activeKeys = [...checkedKeys].filter((k) => validKeySet.has(k));
    if (activeKeys.length === 0) return;

    const confirmed = await confirmAction(
      t(
        `Delete ${activeKeys.length} selected schedules? This cannot be undone.`,
        `确定要删除已勾选的 ${activeKeys.length} 个定时任务吗？删除后无法恢复。`,
      ),
    );
    if (!confirmed) return;

    const { botvisIds, hostIds } = partitionBatchScheduleKeys(activeKeys);
    setBusyKey("batch-delete");
    setError(null);
    setNotice(null);

    const results = await Promise.allSettled([
      ...botvisIds.map((id) => api.deleteSchedule(id)),
      ...(activeEnvironmentId
        ? hostIds.map((id) =>
            deleteHostTask({
              environmentId: activeEnvironmentId,
              input: { id: id as never },
            }),
          )
        : []),
    ]);

    const failed = results.filter((r) => r.status === "rejected").length;
    const succeeded = results.length - failed;
    setCheckedKeys(new Set());
    if (editingKey && activeKeys.includes(editingKey)) {
      setEditingKey(null);
      setBotvisEditDraft(null);
      setHostEditDraft(null);
    }
    if (aiPanelKey && activeKeys.includes(aiPanelKey)) {
      setAiPanelKey(null);
    }
    if (botvisIds.length > 0) {
      bumpBotvisEventVersion();
      await loadSchedules();
    }
    if (failed > 0) {
      setError(
        t(
          `Deleted ${succeeded} schedules, ${failed} failed.`,
          `批量删除完成：成功 ${succeeded} 项，失败 ${failed} 项。`,
        ),
      );
    } else {
      setNotice(t(`Deleted ${succeeded} schedules.`, `已批量删除 ${succeeded} 个定时任务。`));
    }
    setBusyKey(null);
  };

  const selectedSchedule = selectedBotvisScheduleId
    ? (schedules.find((s) => s.id === selectedBotvisScheduleId) ?? null)
    : null;
  const selectedHostTask = selectedHostTaskId
    ? (hostTasks.find((task) => task.id === selectedHostTaskId) ?? null)
    : null;
  const totalScheduleCount = schedules.length + hostTasks.length;
  const scopedTotalScheduleCount = scopedSchedules.length + scopedHostTasks.length;
  const activeFilterBotName = botFilterId ? (botNameById.get(botFilterId) ?? botFilterId) : null;

  const filteredBotvisSchedules = useMemo(
    () =>
      scopedSchedules.filter((schedule) =>
        matchesScheduleFilter(
          {
            enabled: schedule.enabled,
            name: schedule.name,
            prompt: schedule.promptTemplate,
            ownerLabel: botNameById.get(schedule.botId) ?? schedule.botId,
            scheduleText: `${schedule.cron} ${schedule.timezone}`,
          },
          statusFilter,
          searchQuery,
        ),
      ),
    [botNameById, scopedSchedules, searchQuery, statusFilter],
  );

  const filteredHostTasks = useMemo(
    () =>
      scopedHostTasks.filter((task) => {
        const assoc = resolveHostScheduledTaskAssociation(task, {
          bots,
          conversations,
          hostProjects,
          botvisProjects: projects,
        });
        return matchesScheduleFilter(
          {
            enabled: task.enabled,
            name: task.title,
            prompt: task.prompt,
            ownerLabel: assoc.botName ?? assoc.projectName ?? task.projectId,
            scheduleText: formatHostScheduleSummary(task.schedule, locale),
          },
          statusFilter,
          searchQuery,
        );
      }),
    [
      bots,
      conversations,
      hostProjects,
      locale,
      projects,
      scopedHostTasks,
      searchQuery,
      statusFilter,
    ],
  );

  const visibleKeys = useMemo(
    () => [
      ...filteredBotvisSchedules.map((s) => `botvis:${s.id}`),
      ...filteredHostTasks.map((task) => `host:${task.id}`),
    ],
    [filteredBotvisSchedules, filteredHostTasks],
  );

  const validAllKeySet = useMemo(
    () =>
      new Set([
        ...scopedSchedules.map((s) => `botvis:${s.id}`),
        ...scopedHostTasks.map((task) => `host:${task.id}`),
      ]),
    [scopedHostTasks, scopedSchedules],
  );

  const activeCheckedCount = useMemo(
    () => [...checkedKeys].filter((key) => validAllKeySet.has(key)).length,
    [checkedKeys, validAllKeySet],
  );
  const visibleCheckedCount = useMemo(
    () => visibleKeys.filter((key) => checkedKeys.has(key)).length,
    [checkedKeys, visibleKeys],
  );
  const allVisibleChecked = visibleKeys.length > 0 && visibleCheckedCount === visibleKeys.length;
  const someVisibleChecked = visibleCheckedCount > 0 && !allVisibleChecked;
  const enabledCount = useMemo(
    () =>
      scopedSchedules.filter((s) => s.enabled).length +
      scopedHostTasks.filter((task) => task.enabled).length,
    [scopedHostTasks, scopedSchedules],
  );
  const pausedCount = scopedTotalScheduleCount - enabledCount;

  const formatScopeMode = (mode: ScheduleProjectScopeMode): string => {
    switch (mode) {
      case "none":
        return t("Bot only (no project fan-out)", "仅 Bot 执行（不拆分项目）");
      case "inherit_bot":
        return t("Inherit bot scope (all projects)", "继承 Bot 范围（按项目拆分）");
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

  const formatNotifyPolicy = (policy: ScheduleNotifyPolicy | undefined): string => {
    switch (policy) {
      case "on_report":
        return t("Silent unless report", "静默（仅异常/汇报提醒）");
      case "on_failure":
        return t("Silent unless failed", "静默（仅失败提醒）");
      default:
        return t("Always notify", "每次提醒");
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
      <Button
        size="xs"
        variant="outline"
        data-testid="schedules-open-execution-records"
        onClick={() => {
          if (getClientSettings().sidebarViewSwitcherEnabled) {
            setSidebarViewMode("tasks");
          } else {
            openSessionCenter({ groupingMode: "tasks", statusFilter: "all" });
          }
          if (optionalSidebar) {
            if (optionalSidebar.isMobile) {
              optionalSidebar.setOpenMobile(true);
            } else {
              optionalSidebar.setOpen(true);
            }
          }
        }}
      >
        <HistoryIcon className="size-3.5" />
        <span className="hidden sm:inline">{t("Execution Records", "执行记录")}</span>
        {taskViewBadge ? (
          <span
            className={
              taskViewBadge.tone === "pending_approval"
                ? "inline-flex h-4 min-w-4 items-center justify-center rounded-md bg-warning-surface px-1 font-mono text-[10px] leading-none font-semibold tabular-nums text-warning-foreground"
                : taskViewBadge.tone === "running"
                  ? "inline-flex h-4 min-w-4 items-center justify-center rounded-md bg-sky-500/15 px-1 font-mono text-[10px] leading-none font-semibold tabular-nums text-sky-700 dark:text-sky-300"
                  : "inline-flex h-4 min-w-4 items-center justify-center rounded-md bg-success/15 px-1 font-mono text-[10px] leading-none font-semibold tabular-nums text-success-foreground"
            }
          >
            {taskViewBadge.text}
          </span>
        ) : null}
      </Button>
      {activeEnvironmentId && supportsBotHooks ? (
        <Button
          size="xs"
          variant="outline"
          onClick={() =>
            setEditorDialog({
              kind: "bot",
              environmentId: activeEnvironmentId,
              schedule: null,
              webhook: true,
            })
          }
        >
          <PlusIcon className="size-3.5" />
          <span className="hidden md:inline">{t("New webhook", "新建 Webhook")}</span>
        </Button>
      ) : null}
      <Button
        size="xs"
        variant="outline"
        onClick={() => {
          if (activeEnvironmentId) {
            setEditorDialog({
              kind: "bot",
              environmentId: activeEnvironmentId,
              schedule: null,
            });
          } else {
            if (botFilterId && bots.some((b) => b.id === botFilterId)) {
              setBotId(botFilterId);
            }
            setShowCreate((prev) => !prev);
          }
        }}
      >
        <PlusIcon className="size-3.5" />
        {t("New Schedule", "新建定时任务")}
      </Button>
      <Button
        size="xs"
        variant="ghost"
        disabled={loading}
        onClick={() => {
          void loadSchedules();
          hostTasksQuery.refresh();
        }}
      >
        <RefreshCwIcon className="size-3.5" />
        {t("Refresh", "刷新")}
      </Button>
    </div>
  );

  const body = (
    <div
      className={
        embedded
          ? "mx-auto flex w-full min-w-0 max-w-7xl flex-1 flex-col gap-3.5 lg:h-full lg:min-h-0"
          : "mx-auto flex w-full min-w-0 max-w-7xl flex-1 flex-col gap-5 lg:h-full lg:min-h-0"
      }
    >
      {embedded ? (
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2">
          <div className="space-y-1">
            <h2 className="text-lg font-semibold tracking-tight text-foreground">
              {t("Scheduled Tasks", "定时任务")}
            </h2>
            <p className="text-xs text-muted-foreground">
              {t(
                "Manage schedules, webhooks and runs across Bots and projects.",
                "管理 Bot 与项目的定时任务、Webhook 和执行记录。",
              )}
            </p>
          </div>
          {headerActions}
        </div>
      ) : null}
      {error ? (
        <div className="shrink-0 rounded-lg border border-destructive/30 bg-destructive/8 px-3 py-2 text-xs text-destructive-foreground">
          {error}
        </div>
      ) : null}
      {notice ? (
        <div className="flex shrink-0 items-center justify-between gap-2 rounded-lg border border-emerald-500/30 bg-emerald-500/8 px-3 py-2 text-xs text-foreground">
          <span>{notice}</span>
          <button
            type="button"
            onClick={() => setNotice(null)}
            className="text-muted-foreground hover:text-foreground"
            aria-label={t("Dismiss notice", "关闭提示")}
          >
            <XIcon className="size-3.5" />
          </button>
        </div>
      ) : null}

      {/* Structured New Schedule Form */}
      {showCreate ? (
        <form
          onSubmit={(e) => void handleCreateSchedule(e)}
          className="max-h-[55vh] shrink-0 overflow-y-auto workspace-card text-xs"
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
                  setTargetScope(
                    next === "none" ? "bot" : next === "explicit" ? "project" : "portfolio",
                  );
                }}
              >
                <SelectTrigger size="compact" aria-label={t("Project Scope Mode", "项目范围策略")}>
                  <SelectValue>{formatScopeMode(projectScopeMode)}</SelectValue>
                </SelectTrigger>
                <SelectPopup align="start" alignItemWithTrigger={false}>
                  <SelectItem hideIndicator value="none">
                    {formatScopeMode("none")}
                  </SelectItem>
                  <SelectItem hideIndicator value="explicit">
                    {formatScopeMode("explicit")}
                  </SelectItem>
                  <SelectItem hideIndicator value="filter">
                    {formatScopeMode("filter")}
                  </SelectItem>
                  <SelectItem hideIndicator value="inherit_bot">
                    {formatScopeMode("inherit_bot")}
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

            <div className="space-y-1.5 sm:col-span-2">
              <span className="block text-[11px] font-medium text-foreground">
                {t("Agent & Model", "智能体与模型")}
              </span>
              <ScheduleExecutorPicker
                value={createExecutorSelection}
                onChange={setCreateExecutorSelection}
                disabled={busyKey !== null}
              />
            </div>

            <div className="space-y-1 sm:col-span-2">
              <span className="block text-[11px] font-medium text-foreground">
                {t("Execution Permission", "执行权限策略")}
              </span>
              <Select
                value={createPermissionMode}
                onValueChange={(value) => {
                  if (value) {
                    setCreatePermissionMode(value as SchedulePermissionSelectValue);
                  }
                }}
              >
                <SelectTrigger size="sm">
                  <SelectValue>
                    {formatSchedulePermissionLabel(createPermissionMode, t)}
                  </SelectValue>
                </SelectTrigger>
                <SelectPopup>
                  <SelectItem hideIndicator value="full-access">
                    {formatSchedulePermissionLabel("full-access", t)}
                  </SelectItem>
                  <SelectItem hideIndicator value="inherit_bot">
                    {formatSchedulePermissionLabel("inherit_bot", t)}
                  </SelectItem>
                  <SelectItem hideIndicator value="auto-accept-edits">
                    {formatSchedulePermissionLabel("auto-accept-edits", t)}
                  </SelectItem>
                  <SelectItem hideIndicator value="approval-required">
                    {formatSchedulePermissionLabel("approval-required", t)}
                  </SelectItem>
                </SelectPopup>
              </Select>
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

            <div className="space-y-1 sm:col-span-2">
              <span className="block text-[11px] font-medium text-foreground">
                {t("Notification Mode", "提醒方式")}
              </span>
              <Select
                value={notifyPolicy}
                onValueChange={(value) => {
                  if (value) setNotifyPolicy(value as ScheduleNotifyPolicy);
                }}
              >
                <SelectTrigger size="compact" aria-label={t("Notification Mode", "提醒方式")}>
                  <SelectValue>{formatNotifyPolicy(notifyPolicy)}</SelectValue>
                </SelectTrigger>
                <SelectPopup align="start" alignItemWithTrigger={false}>
                  <SelectItem hideIndicator value="always">
                    {formatNotifyPolicy("always")}
                  </SelectItem>
                  <SelectItem hideIndicator value="on_report">
                    {formatNotifyPolicy("on_report")}
                  </SelectItem>
                  <SelectItem hideIndicator value="on_failure">
                    {formatNotifyPolicy("on_failure")}
                  </SelectItem>
                </SelectPopup>
              </Select>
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
                <BotvisProjectPicker
                  projects={projects}
                  mode="multiple"
                  compact
                  suggestionsPlacement="inline"
                  selectedIds={selectedProjectIds}
                  onChange={setSelectedProjectIds}
                  ariaLabel={t("Target Projects", "目标项目")}
                  placeholder={t(
                    "Type keywords to pick target projects...",
                    "输入关键词搜索并选择目标项目...",
                  )}
                />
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
      <div className="grid workspace-card overflow-hidden bg-background lg:min-h-0 lg:flex-1 lg:grid-cols-[minmax(0,22rem)_minmax(0,1fr)] lg:grid-rows-[minmax(0,1fr)]">
        {/* Left Pane: Hairline-Divided Schedule List */}
        <section
          aria-label={t("Schedule list", "定时任务列表")}
          className="flex min-h-0 flex-col border-b border-border lg:border-r lg:border-b-0"
        >
          <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border bg-card px-4 py-3 text-sm">
            <div className="flex items-center gap-2">
              {totalScheduleCount > 0 ? (
                <Checkbox
                  aria-label={t("Select all visible schedules", "全选当前列表任务")}
                  checked={allVisibleChecked}
                  indeterminate={someVisibleChecked}
                  disabled={busyKey !== null || visibleKeys.length === 0}
                  onCheckedChange={() =>
                    setCheckedKeys((prev) => toggleCheckAllVisibleKeys(prev, visibleKeys))
                  }
                />
              ) : null}
              <span className="font-medium text-foreground">
                {t("Configured Schedules", "已配置任务")}
              </span>
            </div>
            <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
              {visibleKeys.length === totalScheduleCount
                ? totalScheduleCount
                : `${visibleKeys.length} / ${totalScheduleCount}`}
            </span>
          </div>

          {totalScheduleCount > 0 || botFilterId ? (
            <div className="shrink-0 space-y-2 border-b border-border bg-card/40 px-3 py-2 text-xs">
              <div className="relative">
                <SearchIcon className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
                <Input
                  size="compact"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder={t("Search name, Bot, or prompt...", "搜索任务名称、Bot 或指令...")}
                  className="pl-8"
                />
              </div>

              {bots.length > 0 || botFilterId ? (
                <div className="flex items-center gap-1.5" data-botvis-schedules-bot-filter="">
                  <Select
                    value={botFilterId ?? "__all__"}
                    onValueChange={(value) => handleBotFilterChange(value)}
                  >
                    <SelectTrigger
                      size="sm"
                      className="h-7 min-w-0 flex-1 text-[11px]"
                      aria-label={t("Filter by Bot", "按 Bot 筛选")}
                    >
                      <BotIcon className="size-3 shrink-0 text-muted-foreground" />
                      <SelectValue>
                        {activeFilterBotName
                          ? t(`Bot: ${activeFilterBotName}`, `当前 Bot：${activeFilterBotName}`)
                          : t("All Bots", "全部 Bot")}
                      </SelectValue>
                    </SelectTrigger>
                    <SelectPopup>
                      <SelectItem value="__all__">{t("All Bots", "全部 Bot")}</SelectItem>
                      {bots.map((bot) => (
                        <SelectItem key={bot.id} value={bot.id}>
                          {bot.name}
                        </SelectItem>
                      ))}
                    </SelectPopup>
                  </Select>
                  {botFilterId ? (
                    <Button
                      type="button"
                      size="xs"
                      variant="ghost"
                      className="shrink-0 text-[11px]"
                      onClick={() => handleBotFilterChange(null)}
                    >
                      <XIcon className="size-3" />
                      {t("All", "查看全部")}
                    </Button>
                  ) : null}
                </div>
              ) : null}

              <div className="flex flex-wrap items-center gap-1">
                {(
                  [
                    {
                      id: "all" as const,
                      label: t(
                        `All (${scopedTotalScheduleCount})`,
                        `全部 (${scopedTotalScheduleCount})`,
                      ),
                    },
                    {
                      id: "enabled" as const,
                      label: t(`Enabled (${enabledCount})`, `已启用 (${enabledCount})`),
                    },
                    {
                      id: "paused" as const,
                      label: t(`Paused (${pausedCount})`, `已暂停 (${pausedCount})`),
                    },
                  ] as const
                ).map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setStatusFilter(item.id)}
                    className={`rounded-md px-2 py-0.5 text-[11px] transition-colors ${
                      statusFilter === item.id
                        ? "bg-accent font-medium text-foreground"
                        : "text-muted-foreground hover:bg-accent/50 hover:text-foreground"
                    }`}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            </div>
          ) : null}

          {activeCheckedCount > 0 ? (
            <div
              className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-primary/25 bg-primary/8 px-3 py-2 text-xs"
              data-botvis-schedules-batch-bar=""
            >
              <div className="flex items-center gap-1.5 font-medium text-foreground">
                <span className="font-mono tabular-nums">
                  {t(`${activeCheckedCount} selected`, `已选 ${activeCheckedCount} 项`)}
                </span>
                <button
                  type="button"
                  onClick={() => setCheckedKeys(new Set())}
                  className="text-[11px] font-normal text-muted-foreground hover:text-foreground hover:underline"
                >
                  {t("Clear", "取消")}
                </button>
              </div>
              <div className="flex flex-wrap items-center gap-1">
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  disabled={busyKey !== null}
                  onClick={() => void handleBatchSetEnabled(true)}
                >
                  <CheckIcon className="size-3" />
                  {busyKey === "batch-enable"
                    ? t("Enabling...", "启用中...")
                    : t("Enable", "批量启用")}
                </Button>
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  disabled={busyKey !== null}
                  onClick={() => void handleBatchSetEnabled(false)}
                >
                  <PauseIcon className="size-3" />
                  {busyKey === "batch-pause"
                    ? t("Pausing...", "暂停中...")
                    : t("Pause", "批量暂停")}
                </Button>
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  disabled={busyKey !== null}
                  onClick={() => {
                    setBatchModelSelection(null);
                    setBatchModelDialogOpen(true);
                  }}
                >
                  <BotIcon className="size-3" />
                  {busyKey === "batch-model"
                    ? t("Updating...", "修改中...")
                    : t("Set Model", "批量改模型")}
                </Button>
                <Button
                  type="button"
                  size="xs"
                  variant="destructive-outline"
                  disabled={busyKey !== null}
                  onClick={() => void handleBatchDelete()}
                >
                  <Trash2Icon className="size-3" />
                  {busyKey === "batch-delete"
                    ? t("Deleting...", "删除中...")
                    : t("Delete", "批量删除")}
                </Button>
              </div>
            </div>
          ) : null}

          {totalScheduleCount === 0 ? (
            <div className="px-4 py-14 text-center text-xs text-muted-foreground">
              {loading || hostTasksQuery.isPending
                ? t("Loading schedules...", "正在加载定时任务...")
                : t(
                    "No schedules configured yet. Create one to run recurring workflows.",
                    "暂未配置定时任务。新建一个计划以自动执行例行工作流。",
                  )}
            </div>
          ) : visibleKeys.length === 0 ? (
            <div className="px-4 py-12 text-center text-xs text-muted-foreground">
              {t("No schedules match your current filter.", "当前筛选条件下没有匹配的定时任务。")}
            </div>
          ) : (
            <div className="max-h-[45vh] min-h-0 flex-1 divide-y divide-border overflow-y-auto overscroll-y-contain lg:max-h-none">
              {filteredBotvisSchedules.map((schedule) => {
                const rowKey = `botvis:${schedule.id}`;
                const selected = effectiveSelectedKey === rowKey;
                const isChecked = checkedKeys.has(rowKey);
                const resolvedBot = botNameById.get(schedule.botId) ?? schedule.botId;
                return (
                  <div
                    key={rowKey}
                    onClick={() => handleSelectScheduleRow(rowKey)}
                    className={`relative cursor-pointer space-y-2 px-3.5 py-3 text-xs transition-colors ${
                      selected
                        ? "bg-sidebar-row-selected"
                        : isChecked
                          ? "bg-primary/5"
                          : "hover:bg-muted/30"
                    }`}
                  >
                    {selected ? (
                      <span aria-hidden className="absolute inset-y-0 left-0 w-0.5 bg-foreground" />
                    ) : null}

                    <div className="flex items-start justify-between gap-2">
                      <div className="flex min-w-0 flex-1 items-start gap-2">
                        <div onClick={(e) => e.stopPropagation()} className="pt-0.5">
                          <Checkbox
                            aria-label={t(`Select ${schedule.name}`, `勾选 ${schedule.name}`)}
                            checked={isChecked}
                            disabled={busyKey !== null}
                            onCheckedChange={() =>
                              setCheckedKeys((prev) => toggleCheckedKey(prev, rowKey))
                            }
                          />
                        </div>
                        <div className="min-w-0 flex-1 space-y-0.5">
                          <div className="flex items-center gap-1.5">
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
                          <div className="flex flex-wrap items-center gap-1.5 pl-3 font-mono text-[11px] text-muted-foreground">
                            <code className="rounded border border-border bg-card px-1.5 py-px text-foreground">
                              {schedule.cron}
                            </code>
                            <span>{schedule.timezone}</span>
                          </div>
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

                    <div className="flex flex-wrap items-center gap-1.5 pl-6">
                      <ScheduleExecutorBadge
                        selection={executorSpecToSelection(schedule.executorOverride)}
                        entries={executorCtx.entries}
                        systemDefaultSelection={executorCtx.systemDefaultSelection}
                        fallbackEntry={executorCtx.fallbackEntry}
                        fallbackModel={executorCtx.fallbackModel}
                        compact
                      />
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 pl-6 text-[11px] text-muted-foreground">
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

              {filteredHostTasks.map((task) => {
                const rowKey = `host:${task.id}`;
                const selected = effectiveSelectedKey === rowKey;
                const isChecked = checkedKeys.has(rowKey);
                const assoc = resolveHostScheduledTaskAssociation(task, {
                  bots,
                  conversations,
                  hostProjects,
                  botvisProjects: projects,
                });
                const ownerLabel = assoc.botName ?? assoc.projectName ?? task.projectId;
                return (
                  <div
                    key={rowKey}
                    onClick={() => handleSelectScheduleRow(rowKey)}
                    className={`relative cursor-pointer space-y-2 px-3.5 py-3 text-xs transition-colors ${
                      selected
                        ? "bg-sidebar-row-selected"
                        : isChecked
                          ? "bg-primary/5"
                          : "hover:bg-muted/30"
                    }`}
                  >
                    {selected ? (
                      <span aria-hidden className="absolute inset-y-0 left-0 w-0.5 bg-foreground" />
                    ) : null}

                    <div className="flex items-start justify-between gap-2">
                      <div className="flex min-w-0 flex-1 items-start gap-2">
                        <div onClick={(e) => e.stopPropagation()} className="pt-0.5">
                          <Checkbox
                            aria-label={t(`Select ${task.title}`, `勾选 ${task.title}`)}
                            checked={isChecked}
                            disabled={busyKey !== null}
                            onCheckedChange={() =>
                              setCheckedKeys((prev) => toggleCheckedKey(prev, rowKey))
                            }
                          />
                        </div>
                        <div className="min-w-0 flex-1 space-y-0.5">
                          <div className="flex items-center gap-1.5">
                            <span
                              className={`size-1.5 shrink-0 rounded-full ${
                                task.enabled
                                  ? "bg-emerald-600 dark:bg-emerald-500"
                                  : "bg-muted-foreground/45"
                              }`}
                            />
                            <span className="truncate text-[13px] font-medium text-foreground">
                              {task.title}
                            </span>
                          </div>
                          <div className="flex flex-wrap items-center gap-1.5 pl-3 font-mono text-[11px] text-muted-foreground">
                            <code className="rounded border border-border bg-card px-1.5 py-px text-foreground">
                              {formatHostScheduleSummary(task.schedule, locale)}
                            </code>
                            {hostTimeZone ? <span>{hostTimeZone}</span> : null}
                          </div>
                        </div>
                      </div>

                      <div
                        onClick={(e) => e.stopPropagation()}
                        className="flex shrink-0 items-center gap-2 pt-0.5"
                      >
                        <Switch
                          size="sm"
                          aria-label={
                            task.enabled
                              ? t("Pause schedule", "暂停定时任务")
                              : t("Enable schedule", "启用定时任务")
                          }
                          disabled={busyKey !== null}
                          checked={task.enabled}
                          onCheckedChange={() => void handleToggleHostTask(task)}
                        />
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5 pl-6">
                      {task.schedule.type === "webhook" && task.schedule.bot?.useBotModel ? (
                        <span className="text-xs text-muted-foreground">
                          {t("Bot default", "跟随 Bot 模型")}
                        </span>
                      ) : (
                        <ScheduleExecutorBadge
                          selection={
                            task.followSystemDefault
                              ? null
                              : hostModelSelectionToSelection(task.modelSelection)
                          }
                          entries={executorCtx.entries}
                          systemDefaultSelection={executorCtx.systemDefaultSelection}
                          fallbackEntry={executorCtx.fallbackEntry}
                          fallbackModel={executorCtx.fallbackModel}
                          compact
                        />
                      )}
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 pl-6 text-[11px] text-muted-foreground">
                      <span className="truncate font-mono">{ownerLabel}</span>
                      <div className="flex shrink-0 items-center gap-2">
                        {task.nextRunAt ? (
                          <span className="font-mono tabular-nums">
                            {t("Next", "下次")} {formatRelativeTime(task.nextRunAt)}
                          </span>
                        ) : null}
                        {task.schedule.type !== "webhook" && (
                          <Button
                            size="xs"
                            variant="outline"
                            disabled={busyKey !== null}
                            onClick={(e) => {
                              e.stopPropagation();
                              void handleRunHostTaskNow(task.id);
                            }}
                          >
                            <PlayIcon className="size-3" />
                            {busyKey === `host-trigger:${task.id}`
                              ? t("Running...", "执行中...")
                              : t("Run Now", "立即运行")}
                          </Button>
                        )}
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
          ref={detailPaneRef}
          aria-label={t("Occurrence history", "执行记录")}
          className="min-h-0 min-w-0 bg-background text-xs lg:overflow-y-auto lg:overscroll-y-contain"
        >
          {!selectedSchedule && !selectedHostTask ? (
            <div className="flex h-full min-h-[240px] flex-col items-center justify-center gap-3 px-6 py-12 text-center">
              <CalendarClockIcon aria-hidden="true" className="size-7 text-muted-foreground/60" />
              <div className="space-y-1">
                <p className="text-sm font-medium text-foreground">
                  {totalScheduleCount === 0
                    ? t("No schedule selected", "尚未创建定时任务")
                    : t("Select a schedule", "选择一个定时任务")}
                </p>
                <p className="max-w-xs text-xs leading-relaxed text-muted-foreground">
                  {t(
                    "Inspect its schedule policy, target executor, and execution history.",
                    "查看执行策略、模型配置与历史运行记录。",
                  )}
                </p>
              </div>
              {totalScheduleCount === 0 ? (
                <Button
                  size="xs"
                  onClick={() => {
                    if (activeEnvironmentId) {
                      setEditorDialog({
                        kind: "bot",
                        environmentId: activeEnvironmentId,
                        schedule: null,
                      });
                    } else {
                      setShowCreate(true);
                    }
                  }}
                >
                  <PlusIcon className="size-3.5" />
                  <span>{t("New Schedule", "新建定时任务")}</span>
                </Button>
              ) : null}
            </div>
          ) : selectedHostTask ? (
            <div className="flex flex-col">
              <div className="space-y-2.5 border-b border-border p-4">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0 space-y-1">
                    <div className="flex items-center gap-2">
                      <span
                        className={`size-2 shrink-0 rounded-full ${
                          selectedHostTask.enabled
                            ? "bg-emerald-600 dark:bg-emerald-500"
                            : "bg-muted-foreground/45"
                        }`}
                      />
                      <h3 className="wrap-anywhere text-base font-semibold tracking-tight text-foreground">
                        {selectedHostTask.title}
                      </h3>
                      <span className="font-mono text-[11px] text-muted-foreground">
                        {selectedHostTask.enabled ? t("Enabled", "已启用") : t("Paused", "已暂停")}
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 font-mono text-[11px] text-muted-foreground">
                      <span className="text-foreground">
                        {formatHostScheduleSummary(selectedHostTask.schedule, locale)}
                      </span>
                      {hostTimeZone ? <span>{hostTimeZone}</span> : null}
                      {(() => {
                        const assoc = resolveHostScheduledTaskAssociation(selectedHostTask, {
                          bots,
                          conversations,
                          hostProjects,
                          botvisProjects: projects,
                        });
                        return (
                          <>
                            {assoc.botName ? (
                              <span>
                                {t("Bot", "Bot")}: {assoc.botName}
                              </span>
                            ) : null}
                            {assoc.projectName ? (
                              <span>
                                {t("Project", "项目")}: {assoc.projectName}
                              </span>
                            ) : null}
                          </>
                        );
                      })()}
                    </div>
                  </div>

                  <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                    {selectedHostTask.schedule.type !== "webhook" && (
                      <Button
                        size="xs"
                        variant={
                          aiPanelKey === `host:${selectedHostTask.id}` ? "default" : "outline"
                        }
                        disabled={busyKey !== null}
                        onClick={() =>
                          setAiPanelKey((prev) =>
                            prev === `host:${selectedHostTask.id}`
                              ? null
                              : `host:${selectedHostTask.id}`,
                          )
                        }
                      >
                        <SparklesIcon className="size-3" />
                        {t("AI Adjust", "AI 调整")}
                      </Button>
                    )}
                    {selectedHostTask.schedule.type !== "webhook" && (
                      <Button
                        size="xs"
                        variant={
                          editingKey === `host:${selectedHostTask.id}` ? "default" : "outline"
                        }
                        disabled={busyKey !== null}
                        onClick={() => {
                          if (editingKey === `host:${selectedHostTask.id}`) {
                            setEditingKey(null);
                            setHostEditDraft(null);
                          } else {
                            startEditingHostTask(selectedHostTask);
                          }
                        }}
                      >
                        <PencilIcon className="size-3" />
                        {t("Edit", "编辑")}
                      </Button>
                    )}
                    <Button
                      size="xs"
                      variant="outline"
                      disabled={busyKey !== null}
                      onClick={() => void handleToggleHostTask(selectedHostTask)}
                    >
                      {selectedHostTask.enabled ? t("Pause", "暂停") : t("Enable", "启用")}
                    </Button>
                    {selectedHostTask.schedule.type !== "webhook" && (
                      <Button
                        size="xs"
                        disabled={busyKey !== null}
                        onClick={() => void handleRunHostTaskNow(selectedHostTask.id)}
                      >
                        <PlayIcon className="size-3" />
                        {busyKey === `host-trigger:${selectedHostTask.id}`
                          ? t("Running...", "执行中...")
                          : t("Run Now", "立即运行")}
                      </Button>
                    )}
                    {activeEnvironmentId ? (
                      <Button
                        size="xs"
                        variant="ghost"
                        onClick={() => {
                          const fullHostTask =
                            hostTasksQuery.data?.tasks.find(
                              (entry) => entry.id === selectedHostTask.id,
                            ) ?? null;
                          if (!fullHostTask) return;
                          setEditorDialog({
                            kind: "project",
                            environmentId: activeEnvironmentId,
                            task: fullHostTask,
                          });
                        }}
                      >
                        <Settings2Icon className="size-3" />
                        {selectedHostTask.schedule.type === "webhook"
                          ? t("Edit", "编辑")
                          : t("Advanced", "高级")}
                      </Button>
                    ) : null}
                    <Button
                      size="xs"
                      variant="ghost-destructive"
                      disabled={busyKey !== null}
                      aria-label={t("Delete schedule", "删除定时任务")}
                      onClick={() =>
                        void handleDeleteHostTask(selectedHostTask.id, selectedHostTask.title)
                      }
                    >
                      <Trash2Icon className="size-3" />
                    </Button>
                  </div>
                </div>

                {selectedHostTask.schedule.type === "webhook" && activeEnvironmentId ? (
                  <div className="space-y-2">
                    <WebhookEndpointField
                      environmentId={activeEnvironmentId}
                      task={selectedHostTask}
                    />
                    <Button
                      size="xs"
                      variant="outline"
                      onClick={() => setDeliveriesId(selectedHostTask.id)}
                    >
                      {t("Deliveries", "投递记录")}
                    </Button>
                    {deliveriesId === selectedHostTask.id ? (
                      <WebhookDeliveriesDialog
                        environmentId={activeEnvironmentId}
                        task={selectedHostTask}
                        onClose={() => setDeliveriesId(null)}
                      />
                    ) : null}
                  </div>
                ) : null}
                {editingKey === `host:${selectedHostTask.id}` && hostEditDraft ? (
                  <form
                    onSubmit={(e) => void handleSaveHostEdit(e)}
                    className="space-y-2.5 workspace-card p-3"
                  >
                    <label className="block space-y-1">
                      <span className="text-[11px] font-medium text-foreground">
                        {t("Title", "任务名称")}
                      </span>
                      <Input
                        size="compact"
                        required
                        value={hostEditDraft.title}
                        onChange={(e) =>
                          setHostEditDraft((prev) =>
                            prev ? { ...prev, title: e.target.value } : prev,
                          )
                        }
                      />
                    </label>
                    <div className="space-y-1.5">
                      <span className="block text-[11px] font-medium text-foreground">
                        {t("Agent & Model", "智能体与模型")}
                      </span>
                      <ScheduleExecutorPicker
                        value={hostModelSelectionToSelection(hostEditDraft.modelSelection)}
                        onChange={(next) =>
                          setHostEditDraft((prev) =>
                            prev
                              ? { ...prev, modelSelection: selectionToHostModelSelection(next) }
                              : prev,
                          )
                        }
                        disabled={busyKey === `host-save:${selectedHostTask.id}`}
                      />
                    </div>
                    <label className="block space-y-1">
                      <span className="text-[11px] font-medium text-foreground">
                        {t("Prompt", "执行指令内容")}
                      </span>
                      <Textarea
                        size="sm"
                        rows={5}
                        required
                        value={hostEditDraft.prompt}
                        onChange={(e) =>
                          setHostEditDraft((prev) =>
                            prev ? { ...prev, prompt: e.target.value } : prev,
                          )
                        }
                      />
                    </label>
                    <div className="flex items-center justify-between gap-2 pt-1">
                      <label className="flex items-center gap-2 text-[11px] text-foreground">
                        <Switch
                          size="sm"
                          checked={hostEditDraft.enabled}
                          onCheckedChange={(checked) =>
                            setHostEditDraft((prev) =>
                              prev ? { ...prev, enabled: checked } : prev,
                            )
                          }
                        />
                        <span>
                          {hostEditDraft.enabled ? t("Enabled", "已启用") : t("Paused", "已暂停")}
                        </span>
                      </label>
                      <div className="flex items-center gap-1.5">
                        <Button
                          type="button"
                          size="xs"
                          variant="ghost"
                          onClick={() => {
                            setEditingKey(null);
                            setHostEditDraft(null);
                          }}
                        >
                          {t("Cancel", "取消")}
                        </Button>
                        <Button
                          type="submit"
                          size="xs"
                          disabled={busyKey === `host-save:${selectedHostTask.id}`}
                        >
                          {busyKey === `host-save:${selectedHostTask.id}`
                            ? t("Saving...", "保存中...")
                            : t("Save Changes", "保存修改")}
                        </Button>
                      </div>
                    </div>
                  </form>
                ) : (
                  <SchedulePromptPreview
                    key={selectedHostTask.id}
                    prompt={selectedHostTask.prompt}
                    boxClassName="rounded-md px-3 py-2 text-foreground/90"
                  />
                )}

                {aiPanelKey === `host:${selectedHostTask.id}` ? (
                  <ScheduleAiRefinePanel
                    key={`ai:host:${selectedHostTask.id}`}
                    kind="host"
                    scheduleId={selectedHostTask.id}
                    botId={
                      resolveHostScheduledTaskAssociation(selectedHostTask, {
                        bots,
                        conversations,
                        hostProjects,
                        botvisProjects: projects,
                      }).botId ?? undefined
                    }
                    draft={{
                      name: hostEditDraft?.title ?? selectedHostTask.title,
                      promptTemplate: hostEditDraft?.prompt ?? selectedHostTask.prompt,
                      enabled: hostEditDraft?.enabled ?? selectedHostTask.enabled,
                    }}
                    saving={busyKey === `host-ai-save:${selectedHostTask.id}`}
                    onApplyAndSave={(patch) => handleApplyAiPatchToHost(selectedHostTask, patch)}
                    onLoadIntoEditor={(patch) => startEditingHostTask(selectedHostTask, patch)}
                    onClose={() => setAiPanelKey(null)}
                  />
                ) : null}

                <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 font-mono text-[11px] text-muted-foreground">
                  {selectedHostTask.schedule.type === "webhook" &&
                  selectedHostTask.schedule.bot?.useBotModel ? (
                    <span className="text-xs text-muted-foreground">
                      {t("Bot default", "跟随 Bot 模型")}
                    </span>
                  ) : (
                    <ScheduleExecutorBadge
                      selection={
                        selectedHostTask.followSystemDefault
                          ? null
                          : hostModelSelectionToSelection(selectedHostTask.modelSelection)
                      }
                      entries={executorCtx.entries}
                      systemDefaultSelection={executorCtx.systemDefaultSelection}
                      fallbackEntry={executorCtx.fallbackEntry}
                      fallbackModel={executorCtx.fallbackModel}
                      compact
                    />
                  )}
                  <span className="tabular-nums">
                    {t("next run", "下次触发")}:{" "}
                    {selectedHostTask.nextRunAt
                      ? formatRelativeTime(selectedHostTask.nextRunAt)
                      : "-"}
                  </span>
                  <span className="tabular-nums">
                    {t("last run", "上次执行")}:{" "}
                    {selectedHostTask.lastRunAt
                      ? formatShortTimestamp(selectedHostTask.lastRunAt)
                      : t("Never", "尚未执行")}
                  </span>
                  <span className="tabular-nums">
                    {t("runs", "累计执行")}: {selectedHostTask.runCount}
                  </span>
                </div>
              </div>

              <div className="flex items-center justify-between border-b border-border bg-card px-4 py-2">
                <span className="font-medium text-foreground">
                  {t("Latest Execution", "最近执行记录")}
                </span>
                <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
                  {selectedHostTask.runCount}
                </span>
              </div>

              {selectedHostTask.lastRunStatus === "never" && !selectedHostTask.lastRunAt ? (
                <div className="px-4 py-12 text-center text-muted-foreground">
                  {t(
                    "No execution recorded yet. Click Run Now to execute immediately.",
                    "暂无执行记录。点击「立即运行」可手动触发一次执行。",
                  )}
                </div>
              ) : (
                <div className="p-4">
                  <div className="flex flex-wrap items-center justify-between gap-3 workspace-card px-4 py-3">
                    <div className="min-w-0 space-y-1">
                      <div className="flex items-center gap-2">
                        <span
                          className={`size-1.5 shrink-0 rounded-full ${occurrenceDotClass(hostRunStatusToOccurrenceStatus(selectedHostTask.lastRunStatus))}`}
                        />
                        <OccurrenceStatusBadge
                          status={hostRunStatusToOccurrenceStatus(selectedHostTask.lastRunStatus)}
                        />
                        {selectedHostTask.lastRunAt ? (
                          <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
                            {formatShortTimestamp(selectedHostTask.lastRunAt)}
                          </span>
                        ) : null}
                      </div>
                      {selectedHostTask.lastRunError ? (
                        <div className="text-[11px] text-destructive-foreground">
                          {selectedHostTask.lastRunError}
                        </div>
                      ) : null}
                    </div>
                    {selectedHostTask.threadId && activeEnvironmentId ? (
                      <Button
                        size="xs"
                        variant="outline"
                        onClick={() => {
                          void navigate({
                            to: "/$environmentId/$threadId",
                            params: {
                              environmentId: activeEnvironmentId,
                              threadId: selectedHostTask.threadId as never,
                            },
                          });
                        }}
                      >
                        <ExternalLinkIcon className="size-3" />
                        {t("Open Thread", "进入会话")}
                      </Button>
                    ) : null}
                  </div>
                </div>
              )}
            </div>
          ) : selectedSchedule ? (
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
                      <h3 className="wrap-anywhere text-base font-semibold tracking-tight text-foreground">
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

                  <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                    <Button
                      size="xs"
                      variant={
                        aiPanelKey === `botvis:${selectedSchedule.id}` ? "default" : "outline"
                      }
                      disabled={busyKey !== null}
                      onClick={() =>
                        setAiPanelKey((prev) =>
                          prev === `botvis:${selectedSchedule.id}`
                            ? null
                            : `botvis:${selectedSchedule.id}`,
                        )
                      }
                    >
                      <SparklesIcon className="size-3" />
                      {t("AI Adjust", "AI 调整")}
                    </Button>
                    <Button
                      size="xs"
                      variant={
                        editingKey === `botvis:${selectedSchedule.id}` ? "default" : "outline"
                      }
                      disabled={busyKey !== null}
                      onClick={() => {
                        if (editingKey === `botvis:${selectedSchedule.id}`) {
                          setEditingKey(null);
                          setBotvisEditDraft(null);
                        } else {
                          startEditingBotvisSchedule(selectedSchedule);
                        }
                      }}
                    >
                      <PencilIcon className="size-3" />
                      {t("Edit", "编辑")}
                    </Button>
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
                    <Button
                      size="xs"
                      variant="ghost-destructive"
                      disabled={busyKey !== null}
                      aria-label={t("Delete schedule", "删除定时任务")}
                      onClick={() => void handleDeleteSchedule(selectedSchedule)}
                    >
                      <Trash2Icon className="size-3" />
                    </Button>
                  </div>
                </div>

                {editingKey === `botvis:${selectedSchedule.id}` && botvisEditDraft ? (
                  <form
                    onSubmit={(e) => void handleSaveBotvisEdit(e)}
                    className="grid gap-3 workspace-card p-3.5 sm:grid-cols-2"
                  >
                    <label className="space-y-1">
                      <span className="text-[11px] font-medium text-foreground">
                        {t("Schedule Name", "定时任务名称")}
                      </span>
                      <Input
                        size="compact"
                        required
                        value={botvisEditDraft.name}
                        onChange={(e) =>
                          setBotvisEditDraft((prev) =>
                            prev ? { ...prev, name: e.target.value } : prev,
                          )
                        }
                      />
                    </label>

                    <div className="space-y-1">
                      <span className="block text-[11px] font-medium text-foreground">
                        {t("Bot", "执行 Bot")}
                      </span>
                      <Select
                        value={botvisEditDraft.botId}
                        onValueChange={(value) => {
                          if (value) {
                            setBotvisEditDraft((prev) => (prev ? { ...prev, botId: value } : prev));
                          }
                        }}
                      >
                        <SelectTrigger size="sm">
                          <SelectValue>
                            {botNameById.get(botvisEditDraft.botId) ?? botvisEditDraft.botId}
                          </SelectValue>
                        </SelectTrigger>
                        <SelectPopup>
                          {bots.map((b) => (
                            <SelectItem key={b.id} hideIndicator value={b.id}>
                              {b.name}
                            </SelectItem>
                          ))}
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
                        value={botvisEditDraft.cron}
                        onChange={(e) =>
                          setBotvisEditDraft((prev) =>
                            prev ? { ...prev, cron: e.target.value } : prev,
                          )
                        }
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
                        value={botvisEditDraft.timezone}
                        onChange={(e) =>
                          setBotvisEditDraft((prev) =>
                            prev ? { ...prev, timezone: e.target.value } : prev,
                          )
                        }
                      />
                    </label>

                    <div className="space-y-1.5 sm:col-span-2">
                      <span className="block text-[11px] font-medium text-foreground">
                        {t("Agent & Model", "智能体与模型")}
                      </span>
                      <ScheduleExecutorPicker
                        value={executorSpecToSelection(botvisEditDraft.executorOverride)}
                        onChange={(next) =>
                          setBotvisEditDraft((prev) =>
                            prev
                              ? {
                                  ...prev,
                                  executorOverride: selectionToExecutorOverride(
                                    next,
                                    executorCtx.entries,
                                    prev.executorOverride,
                                  ),
                                }
                              : prev,
                          )
                        }
                        disabled={busyKey === `save:${selectedSchedule.id}`}
                      />
                    </div>

                    <div className="space-y-1 sm:col-span-2">
                      <span className="block text-[11px] font-medium text-foreground">
                        {t("Execution Permission", "执行权限策略")}
                      </span>
                      <Select
                        value={executorSpecToSchedulePermission(botvisEditDraft.executorOverride)}
                        onValueChange={(value) => {
                          if (!value) return;
                          setBotvisEditDraft((prev) =>
                            prev
                              ? {
                                  ...prev,
                                  executorOverride: applySchedulePermissionToExecutorOverride(
                                    prev.executorOverride,
                                    value as SchedulePermissionSelectValue,
                                  ),
                                }
                              : prev,
                          );
                        }}
                      >
                        <SelectTrigger size="sm">
                          <SelectValue>
                            {formatSchedulePermissionLabel(
                              executorSpecToSchedulePermission(botvisEditDraft.executorOverride),
                              t,
                            )}
                          </SelectValue>
                        </SelectTrigger>
                        <SelectPopup>
                          <SelectItem hideIndicator value="full-access">
                            {formatSchedulePermissionLabel("full-access", t)}
                          </SelectItem>
                          <SelectItem hideIndicator value="inherit_bot">
                            {formatSchedulePermissionLabel("inherit_bot", t)}
                          </SelectItem>
                          <SelectItem hideIndicator value="auto-accept-edits">
                            {formatSchedulePermissionLabel("auto-accept-edits", t)}
                          </SelectItem>
                          <SelectItem hideIndicator value="approval-required">
                            {formatSchedulePermissionLabel("approval-required", t)}
                          </SelectItem>
                        </SelectPopup>
                      </Select>
                    </div>

                    <div className="space-y-1">
                      <span className="block text-[11px] font-medium text-foreground">
                        {t("Project Scope Mode", "项目范围策略")}
                      </span>
                      <Select
                        value={botvisEditDraft.projectScopeMode}
                        onValueChange={(value) => {
                          if (value) {
                            setBotvisEditDraft((prev) =>
                              prev
                                ? {
                                    ...prev,
                                    projectScopeMode: value as ScheduleProjectScopeMode,
                                  }
                                : prev,
                            );
                          }
                        }}
                      >
                        <SelectTrigger size="sm">
                          <SelectValue>
                            {formatScopeMode(botvisEditDraft.projectScopeMode)}
                          </SelectValue>
                        </SelectTrigger>
                        <SelectPopup>
                          <SelectItem hideIndicator value="none">
                            {formatScopeMode("none")}
                          </SelectItem>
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

                    <div className="grid grid-cols-3 gap-2">
                      <div className="space-y-1">
                        <span className="block text-[11px] font-medium text-foreground">
                          {t("Concurrency", "并发")}
                        </span>
                        <Select
                          value={botvisEditDraft.concurrencyPolicy}
                          onValueChange={(value) => {
                            if (value) {
                              setBotvisEditDraft((prev) =>
                                prev
                                  ? {
                                      ...prev,
                                      concurrencyPolicy: value as ScheduleConcurrencyPolicy,
                                    }
                                  : prev,
                              );
                            }
                          }}
                        >
                          <SelectTrigger size="sm">
                            <SelectValue>
                              {formatConcurrency(botvisEditDraft.concurrencyPolicy)}
                            </SelectValue>
                          </SelectTrigger>
                          <SelectPopup>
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
                          {t("Misfire", "错峰")}
                        </span>
                        <Select
                          value={botvisEditDraft.misfirePolicy}
                          onValueChange={(value) => {
                            if (value) {
                              setBotvisEditDraft((prev) =>
                                prev
                                  ? {
                                      ...prev,
                                      misfirePolicy: value as ScheduleMisfirePolicy,
                                    }
                                  : prev,
                              );
                            }
                          }}
                        >
                          <SelectTrigger size="sm">
                            <SelectValue>
                              {formatMisfire(botvisEditDraft.misfirePolicy)}
                            </SelectValue>
                          </SelectTrigger>
                          <SelectPopup>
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
                          {t("Max", "最大并发")}
                        </span>
                        <Input
                          size="compact"
                          type="number"
                          min={1}
                          max={10}
                          value={String(botvisEditDraft.maxActiveOccurrences)}
                          onChange={(e) =>
                            setBotvisEditDraft((prev) =>
                              prev
                                ? {
                                    ...prev,
                                    maxActiveOccurrences: Math.max(1, Number(e.target.value) || 1),
                                  }
                                : prev,
                            )
                          }
                        />
                      </label>
                    </div>

                    <div className="space-y-1">
                      <span className="block text-[11px] font-medium text-foreground">
                        {t("Notification Mode", "提醒方式")}
                      </span>
                      <Select
                        value={botvisEditDraft.notifyPolicy}
                        onValueChange={(value) => {
                          if (value) {
                            setBotvisEditDraft((prev) =>
                              prev
                                ? {
                                    ...prev,
                                    notifyPolicy: value as ScheduleNotifyPolicy,
                                  }
                                : prev,
                            );
                          }
                        }}
                      >
                        <SelectTrigger size="sm">
                          <SelectValue>
                            {formatNotifyPolicy(botvisEditDraft.notifyPolicy)}
                          </SelectValue>
                        </SelectTrigger>
                        <SelectPopup>
                          <SelectItem hideIndicator value="always">
                            {formatNotifyPolicy("always")}
                          </SelectItem>
                          <SelectItem hideIndicator value="on_report">
                            {formatNotifyPolicy("on_report")}
                          </SelectItem>
                          <SelectItem hideIndicator value="on_failure">
                            {formatNotifyPolicy("on_failure")}
                          </SelectItem>
                        </SelectPopup>
                      </Select>
                    </div>

                    {botvisEditDraft.projectScopeMode === "filter" ? (
                      <label className="space-y-1 sm:col-span-2">
                        <span className="text-[11px] font-medium text-foreground">
                          {t("Filter Tags (CSV)", "过滤标签（逗号分隔）")}
                        </span>
                        <Input
                          size="compact"
                          value={botvisEditDraft.filterTagsCsv}
                          onChange={(e) =>
                            setBotvisEditDraft((prev) =>
                              prev ? { ...prev, filterTagsCsv: e.target.value } : prev,
                            )
                          }
                          placeholder="web, production"
                        />
                      </label>
                    ) : null}

                    {botvisEditDraft.projectScopeMode === "explicit" && projects.length > 0 ? (
                      <div className="space-y-1.5 sm:col-span-2">
                        <span className="text-[11px] font-medium text-foreground">
                          {t(
                            `Target Projects (${botvisEditDraft.targetProjectIds.length} selected)`,
                            `目标项目（已选 ${botvisEditDraft.targetProjectIds.length} 项）`,
                          )}
                        </span>
                        <BotvisProjectPicker
                          projects={projects}
                          mode="multiple"
                          compact
                          suggestionsPlacement="inline"
                          selectedIds={botvisEditDraft.targetProjectIds}
                          onChange={(nextIds) =>
                            setBotvisEditDraft((prev) =>
                              prev ? { ...prev, targetProjectIds: nextIds } : prev,
                            )
                          }
                          ariaLabel={t("Target Projects", "目标项目")}
                          placeholder={t(
                            "Type keywords to pick target projects...",
                            "输入关键词搜索并选择目标项目...",
                          )}
                        />
                      </div>
                    ) : null}

                    <div className="grid gap-2 sm:col-span-2 sm:grid-cols-3">
                      <div className="flex items-center justify-between gap-2 rounded-md border border-border bg-background px-2.5 py-1.5">
                        <span className="text-[11px] text-foreground">{t("Enabled", "启用")}</span>
                        <Switch
                          size="sm"
                          checked={botvisEditDraft.enabled}
                          onCheckedChange={(checked) =>
                            setBotvisEditDraft((prev) =>
                              prev ? { ...prev, enabled: checked } : prev,
                            )
                          }
                        />
                      </div>
                      <div className="flex items-center justify-between gap-2 rounded-md border border-border bg-background px-2.5 py-1.5">
                        <span className="text-[11px] text-foreground">
                          {t("Inherit Memory", "继承记忆")}
                        </span>
                        <Switch
                          size="sm"
                          checked={botvisEditDraft.inheritBotMemory}
                          onCheckedChange={(checked) =>
                            setBotvisEditDraft((prev) =>
                              prev ? { ...prev, inheritBotMemory: checked } : prev,
                            )
                          }
                        />
                      </div>
                      <div className="flex items-center justify-between gap-2 rounded-md border border-border bg-background px-2.5 py-1.5">
                        <span className="text-[11px] text-foreground">
                          {t("Inherit Skills", "继承技能")}
                        </span>
                        <Switch
                          size="sm"
                          checked={botvisEditDraft.inheritBotSkills}
                          onCheckedChange={(checked) =>
                            setBotvisEditDraft((prev) =>
                              prev ? { ...prev, inheritBotSkills: checked } : prev,
                            )
                          }
                        />
                      </div>
                    </div>

                    <label className="space-y-1 sm:col-span-2">
                      <span className="text-[11px] font-medium text-foreground">
                        {t("Prompt Template", "执行指令模板")}
                      </span>
                      <Textarea
                        size="sm"
                        rows={6}
                        required
                        value={botvisEditDraft.promptTemplate}
                        onChange={(e) =>
                          setBotvisEditDraft((prev) =>
                            prev ? { ...prev, promptTemplate: e.target.value } : prev,
                          )
                        }
                      />
                    </label>

                    <div className="flex items-center justify-end gap-1.5 border-t border-border pt-2.5 sm:col-span-2">
                      <Button
                        type="button"
                        size="xs"
                        variant="ghost"
                        onClick={() => {
                          setEditingKey(null);
                          setBotvisEditDraft(null);
                        }}
                      >
                        {t("Cancel", "取消")}
                      </Button>
                      <Button
                        type="submit"
                        size="xs"
                        disabled={busyKey === `save:${selectedSchedule.id}`}
                      >
                        {busyKey === `save:${selectedSchedule.id}`
                          ? t("Saving...", "保存中...")
                          : t("Save Changes", "保存修改")}
                      </Button>
                    </div>
                  </form>
                ) : (
                  <SchedulePromptPreview
                    key={selectedSchedule.id}
                    prompt={selectedSchedule.promptTemplate}
                    boxClassName="rounded-md px-3 py-2 text-foreground/90"
                  />
                )}

                {aiPanelKey === `botvis:${selectedSchedule.id}` ? (
                  <ScheduleAiRefinePanel
                    key={`ai:botvis:${selectedSchedule.id}`}
                    kind="botvis"
                    scheduleId={selectedSchedule.id}
                    botId={botvisEditDraft?.botId ?? selectedSchedule.botId}
                    draft={{
                      name: botvisEditDraft?.name ?? selectedSchedule.name,
                      cron: botvisEditDraft?.cron ?? selectedSchedule.cron,
                      timezone: botvisEditDraft?.timezone ?? selectedSchedule.timezone,
                      promptTemplate:
                        botvisEditDraft?.promptTemplate ?? selectedSchedule.promptTemplate,
                      enabled: botvisEditDraft?.enabled ?? selectedSchedule.enabled,
                      projectScopeMode:
                        botvisEditDraft?.projectScopeMode ?? selectedSchedule.projectScopeMode,
                      concurrencyPolicy:
                        botvisEditDraft?.concurrencyPolicy ?? selectedSchedule.concurrencyPolicy,
                      misfirePolicy:
                        botvisEditDraft?.misfirePolicy ?? selectedSchedule.misfirePolicy,
                    }}
                    saving={busyKey === `ai-save:${selectedSchedule.id}`}
                    onApplyAndSave={(patch) => handleApplyAiPatchToBotvis(selectedSchedule, patch)}
                    onLoadIntoEditor={(patch) =>
                      startEditingBotvisSchedule(selectedSchedule, patch)
                    }
                    onClose={() => setAiPanelKey(null)}
                  />
                ) : null}

                <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 font-mono text-[11px] text-muted-foreground">
                  <ScheduleExecutorBadge
                    selection={executorSpecToSelection(selectedSchedule.executorOverride)}
                    entries={executorCtx.entries}
                    systemDefaultSelection={executorCtx.systemDefaultSelection}
                    fallbackEntry={executorCtx.fallbackEntry}
                    fallbackModel={executorCtx.fallbackModel}
                    compact
                  />
                  <span>
                    {t("notify", "提醒")}: {formatNotifyPolicy(selectedSchedule.notifyPolicy)}
                  </span>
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
                              {occ.silent && occ.status !== "failed" ? (
                                <Badge size="sm" variant="outline">
                                  {t("Silent", "静默")}
                                </Badge>
                              ) : null}
                            </div>
                          </td>
                          <td className="max-w-52 py-2.5 pr-3">
                            <div className="truncate font-mono text-[11px] text-foreground">
                              {occ.dedupeKey}
                            </div>
                            {occ.error ? (
                              <div className="mt-0.5 truncate text-[11px] text-destructive-foreground">
                                {localizeBotvisError(occ.error, locale)}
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
          ) : null}
        </section>
      </div>

      <Dialog
        open={batchModelDialogOpen}
        onOpenChange={(open) => {
          if (!open && busyKey !== "batch-model") {
            setBatchModelDialogOpen(false);
          }
        }}
      >
        <DialogPopup className="max-w-lg">
          <DialogHeader>
            <DialogTitle>
              {t(
                `Update Agent & Model (${activeCheckedCount} selected)`,
                `批量修改智能体与模型（已选 ${activeCheckedCount} 项）`,
              )}
            </DialogTitle>
            <DialogDescription>
              {t(
                "Choose a specific agent, model, and effort level, or reset all selected schedules to follow the system default automatically.",
                "为已选定时任务统一指定智能体、模型和智能程度，或恢复为跟随系统默认配置自动选择。",
              )}
            </DialogDescription>
          </DialogHeader>

          <DialogPanel>
            <ScheduleExecutorPicker
              value={batchModelSelection}
              onChange={setBatchModelSelection}
              disabled={busyKey === "batch-model"}
            />
          </DialogPanel>

          <DialogFooter>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={busyKey === "batch-model"}
              onClick={() => setBatchModelDialogOpen(false)}
            >
              {t("Cancel", "取消")}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="default"
              disabled={busyKey === "batch-model" || activeCheckedCount === 0}
              onClick={() => void handleBatchUpdateModel()}
            >
              {busyKey === "batch-model"
                ? t("Updating...", "正在应用...")
                : t(`Apply to ${activeCheckedCount}`, `应用到已选 ${activeCheckedCount} 项`)}
            </Button>
          </DialogFooter>
        </DialogPopup>
      </Dialog>
    </div>
  );

  const editorModal = editorDialog ? (
    <ScheduledTaskEditorDialog
      key={
        editorDialog.kind === "bot"
          ? `bot:${editorDialog.schedule?.id ?? "new"}`
          : `${editorDialog.environmentId}:${editorDialog.task?.id ?? "new"}`
      }
      initialEnvironmentId={editorDialog.environmentId}
      initialTargetKind={editorDialog.kind}
      initialBotId={botFilterId ?? undefined}
      onWebhookSaved={(id) => setSelectedScheduleKey(`host:${id}`)}
      initialWebhook={editorDialog.kind === "bot" && editorDialog.webhook === true}
      task={editorDialog.kind === "project" ? editorDialog.task : null}
      botSchedule={editorDialog.kind === "bot" ? editorDialog.schedule : null}
      onClose={() => {
        setEditorDialog(null);
        void loadSchedules();
        hostTasksQuery.refresh();
      }}
    />
  ) : null;

  if (embedded) {
    return (
      <>
        {body}
        {editorModal}
      </>
    );
  }

  return (
    <>
      <BotvisShell
        section="schedules"
        title={t("Schedules", "定时任务")}
        flush
        actions={headerActions}
      >
        <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-5 py-5 lg:overflow-hidden">
          {body}
        </div>
      </BotvisShell>
      {editorModal}
    </>
  );
}

export default function BotvisSchedulesView() {
  return <BotvisSchedulesContent embedded={false} />;
}

export function BotvisSchedulesSettingsPage(props?: {
  readonly initialEnvironmentId?: EnvironmentId | undefined;
  readonly initialTaskId?: ScheduledTaskId | undefined;
}) {
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto p-4 sm:p-6 lg:overflow-hidden">
      <BotvisSchedulesContent
        embedded
        initialEnvironmentId={props?.initialEnvironmentId}
        initialTaskId={props?.initialTaskId}
      />
    </div>
  );
}
