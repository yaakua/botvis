import {
  ORCHESTRATION_V2_BOTVIS_INSUFFICIENT_BALANCE_FAILURE_CODE,
  ORCHESTRATION_V2_WORKSPACE_PREPARATION_FAILURE_CODE,
  RunId,
  ThreadId,
  TurnItemId,
  type OrchestrationV2Run,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import {
  isBotvisInsufficientBalanceFailure,
  providerFailureActions,
  turnItemIsWorkspacePreparation,
  workspacePreparationRetryRunIds,
} from "./turnItemPresentation.ts";

function command(input: string): OrchestrationV2TurnItem {
  const now = DateTime.makeUnsafe("2026-08-03T00:00:00.000Z");
  return {
    id: TurnItemId.make("item-command"),
    threadId: ThreadId.make("thread-1"),
    runId: RunId.make("run-1"),
    nodeId: null,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal: 1,
    status: "completed",
    title: "Workspace ready",
    startedAt: now,
    completedAt: now,
    updatedAt: now,
    type: "command_execution",
    input,
    output: "Workspace preparation completed.",
    exitCode: 0,
  };
}

function preparationFailure(
  status: OrchestrationV2TurnItem["status"],
  code: string | null = ORCHESTRATION_V2_WORKSPACE_PREPARATION_FAILURE_CODE,
): OrchestrationV2TurnItem {
  const {
    input: _input,
    output: _output,
    exitCode: _exitCode,
    ...base
  } = command("") as Extract<OrchestrationV2TurnItem, { type: "command_execution" }>;
  return {
    ...base,
    id: TurnItemId.make("item-error"),
    status,
    title: "Workspace preparation failed",
    type: "error",
    failure: { class: "validation_error", message: "fetch failed", code, retryable: false },
  };
}

const worktree = { type: "worktree", baseRef: "main" } as const;
function run(
  status: OrchestrationV2Run["status"],
  workspacePreparation?: typeof worktree,
): Pick<OrchestrationV2Run, "id" | "status" | "workspacePreparation"> {
  return {
    id: RunId.make("run-1"),
    status,
    ...(workspacePreparation === undefined ? {} : { workspacePreparation }),
  };
}

describe("turnItemIsWorkspacePreparation", () => {
  it("hides a preparation failure only once a retry cancelled it", () => {
    expect(turnItemIsWorkspacePreparation(preparationFailure("failed"))).toBe(false);
    expect(turnItemIsWorkspacePreparation(preparationFailure("cancelled"))).toBe(true);
    expect(turnItemIsWorkspacePreparation(preparationFailure("cancelled", null))).toBe(false);
  });
});

describe("workspacePreparationRetryRunIds", () => {
  it("offers a retry while the run still ends in its failed preparation", () => {
    const failure = [preparationFailure("failed")];
    expect([...workspacePreparationRetryRunIds([run("failed", worktree)], failure)]).toEqual([
      RunId.make("run-1"),
    ]);
    expect(workspacePreparationRetryRunIds([run("preparing", worktree)], failure).size).toBe(0);
    expect(workspacePreparationRetryRunIds([run("failed")], failure).size).toBe(0);
    expect(
      workspacePreparationRetryRunIds(
        [run("failed", worktree)],
        [preparationFailure("failed", "provider_crashed")],
      ).size,
    ).toBe(0);
  });
});

describe("providerFailureActions", () => {
  const failure = (
    overrides: Partial<Parameters<typeof providerFailureActions>[0]>,
  ): Parameters<typeof providerFailureActions>[0] => ({
    class: "provider_error",
    message: "Codex stopped.",
    code: null,
    retryable: null,
    ...overrides,
  });

  it("sends a bot whose chat moved project to its settings, not to send again", () => {
    expect(
      providerFailureActions(
        failure({ class: "validation_error", code: "bot_project_changed", retryable: false }),
      ),
    ).toEqual(["open_bot_settings"]);
    expect(
      providerFailureActions(
        failure({ class: "validation_error", code: "bot_context_unavailable", retryable: true }),
      ),
    ).toEqual(["retry"]);
  });

  it("leads a usage limit with switching model and keeps retry second", () => {
    expect(providerFailureActions(failure({ class: "usage_limit" }))).toEqual([
      "switch_model",
      "retry",
    ]);
  });

  it("leads a thread-in-use failure with taking over in Botvis and keeps retry second", () => {
    expect(providerFailureActions(failure({ code: "thread_in_use", retryable: true }))).toEqual([
      "takeover_thread",
      "retry",
    ]);
  });

  it("sends sign-in and setup failures to Settings", () => {
    expect(
      providerFailureActions(failure({ class: "permission_error", code: "authentication_failed" })),
    ).toEqual(["open_settings", "retry"]);
    expect(
      providerFailureActions(failure({ code: "workspace_missing", retryable: false })),
    ).toEqual(["open_settings"]);
  });

  it("offers retry unless the provider said retrying cannot help", () => {
    expect(providerFailureActions(failure({}))).toEqual(["retry"]);
    expect(
      providerFailureActions(failure({ code: "attachment_unsupported", retryable: false })),
    ).toEqual([]);
  });

  it("leads Botvis official insufficient-balance failures with top up, switch model, and retry", () => {
    const structured = failure({
      code: ORCHESTRATION_V2_BOTVIS_INSUFFICIENT_BALANCE_FAILURE_CODE,
      retryable: true,
    });
    expect(isBotvisInsufficientBalanceFailure(structured)).toBe(true);
    expect(providerFailureActions(structured)).toEqual(["top_up_credits", "switch_model", "retry"]);

    const legacyGatewayFailure = failure({
      message:
        "Codex reported an error: unexpected status 403 Forbidden: insufficient balance, url: https://tokenapi.youidian.com/v1/responses, request id: f8190af1. Send the message again.",
    });
    expect(isBotvisInsufficientBalanceFailure(legacyGatewayFailure)).toBe(true);
    expect(providerFailureActions(legacyGatewayFailure)).toEqual([
      "top_up_credits",
      "switch_model",
      "retry",
    ]);

    const botvisContextFailure = failure({
      message: "Credit balance is too low",
    });
    expect(
      isBotvisInsufficientBalanceFailure(botvisContextFailure, { isBotvisProvider: true }),
    ).toBe(true);
    expect(
      isBotvisInsufficientBalanceFailure(botvisContextFailure, { isBotvisProvider: false }),
    ).toBe(false);
    expect(providerFailureActions(botvisContextFailure, { isBotvisProvider: false })).toEqual([
      "retry",
    ]);
  });
});
