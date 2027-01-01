import type {
  RemoteProviderAdminInput,
  RemoteProviderAdminResult,
  RemoteSource,
} from "@t3tools/contracts";
import type { AtomCommandResult } from "./state/runtime.ts";

export function sharedProviderLabel(source: RemoteSource, textOnly: string) {
  return source.mode === "patch" ? `${source.name} (${textOnly})` : source.name;
}

export function relayPublicUrl(response: unknown): string {
  if (!response || typeof response !== "object") return "";
  const status =
    "status" in response && response.status && typeof response.status === "object"
      ? response.status
      : response;
  return "publicUrl" in status && typeof status.publicUrl === "string"
    ? status.publicUrl.trim()
    : "";
}

interface SharingState {
  readonly result: RemoteProviderAdminResult | null;
  readonly busy: boolean;
  readonly failed: boolean;
  readonly label: string;
  readonly baseUrl: string;
  readonly code: string;
  readonly selected: readonly string[];
}

export const initialSharingState: SharingState = {
  result: null,
  busy: false,
  failed: false,
  label: "",
  baseUrl: "",
  code: "",
  selected: [],
};

export function providerSharing(
  state: SharingState,
  setState: (next: SharingState) => void,
  execute: (
    input: RemoteProviderAdminInput,
  ) => Promise<AtomCommandResult<RemoteProviderAdminResult, unknown>>,
) {
  const update = (changes: Partial<SharingState>) => setState({ ...state, ...changes });
  const run = async (input: RemoteProviderAdminInput) => {
    if (state.busy) return;
    update({ busy: true, failed: false });
    const response = await execute(input);
    if (response._tag === "Failure") {
      update({ failed: true, busy: false, code: "" });
      return;
    }
    setState({ ...initialSharingState, result: response.value });
  };
  const sources = state.result?.sources.filter((source) => source.mode !== "unsupported") ?? [];
  const sourceIds = sources
    .filter((source) => state.selected.includes(source.id))
    .map((source) => source.id);
  const label = state.label.trim();
  const invitation = state.code.trim();
  return {
    sources,
    update,
    run,
    toggle: (id: string) =>
      update({
        selected: state.selected.includes(id)
          ? state.selected.filter((item) => item !== id)
          : [...state.selected, id],
      }),
    invite:
      label && sourceIds.length > 0 && !state.busy
        ? () => run({ action: "invite", label, baseUrl: state.baseUrl.trim(), sourceIds })
        : undefined,
    connect:
      label && invitation && !state.busy
        ? () => run({ action: "connect", label, invitation })
        : undefined,
  };
}
