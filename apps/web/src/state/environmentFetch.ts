import { resolveEnvironmentFetchAuth } from "@t3tools/client-runtime/state/environmentHttpAuth";
import {
  ORCHESTRATION_PROTOCOL_HEADER,
  ORCHESTRATION_PROTOCOL_VERSION_TEXT,
  type EnvironmentId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import type { HttpMethod } from "effect/http";
import { AtomRegistry } from "effect/reactivity";

import { connectionAtomRuntime } from "../connection/runtime";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { readPreparedConnection } from "./session";

function normalizeHttpMethod(method: string | undefined): HttpMethod.HttpMethod {
  const upper = (method ?? "GET").toUpperCase();
  switch (upper) {
    case "GET":
    case "POST":
    case "PUT":
    case "PATCH":
    case "DELETE":
    case "HEAD":
    case "OPTIONS":
      return upper;
    default:
      return "GET";
  }
}

function resolveRequestUrl(input: RequestInfo | URL): string {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.toString();
  return input.url;
}

/**
 * Returns a `fetch`-compatible function that authenticates HTTP and SSE requests against a
 * specific environment (local cookie, Bearer token, or Botvis Connect / Direct DPoP with 401
 * token refresh).
 */
export function createEnvironmentFetch(environmentId: EnvironmentId | null): typeof fetch {
  if (environmentId === null) {
    return globalThis.fetch.bind(globalThis);
  }

  return async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const prepared = readPreparedConnection(environmentId);
    if (prepared === null) {
      return globalThis.fetch(input, init);
    }

    const method = normalizeHttpMethod(
      init?.method ?? (input instanceof Request ? input.method : undefined),
    );
    const rawUrl = resolveRequestUrl(input);

    if (prepared.httpAuthorization === null) {
      return globalThis.fetch(input, {
        ...init,
        credentials: init?.credentials ?? "include",
      });
    }

    if (prepared.httpAuthorization._tag === "Bearer") {
      const headers = new Headers(
        init?.headers ?? (input instanceof Request ? input.headers : undefined),
      );
      if (!headers.has("authorization")) {
        headers.set("authorization", `Bearer ${prepared.httpAuthorization.token}`);
      }
      if (!headers.has(ORCHESTRATION_PROTOCOL_HEADER)) {
        headers.set(ORCHESTRATION_PROTOCOL_HEADER, ORCHESTRATION_PROTOCOL_VERSION_TEXT);
      }
      return globalThis.fetch(input, { ...init, headers });
    }

    const sendWithDpop = async (rejectedAccessToken?: string) => {
      const auth = await Effect.runPromise(
        AtomRegistry.getResult(appAtomRegistry, connectionAtomRuntime).pipe(
          Effect.flatMap((context) =>
            Effect.provide(
              resolveEnvironmentFetchAuth({
                prepared,
                method,
                requestUrl: rawUrl,
                ...(rejectedAccessToken === undefined ? {} : { rejectedAccessToken }),
              }),
              context,
            ),
          ),
        ),
        init?.signal ? { signal: init.signal } : undefined,
      );
      const headers = new Headers(
        init?.headers ?? (input instanceof Request ? input.headers : undefined),
      );
      if (auth.headers.authorization !== undefined) {
        headers.set("authorization", auth.headers.authorization);
      }
      if (auth.headers.dpop !== undefined) {
        headers.set("dpop", auth.headers.dpop);
      }
      if (!headers.has(ORCHESTRATION_PROTOCOL_HEADER)) {
        headers.set(ORCHESTRATION_PROTOCOL_HEADER, ORCHESTRATION_PROTOCOL_VERSION_TEXT);
      }
      const response = await globalThis.fetch(auth.requestUrl, {
        ...init,
        headers,
        ...(auth.credentials ? { credentials: init?.credentials ?? auth.credentials } : {}),
      });
      return { response, accessToken: auth.accessToken };
    };

    const first = await sendWithDpop();
    if (first.response.status === 401 && first.accessToken !== undefined) {
      const retry = await sendWithDpop(first.accessToken);
      return retry.response;
    }
    return first.response;
  };
}
