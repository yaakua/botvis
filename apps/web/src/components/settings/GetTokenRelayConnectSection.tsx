import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  AuthProvidersManageScope,
  GETTOKEN_GATEWAYS,
  ProviderDriverKind,
  ProviderInstanceId,
  type EnvironmentId,
  type GetTokenConnectAccountSummary,
  type GetTokenConnectImportResult,
  type GetTokenGateway,
  type GetTokenModelPreviewItem,
  type ProviderInstanceConfig,
} from "@t3tools/contracts";
import {
  AlertCircleIcon,
  CheckCircle2Icon,
  CopyIcon,
  ExternalLinkIcon,
  KeyRoundIcon,
  Loader2Icon,
  LogInIcon,
  RefreshCwIcon,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { T, useGT, Var } from "gt-react";

import { m as resolveMessage } from "~/i18n/messages";
import {
  useEnvironmentSettings,
  usePersistEnvironmentProviderInstanceMutation,
} from "../../hooks/useSettings";
import { ensureLocalApi } from "../../localApi";
import { serverEnvironment } from "../../state/server";
import { readEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { GetTokenIcon } from "../Icons";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { ToggleGroup, ToggleGroupItem } from "../ui/toggle-group";
import { toastManager } from "../ui/toast";

const CODEX_DRIVER = ProviderDriverKind.make("codex");
const CLAUDE_DRIVER = ProviderDriverKind.make("claudeAgent");
const MAX_MODEL_PREVIEW_CHIPS = 6;
const GETTOKEN_CODEX_INSTANCE_ID = ProviderInstanceId.make("codex_gettoken");
const GETTOKEN_CLAUDE_INSTANCE_ID = ProviderInstanceId.make("claudeAgent_gettoken");

export type GetTokenConnectMode = "signin" | "apikey";
export type GetTokenRoutePreset = GetTokenGateway | "custom";

export type GetTokenConnectPhase =
  | { readonly kind: "idle" }
  | { readonly kind: "starting" }
  | {
      readonly kind: "waiting";
      readonly flowId: string;
      readonly authorizeUrl: string;
      readonly pollIntervalMs: number;
    }
  | {
      readonly kind: "approved";
      readonly flowId: string;
      readonly account: GetTokenConnectAccountSummary;
      readonly switchingKey: boolean;
    }
  | { readonly kind: "denied" }
  | { readonly kind: "expired" }
  | { readonly kind: "error"; readonly message: string };

export interface UseGetTokenRelayConnectOptions {
  readonly environmentId: EnvironmentId;
  readonly active: boolean;
  readonly codexAllowed: boolean;
  readonly claudeAllowed: boolean;
  readonly onImported: (result: GetTokenConnectImportResult) => void;
}

export function useGetTokenRelayConnect({
  environmentId,
  active,
  codexAllowed,
  claudeAllowed,
  onImported,
}: UseGetTokenRelayConnectOptions) {
  const gt = useGT();
  const settings = useEnvironmentSettings(environmentId);
  const persistProviderInstance = usePersistEnvironmentProviderInstanceMutation(environmentId);
  const startConnect = useAtomCommand(serverEnvironment.startGetTokenConnect, {
    reportFailure: false,
  });
  const pollConnect = useAtomCommand(serverEnvironment.pollGetTokenConnect, {
    reportFailure: false,
  });
  const importProviders = useAtomCommand(serverEnvironment.importGetTokenProviders, {
    reportFailure: false,
  });
  const cancelConnect = useAtomCommand(serverEnvironment.cancelGetTokenConnect, {
    reportFailure: false,
  });
  const refreshProviders = useAtomCommand(serverEnvironment.refreshProviders, {
    reportFailure: false,
  });

  const [mode, setMode] = useState<GetTokenConnectMode>("signin");
  const [phase, setPhase] = useState<GetTokenConnectPhase>({ kind: "idle" });
  const [importCodex, setImportCodex] = useState(codexAllowed);
  const [importClaude, setImportClaude] = useState(claudeAllowed);
  const [codexDisplayName, setCodexDisplayName] = useState("GetToken");
  const [claudeDisplayName, setClaudeDisplayName] = useState("GetToken");
  const [routePreset, setRoutePreset] = useState<GetTokenRoutePreset>("cn");
  const [customBaseUrl, setCustomBaseUrl] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [claudeAuthHeader, setClaudeAuthHeader] = useState<
    "ANTHROPIC_AUTH_TOKEN" | "ANTHROPIC_API_KEY"
  >("ANTHROPIC_AUTH_TOKEN");
  const [isImporting, setIsImporting] = useState(false);

  const activeFlowIdRef = useRef<string | null>(null);

  const cancelActiveFlow = () => {
    const flowId = activeFlowIdRef.current;
    if (!flowId) return;
    activeFlowIdRef.current = null;
    void cancelConnect({ environmentId, input: { flowId } });
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- cancels the server-side connect flow held until unmount
  useEffect(() => {
    return () => {
      const flowId = activeFlowIdRef.current;
      if (!flowId) return;
      activeFlowIdRef.current = null;
      void cancelConnect({ environmentId, input: { flowId } });
    };
  }, [cancelConnect, environmentId]);

  const openAuthorizationUrl = async (url: string) => {
    try {
      await ensureLocalApi().shell.openExternal(url);
    } catch {
      window.open(url, "_blank", "noopener,noreferrer");
    }
  };

  const startLogin = async () => {
    if (!readEnvironmentScope(environmentId, AuthProvidersManageScope)) return;
    cancelActiveFlow();
    setPhase({ kind: "starting" });

    const result = await startConnect({
      environmentId,
      input: {},
    });
    if (result._tag === "Failure") {
      const error = squashAtomCommandFailure(result);
      setPhase({
        kind: "error",
        message:
          error instanceof Error
            ? (thrownErrorMessage(error, resolveMessage) ?? error.message)
            : gt("Could not start GetToken sign-in."),
      });
      return;
    }

    const { flowId, authorizeUrl, pollIntervalMs } = result.value;
    activeFlowIdRef.current = flowId;
    setPhase({
      kind: "waiting",
      flowId,
      authorizeUrl,
      pollIntervalMs: Math.max(50, pollIntervalMs),
    });
    void openAuthorizationUrl(authorizeUrl);
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- polls the remote GetToken connect session timer while waiting for browser approval
  useEffect(() => {
    if (!active || phase.kind !== "waiting") return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const tick = async () => {
      const result = await pollConnect({
        environmentId,
        input: { flowId: phase.flowId },
      });
      if (cancelled) return;
      if (result._tag === "Failure") {
        activeFlowIdRef.current = null;
        const error = squashAtomCommandFailure(result);
        setPhase({
          kind: "error",
          message:
            error instanceof Error
              ? (thrownErrorMessage(error, resolveMessage) ?? error.message)
              : gt("Failed to check GetToken sign-in status."),
        });
        return;
      }

      const payload = result.value;
      if (payload.status === "pending") {
        timer = setTimeout(() => void tick(), phase.pollIntervalMs);
        return;
      }
      if (payload.status === "approved") {
        setImportCodex(codexAllowed);
        setImportClaude(claudeAllowed);
        setPhase({
          kind: "approved",
          flowId: phase.flowId,
          account: payload.account,
          switchingKey: false,
        });
        return;
      }
      activeFlowIdRef.current = null;
      if (payload.status === "denied") {
        setPhase({ kind: "denied" });
        return;
      }
      setPhase({ kind: "expired" });
    };

    timer = setTimeout(() => void tick(), phase.pollIntervalMs);
    return () => {
      cancelled = true;
      if (timer !== undefined) clearTimeout(timer);
    };
  }, [active, claudeAllowed, codexAllowed, environmentId, gt, phase, pollConnect]);

  const selectApiKey = async (apiKeyId: number) => {
    if (phase.kind !== "approved" || phase.switchingKey) return;
    setPhase({ ...phase, switchingKey: true });
    const result = await pollConnect({
      environmentId,
      input: { flowId: phase.flowId, apiKeyId },
    });
    if (result._tag === "Failure") {
      const error = squashAtomCommandFailure(result);
      toastManager.add({
        type: "error",
        title: gt("Could not load API key models"),
        description:
          error instanceof Error
            ? (thrownErrorMessage(error, resolveMessage) ?? error.message)
            : gt("Failed to query GetToken model catalog."),
      });
      setPhase({ ...phase, switchingKey: false });
      return;
    }
    if (result.value.status === "approved") {
      setPhase({
        kind: "approved",
        flowId: phase.flowId,
        account: result.value.account,
        switchingKey: false,
      });
    } else {
      activeFlowIdRef.current = null;
      setPhase({ kind: "expired" });
    }
  };

  const canImport =
    phase.kind === "approved" &&
    !phase.switchingKey &&
    !isImporting &&
    ((codexAllowed && importCodex) || (claudeAllowed && importClaude));

  const submitImport = async () => {
    if (phase.kind !== "approved" || !canImport) return;
    if (!readEnvironmentScope(environmentId, AuthProvidersManageScope)) return;

    setIsImporting(true);
    const result = await importProviders({
      environmentId,
      input: {
        flowId: phase.flowId,
        apiKeyId: phase.account.selectedApiKeyId,
        importCodex: codexAllowed && importCodex,
        importClaude: claudeAllowed && importClaude,
        ...(codexDisplayName.trim() ? { codexDisplayName: codexDisplayName.trim() } : {}),
        ...(claudeDisplayName.trim() ? { claudeDisplayName: claudeDisplayName.trim() } : {}),
      },
    });
    setIsImporting(false);

    if (result._tag === "Failure") {
      const error = squashAtomCommandFailure(result);
      toastManager.add({
        type: "error",
        title: gt("Could not import GetToken providers"),
        description:
          error instanceof Error
            ? (thrownErrorMessage(error, resolveMessage) ?? error.message)
            : gt("Importing GetToken providers failed."),
      });
      return;
    }

    activeFlowIdRef.current = null;
    void refreshProviders({ environmentId, input: { fresh: true } });

    const createdLabels: string[] = [];
    if (result.value.codexInstanceId) createdLabels.push("Codex");
    if (result.value.claudeInstanceId) createdLabels.push("Claude Code");
    toastManager.add({
      type: "success",
      title: gt("GetToken providers imported"),
      description: gt("Added {providers} via GetToken.", {
        providers: createdLabels.join(" & "),
      }),
    });
    onImported(result.value);
  };

  const resolvedApiBaseUrl = (() => {
    if (routePreset !== "custom") return GETTOKEN_GATEWAYS[routePreset];
    const trimmed = customBaseUrl.trim().replace(/\/+$/, "");
    if (!trimmed) return "";
    try {
      const parsed = new URL(trimmed);
      return parsed.protocol === "http:" || parsed.protocol === "https:" ? trimmed : "";
    } catch {
      return "";
    }
  })();

  const canSaveApiKey =
    mode === "apikey" &&
    !isImporting &&
    apiKey.trim().length > 0 &&
    resolvedApiBaseUrl.length > 0 &&
    ((codexAllowed && importCodex) || (claudeAllowed && importClaude));

  const submitApiKey = async () => {
    if (!canSaveApiKey) return;
    if (!readEnvironmentScope(environmentId, AuthProvidersManageScope)) return;

    const cleanKey = apiKey.trim();
    const cleanBaseUrl = resolvedApiBaseUrl;
    const existingInstances = settings.providerInstances ?? {};
    setIsImporting(true);
    let createdCodexId: ProviderInstanceId | undefined;
    let createdClaudeId: ProviderInstanceId | undefined;

    if (codexAllowed && importCodex) {
      const exists = Object.hasOwn(existingInstances, GETTOKEN_CODEX_INSTANCE_ID);
      const instance: ProviderInstanceConfig = {
        driver: CODEX_DRIVER,
        displayName: codexDisplayName.trim() || "Codex - GetToken",
        enabled: true,
        config: {
          setupMode: "existing",
          apiBaseUrl: cleanBaseUrl,
          customEndpointModelFilter: "non-claude",
          relayProvider: "gettoken",
        },
        environment: [{ name: "OPENAI_API_KEY", value: cleanKey, sensitive: true }],
      };
      const result = await persistProviderInstance({
        operation: exists ? "upsert" : "create",
        instanceId: GETTOKEN_CODEX_INSTANCE_ID,
        instance,
      });
      if (result._tag === "Failure") {
        setIsImporting(false);
        const error = squashAtomCommandFailure(result);
        toastManager.add({
          type: "error",
          title: gt("Could not add GetToken"),
          description:
            error instanceof Error
              ? (thrownErrorMessage(error, resolveMessage) ?? error.message)
              : gt("Saving GetToken configuration failed."),
        });
        return;
      }
      createdCodexId = GETTOKEN_CODEX_INSTANCE_ID;
    }

    if (claudeAllowed && importClaude) {
      const exists = Object.hasOwn(existingInstances, GETTOKEN_CLAUDE_INSTANCE_ID);
      const instance: ProviderInstanceConfig = {
        driver: CLAUDE_DRIVER,
        displayName: claudeDisplayName.trim() || "Claude Code - GetToken",
        enabled: true,
        config: {
          apiBaseUrl: cleanBaseUrl,
          customEndpointModelFilter: "claude-only",
          relayProvider: "gettoken",
        },
        environment: [{ name: claudeAuthHeader, value: cleanKey, sensitive: true }],
      };
      const result = await persistProviderInstance({
        operation: exists ? "upsert" : "create",
        instanceId: GETTOKEN_CLAUDE_INSTANCE_ID,
        instance,
      });
      if (result._tag === "Failure") {
        setIsImporting(false);
        const error = squashAtomCommandFailure(result);
        toastManager.add({
          type: "error",
          title: gt("Could not add GetToken"),
          description:
            error instanceof Error
              ? (thrownErrorMessage(error, resolveMessage) ?? error.message)
              : gt("Saving GetToken configuration failed."),
        });
        return;
      }
      createdClaudeId = GETTOKEN_CLAUDE_INSTANCE_ID;
    }

    setIsImporting(false);
    void refreshProviders({ environmentId, input: { fresh: true } });

    const createdLabels: string[] = [];
    if (createdCodexId) createdLabels.push("Codex");
    if (createdClaudeId) createdLabels.push("Claude Code");
    toastManager.add({
      type: "success",
      title: gt("GetToken added"),
      description: gt("Configured {providers} via GetToken.", {
        providers: createdLabels.join(" & "),
      }),
    });
    onImported({
      ...(createdCodexId ? { codexInstanceId: createdCodexId } : {}),
      ...(createdClaudeId ? { claudeInstanceId: createdClaudeId } : {}),
      codexModelCount: 0,
      claudeModelCount: 0,
    });
  };

  const reset = () => {
    cancelActiveFlow();
    setPhase({ kind: "idle" });
    setIsImporting(false);
  };

  return {
    mode,
    setMode,
    phase,
    importCodex,
    setImportCodex,
    importClaude,
    setImportClaude,
    codexDisplayName,
    setCodexDisplayName,
    claudeDisplayName,
    setClaudeDisplayName,
    routePreset,
    setRoutePreset,
    customBaseUrl,
    setCustomBaseUrl,
    apiKey,
    setApiKey,
    claudeAuthHeader,
    setClaudeAuthHeader,
    isImporting,
    canImport,
    canSaveApiKey,
    startLogin,
    openAuthorizationUrl,
    selectApiKey,
    submitImport,
    submitApiKey,
    reset,
  };
}

export type GetTokenRelayConnectController = ReturnType<typeof useGetTokenRelayConnect>;

function ModelPreviewChips({
  models,
  emptyLabel,
}: {
  readonly models: ReadonlyArray<GetTokenModelPreviewItem>;
  readonly emptyLabel: string;
}) {
  const gt = useGT();
  if (models.length === 0) {
    return <p className="text-2xs text-muted-foreground">{emptyLabel}</p>;
  }
  const visible = models.slice(0, MAX_MODEL_PREVIEW_CHIPS);
  const remaining = models.length - visible.length;
  return (
    <div className="flex flex-wrap items-center gap-1">
      {visible.map((model) => (
        <span
          key={model.slug}
          className="inline-flex max-w-44 items-center truncate rounded border border-border/60 bg-background/80 px-1.5 py-0.5 font-mono text-4xs text-muted-foreground"
        >
          {model.slug}
        </span>
      ))}
      {remaining > 0 ? (
        <span className="px-1 text-4xs text-muted-foreground">
          {gt("+{count} more", { count: remaining })}
        </span>
      ) : null}
    </div>
  );
}

interface GetTokenRelayConnectSectionProps {
  readonly controller: GetTokenRelayConnectController;
  readonly codexAllowed: boolean;
  readonly claudeAllowed: boolean;
  readonly disabled: boolean;
}

export function GetTokenRelayConnectSection({
  controller,
  codexAllowed,
  claudeAllowed,
  disabled,
}: GetTokenRelayConnectSectionProps) {
  const gt = useGT();
  const { phase } = controller;

  const handleCopyUrl = async (url: string) => {
    try {
      await navigator.clipboard.writeText(url);
      toastManager.add({
        type: "success",
        title: gt("Authorization link copied"),
      });
    } catch {
      toastManager.add({
        type: "error",
        title: gt("Could not copy link"),
      });
    }
  };

  return (
    <div className="grid min-w-0 gap-2.5 rounded-lg border border-border/70 bg-muted/30 p-3">
      {phase.kind !== "approved" || controller.mode === "apikey" ? (
        <div className="flex items-start gap-2.5">
          <span className="flex size-7 shrink-0 items-center justify-center rounded-md border border-border/70 bg-background text-foreground">
            <GetTokenIcon className="size-3.5" />
          </span>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs font-medium text-foreground">GetToken</span>
              <Badge variant="outline" size="sm">
                <T>Third-party relay</T>
              </Badge>
            </div>
            <p className="mt-0.5 text-2xs leading-relaxed text-muted-foreground">
              <T>Connect a third-party GetToken relay via browser sign-in or an API key.</T>
            </p>
          </div>
        </div>
      ) : null}

      {phase.kind !== "approved" ? (
        <ToggleGroup
          value={[controller.mode]}
          onValueChange={(next) => {
            const nextMode = next[0];
            if (nextMode === "signin" || nextMode === "apikey") {
              controller.setMode(nextMode);
            }
          }}
          className="grid w-full grid-cols-2"
          aria-label={gt("GetToken setup method")}
        >
          <ToggleGroupItem value="signin" disabled={disabled} className="w-full justify-center">
            <LogInIcon aria-hidden className="size-3.5" />
            <span>
              <T>Sign in</T>
            </span>
          </ToggleGroupItem>
          <ToggleGroupItem value="apikey" disabled={disabled} className="w-full justify-center">
            <KeyRoundIcon aria-hidden className="size-3.5" />
            <span>
              <T>API key</T>
            </span>
          </ToggleGroupItem>
        </ToggleGroup>
      ) : null}

      {controller.mode === "apikey" ? (
        <div className="grid gap-3 rounded-md border border-border/60 bg-background/70 p-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="grid gap-1">
              <label className="text-xs font-medium text-foreground">
                <T>Relay route</T>
              </label>
              <Select
                value={controller.routePreset}
                disabled={disabled}
                onValueChange={(value) => {
                  if (
                    value === "cn" ||
                    value === "backup" ||
                    value === "global" ||
                    value === "custom"
                  ) {
                    controller.setRoutePreset(value);
                  }
                }}
              >
                <SelectTrigger size="sm">
                  <SelectValue>
                    {controller.routePreset === "cn"
                      ? gt("China preferred")
                      : controller.routePreset === "backup"
                        ? gt("China backup")
                        : controller.routePreset === "global"
                          ? gt("Global")
                          : gt("Custom URL")}
                  </SelectValue>
                </SelectTrigger>
                <SelectPopup align="start">
                  <SelectItem value="cn">
                    {gt("China preferred")} ({GETTOKEN_GATEWAYS.cn})
                  </SelectItem>
                  <SelectItem value="backup">
                    {gt("China backup")} ({GETTOKEN_GATEWAYS.backup})
                  </SelectItem>
                  <SelectItem value="global">
                    {gt("Global")} ({GETTOKEN_GATEWAYS.global})
                  </SelectItem>
                  <SelectItem value="custom">{gt("Custom URL")}</SelectItem>
                </SelectPopup>
              </Select>
            </div>

            {controller.routePreset === "custom" ? (
              <div className="grid gap-1">
                <label className="text-xs font-medium text-foreground">
                  <T>Base URL</T>
                </label>
                <Input
                  size="sm"
                  font="mono"
                  disabled={disabled}
                  value={controller.customBaseUrl}
                  onChange={(event) => controller.setCustomBaseUrl(event.target.value)}
                  placeholder="https://api.clawto.link"
                />
              </div>
            ) : claudeAllowed ? (
              <div className="grid gap-1">
                <label className="text-xs font-medium text-foreground">
                  <T>Claude auth header</T>
                </label>
                <Select
                  value={controller.claudeAuthHeader}
                  disabled={disabled}
                  onValueChange={(value) => {
                    if (value === "ANTHROPIC_AUTH_TOKEN" || value === "ANTHROPIC_API_KEY") {
                      controller.setClaudeAuthHeader(value);
                    }
                  }}
                >
                  <SelectTrigger size="sm">
                    <SelectValue>{controller.claudeAuthHeader}</SelectValue>
                  </SelectTrigger>
                  <SelectPopup align="start">
                    <SelectItem value="ANTHROPIC_AUTH_TOKEN">
                      {gt("ANTHROPIC_AUTH_TOKEN (Bearer, relays)")}
                    </SelectItem>
                    <SelectItem value="ANTHROPIC_API_KEY">
                      {gt("ANTHROPIC_API_KEY (x-api-key)")}
                    </SelectItem>
                  </SelectPopup>
                </Select>
              </div>
            ) : null}
          </div>

          <div className="grid gap-1">
            <label
              htmlFor="gettoken-manual-api-key"
              className="text-xs font-medium text-foreground"
            >
              <T>API key</T>
            </label>
            <Input
              id="gettoken-manual-api-key"
              size="sm"
              type="password"
              font="mono"
              disabled={disabled}
              value={controller.apiKey}
              onChange={(event) => controller.setApiKey(event.target.value)}
              placeholder="sk-..."
            />
          </div>

          <div className="flex flex-wrap items-center gap-4 text-xs">
            {codexAllowed ? (
              <label className="inline-flex cursor-pointer items-center gap-1.5">
                <Checkbox
                  checked={controller.importCodex}
                  disabled={disabled}
                  onCheckedChange={(checked) => controller.setImportCodex(checked === true)}
                />
                <span>Codex</span>
              </label>
            ) : null}
            {claudeAllowed ? (
              <label className="inline-flex cursor-pointer items-center gap-1.5">
                <Checkbox
                  checked={controller.importClaude}
                  disabled={disabled}
                  onCheckedChange={(checked) => controller.setImportClaude(checked === true)}
                />
                <span>Claude Code</span>
              </label>
            ) : null}
          </div>
        </div>
      ) : null}

      {controller.mode === "signin" && phase.kind === "idle" ? (
        <div className="rounded-md border border-border/60 bg-background/70 px-3 py-2.5 text-2xs text-muted-foreground">
          <T>Opens GetToken in your browser to authorize access and fetch your API key.</T>
        </div>
      ) : null}

      {controller.mode === "signin" && phase.kind === "starting" ? (
        <div className="flex items-center gap-2 rounded-md border border-border/60 bg-background/70 px-3 py-2.5 text-xs text-muted-foreground">
          <Loader2Icon aria-hidden className="size-3.5 animate-spin" />
          <T>Starting GetToken sign-in…</T>
        </div>
      ) : null}

      {controller.mode === "signin" && phase.kind === "waiting" ? (
        <div className="grid gap-2.5 rounded-md border border-border/60 bg-background/70 p-3">
          <div className="flex items-center gap-2 text-xs font-medium text-foreground">
            <Loader2Icon aria-hidden className="size-3.5 animate-spin text-primary" />
            <T>Waiting for GetToken authorization in your browser…</T>
          </div>
          <p className="text-2xs text-muted-foreground">
            <T>
              Complete sign-in and click approve in the browser tab. Botvis will detect it
              automatically.
            </T>
          </p>
          <div className="flex flex-wrap items-center gap-1.5">
            <Button
              type="button"
              size="xs"
              variant="outline"
              onClick={() => void controller.openAuthorizationUrl(phase.authorizeUrl)}
            >
              <ExternalLinkIcon aria-hidden className="size-3" />
              <T>Open sign-in page</T>
            </Button>
            <Button
              type="button"
              size="xs"
              variant="ghost-muted"
              onClick={() => void handleCopyUrl(phase.authorizeUrl)}
            >
              <CopyIcon aria-hidden className="size-3" />
              <T>Copy link</T>
            </Button>
            <Button type="button" size="xs" variant="ghost-muted" onClick={controller.reset}>
              <T>Cancel</T>
            </Button>
          </div>
        </div>
      ) : null}

      {controller.mode === "signin" &&
      (phase.kind === "denied" || phase.kind === "expired" || phase.kind === "error") ? (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2.5">
          <div className="flex min-w-0 items-start gap-2 text-xs text-destructive">
            <AlertCircleIcon aria-hidden className="mt-0.5 size-3.5 shrink-0" />
            <span className="min-w-0 break-words">
              {phase.kind === "denied"
                ? gt("GetToken authorization was declined.")
                : phase.kind === "expired"
                  ? gt("GetToken sign-in session expired. Please try again.")
                  : phase.message}
            </span>
          </div>
          <Button
            type="button"
            size="xs"
            variant="outline"
            disabled={disabled}
            onClick={() => void controller.startLogin()}
          >
            <RefreshCwIcon aria-hidden className="size-3" />
            <T>Try again</T>
          </Button>
        </div>
      ) : null}

      {controller.mode === "signin" && phase.kind === "approved" ? (
        <div className="grid gap-3">
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-success/30 bg-success/5 px-3 py-2">
            <div className="flex min-w-0 items-center gap-2">
              <CheckCircle2Icon aria-hidden className="size-4 shrink-0 text-success" />
              <div className="min-w-0">
                <div className="truncate text-xs font-medium text-foreground">
                  {phase.account.userName ?? phase.account.userEmail ?? "GetToken"}
                  {phase.account.userName && phase.account.userEmail ? (
                    <span className="ml-1.5 font-normal text-muted-foreground">
                      {phase.account.userEmail}
                    </span>
                  ) : null}
                </div>
                <div className="truncate font-mono text-4xs text-muted-foreground">
                  {phase.account.gatewayBaseUrl}
                </div>
              </div>
            </div>
            <Button
              type="button"
              size="xs"
              variant="ghost-muted"
              disabled={controller.isImporting}
              onClick={() => void controller.startLogin()}
            >
              <T>Switch account</T>
            </Button>
          </div>

          {phase.account.apiKeys.length > 1 ? (
            <div className="grid gap-1.5">
              <label
                htmlFor="gettoken-api-key-select"
                className="text-xs font-medium text-foreground"
              >
                <T>API key</T>
              </label>
              <Select
                value={String(phase.account.selectedApiKeyId)}
                disabled={phase.switchingKey || controller.isImporting}
                onValueChange={(next) => {
                  const id = Number(next);
                  if (Number.isInteger(id) && id > 0) {
                    void controller.selectApiKey(id);
                  }
                }}
              >
                <SelectTrigger id="gettoken-api-key-select" size="sm">
                  <SelectValue>
                    {(() => {
                      const current = phase.account.apiKeys.find(
                        (item) => item.id === phase.account.selectedApiKeyId,
                      );
                      return current ? `${current.name} (${current.masked})` : gt("Select API key");
                    })()}
                  </SelectValue>
                </SelectTrigger>
                <SelectPopup align="start" alignItemWithTrigger={false}>
                  {phase.account.apiKeys.map((key) => (
                    <SelectItem key={key.id} value={String(key.id)}>
                      {key.name} ({key.masked})
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            </div>
          ) : null}

          <div className="grid gap-2 sm:grid-cols-2">
            {codexAllowed ? (
              <div className="grid gap-2 rounded-md border border-border/70 bg-background/80 p-3">
                <div className="flex items-center justify-between gap-2">
                  <label className="flex cursor-pointer items-center gap-2 text-xs font-medium text-foreground">
                    <Checkbox
                      checked={controller.importCodex}
                      disabled={controller.isImporting}
                      onCheckedChange={(checked) => controller.setImportCodex(checked === true)}
                    />
                    <ProviderInstanceIcon
                      driverKind={CODEX_DRIVER}
                      displayName="Codex"
                      iconClassName="size-3.5"
                    />
                    <span>Codex</span>
                  </label>
                  <Badge variant="secondary" size="sm">
                    <T>
                      <Var>{phase.account.codexModels.length}</Var> models
                    </T>
                  </Badge>
                </div>
                <Input
                  size="sm"
                  disabled={!controller.importCodex || controller.isImporting}
                  value={controller.codexDisplayName}
                  onChange={(event) => controller.setCodexDisplayName(event.target.value)}
                  placeholder="GetToken"
                  aria-label={gt("Codex display name")}
                />
                <ModelPreviewChips
                  models={phase.account.codexModels}
                  emptyLabel={gt("Models will be discovered after import.")}
                />
              </div>
            ) : null}

            {claudeAllowed ? (
              <div className="grid gap-2 rounded-md border border-border/70 bg-background/80 p-3">
                <div className="flex items-center justify-between gap-2">
                  <label className="flex cursor-pointer items-center gap-2 text-xs font-medium text-foreground">
                    <Checkbox
                      checked={controller.importClaude}
                      disabled={controller.isImporting}
                      onCheckedChange={(checked) => controller.setImportClaude(checked === true)}
                    />
                    <ProviderInstanceIcon
                      driverKind={CLAUDE_DRIVER}
                      displayName="Claude Code"
                      iconClassName="size-3.5"
                    />
                    <span>Claude Code</span>
                  </label>
                  <Badge variant="secondary" size="sm">
                    <T>
                      <Var>{phase.account.claudeModels.length}</Var> models
                    </T>
                  </Badge>
                </div>
                <Input
                  size="sm"
                  disabled={!controller.importClaude || controller.isImporting}
                  value={controller.claudeDisplayName}
                  onChange={(event) => controller.setClaudeDisplayName(event.target.value)}
                  placeholder="GetToken"
                  aria-label={gt("Claude Code display name")}
                />
                <ModelPreviewChips
                  models={phase.account.claudeModels}
                  emptyLabel={gt("Claude models will be discovered after import.")}
                />
              </div>
            ) : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}
