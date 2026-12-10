import { Toolbar } from "@base-ui/react/toolbar";
import { type ProviderInstanceId } from "@t3tools/contracts";
import { memo, useLayoutEffect, useRef, useState } from "react";
import { msg, T, useMessages } from "gt-react";
import { SettingsIcon, StarIcon } from "lucide-react";
import { ProviderInstanceIcon } from "./ProviderInstanceIcon";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { cn } from "~/lib/utils";
import type { MessageResolver } from "../../i18n/messages";
import { isProviderInstancePickerReady, type ProviderInstanceEntry } from "../../providerInstances";
import { isModelPickerEntrySelectable, type ModelPickerProviderGroup } from "./modelPickerGroups";

function describeUnavailableInstance(
  entry: ProviderInstanceEntry,
  resolve: MessageResolver,
): string {
  const label = entry.displayName;
  // An unavailable instance (a driver this build lacks or the policy leaves out) says why instead.
  if ((!entry.enabled && entry.isAvailable) || entry.status === "disabled") {
    return resolve(msg("{label}: Disabled in settings.", { label }));
  }
  if (entry.status === "ready" && entry.isAvailable) {
    return label;
  }
  // UpComputer: the placeholder before the first status check.
  if (entry.snapshot.statusPending === true) {
    return resolve(msg("{label}: Checking…", { label }));
  }
  const message = entry.snapshot.message?.trim();
  if (message) {
    return resolve(
      entry.status === "error"
        ? msg("{label}: Unavailable. {message}", { label, message })
        : entry.status === "warning"
          ? msg("{label}: Limited. {message}", { label, message })
          : msg("{label}: Not ready. {message}", { label, message }),
    );
  }
  return resolve(
    entry.status === "error"
      ? msg("{label}: Unavailable.", { label })
      : entry.status === "warning"
        ? msg("{label}: Limited.", { label })
        : msg("{label}: Not ready.", { label }),
  );
}

const PICKER_TOOLTIP_SIDE = "left" as const;
const PICKER_TOOLTIP_SIDE_OFFSET = 8;

export const ModelPickerSidebar = memo(function ModelPickerSidebar(props: {
  selectedGroupKey: string | "favorites";
  onSelectGroup: (groupKey: string | "favorites") => void;
  onFocusSearch: () => void;
  groups: ReadonlyArray<ModelPickerProviderGroup>;
  showFavorites?: boolean;
  onOpenProviderSettings?: () => void;
  disabledInstanceIds?: ReadonlySet<ProviderInstanceId>;
  selectableUnavailableInstanceIds?: ReadonlySet<ProviderInstanceId>;
  getDisabledInstanceTooltip?: (entry: ProviderInstanceEntry) => string;
}) {
  const m = useMessages();
  const handleSelect = (groupKey: string | "favorites") => {
    props.onSelectGroup(groupKey);
  };
  const showFavorites = props.showFavorites ?? true;
  const [hoveredGroupKey, setHoveredGroupKey] = useState<string | null>(null);
  const sidebarContentRef = useRef<HTMLDivElement>(null);
  const [selectedIndicatorTop, setSelectedIndicatorTop] = useState<number | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads the selected provider item's DOM offset to position the selection indicator
  useLayoutEffect(() => {
    const content = sidebarContentRef.current;
    if (!content) {
      return;
    }
    const selectedItem = Array.from(
      content.querySelectorAll<HTMLElement>("[data-model-picker-provider]"),
    ).find((item) => item.dataset.modelPickerProvider === props.selectedGroupKey);
    if (!selectedItem) {
      setSelectedIndicatorTop(null);
      return;
    }
    setSelectedIndicatorTop(selectedItem.offsetTop + selectedItem.offsetHeight / 2 - 10);
  }, [
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- Adding, removing or reordering providers moves the selected item, so the indicator re-measures.
    props.groups,
    props.selectedGroupKey,
    showFavorites,
  ]);

  return (
    <Toolbar.Root
      className="flex w-11 shrink-0 flex-col overflow-hidden bg-muted/30"
      data-model-picker-sidebar="true"
      aria-label={m(msg("Providers"))}
      orientation="vertical"
      onKeyDown={(event) => {
        if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
        if (event.key === "ArrowRight") {
          event.preventDefault();
          props.onFocusSearch();
          return;
        }
      }}
    >
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        <div ref={sidebarContentRef} className="relative flex min-h-full flex-col gap-1 p-1">
          {selectedIndicatorTop !== null ? (
            <div
              data-model-picker-selected-indicator="true"
              className="pointer-events-none absolute right-1 z-10 h-5 w-0.75 rounded-full bg-primary transition-[top] duration-200 ease-out"
              style={{ top: selectedIndicatorTop }}
            />
          ) : null}
          {showFavorites ? (
            <>
              <div className="relative w-full" data-model-picker-provider="favorites">
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <Toolbar.Button
                        className={cn(
                          "relative isolate flex w-full cursor-pointer aspect-square items-center justify-center rounded-md transition-colors hover:bg-foreground/10 focus-visible:bg-foreground/10 focus-visible:outline-none",
                        )}
                        onClick={() => handleSelect("favorites")}
                        type="button"
                        aria-label={m(msg("Favorites"))}
                        aria-pressed={props.selectedGroupKey === "favorites"}
                      >
                        <StarIcon className="size-5 fill-current shrink-0" aria-hidden />
                      </Toolbar.Button>
                    }
                  />
                  <TooltipPopup
                    side={PICKER_TOOLTIP_SIDE}
                    sideOffset={PICKER_TOOLTIP_SIDE_OFFSET}
                    align="center"
                  >
                    <T>Favorites</T>
                  </TooltipPopup>
                </Tooltip>
              </div>
              <div className="border-b border-border/70" aria-hidden="true" />
            </>
          ) : null}

          {props.groups.map((group) => {
            const entry = group.representative;
            const isUnavailable = !group.entries.some(isProviderInstancePickerReady);
            const isContextDisabled = group.entries.every(
              (candidate) => props.disabledInstanceIds?.has(candidate.instanceId) ?? false,
            );
            const isSelectable = group.entries.some((candidate) =>
              isModelPickerEntrySelectable(
                candidate,
                props.disabledInstanceIds,
                props.selectableUnavailableInstanceIds,
              ),
            );
            const isDisabled = !isSelectable;
            const isSelected = props.selectedGroupKey === group.key;
            const isHovered = hoveredGroupKey === group.key;

            const tooltip = isUnavailable
              ? describeUnavailableInstance(entry, m)
              : isContextDisabled
                ? (props.getDisabledInstanceTooltip?.(entry) ?? group.label)
                : group.entries.length > 1
                  ? m(
                      msg("{label} ({count} accounts)", {
                        label: group.label,
                        count: group.entries.length,
                      }),
                    )
                  : group.label;

            const button = (
              <Toolbar.Button
                className={cn(
                  "relative isolate flex w-full cursor-pointer aspect-square items-center justify-center rounded-md transition-colors hover:bg-foreground/10 focus-visible:bg-foreground/10 focus-visible:outline-none",
                  isDisabled && "opacity-50 cursor-not-allowed hover:bg-transparent",
                )}
                data-provider-accent-color={
                  group.entries.length === 1 ? entry.accentColor : undefined
                }
                onClick={() => !isDisabled && handleSelect(group.key)}
                onMouseEnter={() => setHoveredGroupKey(group.key)}
                onMouseLeave={() =>
                  setHoveredGroupKey((current) => (current === group.key ? null : current))
                }
                onFocus={() => setHoveredGroupKey(group.key)}
                onBlur={() =>
                  setHoveredGroupKey((current) => (current === group.key ? null : current))
                }
                disabled={isDisabled}
                focusableWhenDisabled={!isDisabled}
                aria-pressed={isSelected}
                type="button"
                aria-label={isUnavailable || isContextDisabled ? tooltip : group.label}
              >
                <ProviderInstanceIcon
                  driverKind={entry.driverKind}
                  displayName={group.label}
                  accentColor={group.entries.length === 1 ? entry.accentColor : undefined}
                  acpRegistryAgentId={entry.acpRegistryAgentId}
                  acpRegistryIconUrl={entry.acpRegistryIconUrl}
                  showBadge={false}
                  className="size-6 z-30"
                  iconClassName="size-5"
                  indicatorBackground={
                    isHovered && !isDisabled
                      ? "var(--muted)"
                      : isSelected
                        ? "var(--background)"
                        : "color-mix(in oklab, var(--muted) 30%, transparent)"
                  }
                />
              </Toolbar.Button>
            );

            const trigger = isDisabled ? (
              <span className="relative block w-full">{button}</span>
            ) : (
              button
            );

            return (
              <div
                key={group.key}
                className="relative w-full"
                data-model-picker-provider={group.key}
              >
                <Tooltip>
                  <TooltipTrigger render={trigger} />
                  <TooltipPopup
                    side={PICKER_TOOLTIP_SIDE}
                    sideOffset={PICKER_TOOLTIP_SIDE_OFFSET}
                    align="center"
                  >
                    {tooltip}
                  </TooltipPopup>
                </Tooltip>
              </div>
            );
          })}
        </div>
      </div>
      {props.onOpenProviderSettings ? (
        <div className="shrink-0 border-t border-border/70 p-1">
          <Tooltip>
            <TooltipTrigger
              render={
                <Toolbar.Button
                  className="relative isolate flex aspect-square w-full cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-foreground/10 hover:text-foreground focus-visible:bg-foreground/10 focus-visible:text-foreground focus-visible:outline-none"
                  onClick={props.onOpenProviderSettings}
                  type="button"
                  data-model-picker-agent-settings="true"
                  aria-label={m(msg("Agent settings"))}
                >
                  <SettingsIcon className="size-4.5 shrink-0" aria-hidden />
                </Toolbar.Button>
              }
            />
            <TooltipPopup
              side={PICKER_TOOLTIP_SIDE}
              sideOffset={PICKER_TOOLTIP_SIDE_OFFSET}
              align="center"
            >
              <T>Agent settings</T>
            </TooltipPopup>
          </Tooltip>
        </div>
      ) : null}
    </Toolbar.Root>
  );
});
