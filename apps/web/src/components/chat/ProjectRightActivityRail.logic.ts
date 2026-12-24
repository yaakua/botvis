export type ProjectActivityRailTarget =
  | { readonly kind: "browser" }
  | { readonly kind: "terminal" }
  | { readonly kind: "files" }
  | { readonly kind: "diff" }
  | { readonly kind: "device" }
  | { readonly kind: "side-chat" }
  | { readonly kind: "fleet" }
  | { readonly kind: "feature"; readonly featureSurfaceId: string };

export interface ProjectActivityRailSurfaceLike {
  readonly id: string;
  readonly kind: string;
  readonly featureSurfaceId?: string | undefined;
}

export type ProjectActivityRailAction =
  | { readonly kind: "close" }
  | { readonly kind: "activate"; readonly surfaceId: string }
  | { readonly kind: "open"; readonly target: ProjectActivityRailTarget };

function matchesProjectActivityRailTarget(
  target: ProjectActivityRailTarget,
  surface: ProjectActivityRailSurfaceLike,
): boolean {
  switch (target.kind) {
    case "browser":
      return surface.kind === "preview";
    case "terminal":
      return surface.kind === "terminal";
    case "files":
      return surface.kind === "files" || surface.kind === "file";
    case "diff":
      return surface.kind === "diff";
    case "device":
      return surface.kind === "device";
    case "side-chat":
      return surface.kind === "side-chat";
    case "fleet":
      return surface.kind === "fleet";
    case "feature":
      return surface.kind === "feature" && surface.featureSurfaceId === target.featureSurfaceId;
  }
}

export function isProjectActivityRailTargetActive(
  target: ProjectActivityRailTarget,
  isRightPanelOpen: boolean,
  activeSurface: ProjectActivityRailSurfaceLike | null | undefined,
): boolean {
  if (!isRightPanelOpen || !activeSurface) return false;
  return matchesProjectActivityRailTarget(target, activeSurface);
}

function findMatchingOpenSurface(
  target: ProjectActivityRailTarget,
  openSurfaces: ReadonlyArray<ProjectActivityRailSurfaceLike>,
): ProjectActivityRailSurfaceLike | undefined {
  if (target.kind === "files") {
    return (
      openSurfaces.find((surface) => surface.kind === "files") ??
      openSurfaces.find((surface) => surface.kind === "file")
    );
  }
  return openSurfaces.find((surface) => matchesProjectActivityRailTarget(target, surface));
}

export function resolveProjectActivityRailAction(
  target: ProjectActivityRailTarget,
  isRightPanelOpen: boolean,
  activeSurface: ProjectActivityRailSurfaceLike | null | undefined,
  openSurfaces: ReadonlyArray<ProjectActivityRailSurfaceLike>,
): ProjectActivityRailAction {
  if (isProjectActivityRailTargetActive(target, isRightPanelOpen, activeSurface)) {
    return { kind: "close" };
  }
  const existing = findMatchingOpenSurface(target, openSurfaces);
  if (existing) {
    return { kind: "activate", surfaceId: existing.id };
  }
  return { kind: "open", target };
}
