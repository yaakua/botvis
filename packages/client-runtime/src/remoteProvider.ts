import type {
  EnvironmentId,
  RemoteProviderAdminInput,
  RemoteProviderAdminResult,
  RemoteSource,
} from "@t3tools/contracts";
import type { EnvironmentConnectionPhase } from "./connection/presentation.ts";
import type { AtomCommandResult } from "./state/runtime.ts";

export function sharedAccounts(
  sources: readonly RemoteSource[],
  textOnly: string,
  ids?: readonly string[],
) {
  const choices = sources.map((source) => {
    const duplicate = sources.some((other) => other.name === source.name && other.id !== source.id);
    const name = duplicate ? source.name + " · " + source.id : source.name;
    return { id: source.id, label: source.mode === "patch" ? name + " (" + textOnly + ")" : name };
  });
  for (const id of ids ?? []) {
    if (!choices.some((choice) => choice.id === id)) choices.push({ id, label: id });
  }
  return choices;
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

type Connection = RemoteProviderAdminResult["connections"][number];
type Device = { readonly environmentId: EnvironmentId; readonly label: string };
type Execute = (
  input: RemoteProviderAdminInput,
  target?: EnvironmentId,
) => Promise<AtomCommandResult<RemoteProviderAdminResult, unknown>>;

export function sharingDevices(
  environments: readonly (Device & {
    readonly connection: { readonly phase: EnvironmentConnectionPhase };
  })[],
  hostId: EnvironmentId,
  manage: ReadonlySet<EnvironmentId>,
  configure: ReadonlySet<EnvironmentId>,
) {
  return {
    host: environments.find((env) => env.environmentId === hostId),
    peers: environments
      .filter(
        ({ environmentId, connection }) =>
          environmentId !== hostId &&
          connection.phase === "connected" &&
          manage.has(environmentId) &&
          configure.has(environmentId),
      )
      .sort(
        (a, b) => a.label.localeCompare(b.label) || a.environmentId.localeCompare(b.environmentId),
      ),
  };
}

interface SharingState {
  readonly result: RemoteProviderAdminResult | null;
  readonly busy: boolean;
  readonly failed: boolean;
  readonly label: string;
  readonly baseUrl: string;
  readonly code: string;
  readonly selected: readonly string[];
  readonly editing?: string;
  readonly target?: EnvironmentId;
  readonly manual?: boolean;
  readonly bindings: ReadonlyMap<string, EnvironmentId>;
}

export const initialSharingState: SharingState = {
  result: null,
  busy: false,
  failed: false,
  label: "",
  baseUrl: "",
  code: "",
  selected: [],
  bindings: new Map(),
};

export function providerSharing(
  state: SharingState,
  setState: (next: SharingState) => void,
  execute: Execute,
  devices: { host: Device | undefined; peers: readonly Device[] } = { host: undefined, peers: [] },
) {
  const update = (changes: Partial<SharingState>) => setState({ ...state, ...changes });
  const result = state.result;
  const connections = result?.connections ?? [];
  const editing = connections.find((item) => item.id === state.editing);
  const target = devices.peers.find((peer) => peer.environmentId === state.target);
  const reset = (changes: Partial<SharingState> = {}) =>
    setState({ ...initialSharingState, result, bindings: state.bindings, ...changes });
  const fail = () => update({ failed: true, busy: false, code: "" });
  const run = async (input: RemoteProviderAdminInput) => {
    if (state.busy) return;
    update({ busy: true, failed: false });
    const response = await execute(input);
    if (response._tag === "Failure") return fail();
    if (input.action === "update" && state.target && input.sourceIds) {
      await execute({ action: "refresh", id: input.id }, state.target);
    }
    const bindings = new Map(state.bindings);
    if (
      input.action === "list" &&
      response.value.connections.some((c) => c.direction === "incoming" && c.status === "paired")
    ) {
      bindings.clear();
      await Promise.all(
        devices.peers.map(async (peer) => {
          const list = await execute({ action: "list" }, peer.environmentId);
          if (list._tag === "Success")
            for (const c of list.value.connections) {
              if (c.direction === "outgoing") bindings.set(c.id, peer.environmentId);
            }
        }),
      );
    }
    reset({ result: response.value, bindings });
  };
  const edit = (item: Connection, peerId = state.bindings.get(item.id)) =>
    reset({
      editing: item.id,
      label: item.label,
      selected: item.sourceIds ?? item.sources.map((s) => s.id),
      ...(peerId ? { target: peerId } : {}),
    });
  const choose = async (peer: Device) => {
    if (state.busy) return;
    update({ busy: true, failed: false });
    const remote = await execute({ action: "list" }, peer.environmentId);
    if (remote._tag === "Failure") return fail();
    const match = connections.find(
      (c) =>
        c.direction === "incoming" &&
        c.status === "paired" &&
        remote.value.connections.some(
          (other) => other.direction === "outgoing" && other.id === c.id,
        ),
    );
    if (match) return edit(match, peer.environmentId);
    reset({ target: peer.environmentId, label: peer.label });
  };
  const sources = result?.sources.filter((source) => source.mode !== "unsupported") ?? [];
  const selected = new Set(state.selected);
  const unavailable = (editing?.sourceIds ?? []).filter((id) => !sources.some((s) => s.id === id));
  const sourceIds = [...sources.map((s) => s.id), ...unavailable].filter((id) => selected.has(id));
  const label = state.label.trim();
  const invitation = state.code.trim();
  const canEditAccounts = editing?.direction === "incoming" && editing.status === "paired";
  const inviteInput = {
    action: "invite",
    label,
    baseUrl: state.baseUrl.trim(),
    sourceIds,
  } as const;
  const canInvite = !!label && sourceIds.length > 0 && !state.busy;
  const share = async () => {
    if (!target || !devices.host || !canInvite) return;
    update({ busy: true, failed: false });
    // Exchange the single-use grant only between explicitly selected, authorized environments.
    const issued = await execute(inviteInput);
    if (issued._tag === "Failure" || !issued.value.invitation) return fail();
    const code = issued.value.invitation;
    const accepted = await execute(
      { action: "connect", invitation: code, label: devices.host.label },
      target.environmentId,
    );
    if (accepted._tag === "Failure") {
      const pending = issued.value.connections.find(
        (c) => c.status === "pending" && code.includes("#" + c.id + "."),
      );
      if (pending) await execute({ action: "revoke", id: pending.id });
      return fail();
    }
    await run({ action: "list" });
  };
  return {
    sources,
    unavailable,
    editing,
    canEditAccounts,
    target,
    peers: devices.peers.filter(
      (peer) => !connections.some((c) => state.bindings.get(c.id) === peer.environmentId),
    ),
    showForm:
      !!editing || !!state.target || state.manual || (!connections.length && !devices.peers.length),
    showManual: state.manual || (!connections.length && !devices.peers.length && !state.target),
    edit,
    choose,
    reset,
    update,
    run,
    toggle: (id: string) =>
      update({
        selected: selected.has(id)
          ? state.selected.filter((item) => item !== id)
          : [...state.selected, id],
      }),
    save:
      editing && label && !state.busy
        ? () =>
            run({
              action: "update",
              id: editing.id,
              label,
              ...(canEditAccounts ? { sourceIds } : {}),
            })
        : undefined,
    share: target && canInvite ? share : undefined,
    invite: canInvite ? () => run(inviteInput) : undefined,
    connect:
      label && invitation && !state.busy
        ? () => run({ action: "connect", label, invitation })
        : undefined,
  };
}
