import { useAtomValue } from "@effect/atom-react";
import {
  initialSharingState,
  providerSharing,
  sharedProviderLabel,
} from "@t3tools/client-runtime/remote-provider";
import type { EnvironmentId } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { useState } from "react";
import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { Input } from "../ui/input";
import { SettingsRow, SettingsSection } from "./settingsLayout";

export function RemoteProviderSharing({
  environmentId,
}: {
  readonly environmentId: EnvironmentId;
}) {
  const gt = useGT();
  const permitted = useAtomValue(
    serverEnvironment.remoteProviderAdmin.permissionAtom(environmentId),
  );
  return permitted ? (
    <SharingPanel key={environmentId} environmentId={environmentId} />
  ) : (
    <SettingsSection title={gt("Provider sharing")}>
      <p className="px-4 py-3 text-sm text-muted-foreground">
        {gt("To manage sharing, pair this client with the relay:configure permission.")}
      </p>
    </SettingsSection>
  );
}

function SharingPanel({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const [state, setState] = useState(initialSharingState);
  const command = useAtomCommand(serverEnvironment.remoteProviderAdmin, {
    reportFailure: false,
    reportDefect: false,
  });
  const { result, busy } = state;
  const invitation = result?.invitation;
  const textOnly = gt("Text only");
  const { sources, toggle, update, run, invite, connect } = providerSharing(
    state,
    setState,
    (input) => command({ environmentId, input }),
  );
  const { copyToClipboard, isCopied } = useCopyToClipboard();
  return (
    <SettingsSection title={gt("Provider sharing")}>
      <SettingsRow
        title={gt("Use providers across devices")}
        description={gt(
          "Pair only trusted devices. Prompts and tool results go to the provider device. Files stay on the project device.",
        )}
        control={
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" disabled={busy} onClick={() => void run({ action: "list" })}>
              {busy ? gt("Loading…") : result ? gt("Refresh") : gt("Manage")}
            </Button>
            {result ? (
              <Button variant="ghost" disabled={busy} onClick={() => setState(initialSharingState)}>
                {gt("Close")}
              </Button>
            ) : null}
          </div>
        }
      />
      {state.failed ? (
        <p className="px-4 py-3 text-sm text-destructive" role="alert">
          {gt("Sharing failed. Check the address, invitation and connection.")}
        </p>
      ) : null}
      {result ? (
        <>
          {result.connections.map((connection) => (
            <div
              key={connection.id}
              className="flex flex-wrap items-center justify-between gap-2 px-4 py-3"
            >
              <div className="min-w-0 space-y-1 wrap-anywhere text-sm">
                <p className="font-medium">
                  {connection.label} ·{" "}
                  {connection.status === "pending"
                    ? gt("Pending")
                    : connection.status === "paired"
                      ? gt("Paired")
                      : gt("Offline")}
                </p>
                <p className="text-xs text-muted-foreground">
                  {connection.direction === "incoming"
                    ? gt("Shared with this device")
                    : gt("From this device")}{" "}
                  ·{" "}
                  {connection.sources
                    .map((source) => sharedProviderLabel(source, textOnly))
                    .join(", ")}
                </p>
              </div>
              <div className="flex flex-wrap gap-2">
                {connection.direction === "outgoing" ? (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={busy}
                    onClick={() => void run({ action: "refresh", id: connection.id })}
                  >
                    {gt("Refresh models")}
                  </Button>
                ) : null}
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={busy}
                  onClick={() =>
                    void run({
                      action: connection.direction === "incoming" ? "revoke" : "disconnect",
                      id: connection.id,
                    })
                  }
                >
                  {connection.direction === "incoming" ? gt("Revoke") : gt("Disconnect")}
                </Button>
              </div>
            </div>
          ))}
          {invitation ? (
            <div className="space-y-2 px-4 py-3">
              <label className="grid gap-2 text-sm">
                {gt("One-time invitation")}
                <Input
                  readOnly
                  autoComplete="off"
                  value={invitation}
                  onFocus={(event) => event.currentTarget.select()}
                />
              </label>
              <Button variant="outline" onClick={() => copyToClipboard(invitation)}>
                {isCopied ? gt("Copied") : gt("Copy invitation")}
              </Button>
            </div>
          ) : null}
          <div className="grid gap-3 px-4 py-3 text-sm">
            <label className="grid gap-2">
              {gt("Other device name")}
              <Input
                value={state.label}
                disabled={busy}
                onChange={(event) => update({ label: event.target.value })}
              />
            </label>
            {sources.length ? (
              <>
                <fieldset className="grid gap-2" disabled={busy}>
                  <legend className="mb-2 font-medium">{gt("Share selected providers")}</legend>
                  {sources.map((source) => (
                    <label key={source.id} className="flex items-center gap-2 wrap-anywhere">
                      <Checkbox
                        checked={state.selected.includes(source.id)}
                        onCheckedChange={() => toggle(source.id)}
                      />
                      {sharedProviderLabel(source, textOnly)}
                    </label>
                  ))}
                </fieldset>
                <label className="grid gap-2">
                  {gt("Server URL (automatic relay if blank)")}
                  <Input
                    type="url"
                    autoComplete="off"
                    disabled={busy}
                    value={state.baseUrl}
                    onChange={(event) => update({ baseUrl: event.target.value })}
                  />
                </label>
                <div>
                  <Button variant="outline" disabled={!invite} onClick={() => void invite?.()}>
                    {gt("Create invitation")}
                  </Button>
                </div>
              </>
            ) : (
              <p className="text-muted-foreground">{gt("No providers available to share.")}</p>
            )}
            <label className="grid gap-2 border-t border-border/60 pt-3">
              {gt("Paste invitation from another device")}
              <Input
                type="password"
                autoComplete="one-time-code"
                spellCheck={false}
                disabled={busy}
                value={state.code}
                onChange={(event) => update({ code: event.target.value })}
              />
            </label>
            <div>
              <Button disabled={!connect} onClick={() => void connect?.()}>
                {gt("Pair device")}
              </Button>
            </div>
          </div>
        </>
      ) : null}
    </SettingsSection>
  );
}
