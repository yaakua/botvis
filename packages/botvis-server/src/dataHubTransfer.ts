// @effect-diagnostics nodeBuiltinImport:off
import * as NodeCrypto from "node:crypto";
type Input = Record<string, unknown>;
type Execute = (action: string, input: Input) => unknown;
type Ref = { spaceId: string; tableId: string };
type Field = {
  id: string;
  type: string;
  required?: boolean;
  options?: string[];
  targetSpaceId?: string;
  targetTableId?: string;
};
type Table = { id: string; fields: Field[]; system?: boolean };
type Row = { id: string; values: Input; createdAt: string; updatedAt: string };
type Dataset = Ref & { table: Table; rows: Row[] };
type Page = { offset: number; limit: number };

const maxRows = 10_000;
const maxBytes = 16 * 1024 * 1024;

function object(value: unknown): Input {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Expected an object");
  }
  return value as Input;
}

function id(value: unknown): string {
  if (typeof value !== "string" || !value.trim()) throw new Error("Expected a non-empty id");
  return value;
}

function ref(value: unknown): Ref {
  const { spaceId, tableId } = object(value);
  return { spaceId: id(spaceId), tableId: id(tableId) };
}

function integer(value: unknown, fallback: number, min: number, max: number) {
  if (value === undefined) return fallback;
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < min || value > max) {
    throw new Error(`Expected an integer in [${min}, ${max}]`);
  }
  return value;
}

function pagination({ offset, limit }: Page, total: number) {
  return { total, offset, limit, nextOffset: offset + limit < total ? offset + limit : null };
}

function read(execute: Execute, location: Ref, table: Table): Dataset {
  const rows: Row[] = [];
  let bytes = 0;
  let total: number | undefined;
  do {
    const result = execute("query", { ...location, limit: 100, offset: rows.length }) as {
      rows: Row[];
      total: number;
    };
    total ??= result.total;
    if (!Number.isSafeInteger(total) || total < 0 || total > maxRows) {
      throw new Error("Data Hub scan exceeds 10000 rows or has invalid total");
    }
    if (
      result.total !== total ||
      rows.length + result.rows.length > total ||
      (!result.rows.length && rows.length < total)
    ) {
      throw new Error("Inconsistent query page. Retry the operation.");
    }
    bytes += Buffer.byteLength(JSON.stringify(result.rows));
    if (bytes > maxBytes) throw new Error("Data Hub scan exceeds 16 MiB");
    rows.push(...result.rows);
  } while (rows.length < total);
  if (new Set(rows.map((row) => row.id)).size !== rows.length)
    throw new Error("Repeated query rows");
  return { ...location, table, rows };
}

function field(data: Dataset, name: unknown) {
  const key = id(name);
  const result = data.table.fields.find((f) => f.id === key);
  if (!result) throw new Error(`Unknown field: ${key}`);
  return result;
}

function value(row: Row, key: string) {
  return Object.hasOwn(row.values, key) ? row.values[key] : undefined;
}

function aggregate(source: Dataset, input: Input, page: Page, target?: Dataset) {
  if (target && !input.join) throw new Error("Expected join fields for aggregation");
  const join = target ? joinFields(input, source, target) : undefined;
  const lookup = target ? index(target, join?.right) : undefined;
  const metric = input.metric === undefined ? "count" : input.metric;
  if (typeof metric !== "string" || !["count", "sum", "avg", "min", "max"].includes(metric)) {
    throw new Error("Invalid metric");
  }
  const column = input.fieldId === undefined ? undefined : field(source, input.fieldId);
  if (metric !== "count" && column?.type !== "number") throw new Error("Expected a numeric field");
  const groupBy = input.groupBy === undefined ? undefined : field(source, input.groupBy).id;
  const groups = new Map<string, { group: unknown; count: number; amount: number }>();
  if (!groupBy) groups.set("null", { group: null, count: 0, amount: 0 });
  for (const row of source.rows) {
    const matches = lookup ? (lookup.get(key(row, join?.left) ?? "")?.length ?? 0) : 1;
    if (!matches) continue;
    const group = groupBy ? (value(row, groupBy) ?? null) : null;
    const groupKey = JSON.stringify(group);
    const current = groups.get(groupKey) ?? { group, count: 0, amount: 0 };
    groups.set(groupKey, current);
    const n = column ? value(row, column.id) : 1;
    if (n == null) continue;
    if (metric !== "count") {
      if (typeof n !== "number" || !Number.isFinite(n)) throw new Error("Invalid numeric value");
      if (metric === "min") current.amount = current.count ? Math.min(current.amount, n) : n;
      else if (metric === "max") current.amount = current.count ? Math.max(current.amount, n) : n;
      else current.amount += n * matches;
      if (!Number.isFinite(current.amount)) throw new Error("Aggregate overflow");
    }
    current.count += matches;
  }
  const rows = Array.from(groups.values())
    .slice(page.offset, page.offset + page.limit)
    .map(({ group, count, amount }) => ({
      group,
      count,
      value:
        metric === "count"
          ? count
          : metric === "sum"
            ? amount
            : !count
              ? null
              : metric === "avg"
                ? amount / count
                : amount,
    }));
  return { ...pagination(page, groups.size), metric, rows };
}

function mapping(source: Dataset, target: Dataset, raw: unknown) {
  const entries =
    raw === undefined
      ? source.table.fields.map((f) => [f.id, f.id] as const)
      : Object.entries(object(raw));
  if (!entries.length || entries.length > 512) throw new Error("Expected 1 to 512 mapped fields");
  const pairs = entries.map(([left, right]) => ({
    left: field(source, left),
    right: field(target, right),
  }));
  if (new Set(pairs.map((p) => p.right.id)).size !== pairs.length)
    throw new Error("Duplicate target field");
  return pairs;
}

type Pairs = ReturnType<typeof mapping>;

function key(row: Row, column?: string) {
  const k = column ? value(row, column) : row.id;
  if (k == null || (typeof k === "string" && !k.trim())) return undefined;
  return JSON.stringify(k);
}

function index(data: Dataset, column?: string) {
  const groups = new Map<string, Row[]>();
  for (const row of data.rows) {
    const k = key(row, column);
    if (k === undefined) continue;
    const group = groups.get(k);
    if (group) group.push(row);
    else groups.set(k, [row]);
  }
  return groups;
}

function joinFields(input: Input, source: Dataset, target: Dataset, pairs?: Pairs) {
  if (input.join !== undefined) {
    const join = object(input.join);
    return { left: field(source, join.leftFieldId).id, right: field(target, join.rightFieldId).id };
  }
  if (input.keyFieldId === undefined) return {};
  const right = field(target, input.keyFieldId).id;
  const left = pairs?.find((pair) => pair.right.id === right)?.left.id ?? field(source, right).id;
  return { left, right };
}

function crossQuery(source: Dataset, target: Dataset, input: Input, page: Page) {
  const { left, right } = joinFields(
    input,
    source,
    target,
    input.mapping === undefined ? undefined : mapping(source, target, input.mapping),
  );
  const lookup = index(target, right);
  const rows: { left: Row; right: Row }[] = [];
  let total = 0;
  let bytes = 0;
  for (const row of source.rows) {
    const matches = lookup.get(key(row, left) ?? "") ?? [];
    // Count the entire join without materializing a many-to-many product.
    const start = Math.max(0, page.offset - total);
    for (const match of matches.slice(start, start + page.limit - rows.length)) {
      const pair = { left: row, right: match };
      bytes += Buffer.byteLength(JSON.stringify(pair));
      if (bytes > maxBytes) throw new Error("Join page exceeds 16 MiB. Reduce limit.");
      rows.push(pair);
    }
    total += matches.length;
  }
  return { ...pagination(page, total), rows };
}

function differences(left: Row, right: Row, pairs: Pairs) {
  return pairs
    .filter(
      (p) =>
        JSON.stringify(value(left, p.left.id) ?? null) !==
        JSON.stringify(value(right, p.right.id) ?? null),
    )
    .map((p) => p.right.id);
}

function compare(source: Dataset, target: Dataset, input: Input, page: Page) {
  const explicit = input.mapping === undefined ? undefined : mapping(source, target, input.mapping);
  const { left, right } = joinFields(input, source, target, explicit);
  const pairs =
    explicit ??
    mapping(
      source,
      target,
      Object.fromEntries(source.table.fields.map((f) => [f.id, f.id === left ? right : f.id])),
    );
  const a = index(source, left);
  const b = index(target, right);
  const counts = { sourceOnly: 0, targetOnly: 0, changed: 0, equal: 0, conflict: 0 };
  const rows: Input[] = [];
  let total = 0;
  function add(
    status: keyof typeof counts,
    sourceRows: Row[],
    targetRows: Row[],
    fields: string[] = [],
  ) {
    counts[status]++;
    if (total >= page.offset && rows.length < page.limit) {
      rows.push({
        status,
        sourceIds: sourceRows.map((r) => r.id),
        targetIds: targetRows.map((r) => r.id),
        fields,
      });
    }
    total++;
  }
  for (const k of new Set([...a.keys(), ...b.keys()])) {
    const src = a.get(k) ?? [];
    const dst = b.get(k) ?? [];
    if (src.length > 1 || dst.length > 1) add("conflict", src, dst);
    else if (!src[0]) add("targetOnly", src, dst);
    else if (!dst[0]) add("sourceOnly", src, dst);
    else {
      const fields = differences(src[0], dst[0], pairs);
      add(fields.length ? "changed" : "equal", src, dst, fields);
    }
  }
  for (const row of source.rows) if (!key(row, left)) add("conflict", [row], []);
  for (const row of target.rows) if (!key(row, right)) add("conflict", [], [row]);
  const schema = {
    sourceOnly: source.table.fields
      .filter((f) => !pairs.some((p) => p.left.id === f.id))
      .map((f) => f.id),
    targetOnly: target.table.fields
      .filter((f) => !pairs.some((p) => p.right.id === f.id))
      .map((f) => f.id),
    changed: pairs
      .filter(
        ({ left, right }) =>
          left.type !== right.type ||
          !!left.required !== !!right.required ||
          JSON.stringify(left.options) !== JSON.stringify(right.options) ||
          left.targetTableId !== right.targetTableId ||
          left.targetSpaceId !== right.targetSpaceId,
      )
      .map(({ left, right }) => ({ left: left.id, right: right.id })),
  };
  return { ...pagination(page, total), schema, counts, rows };
}

function valid(field: Field, v: unknown) {
  if (v == null) return !field.required;
  const allowed = (item: unknown) =>
    typeof item === "string" &&
    !!item.trim() &&
    (!field.options?.length || field.options.includes(item));
  switch (field.type) {
    case "number":
      return typeof v === "number" && Number.isFinite(v);
    case "boolean":
      return typeof v === "boolean";
    case "select":
      return allowed(v);
    case "multiSelect":
    case "assets":
      return Array.isArray(v) && (!field.required || v.length > 0) && v.every(allowed);
    case "date":
      return (
        typeof v === "string" &&
        /^\d{4}-\d{2}-\d{2}$/.test(v) &&
        Number.isFinite(Date.parse(v)) &&
        new Date(v).toISOString().startsWith(v)
      );
    case "datetime":
      return typeof v === "string" && Number.isFinite(Date.parse(v));
    case "url":
      return typeof v === "string" && URL.canParse(v);
    case "text":
    case "longText":
      return typeof v === "string" && (!field.required || !!v.trim());
    default:
      return typeof v === "string" && !!v.trim();
  }
}

function transfer(
  action: string,
  input: Input,
  execute: Execute,
  source: Dataset,
  target: Dataset,
  page: Page,
) {
  if (input.join !== undefined) throw new Error("Use keyFieldId and mapping for transfers");
  const validate = action === "validate";
  const preview = validate || input.confirm !== true;
  if (
    !validate &&
    (target.table.system ||
      (target.spaceId === source.spaceId && target.tableId === source.tableId))
  ) {
    throw new Error("Expected a distinct writable target table");
  }
  const pairs = mapping(source, target, input.mapping);
  const targetKey = input.keyFieldId === undefined ? undefined : field(target, input.keyFieldId);
  const sourceKey = targetKey && pairs.find((p) => p.right.id === targetKey.id)?.left;
  if (targetKey && (!sourceKey || ["assets", "multiSelect"].includes(targetKey.type))) {
    throw new Error("Expected a mapped scalar key");
  }
  const src = index(source, sourceKey?.id);
  const dst = index(target, targetKey?.id);
  const counts = { insert: 0, update: 0, unchanged: 0, conflict: 0 };
  const rows = source.rows.slice(page.offset, page.offset + page.limit).map((row, i) => {
    const k = key(row, sourceKey?.id);
    const matches = dst.get(k ?? "") ?? [];
    const existing = matches[0];
    const issues: string[] = [];
    if (!k) issues.push("missing_key");
    else if (src.get(k)?.length !== 1) issues.push("duplicate_source_key");
    if (matches.length > 1) issues.push("duplicate_target_key");
    const values = Object.fromEntries(
      pairs.map(({ left, right }) => {
        if (
          right.type === "relation" &&
          (left.type !== "relation" ||
            left.targetTableId !== right.targetTableId ||
            (left.targetSpaceId ?? source.spaceId) !== (right.targetSpaceId ?? target.spaceId))
        ) {
          issues.push(`incompatible_relation:${right.id}`);
        }
        return [right.id, value(row, left.id) ?? null];
      }),
    );
    const merged = { ...existing?.values, ...values };
    for (const f of target.table.fields) {
      if (!valid(f, Object.hasOwn(merged, f.id) ? merged[f.id] : undefined))
        issues.push(`invalid:${f.id}`);
    }
    const changed = existing && differences(row, existing, pairs).length > 0;
    if (changed && !validate && action !== "merge") issues.push("target_exists");
    const status = issues.length
      ? "conflict"
      : !existing
        ? "insert"
        : changed
          ? "update"
          : "unchanged";
    counts[status]++;
    return {
      sourceId: row.id,
      label: String(Object.values(row.values).find((v) => typeof v === "string") ?? row.id).slice(
        0,
        120,
      ),
      targetId: existing?.id,
      offset: page.offset + i,
      status,
      issues,
      values,
    };
  });
  const planId = NodeCrypto.createHash("sha256")
    .update(JSON.stringify([action, source, target, page, pairs, targetKey?.id]))
    .digest("hex");
  if (!preview && input.planId !== undefined && input.planId !== planId)
    throw new Error("Data changed. Preview this batch again.");
  const result = {
    planId,
    ...pagination(page, source.rows.length),
    preview,
    valid: !counts.conflict,
    counts,
    rows: rows.map(({ sourceId, label, targetId, status, issues }) => ({
      label,
      sourceId,
      targetId,
      status,
      issues,
    })),
    written: 0,
  };
  if (preview || counts.conflict || !(counts.insert + counts.update)) {
    return { ...result, ...(counts.conflict ? { resumeOffset: page.offset } : {}) };
  }
  if (target.rows.length + counts.insert > maxRows) {
    throw new Error("Target would exceed the 10000-row retry limit");
  }
  const backupId = id(object(execute("backup", { spaceId: target.spaceId })).backupId);
  for (const plan of rows) {
    if (plan.status === "unchanged") continue;
    try {
      const update = plan.status === "update";
      const { row } = execute(update ? "update" : "insert", {
        spaceId: target.spaceId,
        tableId: target.tableId,
        values: plan.values,
        ...(update ? { id: plan.targetId } : targetKey ? {} : { id: plan.sourceId }),
      }) as { row: Row };
      if (
        Object.entries(plan.values).some(
          ([name, v]) => JSON.stringify(row.values[name] ?? null) !== JSON.stringify(v),
        ) ||
        (update && row.id !== plan.targetId) ||
        (!targetKey && row.id !== plan.sourceId) ||
        (targetKey && key(row, targetKey.id) !== JSON.stringify(plan.values[targetKey.id]))
      ) {
        throw new Error("Transferred record failed verification");
      }
      result.written++;
    } catch (error) {
      return {
        ...result,
        backupId,
        resumeOffset: plan.offset,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }
  return { ...result, backupId };
}

export function executeTransfer(action: string, input: Input, execute: Execute): unknown {
  if (
    !["cross_query", "aggregate", "compare", "copy", "merge", "migrate", "validate"].includes(
      action,
    )
  ) {
    throw new Error("Unknown Data Hub transfer action");
  }
  const page = {
    limit: integer(input.limit, 100, 1, 500),
    offset: integer(input.offset, 0, 0, maxRows * maxRows),
  };
  const sourceRef = ref(input.source);
  const targetRef = input.target === undefined ? undefined : ref(input.target);
  const { spaces } = execute("list_spaces", {}) as { spaces: { id: string; tables: Table[] }[] };
  function load(location: Ref) {
    const table = spaces
      .find((s) => s.id === location.spaceId)
      ?.tables.find((t) => t.id === location.tableId);
    if (!table) throw new Error("Unknown space or table");
    return read(execute, location, table);
  }
  const source = load(sourceRef);
  if (action === "aggregate") {
    if (input.join && !targetRef) throw new Error("Missing join target");
    return aggregate(source, input, page, targetRef ? load(targetRef) : undefined);
  }
  if (!targetRef) {
    if (action === "validate") return transfer(action, input, execute, source, source, page);
    if (action === "cross_query" && input.join === undefined)
      return {
        ...pagination(page, source.rows.length),
        rows: source.rows.slice(page.offset, page.offset + page.limit),
      };
    throw new Error("Target is required");
  }
  const target = load(targetRef);
  if (action === "cross_query") return crossQuery(source, target, input, page);
  if (action === "compare") return compare(source, target, input, page);
  return transfer(action, input, execute, source, target, page);
}
