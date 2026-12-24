import {
  fields as validateFields,
  identifier as validateId,
  label as validateLabel,
} from "./dataHubStoreSchema.ts";
import * as Schema from "effect/Schema";
import { ValidationError } from "./errors.ts";

const label = Schema.String.check(Schema.isTrimmed(), Schema.isNonEmpty());
const identifier = label.check(
  Schema.makeFilter((id) => !["__proto__", "constructor", "prototype"].includes(id)),
);
const field = Schema.Struct({
  id: identifier,
  name: label,
  type: Schema.Literals([
    "text",
    "longText",
    "number",
    "boolean",
    "date",
    "datetime",
    "url",
    "select",
    "multiSelect",
    "asset",
    "assets",
    "project",
    "package",
    "relation",
  ]),
  required: Schema.optionalKey(Schema.Boolean),
  options: Schema.optionalKey(Schema.Array(label)),
  targetTableId: Schema.optionalKey(identifier),
  targetSpaceId: Schema.optionalKey(identifier),
});
const model = Schema.Struct({
  id: identifier,
  name: label,
  fields: Schema.NonEmptyArray(field),
  access: Schema.optionalKey(Schema.Literals(["read", "write"])),
  version: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThan(0))),
});
const binding = Schema.Union([
  Schema.Struct({
    spaceId: identifier,
    tableId: Schema.optionalKey(identifier),
    fieldMap: Schema.optionalKey(Schema.Record(identifier, identifier)),
  }),
  Schema.Struct({ newSpaceName: label }),
]);
const decodeInput = Schema.decodeUnknownSync(
  Schema.Struct({
    botId: identifier,
    models: Schema.Array(model),
    bindings: Schema.optional(Schema.Record(identifier, binding)),
    confirm: Schema.optional(Schema.Boolean),
  }),
  { onExcessProperty: "error" },
);

function decode(input: unknown) {
  try {
    return decodeInput(input);
  } catch (error) {
    throw new ValidationError(`Invalid data models: ${String(error)}`);
  }
}

type DataField = typeof field.Type;
type DataTable = { id: string; name: string; fields: readonly DataField[]; system?: boolean };
type DataSpace = { id: string; name: string; tables: DataTable[] };
type Execute = (action: string, input: Record<string, unknown>) => unknown;

function unique(values: readonly string[], what: string) {
  if (new Set(values).size !== values.length) {
    throw new ValidationError(`Duplicate ${what}`);
  }
}

function mappedFields(spec: typeof model.Type, mapping: Readonly<Record<string, string>>) {
  const ids = new Set(spec.fields.map((item) => item.id));
  for (const key of Object.keys(mapping)) {
    if (!ids.has(key)) throw new ValidationError(`Unknown field mapping ${spec.id}.${key}`);
  }
  const fields = spec.fields.map((item) => {
    if (item.options) {
      if (item.type !== "select" && item.type !== "multiSelect") {
        throw new ValidationError(`Invalid options for ${item.id}`);
      }
      unique(item.options, `option in ${item.id}`);
    }
    if (item.type === "relation" ? !item.targetTableId : item.targetTableId || item.targetSpaceId) {
      throw new ValidationError(`Invalid relation target for ${item.id}`);
    }
    return { ...item, id: Object.hasOwn(mapping, item.id) ? mapping[item.id]! : item.id };
  });
  unique(
    fields.map((item) => item.id),
    `field id in ${spec.id}`,
  );
  unique(
    fields.map((item) => item.name.toLowerCase()),
    `field name in ${spec.id}`,
  );
  return fields;
}

function upgrade(table: DataTable, requested: readonly DataField[], spaceId: string) {
  const additions: DataField[] = [];
  const expanded: DataField[] = [];
  const fields = new Map(table.fields.map((item) => [item.id, item]));
  for (const next of requested) {
    const current = fields.get(next.id);
    if (!current) {
      if (table.fields.some((item) => item.name.toLowerCase() === next.name.toLowerCase())) {
        throw new ValidationError(`Map ${next.name} to its existing field id in ${table.name}`);
      }
      fields.set(next.id, next);
      additions.push(next);
      continue;
    }
    if (
      current.type !== next.type ||
      (next.required && !current.required) ||
      (next.type === "relation" &&
        (current.targetTableId !== next.targetTableId ||
          (current.targetSpaceId ?? spaceId) !== (next.targetSpaceId ?? spaceId)))
    ) {
      throw new ValidationError(`Incompatible field ${table.id}.${next.id}`);
    }
    if (
      current.options?.length &&
      next.options?.some((value) => !current.options?.includes(value))
    ) {
      const replacement = {
        ...current,
        options: [...new Set([...current.options, ...next.options])],
      };
      fields.set(next.id, replacement);
      expanded.push(replacement);
    }
  }
  return { fields: [...fields.values()], additions, expanded };
}

export function applyDataModels(
  input: { models: unknown; bindings?: unknown; botId: string; confirm?: boolean },
  execute: Execute,
) {
  const { botId, models, bindings, confirm } = decode(input);
  unique(
    models.map((item) => item.id),
    "model id",
  );
  const targets = new Map(Object.entries(bindings ?? {}));
  for (const key of targets.keys()) {
    if (!models.some((item) => item.id === key)) throw new ValidationError(`Unknown model ${key}`);
  }
  const { spaces } = execute("list_spaces", {}) as { spaces: DataSpace[] };
  const destinations = new Set<string>();
  const creations = new Set<string>();
  const newSpaces = new Map<string, string>();
  const pending = models.map((spec) => {
    const target = targets.get(spec.id) ?? { spaceId: "hub" };
    const access = spec.access ?? "read";
    const space =
      "spaceId" in target ? spaces.find((item) => item.id === target.spaceId) : undefined;
    if ("spaceId" in target && !space) throw new ValidationError(`Unknown space ${target.spaceId}`);
    if ("newSpaceName" in target) {
      const name = target.newSpaceName.toLowerCase();
      if (
        spaces.some((item) => item.name.toLowerCase() === name) ||
        (newSpaces.has(name) && newSpaces.get(name) !== target.newSpaceName)
      ) {
        throw new ValidationError(`Space already exists: ${target.newSpaceName}`);
      }
      newSpaces.set(name, target.newSpaceName);
    }
    const tableId = "tableId" in target ? target.tableId : undefined;
    const table = space?.tables.find((item) => item.id === (tableId ?? spec.id));
    if (tableId && !table) throw new ValidationError(`Unknown table ${tableId}`);
    const mapping = "fieldMap" in target ? target.fieldMap : {};
    if (table) {
      for (const [source, destination] of Object.entries(mapping)) {
        if (source !== destination && !table.fields.some((item) => item.id === destination)) {
          throw new ValidationError(`Unknown mapped field ${destination} in ${table.id}`);
        }
      }
    }
    validateId(spec.id);
    validateLabel(spec.name);
    if ("newSpaceName" in target) validateLabel(target.newSpaceName);
    const fields = mappedFields(spec, mapping);
    validateFields(fields, false);
    const fieldMap = Object.fromEntries(spec.fields.map((item, i) => [item.id, fields[i]!.id]));
    if (!table) {
      const key = JSON.stringify([targetKey(target), spec.name.toLowerCase()]);
      if (
        creations.has(key) ||
        space?.tables.some((item) => item.name.toLowerCase() === spec.name.toLowerCase())
      ) {
        throw new ValidationError(`Table already exists: ${spec.name}. Bind it by id.`);
      }
      creations.add(key);
    }
    const destination = JSON.stringify([targetKey(target), table?.id ?? spec.id]);
    if (destinations.has(destination))
      throw new ValidationError(`Duplicate table binding for ${spec.id}`);
    destinations.add(destination);
    const changes =
      table && space
        ? upgrade(table, fields, space.id)
        : { fields, additions: fields, expanded: [] };
    const changed = changes.additions.length > 0 || changes.expanded.length > 0;
    if (table?.system && (!tableId || access === "write" || changed)) {
      throw new ValidationError(`System table ${table.id} requires an explicit read-only binding`);
    }
    if (table && space && changes.additions.some((item) => item.required)) {
      const { total } = execute("query", { spaceId: space.id, tableId: table.id, limit: 1 }) as {
        total: number;
      };
      if (total !== 0)
        throw new ValidationError(`Cannot add required fields to populated table ${table.id}`);
    }
    const plan = {
      modelId: spec.id,
      version: spec.version ?? 1,
      access,
      action: !table ? "create_table" : changed ? "alter_table" : "bind",
      tableName: table?.name ?? spec.name,
      additions: changes.additions,
      expanded: changes.expanded,
    };
    return { target, table, fieldMap, fields: changes.fields, plan };
  });

  for (const { target, plan } of pending) {
    for (const item of plan.additions) {
      if (item.type !== "relation") continue;
      const parent = item.targetSpaceId ? { spaceId: item.targetSpaceId } : target;
      const present =
        "spaceId" in parent &&
        spaces
          .find((space) => space.id === parent.spaceId)
          ?.tables.some((table) => table.id === item.targetTableId);
      if (!present && !destinations.has(JSON.stringify([targetKey(parent), item.targetTableId]))) {
        throw new ValidationError(`Unknown relation target ${item.targetTableId} for ${item.id}`);
      }
    }
  }
  const ordered: typeof pending = [];
  const remaining = new Set(pending);
  while (remaining.size) {
    const ready = Array.from(remaining).find(
      (item) =>
        !item.plan.additions.some(
          (f) =>
            f.type === "relation" &&
            Array.from(remaining).some(
              (other) =>
                other !== item &&
                !other.table &&
                other.plan.modelId === f.targetTableId &&
                JSON.stringify(targetKey(other.target)) ===
                  JSON.stringify(
                    targetKey(f.targetSpaceId ? { spaceId: f.targetSpaceId } : item.target),
                  ),
            ),
        ),
    );
    if (!ready)
      throw new ValidationError(
        "Circular new table dependencies. Create one table before binding.",
      );
    ordered.push(ready);
    remaining.delete(ready);
  }
  const plan = pending.map((item) => item.plan);
  if (!confirm) {
    const preview = pending.map(
      ({ target, table, fieldMap, plan }) =>
        [
          plan.modelId,
          "newSpaceName" in target
            ? target
            : {
                spaceId: target.spaceId,
                ...(table && { tableId: table.id }),
                fieldMap,
              },
        ] as const,
    );
    return { preview: true, bindings: Object.fromEntries(preview), plan };
  }

  const createdSpaces = new Map<string, string>();
  function resolveSpace(target: typeof binding.Type) {
    if ("spaceId" in target) return target.spaceId;
    const existing = createdSpaces.get(target.newSpaceName);
    if (existing) return existing;
    const { space } = execute("create_space", { name: target.newSpaceName }) as {
      space: DataSpace;
    };
    createdSpaces.set(target.newSpaceName, space.id);
    return space.id;
  }
  const resolved = ordered.map(({ target, table, fieldMap, fields, plan }) => {
    const spaceId = resolveSpace(target);
    let tableId = table?.id;
    if (!tableId) {
      const result = execute("create_table", {
        spaceId,
        id: plan.modelId,
        name: plan.tableName,
        fields,
      }) as { table: DataTable };
      tableId = result.table.id;
    } else if (plan.action === "alter_table") {
      execute("alter_table", { spaceId, tableId, fields });
    }
    return { plan, binding: { spaceId, tableId, fieldMap } };
  });
  for (const { plan, binding } of resolved) {
    execute("set_grant", {
      botId,
      spaceId: binding.spaceId,
      tableId: binding.tableId,
      access: plan.access,
    });
  }
  return {
    preview: false,
    bindings: Object.fromEntries(resolved.map(({ plan, binding }) => [plan.modelId, binding])),
    plan,
  };
}

function targetKey(target: typeof binding.Type) {
  return "spaceId" in target ? ["existing", target.spaceId] : ["new", target.newSpaceName];
}
