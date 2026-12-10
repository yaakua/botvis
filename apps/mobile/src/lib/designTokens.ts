export const MOBILE_SHAPE = {
  group: { ios: 24, android: 28 },
  toast: 26,
  glass: 32,
} as const;

export const MOBILE_MOTION = {
  adjust: 120,
  enter: 200,
  exit: 150,
  pressDown: 75,
} as const;

/** Unified damped spring physics matching fluid-ui-motion across platforms. */
export const MOBILE_SPRING_PHYSICS = {
  /** ~2% overshoot: button rebounds, switches, icon morphs, digit rolls. */
  snappy: { stiffness: 480, damping: 34, mass: 1 },
  /** ~0.7% overshoot: sliding pills, toasts, sheets, smooth snaps. */
  smooth: { stiffness: 360, damping: 32, mass: 1 },
  /** ~13% rebound: checkmark pops, selection dots, copied confirmation. */
  bouncy: { stiffness: 420, damping: 22, mass: 1 },
} as const;

export const MOBILE_PRESS_SCALE = {
  button: 0.97,
  pill: 0.96,
  icon: 0.92,
  row: 0.99,
} as const;
