import type { ProviderQuotaAvailabilityStatus } from "@t3tools/client-runtime/provider-settings";
import { useGT } from "gt-react";

import { Badge } from "../ui/badge";

export function ProviderQuotaAvailabilityBadge({
  status,
  className,
}: {
  readonly status: ProviderQuotaAvailabilityStatus | null;
  readonly className?: string | undefined;
}) {
  const gt = useGT();
  if (!status) return null;

  switch (status) {
    case "available":
      return (
        <Badge variant="success" size="sm" className={className}>
          {gt("Quota available")}
        </Badge>
      );
    case "partial":
      return (
        <Badge variant="warning" size="sm" className={className}>
          {gt("Partial quota")}
        </Badge>
      );
    case "low":
      return (
        <Badge variant="warning" size="sm" className={className}>
          {gt("Low quota")}
        </Badge>
      );
    case "exhausted":
      return (
        <Badge variant="error" size="sm" className={className}>
          {gt("Quota exhausted")}
        </Badge>
      );
    case "rate_limited":
      return (
        <Badge variant="warning" size="sm" className={className}>
          {gt("Rate-limited")}
        </Badge>
      );
    case "verification_required":
      return (
        <Badge variant="warning" size="sm" className={className}>
          {gt("Needs verification")}
        </Badge>
      );
    case "probe_failed":
      return (
        <Badge variant="outline" size="sm" className={className}>
          {gt("Quota unavailable")}
        </Badge>
      );
  }
}
