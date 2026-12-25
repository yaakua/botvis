import { describe, expect, it } from "vite-plus/test";

import {
  formatBotQuickCommandsMenuBadge,
  resolveBotToolsTriggerIndicator,
} from "./BotComposerToolsMenu.logic.ts";

const zh = (_en: string, zhText: string) => zhText;
const en = (enText: string, _zhText: string) => enText;

const EMPTY_INPUT = {
  hasScheduleAlert: false,
  pendingApprovalCount: 0,
  needsConfirmTaskCount: 0,
  connectorGapCount: 0,
  pendingQuickCommandProposalCount: 0,
  runningTaskCount: 0,
  runningQuickCommandCount: 0,
  fleetBatch: null,
};

describe("BotComposerToolsMenu.logic", () => {
  it("returns null when there are no alerts or active runs", () => {
    expect(resolveBotToolsTriggerIndicator(EMPTY_INPUT)).toBeNull();
  });

  it("prioritizes destructive states over warnings and running indicators", () => {
    expect(
      resolveBotToolsTriggerIndicator({
        ...EMPTY_INPUT,
        hasScheduleAlert: true,
        connectorGapCount: 2,
        runningTaskCount: 1,
      }),
    ).toEqual({ tone: "destructive", count: null });

    expect(
      resolveBotToolsTriggerIndicator({
        ...EMPTY_INPUT,
        fleetBatch: { phase: "blocked", blocked: 3, working: 1 },
        connectorGapCount: 2,
      }),
    ).toEqual({ tone: "destructive", count: 3 });
  });

  it("sums warning counts across approvals, tasks, connectors, and command proposals", () => {
    expect(
      resolveBotToolsTriggerIndicator({
        ...EMPTY_INPUT,
        connectorGapCount: 2,
      }),
    ).toEqual({ tone: "warning", count: 2 });

    expect(
      resolveBotToolsTriggerIndicator({
        ...EMPTY_INPUT,
        pendingApprovalCount: 1,
        needsConfirmTaskCount: 2,
        connectorGapCount: 1,
        pendingQuickCommandProposalCount: 1,
      }),
    ).toEqual({ tone: "warning", count: 5 });

    expect(
      resolveBotToolsTriggerIndicator({
        ...EMPTY_INPUT,
        fleetBatch: { phase: "waiting", blocked: 0, working: 0 },
      }),
    ).toEqual({ tone: "warning", count: null });
  });

  it("shows running dot when work is active without alerts", () => {
    expect(
      resolveBotToolsTriggerIndicator({
        ...EMPTY_INPUT,
        runningTaskCount: 1,
      }),
    ).toEqual({ tone: "running" });

    expect(
      resolveBotToolsTriggerIndicator({
        ...EMPTY_INPUT,
        runningQuickCommandCount: 2,
      }),
    ).toEqual({ tone: "running" });

    expect(
      resolveBotToolsTriggerIndicator({
        ...EMPTY_INPUT,
        fleetBatch: { phase: "working", blocked: 0, working: 2 },
      }),
    ).toEqual({ tone: "running" });
  });

  it("formats Quick Commands menu badges by priority", () => {
    expect(
      formatBotQuickCommandsMenuBadge(
        {
          totalCount: 4,
          runningCount: 2,
          sessionBackgroundCount: 2,
          pendingProposalCount: 1,
          badgeCount: 3,
        },
        zh,
      ),
    ).toEqual({ label: "2 个后台任务", tone: "running" });

    expect(
      formatBotQuickCommandsMenuBadge(
        {
          totalCount: 4,
          runningCount: 1,
          sessionBackgroundCount: 0,
          pendingProposalCount: 1,
          badgeCount: 2,
        },
        en,
      ),
    ).toEqual({ label: "1 running", tone: "running" });

    expect(
      formatBotQuickCommandsMenuBadge(
        {
          totalCount: 3,
          runningCount: 0,
          sessionBackgroundCount: 0,
          pendingProposalCount: 2,
          badgeCount: 2,
        },
        zh,
      ),
    ).toEqual({ label: "2 条建议", tone: "warning" });

    expect(
      formatBotQuickCommandsMenuBadge(
        {
          totalCount: 3,
          runningCount: 0,
          sessionBackgroundCount: 0,
          pendingProposalCount: 0,
          badgeCount: 0,
        },
        zh,
      ),
    ).toEqual({ label: "3", tone: "muted" });

    expect(
      formatBotQuickCommandsMenuBadge(
        {
          totalCount: 0,
          runningCount: 0,
          sessionBackgroundCount: 0,
          pendingProposalCount: 0,
          badgeCount: 0,
        },
        zh,
      ),
    ).toBeNull();
  });
});
