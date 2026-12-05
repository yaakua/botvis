import { EnvironmentId, ProjectId } from "@t3tools/contracts";
import { DEFAULT_BOT_ID } from "@t3tools/tasks-contracts/v1";
import { describe, expect, it } from "vite-plus/test";

import { botsInProjectScope } from "./botProjectScope.ts";

const here = EnvironmentId.make("env-here");
const there = EnvironmentId.make("env-there");
const atlas = ProjectId.make("project-atlas");
const research = ProjectId.make("project-research");
const docs = ProjectId.make("project-docs");
const scratch = ProjectId.make("project-scratch");
const bot = (name: string, projectId: ProjectId, allowedProjectIds: ReadonlyArray<ProjectId>) => ({
  name,
  projectId,
  allowedProjectIds,
});
const bots = [
  bot("developer", atlas, [atlas]),
  bot("writer", research, [research, atlas]),
  bot("helper", docs, [docs]),
  bot("assistant", scratch, [scratch]),
];
const names = (scope: Parameters<typeof botsInProjectScope>[2], environmentId = here) =>
  botsInProjectScope(environmentId, bots, scope).map((entry) => entry.name);

describe("botsInProjectScope", () => {
  it("shows every bot for All projects", () => {
    expect(names(null)).toEqual(["developer", "writer", "helper", "assistant"]);
  });

  it("shows a bot whose chat lives in a selected project", () => {
    expect(names([{ environmentId: here, projectId: research }])).toEqual(["writer"]);
  });

  it("ignores the extra projects an older bot still lists", () => {
    expect(names([{ environmentId: here, projectId: atlas }])).toEqual(["developer"]);
  });

  it("shows the bots that live in Scratch for No project", () => {
    expect(names([{ environmentId: here, projectId: scratch }])).toEqual(["assistant"]);
  });

  it("matches projects only on the bot's own environment", () => {
    expect(names([{ environmentId: there, projectId: atlas }])).toEqual([]);
    expect(names([{ environmentId: there, projectId: atlas }], there)).toEqual(["developer"]);
  });

  it("always keeps the built-in default entry bot visible under any project filter", () => {
    const withDefault = [
      {
        name: "botvis-by-flag",
        projectId: scratch,
        allowedProjectIds: [scratch],
        isDefault: true,
      },
      {
        name: "botvis-by-id",
        projectId: scratch,
        allowedProjectIds: [scratch],
        agent: { id: DEFAULT_BOT_ID },
      },
      ...bots,
    ];
    expect(
      botsInProjectScope(here, withDefault, [{ environmentId: here, projectId: atlas }]).map(
        (entry) => entry.name,
      ),
    ).toEqual(["botvis-by-flag", "botvis-by-id", "developer"]);
  });
});
