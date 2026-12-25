import type {
  ChatToolsBadgeTone,
  ChatToolsTriggerIndicator,
  FleetBatchIndicatorInput,
} from "~/components/chat/ChatComposerToolsMenu.logic";
import type { BotQuickCommandsStatusSummary } from "./BotTaskStatusBar.logic.ts";

export interface BotToolsTriggerIndicatorInput {
  readonly hasScheduleAlert: boolean;
  readonly pendingApprovalCount: number;
  readonly needsConfirmTaskCount: number;
  readonly connectorGapCount: number;
  readonly pendingQuickCommandProposalCount: number;
  readonly runningTaskCount: number;
  readonly runningQuickCommandCount: number;
  readonly fleetBatch?: FleetBatchIndicatorInput | null | undefined;
}

/**
 * Computes the quiet badge/dot shown on the Bot View composer tools trigger.
 * Priority: destructive (schedule error / blocked Fleet) -> warning (needs action) -> running -> none.
 */
export function resolveBotToolsTriggerIndicator(
  input: BotToolsTriggerIndicatorInput,
): ChatToolsTriggerIndicator | null {
  const fleetBlocked = input.fleetBatch?.phase === "blocked";
  if (input.hasScheduleAlert || fleetBlocked) {
    return {
      tone: "destructive",
      count:
        fleetBlocked && input.fleetBatch && input.fleetBatch.blocked > 0
          ? input.fleetBatch.blocked
          : null,
    };
  }

  const warningCount =
    Math.max(0, input.pendingApprovalCount) +
    Math.max(0, input.needsConfirmTaskCount) +
    Math.max(0, input.connectorGapCount) +
    Math.max(0, input.pendingQuickCommandProposalCount);
  if (warningCount > 0) {
    return { tone: "warning", count: warningCount };
  }
  if (input.fleetBatch?.phase === "waiting") {
    return { tone: "warning", count: null };
  }

  if (
    input.runningTaskCount > 0 ||
    input.runningQuickCommandCount > 0 ||
    input.fleetBatch?.phase === "working"
  ) {
    return { tone: "running" };
  }

  return null;
}

export interface BotQuickCommandsMenuBadge {
  readonly label: string;
  readonly tone: ChatToolsBadgeTone;
}

export function formatBotQuickCommandsMenuBadge(
  summary: BotQuickCommandsStatusSummary,
  t: (en: string, zh: string) => string,
): BotQuickCommandsMenuBadge | null {
  if (summary.sessionBackgroundCount > 0) {
    const count = summary.sessionBackgroundCount;
    return {
      label: t(`${count} background`, `${count} 个后台任务`),
      tone: "running",
    };
  }
  if (summary.runningCount > 0) {
    const count = summary.runningCount;
    return {
      label: t(`${count} running`, `${count} 运行中`),
      tone: "running",
    };
  }
  if (summary.pendingProposalCount > 0) {
    const count = summary.pendingProposalCount;
    return {
      label: t(`${count} suggested`, `${count} 条建议`),
      tone: "warning",
    };
  }
  if (summary.totalCount > 0) {
    return {
      label: String(summary.totalCount),
      tone: "muted",
    };
  }
  return null;
}
