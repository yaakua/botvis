// @effect-diagnostics globalDate:off
import * as NodeCrypto from "node:crypto";
import { BOTVIS_EXTENSION_OWNER_ID } from "@botvis/contracts";
import { AuthProvidersManageScope, CommandId, type AuthEnvironmentScope } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import {
  defineHttpRouteContribution,
  type HttpRouteContribution,
} from "../../../apps/server/src/extensionApi.ts";
import * as EnvironmentAuth from "../../../apps/server/src/auth/EnvironmentAuth.ts";
import * as ToolLaunch from "../../../apps/server/src/resourceTelemetry/ToolLaunch.ts";
import { readPublishingModels } from "./publishingModels.ts";
import { ProjectService } from "../../../apps/server/src/project/ProjectService.ts";
import { ConflictError, ValidationError, mapErrorToHttp } from "./errors.ts";
import { BotvisControlPlaneService, type BotvisControlPlane } from "./runtime.ts";

export type BotvisHttpMethod = HttpRouteContribution["method"];

export function jsonResponse(
  body: unknown,
  status = 200,
  headers?: Readonly<Record<string, string>>,
): HttpServerResponse.HttpServerResponse {
  return HttpServerResponse.jsonUnsafe(body, {
    status,
    headers: { "cache-control": "no-store", ...headers },
  });
}

export function getQueryParams(request: HttpServerRequest.HttpServerRequest): URLSearchParams {
  const idx = request.url.indexOf("?");
  return new URLSearchParams(idx === -1 ? "" : request.url.slice(idx + 1));
}

export function getPathname(request: HttpServerRequest.HttpServerRequest): string {
  const idx = request.url.indexOf("?");
  return idx === -1 ? request.url : request.url.slice(0, idx);
}

export function getHeader(
  request: HttpServerRequest.HttpServerRequest,
  name: string,
): string | null {
  const val = request.headers[name.toLowerCase()];
  if (typeof val !== "string") return null;
  const trimmed = val.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function getIdempotencyKey(request: HttpServerRequest.HttpServerRequest): string | null {
  return getHeader(request, "idempotency-key") ?? getHeader(request, "x-request-id");
}

export function parseJsonString<T extends Record<string, unknown> = Record<string, unknown>>(
  rawBody: string,
): T {
  const trimmed = rawBody.trim();
  if (!trimmed) return {} as T;
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch (err) {
    throw new ValidationError(`Invalid JSON body: ${(err as Error).message}`);
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new ValidationError("Request body must be a JSON object");
  }
  return parsed as T;
}

export function requireParam(
  params: Readonly<Record<string, string | undefined>>,
  name: string,
): string {
  const raw = params[name];
  if (!raw) throw new ValidationError(`Missing route parameter ":${name}"`);
  return decodeURIComponent(raw);
}

export interface CoreProjectMetadataSyncInput {
  readonly workspaceRoot: string;
  readonly faviconPath?: string | null;
  readonly clearProjectIcon?: boolean;
  readonly userTags?: ReadonlyArray<string>;
}

export interface BotvisRequestContext {
  readonly publishingModels: () => Promise<ReadonlyMap<string, string>>;
  readonly cp: BotvisControlPlane;
  readonly beforeCommand: (command: string, category?: string) => Promise<void>;
  readonly request: HttpServerRequest.HttpServerRequest;
  readonly params: Readonly<Record<string, string | undefined>>;
  readonly query: URLSearchParams;
  readonly requestId: string | null;
  readonly idempotencyKey: string | null;
  readonly principalSubject: string;
  readonly readBody: <T extends Record<string, unknown> = Record<string, unknown>>() => T;
  readonly syncCoreProjectMetadata: (input: CoreProjectMetadataSyncInput) => Promise<void>;
}

export interface BotvisRouteAuthOptions {
  readonly requiredScopes?: ReadonlyArray<AuthEnvironmentScope> | undefined;
  readonly requireDeveloperAccountAuthority?: boolean | undefined;
}

export function defineBotvisRoute(
  id: string,
  method: BotvisHttpMethod,
  path: HttpRouteContribution["path"],
  handler: (
    ctx: BotvisRequestContext,
  ) => HttpServerResponse.HttpServerResponse | Promise<HttpServerResponse.HttpServerResponse>,
  authOptions?: BotvisRouteAuthOptions,
): HttpRouteContribution {
  const shouldReadBody = method !== "GET" && method !== "OPTIONS";
  const effectHandler = Effect.gen(function* () {
    const cp = yield* BotvisControlPlaneService;
    const projectServiceOpt = yield* Effect.serviceOption(ProjectService);
    const envAuthOpt = yield* Effect.serviceOption(EnvironmentAuth.EnvironmentAuth);
    const request = yield* HttpServerRequest.HttpServerRequest;

    let principalSubject = "local-unscoped";
    if (
      authOptions &&
      (authOptions.requiredScopes?.length || authOptions.requireDeveloperAccountAuthority) &&
      Option.isSome(envAuthOpt)
    ) {
      const authResult = yield* envAuthOpt.value
        .authenticateHttpRequest(request)
        .pipe(Effect.result);
      if (authResult._tag === "Failure") {
        return jsonResponse({ error: "Authentication required", code: "AUTH_REQUIRED" }, 401);
      }
      const session = authResult.success;
      principalSubject = session.subject || session.sessionId;
      const scopeSet = new Set<string>(session.scopes);
      for (const reqScope of authOptions.requiredScopes ?? []) {
        if (!scopeSet.has(reqScope)) {
          return jsonResponse(
            {
              error: `Insufficient environment permission: ${reqScope} required`,
              code: "INSUFFICIENT_SCOPE",
            },
            403,
          );
        }
      }
      if (authOptions.requireDeveloperAccountAuthority) {
        const hasAuthority =
          scopeSet.has(AuthProvidersManageScope) ||
          session.subject === EnvironmentAuth.CLOUD_CONNECT_SUBJECT ||
          session.subject === EnvironmentAuth.INTERNAL_ADMINISTRATIVE_BOOTSTRAP_SUBJECT;
        if (!hasAuthority) {
          return jsonResponse(
            {
              error:
                "Remote or limited sessions cannot use the host developer account. Grant providers:manage permission or open Developer Center on the host.",
              code: "REMOTE_DEVELOPER_AUTH_REQUIRED",
            },
            403,
          );
        }
      }
    }
    const params = yield* HttpRouter.params;
    const query = getQueryParams(request);
    const requestId = getHeader(request, "x-request-id");
    const idempotencyKey = getIdempotencyKey(request);
    const rawBody = shouldReadBody ? yield* request.text.pipe(Effect.orElseSucceed(() => "")) : "";
    const readBody = <T extends Record<string, unknown> = Record<string, unknown>>(): T =>
      parseJsonString<T>(rawBody);
    const runWithServices = Effect.runPromiseWith(yield* Effect.context<ToolLaunch.ToolLaunch>());
    const syncCoreProjectMetadata = async (input: CoreProjectMetadataSyncInput): Promise<void> => {
      if (Option.isNone(projectServiceOpt)) return;
      const projectService = projectServiceOpt.value;
      await runWithServices(
        Effect.gen(function* () {
          const existing = yield* projectService.getByWorkspaceRoot(input.workspaceRoot);
          if (Option.isNone(existing)) return;
          yield* projectService.update({
            commandId: CommandId.make(`botvis-meta-sync:${NodeCrypto.randomUUID()}`),
            projectId: existing.value.id,
            ...(input.faviconPath === undefined ? {} : { faviconPath: input.faviconPath }),
            ...(input.clearProjectIcon ? { projectIcon: null } : {}),
            ...(input.userTags === undefined ? {} : { userTags: input.userTags }),
          });
        }).pipe(Effect.ignore),
      );
    };

    const outcome = yield* Effect.tryPromise({
      try: async (signal) =>
        await handler({
          cp,
          publishingModels: () => runWithServices(readPublishingModels, { signal }),
          beforeCommand: async (command, category) => {
            const kind = ToolLaunch.heavyCommand(command, category);
            if (
              kind &&
              !(await runWithServices(
                Effect.flatMap(ToolLaunch.ToolLaunch, (gate) => gate.admit(kind)),
                { signal },
              ))
            ) {
              throw new ConflictError(
                "Memory pressure prevented startup. No command was launched. Retry when memory is available.",
              );
            }
            signal.throwIfAborted();
          },
          request,
          params,
          query,
          requestId,
          idempotencyKey,
          principalSubject,
          readBody,
          syncCoreProjectMetadata,
        }),
      catch: (err) => err,
    }).pipe(
      Effect.catch((err) => {
        if (
          err &&
          typeof err === "object" &&
          "status" in err &&
          typeof (err as { status?: unknown }).status === "number" &&
          "code" in err &&
          typeof (err as { code?: unknown }).code === "string"
        ) {
          const custom = err as { status: number; code: string; message?: string };
          return Effect.succeed(
            jsonResponse(
              { error: custom.message ?? custom.code, code: custom.code },
              custom.status as 400,
            ),
          );
        }
        const mapped = mapErrorToHttp(err);
        return Effect.succeed(
          jsonResponse(
            {
              error: mapped.error,
              code: mapped.code,
              ...(mapped.details ? { details: mapped.details } : {}),
            },
            mapped.status,
          ),
        );
      }),
    );

    return requestId ? HttpServerResponse.setHeader(outcome, "x-request-id", requestId) : outcome;
  });

  return defineHttpRouteContribution({
    id,
    ownerId: BOTVIS_EXTENSION_OWNER_ID,
    version: 1,
    method,
    path,
    handler: effectHandler as unknown as HttpRouteContribution["handler"],
  });
}

export async function runWithIdempotency<T>(
  ctx: BotvisRequestContext,
  operation: string,
  fn: () => Promise<{
    readonly body: T;
    readonly status?: number | undefined;
    readonly resourceType?: string | undefined;
    readonly resourceId?: string | undefined;
  }>,
): Promise<HttpServerResponse.HttpServerResponse> {
  const scopedKey = ctx.idempotencyKey
    ? `${ctx.request.method}:${getPathname(ctx.request)}:${ctx.idempotencyKey}`
    : null;

  const result = await ctx.cp.store.idempotency.withIdempotency<T>(
    scopedKey,
    operation,
    async () => {
      const executed = await fn();
      return {
        response: executed.body,
        statusCode: executed.status ?? 200,
        resourceType: executed.resourceType,
        resourceId: executed.resourceId,
      };
    },
  );

  const headers: Record<string, string> = {};
  if (result.replayed) {
    headers["x-idempotent-replayed"] = "true";
  }
  return jsonResponse(result.response, result.statusCode, headers);
}
