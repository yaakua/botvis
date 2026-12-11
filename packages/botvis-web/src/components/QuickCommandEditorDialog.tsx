import { useMemo, useState } from "react";
import { AlertTriangleIcon, GlobeIcon, FolderGit2Icon } from "lucide-react";
import type {
  ProjectInstance,
  QuickCommand,
  QuickCommandCategory,
  QuickCommandScope,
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
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/components/ui/select";
import { Switch } from "~/components/ui/switch";
import { Textarea } from "~/components/ui/textarea";

import { bumpBotvisEventVersion, useBotvisApi } from "../context/BotvisContext.tsx";
import { useBotvisText } from "../i18n.ts";
import { BotvisProjectPicker } from "./BotvisProjectPicker.tsx";
import { QUICK_COMMAND_CATEGORIES, isClientHighRiskCommand } from "./quickCommands.logic.ts";

export interface QuickCommandEditorDraft {
  readonly scope?: QuickCommandScope | undefined;
  readonly projectId?: string | null | undefined;
  readonly name?: string | undefined;
  readonly command?: string | undefined;
  readonly cwd?: string | null | undefined;
  readonly category?: QuickCommandCategory | undefined;
  readonly longRunning?: boolean | undefined;
  readonly description?: string | null | undefined;
}

import type { EnvironmentId } from "@t3tools/contracts";

export interface QuickCommandEditorDialogProps {
  readonly environmentId?: EnvironmentId | null | undefined;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly command?: QuickCommand | null | undefined;
  readonly initialDraft?: QuickCommandEditorDraft | null | undefined;
  readonly allowScopeSelection?: boolean | undefined;
  readonly defaultScope?: QuickCommandScope | undefined;
  readonly defaultProjectIds?: ReadonlyArray<string> | undefined;
  readonly botId?: string | null | undefined;
  readonly projects?: ReadonlyArray<ProjectInstance> | undefined;
  readonly lockedProjectId?: string | null | undefined;
  readonly lockedWorkspaceRoot?: string | null | undefined;
  readonly lockedProjectName?: string | null | undefined;
  readonly onSaved?: ((command: QuickCommand) => void) | undefined;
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

interface QuickCommandEditorFormProps {
  readonly environmentId?: EnvironmentId | null | undefined;
  readonly command: QuickCommand | null;
  readonly initialDraft: QuickCommandEditorDraft | null;
  readonly allowScopeSelection: boolean;
  readonly defaultScope: QuickCommandScope;
  readonly defaultProjectIds: ReadonlyArray<string>;
  readonly botId: string | null;
  readonly activeProjects: ReadonlyArray<ProjectInstance>;
  readonly lockedProjectId: string | null;
  readonly lockedWorkspaceRoot: string | null;
  readonly lockedProjectName: string | null;
  readonly onClose: () => void;
  readonly onSaved?: ((command: QuickCommand) => void) | undefined;
}

function QuickCommandEditorForm({
  environmentId,
  command,
  initialDraft,
  allowScopeSelection,
  defaultScope,
  defaultProjectIds,
  botId,
  activeProjects,
  lockedProjectId,
  lockedWorkspaceRoot,
  lockedProjectName,
  onClose,
  onSaved,
}: QuickCommandEditorFormProps) {
  const api = useBotvisApi(environmentId);
  const t = useBotvisText();
  const isEdit = command !== null;

  const initialScope: QuickCommandScope = command
    ? command.scope
    : !allowScopeSelection
      ? defaultScope
      : (initialDraft?.scope ?? defaultScope);

  const [scope, setScope] = useState<QuickCommandScope>(initialScope);
  const [selectedProjectIds, setSelectedProjectIds] = useState<string[]>(() => {
    if (command?.projectId) return [command.projectId];
    if (lockedProjectId) return [lockedProjectId];
    if (initialDraft?.projectId) return [initialDraft.projectId];
    if (defaultProjectIds.length > 0) return [...new Set(defaultProjectIds)];
    if (initialScope === "project" && activeProjects.length === 1 && activeProjects[0]) {
      return [activeProjects[0].id];
    }
    return [];
  });
  const [name, setName] = useState(command?.name ?? initialDraft?.name ?? "");
  const [commandText, setCommandText] = useState(command?.command ?? initialDraft?.command ?? "");
  const [cwd, setCwd] = useState(command?.cwd ?? initialDraft?.cwd ?? "");
  const [category, setCategory] = useState<QuickCommandCategory>(
    command?.category ?? initialDraft?.category ?? "custom",
  );
  const [description, setDescription] = useState(
    command?.description ?? initialDraft?.description ?? "",
  );
  const [longRunning, setLongRunning] = useState(
    command?.longRunning ?? initialDraft?.longRunning ?? false,
  );
  const [confirmBeforeRun, setConfirmBeforeRun] = useState(command?.confirmBeforeRun ?? false);
  const [confirmTouched, setConfirmTouched] = useState(command !== null);
  const [pinned, setPinned] = useState(command?.pinned ?? false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const projectsById = useMemo(
    () => new Map(activeProjects.map((p) => [p.id, p])),
    [activeProjects],
  );

  const primarySelectedProject = selectedProjectIds[0]
    ? (projectsById.get(selectedProjectIds[0]) ?? null)
    : null;
  const highRiskDetected = isClientHighRiskCommand(commandText);
  const effectiveConfirmBeforeRun = confirmTouched
    ? confirmBeforeRun
    : confirmBeforeRun || highRiskDetected;

  const handleCommandTextChange = (next: string) => {
    setCommandText(next);
    if (!confirmTouched && isClientHighRiskCommand(next)) {
      setConfirmBeforeRun(true);
    }
  };

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    const trimmedName = name.trim();
    const trimmedCommand = commandText.trim();
    if (!trimmedName || !trimmedCommand) {
      setError(t("Name and command are required.", "名称和命令不能为空。"));
      return;
    }

    if (scope === "bot" && !(command?.botId ?? botId)) {
      setError(
        t("Bot context is required for Bot Global commands.", "Bot 全局命令需要绑定当前 Bot。"),
      );
      return;
    }

    if (!isEdit && scope === "project" && allowScopeSelection) {
      if (selectedProjectIds.length === 0) {
        setError(
          t(
            "Select at least one target project for project-scoped commands.",
            "项目级命令必须至少选择一个目标项目。",
          ),
        );
        return;
      }

      setSaving(true);
      setError(null);
      let lastSaved: QuickCommand | null = null;
      let createdCount = 0;
      try {
        for (const pid of selectedProjectIds) {
          const proj = projectsById.get(pid);
          lastSaved = await api.createQuickCommand({
            scope: "project",
            projectId: pid,
            workspaceRoot: proj?.realPath ?? null,
            botId: null,
            name: trimmedName,
            description: description.trim() || null,
            command: trimmedCommand,
            cwd: cwd.trim() || null,
            category,
            longRunning,
            confirmBeforeRun: effectiveConfirmBeforeRun,
            source: "manual",
            pinned,
          });
          createdCount += 1;
        }
        bumpBotvisEventVersion();
        if (lastSaved) onSaved?.(lastSaved);
        onClose();
      } catch (err) {
        if (createdCount > 0) {
          bumpBotvisEventVersion();
          if (lastSaved) onSaved?.(lastSaved);
        }
        setError(
          err instanceof Error
            ? err.message
            : t("Failed to save quick command", "保存快捷命令失败"),
        );
      } finally {
        setSaving(false);
      }
      return;
    }

    const singleProjectId = selectedProjectIds[0] ?? "";
    const resolvedProjectId =
      scope === "project"
        ? allowScopeSelection
          ? singleProjectId || null
          : lockedProjectId
        : null;
    const resolvedWorkspaceRoot =
      scope === "project"
        ? allowScopeSelection
          ? (primarySelectedProject?.realPath ??
            command?.workspaceRoot ??
            lockedWorkspaceRoot ??
            null)
          : (lockedWorkspaceRoot ??
            primarySelectedProject?.realPath ??
            command?.workspaceRoot ??
            null)
        : null;

    if (scope === "project" && !resolvedProjectId && !resolvedWorkspaceRoot) {
      setError(
        t("Select a target project for project-scoped commands.", "项目级命令必须选择目标项目。"),
      );
      return;
    }

    setSaving(true);
    setError(null);
    try {
      const saved = isEdit
        ? await api.updateQuickCommand(command.id, {
            ...(scope === "project"
              ? {
                  projectId: resolvedProjectId,
                  workspaceRoot: resolvedWorkspaceRoot,
                }
              : {}),
            name: trimmedName,
            description: description.trim() || null,
            command: trimmedCommand,
            cwd: cwd.trim() || null,
            category,
            longRunning,
            confirmBeforeRun: effectiveConfirmBeforeRun,
            pinned,
          })
        : await api.createQuickCommand({
            scope,
            projectId: resolvedProjectId,
            workspaceRoot: resolvedWorkspaceRoot,
            botId: scope === "bot" ? botId : null,
            name: trimmedName,
            description: description.trim() || null,
            command: trimmedCommand,
            cwd: cwd.trim() || null,
            category,
            longRunning,
            confirmBeforeRun: effectiveConfirmBeforeRun,
            source: "manual",
            pinned,
          });
      bumpBotvisEventVersion();
      onSaved?.(saved);
      onClose();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : t("Failed to save quick command", "保存快捷命令失败"),
      );
    } finally {
      setSaving(false);
    }
  };

  const displayLockedProjectLabel =
    lockedProjectName ??
    primarySelectedProject?.name ??
    lockedWorkspaceRoot ??
    lockedProjectId ??
    t("Current Project", "当前项目");

  return (
    <form
      className="flex min-h-0 flex-1 flex-col overflow-hidden"
      onSubmit={(e) => void handleSubmit(e)}
    >
      <DialogHeader>
        <DialogTitle>
          {isEdit
            ? t("Edit Quick Command", "编辑快捷命令")
            : t("New Quick Command", "新建快捷命令")}
        </DialogTitle>
        <DialogDescription>
          {t(
            "Configure a reusable shell command with safe working directory constraints and live log streaming.",
            "配置可复用的快捷命令，执行时受工作目录安全校验约束并支持实时日志流。",
          )}
        </DialogDescription>
      </DialogHeader>

      <DialogPanel scrollFade={false}>
        <div className="max-h-[58dvh] space-y-3 overflow-y-auto pr-1 text-xs">
          {error ? (
            <div className="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive-foreground">
              {error}
            </div>
          ) : null}

          <div className="grid gap-3 sm:grid-cols-2">
            <label className="space-y-1">
              <span className="font-medium text-foreground">{t("Name", "命令名称")}</span>
              <Input
                size="sm"
                required
                disabled={saving}
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder={t("e.g. Run unit tests", "例如：运行单元测试")}
              />
            </label>

            <div className="space-y-1">
              <span className="font-medium text-foreground">{t("Category", "分类")}</span>
              <div className="w-full">
                <Select
                  value={category}
                  disabled={saving}
                  onValueChange={(value) => {
                    if (value) setCategory(value as QuickCommandCategory);
                  }}
                >
                  <SelectTrigger size="sm">
                    <SelectValue>
                      {t(CATEGORY_LABELS[category][0], CATEGORY_LABELS[category][1])}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectPopup>
                    {QUICK_COMMAND_CATEGORIES.map((cat) => (
                      <SelectItem key={cat} value={cat}>
                        {t(CATEGORY_LABELS[cat][0], CATEGORY_LABELS[cat][1])}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
              </div>
            </div>
          </div>

          <div className="space-y-1.5">
            <span className="font-medium text-foreground">{t("Scope", "作用域")}</span>
            {allowScopeSelection && !isEdit ? (
              <div className="grid grid-cols-2 gap-1.5">
                <button
                  type="button"
                  disabled={saving || !botId}
                  onClick={() => setScope("bot")}
                  className={`flex items-center gap-2 rounded-lg border px-2.5 py-2 text-left transition-colors ${
                    scope === "bot"
                      ? "border-primary/50 bg-primary/8 font-medium text-foreground"
                      : "border-border/70 bg-background text-muted-foreground hover:text-foreground"
                  }`}
                >
                  <GlobeIcon className="size-3.5 shrink-0" />
                  <span>{t("Bot Global", "Bot 全局")}</span>
                </button>
                <button
                  type="button"
                  disabled={saving || activeProjects.length === 0}
                  onClick={() => {
                    setScope("project");
                    if (
                      selectedProjectIds.length === 0 &&
                      activeProjects.length === 1 &&
                      activeProjects[0]
                    ) {
                      setSelectedProjectIds([activeProjects[0].id]);
                    }
                  }}
                  className={`flex items-center gap-2 rounded-lg border px-2.5 py-2 text-left transition-colors ${
                    scope === "project"
                      ? "border-primary/50 bg-primary/8 font-medium text-foreground"
                      : "border-border/70 bg-background text-muted-foreground hover:text-foreground"
                  }`}
                >
                  <FolderGit2Icon className="size-3.5 shrink-0" />
                  <span>{t("Project", "绑定项目")}</span>
                </button>
              </div>
            ) : (
              <div className="flex items-center gap-2">
                <Badge variant="secondary" size="sm">
                  {scope === "bot" ? (
                    <>
                      <GlobeIcon className="size-3" />
                      {t("Bot Global", "Bot 全局")}
                    </>
                  ) : (
                    <>
                      <FolderGit2Icon className="size-3" />
                      {displayLockedProjectLabel}
                    </>
                  )}
                </Badge>
              </div>
            )}

            {scope === "project" && allowScopeSelection ? (
              <div className="space-y-1 pt-1">
                <BotvisProjectPicker
                  projects={activeProjects}
                  mode={isEdit ? "single" : "multiple"}
                  selectedIds={selectedProjectIds}
                  onChange={setSelectedProjectIds}
                  suggestionsPlacement="inline"
                  allowClear={!isEdit}
                  disabled={saving}
                  ariaLabel={t("Target projects", "目标项目")}
                  placeholder={
                    isEdit
                      ? t("Type project keyword...", "输入关键词搜索项目...")
                      : t(
                          "Type keywords to pick one or more projects...",
                          "输入关键词搜索并选择项目（可多选）...",
                        )
                  }
                />
              </div>
            ) : null}
          </div>

          <label className="block space-y-1">
            <span className="font-medium text-foreground">{t("Command", "Shell 命令")}</span>
            <div className="font-mono">
              <Textarea
                size="sm"
                rows={3}
                required
                disabled={saving}
                value={commandText}
                onChange={(e) => handleCommandTextChange(e.target.value)}
                placeholder={t("e.g. pnpm --filter @app/web test", "例如：pnpm test")}
              />
            </div>
          </label>

          {highRiskDetected ? (
            <div className="flex items-start gap-2 rounded-lg border border-warning/40 bg-warning/10 px-3 py-2 text-[11.5px] text-warning-foreground">
              <AlertTriangleIcon className="mt-0.5 size-3.5 shrink-0" />
              <span>
                {t(
                  "Potentially destructive or privileged command detected. Confirmation before run is recommended.",
                  "检测到潜在高风险或破坏性命令，建议开启运行前二次确认。",
                )}
              </span>
            </div>
          ) : null}

          <div className="grid gap-3 sm:grid-cols-2">
            <label className="space-y-1">
              <span className="font-medium text-foreground">
                {t("Working Directory (optional)", "工作目录（可选）")}
              </span>
              <Input
                size="sm"
                font="mono"
                disabled={saving}
                value={cwd}
                onChange={(e) => setCwd(e.target.value)}
                placeholder={
                  scope === "project"
                    ? t(". or relative subdir", ". 或项目内相对子目录")
                    : t("/path/to/dir (optional)", "绝对路径（留空则使用 Bot 默认工作区）")
                }
              />
            </label>

            <label className="space-y-1">
              <span className="font-medium text-foreground">
                {t("Description (optional)", "说明（可选）")}
              </span>
              <Input
                size="sm"
                disabled={saving}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder={t("What this command does", "简要描述命令用途")}
              />
            </label>
          </div>

          <div className="space-y-2 rounded-lg border border-border/75 bg-muted/20 p-2.5">
            <div className="flex items-center justify-between gap-3">
              <div>
                <div className="font-medium text-foreground">
                  {t("Long-running process", "常驻后台进程")}
                </div>
                <div className="text-[11px] text-muted-foreground">
                  {t(
                    "Mark dev servers, watchers, or tail commands that run until stopped.",
                    "适用于开发服务器、监听脚本等需要手动停止的长驻进程。",
                  )}
                </div>
              </div>
              <Switch
                size="sm"
                disabled={saving}
                checked={longRunning}
                onCheckedChange={setLongRunning}
              />
            </div>

            <div className="flex items-center justify-between gap-3">
              <div>
                <div className="font-medium text-foreground">
                  {t("Confirm before run", "运行前二次确认")}
                </div>
                <div className="text-[11px] text-muted-foreground">
                  {t(
                    "Show a confirmation dialog before executing this command.",
                    "点击运行时先弹出确认窗口，避免误操作。",
                  )}
                </div>
              </div>
              <Switch
                size="sm"
                disabled={saving}
                checked={effectiveConfirmBeforeRun}
                onCheckedChange={(checked) => {
                  setConfirmTouched(true);
                  setConfirmBeforeRun(checked);
                }}
              />
            </div>

            <div className="flex items-center justify-between gap-3">
              <div>
                <div className="font-medium text-foreground">{t("Pin to top", "置顶固定")}</div>
                <div className="text-[11px] text-muted-foreground">
                  {t("Keep this command at the top of the list.", "在快捷命令列表顶部优先展示。")}
                </div>
              </div>
              <Switch size="sm" disabled={saving} checked={pinned} onCheckedChange={setPinned} />
            </div>
          </div>
        </div>
      </DialogPanel>

      <DialogFooter>
        <Button type="button" size="sm" variant="outline" disabled={saving} onClick={onClose}>
          {t("Cancel", "取消")}
        </Button>
        <Button
          type="submit"
          size="sm"
          variant="default"
          disabled={saving || !name.trim() || !commandText.trim()}
        >
          {saving
            ? t("Saving...", "保存中...")
            : isEdit
              ? t("Save Changes", "保存修改")
              : scope === "project" && allowScopeSelection && selectedProjectIds.length > 1
                ? t(
                    `Create for ${selectedProjectIds.length} Projects`,
                    `为 ${selectedProjectIds.length} 个项目创建`,
                  )
                : t("Create Command", "创建命令")}
        </Button>
      </DialogFooter>
    </form>
  );
}

export function QuickCommandEditorDialog({
  environmentId,
  open,
  onOpenChange,
  command = null,
  initialDraft = null,
  allowScopeSelection = false,
  defaultScope = "project",
  defaultProjectIds = [],
  botId = null,
  projects = [],
  lockedProjectId = null,
  lockedWorkspaceRoot = null,
  lockedProjectName = null,
  onSaved,
}: QuickCommandEditorDialogProps) {
  const activeProjects = useMemo(
    () => projects.filter((proj) => proj.status === "active"),
    [projects],
  );
  const draftKey = initialDraft
    ? `${initialDraft.scope ?? ""}:${initialDraft.projectId ?? ""}:${initialDraft.name ?? ""}:${initialDraft.command ?? ""}`
    : "";

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup className="max-w-lg">
        {open ? (
          <QuickCommandEditorForm
            key={`${command?.id ?? "new"}:${lockedProjectId ?? ""}:${defaultScope}:${defaultProjectIds.join(",")}:${draftKey}`}
            environmentId={environmentId}
            command={command}
            initialDraft={initialDraft}
            allowScopeSelection={allowScopeSelection}
            defaultScope={defaultScope}
            defaultProjectIds={defaultProjectIds}
            botId={botId}
            activeProjects={activeProjects}
            lockedProjectId={lockedProjectId}
            lockedWorkspaceRoot={lockedWorkspaceRoot}
            lockedProjectName={lockedProjectName}
            onClose={() => onOpenChange(false)}
            onSaved={onSaved}
          />
        ) : null}
      </DialogPopup>
    </Dialog>
  );
}
