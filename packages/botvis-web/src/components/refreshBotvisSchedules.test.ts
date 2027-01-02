import { EnvironmentId } from "@t3tools/contracts";
import type { Schedule } from "@botvis/contracts";
import { expect, it, vi } from "vite-plus/test";

import { refreshBotvisSchedules } from "./refreshBotvisSchedules.ts";
import { getBotvisSchedulesSnapshot } from "./taskRunReadStateStore.ts";

it("shares the tray and sidebar refresh and ignores a late result from the previous host", async () => {
  const first = Promise.withResolvers<Schedule[]>();
  const api = {
    baseUrl: "",
    listSchedules: vi.fn(async (): Promise<Schedule[]> => []).mockReturnValueOnce(first.promise),
    listAllScheduleOccurrences: vi.fn(async () => []),
  };
  const env = EnvironmentId.make("local");
  const tray = refreshBotvisSchedules(api, env);
  const sidebar = refreshBotvisSchedules(api, env);
  expect(api.listSchedules).toHaveBeenCalledTimes(1);

  await refreshBotvisSchedules(api, EnvironmentId.make("remote"));
  const current = getBotvisSchedulesSnapshot();
  expect(current.loaded).toBe(true);
  expect(current.environmentId).toBe(EnvironmentId.make("remote"));
  expect(getBotvisSchedulesSnapshot(env).loaded).toBe(false);
  expect(getBotvisSchedulesSnapshot(env).schedules).toEqual([]);
  first.resolve([]);
  await Promise.all([tray, sidebar]);
  expect(getBotvisSchedulesSnapshot()).toBe(current);
  expect(api.listAllScheduleOccurrences).toHaveBeenCalledTimes(1);
});
