import { useMemo, useSyncExternalStore } from "react";
import { botConversationThreadId } from "@botvis/contracts";
import {
  getSilentScheduleConversationIds,
  subscribeSilentScheduleTargets,
} from "@t3tools/client-runtime/state/task-run-badges";
import { peekEnvironmentThreadProjection } from "@t3tools/client-runtime/state/threads";

import { appAtomRegistry } from "~/rpc/atomRegistry";
import { useQuietThreadProjection, useThreadShells } from "~/state/entities";
import { environmentThreads } from "~/state/threads";

import { useBotvisEnvironmentId, useBotvisStore } from "../context/BotvisContext.tsx";
import {
  extractLiveTurnProgressPreview,
  isThreadStatusRunning,
  mergeBotsWithLiveThreads,
} from "./botLiveStatus.logic.ts";

export function useLiveBotRoster() {
  const { bots, conversations, selectedBotId, selectedConversationByBot } = useBotvisStore();
  const allThreads = useThreadShells(true);
  const activeEnvId = useBotvisEnvironmentId();
  const threads = useMemo(
    () => (activeEnvId ? allThreads.filter((t) => t.environmentId === activeEnvId) : allThreads),
    [activeEnvId, allThreads],
  );

  const selectedConversationId = selectedBotId
    ? (selectedConversationByBot[selectedBotId] ?? null)
    : null;
  const activeSelectedThreadRef = useMemo(() => {
    if (!activeEnvId || !selectedConversationId) return null;
    const expectedPrefix = botConversationThreadId(selectedConversationId);
    const matching = threads.find(
      (thread) =>
        thread.environmentId === activeEnvId &&
        (thread.id === expectedPrefix || thread.id.startsWith(`${expectedPrefix}:`)),
    );
    if (!matching) return null;
    return {
      environmentId: activeEnvId,
      threadId: matching.id,
    };
  }, [activeEnvId, selectedConversationId, threads]);

  // Subscribes to structural turn-item updates (reasoning, commands, tools) on the currently open Bot thread.
  const activeProjection = useQuietThreadProjection(activeSelectedThreadRef)?.projection ?? null;

  const livePreviewByThreadKey = useMemo(() => {
    const map: Record<string, string | null> = {};
    for (const thread of threads) {
      if (!isThreadStatusRunning(thread.runtime?.status)) continue;
      const key = `${thread.environmentId}:${thread.id}`;
      const isSelected =
        activeSelectedThreadRef !== null &&
        activeSelectedThreadRef.environmentId === thread.environmentId &&
        activeSelectedThreadRef.threadId === thread.id;
      const projection = isSelected
        ? activeProjection
        : peekEnvironmentThreadProjection(
            appAtomRegistry,
            environmentThreads.stateAtom(thread.environmentId, thread.id),
          );
      if (!projection) continue;
      const preview = extractLiveTurnProgressPreview({
        turnItems: projection.turnItems,
        messages: projection.messages,
        activeRunId: thread.runtime?.activeRunId ?? thread.latestRun?.runId ?? null,
      });
      if (preview) {
        map[key] = preview;
      }
    }
    return map;
  }, [activeProjection, activeSelectedThreadRef, threads]);

  const silentConversationIds = useSyncExternalStore(
    subscribeSilentScheduleTargets,
    getSilentScheduleConversationIds,
    getSilentScheduleConversationIds,
  );

  const liveBots = useMemo(
    () =>
      mergeBotsWithLiveThreads({
        bots,
        conversations,
        threads,
        livePreviewByThreadKey,
        silentConversationIds,
      }),
    [bots, conversations, livePreviewByThreadKey, silentConversationIds, threads],
  );

  return {
    bots: liveBots,
    conversations,
    threads,
    livePreviewByThreadKey,
  };
}
