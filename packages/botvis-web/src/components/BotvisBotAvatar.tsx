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
  /** Render a compact bottom-right Store badge for AI Apps installed from the Store. */
  readonly storeApp?: boolean | undefined;
  readonly storeBadgeLabel?: string | undefined;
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

function StoreAppCornerBadge({
  size,
  label,
  ringClassName,
}: {
  readonly size: number;
  readonly label?: string | undefined;
  readonly ringClassName?: string | undefined;
}) {
  const badgeSize = Math.round(Math.max(12, Math.min(20, size * 0.36)));
  const iconSize = Math.round(badgeSize * 0.68);
  return (
    <span
      data-botvis-store-app-badge=""
      aria-hidden={label ? undefined : true}
      aria-label={label}
      style={{ width: badgeSize, height: badgeSize }}
      className={`pointer-events-none absolute -right-0.5 -bottom-0.5 inline-flex items-center justify-center rounded-full bg-indigo-500 text-white ring-2 ${ringClassName ?? "ring-background"}`}
    >
      <svg
        xmlns="http://www.w3.org/2000/svg"
        viewBox="0 0 16 16"
        width={iconSize}
        height={iconSize}
        aria-hidden="true"
        focusable="false"
      >
        <path
          d="M5.75 6.4V5.1a2.25 2.25 0 0 1 4.5 0v1.3"
          stroke="currentColor"
          strokeWidth="1.65"
          strokeLinecap="round"
          fill="none"
        />
        <rect x="3.2" y="6.2" width="9.6" height="7" rx="1.9" fill="currentColor" />
      </svg>
    </span>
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
  storeBadgeLabel,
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
        <StoreAppCornerBadge
          size={pixels}
          label={storeBadgeLabel}
          ringClassName={storeBadgeRingClassName}
        />
      )}
    </span>
  );
}
