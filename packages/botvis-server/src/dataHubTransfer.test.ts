// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";
import { describe, expect, it } from "vite-plus/test";
import { executeTransfer } from "./dataHubTransfer.ts";

type Input = Record<string, unknown>;
const source = { spaceId: "a", tableId: "items" };
const target = { spaceId: "b", tableId: "items" };
const keyed = { source, target, mapping: { code: "sku", amount: "amount" }, keyFieldId: "sku" };

function fixture() {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "data-transfer-"));
  const db = new NodeSqlite.DatabaseSync(NodePath.join(dir, "test.sqlite"));
  db.exec("CREATE TABLE items (space TEXT, id TEXT, payload TEXT, PRIMARY KEY(space,id))");
  const writes: string[] = [];
  function put(space: string, id: string, values: Input) {
    db.prepare("INSERT INTO items VALUES(?,?,?)").run(space, id, JSON.stringify(values));
  }
  function read(space: string) {
    return db
      .prepare("SELECT id,payload FROM items WHERE space=? ORDER BY rowid")
      .all(space)
      .map((r) => ({ id: String(r.id), values: JSON.parse(String(r.payload)) as Input }));
  }
  const spaces = ["a", "b", "hub"].map((id) => ({
    id,
    tables: [
      {
        id: "items",
        system: id === "hub",
        fields: [
          { id: id === "a" ? "code" : "sku", type: "text", required: true },
          { id: "amount", type: "number" },
          { id: "category", type: "select", options: ["A", "B"] },
        ],
      },
    ],
  }));
  function execute(action: string, input: Input) {
    const space = String(input.spaceId);
    if (action === "list_spaces") return { spaces };
    if (action === "query") {
      const rows = read(space);
      const offset = Number(input.offset);
      return {
        total: rows.length,
        rows: rows.slice(offset, offset + Math.min(2, Number(input.limit))),
      };
    }
    writes.push(`${space}:${action}`);
    if (action === "backup") return { backupId: "snapshot" };
    const id = String(input.id ?? `new-${read(space).length}`);
    if (action === "insert") put(space, id, input.values as Input);
    else if (action === "update") {
      const existing = read(space).find((r) => r.id === id);
      db.prepare("UPDATE items SET payload=? WHERE space=? AND id=?").run(
        JSON.stringify({ ...existing?.values, ...(input.values as Input) }),
        space,
        id,
      );
    } else throw new Error(`Unexpected action: ${action}`);
    return { row: read(space).find((r) => r.id === id) };
  }
  return {
    put,
    read,
    writes,
    execute,
    run: (action: string, input: Input) => executeTransfer(action, input, execute),
    [Symbol.dispose]() {
      db.close();
      NodeFS.rmSync(dir, { recursive: true, force: true });
    },
  };
}

describe("Data Hub transfers", () => {
  it("paginates many-to-many joins and excludes absent keys", () => {
    using f = fixture();
    for (const id of ["1", "2", "3"]) {
      f.put("a", id, { code: "x" });
      f.put("b", id, { sku: "x" });
    }
    expect(
      f.run("aggregate", {
        source,
        target,
        join: { leftFieldId: "code", rightFieldId: "sku" },
        metric: "count",
        groupBy: "code",
      }),
    ).toMatchObject({ rows: [{ group: "x", value: 9 }] });
    f.put("a", "4", {});
    f.put("b", "4", {});
    expect(
      f.run("cross_query", {
        source,
        target,
        join: { leftFieldId: "code", rightFieldId: "sku" },
        offset: 5,
        limit: 2,
      }),
    ).toMatchObject({
      total: 9,
      nextOffset: 7,
      rows: [
        { left: { id: "2" }, right: { id: "3" } },
        { left: { id: "3" }, right: { id: "1" } },
      ],
    });
    expect(
      f.run("compare", { source, target, join: { leftFieldId: "code", rightFieldId: "sku" } }),
    ).toMatchObject({ counts: { conflict: 3 } });
    expect(f.writes).toEqual([]);
  });

  it("aggregates across core pages with nulls, zeroes and negative numbers", () => {
    using f = fixture();
    for (const [i, amount] of [-9, 0, 3, null].entries())
      f.put("a", String(i), { category: "A", amount });
    f.put("a", "5", { category: "B" });
    for (const [metric, value] of Object.entries({ avg: -2, count: 3, sum: -6, min: -9, max: 3 })) {
      expect(
        f.run("aggregate", { source, fieldId: "amount", groupBy: "category", metric, limit: 1 }),
      ).toMatchObject({ total: 2, nextOffset: 1, rows: [{ group: "A", value, count: 3 }] });
    }
    expect(f.run("aggregate", { source })).toMatchObject({ rows: [{ value: 5 }] });
    expect(() => f.run("aggregate", { source, metric: "sum", fieldId: "category" })).toThrow(
      "numeric",
    );
  });

  it("compares by mapped key and updates only mapped fields after backup", () => {
    using f = fixture();
    f.put("a", "1", { code: "K", amount: 2 });
    f.put("a", "2", { code: "Y", amount: 1 });
    f.put("b", "3", { sku: "K", amount: 0, category: "A" });
    f.put("b", "4", { sku: "Z" });
    expect(f.run("compare", keyed)).toMatchObject({
      counts: { changed: 1, sourceOnly: 1, targetOnly: 1 },
      rows: [{ fields: ["amount"] }, { status: "sourceOnly" }, { status: "targetOnly" }],
    });
    expect(f.run("copy", { ...keyed, confirm: true })).toMatchObject({
      written: 0,
      counts: { conflict: 1 },
    });
    const { planId } = f.run("merge", keyed) as { planId: string };
    expect(planId).toBeTruthy();
    expect(() => f.run("merge", { ...keyed, planId: "stale", confirm: true })).toThrow(/preview/i);
    expect(f.run("merge", keyed)).toMatchObject({
      preview: true,
      counts: { insert: 1, update: 1 },
    });
    expect(f.writes).toEqual([]);
    expect(f.run("merge", { ...keyed, confirm: true })).toMatchObject({
      written: 2,
      backupId: "snapshot",
    });
    expect(f.read("b")[0]?.values).toEqual({ sku: "K", amount: 2, category: "A" });
    expect(f.run("merge", { ...keyed, confirm: true })).toMatchObject({
      written: 0,
      counts: { unchanged: 2 },
    });
    expect(f.writes).toEqual(["b:backup", "b:update", "b:insert"]);
  });

  it("retains the source and resumes an interrupted migration even after an acknowledged write is lost", () => {
    using f = fixture();
    for (const code of ["one", "two", "three"]) f.put("a", code, { code });
    const before = f.read("a");
    const input = { ...keyed, confirm: true };
    const interrupted = executeTransfer("migrate", input, (action, args) => {
      const response = f.execute(action, args);
      if (action === "insert" && (args.values as Input).sku === "two")
        throw new Error("interrupted");
      return response;
    });
    expect(interrupted).toMatchObject({
      written: 1,
      resumeOffset: 1,
      error: "interrupted",
      backupId: "snapshot",
    });
    expect(f.run("migrate", { ...input, offset: 1 })).toMatchObject({
      written: 1,
      counts: { unchanged: 1 },
    });
    expect(f.read("b").map((r) => r.values.sku)).toEqual(["one", "two", "three"]);
    expect(f.read("a")).toEqual(before);
  });

  it("uses stable row ids without a key and backs up only pages with work", () => {
    using f = fixture();
    f.put("a", "one", { code: "K" });
    f.put("a", "two", { code: "K" });
    const input = { source, target, mapping: { code: "sku" }, confirm: true, limit: 1 };
    expect(f.run("copy", input)).toMatchObject({ written: 1, nextOffset: 1 });
    expect(f.run("copy", input)).toMatchObject({ written: 0 });
    expect(f.run("copy", { ...input, offset: 1 })).toMatchObject({ written: 1, nextOffset: null });
    expect(f.read("b").map((r) => r.id)).toEqual(["one", "two"]);
    expect(f.writes).toEqual(["b:backup", "b:insert", "b:backup", "b:insert"]);
  });

  it("preflights the entire page, finds duplicates beyond it and never writes during validation", () => {
    using f = fixture();
    f.put("a", "1", { code: "K" });
    f.put("a", "2", { code: "X", category: "C", amount: "1" });
    f.put("a", "3", { code: "X" });
    f.put("a", "4", {});
    expect(f.run("validate", { source, confirm: true })).toMatchObject({
      valid: false,
      rows: [
        { issues: [] },
        { issues: ["invalid:amount", "invalid:category"] },
        { issues: [] },
        { issues: ["invalid:code"] },
      ],
    });
    expect(f.run("merge", { ...keyed, confirm: true, limit: 2 })).toMatchObject({
      written: 0,
      resumeOffset: 0,
      rows: [{ status: "insert" }, { issues: ["duplicate_source_key", "invalid:amount"] }],
    });
    expect(() =>
      f.run("copy", { ...keyed, target: { ...target, spaceId: "hub" }, confirm: true }),
    ).toThrow("writable");
    expect(() => f.run("merge", { ...keyed, mapping: { code: "sku", amount: "sku" } })).toThrow(
      "Duplicate",
    );
    expect(f.writes).toEqual([]);
  });

  it("fails closed on invalid pagination, excessive scans, stalled queries and failed backups", () => {
    using f = fixture();
    f.put("a", "1", { code: "K" });
    expect(() => f.run("aggregate", { source, limit: 501 })).toThrow("integer");
    for (const total of [1, 10001]) {
      expect(() =>
        executeTransfer("aggregate", { source }, (action, args) =>
          action === "query" ? { total, rows: [] } : f.execute(action, args),
        ),
      ).toThrow(/Inconsistent|10000/);
    }
    expect(() =>
      executeTransfer("copy", { ...keyed, confirm: true }, (action, args) => {
        if (action === "backup") throw new Error("backup failed");
        return f.execute(action, args);
      }),
    ).toThrow("backup failed");
    expect(f.writes).toEqual([]);
  });
});
