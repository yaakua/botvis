import { useMemo, useState } from "react";
import {
  AlertTriangleIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  Loader2Icon,
  PencilIcon,
  PinIcon,
  PlayIcon,
  PlusIcon,
  ScrollTextIcon,
  SquareIcon,
  TerminalIcon,
  Trash2Icon,
} from "lucide-react";
import type {
  ProjectInstance,
  QuickCommand,
  QuickCommandCategory,
  QuickCommandProposal,
  QuickCommandRun,
  QuickCommandRunStatus,
} from "@botvis/contracts";

import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "~/components/ui/alert-dialog";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";

import type { ResolveQuickCommandProposalInput } from "../api.ts";
import { bumpBotvisEventVersion, useBotvisApi } from "../context/BotvisContext.tsx";
import { useBotvisText } from "../i18n.ts";
import {
  QuickCommandEditorDialog,
  type QuickCommandEditorDraft,
} from "./QuickCommandEditorDialog.tsx";
import { QuickCommandProposalCard } from "./QuickCommandProposalCard.tsx";
import { SessionBackgroundTasksSection } from "./SessionBackgroundTasksSection.tsx";
import { BreathingStatusDot } from "./StatusBadges.tsx";
import {
  filterQuickCommands,
  getAvailableQuickCommandCategories,
  isClientHighRiskCommand,
} from "./quickCommands.logic.ts";
import {
  buildSessionBackgroundSaveDraft,
  filterSessionBackgroundTasks,
  type SessionBackgroundTaskItem,
} from "./sessionBackgroundTasks.logic.ts";

const EMPTY_BACKGROUND_TASKS: ReadonlyArray<SessionBackgroundTaskItem> = [];

export interface BotQuickCommandsPaneProps {
  readonly botId: string;
  readonly commands: ReadonlyArray<QuickCommand>;
  readonly activeRuns: ReadonlyArray<QuickCommandRun>;
  readonly pendingProposals: ReadonlyArray<QuickCommandProposal>;
  readonly managedProjects: ReadonlyArray<ProjectInstance>;
  readonly allProjects: ReadonlyArray<ProjectInstance>;
  readonly projectsById: ReadonlyMap<string, ProjectInstance>;
  readonly expanded?: boolean | undefined;
  readonly onExpandedChange?: ((expanded: boolean) => void) | undefined;
  readonly hideHeader?: boolean | undefined;
  readonly createDialogOpen?: boolean | undefined;
  readonly onCreateDialogOpenChange?: ((open: boolean) => void) | undefined;
  readonly onOpenLogs: (commandId: string, runId?: string | null) => void;
  readonly onCommandsChanged: () => void | Promise<void>;
  readonly sessionBackgroundTasks?: ReadonlyArray<SessionBackgroundTaskItem> | undefined;
  readonly busyBackgroundTaskId?: string | null | undefined;
  readonly onStopSessionBackgroundTask?:
    | ((task: SessionBackgroundTaskItem) => void | Promise<void>)
    | undefined;
  readonly onRestartSessionBackgroundTask?:
    | ((task: SessionBackgroundTaskItem) => void | Promise<void>)
    | undefined;
  readonly onOpenSessionBackgroundLogs?: ((task: SessionBackgroundTaskItem) => void) | undefined;
}

const CATEGORY_LABELS: Readonly<Record<QuickCommandCategory, readonly [string, string]>> = {
  dev: ["dev", "开发"],
  test: ["test", "测试"],
  build: ["build", "构建"],
  lint: ["lint", "检查"],
  deploy: ["deploy", "部署"],
  ops: ["ops", "运维"],
  custom: ["custom", "自定义"],
};

function statusDotClass(status: QuickCommandRunStatus | null): string {
  if (status === "succeeded") return "bg-emerald-600 dark:bg-emerald-500";
  if (status === "failed") return "bg-destructive";
  if (status === "stopped") return "bg-amber-500";
  return "bg-muted-foreground/40";
}

export function BotQuickCommandsPane({
  botId,
  commands,
  activeRuns,
  pendingProposals,
  managedProjects,
  allProjects,
  projectsById,
  expanded = true,
  onExpandedChange,
  hideHeader = false,
  createDialogOpen = false,
  onCreateDialogOpenChange,
  onOpenLogs,
  onCommandsChanged,
  sessionBackgroundTasks = EMPTY_BACKGROUND_TASKS,
  busyBackgroundTaskId = null,
  onStopSessionBackgroundTask,
  onRestartSessionBackgroundTask,
  onOpenSessionBackgroundLogs,
}: BotQuickCommandsPaneProps) {
  const api = useBotvisApi();
  const t = useBotvisText();

  const [query, setQuery] = useState("");
  const [categoryFilter, setCategoryFilter] = useState<QuickCommandCategory | "all">("all");
  const [runningOnly, setRunningOnly] = useState(false);

  const [localEditorOpen, setLocalEditorOpen] = useState(false);
  const [editingCommand, setEditingCommand] = useState<QuickCommand | null>(null);
  const [saveDraft, setSaveDraft] = useState<QuickCommandEditorDraft | null>(null);
  const [confirmRunCommand, setConfirmRunCommand] = useState<QuickCommand | null>(null);
  const [confirmDeleteCommand, setConfirmDeleteCommand] = useState<QuickCommand | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const effectiveExpanded = hideHeader ? true : expanded;
  const effectiveEditorOpen =
    editingCommand !== null || saveDraft !== null
      ? localEditorOpen
      : localEditorOpen || Boolean(createDialogOpen);

  const handleEditorOpenChange = (open: boolean) => {
    setLocalEditorOpen(open);
    if (!open) {
      setEditingCommand(null);
      setSaveDraft(null);
      onCreateDialogOpenChange?.(false);
    }
  };

  const botCommands = useMemo(() => commands.filter((cmd) => cmd.scope === "bot"), [commands]);

  const activeRunsByCommandId = useMemo(() => {
    const map = new Map<string, QuickCommandRun>();
    for (const run of activeRuns) {
      if (run.status === "running") {
        map.set(run.commandId, run);
      }
    }
    return map;
  }, [activeRuns]);

  const activeRunCommandIds = useMemo(
    () => new Set(activeRunsByCommandId.keys()),
    [activeRunsByCommandId],
  );

  const commandsById = useMemo(
    () => new Map(botCommands.map((cmd) => [cmd.id, cmd])),
    [botCommands],
  );

  const savedRunningCount = useMemo(
    () =>
      botCommands.filter(
        (cmd) => activeRunCommandIds.has(cmd.id) || cmd.lastRunStatus === "running",
      ).length,
    [activeRunCommandIds, botCommands],
  );
  const runningCount = savedRunningCount + sessionBackgroundTasks.length;

  const filteredBackgroundTasks = useMemo(
    () => filterSessionBackgroundTasks(sessionBackgroundTasks, { query }),
    [query, sessionBackgroundTasks],
  );

  const proposalProjects = useMemo(() => {
    const activeManaged = managedProjects.filter((p) => p.status === "active");
    return activeManaged.length > 0
      ? activeManaged
      : allProjects.filter((p) => p.status === "active");
  }, [allProjects, managedProjects]);

  const availableCategories = useMemo(
    () => getAvailableQuickCommandCategories(botCommands),
    [botCommands],
  );

  const effectiveCategoryFilter =
    categoryFilter !== "all" && availableCategories.includes(categoryFilter)
      ? categoryFilter
      : "all";

  const filteredCommands = useMemo(
    () =>
      filterQuickCommands(botCommands, {
        query,
        scopeFilter: "bot",
        categoryFilter: effectiveCategoryFilter,
        runningOnly,
        activeRunCommandIds,
        projectsById,
      }),
    [activeRunCommandIds, botCommands, effectiveCategoryFilter, projectsById, query, runningOnly],
  );

  const executeRun = async (command: QuickCommand) => {
    setBusyKey(`run:${command.id}`);
    setActionError(null);
    try {
      const res = await api.runQuickCommand(command.id, { triggeredBy: "bot_ui" });
      bumpBotvisEventVersion();
      await onCommandsChanged();
      onOpenLogs(command.id, res.run.id);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : t("Failed to run command", "运行失败"));
    } finally {
      setBusyKey(null);
    }
  };

  const handleRunClick = (command: QuickCommand) => {
    if (command.confirmBeforeRun || isClientHighRiskCommand(command.command)) {
      setConfirmRunCommand(command);
      return;
    }
    void executeRun(command);
  };

  const handleStopClick = async (command: QuickCommand, run: QuickCommandRun) => {
    setBusyKey(`stop:${command.id}`);
    setActionError(null);
    try {
      await api.stopQuickCommandRun(run.id);
      bumpBotvisEventVersion();
      await onCommandsChanged();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : t("Failed to stop command", "停止失败"));
    } finally {
      setBusyKey(null);
    }
  };

  const handleTogglePin = async (command: QuickCommand) => {
    setBusyKey(`pin:${command.id}`);
    setActionError(null);
    try {
      await api.updateQuickCommand(command.id, { pinned: !command.pinned });
      bumpBotvisEventVersion();
      await onCommandsChanged();
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : t("Failed to update pin", "更新置顶失败"),
      );
    } finally {
      setBusyKey(null);
    }
  };

  const handleConfirmDelete = async () => {
    if (!confirmDeleteCommand) return;
    const target = confirmDeleteCommand;
    setConfirmDeleteCommand(null);
    setBusyKey(`delete:${target.id}`);
    setActionError(null);
    try {
      await api.deleteQuickCommand(target.id);
      bumpBotvisEventVersion();
      await onCommandsChanged();
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : t("Failed to delete command", "删除失败"),
      );
    } finally {
      setBusyKey(null);
    }
  };

  const handleResolveProposal = async (
    proposal: QuickCommandProposal,
    input: ResolveQuickCommandProposalInput,
  ) => {
    setBusyKey(`proposal:${proposal.id}`);
    setActionError(null);
    try {
      await api.resolveQuickCommandProposal(proposal.id, input);
      bumpBotvisEventVersion();
      await onCommandsChanged();
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : t("Failed to resolve proposal", "处理建议失败"),
      );
    } finally {
      setBusyKey(null);
    }
  };

  return (
    <section
      className={effectiveExpanded ? "flex min-h-0 flex-1 flex-col" : "shrink-0"}
      data-botvis-quick-commands-pane=""
    >
      {/* Header */}
      {hideHeader ? null : (
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border/70 px-3 py-2">
          <button
            type="button"
            onClick={() => onExpandedChange?.(!effectiveExpanded)}
            aria-expanded={effectiveExpanded}
            className="flex min-w-0 flex-1 items-center gap-1.5 text-left text-xs font-semibold text-foreground hover:text-primary"
          >
            {effectiveExpanded ? (
              <ChevronDownIcon className="size-3.5 shrink-0 text-muted-foreground" />
            ) : (
              <ChevronRightIcon className="size-3.5 shrink-0 text-muted-foreground" />
            )}
            <TerminalIcon className="size-3.5 shrink-0 text-muted-foreground" />
            <span className="truncate">{t("Quick Commands", "快捷命令")}</span>
            <span className="rounded bg-muted px-1 font-mono text-[10px] tabular-nums text-muted-foreground">
              {botCommands.length}
            </span>
            {runningCount > 0 ? (
              <Badge variant="info" size="sm">
                <Loader2Icon className="size-2.5 animate-spin" />
                {runningCount}
              </Badge>
            ) : null}
            {pendingProposals.length > 0 ? (
              <Badge variant="warning" size="sm">
                {pendingProposals.length}
              </Badge>
            ) : null}
          </button>

          <Button
            type="button"
            size="icon-xs"
            variant="ghost"
            aria-label={t("Add quick command", "新建快捷命令")}
            onClick={() => {
              setEditingCommand(null);
              setLocalEditorOpen(true);
              if (!effectiveExpanded) onExpandedChange?.(true);
            }}
          >
            <PlusIcon className="size-3.5" />
          </Button>
        </div>
      )}

      {effectiveExpanded ? (
        <div className="flex min-h-0 flex-1 flex-col">
          {/* Search & Filter */}
          <div className="shrink-0 space-y-2 border-b border-border/60 p-2.5">
            <Input
              size="compact"
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t("Search commands...", "搜索命令...")}
            />

            {botCommands.length > 0 || sessionBackgroundTasks.length > 0 ? (
              <div className="flex flex-wrap items-center gap-1">
                <button
                  type="button"
                  onClick={() => {
                    setCategoryFilter("all");
                    setRunningOnly(false);
                  }}
                  className={`rounded-md border px-1.5 py-0.5 text-[10.5px] transition-colors ${
                    effectiveCategoryFilter === "all" && !runningOnly
                      ? "border-primary/45 bg-primary/10 font-medium text-foreground"
                      : "border-border/70 bg-background/60 text-muted-foreground hover:text-foreground"
                  }`}
                >
                  {t("All", "全部")}
                </button>
                <button
                  type="button"
                  onClick={() => setRunningOnly((prev) => !prev)}
                  className={`inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[10.5px] transition-colors ${
                    runningOnly
                      ? "border-primary/45 bg-primary/10 font-medium text-foreground"
                      : "border-border/70 bg-background/60 text-muted-foreground hover:text-foreground"
                  }`}
                >
                  {runningCount > 0 ? (
                    <BreathingStatusDot
                      className="size-1.5"
                      dotClassName="bg-sky-500"
                      haloClassName="bg-sky-500/45"
                    />
                  ) : null}
                  <span>{t("Running", "处理中")}</span>
                  {runningCount > 0 ? (
                    <span className="font-mono text-[10px] tabular-nums">{runningCount}</span>
                  ) : null}
                </button>
                {availableCategories.map((cat) => {
                  const active = effectiveCategoryFilter === cat;
                  return (
                    <button
                      key={cat}
                      type="button"
                      onClick={() => setCategoryFilter((prev) => (prev === cat ? "all" : cat))}
                      className={`rounded-md border px-1.5 py-0.5 text-[10.5px] transition-colors ${
                        active
                          ? "border-primary/45 bg-primary/10 font-medium text-foreground"
                          : "border-border/70 bg-background/60 text-muted-foreground hover:text-foreground"
                      }`}
                    >
                      {t(CATEGORY_LABELS[cat][0], CATEGORY_LABELS[cat][1])}
                    </button>
                  );
                })}
              </div>
            ) : null}
          </div>

          {/* Scrollable Proposals & Command List */}
          <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-2.5">
            {actionError ? (
              <div className="rounded-lg border border-destructive/40 bg-destructive/10 px-2.5 py-1.5 text-[11px] text-destructive-foreground">
                {actionError}
              </div>
            ) : null}

            {filteredBackgroundTasks.length > 0 ? (
              <SessionBackgroundTasksSection
                tasks={filteredBackgroundTasks}
                projectsById={projectsById}
                showProjectBadge
                compact
                busyTaskId={busyBackgroundTaskId}
                onOpenLogs={(task) => onOpenSessionBackgroundLogs?.(task)}
                onStopTask={(task) => onStopSessionBackgroundTask?.(task)}
                onRestartTask={(task) => onRestartSessionBackgroundTask?.(task)}
                onSaveAsQuickCommand={(task) => {
                  setEditingCommand(null);
                  setSaveDraft(buildSessionBackgroundSaveDraft(task));
                  setLocalEditorOpen(true);
                }}
              />
            ) : null}

            {pendingProposals.length > 0 ? (
              <div className="space-y-1.5" data-botvis-quick-command-proposals-strip="">
                <div className="flex items-center justify-between text-[10.5px] font-medium text-warning-foreground">
                  <span>
                    {t(
                      `Pending Suggestions (${pendingProposals.length})`,
                      `待确认建议 (${pendingProposals.length})`,
                    )}
                  </span>
                </div>
                {pendingProposals.map((proposal) => (
                  <QuickCommandProposalCard
                    key={proposal.id}
                    proposal={proposal}
                    projects={proposalProjects}
                    projectsById={projectsById}
                    commandsById={commandsById}
                    allowProjectSwitch
                    compact
                    busy={busyKey === `proposal:${proposal.id}`}
                    onResolve={handleResolveProposal}
                    onViewCommand={(cmdId) => onOpenLogs(cmdId)}
                    onRunCommand={(cmdId) => {
                      const cmd = commandsById.get(cmdId);
                      if (cmd) handleRunClick(cmd);
                    }}
                  />
                ))}
              </div>
            ) : null}

            {filteredCommands.length === 0 && filteredBackgroundTasks.length === 0 ? (
              <div className="space-y-2 rounded-lg border border-dashed border-border/80 px-3 py-5 text-center text-xs text-muted-foreground">
                <div>
                  {botCommands.length === 0
                    ? t(
                        "No quick commands for this Bot yet. Add one manually or ask the Bot to propose commands.",
                        "当前 Bot 暂无快捷命令。可点击右上角 + 手动创建，或在对话中让 Bot 生成建议。",
                      )
                    : t("No quick commands match this filter.", "当前筛选条件下没有匹配的命令。")}
                </div>
                {botCommands.length > 0 &&
                (query || effectiveCategoryFilter !== "all" || runningOnly) ? (
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    onClick={() => {
                      setQuery("");
                      setCategoryFilter("all");
                      setRunningOnly(false);
                    }}
                  >
                    {t("Reset filters", "重置筛选")}
                  </Button>
                ) : null}
              </div>
            ) : (
              <div className="space-y-1.5">
                {filteredCommands.map((cmd) => {
                  const activeRun = activeRunsByCommandId.get(cmd.id) ?? null;
                  const displayStatus: QuickCommandRunStatus | null = activeRun
                    ? activeRun.status
                    : cmd.lastRunStatus;
                  const isHighRisk = cmd.confirmBeforeRun || isClientHighRiskCommand(cmd.command);
                  const isBusy =
                    busyKey === `run:${cmd.id}` ||
                    busyKey === `stop:${cmd.id}` ||
                    busyKey === `delete:${cmd.id}`;

                  return (
                    <div
                      key={cmd.id}
                      className="space-y-1.5 rounded-lg border border-border/75 bg-background/80 p-2 text-xs"
                      data-botvis-quick-command-id={cmd.id}
                    >
                      <div className="flex items-start justify-between gap-1.5">
                        <div className="flex min-w-0 flex-1 items-center gap-1.5">
                          {displayStatus === "running" ? (
                            <BreathingStatusDot
                              className="size-1.5"
                              dotClassName="bg-sky-500"
                              haloClassName="bg-sky-500/45"
                            />
                          ) : (
                            <span
                              className={`size-1.5 shrink-0 rounded-full ${statusDotClass(displayStatus)}`}
                              aria-hidden="true"
                            />
                          )}
                          {cmd.pinned ? <PinIcon className="size-3 shrink-0 text-primary" /> : null}
                          <span className="truncate font-medium text-foreground">{cmd.name}</span>
                        </div>

                        <div className="flex shrink-0 items-center gap-1">
                          {isHighRisk ? (
                            <AlertTriangleIcon
                              className="size-3 text-warning-foreground"
                              aria-label={t("Confirmation required", "运行前需确认")}
                            />
                          ) : null}
                          <Badge variant="outline" size="sm">
                            {t(CATEGORY_LABELS[cmd.category][0], CATEGORY_LABELS[cmd.category][1])}
                          </Badge>
                        </div>
                      </div>

                      <code className="block truncate rounded bg-muted/55 px-1.5 py-0.5 font-mono text-[10.5px] text-muted-foreground">
                        {cmd.command}
                      </code>

                      {cmd.cwd && cmd.cwd !== "." ? (
                        <div className="truncate font-mono text-[10px] text-muted-foreground">
                          cwd: {cmd.cwd}
                        </div>
                      ) : null}

                      <div className="flex flex-wrap items-center justify-between gap-1 pt-0.5">
                        <div className="flex items-center gap-1">
                          {activeRun ? (
                            <Button
                              type="button"
                              size="micro"
                              variant="destructive-outline"
                              disabled={isBusy}
                              onClick={() => void handleStopClick(cmd, activeRun)}
                            >
                              <SquareIcon className="size-2.5" />
                              {t("Stop", "停止")}
                            </Button>
                          ) : (
                            <Button
                              type="button"
                              size="micro"
                              variant="outline"
                              disabled={isBusy}
                              onClick={() => handleRunClick(cmd)}
                            >
                              <PlayIcon className="size-2.5" />
                              {t("Run", "运行")}
                            </Button>
                          )}
                          <Button
                            type="button"
                            size="micro"
                            variant="ghost"
                            onClick={() =>
                              onOpenLogs(cmd.id, activeRun?.id ?? cmd.lastRunId ?? null)
                            }
                          >
                            <ScrollTextIcon className="size-2.5" />
                            {t("Logs", "日志")}
                          </Button>
                        </div>

                        <div className="flex items-center gap-0.5">
                          <Button
                            type="button"
                            size="icon-micro"
                            variant={cmd.pinned ? "secondary" : "ghost"}
                            disabled={busyKey === `pin:${cmd.id}`}
                            aria-label={cmd.pinned ? t("Unpin", "取消置顶") : t("Pin", "置顶")}
                            onClick={() => void handleTogglePin(cmd)}
                          >
                            <PinIcon className="size-2.5" />
                          </Button>
                          <Button
                            type="button"
                            size="icon-micro"
                            variant="ghost"
                            aria-label={t("Edit command", "编辑命令")}
                            onClick={() => {
                              setEditingCommand(cmd);
                              setLocalEditorOpen(true);
                            }}
                          >
                            <PencilIcon className="size-2.5" />
                          </Button>
                          <Button
                            type="button"
                            size="icon-micro"
                            variant="ghost-destructive"
                            disabled={isBusy}
                            aria-label={t("Delete command", "删除命令")}
                            onClick={() => setConfirmDeleteCommand(cmd)}
                          >
                            <Trash2Icon className="size-2.5" />
                          </Button>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      ) : null}

      <QuickCommandEditorDialog
        open={effectiveEditorOpen}
        onOpenChange={handleEditorOpenChange}
        command={editingCommand}
        initialDraft={saveDraft}
        allowScopeSelection={false}
        defaultScope="bot"
        botId={botId}
        onSaved={() => {
          void onCommandsChanged();
        }}
      />

      {/* High-risk / confirm-before-run dialog */}
      <AlertDialog
        open={confirmRunCommand !== null}
        onOpenChange={(open) => {
          if (!open) setConfirmRunCommand(null);
        }}
      >
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>
              <span className="inline-flex items-center gap-2">
                <AlertTriangleIcon className="size-4 text-warning-foreground" />
                {t("Confirm Quick Command Run", "确认执行快捷命令")}
              </span>
            </AlertDialogTitle>
            <AlertDialogDescription>
              {confirmRunCommand && isClientHighRiskCommand(confirmRunCommand.command)
                ? t(
                    "This command matches a high-risk pattern. Review the command before executing.",
                    "该命令包含高风险操作模式，请在执行前确认。",
                  )
                : t(
                    "This command requires confirmation before execution.",
                    "该命令已设置运行前确认，是否继续执行？",
                  )}
            </AlertDialogDescription>
          </AlertDialogHeader>
          {confirmRunCommand ? (
            <div className="space-y-1.5 px-6 pb-4 text-xs">
              <div className="font-medium text-foreground">{confirmRunCommand.name}</div>
              <code className="block rounded border border-border bg-muted px-2.5 py-1.5 font-mono text-[11px] text-foreground">
                {confirmRunCommand.command}
              </code>
              {confirmRunCommand.cwd ? (
                <div className="font-mono text-[11px] text-muted-foreground">
                  cwd: {confirmRunCommand.cwd}
                </div>
              ) : null}
            </div>
          ) : null}
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="outline" size="sm" />}>
              {t("Cancel", "取消")}
            </AlertDialogClose>
            <Button
              type="button"
              size="sm"
              variant={
                confirmRunCommand && isClientHighRiskCommand(confirmRunCommand.command)
                  ? "destructive"
                  : "default"
              }
              onClick={() => {
                if (!confirmRunCommand) return;
                const target = confirmRunCommand;
                setConfirmRunCommand(null);
                void executeRun(target);
              }}
            >
              {t("Run Command", "确认运行")}
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>

      {/* Delete confirmation dialog */}
      <AlertDialog
        open={confirmDeleteCommand !== null}
        onOpenChange={(open) => {
          if (!open) setConfirmDeleteCommand(null);
        }}
      >
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("Delete Quick Command", "删除快捷命令")}</AlertDialogTitle>
            <AlertDialogDescription>
              {confirmDeleteCommand
                ? t(
                    `Delete "${confirmDeleteCommand.name}"? Saved run logs will no longer appear in the quick commands list.`,
                    `确定删除快捷命令「${confirmDeleteCommand.name}」吗？删除后将不再显示在快捷命令列表中。`,
                  )
                : ""}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="outline" size="sm" />}>
              {t("Cancel", "取消")}
            </AlertDialogClose>
            <Button
              type="button"
              size="sm"
              variant="destructive"
              onClick={() => void handleConfirmDelete()}
            >
              {t("Delete", "删除")}
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </section>
  );
}
