import { Dialog, DialogPopup } from "~/components/ui/dialog";

import { closeBotvisConnectorsModal, useBotvisStore } from "../context/BotvisContext.tsx";
import { BotvisConnectorsContent } from "../views/BotvisConnectorsView.tsx";

export function ConnectorsManagerModal() {
  const { connectorsModalOpen, connectorsModalOpenCount, connectorsModalOptions } =
    useBotvisStore();

  return (
    <Dialog
      open={connectorsModalOpen}
      onOpenChange={(open) => {
        if (!open) closeBotvisConnectorsModal();
      }}
    >
      <DialogPopup
        className="flex max-h-[88vh] w-[min(94vw,72rem)] max-w-6xl flex-col overflow-hidden p-0"
        data-testid="botvis-connectors-manager-modal"
      >
        <div className="min-h-0 flex-1 overflow-y-auto p-6">
          {connectorsModalOpen ? (
            <BotvisConnectorsContent
              key={connectorsModalOpenCount}
              embedded
              inModal
              unavailableServerNames={connectorsModalOptions?.unavailableServerNames}
              initialQuery={connectorsModalOptions?.initialQuery}
            />
          ) : null}
        </div>
      </DialogPopup>
    </Dialog>
  );
}
