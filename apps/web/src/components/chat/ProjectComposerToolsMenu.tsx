import { msg, useGT, useMessages } from "gt-react";
import {
  FileDiff,
  Files,
  Globe2,
  MessagesSquare,
  NetworkIcon,
  Smartphone,
  TerminalSquare,
} from "lucide-react";
import type { ComponentType } from "react";

import { withoutHiddenProductSurfaces } from "~/product/productFlags";
import { useShownProductRightPanelSurfaces } from "~/product/ProductSlots";
import type { RightPanelSurface } from "~/rightPanelStore";
import { hiddenFeatureSurfaceIdsForMode } from "../RightPanelTabs";
import { ChatComposerToolsMenu } from "./ChatComposerToolsMenu";
import {
  resolveProjectToolsTriggerIndicator,
  type ChatToolsMenuGroup,
  type ChatToolsMenuItem,
} from "./ChatComposerToolsMenu.logic";
import { swarmLabels, type swarmBatches } from "./fleet";
import {
  isProjectActivityRailTargetActive,
  resolveProjectActivityRailAction,
  type ProjectActivityRailTarget,
} from "./ProjectRightActivityRail.logic";

type FleetBatchSummary = ReturnType<typeof swarmBatches>[number];

const UNAVAILABLE_HINTS = {
  browser: msg("Only available in the desktop app."),
  terminal: msg("Available when a project is open."),
  files: msg("Available when a project is open."),
  diff: msg("Available for Git repositories."),
  device: msg("Available from a thread."),
  sideChat: msg("Available after the first message."),
} as const;

interface ProjectToolDef {
  readonly id: string;
  readonly label: string;
  readonly shortcut: string;
  readonly icon: ComponentType<{ readonly className?: string }>;
  readonly target: ProjectActivityRailTarget;
  readonly available: boolean;
  readonly disabledReason: string;
}

export interface ProjectComposerToolsMenuProps {
  readonly open: boolean;
  readonly surfaces: ReadonlyArray<RightPanelSurface>;
  readonly activeSurface: RightPanelSurface | null;
  readonly onCloseRightPanel: () => void;
  readonly onActivateSurface: (surface: RightPanelSurface) => void;
  readonly onAddBrowser: () => void;
  readonly onAddTerminal: () => void;
  readonly onAddFiles: () => void;
  readonly onAddDiff: () => void;
  readonly onAddDevice: () => void;
  readonly onAddSideChat?: (() => void) | undefined;
  readonly onAddFleetBoard?: (() => void) | undefined;
  readonly fleetBatch?: FleetBatchSummary | undefined;
  readonly onAddFeatureSurface: (featureSurfaceId: string) => void;
  readonly browserAvailable: boolean;
  readonly terminalAvailable: boolean;
  readonly filesAvailable: boolean;
  readonly diffAvailable: boolean;
  readonly deviceAvailable: boolean;
  readonly sideChatAvailable: boolean;
  readonly sideChatDisabledReason: string | null;
}

export function ProjectComposerToolsMenu(props: ProjectComposerToolsMenuProps) {
  const gt = useGT();
  const messages = useMessages();
  const shownFeatureSurfaces = useShownProductRightPanelSurfaces();
  const hiddenFeatureIds = new Set(hiddenFeatureSurfaceIdsForMode(false));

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
      case "fleet":
        props.onAddFleetBoard?.();
        return;
      case "feature":
        props.onAddFeatureSurface(target.featureSurfaceId);
        return;
    }
  };

  const toMenuItem = (item: ProjectToolDef): ChatToolsMenuItem => ({
    id: item.id,
    label: item.label,
    icon: item.icon,
    shortcut: item.shortcut,
    active: isProjectActivityRailTargetActive(item.target, props.open, props.activeSurface),
    disabled: !item.available,
    disabledReason: item.available ? undefined : item.disabledReason,
    onSelect: () => handleSelectTarget(item.target),
    dataAttributes: {
      "data-project-rail-item": item.id,
    },
  });

  const currentChatItems: ReadonlyArray<ChatToolsMenuItem> = withoutHiddenProductSurfaces([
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
      id: "terminal",
      label: msg("Terminal"),
      shortcut: "T",
      icon: TerminalSquare,
      target: { kind: "terminal" } as const,
      available: props.terminalAvailable,
      disabledReason: messages(UNAVAILABLE_HINTS.terminal),
    },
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
      id: "device",
      label: msg("Device"),
      shortcut: "M",
      icon: Smartphone,
      target: { kind: "device" } as const,
      available: props.deviceAvailable,
      disabledReason: messages(UNAVAILABLE_HINTS.device),
    },
  ] as const).map((item) => toMenuItem({ ...item, label: messages(item.label) }));

  const workflowItems: ChatToolsMenuItem[] = [];

  if (props.fleetBatch && props.onAddFleetBoard) {
    const batch = props.fleetBatch;
    const phaseText = swarmLabels(gt)[batch.phase];
    const badgeTone =
      batch.phase === "blocked"
        ? "destructive"
        : batch.phase === "waiting"
          ? "warning"
          : batch.phase === "working"
            ? "running"
            : "muted";
    workflowItems.push({
      id: "fleet",
      label: gt("Fleet Board"),
      icon: NetworkIcon,
      shortcut: "Alt+S",
      active: isProjectActivityRailTargetActive({ kind: "fleet" }, props.open, props.activeSurface),
      badgeLabel: `${batch.done}/${batch.count}`,
      badgeTone,
      onSelect: () => handleSelectTarget({ kind: "fleet" }),
      dataAttributes: {
        "data-project-rail-item": "fleet",
        "aria-label": `${gt("Fleet Board")} (Alt+S) · ${phaseText} · ${batch.done}/${batch.count}`,
      },
    });
  }

  if (props.onAddSideChat) {
    for (const item of withoutHiddenProductSurfaces([
      {
        id: "side-chat",
        label: msg("Side chat"),
        shortcut: "S",
        icon: MessagesSquare,
        target: { kind: "side-chat" } as const,
        available: props.sideChatAvailable && !props.sideChatDisabledReason,
        disabledReason: props.sideChatDisabledReason ?? messages(UNAVAILABLE_HINTS.sideChat),
      },
    ] as const)) {
      workflowItems.push(toMenuItem({ ...item, label: messages(item.label) }));
    }
  }

  for (const surface of shownFeatureSurfaces) {
    if (hiddenFeatureIds.has(surface.id)) continue;
    workflowItems.push(
      toMenuItem({
        id: surface.id,
        label: messages(surface.label),
        shortcut: surface.shortcut,
        icon: surface.icon,
        target: { kind: "feature", featureSurfaceId: surface.id },
        available: true,
        disabledReason: "",
      }),
    );
  }

  const groups: ChatToolsMenuGroup[] = [
    {
      id: "current",
      label: gt("Current chat"),
      items: currentChatItems,
    },
    ...(workflowItems.length > 0
      ? [
          {
            id: "workflows",
            label: gt("Tools & workflows"),
            items: workflowItems,
          },
        ]
      : []),
  ];

  const indicator = resolveProjectToolsTriggerIndicator(props.fleetBatch);
  const label = gt("Chat tools");

  return (
    <ChatComposerToolsMenu
      label={label}
      tooltipLabel={
        props.fleetBatch
          ? `${label} · ${gt("Fleet Board")} ${props.fleetBatch.done}/${props.fleetBatch.count}`
          : label
      }
      groups={groups}
      indicator={indicator}
    />
  );
}
