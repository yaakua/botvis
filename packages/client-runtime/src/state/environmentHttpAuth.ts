import { msg } from "gt-i18n";
import { translatableMessage } from "../errors/translatable.ts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import {
  EnvironmentAuthInvalidError,
  EnvironmentHttpCommonError,
  ORCHESTRATION_PROTOCOL_HEADER,
  ORCHESTRATION_PROTOCOL_VERSION_TEXT,
} from "@t3tools/contracts";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { withRelayClientTracing } from "@t3tools/shared/relayTracing";
import {
  FetchHttpClient,
  HttpClient,
  HttpClientRequest,
  HttpClientResponse,
  type HttpMethod,
} from "effect/http";

import * as RemoteEnvironmentAuthorization from "../authorization/service.ts";
import type { PreparedConnection, PreparedHttpAuthorization } from "../connection/model.ts";
import * as EnvironmentSupervisor from "../connection/supervisor.ts";
import * as ManagedRelay from "../relay/managedRelay.ts";
import {
  executeEnvironmentHttpRequest,
  makeEnvironmentHttpApiGroupClient,
  makeEnvironmentHttpApiUrlBuilder,
  RemoteEnvironmentAuthFetchError,
  RemoteEnvironmentAuthTimeoutError,
  type RemoteEnvironmentRequestError,
} from "../rpc/http.ts";

const DEFAULT_ENVIRONMENT_JSON_TIMEOUT_MS = 15_000;

const decodeUnknownJson = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown));
const decodeEnvironmentAuthInvalidErrorOption = Schema.decodeUnknownOption(
  EnvironmentAuthInvalidError,
);
const decodeEnvironmentHttpCommonErrorOption = Schema.decodeUnknownOption(
  EnvironmentHttpCommonError,
);

export type EnvironmentJsonHttpMethod = "GET" | "POST" | "PATCH" | "PUT" | "DELETE";

export interface ExecuteConnectedEnvironmentJsonRequestInput {
  readonly path: string;
  readonly method?: EnvironmentJsonHttpMethod | undefined;
  readonly body?: unknown | undefined;
  readonly timeoutMs?: number | undefined;
}

export function resolveEnvironmentPathUrl(httpBaseUrl: string, pathWithQuery: string): string {
  const base = new URL(httpBaseUrl);
  const normalizedPath = pathWithQuery.startsWith("/") ? pathWithQuery : `/${pathWithQuery}`;
  const target = new URL(normalizedPath, "http://environment-path.invalid");
  const basePath = base.pathname.replace(/\/+$/, "");
  base.pathname = `${basePath}${target.pathname}` || "/";
  if (base.search.length === 0) {
    base.search = target.search;
  } else if (target.search.length > 0) {
    for (const [key, value] of target.searchParams.entries()) {
      base.searchParams.append(key, value);
    }
  }
  base.hash = target.hash;
  return base.toString();
}

export interface EnvironmentHttpAuthHeaders {
  readonly authorization?: string;
  readonly dpop?: string;
}

export function withOrchestrationProtocolHeader(
  headers: EnvironmentHttpAuthHeaders,
): EnvironmentHttpAuthHeaders & {
  readonly [ORCHESTRATION_PROTOCOL_HEADER]: typeof ORCHESTRATION_PROTOCOL_VERSION_TEXT;
} {
  return {
    ...headers,
    [ORCHESTRATION_PROTOCOL_HEADER]: ORCHESTRATION_PROTOCOL_VERSION_TEXT,
  };
}

/**
 * Cookie-authenticated environments need credentialed mode for cross-origin fetches; bearer/DPoP uses headers.
 * `FetchHttpClient` reads `RequestInit` from the fiber context per request.
 */
const withEnvironmentRequestInit = <A, E, R>(
  authorization: PreparedHttpAuthorization | null,
  requestInit: RequestInit | undefined,
  request: Effect.Effect<A, E, R>,
): Effect.Effect<A, E, R> => {
  if (authorization !== null && requestInit === undefined) return request;
  return request.pipe(
    Effect.provideService(FetchHttpClient.RequestInit, {
      ...requestInit,
      ...(authorization === null ? { credentials: "include" as const } : {}),
    }),
  );
};

const buildEnvironmentAuthHeaders = Effect.fn("environmentHttpAuth.buildEnvironmentAuthHeaders")(
  function* (
    authorization: PreparedHttpAuthorization | null,
    method: HttpMethod.HttpMethod,
    url: string,
    signer: Option.Option<ManagedRelay.ManagedRelayDpopSigner["Service"]>,
  ): Effect.fn.Return<EnvironmentHttpAuthHeaders, RemoteEnvironmentAuthFetchError> {
    if (authorization === null) {
      return {};
    }
    if (authorization._tag === "Bearer") {
      return { authorization: `Bearer ${authorization.token}` };
    }
    if (Option.isNone(signer)) {
      return yield* new RemoteEnvironmentAuthFetchError({
        ...translatableMessage(
          msg("No DPoP signer is available to authorize the environment request."),
        ),
        cause: authorization._tag,
      });
    }
    const proof = yield* signer.value
      .createProof({ method, url, accessToken: authorization.accessToken })
      .pipe(
        Effect.mapError(
          (cause) =>
            new RemoteEnvironmentAuthFetchError({
              ...translatableMessage(
                msg("Could not create the environment request authorization proof."),
              ),
              cause,
            }),
        ),
      );
    return { authorization: `DPoP ${authorization.accessToken}`, dpop: proof };
  },
);

const ENVIRONMENT_REQUEST_SPAN = "clientRuntime.state.executeAuthenticatedEnvironmentHttpRequest";

const withEnvironmentRequestSpan = <A, E, R>(
  prepared: Pick<PreparedConnection, "httpAuthorization">,
  effect: Effect.Effect<A, E, R>,
) =>
  prepared.httpAuthorization?._tag === "Dpop"
    ? effect.pipe(Effect.withSpan(ENVIRONMENT_REQUEST_SPAN, { root: true }), withRelayClientTracing)
    : effect.pipe(Effect.withSpan(ENVIRONMENT_REQUEST_SPAN));

const readConnectedEnvironmentContext = Effect.fnUntraced(function* () {
  const supervisor = yield* EnvironmentSupervisor.EnvironmentSupervisor;
  const prepared = yield* SubscriptionRef.get(supervisor.prepared);
  if (Option.isNone(prepared)) {
    return yield* new RemoteEnvironmentAuthFetchError({
      ...translatableMessage(msg("The environment is not connected.")),
      cause: supervisor.target._tag,
    });
  }
  return {
    prepared: prepared.value,
    signer: yield* Effect.serviceOption(ManagedRelay.ManagedRelayDpopSigner),
    remoteAuthorization: yield* Effect.serviceOption(
      RemoteEnvironmentAuthorization.RemoteEnvironmentAuthorization,
    ),
  };
});

/**
 * A DPoP request is Botvis Connect work, so its span starts an exported trace that
 * the environment continues; its local caller's span would leave that trace
 * without a root.
 */
export const executeAuthenticatedEnvironmentHttpRequest = <
  Group extends Parameters<typeof makeEnvironmentHttpApiGroupClient>[1],
  A,
  E,
  R,
>(
  input: Parameters<typeof executeEnvironmentRequest<Group, A, E, R>>[0],
) => withEnvironmentRequestSpan(input.prepared, executeEnvironmentRequest(input));

/** Sends the request with this client's own credentials on the supervised environment. */
export const executeConnectedEnvironmentHttpRequest = Effect.fn(
  "clientRuntime.state.executeConnectedEnvironmentHttpRequest",
)(function* <Group extends Parameters<typeof makeEnvironmentHttpApiGroupClient>[1], A, E, R>(
  input: Omit<
    Parameters<typeof executeEnvironmentRequest<Group, A, E, R>>[0],
    "prepared" | "signer" | "remoteAuthorization"
  >,
) {
  const context = yield* readConnectedEnvironmentContext();
  return yield* executeAuthenticatedEnvironmentHttpRequest({
    ...input,
    ...context,
  });
});

export const executeAuthenticatedEnvironmentJsonRequest = (input: {
  readonly prepared: Pick<
    PreparedConnection,
    "environmentId" | "httpBaseUrl" | "httpAuthorization" | "target"
  >;
  readonly signer: Option.Option<ManagedRelay.ManagedRelayDpopSigner["Service"]>;
  readonly remoteAuthorization?:
    | Option.Option<RemoteEnvironmentAuthorization.RemoteEnvironmentAuthorization["Service"]>
    | undefined;
  readonly path: string;
  readonly method?: EnvironmentJsonHttpMethod | undefined;
  readonly body?: unknown | undefined;
  readonly timeoutMs?: number | undefined;
}) => withEnvironmentRequestSpan(input.prepared, executeEnvironmentJsonRequest(input));

export interface ResolvedEnvironmentFetchAuth {
  readonly requestUrl: string;
  readonly headers: EnvironmentHttpAuthHeaders;
  readonly credentials?: "include" | undefined;
  readonly accessToken?: string | undefined;
}

/**
 * Resolves the target URL, auth headers (Bearer / DPoP), and cookie credentials for a raw `fetch`
 * call against a prepared environment connection. Supports DPoP token renewal on 401 via
 * `rejectedAccessToken`.
 */
export const resolveEnvironmentFetchAuth = Effect.fn(
  "clientRuntime.state.resolveEnvironmentFetchAuth",
)(function* (input: {
  readonly prepared: Pick<
    PreparedConnection,
    "environmentId" | "httpBaseUrl" | "httpAuthorization" | "target"
  >;
  readonly method: HttpMethod.HttpMethod;
  readonly requestUrl: string;
  readonly rejectedAccessToken?: string | undefined;
}): Effect.fn.Return<ResolvedEnvironmentFetchAuth, RemoteEnvironmentAuthFetchError> {
  const signer = yield* Effect.serviceOption(ManagedRelay.ManagedRelayDpopSigner);
  const remoteAuthorization = yield* Effect.serviceOption(
    RemoteEnvironmentAuthorization.RemoteEnvironmentAuthorization,
  );
  let httpBaseUrl = input.prepared.httpBaseUrl;
  let authorization = input.prepared.httpAuthorization;
  let resolvedUrl = input.requestUrl;

  if (authorization?._tag === "Dpop") {
    if (Option.isNone(remoteAuthorization)) {
      return yield* new RemoteEnvironmentAuthFetchError({
        ...translatableMessage(
          msg("No relay authorization service is available for the environment request."),
        ),
        cause: input.prepared.target._tag,
      });
    }
    const authFetchError = (cause: unknown) =>
      new RemoteEnvironmentAuthFetchError({
        ...translatableMessage(msg("Could not authorize the environment request.")),
        cause,
      });
    const direct = authorization.directConnection;
    if (direct !== undefined) {
      authorization = yield* remoteAuthorization.value
        .authorizeDirectDpopHttp(direct, input.rejectedAccessToken)
        .pipe(Effect.mapError(authFetchError));
    } else {
      const current = yield* remoteAuthorization.value
        .authorizeDpopHttp({
          expectedEnvironmentId: input.prepared.environmentId,
          ...(input.rejectedAccessToken === undefined
            ? {}
            : { rejectedAccessToken: input.rejectedAccessToken }),
        })
        .pipe(Effect.mapError(authFetchError));
      if (input.prepared.target._tag === "RelayConnectionTarget") {
        const previousBase = httpBaseUrl.replace(/\/+$/, "");
        httpBaseUrl = current.httpBaseUrl;
        if (previousBase.length > 0 && resolvedUrl.startsWith(previousBase)) {
          const suffix = resolvedUrl.slice(previousBase.length);
          resolvedUrl = resolveEnvironmentPathUrl(httpBaseUrl, suffix || "/");
        }
      }
      authorization = current.httpAuthorization;
    }
  }

  const headers = yield* buildEnvironmentAuthHeaders(
    authorization,
    input.method,
    resolvedUrl,
    signer,
  );

  return {
    requestUrl: resolvedUrl,
    headers,
    ...(authorization === null ? { credentials: "include" as const } : {}),
    ...(authorization?._tag === "Dpop" ? { accessToken: authorization.accessToken } : {}),
  };
});

/** Sends a JSON request with this client's own credentials on the supervised environment. */
export const executeConnectedEnvironmentJsonRequest = Effect.fn(
  "clientRuntime.state.executeConnectedEnvironmentJsonRequest",
)(function* (input: ExecuteConnectedEnvironmentJsonRequestInput) {
  const context = yield* readConnectedEnvironmentContext();
  return yield* executeAuthenticatedEnvironmentJsonRequest({
    ...input,
    ...context,
  });
});

interface AuthenticatedEnvironmentAuthInput {
  readonly prepared: Pick<
    PreparedConnection,
    "environmentId" | "httpBaseUrl" | "httpAuthorization" | "target"
  >;
  readonly signer: Option.Option<ManagedRelay.ManagedRelayDpopSigner["Service"]>;
  readonly remoteAuthorization?:
    | Option.Option<RemoteEnvironmentAuthorization.RemoteEnvironmentAuthorization["Service"]>
    | undefined;
  readonly method: HttpMethod.HttpMethod;
  readonly timeoutMs: number;
  readonly requestInit?: RequestInit | undefined;
}

const executeAuthenticatedLoop = Effect.fnUntraced(function* <A, E, R>(
  input: AuthenticatedEnvironmentAuthInput & {
    readonly requestUrlFor: (baseUrl: string) => string;
    readonly execute: (context: {
      readonly httpBaseUrl: string;
      readonly requestUrl: string;
      readonly headers: EnvironmentHttpAuthHeaders;
    }) => Effect.Effect<A, E, R>;
    readonly isUnauthorizedResponse?: ((response: NoInfer<A>) => boolean) | undefined;
  },
): Effect.fn.Return<A, RemoteEnvironmentRequestError, R> {
  let httpBaseUrl = input.prepared.httpBaseUrl;
  return yield* Effect.gen(function* () {
    let rejectedAccessToken: string | undefined;
    for (;;) {
      let authorization = input.prepared.httpAuthorization;
      if (authorization?._tag === "Dpop") {
        const remote = input.remoteAuthorization;
        if (remote === undefined || Option.isNone(remote)) {
          return yield* new RemoteEnvironmentAuthFetchError({
            ...translatableMessage(
              msg("No relay authorization service is available for the environment request."),
            ),
            cause: input.prepared.target._tag,
          });
        }
        const authFetchError = (cause: unknown) =>
          new RemoteEnvironmentAuthFetchError({
            ...translatableMessage(msg("Could not authorize the environment request.")),
            cause,
          });
        const direct = authorization.directConnection;
        if (direct !== undefined) {
          authorization = yield* remote.value
            .authorizeDirectDpopHttp(direct, rejectedAccessToken)
            .pipe(Effect.mapError(authFetchError));
        } else {
          const current = yield* remote.value
            .authorizeDpopHttp({
              expectedEnvironmentId: input.prepared.environmentId,
              ...(rejectedAccessToken === undefined ? {} : { rejectedAccessToken }),
            })
            .pipe(Effect.mapError(authFetchError));
          // A learned direct route keeps its own origin; only the token renews.
          if (input.prepared.target._tag === "RelayConnectionTarget") {
            httpBaseUrl = current.httpBaseUrl;
          }
          authorization = current.httpAuthorization;
        }
      }

      const requestUrl = input.requestUrlFor(httpBaseUrl);
      const headers = yield* buildEnvironmentAuthHeaders(
        authorization,
        input.method,
        requestUrl,
        input.signer,
      );
      const result = yield* executeEnvironmentHttpRequest(
        requestUrl,
        input.timeoutMs,
        withEnvironmentRequestInit(
          authorization,
          input.requestInit,
          input.execute({ httpBaseUrl, requestUrl, headers }),
        ),
      ).pipe(Effect.result);

      if (Result.isFailure(result)) {
        if (
          authorization?._tag === "Dpop" &&
          rejectedAccessToken === undefined &&
          result.failure._tag === "EnvironmentAuthInvalidError" &&
          result.failure.reason === "invalid_credential"
        ) {
          rejectedAccessToken = authorization.accessToken;
          continue;
        }
        return yield* result.failure;
      }

      if (
        authorization?._tag === "Dpop" &&
        input.isUnauthorizedResponse?.(result.success) === true
      ) {
        if (rejectedAccessToken === undefined) {
          rejectedAccessToken = authorization.accessToken;
          continue;
        }
        return yield* new RemoteEnvironmentAuthFetchError({
          ...translatableMessage(
            msg("The environment rejected the renewed session authorization."),
          ),
          cause: result.success,
        });
      }
      return result.success;
    }
  }).pipe(
    Effect.timeoutOrElse({
      duration: input.timeoutMs,
      orElse: () =>
        Effect.fail(
          new RemoteEnvironmentAuthTimeoutError({
            requestUrl: input.requestUrlFor(httpBaseUrl),
            timeoutMs: input.timeoutMs,
          }),
        ),
    }),
  );
});

const executeEnvironmentRequest = Effect.fnUntraced(function* <
  Group extends Parameters<typeof makeEnvironmentHttpApiGroupClient>[1],
  A,
  E,
  R,
>(input: {
  readonly prepared: Pick<
    PreparedConnection,
    "environmentId" | "httpBaseUrl" | "httpAuthorization" | "target"
  >;
  readonly signer: Option.Option<ManagedRelay.ManagedRelayDpopSigner["Service"]>;
  readonly remoteAuthorization?: Option.Option<
    RemoteEnvironmentAuthorization.RemoteEnvironmentAuthorization["Service"]
  >;
  readonly method: HttpMethod.HttpMethod;
  /**
   * The URL to sign, from the group's contract URL builder. It encodes path
   * params exactly like the request client, so the DPoP proof matches the
   * URL actually sent.
   */
  readonly url: (urls: ReturnType<typeof makeEnvironmentHttpApiUrlBuilder>[Group]) => string;
  readonly timeoutMs: number;
  /** Extra fetch options, such as refusing redirects for credentialed audio uploads. */
  readonly requestInit?: RequestInit;
  readonly group: Group;
  readonly request: (input: {
    readonly client: Effect.Success<ReturnType<typeof makeEnvironmentHttpApiGroupClient<Group>>>;
    readonly headers: EnvironmentHttpAuthHeaders;
  }) => Effect.Effect<A, E, R>;
  /** Some endpoints report rejected credentials in a successful response. */
  readonly isUnauthorizedResponse?: (response: NoInfer<A>) => boolean;
}): Effect.fn.Return<
  A,
  RemoteEnvironmentRequestError,
  Effect.Services<ReturnType<typeof makeEnvironmentHttpApiGroupClient<Group>>> | R
> {
  return yield* executeAuthenticatedLoop<
    A,
    E | Effect.Error<ReturnType<typeof makeEnvironmentHttpApiGroupClient<Group>>>,
    Effect.Services<ReturnType<typeof makeEnvironmentHttpApiGroupClient<Group>>> | R
  >({
    prepared: input.prepared,
    signer: input.signer,
    remoteAuthorization: input.remoteAuthorization,
    method: input.method,
    timeoutMs: input.timeoutMs,
    requestInit: input.requestInit,
    requestUrlFor: (baseUrl) => input.url(makeEnvironmentHttpApiUrlBuilder(baseUrl)[input.group]),
    execute: ({ httpBaseUrl, headers }) =>
      makeEnvironmentHttpApiGroupClient(httpBaseUrl, input.group).pipe(
        Effect.flatMap((client) => input.request({ client, headers })),
      ),
    isUnauthorizedResponse: input.isUnauthorizedResponse,
  });
});

const executeEnvironmentJsonRequest = Effect.fnUntraced(function* (input: {
  readonly prepared: Pick<
    PreparedConnection,
    "environmentId" | "httpBaseUrl" | "httpAuthorization" | "target"
  >;
  readonly signer: Option.Option<ManagedRelay.ManagedRelayDpopSigner["Service"]>;
  readonly remoteAuthorization?:
    | Option.Option<RemoteEnvironmentAuthorization.RemoteEnvironmentAuthorization["Service"]>
    | undefined;
  readonly path: string;
  readonly method?: EnvironmentJsonHttpMethod | undefined;
  readonly body?: unknown | undefined;
  readonly timeoutMs?: number | undefined;
}): Effect.fn.Return<unknown, RemoteEnvironmentRequestError, HttpClient.HttpClient> {
  const method = input.method ?? "GET";
  const timeoutMs = input.timeoutMs ?? DEFAULT_ENVIRONMENT_JSON_TIMEOUT_MS;
  return yield* executeAuthenticatedLoop({
    prepared: input.prepared,
    signer: input.signer,
    remoteAuthorization: input.remoteAuthorization,
    method,
    timeoutMs,
    requestUrlFor: (baseUrl) => resolveEnvironmentPathUrl(baseUrl, input.path),
    execute: Effect.fnUntraced(function* ({ requestUrl, headers }) {
      const httpClient = yield* HttpClient.HttpClient;
      const protocolHeaders = withOrchestrationProtocolHeader(headers);
      let clientRequest = HttpClientRequest.make(method)(requestUrl).pipe(
        HttpClientRequest.setHeaders({
          [ORCHESTRATION_PROTOCOL_HEADER]: protocolHeaders[ORCHESTRATION_PROTOCOL_HEADER],
          ...(protocolHeaders.authorization === undefined
            ? {}
            : { authorization: protocolHeaders.authorization }),
          ...(protocolHeaders.dpop === undefined ? {} : { dpop: protocolHeaders.dpop }),
        }),
        HttpClientRequest.acceptJson,
      );
      if (input.body !== undefined) {
        clientRequest = yield* HttpClientRequest.bodyJson(clientRequest, input.body);
      }
      const response = yield* httpClient.execute(clientRequest);
      if (response.status < 200 || response.status >= 300) {
        const errorText = yield* response.text.pipe(Effect.orElseSucceed(() => ""));
        if (errorText.trim().length > 0) {
          const parsed = yield* decodeUnknownJson(errorText).pipe(Effect.option);
          const decodedError =
            response.status === 401
              ? Option.flatMap(parsed, decodeEnvironmentAuthInvalidErrorOption)
              : Option.flatMap(parsed, decodeEnvironmentHttpCommonErrorOption);
          if (Option.isSome(decodedError)) {
            return yield* decodedError.value;
          }
        }
        return yield* HttpClientResponse.filterStatusOk(response);
      }
      if (response.status === 204) {
        return undefined;
      }
      const text = yield* response.text;
      if (text.trim().length === 0) {
        return undefined;
      }
      return yield* decodeUnknownJson(text);
    }),
  });
});
