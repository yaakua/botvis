export const DATA_FIELD_TYPES = [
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
] as const;

export interface DataField {
  id: string;
  name: string;
  type: (typeof DATA_FIELD_TYPES)[number];
  required?: boolean;
  options?: string[];
  targetTableId?: string;
  targetSpaceId?: string;
}
export const DATA_VIEW_TYPES = ["grid", "kanban", "gallery"] as const;
export type DataViewType = (typeof DATA_VIEW_TYPES)[number];
export type DataSummaryOp = "none" | "count" | "filled" | "empty" | "sum" | "avg" | "min" | "max";
export interface DataViewFilter {
  fieldId: string;
  op: "eq" | "contains" | "gt" | "lt";
  value: unknown;
}
export interface DataViewSort {
  fieldId: string;
  direction: "asc" | "desc";
}
export interface DataViewConfig {
  id: string;
  name: string;
  type: DataViewType;
  filters?: DataViewFilter[];
  sort?: DataViewSort;
  groupBy?: string;
  density?: "compact" | "medium" | "tall";
  widths?: Record<string, number>;
  order?: string[];
  hidden?: string[];
  coverFieldId?: string;
  summaries?: Record<string, DataSummaryOp>;
}
export interface DataTable {
  id: string;
  name: string;
  fields: DataField[];
  system?: boolean;
  views?: DataViewConfig[];
}
export interface DataSpace {
  id: string;
  name: string;
  tables: DataTable[];
}
export interface DataRow {
  id: string;
  values: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}
export type DataCall = (action: string, input: Record<string, unknown>) => Promise<unknown>;
export interface DataModel {
  id: string;
  name: string;
  fields: DataField[];
  access?: "read" | "write";
  version?: number;
}
export type DataBindings = Record<
  string,
  | { spaceId: string; tableId?: string; fieldMap?: Record<string, string> }
  | { newSpaceName: string }
>;
export const DATA_READ_ACTIONS = [
  "list_spaces",
  "list_tables",
  "describe_table",
  "query",
  "cross_query",
  "aggregate",
  "compare",
  "validate",
  "list_backups",
  "list_bindings",
] as const;
export const DATA_WRITE_ACTIONS = [
  "create_space",
  "rename_space",
  "delete_space",
  "create_table",
  "alter_table",
  "delete_table",
  "insert",
  "update",
  "upsert",
  "delete",
  "link_asset",
  "copy",
  "merge",
  "migrate",
  "backup",
  "restore",
] as const;
export type DataAction =
  | (typeof DATA_READ_ACTIONS)[number]
  | (typeof DATA_WRITE_ACTIONS)[number]
  | "import_rows"
  | "save_views"
  | "preview_models"
  | "list_grants"
  | "set_grant"
  | "list_activity";
export interface DataRequest {
  action: DataAction;
  input: Record<string, unknown>;
}
