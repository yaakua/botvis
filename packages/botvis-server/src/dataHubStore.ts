// @effect-diagnostics nodeBuiltinImport:off globalDate:off
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";
import {
  DATA_VIEW_TYPES,
  type DataSummaryOp,
  type DataViewConfig,
  type DataViewFilter,
  type DataViewSort,
  type DataViewType,
} from "@botvis/contracts";
import { ConflictError, NotFoundError } from "./errors.ts";
import { decodeRow, query } from "./dataHubStoreQuery.ts";
import {
  check,
  destructive,
  fields,
  identifier,
  isArrayField,
  label,
  object,
  systems,
  target,
  validDateTime,
  validateValues,
  type DataRow,
  type DataTable,
} from "./dataHubStoreSchema.ts";

type Input = Record<string, unknown>;
type Schema = "main" | "space";

const SUMMARY_OPS = new Set<DataSummaryOp>([
  "none",
  "count",
  "filled",
  "empty",
  "sum",
  "avg",
  "min",
  "max",
]);

function normalizeViews(input: unknown): DataViewConfig[] {
  check(Array.isArray(input) && input.length <= 32, "Expected up to 32 views");
  const ids = new Set<string>();
  return input.map((item) => {
    const raw = object(item);
    const id = identifier(raw.id);
    check(!ids.has(id), "Duplicate view id");
    ids.add(id);
    const name = label(raw.name);
    const type = DATA_VIEW_TYPES.find((t) => t === raw.type) as DataViewType | undefined;
    check(type, "Invalid view type");
    const view: DataViewConfig = { id, name, type };
    if (Array.isArray(raw.filters)) {
      check(raw.filters.length <= 64, "Too many view filters");
      view.filters = raw.filters.map((entry) => {
        const f = object(entry);
        const op = f.op;
        check(op === "eq" || op === "contains" || op === "gt" || op === "lt", "Invalid filter op");
        return { fieldId: identifier(f.fieldId), op, value: f.value } satisfies DataViewFilter;
      });
    }
    if (raw.sort !== undefined && raw.sort !== null) {
      const s = object(raw.sort);
      check(s.direction === "asc" || s.direction === "desc", "Invalid sort direction");
      view.sort = { fieldId: identifier(s.fieldId), direction: s.direction } satisfies DataViewSort;
    }
    if (typeof raw.groupBy === "string" && raw.groupBy) view.groupBy = identifier(raw.groupBy);
    if (raw.density === "compact" || raw.density === "medium" || raw.density === "tall") {
      view.density = raw.density;
    }
    if (raw.widths && typeof raw.widths === "object" && !Array.isArray(raw.widths)) {
      const widths: Record<string, number> = {};
      for (const [k, v] of Object.entries(raw.widths as Record<string, unknown>)) {
        if (typeof v === "number" && Number.isFinite(v) && v >= 60 && v <= 1200) {
          widths[identifier(k)] = Math.round(v);
        }
      }
      if (Object.keys(widths).length) view.widths = widths;
    }
    if (Array.isArray(raw.order)) {
      view.order = raw.order.filter((v): v is string => typeof v === "string").map(identifier);
    }
    if (Array.isArray(raw.hidden)) {
      view.hidden = raw.hidden.filter((v): v is string => typeof v === "string").map(identifier);
    }
    if (typeof raw.coverFieldId === "string" && raw.coverFieldId) {
      view.coverFieldId = identifier(raw.coverFieldId);
    }
    if (raw.summaries && typeof raw.summaries === "object" && !Array.isArray(raw.summaries)) {
      const summaries: Record<string, DataSummaryOp> = {};
      for (const [k, v] of Object.entries(raw.summaries as Record<string, unknown>)) {
        if (typeof v === "string" && SUMMARY_OPS.has(v as DataSummaryOp)) {
          summaries[identifier(k)] = v as DataSummaryOp;
        }
      }
      if (Object.keys(summaries).length) view.summaries = summaries;
    }
    return view;
  });
}

function initialize(db: NodeSqlite.DatabaseSync, schema: Schema) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS ${schema}.dh_tables (
      id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE, fields TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS ${schema}.dh_rows (
      table_id TEXT NOT NULL REFERENCES dh_tables(id) ON DELETE CASCADE,
      id TEXT NOT NULL, data TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
      PRIMARY KEY(table_id,id)
    );
    CREATE INDEX IF NOT EXISTS ${schema}.dh_rows_created ON dh_rows(table_id,created_at DESC,id);
    CREATE TABLE IF NOT EXISTS ${schema}.dh_views (
      table_id TEXT PRIMARY KEY REFERENCES dh_tables(id) ON DELETE CASCADE,
      views TEXT NOT NULL
    );
  `);
}

function confirmation(input: Input) {
  check(input.confirm === true, "This operation requires confirm: true");
}

function checksum(payload: string) {
  return NodeCrypto.createHash("sha256").update(payload).digest("hex");
}

function writable(table: DataTable) {
  check(!table.system, "System tables are read-only");
}

function tableId(space: string, value: unknown) {
  const id = identifier(value);
  check(space !== "hub" || !systems.some((s) => s.table.id === id), "System tables are read-only");
  return id;
}

function readTables(db: NodeSqlite.DatabaseSync, schema: Schema, space: string): DataTable[] {
  const viewRows = db
    .prepare(`SELECT name FROM ${schema}.sqlite_master WHERE type='table' AND name='dh_views'`)
    .get()
    ? db.prepare(`SELECT table_id, views FROM ${schema}.dh_views`).all()
    : [];
  const viewsByTable = new Map<string, DataViewConfig[]>();
  for (const row of viewRows) {
    try {
      const parsed = JSON.parse(String(row.views));
      if (Array.isArray(parsed) && parsed.length) {
        viewsByTable.set(String(row.table_id), parsed as DataViewConfig[]);
      }
    } catch {
      // Ignore corrupt view JSON; UI falls back to default view.
    }
  }
  const tables = db
    .prepare(`SELECT * FROM ${schema}.dh_tables ORDER BY rowid`)
    .all()
    .map((row) => {
      const id = String(row.id);
      const views = viewsByTable.get(id);
      return {
        id,
        name: String(row.name),
        fields: JSON.parse(String(row.fields)),
        ...(views ? { views } : {}),
      };
    });
  if (space !== "hub") return tables;
  return [...systems.map((s) => structuredClone(s.table)), ...tables];
}

export class DataHubStore {
  private readonly dir: string;
  private readonly db: NodeSqlite.DatabaseSync;
  private readonly backups: NodeSqlite.DatabaseSync;

  constructor({ storageDir }: { storageDir: string }) {
    this.dir = NodePath.join(storageDir, "data-hub");
    NodeFS.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    check(NodeFS.lstatSync(this.dir).isDirectory(), "Invalid data directory");
    this.db = new NodeSqlite.DatabaseSync(NodePath.join(storageDir, "asset-hub.db"));
    this.db.exec(`
      PRAGMA busy_timeout = 5000;
      PRAGMA foreign_keys = ON;
      CREATE TABLE IF NOT EXISTS dh_spaces (
        id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE, file TEXT UNIQUE
      );
      INSERT OR IGNORE INTO dh_spaces(id,name) VALUES('hub','Data Hub');
      CREATE TABLE IF NOT EXISTS dh_links (
        source_space TEXT NOT NULL, source_table TEXT NOT NULL, source_row TEXT NOT NULL,
        target_space TEXT NOT NULL, target_table TEXT NOT NULL, target_row TEXT NOT NULL,
        PRIMARY KEY(source_space,source_table,source_row,target_space,target_table,target_row)
      ) WITHOUT ROWID;
      CREATE INDEX IF NOT EXISTS dh_incoming ON dh_links(target_space,target_table,target_row);
    `);
    initialize(this.db, "main");
    for (const { table, source } of systems) {
      this.db.exec(`
        CREATE TRIGGER IF NOT EXISTS dh_protect_${source} BEFORE DELETE ON ${source}
        WHEN EXISTS (SELECT 1 FROM dh_links WHERE target_space='hub' AND target_table='${table.id}' AND target_row=OLD.id)
        BEGIN SELECT RAISE(ABORT,'Record is referenced by Data Hub'); END;
      `);
    }
    const path = NodePath.join(this.dir, "backups.db");
    check(
      NodeFS.lstatSync(path, { throwIfNoEntry: false })?.isFile() ?? true,
      "Invalid backup path",
    );
    this.backups = new NodeSqlite.DatabaseSync(path);
    this.backups.exec(`
      PRAGMA busy_timeout = 5000;
      CREATE TABLE IF NOT EXISTS snapshots (
        id TEXT PRIMARY KEY, space_id TEXT NOT NULL, created_at TEXT NOT NULL,
        payload TEXT NOT NULL, checksum TEXT NOT NULL
      );
    `);
  }

  close(): void {
    if (this.backups.isOpen) this.backups.close();
    if (this.db.isOpen) this.db.close();
  }

  private space(id: string) {
    const row = this.db.prepare("SELECT name,file FROM dh_spaces WHERE id=?").get(id);
    if (!row) throw new NotFoundError("Space not found");
    return { id, name: String(row.name), file: row.file === null ? null : identifier(row.file) };
  }

  private path(file: string) {
    const path = NodePath.join(this.dir, `${identifier(file)}.db`);
    check(
      NodeFS.lstatSync(path, { throwIfNoEntry: false })?.isFile(),
      "Space database missing or invalid",
    );
    return path;
  }

  private read<T>(id: string, fn: (db: NodeSqlite.DatabaseSync) => T) {
    const { file } = this.space(id);
    if (file === null) return fn(this.db);
    const other = new NodeSqlite.DatabaseSync(this.path(file), { readOnly: true });
    try {
      return fn(other);
    } finally {
      other.close();
    }
  }

  execute(action: string, input: Input): unknown {
    object(input);
    if (action === "list_spaces") {
      const spaces = this.db
        .prepare("SELECT id,name FROM dh_spaces ORDER BY rowid")
        .all()
        .map(({ id, name }) => ({
          id,
          name,
          tables: this.read(String(id), (db) => readTables(db, "main", String(id))),
        }));
      return { spaces };
    }
    const creating = action === "create_space";
    const id = creating
      ? identifier(input.id ?? input.spaceId ?? NodeCrypto.randomUUID())
      : identifier(input.spaceId);
    const restoring = action === "restore";
    if (restoring || action === "delete_space") confirmation(input);
    const previous = creating ? null : this.space(id);
    if (action === "list_backups") {
      return {
        backups: this.backups
          .prepare(
            "SELECT id,created_at AS createdAt FROM snapshots WHERE space_id=? ORDER BY rowid DESC",
          )
          .all(id)
          .map((row) => ({ ...row })),
      };
    }
    const fresh = creating || (restoring && id !== "hub");
    const file = fresh ? NodeCrypto.randomUUID() : previous?.file;
    const schema = file ? "space" : "main";
    const db = this.db;
    let attached = false;
    let committed = false;
    const path = file && NodePath.join(this.dir, `${file}.db`);
    if (fresh && path) NodeFS.writeFileSync(path, "", { flag: "wx", mode: 0o600 });
    try {
      if (file) {
        db.prepare("ATTACH DATABASE ? AS space").run(this.path(file));
        attached = true;
      }
      db.exec(action === "query" || action === "backup" ? "BEGIN" : "BEGIN IMMEDIATE");
      if (previous) check(previous.file === this.space(id).file, "Space changed, please retry");
      if (fresh) initialize(db, schema);
      const result = this.run(action, input, id, schema, file ?? null);
      db.exec("COMMIT");
      committed = true;
      return result;
    } finally {
      if (db.isTransaction) db.exec("ROLLBACK");
      if (attached) db.exec("DETACH DATABASE space");
      if (!committed && fresh && path) NodeFS.rmSync(path, { force: true });
      if (committed && (restoring || action === "delete_space") && previous?.file) {
        NodeFS.rmSync(NodePath.join(this.dir, `${previous.file}.db`), { force: true });
        if (action === "delete_space")
          this.backups.prepare("DELETE FROM snapshots WHERE space_id=?").run(id);
      }
    }
  }

  private run(
    action: string,
    input: Input,
    space: string,
    schema: Schema,
    file: string | null,
  ): unknown {
    const db = this.db;
    if (action === "create_space" || action === "rename_space") {
      const name = label(input.name);
      if (action === "create_space") {
        db.prepare("INSERT INTO dh_spaces(id,name,file) VALUES(?,?,?)").run(space, name, file);
      } else {
        db.prepare("UPDATE dh_spaces SET name=? WHERE id=?").run(name, space);
      }
      return { space: { id: space, name, tables: readTables(db, schema, space) } };
    }
    if (action === "delete_space") {
      check(space !== "hub", "Cannot delete the default space");
      db.prepare("DELETE FROM dh_links WHERE source_space=?").run(space);
      this.guard(db.prepare("SELECT 1 FROM dh_links WHERE target_space=?").get(space));
      db.prepare("DELETE FROM dh_spaces WHERE id=?").run(space);
      return { deleted: true };
    }
    if (action === "restore") return this.restore(space, schema, file, identifier(input.backupId));
    const tables = readTables(db, schema, space);
    if (action === "backup") {
      const backupId = NodeCrypto.randomUUID();
      const payload = JSON.stringify({
        version: 1,
        id: space,
        name: this.space(space).name,
        tables: tables
          .filter((table) => !table.system)
          .map((table) => ({
            ...table,
            rows: db
              .prepare(`SELECT * FROM ${schema}.dh_rows WHERE table_id=?`)
              .all(table.id)
              .map(decodeRow),
          })),
      });
      this.backups
        .prepare("INSERT INTO snapshots VALUES(?,?,?,?,?)")
        .run(backupId, space, new Date().toISOString(), payload, checksum(payload));
      return { backupId };
    }
    if (action === "create_table") {
      const table = {
        id: tableId(space, input.id ?? input.tableId ?? NodeCrypto.randomUUID()),
        name: label(input.name),
        fields: fields(input.fields),
      };
      db.prepare(`INSERT INTO ${schema}.dh_tables VALUES(?,?,?)`).run(
        table.id,
        table.name,
        JSON.stringify(table.fields),
      );
      this.link(space, schema, table);
      return { table };
    }
    const table = tables.find((item) => item.id === identifier(input.tableId));
    if (!table) throw new NotFoundError("Table not found");
    if (action === "query") return query(db, schema, table, input);
    writable(table);
    if (action === "save_views") {
      const views = normalizeViews(input.views);
      db.exec(`
        CREATE TABLE IF NOT EXISTS ${schema}.dh_views (
          table_id TEXT PRIMARY KEY REFERENCES dh_tables(id) ON DELETE CASCADE,
          views TEXT NOT NULL
        );
      `);
      if (views.length) {
        db.prepare(`INSERT OR REPLACE INTO ${schema}.dh_views(table_id,views) VALUES(?,?)`).run(
          table.id,
          JSON.stringify(views),
        );
      } else {
        db.prepare(`DELETE FROM ${schema}.dh_views WHERE table_id=?`).run(table.id);
      }
      return { views };
    }
    if (action === "import_rows") {
      confirmation(input);
      check(
        Array.isArray(input.rows) && input.rows.length > 0 && input.rows.length <= 10000,
        "Expected 1 to 10000 rows",
      );
      const backup = this.run("backup", {}, space, schema, file) as { backupId: string };
      for (const values of input.rows) this.write("insert", space, schema, table, { values });
      return { ...backup, written: input.rows.length };
    }
    if (action === "delete_table") {
      confirmation(input);
      this.run("backup", {}, space, schema, file);
      db.prepare("DELETE FROM dh_links WHERE source_space=? AND source_table=?").run(
        space,
        table.id,
      );
      this.guard(
        db
          .prepare("SELECT 1 FROM dh_links WHERE target_space=? AND target_table=?")
          .get(space, table.id),
      );
      db.prepare(`DELETE FROM ${schema}.dh_tables WHERE id=?`).run(table.id);
      return { deleted: true };
    }
    if (action === "alter_table") return this.alter(space, schema, table, input);
    if (action === "delete") {
      const id = identifier(input.id);
      this.unlink(space, table.id, id);
      this.guard(
        db
          .prepare(
            "SELECT 1 FROM dh_links WHERE target_space=? AND target_table=? AND target_row=?",
          )
          .get(space, table.id, id),
      );
      const result = db
        .prepare(`DELETE FROM ${schema}.dh_rows WHERE table_id=? AND id=?`)
        .run(table.id, id);
      if (!result.changes) throw new NotFoundError("Row not found");
      return { deleted: true };
    }
    check(
      action === "insert" || action === "upsert" || action === "update",
      "Invalid Data Hub action",
    );
    return this.write(action, space, schema, table, input);
  }

  private guard(found: unknown) {
    if (found) throw new ConflictError("Cannot remove referenced data");
  }

  private unlink(space: string, table: string, id: string) {
    this.db
      .prepare("DELETE FROM dh_links WHERE source_space=? AND source_table=? AND source_row=?")
      .run(space, table, id);
  }

  private link(space: string, schema: Schema, table: DataTable, row?: DataRow) {
    // The empty row id represents a schema reference, even when both tables are empty.
    for (const field of table.fields) {
      const dest = target(field, space);
      if (!dest) continue;
      const value = row?.values[field.id];
      if (row && value == null) continue;
      const ids = !row ? [""] : Array.isArray(value) ? value : [value];
      const system = dest.space === "hub" && systems.find((s) => s.table.id === dest.table);
      const validate = (db: NodeSqlite.DatabaseSync, prefix: Schema) => {
        if (!row) {
          check(
            system || db.prepare(`SELECT 1 FROM ${prefix}.dh_tables WHERE id=?`).get(dest.table),
            "Invalid relation target table",
          );
        } else {
          const stmt = db.prepare(
            system
              ? `SELECT 1 FROM main.${system.source} WHERE id=?`
              : `SELECT 1 FROM ${prefix}.dh_rows WHERE table_id=? AND id=?`,
          );
          for (const id of ids) {
            check(
              system ? stmt.get(id) : stmt.get(dest.table, id),
              `Invalid reference for ${field.name}`,
            );
          }
        }
      };
      if (dest.space === space) validate(this.db, schema);
      else this.read(dest.space, (db) => validate(db, "main"));
      const insert = this.db.prepare("INSERT OR IGNORE INTO dh_links VALUES(?,?,?,?,?,?)");
      for (const id of ids) insert.run(space, table.id, row?.id ?? "", dest.space, dest.table, id);
    }
  }

  private write(action: string, space: string, schema: Schema, table: DataTable, input: Input) {
    const patch = object(input.values);
    const db = this.db;
    let id = input.id === undefined ? undefined : identifier(input.id);
    let previous: DataRow | undefined;
    if (action === "update") {
      const found = db
        .prepare(`SELECT * FROM ${schema}.dh_rows WHERE table_id=? AND id=?`)
        .get(table.id, identifier(id));
      if (!found) throw new NotFoundError("Row not found");
      previous = decodeRow(found);
    } else if (action === "upsert") {
      const key = table.fields.find((field) => field.id === input.keyFieldId);
      check(
        key && !isArrayField(key) && patch[key.id] != null && patch[key.id] !== "",
        "A scalar upsert key is required",
      );
      const value = patch[key.id];
      check(
        typeof value === "number" || typeof value === "boolean" || typeof value === "string",
        "Invalid upsert key",
      );
      const found = db
        .prepare(
          `SELECT * FROM ${schema}.dh_rows WHERE table_id=? AND json_extract(data,?)=? LIMIT 2`,
        )
        .all(table.id, `$.${key.id}`, typeof value === "boolean" ? Number(value) : value);
      check(found.length < 2, "Multiple rows match this upsert key");
      if (found[0]) {
        previous = decodeRow(found[0]);
        check(id === undefined || id === previous.id, "Upsert id conflicts with key");
        id = previous.id;
      }
    }
    const values = { ...previous?.values, ...patch };
    validateValues(table, values);
    const now = new Date().toISOString();
    const row = {
      id: id ?? NodeCrypto.randomUUID(),
      values,
      createdAt: previous?.createdAt ?? now,
      updatedAt: now,
    };
    if (previous) {
      this.unlink(space, table.id, row.id);
      db.prepare(`UPDATE ${schema}.dh_rows SET data=?,updated_at=? WHERE table_id=? AND id=?`).run(
        JSON.stringify(values),
        now,
        table.id,
        row.id,
      );
    } else {
      this.insert(schema, table, row);
    }
    this.link(space, schema, table, row);
    return { row };
  }

  private insert(schema: Schema, table: DataTable, row: DataRow) {
    this.db
      .prepare(`INSERT INTO ${schema}.dh_rows VALUES(?,?,?,?,?)`)
      .run(table.id, row.id, JSON.stringify(row.values), row.createdAt, row.updatedAt);
  }

  private alter(space: string, schema: Schema, table: DataTable, input: Input) {
    const db = this.db;
    const name = input.name === undefined ? table.name : label(input.name);
    const next = {
      ...table,
      name,
      fields: input.fields === undefined ? table.fields : fields(input.fields),
    };
    if (destructive(table.fields, next.fields)) {
      confirmation(input);
      this.run("backup", {}, space, schema, null);
    }
    db.prepare(`UPDATE ${schema}.dh_tables SET name=?,fields=? WHERE id=?`).run(
      name,
      JSON.stringify(next.fields),
      table.id,
    );
    if (input.fields !== undefined) {
      db.prepare("DELETE FROM dh_links WHERE source_space=? AND source_table=?").run(
        space,
        table.id,
      );
      this.link(space, schema, next);
      const keep = new Set(next.fields.map((f) => f.id));
      const rows = db.prepare(`SELECT * FROM ${schema}.dh_rows WHERE table_id=?`).all(table.id);
      for (const stored of rows) {
        const row = decodeRow(stored);
        for (const key of Object.keys(row.values)) if (!keep.has(key)) delete row.values[key];
        validateValues(next, row.values);
        this.link(space, schema, next, row);
        const json = JSON.stringify(row.values);
        if (json !== stored.data)
          db.prepare(
            `UPDATE ${schema}.dh_rows SET data=?,updated_at=? WHERE table_id=? AND id=?`,
          ).run(json, new Date().toISOString(), table.id, row.id);
      }
    }
    return { table: next };
  }

  private restore(space: string, schema: Schema, file: string | null, backupId: string) {
    const db = this.db;
    const stored = this.backups
      .prepare("SELECT payload,checksum FROM snapshots WHERE id=? AND space_id=?")
      .get(backupId, space);
    if (!stored) throw new NotFoundError("Backup not found");
    const payload = String(stored.payload);
    check(checksum(payload) === stored.checksum, "Invalid backup checksum");
    const snapshot = object(JSON.parse(payload));
    check(
      snapshot.version === 1 && snapshot.id === space && Array.isArray(snapshot.tables),
      "Invalid backup",
    );
    db.prepare("UPDATE dh_spaces SET name=?,file=? WHERE id=?").run(
      label(snapshot.name),
      file,
      space,
    );
    db.prepare("DELETE FROM dh_links WHERE source_space=?").run(space);
    db.exec(`DELETE FROM ${schema}.dh_tables`);
    db.exec(`
      CREATE TABLE IF NOT EXISTS ${schema}.dh_views (
        table_id TEXT PRIMARY KEY REFERENCES dh_tables(id) ON DELETE CASCADE,
        views TEXT NOT NULL
      );
    `);
    const tables = snapshot.tables.map((item: unknown) => {
      const raw = object(item);
      check(!raw.system && Array.isArray(raw.rows), "Invalid table backup");
      const table = {
        id: tableId(space, raw.id),
        name: label(raw.name),
        fields: fields(raw.fields, false),
      };
      db.prepare(`INSERT INTO ${schema}.dh_tables VALUES(?,?,?)`).run(
        table.id,
        table.name,
        JSON.stringify(table.fields),
      );
      if (raw.views !== undefined) {
        const restoredViews = normalizeViews(raw.views);
        if (restoredViews.length) {
          db.prepare(`INSERT OR REPLACE INTO ${schema}.dh_views(table_id,views) VALUES(?,?)`).run(
            table.id,
            JSON.stringify(restoredViews),
          );
        }
      }
      for (const data of raw.rows) {
        const { id, values, createdAt, updatedAt } = object(data);
        check(validDateTime(createdAt) && validDateTime(updatedAt), "Invalid row timestamp");
        const row = { id: identifier(id), values: object(values), createdAt, updatedAt };
        validateValues(table, row.values);
        this.insert(schema, table, row);
      }
      return table;
    });
    // Resolve cycles only after all restored rows exist.
    for (const table of tables) {
      this.link(space, schema, table);
      for (const row of db
        .prepare(`SELECT * FROM ${schema}.dh_rows WHERE table_id=?`)
        .iterate(table.id)) {
        this.link(space, schema, table, decodeRow(row));
      }
    }
    const incoming = db
      .prepare(
        "SELECT target_table,target_row FROM dh_links WHERE target_space=? AND source_space<>?",
      )
      .iterate(space, space);
    for (const { target_table: table, target_row: row } of incoming) {
      if (space === "hub" && systems.some((s) => s.table.id === table)) continue;
      check(typeof table === "string" && typeof row === "string", "Invalid link");
      const exists = row
        ? db.prepare(`SELECT 1 FROM ${schema}.dh_rows WHERE table_id=? AND id=?`).get(table, row)
        : db.prepare(`SELECT 1 FROM ${schema}.dh_tables WHERE id=?`).get(table);
      this.guard(!exists);
    }
    return { space: { id: space, name: snapshot.name, tables: readTables(db, schema, space) } };
  }
}
