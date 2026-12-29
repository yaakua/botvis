import { createContext } from "react";

export interface PhoneSessionDrawerHandle {
  readonly open: () => void;
  readonly close: () => void;
  readonly isOpen: () => boolean;
}

export const OpenPhoneSessions = createContext<(() => void) | undefined>(undefined);
export const PhoneSessionDrawerMounted = createContext(false);
export const PhoneSessionDrawerControl = createContext<PhoneSessionDrawerHandle | undefined>(
  undefined,
);

/**
 * Width of the temporary phone sidebar drawer.
 * Always leaves a visible right-side peek of the active chat (>= 72pt or ~18% of screen width)
 * so the user can see the conversation detail page and tap or swipe left to return immediately.
 */
export function phoneDrawerWidth(windowWidth: number): number {
  const peek = Math.max(72, Math.round(windowWidth * 0.18));
  return Math.min(360, Math.max(220, windowWidth - peek));
}
