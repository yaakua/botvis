import { runAtomCommand, squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import {
  AuthOrchestrationOperateScope,
  MessageId,
  type EnvironmentId,
  type ModelSelection,
  type RunId,
  type ServerConfig,
  type ThreadId,
} from "@t3tools/contracts";
import {
  ACCOUNT_SWITCH_CONTINUATION_PROMPT,
  isUsageLimitBlockedThread,
  shouldAutoContinueAfterUsageLimitSelectionChange,
} from "@t3tools/shared/providerAccountSwitch";

import { scopedThreadKey } from "../lib/scopedEntities";
import { uuidv4 } from "../lib/uuid";
import * as Dialog from "../components/ui/Dialog";
import { msg } from "gt-react-native";
import { m } from "../i18n/messages";
import { appAtomRegistry } from "./atom-registry";
import { readEnvironmentScope } from "./session";
import { environmentThreadDetails, environmentThreadShells, threadEnvironment } from "./threads";
import {
  releaseComposerDraftModelSelection,
  updateComposerDraftSettings,
} from "./use-composer-drafts";

const autoContinuingLimitRunIds = new Set<RunId>();

export interface SelectThreadModelOptions {
  readonly usageLimitRecovery?: {
    readonly serverConfig: ServerConfig | null | undefined;
    readonly canSwitchProvider: boolean;
    readonly hasDraftContent: boolean;
    readonly ignoreDraftContent?: boolean;
  };
}

/** Sets an existing thread's pick on the thread, so any next turn runs on it. */
export function selectThreadModel(
  ref: { readonly environmentId: EnvironmentId; readonly threadId: ThreadId },
  value: ModelSelection,
  options?: SelectThreadModelOptions,
): void {
  const threadKey = scopedThreadKey(ref.environmentId, ref.threadId);
  // Its own object, so an older reply for an equal pick cannot release this one.
  const modelSelection = { ...value };
  updateComposerDraftSettings(threadKey, { modelSelection });
  const thread = appAtomRegistry.get(environmentThreadShells.threadShellAtom(ref));
  const canOperate = readEnvironmentScope(ref.environmentId, AuthOrchestrationOperateScope);
  if (!thread || !canOperate) {
    return;
  }

  const recovery = options?.usageLimitRecovery;
  const latestRunId = thread.latestRun?.runId;
  if (recovery && latestRunId) {
    const pendingRequests = appAtomRegistry.get(environmentThreadDetails.pendingRequestsAtom(ref));
    const hasPendingRequest =
      (pendingRequests?.approvals.length ?? 0) > 0 || (pendingRequests?.userInputs.length ?? 0) > 0;
    const threadBlocked = isUsageLimitBlockedThread({
      status: thread.runtime?.status,
      lastErrorClass: thread.runtime?.lastErrorClass,
      lastErrorCode: thread.runtime?.lastErrorCode,
      latestRunId,
      settledOverride: thread.settledOverride,
      archivedAt: thread.archivedAt,
      hasPendingRequest,
    });
    const shouldContinue =
      (recovery.ignoreDraftContent === true || !recovery.hasDraftContent) &&
      !autoContinuingLimitRunIds.has(latestRunId) &&
      shouldAutoContinueAfterUsageLimitSelectionChange({
        threadBlocked,
        canContinue: recovery.canSwitchProvider,
        rateLimitedSelection: thread.modelSelection,
        nextSelection: modelSelection,
        providers: recovery.serverConfig?.providers ?? [],
        now: Date.now(),
        settings: recovery.serverConfig?.settings,
        projectId: thread.projectId,
      });
    if (shouldContinue) {
      autoContinuingLimitRunIds.add(latestRunId);
      // Omit manualContinuationOfRunId so ACP providers start a fresh session with context handoff.
      void runAtomCommand(
        appAtomRegistry,
        threadEnvironment.startTurn,
        {
          environmentId: ref.environmentId,
          input: {
            creationSource: "mobile",
            threadId: ref.threadId,
            modelSelection,
            message: {
              messageId: MessageId.make(uuidv4()),
              role: "user",
              text: ACCOUNT_SWITCH_CONTINUATION_PROMPT,
              attachments: [],
            },
            runtimeMode: thread.runtimeMode,
            interactionMode: thread.interactionMode,
            dispatchMode: "start",
          },
        },
        { label: "switch account and continue", reportFailure: false, reportDefect: true },
      ).then((result) => {
        if (result._tag === "Failure") {
          autoContinuingLimitRunIds.delete(latestRunId);
          const error = squashAtomCommandFailure(result);
          Dialog.alert(
            m(msg("Could not switch account")),
            errorDisplayMessage(error, m) ?? m(msg("Try again.")),
          );
        }
      });
      return;
    }
  }

  // Another instance replaces the live session, which may hold an open question; that pick
  // still waits for a sent message.
  if (thread.modelSelection.instanceId !== modelSelection.instanceId) {
    return;
  }
  void runAtomCommand(
    appAtomRegistry,
    threadEnvironment.setModelSelection,
    { environmentId: ref.environmentId, input: { threadId: ref.threadId, modelSelection } },
    { label: "change model", reportFailure: true, reportDefect: true },
  ).then((result) => {
    // Released on the reply, so a later change from another client shows.
    if (result._tag === "Success") {
      releaseComposerDraftModelSelection(threadKey, modelSelection);
    } else {
      const error = squashAtomCommandFailure(result);
      Dialog.alert(
        m(msg("Could not apply model selection")),
        m(
          msg("This model pick was not saved. {detail}", {
            detail: errorDisplayMessage(error, m) ?? m(msg("Try again.")),
          }),
        ),
      );
    }
  });
}
