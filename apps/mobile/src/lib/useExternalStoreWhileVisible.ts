import { useCallback, useRef, useSyncExternalStore } from "react";

const noopSubscribe = () => () => undefined;

/**
 * Detaches the store subscription while `visible` is false and holds the last
 * snapshot, then reads the latest value synchronously on the frame it shows.
 */
export function useExternalStoreWhileVisible<T>(
  subscribe: (onStoreChange: () => void) => () => void,
  getSnapshot: () => T,
  visible: boolean,
): T {
  const heldRef = useRef<{ readonly value: T } | null>(null);
  const gatedSubscribe = useCallback(
    (onStoreChange: () => void) => (visible ? subscribe(onStoreChange) : noopSubscribe()),
    [subscribe, visible],
  );
  const gatedGetSnapshot = useCallback(() => {
    if (visible || heldRef.current === null) {
      heldRef.current = { value: getSnapshot() };
    }
    return heldRef.current.value;
  }, [getSnapshot, visible]);
  return useSyncExternalStore(gatedSubscribe, gatedGetSnapshot, gatedGetSnapshot);
}
