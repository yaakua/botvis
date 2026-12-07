import { useMemo, useState } from "react";
import { CheckIcon, FolderGit2Icon } from "lucide-react";
import type {
  BotProjectActionProposal,
  BotProjectExecutionMode,
  ProjectInstance,
} from "@botvis/contracts";

import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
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
import { useBotvisText } from "../i18n.ts";
import { BotvisProjectIcon, BotvisProjectTags } from "./BotvisProjectIdentity.tsx";

export function extractMessageProjectAction(
  meta: Record<string, unknown> | undefined,
): BotProjectActionProposal | null {
  if (!meta) return null;
  const raw = meta.projectAction;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  const title = typeof record.title === "string" ? record.title.trim() : "";
  const taskPrompt =
    typeof record.taskPrompt === "string" && record.taskPrompt.trim()
      ? record.taskPrompt.trim()
      : title;
  if (!title || !taskPrompt) return null;

  const suggestedProjectIds = Array.isArray(record.suggestedProjectIds)
    ? record.suggestedProjectIds.filter(
        (id): id is string => typeof id === "string" && id.trim().length > 0,
      )
    : [];
  const confirmedProjectIds = Array.isArray(record.confirmedProjectIds)
    ? record.confirmedProjectIds.filter(
        (id): id is string => typeof id === "string" && id.trim().length > 0,
      )
    : undefined;

  const status =
    record.status === "confirmed" || record.status === "cancelled" ? record.status : "pending";

  return {
    title,
    ...(typeof record.reason === "string" && record.reason.trim()
      ? { reason: record.reason.trim() }
      : {}),
    taskPrompt,
    selectionMode: record.selectionMode === "single" ? "single" : "multiple",
    executionMode: record.executionMode === "single_session" ? "single_session" : "per_project",
    suggestedProjectIds,
    status,
    ...(confirmedProjectIds ? { confirmedProjectIds } : {}),
    ...(typeof record.createdTaskId === "string" && record.createdTaskId.trim()
      ? { createdTaskId: record.createdTaskId.trim() }
      : {}),
  };
}

interface BotProjectActionDialogProps {
  readonly open: boolean;
  readonly botName: string;
  readonly proposal: BotProjectActionProposal;
  readonly projects: ReadonlyArray<ProjectInstance>;
  readonly submitting?: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onConfirm: (projectIds: string[], executionMode: BotProjectExecutionMode) => void;
  readonly onCancelAction: () => void;
}

export function BotProjectActionDialog({
  open,
  botName,
  proposal,
  projects,
  submitting = false,
  onOpenChange,
  onConfirm,
  onCancelAction,
}: BotProjectActionDialogProps) {
  const t = useBotvisText();
  const isSingle = proposal.selectionMode === "single";
  const activeProjects = useMemo(() => projects.filter((p) => p.status === "active"), [projects]);
  const suggestedSet = useMemo(
    () => new Set(proposal.suggestedProjectIds),
    [proposal.suggestedProjectIds],
  );

  const [selectedIds, setSelectedIds] = useState<string[]>(() => {
    const validSuggested = proposal.suggestedProjectIds.filter((id) =>
      activeProjects.some((p) => p.id === id),
    );
    if (isSingle) return validSuggested.slice(0, 1);
    return validSuggested;
  });
  const [executionMode, setExecutionMode] = useState<BotProjectExecutionMode>(
    () => proposal.executionMode ?? "per_project",
  );
  const [filterText, setFilterText] = useState("");

  const filteredProjects = useMemo(() => {
    const q = filterText.trim().toLowerCase();
    const list = q
      ? activeProjects.filter(
          (p) =>
            p.name.toLowerCase().includes(q) ||
            p.realPath.toLowerCase().includes(q) ||
            (p.userTags ?? []).some((tag) => tag.toLowerCase().includes(q)),
        )
      : activeProjects;
    // Show AI-recommended projects first so they are immediately visible.
    return [...list].sort((a, b) => {
      const aRec = suggestedSet.has(a.id) ? 0 : 1;
      const bRec = suggestedSet.has(b.id) ? 0 : 1;
      if (aRec !== bRec) return aRec - bRec;
      return a.name.localeCompare(b.name);
    });
  }, [activeProjects, filterText, suggestedSet]);

  const toggleProject = (projectId: string) => {
    if (submitting) return;
    if (isSingle) {
      setSelectedIds((prev) => (prev[0] === projectId ? [] : [projectId]));
      return;
    }
    setSelectedIds((prev) =>
      prev.includes(projectId) ? prev.filter((id) => id !== projectId) : [...prev, projectId],
    );
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup>
        <DialogHeader>
          <DialogTitle>
            {isSingle
              ? t("Confirm Target Project", "确认要操作的项目")
              : t("Confirm Target Projects", "确认要发起会话的项目")}
          </DialogTitle>
          <DialogDescription>
            {t(
              `${botName} detected an operation that needs to run on project workspace(s). Confirm which project(s) to include.`,
              `${botName} 识别到需要进入项目执行操作，请确认具体要操作哪些项目。`,
            )}
          </DialogDescription>
        </DialogHeader>

        <DialogPanel className="space-y-3">
          <div className="space-y-1 rounded-lg border border-border/80 bg-muted/30 p-3">
            <div className="text-[13px] font-semibold text-foreground">{proposal.title}</div>
            {proposal.reason ? (
              <p className="text-xs leading-relaxed text-muted-foreground">{proposal.reason}</p>
            ) : null}
          </div>

          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-muted-foreground">
              {t(
                `Selected ${selectedIds.length} of ${activeProjects.length}`,
                `已选 ${selectedIds.length} / ${activeProjects.length} 个项目`,
              )}
            </span>
            {!isSingle && activeProjects.length > 0 ? (
              <div className="flex items-center gap-1.5">
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  disabled={submitting}
                  onClick={() => setSelectedIds(activeProjects.map((p) => p.id))}
                >
                  {t("Select all", "全选")}
                </Button>
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  disabled={submitting || selectedIds.length === 0}
                  onClick={() => setSelectedIds([])}
                >
                  {t("Clear", "清空")}
                </Button>
              </div>
            ) : null}
          </div>

          {activeProjects.length > 6 ? (
            <Input
              size="sm"
              value={filterText}
              onChange={(e) => setFilterText(e.target.value)}
              placeholder={t("Filter projects by name or path...", "按项目名或路径筛选...")}
            />
          ) : null}

          <div className="max-h-64 space-y-1.5 overflow-y-auto pr-1">
            {filteredProjects.length === 0 ? (
              <div className="rounded-lg border border-dashed border-border p-4 text-center text-xs text-muted-foreground">
                {t("No matching active projects found.", "没有找到匹配的活跃项目。")}
              </div>
            ) : (
              filteredProjects.map((proj) => {
                const isSelected = selectedIds.includes(proj.id);
                const isRecommended = suggestedSet.has(proj.id);
                return (
                  <button
                    key={proj.id}
                    type="button"
                    role={isSingle ? "radio" : "checkbox"}
                    aria-checked={isSelected}
                    disabled={submitting}
                    onClick={() => toggleProject(proj.id)}
                    className={`flex w-full items-start gap-2.5 rounded-lg border px-3 py-2 text-left transition-colors disabled:pointer-events-none disabled:opacity-50 ${
                      isSelected
                        ? "border-primary/50 bg-primary/6 text-foreground"
                        : "border-border/70 bg-background/40 text-foreground hover:border-border hover:bg-accent/40"
                    }`}
                  >
                    <span
                      aria-hidden="true"
                      className={`mt-0.5 flex size-4 shrink-0 items-center justify-center border transition-colors ${
                        isSingle ? "rounded-full" : "rounded-[4px]"
                      } ${
                        isSelected
                          ? "border-primary bg-primary text-primary-foreground"
                          : "border-muted-foreground/40 bg-background"
                      }`}
                    >
                      {isSelected ? (
                        isSingle ? (
                          <span className="size-1.5 rounded-full bg-current" />
                        ) : (
                          <CheckIcon className="size-3 stroke-[2.5]" />
                        )
                      ) : null}
                    </span>
                    <span className="min-w-0 flex-1 space-y-0.5">
                      <span className="flex flex-wrap items-center gap-1.5">
                        <BotvisProjectIcon project={proj} className="size-3.5 shrink-0" />
                        <span className="truncate text-[13px] font-medium text-foreground">
                          {proj.name}
                        </span>
                        <BotvisProjectTags project={proj} maxTags={2} />
                        {isRecommended ? (
                          <Badge variant="secondary" size="sm">
                            {t("Suggested", "AI 推荐")}
                          </Badge>
                        ) : null}
                      </span>
                      <span className="block truncate font-mono text-[11px] text-muted-foreground">
                        {proj.realPath}
                      </span>
                    </span>
                  </button>
                );
              })
            )}
          </div>
          {selectedIds.length > 1 ? (
            <div className="space-y-1.5 rounded-lg border border-border/80 bg-muted/20 p-2.5">
              <div className="text-[11px] font-medium text-muted-foreground">
                {t("Execution mode", "执行方式")}
              </div>
              <div className="grid grid-cols-2 gap-1.5">
                <button
                  type="button"
                  disabled={submitting}
                  onClick={() => setExecutionMode("per_project")}
                  className={`rounded-md border px-2.5 py-1.5 text-left text-xs transition-colors ${
                    executionMode === "per_project"
                      ? "border-primary/50 bg-primary/8 font-medium text-foreground"
                      : "border-border/70 bg-background/40 text-muted-foreground hover:text-foreground"
                  }`}
                >
                  <div>{t("One session per project", "按项目拆分子任务")}</div>
                  <div className="text-[11px] font-normal text-muted-foreground">
                    {t("Best for larger changes", "适合改动较大或各自独立")}
                  </div>
                </button>
                <button
                  type="button"
                  disabled={submitting}
                  onClick={() => setExecutionMode("single_session")}
                  className={`rounded-md border px-2.5 py-1.5 text-left text-xs transition-colors ${
                    executionMode === "single_session"
                      ? "border-primary/50 bg-primary/8 font-medium text-foreground"
                      : "border-border/70 bg-background/40 text-muted-foreground hover:text-foreground"
                  }`}
                >
                  <div>{t("Single combined session", "单会话统一处理")}</div>
                  <div className="text-[11px] font-normal text-muted-foreground">
                    {t("Best for small uniform edits", "适合多项目小改动")}
                  </div>
                </button>
              </div>
            </div>
          ) : null}
        </DialogPanel>

        <DialogFooter>
          <Button type="button" variant="outline" disabled={submitting} onClick={onCancelAction}>
            {t("Cancel & keep chatting", "取消，继续对话")}
          </Button>
          <Button
            type="button"
            variant="default"
            disabled={submitting || selectedIds.length === 0}
            onClick={() =>
              onConfirm(selectedIds, selectedIds.length <= 1 ? "single_session" : executionMode)
            }
          >
            {submitting
              ? t("Starting...", "发起中...")
              : t(
                  `Confirm (${selectedIds.length} ${selectedIds.length === 1 ? "project" : "projects"})`,
                  `确认操作（${selectedIds.length} 个项目）`,
                )}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

interface BotProjectActionInlineCardProps {
  readonly proposal: BotProjectActionProposal;
  readonly projectsById: ReadonlyMap<string, ProjectInstance>;
  readonly busy?: boolean;
  readonly onOpenDialog: () => void;
  readonly onCancel: () => void;
  readonly onOpenTask?: (taskId: string) => void;
}

export function BotProjectActionInlineCard({
  proposal,
  projectsById,
  busy = false,
  onOpenDialog,
  onCancel,
  onOpenTask,
}: BotProjectActionInlineCardProps) {
  const t = useBotvisText();
  const displayIds =
    proposal.status === "confirmed"
      ? (proposal.confirmedProjectIds ?? [])
      : proposal.suggestedProjectIds;
  const displayNames = displayIds.map((id) => projectsById.get(id)?.name ?? id).filter(Boolean);

  if (proposal.status === "cancelled") {
    return (
      <div className="mt-2.5 inline-flex items-center gap-1.5 rounded-lg border border-border/70 bg-muted/30 px-2.5 py-1.5 text-xs text-muted-foreground">
        <FolderGit2Icon className="size-3.5 shrink-0" />
        <span>
          {t("Project operation cancelled. Continuing chat.", "已取消项目操作，继续当前对话。")}
        </span>
      </div>
    );
  }

  if (proposal.status === "confirmed") {
    return (
      <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-card px-3 py-2.5 text-xs">
        <div className="flex min-w-0 items-center gap-2">
          <FolderGit2Icon className="size-3.5 shrink-0 text-primary" />
          <span className="truncate font-medium text-foreground">
            {t(
              `Confirmed for ${displayNames.length} project(s): ${displayNames.join(", ")}`,
              `已确认操作 ${displayNames.length} 个项目：${displayNames.join("、")}`,
            )}
          </span>
        </div>
        {proposal.createdTaskId && onOpenTask ? (
          <Button
            type="button"
            size="xs"
            variant="outline"
            onClick={() => onOpenTask(proposal.createdTaskId!)}
          >
            {t("View task", "查看任务")}
          </Button>
        ) : null}
      </div>
    );
  }

  return (
    <div
      className="mt-3 space-y-2.5 rounded-xl border border-border bg-card p-3.5"
      data-botvis-project-action-card=""
    >
      <div className="flex items-start justify-between gap-2">
        <div className="flex items-center gap-2 text-[13px] font-semibold text-foreground">
          <FolderGit2Icon className="size-3.5 shrink-0 text-primary" />
          <span>{proposal.title}</span>
        </div>
        <Badge variant="outline" size="sm">
          {t("Needs confirmation", "待确认项目")}
        </Badge>
      </div>
      {proposal.reason ? (
        <p className="text-xs leading-relaxed text-muted-foreground">{proposal.reason}</p>
      ) : null}
      {displayNames.length > 0 ? (
        <div className="flex flex-wrap gap-1.5">
          {displayNames.map((name) => (
            <Badge key={name} variant="secondary" size="sm">
              {name}
            </Badge>
          ))}
        </div>
      ) : null}
      <div className="flex flex-wrap items-center gap-2 pt-0.5">
        <Button type="button" size="xs" variant="default" disabled={busy} onClick={onOpenDialog}>
          {t("Select & Confirm Projects", "确认要操作的项目")}
        </Button>
        <Button type="button" size="xs" variant="outline" disabled={busy} onClick={onCancel}>
          {t("Cancel", "取消")}
        </Button>
      </div>
    </div>
  );
}
