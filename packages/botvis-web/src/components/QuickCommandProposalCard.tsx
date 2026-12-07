import { useMemo, useState } from "react";
import {
  AlertTriangleIcon,
  CheckCircle2Icon,
  GlobeIcon,
  PencilIcon,
  PlayIcon,
  TerminalIcon,
  XIcon,
} from "lucide-react";
import type {
  ProjectInstance,
  QuickCommand,
  QuickCommandCategory,
  QuickCommandProposal,
  QuickCommandProposalItem,
  QuickCommandScope,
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
import { Switch } from "~/components/ui/switch";

import type { ResolveQuickCommandProposalInput } from "../api.ts";
import { useBotvisText } from "../i18n.ts";
import { BotvisProjectPicker } from "./BotvisProjectPicker.tsx";
import { QUICK_COMMAND_CATEGORIES, isClientHighRiskCommand } from "./quickCommands.logic.ts";

export interface QuickCommandProposalCardProps {
  readonly proposal: QuickCommandProposal;
  readonly projects?: ReadonlyArray<ProjectInstance> | undefined;
  readonly projectsById?: ReadonlyMap<string, ProjectInstance> | undefined;
  readonly commandsById?: ReadonlyMap<string, QuickCommand> | undefined;
  readonly allowProjectSwitch?: boolean | undefined;
  readonly compact?: boolean | undefined;
  readonly busy?: boolean | undefined;
  readonly onResolve: (
    proposal: QuickCommandProposal,
    input: ResolveQuickCommandProposalInput,
  ) => void | Promise<void>;
  readonly onViewCommand?: ((commandId: string) => void) | undefined;
  readonly onRunCommand?: ((commandId: string) => void) | undefined;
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

interface PendingProposalBodyProps {
  readonly proposal: QuickCommandProposal;
  readonly projectList: ReadonlyArray<ProjectInstance>;
  readonly projectsById: ReadonlyMap<string, ProjectInstance>;
  readonly allowProjectSwitch: boolean;
  readonly compact: boolean;
  readonly busy: boolean;
  readonly onResolve: (
    proposal: QuickCommandProposal,
    input: ResolveQuickCommandProposalInput,
  ) => void | Promise<void>;
}

interface DraftProposalEntry {
  readonly rowKey: string;
  readonly item: QuickCommandProposalItem;
  readonly selected: boolean;
}

function PendingProposalBody({
  proposal,
  projectList,
  projectsById,
  allowProjectSwitch,
  compact,
  busy,
  onResolve,
}: PendingProposalBodyProps) {
  const t = useBotvisText();
  const [entries, setEntries] = useState<DraftProposalEntry[]>(() => {
    const seen = new Map<string, number>();
    return proposal.items.map((item) => {
      const base = `${proposal.id}:${item.action}:${item.targetCommandId ?? ""}:${item.name}:${item.command}`;
      const count = (seen.get(base) ?? 0) + 1;
      seen.set(base, count);
      return {
        rowKey: count === 1 ? base : `${base}#${count}`,
        item: { ...item },
        selected: true,
      };
    });
  });
  const [editingRowKey, setEditingRowKey] = useState<string | null>(null);
  const [hasEdits, setHasEdits] = useState(false);

  const selectedIndexes = useMemo(() => {
    const indexes: number[] = [];
    for (let i = 0; i < entries.length; i += 1) {
      if (entries[i]?.selected) indexes.push(i);
    }
    return indexes;
  }, [entries]);

  const anySelectedInvalid = useMemo(
    () =>
      selectedIndexes.some((idx) => {
        const item = entries[idx]?.item;
        return !item || !item.name.trim() || !item.command.trim();
      }),
    [entries, selectedIndexes],
  );

  const updateItem = (rowKey: string, patch: Partial<QuickCommandProposalItem>) => {
    setHasEdits(true);
    setEntries((prev) =>
      prev.map((entry) =>
        entry.rowKey === rowKey ? { ...entry, item: { ...entry.item, ...patch } } : entry,
      ),
    );
  };

  const toggleRow = (rowKey: string, checked: boolean) => {
    setEntries((prev) =>
      prev.map((entry) => (entry.rowKey === rowKey ? { ...entry, selected: checked } : entry)),
    );
  };

  const resolveScopeLabel = (item: QuickCommandProposalItem): string => {
    const scope = item.scope ?? proposal.scope;
    if (scope === "bot") return t("Bot Global", "Bot 全局");
    const pid = item.projectId ?? proposal.projectId;
    if (pid) {
      const matched = projectsById.get(pid);
      if (matched) return matched.name;
      return pid;
    }
    return t("Project", "项目");
  };

  const handleConfirm = () => {
    if (busy || selectedIndexes.length === 0 || anySelectedInvalid) return;
    if (!hasEdits) {
      void onResolve(proposal, {
        decision: "confirm",
        selectedIndexes,
      });
      return;
    }
    const items = entries
      .filter((entry) => entry.selected)
      .map((entry) => ({
        ...entry.item,
        name: entry.item.name.trim(),
        command: entry.item.command.trim(),
        cwd: entry.item.cwd?.trim() || null,
      }));
    void onResolve(proposal, {
      decision: "confirm",
      items,
    });
  };

  return (
    <div
      className={
        compact
          ? "space-y-2 rounded-lg border border-border bg-card p-2.5 text-xs"
          : "mt-3 space-y-2.5 rounded-xl border border-border bg-card p-3.5 text-xs"
      }
      data-botvis-quick-command-proposal=""
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5 font-semibold text-foreground">
          <TerminalIcon className="size-3.5 shrink-0 text-primary" />
          <span className={compact ? "truncate text-xs" : "truncate text-[13px]"}>
            {t("Suggested Quick Commands", "建议添加快捷命令")}
          </span>
          <Badge variant="secondary" size="sm">
            {selectedIndexes.length}/{entries.length}
          </Badge>
        </div>

        {entries.length > 1 ? (
          <div className="flex items-center gap-1">
            <Button
              type="button"
              size="micro"
              variant="ghost"
              disabled={busy || selectedIndexes.length === entries.length}
              onClick={() =>
                setEntries((prev) => prev.map((entry) => ({ ...entry, selected: true })))
              }
            >
              {t("Select all", "全选")}
            </Button>
            <Button
              type="button"
              size="micro"
              variant="ghost"
              disabled={busy || selectedIndexes.length === 0}
              onClick={() =>
                setEntries((prev) => prev.map((entry) => ({ ...entry, selected: false })))
              }
            >
              {t("Clear", "清空")}
            </Button>
          </div>
        ) : null}
      </div>

      {proposal.reason ? (
        <p className="text-[11.5px] leading-relaxed text-muted-foreground">{proposal.reason}</p>
      ) : null}

      <div className="space-y-1.5">
        {entries.map((entry) => {
          const { rowKey, item, selected: isChecked } = entry;
          const isEditing = editingRowKey === rowKey;
          const highRisk = Boolean(item.confirmBeforeRun) || isClientHighRiskCommand(item.command);
          const effectiveScope: QuickCommandScope = item.scope ?? proposal.scope;
          const effectiveProjectId = item.projectId ?? proposal.projectId ?? "";

          return (
            <div
              key={rowKey}
              className="space-y-2 rounded-lg border border-border/75 bg-background/70 p-2.5"
            >
              <div className="flex items-start gap-2">
                <div className="pt-0.5">
                  <Checkbox
                    checked={isChecked}
                    disabled={busy}
                    aria-label={t(`Select ${item.name}`, `选择 ${item.name}`)}
                    onCheckedChange={(checked) => toggleRow(rowKey, checked === true)}
                  />
                </div>

                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="font-medium text-foreground">{item.name}</span>
                    {item.action === "update" ? (
                      <Badge variant="info" size="sm">
                        {t("Update", "更新")}
                      </Badge>
                    ) : null}
                    <Badge variant="secondary" size="sm">
                      {resolveScopeLabel(item)}
                    </Badge>
                    <Badge variant="outline" size="sm">
                      {t(CATEGORY_LABELS[item.category][0], CATEGORY_LABELS[item.category][1])}
                    </Badge>
                    {item.longRunning ? (
                      <Badge variant="outline" size="sm">
                        {t("Long-running", "常驻")}
                      </Badge>
                    ) : null}
                    {highRisk ? (
                      <Badge variant="warning" size="sm">
                        <AlertTriangleIcon className="size-2.5" />
                        {t("Confirm", "需确认")}
                      </Badge>
                    ) : null}
                  </div>

                  <code className="block truncate rounded bg-muted/60 px-1.5 py-0.5 font-mono text-[11px] text-foreground">
                    {item.command}
                  </code>

                  {item.cwd && item.cwd !== "." ? (
                    <div className="truncate font-mono text-[10.5px] text-muted-foreground">
                      cwd: {item.cwd}
                    </div>
                  ) : null}
                  {item.description ? (
                    <div className="text-[11px] text-muted-foreground">{item.description}</div>
                  ) : null}
                </div>

                <Button
                  type="button"
                  size="icon-xs"
                  variant={isEditing ? "secondary" : "ghost"}
                  disabled={busy}
                  aria-label={
                    isEditing ? t("Close editor", "收起编辑") : t("Edit item", "编辑命令")
                  }
                  onClick={() => setEditingRowKey((prev) => (prev === rowKey ? null : rowKey))}
                >
                  {isEditing ? <XIcon className="size-3" /> : <PencilIcon className="size-3" />}
                </Button>
              </div>

              {isEditing ? (
                <div className="grid gap-2 border-t border-border/60 pt-2 sm:grid-cols-2">
                  <label className="space-y-1">
                    <span className="text-[11px] font-medium text-muted-foreground">
                      {t("Name", "名称")}
                    </span>
                    <Input
                      size="compact"
                      disabled={busy}
                      value={item.name}
                      onChange={(e) => updateItem(rowKey, { name: e.target.value })}
                    />
                  </label>

                  <div className="space-y-1">
                    <span className="text-[11px] font-medium text-muted-foreground">
                      {t("Category", "分类")}
                    </span>
                    <div className="w-full">
                      <Select
                        value={item.category}
                        disabled={busy}
                        onValueChange={(value) => {
                          if (value) {
                            updateItem(rowKey, { category: value as QuickCommandCategory });
                          }
                        }}
                      >
                        <SelectTrigger size="compact">
                          <SelectValue>
                            {t(
                              CATEGORY_LABELS[item.category][0],
                              CATEGORY_LABELS[item.category][1],
                            )}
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

                  <label className="space-y-1 sm:col-span-2">
                    <span className="text-[11px] font-medium text-muted-foreground">
                      {t("Command", "命令")}
                    </span>
                    <Input
                      size="compact"
                      font="mono"
                      disabled={busy}
                      value={item.command}
                      onChange={(e) => updateItem(rowKey, { command: e.target.value })}
                    />
                  </label>

                  <label className="space-y-1">
                    <span className="text-[11px] font-medium text-muted-foreground">
                      {t("Working Directory (cwd)", "工作目录 (cwd)")}
                    </span>
                    <Input
                      size="compact"
                      font="mono"
                      disabled={busy}
                      value={item.cwd ?? ""}
                      placeholder={effectiveScope === "project" ? "." : "/path/to/dir"}
                      onChange={(e) => updateItem(rowKey, { cwd: e.target.value })}
                    />
                  </label>

                  {allowProjectSwitch ? (
                    <div className="space-y-1">
                      <span className="text-[11px] font-medium text-muted-foreground">
                        {t("Scope / Project", "作用域 / 项目")}
                      </span>
                      <BotvisProjectPicker
                        projects={projectList}
                        mode="single"
                        compact
                        suggestionsPlacement="inline"
                        allowClear={false}
                        disabled={busy}
                        extraOptions={[
                          {
                            id: "__bot__",
                            label: t("Bot Global", "Bot 全局"),
                            description: t(
                              "Global script owned by this Bot",
                              "绑定当前 Bot 的全局运维脚本",
                            ),
                          },
                        ]}
                        selectedIds={[
                          effectiveScope === "bot" ? "__bot__" : effectiveProjectId,
                        ].filter(Boolean)}
                        onChange={(nextIds) => {
                          const value = nextIds[0];
                          if (!value) return;
                          if (value === "__bot__") {
                            updateItem(rowKey, {
                              scope: "bot",
                              projectId: null,
                              workspaceRoot: null,
                              botId: item.botId ?? proposal.botId ?? null,
                            });
                            return;
                          }
                          const proj = projectsById.get(value);
                          updateItem(rowKey, {
                            scope: "project",
                            projectId: value,
                            workspaceRoot: proj?.realPath ?? null,
                            botId: null,
                          });
                        }}
                        ariaLabel={t("Scope or project", "作用域或项目")}
                        placeholder={t(
                          "Search project or Bot Global...",
                          "输入关键词选择项目或 Bot 全局...",
                        )}
                      />
                    </div>
                  ) : null}

                  <div className="flex flex-wrap items-center gap-4 pt-1 sm:col-span-2">
                    <label className="inline-flex cursor-pointer items-center gap-2 text-[11px] text-foreground">
                      <Switch
                        size="sm"
                        disabled={busy}
                        checked={Boolean(item.longRunning)}
                        onCheckedChange={(checked) => updateItem(rowKey, { longRunning: checked })}
                      />
                      <span>{t("Long-running", "常驻进程")}</span>
                    </label>
                    <label className="inline-flex cursor-pointer items-center gap-2 text-[11px] text-foreground">
                      <Switch
                        size="sm"
                        disabled={busy}
                        checked={Boolean(item.confirmBeforeRun)}
                        onCheckedChange={(checked) =>
                          updateItem(rowKey, { confirmBeforeRun: checked })
                        }
                      />
                      <span>{t("Confirm before run", "运行前确认")}</span>
                    </label>
                  </div>
                </div>
              ) : null}
            </div>
          );
        })}
      </div>

      <div className="flex flex-wrap items-center gap-2 pt-0.5">
        <Button
          type="button"
          size="xs"
          variant="default"
          disabled={busy || selectedIndexes.length === 0 || anySelectedInvalid}
          onClick={handleConfirm}
        >
          {busy ? t("Saving...", "保存中...") : t("Confirm & Add", "确认并添加")}
        </Button>
        <Button
          type="button"
          size="xs"
          variant="outline"
          disabled={busy}
          onClick={() => void onResolve(proposal, { decision: "dismiss" })}
        >
          {t("Dismiss", "忽略")}
        </Button>
      </div>
    </div>
  );
}

export function QuickCommandProposalCard({
  proposal,
  projects,
  projectsById: passedProjectsById,
  commandsById,
  allowProjectSwitch = false,
  compact = false,
  busy = false,
  onResolve,
  onViewCommand,
  onRunCommand,
}: QuickCommandProposalCardProps) {
  const t = useBotvisText();

  const { projectList, projectsById } = useMemo(() => {
    const map = new Map<string, ProjectInstance>();
    if (passedProjectsById) {
      for (const [id, proj] of passedProjectsById) {
        map.set(id, proj);
      }
    }
    if (projects) {
      for (const proj of projects) {
        map.set(proj.id, proj);
      }
    }
    const list = Array.from(map.values()).sort((a, b) => a.name.localeCompare(b.name));
    return { projectList: list, projectsById: map };
  }, [passedProjectsById, projects]);

  if (proposal.status === "dismissed") {
    return (
      <div className="mt-2.5 inline-flex items-center gap-1.5 rounded-lg border border-border/70 bg-muted/30 px-2.5 py-1.5 text-xs text-muted-foreground">
        <TerminalIcon className="size-3.5 shrink-0" />
        <span>{t("Dismissed quick command suggestion.", "已忽略快捷命令建议。")}</span>
      </div>
    );
  }

  if (proposal.status === "confirmed" || proposal.status === "partially_confirmed") {
    const createdIds = proposal.createdCommandIds ?? [];
    const addedCount = createdIds.length > 0 ? createdIds.length : proposal.items.length;
    return (
      <div
        className={
          compact
            ? "space-y-1.5 rounded-lg border border-border bg-card px-2.5 py-2 text-xs"
            : "mt-3 space-y-2 rounded-lg border border-border bg-card px-3 py-2.5 text-xs"
        }
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-1.5 font-medium text-foreground">
            <CheckCircle2Icon className="size-3.5 shrink-0 text-emerald-600 dark:text-emerald-500" />
            <span>
              {proposal.status === "partially_confirmed"
                ? t(
                    `Added ${addedCount} of ${proposal.items.length} quick commands`,
                    `已确认添加 ${addedCount} / ${proposal.items.length} 条快捷命令`,
                  )
                : t(
                    `Added ${addedCount} quick ${addedCount === 1 ? "command" : "commands"}`,
                    `已添加 ${addedCount} 条快捷命令`,
                  )}
            </span>
          </div>
          {proposal.scope === "bot" ? (
            <Badge variant="secondary" size="sm">
              <GlobeIcon className="size-2.5" />
              {t("Bot Global", "Bot 全局")}
            </Badge>
          ) : null}
        </div>

        {createdIds.length > 0 && (onViewCommand || onRunCommand) ? (
          <div className="flex flex-wrap gap-1.5">
            {createdIds.map((commandId, idx) => {
              const cmd = commandsById?.get(commandId);
              const label = cmd?.name ?? proposal.items[idx]?.name ?? commandId;
              return (
                <div
                  key={commandId}
                  className="inline-flex items-center gap-1 rounded-md border border-border/70 bg-background/80 px-2 py-1"
                >
                  <span className="max-w-44 truncate font-medium text-foreground">{label}</span>
                  {onViewCommand ? (
                    <Button
                      type="button"
                      size="micro"
                      variant="ghost"
                      onClick={() => onViewCommand(commandId)}
                    >
                      {t("View", "查看")}
                    </Button>
                  ) : null}
                  {onRunCommand ? (
                    <Button
                      type="button"
                      size="micro"
                      variant="outline"
                      onClick={() => onRunCommand(commandId)}
                    >
                      <PlayIcon className="size-2.5" />
                      {t("Run", "运行")}
                    </Button>
                  ) : null}
                </div>
              );
            })}
          </div>
        ) : null}
      </div>
    );
  }

  return (
    <PendingProposalBody
      key={proposal.id}
      proposal={proposal}
      projectList={projectList}
      projectsById={projectsById}
      allowProjectSwitch={allowProjectSwitch}
      compact={compact}
      busy={busy}
      onResolve={onResolve}
    />
  );
}
