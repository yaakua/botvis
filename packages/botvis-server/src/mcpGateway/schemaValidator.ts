// @effect-diagnostics nodeBuiltinImport:off
import * as NodeCrypto from "node:crypto";

export const MAX_TOOL_SCHEMA_BYTES = 64 * 1024;
export const MAX_CONNECTOR_INDEX_BYTES = 1024 * 1024;
const MAX_DESCRIPTION_CHARS = 500;
const SENSITIVE_KEY_RE =
  /(password|passwd|secret|token|api[-_]?key|credential|authorization|bearer)/iu;

export interface SanitizedToolSchemaResult {
  readonly ok: boolean;
  readonly schema: Record<string, unknown>;
  readonly schemaVersion: string;
  readonly signature: string;
  readonly byteSize: number;
  readonly unsupportedConstraint?: string | undefined;
  readonly error?: string | undefined;
}

export interface ArgumentValidationError {
  readonly path: string;
  readonly message: string;
}

function sanitizeText(raw: string | undefined, maxLen: number): string {
  if (!raw) return "";
  const cleaned = raw
    .replaceAll(/[\x00-\x08\x0b\x0c\x0e-\x1f]/gu, "")
    .replaceAll(/\s+/gu, " ")
    .trim();
  return cleaned.length > maxLen ? `${cleaned.slice(0, maxLen - 1)}…` : cleaned;
}

function hasExternalRef(node: unknown): boolean {
  if (node === null || typeof node !== "object") return false;
  if (Array.isArray(node)) return node.some(hasExternalRef);
  for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
    if (k === "$ref" && typeof v === "string" && /^(?:https?|file):/iu.test(v.trim())) {
      return true;
    }
    if (hasExternalRef(v)) return true;
  }
  return false;
}

function scrubSchemaValue(node: unknown, parentKey?: string): unknown {
  if (node === null || typeof node !== "object") return node;
  if (Array.isArray(node)) return node.map((item) => scrubSchemaValue(item, parentKey));
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
    if (key === "$ref" && typeof value === "string" && /^(?:https?|file):/iu.test(value.trim())) {
      continue;
    }
    if (
      (key === "default" || key === "examples" || key === "const") &&
      parentKey &&
      SENSITIVE_KEY_RE.test(parentKey)
    ) {
      continue;
    }
    if (key === "description" && typeof value === "string") {
      out[key] = sanitizeText(value, MAX_DESCRIPTION_CHARS);
      continue;
    }
    if (
      key === "properties" &&
      value !== null &&
      typeof value === "object" &&
      !Array.isArray(value)
    ) {
      const props: Record<string, unknown> = {};
      for (const [propName, propVal] of Object.entries(value as Record<string, unknown>)) {
        props[propName] = scrubSchemaValue(propVal, propName);
      }
      out[key] = props;
      continue;
    }
    out[key] = scrubSchemaValue(value, key);
  }
  return out;
}

export function buildCompactSignature(schema: Record<string, unknown>): string {
  const props =
    schema.properties && typeof schema.properties === "object" && !Array.isArray(schema.properties)
      ? (schema.properties as Record<string, unknown>)
      : {};
  const requiredSet = new Set(
    Array.isArray(schema.required)
      ? schema.required.filter((item): item is string => typeof item === "string")
      : [],
  );
  const keys = Object.keys(props);
  if (keys.length === 0) return "()";
  const ordered = [
    ...keys.filter((k) => requiredSet.has(k)),
    ...keys.filter((k) => !requiredSet.has(k)),
  ];
  const shown = ordered.slice(0, 8).map((k) => (requiredSet.has(k) ? k : `${k}?`));
  const suffix = ordered.length > shown.length ? `, +${ordered.length - shown.length}` : "";
  return `(${shown.join(", ")}${suffix})`;
}

export function sanitizeExternalToolSchema(rawSchema: unknown): SanitizedToolSchemaResult {
  if (rawSchema === null || typeof rawSchema !== "object" || Array.isArray(rawSchema)) {
    return {
      ok: false,
      schema: { type: "object", properties: {} },
      schemaVersion: "v0_invalid",
      signature: "()",
      byteSize: 0,
      error: "Tool inputSchema must be a JSON object.",
    };
  }
  const externalRef = hasExternalRef(rawSchema);
  const cleaned = scrubSchemaValue(rawSchema) as Record<string, unknown>;
  if (cleaned.type === undefined && cleaned.properties !== undefined) {
    cleaned.type = "object";
  }
  if (cleaned.type !== "object" && cleaned.type !== undefined) {
    return {
      ok: false,
      schema: cleaned,
      schemaVersion: "v0_invalid",
      signature: "()",
      byteSize: Buffer.byteLength(JSON.stringify(cleaned), "utf8"),
      error: `Unsupported root inputSchema type "${String(cleaned.type)}".`,
    };
  }
  const canonical = JSON.stringify(cleaned);
  const byteSize = Buffer.byteLength(canonical, "utf8");
  if (byteSize > MAX_TOOL_SCHEMA_BYTES) {
    return {
      ok: false,
      schema: { type: "object", properties: {} },
      schemaVersion: "v0_oversize",
      signature: "()",
      byteSize,
      error: `Tool inputSchema (${byteSize} bytes) exceeds ${MAX_TOOL_SCHEMA_BYTES} bytes.`,
    };
  }
  const hash = NodeCrypto.createHash("sha256").update(canonical).digest("hex").slice(0, 12);
  return {
    ok: true,
    schema: cleaned,
    schemaVersion: `v1_${hash}`,
    signature: buildCompactSignature(cleaned),
    byteSize,
    ...(externalRef
      ? { unsupportedConstraint: "External $ref schema cannot be validated locally." }
      : {}),
  };
}

export function sanitizeExternalDescription(raw: string | undefined): string {
  return sanitizeText(raw, MAX_DESCRIPTION_CHARS);
}

function checkValue(
  schema: Record<string, unknown>,
  value: unknown,
  path: string,
  errors: Array<ArgumentValidationError>,
): void {
  if (errors.length >= 10) return;
  if (Array.isArray(schema.enum) && schema.enum.length > 0) {
    if (!schema.enum.some((entry) => JSON.stringify(entry) === JSON.stringify(value))) {
      errors.push({ path, message: `must be one of ${schema.enum.slice(0, 8).join(", ")}` });
      return;
    }
  }
  const expectedType = schema.type;
  if (expectedType === "string") {
    if (typeof value !== "string") errors.push({ path, message: "expected string" });
    return;
  }
  if (expectedType === "boolean") {
    if (typeof value !== "boolean") errors.push({ path, message: "expected boolean" });
    return;
  }
  if (expectedType === "number") {
    if (typeof value !== "number" || !Number.isFinite(value)) {
      errors.push({ path, message: "expected finite number" });
    }
    return;
  }
  if (expectedType === "integer") {
    if (typeof value !== "number" || !Number.isInteger(value)) {
      errors.push({ path, message: "expected integer" });
    }
    return;
  }
  if (expectedType === "array") {
    if (!Array.isArray(value)) {
      errors.push({ path, message: "expected array" });
      return;
    }
    if (schema.items && typeof schema.items === "object" && !Array.isArray(schema.items)) {
      const itemSchema = schema.items as Record<string, unknown>;
      value
        .slice(0, 50)
        .forEach((item, idx) => checkValue(itemSchema, item, `${path}[${idx}]`, errors));
    }
    return;
  }
  if (expectedType === "object" || (expectedType === undefined && schema.properties)) {
    if (value === null || typeof value !== "object" || Array.isArray(value)) {
      errors.push({ path, message: "expected object" });
      return;
    }
    const obj = value as Record<string, unknown>;
    const props =
      schema.properties &&
      typeof schema.properties === "object" &&
      !Array.isArray(schema.properties)
        ? (schema.properties as Record<string, unknown>)
        : {};
    if (Array.isArray(schema.required)) {
      for (const reqKey of schema.required) {
        if (typeof reqKey === "string" && !(reqKey in obj)) {
          errors.push({ path: path ? `${path}.${reqKey}` : reqKey, message: "is required" });
        }
      }
    }
    if (schema.additionalProperties === false) {
      for (const key of Object.keys(obj)) {
        if (!(key in props)) {
          errors.push({
            path: path ? `${path}.${key}` : key,
            message: "is not allowed by schema",
          });
        }
      }
    }
    for (const [key, propSchema] of Object.entries(props)) {
      if (
        key in obj &&
        propSchema &&
        typeof propSchema === "object" &&
        !Array.isArray(propSchema)
      ) {
        checkValue(
          propSchema as Record<string, unknown>,
          obj[key],
          path ? `${path}.${key}` : key,
          errors,
        );
      }
    }
  }
}

/** Validates arguments without echoing supplied values (prevents secret leakage in error messages). */
export function validateToolArguments(
  schema: Record<string, unknown>,
  args: Record<string, unknown>,
  unsupportedConstraint?: string,
): { readonly ok: true } | { readonly ok: false; readonly message: string } {
  if (unsupportedConstraint) {
    return { ok: false, message: `INVALID_ARGUMENT: ${unsupportedConstraint}` };
  }
  const errors: Array<ArgumentValidationError> = [];
  checkValue(schema, args, "", errors);
  if (errors.length === 0) return { ok: true };
  const summary = errors
    .slice(0, 5)
    .map((err) => `${err.path || "arguments"} ${err.message}`)
    .join("; ");
  return { ok: false, message: `INVALID_ARGUMENT: ${summary}` };
}
