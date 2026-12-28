import type { MenuAction } from "@react-native-menu/menu";
import { isValidElement, type ReactNode } from "react";
import type { AppBarPillAction } from "./AppBar.types";

export interface WorkspaceAppBarProps {
  readonly title: string;
  readonly titleContent?: ReactNode;
  readonly pillAction?: AppBarPillAction;
  readonly search?: {
    readonly accessibilityLabel: string;
    readonly active: boolean;
    readonly field: ReactNode;
    readonly onOpen: () => void;
    readonly onClose: () => void;
  };
  /** Stays trailing while searching, so it never moves and still narrows the results. */
  readonly filter?: {
    readonly accessibilityLabel: string;
    readonly icon:
      | "ellipsis"
      | "line.3.horizontal.decrease.circle"
      | "line.3.horizontal.decrease.circle.fill";
    readonly actions: MenuAction[];
    readonly onSelect: (id: string) => void;
  };
}

function areMenuActionAttributesEqual(
  prev: MenuAction["attributes"],
  next: MenuAction["attributes"],
): boolean {
  if (prev === next) return true;
  if (!prev || !next) return false;
  return (
    prev.disabled === next.disabled &&
    prev.destructive === next.destructive &&
    prev.hidden === next.hidden &&
    prev.keepsMenuPresented === next.keepsMenuPresented
  );
}

function areMenuActionsEqual(
  prev: ReadonlyArray<MenuAction> | undefined,
  next: ReadonlyArray<MenuAction> | undefined,
): boolean {
  if (prev === next) return true;
  if (!prev || !next || prev.length !== next.length) return false;
  for (let i = 0; i < prev.length; i += 1) {
    const a = prev[i];
    const b = next[i];
    if (!a || !b) return false;
    if (
      a.id !== b.id ||
      a.title !== b.title ||
      a.subtitle !== b.subtitle ||
      a.state !== b.state ||
      a.image !== b.image ||
      a.imageColor !== b.imageColor ||
      a.titleColor !== b.titleColor ||
      a.displayInline !== b.displayInline ||
      a.preferredElementSize !== b.preferredElementSize ||
      !areMenuActionAttributesEqual(a.attributes, b.attributes) ||
      !areMenuActionsEqual(a.subactions, b.subactions)
    ) {
      return false;
    }
  }
  return true;
}

function areReactNodesShallowEqual(prev: ReactNode, next: ReactNode): boolean {
  if (Object.is(prev, next)) return true;
  if (!isValidElement(prev) || !isValidElement(next)) return false;
  if (prev.type !== next.type || prev.key !== next.key) return false;
  const prevProps = prev.props as Record<string, unknown>;
  const nextProps = next.props as Record<string, unknown>;
  const prevKeys = Object.keys(prevProps);
  const nextKeys = Object.keys(nextProps);
  if (prevKeys.length !== nextKeys.length) return false;
  for (const key of prevKeys) {
    if (!Object.prototype.hasOwnProperty.call(nextProps, key)) return false;
    if (!Object.is(prevProps[key], nextProps[key])) return false;
  }
  return true;
}

/**
 * Checks whether two WorkspaceAppBar projections produce the same native bar UI.
 * Callback props are routed through the store's latest snapshot so equivalent commits
 * do not force synchronous Jetpack Compose / RNHostView recompositions during useLayoutEffect.
 */
export function areWorkspaceAppBarPropsEquivalent(
  prev: WorkspaceAppBarProps,
  next: WorkspaceAppBarProps,
): boolean {
  if (prev.title !== next.title) return false;
  if (!areReactNodesShallowEqual(prev.titleContent, next.titleContent)) return false;

  if ((prev.pillAction === undefined) !== (next.pillAction === undefined)) return false;
  if (prev.pillAction && next.pillAction) {
    if (prev.pillAction.label !== next.pillAction.label) return false;
    if (prev.pillAction.accessibilityLabel !== next.pillAction.accessibilityLabel) return false;
    if (prev.pillAction.icon !== next.pillAction.icon) return false;
  }

  if ((prev.search === undefined) !== (next.search === undefined)) return false;
  if (prev.search && next.search) {
    // Always re-emit while search is open so the controlled SearchField stays live.
    if (prev.search.active || next.search.active) return false;
    if (prev.search.accessibilityLabel !== next.search.accessibilityLabel) return false;
  }

  if ((prev.filter === undefined) !== (next.filter === undefined)) return false;
  if (prev.filter && next.filter) {
    if (prev.filter.accessibilityLabel !== next.filter.accessibilityLabel) return false;
    if (prev.filter.icon !== next.filter.icon) return false;
    if (!areMenuActionsEqual(prev.filter.actions, next.filter.actions)) return false;
  }

  return true;
}

export function createWorkspaceAppBarStore() {
  let owner: object | null = null;
  let content: WorkspaceAppBarProps | null = null;
  let latest: WorkspaceAppBarProps | null = null;
  const listeners = new Set<() => void>();
  const emit = () => {
    for (const listener of listeners) listener();
  };
  return {
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    get: () => content,
    set: (nextOwner: object, next: WorkspaceAppBarProps) => {
      latest = next;
      if (
        owner === nextOwner &&
        content !== null &&
        areWorkspaceAppBarPropsEquivalent(content, next)
      ) {
        return;
      }
      owner = nextOwner;
      content = next;
      emit();
    },
    clear: (previousOwner: object) => {
      if (owner !== previousOwner) return;
      owner = null;
      content = null;
      latest = null;
      emit();
    },
    invokePillAction: () => {
      latest?.pillAction?.onPress();
    },
    invokeSearchOpen: () => {
      latest?.search?.onOpen();
    },
    invokeSearchClose: () => {
      latest?.search?.onClose();
    },
    invokeFilterSelect: (id: string) => {
      latest?.filter?.onSelect(id);
    },
  };
}
