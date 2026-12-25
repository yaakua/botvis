// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFS from "node:fs";
import {
  BOTVIS_EXTENSION_OWNER_ID,
  BOTVIS_HTTP_ROUTES,
  type ChatGptDotDetectedCodexAccount,
  type CreateChatGptDotBindingInput,
  type ForwardToChatGptDotInput,
  type SendChatGptDotMessageInput,
  type UpdateChatGptDotBindingInput,
} from "@botvis/contracts";
import * as Effect from "effect/Effect";
import { HttpServerResponse } from "effect/http";
import {
  ProviderRegistry,
  ServerSettingsService,
  defineHttpRouteContribution,
  type HttpRouteContribution,
} from "../../../apps/server/src/extensionApi.ts";
import { isProviderRateLimited } from "../../shared/src/usageLimits.ts";
import { isEligibleOfficialChatGptCodexProvider } from "./chatgptDotProtocol.ts";
import { defineBotvisRoute, jsonResponse, requireParam } from "./httpHelpers.ts";
import { BotvisControlPlaneService } from "./runtime.ts";

const chatGptDotStatusRoute = defineHttpRouteContribution({
  id: "chatgpt-dot.status",
  ownerId: BOTVIS_EXTENSION_OWNER_ID,
  version: 1,
  method: "GET",
  path: BOTVIS_HTTP_ROUTES.chatGptDotStatus,
  handler: Effect.gen(function* () {
    const cp = yield* BotvisControlPlaneService;
    const providerRegistryOpt = yield* Effect.serviceOption(ProviderRegistry);
    const settingsOpt = yield* Effect.serviceOption(ServerSettingsService);

    const [bindings, browserAvailability, settings, liveProviders] = yield* Effect.all([
      Effect.sync(() => cp.chatGptDot.listBindings()),
      Effect.tryPromise({
        try: () => cp.chatGptDot.getBrowserAvailability(),
        catch: (err) => err,
      }).pipe(
        Effect.orElseSucceed(() => ({
          managedChromeInstalled: false,
          browserName: null as "chrome" | "msedge" | null,
          egoBrowserInstalled: false,
        })),
      ),
      settingsOpt._tag === "Some"
        ? settingsOpt.value.getSettings.pipe(Effect.orElseSucceed(() => null))
        : Effect.succeed(null),
      providerRegistryOpt._tag === "Some"
        ? providerRegistryOpt.value.getProviders.pipe(Effect.orElseSucceed(() => []))
        : Effect.succeed([]),
    ]);

    const bindingByCodexId = new Map<string, string>();
    for (const b of bindings) {
      if (b.codexInstanceId) bindingByCodexId.set(b.codexInstanceId, b.id);
    }

    const nowMs = Date.now();
    const detectedCodexAccounts: ChatGptDotDetectedCodexAccount[] = [];
    for (const provider of liveProviders) {
      const instanceConfig = settings?.providerInstances?.[provider.instanceId] ?? null;
      if (
        !isEligibleOfficialChatGptCodexProvider(
          {
            instanceId: String(provider.instanceId),
            driver: String(provider.driver),
            enabled: provider.enabled,
            displayName: provider.displayName,
            auth: provider.auth,
          },
          instanceConfig,
        )
      ) {
        continue;
      }
      detectedCodexAccounts.push({
        instanceId: String(provider.instanceId),
        displayName: provider.displayName ?? String(provider.instanceId),
        email: provider.auth.email ?? null,
        planLabel: provider.auth.label ?? null,
        rateLimited: isProviderRateLimited(provider, nowMs),
        bindingId: bindingByCodexId.get(String(provider.instanceId)) ?? null,
      });
    }

    return jsonResponse({ bindings, detectedCodexAccounts, browserAvailability }, 200);
  }) as unknown as HttpRouteContribution["handler"],
});

export const BOTVIS_CHATGPT_DOT_ROUTES: ReadonlyArray<HttpRouteContribution> = [
  chatGptDotStatusRoute,

  defineBotvisRoute(
    "chatgpt-dot.bindings.list",
    "GET",
    BOTVIS_HTTP_ROUTES.chatGptDotBindings,
    (ctx) => jsonResponse({ bindings: ctx.cp.chatGptDot.listBindings() }),
  ),

  defineBotvisRoute(
    "chatgpt-dot.bindings.create",
    "POST",
    BOTVIS_HTTP_ROUTES.chatGptDotBindings,
    (ctx) => {
      const body = ctx.readBody<
        Record<string, unknown>
      >() as unknown as CreateChatGptDotBindingInput;
      const binding = ctx.cp.chatGptDot.createBinding(body);
      return jsonResponse({ binding }, 201);
    },
  ),

  defineBotvisRoute(
    "chatgpt-dot.bindings.get",
    "GET",
    BOTVIS_HTTP_ROUTES.chatGptDotBindingById,
    (ctx) => {
      const bindingId = requireParam(ctx.params, "bindingId");
      return jsonResponse({ binding: ctx.cp.chatGptDot.getBinding(bindingId) });
    },
  ),

  defineBotvisRoute(
    "chatgpt-dot.bindings.update",
    "PATCH",
    BOTVIS_HTTP_ROUTES.chatGptDotBindingById,
    async (ctx) => {
      const bindingId = requireParam(ctx.params, "bindingId");
      const body = ctx.readBody<
        Record<string, unknown>
      >() as unknown as UpdateChatGptDotBindingInput;
      return jsonResponse({ binding: await ctx.cp.chatGptDot.updateBinding(bindingId, body) });
    },
  ),

  defineBotvisRoute(
    "chatgpt-dot.bindings.delete",
    "DELETE",
    BOTVIS_HTTP_ROUTES.chatGptDotBindingById,
    async (ctx) => {
      const bindingId = requireParam(ctx.params, "bindingId");
      const clearProfile =
        ctx.query.get("clearProfile") === "1" || ctx.query.get("clearProfile") === "true";
      const result = await ctx.cp.chatGptDot.deleteBinding(bindingId, { clearProfile });
      return jsonResponse(result);
    },
  ),

  defineBotvisRoute(
    "chatgpt-dot.bindings.prepare",
    "POST",
    BOTVIS_HTTP_ROUTES.chatGptDotBindingPrepare,
    async (ctx) => {
      const bindingId = requireParam(ctx.params, "bindingId");
      const binding = await ctx.cp.chatGptDot.prepareLogin(bindingId);
      return jsonResponse({ binding });
    },
  ),

  defineBotvisRoute(
    "chatgpt-dot.bindings.verify",
    "POST",
    BOTVIS_HTTP_ROUTES.chatGptDotBindingVerify,
    async (ctx) => {
      const bindingId = requireParam(ctx.params, "bindingId");
      const binding = await ctx.cp.chatGptDot.verifyAndBind(bindingId);
      return jsonResponse({ binding });
    },
  ),

  defineBotvisRoute(
    "chatgpt-dot.bindings.toggle",
    "POST",
    BOTVIS_HTTP_ROUTES.chatGptDotBindingToggle,
    async (ctx) => {
      const bindingId = requireParam(ctx.params, "bindingId");
      const body = ctx.readBody<{ enabled?: unknown }>();
      const binding = await ctx.cp.chatGptDot.setEnabled(bindingId, Boolean(body.enabled));
      return jsonResponse({ binding });
    },
  ),

  defineBotvisRoute(
    "chatgpt-dot.bindings.sync",
    "POST",
    BOTVIS_HTTP_ROUTES.chatGptDotBindingSync,
    async (ctx) => {
      const bindingId = requireParam(ctx.params, "bindingId");
      const result = await ctx.cp.chatGptDot.syncBinding(bindingId);
      return jsonResponse(result);
    },
  ),

  defineBotvisRoute(
    "chatgpt-dot.messages.list",
    "GET",
    BOTVIS_HTTP_ROUTES.chatGptDotBindingMessages,
    (ctx) => {
      const bindingId = requireParam(ctx.params, "bindingId");
      return jsonResponse({
        binding: ctx.cp.chatGptDot.getBinding(bindingId),
        messages: ctx.cp.chatGptDot.getMessages(bindingId),
      });
    },
  ),

  defineBotvisRoute(
    "chatgpt-dot.messages.send",
    "POST",
    BOTVIS_HTTP_ROUTES.chatGptDotBindingMessages,
    async (ctx) => {
      const bindingId = requireParam(ctx.params, "bindingId");
      const body = ctx.readBody<Record<string, unknown>>() as unknown as SendChatGptDotMessageInput;
      const result = await ctx.cp.chatGptDot.enqueueMessage(bindingId, body);
      return jsonResponse(result, 202);
    },
  ),

  defineBotvisRoute(
    "chatgpt-dot.bindings.clear-local",
    "POST",
    BOTVIS_HTTP_ROUTES.chatGptDotBindingClearLocal,
    (ctx) => {
      const bindingId = requireParam(ctx.params, "bindingId");
      return jsonResponse({ binding: ctx.cp.chatGptDot.clearLocalHistory(bindingId) });
    },
  ),

  defineBotvisRoute(
    "chatgpt-dot.bindings.forward",
    "POST",
    BOTVIS_HTTP_ROUTES.chatGptDotBindingForward,
    async (ctx) => {
      const bindingId = requireParam(ctx.params, "bindingId");
      const body = ctx.readBody<Record<string, unknown>>() as unknown as ForwardToChatGptDotInput;
      const result = await ctx.cp.chatGptDot.forwardToBinding(bindingId, body);
      return jsonResponse(result, 202);
    },
  ),

  defineBotvisRoute(
    "chatgpt-dot.images.get",
    "GET",
    BOTVIS_HTTP_ROUTES.chatGptDotBindingImage,
    (ctx) => {
      const bindingId = requireParam(ctx.params, "bindingId");
      const imageName = requireParam(ctx.params, "imageName");
      const file = ctx.cp.chatGptDot.readLocalImage(bindingId, imageName);
      const bytes = NodeFS.readFileSync(file.path);
      return HttpServerResponse.uint8Array(bytes, {
        status: 200,
        headers: {
          "content-type": file.mimeType,
          "cache-control": "private, max-age=3600",
        },
      });
    },
  ),
];
