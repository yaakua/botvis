import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { useCallback, useMemo, useState } from "react";

import { useProjects } from "../../state/entities";
import {
  buildMobileBotvisComposerRecipients,
  isBotModeThreadId,
  type MobileComposerRecipient,
} from "./composerRecipients.logic";
import { useBotvisMobileLocale } from "./i18n";
import { extractBotConversationIdFromThreadId } from "./projectIdentity";
import {
  useBotManagedProjects,
  useBotvisWorkspaceSnapshotView,
  useEnsureBotvisProjects,
} from "./state";

const EMPTY_RECIPIENTS: ReadonlyArray<MobileComposerRecipient> = Object.freeze([]);

export function useMobileBotvisComposerRecipients(input: {
  readonly environmentId: EnvironmentId | null;
  readonly threadId: ThreadId | string | null;
  readonly currentBotId?: string | null | undefined;
  readonly currentProjectId?: string | null | undefined;
  readonly currentProjectWorkspaceRoot?: string | null | undefined;
  readonly includeRecipients?: boolean | undefined;
}): {
  readonly isBotMode: boolean;
  readonly isLoadingProjects: boolean;
  readonly recipients: ReadonlyArray<MobileComposerRecipient>;
  readonly refreshIfStale: () => void;
} {
  const includeRecipients = input.includeRecipients ?? true;
  const locale = useBotvisMobileLocale();
  const [now] = useState(() => Date.now());
  const rawThreadId = input.threadId ? String(input.threadId) : null;
  const snapshot = useBotvisWorkspaceSnapshotView(input.environmentId, {
    deferInitialFetch: !includeRecipients,
  });
  const projectsLoader = useEnsureBotvisProjects(input.environmentId, includeRecipients, {
    maxAgeMs: 5 * 60_000,
  });
  const convId = extractBotConversationIdFromThreadId(rawThreadId);
  const matchedConv = useMemo(
    () =>
      rawThreadId
        ? snapshot.conversations.find(
            (candidate) =>
              (convId !== null && candidate.id === convId) || candidate.id === rawThreadId,
          )
        : undefined,
    [convId, rawThreadId, snapshot.conversations],
  );
  const isBotMode = isBotModeThreadId(rawThreadId) || Boolean(matchedConv?.botId);

  const allWorkspaceProjects = useProjects();
  const environmentWorkspaceProjects = useMemo(
    () =>
      !includeRecipients || input.environmentId === null
        ? []
        : allWorkspaceProjects.filter((project) => project.environmentId === input.environmentId),
    [allWorkspaceProjects, includeRecipients, input.environmentId],
  );

  const resolvedBot = useMemo(() => {
    if (!includeRecipients || !isBotMode || !rawThreadId) return null;
    const draftBotId = rawThreadId.startsWith("botvis:draft:")
      ? rawThreadId.slice("botvis:draft:".length).trim()
      : null;
    const effectiveBotId = input.currentBotId || draftBotId || matchedConv?.botId || null;
    if (!effectiveBotId) return null;
    return snapshot.bots.find((bot) => bot.id === effectiveBotId) ?? null;
  }, [
    includeRecipients,
    input.currentBotId,
    isBotMode,
    matchedConv?.botId,
    rawThreadId,
    snapshot.bots,
  ]);

  const { projects: managedProjects, isLoading: isLoadingManagedProjects } = useBotManagedProjects(
    includeRecipients && isBotMode ? input.environmentId : null,
    resolvedBot,
    snapshot.projects,
    { enabled: includeRecipients && isBotMode },
  );

  const managedProjectIds = useMemo(() => {
    if (!includeRecipients || !isBotMode || !resolvedBot) return null;
    return new Set(managedProjects.map((project) => project.id));
  }, [includeRecipients, isBotMode, managedProjects, resolvedBot]);

  const recipients = useMemo(
    () =>
      !includeRecipients || input.environmentId === null
        ? EMPTY_RECIPIENTS
        : buildMobileBotvisComposerRecipients({
            threadId: rawThreadId,
            isBotMode,
            currentProjectId: input.currentProjectId,
            currentProjectWorkspaceRoot: input.currentProjectWorkspaceRoot,
            currentBotId: resolvedBot?.id ?? null,
            bots: snapshot.bots,
            projects: snapshot.projects,
            workspaceProjects: environmentWorkspaceProjects,
            managedProjectIds,
            schedules: snapshot.schedules,
            locale,
            now,
          }),
    [
      environmentWorkspaceProjects,
      includeRecipients,
      input.currentProjectId,
      input.currentProjectWorkspaceRoot,
      input.environmentId,
      isBotMode,
      locale,
      managedProjectIds,
      now,
      rawThreadId,
      resolvedBot?.id,
      snapshot.bots,
      snapshot.projects,
      snapshot.schedules,
    ],
  );

  const { silentRefresh } = snapshot;
  const refreshIfStale = useCallback(() => {
    void silentRefresh({ maxAgeMs: 1_000 });
  }, [silentRefresh]);

  return {
    isBotMode,
    isLoadingProjects:
      includeRecipients && (projectsLoader.isLoading || (isBotMode && isLoadingManagedProjects)),
    recipients,
    refreshIfStale,
  };
}
