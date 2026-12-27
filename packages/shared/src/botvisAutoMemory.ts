/**
 * Shared platform-agnostic logic for Botvis auto-recorded / auto-updated memories
 * and lightweight one-click undo/restore strips across PC (web/desktop) and Mobile.
 */

export type AutoMemoryScope = "global" | "bot" | "project" | "conversation" | "task";
export type AutoMemoryStatus = "active" | "superseded" | "forgotten";
export type AutoMemoryRecallMode = "auto" | "always" | "on_demand";

export interface AutoMemoryNoticeLike {
  readonly id: string;
  readonly scope: AutoMemoryScope;
  readonly summary?: string | null | undefined;
  readonly content?: string | null | undefined;
  readonly status?: AutoMemoryStatus | undefined;
  readonly recallMode?: AutoMemoryRecallMode | undefined;
  readonly sourceRef?: string | null | undefined;
  readonly createdBy?: string | null | undefined;
  readonly supersedesMemoryId?: string | null | undefined;
  readonly userLocked?: boolean | undefined;
}

export type AutoMemoryNoticeKind = "added" | "updated" | "optimized" | "reverted";

export interface AutoMemoryNoticePresentation {
  readonly id: string;
  readonly kind: AutoMemoryNoticeKind;
  readonly scope: AutoMemoryScope;
  readonly text: string;
  readonly isGlobal: boolean;
  readonly isReverted: boolean;
  readonly hasPreviousVersion: boolean;
  readonly canRevert: boolean;
  readonly canRestore: boolean;
}

/**
 * Resolves the ordered, deduplicated list of auto-recorded/updated memories
 * attached to a single message turn enrichment.
 */
export function resolveMessageAutoMemories<T extends AutoMemoryNoticeLike>(
  memoryIds: ReadonlyArray<string> | undefined,
  allMemories: ReadonlyArray<T> | undefined,
): T[] {
  if (!memoryIds || memoryIds.length === 0 || !allMemories || allMemories.length === 0) {
    return [];
  }
  const byId = new Map<string, T>();
  for (const memory of allMemories) {
    byId.set(memory.id, memory);
  }
  const seen = new Set<string>();
  const resolved: T[] = [];
  for (const id of memoryIds) {
    if (!id || seen.has(id)) continue;
    const matched = byId.get(id);
    if (!matched) continue;
    seen.add(id);
    resolved.push(matched);
  }
  return resolved;
}

/**
 * Classifies an auto-recorded memory entry into a concise presentation model
 * shared by both Web and Mobile message footers.
 */
export function describeAutoMemoryNotice(
  memory: AutoMemoryNoticeLike,
): AutoMemoryNoticePresentation {
  const status = memory.status ?? "active";
  const isReverted = status === "forgotten";
  const hasPreviousVersion = Boolean(memory.supersedesMemoryId);
  const isAnomalyOptimized =
    typeof memory.sourceRef === "string" &&
    (memory.sourceRef.startsWith("anomaly:") || memory.sourceRef.startsWith("proactive:"));
  const kind: AutoMemoryNoticeKind = isReverted
    ? "reverted"
    : isAnomalyOptimized
      ? "optimized"
      : hasPreviousVersion
        ? "updated"
        : "added";
  const text = (memory.summary?.trim() || memory.content?.trim() || memory.id).replace(
    /\s+/gu,
    " ",
  );

  return {
    id: memory.id,
    kind,
    scope: memory.scope,
    text,
    isGlobal: memory.scope === "global",
    isReverted,
    hasPreviousVersion,
    canRevert: status === "active" && !memory.userLocked,
    canRestore: status === "forgotten",
  };
}

export function formatAutoMemoryScopeLabel(scope: AutoMemoryScope, isZh: boolean): string {
  switch (scope) {
    case "global":
      return isZh ? "全局 · 按需" : "Global · On demand";
    case "bot":
      return isZh ? "AI 应用" : "AI App";
    case "project":
      return isZh ? "项目" : "Project";
    case "conversation":
      return isZh ? "对话" : "Chat";
    case "task":
      return isZh ? "任务" : "Task";
  }
}

export function formatAutoMemoryHeadline(kind: AutoMemoryNoticeKind, isZh: boolean): string {
  switch (kind) {
    case "reverted":
      return isZh ? "已撤销自动记忆" : "Auto-memory undone";
    case "optimized":
      return isZh ? "已自动优化记忆" : "Auto-optimized memory";
    case "updated":
      return isZh ? "已自动更新记忆" : "Auto-updated memory";
    case "added":
      return isZh ? "已自动记住" : "Auto-remembered";
  }
}

export function formatAutoMemoryUndoLabel(hasPreviousVersion: boolean, isZh: boolean): string {
  if (hasPreviousVersion) {
    return isZh ? "恢复旧版" : "Restore previous";
  }
  return isZh ? "撤销" : "Undo";
}
