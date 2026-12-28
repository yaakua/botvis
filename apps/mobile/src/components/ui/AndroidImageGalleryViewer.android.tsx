import { Image } from "expo-image";
import { useGT } from "gt-react-native";
import { useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import {
  Modal,
  ScrollView,
  StyleSheet,
  useWindowDimensions,
  View,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from "react-native";
import { Gesture, GestureDetector, GestureHandlerRootView } from "react-native-gesture-handler";
import Animated, {
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { useMediaActions } from "../../state/mediaActions";
import { MediaPreviewHeader } from "../MediaPreviewHeader";
import { MediaSourceCaption } from "../MediaSourceCaption";
import { AppActivityIndicator } from "./AppActivityIndicator";
import { AppText } from "./AppText";
import type { FilePreviewImage, FilePreviewImages } from "./FilePreviewModal.types";
import {
  IMAGE_PREVIEW_IDENTITY,
  IMAGE_PREVIEW_MAX_SCALE,
  clampImagePreviewTransform,
  computeFittedImageSize,
  computeFocalZoomTransform,
  resolveDoubleTapZoomScale,
  type ImagePreviewSize,
  type ImagePreviewTransform,
} from "./imagePreviewZoom.logic";

const ZOOM_TIMING = { duration: 200 };
const PAN_MIN_DISTANCE = 4;

function ZoomablePreviewImage(props: {
  readonly image: FilePreviewImage;
  readonly viewport: ImagePreviewSize;
  readonly active: boolean;
  readonly allowHorizontalGallerySwipe: boolean;
  readonly onZoomChange: (zoomed: boolean) => void;
}) {
  const gt = useGT();
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);
  const [lastUri, setLastUri] = useState(props.image.uri);
  if (lastUri !== props.image.uri) {
    setLastUri(props.image.uri);
    setLoaded(false);
    setFailed(false);
  }

  const scaleVal = useSharedValue(1);
  const translateX = useSharedValue(0);
  const translateY = useSharedValue(0);
  const viewportShared = useSharedValue<ImagePreviewSize>(props.viewport);
  const fittedShared = useSharedValue<ImagePreviewSize>(props.viewport);
  const sourceSizeRef = useRef<ImagePreviewSize | null>(null);
  const lastViewportRef = useRef<ImagePreviewSize>(props.viewport);
  const lastActiveRef = useRef(props.active);
  const allowGallerySwipeShared = useSharedValue(props.allowHorizontalGallerySwipe);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- pushes viewport, active page, and swipe props to Reanimated UI-thread shared values
  useLayoutEffect(() => {
    allowGallerySwipeShared.set(props.allowHorizontalGallerySwipe);
    if (
      lastViewportRef.current.width !== props.viewport.width ||
      lastViewportRef.current.height !== props.viewport.height
    ) {
      lastViewportRef.current = props.viewport;
      viewportShared.set(props.viewport);
      fittedShared.set(computeFittedImageSize(props.viewport, sourceSizeRef.current));
      scaleVal.set(1);
      translateX.set(0);
      translateY.set(0);
    }
    if (lastActiveRef.current !== props.active) {
      lastActiveRef.current = props.active;
      if (!props.active) {
        scaleVal.set(1);
        translateX.set(0);
        translateY.set(0);
      }
    }
  }, [
    allowGallerySwipeShared,
    fittedShared,
    props.active,
    props.allowHorizontalGallerySwipe,
    props.viewport,
    scaleVal,
    translateX,
    translateY,
    viewportShared,
  ]);

  const pinching = useSharedValue(false);
  const pinchStart = useSharedValue({
    transform: IMAGE_PREVIEW_IDENTITY,
    focalX: 0,
    focalY: 0,
    scale: 1,
    pointers: 0,
  });
  const panStart = useSharedValue({
    transform: IMAGE_PREVIEW_IDENTITY,
    translationX: 0,
    translationY: 0,
  });
  const wasZoomed = useSharedValue(false);

  const reportZoomChange = useEffectEvent((zoomed: boolean) => {
    props.onZoomChange(zoomed);
  });

  const [gesture] = useState(() => {
    const readTransform = (): ImagePreviewTransform => {
      "worklet";
      return {
        scale: scaleVal.get(),
        x: translateX.get(),
        y: translateY.get(),
      };
    };

    const applyTransform = (next: ImagePreviewTransform, animated: boolean) => {
      "worklet";
      if (animated) {
        scaleVal.set(withTiming(next.scale, ZOOM_TIMING));
        translateX.set(withTiming(next.x, ZOOM_TIMING));
        translateY.set(withTiming(next.y, ZOOM_TIMING));
      } else {
        scaleVal.set(next.scale);
        translateX.set(next.x);
        translateY.set(next.y);
      }
    };

    const syncZoomState = (scale: number) => {
      "worklet";
      const nextZoomed = scale > 1.02;
      if (nextZoomed !== wasZoomed.get()) {
        wasZoomed.set(nextZoomed);
        runOnJS(reportZoomChange)(nextZoomed);
      }
    };

    const pinch = Gesture.Pinch()
      .onStart((event) => {
        pinching.set(true);
        pinchStart.set({
          transform: readTransform(),
          focalX: event.focalX,
          focalY: event.focalY,
          scale: event.scale,
          pointers: event.numberOfPointers,
        });
      })
      .onUpdate((event) => {
        const start = pinchStart.get();
        if (event.numberOfPointers !== start.pointers) {
          pinchStart.set({
            transform: readTransform(),
            focalX: event.focalX,
            focalY: event.focalY,
            scale: event.scale,
            pointers: event.numberOfPointers,
          });
          return;
        }
        const rawScale = (start.transform.scale * event.scale) / Math.max(0.01, start.scale);
        const clampedScale = Math.min(Math.max(rawScale, 0.85), IMAGE_PREVIEW_MAX_SCALE);
        const viewport = viewportShared.get();
        const fitted = fittedShared.get();
        if (clampedScale < 1) {
          applyTransform({ scale: clampedScale, x: 0, y: 0 }, false);
          syncZoomState(1);
          return;
        }
        const next = computeFocalZoomTransform({
          current: start.transform,
          targetScale: clampedScale,
          focalX: event.focalX,
          focalY: event.focalY,
          viewport,
          fitted,
        });
        applyTransform(next, false);
        syncZoomState(next.scale);
      })
      .onFinalize(() => {
        pinching.set(false);
        const current = readTransform();
        const settled = clampImagePreviewTransform(
          current,
          viewportShared.get(),
          fittedShared.get(),
        );
        if (current.scale < 1) {
          applyTransform(IMAGE_PREVIEW_IDENTITY, true);
          syncZoomState(1);
        } else {
          applyTransform(settled, false);
          syncZoomState(settled.scale);
        }
        panStart.set({ ...panStart.get(), transform: settled });
      });

    const pan = Gesture.Pan()
      .minDistance(PAN_MIN_DISTANCE)
      .onTouchesDown((_event, manager) => {
        // When unzoomed inside a multi-image gallery, let horizontal swipes page the ScrollView.
        if (scaleVal.get() <= 1.02 && allowGallerySwipeShared.get()) {
          manager.fail();
        }
      })
      .onStart((event) => {
        panStart.set({
          transform: readTransform(),
          translationX: event.translationX,
          translationY: event.translationY,
        });
      })
      .onUpdate((event) => {
        if (pinching.get()) {
          panStart.set({
            transform: readTransform(),
            translationX: event.translationX,
            translationY: event.translationY,
          });
          return;
        }
        const start = panStart.get();
        if (start.transform.scale <= 1.02) {
          return;
        }
        const next = clampImagePreviewTransform(
          {
            scale: start.transform.scale,
            x: start.transform.x + event.translationX - start.translationX,
            y: start.transform.y + event.translationY - start.translationY,
          },
          viewportShared.get(),
          fittedShared.get(),
        );
        applyTransform(next, false);
      });

    const doubleTap = Gesture.Tap()
      .numberOfTaps(2)
      .maxDistance(28)
      .onEnd((event, success) => {
        if (!success) return;
        const current = readTransform();
        const viewport = viewportShared.get();
        const fitted = fittedShared.get();
        const targetScale = resolveDoubleTapZoomScale(current.scale, viewport, fitted);
        const next = computeFocalZoomTransform({
          current,
          targetScale,
          focalX: event.x,
          focalY: event.y,
          viewport,
          fitted,
        });
        applyTransform(next, true);
        syncZoomState(next.scale);
      });

    return Gesture.Simultaneous(doubleTap, pinch, pan);
  });

  const animatedStyle = useAnimatedStyle(() => ({
    transform: [
      { translateX: translateX.get() },
      { translateY: translateY.get() },
      { scale: scaleVal.get() },
    ],
  }));

  if (!props.image.uri) {
    return (
      <View
        style={{ width: props.viewport.width, height: props.viewport.height }}
        className="items-center justify-center"
      >
        <AppActivityIndicator color="#ffffff" accessibilityLabel={gt("Loading…")} />
      </View>
    );
  }

  return (
    <GestureDetector gesture={gesture}>
      <View
        style={{
          width: props.viewport.width,
          height: props.viewport.height,
          overflow: "hidden",
        }}
        className="items-center justify-center"
      >
        <Animated.View
          style={[
            {
              width: props.viewport.width,
              height: props.viewport.height,
            },
            animatedStyle,
          ]}
        >
          <Image
            source={{ uri: props.image.uri }}
            contentFit="contain"
            cachePolicy="memory-disk"
            onLoad={(event) => {
              setLoaded(true);
              setFailed(false);
              const { width, height } = event.source;
              if (width > 0 && height > 0) {
                const nextSource = { width, height };
                sourceSizeRef.current = nextSource;
                fittedShared.set(computeFittedImageSize(viewportShared.get(), nextSource));
              }
            }}
            onError={() => {
              setLoaded(true);
              setFailed(true);
            }}
            style={{ width: "100%", height: "100%" }}
          />
        </Animated.View>
        {!loaded ? (
          <View
            pointerEvents="none"
            style={StyleSheet.absoluteFill}
            className="items-center justify-center"
          >
            <AppActivityIndicator color="#ffffff" accessibilityLabel={gt("Loading…")} />
          </View>
        ) : failed ? (
          <View
            pointerEvents="none"
            style={StyleSheet.absoluteFill}
            className="items-center justify-center px-6"
          >
            <AppText className="text-center text-sm text-white/80">
              {gt("Image unavailable")}
            </AppText>
          </View>
        ) : null}
      </View>
    </GestureDetector>
  );
}

/**
 * Android fullscreen image & gallery viewer with a non-overlapping flex layout
 * (header above, zoomable/pannable stage in the center, compact collapsible source
 * caption below) and smooth UI-thread pinch zoom, double-tap zoom, and 2D pan.
 */
export function AndroidImageGalleryViewer(props: {
  readonly source: FilePreviewImages;
  readonly onRequestClose: () => void;
}) {
  const gt = useGT();
  const insets = useSafeAreaInsets();
  const window = useWindowDimensions();
  const { images } = props.source;
  const clampedInitialIndex = Math.min(
    Math.max(0, props.source.selectedIndex),
    Math.max(0, images.length - 1),
  );
  const [currentIndex, setCurrentIndex] = useState(clampedInitialIndex);
  const [isZoomed, setIsZoomed] = useState(false);
  const [stageSize, setStageSize] = useState<ImagePreviewSize>({
    width: Math.max(0, window.width - (insets.left ?? 0) - (insets.right ?? 0)),
    height: Math.max(0, window.height - (insets.top ?? 0) - (insets.bottom ?? 0) - 56),
  });

  const activeIndex = Math.min(Math.max(0, currentIndex), Math.max(0, images.length - 1));
  const currentImage = images[activeIndex];
  const mediaActions = useMediaActions(currentImage?.actionsSource, props.onRequestClose);
  const isCompactLandscape = window.height < 480;
  const hasMultiple = images.length > 1;
  const counterText = hasMultiple ? `${activeIndex + 1} / ${images.length}` : undefined;

  const handleMomentumScrollEnd = (event: NativeSyntheticEvent<NativeScrollEvent>) => {
    if (stageSize.width <= 0) return;
    const next = Math.round(event.nativeEvent.contentOffset.x / stageSize.width);
    const bounded = Math.min(Math.max(0, next), Math.max(0, images.length - 1));
    if (bounded !== currentIndex) {
      setCurrentIndex(bounded);
      setIsZoomed(false);
    }
  };

  return (
    <Modal
      visible
      animationType="fade"
      presentationStyle="fullScreen"
      statusBarTranslucent
      navigationBarTranslucent
      supportedOrientations={["portrait", "landscape"]}
      onRequestClose={props.onRequestClose}
    >
      <GestureHandlerRootView style={{ flex: 1, backgroundColor: "#000000" }}>
        <View
          className="flex-1 bg-black"
          style={{
            paddingTop: insets.top ?? 0,
            paddingBottom: insets.bottom ?? 0,
            paddingLeft: insets.left ?? 0,
            paddingRight: insets.right ?? 0,
          }}
        >
          <MediaPreviewHeader
            title={currentImage?.name ?? gt("Image")}
            counterText={counterText}
            media={currentImage?.actionsSource ? mediaActions : undefined}
            showSourceCaption={false}
            closeAccessibilityLabel={gt("Close image")}
            onClose={props.onRequestClose}
          />

          <View
            className="flex-1 overflow-hidden bg-black"
            onLayout={(event) => {
              const { width, height } = event.nativeEvent.layout;
              if (width > 0 && height > 0) {
                setStageSize((prev) =>
                  Math.abs(prev.width - width) < 0.5 && Math.abs(prev.height - height) < 0.5
                    ? prev
                    : { width, height },
                );
              }
            }}
          >
            {stageSize.width > 0 && stageSize.height > 0 ? (
              hasMultiple ? (
                <ScrollView
                  key={`${stageSize.width}:${stageSize.height}`}
                  horizontal
                  pagingEnabled
                  scrollEnabled={!isZoomed}
                  contentOffset={{ x: activeIndex * stageSize.width, y: 0 }}
                  showsHorizontalScrollIndicator={false}
                  showsVerticalScrollIndicator={false}
                  onMomentumScrollEnd={handleMomentumScrollEnd}
                  style={{ width: stageSize.width, height: stageSize.height }}
                >
                  {images.map((item, index) => (
                    <ZoomablePreviewImage
                      key={item.uri ?? `pending:${index}`}
                      image={item}
                      viewport={stageSize}
                      active={index === activeIndex}
                      allowHorizontalGallerySwipe
                      onZoomChange={(zoomed) => {
                        if (index === activeIndex) setIsZoomed(zoomed);
                      }}
                    />
                  ))}
                </ScrollView>
              ) : currentImage ? (
                <ZoomablePreviewImage
                  image={currentImage}
                  viewport={stageSize}
                  active
                  allowHorizontalGallerySwipe={false}
                  onZoomChange={setIsZoomed}
                />
              ) : null
            ) : null}
          </View>

          {!isCompactLandscape && currentImage?.actionsSource ? (
            <MediaSourceCaption source={mediaActions.title} collapsible />
          ) : null}
        </View>
      </GestureHandlerRootView>
    </Modal>
  );
}
