import {
  ORCHESTRATION_V2_BOTVIS_INSUFFICIENT_BALANCE_FAILURE_CODE,
  ORCHESTRATION_V2_WORKSPACE_PREPARATION_FAILURE_CODE,
  type OrchestrationV2Run,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts";

import type { ThreadStructureTurnItem } from "./models.ts";

const WORKSPACE_PREPARATION_INPUT = "Preparing workspace";

const BOTVIS_GATEWAY_HOST_PATTERN = /\b(?:tokenapi\.youidian\.com|gateway\.botvis\.dev)\b/iu;

const INSUFFICIENT_BALANCE_TEXT_PATTERN =
  /\binsufficient[\s_-]+(?:balance|credits?|funds?)\b|\bcredit\s+balance\s+is\s+too\s+low\b|\bINSUFFICIENT_CREDITS\b|积分(?:余额)?不足|余额不足/iu;

export function turnItemIsWorkspacePreparation(item: OrchestrationV2TurnItem): boolean {
  return (
    (item.type === "command_execution" && item.input === WORKSPACE_PREPARATION_INPUT) ||
    (item.type === "error" &&
      item.status === "cancelled" &&
      item.failure.code === ORCHESTRATION_V2_WORKSPACE_PREPARATION_FAILURE_CODE)
  );
}

export function workspacePreparationRetryRunIds(
  runs: ReadonlyArray<Pick<OrchestrationV2Run, "id" | "status" | "workspacePreparation">>,
  items: ReadonlyArray<ThreadStructureTurnItem>,
): ReadonlySet<OrchestrationV2Run["id"]> {
  const failedRuns = new Set(
    runs.flatMap((run) =>
      run.status === "failed" && run.workspacePreparation !== undefined ? [run.id] : [],
    ),
  );
  const retryable = new Set<OrchestrationV2Run["id"]>();
  if (failedRuns.size === 0) return retryable;
  for (const item of items) {
    if (
      item.type === "error" &&
      item.status === "failed" &&
      item.failure.code === ORCHESTRATION_V2_WORKSPACE_PREPARATION_FAILURE_CODE &&
      item.runId !== null &&
      failedRuns.has(item.runId)
    )
      retryable.add(item.runId);
  }
  return retryable;
}

/** Codes that a person fixes in Settings rather than by sending again. */
const SETTINGS_FAILURE_CODES = new Set([
  "session_open_failed",
  "authentication_failed",
  "provider_instance_missing",
  "workspace_missing",
  "model_unavailable",
]);

/** `open_bot_settings` opens the settings of the bot whose chat this is. */
export type ProviderFailureAction =
  | "top_up_credits"
  | "takeover_thread"
  | "retry"
  | "switch_model"
  | "open_settings"
  | "open_bot_settings";

export interface ProviderFailurePresentationContext {
  readonly isBotvisProvider?: boolean | undefined;
}

/**
 * True when a failed turn was caused by an insufficient Botvis credits balance on a Botvis-provided
 * official model (either classified by the server or matched from legacy persisted error text).
 */
export function isBotvisInsufficientBalanceFailure(
  failure: Extract<OrchestrationV2TurnItem, { readonly type: "error" }>["failure"],
  context?: ProviderFailurePresentationContext,
): boolean {
  if (failure.code === ORCHESTRATION_V2_BOTVIS_INSUFFICIENT_BALANCE_FAILURE_CODE) {
    return true;
  }
  const combined = `${failure.message}\n${failure.detail ?? ""}`;
  if (!INSUFFICIENT_BALANCE_TEXT_PATTERN.test(combined)) {
    return false;
  }
  return context?.isBotvisProvider === true || BOTVIS_GATEWAY_HOST_PATTERN.test(combined);
}

/**
 * The buttons under a failed turn, most useful first. Usage limits lead with
 * switching provider or model; retrying is second because it waits for the reset.
 */
export function providerFailureActions(
  failure: Extract<OrchestrationV2TurnItem, { readonly type: "error" }>["failure"],
  context?: ProviderFailurePresentationContext,
): ReadonlyArray<ProviderFailureAction> {
  if (isBotvisInsufficientBalanceFailure(failure, context)) {
    return failure.retryable === false
      ? ["top_up_credits", "switch_model"]
      : ["top_up_credits", "switch_model", "retry"];
  }
  if (failure.class === "usage_limit") return ["switch_model", "retry"];
  if (failure.code === "thread_in_use") return ["takeover_thread", "retry"];
  if (failure.code === "bot_project_changed") return ["open_bot_settings"];
  if (
    failure.class === "permission_error" ||
    (failure.code !== null && SETTINGS_FAILURE_CODES.has(failure.code))
  ) {
    return failure.retryable === false ? ["open_settings"] : ["open_settings", "retry"];
  }
  return failure.retryable === false ? [] : ["retry"];
}
