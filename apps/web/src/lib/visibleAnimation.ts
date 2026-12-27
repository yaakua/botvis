interface ObservedAnimation {
  element: HTMLElement | SVGElement;
  intersecting: boolean;
  onAnimationStart: (event: Event) => void;
}

const SYNCHRONIZED_STATUS_ANIMATIONS = new Set([
  "status-breathe",
  "status-breathe-dot",
  "status-breathe-halo",
  "status-pulse",
  "status-ping",
]);

const animations = new Map<Element, ObservedAnimation>();
const pendingSyncElements = new Set<HTMLElement | SVGElement>();
let observer: IntersectionObserver | null = null;
let reducedMotion: MediaQueryList | null = null;
let syncRafId: number | null = null;

function isAnimationRunning(animation: ObservedAnimation): boolean {
  return (
    animation.intersecting && document.visibilityState === "visible" && !reducedMotion?.matches
  );
}

function getTargetAnimations(element: HTMLElement | SVGElement): Animation[] {
  if (typeof element.getAnimations !== "function") return [];
  try {
    return element.getAnimations({ subtree: true });
  } catch {
    const list: Animation[] = [...element.getAnimations()];
    for (const child of element.querySelectorAll("[data-visible-animation-child]")) {
      if (typeof child.getAnimations === "function") {
        list.push(...child.getAnimations());
      }
    }
    return list;
  }
}

function syncElementStatusAnimations(element: HTMLElement | SVGElement): void {
  for (const anim of getTargetAnimations(element)) {
    if (
      anim.playState === "running" &&
      "animationName" in anim &&
      SYNCHRONIZED_STATUS_ANIMATIONS.has(String(anim.animationName)) &&
      anim.startTime !== 0
    ) {
      anim.startTime = 0;
    }
  }
}

function flushPendingSync(): void {
  syncRafId = null;
  if (pendingSyncElements.size === 0) return;
  const targets = [...pendingSyncElements];
  pendingSyncElements.clear();
  for (const element of targets) {
    const observed = animations.get(element);
    if (!observed || !isAnimationRunning(observed)) continue;
    syncElementStatusAnimations(element);
  }
}

function scheduleStatusAnimationSync(element: HTMLElement | SVGElement): void {
  pendingSyncElements.add(element);
  if (syncRafId !== null) return;
  if (typeof requestAnimationFrame === "function") {
    syncRafId = requestAnimationFrame(flushPendingSync);
  } else {
    flushPendingSync();
  }
}

function updateAnimation(animation: ObservedAnimation) {
  const running = isAnimationRunning(animation);
  animation.element.style.setProperty("--visible-animation-state", running ? "running" : "paused");
  animation.element.style.setProperty(
    "--visible-animation-will-change",
    running ? "transform" : "auto",
  );
  if (running) {
    scheduleStatusAnimationSync(animation.element);
  } else {
    pendingSyncElements.delete(animation.element);
  }
}

function updateAnimations() {
  for (const animation of animations.values()) updateAnimation(animation);
}

export function observeVisibleAnimation(element: HTMLElement | SVGElement | null) {
  if (element === null) return;
  element.style.setProperty("--visible-animation-state", "paused");
  element.style.setProperty("--visible-animation-will-change", "auto");
  if (typeof IntersectionObserver === "undefined") return;

  if (observer === null) {
    reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
    reducedMotion.addEventListener("change", updateAnimations);
    document.addEventListener("visibilitychange", updateAnimations);
    observer = new IntersectionObserver((entries, source) => {
      if (source !== observer) return;
      for (const entry of entries) {
        const animation = animations.get(entry.target);
        if (!animation) continue;
        animation.intersecting = entry.isIntersecting;
        updateAnimation(animation);
      }
    });
  }

  const onAnimationStart = (event: Event) => {
    const animationName =
      "animationName" in event ? String((event as AnimationEvent).animationName) : "";
    if (!SYNCHRONIZED_STATUS_ANIMATIONS.has(animationName)) return;
    const observed = animations.get(element);
    if (!observed || !isAnimationRunning(observed)) return;
    syncElementStatusAnimations(element);
  };

  const animation: ObservedAnimation = { element, intersecting: false, onAnimationStart };
  animations.set(element, animation);
  element.addEventListener("animationstart", onAnimationStart);
  observer.observe(element);

  return () => {
    if (animations.get(element) !== animation) return;
    animations.delete(element);
    pendingSyncElements.delete(element);
    element.removeEventListener("animationstart", onAnimationStart);
    observer?.unobserve(element);
    element.style.setProperty("--visible-animation-state", "paused");
    element.style.setProperty("--visible-animation-will-change", "auto");
    if (animations.size === 0) {
      if (syncRafId !== null && typeof cancelAnimationFrame === "function") {
        cancelAnimationFrame(syncRafId);
        syncRafId = null;
      }
      observer?.disconnect();
      observer = null;
      reducedMotion?.removeEventListener("change", updateAnimations);
      reducedMotion = null;
      document.removeEventListener("visibilitychange", updateAnimations);
    }
  };
}
