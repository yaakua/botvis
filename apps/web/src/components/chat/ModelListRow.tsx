import { type ProviderDriverKind, type ProviderInstanceId } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { memo, type ReactNode } from "react";
import { CheckIcon, ChevronDownIcon, StarIcon } from "lucide-react";
import { ClaudeAI, OpenAI } from "../Icons";
import { getDisplayModelName } from "./providerIconUtils";
import { ComboboxItem } from "../ui/combobox";
import { Button } from "../ui/button";
import { Badge } from "../ui/badge";
import { Kbd } from "../ui/kbd";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { cn } from "~/lib/utils";
import { modelPickerModelKey } from "./modelPickerKeys";
import { ProviderInstanceIcon } from "./ProviderInstanceIcon";
import { ModelVendorIcon } from "./ModelVendorIcon";
import {
  inferModelVendor,
  MODEL_VENDOR_LABELS,
  resolveConsumptionSpeed,
  type ConsumptionSpeedTier,
} from "./modelVendor.logic";

const SPEED_BADGE_CLASS_BY_TIER: Readonly<Record<ConsumptionSpeedTier, string>> = {
  free: "border-success/35 bg-success/12 text-success-foreground",
  low: "border-success/30 bg-success/10 text-success-foreground",
  normal: "border-border/70 bg-muted/70 text-muted-foreground",
  high: "border-warning/35 bg-warning/10 text-warning-foreground",
  very_high: "border-destructive/35 bg-destructive/10 text-destructive-foreground",
  custom: "border-border/70 bg-muted/60 text-muted-foreground",
};

export const ModelListRow = memo(function ModelListRow(props: {
  index: number;
  slug: string;
  name: string;
  subProvider?: string | undefined;
  vendor?: string | undefined;
  rateMultiplier?: number | undefined;
  rateDescription?: string | undefined;
  channelLabel?: string | undefined;
  routeLabel?: string | undefined;
  channelCount?: number | undefined;
  expanded?: boolean;
  onToggleChannels?: () => void;
  monitorSlot?: ReactNode;
  useVendorIcon?: boolean | undefined;
  /** When set inside a unified relay tab, annotates the model with the underlying agent that runs it. */
  executionDriver?: ProviderDriverKind | undefined;
  /** Cross-agent source subtitle (e.g. "Codex · C2", "GetToken · Codex · Fast Line") shown under the model name. */
  sourceLabel?: string | undefined;
  instanceId: ProviderInstanceId;
  driverKind: ProviderDriverKind;
  providerDisplayName: string;
  providerAccentColor?: string | undefined;
  acpRegistryAgentId?: string | undefined;
  acpRegistryIconUrl?: string | undefined;
  relayProvider?: string | undefined;
  isFavorite: boolean;
  /** In Favorites every row is starred, so the star shows only on hover. */
  favoriteStarOnHover?: boolean;
  isSelected: boolean;
  /** Marks this instance apart from another of the same provider. */
  showInstanceBadge: boolean;
  showNewBadge?: boolean;
  unavailable?: boolean;
  jumpLabel?: string | null;
  disabledReason?: string | null;
  onToggleFavorite: (instanceId: ProviderInstanceId, slug: string) => void;
}) {
  const gt = useGT();
  const visibleChannelLabel =
    props.relayProvider === "botvis" ? props.routeLabel : props.channelLabel;
  const effectiveRouteLabel =
    props.routeLabel ??
    (props.sourceLabel
      ? (visibleChannelLabel ??
        (props.relayProvider === "gettoken" && props.slug.includes("/")
          ? props.slug.slice(0, props.slug.indexOf("/"))
          : undefined))
      : undefined);
  const routeSuffix = effectiveRouteLabel ? ` · ${effectiveRouteLabel}` : "";
  const name =
    routeSuffix && props.name.endsWith(routeSuffix)
      ? props.name.slice(0, -routeSuffix.length)
      : effectiveRouteLabel && props.name === props.slug && props.slug.includes("/")
        ? props.slug.slice(props.slug.indexOf("/") + 1)
        : props.name;
  const model = {
    slug: props.slug,
    name,
    subProvider: props.subProvider,
  };
  const resolvedVendor = inferModelVendor(props.slug, props.vendor);
  const vendorLabel = MODEL_VENDOR_LABELS[resolvedVendor];
  const executionAgentLabel =
    props.executionDriver === "claudeAgent"
      ? "Claude"
      : props.executionDriver === "codex"
        ? "Codex"
        : null;
  const consumptionSpeed = resolveConsumptionSpeed({
    rateMultiplier: props.rateMultiplier,
    rateDescription: props.rateDescription,
  });
  const speedTooltip = consumptionSpeed
    ? [
        consumptionSpeed.ratio !== null
          ? gt("Consumption speed {rate} vs 1× baseline", { rate: consumptionSpeed.label })
          : consumptionSpeed.rawDescription,
        consumptionSpeed.ratio !== null &&
        consumptionSpeed.rawDescription &&
        consumptionSpeed.rawDescription !== consumptionSpeed.label
          ? consumptionSpeed.rawDescription
          : null,
        visibleChannelLabel ? gt("Channel: {channel}", { channel: visibleChannelLabel }) : null,
      ]
        .filter(Boolean)
        .join(" · ")
    : null;

  const row = (
    <ComboboxItem
      hideIndicator
      selectedFill={false}
      index={props.index}
      value={modelPickerModelKey(props.instanceId, props.slug)}
      disabled={Boolean(props.disabledReason)}
      className={cn(
        "group relative w-full !min-w-0 max-w-full cursor-pointer",
        props.disabledReason &&
          "data-disabled:pointer-events-auto data-disabled:cursor-not-allowed",
      )}
    >
      {/* One row shape in every tab: relay/custom lists use the model vendor logo so multi-vendor catalogs are immediately recognizable. */}
      {props.useVendorIcon ? (
        <ModelVendorIcon
          vendor={resolvedVendor}
          fallbackLabel={getDisplayModelName(model)}
          className="size-4"
        />
      ) : (
        <ProviderInstanceIcon
          driverKind={props.driverKind}
          displayName={props.providerDisplayName}
          accentColor={props.providerAccentColor}
          acpRegistryAgentId={props.acpRegistryAgentId}
          acpRegistryIconUrl={props.acpRegistryIconUrl}
          relayProvider={props.relayProvider}
          showBadge={props.showInstanceBadge}
          className="size-4"
          iconClassName="size-4"
          indicatorBackground="var(--popover)"
          badgeClassName="right-[-0.125rem] bottom-[-0.125rem] h-3 min-w-3 px-0.5 text-5xs"
        />
      )}
      <div className="flex min-w-0 flex-1 flex-col justify-center gap-0.5 text-left">
        <div className="flex min-w-0 items-center justify-between gap-1.5">
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <div
              className="min-w-0 truncate text-sm font-normal leading-snug"
              // Names the row in full on hover only when it is cut off.
              onPointerEnter={(event) => {
                const name = event.currentTarget;
                name.title = name.scrollWidth > name.clientWidth ? getDisplayModelName(model) : "";
              }}
            >
              {getDisplayModelName(model)}
              {/* The logo is decorative, so name the provider/vendor for screen readers. */}
              <span className="sr-only">
                , {props.useVendorIcon ? vendorLabel : props.providerDisplayName}
                {props.routeLabel
                  ? `, ${gt("Channel: {channel}", { channel: props.routeLabel })}`
                  : null}
                {executionAgentLabel
                  ? `, ${gt("runs on {agent}", { agent: executionAgentLabel })}`
                  : ""}
              </span>
            </div>
            {props.isSelected ? (
              <CheckIcon className="size-3.5 shrink-0" aria-hidden="true" />
            ) : null}
            {!props.sourceLabel && props.subProvider ? (
              <span className="min-w-0 shrink truncate text-xs text-muted-foreground/70">
                {props.subProvider}
              </span>
            ) : null}
            {props.showNewBadge ? (
              <span
                className="shrink-0 rounded border border-update/35 bg-update/15 px-0.5 py-px text-3xs font-bold uppercase leading-none tracking-wide text-update-foreground"
                aria-label={gt("New model")}
              >
                {gt("New", { $context: "badge on a newly added model" })}
              </span>
            ) : null}
            {props.unavailable ? (
              <Badge variant="outline" size="sm">
                <T context="badge on a model that cannot be selected">Unavailable</T>
              </Badge>
            ) : null}
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            {consumptionSpeed ? (
              <Tooltip>
                <TooltipTrigger
                  render={
                    <span
                      data-model-consumption-speed={consumptionSpeed.tier}
                      aria-label={speedTooltip ?? consumptionSpeed.label}
                      className={cn(
                        "inline-flex h-4.5 min-w-9.5 shrink-0 items-center justify-center rounded border px-1 font-mono text-4xs font-medium leading-none tabular-nums",
                        SPEED_BADGE_CLASS_BY_TIER[consumptionSpeed.tier],
                      )}
                    >
                      {consumptionSpeed.label}
                    </span>
                  }
                />
                <TooltipPopup side="top" align="center">
                  {speedTooltip ?? consumptionSpeed.label}
                </TooltipPopup>
              </Tooltip>
            ) : null}
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    size="icon-xs"
                    variant="ghost-muted"
                    onClick={(event) => {
                      event.stopPropagation();
                      props.onToggleFavorite(props.instanceId, props.slug);
                    }}
                    onKeyDown={(event) => {
                      event.stopPropagation();
                    }}
                    disabled={Boolean(props.disabledReason)}
                    aria-label={
                      props.isFavorite ? gt("Remove from favorites") : gt("Add to favorites")
                    }
                  >
                    <StarIcon
                      className={cn(
                        "size-3.5 sm:size-3",
                        props.isFavorite && "fill-current text-warning",
                        (!props.isFavorite || props.favoriteStarOnHover) &&
                          "opacity-0 group-hover:opacity-100 group-data-highlighted:opacity-100 in-focus-visible:opacity-100 pointer-coarse:opacity-100",
                      )}
                    />
                  </Button>
                }
              />
              <TooltipPopup side="top" align="center">
                {props.isFavorite ? gt("Remove from favorites") : gt("Add to favorites")}
              </TooltipPopup>
            </Tooltip>
            {props.jumpLabel ? <Kbd>{props.jumpLabel}</Kbd> : null}
          </div>
        </div>
        {props.sourceLabel ? (
          <div
            data-model-source-label="true"
            className="min-w-0 truncate text-2xs leading-tight text-muted-foreground/85"
            onPointerEnter={(event) => {
              const label = event.currentTarget;
              label.title = label.scrollWidth > label.clientWidth ? (props.sourceLabel ?? "") : "";
            }}
          >
            {props.sourceLabel}
          </div>
        ) : (executionAgentLabel && props.executionDriver) || props.monitorSlot ? (
          <div
            data-model-execution-agent={props.executionDriver}
            className="flex min-w-0 items-center justify-between gap-2 text-4xs leading-none text-muted-foreground/80"
          >
            <div className="flex min-w-0 items-center gap-1">
              {executionAgentLabel && props.executionDriver ? (
                <>
                  {props.executionDriver === "claudeAgent" ? (
                    <ClaudeAI className="size-2.5 shrink-0" />
                  ) : (
                    <OpenAI className="size-2.5 shrink-0 text-muted-foreground" />
                  )}
                  <span aria-hidden className="shrink-0">
                    {executionAgentLabel}
                  </span>
                </>
              ) : null}
              {props.channelCount && props.channelCount > 1 ? (
                <button
                  type="button"
                  aria-expanded={props.expanded}
                  aria-label={`${gt("Model channel")} · ${name} · ${props.routeLabel}`}
                  className="inline-flex min-w-0 cursor-pointer items-center gap-1 rounded px-1 py-0.5 text-3xs text-foreground/80 hover:bg-foreground/10"
                  onMouseDown={(event) => event.stopPropagation()}
                  onKeyDown={(event) => event.stopPropagation()}
                  onClick={(event) => {
                    event.stopPropagation();
                    props.onToggleChannels?.();
                  }}
                >
                  <span className="truncate">{props.routeLabel}</span>
                  <ChevronDownIcon
                    className={cn("size-3 shrink-0", props.expanded && "rotate-180")}
                  />
                </button>
              ) : props.routeLabel ? (
                <span
                  aria-hidden
                  data-model-route-label="true"
                  className="min-w-0 truncate text-3xs text-foreground/75"
                >
                  · {props.routeLabel}
                </span>
              ) : null}
            </div>
            {props.monitorSlot ? <div className="shrink-0">{props.monitorSlot}</div> : null}
          </div>
        ) : null}
      </div>
    </ComboboxItem>
  );

  if (!props.disabledReason) {
    return row;
  }

  return (
    <Tooltip>
      <TooltipTrigger render={row} />
      <TooltipPopup side="left" align="center">
        {props.disabledReason}
      </TooltipPopup>
    </Tooltip>
  );
});
