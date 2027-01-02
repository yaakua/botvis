import { useCallback } from "react";
import type { EnvironmentId } from "@t3tools/contracts";

import type { BotvisApiClient } from "../api.ts";
import {
  batchBotvisReads,
  readWorkspaceSchedules,
  useBotvisRefreshEffect,
} from "../context/BotvisContext.tsx";
import { setBotvisSchedulesSnapshot } from "./taskRunReadStateStore.ts";

type ScheduleApi = Pick<
  BotvisApiClient,
  "baseUrl" | "listSchedules" | "listAllScheduleOccurrences"
>;

// The tray and Tasks tab publish into one snapshot. Only its newest refresh may commit.
let generation = 0;
export const refreshBotvisSchedules = batchBotvisReads(async (api: ScheduleApi, environmentId) => {
  const current = ++generation;
  const schedules = await readWorkspaceSchedules(api, environmentId).catch(() => []);
  if (current !== generation) return;
  const occurrences = await api
    .listAllScheduleOccurrences({ limit: 400, fallbackSchedules: schedules })
    .catch(() => []);
  if (current === generation) {
    setBotvisSchedulesSnapshot({ environmentId, schedules, occurrences });
  }
});

export function useBotvisScheduleRefresh(api: ScheduleApi, environmentId: EnvironmentId | null) {
  const refresh = useCallback(
    () => refreshBotvisSchedules(api, environmentId),
    [api, environmentId],
  );
  useBotvisRefreshEffect(refresh, environmentId);
  return refresh;
}
