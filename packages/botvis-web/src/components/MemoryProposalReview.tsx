import { useState } from "react";
import { CheckIcon, Edit3Icon, SparklesIcon, XIcon } from "lucide-react";
import type { Conversation, MemoryProposal, ProjectInstance } from "@botvis/contracts";

import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Textarea } from "~/components/ui/textarea";

import type { BotRosterItem } from "../api.ts";
import { bumpBotvisEventVersion, useBotvisApi } from "../context/BotvisContext.tsx";
import { BOTVIS_V02_LABELS, useBotvisText } from "../i18n.ts";
import { formatShortTimestamp } from "../sorting.ts";
import { MemoryCategoryBadge } from "./MemoryRecall.tsx";

interface ReviewProps {
  readonly proposals: readonly MemoryProposal[];
  readonly botId?: string;
  readonly bots: readonly BotRosterItem[];
  readonly projects: readonly ProjectInstance[];
  readonly conversations?: readonly Conversation[];
}

export function isHistoryMemoryProposal(proposal: MemoryProposal) {
  return proposal.id.startsWith("history_v1_proposal_");
}

const PAGE_SIZE = 4;

export function MemoryProposalReview({ proposals, ...context }: ReviewProps) {
  const t = useBotvisText();
  const [page, setPage] = useState(0);
  if (proposals.length === 0) return null;
  const pages = Math.ceil(proposals.length / PAGE_SIZE);
  const current = Math.min(page, pages - 1);
  return (
    <section className="space-y-2.5 rounded-xl border border-warning/40 bg-warning/8 p-3.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 font-semibold text-foreground">
          <SparklesIcon className="size-3.5 text-warning-foreground" />
          {t(
            `Pending Memory Proposals (${proposals.length})`,
            `待确认记忆提案（${proposals.length}）`,
          )}
        </div>
        {pages > 1 && (
          <div className="flex items-center gap-2 tabular-nums">
            <Button
              size="xs"
              variant="ghost"
              disabled={current === 0}
              onClick={() => setPage(current - 1)}
            >
              {t("Previous", "上一页")}
            </Button>
            {current + 1} / {pages}
            <Button
              size="xs"
              variant="ghost"
              disabled={current === pages - 1}
              onClick={() => setPage(current + 1)}
            >
              {t("Next", "下一页")}
            </Button>
          </div>
        )}
      </div>
      <div className={context.botId ? "space-y-2" : "grid gap-2 md:grid-cols-2"}>
        {proposals.slice(current * PAGE_SIZE, (current + 1) * PAGE_SIZE).map((proposal) => (
          <ProposalCard key={proposal.id} proposal={proposal} {...context} />
        ))}
      </div>
    </section>
  );
}

function ProposalCard({
  proposal,
  botId,
  bots,
  projects,
  conversations,
}: Omit<ReviewProps, "proposals"> & { readonly proposal: MemoryProposal }) {
  const api = useBotvisApi();
  const t = useBotvisText();
  const [draft, setDraft] = useState<{
    content: string;
    summary: string;
    skillName: string;
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const isGlobal = proposal.targetScope === "global";
  const isHistory = isHistoryMemoryProposal(proposal);
  const action = BOTVIS_V02_LABELS.proposalActions[proposal.action];
  const scope =
    proposal.targetScope === "skill"
      ? (["Skill", "Skill"] as const)
      : BOTVIS_V02_LABELS.memoryScopes[proposal.targetScope];
  const project =
    proposal.targetScope === "project"
      ? projects.find((p) => p.id === proposal.targetProjectId)?.name
      : null;
  const bot = proposal.botId === "global" ? null : bots.find((b) => b.id === proposal.botId)?.name;
  const source =
    proposal.sourceRef?.startsWith("conversation:") ||
    (proposal.sourceRef?.startsWith("turn:") && proposal.botId !== "global")
      ? t("Bot conversation", "Bot 对话")
      : proposal.sourceRef?.startsWith("turn:")
        ? t("Project chat", "项目对话")
        : null;
  const conversationId =
    proposal.conversationId ??
    (proposal.sourceRef?.startsWith("conversation:") ? proposal.sourceRef.split(":")[1] : null);
  const conversation = conversationId
    ? conversations?.find((c) => c.id === conversationId)?.title
    : null;
  const reason =
    isHistory && proposal.reason === "Historical user request. Review before saving."
      ? t("User request", "用户请求")
      : isHistory && proposal.reason === "Historical assistant conclusion. Review before saving."
        ? t("Assistant conclusion", "助手结论")
        : proposal.reason;

  const resolve = async (decision: "accept" | "reject" | "edit") => {
    setBusy(true);
    setError(null);
    try {
      const input = {
        decision,
        ...(decision === "edit" && draft
          ? {
              editedContent: draft.content.trim(),
              ...(draft.summary.trim() !== (proposal.proposedSummary ?? "") && draft.summary.trim()
                ? { editedSummary: draft.summary.trim() }
                : {}),
              ...(draft.skillName.trim() ? { editedSkillName: draft.skillName.trim() } : {}),
            }
          : {}),
      };
      if (botId) await api.resolveBotMemoryProposal(botId, proposal.id, input);
      else await api.resolveGlobalMemoryProposal(proposal.id, input);
      bumpBotvisEventVersion();
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : t("Failed to resolve memory proposal", "处理记忆提案失败"),
      );
      setBusy(false);
    }
  };

  return (
    <article className="min-w-0 space-y-2 rounded-lg border border-border bg-card p-3 wrap-anywhere">
      <div className="flex flex-wrap items-center gap-1.5">
        {isHistory && (
          <Badge size="sm" variant="info">
            {t("From history", "历史整理")}
          </Badge>
        )}
        <Badge size="sm" variant="warning">
          {t(action[0], action[1])}
        </Badge>
        <Badge size="sm" variant={isGlobal ? "success" : "outline"}>
          {isGlobal
            ? t("Global Shared · All Bots", "全局共享 · 全部 Bot 可见")
            : t(scope[0], scope[1])}
        </Badge>
        {project && <span className="font-medium">{project}</span>}
        <MemoryCategoryBadge category={proposal.category} />
        {proposal.proposedSkillName && (
          <Badge size="sm" variant="info">
            {proposal.proposedSkillName}
          </Badge>
        )}
      </div>
      <p className="text-[11px] text-muted-foreground">
        {[
          source,
          bot,
          conversation,
          reason,
          t("Proposed ", "提议于 ") + formatShortTimestamp(proposal.createdAt),
        ]
          .filter(Boolean)
          .join(" · ")}
      </p>
      {draft ? (
        <>
          {proposal.action === "promote_to_skill" ? (
            <Input
              size="sm"
              aria-label={t("Skill name", "Skill 名称")}
              placeholder={t("Skill name", "Skill 名称")}
              value={draft.skillName}
              onChange={(e) => setDraft({ ...draft, skillName: e.target.value })}
            />
          ) : (
            <Input
              size="sm"
              aria-label={t("Summary", "摘要")}
              placeholder={t("Summary (optional)", "摘要（可选）")}
              value={draft.summary}
              onChange={(e) => setDraft({ ...draft, summary: e.target.value })}
            />
          )}
          <Textarea
            aria-label={t("Proposed content", "提案内容")}
            rows={3}
            value={draft.content}
            onChange={(e) => setDraft({ ...draft, content: e.target.value })}
          />
          <div className="flex flex-wrap items-center gap-1.5">
            <Button
              size="xs"
              disabled={busy || !draft.content.trim()}
              onClick={() => void resolve("edit")}
            >
              <CheckIcon className="size-3" />
              {isGlobal
                ? t("Save & Apply Globally", "保存并全局生效")
                : t("Save & Apply", "保存并应用")}
            </Button>
            <Button size="xs" variant="ghost" disabled={busy} onClick={() => setDraft(null)}>
              {t("Cancel", "取消")}
            </Button>
          </div>
        </>
      ) : (
        <>
          <div className="max-h-40 overflow-auto rounded-md border border-border bg-background p-2 whitespace-pre-wrap text-foreground">
            {proposal.proposedContent}
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <Button size="xs" disabled={busy} onClick={() => void resolve("accept")}>
              <CheckIcon className="size-3" />
              {isGlobal ? t("Accept Globally", "确认并全局生效") : t("Accept", "确认应用")}
            </Button>
            <Button
              size="xs"
              variant="outline"
              disabled={busy}
              onClick={() =>
                setDraft({
                  content: proposal.proposedContent,
                  summary: proposal.proposedSummary ?? "",
                  skillName: proposal.proposedSkillName ?? "",
                })
              }
            >
              <Edit3Icon className="size-3" />
              {t("Edit", "编辑后应用")}
            </Button>
            <Button
              size="xs"
              variant="destructive-outline"
              disabled={busy}
              onClick={() => void resolve("reject")}
            >
              <XIcon className="size-3" />
              {t("Reject", "拒绝")}
            </Button>
          </div>
        </>
      )}
      {error && (
        <p role="alert" className="text-destructive-foreground">
          {error}
        </p>
      )}
    </article>
  );
}
