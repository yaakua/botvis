import type { DataField, DataRow, DataTable } from "@botvis/contracts";
import { describe, expect, it } from "vite-plus/test";
import {
  availableSummaryOps,
  clampColumnWidth,
  computeColumnSummary,
  contentStats,
  createViewConfig,
  defaultColumnWidth,
  defaultSummaryOp,
  formatCellText,
  formatSummaryNumber,
  groupRowsByField,
  isLargeContent,
  localDateTime,
  needsConfirmation,
  normalizeFields,
  optionBadgeClass,
  orderedFields,
  recordPatch,
  relationTarget,
  reorderFieldIds,
  resolveTableViews,
  selectedTable,
  visibleOrderedFields,
  visibleTables,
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

describe("Data Hub visible tables and large-content helpers", () => {
  const builtin: DataTable = {
    id: "assets",
    name: "Assets",
    system: true,
    fields: [{ id: "title", name: "Title", type: "text" }],
  };
  const customA: DataTable = {
    id: "orders",
    name: "Orders",
    fields: [{ id: "note", name: "Note", type: "longText" }],
  };
  const customB: DataTable = {
    id: "leads",
    name: "Leads",
    fields: [{ id: "name", name: "Name", type: "text" }],
  };

  it("hides built-in tables and never auto-selects them", () => {
    expect(visibleTables([builtin, customA, customB]).map((t) => t.id)).toEqual([
      "orders",
      "leads",
    ]);
    expect(selectedTable([builtin], "")).toBeUndefined();
    expect(selectedTable([builtin, customA, customB], "assets")?.id).toBe("orders");
    expect(selectedTable([builtin, customA, customB], "leads")?.id).toBe("leads");
  });

  it("formats cell text, computes line/char stats, and flags large content", () => {
    const labels = { yes: "是", no: "否" };
    expect(formatCellText(null, labels)).toBe("");
    expect(formatCellText(true, labels)).toBe("是");
    expect(formatCellText(["A", "B"], labels)).toBe("A, B");
    expect(formatCellText(["A", "B"], labels, { multiline: true })).toBe("A\nB");
    expect(formatCellText({ a: 1 }, labels, { multiline: true })).toBe('{\n  "a": 1\n}');

    expect(contentStats("")).toEqual({ chars: 0, lines: 0 });
    expect(contentStats("第一行\n第二行")).toEqual({ chars: 7, lines: 2 });

    expect(isLargeContent({ id: "a", name: "A", type: "longText" }, "short")).toBe(true);
    expect(isLargeContent({ id: "b", name: "B", type: "text" }, "line1\nline2")).toBe(true);
    expect(isLargeContent({ id: "c", name: "C", type: "text" }, "短文本")).toBe(false);
    expect(isLargeContent({ id: "c", name: "C", type: "text" }, "a".repeat(40))).toBe(true);
  });

  it("orders, hides, reorders, clamps widths, and assigns distinct option badge colors", () => {
    const f1: DataField = { id: "a", name: "Title", type: "text" };
    const f2: DataField = { id: "b", name: "Notes", type: "longText" };
    const f3: DataField = {
      id: "c",
      name: "Status",
      type: "select",
      options: ["待处理", "进行中", "已完成"],
    };
    expect(orderedFields([f1, f2, f3], ["c", "stale", "a"]).map((f) => f.id)).toEqual([
      "c",
      "a",
      "b",
    ]);
    expect(
      visibleOrderedFields([f1, f2, f3], { order: ["c", "a", "b"], hidden: ["a"] }).map(
        (f) => f.id,
      ),
    ).toEqual(["c", "b"]);
    // Never hides the final remaining column.
    expect(
      visibleOrderedFields([f1, f2], { order: ["a", "b"], hidden: ["a", "b"] }).map((f) => f.id),
    ).toEqual(["a"]);
    expect(reorderFieldIds(["a", "b", "c"], "c", "a")).toEqual(["c", "a", "b"]);
    expect(clampColumnWidth(40)).toBe(110);
    expect(clampColumnWidth(999)).toBe(560);
    expect(defaultColumnWidth(f2)).toBeGreaterThan(defaultColumnWidth(f1));
    expect(optionBadgeClass(f3, "待处理")).not.toBe(optionBadgeClass(f3, "进行中"));
    expect(optionBadgeClass(f3, "待处理")).toBe(optionBadgeClass(f3, "待处理"));
  });

  it("creates typed multi-views, groups rows in option order, and computes column summaries", () => {
    const statusField: DataField = {
      id: "status",
      name: "Status",
      type: "select",
      options: ["待处理", "进行中", "已完成"],
    };
    const amountField: DataField = { id: "amount", name: "Amount", type: "number" };
    const coverField: DataField = { id: "cover", name: "Cover", type: "asset" };
    const table: DataTable = {
      id: "t_deals",
      name: "Deals",
      fields: [statusField, amountField, coverField],
    };

    const kanban = createViewConfig("kanban", "状态看板", table);
    expect(kanban.groupBy).toBe("status");
    const gallery = createViewConfig("gallery", "素材画廊", table);
    expect(gallery.coverFieldId).toBe("cover");

    const resolved = resolveTableViews("hub", { ...table, views: [kanban] }, "表格视图");
    expect(resolved.map((v) => v.id)).toEqual([kanban.id]);

    const rows: DataRow[] = [
      { id: "r1", values: { status: "已完成", amount: 120 }, createdAt: "", updatedAt: "" },
      { id: "r2", values: { status: "待处理", amount: 80.5 }, createdAt: "", updatedAt: "" },
      { id: "r3", values: { status: null, amount: null }, createdAt: "", updatedAt: "" },
    ];
    const kanbanGroups = groupRowsByField(rows, statusField, {
      yesLabel: "是",
      noLabel: "否",
      emptyLabel: "未分类",
      includeEmptyOptions: true,
    });
    expect(kanbanGroups.map((g) => `${g.label}:${g.rows.length}`)).toEqual([
      "待处理:1",
      "进行中:0",
      "已完成:1",
      "未分类:1",
    ]);

    expect(availableSummaryOps(amountField)).toContain("avg");
    expect(availableSummaryOps(statusField)).not.toContain("sum");
    expect(defaultSummaryOp(amountField, 1)).toBe("sum");
    expect(defaultSummaryOp(statusField, 0)).toBe("count");
    expect(computeColumnSummary(rows, amountField, "count")).toBe(3);
    expect(computeColumnSummary(rows, amountField, "filled")).toBe(2);
    expect(computeColumnSummary(rows, amountField, "empty")).toBe(1);
    expect(computeColumnSummary(rows, amountField, "sum")).toBe(200.5);
    expect(computeColumnSummary(rows, amountField, "avg")).toBe(100.25);
    expect(computeColumnSummary(rows, amountField, "min")).toBe(80.5);
    expect(computeColumnSummary(rows, amountField, "max")).toBe(120);
    expect(formatSummaryNumber(100.256)).toBe("100.26");
    expect(formatSummaryNumber(null)).toBe("–");
  });
});
