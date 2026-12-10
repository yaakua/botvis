export type NumberRollDirection = "up" | "down" | null;

export interface AnimatedNumberCharacter {
  /** Stable slot index counted from the right for digits so place values align across length changes. */
  readonly slotKey: string;
  readonly char: string;
  readonly isDigit: boolean;
  readonly changed: boolean;
}

const DIGIT_RE = /^[0-9]$/;

export function computeNumberRollDirection(previous: number, next: number): NumberRollDirection {
  if (Number.isNaN(previous) || Number.isNaN(next) || previous === next) {
    return null;
  }
  return next > previous ? "up" : "down";
}

/**
 * Splits `nextText` into renderable characters and marks only the characters
 * whose value changed relative to `previousText` (aligned from the right so
 * ones/tens/hundreds columns stay anchored when crossing 9 -> 10).
 */
export function diffAnimatedNumberCharacters(
  previousText: string | null,
  nextText: string,
): ReadonlyArray<AnimatedNumberCharacter> {
  const nextChars = Array.from(nextText);
  const prevChars = previousText === null ? null : Array.from(previousText);

  return nextChars.map((char, index) => {
    const rightIndex = nextChars.length - 1 - index;
    const isDigit = DIGIT_RE.test(char);
    const prevIndex = prevChars === null ? -1 : prevChars.length - 1 - rightIndex;
    const prevChar = prevChars !== null && prevIndex >= 0 ? prevChars[prevIndex] : undefined;
    const changed = prevChars !== null && prevChar !== char;

    return {
      slotKey: isDigit ? `d-${rightIndex}` : `c-${rightIndex}-${char}`,
      char,
      isDigit,
      changed,
    };
  });
}

export function clampProgress(progress: number): number {
  if (!Number.isFinite(progress)) return 0;
  return Math.min(1, Math.max(0, progress));
}

export interface SlidingIndicatorRect {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

export function computeRelativeIndicatorRect(
  containerRect: Pick<DOMRect, "left" | "top">,
  targetRect: Pick<DOMRect, "left" | "top" | "width" | "height">,
  scroll: { readonly scrollLeft: number; readonly scrollTop: number },
  border: { readonly clientLeft: number; readonly clientTop: number },
): SlidingIndicatorRect | null {
  if (targetRect.width <= 0 || targetRect.height <= 0) {
    return null;
  }
  return {
    left: targetRect.left - containerRect.left + scroll.scrollLeft - border.clientLeft,
    top: targetRect.top - containerRect.top + scroll.scrollTop - border.clientTop,
    width: targetRect.width,
    height: targetRect.height,
  };
}
