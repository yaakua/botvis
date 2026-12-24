// @effect-diagnostics nodeBuiltinImport:off
import type * as NodeSqlite from "node:sqlite";
import {
  check,
  isArrayField,
  object,
  systems,
  type DataField,
  type DataRow,
  type DataTable,
} from "./dataHubStoreSchema.ts";

export function decodeRow(row: Record<string, NodeSqlite.SQLOutputValue>): DataRow {
  return {
    id: String(row.id),
    values: JSON.parse(String(row.data)),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function filterValue(field: DataField, value: unknown): NodeSqlite.SQLInputValue {
  if (value === null) return null;
  if (field.type === "number") {
    check(
      (typeof value === "number" || (typeof value === "string" && value.trim())) &&
        Number.isFinite(Number(value)),
      "Expected numeric filter",
    );
    return Number(value);
  }
  if (field.type === "boolean") {
    check(
      typeof value === "boolean" || value === "true" || value === "false",
      "Expected boolean filter",
    );
    return Number(value === true || value === "true");
  }
  if (isArrayField(field) && Array.isArray(value)) {
    check(
      value.every((v) => typeof v === "string"),
      "Invalid list filter",
    );
    return JSON.stringify(value);
  }
  check(typeof value === "string", "Expected text filter");
  return value;
}

function page(value: unknown, min: number) {
  check(
    typeof value === "number" && Number.isSafeInteger(value) && value >= min,
    "Invalid pagination",
  );
  return value;
}

export function query(
  db: NodeSqlite.DatabaseSync,
  schema: "main" | "space",
  table: DataTable,
  input: Record<string, unknown>,
) {
  const params: NodeSqlite.SQLInputValue[] = [];
  const source = table.system
    ? systems.find((s) => s.table.id === table.id)?.sql
    : `SELECT id, data, created_at, updated_at FROM ${schema}.dh_rows WHERE table_id = ?`;
  check(source, "Invalid table");
  if (!table.system) params.push(table.id);
  const fieldFor = (id: unknown) => {
    const field = table.fields.find((f) => f.id === id);
    check(field, "Unknown query field");
    return field;
  };
  const clauses: string[] = [];
  if (input.search !== undefined) {
    check(typeof input.search === "string", "Invalid search");
    if (input.search.trim()) {
      clauses.push(
        "EXISTS (SELECT 1 FROM json_tree(records.data) WHERE instr(lower(atom), lower(?)) > 0)",
      );
      params.push(input.search.trim());
    }
  }
  const filters = input.filters ?? [];
  check(Array.isArray(filters) && filters.length <= 64, "Invalid filters");
  for (const item of filters) {
    const { fieldId, op, value } = object(item);
    const field = fieldFor(fieldId);
    params.push(`$.${field.id}`);
    if (op === "contains") {
      check(typeof value === "string", "Expected text for contains");
      clauses.push(
        isArrayField(field)
          ? "EXISTS (SELECT 1 FROM json_each(records.data, ?) WHERE value = ?)"
          : "instr(lower(json_extract(data, ?)), lower(?)) > 0",
      );
      params.push(value);
      continue;
    }
    check(op === "eq" || op === "gt" || op === "lt", "Invalid filter operator");
    check(op === "eq" || (!isArrayField(field) && value !== null), "Invalid comparison");
    const operator = op === "eq" ? "IS" : op === "gt" ? ">" : "<";
    clauses.push(
      field.type === "datetime" && value !== null
        ? `julianday(json_extract(data, ?)) ${operator} julianday(?)`
        : `json_extract(data, ?) ${operator} ?`,
    );
    params.push(filterValue(field, value));
  }
  const from = `FROM (${source}) records${clauses.length ? " WHERE " + clauses.join(" AND ") : ""}`;
  const total = Number(db.prepare(`SELECT count(*) AS n ${from}`).get(...params)?.n);
  let order = "created_at DESC";
  if (input.sort !== undefined) {
    const { fieldId, direction } = object(input.sort);
    const field = fieldFor(fieldId);
    check(direction === "asc" || direction === "desc", "Invalid sort direction");
    params.push(`$.${field.id}`);
    const expr =
      field.type === "datetime"
        ? "julianday(json_extract(data, ?))"
        : "json_extract(data, ?) COLLATE NOCASE";
    order = `${expr} ${direction}`;
  }
  const limit = Math.min(page(input.limit ?? 100, 1), 500);
  const offset = page(input.offset ?? 0, 0);
  const rows = db
    .prepare(`SELECT * ${from} ORDER BY ${order}, id LIMIT ? OFFSET ?`)
    .all(...params, limit, offset)
    .map(decodeRow);
  return { rows, total };
}
