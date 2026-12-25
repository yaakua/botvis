// @effect-diagnostics nodeBuiltinImport:off globalJsonInEffect:off
import * as NodeCrypto from "node:crypto";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { McpSchema } from "effect/ai";

export const MAX_PREVIEW_ENVELOPE_BYTES = 12 * 1024;
export const MAX_CACHED_RESULT_BYTES = 4 * 1024 * 1024;
export const MAX_ENV_CACHE_BYTES = 64 * 1024 * 1024;
export const RESULT_TTL_MS = 15 * 60 * 1000;
const INLINE_BLOB_THRESHOLD = 4_096;
const DEFAULT_PAGE_LIMIT = 20;
const MAX_PAGE_LIMIT = 100;
const DEFAULT_TEXT_CHUNK_CHARS = 3_000;

export interface CallerResultScope {
  readonly environmentId: string;
  readonly threadId: string;
  readonly botId: string | null;
  readonly projectId: string | null;
  readonly accountBindingId?: string | null;
  readonly toolId: string;
}

export interface BudgetResultInput {
  readonly result: McpSchema.CallToolResult;
  readonly scope: CallerResultScope;
  readonly authorize?: () => Effect.Effect<boolean>;
  readonly allowCache?: boolean;
  readonly redact?: (text: string) => string;
}

export type ToolResultReadErrorCode =
  | "RESULT_EXPIRED"
  | "RESULT_TOO_LARGE"
  | "TOOL_UNAVAILABLE"
  | "INVALID_ARGUMENT";

export interface ToolResultReadFailure {
  readonly code: ToolResultReadErrorCode;
  readonly message: string;
}

type StoredPayload =
  | {
      readonly kind: "array";
      readonly wrapper: "root" | "field";
      readonly fieldKey?: string;
      readonly meta: Record<string, unknown>;
      readonly items: ReadonlyArray<unknown>;
      readonly total?: number;
    }
  | {
      readonly kind: "text";
      readonly text: string;
    };

interface CachedEntry {
  readonly resultId: string;
  readonly scope: CallerResultScope;
  readonly authorize: (() => Effect.Effect<boolean>) | undefined;
  readonly payload: StoredPayload;
  readonly byteSize: number;
  readonly createdAtMs: number;
  readonly expiresAtMs: number;
  lastAccessMs: number;
}

const utf8Bytes = (value: unknown): number =>
  Buffer.byteLength(typeof value === "string" ? value : JSON.stringify(value), "utf8");

/** Slices a UTF-16 string without splitting a surrogate pair (emoji/non-BMP). */
function sliceSurrogateSafe(
  text: string,
  start: number,
  maxLength: number,
): {
  readonly chunk: string;
  readonly nextOffset: number;
} {
  if (start >= text.length || maxLength <= 0) {
    return { chunk: "", nextOffset: text.length };
  }
  let safeStart = start;
  if (safeStart > 0) {
    const code = text.charCodeAt(safeStart);
    const prev = text.charCodeAt(safeStart - 1);
    if (code >= 0xdc00 && code <= 0xdfff && prev >= 0xd800 && prev <= 0xdbff) {
      safeStart -= 1;
    }
  }
  let end = Math.min(text.length, safeStart + maxLength);
  if (end < text.length) {
    const last = text.charCodeAt(end - 1);
    if (last >= 0xd800 && last <= 0xdbff) {
      end -= 1;
    }
  }
  if (end <= safeStart) {
    const code = text.charCodeAt(safeStart);
    end = Math.min(text.length, safeStart + (code >= 0xd800 && code <= 0xdbff ? 2 : 1));
  }
  return { chunk: text.slice(safeStart, end), nextOffset: end };
}

function scrubInlineBlobs(value: unknown, redact?: (text: string) => string): unknown {
  if (typeof value === "string") {
    const cleaned = redact ? redact(value) : value;
    if (
      cleaned.length > INLINE_BLOB_THRESHOLD &&
      /^(?:data:[^;]+;base64,)?[A-Za-z0-9+/=]{2048,}$/u.test(cleaned.slice(0, 2200))
    ) {
      return `[omitted inline binary/base64 payload: ${utf8Bytes(cleaned)} bytes]`;
    }
    return cleaned;
  }
  if (Array.isArray(value)) {
    return value.map((item) => scrubInlineBlobs(item, redact));
  }
  if (value !== null && typeof value === "object") {
    const record = value as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(record)) {
      if (
        (k === "data" || k === "base64") &&
        typeof v === "string" &&
        v.length > INLINE_BLOB_THRESHOLD
      ) {
        out[k] = `[omitted binary payload: ${utf8Bytes(v)} bytes]`;
      } else {
        out[k] = scrubInlineBlobs(v, redact);
      }
    }
    return out;
  }
  return value;
}

const ARRAY_KEYS = ["items", "rows", "records", "tools", "results", "data"] as const;

function extractListPayload(raw: unknown): StoredPayload | null {
  if (Array.isArray(raw)) {
    return {
      kind: "array",
      wrapper: "root",
      meta: {},
      items: raw,
      total: raw.length,
    };
  }
  if (raw !== null && typeof raw === "object") {
    const obj = raw as Record<string, unknown>;
    for (const key of ARRAY_KEYS) {
      const candidate = obj[key];
      if (!Array.isArray(candidate)) continue;
      const meta: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(obj)) {
        if (
          k === key ||
          k === "returned" ||
          k === "truncated" ||
          k === "resultId" ||
          k === "nextCursor"
        ) {
          continue;
        }
        meta[k] = v;
      }
      const explicitTotal =
        typeof obj.total === "number" && Number.isFinite(obj.total) ? obj.total : undefined;
      const hasMoreHint = obj.truncated === true || typeof obj.nextCursor === "string";
      const total = explicitTotal ?? (hasMoreHint ? undefined : candidate.length);
      return {
        kind: "array",
        wrapper: "field",
        fieldKey: key,
        meta,
        items: candidate,
        ...(total !== undefined ? { total } : {}),
      };
    }
  }
  return null;
}

function makeCursor(
  secret: Buffer,
  resultId: string,
  offset: number,
  fieldPath: string | undefined,
): string {
  const payload = JSON.stringify({ r: resultId, o: offset, f: fieldPath ?? "" });
  const encoded = Buffer.from(payload, "utf8").toString("base64url");
  const mac = NodeCrypto.createHmac("sha256", secret)
    .update(encoded)
    .digest("base64url")
    .slice(0, 16);
  return `${encoded}.${mac}`;
}

function parseCursor(
  secret: Buffer,
  cursor: string,
  expectedResultId: string,
  expectedFieldPath: string | undefined,
):
  | { readonly ok: true; readonly offset: number }
  | { readonly ok: false; readonly message: string } {
  const parts = cursor.split(".");
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    return { ok: false, message: "Invalid continuation cursor format." };
  }
  const [encoded, mac] = parts;
  const expectedMac = NodeCrypto.createHmac("sha256", secret)
    .update(encoded)
    .digest("base64url")
    .slice(0, 16);
  const actualBuf = Buffer.from(mac, "utf8");
  const expectedBuf = Buffer.from(expectedMac, "utf8");
  if (
    actualBuf.length !== expectedBuf.length ||
    !NodeCrypto.timingSafeEqual(actualBuf, expectedBuf)
  ) {
    return { ok: false, message: "Continuation cursor signature mismatch." };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8"));
  } catch {
    return { ok: false, message: "Continuation cursor payload is invalid." };
  }
  if (parsed === null || typeof parsed !== "object") {
    return { ok: false, message: "Continuation cursor payload is malformed." };
  }
  const rec = parsed as { r?: unknown; o?: unknown; f?: unknown };
  if (rec.r !== expectedResultId) {
    return { ok: false, message: "Continuation cursor does not match resultId." };
  }
  if ((rec.f ?? "") !== (expectedFieldPath ?? "")) {
    return { ok: false, message: "Continuation cursor does not match fieldPath." };
  }
  if (typeof rec.o !== "number" || !Number.isInteger(rec.o) || rec.o < 0) {
    return { ok: false, message: "Continuation cursor offset is out of range." };
  }
  return { ok: true, offset: rec.o };
}

function sameOwnerScope(owner: CallerResultScope, caller: CallerResultScope): boolean {
  return (
    owner.environmentId === caller.environmentId &&
    owner.threadId === caller.threadId &&
    owner.botId === caller.botId &&
    owner.projectId === caller.projectId &&
    (caller.accountBindingId === undefined ||
      (owner.accountBindingId ?? null) === (caller.accountBindingId ?? null))
  );
}

function projectFieldPath(value: unknown, fieldPath: string | undefined): unknown {
  if (!fieldPath || !fieldPath.trim()) return value;
  const parts = fieldPath
    .split(".")
    .map((p) => p.trim())
    .filter(Boolean);
  let cur: unknown = value;
  for (const part of parts) {
    if (cur === null || typeof cur !== "object") return undefined;
    if (Array.isArray(cur)) {
      const idx = Number(part);
      if (!Number.isInteger(idx) || idx < 0 || idx >= cur.length) return undefined;
      cur = cur[idx];
    } else {
      cur = (cur as Record<string, unknown>)[part];
    }
  }
  return cur;
}

function summarizeRecord(item: unknown): Record<string, unknown> {
  if (item === null || typeof item !== "object" || Array.isArray(item)) {
    const str = typeof item === "string" ? item : JSON.stringify(item);
    return { preview: sliceSurrogateSafe(str, 0, 1200).chunk, truncated: str.length > 1200 };
  }
  const summary: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(item as Record<string, unknown>).slice(0, 12)) {
    if (typeof val === "string") {
      summary[key] =
        val.length > 400
          ? `${sliceSurrogateSafe(val, 0, 400).chunk}... (${val.length} chars)`
          : val;
    } else if (Array.isArray(val)) {
      summary[key] = `[array length=${val.length}]`;
    } else if (val !== null && typeof val === "object") {
      summary[key] = `[object keys=${Object.keys(val).slice(0, 6).join(",")}]`;
    } else {
      summary[key] = val;
    }
  }
  return summary;
}

function buildArrayEnvelope(input: {
  readonly payload: Extract<StoredPayload, { kind: "array" }>;
  readonly offset: number;
  readonly limit: number;
  readonly resultId: string | undefined;
  readonly secret: Buffer;
  readonly uncachedReason?: string | undefined;
}): McpSchema.CallToolResult {
  const { payload, offset, limit, resultId, secret, uncachedReason } = input;
  const maxItems = Math.min(MAX_PAGE_LIMIT, Math.max(1, Math.floor(limit)));
  const remaining = Math.max(0, payload.items.length - offset);
  const selected: Array<unknown> = [];
  let oversizedChunked:
    | { readonly itemText: string; readonly totalLength: number; readonly nextTextOffset: number }
    | undefined;

  const assemble = (
    items: ReadonlyArray<unknown>,
    nextOffset: number,
    extra?: Record<string, unknown>,
  ) => {
    const hasMore = nextOffset < payload.items.length || oversizedChunked !== undefined;
    const nextCursor =
      hasMore && resultId !== undefined
        ? makeCursor(
            secret,
            resultId,
            oversizedChunked !== undefined ? offset : nextOffset,
            oversizedChunked !== undefined
              ? `__item_text__:${oversizedChunked.nextTextOffset}`
              : undefined,
          )
        : undefined;
    const body: Record<string, unknown> = {
      ...payload.meta,
      ...(payload.wrapper === "field" && payload.fieldKey
        ? { [payload.fieldKey]: items }
        : { items }),
      returned: items.length,
      ...(payload.total !== undefined ? { total: payload.total } : {}),
      truncated: hasMore || uncachedReason !== undefined,
      ...(resultId !== undefined ? { resultId } : {}),
      ...(nextCursor !== undefined ? { nextCursor } : {}),
      ...(uncachedReason !== undefined ? { notice: uncachedReason } : {}),
      ...extra,
    };
    const text = JSON.stringify(body);
    return new McpSchema.CallToolResult({
      isError: false,
      structuredContent: body,
      content: [{ type: "text", text }],
    });
  };

  if (remaining === 0) {
    return assemble([], payload.items.length);
  }

  for (let i = 0; i < Math.min(remaining, maxItems); i += 1) {
    const candidate = payload.items[offset + i];
    selected.push(candidate);
    const probe = assemble(selected, offset + i + 1);
    if (utf8Bytes(probe) > MAX_PREVIEW_ENVELOPE_BYTES) {
      selected.pop();
      if (selected.length === 0) {
        const serialized = typeof candidate === "string" ? candidate : JSON.stringify(candidate);
        const { chunk, nextOffset } = sliceSurrogateSafe(serialized, 0, DEFAULT_TEXT_CHUNK_CHARS);
        if (nextOffset < serialized.length) {
          oversizedChunked = {
            itemText: chunk,
            totalLength: serialized.length,
            nextTextOffset: nextOffset,
          };
        }
        return assemble(
          [
            {
              _chunkedItem: true,
              itemIndex: offset,
              summary: summarizeRecord(candidate),
              chunk,
              chunkOffset: 0,
              chunkLength: serialized.length,
            },
          ],
          nextOffset < serialized.length ? offset : offset + 1,
        );
      }
      break;
    }
  }
  return assemble(selected, offset + selected.length);
}

function buildTextEnvelope(input: {
  readonly text: string;
  readonly offset: number;
  readonly maxChars: number;
  readonly resultId: string | undefined;
  readonly secret: Buffer;
  readonly fieldPath?: string | undefined;
  readonly uncachedReason?: string | undefined;
}): McpSchema.CallToolResult {
  const { text, offset, maxChars, resultId, secret, fieldPath, uncachedReason } = input;
  let budgetChars = Math.min(maxChars, Math.max(200, DEFAULT_TEXT_CHUNK_CHARS));
  while (budgetChars >= 100) {
    const { chunk, nextOffset } = sliceSurrogateSafe(text, offset, budgetChars);
    const hasMore = nextOffset < text.length;
    const nextCursor =
      hasMore && resultId !== undefined
        ? makeCursor(secret, resultId, nextOffset, fieldPath)
        : undefined;
    const body: Record<string, unknown> = {
      chunk,
      offset,
      returnedChars: chunk.length,
      totalChars: text.length,
      truncated: hasMore || uncachedReason !== undefined,
      ...(fieldPath ? { fieldPath } : {}),
      ...(resultId !== undefined ? { resultId } : {}),
      ...(nextCursor !== undefined ? { nextCursor } : {}),
      ...(uncachedReason !== undefined ? { notice: uncachedReason } : {}),
    };
    const result = new McpSchema.CallToolResult({
      isError: false,
      structuredContent: body,
      content: [{ type: "text", text: JSON.stringify(body) }],
    });
    if (utf8Bytes(result) <= MAX_PREVIEW_ENVELOPE_BYTES || budgetChars <= 100) {
      return result;
    }
    budgetChars = Math.floor(budgetChars / 2);
  }
  const { chunk } = sliceSurrogateSafe(text, offset, 100);
  const body = {
    chunk,
    offset,
    returnedChars: chunk.length,
    totalChars: text.length,
    truncated: true,
  };
  return new McpSchema.CallToolResult({
    isError: false,
    structuredContent: body,
    content: [{ type: "text", text: JSON.stringify(body) }],
  });
}

export class ToolResultStore extends Context.Service<
  ToolResultStore,
  {
    readonly budgetResult: (input: BudgetResultInput) => Effect.Effect<McpSchema.CallToolResult>;
    readonly readContinuation: (input: {
      readonly scope: CallerResultScope;
      readonly resultId: string;
      readonly cursor: string;
      readonly limit?: number | undefined;
      readonly fieldPath?: string | undefined;
    }) => Effect.Effect<McpSchema.CallToolResult, ToolResultReadFailure>;
    readonly invalidateWhere: (
      predicate: (scope: CallerResultScope) => boolean,
    ) => Effect.Effect<number>;
    readonly stats: () => Effect.Effect<{ readonly entries: number; readonly bytes: number }>;
  }
>()("t3/mcp/ToolResultStore") {}

export const make = Effect.sync(() => {
  const hmacSecret = NodeCrypto.randomBytes(32);
  const entries = new Map<string, CachedEntry>();
  let totalBytes = 0;

  const evictExpired = (nowMs: number) => {
    for (const [key, entry] of entries) {
      if (entry.expiresAtMs <= nowMs) {
        entries.delete(key);
        totalBytes -= entry.byteSize;
      }
    }
  };

  const enforceQuota = (neededBytes: number) => {
    while (totalBytes + neededBytes > MAX_ENV_CACHE_BYTES && entries.size > 0) {
      const oldestKey = entries.keys().next().value;
      if (oldestKey === undefined) break;
      const oldest = entries.get(oldestKey);
      entries.delete(oldestKey);
      if (oldest) totalBytes -= oldest.byteSize;
    }
  };

  const storePayload = (
    scope: CallerResultScope,
    payload: StoredPayload,
    byteSize: number,
    authorize: (() => Effect.Effect<boolean>) | undefined,
    nowMs: number,
  ): string => {
    evictExpired(nowMs);
    enforceQuota(byteSize);
    const resultId = `res_${NodeCrypto.randomBytes(12).toString("hex")}`;
    entries.set(resultId, {
      resultId,
      scope,
      authorize,
      payload,
      byteSize,
      createdAtMs: nowMs,
      expiresAtMs: nowMs + RESULT_TTL_MS,
      lastAccessMs: nowMs,
    });
    totalBytes += byteSize;
    return resultId;
  };

  return ToolResultStore.of({
    budgetResult: Effect.fn("ToolResultStore.budgetResult")(function* (input) {
      const { result, scope, authorize, allowCache = true, redact } = input;
      if (utf8Bytes(result) <= MAX_PREVIEW_ENVELOPE_BYTES) {
        return result;
      }
      const nowMs = yield* Clock.currentTimeMillis;
      if (result.isError === true) {
        const textPart = result.content
          .map((part) => (part.type === "text" ? part.text : `[${part.type}]`))
          .join("\n");
        const safeText = redact ? redact(textPart) : textPart;
        const bounded = sliceSurrogateSafe(safeText, 0, 2_500).chunk;
        return new McpSchema.CallToolResult({
          isError: true,
          content: [
            {
              type: "text",
              text:
                bounded.length < safeText.length
                  ? `${bounded}\n...(error output truncated from ${utf8Bytes(safeText)} bytes)`
                  : bounded,
            },
          ],
        });
      }

      const cleanedStructured =
        result.structuredContent !== undefined
          ? scrubInlineBlobs(result.structuredContent, redact)
          : undefined;
      let parsedSource: unknown = cleanedStructured;
      if (parsedSource === undefined) {
        const textOnly = result.content
          .filter(
            (part): part is { readonly type: "text"; readonly text: string } =>
              part.type === "text",
          )
          .map((part) => part.text)
          .join("\n");
        const cleanedText = redact ? redact(textOnly) : textOnly;
        const parsedAttempt = yield* Effect.try({
          try: () => scrubInlineBlobs(JSON.parse(cleanedText), redact),
          catch: () => undefined,
        }).pipe(Effect.orElseSucceed(() => undefined));
        parsedSource = parsedAttempt;
        if (parsedSource === undefined) {
          const byteSize = utf8Bytes(cleanedText);
          const canCache = allowCache && byteSize <= MAX_CACHED_RESULT_BYTES;
          const resultId = canCache
            ? storePayload(scope, { kind: "text", text: cleanedText }, byteSize, authorize, nowMs)
            : undefined;
          return buildTextEnvelope({
            text: cleanedText,
            offset: 0,
            maxChars: DEFAULT_TEXT_CHUNK_CHARS,
            resultId,
            secret: hmacSecret,
            uncachedReason: canCache
              ? undefined
              : byteSize > MAX_CACHED_RESULT_BYTES
                ? `RESULT_TOO_LARGE: payload (${byteSize} bytes) exceeded 4 MiB cache limit; narrow query filters.`
                : "Sensitive or uncacheable output was bounded without caching.",
          });
        }
      }

      const listPayload = extractListPayload(parsedSource);
      if (listPayload !== null && listPayload.kind === "array") {
        const serializedSize = utf8Bytes(parsedSource);
        const canCache = allowCache && serializedSize <= MAX_CACHED_RESULT_BYTES;
        const resultId = canCache
          ? storePayload(scope, listPayload, serializedSize, authorize, nowMs)
          : undefined;
        return buildArrayEnvelope({
          payload: listPayload,
          offset: 0,
          limit: DEFAULT_PAGE_LIMIT,
          resultId,
          secret: hmacSecret,
          uncachedReason: canCache
            ? undefined
            : serializedSize > MAX_CACHED_RESULT_BYTES
              ? `RESULT_TOO_LARGE: payload (${serializedSize} bytes) exceeded 4 MiB cache limit; narrow query filters.`
              : "Sensitive or uncacheable output was bounded without caching.",
        });
      }

      const textFallback = JSON.stringify(parsedSource);
      const byteSize = utf8Bytes(textFallback);
      const canCache = allowCache && byteSize <= MAX_CACHED_RESULT_BYTES;
      const resultId = canCache
        ? storePayload(scope, { kind: "text", text: textFallback }, byteSize, authorize, nowMs)
        : undefined;
      return buildTextEnvelope({
        text: textFallback,
        offset: 0,
        maxChars: DEFAULT_TEXT_CHUNK_CHARS,
        resultId,
        secret: hmacSecret,
        uncachedReason: canCache
          ? undefined
          : byteSize > MAX_CACHED_RESULT_BYTES
            ? `RESULT_TOO_LARGE: payload (${byteSize} bytes) exceeded 4 MiB cache limit; narrow query filters.`
            : "Sensitive or uncacheable output was bounded without caching.",
      });
    }),
    readContinuation: Effect.fn("ToolResultStore.readContinuation")(function* (input) {
      const nowMs = yield* Clock.currentTimeMillis;
      evictExpired(nowMs);
      const entry = entries.get(input.resultId);
      if (!entry) {
        return yield* Effect.fail<ToolResultReadFailure>({
          code: "RESULT_EXPIRED",
          message: "RESULT_EXPIRED: continuation result expired, was evicted, or does not exist.",
        });
      }
      if (!sameOwnerScope(entry.scope, input.scope)) {
        return yield* Effect.fail<ToolResultReadFailure>({
          code: "TOOL_UNAVAILABLE",
          message: "TOOL_UNAVAILABLE: continuation result is not accessible in this session.",
        });
      }
      if (entry.authorize) {
        const allowed = yield* entry.authorize();
        if (!allowed) {
          entries.delete(input.resultId);
          totalBytes -= entry.byteSize;
          return yield* Effect.fail<ToolResultReadFailure>({
            code: "TOOL_UNAVAILABLE",
            message: "TOOL_UNAVAILABLE: access to the source tool was revoked.",
          });
        }
      }
      entry.lastAccessMs = nowMs;
      entries.delete(input.resultId);
      entries.set(input.resultId, entry);

      const isItemTextChunk =
        entry.payload.kind === "array" &&
        input.cursor.includes(".") &&
        (() => {
          try {
            const raw = JSON.parse(
              Buffer.from(input.cursor.split(".")[0]!, "base64url").toString("utf8"),
            ) as { f?: string };
            return typeof raw.f === "string" && raw.f.startsWith("__item_text__:");
          } catch {
            return false;
          }
        })();

      if (entry.payload.kind === "array" && isItemTextChunk) {
        const rawEncoded = input.cursor.split(".")[0]!;
        const meta = JSON.parse(Buffer.from(rawEncoded, "base64url").toString("utf8")) as {
          f: string;
          o: number;
        };
        const parsed = parseCursor(hmacSecret, input.cursor, input.resultId, meta.f);
        if (!parsed.ok) {
          return yield* Effect.fail<ToolResultReadFailure>({
            code: "INVALID_ARGUMENT",
            message: parsed.message,
          });
        }
        const textOffset = Number(meta.f.slice("__item_text__:".length));
        const item = entry.payload.items[parsed.offset];
        if (!Number.isInteger(textOffset) || textOffset < 0 || item === undefined) {
          return yield* Effect.fail<ToolResultReadFailure>({
            code: "INVALID_ARGUMENT",
            message: "Continuation cursor offset is out of range.",
          });
        }
        const serialized = typeof item === "string" ? item : JSON.stringify(item);
        const { chunk, nextOffset } = sliceSurrogateSafe(
          serialized,
          textOffset,
          DEFAULT_TEXT_CHUNK_CHARS,
        );
        const nextCursor =
          nextOffset < serialized.length
            ? makeCursor(hmacSecret, input.resultId, parsed.offset, `__item_text__:${nextOffset}`)
            : parsed.offset + 1 < entry.payload.items.length
              ? makeCursor(hmacSecret, input.resultId, parsed.offset + 1, undefined)
              : undefined;
        const body = {
          items: [
            {
              _chunkedItem: true,
              itemIndex: parsed.offset,
              chunk,
              chunkOffset: textOffset,
              chunkLength: serialized.length,
            },
          ],
          returned: 1,
          ...(entry.payload.total !== undefined ? { total: entry.payload.total } : {}),
          truncated: nextCursor !== undefined,
          resultId: input.resultId,
          ...(nextCursor !== undefined ? { nextCursor } : {}),
        };
        return new McpSchema.CallToolResult({
          isError: false,
          structuredContent: body,
          content: [{ type: "text", text: JSON.stringify(body) }],
        });
      }

      const parsed = parseCursor(hmacSecret, input.cursor, input.resultId, input.fieldPath);
      if (!parsed.ok) {
        return yield* Effect.fail<ToolResultReadFailure>({
          code: "INVALID_ARGUMENT",
          message: parsed.message,
        });
      }
      if (entry.payload.kind === "array") {
        if (input.fieldPath) {
          const item = entry.payload.items[parsed.offset];
          const projected = projectFieldPath(item, input.fieldPath);
          const projectedText = JSON.stringify(projected ?? null);
          return buildTextEnvelope({
            text: projectedText,
            offset: 0,
            maxChars: DEFAULT_TEXT_CHUNK_CHARS,
            resultId: input.resultId,
            secret: hmacSecret,
            fieldPath: input.fieldPath,
          });
        }
        return buildArrayEnvelope({
          payload: entry.payload,
          offset: parsed.offset,
          limit: input.limit ?? DEFAULT_PAGE_LIMIT,
          resultId: input.resultId,
          secret: hmacSecret,
        });
      }
      if (parsed.offset > entry.payload.text.length) {
        return yield* Effect.fail<ToolResultReadFailure>({
          code: "INVALID_ARGUMENT",
          message: "Continuation cursor offset is out of range.",
        });
      }
      if (input.fieldPath) {
        const textPayload = entry.payload.text;
        const parsedJson = yield* Effect.try({
          try: () => JSON.parse(textPayload) as unknown,
          catch: () => undefined,
        }).pipe(Effect.orElseSucceed(() => undefined));
        if (parsedJson !== undefined) {
          const projected = projectFieldPath(parsedJson, input.fieldPath);
          return buildTextEnvelope({
            text: JSON.stringify(projected ?? null),
            offset: parsed.offset,
            maxChars: input.limit
              ? Math.min(8_000, Math.max(200, input.limit * 200))
              : DEFAULT_TEXT_CHUNK_CHARS,
            resultId: input.resultId,
            secret: hmacSecret,
            fieldPath: input.fieldPath,
          });
        }
      }
      return buildTextEnvelope({
        text: entry.payload.text,
        offset: parsed.offset,
        maxChars: input.limit
          ? Math.min(8_000, Math.max(200, input.limit * 200))
          : DEFAULT_TEXT_CHUNK_CHARS,
        resultId: input.resultId,
        secret: hmacSecret,
        fieldPath: input.fieldPath,
      });
    }),
    invalidateWhere: Effect.fn("ToolResultStore.invalidateWhere")(function* (predicate) {
      return yield* Effect.sync(() => {
        let removed = 0;
        for (const [key, entry] of entries) {
          if (predicate(entry.scope)) {
            entries.delete(key);
            totalBytes -= entry.byteSize;
            removed += 1;
          }
        }
        return removed;
      });
    }),
    stats: Effect.fn("ToolResultStore.stats")(function* () {
      return yield* Effect.sync(() => ({
        entries: entries.size,
        bytes: totalBytes,
      }));
    }),
  });
});

export const layer = Layer.effect(ToolResultStore, make);
