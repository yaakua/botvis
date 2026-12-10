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
}: BotvisBotAvatarProps) {
  if (isCustomBotAvatar(avatar)) {
    return (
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
    );
  }

  if (isBotvisBrandAvatar(avatar, botId)) {
    return (
      <BotvisBrandCharacter
        state={state}
        active={active}
        phaseSeed={botId}
        size={size}
        className={className}
        decorative={decorative}
        label={label}
      />
    );
  }

  return (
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
}
