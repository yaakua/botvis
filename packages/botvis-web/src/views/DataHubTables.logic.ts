import type { DataField, DataRow, DataTable } from "@botvis/contracts";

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
