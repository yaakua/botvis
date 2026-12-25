import { DataHubTables } from "@botvis/web";
import { GTProvider } from "gt-react";
import type { ComponentProps } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../test/render";

type DataCall = ComponentProps<typeof DataHubTables>["call"];

const SYSTEM_TABLES = [
  {
    id: "assets",
    name: "Assets",
    system: true,
    fields: [{ id: "title", name: "title", type: "text" as const }],
  },
  {
    id: "projects",
    name: "Projects",
    system: true,
    fields: [{ id: "name", name: "name", type: "text" as const }],
  },
  {
    id: "packages",
    name: "Packages",
    system: true,
    fields: [{ id: "title", name: "title", type: "text" as const }],
  },
  {
    id: "publish_records",
    name: "Publish records",
    system: true,
    fields: [{ id: "title", name: "title", type: "text" as const }],
  },
];

const LONG_NOTES = [
  "第一阶段（12/20 - 12/22）：完成 iOS 10 款工具 App 太平洋时间销售归档，累计首次下载 81 次，Mac 首次下载 10 次。",
  "第二阶段（12/23 - 12/25）：重点排查漏报日期（待补 3 天），按币种核对 CAD 6.99 / USD 4.99 与预计收入 CAD 4.89 / USD 3.50。",
  "后续动作：对接自动化日报表校验脚本，并在异常波动超过 20% 时推送 Botvis 决策收件箱。",
].join("\n\n");

describe("DataHubTables", () => {
  it("hides built-in tables from the sidebar and shows the empty state when no custom tables exist", async () => {
    const call: DataCall = async (action) => {
      if (action === "list_spaces") {
        return {
          spaces: [{ id: "hub", name: "Data Hub", tables: SYSTEM_TABLES }],
        };
      }
      throw new Error(`Unexpected call: ${action}`);
    };

    await using screen = await render(
      <GTProvider locale="zh-CN" translations={{}}>
        <div className="p-6">
          <DataHubTables call={call} renderAssetPreview={undefined} renderTools={() => null} />
        </div>
      </GTProvider>,
    );

    await expect.element(screen.getByText("暂无业务表")).toBeVisible();
    await expect.element(screen.getByText(/这个空间还没有表/)).toBeVisible();
    await expect.element(screen.getByText("内置表 · 4")).not.toBeInTheDocument();
    await expect.element(screen.getByRole("button", { name: "正式资产" })).not.toBeInTheDocument();
    await expect.element(screen.getByRole("button", { name: "发布记录" })).not.toBeInTheDocument();
  });

  it("supports Bitable inline editing, relation titles, colored pills, quick-add row/column, bulk delete, and detail modals", async () => {
    localStorage.clear();
    let fields: Array<{
      id: string;
      name: string;
      type: "text" | "longText" | "select" | "multiSelect" | "project" | "boolean" | "url";
      required?: boolean;
      options?: string[];
    }> = [
      { id: "f_title", name: "标题", type: "text", required: true },
      { id: "f_summary", name: "详细说明", type: "longText" },
      {
        id: "f_status",
        name: "状态",
        type: "select",
        options: ["已归档", "待核对", "进行中"],
      },
      {
        id: "f_tags",
        name: "渠道标签",
        type: "multiSelect",
        options: ["iOS", "Mac", "小红书"],
      },
      { id: "f_project", name: "关联项目", type: "project" },
      { id: "f_verified", name: "已复核", type: "boolean" },
      { id: "f_link", name: "报表链接", type: "url" },
    ];
    let rows: Array<{
      id: string;
      values: Record<string, unknown>;
      createdAt: string;
      updatedAt: string;
    }> = [
      {
        id: "row_20261222",
        values: {
          f_title: "移动应用销售日报｜2026-12-22 PT｜月累计复盘",
          f_summary: LONG_NOTES,
          f_status: "已归档",
          f_tags: ["iOS", "Mac"],
          f_project: "proj_1478d1a77b73426e",
          f_verified: true,
          f_link: "https://botvis.dev/reports/mobile-sales-2026-12-22",
        },
        createdAt: "2026-12-24T11:32:59.857Z",
        updatedAt: "2026-12-24T11:32:59.857Z",
      },
      {
        id: "row_20261223",
        values: {
          f_title: "短视频内容排期｜圣诞节专题",
          f_summary: "完成 3 条竖屏 Demo 剪辑与字幕对齐，等待上传复核。",
          f_status: "进行中",
          f_tags: ["小红书"],
          f_project: "proj_1478d1a77b73426e",
          f_verified: false,
          f_link: "https://botvis.dev/reports/xmas-schedule",
        },
        createdAt: "2026-12-24T13:10:00.000Z",
        updatedAt: "2026-12-24T13:10:00.000Z",
      },
    ];

    const calls = vi.fn();
    const call: DataCall = async (action, input) => {
      calls(action, input);
      if (action === "list_spaces") {
        return {
          spaces: [
            {
              id: "hub",
              name: "Data Hub",
              tables: [...SYSTEM_TABLES, { id: "tbl_sales_log", name: "经营日报台账", fields }],
            },
          ],
        };
      }
      if (action === "query") {
        if (input.tableId === "projects") {
          return {
            total: 1,
            rows: [
              {
                id: "proj_1478d1a77b73426e",
                values: { name: "移动应用销售报告" },
                createdAt: "2026-12-24T11:29:13.898Z",
                updatedAt: "2026-12-24T11:29:13.898Z",
              },
            ],
          };
        }
        return { total: rows.length, rows };
      }
      if (action === "update") {
        const patch = input.values as Record<string, unknown>;
        rows = rows.map((row) =>
          row.id === input.id ? { ...row, values: { ...row.values, ...patch } } : row,
        );
        return { row: rows.find((row) => row.id === input.id) };
      }
      if (action === "insert") {
        const created = {
          id: `row_new_${rows.length + 1}`,
          values: input.values as Record<string, unknown>,
          createdAt: "2026-12-25T02:00:00.000Z",
          updatedAt: "2026-12-25T02:00:00.000Z",
        };
        rows = [created, ...rows];
        return { row: created };
      }
      if (action === "delete") {
        rows = rows.filter((row) => row.id !== input.id);
        return { deleted: true };
      }
      if (action === "alter_table") {
        fields = input.fields as typeof fields;
        return { table: { id: "tbl_sales_log", name: "经营日报台账", fields } };
      }
      if (action === "save_views") {
        return { views: input.views };
      }
      throw new Error(`Unexpected call: ${action}`);
    };

    await using screen = await render(
      <GTProvider locale="zh-CN" translations={{}}>
        <div className="p-6">
          <DataHubTables call={call} renderAssetPreview={undefined} renderTools={() => null} />
        </div>
      </GTProvider>,
    );

    // 1. Relation field displays resolved title instead of raw project ID
    await expect.element(screen.getByText("移动应用销售报告").first()).toBeVisible();
    await expect.element(screen.getByText("proj_1478d1a77b73426e")).not.toBeInTheDocument();

    // 2. Click expand icon on longText cell -> opens CellDetailDialog, then switches to RecordDetailDialog
    await userEvent.click(screen.getByRole("button", { name: "详细说明: 查看完整内容" }).first());
    const cellDialog = page.getByRole("dialog");
    await expect.element(cellDialog).toBeVisible();
    await expect.element(cellDialog.getByText(/后续动作：对接自动化日报表校验脚本/)).toBeVisible();

    await userEvent.click(cellDialog.getByRole("button", { name: "查看整条记录" }));
    const recordDialog = page.getByRole("dialog");
    await expect.element(recordDialog.getByText("ID: row_20261222")).toBeVisible();
    await expect.element(recordDialog.getByText("移动应用销售报告")).toBeVisible();
    await userEvent.click(recordDialog.getByRole("button", { name: "关闭" }));
    await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();

    // 3. Double-click inline edit on a text cell + Enter saves immediately
    await userEvent.dblClick(screen.getByText("短视频内容排期｜圣诞节专题"));
    const inlineInput = screen.getByRole("textbox", { name: "标题" });
    await expect.element(inlineInput).toBeVisible();
    await userEvent.clear(inlineInput);
    await userEvent.type(inlineInput, "短视频内容排期｜元旦上线{Enter}");
    await expect.element(screen.getByText("短视频内容排期｜元旦上线")).toBeVisible();

    // 4. Inline bottom "+ 新增一行" inserts a new record right inside the table
    await userEvent.click(screen.getByRole("button", { name: "新增一行" }));
    const newRowTitle = screen.getByPlaceholder("标题 *");
    await userEvent.type(newRowTitle, "App Store 关键词监控{Enter}");
    await expect.element(screen.getByText("App Store 关键词监控")).toBeVisible();

    // 5. Switch row height & hide a column via 字段配置
    await userEvent.click(screen.getByRole("button", { name: "加高" }));
    await expect
      .element(screen.getByRole("button", { name: "加高" }))
      .toHaveAttribute("aria-pressed", "true");

    await userEvent.click(screen.getByRole("button", { name: "字段配置" }));
    const fieldPanel = screen.getByRole("region", { name: "字段显隐与顺序" });
    await expect.element(fieldPanel).toBeVisible();
    await userEvent.click(fieldPanel.getByRole("button", { name: /^报表链接/ }));
    await expect
      .element(screen.getByRole("columnheader", { name: /报表链接/ }))
      .not.toBeInTheDocument();

    // 6. Quick-add column via "+" header button
    await userEvent.click(screen.getByRole("button", { name: "添加字段" }));
    const addColDialog = page.getByRole("dialog");
    await userEvent.type(addColDialog.getByLabelText("字段名称"), "负责人");
    await userEvent.click(addColDialog.getByRole("button", { name: "添加字段" }));
    await expect.element(screen.getByRole("columnheader", { name: /负责人/ })).toBeVisible();

    // 7. Checkbox bulk delete
    await userEvent.click(screen.getByRole("checkbox", { name: "选择记录 App Store 关键词监控" }));
    await expect.element(screen.getByText("已选 1 条记录")).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "批量删除" }));
    const deleteDialog = page.getByRole("dialog");
    await userEvent.click(deleteDialog.getByRole("button", { name: "删除 (1)" }));
    await expect.element(screen.getByText("App Store 关键词监控")).not.toBeInTheDocument();
  });

  it("supports multi-view persistence, in-grid grouping with footer summaries, Kanban lane moves, and Gallery view", async () => {
    localStorage.clear();
    let savedViews: unknown[] | undefined;
    const fields = [
      { id: "f_title", name: "标题", type: "text" as const, required: true },
      {
        id: "f_status",
        name: "状态",
        type: "select" as const,
        options: ["待排期", "进行中", "已发布"],
      },
      { id: "f_views", name: "播放量", type: "number" as const },
      {
        id: "f_channels",
        name: "渠道",
        type: "multiSelect" as const,
        options: ["小红书", "抖音", "视频号"],
      },
      { id: "f_project", name: "关联项目", type: "project" as const },
      { id: "f_notes", name: "脚本摘要", type: "longText" as const },
    ];
    let rows: Array<{
      id: string;
      values: Record<string, unknown>;
      createdAt: string;
      updatedAt: string;
    }> = [
      {
        id: "r_1",
        values: {
          f_title: "Botvis 多维表格实机演示",
          f_status: "已发布",
          f_views: 12800,
          f_channels: ["小红书", "视频号"],
          f_project: "proj_1",
          f_notes: "展示本地数据中心、看板流转与画廊卡片视图的核心工作流。",
        },
        createdAt: "2026-12-24T09:00:00.000Z",
        updatedAt: "2026-12-24T09:00:00.000Z",
      },
      {
        id: "r_2",
        values: {
          f_title: "iOS 工具矩阵圣诞冲榜复盘",
          f_status: "进行中",
          f_views: 5400,
          f_channels: ["抖音"],
          f_project: "proj_1",
          f_notes: "拆解 10 款 iOS 工具 App 的太平洋时间销售与下载转化曲线。",
        },
        createdAt: "2026-12-24T11:00:00.000Z",
        updatedAt: "2026-12-24T11:00:00.000Z",
      },
      {
        id: "r_3",
        values: {
          f_title: "独立开发者本地 AI 知识库搭建",
          f_status: "待排期",
          f_views: 3200,
          f_channels: ["小红书"],
          f_project: "proj_1",
          f_notes: "介绍 5 层记忆、本体图谱与多 Bot 数据中心联动。",
        },
        createdAt: "2026-12-24T14:00:00.000Z",
        updatedAt: "2026-12-24T14:00:00.000Z",
      },
    ];

    const call: DataCall = async (action, input) => {
      if (action === "list_spaces") {
        return {
          spaces: [
            {
              id: "hub",
              name: "Data Hub",
              tables: [
                ...SYSTEM_TABLES,
                {
                  id: "tbl_content",
                  name: "内容制作台账",
                  fields,
                  ...(savedViews ? { views: savedViews } : {}),
                },
              ],
            },
          ],
        };
      }
      if (action === "query") {
        if (input.tableId === "projects") {
          return {
            total: 1,
            rows: [
              {
                id: "proj_1",
                values: { name: "Botvis 增长内容矩阵" },
                createdAt: "2026-12-24T08:00:00.000Z",
                updatedAt: "2026-12-24T08:00:00.000Z",
              },
            ],
          };
        }
        return { total: rows.length, rows };
      }
      if (action === "save_views") {
        savedViews = input.views as unknown[];
        return { views: savedViews };
      }
      if (action === "update") {
        const patch = input.values as Record<string, unknown>;
        rows = rows.map((row) =>
          row.id === input.id ? { ...row, values: { ...row.values, ...patch } } : row,
        );
        return { row: rows.find((row) => row.id === input.id) };
      }
      if (action === "insert") {
        const created = {
          id: `r_new_${rows.length + 1}`,
          values: input.values as Record<string, unknown>,
          createdAt: "2026-12-25T02:00:00.000Z",
          updatedAt: "2026-12-25T02:00:00.000Z",
        };
        rows = [created, ...rows];
        return { row: created };
      }
      throw new Error(`Unexpected call: ${action}`);
    };

    await using screen = await render(
      <GTProvider locale="zh-CN" translations={{}}>
        <div className="p-6">
          <DataHubTables call={call} renderAssetPreview={undefined} renderTools={() => null} />
        </div>
      </GTProvider>,
    );

    await expect.element(screen.getByText("Botvis 多维表格实机演示")).toBeVisible();
    // Footer summary automatically sums numeric 播放量 (12800 + 5400 + 3200 = 21,400)
    await expect.element(screen.getByText("21,400")).toBeVisible();

    // 1. Enable in-grid grouping by 状态
    await userEvent.selectOptions(screen.getByLabelText("分组字段"), "f_status");
    await expect.element(screen.getByRole("button", { name: /状态.*已发布.*1 条/ })).toBeVisible();

    // Create Kanban and Gallery views first so all 3 view tabs appear together
    await userEvent.click(screen.getByRole("button", { name: "新建视图" }));
    await userEvent.click(screen.getByRole("button", { name: "看板视图" }));
    await expect.element(screen.getByRole("region", { name: "状态: 待排期" })).toBeVisible();
    await expect.element(screen.getByRole("region", { name: "状态: 进行中" })).toBeVisible();
    await expect.element(screen.getByRole("region", { name: "状态: 已发布" })).toBeVisible();

    // Move a card from 待排期 -> 进行中 inside Kanban
    const moveSelect = screen.getByLabelText("移动到 独立开发者本地 AI 知识库搭建");
    await userEvent.selectOptions(moveSelect, "val:进行中");
    const inProgressLane = screen.getByRole("region", { name: "状态: 进行中" });
    await expect.element(inProgressLane.getByText("独立开发者本地 AI 知识库搭建")).toBeVisible();

    // Quick-add a card directly in the 待排期 lane
    const todoLane = screen.getByRole("region", { name: "状态: 待排期" });
    await userEvent.click(todoLane.getByRole("button", { name: "添加记录" }));
    await userEvent.type(todoLane.getByLabelText("新卡片标题"), "年底工具站流量复盘{Enter}");
    await expect.element(todoLane.getByText("年底工具站流量复盘")).toBeVisible();

    // Create Gallery view
    await userEvent.click(screen.getByRole("button", { name: "新建视图" }));
    await userEvent.click(screen.getByRole("button", { name: "画廊视图" }));
    await expect.element(screen.getByText("Botvis 多维表格实机演示")).toBeVisible();

    // Switch back to Kanban
    await userEvent.click(screen.getByRole("tab", { name: "看板视图" }));
    await expect.element(screen.getByRole("region", { name: "状态: 进行中" })).toBeVisible();

    // Switch back to grouped Grid view and verify grouping + summary persisted
    await userEvent.click(screen.getByRole("tab", { name: "表格视图" }));
    await expect.element(screen.getByRole("button", { name: /状态.*进行中.*2 条/ })).toBeVisible();

    // Collapse the 进行中 group and confirm its rows hide
    await userEvent.click(screen.getByRole("button", { name: /状态.*进行中.*2 条/ }));
    await expect.element(screen.getByText("iOS 工具矩阵圣诞冲榜复盘")).not.toBeInTheDocument();

    // Views were persisted via save_views
    expect(savedViews).toHaveLength(3);
  });
});
