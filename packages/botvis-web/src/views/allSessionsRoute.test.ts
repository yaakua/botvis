import { describe, expect, it } from "vite-plus/test";
import { ALL_SESSIONS_DEFAULT_PAGE_SIZE } from "@t3tools/client-runtime/state/session-center";

import { buildAllSessionsRouteSearch, parseAllSessionsRouteSearch } from "./allSessionsRoute.ts";

describe("allSessionsRoute", () => {
  it("round-trips multi-dimensional filter presets and pagination params", () => {
    const search = buildAllSessionsRouteSearch({
      query: "plausible",
      status: "running",
      source: "schedule",
      owner: "bot",
      projectScope: "cross",
      environmentId: "env-mac",
      projectKey: "env-mac:p-web",
      botId: "bot-ops",
      timeRange: "7d",
      archiveMode: "all",
      sortBy: "visited_desc",
      page: 3,
      pageSize: 50,
    });

    expect(search).toEqual({
      q: "plausible",
      status: "running",
      source: "schedule",
      owner: "bot",
      projectScope: "cross",
      env: "env-mac",
      projectKey: "env-mac:p-web",
      botId: "bot-ops",
      range: "7d",
      archive: "all",
      sort: "visited_desc",
      page: "3",
      pageSize: "50",
    });

    const parsed = parseAllSessionsRouteSearch(`?${new URLSearchParams(search).toString()}`);
    expect(parsed).toEqual({
      query: "plausible",
      status: "running",
      source: "schedule",
      owner: "bot",
      projectScope: "cross",
      environmentId: "env-mac",
      projectKey: "env-mac:p-web",
      projectId: "",
      botId: "bot-ops",
      timeRange: "7d",
      archiveMode: "all",
      sortBy: "visited_desc",
      page: 3,
      pageSize: 50,
    });
  });

  it("falls back to safe defaults for unknown or malformed search params", () => {
    expect(
      parseAllSessionsRouteSearch("?status=bogus&source=x&range=999d&page=-2&pageSize=13"),
    ).toEqual({
      query: "",
      status: "all",
      source: "all",
      owner: "all",
      projectScope: "all",
      environmentId: "",
      projectKey: "",
      projectId: "",
      botId: "",
      timeRange: "all",
      archiveMode: "active",
      sortBy: "activity_desc",
      page: 1,
      pageSize: ALL_SESSIONS_DEFAULT_PAGE_SIZE,
    });
  });

  it("handles TanStack Router JSON-quoted search parameter values", () => {
    const parsed = parseAllSessionsRouteSearch(
      "?page=%222%22&pageSize=%2250%22&status=%22running%22",
    );
    expect(parsed.page).toBe(2);
    expect(parsed.pageSize).toBe(50);
    expect(parsed.status).toBe("running");
  });
});
