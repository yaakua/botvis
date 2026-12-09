import Constants from "expo-constants";

import { setDiagnosticsSending } from "./diagnosticsSetting";

// Importing expo-observe instantiates the native ExpoObserve module, which throws on Android
// when extra.eas.projectId is omitted in standalone non-EAS builds.
const STANDALONE_OBSERVE_PROJECT_ID = "botvis-standalone-observe-disabled";
const relayUrl: unknown = Constants.expoConfig?.extra?.relay?.url;
const appVariant: unknown = Constants.expoConfig?.extra?.appVariant;
const easProjectId: unknown = Constants.expoConfig?.extra?.eas?.projectId;
const hasObserveProjectId =
  typeof easProjectId === "string" &&
  easProjectId.trim() !== "" &&
  easProjectId.trim() !== STANDALONE_OBSERVE_PROJECT_ID;

export const crashReportingAvailable =
  hasObserveProjectId && typeof relayUrl === "string" && relayUrl.trim() !== "";

type ObserveModule = (typeof import("expo-observe"))["Observe"];
let observePromise: Promise<ObserveModule> | null = null;

function loadObserve(): Promise<ObserveModule> | null {
  if (!hasObserveProjectId) return null;
  observePromise ??= import("expo-observe").then((mod) => mod.Observe);
  return observePromise;
}

export function reportObservedError(error: unknown): void {
  const pending = loadObserve();
  if (pending === null) return;
  void pending.then((Observe) => Observe.reportError(error)).catch(() => {});
}

interface PromiseRejectionTracker {
  readonly enablePromiseRejectionTracker?: (options: {
    readonly allRejections: boolean;
    readonly onUnhandled: (id: number, rejection: unknown) => void;
  }) => void;
}

// React Native tracks unhandled rejections only in development, for LogBox; Observe has no hook.
if (!__DEV__ && hasObserveProjectId) {
  const hermes: PromiseRejectionTracker | undefined = Reflect.get(globalThis, "HermesInternal");
  hermes?.enablePromiseRejectionTracker?.({
    allRejections: true,
    onUnhandled: (_id, rejection) => reportObservedError(rejection),
  });
}

let latestConfiguration = 0;

// While sending is off, a dispatch pass drops what it finds, so one runs before turning it back on.
// Best effort: Observe skips the pass while it is backing off from a failed send.
export async function setCrashReportsEnabled(enabled: boolean) {
  const configuration = ++latestConfiguration;
  setDiagnosticsSending(enabled);
  const pending = loadObserve();
  if (pending === null) return;
  const Observe = await pending;
  if (configuration !== latestConfiguration) return;
  const dispatchingEnabled = crashReportingAvailable && enabled;
  if (dispatchingEnabled) {
    await Observe.dispatchEvents();
    if (configuration !== latestConfiguration) return;
  }
  Observe.configure({
    dispatchingEnabled,
    ...(typeof appVariant === "string" ? { environment: appVariant } : {}),
  });
}

if (!crashReportingAvailable) {
  void setCrashReportsEnabled(false);
} else {
  // Observe keeps its last configuration across launches; configuring it off while the setting
  // loads would drop the last session's native crash. Imported lazily so the persistence graph
  // never runs ahead of the imports `index.ts` orders first.
  const changedSinceLoad = () => latestConfiguration !== 0;
  void import("../../persistence/imperative")
    .then(({ loadPreferences }) => loadPreferences())
    .then(
      (preferences) =>
        changedSinceLoad()
          ? undefined
          : setCrashReportsEnabled(preferences.crashReportsEnabled !== false),
      // Observe keeps the last choice it was given, which stands in for the unreadable one.
      (error: unknown) => console.warn("[observe] could not read the crash report setting", error),
    )
    .catch((error: unknown) => {
      console.warn("[observe] could not apply the crash report setting", error);
    });
}
