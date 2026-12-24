import { DATA_FIELD_TYPES, DATA_READ_ACTIONS, DATA_WRITE_ACTIONS } from "@botvis/contracts";

export const dataToolNames = [...DATA_READ_ACTIONS, ...DATA_WRITE_ACTIONS].map(
  (action) => "botvis_data_" + action,
);
const string = { type: "string" };
const strings = { type: "array", items: string };
const ref = {
  type: "object",
  properties: { spaceId: string, tableId: string },
  required: ["spaceId", "tableId"],
  additionalProperties: false,
};
const fields = {
  type: "array",
  items: {
    type: "object",
    properties: {
      id: string,
      name: string,
      type: { type: "string", enum: [...DATA_FIELD_TYPES] },
      required: { type: "boolean" },
      options: strings,
      targetTableId: string,
      targetSpaceId: string,
    },
    required: ["name", "type"],
    additionalProperties: false,
  },
};
const props = {
  spaceId: string,
  tableId: string,
  id: string,
  name: string,
  fields,
  values: { type: "object", additionalProperties: true },
  keyFieldId: string,
  fieldId: string,
  assetId: string,
  assetIds: strings,
  search: string,
  limit: { type: "integer", minimum: 1 },
  offset: { type: "integer", minimum: 0 },
  filters: {
    type: "array",
    items: {
      type: "object",
      properties: {
        fieldId: string,
        op: { type: "string", enum: ["eq", "contains", "gt", "lt"] },
        value: {},
      },
      required: ["fieldId", "op", "value"],
    },
  },
  sort: {
    type: "object",
    properties: { fieldId: string, direction: { type: "string", enum: ["asc", "desc"] } },
    required: ["fieldId", "direction"],
  },
  source: ref,
  target: ref,
  join: {
    type: "object",
    properties: { leftFieldId: string, rightFieldId: string },
    required: ["leftFieldId", "rightFieldId"],
  },
  metric: { type: "string", enum: ["sum", "count", "avg", "min", "max"] },
  groupBy: string,
  mapping: { type: "object", additionalProperties: string },
  planId: string,
  backupId: string,
  confirm: { type: "boolean", description: "Use only after approval of the specific changes." },
};
type Key = keyof typeof props;
function spec(description: string, required: Key[] = [], optional: Key[] = []) {
  return {
    description,
    parameters: {
      type: "object",
      additionalProperties: false,
      properties: Object.fromEntries([...required, ...optional].map((k) => [k, props[k]])),
      ...(required.length ? { required } : {}),
    },
  };
}
const table: Key[] = ["spaceId", "tableId"];
const transfers: Key[] = ["mapping", "keyFieldId", "confirm", "planId", "limit", "offset"];
const preview =
  " Preview first. Mapping keys are source field IDs and values are target field IDs. Pass the preview planId and set confirm only after approval. Source rows are retained.";
export const dataToolSpecs = {
  list_spaces: spec(
    "List accessible Data Hub spaces, tables and field IDs. Built-in space ID is hub; if multiple spaces or matching tables exist and none was specified, ask the user to choose before saving.",
  ),
  list_tables: spec("List accessible tables and fields in a space.", ["spaceId"]),
  list_bindings: spec("List the current Bot pack's Data Hub model bindings and field mappings."),
  describe_table: spec("Get the stable fields of a Data Hub table.", table),
  create_space: spec("Create an isolated local SQLite space from a project.", ["name"]),
  rename_space: spec("Rename a space without changing IDs.", ["spaceId", "name"]),
  delete_space: spec("Delete a custom space after confirmation.", ["spaceId", "confirm"]),
  create_table: spec(
    "Create a business table with typed fields; use targetTableId for relations.",
    ["spaceId", "name", "fields"],
  ),
  alter_table: spec("Rename or replace the full field list. Retain existing field IDs.", table, [
    "name",
    "fields",
    "confirm",
  ]),
  delete_table: spec("Delete a custom table after confirmation.", [...table, "confirm"]),
  query: spec("Page, filter and sort rows. Keys in values are field IDs.", table, [
    "filters",
    "sort",
    "search",
    "limit",
    "offset",
  ]),
  insert: spec(
    "Insert a row into a confirmed space/table using field IDs as keys. If multiple candidate spaces or tables exist and none was specified, ask the user to choose first.",
    [...table, "values"],
  ),
  update: spec("Patch row values by field ID.", [...table, "id", "values"]),
  upsert: spec(
    "Insert or update a row in a confirmed space/table by a unique field value. If multiple candidate spaces or tables exist and none was specified, ask the user to choose first.",
    [...table, "keyFieldId", "values"],
  ),
  delete: spec("Delete a record by row ID.", [...table, "id"]),
  link_asset: spec(
    "Set a saved asset or ordered asset list on a row.",
    [...table, "id", "fieldId"],
    ["assetId", "assetIds"],
  ),
  cross_query: spec(
    "Join readable tables on matching field IDs.",
    ["source", "target", "join"],
    ["offset", "limit"],
  ),
  aggregate: spec(
    "Group and summarize source fields. With target and join, count each matching pair.",
    ["source"],
    ["metric", "groupBy", "fieldId", "target", "join", "limit", "offset"],
  ),
  compare: spec(
    "Compare table schemas and records.",
    ["source", "target"],
    ["mapping", "keyFieldId", "limit", "offset"],
  ),
  validate: spec(
    "Validate records for transfer.",
    ["source"],
    ["target", "mapping", "keyFieldId", "limit", "offset"],
  ),
  copy: spec("Copy rows." + preview, ["source", "target"], transfers),
  merge: spec("Merge matching rows." + preview, ["source", "target"], transfers),
  migrate: spec("Migrate and verify data." + preview, ["source", "target"], transfers),
  backup: spec("Back up a space's custom tables.", ["spaceId"]),
  list_backups: spec("List available space backups.", ["spaceId"]),
  restore: spec("Restore a space's custom tables after confirmation.", [
    "spaceId",
    "backupId",
    "confirm",
  ]),
} satisfies Record<
  (typeof DATA_READ_ACTIONS)[number] | (typeof DATA_WRITE_ACTIONS)[number],
  ReturnType<typeof spec>
>;
