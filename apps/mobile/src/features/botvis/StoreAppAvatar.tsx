import {
  resolveStoreAppUpdate,
  storeAppSummary,
  isStoreAppListing,
  type StoreAppRef,
} from "@t3tools/client-runtime/bot-store";
import type { EnvironmentId } from "@t3tools/contracts";
import { useGT } from "gt-react-native";
import { useEffect, useState } from "react";
import { Pressable, View } from "react-native";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { BotStoreDetailSheet } from "./BotStoreDetailSheet";
import { botvisMobileApi } from "./api";
import { BotvisMobileBotAvatar, type BotvisMobileBotAvatarProps } from "./BotvisMobileBotAvatar";

type StoreAvatarProps = BotvisMobileBotAvatarProps & {
  environmentId: EnvironmentId;
  app: StoreAppRef | undefined;
  name: string;
};

export function StoreAppDetailsSheet({
  app,
  name,
  environmentId,
  onClose,
  onTriggerUpdate,
  updating = false,
}: {
  app: StoreAppRef;
  name: string;
  environmentId: EnvironmentId;
  onClose: () => void;
  onTriggerUpdate?: (() => void | Promise<void>) | undefined;
  updating?: boolean | undefined;
}) {
  const gt = useGT();
  const [detail, setDetail] = useState<Awaited<
    ReturnType<typeof botvisMobileApi.getCloudBotStoreListing>
  > | null>();
  const id = app.listingId || app.slug;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- check the current store listing only while the app sheet is mounted
  useEffect(() => {
    if (detail !== undefined) return;
    let active = true;
    void botvisMobileApi.getCloudBotStoreListing(environmentId, id).then(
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
  }, [environmentId, id, detail]);
  const listing = detail?.listing && isStoreAppListing(app, detail.listing) ? detail.listing : null;
  const summary = storeAppSummary(app, name, detail === undefined ? undefined : listing, gt);
  const hasUpdate = resolveStoreAppUpdate(app, listing) === "available";
  return (
    <BotStoreDetailSheet
      visible
      environmentId={environmentId}
      cloudListing={listing}
      hasUpdate={hasUpdate}
      updating={updating}
      onTriggerUpdate={onTriggerUpdate}
      onClose={onClose}
      chatDetails={{
        summary,
        versions: detail?.versions ?? [],
        fallback: (
          <View className="items-center gap-3 p-6">
            <Text textRole="headline" className="font-t3-bold text-foreground">
              {summary.title}
            </Text>
            <Text className="tabular-nums text-foreground">
              {summary.versionLabel} {summary.version}
            </Text>
            <Text accessibilityLiveRegion="polite" className="text-foreground-muted">
              {summary.status}
            </Text>
            {detail !== undefined ? (
              <Button label={gt("Retry")} onPress={() => setDetail(undefined)} />
            ) : null}
          </View>
        ),
      }}
    />
  );
}

export function StoreAppAvatar({ app, name, environmentId, ...props }: StoreAvatarProps) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const avatar = <BotvisMobileBotAvatar {...props} />;
  if (!app) return avatar;
  return (
    <>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={gt("App info")}
        onPress={() => setOpen(true)}
        className="min-h-11 min-w-11 shrink-0 items-center justify-center active:opacity-70"
      >
        {avatar}
      </Pressable>
      {open ? (
        <StoreAppDetailsSheet
          key={`${environmentId}:${props.botId}:${app.listingId || app.slug}:${app.version}`}
          app={app}
          name={name}
          environmentId={environmentId}
          onClose={() => setOpen(false)}
        />
      ) : null}
    </>
  );
}
