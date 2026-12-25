import type {
  DataField,
  DataRow,
  DataSummaryOp,
  DataTable,
  DataViewConfig,
  DataViewType,
} from "@botvis/contracts";

export function relationTarget(field: DataField, spaceId: string) {
  switch (field.type) {
    case "asset":
    case "assets":
      return { spaceId: "hub", tableId: "assets" };
    case "project":
      return { spaceId: "hub", tableId: "projects" };
    case "package":
      return { spaceId: "hub", tableId: "packages" };
    case "relation":
      return { spaceId: field.targetSpaceId ?? spaceId, tableId: field.targetTableId ?? "" };
    default:
      return null;
  }
}

export function recordTitle(row: DataRow) {
  for (const value of [row.values.title, row.values.name, ...Object.values(row.values)]) {
    if (typeof value === "string" && value.trim()) return value;
  }
  return row.id;
}

export function localDateTime(value: string) {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return "";
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, -1);
}

export function visibleTables(tables: readonly DataTable[]): DataTable[] {
  return tables.filter((item) => !item.system);
}

export function selectedTable(
  tables: readonly DataTable[],
  tableId: string,
): DataTable | undefined {
  const custom = visibleTables(tables);
  return custom.find((item) => item.id === tableId) ?? custom[0];
}

export function formatCellText(
  value: unknown,
  labels: { yes: string; no: string },
  options?: { multiline?: boolean },
): string {
  if (isBlank(value)) return "";
  if (typeof value === "boolean") return value ? labels.yes : labels.no;
  if (Array.isArray(value)) return value.join(options?.multiline ? "\n" : ", ");
  if (typeof value === "object") return JSON.stringify(value, null, options?.multiline ? 2 : 0);
  return String(value);
}

export function contentStats(text: string): { chars: number; lines: number } {
  if (!text) return { chars: 0, lines: 0 };
  return {
    chars: Array.from(text).length,
    lines: text.split(/\r\n|\r|\n/).length,
  };
}

export function isLargeContent(field: DataField, text: string): boolean {
  return field.type === "longText" || text.includes("\n") || Array.from(text).length > 36;
}

export type RowDensity = "compact" | "medium" | "tall";

export interface TableViewPrefs {
  readonly widths: Record<string, number>;
  readonly order: readonly string[];
  readonly hidden: readonly string[];
  readonly density: RowDensity;
}

export const DEFAULT_VIEW_PREFS: TableViewPrefs = {
  widths: {},
  order: [],
  hidden: [],
  density: "medium",
};

const VIEW_PREFS_PREFIX = "botvis.datahub.tableViewPrefs.v1:";

export const MIN_COLUMN_WIDTH = 110;
export const MAX_COLUMN_WIDTH = 560;

export function clampColumnWidth(width: number): number {
  if (!Number.isFinite(width)) return 180;
  return Math.max(MIN_COLUMN_WIDTH, Math.min(MAX_COLUMN_WIDTH, Math.round(width)));
}

export function defaultColumnWidth(field: DataField): number {
  switch (field.type) {
    case "longText":
      return 280;
    case "url":
      return 230;
    case "boolean":
      return 110;
    case "number":
      return 125;
    case "date":
      return 135;
    case "datetime":
      return 175;
    case "select":
      return 140;
    case "multiSelect":
      return 190;
    case "asset":
    case "assets":
      return 200;
    case "project":
    case "package":
    case "relation":
      return 185;
    default:
      return 190;
  }
}

export function loadTableViewPrefs(spaceId: string, tableId: string): TableViewPrefs {
  try {
    const raw = globalThis.localStorage?.getItem(`${VIEW_PREFS_PREFIX}${spaceId}:${tableId}`);
    if (!raw) return DEFAULT_VIEW_PREFS;
    const parsed = JSON.parse(raw) as Partial<TableViewPrefs>;
    const widths: Record<string, number> = {};
    if (parsed.widths && typeof parsed.widths === "object") {
      for (const [k, v] of Object.entries(parsed.widths)) {
        if (typeof v === "number" && Number.isFinite(v)) widths[k] = clampColumnWidth(v);
      }
    }
    const order = Array.isArray(parsed.order)
      ? parsed.order.filter((id): id is string => typeof id === "string")
      : [];
    const hidden = Array.isArray(parsed.hidden)
      ? parsed.hidden.filter((id): id is string => typeof id === "string")
      : [];
    const density: RowDensity =
      parsed.density === "compact" || parsed.density === "medium" || parsed.density === "tall"
        ? parsed.density
        : "medium";
    return { widths, order, hidden, density };
  } catch {
    return DEFAULT_VIEW_PREFS;
  }
}

export function saveTableViewPrefs(spaceId: string, tableId: string, prefs: TableViewPrefs): void {
  try {
    globalThis.localStorage?.setItem(
      `${VIEW_PREFS_PREFIX}${spaceId}:${tableId}`,
      JSON.stringify(prefs),
    );
  } catch {
    // Ignore storage quota / private mode failures.
  }
}

export function orderedFields(fields: readonly DataField[], order: readonly string[]): DataField[] {
  if (!order.length) return [...fields];
  const byId = new Map(fields.map((f) => [f.id, f]));
  const result: DataField[] = [];
  const seen = new Set<string>();
  for (const id of order) {
    const found = byId.get(id);
    if (found && !seen.has(id)) {
      result.push(found);
      seen.add(id);
    }
  }
  for (const field of fields) {
    if (!seen.has(field.id)) result.push(field);
  }
  return result;
}

export function visibleOrderedFields(
  fields: readonly DataField[],
  prefs: Pick<TableViewPrefs, "order" | "hidden">,
): DataField[] {
  const ordered = orderedFields(fields, prefs.order);
  const hiddenSet = new Set(prefs.hidden);
  const visible = ordered.filter((field) => !hiddenSet.has(field.id));
  return visible.length > 0 ? visible : ordered.slice(0, 1);
}

export function reorderFieldIds(ids: readonly string[], fromId: string, toId: string): string[] {
  if (fromId === toId) return [...ids];
  const fromIdx = ids.indexOf(fromId);
  const toIdx = ids.indexOf(toId);
  if (fromIdx < 0 || toIdx < 0) return [...ids];
  const next = [...ids];
  const [moved] = next.splice(fromIdx, 1);
  if (moved !== undefined) next.splice(toIdx, 0, moved);
  return next;
}

const OPTION_BADGE_PALETTE = [
  "border-blue-500/25 bg-blue-500/12 text-blue-700 dark:text-blue-300",
  "border-emerald-500/25 bg-emerald-500/12 text-emerald-700 dark:text-emerald-300",
  "border-amber-500/25 bg-amber-500/14 text-amber-800 dark:text-amber-300",
  "border-violet-500/25 bg-violet-500/12 text-violet-700 dark:text-violet-300",
  "border-rose-500/25 bg-rose-500/12 text-rose-700 dark:text-rose-300",
  "border-cyan-500/25 bg-cyan-500/12 text-cyan-700 dark:text-cyan-300",
  "border-orange-500/25 bg-orange-500/12 text-orange-700 dark:text-orange-300",
  "border-pink-500/25 bg-pink-500/12 text-pink-700 dark:text-pink-300",
  "border-teal-500/25 bg-teal-500/12 text-teal-700 dark:text-teal-300",
  "border-indigo-500/25 bg-indigo-500/12 text-indigo-700 dark:text-indigo-300",
] as const;

function hashString(input: string): number {
  let hash = 0;
  for (let i = 0; i < input.length; i += 1) {
    hash = (hash * 31 + input.charCodeAt(i)) | 0;
  }
  return Math.abs(hash);
}

export function optionBadgeClass(field: Pick<DataField, "options">, option: string): string {
  const idx = field.options?.indexOf(option) ?? -1;
  const paletteIdx =
    idx >= 0 ? idx % OPTION_BADGE_PALETTE.length : hashString(option) % OPTION_BADGE_PALETTE.length;
  return OPTION_BADGE_PALETTE[paletteIdx]!;
}

export function isRelationLookupField(field: Pick<DataField, "type">): boolean {
  return field.type === "relation" || field.type === "project" || field.type === "package";
}

export function isInlineEditableField(field: Pick<DataField, "type">): boolean {
  return field.type !== "asset" && field.type !== "assets";
}

export function createFieldId(): string {
  return (
    "f_" +
    Array.from(crypto.getRandomValues(new Uint8Array(12)), (n) =>
      n.toString(16).padStart(2, "0"),
    ).join("")
  );
}

export function createViewId(): string {
  return (
    "v_" +
    Array.from(crypto.getRandomValues(new Uint8Array(8)), (n) =>
      n.toString(16).padStart(2, "0"),
    ).join("")
  );
}

const VIEWS_CACHE_PREFIX = "botvis.datahub.tableViews.v2:";

export function loadCachedTableViews(spaceId: string, tableId: string): DataViewConfig[] | null {
  try {
    const raw = globalThis.localStorage?.getItem(`${VIEWS_CACHE_PREFIX}${spaceId}:${tableId}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed) || !parsed.length) return null;
    return parsed as DataViewConfig[];
  } catch {
    return null;
  }
}

export function saveCachedTableViews(
  spaceId: string,
  tableId: string,
  views: readonly DataViewConfig[],
): void {
  try {
    globalThis.localStorage?.setItem(
      `${VIEWS_CACHE_PREFIX}${spaceId}:${tableId}`,
      JSON.stringify(views),
    );
  } catch {
    // Ignore storage quota / private mode failures.
  }
}

export function isGroupableField(field: Pick<DataField, "type">): boolean {
  return (
    field.type === "select" ||
    field.type === "boolean" ||
    field.type === "project" ||
    field.type === "package" ||
    field.type === "relation" ||
    field.type === "text" ||
    field.type === "date" ||
    field.type === "number"
  );
}

export function defaultKanbanField(table: Pick<DataTable, "fields">): DataField | undefined {
  return (
    table.fields.find((f) => f.type === "select") ??
    table.fields.find((f) => f.type === "boolean") ??
    table.fields.find((f) => isRelationLookupField(f))
  );
}

export function defaultCoverField(table: Pick<DataTable, "fields">): DataField | undefined {
  return table.fields.find((f) => f.type === "asset" || f.type === "assets");
}

export function createViewConfig(
  type: DataViewType,
  name: string,
  table: Pick<DataTable, "fields">,
): DataViewConfig {
  const base: DataViewConfig = { id: createViewId(), name, type };
  if (type === "grid") {
    base.density = "medium";
  } else if (type === "kanban") {
    const laneField = defaultKanbanField(table);
    if (laneField) base.groupBy = laneField.id;
  } else if (type === "gallery") {
    const cover = defaultCoverField(table);
    if (cover) base.coverFieldId = cover.id;
  }
  return base;
}

export function resolveTableViews(
  spaceId: string,
  table: Pick<DataTable, "id" | "fields" | "views">,
  defaultGridName: string,
): DataViewConfig[] {
  if (table.views && table.views.length > 0) return table.views.map((v) => ({ ...v }));
  const cached = loadCachedTableViews(spaceId, table.id);
  if (cached && cached.length > 0) return cached.map((v) => ({ ...v }));
  const legacy = loadTableViewPrefs(spaceId, table.id);
  const initial: DataViewConfig = {
    id: "v_default",
    name: defaultGridName,
    type: "grid",
    density: legacy.density,
    ...(Object.keys(legacy.widths).length ? { widths: legacy.widths } : {}),
    ...(legacy.order.length ? { order: [...legacy.order] } : {}),
    ...(legacy.hidden.length ? { hidden: [...legacy.hidden] } : {}),
  };
  return [initial];
}

export interface RowGroup {
  readonly key: string;
  readonly label: string;
  readonly rawValue: unknown;
  readonly isEmpty: boolean;
  readonly rows: DataRow[];
}

export function groupRowsByField(
  rows: readonly DataRow[],
  field: DataField,
  options: {
    resolveRelationTitle?: ((field: DataField, id: string) => string | undefined) | undefined;
    yesLabel: string;
    noLabel: string;
    emptyLabel: string;
    includeEmptyOptions?: boolean | undefined;
  },
): RowGroup[] {
  const buckets = new Map<string, RowGroup>();
  const ensure = (key: string, label: string, rawValue: unknown, isEmpty: boolean): RowGroup => {
    const existing = buckets.get(key);
    if (existing) return existing;
    const created: RowGroup = { key, label, rawValue, isEmpty, rows: [] };
    buckets.set(key, created);
    return created;
  };

  if (options.includeEmptyOptions && field.type === "select" && field.options?.length) {
    for (const opt of field.options) {
      ensure(`val:${opt}`, opt, opt, false);
    }
  } else if (options.includeEmptyOptions && field.type === "boolean") {
    ensure("bool:true", options.yesLabel, true, false);
    ensure("bool:false", options.noLabel, false, false);
  }

  for (const row of rows) {
    const value = row.values[field.id];
    if (isBlank(value)) {
      ensure("__empty__", options.emptyLabel, null, true).rows.push(row);
      continue;
    }
    if (field.type === "boolean") {
      const boolVal = value === true;
      ensure(
        boolVal ? "bool:true" : "bool:false",
        boolVal ? options.yesLabel : options.noLabel,
        boolVal,
        false,
      ).rows.push(row);
      continue;
    }
    const strVal = String(value);
    const label =
      isRelationLookupField(field) && typeof value === "string"
        ? (options.resolveRelationTitle?.(field, value) ?? value)
        : strVal;
    ensure(`val:${strVal}`, label, value, false).rows.push(row);
  }

  const all = Array.from(buckets.values());
  const emptyBucket = all.find((g) => g.isEmpty);
  const nonEmpty = all.filter((g) => !g.isEmpty);

  if (field.type === "select" && field.options?.length) {
    const orderMap = new Map(field.options.map((opt, idx) => [opt, idx]));
    nonEmpty.sort((a, b) => {
      const ia = orderMap.get(String(a.rawValue)) ?? Number.MAX_SAFE_INTEGER;
      const ib = orderMap.get(String(b.rawValue)) ?? Number.MAX_SAFE_INTEGER;
      return ia !== ib ? ia - ib : a.label.localeCompare(b.label);
    });
  } else if (field.type === "boolean") {
    nonEmpty.sort((a, b) => Number(b.rawValue === true) - Number(a.rawValue === true));
  } else if (field.type === "number") {
    nonEmpty.sort((a, b) => Number(a.rawValue) - Number(b.rawValue));
  } else {
    nonEmpty.sort((a, b) => a.label.localeCompare(b.label));
  }

  return emptyBucket ? [...nonEmpty, emptyBucket] : nonEmpty;
}

export function availableSummaryOps(field: Pick<DataField, "type">): DataSummaryOp[] {
  if (field.type === "number") {
    return ["none", "count", "filled", "empty", "sum", "avg", "min", "max"];
  }
  return ["none", "count", "filled", "empty"];
}

export function defaultSummaryOp(field: Pick<DataField, "type">, index: number): DataSummaryOp {
  if (field.type === "number") return "sum";
  if (index === 0) return "count";
  return "none";
}

export function computeColumnSummary(
  rows: readonly DataRow[],
  field: Pick<DataField, "id" | "type">,
  op: DataSummaryOp,
): number | null {
  if (op === "none") return null;
  if (op === "count") return rows.length;
  if (op === "filled") {
    let count = 0;
    for (const row of rows) {
      if (!isBlank(row.values[field.id])) count += 1;
    }
    return count;
  }
  if (op === "empty") {
    let count = 0;
    for (const row of rows) {
      if (isBlank(row.values[field.id])) count += 1;
    }
    return count;
  }
  const nums: number[] = [];
  for (const row of rows) {
    const raw = row.values[field.id];
    if (typeof raw === "number" && Number.isFinite(raw)) nums.push(raw);
  }
  if (!nums.length) return null;
  if (op === "sum") return nums.reduce((acc, n) => acc + n, 0);
  if (op === "avg") return nums.reduce((acc, n) => acc + n, 0) / nums.length;
  if (op === "min") return Math.min(...nums);
  if (op === "max") return Math.max(...nums);
  return null;
}

export function formatSummaryNumber(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return "–";
  if (Number.isInteger(value)) return value.toLocaleString();
  return Number(value.toFixed(2)).toLocaleString();
}

export function isBlank(value: unknown) {
  return (
    value == null ||
    (typeof value === "string" && !value.trim()) ||
    (Array.isArray(value) && !value.length)
  );
}

export function typedValue(type: DataField["type"], value: unknown) {
  if (isBlank(value)) return Array.isArray(value) ? [] : null;
  if (type === "number") return Number(value);
  if (type === "boolean") return value === true || value === "true";
  if (type === "datetime") return new Date(String(value)).toISOString();
  return value;
}

// Only send edited fields so a partial update cannot replace unrelated concurrent edits.
export function recordPatch(fields: DataField[], edits: Record<string, unknown>) {
  return Object.fromEntries(
    fields
      .filter((field) => Object.hasOwn(edits, field.id))
      .map((field) => [field.id, typedValue(field.type, edits[field.id])]),
  );
}

export function normalizeFields(fields: DataField[]): DataField[] {
  return fields.map((field) => {
    const { id, name, type, required, options, targetTableId, targetSpaceId } = field;
    return {
      id,
      name: name.trim(),
      type,
      ...(required ? { required } : {}),
      ...(type === "select" || type === "multiSelect"
        ? { options: [...new Set(options?.map((option) => option.trim()).filter(Boolean))] }
        : {}),
      ...(type === "relation" && targetTableId
        ? { targetTableId, ...(targetSpaceId ? { targetSpaceId } : {}) }
        : {}),
    };
  });
}

export function needsConfirmation(table: DataTable, fields: DataField[], spaceId: string) {
  return (
    table.fields.some((old) => {
      const next = fields.find((field) => field.id === old.id);
      return (
        !next ||
        next.type !== old.type ||
        (!old.required && next.required) ||
        old.options?.some((option) => !next.options?.includes(option)) ||
        (old.type === "relation" &&
          (old.targetTableId !== next.targetTableId ||
            (old.targetSpaceId ?? spaceId) !== (next.targetSpaceId ?? spaceId)))
      );
    }) || fields.some((field) => field.required && !table.fields.some((old) => old.id === field.id))
  );
}
