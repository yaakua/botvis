import { useBotvisApi, useBotvisEnvironmentId } from "@botvis/web";
import {
  getStoreUpdateCount,
  refreshStoreUpdates,
  subscribeStoreUpdates,
} from "@t3tools/client-runtime/bot-store";
import { useGT } from "gt-react";
import { StoreIcon, ZapIcon } from "lucide-react";
import { useEffect, useSyncExternalStore } from "react";
import { subscribeDocumentReturn } from "~/lib/documentActivity";

export function BotStoreIcon() {
  const gt = useGT();
  const id = useBotvisEnvironmentId();
  const api = useBotvisApi(id);
  const count = useSyncExternalStore(subscribeStoreUpdates, () => getStoreUpdateCount(id));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- refresh installed versions when the client returns to the foreground
  useEffect(() => {
    if (!id) return;
    const refresh = () => {
      void refreshStoreUpdates(id, () =>
        Promise.all([api.listCloudBotStoreListings(), api.listInstalledBotPacks()]),
      );
    };
    refresh();
    return subscribeDocumentReturn(refresh);
  }, [id, api]);

  return (
    <span className="relative inline-flex size-4 shrink-0">
      <StoreIcon aria-hidden className="size-4" />
      <ZapIcon
        aria-hidden
        className="absolute -right-1 -bottom-1 size-3 fill-warning text-warning-foreground"
      />
      {count > 0 && (
        <span className="absolute -top-2 -right-2 flex h-3.5 min-w-3.5 items-center justify-center rounded-full bg-destructive px-0.5 text-4xs font-bold text-white ring-1 ring-sidebar">
          <span className="sr-only">{gt("Update available")} </span>
          {count > 9 ? "9+" : count}
        </span>
      )}
    </span>
  );
}
