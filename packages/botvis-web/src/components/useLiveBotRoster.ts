import { useMemo } from "react";
import { ThreadId } from "@t3tools/contracts";

import { appAtomRegistry } from "~/rpc/atomRegistry";
import { useQuietThreadProjection, useThreadShells } from "~/state/entities";
import { environmentThreadDetails } from "~/state/threads";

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
    const expectedPrefix = `botvis:conv:${selectedConversationId}`;
    const matching = threads.find(
      (thread) =>
        thread.environmentId === activeEnvId &&
        (thread.id === expectedPrefix || thread.id.startsWith(`${expectedPrefix}:`)),
    );
    return {
      environmentId: activeEnvId,
      threadId: matching ? matching.id : ThreadId.make(expectedPrefix),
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
        : (appAtomRegistry.get(
            environmentThreadDetails.quietThreadAtom({
              environmentId: thread.environmentId,
              threadId: thread.id,
            }),
          )?.projection ?? null);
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

  const liveBots = useMemo(
    () =>
      mergeBotsWithLiveThreads({
        bots,
        conversations,
        threads,
        livePreviewByThreadKey,
      }),
    [bots, conversations, livePreviewByThreadKey, threads],
  );

  return {
    bots: liveBots,
    conversations,
    threads,
    livePreviewByThreadKey,
  };
}
