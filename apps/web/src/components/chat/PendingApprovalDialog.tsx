import {
  FULL_ACCESS_OVERRIDE_QUESTION,
  fullAccessOverrideExplanation,
} from "@t3tools/client-runtime/state/thread-requests";
import {
  type ProviderApprovalDecision,
  type ProviderApprovalOption,
  type RuntimeRequestId,
} from "@t3tools/contracts";
import { msg, T, useGT, useMessages } from "gt-react";
import { ShieldAlertIcon, TriangleAlertIcon } from "lucide-react";
import { memo } from "react";
import { type PendingApproval } from "../../session-logic";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogAction,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { ToolActivityIconView, type WorkEntryIconName } from "./TimelineToolActivityIcon";

const APPROVAL_KIND_META = {
  command: {
    icon: "terminal",
    label: msg("Command approval"),
    detailLabel: msg("Command", { $context: "noun, shell command awaiting approval" }),
  },
  "file-change": {
    icon: "square-pen",
    label: msg("File change approval"),
    detailLabel: msg("File change"),
  },
  "file-read": {
    icon: "eye",
    label: msg("File read approval"),
    detailLabel: msg("File to read"),
  },
  permission: {
    icon: "wrench",
    label: msg("App permission approval"),
    detailLabel: msg("Permission request"),
  },
  "mcp-elicitation": {
    icon: "hammer",
    label: msg("App access approval"),
    detailLabel: msg("App access request"),
  },
} satisfies Record<
  PendingApproval["requestKind"],
  { icon: WorkEntryIconName; label: string; detailLabel: string }
>;

const DEFAULT_DIALOG_OPTIONS: ReadonlyArray<ProviderApprovalOption> = [
  {
    decision: "cancel",
    label: msg("Cancel", { $context: "verb, response to an approval request" }),
  },
  {
    decision: "decline",
    label: msg("Decline", { $context: "verb, response to an approval request" }),
  },
  { decision: "acceptForSession", label: msg("Always allow this session") },
  {
    decision: "accept",
    label: msg("Approve", { $context: "verb, response to an approval request" }),
  },
];

export interface PendingApprovalDialogProps {
  readonly approval: PendingApproval | null;
  readonly open: boolean;
  readonly totalPendingCount: number;
  readonly isResponding: boolean;
  readonly canOperateThread: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onRespondToApproval: (
    requestId: RuntimeRequestId,
    decision: ProviderApprovalDecision,
  ) => Promise<unknown>;
}

export const PendingApprovalDialog = memo(function PendingApprovalDialog({
  approval,
  open,
  totalPendingCount,
  isResponding,
  canOperateThread,
  onOpenChange,
  onRespondToApproval,
}: PendingApprovalDialogProps) {
  const gt = useGT();
  const m = useMessages();

  if (!approval) return null;

  const meta = APPROVAL_KIND_META[approval.requestKind];
  const canRespond = approval.responseCapability === "live" && canOperateThread;
  const options = approval.options ?? DEFAULT_DIALOG_OPTIONS;
  const optionLabel = (label: string) => (options === DEFAULT_DIALOG_OPTIONS ? m(label) : label);

  const acceptOption = options.find((opt) => opt.decision === "accept") ?? null;
  const declineOption = options.find((opt) => opt.decision === "decline") ?? null;
  const sessionOption = options.find((opt) => opt.decision === "acceptForSession") ?? null;
  const extraOptions = options.filter(
    (opt) =>
      opt.decision !== "accept" &&
      opt.decision !== "decline" &&
      opt.decision !== "acceptForSession",
  );

  const respond = (decision: ProviderApprovalDecision) => {
    if (!canRespond || isResponding) return;
    void onRespondToApproval(approval.requestId, decision);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup className="max-w-xl" data-testid="pending-approval-dialog">
        <DialogHeader>
          <div className="flex items-center gap-2.5">
            <span className="inline-flex size-9 shrink-0 items-center justify-center rounded-xl bg-warning-surface text-warning-foreground ring-1 ring-inset ring-warning/30">
              <ShieldAlertIcon aria-hidden="true" className="size-5" />
            </span>
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <DialogTitle>{m(meta.label)}</DialogTitle>
                <span className="inline-flex items-center rounded-full bg-warning-surface px-2 py-0.5 text-2xs font-medium text-warning-foreground ring-1 ring-inset ring-warning/30">
                  <T>Waiting for approval</T>
                </span>
                {totalPendingCount > 1 ? (
                  <span className="font-mono text-xs tabular-nums text-muted-foreground">
                    1 / {totalPendingCount}
                  </span>
                ) : null}
              </div>
              {approval.appName ? (
                <DialogDescription className="mt-0.5">
                  <span className="font-medium text-foreground">{approval.appName}</span>
                </DialogDescription>
              ) : null}
            </div>
          </div>
        </DialogHeader>

        <DialogPanel>
          {approval.reason ? (
            <div className="rounded-lg border border-border/80 bg-muted/40 px-3 py-2 text-xs leading-relaxed text-foreground select-text wrap-anywhere">
              {approval.reason}
            </div>
          ) : null}

          <div className="space-y-1.5">
            <div className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
              <ToolActivityIconView
                icon={undefined}
                fallbackName={meta.icon}
                className="size-3.5 shrink-0"
                muted
              />
              <span>{m(meta.detailLabel)}</span>
            </div>
            <pre
              aria-label={m(meta.detailLabel)}
              data-approval-detail="complete"
              className="max-h-64 overflow-auto rounded-xl border border-border bg-muted/60 p-3.5 font-mono text-xs leading-5 whitespace-pre-wrap text-foreground select-text wrap-anywhere [scrollbar-width:thin]"
            >
              {approval.detail || m(meta.label)}
            </pre>
          </div>

          {approval.fullAccessOverride ? (
            <div className="rounded-lg border border-warning/30 bg-warning-surface px-3 py-2 text-xs text-warning-foreground">
              <div className="font-medium">{m(FULL_ACCESS_OVERRIDE_QUESTION)}</div>
              <div className="mt-0.5 opacity-90">
                {fullAccessOverrideExplanation(approval.fullAccessOverride, m)}
              </div>
            </div>
          ) : null}

          {approval.responseCapability !== "live" ? (
            <div className="rounded-lg border border-warning/30 bg-warning-surface px-3 py-2 text-xs text-warning-foreground">
              <T>Provider process is gone. Interrupt or restart the run to respond.</T>
            </div>
          ) : null}
        </DialogPanel>

        <DialogFooter className="flex-wrap items-center justify-between">
          <div className="flex items-center gap-1.5">
            {extraOptions.length > 0 ? (
              <Menu>
                <MenuTrigger
                  disabled={!canRespond || isResponding}
                  render={
                    <Button size="sm" variant="ghost" aria-label={gt("More approval options")} />
                  }
                >
                  {gt("More", { $context: "button that opens more approval options" })}
                </MenuTrigger>
                <MenuPopup side="top" align="start" width="content">
                  {extraOptions.map((option) => (
                    <MenuItem
                      key={option.decision}
                      disabled={!canRespond || isResponding}
                      aria-description={option.warning}
                      onClick={() => respond(option.decision)}
                    >
                      {option.warning ? (
                        <TriangleAlertIcon className="size-3 text-warning" />
                      ) : null}
                      <span className="min-w-0 whitespace-normal wrap-break-word">
                        {optionLabel(option.label)}
                      </span>
                    </MenuItem>
                  ))}
                </MenuPopup>
              </Menu>
            ) : null}
          </div>

          <div className="flex flex-wrap items-center justify-end gap-2">
            {declineOption ? (
              <Button
                size="sm"
                variant="destructive-outline"
                disabled={!canRespond || isResponding}
                aria-description={declineOption.warning}
                onClick={() => respond(declineOption.decision)}
                data-testid="pending-approval-dialog-decline"
              >
                {declineOption.warning ? <TriangleAlertIcon className="size-3.5 shrink-0" /> : null}
                <span>{optionLabel(declineOption.label)}</span>
              </Button>
            ) : null}

            {sessionOption ? (
              <Button
                size="sm"
                variant="outline"
                disabled={!canRespond || isResponding}
                aria-description={sessionOption.warning}
                onClick={() => respond(sessionOption.decision)}
                data-testid="pending-approval-dialog-allow-session"
              >
                {sessionOption.warning ? <TriangleAlertIcon className="size-3.5 shrink-0" /> : null}
                <span>{optionLabel(sessionOption.label)}</span>
              </Button>
            ) : null}

            {acceptOption ? (
              <DialogAction
                size="sm"
                variant="default"
                disabled={!canRespond || isResponding}
                aria-description={acceptOption.warning}
                onClick={() => respond(acceptOption.decision)}
                data-testid="pending-approval-dialog-accept"
              >
                {acceptOption.warning ? <TriangleAlertIcon className="size-3.5 shrink-0" /> : null}
                <span>{optionLabel(acceptOption.label)}</span>
              </DialogAction>
            ) : null}
          </div>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
});
