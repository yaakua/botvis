import { hasBotStoreUpdate, subscribeStoreUpdates } from "@t3tools/client-runtime/bot-store";
import { useGT } from "gt-react";
import { ArrowUpIcon } from "lucide-react";
import { useSyncExternalStore } from "react";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { useBotvisEnvironmentId } from "../context/BotvisContext.tsx";
import { BotvisBrandCharacter } from "~/components/bot-character-configurable/BotvisBrandCharacter";
import { ConfigurableBotCharacter } from "~/components/bot-character-configurable/ConfigurableBotCharacter";
import { CustomBotCharacter } from "~/components/bot-character-configurable/CustomBotCharacter";
import type { BotCharacterState } from "~/components/bot-character-configurable/catalog";

import { isBotvisBrandAvatar, isCustomBotAvatar, resolveBotAppearance } from "../botAvatar.ts";

export interface BotvisBotAvatarProps {
  readonly avatar?: string | null | undefined;
  readonly botId: string;
  readonly state: BotCharacterState;
  readonly active?: boolean | undefined;
  readonly size: number;
  readonly className?: string | undefined;
  readonly decorative?: boolean | undefined;
  readonly label?: string | undefined;
  /** Render a top-right update indicator for AI Apps installed from the Store. */
  readonly storeApp?: boolean | undefined;
  readonly storeBadgeRingClassName?: string | undefined;
  /** Render a high-contrast bottom-right DEV badge for locally sideloaded developer builds. */
  readonly devApp?: boolean | undefined;
  readonly devBadgeLabel?: string | undefined;
}

function DevAppCornerBadge({
  size,
  label,
  ringClassName,
}: {
  readonly size: number;
  readonly label?: string | undefined;
  readonly ringClassName?: string | undefined;
}) {
  const isCompact = size < 26;
  const ring = ringClassName ?? "ring-background";
  if (isCompact) {
    const badgeSize = Math.round(Math.max(12, Math.min(14, size * 0.52)));
    return (
      <span
        data-botvis-dev-app-badge=""
        aria-hidden={label ? undefined : true}
        aria-label={label}
        style={{ width: badgeSize, height: badgeSize }}
        className={`pointer-events-none absolute -right-0.5 -bottom-0.5 inline-flex items-center justify-center rounded-full bg-amber-500 text-[8px] leading-none font-bold text-white ring-2 ${ring}`}
      >
        D
      </span>
    );
  }

  return (
    <span
      data-botvis-dev-app-badge=""
      aria-hidden={label ? undefined : true}
      aria-label={label}
      className={`pointer-events-none absolute -right-1 -bottom-0.5 inline-flex items-center justify-center rounded-full bg-amber-500 font-bold tracking-tight text-white shadow-xs ring-2 ${
        size >= 48
          ? "px-1.5 py-0.5 text-[10px] leading-none"
          : "px-1 py-[1px] text-[8.5px] leading-none"
      } ${ring}`}
    >
      DEV
    </span>
  );
}

export function StoreSourceLabel() {
  const gt = useGT();
  return (
    <span className="inline-flex max-w-full shrink-0 items-center rounded-md bg-foreground/[0.065] px-1.5 text-[11px] leading-4 font-medium text-foreground/70">
      <span className="truncate">{gt("From Store")}</span>
    </span>
  );
}

function StoreUpdateBadge({
  botId,
  size,
  ringClassName,
}: {
  readonly botId: string;
  readonly size: number;
  readonly ringClassName?: string | undefined;
}) {
  const id = useBotvisEnvironmentId();
  const gt = useGT();
  const available = useSyncExternalStore(
    subscribeStoreUpdates,
    () => hasBotStoreUpdate(id, botId),
    () => false,
  );
  if (!available) return null;
  const badgeSize = Math.round(Math.max(12, Math.min(20, size * 0.4)));
  const label = gt("Update available");
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <span
            role="img"
            aria-label={label}
            data-botvis-store-update=""
            style={{ width: badgeSize, height: badgeSize }}
            className={`absolute -top-0.5 -right-0.5 inline-flex items-center justify-center rounded-full bg-primary text-primary-foreground ring-1 ${ringClassName ?? "ring-background"}`}
          />
        }
      >
        <ArrowUpIcon aria-hidden size={badgeSize - 3} strokeWidth={3} />
      </TooltipTrigger>
      <TooltipPopup>{label}</TooltipPopup>
    </Tooltip>
  );
}

export function BotvisBotAvatar({
  avatar,
  botId,
  state,
  active,
  size,
  className,
  decorative = false,
  label,
  storeApp = false,
  storeBadgeRingClassName,
  devApp = false,
  devBadgeLabel,
}: BotvisBotAvatarProps) {
  const isBrand = isBotvisBrandAvatar(avatar, botId);
  const avatarNode = isCustomBotAvatar(avatar) ? (
    <CustomBotCharacter
      src={avatar}
      state={state}
      active={active}
      phaseSeed={botId}
      size={size}
      className={className}
      decorative={decorative}
      label={label}
    />
  ) : isBrand ? (
    <BotvisBrandCharacter
      state={state}
      active={active}
      phaseSeed={botId}
      size={size}
      className={className}
      decorative={decorative}
      label={label}
    />
  ) : (
    <ConfigurableBotCharacter
      appearance={resolveBotAppearance(avatar, botId)}
      state={state}
      active={active}
      phaseSeed={botId}
      size={size}
      decorative={decorative}
      {...(className !== undefined ? { className } : {})}
      {...(label !== undefined ? { label } : {})}
    />
  );

  const pixels = Number.isFinite(size) ? size : 40;
  const showDevBadge = devApp && !isBrand && pixels >= 18;
  const showStoreBadge = !showDevBadge && storeApp && !isBrand && pixels >= 22;
  if (!showDevBadge && !showStoreBadge) {
    return avatarNode;
  }

  return (
    <span className="relative inline-flex shrink-0 items-center justify-center">
      {avatarNode}
      {showDevBadge ? (
        <DevAppCornerBadge
          size={pixels}
          label={devBadgeLabel}
          ringClassName={storeBadgeRingClassName}
        />
      ) : (
        <StoreUpdateBadge size={pixels} botId={botId} ringClassName={storeBadgeRingClassName} />
      )}
    </span>
  );
}
