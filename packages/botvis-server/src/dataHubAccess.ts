// @effect-diagnostics nodeBuiltinImport:off
import * as NodeSqlite from "node:sqlite";
import { DATA_READ_ACTIONS, DATA_WRITE_ACTIONS, type DataSpace } from "@botvis/contracts";
import { ForbiddenError, ValidationError } from "./errors.ts";

type Input = Record<string, unknown>;
type Execute = (action: string, input: Input) => unknown;
type Access = "none" | "read" | "write" | "manage";
const rank = { none: 0, read: 1, write: 2, manage: 3 };
const mutations = new Set<string>(DATA_WRITE_ACTIONS);
const reads = new Set<string>(DATA_READ_ACTIONS);
const tables = new Set([
  "describe_table",
  "query",
  "alter_table",
  "delete_table",
  "insert",
  "update",
  "delete",
  "upsert",
  "link_asset",
]);
const transfers = new Set([
  "cross_query",
  "aggregate",
  "compare",
  "copy",
  "merge",
  "migrate",
  "validate",
]);
const schemaChanges = new Set([
  "rename_space",
  "delete_space",
  "create_table",
  "alter_table",
  "delete_table",
  "list_backups",
  "backup",
  "restore",
]);
function required(value: unknown) {
  if (typeof value !== "string" || !value.trim())
    throw new ValidationError("Missing data identifier");
  return value;
}
function object(value: unknown): Input {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new ValidationError("Expected a data object");
  return value as Input;
}

export class DataHubAccess {
  private readonly db: NodeSqlite.DatabaseSync;
  private readonly core: Execute;
  private readonly transfer: (action: string, input: Input, execute: Execute) => unknown;
  constructor(path: string, core: Execute, transfer: DataHubAccess["transfer"]) {
    this.core = core;
    this.transfer = transfer;
    this.db = new NodeSqlite.DatabaseSync(path);
    this.db.exec(`
      PRAGMA busy_timeout=3000;
      CREATE TABLE IF NOT EXISTS botvis_data_grants(
        botId TEXT NOT NULL,spaceId TEXT NOT NULL,tableId TEXT NOT NULL,access TEXT NOT NULL,
        PRIMARY KEY(botId,spaceId,tableId)
      );
      CREATE TABLE IF NOT EXISTS botvis_data_activity(
        id INTEGER PRIMARY KEY,actor TEXT NOT NULL,action TEXT NOT NULL,spaceId TEXT,tableId TEXT,
        createdAt TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
      );`);
  }
  close() {
    this.db.close();
  }
  revokeTable(botId: string, spaceId: string, tableId: string) {
    this.db
      .prepare("DELETE FROM botvis_data_grants WHERE botId=? AND spaceId=? AND tableId=?")
      .run(botId, spaceId, tableId);
  }
  revokeBot(botId: string) {
    this.db.prepare("DELETE FROM botvis_data_grants WHERE botId=?").run(botId);
  }
  private access(botId: string | null, spaceId: string, tableId = ""): Access {
    if (botId === null) return "manage";
    const row = this.db
      .prepare(
        "SELECT access FROM botvis_data_grants WHERE botId=? AND spaceId=? AND tableId IN ('',?) ORDER BY length(tableId) DESC LIMIT 1",
      )
      .get(botId, spaceId, tableId);
    return (row?.access as Access) ?? "none";
  }
  private check(botId: string | null, spaceId: string, tableId: string, needed: Access) {
    if (rank[this.access(botId, spaceId, tableId)] < rank[needed])
      throw new ForbiddenError(
        "Data Hub permission denied. Check this Bot's space and table access.",
      );
  }
  private catalog(botId: string | null) {
    const { spaces } = this.core("list_spaces", {}) as { spaces: DataSpace[] };
    if (botId === null) return spaces;
    return spaces
      .map((space) => ({
        ...space,
        tables: space.tables.filter((t) => this.access(botId, space.id, t.id) !== "none"),
      }))
      .filter((s) => s.tables.length || this.access(botId, s.id) !== "none");
  }
  private grants(action: string, input: Input) {
    const spaceId = required(input.spaceId);
    if (action === "set_grant") {
      const botId = required(input.botId);
      const tableId = input.tableId === undefined ? "" : required(input.tableId);
      const access = required(input.access);
      if (!Object.hasOwn(rank, access)) throw new ValidationError("Invalid data access");
      const space = this.catalog(null).find((s) => s.id === spaceId);
      if (!space || (tableId && !space.tables.some((t) => t.id === tableId)))
        throw new ValidationError("Unknown data space or table");
      if (access === "none" && !tableId) {
        this.db
          .prepare("DELETE FROM botvis_data_grants WHERE botId=? AND spaceId=?")
          .run(botId, spaceId);
      } else if (access === "none" && this.access(botId, spaceId) === "none") {
        this.db
          .prepare("DELETE FROM botvis_data_grants WHERE botId=? AND spaceId=? AND tableId=?")
          .run(botId, spaceId, tableId);
      } else {
        this.db
          .prepare("INSERT OR REPLACE INTO botvis_data_grants VALUES(?,?,?,?)")
          .run(botId, spaceId, tableId, access);
      }
      this.log(null, action, spaceId, tableId);
    }
    return {
      grants: this.db
        .prepare("SELECT * FROM botvis_data_grants WHERE spaceId=?")
        .all(spaceId)
        .map(({ tableId, ...g }) => (tableId ? { ...g, tableId } : g)),
    };
  }
  private log(botId: string | null, action: string, spaceId: string, tableId: string) {
    this.db
      .prepare("INSERT INTO botvis_data_activity(actor,action,spaceId,tableId) VALUES(?,?,?,?)")
      .run(botId ?? "owner", action, spaceId, tableId);
    this.db.exec(
      "DELETE FROM botvis_data_activity WHERE id <= (SELECT max(id)-2000 FROM botvis_data_activity)",
    );
  }
  execute(action: string, raw: unknown, botId: string | null = null): unknown {
    const input = object(raw);
    if (action === "list_grants" || action === "set_grant" || action === "list_activity") {
      if (botId !== null) throw new ForbiddenError("Only the owner can manage Data Hub access");
      if (action === "list_activity")
        return {
          activity: this.db
            .prepare("SELECT * FROM botvis_data_activity ORDER BY id DESC LIMIT 100")
            .all(),
        };
      return this.grants(action, input);
    }
    if (action === "import_rows" || action === "save_views") {
      if (botId !== null)
        throw new ForbiddenError(
          action === "save_views"
            ? "Only the owner can save table views"
            : "Only the owner can import files",
        );
      const result = this.core(action, input);
      if (action === "import_rows") {
        this.log(null, action, required(input.spaceId), required(input.tableId));
      }
      return result;
    }
    if (!reads.has(action) && !mutations.has(action))
      throw new ValidationError("Unknown Data Hub action");
    if (action === "list_spaces") return { spaces: this.catalog(botId) };
    if (transfers.has(action)) {
      const source = object(input.source);
      this.check(botId, required(source.spaceId), required(source.tableId), "read");
      const target = input.target == null ? null : object(input.target);
      if (target)
        this.check(
          botId,
          required(target.spaceId),
          required(target.tableId),
          mutations.has(action) ? "write" : "read",
        );
      if (mutations.has(action) && input.confirm === true && !input.planId)
        throw new ValidationError("Preview the transfer and provide its planId before confirming");
      return this.transfer(action, input, (op, args) => {
        // Automatic snapshots never grant a table writer access to other tables or backups.
        if (op === "backup" && target && args.spaceId === target.spaceId && mutations.has(action))
          return this.core(op, args);
        if (
          ![
            "query",
            "insert",
            "update",
            "upsert",
            "list_spaces",
            "list_tables",
            "describe_table",
          ].includes(op)
        )
          throw new ForbiddenError("Unsupported transfer operation");
        return this.execute(op, args, botId);
      });
    }
    const creatingSpaceForBot = action === "create_space" && botId !== null;
    if (creatingSpaceForBot) {
      const result = this.core(action, input) as { space?: { id?: unknown } };
      const createdSpaceId = required(result.space?.id);
      this.db
        .prepare(
          "INSERT OR REPLACE INTO botvis_data_grants(botId,spaceId,tableId,access) VALUES(?,?,?,?)",
        )
        .run(botId, createdSpaceId, "", "manage");
      this.log(botId, action, createdSpaceId, "");
      return result;
    }
    const spaceId = action === "create_space" ? "" : required(input.spaceId);
    const tableId = tables.has(action) ? required(input.tableId) : "";
    if (action === "list_tables" || action === "describe_table") {
      const space = this.catalog(botId).find((s) => s.id === spaceId);
      if (!space) throw new ForbiddenError("Space unavailable");
      if (!tableId) return { tables: space.tables };
      const table = space.tables.find((t) => t.id === tableId);
      if (!table) throw new ForbiddenError("Table unavailable");
      return { table };
    }
    this.check(
      botId,
      spaceId,
      tableId,
      schemaChanges.has(action) ? "manage" : mutations.has(action) ? "write" : "read",
    );
    if (action === "link_asset") {
      const field = this.catalog(botId)
        .find((s) => s.id === spaceId)
        ?.tables.find((t) => t.id === tableId)
        ?.fields.find((f) => f.id === input.fieldId);
      if (!field || !["asset", "assets"].includes(field.type))
        throw new ValidationError("Choose an asset field");
      const value = field.type === "assets" ? input.assetIds : required(input.assetId);
      if (field.type === "assets" && !Array.isArray(value))
        throw new ValidationError("assetIds must be a list");
      return this.execute(
        "update",
        { spaceId, tableId, id: required(input.id), values: { [field.id]: value } },
        botId,
      );
    }
    if (botId !== null && (input.fields || input.values)) {
      const schema = action === "create_table" || action === "alter_table";
      const fields = schema
        ? input.fields
        : this.catalog(botId)
            .find((s) => s.id === spaceId)
            ?.tables.find((t) => t.id === tableId)?.fields;
      if (Array.isArray(fields))
        for (const rawField of fields) {
          const field = object(rawField);
          if (!schema && object(input.values)[required(field.id)] == null) continue;
          if (field.type === "relation")
            this.check(
              botId,
              required(field.targetSpaceId ?? spaceId),
              required(field.targetTableId),
              "read",
            );
          const system =
            field.type === "project"
              ? "projects"
              : field.type === "package"
                ? "packages"
                : field.type === "asset" || field.type === "assets"
                  ? "assets"
                  : null;
          if (system) this.check(botId, "hub", system, "read");
        }
    }
    const result = this.core(action, input);
    if (action === "delete_space")
      this.db.prepare("DELETE FROM botvis_data_grants WHERE spaceId=?").run(spaceId);
    if (action === "delete_table")
      this.db
        .prepare("DELETE FROM botvis_data_grants WHERE spaceId=? AND tableId=?")
        .run(spaceId, tableId);
    if (mutations.has(action)) this.log(botId, action, spaceId, tableId);
    return result;
  }
}
