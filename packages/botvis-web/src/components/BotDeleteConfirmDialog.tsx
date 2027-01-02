import { useGT, useMessages } from "gt-react";
import { MinusCircleIcon, ShieldCheckIcon } from "lucide-react";

import {
  buildBotDeleteConfirmationCopy,
  type BotDeleteConfirmationTarget,
} from "@t3tools/client-runtime/bot-source";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "~/components/ui/alert-dialog";
import { Button } from "~/components/ui/button";

export interface BotDeleteConfirmDialogProps {
  readonly bot: BotDeleteConfirmationTarget | null;
  readonly deleting: boolean;
  readonly error?: string | null | undefined;
  readonly onClose: () => void;
  readonly onConfirm: () => void;
}

export function BotDeleteConfirmDialog({
  bot,
  deleting,
  error,
  onClose,
  onConfirm,
}: BotDeleteConfirmDialogProps) {
  const gt = useGT();
  const m = useMessages();
  const copy = buildBotDeleteConfirmationCopy(bot, m);

  return (
    <AlertDialog
      open={bot !== null}
      onOpenChange={(open) => {
        if (!open && !deleting) {
          onClose();
        }
      }}
    >
      <AlertDialogPopup>
        <AlertDialogHeader>
          <AlertDialogTitle>{copy.title}</AlertDialogTitle>
          <AlertDialogDescription>{copy.description}</AlertDialogDescription>
        </AlertDialogHeader>

        {copy.isStoreApp ? (
          <div className="space-y-2.5 px-6 pb-4 text-xs">
            <div className="space-y-1.5 rounded-lg border border-destructive/20 bg-destructive/5 p-3">
              <div className="flex items-center gap-1.5 font-medium text-foreground">
                <MinusCircleIcon className="size-3.5 shrink-0 text-destructive" />
                <span>{copy.willRemoveTitle}</span>
              </div>
              <ul className="list-disc space-y-1 pl-5 text-muted-foreground">
                {copy.willRemoveItems.map((item) => (
                  <li key={item}>{item}</li>
                ))}
              </ul>
            </div>

            <div className="space-y-1.5 rounded-lg border border-emerald-500/25 bg-emerald-500/5 p-3">
              <div className="flex items-center gap-1.5 font-medium text-foreground">
                <ShieldCheckIcon className="size-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
                <span>{copy.willKeepTitle}</span>
              </div>
              <ul className="list-disc space-y-1 pl-5 text-muted-foreground">
                {copy.willKeepItems.map((item) => (
                  <li key={item}>{item}</li>
                ))}
              </ul>
            </div>
          </div>
        ) : null}

        {error ? (
          <div className="px-6 pb-3 text-xs text-destructive-foreground">{error}</div>
        ) : null}

        <AlertDialogFooter>
          <AlertDialogClose render={<Button variant="outline" size="sm" disabled={deleting} />}>
            {gt("Cancel")}
          </AlertDialogClose>
          <Button variant="destructive" size="sm" disabled={deleting} onClick={onConfirm}>
            {deleting ? copy.pendingLabel : copy.confirmLabel}
          </Button>
        </AlertDialogFooter>
      </AlertDialogPopup>
    </AlertDialog>
  );
}
