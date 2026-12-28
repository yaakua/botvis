import { OrchestratorMcpFailure } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { McpSchema, Tool, Toolkit } from "effect/ai";

import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolExposure from "../../McpToolExposure.ts";
import * as ToolResultStore from "../../ToolResultStore.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";

const ToolSearchParameters = Schema.Struct({
  query: Schema.String.check(Schema.isMaxLength(500)),
  scope: Schema.optional(Schema.Literals(["all", "builtin", "external", "apps"])),
  connector: Schema.optional(Schema.String.check(Schema.isMaxLength(128))),
  limit: Schema.optional(Schema.Number.check(Schema.isBetween({ minimum: 1, maximum: 10 }))),
  cursor: Schema.optional(Schema.String.check(Schema.isMaxLength(128))),
});

const ToolSearchSuccess = Schema.Struct({
  tools: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      description: Schema.String,
      toolId: Schema.optional(Schema.String),
      source: Schema.optional(Schema.String),
      signature: Schema.optional(Schema.String),
      schemaVersion: Schema.optional(Schema.String),
      invokeVia: Schema.optional(Schema.Literals(["direct", "tool_call"])),
      loaded: Schema.optional(Schema.Boolean),
    }),
  ),
  memoryHints: Schema.optional(
    Schema.Array(
      Schema.Struct({
        id: Schema.String,
        revision: Schema.String,
        reason: Schema.String,
        level: Schema.Literals(["summary", "clause"]),
        text: Schema.String,
        complete: Schema.Boolean,
      }),
    ),
  ),
  nextCursor: Schema.optional(Schema.String),
  hint: Schema.optional(Schema.String),
});

const TOOL_SEARCH_DESCRIPTION =
  "Discover Botvis built-in tools, managed external MCP tools, and app tools. Supports English and Chinese keywords or exact tool names. Built-in tools with direct invocation load on demand; external/app tools return toolId and invokeVia: 'tool_call' (inspect schema via tool_describe if needed, execute via tool_call). For large truncated results, paginate via tool_result_read.";

const ToolSearchTool = Tool.make(McpToolExposure.TOOL_SEARCH, {
  description: TOOL_SEARCH_DESCRIPTION,
  parameters: ToolSearchParameters,
  success: ToolSearchSuccess,
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    McpToolExposure.McpToolExposure,
    ThreadManagementService.ThreadManagementService,
  ],
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const ConnectorToolSearchTool = Tool.make(McpToolExposure.CONNECTOR_TOOL_SEARCH_ALIAS, {
  description: TOOL_SEARCH_DESCRIPTION,
  parameters: ToolSearchParameters,
  success: ToolSearchSuccess,
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    McpToolExposure.McpToolExposure,
    ThreadManagementService.ThreadManagementService,
  ],
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const ToolDescribeTool = Tool.make(McpToolExposure.TOOL_DESCRIBE, {
  description:
    "Read the authoritative input schema, schemaVersion, and approval hint for a managed external MCP or app toolId returned by tool_search.",
  parameters: Schema.Struct({
    toolId: Schema.String.check(Schema.isMaxLength(200)),
    expectedVersion: Schema.optional(Schema.String.check(Schema.isMaxLength(64))),
    fieldPath: Schema.optional(Schema.String.check(Schema.isMaxLength(200))),
  }),
  success: Schema.Struct({
    toolId: Schema.String,
    name: Schema.String,
    source: Schema.String,
    description: Schema.String,
    schemaVersion: Schema.String,
    inputSchema: Schema.Record(Schema.String, Schema.Unknown),
    truncated: Schema.optional(Schema.Boolean),
    approvalHint: Schema.optional(Schema.String),
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [McpInvocationContext.McpInvocationContext, McpToolExposure.McpToolExposure],
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const ToolCallTool = Tool.dynamic(McpToolExposure.TOOL_CALL, {
  description:
    "Invoke an authorized managed external MCP tool or Managed System app tool by opaque toolId. Re-checks caller permissions, schemaVersion, and approval requirements before calling.",
  parameters: {
    type: "object",
    properties: {
      toolId: { type: "string", description: "Opaque toolId returned by tool_search" },
      arguments: { type: "object", description: "Tool arguments matching tool_describe schema" },
      expectedVersion: { type: "string", description: "Optional schemaVersion guard" },
      receipt: { type: "string", description: "One-time context receipt for the same callId" },
      callId: { type: "string", description: "Optional logical call ID for deduplication" },
    },
    required: ["toolId"],
  },
  success: McpSchema.CallToolResult,
  failure: OrchestratorMcpFailure,
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients)
  .addDependency(McpInvocationContext.McpInvocationContext)
  .addDependency(McpToolExposure.McpToolExposure)
  .addDependency(ThreadManagementService.ThreadManagementService);

const ToolResultReadTool = Tool.dynamic(McpToolExposure.TOOL_RESULT_READ, {
  description:
    "Read the next bounded page or a field projection from a truncated tool result using resultId and nextCursor.",
  parameters: {
    type: "object",
    properties: {
      resultId: { type: "string" },
      cursor: { type: "string" },
      limit: { type: "number" },
      fieldPath: { type: "string" },
    },
    required: ["resultId", "cursor"],
  },
  success: McpSchema.CallToolResult,
  failure: OrchestratorMcpFailure,
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients)
  .addDependency(McpInvocationContext.McpInvocationContext)
  .addDependency(McpToolExposure.McpToolExposure)
  .addDependency(ToolResultStore.ToolResultStore);

export const ToolSearchToolkit = Toolkit.make(
  ToolSearchTool,
  ConnectorToolSearchTool,
  ToolDescribeTool,
);

export const ToolGatewayResultToolkit = Toolkit.make(ToolCallTool, ToolResultReadTool);
