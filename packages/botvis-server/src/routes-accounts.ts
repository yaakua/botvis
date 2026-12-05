import { BOTVIS_EXTENSION_OWNER_ID, BOTVIS_HTTP_ROUTES } from "@botvis/contracts";
import * as Effect from "effect/Effect";
import {
  ProviderRegistry,
  defineHttpRouteContribution,
  type HttpRouteContribution,
} from "../../../apps/server/src/extensionApi.ts";
import { NotFoundError, ValidationError } from "./errors.ts";
import {
  defineBotvisRoute,
  jsonResponse,
  requireParam,
  runWithIdempotency,
} from "./httpHelpers.ts";
import { BotvisControlPlaneService } from "./runtime.ts";

export function normalizeProviderId(provider: string): string {
  const lower = provider.trim().toLowerCase();
  if (lower === "claudeagent" || lower === "claude-agent" || lower === "claude-code") {
    return "claude";
  }
  if (lower === "openai-codex" || lower === "codex-cli") {
    return "codex";
  }
  return lower;
}

const providersRoute = defineHttpRouteContribution({
  id: "governance.providers.list",
  ownerId: BOTVIS_EXTENSION_OWNER_ID,
  version: 1,
  method: "GET",
  path: BOTVIS_HTTP_ROUTES.providers,
  handler: Effect.gen(function* () {
    const cp = yield* BotvisControlPlaneService;
    const upstreamRegistry = yield* Effect.serviceOption(ProviderRegistry);

    const botvisProviders = yield* Effect.tryPromise({
      try: () => cp.orchestrator.listProviders(),
      catch: (err) => err,
    }).pipe(Effect.orElseSucceed(() => []));

    const merged = new Map<
      string,
      {
        id: string;
        name: string;
        kind: string;
        available: boolean;
        authenticated: boolean;
        installed: boolean;
        models: string[];
        capabilities: string[];
        source: "upcomputer" | "botvis";
        detail: string | null;
      }
    >();

    for (const item of botvisProviders) {
      const key = normalizeProviderId(item.capabilities.provider);
      merged.set(key, {
        id: key,
        name: item.capabilities.displayName,
        kind: key,
        available: item.health.status !== "unavailable",
        authenticated: item.health.status === "healthy",
        installed: item.health.cliInstalled,
        models: [...item.capabilities.models],
        capabilities: [...item.capabilities.tools],
        source: "botvis",
        detail: item.health.message ?? null,
      });
    }

    if (upstreamRegistry._tag === "Some") {
      const upstream = yield* upstreamRegistry.value.getProviders.pipe(
        Effect.orElseSucceed(() => []),
      );
      for (const prov of upstream) {
        const key = normalizeProviderId(String(prov.driver));
        const existing = merged.get(key);
        const upstreamModels = prov.models.map((m) => String(m.slug));
        const mergedModels = Array.from(new Set([...upstreamModels, ...(existing?.models ?? [])]));
        merged.set(key, {
          id: existing ? key : String(prov.instanceId || key),
          name: prov.displayName ?? existing?.name ?? key,
          kind: key,
          available:
            (prov.enabled && prov.status !== "disabled" && prov.status !== "error") ||
            Boolean(existing?.available),
          authenticated: prov.auth.status === "authenticated" || Boolean(existing?.authenticated),
          installed: prov.installed || Boolean(existing?.installed),
          models: mergedModels,
          capabilities: existing?.capabilities ?? [],
          source: "upcomputer",
          detail: prov.message ?? existing?.detail ?? null,
        });
      }
    }

    return jsonResponse({ providers: Array.from(merged.values()) });
  }) as unknown as HttpRouteContribution["handler"],
});

export const BOTVIS_ACCOUNT_ROUTES: ReadonlyArray<HttpRouteContribution> = [
  providersRoute,

  defineBotvisRoute(
    "governance.accounts.list",
    "GET",
    BOTVIS_HTTP_ROUTES.accounts,
    ({ cp, query }) => {
      const rawProvider = query.get("provider");
      return jsonResponse({
        accounts: cp.orchestrator.accountBroker.listAccounts({
          provider: rawProvider ? normalizeProviderId(rawProvider) : undefined,
        }),
      });
    },
  ),

  defineBotvisRoute(
    "governance.accounts.create",
    "POST",
    BOTVIS_HTTP_ROUTES.accounts,
    async (ctx) => {
      const body = ctx.readBody<{
        id?: string;
        provider?: string;
        displayName?: string;
        credentialRef?: string;
        hostId?: string;
        maxConcurrentRuns?: number;
        enabled?: boolean;
        models?: string[];
        priority?: number;
      }>();
      if (!body.provider?.trim() || !body.displayName?.trim() || !body.credentialRef?.trim()) {
        throw new ValidationError(
          "Fields 'provider', 'displayName', and 'credentialRef' are required",
        );
      }
      const provider = normalizeProviderId(body.provider);
      const displayName = body.displayName;
      const credentialRef = body.credentialRef;
      return runWithIdempotency(ctx, "account.create", async () => {
        const account = ctx.cp.orchestrator.accountBroker.registerAccount({
          id: typeof body.id === "string" ? body.id : undefined,
          provider,
          displayName,
          credentialRef,
          hostId: typeof body.hostId === "string" ? body.hostId : undefined,
          maxConcurrentRuns:
            typeof body.maxConcurrentRuns === "number" ? body.maxConcurrentRuns : 2,
          enabled: typeof body.enabled === "boolean" ? body.enabled : true,
          models: Array.isArray(body.models) ? body.models.map(String) : [],
          priority: typeof body.priority === "number" ? body.priority : undefined,
        });
        ctx.cp.publishDomainEvent("account", account.id, "account.created", {
          accountId: account.id,
          provider: account.provider,
        });
        return { body: { account }, status: 201, resourceType: "account", resourceId: account.id };
      });
    },
  ),

  defineBotvisRoute(
    "governance.accounts.health-check",
    "POST",
    BOTVIS_HTTP_ROUTES.accountHealthCheck,
    async (ctx) => {
      const accountId = requireParam(ctx.params, "accountId");
      return runWithIdempotency(ctx, "account.health_check", async () => {
        const report = await ctx.cp.orchestrator.accountBroker.healthCheckAccount(accountId);
        const account = ctx.cp.orchestrator.accountBroker.getAccount(accountId);
        const quotaSnapshot =
          ctx.cp.orchestrator.accountBroker.getLatestQuotaSnapshots(accountId)[0] ?? null;
        return {
          body: { account, report, quotaSnapshot },
          status: 200,
          resourceType: "account",
          resourceId: accountId,
        };
      });
    },
  ),

  defineBotvisRoute("governance.usage.summary", "GET", BOTVIS_HTTP_ROUTES.usage, ({ cp }) =>
    jsonResponse(cp.getUsageSummaryResponse()),
  ),

  defineBotvisRoute(
    "governance.usage.account",
    "GET",
    BOTVIS_HTTP_ROUTES.usageByAccount,
    ({ cp, params }) => jsonResponse(cp.getAccountUsageResponse(requireParam(params, "accountId"))),
  ),

  defineBotvisRoute(
    "governance.runs.leases.create",
    "POST",
    BOTVIS_HTTP_ROUTES.runLeases,
    async (ctx) => {
      const runId = requireParam(ctx.params, "runId");
      const body = ctx.readBody<{
        accountId?: string;
        estimatedCost?: number | null;
        ttlMs?: number;
      }>();
      if (typeof body.accountId !== "string" || !body.accountId.trim()) {
        throw new ValidationError("Field 'accountId' is required");
      }
      const accountId = body.accountId;
      return runWithIdempotency(ctx, "run.lease_reserve", async () => {
        const lease = ctx.cp.orchestrator.accountBroker.reserveLease({
          accountId,
          runId,
          estimatedCost: body.estimatedCost ?? null,
          ttlMs: typeof body.ttlMs === "number" ? body.ttlMs : undefined,
        });
        return {
          body: { lease },
          status: 201,
          resourceType: "account_lease",
          resourceId: lease.id,
        };
      });
    },
  ),

  defineBotvisRoute(
    "governance.runs.leases.release",
    "DELETE",
    BOTVIS_HTTP_ROUTES.runLeaseById,
    async (ctx) => {
      const leaseId = requireParam(ctx.params, "leaseId");
      return runWithIdempotency(ctx, "run.lease_release", async () => {
        const lease = ctx.cp.orchestrator.accountBroker.releaseLease(leaseId);
        if (!lease) throw new NotFoundError(`Account lease "${leaseId}" not found`);
        return {
          body: { ok: true, lease },
          status: 200,
          resourceType: "account_lease",
          resourceId: leaseId,
        };
      });
    },
  ),
];
