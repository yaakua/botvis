import { OrchestratorMcpFailure } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import { McpSchema } from "effect/ai";

import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import * as McpToolExposure from "../../McpToolExposure.ts";
import * as ToolResultStore from "../../ToolResultStore.ts";
import { ToolGatewayResultToolkit, ToolSearchToolkit } from "./tools.ts";

const skipsRecall = (name: string) =>
  McpToolExposure.GATEWAY_TOOL_NAMES.has(name) ||
  /^(?:bot_(?:memory|remember)|botvis_.*memor(?:y|ies).*)$/u.test(name);

const runSearch = Effect.fn("ToolSearch.runSearch")(function* (
  operation: string,
  input: {
    readonly query: string;
    readonly scope?: "all" | "builtin" | "external" | "apps" | undefined;
    readonly connector?: string | undefined;
    readonly limit?: number | undefined;
    readonly cursor?: string | undefined;
  },
) {
  const { thread } = yield* McpInvocationContext.McpInvocationContext.pipe(
    Effect.flatMap((scope) => McpInvocationContext.requireThreadScope(scope, operation)),
  );
  const exposure = yield* McpToolExposure.McpToolExposure;
  const result = yield* exposure.searchUnified({
    threadId: thread.threadId,
    query: input.query,
    scope: input.scope,
    connector: input.connector,
    limit: input.limit,
    cursor: input.cursor,
  });
  const discover = exposure.getExternalGateway()?.discoverMemoryHints;
  if (
    !discover ||
    input.cursor ||
    !result.tools.length ||
    skipsRecall(input.query.trim().toLowerCase())
  )
    return result;
  const ids = result.tools.flatMap(({ name, toolId, loaded }) => {
    if (loaded === false || skipsRecall(name)) return [];
    return [toolId ?? "builtin:" + name];
  });
  if (!ids.length) return result;
  const memoryHints = yield* Effect.suspend(() => discover(ids, input.query)).pipe(
    Effect.catchCause(() => Effect.succeed([])),
  );
  return memoryHints.length ? { ...result, memoryHints } : result;
});

export const layer = McpToolAccess.toLayer(ToolSearchToolkit, {
  tool_search: McpToolAccess.readsAsCaller((input) => runSearch("tool_search", input)),
  connector_tool_search: McpToolAccess.readsAsCaller((input) =>
    runSearch("connector_tool_search", input),
  ),
  tool_describe: McpToolAccess.readsAsCaller(({ toolId, expectedVersion, fieldPath }) =>
    Effect.gen(function* () {
      const { thread } = yield* McpInvocationContext.McpInvocationContext.pipe(
        Effect.flatMap((scope) => McpInvocationContext.requireThreadScope(scope, "tool_describe")),
      );
      const exposure = yield* McpToolExposure.McpToolExposure;
      const gateway = exposure.getExternalGateway();
      if (!gateway) {
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message: "TOOL_UNAVAILABLE: external tool gateway is not configured.",
        });
      }
      return yield* gateway
        .describeTool({
          threadId: thread.threadId,
          toolId,
          expectedVersion,
          fieldPath,
        })
        .pipe(
          Effect.mapError(
            (err) =>
              new OrchestratorMcpFailure({
                code: "invalid_request",
                message: `${err.code}: ${err.message}`,
              }),
          ),
        );
    }),
  ),
});

export const gatewayResultLayer = McpToolAccess.toLayer(ToolGatewayResultToolkit, {
  tool_call: McpToolAccess.actsAsCaller((rawArgs: unknown) =>
    Effect.gen(function* () {
      const { thread } = yield* McpInvocationContext.McpInvocationContext.pipe(
        Effect.flatMap((scope) => McpInvocationContext.requireThreadScope(scope, "tool_call")),
      );
      const exposure = yield* McpToolExposure.McpToolExposure;
      const gateway = exposure.getExternalGateway();
      if (!gateway) {
        return new McpSchema.CallToolResult({
          isError: true,
          content: [
            { type: "text", text: "TOOL_UNAVAILABLE: external tool gateway is unavailable." },
          ],
        });
      }
      const raw = (rawArgs && typeof rawArgs === "object" ? rawArgs : {}) as Record<
        string,
        unknown
      >;
      const toolId = typeof raw.toolId === "string" ? raw.toolId.trim() : "";
      if (!toolId) {
        return new McpSchema.CallToolResult({
          isError: true,
          content: [{ type: "text", text: "INVALID_ARGUMENT: field 'toolId' is required." }],
        });
      }
      const args =
        raw.arguments && typeof raw.arguments === "object" && !Array.isArray(raw.arguments)
          ? (raw.arguments as Record<string, unknown>)
          : {};
      const expectedVersion =
        typeof raw.expectedVersion === "string" && raw.expectedVersion.trim()
          ? raw.expectedVersion.trim()
          : undefined;
      const callId =
        typeof raw.callId === "string" && raw.callId.trim() ? raw.callId.trim() : undefined;
      return yield* gateway.callTool({
        threadId: thread.threadId,
        toolId,
        arguments: args,
        expectedVersion,
        callId,
        receipt: typeof raw.receipt === "string" ? raw.receipt : undefined,
      });
    }),
  ),
  tool_result_read: McpToolAccess.readsAsCaller((rawArgs: unknown) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext.pipe(
        Effect.flatMap((s) => McpInvocationContext.requireThreadScope(s, "tool_result_read")),
      );
      const store = yield* ToolResultStore.ToolResultStore;
      const exposure = yield* McpToolExposure.McpToolExposure;
      const resolvedScope = yield* (
        exposure.getExternalGateway()?.resolveCallerResultScope?.({
          environmentId: scope.environmentId,
          threadId: scope.thread.threadId,
        }) ?? Effect.succeed({ botId: null, projectId: null })
      );
      const raw = (rawArgs && typeof rawArgs === "object" ? rawArgs : {}) as Record<
        string,
        unknown
      >;
      const resultId = typeof raw.resultId === "string" ? raw.resultId.trim() : "";
      const cursor = typeof raw.cursor === "string" ? raw.cursor.trim() : "";
      if (!resultId || !cursor) {
        return new McpSchema.CallToolResult({
          isError: true,
          content: [
            {
              type: "text",
              text: "INVALID_ARGUMENT: fields 'resultId' and 'cursor' are required.",
            },
          ],
        });
      }
      const limit =
        typeof raw.limit === "number" && Number.isFinite(raw.limit) ? raw.limit : undefined;
      const fieldPath =
        typeof raw.fieldPath === "string" && raw.fieldPath.trim()
          ? raw.fieldPath.trim()
          : undefined;
      return yield* store
        .readContinuation({
          scope: {
            environmentId: scope.environmentId,
            threadId: scope.thread.threadId,
            botId: resolvedScope.botId,
            projectId: resolvedScope.projectId,
            toolId: "",
          },
          resultId,
          cursor,
          limit,
          fieldPath,
        })
        .pipe(
          Effect.catch((err) =>
            Effect.succeed(
              new McpSchema.CallToolResult({
                isError: true,
                structuredContent: { error: { code: err.code, message: err.message } },
                content: [{ type: "text", text: err.message }],
              }),
            ),
          ),
        );
    }),
  ),
});
