import { describe, expect, it } from "vite-plus/test";

import {
  IMAGE_PREVIEW_IDENTITY,
  clampImagePreviewTransform,
  computeFittedImageSize,
  computeFocalZoomTransform,
  resolveDoubleTapZoomScale,
} from "./imagePreviewZoom.logic";

describe("imagePreviewZoom.logic", () => {
  it("computes fitted contain dimensions for portrait, landscape, and unknown images", () => {
    const viewport = { width: 360, height: 640 };

    // Tall phone screenshot (1080x2400 -> aspect 0.45): fits height, narrower than viewport.
    expect(computeFittedImageSize(viewport, { width: 1080, height: 2400 })).toEqual({
      width: 288,
      height: 640,
    });

    // Wide landscape photo (1920x1080): fits width, shorter than viewport.
    expect(computeFittedImageSize(viewport, { width: 1920, height: 1080 })).toEqual({
      width: 360,
      height: 202.5,
    });

    // Unknown dimensions fall back to the viewport size.
    expect(computeFittedImageSize(viewport, null)).toEqual(viewport);
  });

  it("clamps pan offsets to the scaled fitted image edges so top/bottom/sides are reachable without dead space", () => {
    const viewport = { width: 360, height: 640 };
    const fitted = computeFittedImageSize(viewport, { width: 1080, height: 2400 }); // 288x640

    // At 1x, always snaps to identity.
    expect(clampImagePreviewTransform({ scale: 1, x: 50, y: -80 }, viewport, fitted)).toEqual(
      IMAGE_PREVIEW_IDENTITY,
    );

    // At 2.5x: scaled is 720x1600 -> maxX = (720-360)/2 = 180, maxY = (1600-640)/2 = 480.
    expect(clampImagePreviewTransform({ scale: 2.5, x: 999, y: -999 }, viewport, fitted)).toEqual({
      scale: 2.5,
      x: 180,
      y: -480,
    });

    // For a wide landscape image (360x202.5) at 2x -> scaled is 720x405 (still shorter than 640 height),
    // so horizontal pan allows +/-180 while vertical stays centered at 0.
    const wideFitted = computeFittedImageSize(viewport, { width: 1920, height: 1080 });
    expect(clampImagePreviewTransform({ scale: 2, x: -500, y: 120 }, viewport, wideFitted)).toEqual(
      {
        scale: 2,
        x: -180,
        y: 0,
      },
    );
  });

  it("anchors focal-point zoom on the tapped or pinched location and resets cleanly on double-tap", () => {
    const viewport = { width: 360, height: 640 };
    const fitted = computeFittedImageSize(viewport, { width: 1080, height: 2400 });

    // Double-tap near the top edge (y = 40) brings the top edge into view cleanly.
    const zoomedTop = computeFocalZoomTransform({
      current: IMAGE_PREVIEW_IDENTITY,
      targetScale: 2.5,
      focalX: 180,
      focalY: 40,
      viewport,
      fitted,
    });
    expect(zoomedTop.scale).toBe(2.5);
    expect(zoomedTop.y).toBe(420);

    // Double-tap again when zoomed resets back to 1x.
    expect(resolveDoubleTapZoomScale(zoomedTop.scale, viewport, fitted)).toBe(1);
    expect(
      computeFocalZoomTransform({
        current: zoomedTop,
        targetScale: 1,
        focalX: 180,
        focalY: 320,
        viewport,
        fitted,
      }),
    ).toEqual(IMAGE_PREVIEW_IDENTITY);
  });

  it("scales ultra-tall screenshots to fill viewport width on double-tap", () => {
    const viewport = { width: 360, height: 640 };
    const ultraTall = computeFittedImageSize(viewport, { width: 1080, height: 6000 }); // 115.2x640
    expect(resolveDoubleTapZoomScale(1, viewport, ultraTall)).toBeCloseTo(3.125, 3);
  });
});
