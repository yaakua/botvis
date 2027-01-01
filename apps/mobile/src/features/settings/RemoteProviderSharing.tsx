import { useAtomValue } from "@effect/atom-react";
import {
  initialSharingState,
  providerSharing,
  sharedProviderLabel,
} from "@t3tools/client-runtime/remote-provider";
import type { EnvironmentId } from "@t3tools/contracts";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";
import { AppText as Text, AppTextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { ThemedSwitch } from "../../components/ui/ThemedSwitch";
import { tryCopyTextWithHaptic } from "../../lib/copyTextWithHaptic";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";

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
    <View className="gap-1 border-t border-border-subtle px-4 py-3">
      <Text className="font-t3-semibold">{gt("Provider sharing")}</Text>
      <Text textRole="footnote" className="text-foreground-muted">
        {gt("To manage sharing, pair this client with the relay:configure permission.")}
      </Text>
    </View>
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
  const copy = async (value: string) => {
    const copied = await tryCopyTextWithHaptic(value);
    Dialog.alert(copied ? gt("Copied") : gt("Could not copy"));
  };
  return (
    <View className="gap-3 border-t border-border-subtle px-4 py-3">
      <View className="flex-row flex-wrap items-center justify-between gap-2">
        <Text className="font-t3-semibold">{gt("Provider sharing")}</Text>
        <Button
          size="compact"
          label={busy ? gt("Loading…") : result ? gt("Refresh") : gt("Manage")}
          disabled={busy}
          onPress={() => void run({ action: "list" })}
        />
        {result ? (
          <Button
            size="compact"
            tone="text"
            disabled={busy}
            label={gt("Close")}
            onPress={() => setState(initialSharingState)}
          />
        ) : null}
      </View>
      {state.failed ? (
        <Text textRole="footnote" className="text-danger">
          {gt("Sharing failed. Check the address, invitation and connection.")}
        </Text>
      ) : null}
      {result ? (
        <>
          <Text textRole="footnote" className="text-foreground-muted">
            {gt(
              "Pair only trusted devices. Prompts and tool results go to the provider device. Files stay on the project device.",
            )}
          </Text>
          {result.connections.map((connection) => (
            <View key={connection.id} className="gap-2 border-t border-border-subtle pt-3">
              <Text className="font-t3-medium">
                {connection.label} ·{" "}
                {connection.status === "pending"
                  ? gt("Pending")
                  : connection.status === "paired"
                    ? gt("Paired")
                    : gt("Offline")}
              </Text>
              <Text textRole="footnote" className="text-foreground-muted">
                {connection.direction === "incoming"
                  ? gt("Shared with this device")
                  : gt("From this device")}{" "}
                ·{" "}
                {connection.sources
                  .map((source) => sharedProviderLabel(source, textOnly))
                  .join(", ")}
              </Text>
              <View className="flex-row flex-wrap gap-2">
                {connection.direction === "outgoing" ? (
                  <Button
                    size="compact"
                    label={gt("Refresh models")}
                    disabled={busy}
                    onPress={() => void run({ action: "refresh", id: connection.id })}
                  />
                ) : null}
                <Button
                  size="compact"
                  disabled={busy}
                  onPress={() =>
                    void run({
                      action: connection.direction === "incoming" ? "revoke" : "disconnect",
                      id: connection.id,
                    })
                  }
                  label={connection.direction === "incoming" ? gt("Revoke") : gt("Disconnect")}
                />
              </View>
            </View>
          ))}
          {invitation ? (
            <View className="gap-2">
              <Text textRole="footnote">{gt("One-time invitation")}</Text>
              <Text selectable numberOfLines={2} textRole="footnote" className="font-mono">
                {invitation}
              </Text>
              <Button
                size="compact"
                label={gt("Copy invitation")}
                onPress={() => void copy(invitation)}
              />
            </View>
          ) : null}
          <AppTextInput
            placeholder={gt("Other device name")}
            accessibilityLabel={gt("Other device name")}
            editable={!busy}
            value={state.label}
            onChangeText={(label) => update({ label })}
          />
          {sources.length ? (
            <>
              <Text className="font-t3-medium">{gt("Share selected providers")}</Text>
              {sources.map((source) => (
                <View
                  key={source.id}
                  className="min-h-11 flex-row items-center justify-between gap-2"
                >
                  <Text className="flex-1">{sharedProviderLabel(source, textOnly)}</Text>
                  <ThemedSwitch
                    accessibilityLabel={sharedProviderLabel(source, textOnly)}
                    disabled={busy}
                    value={state.selected.includes(source.id)}
                    onValueChange={() => toggle(source.id)}
                  />
                </View>
              ))}
              <Text textRole="footnote">{gt("Server URL (automatic relay if blank)")}</Text>
              <AppTextInput
                accessibilityLabel={gt("Server URL (automatic relay if blank)")}
                autoCorrect={false}
                autoCapitalize="none"
                keyboardType="url"
                editable={!busy}
                value={state.baseUrl}
                onChangeText={(baseUrl) => update({ baseUrl })}
              />
              <Button
                label={gt("Create invitation")}
                disabled={!invite}
                onPress={() => void invite?.()}
              />
            </>
          ) : (
            <Text textRole="footnote" className="text-foreground-muted">
              {gt("No providers available to share.")}
            </Text>
          )}
          <Text textRole="footnote">{gt("Paste invitation from another device")}</Text>
          <AppTextInput
            accessibilityLabel={gt("Paste invitation from another device")}
            secureTextEntry
            autoComplete="off"
            autoCapitalize="none"
            autoCorrect={false}
            editable={!busy}
            value={state.code}
            onChangeText={(code) => update({ code })}
          />
          <Button
            tone="primary"
            label={gt("Pair device")}
            disabled={!connect}
            onPress={() => void connect?.()}
          />
        </>
      ) : null}
    </View>
  );
}
