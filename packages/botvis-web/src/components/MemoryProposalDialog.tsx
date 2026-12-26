import { useMemo, useState } from "react";
import { BrainIcon, CheckIcon, GlobeIcon, XIcon } from "lucide-react";
import type {
  BotMemoryCategory,
  MemoryProposal,
  MemoryProposalTargetScope,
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
import { Textarea } from "~/components/ui/textarea";

import type { ResolveMemoryProposalRequest } from "../api.ts";
import { BOTVIS_V02_LABELS, MEMORY_CATEGORY_LABELS, useBotvisText } from "../i18n.ts";
import {
  buildMemoryProposalDraft,
  buildResolveInputFromDraft,
  canEditProposalScope,
  getEditableProposalScopes,
  isAnomalyMemoryProposal,
  isDraftValidForSave,
  MEMORY_PROPOSAL_CATEGORIES,
  type MemoryProposalDraft,
} from "./MemoryProposalDialog.logic.ts";
import { MemoryRecallField } from "./MemoryRecall.tsx";

const INLINE_ALWAYS_CHAR_LIMIT = 240;

function formatDiagDuration(ms: number, t: (en: string, zh: string) => string): string {
  const sec = Math.max(1, Math.round(ms / 1000));
  if (sec < 60) return t(`${sec}s`, `${sec} 秒`);
  const min = Math.floor(sec / 60);
  const rem = sec % 60;
  if (rem === 0 || min >= 10) return t(`${min}m`, `${min} 分钟`);
  return t(`${min}m ${rem}s`, `${min} 分 ${rem} 秒`);
}

function formatHeavyActivity(activity: string, t: (en: string, zh: string) => string): string {
  switch (activity) {
    case "browser_screenshot":
      return t("Browser screenshot tests", "浏览器截图测试");
    case "full_test_or_check":
      return t("Full test/check suites", "全量测试/检查");
    case "heavy_media_or_publish":
      return t("Media render/publish", "媒体渲染/发布");
    default:
      return activity;
  }
}

export interface MemoryProposalDialogProps {
  readonly open: boolean;
  readonly proposal: MemoryProposal;
  readonly pendingCount?: number | undefined;
  readonly botName?: string | null | undefined;
  readonly projects: ReadonlyArray<ProjectInstance>;
  readonly defaultProjectId?: string | null | undefined;
  readonly submitting?: boolean | undefined;
  readonly error?: string | null | undefined;
  readonly onDismiss: () => void;
  readonly onSave: (input: ResolveMemoryProposalRequest) => void | Promise<void>;
  readonly onReject: () => void | Promise<void>;
}

function getDialogTitle(proposal: MemoryProposal, t: (en: string, zh: string) => string): string {
  if (isAnomalyMemoryProposal(proposal)) {
    return t("Optimize memory to speed up sessions?", "优化这条记忆以减少会话耗时？");
  }
  switch (proposal.action) {
    case "update":
      return t("Update this memory?", "更新这条记忆？");
    case "forget":
      return t("Forget this memory?", "移除这条记忆？");
    case "promote_memory":
      return t("Promote this memory?", "提升这条记忆层级？");
    case "promote_to_skill":
      return t("Save as reusable Skill?", "沉淀为可复用技能？");
    default:
      return t("Save to long-term memory?", "保存为长期记忆？");
  }
}

function getScopeOptionLabel(
  scope: MemoryProposalTargetScope,
  t: (en: string, zh: string) => string,
  botName?: string | null,
): string {
  if (scope === "skill") return t("Skill", "技能");
  if (scope === "bot" && botName) {
    return t(`Bot · ${botName}`, `本 Bot（${botName}）`);
  }
  const pair = BOTVIS_V02_LABELS.memoryScopes[scope];
  return t(pair[0], pair[1]);
}

export function MemoryProposalDialog({
  open,
  proposal,
  pendingCount = 1,
  botName,
  projects,
  defaultProjectId,
  submitting = false,
  error = null,
  onDismiss,
  onSave,
  onReject,
}: MemoryProposalDialogProps) {
  const t = useBotvisText();
  const activeProjects = useMemo(() => projects.filter((p) => p.status === "active"), [projects]);
  const fallbackProjectId =
    proposal.targetProjectId ??
    defaultProjectId ??
    (activeProjects.length === 1 ? activeProjects[0]!.id : null);

  const [draft, setDraft] = useState<MemoryProposalDraft>(() =>
    buildMemoryProposalDraft(proposal, fallbackProjectId),
  );

  const scopeEditable = canEditProposalScope(proposal);
  const editableScopes = useMemo(
    () => getEditableProposalScopes({ proposal, hasProjects: activeProjects.length > 0 }),
    [activeProjects.length, proposal],
  );
  const isForget = proposal.action === "forget";
  const isSkill = proposal.action === "promote_to_skill";
  const isAnomaly = isAnomalyMemoryProposal(proposal);
  const diagnostic = isAnomaly ? proposal.diagnostic : null;
  const isGlobal = draft.targetScope === "global";
  const canSave = !submitting && isDraftValidForSave(proposal, draft, activeProjects);
  const contentLength = draft.content.trim().length;

  const handleScopeChange = (nextScope: MemoryProposalTargetScope) => {
    if (submitting || !scopeEditable) return;
    setDraft((prev) => ({
      ...prev,
      targetScope: nextScope,
      targetProjectId:
        nextScope === "project"
          ? (prev.targetProjectId ?? defaultProjectId ?? activeProjects[0]?.id ?? null)
          : prev.targetProjectId,
    }));
  };

  const handleCategoryChange = (nextCategory: BotMemoryCategory) => {
    if (submitting) return;
    setDraft((prev) => ({ ...prev, category: nextCategory }));
  };

  const handleSave = () => {
    if (!canSave) return;
    const input = buildResolveInputFromDraft(proposal, draft);
    void onSave(input);
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen && !submitting) {
          onDismiss();
        }
      }}
    >
      <DialogPopup className="max-w-lg" data-botvis-memory-proposal-dialog={proposal.id}>
        <DialogHeader>
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex size-6 shrink-0 items-center justify-center rounded-md bg-primary/12 text-primary">
              <BrainIcon className="size-3.5" />
            </span>
            <DialogTitle>{getDialogTitle(proposal, t)}</DialogTitle>
            {pendingCount > 1 ? (
              <Badge variant="secondary" size="sm">
                {t(`1 of ${pendingCount}`, `1 / ${pendingCount}`)}
              </Badge>
            ) : null}
          </div>
          <DialogDescription>
            {proposal.reason?.trim()
              ? proposal.reason.trim()
              : t(
                  "Review or adjust the details below, then choose Save or Don't save.",
                  "确认下方记忆内容（可直接微调），然后点击「保存记忆」或「不保存」。",
                )}
          </DialogDescription>
        </DialogHeader>

        <DialogPanel className="space-y-3.5">
          {diagnostic ? (
            <div className="space-y-2 rounded-lg border border-amber-500/35 bg-amber-500/[0.06] p-3 text-xs">
              <div className="flex flex-wrap items-center gap-1.5">
                <Badge variant="warning" size="sm">
                  {formatDiagDuration(diagnostic.durationMs, t)}
                </Badge>
                <Badge variant="outline" size="sm">
                  {t(
                    `${diagnostic.toolCallCount} tool calls`,
                    `${diagnostic.toolCallCount} 次工具调用`,
                  )}
                </Badge>
                {diagnostic.heavyActivities.map((activity) => (
                  <Badge key={activity} variant="secondary" size="sm">
                    {formatHeavyActivity(activity, t)}
                  </Badge>
                ))}
              </div>
              <div className="space-y-1">
                <div className="flex items-center justify-between gap-2 text-[11px] font-medium text-muted-foreground">
                  <span>{t("Current memory", "当前记忆（原内容）")}</span>
                  <span>
                    {diagnostic.originalRecallMode === "always"
                      ? t("Always loaded", "当前：常驻")
                      : t("On demand", "当前：按需")}
                  </span>
                </div>
                <p className="rounded-md border border-border/70 bg-background/80 px-2.5 py-2 text-xs leading-relaxed text-muted-foreground">
                  {diagnostic.originalContent}
                </p>
              </div>
            </div>
          ) : null}

          {!isSkill ? (
            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-medium text-foreground">
                  {t("Save scope", "保存范围")}
                </span>
                {isGlobal ? (
                  <span className="inline-flex items-center gap-1 text-[11px] text-amber-600 dark:text-amber-400">
                    <GlobeIcon className="size-3" />
                    {t(
                      "Visible across all AI Apps and projects",
                      "全局生效，所有 AI 应用与项目共享",
                    )}
                  </span>
                ) : null}
              </div>

              {scopeEditable && editableScopes.length > 1 ? (
                <div
                  className="flex flex-wrap gap-1.5"
                  role="radiogroup"
                  aria-label={t("Save scope", "保存范围")}
                >
                  {editableScopes.map((scope) => {
                    const selected = draft.targetScope === scope;
                    return (
                      <button
                        key={scope}
                        type="button"
                        role="radio"
                        aria-checked={selected}
                        disabled={submitting}
                        onClick={() => handleScopeChange(scope)}
                        className={`rounded-md border px-2.5 py-1 text-xs font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring/50 disabled:opacity-50 ${
                          selected
                            ? "border-primary/60 bg-primary/10 text-primary"
                            : "border-border/80 bg-background/60 text-muted-foreground hover:border-border hover:text-foreground"
                        }`}
                      >
                        {getScopeOptionLabel(scope, t, botName)}
                      </button>
                    );
                  })}
                </div>
              ) : (
                <div className="flex flex-wrap items-center gap-1.5">
                  <Badge variant={isGlobal ? "warning" : "secondary"} size="sm">
                    {getScopeOptionLabel(draft.targetScope, t, botName)}
                  </Badge>
                  {draft.targetScope === "project" && draft.targetProjectId ? (
                    <span className="text-xs text-muted-foreground">
                      {activeProjects.find((p) => p.id === draft.targetProjectId)?.name ??
                        draft.targetProjectId}
                    </span>
                  ) : null}
                </div>
              )}

              {scopeEditable && draft.targetScope === "project" && activeProjects.length > 0 ? (
                <div className="pt-1">
                  <label className="mb-1 block text-[11px] font-medium text-muted-foreground">
                    {t("Target project", "归属项目")}
                  </label>
                  <select
                    aria-label={t("Target project", "归属项目")}
                    disabled={submitting}
                    value={draft.targetProjectId ?? ""}
                    onChange={(event) =>
                      setDraft((prev) => ({
                        ...prev,
                        targetProjectId: event.target.value || null,
                      }))
                    }
                    className="h-8 w-full rounded-md border border-input bg-background px-2.5 text-xs text-foreground outline-none focus:border-ring focus:ring-1 focus:ring-ring disabled:opacity-50"
                  >
                    {!draft.targetProjectId ? (
                      <option value="">{t("Select a project...", "请选择项目...")}</option>
                    ) : null}
                    {activeProjects.map((project) => (
                      <option key={project.id} value={project.id}>
                        {project.name}
                      </option>
                    ))}
                  </select>
                </div>
              ) : null}
            </div>
          ) : null}

          {!isForget && !isSkill ? (
            <div className="space-y-1.5">
              <span className="text-xs font-medium text-foreground">
                {t("Category", "记忆分类")}
              </span>
              <div
                className="flex flex-wrap gap-1.5"
                role="radiogroup"
                aria-label={t("Category", "记忆分类")}
              >
                {MEMORY_PROPOSAL_CATEGORIES.map((category) => {
                  const selected = draft.category === category;
                  const label = MEMORY_CATEGORY_LABELS[category];
                  return (
                    <button
                      key={category}
                      type="button"
                      role="radio"
                      aria-checked={selected}
                      disabled={submitting}
                      onClick={() => handleCategoryChange(category)}
                      className={`rounded-md border px-2.5 py-1 text-xs font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring/50 disabled:opacity-50 ${
                        selected
                          ? "border-primary/60 bg-primary/10 text-primary"
                          : "border-border/80 bg-background/60 text-muted-foreground hover:border-border hover:text-foreground"
                      }`}
                    >
                      {t(label[0], label[1])}
                    </button>
                  );
                })}
              </div>
            </div>
          ) : null}

          {!isForget && !isSkill && (proposal.action === "update" || isAnomaly) ? (
            <div className="space-y-1.5 rounded-md border border-border/70 bg-muted/25 px-2.5 py-2">
              <MemoryRecallField
                value={draft.recallMode}
                category={draft.category}
                onChange={(recallMode) => setDraft((prev) => ({ ...prev, recallMode }))}
              />
            </div>
          ) : null}

          {isSkill ? (
            <div className="space-y-1">
              <label className="text-xs font-medium text-foreground">
                {t("Skill name", "技能名称")}
              </label>
              <Input
                size="sm"
                disabled={submitting}
                value={draft.skillName}
                onChange={(event) =>
                  setDraft((prev) => ({ ...prev, skillName: event.target.value }))
                }
                placeholder={t("Enter a concise skill name", "输入简短的技能名称")}
              />
            </div>
          ) : !isForget ? (
            <div className="space-y-1">
              <label className="text-xs font-medium text-foreground">
                {t("Summary (optional)", "标题摘要（可选）")}
              </label>
              <Input
                size="sm"
                disabled={submitting}
                value={draft.summary}
                onChange={(event) => setDraft((prev) => ({ ...prev, summary: event.target.value }))}
                placeholder={t(
                  "One-line title shown in the memory index",
                  "一句话摘要，方便后续快速检索",
                )}
              />
            </div>
          ) : null}

          <div className="space-y-1">
            <div className="flex items-center justify-between gap-2">
              <label className="text-xs font-medium text-foreground">
                {isForget
                  ? t("Memory to remove", "将移除的记忆内容")
                  : t("Memory content", "记忆内容")}
              </label>
              {!isForget ? (
                <span className="text-[11px] tabular-nums text-muted-foreground">
                  {t(`${contentLength} chars`, `${contentLength} 字`)}
                  {contentLength > INLINE_ALWAYS_CHAR_LIMIT
                    ? ` · ${t("Loads on demand", "超 240 字将按需召回")}`
                    : ""}
                </span>
              ) : null}
            </div>
            {isForget ? (
              <div className="max-h-40 overflow-auto rounded-md border border-border bg-muted/30 p-2.5 text-xs whitespace-pre-wrap text-foreground">
                {proposal.proposedContent}
              </div>
            ) : (
              <Textarea
                rows={4}
                disabled={submitting}
                value={draft.content}
                onChange={(event) => setDraft((prev) => ({ ...prev, content: event.target.value }))}
                placeholder={t(
                  "Write the rule, preference, or fact to remember...",
                  "输入要保存的规则、偏好或经验...",
                )}
              />
            )}
          </div>

          {error ? (
            <div className="rounded-md border border-destructive/40 bg-destructive/10 px-2.5 py-2 text-xs text-destructive">
              {error}
            </div>
          ) : null}
        </DialogPanel>

        <DialogFooter className="sm:justify-between">
          <Button type="button" variant="ghost" size="sm" disabled={submitting} onClick={onDismiss}>
            {t("Later", "稍后决定")}
          </Button>
          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={submitting}
              data-botvis-memory-reject=""
              onClick={() => void onReject()}
            >
              <XIcon className="size-3.5" />
              {isAnomaly ? t("Keep as is", "保持原样") : t("Don't save", "不保存")}
            </Button>
            <Button
              type="button"
              variant="default"
              size="sm"
              disabled={!canSave}
              data-slot="dialog-action"
              data-botvis-memory-save=""
              onClick={handleSave}
            >
              <CheckIcon className="size-3.5" />
              {submitting
                ? t("Saving...", "保存中...")
                : isForget
                  ? t("Confirm remove", "确认移除")
                  : isAnomaly
                    ? t("Apply optimization", "应用优化")
                    : isGlobal
                      ? t("Save globally", "保存并全局生效")
                      : t("Save memory", "保存记忆")}
            </Button>
          </div>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
