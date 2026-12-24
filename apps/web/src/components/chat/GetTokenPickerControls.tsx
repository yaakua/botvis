import { useAtomValue } from "@effect/atom-react";
import {
  getTokenGateway,
  type EnvironmentId,
  type GetTokenBalance,
  type GetTokenGateway,
  type ProviderInstanceId,
} from "@t3tools/contracts";
import { useGT } from "gt-react";
import { ChevronDownIcon, NetworkIcon, RefreshCwIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import {
  useEnvironmentProviderInstances,
  usePersistEnvironmentProviderInstanceMutation,
} from "~/hooks/useSettings";
import { useStableCallback } from "~/hooks/useStableCallback";
import { serverEnvironment } from "~/state/server";
import { useAtomCommand } from "~/state/use-atom-command";
import type { ProviderInstanceEntry } from "../../providerInstances";
import { toastManager } from "../ui/toast";

const SELECT_OVERLAY = "absolute inset-0 size-full cursor-pointer opacity-0";
const SELECT_LABEL =
  "relative flex min-w-0 items-center gap-1 rounded px-1 py-1 text-2xs font-medium hover:bg-foreground/5 focus-within:ring-2 focus-within:ring-inset focus-within:ring-ring";

function Balance({
  environmentId,
  instanceId,
}: {
  environmentId: EnvironmentId;
  instanceId: ProviderInstanceId;
}) {
  const gt = useGT();
  const read = useAtomCommand(serverEnvironment.getTokenBalance, { reportFailure: false });
  const [balance, setBalance] = useState<GetTokenBalance | null>(null);
  const [pending, setPending] = useState(true);
  const request = useRef<AbortController | null>(null);
  const load = useStableCallback(async () => {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    const { signal } = controller;
    setPending(true);
    const result = await read({ environmentId, input: { instanceId } }, { signal });
    if (signal.aborted) return;
    setBalance(result._tag === "Success" ? result.value : null);
    setPending(false);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- cancels the balance request when the account, route or picker changes
  useEffect(() => {
    void load();
    return () => request.current?.abort();
  }, [load]);
  const label =
    balance?.kind === "subscription"
      ? gt("Plan remaining")
      : balance?.kind === "key"
        ? gt("Key remaining")
        : balance?.kind === "remaining"
          ? gt("Remaining")
          : gt("Balance");
  const amount = balance ? `$${balance.remaining.toFixed(2)}` : pending ? "…" : gt("Unavailable");
  return (
    <div className="flex shrink-0 items-center gap-1 text-2xs">
      <span className="text-muted-foreground">{label}</span>
      <span className="font-mono font-semibold tabular-nums">{amount}</span>
      <button
        type="button"
        disabled={pending}
        aria-busy={pending}
        aria-label={gt("Refresh balance")}
        className="flex size-5 cursor-pointer items-center justify-center rounded text-muted-foreground hover:bg-foreground/5 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:opacity-50"
        onClick={() => void load()}
      >
        <RefreshCwIcon className="size-3" aria-hidden />
      </button>
    </div>
  );
}

export function resolveGetTokenGatewayAccount(
  entries: readonly ProviderInstanceEntry[],
  instances: ReturnType<typeof useEnvironmentProviderInstances>,
  activeInstanceId: ProviderInstanceId,
): {
  readonly account: ProviderInstanceId | undefined;
  readonly gateway: GetTokenGateway | undefined;
  readonly mixed: boolean;
} {
  const gateways = new Map<ProviderInstanceId, GetTokenGateway>();
  for (const entry of entries) {
    if (entry.driverKind !== "codex" && entry.driverKind !== "claudeAgent") continue;
    const config = instances[entry.instanceId]?.config;
    const url =
      config && typeof config === "object" && "apiBaseUrl" in config
        ? config.apiBaseUrl
        : entry.snapshot.auth.endpoint;
    const route = getTokenGateway(url);
    if (route) gateways.set(entry.instanceId, route);
  }
  const account = gateways.has(activeInstanceId) ? activeInstanceId : gateways.keys().next().value;
  const gateway = account && gateways.get(account);
  const mixed = new Set(gateways.values()).size > 1;
  return { account, gateway, mixed };
}

export function GetTokenGatewayBar({
  environmentId,
  entries,
  activeInstanceId,
}: {
  environmentId: EnvironmentId;
  entries: readonly ProviderInstanceEntry[];
  activeInstanceId: ProviderInstanceId;
}) {
  const gt = useGT();
  const instances = useEnvironmentProviderInstances(environmentId);
  const { account, gateway, mixed } = resolveGetTokenGatewayAccount(
    entries,
    instances,
    activeInstanceId,
  );
  const canRead = useAtomValue(serverEnvironment.getTokenBalance.permissionAtom(environmentId));
  const canEdit = useAtomValue(
    serverEnvironment.mutateProviderInstance.permissionAtom(environmentId),
  );
  const persist = usePersistEnvironmentProviderInstanceMutation(environmentId);
  const [saving, setSaving] = useState(false);
  const names: Record<GetTokenGateway, string> = {
    cn: gt("China preferred"),
    backup: gt("China backup"),
    global: gt("Global"),
  };
  const title = gt("Network route");
  const change = async (next: GetTokenGateway) => {
    if (!gateway || saving || (!mixed && next === gateway)) return;
    setSaving(true);
    const result = await persist({ operation: "setGetTokenGateway", gateway: next });
    setSaving(false);
    if (result._tag === "Failure") {
      toastManager.add({ type: "error", title: gt("Could not change network route") });
    }
  };
  return (
    <div
      className="flex min-w-0 items-center justify-between gap-1 rounded-md border border-border/60 bg-background/70 px-1 py-0.5"
      onMouseDown={(event) => event.stopPropagation()}
    >
      <label className={SELECT_LABEL}>
        <NetworkIcon className="size-3 shrink-0 text-muted-foreground" aria-hidden />
        <span className="truncate">
          {title} · {mixed ? gt("Mixed") : gateway ? names[gateway] : gt("Custom")}
        </span>
        {gateway && canRead && canEdit ? (
          <>
            <ChevronDownIcon className="size-3 shrink-0" aria-hidden />
            <select
              className={SELECT_OVERLAY}
              value={mixed ? "" : gateway}
              disabled={saving}
              aria-label={title}
              onChange={(event) => void change(event.target.value as GetTokenGateway)}
            >
              {mixed ? (
                <option value="" disabled>
                  {gt("Mixed")}
                </option>
              ) : null}
              {Object.entries(names).map(([key, name]) => (
                <option key={key} value={key}>
                  {name}
                </option>
              ))}
            </select>
          </>
        ) : null}
      </label>
      {account && canRead ? (
        <Balance
          key={JSON.stringify([environmentId, account, gateway])}
          environmentId={environmentId}
          instanceId={account}
        />
      ) : null}
    </div>
  );
}
