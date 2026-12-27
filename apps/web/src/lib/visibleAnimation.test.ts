import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { observeVisibleAnimation } from "./visibleAnimation";

interface MockCssAnimation {
  animationName: string;
  playState: AnimationPlayState;
  startTime: number | null;
}

function createMockElement(animations: MockCssAnimation[]) {
  const props = new Map<string, string>();
  const listeners = new Map<string, Set<(event: Event) => void>>();
  return {
    style: {
      setProperty(name: string, value: string) {
        props.set(name, value);
      },
      getPropertyValue(name: string) {
        return props.get(name) ?? "";
      },
    },
    getAnimations: () => animations,
    addEventListener(type: string, listener: (event: Event) => void) {
      let set = listeners.get(type);
      if (!set) {
        set = new Set();
        listeners.set(type, set);
      }
      set.add(listener);
    },
    removeEventListener(type: string, listener: (event: Event) => void) {
      listeners.get(type)?.delete(listener);
    },
    dispatchEvent(event: Event) {
      for (const listener of listeners.get(event.type) ?? []) {
        listener(event);
      }
      return true;
    },
  } as unknown as HTMLElement;
}

describe("observeVisibleAnimation", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("aligns shared status animations to the global document timeline when becoming visible", () => {
    let observerCallback: IntersectionObserverCallback | null = null;
    let activeObserver: MockIntersectionObserver | null = null;
    class MockIntersectionObserver {
      constructor(callback: IntersectionObserverCallback) {
        observerCallback = callback;
        activeObserver = this;
      }
      observe = vi.fn();
      unobserve = vi.fn();
      disconnect = vi.fn();
    }

    const rafQueue: FrameRequestCallback[] = [];
    const docListeners = new Map<string, Set<() => void>>();
    vi.stubGlobal("document", {
      visibilityState: "visible",
      addEventListener(type: string, listener: () => void) {
        let set = docListeners.get(type);
        if (!set) {
          set = new Set();
          docListeners.set(type, set);
        }
        set.add(listener);
      },
      removeEventListener(type: string, listener: () => void) {
        docListeners.get(type)?.delete(listener);
      },
    });
    vi.stubGlobal("window", {
      matchMedia: () => ({
        matches: false,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      }),
    });
    vi.stubGlobal("IntersectionObserver", MockIntersectionObserver);
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
      rafQueue.push(cb);
      return rafQueue.length;
    });
    vi.stubGlobal("cancelAnimationFrame", vi.fn());

    const dotAnim: MockCssAnimation = {
      animationName: "status-breathe-dot",
      playState: "running",
      startTime: 1234,
    };
    const haloAnim: MockCssAnimation = {
      animationName: "status-breathe-halo",
      playState: "running",
      startTime: 2468,
    };
    const unrelatedAnim: MockCssAnimation = {
      animationName: "botvis-companion-pill-pulse",
      playState: "running",
      startTime: 999,
    };
    const pausedAnim: MockCssAnimation = {
      animationName: "status-breathe",
      playState: "paused",
      startTime: 555,
    };

    const element = createMockElement([dotAnim, haloAnim, unrelatedAnim, pausedAnim]);
    const pillAnim: MockCssAnimation = {
      animationName: "status-breathe",
      playState: "running",
      startTime: 7777,
    };
    const observedElement2 = createMockElement([pillAnim]);

    const cleanupA = observeVisibleAnimation(element);
    const cleanupB = observeVisibleAnimation(observedElement2);
    expect(element.style.getPropertyValue("--visible-animation-state")).toBe("paused");
    expect(observedElement2.style.getPropertyValue("--visible-animation-state")).toBe("paused");

    const callback = observerCallback as IntersectionObserverCallback | null;
    callback?.(
      [
        { target: element, isIntersecting: true } as unknown as IntersectionObserverEntry,
        { target: observedElement2, isIntersecting: true } as unknown as IntersectionObserverEntry,
      ],
      activeObserver as unknown as IntersectionObserver,
    );

    expect(element.style.getPropertyValue("--visible-animation-state")).toBe("running");
    expect(observedElement2.style.getPropertyValue("--visible-animation-state")).toBe("running");

    while (rafQueue.length > 0) {
      rafQueue.shift()?.(0);
    }

    expect(dotAnim.startTime).toBe(0);
    expect(haloAnim.startTime).toBe(0);
    expect(pillAnim.startTime).toBe(0);
    expect(unrelatedAnim.startTime).toBe(999);
    expect(pausedAnim.startTime).toBe(555);

    // Late-starting child animations also snap to startTime = 0 on animationstart.
    dotAnim.startTime = 4321;
    const startEvent = new Event("animationstart");
    Object.defineProperty(startEvent, "animationName", { value: "status-breathe-dot" });
    element.dispatchEvent(startEvent);
    expect(dotAnim.startTime).toBe(0);

    cleanupA?.();
    cleanupB?.();
  });
});
