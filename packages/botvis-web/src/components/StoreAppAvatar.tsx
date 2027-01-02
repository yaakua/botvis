import { lazy, Suspense, useEffect, useState } from "react";
import { useGT } from "gt-react";
import {
  isStoreAppListing,
  resolveStoreAppUpdate,
  storeAppSummary,
  type StoreAppRef,
} from "@t3tools/client-runtime/bot-store";
import { Button } from "~/components/ui/button";
import { Dialog, DialogTrigger, DialogPopup, DialogTitle } from "~/components/ui/dialog";
import { useBotvisApi } from "../context/BotvisContext.tsx";
import { useBotvisLocale } from "../i18n.ts";
import { cloudListingToBotTemplate } from "../views/botStoreCatalog.logic.ts";
import { BotvisBotAvatar, type BotvisBotAvatarProps } from "./BotvisBotAvatar.tsx";

const DetailPage = lazy(async () => ({
  default: (await import("../views/BotStoreDetailPageView.tsx")).BotStoreDetailPageView,
}));

interface StoreAppDetailsUpdateProps {
  readonly onUpdate?: (() => void | Promise<void>) | undefined;
  readonly updating?: boolean | undefined;
  readonly updateNotice?: string | null | undefined;
  readonly updateError?: string | null | undefined;
}

function StoreAppDetails({
  app,
  name,
  onUpdate,
  updating = false,
  updateNotice = null,
  updateError = null,
}: { app: StoreAppRef; name: string } & StoreAppDetailsUpdateProps) {
  const gt = useGT();
  const api = useBotvisApi();
  const locale = useBotvisLocale();
  const [detail, setDetail] = useState<Awaited<
    ReturnType<typeof api.getCloudBotStoreListing>
  > | null>();
  const id = app.listingId || app.slug;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fetch the listing and history only while the detail page is open
  useEffect(() => {
    if (detail !== undefined) return;
    let active = true;
    void api.getCloudBotStoreListing(id).then(
      (result) => {
        if (active) setDetail(result);
      },
      () => {
        if (active) setDetail(null);
      },
    );
    return () => {
      active = false;
    };
  }, [api, id, detail]);
  const listing = detail?.listing && isStoreAppListing(app, detail.listing) ? detail.listing : null;
  const summary = storeAppSummary(app, name, detail === undefined ? undefined : listing, gt);
  const hasUpdate = resolveStoreAppUpdate(app, listing) === "available";
  const fallback = (
    <div className="flex flex-col items-center gap-3 p-6 text-sm">
      <span className="font-medium">{summary.title}</span>
      <span className="tabular-nums">
        {summary.versionLabel} {summary.version}
      </span>
      <p role="status" className="text-muted-foreground">
        {summary.status}
      </p>
      {detail !== undefined && !listing ? (
        <Button size="sm" variant="outline" onClick={() => setDetail(undefined)}>
          {gt("Retry")}
        </Button>
      ) : null}
    </div>
  );
  return (
    <>
      <div className="border-b border-border/60 px-6 py-3">
        <DialogTitle>{gt("App info")}</DialogTitle>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
        {listing && detail ? (
          <Suspense fallback={fallback}>
            <DetailPage
              template={cloudListingToBotTemplate(listing, locale)}
              cloudListing={listing}
              hasUpdate={hasUpdate}
              updating={updating}
              updateNotice={updateNotice}
              updateError={updateError}
              onUpdate={onUpdate}
              chatDetails={{ summary, versions: detail.versions ?? [] }}
            />
          </Suspense>
        ) : (
          fallback
        )}
      </div>
    </>
  );
}

export function StoreAppDetailsDialog({
  open,
  onOpenChange,
  app,
  name,
  botId,
  onUpdate,
  updating,
  updateNotice,
  updateError,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly app: StoreAppRef;
  readonly name: string;
  readonly botId: string;
} & StoreAppDetailsUpdateProps) {
  return (
    <Dialog
      key={`${botId}:${app.listingId || app.slug}:${app.version}`}
      open={open}
      onOpenChange={onOpenChange}
    >
      <DialogPopup className="h-[min(90dvh,960px)] max-w-6xl">
        {open ? (
          <StoreAppDetails
            app={app}
            name={name}
            onUpdate={onUpdate}
            updating={updating}
            updateNotice={updateNotice}
            updateError={updateError}
          />
        ) : null}
      </DialogPopup>
    </Dialog>
  );
}

export function StoreAppAvatar({
  app,
  name,
  ...props
}: BotvisBotAvatarProps & { app: StoreAppRef | undefined; name: string }) {
  const gt = useGT();
  const avatar = <BotvisBotAvatar {...props} />;
  if (!app) return avatar;
  return (
    <Dialog key={`${props.botId}:${app.listingId || app.slug}:${app.version}`}>
      <DialogTrigger
        aria-label={gt("App info")}
        title={gt("App info")}
        className="inline-flex shrink-0 cursor-pointer items-center justify-center rounded-lg hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:min-h-11 pointer-coarse:min-w-11 [-webkit-app-region:no-drag]"
      >
        {avatar}
      </DialogTrigger>
      <DialogPopup className="h-[min(90dvh,960px)] max-w-6xl">
        <StoreAppDetails app={app} name={name} />
      </DialogPopup>
    </Dialog>
  );
}
