import { CircleHelpIcon } from "lucide-react";

import { Button } from "~/components/ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";

import {
  resolveBotvisDocsLabel,
  resolveBotvisDocsUrl,
  type BotvisDocsTopic,
} from "../docsLinks.ts";
import { useBotvisLocale } from "../i18n.ts";

export function BotvisDocsHelpLink({
  topic,
}: {
  readonly topic: BotvisDocsTopic;
}) {
  const locale = useBotvisLocale();
  const href = resolveBotvisDocsUrl(topic, locale);
  const label = resolveBotvisDocsLabel(topic, locale);

  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label={label}
            onClick={() => {
              window.open(href, "_blank", "noopener,noreferrer");
            }}
          >
            <CircleHelpIcon className="size-3.5 text-muted-foreground" />
          </Button>
        }
      />
      <TooltipPopup side="bottom">{label}</TooltipPopup>
    </Tooltip>
  );
}
