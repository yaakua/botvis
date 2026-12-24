import type { DataCall, DataField, DataTable } from "@botvis/contracts";
export type Values = Record<string, unknown>;
export type Translate = (en: string, zh: string) => string;

export function matchFields(source: DataTable, target: DataTable) {
  const mapping: Record<string, string> = {};
  const used = new Set<string>();
  for (const field of source.fields) {
    const match =
      target.fields.find((other) => other.id === field.id) ??
      target.fields.find(
        (other) => other.name === field.name && !source.fields.some((f) => f.id === other.id),
      );
    if (match && !used.has(match.id)) {
      Object.defineProperty(mapping, field.id, { value: match.id, enumerable: true });
      used.add(match.id);
    }
  }
  return mapping;
}

export async function exportRows(
  call: DataCall,
  source: { spaceId: string; tableId: string },
  t: Translate,
) {
  const rows: Values[] = [];
  const ids = new Set<string>();
  let total: number | undefined;
  do {
    const page = (await call("query", { ...source, limit: 200, offset: rows.length })) as {
      rows: { id: string; values: Values }[];
      total: number;
    };
    total ??= page.total;
    if (
      !Number.isSafeInteger(total) ||
      total !== page.total ||
      (page.rows.length === 0 && rows.length < total) ||
      rows.length + page.rows.length > total ||
      page.rows.some(({ id }) => {
        if (ids.has(id)) return true;
        ids.add(id);
        return false;
      })
    ) {
      throw new Error(
        t("The table changed during export. Please retry.", "导出期间表数据已变化，请重试。"),
      );
    }
    rows.push(...page.rows.map((row) => row.values));
  } while (rows.length < total);
  return rows;
}

export function spreadsheetRows(table: DataTable, rows: Values[]) {
  const { fields } = table;
  const names = new Set(fields.map((f) => f.name));
  const useNames =
    names.size === fields.length &&
    fields.every(
      (field) =>
        field.name.trim() && !fields.some((other) => other.id === field.name && other !== field),
    );
  return [
    fields.map((field) => (useNames ? field.name : field.id)),
    ...rows.map((row) =>
      fields.map((field) => {
        const value = Object.hasOwn(row, field.id) ? row[field.id] : null;
        return Array.isArray(value) ? JSON.stringify(value) : (value ?? "");
      }),
    ),
  ];
}

// Excel evaluates formula-like text even inside quoted CSV cells.
const formula = /^\s*[=+@-]|^[\t\r\n]/;
export function encodeCsv(rows: unknown[][]) {
  return (
    "\uFEFF" +
    rows
      .map((row) =>
        row
          .map((value) => {
            const cell =
              typeof value === "string" && (formula.test(value) || value.startsWith("'"))
                ? "'" + value
                : String(value);
            return '"' + cell.replaceAll('"', '""') + '"';
          })
          .join(","),
      )
      .join("\r\n")
  );
}

export function parseCsv(text: string, t: Translate) {
  const rows: string[][] = [];
  const input = text.replace(/^\uFEFF/, "");
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  let closed = false;
  const invalid = () =>
    new Error(
      t(
        `Invalid CSV near record ${rows.length + 1}.`,
        `CSV 第 ${rows.length + 1} 条记录格式错误。`,
      ),
    );
  for (let i = 0; i <= input.length; i++) {
    const ch = input[i];
    if (quoted) {
      if (ch === undefined) throw invalid();
      if (ch !== '"') cell += ch;
      else if (input[i + 1] === '"') {
        cell += '"';
        i++;
      } else {
        quoted = false;
        closed = true;
      }
    } else if (ch === "," || ch === "\r" || ch === "\n" || ch === undefined) {
      row.push(
        cell.startsWith("'") && (formula.test(cell.slice(1)) || cell.startsWith("''"))
          ? cell.slice(1)
          : cell,
      );
      if (ch !== ",") {
        if (row.length > 1 || cell || closed) rows.push(row);
        row = [];
        if (ch === "\r" && input[i + 1] === "\n") i++;
      }
      closed = false;
      cell = "";
    } else if (closed) throw invalid();
    else if (ch === '"') {
      if (cell) throw invalid();
      quoted = true;
    } else cell += ch;
  }
  return rows;
}

function typedValue(field: DataField, raw: unknown, t: Translate) {
  const missing = raw == null || raw === "" || (Array.isArray(raw) && raw.length === 0);
  if (field.required && missing) throw new Error(t("Required field", "缺少必填值"));
  if (raw == null || raw === "") return undefined;
  const text = String(raw).trim();
  const validOption = (value: unknown) =>
    typeof value === "string" && (!field.options?.length || field.options.includes(value));
  switch (field.type) {
    case "number":
      if (
        (typeof raw === "number" || typeof raw === "string") &&
        text &&
        Number.isFinite(Number(text))
      )
        return Number(text);
      break;
    case "boolean":
      if (["true", "1", "是"].includes(text.toLowerCase()) && !Array.isArray(raw)) return true;
      if (["false", "0", "否"].includes(text.toLowerCase()) && !Array.isArray(raw)) return false;
      break;
    case "assets":
    case "multiSelect": {
      const values: unknown =
        typeof raw === "string"
          ? text.startsWith("[")
            ? JSON.parse(text)
            : text.split("|").map((s) => s.trim())
          : raw;
      if (Array.isArray(values) && values.every(validOption) && (!field.required || values.length))
        return values;
      break;
    }
    case "select":
      if (validOption(raw)) return raw;
      break;
    default:
      if (["string", "number", "boolean"].includes(typeof raw)) return String(raw);
  }
  throw new Error(t(`Invalid value for ${field.type}`, `值不符合 ${field.type} 类型`));
}

export function importRows(
  table: DataTable,
  data: unknown,
  format: "json" | "sheet",
  t: Translate,
): Values[] {
  if (!Array.isArray(data) || data.length <= (format === "sheet" ? 1 : 0))
    throw new Error(t("Expected a non-empty list of records.", "请提供非空的记录列表。"));
  const columns = new Map<string, DataField>();
  for (const field of table.fields) columns.set(field.name, field);
  for (const field of table.fields) columns.set(field.id, field);
  const headers: string[] = format === "sheet" ? Array.from(data[0] as unknown[], String) : [];
  return data.slice(format === "sheet" ? 1 : 0).map((row: unknown, index) => {
    let label = t(`Record ${index + 1}`, `第 ${index + 1} 条记录`);
    try {
      let entries: [string, unknown][];
      if (format === "sheet" && Array.isArray(row) && row.length <= headers.length)
        entries = headers.map((key, i) => [key, row[i]]);
      else if (format === "json" && row && typeof row === "object" && !Array.isArray(row))
        entries = Object.entries(row);
      else throw new Error(t("Invalid row or column count", "行格式或列数错误"));
      const values = new Map<string, unknown>();
      for (const [key, raw] of entries) {
        const field = columns.get(key) ?? columns.get(key.trim());
        if (!field || values.has(field.id))
          throw new Error(t(`Unknown or duplicate column “${key}”`, `列「${key}」未知或重复`));
        values.set(field.id, raw);
      }
      const record: [string, unknown][] = [];
      for (const field of table.fields) {
        label = t(`Record ${index + 1}`, `第 ${index + 1} 条记录`) + " · " + field.name;
        const value = typedValue(field, values.get(field.id), t);
        if (value !== undefined) record.push([field.id, value]);
      }
      return Object.fromEntries(record);
    } catch (error) {
      throw new Error(label + " · " + (error instanceof Error ? error.message : String(error)), {
        cause: error,
      });
    }
  });
}
