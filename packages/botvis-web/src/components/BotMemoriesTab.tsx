import { useCallback, useMemo, useRef, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import {
  BrainIcon,
  CheckIcon,
  Edit3Icon,
  EyeOffIcon,
  GlobeIcon,
  LockIcon,
  NetworkIcon,
  PlusIcon,
  RotateCcwIcon,
  SparklesIcon,
  Trash2Icon,
  UnlockIcon,
  XIcon,
} from "lucide-react";
import type {
  BotMemoryCategory,
  BotMemoryEntry,
  BotMemoryRecallMode,
  BotMemoryScope,
  BotMemoryStatus,
  MemoryProposal,
  OntologyEntity,
  ProjectInstance,
} from "@botvis/contracts";

import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Switch } from "~/components/ui/switch";
import { Textarea } from "~/components/ui/textarea";

import type { BotRosterItem } from "../api.ts";
import { BotvisProjectIcon } from "./BotvisProjectIdentity.tsx";
import { BotvisProjectPicker } from "./BotvisProjectPicker.tsx";
import {
  MemoryOrganizationFields,
  MemoryTopicLabels,
  useMemoryOrganization,
  useMemoryTopicFilter,
} from "./MemoryTopics.tsx";
import { MemoryCategoryBadge, MemoryRecallBadge, MemoryRecallField } from "./MemoryRecall.tsx";
import {
  bumpBotvisEventVersion,
  useBotvisApi,
  useBotvisRefreshEffect,
} from "../context/BotvisContext.tsx";
import { BOTVIS_V02_LABELS, MEMORY_CATEGORY_LABELS, useBotvisText } from "../i18n.ts";
import { formatShortTimestamp } from "../sorting.ts";

export interface BotMemoriesTabProps {
  readonly botId: string;
  readonly bots?: ReadonlyArray<BotRosterItem> | undefined;
  readonly projects: ReadonlyArray<ProjectInstance>;
}

const SCOPE_OPTIONS: ReadonlyArray<BotMemoryScope> = [
  "global",
  "bot",
  "project",
  "conversation",
  "task",
];

export function BotMemoriesTab({ botId, bots = [], projects }: BotMemoriesTabProps) {
  const api = useBotvisApi();
  const navigate = useNavigate();
  const t = useBotvisText();

  const [memories, setMemories] = useState<BotMemoryEntry[]>([]);
  const topicFilter = useMemoryTopicFilter(memories);
  const newOrganization = useMemoryOrganization();
  const editOrganization = useMemoryOrganization();
  const [proposals, setProposals] = useState<MemoryProposal[]>([]);
  const [entities, setEntities] = useState<OntologyEntity[]>([]);
  const [scopeFilter, setScopeFilter] = useState<BotMemoryScope | "">("");
  const [statusFilter, setStatusFilter] = useState<BotMemoryStatus | "">("active");
  const [loading, setLoading] = useState(true);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [showAdd, setShowAdd] = useState(false);
  const [newScope, setNewScope] = useState<BotMemoryScope>("bot");
  const [newCategory, setNewCategory] = useState<BotMemoryCategory>("fact");
  const [newProjectId, setNewProjectId] = useState("");
  const [newSummary, setNewSummary] = useState("");
  const [newContent, setNewContent] = useState("");
  const [newLocked, setNewLocked] = useState(false);
  const [newRecallMode, setNewRecallMode] = useState<BotMemoryRecallMode>("auto");

  const [editingMemoryId, setEditingMemoryId] = useState<string | null>(null);
  const [editSummary, setEditSummary] = useState("");
  const [editContent, setEditContent] = useState("");
  const [editRecallMode, setEditRecallMode] = useState<BotMemoryRecallMode>("auto");

  const [editingProposalId, setEditingProposalId] = useState<string | null>(null);
  const [proposalDraftContent, setProposalDraftContent] = useState("");
  const [proposalDraftSkillName, setProposalDraftSkillName] = useState("");

  const botsById = useMemo(() => new Map(bots.map((b) => [b.id, b])), [bots]);
  const entitiesById = useMemo(() => new Map(entities.map((e) => [e.id, e])), [entities]);

  const loadVersion = useRef(0);
  const loadMemoriesAndProposals = useCallback(async () => {
    const version = ++loadVersion.current;
    setLoading(true);
    setError(null);
    try {
      const [memList, propList, entityList] = await Promise.all([
        api.listBotMemories(botId, {
          scope: scopeFilter || undefined,
          status: statusFilter || undefined,
          includeGlobal: true,
          sharedProject: true,
        }),
        api.listBotMemoryProposals(botId, "pending"),
        api.listOntologyEntities().catch(() => [] as OntologyEntity[]),
      ]);
      if (version !== loadVersion.current) return;
      setMemories(memList);
      setProposals(propList);
      setEntities(entityList);
    } catch (err) {
      if (version !== loadVersion.current) return;
      setError(err instanceof Error ? err.message : t("Failed to load memories", "加载记忆失败"));
    } finally {
      if (version === loadVersion.current) setLoading(false);
    }
  }, [api, botId, scopeFilter, statusFilter, t]);

  useBotvisRefreshEffect(loadMemoriesAndProposals);

  const handleCreateMemory = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!newContent.trim() || newOrganization.invalid) return;
    setBusyKey("create");
    setError(null);
    try {
      if (newScope === "global") {
        await api.createGlobalMemory({
          category: newCategory,
          recallMode: newRecallMode,
          ...newOrganization.patch,
          summary: newSummary.trim() || undefined,
          content: newContent.trim(),
          userLocked: newLocked,
          sourceBotId: botId,
          createdBy: "user",
        });
      } else {
        await api.createBotMemory(botId, {
          scope: newScope,
          category: newCategory,
          recallMode: newRecallMode,
          ...newOrganization.patch,
          projectId: newScope === "project" ? newProjectId || null : null,
          summary: newSummary.trim() || undefined,
          content: newContent.trim(),
          userLocked: newLocked,
          createdBy: "user",
        });
      }
      setNewSummary("");
      setNewContent("");
      setNewLocked(false);
      setNewRecallMode("auto");
      newOrganization.reset();
      setShowAdd(false);
      bumpBotvisEventVersion();
    } catch (err) {
      setError(err instanceof Error ? err.message : t("Failed to save memory", "保存记忆失败"));
    } finally {
      setBusyKey(null);
    }
  };

  const handleUpdateMemory = async (entry: BotMemoryEntry) => {
    setBusyKey(`edit:${entry.id}`);
    setError(null);
    try {
      const patch = {
        summary: editSummary.trim(),
        content: editContent.trim(),
        recallMode: editRecallMode,
        ...editOrganization.patch,
      };
      if (entry.scope === "global" || entry.botId !== botId) {
        await api.updateMemory(entry.id, patch);
      } else {
        await api.updateBotMemory(botId, entry.id, patch);
      }
      setEditingMemoryId(null);
      bumpBotvisEventVersion();
    } catch (err) {
      setError(err instanceof Error ? err.message : t("Failed to update memory", "更新记忆失败"));
    } finally {
      setBusyKey(null);
    }
  };

  const handleToggleLock = async (entry: BotMemoryEntry) => {
    setBusyKey(`lock:${entry.id}`);
    setError(null);
    try {
      if (entry.scope === "global" || entry.botId !== botId) {
        await api.updateMemory(entry.id, { userLocked: !entry.userLocked });
      } else {
        await api.updateBotMemory(botId, entry.id, { userLocked: !entry.userLocked });
      }
      bumpBotvisEventVersion();
    } catch (err) {
      setError(err instanceof Error ? err.message : t("Failed to toggle lock", "切换锁定失败"));
    } finally {
      setBusyKey(null);
    }
  };

  const handleSetStatus = async (entry: BotMemoryEntry, status: BotMemoryStatus) => {
    setBusyKey(`status:${entry.id}`);
    setError(null);
    try {
      if (entry.scope === "global" || entry.botId !== botId) {
        await api.updateMemory(entry.id, { status });
      } else {
        await api.updateBotMemory(botId, entry.id, { status });
      }
      bumpBotvisEventVersion();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : t("Failed to update memory status", "更新状态失败"),
      );
    } finally {
      setBusyKey(null);
    }
  };

  const handleDeleteMemory = async (entry: BotMemoryEntry) => {
    setBusyKey(`delete:${entry.id}`);
    setError(null);
    try {
      if (entry.scope === "global" || entry.botId !== botId) {
        await api.deleteMemory(entry.id);
      } else {
        await api.deleteBotMemory(botId, entry.id);
      }
      bumpBotvisEventVersion();
    } catch (err) {
      setError(err instanceof Error ? err.message : t("Failed to delete memory", "删除记忆失败"));
    } finally {
      setBusyKey(null);
    }
  };

  const handlePromoteToGlobal = async (entry: BotMemoryEntry) => {
    setBusyKey(`promote:${entry.id}`);
    setError(null);
    setNotice(null);
    try {
      await api.promoteMemory(entry.id, {
        targetScope: "global",
        botId,
        reason: "Promoted to global shared memory from Bot Memories tab",
      });
      setNotice(
        t(
          "Promoted to Global Shared memory. All Bots can now read it.",
          "已提升为全局共享记忆，所有 Bot 均可读取。",
        ),
      );
      bumpBotvisEventVersion();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : t("Failed to promote memory", "提升为全局记忆失败"),
      );
    } finally {
      setBusyKey(null);
    }
  };

  const handleResolveProposal = async (
    proposal: MemoryProposal,
    decision: "accept" | "reject" | "edit",
  ) => {
    setBusyKey(`proposal:${proposal.id}`);
    setError(null);
    try {
      await api.resolveBotMemoryProposal(botId, proposal.id, {
        decision,
        ...(decision === "edit"
          ? {
              editedContent: proposalDraftContent.trim() || proposal.proposedContent,
              editedSkillName: proposalDraftSkillName.trim() || undefined,
            }
          : {}),
      });
      setEditingProposalId(null);
      bumpBotvisEventVersion();
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : t("Failed to resolve memory proposal", "处理记忆提案失败"),
      );
    } finally {
      setBusyKey(null);
    }
  };

  const scopeLabel = (scope: BotMemoryScope) => {
    const pair = BOTVIS_V02_LABELS.memoryScopes[scope];
    return pair ? t(pair[0], pair[1]) : scope;
  };

  const proposalActionLabel = (action: MemoryProposal["action"]) => {
    const pair = BOTVIS_V02_LABELS.proposalActions[action];
    return pair ? t(pair[0], pair[1]) : action;
  };

  return (
    <div className="space-y-4 p-4 text-xs">
      {error ? (
        <div className="rounded-lg border border-destructive/30 bg-destructive/8 px-3 py-2 text-destructive-foreground">
          {error}
        </div>
      ) : null}

      {notice ? (
        <div className="flex items-center justify-between gap-2 rounded-lg border border-emerald-500/30 bg-emerald-500/8 px-3 py-2 text-foreground">
          <span>{notice}</span>
          <Button size="icon-xs" variant="ghost" onClick={() => setNotice(null)}>
            <XIcon className="size-3" />
          </Button>
        </div>
      ) : null}

      {/* Pending Proposals Banner */}
      {proposals.length > 0 ? (
        <div className="space-y-2.5 rounded-xl border border-warning/40 bg-warning/8 p-3.5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 font-semibold text-foreground">
              <SparklesIcon className="size-3.5 text-warning-foreground" />
              <span>
                {t(
                  `Pending Memory Proposals (${proposals.length})`,
                  `待确认记忆提案（${proposals.length}）`,
                )}
              </span>
            </div>
          </div>

          <div className="space-y-2">
            {proposals.map((proposal) => {
              const isEditing = editingProposalId === proposal.id;
              const busy = busyKey === `proposal:${proposal.id}`;
              return (
                <div
                  key={proposal.id}
                  className="space-y-2 rounded-lg border border-border bg-card p-3"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Badge size="sm" variant="warning">
                        {proposalActionLabel(proposal.action)}
                      </Badge>
                      <Badge
                        size="sm"
                        variant={proposal.targetScope === "global" ? "success" : "outline"}
                      >
                        {proposal.targetScope === "global"
                          ? t("Global Shared · All Bots", "全局共享 · 全部 Bot 可见")
                          : proposal.targetScope}
                      </Badge>
                      {proposal.proposedSkillName ? (
                        <Badge size="sm" variant="info">
                          {proposal.proposedSkillName}
                        </Badge>
                      ) : null}
                    </div>
                    <span className="text-[11px] text-muted-foreground">
                      {formatShortTimestamp(proposal.createdAt)}
                    </span>
                  </div>

                  <p className="text-muted-foreground">{proposal.reason}</p>

                  {isEditing ? (
                    <div className="space-y-2">
                      {proposal.action === "promote_to_skill" ? (
                        <Input
                          size="sm"
                          value={proposalDraftSkillName}
                          onChange={(e) => setProposalDraftSkillName(e.target.value)}
                          placeholder={t("Skill name", "Skill 名称")}
                        />
                      ) : null}
                      <Textarea
                        rows={3}
                        value={proposalDraftContent}
                        onChange={(e) => setProposalDraftContent(e.target.value)}
                      />
                      <div className="flex items-center gap-1.5">
                        <Button
                          size="xs"
                          disabled={busy}
                          onClick={() => void handleResolveProposal(proposal, "edit")}
                        >
                          <CheckIcon className="size-3" />
                          {t("Save & Apply", "保存并应用")}
                        </Button>
                        <Button
                          size="xs"
                          variant="ghost"
                          onClick={() => setEditingProposalId(null)}
                        >
                          {t("Cancel", "取消")}
                        </Button>
                      </div>
                    </div>
                  ) : (
                    <>
                      <div className="rounded-md border border-border bg-background p-2 whitespace-pre-wrap text-foreground">
                        {proposal.proposedContent}
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <Button
                          size="xs"
                          disabled={busy}
                          onClick={() => void handleResolveProposal(proposal, "accept")}
                        >
                          <CheckIcon className="size-3" />
                          {t("Accept", "确认应用")}
                        </Button>
                        <Button
                          size="xs"
                          variant="outline"
                          disabled={busy}
                          onClick={() => {
                            setEditingProposalId(proposal.id);
                            setProposalDraftContent(proposal.proposedContent);
                            setProposalDraftSkillName(proposal.proposedSkillName ?? "");
                          }}
                        >
                          <Edit3Icon className="size-3" />
                          {t("Edit", "编辑后应用")}
                        </Button>
                        <Button
                          size="xs"
                          variant="destructive-outline"
                          disabled={busy}
                          onClick={() => void handleResolveProposal(proposal, "reject")}
                        >
                          <XIcon className="size-3" />
                          {t("Reject", "拒绝")}
                        </Button>
                      </div>
                    </>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      ) : null}

      {/* Filter Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <Button
            size="xs"
            variant={scopeFilter === "" ? "secondary" : "ghost"}
            onClick={() => setScopeFilter("")}
          >
            {t("All Scopes", "全部层级")}
          </Button>
          {SCOPE_OPTIONS.map((scope) => (
            <Button
              key={scope}
              size="xs"
              variant={scopeFilter === scope ? "secondary" : "ghost"}
              onClick={() => setScopeFilter(scope)}
            >
              {scopeLabel(scope)}
            </Button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {topicFilter.filter}
          <select
            aria-label={t("Filter memory status", "按状态筛选记忆")}
            className="h-7 rounded-md border border-input bg-background px-2 text-xs text-foreground"
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value as BotMemoryStatus | "")}
          >
            <option value="active">{t("Active", "生效中")}</option>
            <option value="forgotten">{t("Forgotten", "已遗忘")}</option>
            <option value="superseded">{t("Superseded", "已替代")}</option>
            <option value="">{t("All statuses", "全部状态")}</option>
          </select>

          <Button
            size="xs"
            variant="ghost"
            onClick={() => {
              void navigate({ to: "/$", params: { _splat: "ontology" } });
            }}
          >
            <NetworkIcon className="size-3.5" />
            {t("Open Ontology Graph", "打开知识本体图谱")}
          </Button>

          <Button size="xs" variant="outline" onClick={() => setShowAdd((prev) => !prev)}>
            <PlusIcon className="size-3.5" />
            {t("Add Memory", "添加记忆")}
          </Button>
        </div>
      </div>

      {/* Add Memory Form */}
      {showAdd ? (
        <form
          onSubmit={(e) => void handleCreateMemory(e)}
          className="grid gap-3 rounded-xl border border-border bg-background p-3.5 sm:grid-cols-3"
        >
          <label className="space-y-1">
            <span className="font-medium text-foreground">{t("Scope", "记忆层级")}</span>
            <select
              className="h-8 w-full rounded-md border border-input bg-card px-2 text-xs text-foreground"
              value={newScope}
              onChange={(e) => setNewScope(e.target.value as BotMemoryScope)}
            >
              {SCOPE_OPTIONS.map((scope) => (
                <option key={scope} value={scope}>
                  {scopeLabel(scope)} ({scope})
                </option>
              ))}
            </select>
          </label>

          <label className="space-y-1">
            <span className="font-medium text-foreground">{t("Category", "分类")}</span>
            <select
              className="h-8 w-full rounded-md border border-input bg-card px-2 text-xs text-foreground"
              value={newCategory}
              onChange={(e) => setNewCategory(e.target.value as BotMemoryCategory)}
            >
              {Object.entries(MEMORY_CATEGORY_LABELS).map(([cat, label]) => (
                <option key={cat} value={cat}>
                  {t(...label)}
                </option>
              ))}
            </select>
          </label>

          {newScope === "project" ? (
            <div className="space-y-1">
              <span className="font-medium text-foreground">{t("Project", "所属项目")}</span>
              <BotvisProjectPicker
                projects={projects}
                mode="single"
                compact
                suggestionsPlacement="inline"
                selectedIds={newProjectId ? [newProjectId] : []}
                onChange={(ids) => setNewProjectId(ids[0] ?? "")}
                ariaLabel={t("Project", "所属项目")}
                placeholder={t("Type project keyword...", "输入关键词选择项目...")}
              />
            </div>
          ) : (
            <label className="space-y-1">
              <span className="font-medium text-foreground">
                {t("Summary (optional)", "摘要（可选）")}
              </span>
              <Input
                size="sm"
                value={newSummary}
                onChange={(e) => setNewSummary(e.target.value)}
                placeholder={t("Short headline", "简短标题")}
              />
            </label>
          )}

          <label className="space-y-1 sm:col-span-3">
            <span className="font-medium text-foreground">{t("Memory Content", "记忆内容")}</span>
            <Textarea
              rows={2}
              required
              value={newContent}
              onChange={(e) => setNewContent(e.target.value)}
              placeholder={t(
                "Declarative fact, preference, constraint, or project detail (never paste plaintext secrets).",
                "声明式事实、偏好、约束或项目特例（请勿写入明文密钥）。",
              )}
            />
          </label>

          <div className="space-y-3 sm:col-span-3">
            <MemoryOrganizationFields draft={newOrganization} entities={entities} />
            <MemoryRecallField
              value={newRecallMode}
              onChange={setNewRecallMode}
              category={newCategory}
              userLocked={newLocked}
            />
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 sm:col-span-3">
            <div className="flex items-center gap-2">
              <Switch size="sm" checked={newLocked} onCheckedChange={setNewLocked} />
              <span className="text-muted-foreground">
                {t(
                  "Lock entry (Bot cannot auto-overwrite or forget)",
                  "锁定记忆（Bot 不可自动覆盖或遗忘）",
                )}
              </span>
            </div>
            <div className="flex items-center gap-1.5">
              <Button type="button" size="xs" variant="ghost" onClick={() => setShowAdd(false)}>
                {t("Cancel", "取消")}
              </Button>
              <Button
                type="submit"
                size="xs"
                disabled={busyKey === "create" || newOrganization.invalid}
              >
                {busyKey === "create" ? t("Saving...", "保存中...") : t("Save Memory", "保存记忆")}
              </Button>
            </div>
          </div>
        </form>
      ) : null}

      {/* Memory Entries List */}
      {loading && memories.length === 0 ? (
        <div className="py-10 text-center text-muted-foreground">
          {t("Loading memories...", "正在加载记忆...")}
        </div>
      ) : topicFilter.memories.length === 0 ? (
        <div className="flex flex-col items-center gap-2 rounded-xl border border-border bg-background py-10 text-center text-muted-foreground">
          <BrainIcon className="size-5" />
          <p>{t("No memories recorded for this filter yet.", "当前筛选条件下还没有记忆条目。")}</p>
        </div>
      ) : (
        <div className="space-y-2">
          {topicFilter.memories.map((entry) => {
            const isEditing = editingMemoryId === entry.id;
            const linkedProject = entry.projectId
              ? projects.find((p) => p.id === entry.projectId)
              : undefined;
            const projectName = entry.projectId ? (linkedProject?.name ?? entry.projectId) : null;
            const authorBotId = entry.sourceBotId ?? entry.botId;
            const authorBotName = authorBotId
              ? (botsById.get(authorBotId)?.name ?? authorBotId)
              : null;
            const linkedEntityIds = entry.linkedEntityIds ?? [];
            const sharingBadgeText =
              entry.scope === "global"
                ? t("Global Shared · All Bots", "全局共享 · 全部 Bot 可见")
                : entry.scope === "project"
                  ? t("Project Shared · Cross-Bot", "项目共享 · 跨 Bot")
                  : scopeLabel(entry.scope);
            return (
              <div
                key={entry.id}
                className="space-y-2 rounded-lg border border-border bg-background p-3"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Badge
                      size="sm"
                      variant={
                        entry.scope === "global"
                          ? "success"
                          : entry.scope === "project"
                            ? "info"
                            : "secondary"
                      }
                    >
                      {sharingBadgeText}
                    </Badge>
                    <MemoryCategoryBadge category={entry.category} />
                    <MemoryRecallBadge entry={entry} />
                    {projectName ? (
                      <Badge size="sm" variant="outline" className="gap-1">
                        {linkedProject ? (
                          <BotvisProjectIcon project={linkedProject} className="size-3 shrink-0" />
                        ) : null}
                        {projectName}
                      </Badge>
                    ) : null}
                    {authorBotName && (entry.scope === "global" || entry.scope === "project") ? (
                      <Badge size="sm" variant="outline">
                        {t(`Author: ${authorBotName}`, `来源 Bot: ${authorBotName}`)}
                      </Badge>
                    ) : null}
                    {entry.userLocked ? (
                      <Badge size="sm" variant="warning">
                        <LockIcon className="size-3" />
                        {t("Locked", "已锁定")}
                      </Badge>
                    ) : null}
                    {entry.status && entry.status !== "active" ? (
                      <Badge size="sm" variant="outline">
                        {entry.status}
                      </Badge>
                    ) : null}
                    {entry.createdBy === "bot_auto" ? (
                      <Badge size="sm" variant="outline">
                        {t("Auto-recorded", "自动记录")}
                      </Badge>
                    ) : null}
                  </div>
                  <span className="text-[11px] text-muted-foreground">
                    {formatShortTimestamp(entry.updatedAt)}
                  </span>
                </div>

                {isEditing ? (
                  <div className="space-y-2">
                    <Input
                      size="sm"
                      value={editSummary}
                      onChange={(e) => setEditSummary(e.target.value)}
                      placeholder={t("Summary", "摘要")}
                    />
                    <Textarea
                      rows={2}
                      value={editContent}
                      onChange={(e) => setEditContent(e.target.value)}
                    />
                    <MemoryOrganizationFields
                      draft={editOrganization}
                      entry={entry}
                      entities={entities}
                    />
                    <MemoryRecallField
                      value={editRecallMode}
                      onChange={setEditRecallMode}
                      category={entry.category}
                      userLocked={entry.userLocked}
                    />
                    <div className="flex items-center gap-1.5">
                      <Button
                        size="xs"
                        disabled={busyKey !== null || editOrganization.invalid}
                        onClick={() => void handleUpdateMemory(entry)}
                      >
                        {t("Save", "保存")}
                      </Button>
                      <Button size="xs" variant="ghost" onClick={() => setEditingMemoryId(null)}>
                        {t("Cancel", "取消")}
                      </Button>
                    </div>
                  </div>
                ) : (
                  <>
                    {entry.summary ? (
                      <div className="font-medium text-foreground">{entry.summary}</div>
                    ) : null}
                    <p className="whitespace-pre-wrap text-foreground">
                      {entry.content ?? entry.contentRef}
                    </p>
                    <MemoryTopicLabels entry={entry} />
                    {linkedEntityIds.length > 0 ? (
                      <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                        {linkedEntityIds.map((eid) => {
                          const ent = entitiesById.get(eid);
                          return (
                            <button
                              key={eid}
                              type="button"
                              onClick={() => {
                                void navigate({ to: "/$", params: { _splat: "ontology" } });
                              }}
                              className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-border bg-card px-1.5 py-0.5 text-[11px] text-muted-foreground transition-colors hover:text-foreground"
                            >
                              <NetworkIcon className="size-2.5" />
                              <span>{ent?.name ?? eid}</span>
                            </button>
                          );
                        })}
                      </div>
                    ) : null}
                    <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                      <span className="font-mono text-[11px] text-muted-foreground">
                        {entry.sourceRef}
                      </span>
                      <div className="flex flex-wrap items-center gap-1">
                        {entry.scope !== "global" && entry.status !== "forgotten" ? (
                          <Button
                            size="xs"
                            variant="outline"
                            disabled={busyKey !== null}
                            onClick={() => void handlePromoteToGlobal(entry)}
                          >
                            <GlobeIcon className="size-3" />
                            {t("Promote to Global", "提升为全局")}
                          </Button>
                        ) : null}
                        <Button
                          size="xs"
                          variant="ghost"
                          disabled={busyKey !== null}
                          onClick={() => {
                            editOrganization.reset();
                            setEditingMemoryId(entry.id);
                            setEditSummary(entry.summary ?? "");
                            setEditContent(entry.content ?? entry.contentRef);
                            setEditRecallMode(entry.recallMode ?? "auto");
                          }}
                        >
                          <Edit3Icon className="size-3" />
                          {t("Edit", "编辑")}
                        </Button>
                        <Button
                          size="xs"
                          variant="ghost"
                          disabled={busyKey !== null}
                          onClick={() => void handleToggleLock(entry)}
                        >
                          {entry.userLocked ? (
                            <UnlockIcon className="size-3" />
                          ) : (
                            <LockIcon className="size-3" />
                          )}
                          {entry.userLocked ? t("Unlock", "解锁") : t("Lock", "锁定")}
                        </Button>
                        {entry.status === "forgotten" ? (
                          <Button
                            size="xs"
                            variant="ghost"
                            disabled={busyKey !== null}
                            onClick={() => void handleSetStatus(entry, "active")}
                          >
                            <RotateCcwIcon className="size-3" />
                            {t("Restore", "恢复")}
                          </Button>
                        ) : (
                          <Button
                            size="xs"
                            variant="ghost"
                            disabled={busyKey !== null || entry.userLocked}
                            onClick={() => void handleSetStatus(entry, "forgotten")}
                          >
                            <EyeOffIcon className="size-3" />
                            {t("Forget", "遗忘")}
                          </Button>
                        )}
                        <Button
                          size="xs"
                          variant="ghost-destructive"
                          disabled={busyKey !== null}
                          onClick={() => void handleDeleteMemory(entry)}
                        >
                          <Trash2Icon className="size-3" />
                          {t("Delete", "删除")}
                        </Button>
                      </div>
                    </div>
                  </>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
