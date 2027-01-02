import { requirePublishingModel } from "./publishingModels.ts";
import * as NodeCrypto from "node:crypto";
import {
  BOTVIS_EXTENSION_OWNER_ID,
  BOTVIS_HTTP_ROUTES,
  type BotPackCapabilitySlotSpec,
  type BotPackInstallInput,
  type BotPackManifestV2,
  type BotPackSanitizePreviewInput,
  type BotPackUninstallInput,
  type BotPackUpdateApplyInput,
  type BotvisBillingCheckoutInput,
  type BotvisByokSlotConfig,
  type BotvisCapabilityChannelMode,
  type BotvisCapabilityCode,
  type BotvisOnboardingState,
  type CloudBotStorePublishInput,
  type CloudBotStoreUpdateInput,
  type FeishuConnectorConfigPatch,
} from "@botvis/contracts";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http";
import {
  CodexInstallation,
  ServerSettingsService,
  defineHttpRouteContribution,
  type HttpRouteContribution,
} from "../../../apps/server/src/extensionApi.ts";
import {
  applyBotPackUpdate,
  builtinTemplateToManifestV2,
  cloudListingToManifestV2,
  detachBotPack,
  getCachedPendingUpdateManifest,
  getInstalledBotPack,
  installBotPack,
  installEmbeddedSystemsForPack,
  listInstalledBotPacks,
  planBotPackUninstall,
  planBotPackUpdate,
  preflightBotPack,
  probeLocalCapabilitySlots,
  rollbackBotPackUpdate,
  runBotPackSmokeTest,
  uninstallBotPack,
} from "./botPackEngine.ts";
import {
  assertBotsExportable,
  assertManifestExportable,
  isStoreProtectedPack,
  sanitizeBotForClient,
  sanitizeCloudListingForClient,
  sanitizeCloudVersionForClient,
  sanitizePreflightReportForClient,
  sanitizeUpdatePlanForClient,
} from "./botPackProtection.ts";
import {
  buildSanitizedBotPack,
  parseBotPackBundle,
  serializeBotPackBundle,
} from "./botPackSanitizer.ts";
import { getOfficialCapabilityCustomKeyPolicy } from "./mcpConnectors.ts";
import { NotFoundError, ValidationError, mapErrorToHttp } from "./errors.ts";
import {
  buildFeishuOAuthStartUrl,
  getFeishuConnectorConfig,
  updateFeishuConnectorConfig,
} from "./feishuSync.ts";
import { defineBotvisRoute, jsonResponse, parseJsonString, requireParam } from "./httpHelpers.ts";
import {
  getSharedOfficialClaudeInstaller,
  inspectOfficialClaudeStatus,
  orchestrateOfficialClaudeSetup,
} from "./officialClaudeSetup.ts";
import { inspectOfficialCodexStatus, orchestrateOfficialCodexSetup } from "./officialCodexSetup.ts";
import { BotvisControlPlaneService } from "./runtime.ts";

const officialCodexStatusRoute = defineHttpRouteContribution({
  id: "providers.codex-official.status",
  ownerId: BOTVIS_EXTENSION_OWNER_ID,
  version: 1,
  method: "GET",
  path: BOTVIS_HTTP_ROUTES.officialCodexStatus,
  handler: Effect.gen(function* () {
    const cp = yield* BotvisControlPlaneService;
    const serverSettingsOpt = yield* Effect.serviceOption(ServerSettingsService);
    const codexInstallOpt = yield* Effect.serviceOption(CodexInstallation);

    const settings =
      serverSettingsOpt._tag === "Some"
        ? yield* serverSettingsOpt.value.getSettings.pipe(Effect.orElseSucceed(() => null))
        : null;
    const codexResolved =
      codexInstallOpt._tag === "Some"
        ? yield* codexInstallOpt.value.resolve().pipe(Effect.orElseSucceed(() => null))
        : null;
    const installState =
      codexInstallOpt._tag === "Some"
        ? yield* codexInstallOpt.value.state.pipe(Effect.orElseSucceed(() => null))
        : null;

    const status = inspectOfficialCodexStatus({
      codexResolved: codexResolved
        ? {
            executablePath: codexResolved.executablePath,
            source: codexResolved.source,
            version: codexResolved.version,
          }
        : null,
      installState,
      providerInstances: settings?.providerInstances,
      defaultModelSelection: settings?.defaultModelSelection,
      gatewayUrl: cp.gateway.getGatewayUrl(),
    });
    return jsonResponse({ status }, 200);
  }) as unknown as HttpRouteContribution["handler"],
});

const officialCodexSetupRoute = defineHttpRouteContribution({
  id: "providers.codex-official.setup",
  ownerId: BOTVIS_EXTENSION_OWNER_ID,
  version: 1,
  method: "POST",
  path: BOTVIS_HTTP_ROUTES.officialCodexSetup,
  handler: Effect.gen(function* () {
    const cp = yield* BotvisControlPlaneService;
    const serverSettingsOpt = yield* Effect.serviceOption(ServerSettingsService);
    const codexInstallOpt = yield* Effect.serviceOption(CodexInstallation);
    const request = yield* HttpServerRequest.HttpServerRequest;
    const rawBody = yield* request.text.pipe(Effect.orElseSucceed(() => ""));

    return yield* Effect.tryPromise({
      try: async () => {
        const body = parseJsonString<{
          autoInstall?: boolean;
          setAsDefault?: boolean;
          displayName?: string;
          defaultModel?: string;
        }>(rawBody);
        return body;
      },
      catch: (err) => err,
    }).pipe(
      Effect.flatMap((body) =>
        Effect.gen(function* () {
          const settings =
            serverSettingsOpt._tag === "Some"
              ? yield* serverSettingsOpt.value.getSettings.pipe(Effect.orElseSucceed(() => null))
              : null;
          const codexResolved =
            codexInstallOpt._tag === "Some"
              ? yield* codexInstallOpt.value.resolve().pipe(Effect.orElseSucceed(() => null))
              : null;
          const installState =
            codexInstallOpt._tag === "Some"
              ? yield* codexInstallOpt.value.state.pipe(Effect.orElseSucceed(() => null))
              : null;

          let startedInstallState = installState;
          let persisted = false;
          let pendingPersist: {
            exists: boolean;
            instanceId: import("@t3tools/contracts").ProviderInstanceId;
            instance: import("@t3tools/contracts").ProviderInstanceConfig;
            setAsDefault: boolean;
            defaultModel: string;
          } | null = null;
          let shouldStartInstall = false;

          const result = yield* Effect.tryPromise({
            try: async () =>
              await orchestrateOfficialCodexSetup(
                {
                  resolveCodex: async () =>
                    codexResolved
                      ? {
                          executablePath: codexResolved.executablePath,
                          source: codexResolved.source,
                          version: codexResolved.version,
                        }
                      : null,
                  getInstallState: async () => startedInstallState,
                  startCodexInstall: async () => {
                    shouldStartInstall = true;
                    return (
                      startedInstallState ?? {
                        driver: "codex" as import("@t3tools/contracts").ProviderDriverKind,
                        operationId: null,
                        phase: "downloading",
                        downloadedBytes: 0,
                        totalBytes: null,
                        version: null,
                        installedVersion: null,
                        executablePath: null,
                        canRemove: false,
                        message: "Downloading Codex.",
                      }
                    );
                  },
                  getProviderInstances: async () => settings?.providerInstances,
                  getDefaultModelSelection: async () => settings?.defaultModelSelection,
                  persistOfficialInstance: async (input) => {
                    pendingPersist = input;
                    return serverSettingsOpt._tag === "Some";
                  },
                  resolveBearerToken: async () => {
                    const token = await cp.gateway.resolveOfficialLlmToken();
                    if (!token) return null;
                    if (token.startsWith("sk-")) return token;
                    try {
                      const creds = await cp.gateway.provisionCliCredentials();
                      return creds.apiKey || token;
                    } catch {
                      return token;
                    }
                  },
                  gatewayUrl: cp.gateway.getGatewayUrl(),
                  markCodexAutoSetupDone: () => {
                    cp.gateway.updateOnboardingState({ codexAutoSetupDone: true });
                  },
                },
                {
                  autoInstall: body.autoInstall,
                  setAsDefault: body.setAsDefault,
                  displayName: body.displayName,
                  defaultModel: body.defaultModel,
                },
              ),
            catch: (err) => err,
          });

          if (shouldStartInstall && codexInstallOpt._tag === "Some") {
            const started = yield* codexInstallOpt.value.start.pipe(
              Effect.catch((err) =>
                Effect.succeed({
                  ...(startedInstallState ?? {
                    driver: "codex" as import("@t3tools/contracts").ProviderDriverKind,
                    operationId: null,
                    downloadedBytes: 0,
                    totalBytes: null,
                    version: null,
                    installedVersion: null,
                    executablePath: null,
                    canRemove: false,
                  }),
                  phase: "failed" as const,
                  message: err.message,
                }),
              ),
            );
            startedInstallState = started;
            const refreshedStatus = inspectOfficialCodexStatus({
              codexResolved: null,
              installState: started,
              providerInstances: settings?.providerInstances,
              defaultModelSelection: settings?.defaultModelSelection,
              gatewayUrl: cp.gateway.getGatewayUrl(),
            });
            return jsonResponse(
              {
                ...result,
                ok: started.phase !== "failed",
                status: refreshedStatus,
                message:
                  started.phase === "failed"
                    ? started.message || "Codex CLI 自动安装启动失败，请重试。"
                    : result.message,
              },
              200,
            );
          }

          if (pendingPersist !== null && serverSettingsOpt._tag === "Some") {
            const p = pendingPersist as {
              exists: boolean;
              instanceId: import("@t3tools/contracts").ProviderInstanceId;
              instance: import("@t3tools/contracts").ProviderInstanceConfig;
              setAsDefault: boolean;
              defaultModel: string;
            };
            yield* serverSettingsOpt.value.updateProviderInstance(
              {
                operation: p.exists ? "upsert" : "create",
                instanceId: p.instanceId,
                instance: p.instance,
              },
              p.setAsDefault
                ? {
                    defaultModelSelection: {
                      instanceId: p.instanceId,
                      model: p.defaultModel,
                    },
                  }
                : {},
            );
            persisted = true;
          }

          return jsonResponse(
            {
              ...result,
              persistedToServerSettings: persisted,
            },
            200,
          );
        }),
      ),
      Effect.catch((err) => {
        const mapped = mapErrorToHttp(err);
        return Effect.succeed(
          jsonResponse({ error: mapped.error, code: mapped.code }, mapped.status),
        );
      }),
    );
  }) as unknown as HttpRouteContribution["handler"],
});

const officialCodexInstallStartRoute = defineHttpRouteContribution({
  id: "providers.codex-official.install-start",
  ownerId: BOTVIS_EXTENSION_OWNER_ID,
  version: 1,
  method: "POST",
  path: BOTVIS_HTTP_ROUTES.officialCodexInstallStart,
  handler: Effect.gen(function* () {
    const cp = yield* BotvisControlPlaneService;
    const serverSettingsOpt = yield* Effect.serviceOption(ServerSettingsService);
    const codexInstallOpt = yield* Effect.serviceOption(CodexInstallation);

    if (codexInstallOpt._tag !== "Some") {
      return jsonResponse(
        { error: "Codex installation service is unavailable", code: "CODEX_INSTALL_UNAVAILABLE" },
        503,
      );
    }

    const started = yield* codexInstallOpt.value.start.pipe(
      Effect.map((installState) => ({ ok: true as const, installState })),
      Effect.catch((err) => Effect.succeed({ ok: false as const, error: err.message })),
    );
    if (!started.ok) {
      return jsonResponse({ error: started.error, code: "CODEX_INSTALL_FAILED" }, 400);
    }

    const settings =
      serverSettingsOpt._tag === "Some"
        ? yield* serverSettingsOpt.value.getSettings.pipe(Effect.orElseSucceed(() => null))
        : null;
    const status = inspectOfficialCodexStatus({
      codexResolved: null,
      installState: started.installState,
      providerInstances: settings?.providerInstances,
      defaultModelSelection: settings?.defaultModelSelection,
      gatewayUrl: cp.gateway.getGatewayUrl(),
    });
    return jsonResponse({ status }, 200);
  }) as unknown as HttpRouteContribution["handler"],
});

const officialClaudeStatusRoute = defineHttpRouteContribution({
  id: "providers.claude-official.status",
  ownerId: BOTVIS_EXTENSION_OWNER_ID,
  version: 1,
  method: "GET",
  path: BOTVIS_HTTP_ROUTES.officialClaudeStatus,
  handler: Effect.gen(function* () {
    const cp = yield* BotvisControlPlaneService;
    const serverSettingsOpt = yield* Effect.serviceOption(ServerSettingsService);
    const installer = getSharedOfficialClaudeInstaller();

    const settings =
      serverSettingsOpt._tag === "Some"
        ? yield* serverSettingsOpt.value.getSettings.pipe(Effect.orElseSucceed(() => null))
        : null;
    const claudeResolved = yield* Effect.tryPromise({
      try: () => installer.resolveClaude(),
      catch: () => null,
    }).pipe(Effect.orElseSucceed(() => null));
    const installState = installer.getInstallState();

    const status = inspectOfficialClaudeStatus({
      claudeResolved,
      installState,
      providerInstances: settings?.providerInstances,
      gatewayUrl: cp.gateway.getGatewayUrl(),
    });
    return jsonResponse({ status }, 200);
  }) as unknown as HttpRouteContribution["handler"],
});

const officialClaudeSetupRoute = defineHttpRouteContribution({
  id: "providers.claude-official.setup",
  ownerId: BOTVIS_EXTENSION_OWNER_ID,
  version: 1,
  method: "POST",
  path: BOTVIS_HTTP_ROUTES.officialClaudeSetup,
  handler: Effect.gen(function* () {
    const cp = yield* BotvisControlPlaneService;
    const serverSettingsOpt = yield* Effect.serviceOption(ServerSettingsService);
    const installer = getSharedOfficialClaudeInstaller();
    const request = yield* HttpServerRequest.HttpServerRequest;
    const rawBody = yield* request.text.pipe(Effect.orElseSucceed(() => ""));

    return yield* Effect.tryPromise({
      try: async () =>
        parseJsonString<{
          autoInstall?: boolean;
          displayName?: string;
        }>(rawBody),
      catch: (err) => err,
    }).pipe(
      Effect.flatMap((body) =>
        Effect.gen(function* () {
          const settings =
            serverSettingsOpt._tag === "Some"
              ? yield* serverSettingsOpt.value.getSettings.pipe(Effect.orElseSucceed(() => null))
              : null;

          let persisted = false;
          let pendingPersist: {
            exists: boolean;
            instanceId: import("@t3tools/contracts").ProviderInstanceId;
            instance: import("@t3tools/contracts").ProviderInstanceConfig;
          } | null = null;

          const result = yield* Effect.tryPromise({
            try: async () =>
              await orchestrateOfficialClaudeSetup(
                {
                  resolveClaude: () => installer.resolveClaude(),
                  getInstallState: async () => installer.getInstallState(),
                  startClaudeInstall: async () => installer.startInstall(),
                  getProviderInstances: async () => settings?.providerInstances,
                  persistOfficialInstance: async (input) => {
                    pendingPersist = input;
                    return serverSettingsOpt._tag === "Some";
                  },
                  resolveBearerToken: async () => {
                    const token = await cp.gateway.resolveOfficialLlmToken();
                    if (!token) return null;
                    if (token.startsWith("sk-")) return token;
                    try {
                      const creds = await cp.gateway.provisionCliCredentials();
                      return creds.apiKey || token;
                    } catch {
                      return token;
                    }
                  },
                  gatewayUrl: cp.gateway.getGatewayUrl(),
                  markClaudeAutoSetupDone: () => {
                    cp.gateway.updateOnboardingState({ claudeAutoSetupDone: true });
                  },
                },
                {
                  autoInstall: body.autoInstall,
                  displayName: body.displayName,
                },
              ),
            catch: (err) => err,
          });

          if (pendingPersist !== null && serverSettingsOpt._tag === "Some") {
            const p = pendingPersist as {
              exists: boolean;
              instanceId: import("@t3tools/contracts").ProviderInstanceId;
              instance: import("@t3tools/contracts").ProviderInstanceConfig;
            };
            yield* serverSettingsOpt.value.updateProviderInstance(
              {
                operation: p.exists ? "upsert" : "create",
                instanceId: p.instanceId,
                instance: p.instance,
              },
              {},
            );
            persisted = true;
          }

          return jsonResponse(
            {
              ...result,
              persistedToServerSettings: persisted,
            },
            200,
          );
        }),
      ),
      Effect.catch((err) => {
        const mapped = mapErrorToHttp(err);
        return Effect.succeed(
          jsonResponse({ error: mapped.error, code: mapped.code }, mapped.status),
        );
      }),
    );
  }) as unknown as HttpRouteContribution["handler"],
});

const officialClaudeInstallStartRoute = defineHttpRouteContribution({
  id: "providers.claude-official.install-start",
  ownerId: BOTVIS_EXTENSION_OWNER_ID,
  version: 1,
  method: "POST",
  path: BOTVIS_HTTP_ROUTES.officialClaudeInstallStart,
  handler: Effect.gen(function* () {
    const cp = yield* BotvisControlPlaneService;
    const serverSettingsOpt = yield* Effect.serviceOption(ServerSettingsService);
    const installer = getSharedOfficialClaudeInstaller();

    const installState = installer.startInstall();
    const settings =
      serverSettingsOpt._tag === "Some"
        ? yield* serverSettingsOpt.value.getSettings.pipe(Effect.orElseSucceed(() => null))
        : null;
    const status = inspectOfficialClaudeStatus({
      claudeResolved: null,
      installState,
      providerInstances: settings?.providerInstances,
      gatewayUrl: cp.gateway.getGatewayUrl(),
    });
    return jsonResponse({ status }, 200);
  }) as unknown as HttpRouteContribution["handler"],
});

export const BOTVIS_GATEWAY_ROUTES: ReadonlyArray<HttpRouteContribution> = [
  officialCodexStatusRoute,
  officialCodexSetupRoute,
  officialCodexInstallStartRoute,
  officialClaudeStatusRoute,
  officialClaudeSetupRoute,
  officialClaudeInstallStartRoute,

  defineBotvisRoute("gateway.account.state", "GET", BOTVIS_HTTP_ROUTES.accountState, ({ cp }) => {
    return jsonResponse({ account: cp.gateway.getAccountState() });
  }),

  defineBotvisRoute(
    "gateway.account.onboarding.get",
    "GET",
    BOTVIS_HTTP_ROUTES.accountOnboarding,
    ({ cp }) => {
      return jsonResponse({ onboarding: cp.gateway.getOnboardingState() });
    },
  ),

  defineBotvisRoute(
    "gateway.account.onboarding.put",
    "PUT",
    BOTVIS_HTTP_ROUTES.accountOnboarding,
    (ctx) => {
      const body = ctx.readBody<Partial<BotvisOnboardingState>>();
      const onboarding = ctx.cp.gateway.updateOnboardingState({
        ...(body.status === "unseen" || body.status === "skipped" || body.status === "completed"
          ? { status: body.status }
          : {}),
        ...(typeof body.trialBonusClaimed === "boolean"
          ? { trialBonusClaimed: body.trialBonusClaimed }
          : {}),
        ...(typeof body.trialBonusCredits === "number"
          ? { trialBonusCredits: body.trialBonusCredits }
          : {}),
        ...(typeof body.trialBonusValidityDays === "number"
          ? { trialBonusValidityDays: body.trialBonusValidityDays }
          : {}),
        ...(typeof body.codexAutoSetupDone === "boolean"
          ? { codexAutoSetupDone: body.codexAutoSetupDone }
          : {}),
        ...(typeof body.claudeAutoSetupDone === "boolean"
          ? { claudeAutoSetupDone: body.claudeAutoSetupDone }
          : {}),
      });
      return jsonResponse({ onboarding }, 200);
    },
  ),

  defineBotvisRoute(
    "gateway.account.oauth-start",
    "POST",
    BOTVIS_HTTP_ROUTES.accountOAuthStart,
    async (ctx) => {
      const body = ctx.readBody<{
        redirectUri?: string;
        useLoopbackServer?: boolean;
        locale?: string;
        preferredMethod?: "wechat" | "phone" | "google" | "auto";
      }>();
      const result = await ctx.cp.gateway.startDesktopOAuth({
        redirectUri: typeof body.redirectUri === "string" ? body.redirectUri : undefined,
        useLoopbackServer:
          typeof body.useLoopbackServer === "boolean" ? body.useLoopbackServer : undefined,
        locale: typeof body.locale === "string" ? body.locale : undefined,
        preferredMethod:
          body.preferredMethod === "wechat" ||
          body.preferredMethod === "phone" ||
          body.preferredMethod === "google" ||
          body.preferredMethod === "auto"
            ? body.preferredMethod
            : undefined,
      });
      return jsonResponse(result, 200);
    },
  ),

  defineBotvisRoute(
    "gateway.billing.catalog",
    "GET",
    BOTVIS_HTTP_ROUTES.billingCatalog,
    async (ctx) => {
      const catalog = await ctx.cp.gateway.fetchBillingCatalog({
        force: ctx.query.get("refresh") === "true",
      });
      return jsonResponse({ catalog }, 200);
    },
  ),

  defineBotvisRoute(
    "gateway.billing.checkout",
    "POST",
    BOTVIS_HTTP_ROUTES.billingCheckout,
    async (ctx) => {
      const body = ctx.readBody<Partial<BotvisBillingCheckoutInput>>();
      if (typeof body.productCode !== "string" || !body.productCode.trim()) {
        throw new ValidationError("Field 'productCode' is required");
      }
      const order = await ctx.cp.gateway.createBillingCheckout({
        productCode: body.productCode.trim(),
        currency: body.currency === "USD" ? "USD" : "CNY",
        locale:
          typeof body.locale === "string" && body.locale.trim() ? body.locale.trim() : "zh-CN",
      });
      return jsonResponse({ order }, 200);
    },
  ),

  defineBotvisRoute(
    "gateway.billing.order-status",
    "GET",
    BOTVIS_HTTP_ROUTES.billingOrderStatus,
    async (ctx) => {
      const orderId = requireParam(ctx.params, "orderId");
      const order = await ctx.cp.gateway.getBillingOrderStatus(orderId);
      const account = ctx.cp.gateway.getAccountState();
      return jsonResponse({ order, account }, 200);
    },
  ),

  defineBotvisRoute(
    "gateway.account.oauth-complete",
    "POST",
    BOTVIS_HTTP_ROUTES.accountOAuthComplete,
    async (ctx) => {
      const body = ctx.readBody<{
        code?: string;
        state?: string;
        callbackUrl?: string;
        deviceName?: string;
      }>();
      const account = await ctx.cp.gateway.completeDesktopOAuth({
        code: typeof body.code === "string" ? body.code : undefined,
        state: typeof body.state === "string" ? body.state : undefined,
        callbackUrl: typeof body.callbackUrl === "string" ? body.callbackUrl : undefined,
        deviceName: typeof body.deviceName === "string" ? body.deviceName : undefined,
      });
      return jsonResponse({ account }, 200);
    },
  ),

  defineBotvisRoute(
    "gateway.account.wechat-qr.start",
    "POST",
    BOTVIS_HTTP_ROUTES.accountWechatQrStart,
    async (ctx) => {
      const body = ctx.readBody<{
        locale?: string;
        colorScheme?: "light" | "dark";
      }>();
      const result = await ctx.cp.gateway.startWechatQrLogin({
        locale: typeof body.locale === "string" ? body.locale : undefined,
        colorScheme: body.colorScheme === "dark" ? "dark" : "light",
      });
      return jsonResponse(result, 200);
    },
  ),

  defineBotvisRoute(
    "gateway.account.wechat-qr.poll",
    "GET",
    BOTVIS_HTTP_ROUTES.accountWechatQrPoll,
    async (ctx) => {
      const attemptId = requireParam(ctx.params, "attemptId");
      const result = await ctx.cp.gateway.pollWechatQrLogin(attemptId);
      return jsonResponse(result, 200);
    },
  ),

  defineBotvisRoute(
    "gateway.account.wechat-qr.complete",
    "POST",
    BOTVIS_HTTP_ROUTES.accountWechatQrComplete,
    async (ctx) => {
      const body = ctx.readBody<{ attemptId?: string; loginToken?: string }>();
      if (typeof body.attemptId !== "string" || !body.attemptId.trim()) {
        throw new ValidationError("Field 'attemptId' is required");
      }
      const result = await ctx.cp.gateway.completeWechatQrLogin({
        attemptId: body.attemptId,
        loginToken: typeof body.loginToken === "string" ? body.loginToken : undefined,
      });
      return jsonResponse(result, 200);
    },
  ),

  defineBotvisRoute(
    "gateway.account.api-key-connect",
    "POST",
    BOTVIS_HTTP_ROUTES.accountApiKeyConnect,
    async (ctx) => {
      const body = ctx.readBody<{ apiKey?: string }>();
      if (typeof body.apiKey !== "string" || !body.apiKey.trim()) {
        throw new ValidationError("Field 'apiKey' is required");
      }
      const account = await ctx.cp.gateway.connectPersonalApiKey(body.apiKey);
      return jsonResponse({ account }, 200);
    },
  ),

  defineBotvisRoute(
    "gateway.account.wallet-refresh",
    "POST",
    BOTVIS_HTTP_ROUTES.accountWalletRefresh,
    async (ctx) => {
      const account = await ctx.cp.gateway.refreshWallet();
      return jsonResponse({ account }, 200);
    },
  ),

  defineBotvisRoute(
    "gateway.account.usage",
    "GET",
    BOTVIS_HTTP_ROUTES.accountUsage,
    async (ctx) => {
      const daysRaw = Number(ctx.query.get("days") ?? 7);
      const pageRaw = Number(ctx.query.get("page") ?? 1);
      const pageSizeRaw = Number(ctx.query.get("pageSize") ?? ctx.query.get("page_size") ?? 20);
      const catRaw = (ctx.query.get("category") ?? "all").trim().toLowerCase();
      const category =
        catRaw === "llm" || catRaw === "image" || catRaw === "video" || catRaw === "other"
          ? catRaw
          : "all";
      const usage = await ctx.cp.gateway.getAccountUsage({
        days: Number.isFinite(daysRaw) ? daysRaw : 7,
        page: Number.isFinite(pageRaw) ? pageRaw : 1,
        pageSize: Number.isFinite(pageSizeRaw) ? pageSizeRaw : 20,
        category,
      });
      return jsonResponse({ usage }, 200);
    },
  ),

  defineBotvisRoute(
    "gateway.account.cli-credentials",
    "POST",
    BOTVIS_HTTP_ROUTES.accountCliCredentials,
    async (ctx) => {
      const body = ctx.readBody<{
        forceRotate?: boolean;
        deviceName?: string;
      }>();
      const credentials = await ctx.cp.gateway.provisionCliCredentials({
        forceRotate: typeof body.forceRotate === "boolean" ? body.forceRotate : undefined,
        deviceName: typeof body.deviceName === "string" ? body.deviceName : undefined,
      });
      return jsonResponse({ credentials }, 200);
    },
  ),

  defineBotvisRoute("gateway.account.logout", "POST", BOTVIS_HTTP_ROUTES.accountLogout, (ctx) => {
    const account = ctx.cp.gateway.logout();
    return jsonResponse({ account }, 200);
  }),

  defineBotvisRoute(
    "gateway.capabilities.catalog",
    "GET",
    BOTVIS_HTTP_ROUTES.capabilitiesCatalog,
    async (ctx) => {
      const catalog = await ctx.cp.gateway.fetchCapabilitiesCatalog({
        force: ctx.query.get("refresh") === "true",
      });
      const config = ctx.cp.gateway.getCapabilitiesConfig();
      return jsonResponse({ catalog, config }, 200);
    },
  ),

  defineBotvisRoute(
    "gateway.model-pricing.catalog",
    "GET",
    BOTVIS_HTTP_ROUTES.modelPricingCatalog,
    async (ctx) => {
      const table = await ctx.cp.gateway.fetchModelPricingTable({
        force: ctx.query.get("refresh") === "true",
      });
      return jsonResponse({ table }, 200);
    },
  ),

  defineBotvisRoute(
    "gateway.model-pricing.relations",
    "GET",
    BOTVIS_HTTP_ROUTES.modelPricingRelations,
    async (ctx) => {
      const table = await ctx.cp.gateway.fetchModelPricingRelations({
        model: ctx.query.get("model") ?? undefined,
        vendor: ctx.query.get("vendor") ?? undefined,
        channelSource: ctx.query.get("channel_source") ?? undefined,
      });
      return jsonResponse({ table }, 200);
    },
  ),

  defineBotvisRoute(
    "gateway.capabilities.config.get",
    "GET",
    BOTVIS_HTTP_ROUTES.capabilitiesConfig,
    (ctx) => {
      return jsonResponse({ config: ctx.cp.gateway.getCapabilitiesConfig() }, 200);
    },
  ),

  defineBotvisRoute(
    "gateway.capabilities.config.put",
    "PUT",
    BOTVIS_HTTP_ROUTES.capabilitiesConfig,
    (ctx) => {
      const body = ctx.readBody<{
        capability?: BotvisCapabilityCode;
        mode?: BotvisCapabilityChannelMode;
        gatewayModel?: string | null;
        gatewayResolution?: string | null;
        gatewayDuration?: number | null;
        byok?: Partial<BotvisByokSlotConfig> & {
          apiKey?: string;
          clearApiKey?: boolean;
        };
      }>();
      if (!body.capability) {
        throw new ValidationError("Field 'capability' is required");
      }
      if (body.mode === "byok") {
        const policy = getOfficialCapabilityCustomKeyPolicy(body.capability);
        if (!policy.allowCustomKey) {
          throw new ValidationError(
            policy.reasonZh ||
              policy.reasonEn ||
              `Connector "${body.capability}" does not support custom API keys.`,
          );
        }
      }
      const config = ctx.cp.gateway.updateCapabilitySlotConfig({
        capability: body.capability,
        mode: body.mode,
        gatewayModel: body.gatewayModel,
        gatewayResolution: body.gatewayResolution,
        gatewayDuration: body.gatewayDuration,
        byok: body.byok,
      });
      return jsonResponse({ config }, 200);
    },
  ),

  defineBotvisRoute(
    "gateway.capabilities.invoke",
    "POST",
    BOTVIS_HTTP_ROUTES.capabilitiesInvoke,
    async (ctx) => {
      const body = ctx.readBody<{
        capability?: BotvisCapabilityCode;
        modeOverride?: BotvisCapabilityChannelMode;
        model?: string;
        resolution?: string;
        duration?: number;
        params?: Record<string, unknown>;
        idempotencyKey?: string;
        botId?: string | null;
        conversationId?: string | null;
        messageId?: string | null;
        runId?: string | null;
        parentAssetId?: string | null;
        autoRegisterAsset?: boolean;
      }>();
      if (!body.capability) {
        throw new ValidationError("Field 'capability' is required");
      }
      const result = await ctx.cp.gateway.invokeCapability({
        capability: body.capability,
        modeOverride: body.modeOverride,
        model: body.model,
        resolution: body.resolution,
        duration: body.duration,
        params: body.params,
        idempotencyKey: body.idempotencyKey ?? ctx.idempotencyKey ?? undefined,
        botId: body.botId ?? null,
        conversationId: body.conversationId ?? null,
        messageId: body.messageId ?? null,
        runId: body.runId ?? null,
        parentAssetId: body.parentAssetId ?? null,
        autoRegisterAsset: body.autoRegisterAsset,
      });
      return jsonResponse(result, 200);
    },
  ),

  // Cloud Bot Store routes
  defineBotvisRoute(
    "gateway.bot-store.list",
    "GET",
    BOTVIS_HTTP_ROUTES.botStoreCloudListings,
    async ({ cp, query }) => {
      const result = await cp.gateway.listCloudBotStoreListings({
        query: query.get("query") || undefined,
        category: query.get("category") || undefined,
        limit: query.get("limit") ? Number(query.get("limit")) : undefined,
      });
      return jsonResponse(
        {
          ...result,
          items: result.items.map(sanitizeCloudListingForClient),
        },
        200,
      );
    },
  ),

  defineBotvisRoute(
    "gateway.bot-store.detail",
    "GET",
    BOTVIS_HTTP_ROUTES.botStoreCloudListingById,
    async (ctx) => {
      const slugOrId = requireParam(ctx.params, "slugOrId");
      const result = await ctx.cp.gateway.getCloudBotStoreListing(slugOrId);
      return jsonResponse(
        {
          listing: sanitizeCloudListingForClient(result.listing),
          versions: result.versions.map(sanitizeCloudVersionForClient),
        },
        200,
      );
    },
  ),

  defineBotvisRoute(
    "gateway.bot-store.publish",
    "POST",
    BOTVIS_HTTP_ROUTES.botStoreCloudPublish,
    async (ctx) => {
      const body = ctx.readBody() as Partial<CloudBotStorePublishInput>;
      if (!body.botId?.trim()) {
        throw new ValidationError("Field 'botId' is required");
      }
      assertBotsExportable(ctx.cp, [body.botId.trim()]);
      const result = await ctx.cp.gateway.publishBotToCloudStore({
        recommendedModelHint: requirePublishingModel(
          await ctx.publishingModels(),
          body.recommendedModelHint,
        ),
        botId: body.botId.trim(),
        slug: body.slug,
        name: body.name,
        customRoleLabel: body.customRoleLabel,
        avatar: body.avatar,
        category: body.category,
        description: body.description,
        overview: body.overview,
        version: body.version,
        changelog: body.changelog,
        highlights: body.highlights,
        linkedCapabilities: body.linkedCapabilities,
        demoVideo: body.demoVideo,
        i18n: body.i18n,
      });
      return jsonResponse(result, 201);
    },
  ),

  defineBotvisRoute(
    "gateway.bot-store.update",
    "PUT",
    BOTVIS_HTTP_ROUTES.botStoreCloudListingById,
    async (ctx) => {
      const slugOrId = requireParam(ctx.params, "slugOrId");
      const body = ctx.readBody() as CloudBotStoreUpdateInput;
      if (body.botId?.trim()) {
        assertBotsExportable(ctx.cp, [body.botId.trim()]);
      }
      if (body.botId || body.recommendedModelHint !== undefined) {
        requirePublishingModel(await ctx.publishingModels(), body.recommendedModelHint);
      }
      const result = await ctx.cp.gateway.updateCloudBotStoreListing(slugOrId, body);
      return jsonResponse(result, 200);
    },
  ),

  defineBotvisRoute(
    "gateway.bot-store.delete",
    "DELETE",
    BOTVIS_HTTP_ROUTES.botStoreCloudListingById,
    async (ctx) => {
      const slugOrId = requireParam(ctx.params, "slugOrId");
      const result = await ctx.cp.gateway.deleteCloudBotStoreListing(slugOrId);
      return jsonResponse(result, 200);
    },
  ),

  defineBotvisRoute(
    "gateway.bot-store.pull",
    "POST",
    BOTVIS_HTTP_ROUTES.botStoreCloudPull,
    async (ctx) => {
      const slugOrId = requireParam(ctx.params, "slugOrId");
      const body = ctx.readBody<{ updateExistingBotId?: string }>();
      const result = await ctx.cp.gateway.pullCloudBotStoreListing(slugOrId, {
        updateExistingBotId: body.updateExistingBotId,
      });
      return jsonResponse(
        {
          ...result,
          listing: sanitizeCloudListingForClient(result.listing),
          bot: sanitizeBotForClient(ctx.cp, result.bot),
        },
        200,
      );
    },
  ),

  // Bot Pack v2 Engine Routes (B1 - B5)

  defineBotvisRoute("packs.list", "GET", BOTVIS_HTTP_ROUTES.botPacks, ({ cp }) => {
    return jsonResponse({ packs: listInstalledBotPacks(cp) }, 200);
  }),

  defineBotvisRoute("packs.get", "GET", BOTVIS_HTTP_ROUTES.botPackById, ({ cp, params }) => {
    const packInstanceId = requireParam(params, "packInstanceId");
    const pack = getInstalledBotPack(cp, packInstanceId);
    if (!pack) throw new NotFoundError(`Installed Bot Pack "${packInstanceId}" not found`);
    return jsonResponse({ pack }, 200);
  }),

  defineBotvisRoute("packs.preflight", "POST", BOTVIS_HTTP_ROUTES.botPackPreflight, async (ctx) => {
    const body = ctx.readBody<{
      manifest?: BotPackManifestV2;
      templateId?: string;
      cloudSlug?: string;
    }>();
    let manifest: BotPackManifestV2;
    if (body.manifest) {
      manifest = body.manifest;
    } else if (body.templateId) {
      manifest = builtinTemplateToManifestV2(ctx.cp.getBotTemplate(body.templateId));
    } else if (body.cloudSlug) {
      const detail = await ctx.cp.gateway.getCloudBotStoreListing(body.cloudSlug);
      manifest = cloudListingToManifestV2(detail.listing);
    } else {
      throw new ValidationError("Provide one of 'manifest', 'templateId', or 'cloudSlug'");
    }
    const report = await preflightBotPack(ctx.cp, manifest);
    return jsonResponse({ report: sanitizePreflightReportForClient(report) }, 200);
  }),

  defineBotvisRoute("packs.install", "POST", BOTVIS_HTTP_ROUTES.botPackInstall, async (ctx) => {
    const body = ctx.readBody() as unknown as BotPackInstallInput;
    let manifest: BotPackManifestV2;
    let source = body.source ?? "builtin";
    let verifiedOfficialInstall = false;
    let listingId = body.listingId ?? null;
    let cloudListing: {
      readonly id: string;
      readonly slug: string;
      readonly latestVersion: string;
      readonly protectionMode?: "local_share" | "store_protected" | undefined;
      readonly publisherType?: "official" | "developer" | undefined;
      readonly licenseType?: string | undefined;
    } | null = null;
    if (body.cloudSlug || body.source === "cloud") {
      ctx.cp.gateway.requireSignedInForBotStoreInstall();
    }
    if (body.manifest) {
      manifest = body.manifest;
      source = body.source ?? "file";
    } else if (body.templateId) {
      manifest = builtinTemplateToManifestV2(ctx.cp.getBotTemplate(body.templateId));
      source = "builtin";
    } else if (body.cloudSlug) {
      const pulled = await ctx.cp.gateway.fetchCloudBotStorePullPayload(body.cloudSlug, {
        purpose: "install",
      });
      verifiedOfficialInstall = pulled.verifiedOfficialInstall;
      manifest = cloudListingToManifestV2(pulled.listing);
      source = "cloud";
      listingId = pulled.listing.id;
      cloudListing = pulled.listing;
    } else {
      throw new ValidationError("Provide one of 'manifest', 'templateId', or 'cloudSlug'");
    }
    const attemptId = body.attemptId?.trim() || NodeCrypto.randomUUID();
    const installStartedMs = Date.now();
    try {
      const result = installBotPack(ctx.cp, manifest, {
        verifiedOfficialInstall,
        source,
        listingId,
        acceptPermissions: body.acceptPermissions,
        allowIncompatibleOs: body.allowIncompatibleOs,
        slotBindings: body.slotBindings,
        dataBindings: body.dataBindings,
        acceptedDataModels: body.acceptedDataModels,
        autoBindDataModels:
          body.autoBindDataModels ??
          (source === "cloud" && !body.dataBindings && !body.acceptedDataModels),
        locale: body.locale,
        protectionMode:
          body.protectionMode ??
          cloudListing?.protectionMode ??
          (source === "cloud" ? "store_protected" : undefined),
        publisherType: body.publisherType ?? cloudListing?.publisherType,
        licenseType: body.licenseType ?? cloudListing?.licenseType,
      });
      const installedSystems = await installEmbeddedSystemsForPack(
        ctx.cp,
        manifest,
        result.pack.memberMap,
        result.primaryBotId,
      );
      const refreshedBots = result.bots.map((b) => ctx.cp.store.getBot(b.id) ?? b);
      if (cloudListing) {
        ctx.cp.gateway.recordInstalledCloudStoreLink({
          botId: result.primaryBotId,
          listingId: cloudListing.id,
          slug: cloudListing.slug,
          version: cloudListing.latestVersion,
        });
        await ctx.cp.appTelemetry.recordLifecycleInstallResult({
          listingId: cloudListing.id,
          slug: cloudListing.slug,
          version: cloudListing.latestVersion,
          attemptId,
          outcome: "ok",
          pack: result.pack,
          durationMs: Date.now() - installStartedMs,
          enableConsentIfRequested: body.enableAppTelemetry,
        });
        const anySystemUnhealthy = installedSystems.some(
          (s) => s.status === "error" || s.status === "unhealthy",
        );
        await ctx.cp.appTelemetry.recordReadinessState(
          result.pack,
          anySystemUnhealthy ? "system_unhealthy" : "ready",
          anySystemUnhealthy ? "SYSTEM_HEALTH_FAILED" : undefined,
        );
        void ctx.cp.appTelemetry.flushNow().catch(() => {});
      }
      return jsonResponse(
        {
          ...result,
          installedSystems,
          bots: refreshedBots.map((b) => sanitizeBotForClient(ctx.cp, b)),
        },
        201,
      );
    } catch (err) {
      if (cloudListing) {
        await ctx.cp.appTelemetry.recordLifecycleInstallResult({
          listingId: cloudListing.id,
          slug: cloudListing.slug,
          version: cloudListing.latestVersion,
          attemptId,
          outcome: "failed",
          code: "PACK_INSTALL_FAILED",
          durationMs: Date.now() - installStartedMs,
          enableConsentIfRequested: body.enableAppTelemetry,
        });
        void ctx.cp.appTelemetry.flushNow().catch(() => {});
        ctx.cp.appDiagnostics.recordIncident({
          listingId: cloudListing.id,
          slug: cloudListing.slug,
          appName: manifest.name,
          appVersion: cloudListing.latestVersion,
          source: "install",
          component: "runtime",
          category: "app",
          code: "PACK_INSTALL_FAILED",
          rawLogTail: err instanceof Error ? err.message : String(err),
        });
      }
      throw err;
    }
  }),

  defineBotvisRoute(
    "packs.update-plan",
    "POST",
    BOTVIS_HTTP_ROUTES.botPackUpdatePlan,
    async (ctx) => {
      const packInstanceId = requireParam(ctx.params, "packInstanceId");
      const body = ctx.readBody<{ targetManifest?: BotPackManifestV2; cloudSlug?: string }>();
      const lock = getInstalledBotPack(ctx.cp, packInstanceId);
      if (!lock) throw new NotFoundError(`Installed Bot Pack "${packInstanceId}" not found`);
      let targetManifest = body.targetManifest;
      if (!targetManifest) {
        const slug = body.cloudSlug?.trim() || lock.slug;
        const pulled = await ctx.cp.gateway.fetchCloudBotStorePullPayload(slug, {
          purpose: "update_plan",
        });
        targetManifest = cloudListingToManifestV2(pulled.listing);
      }
      const plan = await planBotPackUpdate(ctx.cp, packInstanceId, targetManifest);
      return jsonResponse({ plan: sanitizeUpdatePlanForClient(plan) }, 200);
    },
  ),

  defineBotvisRoute(
    "packs.update-apply",
    "POST",
    BOTVIS_HTTP_ROUTES.botPackUpdateApply,
    async (ctx) => {
      const packInstanceId = requireParam(ctx.params, "packInstanceId");
      const body = ctx.readBody() as unknown as BotPackUpdateApplyInput;
      const lock = getInstalledBotPack(ctx.cp, packInstanceId);
      if (!lock) throw new NotFoundError(`Installed Bot Pack "${packInstanceId}" not found`);
      if (lock.source === "cloud" || body.cloudSlug) {
        ctx.cp.gateway.requireSignedInForBotStoreInstall();
      }
      let targetManifest = body.targetManifest;
      if (isStoreProtectedPack(lock)) {
        // C2 + C4: Never trust a client-supplied redacted manifest for store_protected packs.
        // Prefer server-side cached unredacted manifest from planBotPackUpdate, or re-fetch via cloud pull.
        const cached = targetManifest?.version
          ? getCachedPendingUpdateManifest(packInstanceId, targetManifest.version)
          : null;
        if (cached) {
          targetManifest = cached;
        } else if (!targetManifest || targetManifest.bots.every((m) => !m.instructions.trim())) {
          const slug = body.cloudSlug?.trim() || lock.slug;
          const pulled = await ctx.cp.gateway.fetchCloudBotStorePullPayload(slug, {
            purpose: "update",
          });
          targetManifest = cloudListingToManifestV2(pulled.listing);
        }
      } else if (!targetManifest) {
        const slug = body.cloudSlug?.trim() || lock.slug;
        const pulled = await ctx.cp.gateway.fetchCloudBotStorePullPayload(slug, {
          purpose: "update",
        });
        targetManifest = cloudListingToManifestV2(pulled.listing);
      }
      const updateAttemptId = NodeCrypto.randomUUID();
      try {
        const result = await applyBotPackUpdate(ctx.cp, packInstanceId, targetManifest, {
          resolutions: body.resolutions,
          confirmStructuralChanges: body.confirmStructuralChanges,
          acceptedDataModels: body.acceptedDataModels,
        });
        const primaryBotId = Object.values(result.pack.memberMap)[0]?.botId;
        if (targetManifest.embeddedSystems?.length && primaryBotId) {
          await installEmbeddedSystemsForPack(
            ctx.cp,
            targetManifest,
            result.pack.memberMap,
            primaryBotId,
          );
        }
        if (result.pack.source === "cloud" && result.pack.listingId) {
          if (primaryBotId) {
            ctx.cp.gateway.recordInstalledCloudStoreLink({
              botId: primaryBotId,
              listingId: result.pack.listingId,
              slug: result.pack.slug,
              version: result.pack.version,
            });
          }
          await ctx.cp.appTelemetry.recordPackLifecycleEvent({
            pack: result.pack,
            operation: "update",
            attemptId: updateAttemptId,
            outcome: "ok",
            fromVersion: lock.version,
            targetVersion: result.pack.version,
          });
          void ctx.cp.appTelemetry.flushNow().catch(() => {});
        }
        return jsonResponse(
          {
            ...result,
            updatedBots: result.updatedBots.map((b) => sanitizeBotForClient(ctx.cp, b)),
          },
          200,
        );
      } catch (err) {
        if (lock.source === "cloud" && lock.listingId) {
          await ctx.cp.appTelemetry.recordPackLifecycleEvent({
            pack: lock,
            operation: "update",
            attemptId: updateAttemptId,
            outcome: "failed",
            fromVersion: lock.version,
            targetVersion: targetManifest.version,
            code: "PACK_UPDATE_FAILED",
          });
          ctx.cp.appDiagnostics.recordIncident({
            packInstanceId: lock.packInstanceId,
            listingId: lock.listingId,
            slug: lock.slug,
            appName: lock.name,
            appVersion: targetManifest.version,
            source: "update",
            component: "runtime",
            category: "app",
            code: "PACK_UPDATE_FAILED",
            rawLogTail: err instanceof Error ? err.message : String(err),
          });
        }
        throw err;
      }
    },
  ),

  defineBotvisRoute("packs.rollback", "POST", BOTVIS_HTTP_ROUTES.botPackRollback, async (ctx) => {
    const packInstanceId = requireParam(ctx.params, "packInstanceId");
    const body = ctx.readBody<{ snapshotId?: string }>();
    const before = getInstalledBotPack(ctx.cp, packInstanceId);
    const result = rollbackBotPackUpdate(ctx.cp, packInstanceId, body.snapshotId);
    if (result.pack.source === "cloud" && result.pack.listingId) {
      await ctx.cp.appTelemetry.recordPackLifecycleEvent({
        pack: result.pack,
        operation: "rollback",
        attemptId: NodeCrypto.randomUUID(),
        outcome: "ok",
        fromVersion: before?.version,
        targetVersion: result.pack.version,
      });
      void ctx.cp.appTelemetry.flushNow().catch(() => {});
    }
    return jsonResponse(result, 200);
  }),

  defineBotvisRoute("packs.detach", "POST", BOTVIS_HTTP_ROUTES.botPackDetach, (ctx) => {
    const packInstanceId = requireParam(ctx.params, "packInstanceId");
    const pack = detachBotPack(ctx.cp, packInstanceId);
    ctx.cp.appTelemetry.onPackDetached(packInstanceId);
    return jsonResponse({ pack }, 200);
  }),

  defineBotvisRoute("packs.smoke-test", "POST", BOTVIS_HTTP_ROUTES.botPackSmokeTest, (ctx) => {
    const packInstanceId = requireParam(ctx.params, "packInstanceId");
    const result = runBotPackSmokeTest(ctx.cp, packInstanceId);
    return jsonResponse({ result }, 200);
  }),

  defineBotvisRoute(
    "packs.uninstall-plan",
    "GET",
    BOTVIS_HTTP_ROUTES.botPackUninstallPlan,
    ({ cp, params }) => {
      const packInstanceId = requireParam(params, "packInstanceId");
      const plan = planBotPackUninstall(cp, packInstanceId);
      return jsonResponse({ plan }, 200);
    },
  ),

  defineBotvisRoute("packs.uninstall", "POST", BOTVIS_HTTP_ROUTES.botPackUninstall, async (ctx) => {
    const packInstanceId = requireParam(ctx.params, "packInstanceId");
    const body = ctx.readBody<Partial<BotPackUninstallInput>>();
    const existingLock = getInstalledBotPack(ctx.cp, packInstanceId);
    if (existingLock?.source === "cloud" && existingLock.listingId) {
      await ctx.cp.appTelemetry.recordPackLifecycleEvent({
        pack: existingLock,
        operation: "uninstall",
        attemptId: NodeCrypto.randomUUID(),
        outcome: "ok",
        fromVersion: existingLock.version,
      });
      void ctx.cp.appTelemetry.flushNow().catch(() => {});
    }
    const result = uninstallBotPack(ctx.cp, packInstanceId, {
      dataDisposition: body.dataDisposition === "purge" ? "purge" : "backup",
      memoryDisposition: body.memoryDisposition === "purge" ? "purge" : "backup",
    });
    return jsonResponse({ result }, 200);
  }),

  // B4 + C2: Sanitizer preview, .botpack export/import, and Pack v2 cloud publish (with store_protected 403 guards)
  defineBotvisRoute(
    "packs.export.preview",
    "POST",
    BOTVIS_HTTP_ROUTES.botPackSanitizePreview,
    (ctx) => {
      const body = ctx.readBody<Partial<BotPackSanitizePreviewInput>>();
      if (!Array.isArray(body.botIds) || body.botIds.length === 0) {
        throw new ValidationError("Field 'botIds' must be a non-empty array");
      }
      assertBotsExportable(ctx.cp, body.botIds);
      const preview = buildSanitizedBotPack(ctx.cp, {
        ...(body as BotPackSanitizePreviewInput),
        botIds: body.botIds,
      });
      return jsonResponse(preview, 200);
    },
  ),

  defineBotvisRoute("packs.export", "POST", BOTVIS_HTTP_ROUTES.botPackExport, (ctx) => {
    const body = ctx.readBody<
      Partial<BotPackSanitizePreviewInput> & { manifest?: BotPackManifestV2 }
    >();
    if (Array.isArray(body.botIds) && body.botIds.length > 0) {
      assertBotsExportable(ctx.cp, body.botIds);
    }
    if (body.manifest) {
      assertManifestExportable(body.manifest);
    }
    const manifest =
      body.manifest ??
      buildSanitizedBotPack(ctx.cp, {
        ...(body as BotPackSanitizePreviewInput),
        botIds: body.botIds ?? [],
      }).manifest;
    assertManifestExportable(manifest);
    const bundle = serializeBotPackBundle(manifest);
    return jsonResponse({ bundle, filename: `${manifest.slug}-v${manifest.version}.botpack` }, 200);
  }),

  defineBotvisRoute(
    "packs.import.preview",
    "POST",
    BOTVIS_HTTP_ROUTES.botPackImportPreview,
    async (ctx) => {
      const body = ctx.readBody<{ bundle?: unknown; rawJson?: string }>();
      const manifest = parseBotPackBundle(body.bundle ?? body.rawJson);
      const report = await preflightBotPack(ctx.cp, manifest);
      return jsonResponse({ manifest, report }, 200);
    },
  ),

  defineBotvisRoute("packs.publish", "POST", BOTVIS_HTTP_ROUTES.botPackPublish, async (ctx) => {
    const body = ctx.readBody<
      Partial<BotPackSanitizePreviewInput> & { manifest?: BotPackManifestV2 }
    >();
    if (Array.isArray(body.botIds) && body.botIds.length > 0) {
      assertBotsExportable(ctx.cp, body.botIds);
    }
    if (body.manifest) {
      assertManifestExportable(body.manifest);
    }
    const manifest =
      body.manifest ??
      buildSanitizedBotPack(ctx.cp, {
        ...(body as BotPackSanitizePreviewInput),
        botIds: body.botIds ?? [],
      }).manifest;
    assertManifestExportable(manifest);
    requirePublishingModel(await ctx.publishingModels(), manifest.recommendedModelHint);
    const published = await ctx.cp.gateway.publishBotPackToCloudStore(manifest, body.botIds);
    return jsonResponse(published, 201);
  }),

  // B5: Local Capability Slot Probe
  defineBotvisRoute(
    "connectors.slots.probe",
    "POST",
    BOTVIS_HTTP_ROUTES.connectorSlotProbe,
    (ctx) => {
      const body = ctx.readBody<{ slots?: BotPackCapabilitySlotSpec[] }>();
      const slots = Array.isArray(body.slots) ? body.slots : [];
      const results = probeLocalCapabilitySlots(ctx.cp, slots);
      return jsonResponse({ slots: results }, 200);
    },
  ),

  // B6: Feishu Real Open API Connector Config & OAuth Bridge
  defineBotvisRoute(
    "connectors.feishu.config.get",
    "GET",
    BOTVIS_HTTP_ROUTES.feishuConnectorConfig,
    ({ cp }) => {
      return jsonResponse({ config: getFeishuConnectorConfig(cp) }, 200);
    },
  ),

  defineBotvisRoute(
    "connectors.feishu.config.put",
    "PUT",
    BOTVIS_HTTP_ROUTES.feishuConnectorConfig,
    (ctx) => {
      const body = ctx.readBody() as unknown as FeishuConnectorConfigPatch;
      const config = updateFeishuConnectorConfig(ctx.cp, body);
      return jsonResponse({ config }, 200);
    },
  ),

  defineBotvisRoute(
    "connectors.feishu.oauth.start",
    "POST",
    BOTVIS_HTTP_ROUTES.feishuConnectorOAuthStart,
    (ctx) => {
      const body = ctx.readBody<{ redirectUri?: string }>();
      const result = buildFeishuOAuthStartUrl(ctx.cp, body.redirectUri);
      return jsonResponse(result, 200);
    },
  ),

  defineBotvisRoute(
    "connectors.feishu.oauth.complete",
    "POST",
    BOTVIS_HTTP_ROUTES.feishuConnectorOAuthComplete,
    (ctx) => {
      const body = ctx.readBody<{ accessToken?: string; callbackUrl?: string }>();
      let accessToken = body.accessToken?.trim() || "";
      if (!accessToken && body.callbackUrl?.trim()) {
        try {
          const parsed = new URL(body.callbackUrl.trim());
          accessToken = parsed.searchParams.get("access_token")?.trim() || "";
        } catch {
          throw new ValidationError("Invalid callbackUrl");
        }
      }
      if (!accessToken) {
        throw new ValidationError(
          "Field 'accessToken' or callbackUrl with access_token is required",
        );
      }
      const config = updateFeishuConnectorConfig(ctx.cp, {
        authMode: "oauth",
        oauthAccessToken: accessToken,
      });
      return jsonResponse({ config }, 200);
    },
  ),
];
