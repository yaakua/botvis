import type { DataField, DataTable } from "@botvis/contracts";
import { describe, expect, it } from "vite-plus/test";
import {
  localDateTime,
  needsConfirmation,
  normalizeFields,
  recordPatch,
  relationTarget,
} from "./DataHubTables.logic.ts";

describe("Data Hub record editor", () => {
  it("keeps false, zero and array values, clears blank fields and omits untouched columns", () => {
    const fields: DataField[] = [
      { id: "price", name: "Price", type: "number" },
      { id: "ok", name: "OK", type: "boolean" },
      { id: "note", name: "Note", type: "longText" },
      { id: "files", name: "Files", type: "assets" },
      { id: "project", name: "Project", type: "project" },
      { id: "missing", name: "Missing", type: "text" },
    ];
    expect(
      recordPatch(fields, {
        price: "0",
        ok: "false",
        note: "",
        files: ["a", "b"],
        project: "p",
        stale: "x",
      }),
    ).toEqual({
      price: 0,
      ok: false,
      note: null,
      files: ["a", "b"],
      project: "p",
    });
    expect(recordPatch(fields, { price: "", files: [] })).toEqual({ price: null, files: [] });
  });
  it("round trips an instant through the local datetime input", () => {
    const date = "2026-01-12T10:20:30.123Z";
    expect(
      recordPatch([{ id: "d", name: "When", type: "datetime" }], { d: localDateTime(date) }),
    ).toEqual({ d: date });
  });
  it("resolves built-ins in hub, local relations in the current space and explicit cross-space targets", () => {
    const base = { id: "x", name: "X" };
    expect(relationTarget({ ...base, type: "package" }, "work")).toEqual({
      spaceId: "hub",
      tableId: "packages",
    });
    const field: DataField = { ...base, type: "relation", targetTableId: "orders" };
    expect(relationTarget(field, "work")).toEqual({ spaceId: "work", tableId: "orders" });
    expect(relationTarget({ ...field, targetSpaceId: "store" }, "work")).toEqual({
      spaceId: "store",
      tableId: "orders",
    });
  });
});

describe("Data Hub schema changes", () => {
  const choice: DataField = { id: "status", name: "Status", type: "select", options: ["A", "B"] };
  const link: DataField = {
    id: "link",
    name: "Customer",
    type: "relation",
    targetTableId: "users",
  };
  const table: DataTable = { id: "t", name: "Jobs", fields: [choice, link] };
  it("preserves IDs on rename and ignores option additions, order and equivalent local references", () => {
    const next = normalizeFields([
      { ...link, targetSpaceId: "work" },
      { ...choice, name: " Stage ", options: ["B", " C ", "A", "A", ""] },
    ]);
    expect(next[1]).toEqual({ ...choice, name: "Stage", options: ["B", "C", "A"] });
    expect(needsConfirmation(table, next, "work")).toBe(false);
  });
  it("flags removals, retargeting and type changes and drops obsolete metadata", () => {
    const changed = normalizeFields([
      { ...choice, type: "text" },
      { ...link, type: "number" },
    ]);
    expect(changed[0]).not.toHaveProperty("options");
    expect(changed[1]).not.toHaveProperty("targetTableId");
    for (const fields of [
      changed,
      [choice],
      [{ ...choice, options: ["A"] }, link],
      [choice, { ...link, targetSpaceId: "other" }],
      [choice, { ...link, required: true }],
    ]) {
      expect(needsConfirmation(table, fields, "work")).toBe(true);
    }
  });
});
