import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Keyboard, Pressable, View, useWindowDimensions } from "react-native";
import { GestureDetector, GestureStateManager, usePanGesture } from "react-native-gesture-handler";
import Animated, {
  interpolate,
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
} from "react-native-reanimated";
import { SafeAreaView } from "react-native-safe-area-context";
import { useHardwareBack } from "../../lib/backHandler";
import { cn } from "../../lib/cn";
import {
  OpenPhoneSessions,
  PhoneSessionDrawerControl,
  PhoneSessionDrawerGestureLock,
  PhoneSessionDrawerMounted,
  phoneDrawerWidth,
} from "./phoneSessionDrawer.context";
import {
  EMPTY_PHONE_DRAWER_TOUCH_CLAIM,
  PHONE_DRAWER_LOCK_NONE,
  decidePhoneDrawerPanMove,
  isPhoneDrawerUiEventCurrent,
  matchesPhoneDrawerTouchClaim,
  matchesPhoneDrawerTransition,
  type PhoneDrawerTouchClaim,
  type PhoneDrawerTransitionToken,
} from "./phoneSessionDrawer.logic";
import { CurrentDrawerThread, SessionCenterScreen } from "./SessionCenterScreen";
import { useBotvisMobileText } from "./i18n";

const DRAWER_SPRING = {
  damping: 30,
  stiffness: 340,
  mass: 0.9,
  overshootClamping: true,
} as const;

export function PhoneSessionDrawer({
  children,
  environmentId,
  threadId,
}: {
  readonly children: ReactNode;
  readonly environmentId: string | null;
  readonly threadId: string | null;
}) {
  const t = useBotvisMobileText();
  const width = phoneDrawerWidth(useWindowDimensions().width);
  const [warm, setWarm] = useState(false);
  const [active, setActive] = useState(false);
  const [open, setOpen] = useState(false);
  const openRef = useRef(false);
  const jsSeqRef = useRef(0);
  const activeTransitionRef = useRef<PhoneDrawerTransitionToken | null>(null);
  const settleFallbackTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const openSearchTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const drawerBackHandlerRef = useRef<(() => boolean) | null>(null);
  const drawerResetRef = useRef<(() => void) | null>(null);
  const drawerOpenSearchRef = useRef<(() => void) | null>(null);
  const pendingOpenSearchRef = useRef(false);
  const progress = useSharedValue(0);
  const start = useSharedValue(0);
  const isOpenShared = useSharedValue(false);
  const jsEpochShared = useSharedValue(0);
  const uiSeqShared = useSharedValue(0);
  const gestureLockClaim = useSharedValue<PhoneDrawerTouchClaim>(EMPTY_PHONE_DRAWER_TOUCH_CLAIM);
  const touchId = useSharedValue(-1);
  const touchStartX = useSharedValue(0);
  const touchStartY = useSharedValue(0);
  const touchDecided = useSharedValue(false);
  const activateOriginX = useSharedValue(0);

  const clearSettleFallbackTimer = useCallback(() => {
    if (settleFallbackTimerRef.current !== null) {
      clearTimeout(settleFallbackTimerRef.current);
      settleFallbackTimerRef.current = null;
    }
  }, []);

  const clearOpenSearchTimer = useCallback(() => {
    if (openSearchTimerRef.current !== null) {
      clearTimeout(openSearchTimerRef.current);
      openSearchTimerRef.current = null;
    }
  }, []);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- pre-warm the sidebar after first paint so the very first swipe frame shows layered content with zero pop-in
  useEffect(() => {
    const raf = requestAnimationFrame(() => {
      setWarm(true);
    });
    return () => {
      cancelAnimationFrame(raf);
      clearSettleFallbackTimer();
      clearOpenSearchTimer();
    };
  }, [clearOpenSearchTimer, clearSettleFallbackTimer]);

  const finishTransition = useCallback(
    (next: boolean, token: PhoneDrawerTransitionToken, snapProgress: boolean) => {
      if (!matchesPhoneDrawerTransition(activeTransitionRef.current, token)) {
        return;
      }
      clearSettleFallbackTimer();
      openRef.current = next;
      isOpenShared.set(next);
      if (snapProgress) {
        progress.set(next ? 1 : 0);
      }
      setOpen(next);
      setActive(next);
      if (!next) {
        clearOpenSearchTimer();
        drawerResetRef.current?.();
      }
    },
    [clearOpenSearchTimer, clearSettleFallbackTimer, isOpenShared, progress],
  );

  // Guarantee both open and close transitions settle even if a Reanimated spring callback is cancelled.
  const scheduleSettleFallback = useCallback(
    (next: boolean, token: PhoneDrawerTransitionToken) => {
      clearSettleFallbackTimer();
      settleFallbackTimerRef.current = setTimeout(() => {
        settleFallbackTimerRef.current = null;
        finishTransition(next, token, true);
      }, 450);
    },
    [clearSettleFallbackTimer, finishTransition],
  );

  const beginGestureInteraction = useCallback(
    (uiSeq: number, seenJsEpoch: number) => {
      if (!isPhoneDrawerUiEventCurrent(seenJsEpoch, jsSeqRef.current)) {
        return;
      }
      clearSettleFallbackTimer();
      clearOpenSearchTimer();
      activeTransitionRef.current = { source: "ui", seq: uiSeq };
      Keyboard.dismiss();
      setWarm(true);
      setActive(true);
    },
    [clearOpenSearchTimer, clearSettleFallbackTimer],
  );

  const commitGestureDeactivate = useCallback(
    (next: boolean, uiSeq: number, seenJsEpoch: number) => {
      if (!isPhoneDrawerUiEventCurrent(seenJsEpoch, jsSeqRef.current)) {
        return;
      }
      const token: PhoneDrawerTransitionToken = { source: "ui", seq: uiSeq };
      activeTransitionRef.current = token;
      openRef.current = next;
      setWarm(true);
      setActive(true);
      setOpen(next);
      if (!next) {
        clearOpenSearchTimer();
        Keyboard.dismiss();
      }
      scheduleSettleFallback(next, token);
    },
    [clearOpenSearchTimer, scheduleSettleFallback],
  );

  const reveal = useCallback(() => {
    clearSettleFallbackTimer();
    clearOpenSearchTimer();
    const seq = jsSeqRef.current + 1;
    jsSeqRef.current = seq;
    jsEpochShared.set(seq);
    const token: PhoneDrawerTransitionToken = { source: "js", seq };
    activeTransitionRef.current = token;
    openRef.current = true;
    isOpenShared.set(true);
    Keyboard.dismiss();
    setWarm(true);
    setActive(true);
    setOpen(true);
    scheduleSettleFallback(true, token);
    progress.set(
      withSpring(1, DRAWER_SPRING, (done) => {
        if (done) runOnJS(finishTransition)(true, token, false);
      }),
    );
  }, [
    clearOpenSearchTimer,
    clearSettleFallbackTimer,
    finishTransition,
    isOpenShared,
    jsEpochShared,
    progress,
    scheduleSettleFallback,
  ]);

  const close = useCallback(() => {
    clearSettleFallbackTimer();
    clearOpenSearchTimer();
    const seq = jsSeqRef.current + 1;
    jsSeqRef.current = seq;
    jsEpochShared.set(seq);
    const token: PhoneDrawerTransitionToken = { source: "js", seq };
    activeTransitionRef.current = token;
    openRef.current = false;
    isOpenShared.set(false);
    Keyboard.dismiss();
    setOpen(false);
    scheduleSettleFallback(false, token);
    progress.set(
      withSpring(0, DRAWER_SPRING, (done) => {
        if (done) runOnJS(finishTransition)(false, token, false);
      }),
    );
  }, [
    clearOpenSearchTimer,
    clearSettleFallbackTimer,
    finishTransition,
    isOpenShared,
    jsEpochShared,
    progress,
    scheduleSettleFallback,
  ]);

  const handleBack = useCallback(() => {
    if (!openRef.current) return false;
    if (drawerBackHandlerRef.current?.()) {
      return true;
    }
    close();
    return true;
  }, [close]);

  const registerBackHandler = useCallback((fn: (() => boolean) | null) => {
    drawerBackHandlerRef.current = fn;
  }, []);

  const registerResetTransient = useCallback((fn: (() => void) | null) => {
    drawerResetRef.current = fn;
  }, []);

  const registerOpenSearch = useCallback((fn: (() => void) | null) => {
    drawerOpenSearchRef.current = fn;
    if (fn && pendingOpenSearchRef.current && openRef.current) {
      pendingOpenSearchRef.current = false;
      fn();
    }
  }, []);

  const openToSearch = useCallback(() => {
    pendingOpenSearchRef.current = true;
    reveal();
    if (drawerOpenSearchRef.current) {
      pendingOpenSearchRef.current = false;
      // Wait a tick for the drawer container to become active before focusing the input.
      openSearchTimerRef.current = setTimeout(() => {
        openSearchTimerRef.current = null;
        if (openRef.current) {
          drawerOpenSearchRef.current?.();
        }
      }, 60);
    }
  }, [reveal]);

  const handle = useMemo(
    () => ({
      open: reveal,
      openToSearch,
      close,
      isOpen: () => openRef.current,
      handleBack,
    }),
    [reveal, openToSearch, close, handleBack],
  );

  const gestureLock = useMemo(() => ({ claim: gestureLockClaim }), [gestureLockClaim]);

  useHardwareBack(open, handleBack);

  const gesture = usePanGesture({
    manualActivation: true,
    cancelsTouchesInView: true,
    cancelsJSResponder: true,
    shouldCancelWhenOutside: false,
    onTouchesDown: (event) => {
      "worklet";
      const touch = event.allTouches[0];
      if (!touch || event.numberOfTouches > 1) {
        touchDecided.set(true);
        GestureStateManager.fail(event.handlerTag);
        return;
      }
      touchId.set(touch.id);
      touchStartX.set(touch.absoluteX);
      touchStartY.set(touch.absoluteY);
      touchDecided.set(false);
    },
    onTouchesMove: (event) => {
      "worklet";
      if (touchDecided.get()) return;
      if (event.numberOfTouches > 1) {
        touchDecided.set(true);
        GestureStateManager.fail(event.handlerTag);
        return;
      }
      const activeId = touchId.get();
      let touch = event.allTouches[0];
      for (let i = 0; i < event.allTouches.length; i += 1) {
        const candidate = event.allTouches[i];
        if (candidate && candidate.id === activeId) {
          touch = candidate;
          break;
        }
      }
      if (!touch) return;
      const startX = touchStartX.get();
      const startY = touchStartY.get();
      const claim = gestureLockClaim.get();
      const lockMode = matchesPhoneDrawerTouchClaim(claim, touch.id, startX, startY)
        ? claim.mode
        : PHONE_DRAWER_LOCK_NONE;
      const decision = decidePhoneDrawerPanMove({
        isOpen: isOpenShared.get(),
        startX,
        dx: touch.absoluteX - startX,
        dy: touch.absoluteY - startY,
        lockMode,
      });
      if (decision === "fail") {
        touchDecided.set(true);
        GestureStateManager.fail(event.handlerTag);
      } else if (decision === "activate") {
        touchDecided.set(true);
        GestureStateManager.activate(event.handlerTag);
      }
    },
    onTouchesUp: (event) => {
      "worklet";
      if (!touchDecided.get()) {
        touchDecided.set(true);
        GestureStateManager.fail(event.handlerTag);
      }
      if (event.numberOfTouches === 0) {
        gestureLockClaim.set(EMPTY_PHONE_DRAWER_TOUCH_CLAIM);
      }
    },
    onTouchesCancel: (event) => {
      "worklet";
      if (!touchDecided.get()) {
        touchDecided.set(true);
        GestureStateManager.fail(event.handlerTag);
      }
      gestureLockClaim.set(EMPTY_PHONE_DRAWER_TOUCH_CLAIM);
    },
    onActivate: (event) => {
      "worklet";
      start.set(progress.get());
      activateOriginX.set(event.translationX);
      const nextUiSeq = uiSeqShared.get() + 1;
      uiSeqShared.set(nextUiSeq);
      const seenJsEpoch = jsEpochShared.get();
      runOnJS(beginGestureInteraction)(nextUiSeq, seenJsEpoch);
    },
    onUpdate: (event) => {
      "worklet";
      const deltaX = event.translationX - activateOriginX.get();
      progress.set(Math.max(0, Math.min(1, start.get() + deltaX / width)));
    },
    onDeactivate: (event) => {
      "worklet";
      const wasOpen = isOpenShared.get();
      const next = event.canceled
        ? wasOpen
        : Math.abs(event.velocityX) > 320
          ? event.velocityX > 0
          : progress.get() > (wasOpen ? 0.68 : 0.26);
      isOpenShared.set(next);
      const nextUiSeq = uiSeqShared.get() + 1;
      uiSeqShared.set(nextUiSeq);
      const seenJsEpoch = jsEpochShared.get();
      const token: PhoneDrawerTransitionToken = { source: "ui", seq: nextUiSeq };
      runOnJS(commitGestureDeactivate)(next, nextUiSeq, seenJsEpoch);
      const velocity = Math.max(-6, Math.min(6, event.velocityX / Math.max(width, 1)));
      progress.set(
        withSpring(next ? 1 : 0, { ...DRAWER_SPRING, velocity }, (done) => {
          if (done) runOnJS(finishTransition)(next, token, false);
        }),
      );
    },
    onFinalize: () => {
      "worklet";
      touchDecided.set(true);
      gestureLockClaim.set(EMPTY_PHONE_DRAWER_TOUCH_CLAIM);
    },
  });

  const contentStyle = useAnimatedStyle(() => ({
    transform: [
      { translateX: progress.get() * width },
      { scale: interpolate(progress.get(), [0, 1], [1, 0.945]) },
    ],
    borderRadius: interpolate(progress.get(), [0, 0.14, 1], [0, 14, 24]),
  }));

  const dimStyle = useAnimatedStyle(() => ({ opacity: progress.get() * 0.28 }));

  const panelStyle = useAnimatedStyle(() => ({
    transform: [
      { translateX: interpolate(progress.get(), [0, 1], [-width * 0.12, 0]) },
      { scale: interpolate(progress.get(), [0, 1], [0.96, 1]) },
    ],
    opacity: interpolate(progress.get(), [0, 0.16, 1], [0, 0.85, 1]),
  }));

  return (
    <OpenPhoneSessions value={reveal}>
      <PhoneSessionDrawerControl value={handle}>
        <PhoneSessionDrawerMounted value={active}>
          <PhoneSessionDrawerGestureLock value={gestureLock}>
            <GestureDetector gesture={gesture}>
              <View className="flex-1 overflow-hidden bg-screen" collapsable={false}>
                {warm ? (
                  <Animated.View
                    collapsable={false}
                    style={[
                      { position: "absolute", left: 0, top: 0, bottom: 0, width },
                      panelStyle,
                    ]}
                    pointerEvents={open ? "auto" : "none"}
                    accessibilityViewIsModal={open}
                    accessibilityElementsHidden={!open}
                    importantForAccessibility={open ? "yes" : "no-hide-descendants"}
                    onAccessibilityEscape={handleBack}
                  >
                    <SafeAreaView edges={["top", "left"]} style={{ flex: 1 }}>
                      <CurrentDrawerThread value={{ environmentId, threadId }}>
                        <SessionCenterScreen
                          phone="drawer"
                          drawerOpen={open}
                          drawerVisible={active}
                          onRegisterBackHandler={registerBackHandler}
                          onRegisterResetTransient={registerResetTransient}
                          onRegisterOpenSearch={registerOpenSearch}
                          initialGroupingMode="recent"
                          initialStatusFilter="all"
                          onDismiss={close}
                        />
                      </CurrentDrawerThread>
                    </SafeAreaView>
                  </Animated.View>
                ) : null}
                <Animated.View
                  collapsable={false}
                  className={cn(
                    "flex-1 overflow-hidden bg-screen",
                    active && "border border-border-subtle shadow-lg",
                  )}
                  style={contentStyle}
                >
                  <View
                    className="flex-1"
                    // Keep pointerEvents="auto" while dragging so RNGH can traverse and send ACTION_CANCEL to native TextViews/Pressables; the scrim overlay below already blocks new taps.
                    pointerEvents={open ? "none" : "auto"}
                    importantForAccessibility={active ? "no-hide-descendants" : "auto"}
                    accessibilityElementsHidden={active}
                    collapsable={false}
                  >
                    {children}
                  </View>
                  {active ? (
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={t("Close sidebar", "收起侧栏")}
                      onPress={close}
                      style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0 }}
                    >
                      <Animated.View
                        pointerEvents="none"
                        className="flex-1 bg-black"
                        style={dimStyle}
                      />
                    </Pressable>
                  ) : null}
                </Animated.View>
              </View>
            </GestureDetector>
          </PhoneSessionDrawerGestureLock>
        </PhoneSessionDrawerMounted>
      </PhoneSessionDrawerControl>
    </OpenPhoneSessions>
  );
}
