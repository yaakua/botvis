import { use, useCallback, type ComponentProps, type ReactNode } from "react";
import {
  ScrollView,
  View,
  type LayoutChangeEvent,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  type StyleProp,
  type ViewStyle,
} from "react-native";
import {
  GestureDetector,
  GestureStateManager,
  useManualGesture,
} from "react-native-gesture-handler";
import { runOnJS, useSharedValue, type SharedValue } from "react-native-reanimated";
import { PhoneSessionDrawerGestureLock } from "./phoneSessionDrawer.context";
import {
  PHONE_DRAWER_LOCK_BLOCK,
  PHONE_DRAWER_LOCK_EDGE_ONLY,
  PHONE_DRAWER_LOCK_NONE,
  matchesPhoneDrawerTouchClaim,
  mergePhoneDrawerLockMode,
  resolveHorizontalScrollLockMode,
  shouldSuppressLongPressAfterDrag,
  type PhoneDrawerLockMode,
} from "./phoneSessionDrawer.logic";

export type PhoneDrawerGuardMode = "none" | "edge_only" | "block";

function toLockMode(mode: PhoneDrawerGuardMode): PhoneDrawerLockMode {
  switch (mode) {
    case "block":
      return PHONE_DRAWER_LOCK_BLOCK;
    case "edge_only":
      return PHONE_DRAWER_LOCK_EDGE_ONLY;
    default:
      return PHONE_DRAWER_LOCK_NONE;
  }
}

/**
 * Records a UI-thread horizontal-scroll lock claim on `DOWN` and immediately
 * fails itself so native scrolling, taps, and menus are never delayed.
 */
export function PhoneDrawerHorizontalScrollGuard({
  children,
  mode = "edge_only",
  lockModeValue,
  onDragSuppressChange,
  style,
  className,
}: {
  readonly children: ReactNode;
  readonly mode?: PhoneDrawerGuardMode | undefined;
  readonly lockModeValue?: SharedValue<PhoneDrawerLockMode> | undefined;
  readonly onDragSuppressChange?: ((suppressed: boolean) => void) | undefined;
  readonly style?: StyleProp<ViewStyle> | undefined;
  readonly className?: string | undefined;
}) {
  const drawerLock = use(PhoneSessionDrawerGestureLock);
  if (!drawerLock) {
    if (style !== undefined || className !== undefined) {
      return (
        <View style={style} className={className}>
          {children}
        </View>
      );
    }
    return children;
  }
  return (
    <ActivePhoneDrawerHorizontalScrollGuard
      claim={drawerLock.claim}
      staticMode={toLockMode(mode)}
      lockModeValue={lockModeValue}
      onDragSuppressChange={onDragSuppressChange}
      style={style}
      className={className}
    >
      {children}
    </ActivePhoneDrawerHorizontalScrollGuard>
  );
}

function ActivePhoneDrawerHorizontalScrollGuard({
  children,
  claim,
  staticMode,
  lockModeValue,
  onDragSuppressChange,
  style,
  className,
}: {
  readonly children: ReactNode;
  readonly claim: SharedValue<{
    readonly touchId: number;
    readonly absX: number;
    readonly absY: number;
    readonly mode: PhoneDrawerLockMode;
  }>;
  readonly staticMode: PhoneDrawerLockMode;
  readonly lockModeValue?: SharedValue<PhoneDrawerLockMode> | undefined;
  readonly onDragSuppressChange?: ((suppressed: boolean) => void) | undefined;
  readonly style?: StyleProp<ViewStyle> | undefined;
  readonly className?: string | undefined;
}) {
  const dragStartX = useSharedValue(0);
  const dragStartY = useSharedValue(0);
  const dragSuppressed = useSharedValue(false);
  const trackDragSuppression = onDragSuppressChange !== undefined;

  const notifyDragSuppress = useCallback(
    (suppressed: boolean) => {
      onDragSuppressChange?.(suppressed);
    },
    [onDragSuppressChange],
  );

  const guardGesture = useManualGesture({
    onTouchesDown: (event) => {
      "worklet";
      const resolvedMode = lockModeValue ? lockModeValue.get() : staticMode;
      const touch = event.allTouches[0];
      if (touch && resolvedMode !== PHONE_DRAWER_LOCK_NONE) {
        const current = claim.get();
        const nextMode = matchesPhoneDrawerTouchClaim(
          current,
          touch.id,
          touch.absoluteX,
          touch.absoluteY,
        )
          ? mergePhoneDrawerLockMode(current.mode, resolvedMode)
          : resolvedMode;
        claim.set({
          touchId: touch.id,
          absX: touch.absoluteX,
          absY: touch.absoluteY,
          mode: nextMode,
        });
      }
      if (trackDragSuppression && touch) {
        dragStartX.set(touch.absoluteX);
        dragStartY.set(touch.absoluteY);
        dragSuppressed.set(false);
        return;
      }
      GestureStateManager.fail(event.handlerTag);
    },
    onTouchesMove: (event) => {
      "worklet";
      if (!trackDragSuppression || dragSuppressed.get()) return;
      const touch = event.allTouches[0];
      if (!touch) return;
      if (
        shouldSuppressLongPressAfterDrag(
          touch.absoluteX - dragStartX.get(),
          touch.absoluteY - dragStartY.get(),
        )
      ) {
        dragSuppressed.set(true);
        runOnJS(notifyDragSuppress)(true);
      }
    },
    onTouchesUp: (event) => {
      "worklet";
      if (!trackDragSuppression) return;
      if (dragSuppressed.get()) {
        dragSuppressed.set(false);
        runOnJS(notifyDragSuppress)(false);
      }
      GestureStateManager.fail(event.handlerTag);
    },
    onTouchesCancel: (event) => {
      "worklet";
      if (!trackDragSuppression) return;
      if (dragSuppressed.get()) {
        dragSuppressed.set(false);
        runOnJS(notifyDragSuppress)(false);
      }
      GestureStateManager.fail(event.handlerTag);
    },
    onFinalize: () => {
      "worklet";
      if (trackDragSuppression && dragSuppressed.get()) {
        dragSuppressed.set(false);
        runOnJS(notifyDragSuppress)(false);
      }
    },
  });

  return (
    <GestureDetector gesture={guardGesture}>
      <View collapsable={false} style={style} className={className}>
        {children}
      </View>
    </GestureDetector>
  );
}

export type DrawerSafeHorizontalScrollViewProps = Omit<
  ComponentProps<typeof ScrollView>,
  "horizontal"
> & {
  readonly guardStyle?: StyleProp<ViewStyle> | undefined;
  readonly guardClassName?: string | undefined;
};

/**
 * Horizontal `ScrollView` that reports overflow and left-edge (`scrollX <= 1`)
 * state to `PhoneSessionDrawer` so horizontal scrolling never triggers the sidebar.
 */
export function DrawerSafeHorizontalScrollView(props: DrawerSafeHorizontalScrollViewProps) {
  const drawerLock = use(PhoneSessionDrawerGestureLock);
  const {
    guardStyle,
    guardClassName,
    onLayout,
    onContentSizeChange,
    onScroll,
    scrollEventThrottle,
    ...rest
  } = props;

  if (!drawerLock) {
    return (
      <ScrollView
        {...rest}
        horizontal
        onLayout={onLayout}
        onContentSizeChange={onContentSizeChange}
        onScroll={onScroll}
        scrollEventThrottle={scrollEventThrottle}
      />
    );
  }

  return (
    <GuardedHorizontalScrollView
      {...rest}
      claim={drawerLock.claim}
      guardStyle={guardStyle}
      guardClassName={guardClassName}
      onLayout={onLayout}
      onContentSizeChange={onContentSizeChange}
      onScroll={onScroll}
      scrollEventThrottle={scrollEventThrottle}
    />
  );
}

function GuardedHorizontalScrollView(
  props: DrawerSafeHorizontalScrollViewProps & {
    readonly claim: SharedValue<{
      readonly touchId: number;
      readonly absX: number;
      readonly absY: number;
      readonly mode: PhoneDrawerLockMode;
    }>;
  },
) {
  const {
    claim,
    guardStyle,
    guardClassName,
    onLayout,
    onContentSizeChange,
    onScroll,
    scrollEventThrottle,
    ...rest
  } = props;
  const contentWidth = useSharedValue(0);
  const layoutWidth = useSharedValue(0);
  const scrollX = useSharedValue(0);
  const lockMode = useSharedValue<PhoneDrawerLockMode>(PHONE_DRAWER_LOCK_NONE);

  const syncLockMode = useCallback(
    (nextContentWidth: number, nextLayoutWidth: number, nextScrollX: number) => {
      lockMode.set(
        resolveHorizontalScrollLockMode({
          contentWidth: nextContentWidth,
          layoutWidth: nextLayoutWidth,
          scrollX: nextScrollX,
        }),
      );
    },
    [lockMode],
  );

  const handleLayout = useCallback(
    (event: LayoutChangeEvent) => {
      const nextLayoutWidth = event.nativeEvent.layout.width;
      layoutWidth.set(nextLayoutWidth);
      syncLockMode(contentWidth.get(), nextLayoutWidth, scrollX.get());
      onLayout?.(event);
    },
    [contentWidth, layoutWidth, onLayout, scrollX, syncLockMode],
  );

  const handleContentSizeChange = useCallback(
    (width: number, height: number) => {
      contentWidth.set(width);
      syncLockMode(width, layoutWidth.get(), scrollX.get());
      onContentSizeChange?.(width, height);
    },
    [contentWidth, layoutWidth, onContentSizeChange, scrollX, syncLockMode],
  );

  const handleScroll = useCallback(
    (event: NativeSyntheticEvent<NativeScrollEvent>) => {
      const nextScrollX = event.nativeEvent.contentOffset.x;
      scrollX.set(nextScrollX);
      syncLockMode(contentWidth.get(), layoutWidth.get(), nextScrollX);
      onScroll?.(event);
    },
    [contentWidth, layoutWidth, onScroll, scrollX, syncLockMode],
  );

  return (
    <ActivePhoneDrawerHorizontalScrollGuard
      claim={claim}
      staticMode={PHONE_DRAWER_LOCK_NONE}
      lockModeValue={lockMode}
      style={guardStyle}
      className={guardClassName}
    >
      <ScrollView
        {...rest}
        horizontal
        onLayout={handleLayout}
        onContentSizeChange={handleContentSizeChange}
        onScroll={handleScroll}
        scrollEventThrottle={scrollEventThrottle ?? 16}
      />
    </ActivePhoneDrawerHorizontalScrollGuard>
  );
}
