import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { useMemo, useState } from "react";

import { useProjects } from "../../state/entities";
import {
  buildMobileBotvisComposerRecipients,
  isBotModeThreadId,
  type MobileComposerRecipient,
} from "./composerRecipients.logic";
import { useBotvisMobileLocale } from "./i18n";
import { extractBotConversationIdFromThreadId } from "./projectIdentity";
import { useBotManagedProjects, useBotvisWorkspaceSnapshot } from "./state";

export function useMobileBotvisComposerRecipients(input: {
  readonly environmentId: EnvironmentId | null;
  readonly threadId: ThreadId | string | null;
  readonly currentProjectId?: string | null | undefined;
  readonly currentProjectWorkspaceRoot?: string | null | undefined;
}): {
  readonly isBotMode: boolean;
  readonly recipients: ReadonlyArray<MobileComposerRecipient>;
} {
  const locale = useBotvisMobileLocale();
  const [now] = useState(() => Date.now());
  const rawThreadId = input.threadId ? String(input.threadId) : null;
  const isBotMode = isBotModeThreadId(rawThreadId);

  const snapshot = useBotvisWorkspaceSnapshot(input.environmentId);
  const allWorkspaceProjects = useProjects();
  const environmentWorkspaceProjects = useMemo(
    () =>
      input.environmentId === null
        ? []
        : allWorkspaceProjects.filter((project) => project.environmentId === input.environmentId),
    [allWorkspaceProjects, input.environmentId],
  );

  const resolvedBot = useMemo(() => {
    if (!isBotMode || !rawThreadId) return null;
    const draftBotId = rawThreadId.startsWith("botvis:draft:")
      ? rawThreadId.slice("botvis:draft:".length).trim()
      : null;
    const convId = extractBotConversationIdFromThreadId(rawThreadId);
    const matchedConv = convId
      ? snapshot.conversations.find((candidate) => candidate.id === convId)
      : undefined;
    const effectiveBotId = draftBotId || matchedConv?.botId || null;
    if (!effectiveBotId) return null;
    return snapshot.bots.find((bot) => bot.id === effectiveBotId) ?? null;
  }, [isBotMode, rawThreadId, snapshot.bots, snapshot.conversations]);

  const { projects: managedProjects } = useBotManagedProjects(
    isBotMode ? input.environmentId : null,
    resolvedBot,
    snapshot.projects,
  );

  const managedProjectIds = useMemo(() => {
    if (!isBotMode || !resolvedBot) return null;
    return new Set(managedProjects.map((project) => project.id));
  }, [isBotMode, managedProjects, resolvedBot]);

  const recipients = useMemo(
    () =>
      input.environmentId === null
        ? []
        : buildMobileBotvisComposerRecipients({
            threadId: rawThreadId,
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
      input.currentProjectId,
      input.currentProjectWorkspaceRoot,
      input.environmentId,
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

  return { isBotMode, recipients };
}
