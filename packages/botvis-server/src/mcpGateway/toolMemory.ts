import { memoryConditions, conditionMatches, memoryIntent } from "@botvis/execution";
import { memoryBrief, topicsForText } from "@botvis/contracts/memory-topics";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import {
  McpInvocationContext,
  ThreadManagementService,
} from "../../../../apps/server/src/extensionApi.ts";
import type { ToolMemoryHint } from "../../../../apps/server/src/mcp/McpToolExposure.ts";
import { semanticMemoryEnabled } from "../semanticMemory.ts";
import type { BotvisControlPlane } from "../runtime.ts";
import { lookupThreadMemories, searchThreadMemories } from "../turnContext.ts";

interface TurnDelivery {
  chars: number;
  sent: Set<string>;
  pages: Set<string>;
}

const size = (memoryHints: readonly ToolMemoryHint[]) => JSON.stringify({ memoryHints }).length;

export function makeToolMemoryDiscovery(cp: BotvisControlPlane) {
  const turns = new Map<string, TurnDelivery>();
  return Effect.fn("BotvisExternalMcpGateway.discoverMemoryHints")(function* (
    ids: readonly string[],
    taskQuery = "",
  ) {
    if (semanticMemoryEnabled()) return [];
    const scope = Option.getOrUndefined(yield* Effect.serviceOption(McpInvocationContext));
    const threads = Option.getOrUndefined(yield* Effect.serviceOption(ThreadManagementService));
    if (!scope?.thread || scope.client || !threads) return [];
    const { threadId, providerSessionId, providerInstanceId } = scope.thread;
    const shell = yield* threads.getThreadShell(threadId).pipe(Effect.orElseSucceed(() => null));
    if (
      !shell?.activeRunId ||
      shell.deletedAt ||
      shell.archivedAt ||
      shell.providerInstanceId !== providerInstanceId
    )
      return [];
    const key = JSON.stringify([scope.environmentId, threadId, shell.activeRunId]);
    const existing = turns.get(key);
    if (existing && existing.chars >= 1200) return [];

    // External names and descriptions are untrusted. Only opaque IDs can match those tools.
    const names = ids.map((id) => id.replace(/^builtin:/u, ""));
    const concepts = new Set(
      topicsForText(
        ids
          .filter((id) => id.startsWith("builtin:"))
          .join(" ")
          .replaceAll("_", " "),
      ),
    );
    // Search text is a retrieval cue, never a project selector or a tool identity.
    const intent = memoryIntent(taskQuery.slice(0, 256).replaceAll("_", " ")).text;
    const query = [...names, ...concepts, intent].join(" ");
    const matches = (yield* searchThreadMemories(cp, threadId, query, {
      summariesOnly: true,
      currentScopeOnly: true,
    })).filter((entry) => {
      const topics = entry.topics ?? [];
      const conditions = memoryConditions(topics);
      if (conditions.length) return conditions.some((c) => conditionMatches(intent, c));
      return (
        topics.some((t) => names.includes(t) || ids.includes(t) || concepts.has(t)) ||
        names.some((name) => entry.summary?.includes(name) || entry.content?.includes(name)) ||
        topicsForText([entry.summary, entry.content?.slice(0, 192)].join(" ")).some((t) =>
          concepts.has(t),
        )
      );
    });
    if (!matches.length) return [];
    const page = JSON.stringify([
      providerInstanceId,
      providerSessionId,
      ids,
      matches.map(({ id, updatedAt }) => [id, updatedAt]),
    ]);
    if (existing?.pages.has(page)) return [];
    // Reauthorize against the turn's actual project without using search text as a project hint.
    const visible = yield* lookupThreadMemories(cp, threadId, {
      kind: "read",
      ids: matches.map((m) => m.id),
    });
    const details = new Map(
      visible.items.flatMap((row) => ("content" in row ? [[row.id, row] as const] : [])),
    );
    const live = yield* threads.getThreadShell(threadId).pipe(Effect.orElseSucceed(() => null));
    if (
      live?.activeRunId !== shell.activeRunId ||
      live.projectId !== shell.projectId ||
      live.providerInstanceId !== providerInstanceId ||
      live.archivedAt ||
      live.deletedAt
    )
      return [];

    // No yield between checking and reserving the shared turn budget.
    const turn: TurnDelivery = turns.get(key) ?? { chars: 0, sent: new Set(), pages: new Set() };
    if (turn.pages.has(page)) return [];
    const limit = Math.min(480, 1200 - turn.chars);
    const hints: ToolMemoryHint[] = [];
    for (const entry of matches) {
      const { id, updatedAt: revision } = entry;
      const delivery = JSON.stringify([providerInstanceId, providerSessionId, id, revision]);
      const detail = details.get(id);
      if (turn.sent.has(delivery) || detail?.updatedAt !== revision) continue;
      const base = { id, revision, reason: "discover" };
      // The ranked candidate may contain only the first 96 characters.
      const full = entry.content ? detail.content : undefined;
      if (!full?.trim() && !entry.summary?.trim()) continue;
      const clause = { ...base, level: "clause" as const, text: full ?? "", complete: true };
      const hint: ToolMemoryHint =
        full && full.length <= limit && size([...hints, clause]) <= limit
          ? clause
          : { ...base, level: "summary", text: memoryBrief(entry), complete: false };
      if (!hint.text || size([...hints, hint]) > limit) continue;
      hints.push(hint);
      turn.sent.add(delivery);
    }
    if (hints.length) {
      turn.chars += size(hints);
      turn.pages.add(page);
      turns.set(key, turn);
      if (turns.size > 256) turns.delete(turns.keys().next().value!);
    }
    return hints;
  });
}
