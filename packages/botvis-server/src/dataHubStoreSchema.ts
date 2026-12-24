// @effect-diagnostics nodeBuiltinImport:off globalDate:off
import * as NodeCrypto from "node:crypto";
import { ValidationError } from "./errors.ts";

import { DATA_FIELD_TYPES as types, type DataField, type DataTable } from "@botvis/contracts";
export type { DataField, DataTable, DataRow } from "@botvis/contracts";

export function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw new ValidationError(message);
}

export function object(value: unknown): Record<string, unknown> {
  check(value && typeof value === "object" && !Array.isArray(value), "Expected an object");
  return value as Record<string, unknown>;
}

export function identifier(value: unknown): string {
  check(
    typeof value === "string" &&
      /^[a-zA-Z0-9_][a-zA-Z0-9_-]{0,127}$/.test(value) &&
      !Object.hasOwn(Object.prototype, value) &&
      value !== "prototype",
    "Invalid identifier",
  );
  return value;
}

export function label(value: unknown): string {
  check(
    typeof value === "string" && value.trim() && value.length <= 256 && !value.includes("\0"),
    "Invalid name",
  );
  return value.trim();
}

export function fields(input: unknown, allowGeneratedIds = true): DataField[] {
  check(
    Array.isArray(input) && input.length > 0 && input.length <= 256,
    "Expected 1 to 256 fields",
  );
  const ids = new Set<string>();
  const names = new Set<string>();
  return input.map((item: unknown) => {
    const raw = object(item);
    const id =
      raw.id === undefined && allowGeneratedIds ? NodeCrypto.randomUUID() : identifier(raw.id);
    const name = label(raw.name);
    const type = types.find((t) => t === raw.type);
    check(type, "Invalid field type");
    check(!ids.has(id) && !names.has(name), "Duplicate field id or name");
    ids.add(id);
    names.add(name);
    const field: DataField = { id, name, type };
    if (raw.required !== undefined) {
      check(typeof raw.required === "boolean", "Invalid required flag");
      field.required = raw.required;
    }
    if (type === "select" || type === "multiSelect") {
      check(Array.isArray(raw.options) && raw.options.length > 0, "Select options are required");
      field.options = raw.options.map(label);
      check(new Set(field.options).size === field.options.length, "Duplicate select option");
    }
    if (type === "relation") {
      field.targetTableId = identifier(raw.targetTableId);
      if (raw.targetSpaceId !== undefined) field.targetSpaceId = identifier(raw.targetSpaceId);
    }
    return field;
  });
}

export function destructive(previous: DataField[], next: DataField[]) {
  return previous.some((old) => {
    const field = next.find((item) => item.id === old.id);
    return (
      !field ||
      field.type !== old.type ||
      field.targetTableId !== old.targetTableId ||
      field.targetSpaceId !== old.targetSpaceId ||
      old.options?.some((v) => !field.options?.includes(v))
    );
  });
}

export function isArrayField(field: DataField) {
  return field.type === "assets" || field.type === "multiSelect";
}

export function target(field: DataField, space: string) {
  switch (field.type) {
    case "relation":
      return { space: field.targetSpaceId ?? space, table: identifier(field.targetTableId) };
    case "asset":
    case "assets":
      return { space: "hub", table: "assets" };
    case "project":
      return { space: "hub", table: "projects" };
    case "package":
      return { space: "hub", table: "packages" };
    default:
      return undefined;
  }
}

function validDate(value: string) {
  return (
    /^\d{4}-\d\d-\d\d$/.test(value) &&
    Number.isFinite(Date.parse(value)) &&
    new Date(value).toISOString().slice(0, 10) === value
  );
}

export function validDateTime(value: unknown): value is string {
  return (
    typeof value === "string" &&
    validDate(value.slice(0, 10)) &&
    /^.{10}T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?(?:Z|[+-]\d\d:\d\d)?$/.test(value) &&
    Number.isFinite(Date.parse(value))
  );
}

function validValue(field: DataField, value: unknown) {
  if (value == null) return !field.required;
  if (isArrayField(field)) {
    return (
      Array.isArray(value) &&
      (!field.required || value.length > 0) &&
      new Set(value).size === value.length &&
      value.every(
        (entry: unknown) =>
          typeof entry === "string" &&
          (field.type === "assets" ? identifier(entry) : field.options?.includes(entry)),
      )
    );
  }
  if (field.type === "number") return typeof value === "number" && Number.isFinite(value);
  if (field.type === "boolean") return typeof value === "boolean";
  if (typeof value !== "string" || (field.required && !value.trim())) return false;
  switch (field.type) {
    case "date":
      return validDate(value);
    case "datetime":
      return validDateTime(value);
    case "url":
      return /^https?:\/\//i.test(value) && URL.canParse(value);
    case "select":
      return field.options?.includes(value);
    case "text":
    case "longText":
      return true;
    default:
      return identifier(value);
  }
}

export function validateValues(table: DataTable, values: Record<string, unknown>) {
  for (const key of Object.keys(values)) {
    check(
      table.fields.some((field) => field.id === key),
      "Unknown field id",
    );
  }
  for (const field of table.fields) {
    check(validValue(field, values[field.id]), `Invalid or missing value for ${field.name}`);
  }
}

function systemTable(
  id: string,
  name: string,
  source: string,
  columns: Record<string, DataField["type"]>,
) {
  const fields = Object.entries(columns).map(([key, type]) => ({ id: key, name: key, type }));
  const table: DataTable = { id, name, system: true, fields };
  const pairs = fields.map(
    ({ id: key }) =>
      `'${key}', ${key === "title" && id === "publish_records" ? "COALESCE(post_url, external_post_id, platform)" : key}`,
  );
  const updated = id === "publish_records" ? "created_at" : "updated_at";
  return {
    table,
    source,
    sql: `SELECT id, json_object(${pairs.join(",")}) AS data, created_at, ${updated} AS updated_at FROM main.${source}`,
  };
}

export const systems = [
  systemTable("assets", "Assets", "ah_assets", {
    title: "text",
    description: "longText",
    project_id: "project",
    media_type: "text",
    asset_category: "text",
    original_filename: "text",
    file_size_bytes: "number",
    status: "text",
  }),
  systemTable("projects", "Projects", "ah_projects", {
    name: "text",
    slug: "text",
    project_type: "text",
    category: "text",
    description: "longText",
  }),
  systemTable("packages", "Packages", "ah_content_packages", {
    title: "text",
    project_id: "project",
    platform: "text",
    body_text: "longText",
    status: "text",
  }),
  systemTable("publish_records", "Publish records", "ah_publish_records", {
    title: "text",
    package_id: "package",
    platform: "text",
    post_url: "url",
    published_at: "datetime",
    status: "text",
  }),
];
