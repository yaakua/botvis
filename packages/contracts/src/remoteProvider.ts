import * as Schema from "effect/Schema";
import { TrimmedNonEmptyString } from "./baseSchemas.ts";

export const RemoteSource = Schema.Struct({
  id: TrimmedNonEmptyString,
  name: Schema.String,
  driver: TrimmedNonEmptyString,
  models: Schema.Array(Schema.Struct({ slug: Schema.String, name: Schema.String })),
  mode: Schema.Literals(["tools", "patch", "unsupported"]),
});
export type RemoteSource = typeof RemoteSource.Type;

export const RemoteProviderAdminInput = Schema.Union([
  Schema.Struct({ action: Schema.Literal("list") }),
  Schema.Struct({
    action: Schema.Literal("invite"),
    baseUrl: Schema.String,
    label: TrimmedNonEmptyString,
    sourceIds: Schema.Array(TrimmedNonEmptyString).check(Schema.isMinLength(1)),
  }),
  Schema.Struct({
    action: Schema.Literal("connect"),
    invitation: TrimmedNonEmptyString,
    label: TrimmedNonEmptyString,
  }),
  Schema.Struct({ action: Schema.Literal("revoke"), id: TrimmedNonEmptyString }),
  Schema.Struct({ action: Schema.Literal("disconnect"), id: TrimmedNonEmptyString }),
  Schema.Struct({ action: Schema.Literal("refresh"), id: TrimmedNonEmptyString }),
  Schema.Struct({
    action: Schema.Literal("update"),
    id: TrimmedNonEmptyString,
    label: TrimmedNonEmptyString,
    sourceIds: Schema.optionalKey(
      Schema.Array(TrimmedNonEmptyString).check(Schema.isMaxLength(64)),
    ),
  }),
]);
export type RemoteProviderAdminInput = typeof RemoteProviderAdminInput.Type;

export const RemoteProviderAdminResult = Schema.Struct({
  sources: Schema.Array(RemoteSource),
  connections: Schema.Array(
    Schema.Struct({
      id: TrimmedNonEmptyString,
      label: Schema.String,
      direction: Schema.Literals(["incoming", "outgoing"]),
      sourceIds: Schema.optionalKey(Schema.Array(TrimmedNonEmptyString)),
      sources: Schema.Array(RemoteSource),
      status: Schema.Literals(["pending", "paired", "offline"]),
      expiresAt: Schema.optionalKey(Schema.String),
    }),
  ),
  invitation: Schema.optionalKey(Schema.String),
});
export type RemoteProviderAdminResult = typeof RemoteProviderAdminResult.Type;

export class RemoteProviderAdminError extends Schema.TaggedError<RemoteProviderAdminError>()(
  "RemoteProviderAdminError",
  { message: Schema.String },
) {}

export const RemoteToolCall = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  args: Schema.Record(Schema.String, Schema.Unknown),
});
export type RemoteToolCall = typeof RemoteToolCall.Type;

export const RemoteToolResult = Schema.Struct({
  id: Schema.String,
  success: Schema.Boolean,
  text: Schema.String,
});
export type RemoteToolResult = typeof RemoteToolResult.Type;

export const RemoteTurn = Schema.Struct({
  sourceId: Schema.String,
  model: Schema.String,
  prompt: Schema.String,
  platform: Schema.String,
  history: Schema.Array(
    Schema.Struct({
      role: Schema.Literals(["user", "assistant"]),
      text: Schema.String,
    }),
  ),
});
export type RemoteTurn = typeof RemoteTurn.Type;

export const RemoteDelta = Schema.Union([
  Schema.Struct({ type: Schema.Literal("text"), text: Schema.String }),
  Schema.Struct({ type: Schema.Literal("status"), text: Schema.String }),
]);
export type RemoteDelta = typeof RemoteDelta.Type;
