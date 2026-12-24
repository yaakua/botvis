import { useState, type ReactNode } from "react";
import {
  DatabaseIcon,
  PlusIcon,
  Table2Icon,
  Settings2Icon,
  Trash2Icon,
  LockKeyholeIcon,
} from "lucide-react";
import type { DataCall, DataSpace } from "@botvis/contracts";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { useBotvisText } from "../i18n.ts";
import { Choice, Editor, useDataRead, type Preview } from "./DataHubTablesControls.tsx";
import { TableEditor } from "./DataHubTablesEditors.tsx";
import { DataGrid } from "./DataHubTablesGrid.tsx";

type Props = {
  call: DataCall;
  renderAssetPreview: Preview;
  renderTools: (
    spaces: DataSpace[],
    spaceId: string,
    tableId: string,
    refresh: () => void,
  ) => ReactNode;
};
const labels: Record<string, string> = {
  assets: "正式资产",
  projects: "项目",
  packages: "内容包",
  publish_records: "发布记录",
  title: "标题",
  description: "描述",
  project_id: "项目",
  media_type: "媒体类型",
  asset_category: "分类",
  original_filename: "原文件名",
  file_size_bytes: "大小（字节）",
  status: "状态",
  name: "名称",
  slug: "标识",
  project_type: "项目类型",
  category: "分类",
  platform: "平台",
  body_text: "正文",
  package_id: "内容包",
  post_url: "发布链接",
  published_at: "发布时间",
};

export function DataHubTables({ call, renderTools, renderAssetPreview }: Props) {
  const t = useBotvisText();
  const [revision, setRevision] = useState(0);
  const [selection, select] = useState({ spaceId: "hub", tableId: "" });
  const [editor, open] = useState<
    "space" | "rename" | "delete_space" | "table" | "edit" | "delete_table"
  >();
  const [name, setName] = useState("");
  const { data, error } = useDataRead<{ spaces: DataSpace[] }>(call, "list_spaces", {}, revision);
  const refresh = () => setRevision((n) => n + 1);
  const close = () => open(undefined);
  const spaces =
    data?.spaces.map((s) => ({
      ...s,
      name: s.id === "hub" && s.name === "Data Hub" ? t("Data Hub", "默认空间") : s.name,
      tables: s.tables.map((item) =>
        item.system
          ? {
              ...item,
              name: t(item.name, labels[item.id] ?? item.name),
              fields: item.fields.map((f) => ({
                ...f,
                name: t(f.name.replaceAll("_", " "), labels[f.id] ?? f.name),
              })),
            }
          : item,
      ),
    })) ?? [];
  const space = spaces.find((s) => s.id === selection.spaceId) ?? spaces[0];
  if (error)
    return (
      <p role="alert">
        {error}{" "}
        <Button variant="outline" onClick={refresh}>
          {t("Retry", "重试")}
        </Button>
      </p>
    );
  if (!space) return <p role="status">{t("Loading…", "加载中…")}</p>;
  const spaceId = space.id;
  const table =
    space.tables.find((item) => item.id === selection.tableId) ??
    space.tables.find((item) => !item.system) ??
    space.tables[0];
  const change = (spaceId: string, tableId = "") => select({ spaceId, tableId });
  return (
    <div className="grid min-w-0 gap-4 lg:grid-cols-[14rem_minmax(0,1fr)]">
      <aside className="flex min-w-0 flex-col gap-3 rounded-xl border border-border bg-muted/20 p-3">
        <div className="flex items-center gap-2 text-xs font-medium text-muted-foreground">
          <DatabaseIcon className="size-4" />
          {t("Data space", "数据空间")}
          <div className="ml-auto flex">
            <Button
              variant="ghost-muted"
              size="icon-sm"
              aria-label={t("Manage space", "管理空间")}
              onClick={() => {
                setName(space.name);
                open("rename");
              }}
            >
              <Settings2Icon />
            </Button>
            <Button
              variant="ghost-muted"
              size="icon-sm"
              aria-label={t("New space", "新建空间")}
              onClick={() => {
                setName("");
                open("space");
              }}
            >
              <PlusIcon />
            </Button>
          </div>
        </div>
        <Choice label={t("Space", "空间")} value={spaceId} onChange={(id) => change(id)}>
          {spaces.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </Choice>
        <Button size="sm" variant="outline" onClick={() => open("table")}>
          <PlusIcon />
          {t("New table", "新建表")}
        </Button>
        <div className="flex max-h-[50vh] flex-wrap gap-1 overflow-auto lg:block">
          {[false, true].map((system) => {
            const tables = space.tables.filter((item) => !!item.system === system);
            return tables.length ? (
              <section key={String(system)} className="mb-2 flex min-w-0 flex-wrap gap-1 lg:grid">
                <h4 className="w-full px-2 py-1.5 text-xs text-muted-foreground">
                  {system ? t("Built-in", "内置表") : t("Custom", "业务表")} · {tables.length}
                </h4>
                {tables.map((item) => (
                  <button
                    type="button"
                    key={item.id}
                    onClick={() => change(spaceId, item.id)}
                    aria-pressed={item.id === table?.id}
                    className="flex min-w-0 cursor-pointer items-center gap-2 rounded-md px-2 py-2 text-left text-sm hover:bg-muted aria-pressed:bg-primary/10 aria-pressed:font-medium aria-pressed:text-primary"
                  >
                    <Table2Icon className="size-4 shrink-0" />
                    <span className="truncate">{item.name}</span>
                    {system && <LockKeyholeIcon className="ml-auto size-3 opacity-60" />}
                  </button>
                ))}
              </section>
            ) : null;
          })}
        </div>
      </aside>
      <div className="flex min-w-0 flex-col gap-4">
        {renderTools(spaces, spaceId, table?.id ?? "", refresh)}
        {table ? (
          <DataGrid
            key={JSON.stringify([spaceId, table.id, table.fields])}
            call={call}
            table={table}
            spaceId={spaceId}
            revision={revision}
            preview={renderAssetPreview}
            editTable={() => open("edit")}
            refresh={refresh}
          />
        ) : (
          <div className="grid justify-items-center gap-3 rounded-xl border border-dashed px-4 py-14 text-sm text-muted-foreground">
            <Table2Icon className="size-7" />
            {t(
              "Create a table to start tracking your work.",
              "这个空间还没有表。先创建一张表，再添加记录。",
            )}
            <Button onClick={() => open("table")}>{t("Create table", "创建表")}</Button>
          </div>
        )}
      </div>
      {(editor === "space" || editor === "rename") && (
        <Editor
          title={editor === "space" ? t("New space", "新建空间") : t("Manage space", "管理空间")}
          close={close}
          submit={t("Save", "保存")}
          disabled={!name.trim()}
          save={async () => {
            const result = (await call(editor === "space" ? "create_space" : "rename_space", {
              ...(editor === "rename" ? { spaceId } : {}),
              name: name.trim(),
            })) as { space: DataSpace };
            change(result.space.id, editor === "rename" ? selection.tableId : "");
            refresh();
          }}
        >
          <label className="grid gap-2">
            {t("Space name", "空间名称")}
            <Input required value={name} onChange={(e) => setName(e.target.value)} />
          </label>
          {editor === "rename" && spaceId !== "hub" && (
            <Button variant="ghost-destructive" onClick={() => open("delete_space")}>
              <Trash2Icon />
              {t("Delete space", "删除空间")}
            </Button>
          )}
        </Editor>
      )}
      {(editor === "table" || editor === "edit") && (
        <TableEditor
          table={editor === "edit" ? table : undefined}
          call={call}
          spaces={spaces}
          spaceId={spaceId}
          close={close}
          remove={() => open("delete_table")}
          saved={(id) => {
            change(spaceId, id);
            refresh();
          }}
        />
      )}
      {(editor === "delete_table" || editor === "delete_space") && (
        <Editor
          danger
          title={
            editor === "delete_space"
              ? t("Delete space?", "删除空间？")
              : t("Delete table?", "删除表？")
          }
          close={close}
          submit={t("Delete", "删除")}
          save={async () => {
            await call(editor, {
              spaceId,
              ...(editor === "delete_table" ? { tableId: table?.id } : {}),
              confirm: true,
            });
            change(editor === "delete_space" ? "hub" : spaceId);
            refresh();
          }}
        >
          {editor === "delete_space"
            ? t(
                `Delete “${space.name}”, all ${space.tables.length} tables and their backups permanently?`,
                `将永久删除「${space.name}」及其中的 ${space.tables.length} 张表和全部备份。`,
              )
            : t(
                `Delete “${table?.name}” and all its records? The space will be backed up first.`,
                `将删除「${table?.name}」及全部记录。操作前会自动备份当前空间。`,
              )}
        </Editor>
      )}
    </div>
  );
}
