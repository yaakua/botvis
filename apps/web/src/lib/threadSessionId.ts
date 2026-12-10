import {
  PROVIDER_DISPLAY_NAMES,
  type OrchestrationV2ProviderRef,
  type OrchestrationV2ProviderThread,
  type ProviderDriverKind,
  type ProviderThreadId,
} from "@t3tools/contracts";

export interface ThreadNativeSessionInfo {
  readonly id: string;
  readonly driver: ProviderDriverKind;
  readonly providerLabel: string;
}

function formatProviderDriverLabel(driver: ProviderDriverKind): string {
  return PROVIDER_DISPLAY_NAMES[driver] ?? driver;
}

export function resolveThreadNativeSession(
  thread:
    | {
        readonly activeProviderThreadId?: ProviderThreadId | null | undefined;
        readonly activeProviderNativeThreadRef?: OrchestrationV2ProviderRef | null | undefined;
      }
    | null
    | undefined,
  providerThreads?: ReadonlyArray<
    Pick<OrchestrationV2ProviderThread, "id" | "nativeThreadRef"> & {
      readonly ownerNodeId?: OrchestrationV2ProviderThread["ownerNodeId"] | undefined;
    }
  >,
): ThreadNativeSessionInfo | null {
  if (!thread) return null;
  let ref = thread.activeProviderNativeThreadRef ?? null;
  if ((!ref || !ref.nativeId) && providerThreads && providerThreads.length > 0) {
    if (thread.activeProviderThreadId) {
      ref =
        providerThreads.find((candidate) => candidate.id === thread.activeProviderThreadId)
          ?.nativeThreadRef ?? null;
    }
    if (!ref || !ref.nativeId) {
      const rootFallback = [...providerThreads]
        .reverse()
        .find(
          (candidate) =>
            (candidate.ownerNodeId === null || candidate.ownerNodeId === undefined) &&
            Boolean(candidate.nativeThreadRef?.nativeId),
        );
      ref = rootFallback?.nativeThreadRef ?? null;
    }
  }
  const nativeId = ref?.nativeId?.trim();
  if (!ref || !nativeId) return null;
  return {
    id: nativeId,
    driver: ref.driver,
    providerLabel: formatProviderDriverLabel(ref.driver),
  };
}

export function formatSessionIdPreview(id: string): string {
  const trimmed = id.trim();
  if (trimmed.length <= 20) return trimmed;
  return `${trimmed.slice(0, 8)}…${trimmed.slice(-6)}`;
}
