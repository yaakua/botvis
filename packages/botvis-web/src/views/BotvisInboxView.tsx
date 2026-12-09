import { useCallback, useMemo, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import {
  ArchiveIcon,
  ArrowLeftIcon,
  CheckCheckIcon,
  ExternalLinkIcon,
  PlusIcon,
  RefreshCwIcon,
  RotateCcwIcon,
  Trash2Icon,
  XCircleIcon,
} from "lucide-react";
import type {
  BatchTaskAction,
  BatchTaskResult,
  InboxTask,
  InboxTaskPriority,
  ProjectInstance,
  TaskStatus,
} from "@botvis/contracts";

import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Checkbox } from "~/components/ui/checkbox";
import { Input } from "~/components/ui/input";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/components/ui/select";

import { BotvisProjectPicker } from "../components/BotvisProjectPicker.tsx";
import { BotvisShell } from "../components/BotvisShell.tsx";
import { TaskStatusBadge } from "../components/StatusBadges.tsx";
import {
  bumpBotvisEventVersion,
  consumeBotvisChatReturnTarget,
  openBotvisTaskDrawer,
  setBotvisWorkspaceMode,
  useBotvisApi,
  useBotvisRefreshEffect,
  useBotvisStore,
} from "../context/BotvisContext.tsx";
import { useBotvisText } from "../i18n.ts";
import { formatRelativeTime, INBOX_STATUS_ORDER, sortInboxTasks } from "../sorting.ts";
import { canRetryTask, retryTask } from "../taskActions.ts";

const ALL_SENTINEL = "__all__";

const STATUS_LABELS: Readonly<Record<TaskStatus, readonly [string, string]>> = {
  needs_user: ["Needs User", "待处理"],
  approval: ["Approval", "待审批"],
  blocked: ["Blocked", "已阻塞"],
  failed: ["Failed", "失败"],
  in_progress: ["In Progress", "进行中"],
  to_verify: ["To Verify", "待验证"],
  queued: ["Queued", "排队中"],
  idea: ["Idea", "想法"],
  done: ["Done", "已完成"],
  cancelled: ["Cancelled", "已取消"],
};

const PRIORITY_LABELS: Readonly<Record<InboxTaskPriority, readonly [string, string]>> = {
  urgent: ["Urgent", "紧急"],
  high: ["High", "高"],
  normal: ["Normal", "普通"],
  low: ["Low", "低"],
};

export function BotvisInboxContent({ embedded = true }: { readonly embedded?: boolean }) {
  const api = useBotvisApi();
  const navigate = useNavigate();
  const { chatReturnTarget } = useBotvisStore();
  const t = useBotvisText();

  const [tasks, setTasks] = useState<InboxTask[]>([]);
  const [projects, setProjects] = useState<ProjectInstance[]>([]);
  const [readFilter, setReadFilter] = useState<"all" | "unread" | "needs_action">("all");
  const [statusFilter, setStatusFilter] = useState<TaskStatus | "">("");
  const [projectFilterIds, setProjectFilterIds] = useState<string[]>([]);
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [batchResult, setBatchResult] = useState<BatchTaskResult | null>(null);
  const [loading, setLoading] = useState(true);
  const [busyBatch, setBusyBatch] = useState<BatchTaskAction | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [showCreate, setShowCreate] = useState(false);
  const [newTitle, setNewTitle] = useState("");
  const [newDescription, setNewDescription] = useState("");
  const [newProjectId, setNewProjectId] = useState("");
  const [newPriority, setNewPriority] = useState<InboxTaskPriority>("normal");
  const [creating, setCreating] = useState(false);

  const loadInbox = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [inboxList, projectList] = await Promise.all([
        api.listInboxTasks({
          filter: "all",
          status: statusFilter,
          projectId: projectFilterIds.length === 1 ? projectFilterIds[0] : undefined,
          q: searchQuery.trim() || undefined,
        }),
        api.searchProjects().catch(() => [] as ProjectInstance[]),
      ]);
      setTasks(sortInboxTasks(inboxList));
      setProjects(projectList);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : t("Failed to load Task Center", "加载任务中心失败"),
      );
    } finally {
      setLoading(false);
    }
  }, [api, projectFilterIds, searchQuery, statusFilter, t]);

  useBotvisRefreshEffect(loadInbox);

  const projectMap = useMemo(
    () => new Map(projects.map((project) => [project.id, project])),
    [projects],
  );

  const visibleTasks = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const projectFilterSet = new Set(projectFilterIds);
    return sortInboxTasks(
      tasks.filter((task) => {
        if (readFilter === "unread" && task.isRead) return false;
        if (readFilter === "needs_action" && !task.needsAction) return false;
        if (statusFilter && task.status !== statusFilter) return false;
        if (
          projectFilterSet.size > 0 &&
          (!task.primaryProjectId || !projectFilterSet.has(task.primaryProjectId)) &&
          !task.linkedProjectIds.some((id) => projectFilterSet.has(id))
        ) {
          return false;
        }
        if (
          q &&
          !task.title.toLowerCase().includes(q) &&
          !task.description.toLowerCase().includes(q) &&
          !task.id.toLowerCase().includes(q)
        ) {
          return false;
        }
        return true;
      }),
    );
  }, [projectFilterIds, readFilter, searchQuery, statusFilter, tasks]);

  const statusSelectItems = useMemo(
    () => [
      { value: ALL_SENTINEL, label: t("All statuses", "全部状态") },
      ...INBOX_STATUS_ORDER.map((status) => ({
        value: status,
        label: t(STATUS_LABELS[status][0], STATUS_LABELS[status][1]),
      })),
    ],
    [t],
  );

  const prioritySelectItems = useMemo(
    () =>
      (["urgent", "high", "normal", "low"] as const).map((priority) => ({
        value: priority,
        label: t(PRIORITY_LABELS[priority][0], PRIORITY_LABELS[priority][1]),
      })),
    [t],
  );

  const toggleSelect = (taskId: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(taskId)) next.delete(taskId);
      else next.add(taskId);
      return next;
    });
  };

  const selectedVisibleCount = visibleTasks.filter((task) => selectedIds.has(task.id)).length;
  const allVisibleSelected =
    visibleTasks.length > 0 && selectedVisibleCount === visibleTasks.length;
  const someVisibleSelected = selectedVisibleCount > 0 && !allVisibleSelected;

  const toggleSelectAll = () => {
    if (allVisibleSelected) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(visibleTasks.map((task) => task.id)));
    }
  };

  const [retryingTaskId, setRetryingTaskId] = useState<string | null>(null);

  const handleRetryTask = async (taskId: string) => {
    setRetryingTaskId(taskId);
    setError(null);
    try {
      await retryTask(api, taskId);
      bumpBotvisEventVersion();
      await loadInbox();
    } catch (err) {
      setError(err instanceof Error ? err.message : t("Failed to retry task", "重试任务失败"));
    } finally {
      setRetryingTaskId((current) => (current === taskId ? null : current));
    }
  };

  const runBatchAction = async (action: BatchTaskAction) => {
    const ids = [...selectedIds];
    if (ids.length === 0) return;
    if (
      action === "delete" &&
      typeof window !== "undefined" &&
      !window.confirm(
        t(
          `Permanently delete ${ids.length} selected task(s)? Tasks with active runs must be cancelled first.`,
          `确定永久删除已选的 ${ids.length} 个任务吗？正在运行的任务需先取消。`,
        ),
      )
    ) {
      return;
    }
    setBusyBatch(action);
    setError(null);
    setBatchResult(null);
    try {
      const result = await api.batchTaskAction(action, ids);
      setBatchResult(result);
      setSelectedIds(new Set());
      bumpBotvisEventVersion();
      await loadInbox();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : t(`Batch ${action} failed`, `批量操作 ${action} 失败`),
      );
    } finally {
      setBusyBatch(null);
    }
  };

  const handleCreateTask = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!newTitle.trim()) return;
    setCreating(true);
    setError(null);
    try {
      await api.createTask({
        title: newTitle.trim(),
        description: newDescription.trim() || undefined,
        scope: newProjectId ? "project" : "global",
        primaryProjectId: newProjectId || null,
        priority: newPriority,
      });
      setNewTitle("");
      setNewDescription("");
      setShowCreate(false);
      bumpBotvisEventVersion();
      await loadInbox();
    } catch (err) {
      setError(err instanceof Error ? err.message : t("Failed to create task", "创建任务失败"));
    } finally {
      setCreating(false);
    }
  };

  const unreadCount = tasks.filter((task) => !task.isRead).length;
  const needsActionCount = tasks.filter((task) => task.needsAction).length;

  const headerActions = (
    <div className="flex items-center gap-1.5">
      <Button size="xs" variant="outline" onClick={() => setShowCreate((prev) => !prev)}>
        <PlusIcon className="size-3.5" />
        {t("New Task", "新建任务")}
      </Button>
      <Button
        size="icon-xs"
        variant="ghost"
        aria-label={t("Refresh", "刷新")}
        disabled={loading}
        onClick={() => void loadInbox()}
      >
        <RefreshCwIcon className="size-3.5" />
      </Button>
    </div>
  );

  const body = (
    <div className="mx-auto flex w-full max-w-[1360px] flex-col gap-3.5">
      {embedded ? (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold text-foreground">{t("All Tasks", "全部任务")}</h2>
            <p className="text-xs text-muted-foreground">
              {t(
                "View, filter, and manage tasks across all Bots and projects.",
                "统一查看、筛选与管理所有 Bot 及项目下的任务。",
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

      {/* Quick Create Task Form */}
      {showCreate ? (
        <form
          onSubmit={(e) => void handleCreateTask(e)}
          className="grid gap-3 rounded-xl border border-border bg-card p-4 sm:grid-cols-2"
        >
          <div className="flex items-center justify-between border-b border-border pb-2.5 sm:col-span-2">
            <span className="text-xs font-semibold text-foreground">
              {t("Create Task", "新建任务")}
            </span>
            <span className="font-mono text-[11px] text-muted-foreground">
              {t("Added directly to priority queue", "直接加入优先级队列")}
            </span>
          </div>

          <label className="space-y-1 text-xs sm:col-span-2">
            <span className="font-medium text-foreground">{t("Task Title", "任务标题")}</span>
            <Input
              size="sm"
              required
              value={newTitle}
              onChange={(e) => setNewTitle(e.target.value)}
              placeholder={t(
                "e.g. Run regression tests across web and server",
                "例如：运行 web 与 server 的回归测试",
              )}
            />
          </label>

          <label className="space-y-1 text-xs sm:col-span-2">
            <span className="font-medium text-foreground">{t("Description", "描述")}</span>
            <Input
              size="sm"
              value={newDescription}
              onChange={(e) => setNewDescription(e.target.value)}
              placeholder={t("Optional goal or acceptance criteria", "可选目标或验收标准")}
            />
          </label>

          <div className="space-y-1 text-xs">
            <span className="block font-medium text-foreground">
              {t("Primary Project", "主项目")}
            </span>
            <BotvisProjectPicker
              projects={projects}
              mode="single"
              suggestionsPlacement="inline"
              selectedIds={newProjectId ? [newProjectId] : []}
              onChange={(ids) => setNewProjectId(ids[0] ?? "")}
              ariaLabel={t("Primary Project", "主项目")}
              placeholder={t(
                "Global / Portfolio (type to search project...)",
                "全局 / 项目组合（输入关键词搜索项目...）",
              )}
            />
          </div>

          <div className="space-y-1 text-xs">
            <span className="block font-medium text-foreground">{t("Priority", "优先级")}</span>
            <Select
              value={newPriority}
              onValueChange={(value) => {
                if (value) setNewPriority(value as InboxTaskPriority);
              }}
              items={prioritySelectItems}
            >
              <SelectTrigger size="sm" aria-label={t("Priority", "优先级")}>
                <SelectValue />
              </SelectTrigger>
              <SelectPopup align="start" alignItemWithTrigger={false}>
                {prioritySelectItems.map((item) => (
                  <SelectItem key={item.value} value={item.value}>
                    {item.label}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          </div>

          <div className="flex items-center justify-end gap-2 border-t border-border pt-3 sm:col-span-2">
            <Button type="button" size="xs" variant="ghost" onClick={() => setShowCreate(false)}>
              {t("Cancel", "取消")}
            </Button>
            <Button type="submit" size="xs" disabled={creating || !newTitle.trim()}>
              {creating ? t("Creating...", "创建中...") : t("Create Task", "创建任务")}
            </Button>
          </div>
        </form>
      ) : null}

      {/* Single-Row High-Density Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div
          role="tablist"
          aria-label={t("Task view filter", "任务视图筛选")}
          className="inline-flex items-center rounded-lg border border-border bg-card p-0.5 text-xs"
        >
          {(
            [
              { id: "all", label: t("All", "全部"), count: tasks.length },
              { id: "unread", label: t("Unread", "未读"), count: unreadCount },
              { id: "needs_action", label: t("Needs Action", "待处理"), count: needsActionCount },
            ] as const
          ).map((item) => {
            const active = readFilter === item.id;
            return (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setReadFilter(item.id)}
                className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 transition-colors ${
                  active
                    ? "bg-background font-medium text-foreground shadow-xs"
                    : "text-muted-foreground hover:text-foreground"
                }`}
              >
                <span>{item.label}</span>
                <span
                  className={`font-mono text-[11px] tabular-nums ${
                    item.id === "needs_action" && item.count > 0
                      ? "text-primary"
                      : "text-muted-foreground"
                  }`}
                >
                  {item.count}
                </span>
              </button>
            );
          })}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="w-52">
            <Input
              size="compact"
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder={t("Search ID, title, or detail...", "搜索 ID、标题或描述...")}
            />
          </div>

          <Select
            value={statusFilter || ALL_SENTINEL}
            onValueChange={(value) =>
              setStatusFilter(!value || value === ALL_SENTINEL ? "" : (value as TaskStatus))
            }
            items={statusSelectItems}
          >
            <SelectTrigger
              size="compact"
              className="w-36"
              aria-label={t("Filter by status", "按状态筛选")}
            >
              <SelectValue />
            </SelectTrigger>
            <SelectPopup align="end" alignItemWithTrigger={false}>
              {statusSelectItems.map((item) => (
                <SelectItem key={item.value} value={item.value}>
                  {item.label}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>

          <BotvisProjectPicker
            projects={projects}
            mode="multiple"
            compact
            suggestionsPlacement="popover"
            selectedIds={projectFilterIds}
            onChange={setProjectFilterIds}
            ariaLabel={t("Filter by project", "按项目筛选")}
            placeholder={t("Filter by project...", "输入关键词筛选项目...")}
            className="min-w-48 max-w-80"
          />
        </div>
      </div>

      {/* Elevated Multi-Select Batch Action Bar */}
      {selectedIds.size > 0 ? (
        <div className="flex flex-wrap items-center justify-between gap-2.5 rounded-lg border border-border bg-popover px-3.5 py-2 text-xs shadow-xs">
          <div className="flex flex-wrap items-center gap-2.5">
            <span className="inline-flex items-center gap-1.5 font-medium text-foreground">
              <span className="inline-block size-1.5 rounded-full bg-primary" />
              <span className="font-mono tabular-nums">
                {t(`${selectedIds.size} selected`, `已选 ${selectedIds.size} 项`)}
              </span>
            </span>
            <span className="text-muted-foreground">
              {t(
                "Mark Read updates read receipts only without changing status.",
                "标记已读仅更新阅读回执，不改变任务状态。",
              )}
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <Button
              size="xs"
              variant="outline"
              disabled={busyBatch !== null}
              onClick={() => void runBatchAction("mark_read")}
            >
              <CheckCheckIcon className="size-3.5" />
              {t("Mark Read", "标记已读")}
            </Button>
            <Button
              size="xs"
              variant="outline"
              disabled={busyBatch !== null}
              onClick={() => void runBatchAction("retry")}
            >
              <RotateCcwIcon className="size-3.5" />
              {t("Retry", "重试")}
            </Button>
            <Button
              size="xs"
              variant="outline"
              disabled={busyBatch !== null}
              onClick={() => void runBatchAction("archive")}
            >
              <ArchiveIcon className="size-3.5" />
              {t("Archive", "归档")}
            </Button>
            <Button
              size="xs"
              variant="destructive-outline"
              disabled={busyBatch !== null}
              onClick={() => void runBatchAction("cancel")}
            >
              <XCircleIcon className="size-3.5" />
              {t("Cancel", "取消任务")}
            </Button>
            <Button
              size="xs"
              variant="destructive-outline"
              disabled={busyBatch !== null}
              onClick={() => void runBatchAction("delete")}
            >
              <Trash2Icon className="size-3.5" />
              {t("Delete", "删除任务")}
            </Button>
          </div>
        </div>
      ) : null}

      {/* Per-item Batch Result Summary */}
      {batchResult ? (
        <div className="space-y-2.5 rounded-xl border border-border bg-card p-3.5 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2.5">
              <span className="font-semibold text-foreground">
                {t(`Batch ${batchResult.action} Result`, `批量 ${batchResult.action} 结果`)}
              </span>
              <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
                {t(
                  `${batchResult.succeeded} succeeded · ${batchResult.skipped} skipped · ${batchResult.failed} failed`,
                  `成功 ${batchResult.succeeded} · 跳过 ${batchResult.skipped} · 失败 ${batchResult.failed}`,
                )}
              </span>
            </div>
            <Button size="xs" variant="ghost" onClick={() => setBatchResult(null)}>
              {t("Dismiss", "关闭")}
            </Button>
          </div>
          <div className="divide-y divide-border rounded-lg border border-border bg-background">
            {batchResult.items.map((item) => (
              <div
                key={item.taskId}
                className="flex items-center justify-between gap-2 px-3 py-1.5"
              >
                <span className="truncate font-mono text-[11px] text-foreground">
                  {item.taskId}
                </span>
                <div className="flex items-center gap-2">
                  {item.reason ? (
                    <span className="text-[11px] text-muted-foreground">{item.reason}</span>
                  ) : null}
                  <Badge
                    size="sm"
                    variant={
                      item.status === "succeeded"
                        ? "success"
                        : item.status === "skipped"
                          ? "secondary"
                          : "error"
                    }
                  >
                    {item.status}
                  </Badge>
                </div>
              </div>
            ))}
          </div>
        </div>
      ) : null}

      {/* Hairline-Separated Task List */}
      <div className="overflow-hidden rounded-xl border border-border bg-background">
        <div className="flex items-center justify-between border-b border-border bg-card/60 px-3.5 py-2 text-[11px] text-muted-foreground">
          <div className="flex items-center gap-2.5">
            <Checkbox
              aria-label={t("Select all visible tasks", "全选当前任务")}
              checked={allVisibleSelected}
              indeterminate={someVisibleSelected}
              onCheckedChange={toggleSelectAll}
            />
            <span>
              {t(
                "Priority order: Needs User -> Approval -> Blocked -> Failed -> In Progress -> Verify -> Queued",
                "优先级排序：待处理 -> 待审批 -> 已阻塞 -> 失败 -> 进行中 -> 待验证 -> 排队中",
              )}
            </span>
          </div>
          <span className="shrink-0 font-mono tabular-nums">
            {t(`${visibleTasks.length} tasks`, `${visibleTasks.length} 项任务`)}
          </span>
        </div>

        {visibleTasks.length === 0 ? (
          <div className="py-12 text-center text-xs text-muted-foreground">
            {loading
              ? t("Loading inbox tasks...", "正在加载任务...")
              : t("No tasks match the current filter.", "当前筛选条件下没有任务。")}
          </div>
        ) : (
          <div className="divide-y divide-border">
            {visibleTasks.map((task) => {
              const project = task.primaryProjectId
                ? projectMap.get(task.primaryProjectId)
                : undefined;
              const secondaryMeta: string[] = [];
              if (project) secondaryMeta.push(`@${project.name}`);
              else secondaryMeta.push(task.scope);
              if (task.childCount > 0) {
                secondaryMeta.push(
                  t(`${task.childCount} sub-task(s)`, `${task.childCount} 个子任务`),
                );
              }
              if (task.activeRunCount > 0) {
                secondaryMeta.push(
                  t(`${task.activeRunCount} running`, `${task.activeRunCount} 个运行中`),
                );
              }
              if (task.pendingApprovalCount > 0) {
                secondaryMeta.push(
                  t(
                    `${task.pendingApprovalCount} approval(s)`,
                    `${task.pendingApprovalCount} 项待审批`,
                  ),
                );
              }

              return (
                <div
                  key={task.id}
                  className="group flex items-center gap-3 px-3.5 py-2.5 text-xs transition-colors hover:bg-accent/40"
                >
                  <Checkbox
                    aria-label={t(`Select task ${task.title}`, `选择任务 ${task.title}`)}
                    checked={selectedIds.has(task.id)}
                    onCheckedChange={() => toggleSelect(task.id)}
                  />

                  <span
                    aria-label={task.isRead ? undefined : t("Unread", "未读")}
                    className={`inline-block size-1.5 shrink-0 rounded-full ${
                      task.isRead ? "bg-transparent" : "bg-primary"
                    }`}
                  />

                  <button
                    type="button"
                    onClick={() => openBotvisTaskDrawer(task.id)}
                    className="flex min-w-0 flex-1 items-center gap-3 text-left"
                  >
                    <span className="hidden w-24 shrink-0 truncate font-mono text-[11px] text-muted-foreground sm:inline">
                      {task.id}
                    </span>

                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span
                          className={`truncate text-[13px] ${
                            task.isRead
                              ? "font-normal text-foreground"
                              : "font-medium text-foreground"
                          }`}
                        >
                          {task.title}
                        </span>
                        {task.priority === "urgent" || task.priority === "high" ? (
                          <span className="shrink-0 font-mono text-[10px] font-medium uppercase text-primary">
                            {t(
                              PRIORITY_LABELS[task.priority][0],
                              PRIORITY_LABELS[task.priority][1],
                            )}
                          </span>
                        ) : null}
                      </div>
                      <div className="truncate font-mono text-[11px] text-muted-foreground">
                        <span className="sm:hidden">{task.id} · </span>
                        {secondaryMeta.join(" · ")}
                      </div>
                    </div>
                  </button>

                  <div className="flex shrink-0 items-center gap-2.5">
                    <TaskStatusBadge status={task.status} />

                    <span className="hidden w-16 text-right font-mono text-[11px] tabular-nums text-muted-foreground md:inline">
                      {formatRelativeTime(task.updatedAt)}
                    </span>

                    <div className="flex items-center gap-1">
                      <Button
                        size="xs"
                        variant="ghost"
                        onClick={() => openBotvisTaskDrawer(task.id)}
                      >
                        <ExternalLinkIcon className="size-3" />
                        <span className="hidden sm:inline">{t("Open", "打开")}</span>
                      </Button>
                      {canRetryTask(task) ? (
                        <Button
                          size="xs"
                          variant="ghost"
                          disabled={retryingTaskId === task.id}
                          onClick={() => void handleRetryTask(task.id)}
                        >
                          <RotateCcwIcon className="size-3" />
                          <span className="hidden sm:inline">
                            {retryingTaskId === task.id
                              ? t("Retrying...", "重试中...")
                              : t("Retry", "重试")}
                          </span>
                        </Button>
                      ) : null}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );

  if (embedded) return body;

  return (
    <BotvisShell
      section="inbox"
      title={t("All Tasks", "全部任务")}
      leading={
        <div className="flex items-center gap-2">
          <Button
            type="button"
            size="xs"
            variant="ghost"
            data-botvis-back-to-chat=""
            title={
              chatReturnTarget
                ? t(
                    `Back to ${chatReturnTarget.botName ?? "Bot"}${chatReturnTarget.conversationTitle ? ` · ${chatReturnTarget.conversationTitle}` : ""}`,
                    `返回对话：${chatReturnTarget.botName ?? "Bot"}${chatReturnTarget.conversationTitle ? ` · ${chatReturnTarget.conversationTitle}` : ""}`,
                  )
                : t("Back to Chat", "返回对话")
            }
            onClick={() => {
              consumeBotvisChatReturnTarget();
              setBotvisWorkspaceMode("bot");
              void navigate({ to: "/$", params: { _splat: "botvis" } });
            }}
          >
            <ArrowLeftIcon className="size-3.5" />
            <span>{t("Back to Chat", "返回对话")}</span>
          </Button>
          <span className="h-3.5 w-px bg-border" aria-hidden="true" />
        </div>
      }
      actions={headerActions}
    >
      {body}
    </BotvisShell>
  );
}

export default function BotvisInboxView() {
  return <BotvisInboxContent embedded={false} />;
}
