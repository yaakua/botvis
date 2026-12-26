import {
  openBotvisAppDiagnosticModal,
  openBotvisCreditTopupModal,
  useBotvisApi,
} from "@botvis/web";
import { useNavigate } from "@tanstack/react-router";
import {
  type EnvironmentId,
  ORCHESTRATION_V2_BOTVIS_INSUFFICIENT_BALANCE_FAILURE_CODE,
  type OrchestrationV2ProviderFailureClass,
  type ThreadId,
} from "@t3tools/contracts";
import { isBotvisInsufficientBalanceFailure } from "@t3tools/client-runtime/state/turn-item-presentation";
import {
  CHATGPT_USAGE_LIMIT_CODE,
  CHATGPT_WORKSPACE_ADMIN_REQUEST,
  CHATGPT_WORKSPACE_USAGE_LIMIT_CODE,
} from "@t3tools/shared/usageLimits";
import { msg, T, useGT } from "gt-react";
import { memo, useEffect, useState } from "react";
import { m } from "../../i18n/messages";
import { writeTextToClipboard } from "../../hooks/useCopyToClipboard";
import { Alert, AlertAction, AlertDescription } from "../ui/alert";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";
import { CircleAlertIcon, CoinsIcon, XIcon } from "lucide-react";
import { OpenAI } from "../Icons";
import { ChatGptUsageButton } from "../settings/ChatGptUsageButton";
import { ExpandableText } from "../settings/ExpandableText";

export function copyAdminRequest() {
  void writeTextToClipboard(CHATGPT_WORKSPACE_ADMIN_REQUEST, {
    target: "admin request",
    unavailableMessage: msg("Clipboard API is unavailable while copying admin request."),
    failureMessage: msg("Failed to copy admin request to the clipboard."),
  }).then(
    () =>
      toastManager.add({
        type: "success",
        title: m(msg("Request copied")),
        description: m(msg("Send it to your workspace admin.")),
      }),
    () => toastManager.add({ type: "error", title: m(msg("Could not copy the request")) }),
  );
}

export function getThreadErrorBannerMessage(error: string): string {
  let payload: unknown;
  try {
    payload = JSON.parse(error);
  } catch {
    return error;
  }
  if (typeof payload !== "object" || payload === null || !("error" in payload)) {
    return error;
  }
  const nestedError = payload.error;
  if (typeof nestedError !== "object" || nestedError === null || !("message" in nestedError)) {
    return error;
  }
  return typeof nestedError.message === "string" && nestedError.message.trim().length > 0
    ? nestedError.message
    : error;
}

export function getThreadErrorBannerKey(
  threadKey: string,
  error: string | null,
  source: string | null = null,
): string | null {
  return error === null ? null : `${threadKey}\u0000${source ?? ""}\u0000${error}`;
}

export function shouldShowThreadErrorBanner(
  threadKey: string,
  error: string | null,
  isDismissed: boolean,
): boolean {
  return getThreadErrorBannerKey(threadKey, error) !== null && !isDismissed;
}

const sessionDismissedThreadErrorBannerKeys = new Set<string>();

export function dismissThreadErrorBannerForSession(bannerKey: string | null): void {
  if (bannerKey !== null) {
    sessionDismissedThreadErrorBannerKeys.add(bannerKey);
  }
}

export function isThreadErrorBannerDismissedForSession(bannerKey: string | null): boolean {
  return bannerKey !== null && sessionDismissedThreadErrorBannerKeys.has(bannerKey);
}

export const ThreadErrorBanner = memo(function ThreadErrorBanner({
  environmentId,
  threadId,
  error,
  onDismiss,
  errorClass,
  errorCode,
}: {
  environmentId?: EnvironmentId;
  threadId?: ThreadId;
  error: string | null;
  errorClass?: OrchestrationV2ProviderFailureClass | null;
  errorCode?: string | null;
  onDismiss?: () => void;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const botvisApi = useBotvisApi(environmentId ?? null);
  const [incidentProbe, setIncidentProbe] = useState<{
    readonly key: string;
    readonly canReport: boolean;
  } | null>(null);

  const workspaceLimit = errorCode === CHATGPT_WORKSPACE_USAGE_LIMIT_CODE;
  const chatGptLimit = workspaceLimit || errorCode === CHATGPT_USAGE_LIMIT_CODE;
  const botvisInsufficientBalance =
    errorCode === ORCHESTRATION_V2_BOTVIS_INSUFFICIENT_BALANCE_FAILURE_CODE ||
    isBotvisInsufficientBalanceFailure({
      class: errorClass ?? "provider_error",
      message: error ?? "",
      code: errorCode ?? null,
      retryable: true,
    });
  const probeKey =
    error && threadId && !chatGptLimit && !botvisInsufficientBalance
      ? `${threadId}\u0000${error}`
      : null;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- probes whether the failed thread belongs to a store AI app
  useEffect(() => {
    if (!probeKey || !threadId) return;
    let cancelled = false;
    void botvisApi
      .resolveBotStoreIncident({ threadId })
      .then((incident) => {
        if (!cancelled) {
          setIncidentProbe({ key: probeKey, canReport: incident.canReportToDeveloper });
        }
      })
      .catch(() => {
        if (!cancelled) {
          setIncidentProbe({ key: probeKey, canReport: false });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [botvisApi, probeKey, threadId]);

  const canReportToDeveloper =
    probeKey !== null && incidentProbe?.key === probeKey && incidentProbe.canReport;

  if (!error) return null;
  const variant =
    errorClass === "usage_limit" || chatGptLimit || botvisInsufficientBalance ? "warning" : "error";
  return (
    <div className="pointer-events-auto mx-auto w-fit max-w-[min(48rem,calc(100%-2rem))] pt-3">
      <Alert variant={variant} surface="glass" controlAlignment="first-line" data-variant={variant}>
        {chatGptLimit ? (
          <OpenAI className="size-4 text-foreground!" aria-hidden="true" />
        ) : botvisInsufficientBalance ? (
          <CoinsIcon className="size-4 text-warning-foreground" aria-hidden="true" />
        ) : (
          <CircleAlertIcon />
        )}
        <AlertDescription>
          {chatGptLimit ? (
            <div className="space-y-1">
              <p className="font-medium">
                <T>ChatGPT usage limit reached</T>
              </p>
              {workspaceLimit ? (
                <p>
                  {gt(
                    "You've reached your workspace's limit for using your ChatGPT plan in other apps. Copy a request to ask your workspace admin for increased usage limits.",
                  )}
                </p>
              ) : null}
            </div>
          ) : botvisInsufficientBalance ? (
            <div className="space-y-0.5">
              <p className="font-medium">
                <T>Botvis official credits balance is insufficient</T>
              </p>
              <p>
                {gt(
                  "Top up credits to continue using this official model, or switch to another model.",
                )}
              </p>
            </div>
          ) : (
            <ExpandableText text={error} collapsedText={getThreadErrorBannerMessage(error)} />
          )}
        </AlertDescription>
        <AlertAction>
          {workspaceLimit ? (
            <Button variant="default" size="sm" onClick={copyAdminRequest}>
              <T>Copy request for admin</T>
            </Button>
          ) : chatGptLimit ? (
            <ChatGptUsageButton variant="default" size="sm" />
          ) : botvisInsufficientBalance ? (
            <Button
              variant="default"
              size="sm"
              onClick={() => openBotvisCreditTopupModal({ reason: "insufficient_balance" })}
            >
              <CoinsIcon className="size-3.5" aria-hidden="true" />
              <T>Top up credits</T>
            </Button>
          ) : threadId && canReportToDeveloper ? (
            <Button
              variant="outline"
              size="sm"
              data-testid="thread-error-report-developer"
              onClick={() => openBotvisAppDiagnosticModal({ threadId })}
            >
              <T>Report to developer</T>
            </Button>
          ) : (
            <Button
              variant="ghost"
              size="sm"
              data-testid="thread-error-feedback-botvis"
              onClick={() => {
                void navigate({ to: "/$", params: { _splat: "feedback" } });
              }}
            >
              <T>Send feedback</T>
            </Button>
          )}
          {onDismiss ? (
            <Button
              variant="ghost"
              size="icon-xs"
              aria-label={gt("Dismiss error")}
              onClick={onDismiss}
            >
              <XIcon />
            </Button>
          ) : null}
        </AlertAction>
      </Alert>
    </div>
  );
});
