import type { RemoteSource, RemoteTurn } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { z } from "zod";

class ShareError extends Schema.TaggedError<ShareError, { readonly brand: unique symbol }>()(
  "ShareError",
  {},
) {
  override get message() {
    return "Provider share request failed or the connection closed.";
  }
}
export const failure = () => new ShareError();
export const label = z
  .string()
  .trim()
  .min(1)
  .max(160)
  .regex(/^[^\p{Cc}\p{Cf}]+$/u);
const id = z
  .string()
  .max(128)
  .regex(/^[a-zA-Z0-9][a-zA-Z0-9_.:-]*$/);
const slug = z
  .string()
  .max(200)
  .regex(/^[a-zA-Z0-9][a-zA-Z0-9_.:/+@[\]-]*$/);
const source = z
  .object({
    id,
    name: label,
    driver: z.enum(["codex", "claudeAgent", "cursor", "opencode", "pi", "antigravity"]),
    models: z
      .array(z.object({ slug, name: label }))
      .min(1)
      .max(256),
    mode: z.enum(["tools", "patch"]),
  })
  .refine(
    (item) => item.mode === "patch" || item.driver === "codex" || item.driver === "claudeAgent",
  );
export const sourcesSchema = z.array(source).max(64);
export const scopeSchema = z.array(id).min(1).max(64);

export function catalogOf(sources: readonly RemoteSource[], ids?: readonly string[]) {
  const seen = new Set<string>();
  const output: z.infer<typeof source>[] = [];
  for (const item of sources) {
    if (ids && !ids.includes(item.id)) continue;
    const parsed = source.safeParse(item);
    if (!parsed.success || seen.has(parsed.data.id)) continue;
    seen.add(parsed.data.id);
    output.push(parsed.data);
    if (output.length === 64) break;
  }
  return output;
}

export function authorize(sources: readonly RemoteSource[], turn: RemoteTurn) {
  const selected = sources.find((item) => item.id === turn.sourceId);
  if (!selected?.models.some((model) => model.slug === turn.model)) throw failure();
}

const turn = z.strictObject({
  sourceId: id,
  model: slug,
  prompt: z.string().min(1).max(512_000),
  platform: label,
  history: z
    .array(
      z.strictObject({
        role: z.enum(["user", "assistant"]),
        text: z.string().max(512_000),
      }),
    )
    .max(256),
});
const tool = z.strictObject({
  id,
  name: z.enum([
    "read_files",
    "search",
    "list_files",
    "edit_file",
    "write_file",
    "run_command",
    "git_diff",
  ]),
  args: z.record(z.string().max(128), z.unknown()),
});
const result = z.strictObject({ id, success: z.boolean(), text: z.string().max(1_000_000) });
export const requestSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("pair"), device: z.uuid() }),
  z.strictObject({ type: z.literal("catalog"), device: z.uuid() }),
  z.strictObject({ type: z.literal("run"), device: z.uuid(), turn }),
]);
export const resultSchema = z.strictObject({ type: z.literal("result"), result });
export const responseSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("catalog"), sources: sourcesSchema }),
  z.strictObject({ type: z.literal("ready") }),
  z.strictObject({
    type: z.literal("delta"),
    delta: z.strictObject({
      type: z.enum(["text", "status"]),
      text: z.string().max(512_000),
    }),
  }),
  z.strictObject({ type: z.literal("tool"), call: tool }),
  z.strictObject({ type: z.literal("done") }),
]);

export function endpoint(raw: string) {
  if (raw.length > 2048 || /[?#\\\s]/u.test(raw)) throw failure();
  const url = new URL(raw);
  if (
    url.username ||
    url.password ||
    !/^\/(?:m\/[a-zA-Z0-9_-]{1,160}(?:\/|\/ws\/provider-share)?|ws\/provider-share)?$/.test(
      url.pathname,
    )
  )
    throw failure();
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (
    !["https:", "wss:"].includes(url.protocol) &&
    !(local && ["http:", "ws:"].includes(url.protocol))
  )
    throw failure();
  url.protocol = ["http:", "ws:"].includes(url.protocol) ? "ws:" : "wss:";
  url.pathname = url.pathname.replace(/(?:\/ws\/provider-share|\/)$/, "") + "/ws/provider-share";
  return url.href;
}

export function parseInvitation(value: string) {
  const match = /^([^#]+)#([a-f0-9-]{36})\.([a-zA-Z0-9_-]{43})$/.exec(value);
  if (!match || !match[1] || !match[3]) throw failure();
  return { url: endpoint(match[1]), id: z.uuid().parse(match[2]), secret: match[3] };
}
