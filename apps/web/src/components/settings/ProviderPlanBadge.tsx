import type { ServerProvider } from "@t3tools/contracts";
import { useGT } from "gt-react";

import { cn } from "../../lib/utils";
import { Badge } from "../ui/badge";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { isAntigravityFreeTierProvider } from "./providerAccounts.logic";

export function ProviderPlanBadge({
  planBadge,
  liveProvider,
  className,
}: {
  readonly planBadge: string | null;
  readonly liveProvider?: ServerProvider | undefined;
  readonly className?: string | undefined;
}) {
  const gt = useGT();
  if (!planBadge) return null;

  const isFree = planBadge === "Free";
  const detectedAntigravityFree = isFree && isAntigravityFreeTierProvider(liveProvider);
  const label = isFree
    ? gt("Free", { $context: "short badge for a Free or downgraded account tier" })
    : planBadge;

  if (!detectedAntigravityFree) {
    return (
      <Badge variant={isFree ? "warning" : "secondary"} size="sm" className={className}>
        {label}
      </Badge>
    );
  }

  const tooltip = gt(
    "Detected as a Free or downgraded account (weekly Gemini quota only, no 5-hour or Claude/GPT quota).",
  );
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Badge
            variant="warning"
            size="sm"
            data-antigravity-free-tier="true"
            className={cn("pointer-events-auto", className)}
            aria-label={tooltip}
          >
            {label}
          </Badge>
        }
      />
      <TooltipPopup side="top" sideOffset={6}>
        {tooltip}
      </TooltipPopup>
    </Tooltip>
  );
}
