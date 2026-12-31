import { createContext } from "react";
import type { SharedValue } from "react-native-reanimated";
import type { PhoneDrawerTouchClaim } from "./phoneSessionDrawer.logic";

export interface PhoneSessionDrawerHandle {
  readonly open: () => void;
  readonly openToSearch: () => void;
  readonly close: () => void;
  readonly isOpen: () => boolean;
  readonly handleBack: () => boolean;
}

export interface PhoneSessionDrawerGestureLockContextValue {
  readonly claim: SharedValue<PhoneDrawerTouchClaim>;
}

export const OpenPhoneSessions = createContext<(() => void) | undefined>(undefined);
export const PhoneSessionDrawerMounted = createContext(false);
export const PhoneSessionDrawerControl = createContext<PhoneSessionDrawerHandle | undefined>(
  undefined,
);
export const PhoneSessionDrawerGestureLock = createContext<
  PhoneSessionDrawerGestureLockContextValue | undefined
>(undefined);

/**
 * Width of the temporary phone sidebar drawer.
 * Always leaves a visible right-side peek of the active chat (>= 72pt or ~18% of screen width)
 * so the user can see the conversation detail page and tap or swipe left to return immediately.
 */
export function phoneDrawerWidth(windowWidth: number): number {
  const peek = Math.max(72, Math.round(windowWidth * 0.18));
  return Math.min(360, Math.max(220, windowWidth - peek));
}
