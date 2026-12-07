import type { ConversationMessage } from "@botvis/contracts";
import type { ThreadStructureTurnItem } from "@t3tools/client-runtime/state/models";
import type { OrchestrationV2TurnItem } from "@t3tools/contracts";
import { classifyToolActivity, collectToolFilePaths } from "../../../shared/src/toolActivity.ts";

import { extractBotChatProcess } from "./BotChatProcessPanel.logic.ts";

export interface AggregatedFileChange {
  readonly path: string;
  readonly additions: number;
  readonly deletions: number;
  readonly diff: string | null;
  readonly messageId: string;
  readonly changeCount: number;
}

export interface AggregatedConversationFileChanges {
  readonly files: ReadonlyArray<AggregatedFileChange>;
  readonly totalAdditions: number;
  readonly totalDeletions: number;
}

export interface AggregateThreadChangedFilesInput {
  readonly turnItems?: ReadonlyArray<ThreadStructureTurnItem | OrchestrationV2TurnItem> | undefined;
  readonly legacyMessages?: ReadonlyArray<Pick<ConversationMessage, "id" | "metadata">> | undefined;
  readonly runAssistantMessageIds?: ReadonlyMap<string, string> | undefined;
}

function stripDiffSuffixFromFileTitle(title: string): string {
  return title.replace(/\s*\((?:\+\d+)?\s*(?:-\d+)?\)\s*$/, "").trim();
}

function recordFileChange(
  byPath: Map<string, AggregatedFileChange>,
  totals: { additions: number; deletions: number },
  entry: {
    readonly path: string;
    readonly additions: number;
    readonly deletions: number;
    readonly diff: string | null;
    readonly messageId: string;
  },
): void {
  const path = entry.path.trim();
  if (!path) return;
  totals.additions += entry.additions;
  totals.deletions += entry.deletions;
  const existing = byPath.get(path);
  if (existing) {
    byPath.set(path, {
      path,
      additions: existing.additions + entry.additions,
      deletions: existing.deletions + entry.deletions,
      diff: entry.diff?.trim() ? entry.diff : existing.diff,
      messageId: entry.messageId,
      changeCount: existing.changeCount + 1,
    });
    return;
  }
  byPath.set(path, {
    path,
    additions: entry.additions,
    deletions: entry.deletions,
    diff: entry.diff?.trim() ? entry.diff : null,
    messageId: entry.messageId,
    changeCount: 1,
  });
}

export function aggregateConversationFileChanges(
  timeline: ReadonlyArray<Pick<ConversationMessage, "id" | "metadata">>,
): AggregatedConversationFileChanges {
  const byPath = new Map<string, AggregatedFileChange>();
  const totals = { additions: 0, deletions: 0 };

  for (const entry of timeline) {
    const process = extractBotChatProcess(entry.metadata);
    if (!process) continue;
    for (const step of process.steps) {
      if (step.type !== "file_change") continue;
      const path = stripDiffSuffixFromFileTitle(step.title) || step.title.trim();
      if (!path) continue;
      recordFileChange(byPath, totals, {
        path,
        additions: step.additions ?? 0,
        deletions: step.deletions ?? 0,
        diff: step.detail?.trim() ? step.detail : null,
        messageId: entry.id,
      });
    }
  }

  return {
    files: [...byPath.values()],
    totalAdditions: totals.additions,
    totalDeletions: totals.deletions,
  };
}

function buildFallbackReplaceDiff(oldStr?: string, newStr?: string): string | null {
  if (typeof oldStr !== "string" && typeof newStr !== "string") return null;
  const removed = (oldStr ?? "")
    .split(/\r?\n/)
    .filter((line, index, arr) => !(arr.length === 1 && line === ""))
    .map((line) => `- ${line}`);
  const added = (newStr ?? "")
    .split(/\r?\n/)
    .filter((line, index, arr) => !(arr.length === 1 && line === ""))
    .map((line) => `+ ${line}`);
  const lines = [...removed, ...added];
  return lines.length > 0 ? lines.join("\n") : null;
}

const FILE_EDIT_TOOL_NAMES = new Set([
  "write",
  "writefile",
  "edit",
  "editfile",
  "multiedit",
  "createfile",
  "deletefile",
  "applypatch",
  "patch",
  "strreplace",
  "strreplaceeditor",
  "replacefilecontent",
  "multireplacefilecontent",
  "notebookedit",
]);

function isDynamicToolFileChange(
  toolName: string | null,
  title: string | null,
  input: unknown,
): boolean {
  const inputRecord =
    input !== null && typeof input === "object" && !Array.isArray(input)
      ? (input as Record<string, unknown>)
      : undefined;
  const activity = classifyToolActivity({
    itemType: "dynamic_tool_call",
    ...(title ? { title } : {}),
    data: {
      ...(toolName ? { toolName } : {}),
      ...(inputRecord ? inputRecord : {}),
    },
  });
  if (activity === "file_change") return true;
  const normalizedName = (toolName ?? title ?? "")
    .trim()
    .replace(/[_\s-]+/gu, "")
    .toLowerCase();
  return FILE_EDIT_TOOL_NAMES.has(normalizedName);
}

export function aggregateThreadChangedFiles(
  input: AggregateThreadChangedFilesInput,
): AggregatedConversationFileChanges {
  const byPath = new Map<string, AggregatedFileChange>();
  const totals = { additions: 0, deletions: 0 };

  if (input.legacyMessages && input.legacyMessages.length > 0) {
    const legacy = aggregateConversationFileChanges(input.legacyMessages);
    totals.additions += legacy.totalAdditions;
    totals.deletions += legacy.totalDeletions;
    for (const file of legacy.files) {
      byPath.set(file.path, file);
    }
  }

  const turnItems = input.turnItems ?? [];
  const runToMessageId = new Map<string, string>(input.runAssistantMessageIds ?? []);
  for (const item of turnItems) {
    if (item.type === "assistant_message" && item.runId) {
      runToMessageId.set(item.runId, item.messageId);
    }
  }

  for (const item of turnItems) {
    const targetMessageId = (item.runId ? runToMessageId.get(item.runId) : undefined) ?? item.id;

    if (item.type === "file_change") {
      const additions = item.additions ?? 0;
      const deletions = item.deletions ?? 0;
      const diff = item.diffStr?.trim()
        ? item.diffStr
        : buildFallbackReplaceDiff(item.oldStr, item.newStr);
      const detailPaths =
        item.changes && item.changes.length > 0
          ? item.changes.map((detail) => detail.path).filter((path) => path.trim().length > 0)
          : [];
      const paths = detailPaths.length > 0 ? detailPaths : [item.fileName];
      paths.forEach((filePath, index) => {
        recordFileChange(byPath, totals, {
          path: filePath,
          additions: index === 0 ? additions : 0,
          deletions: index === 0 ? deletions : 0,
          diff: index === 0 ? diff : null,
          messageId: targetMessageId,
        });
      });
      continue;
    }

    if (item.type === "dynamic_tool") {
      if (!isDynamicToolFileChange(item.toolName, item.title, item.input)) continue;
      const paths = collectToolFilePaths({
        input: item.input,
        output: item.output,
      });
      for (const filePath of paths) {
        recordFileChange(byPath, totals, {
          path: filePath,
          additions: 0,
          deletions: 0,
          diff: null,
          messageId: targetMessageId,
        });
      }
    }
  }

  return {
    files: [...byPath.values()],
    totalAdditions: totals.additions,
    totalDeletions: totals.deletions,
  };
}
