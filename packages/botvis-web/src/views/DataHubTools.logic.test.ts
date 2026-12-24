import { describe, it, expect } from "vite-plus/test";
import type { DataTable } from "@botvis/contracts";
import {
  encodeCsv,
  parseCsv,
  importRows,
  spreadsheetRows,
  matchFields,
  exportRows,
} from "./DataHubTools.logic.ts";
const table: DataTable = {
  id: "t",
  name: "Posts",
  fields: [
    { id: "name", name: "标题", type: "text", required: true },
    { id: "views", name: "浏览量", type: "number" },
    { id: "approved", name: "审核", type: "boolean" },
    { id: "assets", name: "附件", type: "assets" },
  ],
};
const t = (en: string) => en;
describe("Data Hub file exchange", () => {
  it("round trips formula-like text, multiline titles and typed cells", () => {
    const rows = [
      { name: '=SUM(1,2)\n"标题"', views: 0, approved: false, assets: ["a", "b"] },
      { name: "'name", views: -2 },
    ];
    const csv = encodeCsv(spreadsheetRows(table, rows));
    expect(csv).toContain("'=SUM");
    expect(importRows(table, parseCsv(csv, t), "sheet", t)).toEqual(rows);
    expect(() =>
      importRows(
        table,
        [
          ["标题", "name"],
          ["a", "b"],
        ],
        "sheet",
        t,
      ),
    ).toThrow(/duplicate/);
    expect(() => importRows(table, [{ name: "a", views: "oops" }], "json", t)).toThrow(/浏览量/);
    expect(() => parseCsv('"open', t)).toThrow(/CSV/);
    expect(
      matchFields(table, { ...table, fields: [{ id: "title", name: "标题", type: "text" }] }),
    ).toEqual({ name: "title" });
  });
  it("rejects repeated export pages", async () => {
    await expect(
      exportRows(
        async () => ({ rows: [{ id: "dup", values: {} }], total: 2 }),
        { spaceId: "hub", tableId: "t" },
        t,
      ),
    ).rejects.toThrow(/changed/);
  });
});
