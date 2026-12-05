import { ShieldAlertIcon } from "lucide-react";
import { memo, useMemo, useState } from "react";

import { ChildThreadApprovals } from "~/components/chat/ChildThreadApprovals";
import { ComposerPendingApprovalActions } from "~/components/chat/ComposerPendingApprovalActions";
import { Badge } from "~/components/ui/badge";
import type { PendingApproval } from "~/session-logic";
import { useEnvironmentScope } from "~/state/session";
import {
  AuthOrchestrationOperateScope,
  threadEnvironment,
  useEnvironmentThreadPendingApprovals,
  type EnvironmentId,
  type ScopedThreadRef,
  type ThreadId,
} from "~/state/threads";
import { useAtomCommand } from "~/state/use-atom-command";

function requestKindLabel(
  kind: PendingApproval["requestKind"],
  t: (en: string, zh: string) => string,
): string {
  switch (kind) {
    case "command":
      return t("Command", "命令执行");
    case "file-read":
      return t("File read", "读取文件");
    case "file-change":
      return t("File change", "修改文件");
    case "mcp-elicitation":
      return t("MCP tool", "MCP 工具");
    case "permission":
      return t("Permission", "权限请求");
    default:
      return t("Tool action", "工具操作");
  }
}

const HostApprovalCard = memo(function HostApprovalCard(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly approval: PendingApproval;
  readonly t: (en: string, zh: string) => string;
}) {
  const { environmentId, threadId, approval, t } = props;
  const canRespond = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const respond = useAtomCommand(threadEnvironment.respondToApproval, {
    failureToast: t("Failed to submit approval decision.", "提交审批结果失败。"),
  });
  const [responding, setResponding] = useState(false);

  return (
    <section
      aria-label={t("Tool approval required", "需要审批工具执行")}
      className="rounded-xl border border-warning/40 bg-popover px-3.5 py-3 text-xs shadow-sm"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 font-medium text-foreground">
          <ShieldAlertIcon className="size-3.5 shrink-0 text-warning" />
          <span>{t("Tool approval required", "需要审批工具执行")}</span>
          <Badge variant="outline" size="sm">
            {requestKindLabel(approval.requestKind, t)}
          </Badge>
        </div>
        {approval.appName ? (
          <span className="text-[11px] text-muted-foreground">{approval.appName}</span>
        ) : null}
      </div>

      <pre className="mt-2 max-h-36 overflow-auto rounded-md border border-border bg-muted/40 px-2.5 py-2 font-mono text-[11px] whitespace-pre-wrap break-words text-foreground">
        {approval.detail || approval.requestKind}
      </pre>

      {approval.reason ? (
        <p className="mt-2 text-muted-foreground">{approval.reason}</p>
      ) : null}

      {approval.responseCapability !== "live" ? (
        <p className="mt-2 text-warning">
          {t(
            "Provider process is no longer live. Retry or send a new message to continue.",
            "提供方进程已结束，请重试或发送新消息继续。",
          )}
        </p>
      ) : null}

      <div className="mt-2.5 flex flex-wrap items-center gap-2">
        <ComposerPendingApprovalActions
          presentation="composer"
          requestId={approval.requestId}
          isResponding={responding}
          canRespond={approval.responseCapability === "live"}
          disabled={!canRespond}
          options={approval.options}
          onRespondToApproval={async (requestId, decision) => {
            if (!canRespond || responding) return;
            setResponding(true);
            try {
              return await respond({
                environmentId,
                input: { threadId, requestId, decision },
              });
            } finally {
              setResponding(false);
            }
          }}
        />
      </div>
    </section>
  );
});

export const BotHostApprovalsPanel = memo(function BotHostApprovalsPanel(props: {
  readonly environmentId: EnvironmentId | null;
  readonly threadId: ThreadId | null;
  readonly t: (en: string, zh: string) => string;
}) {
  const { environmentId, threadId, t } = props;
  const threadRef: ScopedThreadRef | null = useMemo(
    () => (environmentId && threadId ? { environmentId, threadId } : null),
    [environmentId, threadId],
  );
  const approvals = useEnvironmentThreadPendingApprovals(environmentId, threadId);

  if (!threadRef) return null;

  return (
    <>
      {approvals.length > 0 ? (
        <div className="flex max-h-72 flex-col gap-2 overflow-auto">
          {approvals.map((approval) => (
            <HostApprovalCard
              key={approval.requestId}
              environmentId={threadRef.environmentId}
              threadId={threadRef.threadId}
              approval={approval}
              t={t}
            />
          ))}
        </div>
      ) : null}
      <ChildThreadApprovals threadRef={threadRef} />
    </>
  );
});
