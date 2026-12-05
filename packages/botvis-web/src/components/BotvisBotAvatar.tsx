import { BotvisBrandCharacter } from "~/components/bot-character-configurable/BotvisBrandCharacter";
import { ConfigurableBotCharacter } from "~/components/bot-character-configurable/ConfigurableBotCharacter";
import type { BotCharacterState } from "~/components/bot-character-configurable/catalog";

import { isBotvisBrandAvatar, resolveBotAppearance } from "../botAvatar.ts";

export interface BotvisBotAvatarProps {
  readonly avatar?: string | null | undefined;
  readonly botId: string;
  readonly state: BotCharacterState;
  readonly size: number;
  readonly className?: string | undefined;
  readonly decorative?: boolean | undefined;
  readonly label?: string | undefined;
}

export function BotvisBotAvatar({
  avatar,
  botId,
  state,
  size,
  className,
  decorative = false,
  label,
}: BotvisBotAvatarProps) {
  if (isBotvisBrandAvatar(avatar, botId)) {
    return (
      <BotvisBrandCharacter
        state={state}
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
      size={size}
      decorative={decorative}
      {...(className !== undefined ? { className } : {})}
      {...(label !== undefined ? { label } : {})}
    />
  );
}
