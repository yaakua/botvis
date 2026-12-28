const IMAGE_PREVIEW_MIN_SCALE = 1;
export const IMAGE_PREVIEW_MAX_SCALE = 6;
const IMAGE_PREVIEW_DEFAULT_DOUBLE_TAP_SCALE = 2.5;
const IMAGE_PREVIEW_MAX_DOUBLE_TAP_SCALE = 4.5;

export interface ImagePreviewSize {
  readonly width: number;
  readonly height: number;
}

export interface ImagePreviewTransform {
  readonly scale: number;
  readonly x: number;
  readonly y: number;
}

export const IMAGE_PREVIEW_IDENTITY: ImagePreviewTransform = {
  scale: 1,
  x: 0,
  y: 0,
};

/**
 * Computes the fitted size of an image rendered with `contentFit="contain"` inside
 * `viewport`. Falls back to `viewport` when natural dimensions have not arrived yet.
 */
export function computeFittedImageSize(
  viewport: ImagePreviewSize,
  source: ImagePreviewSize | null,
): ImagePreviewSize {
  "worklet";
  if (viewport.width <= 0 || viewport.height <= 0) {
    return { width: 0, height: 0 };
  }
  if (
    source === null ||
    !Number.isFinite(source.width) ||
    !Number.isFinite(source.height) ||
    source.width <= 0 ||
    source.height <= 0
  ) {
    return { width: viewport.width, height: viewport.height };
  }
  const scale = Math.min(viewport.width / source.width, viewport.height / source.height);
  return {
    width: source.width * scale,
    height: source.height * scale,
  };
}

/**
 * Clamps scale and 2D pan offsets against the fitted image bounds inside `viewport`
 * so users can pan all the way to every edge (top, bottom, left, right) without
 * drifting into empty margin.
 */
export function clampImagePreviewTransform(
  transform: ImagePreviewTransform,
  viewport: ImagePreviewSize,
  fitted: ImagePreviewSize,
): ImagePreviewTransform {
  "worklet";
  const scale = Math.min(
    Math.max(transform.scale, IMAGE_PREVIEW_MIN_SCALE),
    IMAGE_PREVIEW_MAX_SCALE,
  );
  if (scale <= IMAGE_PREVIEW_MIN_SCALE + 0.001) {
    return IMAGE_PREVIEW_IDENTITY;
  }
  const baseWidth = fitted.width > 0 ? fitted.width : viewport.width;
  const baseHeight = fitted.height > 0 ? fitted.height : viewport.height;
  const maxX = Math.max(0, (baseWidth * scale - viewport.width) / 2);
  const maxY = Math.max(0, (baseHeight * scale - viewport.height) / 2);
  return {
    scale,
    x: Math.min(Math.max(transform.x, -maxX), maxX),
    y: Math.min(Math.max(transform.y, -maxY), maxY),
  };
}

/**
 * Computes the next transform when zooming around `(focalX, focalY)` (in viewport
 * coordinates) so the content point under the fingers or double-tap stays anchored.
 */
export function computeFocalZoomTransform(input: {
  readonly current: ImagePreviewTransform;
  readonly targetScale: number;
  readonly focalX: number;
  readonly focalY: number;
  readonly viewport: ImagePreviewSize;
  readonly fitted: ImagePreviewSize;
}): ImagePreviewTransform {
  "worklet";
  const { current, targetScale, focalX, focalY, viewport, fitted } = input;
  const clampedScale = Math.min(
    Math.max(targetScale, IMAGE_PREVIEW_MIN_SCALE),
    IMAGE_PREVIEW_MAX_SCALE,
  );
  if (clampedScale <= IMAGE_PREVIEW_MIN_SCALE + 0.001) {
    return IMAGE_PREVIEW_IDENTITY;
  }
  const relX = focalX - viewport.width / 2;
  const relY = focalY - viewport.height / 2;
  const contentX = (relX - current.x) / current.scale;
  const contentY = (relY - current.y) / current.scale;
  return clampImagePreviewTransform(
    {
      scale: clampedScale,
      x: relX - clampedScale * contentX,
      y: relY - clampedScale * contentY,
    },
    viewport,
    fitted,
  );
}

/** Resets to 1x when zoomed; otherwise zooms tall screenshots at least to viewport width. */
export function resolveDoubleTapZoomScale(
  currentScale: number,
  viewport: ImagePreviewSize,
  fitted: ImagePreviewSize,
): number {
  "worklet";
  if (currentScale > 1.05) {
    return IMAGE_PREVIEW_MIN_SCALE;
  }
  const widthFillScale = fitted.width > 0 && viewport.width > 0 ? viewport.width / fitted.width : 1;
  return Math.min(
    IMAGE_PREVIEW_MAX_DOUBLE_TAP_SCALE,
    Math.max(IMAGE_PREVIEW_DEFAULT_DOUBLE_TAP_SCALE, widthFillScale),
  );
}
