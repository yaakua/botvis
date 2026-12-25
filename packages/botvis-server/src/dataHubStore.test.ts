// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";
import { LocalAssetHubStore } from "@botvis/execution";
import { describe, expect, it } from "vite-plus/test";
import { DataHubStore } from "./dataHubStore.ts";

function fixture() {
  const storageDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "botvis-data-hub-"));
  const assets = new LocalAssetHubStore(storageDir);
  let store = new DataHubStore({ storageDir });
  return {
    storageDir,
    assets,
    run: (action: string, input: Record<string, unknown> = {}) => store.execute(action, input),
    reopen() {
      store.close();
      store = new DataHubStore({ storageDir });
    },
    [Symbol.dispose]() {
      store.close();
      assets.close();
      NodeFS.rmSync(storageDir, { recursive: true, force: true });
    },
  };
}

const hub = { spaceId: "hub" };
const work = { spaceId: "work" };
const items = { ...work, tableId: "items" };
const links = { ...hub, tableId: "links" };
const title = { id: "title", name: "Title", type: "text", required: true };

describe("DataHubStore", () => {
  it("persists stable ids and merges updates and unambiguous upserts across restarts", () => {
    using f = fixture();
    const { run } = f;
    run("create_space", { id: "work", name: "Work" });
    const { table } = run("create_table", {
      ...work,
      id: "items",
      name: "Items",
      fields: [title, { type: "number", name: "Rank" }],
    }) as { table: { fields: { id: string }[] } };
    const rank = table.fields[1]!.id;
    const key = { ...items, keyFieldId: "title" };
    run("upsert", { ...key, id: "first", values: { title: "Alpha", [rank]: 1 } });
    f.reopen();
    expect(run("upsert", { ...key, values: { title: "Alpha", [rank]: 2 } })).toMatchObject({
      row: { id: "first", values: { title: "Alpha", [rank]: 2 } },
    });
    run("update", { ...items, id: "first", values: { [rank]: 3 } });
    run("rename_space", { ...work, name: "New name" });
    run("alter_table", {
      ...items,
      name: "Tasks",
      fields: [{ ...title, name: "Task" }, table.fields[1]],
    });
    expect(run("list_spaces")).toMatchObject({
      spaces: [
        { id: "hub" },
        { name: "New name", tables: [{ name: "Tasks", fields: [{ id: "title" }, { id: rank }] }] },
      ],
    });
    expect(run("query", items)).toMatchObject({
      total: 1,
      rows: [{ id: "first", values: { title: "Alpha", [rank]: 3 } }],
    });
    run("insert", { ...items, values: { title: "Alpha" } });
    expect(() => run("upsert", { ...key, values: { title: "Alpha" } })).toThrow(/multiple/i);
    expect(() => run("upsert", { ...items, values: { title: "Beta" } })).toThrow();
    expect(() => run("update", { ...items, values: { title: "Beta" } })).toThrow();
    expect(() => run("insert", { ...items, id: "first", values: { title: "Beta" } })).toThrow();
    expect(() => run("alter_table", { ...items, fields: [title] })).toThrow(/confirm/i);
    expect(() =>
      run("alter_table", { ...items, fields: [title, { ...title, id: "other" }], confirm: true }),
    ).toThrow();
    expect(run("query", items)).toMatchObject({
      rows: expect.arrayContaining([
        expect.objectContaining({ values: { title: "Alpha", [rank]: 3 } }),
      ]),
    });
    run("alter_table", { ...items, fields: [title], confirm: true });
    expect(JSON.stringify(run("query", items))).not.toContain(rank);
    expect(() => run("delete_table", items)).toThrow(/confirm/i);
    run("delete_table", { ...items, confirm: true });
    expect(() => run("delete_space", work)).toThrow(/confirm/i);
    run("delete_space", { ...work, confirm: true });
    f.reopen();
    expect(run("list_spaces")).toMatchObject({ spaces: [{ id: "hub" }] });
  });

  it("validates typed fields and applies filters, literal search, numeric order and pagination", () => {
    using f = fixture();
    const { run } = f;
    const fields = [
      title,
      ...["longText", "boolean", "number", "date", "datetime", "url"].map((type) => ({
        id: type,
        name: type,
        type,
      })),
      ...["select", "multiSelect"].map((type) => ({
        id: type,
        name: type,
        type,
        options: ["red", "green"],
      })),
    ];
    run("create_table", { ...hub, id: "links", name: "Links", fields });
    for (const bad of [
      { title: " " },
      { longText: {} },
      { date: "2025-02-29" },
      { datetime: "yesterday" },
      { url: "javascript:alert(1)" },
      { boolean: 1 },
      { number: "2" },
      { number: Infinity },
      { select: "blue" },
      { multiSelect: ["blue"] },
      { multiSelect: "green" },
      { unknown: 1 },
    ]) {
      expect(() => run("insert", { ...links, values: { title: "ok", ...bad } })).toThrow();
    }
    for (const number of [2, 10, 20, 0]) {
      run("insert", {
        ...links,
        values: {
          title: "50%_Off",
          number,
          boolean: number > 0,
          url: "https://example.com",
          date: "2024-02-29",
          datetime: "2024-02-29T12:00:00Z",
          select: "red",
          multiSelect: ["green"],
        },
      });
    }
    const query = {
      ...links,
      search: "%_off",
      filters: [
        { fieldId: "multiSelect", op: "contains", value: "green" },
        { fieldId: "title", op: "contains", value: "OFF" },
        { fieldId: "boolean", op: "eq", value: true },
        { fieldId: "number", op: "gt", value: 1 },
        { fieldId: "number", op: "lt", value: 20 },
      ],
      sort: { fieldId: "number", direction: "desc" },
      limit: 1,
    };
    expect(run("query", query)).toMatchObject({ total: 2, rows: [{ values: { number: 10 } }] });
    expect(run("query", { ...query, offset: 1 })).toMatchObject({
      total: 2,
      rows: [{ values: { number: 2 } }],
    });
    expect(run("query", { ...query, offset: 2 })).toEqual({ total: 2, rows: [] });
    expect(run("query", { ...links, search: "%off" })).toEqual({ total: 0, rows: [] });
  });

  it("guards incoming links on delete and restore, including cross-space and self references", () => {
    using f = fixture();
    const { run } = f;
    run("create_space", { id: "work", name: "Work" });
    const relation = { id: "parent", name: "Parent", type: "relation", targetTableId: "items" };
    run("create_table", { ...work, id: "items", name: "Items", fields: [title, relation] });
    const empty = run("backup", work) as { backupId: string };
    run("insert", { ...items, id: "one", values: { title: "one" } });
    run("insert", { ...items, id: "two", values: { title: "two", parent: "one" } });
    run("update", { ...items, id: "one", values: { parent: "two" } });
    const cycle = run("backup", work) as { backupId: string };
    run("create_table", {
      ...hub,
      id: "links",
      name: "Links",
      fields: [title, { ...relation, targetSpaceId: "work" }],
    });
    expect(() =>
      run("insert", { ...links, values: { title: "bad", parent: "missing" } }),
    ).toThrow();
    run("insert", { ...links, id: "external", values: { title: "ok", parent: "one" } });
    f.reopen();
    expect(() => run("delete", { ...items, id: "one" })).toThrow(/referenc/i);
    expect(() => run("restore", { ...work, ...empty, confirm: true })).toThrow(/referenc/i);
    expect(run("query", items)).toMatchObject({ total: 2 });
    run("restore", { ...work, ...cycle, confirm: true });
    run("delete", { ...links, id: "external" });
    expect(() => run("delete", { ...items, id: "one" })).toThrow(/referenc/i);
    expect(() => run("delete_table", { ...items, confirm: true })).toThrow(/referenc/i);
    expect(() => run("delete_space", { ...work, confirm: true })).toThrow(/referenc/i);
    run("delete_table", { ...links, confirm: true });
    run("delete_space", { ...work, confirm: true });
    run("create_space", { id: "work", name: "New" });
    expect(run("list_backups", work)).toEqual({ backups: [] });
  });

  it("reads the live system projections, protects linked media and restores only user data", () => {
    using f = fixture();
    const { assets, run } = f;
    const project = assets.createProject({ name: "Brand" });
    const asset = assets.saveAsset({
      project_id: project.id,
      title: "Cover",
      content_text: "original",
    });
    const pkg = assets.createPackage({ project_id: project.id, title: "Story", platform: "x" });
    const post = assets.createPublishRecord({ package_id: pkg.id, account_handle: "brand" });
    for (const [tableId, id] of Object.entries({
      projects: project.id,
      assets: asset.id,
      packages: pkg.id,
      publish_records: post.id,
    })) {
      const input = { ...hub, tableId, id, confirm: true };
      expect(run("query", input)).toMatchObject({ total: 1, rows: [{ id }] });
      for (const action of [
        "insert",
        "update",
        "upsert",
        "delete",
        "alter_table",
        "delete_table",
      ]) {
        expect(() => run(action, input)).toThrow(/read.only/i);
      }
      expect(() =>
        run("create_table", { ...hub, id: tableId, name: "Conflict", fields: [title] }),
      ).toThrow();
    }
    run("create_space", { id: "work", name: "Work" });
    const refs = ["asset", "assets", "package", "project"].map((type) => ({
      type,
      id: type,
      name: type,
    }));
    run("create_table", { ...work, id: "items", name: "Items", fields: refs });
    const values = { asset: asset.id, assets: [asset.id], package: pkg.id, project: project.id };
    for (const field of refs) {
      expect(() =>
        run("insert", {
          ...items,
          values: { ...values, [field.id]: field.id === "assets" ? ["missing"] : "missing" },
        }),
      ).toThrow();
    }
    run("insert", { ...items, id: "use", values });
    expect(() => assets.deleteProject(project.id)).toThrow(/referenc/i);
    expect(() => assets.deleteAsset(asset.id)).toThrow(/referenc/i);
    expect(() => assets.deletePackage(pkg.id)).toThrow(/referenc/i);
    const linked = run("backup", work) as { backupId: string };
    run("create_table", { ...hub, id: "links", name: "Links", fields: [title] });
    run("insert", { ...links, id: "first", values: { title: "original" } });
    const backup = run("backup", hub) as { backupId: string };
    run("update", { ...links, id: "first", values: { title: "changed" } });
    assets.updateAsset(asset.id, { title: "Updated" });
    f.reopen();
    expect(run("list_backups", hub)).toMatchObject({ backups: [{ id: backup.backupId }] });
    expect(() => run("restore", { ...hub, ...backup })).toThrow(/confirm/i);
    expect(() => run("restore", { ...hub, ...linked, confirm: true })).toThrow();
    run("restore", { ...hub, ...backup, confirm: true });
    expect(run("query", links)).toMatchObject({ rows: [{ values: { title: "original" } }] });
    expect(run("query", { ...hub, tableId: "assets" })).toMatchObject({
      rows: [{ values: { title: "Updated" } }],
    });
    expect(NodeFS.readFileSync(assets.resolveMediaFilePath(asset.r2_key)!, "utf8")).toBe(
      "original",
    );
    run("delete", { ...items, id: "use" });
    expect(assets.deleteAsset(asset.id)).toBe(true);
    expect(() => run("restore", { ...work, ...linked, confirm: true })).toThrow();
    expect(run("query", items)).toEqual({ total: 0, rows: [] });
  });

  it("rejects malformed schemas, unsafe identifiers, query fragments and damaged backups", () => {
    using f = fixture();
    const { run } = f;
    for (const id of [
      "../other",
      "a/b",
      "__proto__",
      "constructor",
      "x'); DROP TABLE ah_projects;--",
    ]) {
      expect(() => run("create_space", { id, name: "Bad" })).toThrow();
      expect(() =>
        run("create_table", { ...hub, name: "Bad", fields: [{ ...title, id }] }),
      ).toThrow();
      expect(() => run("restore", { ...hub, backupId: id, confirm: true })).toThrow();
    }
    for (const fields of [
      [title, title],
      [{ ...title, type: "sql" }],
      [{ ...title, type: "relation", targetTableId: "missing" }],
    ]) {
      expect(() => run("create_table", { ...hub, name: "Bad", fields })).toThrow();
    }
    expect(() => run("delete_space", { ...hub, confirm: true })).toThrow();
    run("create_table", { ...hub, id: "links", name: "Links", fields: [title] });
    const injection = "desc; DROP TABLE ah_assets;--";
    expect(() =>
      run("query", { ...links, sort: { fieldId: "title", direction: injection } }),
    ).toThrow();
    expect(() =>
      run("query", { ...links, filters: [{ fieldId: injection, op: "eq", value: 1 }] }),
    ).toThrow();
    const backup = run("backup", hub) as { backupId: string };
    run("insert", { ...links, values: { title: injection } });
    const archive = new NodeSqlite.DatabaseSync(
      NodePath.join(f.storageDir, "data-hub", "backups.db"),
    );
    try {
      archive.prepare("UPDATE snapshots SET payload = ? WHERE id = ?").run("{}", backup.backupId);
    } finally {
      archive.close();
    }
    expect(() => run("restore", { ...hub, ...backup, confirm: true })).toThrow(/backup/i);
    expect(run("query", { ...links, search: injection })).toMatchObject({ total: 1 });
    expect(run("query", { ...hub, tableId: "assets" })).toMatchObject({ total: 0 });
  });

  it("persists table views across restarts and preserves them through backup and restore", () => {
    using f = fixture();
    const { run } = f;
    run("create_space", { id: "work", name: "Work" });
    run("create_table", {
      ...work,
      id: "items",
      name: "Items",
      fields: [
        title,
        { id: "status", name: "Status", type: "select", options: ["Todo", "Done"] },
        { id: "amount", name: "Amount", type: "number" },
      ],
    });
    const views = [
      {
        id: "v_grid",
        name: "All Items",
        type: "grid",
        groupBy: "status",
        density: "tall",
        widths: { title: 260 },
        summaries: { amount: "sum" },
      },
      {
        id: "v_board",
        name: "Board",
        type: "kanban",
        groupBy: "status",
        filters: [{ fieldId: "status", op: "eq", value: "Todo" }],
      },
    ];
    expect(run("save_views", { ...items, views })).toEqual({ views });
    f.reopen();
    expect(run("list_spaces")).toMatchObject({
      spaces: [{ id: "hub" }, { id: "work", tables: [{ id: "items", views }] }],
    });
    const backup = run("backup", work) as { backupId: string };
    run("save_views", { ...items, views: [] });
    run("restore", { ...work, ...backup, confirm: true });
    expect(run("list_spaces")).toMatchObject({
      spaces: [{ id: "hub" }, { id: "work", tables: [{ id: "items", views }] }],
    });
    expect(() =>
      run("save_views", { ...items, views: [{ id: "v1", name: "Bad", type: "sql" }] }),
    ).toThrow();
    expect(() => run("save_views", { ...hub, tableId: "assets", views })).toThrow(/read-only/i);
  });
});
