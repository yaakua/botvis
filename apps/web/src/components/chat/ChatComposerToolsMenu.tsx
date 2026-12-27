import { CheckIcon } from "lucide-react";
import { Fragment, useEffect, useEffectEvent, useState } from "react";

import { BreathingStatusDot } from "~/components/BreathingStatusDot";
import { cn } from "~/lib/utils";
import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuItemLabel,
  MenuPopup,
  MenuSeparator,
  MenuShortcut,
  MenuTrigger,
} from "../ui/menu";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { useComposerMenuProps } from "./composerEventScope";
import {
  resolveChatToolsMenuShortcut,
  type ChatToolsBadgeTone,
  type ChatToolsMenuGroup,
  type ChatToolsMenuItem,
  type ChatToolsTriggerIndicator,
} from "./ChatComposerToolsMenu.logic";

function ChatToolsTriggerIcon({ className }: { readonly className?: string }) {
  return (
    <svg
      width="17"
      height="17"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      aria-hidden="true"
      className={className}
    >
      <circle cx="5" cy="6.5" r="3" />
      <circle cx="5" cy="17.5" r="3" />
      <path d="M13 6.5h8M13 17.5h8" />
    </svg>
  );
}

function menuBadgeToneClass(tone: ChatToolsBadgeTone | undefined): string {
  switch (tone) {
    case "destructive":
      return "bg-destructive text-white";
    case "warning":
      return "bg-amber-600 text-white dark:bg-amber-500";
    case "running":
      return "bg-sky-600 text-white dark:bg-sky-500";
    case "muted":
    default:
      return "bg-foreground/[0.07] text-muted-foreground";
  }
}

function triggerIndicatorColorClass(tone: ChatToolsTriggerIndicator["tone"]): string {
  switch (tone) {
    case "destructive":
      return "bg-destructive text-white";
    case "warning":
      return "bg-amber-600 text-white dark:bg-amber-500";
    case "running":
      return "bg-sky-500";
  }
}

export interface ChatComposerToolsMenuProps {
  readonly label: string;
  readonly tooltipLabel?: string | undefined;
  readonly groups: ReadonlyArray<ChatToolsMenuGroup>;
  readonly indicator?: ChatToolsTriggerIndicator | null | undefined;
  readonly open?: boolean | undefined;
  readonly onOpenChange?: ((open: boolean) => void) | undefined;
}

export function ChatComposerToolsMenu(props: ChatComposerToolsMenuProps) {
  const [uncontrolledOpen, setUncontrolledOpen] = useState(false);
  const open = props.open ?? uncontrolledOpen;
  const setOpen = (next: boolean) => {
    if (props.open === undefined) setUncontrolledOpen(next);
    props.onOpenChange?.(next);
  };
  const floatingLayerProps = useComposerMenuProps();
  const visibleGroups = props.groups.filter((group) => group.items.length > 0);
  const handleWindowShortcut = useEffectEvent((event: KeyboardEvent) => {
    if (!open || event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    if (event.key.length !== 1) return;
    const target = event.target;
    if (
      target instanceof Element &&
      target.closest('input, textarea, select, [contenteditable="true"], [contenteditable=""]')
    ) {
      return;
    }
    const match = resolveChatToolsMenuShortcut(visibleGroups, event.key);
    if (!match) return;
    event.preventDefault();
    event.stopPropagation();
    setOpen(false);
    match.onSelect();
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes a capture-phase window keydown listener for single-letter shortcuts while the tools menu is open
  useEffect(() => {
    if (!open) return;
    const handler = (event: KeyboardEvent) => handleWindowShortcut(event);
    window.addEventListener("keydown", handler, true);
    return () => window.removeEventListener("keydown", handler, true);
  }, [open]);

  if (visibleGroups.length === 0) return null;

  const renderItem = (item: ChatToolsMenuItem) => {
    const Icon = item.icon;
    const menuItem = (
      <MenuItem
        key={item.id}
        disabled={Boolean(item.disabled)}
        data-active={item.active ? "true" : undefined}
        aria-current={item.active ? "true" : undefined}
        aria-keyshortcuts={item.shortcut}
        onClick={() => {
          if (item.disabled) return;
          setOpen(false);
          item.onSelect();
        }}
        {...item.dataAttributes}
      >
        <Icon className={cn("size-4 shrink-0 text-foreground/80", item.iconClassName)} />
        <MenuItemLabel className="flex-1">{item.label}</MenuItemLabel>
        {item.badgeLabel ? (
          <span
            {...item.badgeDataAttributes}
            className={cn(
              "ms-auto shrink-0 rounded-md px-1.5 py-0.5 text-2xs font-medium leading-tight tabular-nums",
              menuBadgeToneClass(item.badgeTone),
            )}
          >
            {item.badgeLabel}
          </span>
        ) : null}
        {item.active ? (
          <CheckIcon
            aria-hidden="true"
            className={cn("size-3.5 shrink-0 text-foreground", !item.badgeLabel && "ms-auto")}
          />
        ) : item.shortcut ? (
          <MenuShortcut className={cn(item.badgeLabel ? "ms-1.5" : "ms-auto")}>
            {item.shortcut}
          </MenuShortcut>
        ) : null}
      </MenuItem>
    );

    if (item.disabled && item.disabledReason) {
      return (
        <Tooltip key={item.id}>
          <TooltipTrigger render={<div className="w-full" />}>{menuItem}</TooltipTrigger>
          <TooltipPopup side="left">{item.disabledReason}</TooltipPopup>
        </Tooltip>
      );
    }

    return menuItem;
  };

  const indicator = props.indicator ?? null;
  const indicatorCount =
    indicator &&
    indicator.tone !== "running" &&
    typeof indicator.count === "number" &&
    indicator.count > 0
      ? indicator.count
      : null;

  return (
    <Menu modal={false} open={open} onOpenChange={setOpen}>
      <Tooltip>
        <TooltipTrigger
          render={
            <MenuTrigger
              render={
                <button
                  type="button"
                  aria-label={props.tooltipLabel ?? props.label}
                  data-chat-tools-trigger=""
                  data-chat-tools-indicator-tone={indicator?.tone}
                  className="relative flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-full bg-foreground/[0.06] text-foreground/80 transition-colors duration-150 hover:bg-foreground/[0.11] hover:text-foreground data-popup-open:bg-foreground/[0.12] data-popup-open:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring [&_svg]:pointer-events-none"
                />
              }
            />
          }
        >
          <ChatToolsTriggerIcon />
          {indicator ? (
            indicatorCount !== null ? (
              <span
                data-chat-tools-indicator-badge=""
                className={cn(
                  "pointer-events-none absolute -top-1 -right-1 flex min-w-4 items-center justify-center rounded-full px-1 font-mono text-3xs font-semibold leading-4 tabular-nums ring-2 ring-background",
                  triggerIndicatorColorClass(indicator.tone),
                )}
              >
                {indicatorCount}
              </span>
            ) : indicator.tone === "running" ? (
              <span
                aria-hidden="true"
                data-chat-tools-indicator-dot=""
                className="pointer-events-none absolute top-0.5 right-0.5 inline-flex size-2 items-center justify-center"
              >
                <BreathingStatusDot
                  className="size-2"
                  dotClassName="bg-info ring-2 ring-background"
                  haloClassName="bg-info/45"
                />
              </span>
            ) : (
              <span
                aria-hidden="true"
                data-chat-tools-indicator-dot=""
                className={cn(
                  "pointer-events-none absolute top-0.5 right-0.5 size-2 rounded-full ring-2 ring-background",
                  triggerIndicatorColorClass(indicator.tone),
                )}
              />
            )
          ) : null}
        </TooltipTrigger>
        <TooltipPopup side="top">{props.tooltipLabel ?? props.label}</TooltipPopup>
      </Tooltip>
      <MenuPopup
        side="top"
        align="end"
        sideOffset={10}
        className="w-[264px] max-w-[calc(100vw-2rem)]"
        data-chat-tools-menu=""
        {...floatingLayerProps}
      >
        {visibleGroups.map((group, index) => (
          <Fragment key={group.id}>
            {index > 0 ? <MenuSeparator className="mx-2 my-1.5" /> : null}
            <MenuGroup>
              {group.label ? <MenuGroupLabel>{group.label}</MenuGroupLabel> : null}
              {group.items.map(renderItem)}
            </MenuGroup>
          </Fragment>
        ))}
      </MenuPopup>
    </Menu>
  );
}
