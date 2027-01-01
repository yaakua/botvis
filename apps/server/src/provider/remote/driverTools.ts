import { isRuntimeModeAbove, type RemoteToolCall } from "@t3tools/contracts";
import type { ProviderAdapterV2RuntimePolicy } from "@t3tools/provider-core/server/ProviderAdapter";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

const visible = Schema.String.check(
  Schema.isPattern(/^[^\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+$/u),
  Schema.isMaxLength(2048),
);
const path = visible.check(
  Schema.isTrimmed(),
  Schema.isPattern(/^(?![\\/])(?!.*:)(?!\.\.(?:[\\/]|$))(?!.*[\\/]\.\.(?:[\\/]|$)).+$/),
);
const content = Schema.String.check(Schema.isMaxLength(65_536));
const tools = new Map<
  string,
  readonly [Schema.Decoder<unknown>, "file-read" | "file-change" | "command"]
>([
  [
    "read_files",
    [
      Schema.Struct({
        paths: Schema.Array(path).check(Schema.isMinLength(1), Schema.isMaxLength(32)),
      }),
      "file-read",
    ],
  ],
  ["search", [Schema.Struct({ query: visible, path: Schema.optionalKey(path) }), "file-read"]],
  ["list_files", [Schema.Struct({ path: Schema.optionalKey(path) }), "file-read"]],
  ["git_diff", [Schema.Record(Schema.String, Schema.Never), "file-read"]],
  ["edit_file", [Schema.Struct({ path, oldText: content, newText: content }), "file-change"]],
  ["write_file", [Schema.Struct({ path, content }), "file-change"]],
  ["run_command", [Schema.Struct({ command: visible.check(Schema.isTrimmed()) }), "command"]],
]);

export function checkTool(call: RemoteToolCall, policy: ProviderAdapterV2RuntimePolicy) {
  const spec = tools.get(call.name);
  if (!spec || !policy.cwd || isRuntimeModeAbove(policy.runtimeMode, policy.maxRuntimeMode)) return;
  const [schema, kind] = spec;
  // No approval channel means no access. Even full-access sessions require a local decision.
  if (policy.approvalPolicy === "never") return;
  const sandbox = policy.sandboxPolicy;
  const mode = sandbox && typeof sandbox === "object" && "type" in sandbox ? sandbox.type : sandbox;
  if (
    kind !== "file-read" &&
    (policy.interactionMode === "plan" ||
      (mode !== undefined &&
        mode !== "workspaceWrite" &&
        mode !== "workspace-write" &&
        mode !== "dangerFullAccess" &&
        mode !== "danger-full-access"))
  )
    return;
  if (kind === "command" && (mode === "workspaceWrite" || mode === "workspace-write")) return;
  if (Option.isNone(Schema.decodeOption(schema, { onExcessProperty: "error" })(call.args))) return;
  const args = structuredClone(call.args);
  const prompt =
    kind === "command"
      ? String(args.command)
      : JSON.stringify(args).replace(
          /\p{Cf}/gu,
          (char) => "\\u" + char.charCodeAt(0).toString(16).padStart(4, "0"),
        );
  return { kind, cwd: policy.cwd, call: { id: call.id, name: call.name, args }, prompt };
}
