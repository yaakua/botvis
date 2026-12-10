import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, ProviderInstanceId } from "@t3tools/contracts";
import { CheckCircle2Icon } from "lucide-react";
import { T, useGT, useMessages } from "gt-react";

import { useEnvironmentSettings } from "../../hooks/useSettings";
import { useEnvironmentQuery } from "../../state/query";
import { EMPTY_SERVER_PROVIDERS, serverEnvironment } from "../../state/server";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { WizardFooter, WizardPanel } from "../ui/wizard";
import { ProviderAuthenticationSection } from "./ProviderAuthenticationSection";
import { ProviderCliSetupSection } from "./ProviderCliRuntimeControl";
import { providerClients } from "./providerDriverMeta";
import { ProviderSetupSection, readAntigravityAuthMethod } from "./ProviderSetupSection";
import { SettingsGroup } from "./SettingsGroup";
import { SettingsRow } from "./settingsLayout";

const CLI_GUIDED_DRIVERS = new Set(["claudeAgent", "codex", "opencode", "grok", "kiro"]);

function readConfiguredBinaryPath(config: unknown): string {
  if (config === null || typeof config !== "object" || !("binaryPath" in config)) return "";
  return typeof config.binaryPath === "string" ? config.binaryPath.trim() : "";
}

export function ProviderWizardAuthenticationStep({
  environmentId,
  environmentLabel,
  instanceId,
  onFinish,
}: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly instanceId: ProviderInstanceId;
  readonly onFinish: () => void;
}) {
  const gt = useGT();
  const settings = useEnvironmentSettings(environmentId);
  const providers =
    useAtomValue(serverEnvironment.providersValueAtom(environmentId)) ?? EMPTY_SERVER_PROVIDERS;
  const provider = providers.find((candidate) => candidate.instanceId === instanceId);
  const instanceConfig = settings.providerInstances?.[instanceId];
  const driver = provider?.driver ?? instanceConfig?.driver;
  const binaryPath = readConfiguredBinaryPath(instanceConfig?.config);
  const providerLabel =
    instanceConfig?.displayName?.trim() ||
    (driver ? providerClients.get(driver)?.label : undefined) ||
    String(driver ?? instanceId);
  const query = useEnvironmentQuery(
    serverEnvironment.providerAuthState({ environmentId, input: { instanceId } }),
    useMessages(),
  );
  const auth = query.data;
  const active =
    auth?.phase === "starting" || auth?.phase === "waiting" || auth?.phase === "verifying";
  const signedIn =
    provider?.auth.status === "authenticated" ||
    (provider?.auth.status === "unknown" && auth?.phase === "succeeded");
  const isPreparingProvider = provider === undefined && !query.error;
  const isDiscovering =
    isPreparingProvider ||
    (provider?.driver === "acpRegistry" &&
      !signedIn &&
      !query.error &&
      auth?.methods === undefined);
  const canAuthenticate =
    provider?.driver === "acpRegistry"
      ? (auth?.methods?.length ?? 0) > 0
      : Boolean(provider?.setup?.canAuthenticate);

  return (
    <>
      <WizardPanel className="min-h-60">
        {signedIn ? (
          <div className="mb-3 flex items-center gap-2.5 rounded-lg border border-success/30 bg-success/8 px-3.5 py-2.5 text-xs text-foreground">
            <CheckCircle2Icon aria-hidden className="size-4 shrink-0 text-success" />
            <span className="min-w-0 flex-1 font-medium">
              {provider?.auth.email
                ? gt("{provider} is connected ({email}) and ready to use.", {
                    provider: providerLabel,
                    email: provider.auth.email,
                  })
                : gt("{provider} is connected and ready to use.", {
                    provider: providerLabel,
                  })}
            </span>
          </div>
        ) : null}
        <SettingsGroup variant="plain">
          {driver === "antigravity" && provider ? (
            <ProviderSetupSection
              environmentId={environmentId}
              environmentLabel={environmentLabel}
              instanceId={instanceId}
              provider={provider}
              binaryPath={binaryPath}
              authMethod={readAntigravityAuthMethod(instanceConfig?.config)}
              enabled
              readOnly={false}
              hideHealthyRuntimeControls
              onEnable={() => {}}
            />
          ) : provider && (canAuthenticate || signedIn) ? (
            <ProviderAuthenticationSection
              environmentId={environmentId}
              environmentLabel={environmentLabel}
              instanceId={instanceId}
              provider={{
                ...provider,
                setup: {
                  ...provider.setup,
                  canInstall: provider.setup?.canInstall ?? false,
                  canAuthenticate: canAuthenticate || Boolean(provider.setup?.canAuthenticate),
                },
              }}
              readOnly={false}
            />
          ) : provider && driver && CLI_GUIDED_DRIVERS.has(driver) ? (
            <ProviderCliSetupSection
              environmentId={environmentId}
              instanceId={instanceId}
              driver={provider.driver}
              providerLabel={providerLabel}
              provider={provider}
              binaryPath={binaryPath}
              settings={settings}
              readOnly={false}
            />
          ) : (
            <SettingsRow
              title={gt("Account")}
              description={
                isPreparingProvider
                  ? gt("Preparing {provider}…", { provider: providerLabel })
                  : isDiscovering
                    ? gt("Discovering sign-in methods…")
                    : (query.error ??
                      auth?.message ??
                      gt(
                        "No in-app sign-in advertised. Follow the provider's docs to finish setup.",
                      ))
              }
              control={
                isDiscovering ? (
                  <Button disabled size="sm" variant="outline">
                    <Spinner size="sm" />
                    <T>Sign in</T>
                  </Button>
                ) : provider?.setup?.documentationUrl ? (
                  <Button
                    size="sm"
                    variant="outline"
                    render={
                      <a href={provider.setup.documentationUrl} target="_blank" rel="noreferrer" />
                    }
                  >
                    <T>Open docs</T>
                  </Button>
                ) : undefined
              }
            />
          )}
        </SettingsGroup>
      </WizardPanel>
      <WizardFooter>
        <Button
          size="sm"
          variant={signedIn ? "default" : "outline"}
          disabled={active}
          onClick={onFinish}
        >
          {signedIn ? gt("Done") : gt("Skip for now")}
        </Button>
      </WizardFooter>
    </>
  );
}
