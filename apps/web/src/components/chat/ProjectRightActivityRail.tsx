import { msg, useGT, useMessages } from "gt-react";
import {
  FileDiff,
  Files,
  Globe2,
  MessagesSquare,
  PanelRightCloseIcon,
  PanelRightOpenIcon,
  Smartphone,
  TerminalSquare,
} from "lucide-react";
import type { ComponentType } from "react";

import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { withoutHiddenProductSurfaces } from "~/product/productFlags";
import { useShownProductRightPanelSurfaces } from "~/product/ProductSlots";
import type { RightPanelSurface } from "~/rightPanelStore";
import { hiddenFeatureSurfaceIdsForMode } from "../RightPanelTabs";
import {
  isProjectActivityRailTargetActive,
  resolveProjectActivityRailAction,
  type ProjectActivityRailTarget,
} from "./ProjectRightActivityRail.logic";

const RAIL_BUTTON_BASE_CLASS =
  "relative flex size-7 cursor-pointer items-center justify-center rounded-md border transition-all duration-150 active:scale-95 disabled:cursor-not-allowed disabled:opacity-40 disabled:active:scale-100";
const RAIL_BUTTON_ACTIVE_CLASS =
  "border-primary/50 bg-primary/10 text-primary shadow-2xs hover:bg-primary/15";
const RAIL_BUTTON_IDLE_CLASS =
  "border-border/70 bg-background/80 text-muted-foreground hover:border-border hover:bg-accent hover:text-foreground";

const UNAVAILABLE_HINTS = {
  browser: msg("Only available in the desktop app."),
  terminal: msg("Available when a project is open."),
  files: msg("Available when a project is open."),
  diff: msg("Available for Git repositories."),
  device: msg("Available from a thread."),
  sideChat: msg("Available after the first message."),
} as const;

interface RailItem {
  readonly id: string;
  readonly label: string;
  readonly shortcut: string;
  readonly icon: ComponentType<{ readonly className?: string }>;
  readonly target: ProjectActivityRailTarget;
  readonly available: boolean;
  readonly disabledReason: string;
}

export interface ProjectRightActivityRailProps {
  readonly open: boolean;
  readonly surfaces: ReadonlyArray<RightPanelSurface>;
  readonly activeSurface: RightPanelSurface | null;
  readonly onToggleRightPanel: () => void;
  readonly onCloseRightPanel: () => void;
  readonly onActivateSurface: (surface: RightPanelSurface) => void;
  readonly onAddBrowser: () => void;
  readonly onAddTerminal: () => void;
  readonly onAddFiles: () => void;
  readonly onAddDiff: () => void;
  readonly onAddDevice: () => void;
  readonly onAddSideChat?: (() => void) | undefined;
  readonly onAddFeatureSurface: (featureSurfaceId: string) => void;
  readonly browserAvailable: boolean;
  readonly terminalAvailable: boolean;
  readonly filesAvailable: boolean;
  readonly diffAvailable: boolean;
  readonly deviceAvailable: boolean;
  readonly sideChatAvailable: boolean;
  readonly sideChatDisabledReason: string | null;
}

export function ProjectRightActivityRail(props: ProjectRightActivityRailProps) {
  const gt = useGT();
  const messages = useMessages();
  const shownFeatureSurfaces = useShownProductRightPanelSurfaces();
  const hiddenFeatureIds = new Set(hiddenFeatureSurfaceIdsForMode(false));

  const workspaceCoreItems = withoutHiddenProductSurfaces([
    {
      id: "browser",
      label: msg("Browser"),
      shortcut: "B",
      icon: Globe2,
      target: { kind: "browser" } as const,
      available: props.browserAvailable,
      disabledReason: messages(UNAVAILABLE_HINTS.browser),
    },
    {
      id: "terminal",
      label: msg("Terminal"),
      shortcut: "T",
      icon: TerminalSquare,
      target: { kind: "terminal" } as const,
      available: props.terminalAvailable,
      disabledReason: messages(UNAVAILABLE_HINTS.terminal),
    },
    {
      id: "files",
      label: msg("Files"),
      shortcut: "F",
      icon: Files,
      target: { kind: "files" } as const,
      available: props.filesAvailable,
      disabledReason: messages(UNAVAILABLE_HINTS.files),
    },
    {
      id: "diff",
      label: msg("Diff"),
      shortcut: "D",
      icon: FileDiff,
      target: { kind: "diff" } as const,
      available: props.diffAvailable,
      disabledReason: messages(UNAVAILABLE_HINTS.diff),
    },
    {
      id: "device",
      label: msg("Device"),
      shortcut: "M",
      icon: Smartphone,
      target: { kind: "device" } as const,
      available: props.deviceAvailable,
      disabledReason: messages(UNAVAILABLE_HINTS.device),
    },
  ] as const).map<RailItem>((item) => ({
    ...item,
    label: messages(item.label),
  }));

  const sideChatItems: RailItem[] = props.onAddSideChat
    ? withoutHiddenProductSurfaces([
        {
          id: "side-chat",
          label: msg("Side chat"),
          shortcut: "S",
          icon: MessagesSquare,
          target: { kind: "side-chat" } as const,
          available: props.sideChatAvailable && !props.sideChatDisabledReason,
          disabledReason: props.sideChatDisabledReason ?? messages(UNAVAILABLE_HINTS.sideChat),
        },
      ] as const).map((item) => ({
        ...item,
        label: messages(item.label),
      }))
    : [];

  const featureItems: RailItem[] = shownFeatureSurfaces
    .filter((surface) => !hiddenFeatureIds.has(surface.id))
    .map((surface) => ({
      id: surface.id,
      label: messages(surface.label),
      shortcut: surface.shortcut,
      icon: surface.icon,
      target: { kind: "feature", featureSurfaceId: surface.id },
      available: true,
      disabledReason: "",
    }));

  const secondaryItems = [...sideChatItems, ...featureItems];

  const handleSelectTarget = (target: ProjectActivityRailTarget) => {
    const action = resolveProjectActivityRailAction(
      target,
      props.open,
      props.activeSurface,
      props.surfaces,
    );
    switch (action.kind) {
      case "close":
        props.onCloseRightPanel();
        return;
      case "activate": {
        const surface = props.surfaces.find((entry) => entry.id === action.surfaceId);
        if (surface) {
          props.onActivateSurface(surface);
          return;
        }
        break;
      }
      case "open":
        break;
    }

    switch (target.kind) {
      case "browser":
        props.onAddBrowser();
        return;
      case "terminal":
        props.onAddTerminal();
        return;
      case "files":
        props.onAddFiles();
        return;
      case "diff":
        props.onAddDiff();
        return;
      case "device":
        props.onAddDevice();
        return;
      case "side-chat":
        props.onAddSideChat?.();
        return;
      case "feature":
        props.onAddFeatureSurface(target.featureSurfaceId);
        return;
    }
  };

  const toggleLabel = props.open ? gt("Collapse right panel") : gt("Expand right panel");

  const renderRailButton = (item: RailItem) => {
    const active = isProjectActivityRailTargetActive(item.target, props.open, props.activeSurface);
    const Icon = item.icon;
    const tooltipLabel = item.available
      ? `${item.label} (${item.shortcut})`
      : `${item.label} · ${item.disabledReason}`;

    return (
      <Tooltip key={item.id}>
        <TooltipTrigger
          render={
            <button
              type="button"
              disabled={!item.available}
              onClick={() => handleSelectTarget(item.target)}
              aria-label={tooltipLabel}
              aria-pressed={active}
              data-project-rail-item={item.id}
              className={`${RAIL_BUTTON_BASE_CLASS} ${
                active ? RAIL_BUTTON_ACTIVE_CLASS : RAIL_BUTTON_IDLE_CLASS
              }`}
            />
          }
        >
          <Icon className="size-3.5" />
        </TooltipTrigger>
        <TooltipPopup side="left">{tooltipLabel}</TooltipPopup>
      </Tooltip>
    );
  };

  return (
    <aside
      className="flex w-11 shrink-0 flex-col items-center gap-2 border-l border-border/70 bg-card/30 py-3"
      data-project-activity-rail=""
    >
      <Tooltip>
        <TooltipTrigger
          render={
            <button
              type="button"
              onClick={props.onToggleRightPanel}
              aria-label={toggleLabel}
              aria-pressed={props.open}
              data-right-panel-toggle=""
              data-project-rail-item="toggle"
              className={`${RAIL_BUTTON_BASE_CLASS} border-transparent bg-transparent text-muted-foreground hover:border-border hover:bg-accent hover:text-foreground`}
            />
          }
        >
          {props.open ? (
            <PanelRightCloseIcon className="size-3.5" />
          ) : (
            <PanelRightOpenIcon className="size-3.5" />
          )}
        </TooltipTrigger>
        <TooltipPopup side="left">{toggleLabel}</TooltipPopup>
      </Tooltip>

      <div className="h-px w-5 bg-border/70" aria-hidden="true" />

      {workspaceCoreItems.map(renderRailButton)}

      {secondaryItems.length > 0 ? (
        <>
          <div className="h-px w-5 bg-border/70" aria-hidden="true" />
          {secondaryItems.map(renderRailButton)}
        </>
      ) : null}
    </aside>
  );
}
