import { useMemo } from "react";
import { ThreadId } from "@t3tools/contracts";

import { appAtomRegistry } from "~/rpc/atomRegistry";
import { useQuietThreadProjection, useThreadShells } from "~/state/entities";
import { usePrimaryEnvironmentId } from "~/state/environments";
import { environmentThreadDetails } from "~/state/threads";

import { useBotvisStore } from "../context/BotvisContext.tsx";
import {
  extractLiveTurnProgressPreview,
  isThreadStatusRunning,
  mergeBotsWithLiveThreads,
} from "./botLiveStatus.logic.ts";

export function useLiveBotRoster() {
  const { bots, conversations, selectedBotId, selectedConversationByBot } = useBotvisStore();
  const threads = useThreadShells(true);
  const primaryEnvId = usePrimaryEnvironmentId();

  const selectedConversationId = selectedBotId
    ? (selectedConversationByBot[selectedBotId] ?? null)
    : null;
  const activeSelectedThreadRef = useMemo(() => {
    if (!primaryEnvId || !selectedConversationId) return null;
    const expectedPrefix = `botvis:conv:${selectedConversationId}`;
    const matching = threads.find(
      (thread) =>
        thread.environmentId === primaryEnvId &&
        (thread.id === expectedPrefix || thread.id.startsWith(`${expectedPrefix}:`)),
    );
    return {
      environmentId: primaryEnvId,
      threadId: matching ? matching.id : ThreadId.make(expectedPrefix),
    };
  }, [primaryEnvId, selectedConversationId, threads]);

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
