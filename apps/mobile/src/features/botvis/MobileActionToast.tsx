import { useSyncExternalStore } from "react";
import { View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { OverlayPortal } from "../../components/ui/OverlayPortal";
import { Toast } from "../../components/ui/Toast";

export interface MobileActionToastPayload {
  readonly id: number;
  readonly message: string;
  readonly description?: string | undefined;
  readonly tone?: "default" | "success" | "danger" | undefined;
  readonly actionLabel?: string | undefined;
  readonly onAction?: (() => void) | undefined;
}

let currentToast: MobileActionToastPayload | null = null;
let toastSeq = 0;
let dismissTimer: ReturnType<typeof setTimeout> | null = null;
const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) {
    listener();
  }
}

export function dismissMobileActionToast(expectedId?: number): void {
  if (currentToast === null) return;
  if (expectedId !== undefined && currentToast.id !== expectedId) return;
  if (dismissTimer !== null) {
    clearTimeout(dismissTimer);
    dismissTimer = null;
  }
  currentToast = null;
  emit();
}

export function showMobileActionToast(input: {
  readonly message: string;
  readonly description?: string | undefined;
  readonly tone?: "default" | "success" | "danger" | undefined;
  readonly actionLabel?: string | undefined;
  readonly onAction?: (() => void) | undefined;
  readonly durationMs?: number | undefined;
}): number {
  if (dismissTimer !== null) {
    clearTimeout(dismissTimer);
    dismissTimer = null;
  }
  toastSeq += 1;
  const id = toastSeq;
  currentToast = {
    id,
    message: input.message,
    description: input.description,
    tone: input.tone ?? "default",
    actionLabel: input.actionLabel,
    onAction: input.onAction,
  };
  emit();
  const duration = input.durationMs ?? (input.actionLabel ? 4500 : 2600);
  dismissTimer = setTimeout(() => {
    dismissMobileActionToast(id);
  }, duration);
  return id;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getSnapshot(): MobileActionToastPayload | null {
  return currentToast;
}

/**
 * Renders transient action/undo toasts inside OverlayPortal so they never steal
 * keyboard focus (unlike a RN Modal).
 */
export function MobileActionToastHost() {
  const toast = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  const insets = useSafeAreaInsets();
  if (!toast) return null;

  return (
    <OverlayPortal>
      <View
        pointerEvents="box-none"
        className="absolute right-3 left-3 z-50 items-center"
        style={{ top: Math.max(insets.top + 10, 20) }}
      >
        <View pointerEvents="box-none" className="w-full max-w-[420px]">
          <Toast
            key={toast.id}
            message={toast.message}
            description={toast.description}
            tone={toast.tone}
            dismissMode="swipe"
            onDismiss={() => dismissMobileActionToast(toast.id)}
            action={
              toast.actionLabel && toast.onAction
                ? {
                    label: toast.actionLabel,
                    onPress: () => {
                      const fn = toast.onAction;
                      dismissMobileActionToast(toast.id);
                      fn?.();
                    },
                  }
                : undefined
            }
          />
        </View>
      </View>
    </OverlayPortal>
  );
}
