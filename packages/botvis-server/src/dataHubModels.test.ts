import { describe, expect, it } from "vite-plus/test";
import { applyDataModels } from "./dataHubModels.ts";

const title = { id: "title", name: "Title", type: "text" };
const notes = { id: "notes", name: "Notes", fields: [title] };
const botId = "bot-1";
const existing = { spaceId: "hub", tableId: "custom" };

type Table = { id: string; name: string; fields: unknown[]; system?: boolean };

function hub(tables: Table[] = [], total = 0) {
  const spaces = [{ id: "hub", name: "Home", tables }];
  const writes: Array<{ action: string; input: Record<string, unknown> }> = [];
  function execute(action: string, input: Record<string, unknown>) {
    if (action === "list_spaces") return { spaces: structuredClone(spaces) };
    if (action === "query") return { rows: [], total };
    writes.push({ action, input });
    if (action === "create_space") {
      const space = { id: `space-${spaces.length}`, name: String(input.name), tables: [] };
      spaces.push(space);
      return { space };
    }
    const space = spaces.find((item) => item.id === input.spaceId)!;
    if (action === "create_table") {
      const table = {
        id: String(input.id),
        name: String(input.name),
        fields: input.fields as unknown[],
      };
      space.tables.push(table);
      return { table };
    }
    const table = space.tables.find((item) => item.id === input.tableId);
    if (!table) throw new Error("Missing table");
    if (action === "alter_table") {
      table.fields = input.fields as unknown[];
      return { table };
    }
    if (action === "set_grant") return {};
    throw new Error(`Unexpected action ${action}`);
  }
  return { execute, writes, spaces };
}

describe("applyDataModels", () => {
  it("previews by default, creates shared spaces once and reuses confirmed bindings", () => {
    const { execute, writes, spaces } = hub();
    const archive = { newSpaceName: "Archive" };
    const input = {
      botId,
      models: [
        notes,
        { ...notes, id: "drafts", name: "Drafts", access: "write" },
        { ...notes, id: "posts", name: "Posts" },
      ],
      bindings: { drafts: archive, posts: archive },
    };
    const preview = applyDataModels(input, execute);
    expect(preview.preview).toBe(true);
    expect(preview.plan.map((step) => step.action)).toEqual([
      "create_table",
      "create_table",
      "create_table",
    ]);
    expect(writes).toEqual([]);
    const result = applyDataModels(
      { ...input, bindings: preview.bindings, confirm: true },
      execute,
    );
    expect(result.preview).toBe(false);
    expect(spaces.map((space) => space.tables.map((table) => table.id))).toEqual([
      ["notes"],
      ["drafts", "posts"],
    ]);
    expect(result.bindings.drafts).toEqual({
      spaceId: "space-1",
      tableId: "drafts",
      fieldMap: { title: "title" },
    });
    expect(writes.filter(({ action }) => action === "set_grant").map(({ input }) => input)).toEqual(
      [
        { botId, spaceId: "hub", tableId: "notes", access: "read" },
        { botId, spaceId: "space-1", tableId: "drafts", access: "write" },
        { botId, spaceId: "space-1", tableId: "posts", access: "read" },
      ],
    );
    const repeat = applyDataModels({ ...input, bindings: result.bindings, confirm: true }, execute);
    expect(repeat.bindings).toEqual(result.bindings);
    expect(repeat.plan.map((step) => step.action)).toEqual(["bind", "bind", "bind"]);
    expect(writes.filter(({ action }) => action === "create_table")).toHaveLength(3);
  });

  it("preserves mapped names, custom fields, choices and order across additive upgrades", () => {
    const customTitle = { ...title, id: "label", name: "My title" };
    const owner = { id: "owner", name: "Owner", type: "text" };
    const status = { id: "status", name: "State", type: "select", options: ["draft", "custom"] };
    const summary = { id: "summary", name: "Summary", type: "longText" };
    const table = { id: "custom", name: "My table", fields: [owner, customTitle, status] };
    const { execute, writes } = hub([table], 3);
    const input = {
      botId,
      models: [
        {
          ...notes,
          version: 2,
          fields: [title, { ...status, options: ["done", "draft"] }, summary],
        },
      ],
      bindings: { notes: { ...existing, fieldMap: { title: "label" } } },
    };
    const preview = applyDataModels(input, execute);
    expect(preview.plan[0]).toMatchObject({
      version: 2,
      action: "alter_table",
      additions: [summary],
    });
    expect(writes).toEqual([]);
    const result = applyDataModels({ ...input, confirm: true }, execute);
    expect(writes.map(({ action }) => action)).toEqual(["alter_table", "set_grant"]);
    expect(writes[0]?.input).toEqual({
      ...existing,
      fields: [owner, customTitle, { ...status, options: ["draft", "custom", "done"] }, summary],
    });
    expect(result.bindings.notes).toEqual({
      ...existing,
      fieldMap: { title: "label", status: "status", summary: "summary" },
    });
    expect(applyDataModels({ ...input, bindings: result.bindings }, execute).plan[0]?.action).toBe(
      "bind",
    );
  });

  it.each([
    { ...title, type: "number" },
    { ...title, required: true },
    { ...title, id: "other" },
    { ...title, id: "new", name: "New", required: true },
    { id: "ref", name: "Ref", type: "relation", targetTableId: "another" },
  ])("checks the whole batch before writing for an incompatible field $id", (item) => {
    const { execute, writes } = hub(
      [
        {
          id: "custom",
          name: "Mine",
          fields: [title, { id: "ref", name: "Ref", type: "relation", targetTableId: "original" }],
        },
      ],
      1,
    );
    expect(() =>
      applyDataModels(
        {
          botId,
          confirm: true,
          models: [notes, { id: "second", name: "Second", fields: [item] }],
          bindings: { second: existing },
        },
        execute,
      ),
    ).toThrow();
    expect(writes).toEqual([]);
  });

  it("only binds system tables explicitly for read access to existing fields", () => {
    const { execute, writes } = hub([
      { id: "assets", name: "Assets", system: true, fields: [title] },
    ]);
    const input = {
      botId,
      confirm: true,
      bindings: { notes: { spaceId: "hub", tableId: "assets" } },
    };
    for (const spec of [
      { ...notes, access: "write" },
      { ...notes, fields: [{ ...title, id: "new", name: "New" }] },
    ]) {
      expect(() => applyDataModels({ ...input, models: [spec] }, execute)).toThrow(/System table/);
    }
    expect(writes).toEqual([]);
    applyDataModels({ ...input, models: [notes] }, execute);
    expect(writes).toEqual([
      { action: "set_grant", input: { botId, spaceId: "hub", tableId: "assets", access: "read" } },
    ]);
  });

  it("validates relation targets including tables declared in the same batch", () => {
    const { execute, writes } = hub();
    const linked = {
      id: "links",
      name: "Links",
      fields: [{ id: "note", name: "Note", type: "relation", targetTableId: "notes" }],
    };
    expect(() => applyDataModels({ botId, models: [linked], confirm: true }, execute)).toThrow(
      /relation target/,
    );
    expect(
      applyDataModels({ botId, models: [linked, notes], bindings: undefined }, execute).preview,
    ).toBe(true);
    expect(writes).toEqual([]);
  });

  it("defers all grants until every table operation has succeeded", () => {
    const { execute, writes } = hub();
    const models = [notes, { ...notes, id: "posts", name: "Posts" }];
    expect(() =>
      applyDataModels({ botId, models, confirm: true }, (action, args) => {
        if (action === "create_table" && args.id === "posts") throw new Error("Storage failure");
        return execute(action, args);
      }),
    ).toThrow("Storage failure");
    expect(writes.map(({ action }) => action)).toEqual(["create_table"]);
    const result = applyDataModels({ botId, models, confirm: true }, execute);
    expect(result.plan.map((step) => step.action)).toEqual(["bind", "create_table"]);
  });

  it("rejects a missing mapped column without creating a substitute", () => {
    const { execute, writes } = hub([{ id: "custom", name: "My notes", fields: [title] }]);
    expect(() =>
      applyDataModels(
        {
          botId,
          models: [notes],
          confirm: true,
          bindings: { notes: { ...existing, fieldMap: { title: "typo" } } },
        },
        execute,
      ),
    ).toThrow(/Unknown mapped field/);
    expect(writes).toEqual([]);
  });

  it.each([
    { models: [notes, notes] },
    { models: [{ ...notes, sql: "custom" }] },
    { models: [{ ...notes, version: 0 }] },
    { models: [{ ...notes, access: "admin" }] },
    { models: [{ ...notes, fields: [title, title] }] },
    { models: [{ ...notes, fields: [{ ...title, type: "unknown" }] }] },
    { models: [{ ...notes, fields: [{ ...title, type: "relation" }] }] },
    { bindings: { typo: existing } },
    { bindings: { notes: existing } },
    { bindings: { notes: { spaceId: "missing" } } },
    { bindings: { notes: { spaceId: "hub", newSpaceName: "Another" } } },
    { bindings: { notes: { spaceId: "hub", fieldMap: { typo: "id" } } } },
    { bindings: { notes: { newSpaceName: "Home" } } },
  ])("rejects invalid input %# without writes", (invalid) => {
    const { execute, writes } = hub();
    expect(() =>
      applyDataModels({ botId, models: [notes], confirm: true, ...invalid }, execute),
    ).toThrow();
    expect(writes).toEqual([]);
  });
});
