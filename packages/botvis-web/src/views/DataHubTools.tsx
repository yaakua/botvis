import { useState } from "react";
import {
  ArrowLeftRightIcon,
  ArrowUpDownIcon,
  HistoryIcon,
  ShieldCheckIcon,
  DatabaseBackupIcon,
} from "lucide-react";
import type { DataCall, DataSpace, DataTable } from "@botvis/contracts";
import { Button } from "~/components/ui/button";
import {
  Dialog,
  DialogPopup,
  DialogHeader,
  DialogPanel,
  DialogTitle,
} from "~/components/ui/dialog";
import { saveBlobToFile } from "~/components/media/mediaContent";
import { useBotvisText } from "../i18n.ts";
import { Choice, useDataRead } from "./DataHubTablesControls.tsx";
import {
  encodeCsv,
  exportRows,
  importRows,
  parseCsv,
  spreadsheetRows,
  type Values,
} from "./DataHubTools.logic.ts";
import { DataHubTransferPanel } from "./DataHubTransferPanel.tsx";

type Props = {
  call: DataCall;
  spaces: DataSpace[];
  spaceId: string;
  tableId: string;
  bots: { id: string; name: string }[];
  refresh: () => void;
};
type Task = { run: (action: () => Promise<void>) => Promise<void> };
type Grant = { botId: string; tableId?: string; access: string };
type Activity = {
  id: number;
  actor: string;
  action: string;
  spaceId: string;
  tableId: string;
  createdAt: string;
};

function Permissions({
  bots,
  space,
  tableId,
  call,
  run,
}: Pick<Props, "bots" | "tableId" | "call"> & Task & { space: DataSpace }) {
  const t = useBotvisText();
  const [botId, bot] = useState(bots[0]?.id ?? "");
  const [scope, select] = useState(tableId);
  const [access, grant] = useState("read");
  const [revision, reload] = useState(0);
  const { data, error } = useDataRead<{ grants: Grant[] }>(
    call,
    "list_grants",
    { spaceId: space.id },
    revision,
  );
  const levels: Record<string, string> = {
    read: t("Read", "只读"),
    write: t("Read and write", "读写"),
    manage: t("Manage schema", "管理结构"),
    none: t("No access", "禁止访问"),
  };
  const all = t("Entire space", "整个空间");
  const apply = (id: string, level: string, table?: string) =>
    run(async () => {
      await call("set_grant", {
        spaceId: space.id,
        botId: id,
        access: level,
        ...(table ? { tableId: table } : {}),
      });
      reload((n) => n + 1);
    });
  return (
    <>
      <p>
        {space.name} ·{" "}
        {t(
          "Table permissions override space permissions. Removing space access also clears table grants.",
          "单表权限优先。撤销整个空间的权限也会清除该空间的单表授权。",
        )}
      </p>
      {bots.length ? (
        <>
          <Choice label="Bot" value={botId} onChange={bot}>
            {bots.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name}
              </option>
            ))}
          </Choice>
          <Choice label={t("Scope", "授权范围")} value={scope} onChange={select}>
            <option value="">{all}</option>
            {space.tables.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
          </Choice>
          <Choice label={t("Access", "权限")} value={access} onChange={grant}>
            {Object.entries(levels).map(([key, value]) => (
              <option key={key} value={key}>
                {value}
              </option>
            ))}
          </Choice>
          <Button onClick={() => void apply(botId, access, scope)}>
            {t("Apply permissions", "保存权限")}
          </Button>
        </>
      ) : (
        t("Create an AI App to grant access.", "创建 AI 应用后即可授权。")
      )}
      {error && <p role="alert">{error}</p>}
      {data?.grants.map((g) => (
        <div
          key={JSON.stringify([g.botId, g.tableId])}
          className="flex items-center justify-between gap-2 border-t pt-2"
        >
          <span className="break-all">
            {bots.find((b) => b.id === g.botId)?.name ?? g.botId} ·{" "}
            {g.tableId
              ? (space.tables.find((item) => item.id === g.tableId)?.name ?? g.tableId)
              : all}{" "}
            · {levels[g.access]}
          </span>
          {g.access !== "none" && (
            <Button
              size="compact"
              variant="outline"
              onClick={() => void apply(g.botId, "none", g.tableId)}
            >
              {t("Revoke", "撤销")}
            </Button>
          )}
        </div>
      ))}
    </>
  );
}

function History({ call, bots, spaces }: Pick<Props, "call" | "bots" | "spaces">) {
  const { data, error } = useDataRead<{ activity: Activity[] }>(call, "list_activity", {});
  const t = useBotvisText();
  return (
    <>
      {error && <p role="alert">{error}</p>}
      {data?.activity.length === 0 && t("No changes yet", "暂无操作记录")}
      {data?.activity.map((a) => {
        const space = spaces.find((s) => s.id === a.spaceId);
        return (
          <div className="grid gap-1 border-b pb-2" key={a.id}>
            <span>
              {bots.find((b) => b.id === a.actor)?.name ??
                (a.actor === "owner" ? t("Owner", "所有者") : a.actor)}{" "}
              · {a.action}
            </span>
            <span className="text-xs text-muted-foreground">
              {new Date(a.createdAt.replace(" ", "T") + "Z").toLocaleString()} ·{" "}
              {space?.name ?? a.spaceId}{" "}
              {space?.tables.find((item) => item.id === a.tableId)?.name ?? a.tableId}
            </span>
          </div>
        );
      })}
    </>
  );
}

function Backups({
  call,
  spaceId,
  run,
  refresh,
}: Pick<Props, "call" | "spaceId" | "refresh"> & Task) {
  const t = useBotvisText();
  const [revision, reload] = useState(0);
  const [selected, choose] = useState("");
  const [message, show] = useState("");
  const { data, error } = useDataRead<{ backups: { id: string; createdAt: string }[] }>(
    call,
    "list_backups",
    { spaceId },
    revision,
  );
  return (
    <>
      <p>
        {t(
          "Snapshots cover the current space’s custom tables and records. Files and built-in tables are unchanged.",
          "备份包含当前空间的业务表和记录。恢复不会改动文件和内置表。",
        )}
      </p>
      <Button
        onClick={() =>
          void run(async () => {
            await call("backup", { spaceId });
            reload((n) => n + 1);
            show(t("Backup created", "备份已创建"));
          })
        }
      >
        {t("Back up now", "立即备份")}
      </Button>
      {error && <p role="alert">{error}</p>}
      {message && <p role="status">{message}</p>}
      {data?.backups.map((b) => (
        <div key={b.id} className="grid gap-2 border-t pt-2">
          <div className="flex items-center justify-between">
            <span>
              {new Date(b.createdAt).toLocaleString()} · {b.id.slice(0, 8)}
            </span>
            <Button
              size="compact"
              variant="outline"
              onClick={() => choose(selected === b.id ? "" : b.id)}
            >
              {t("Restore", "恢复")}
            </Button>
          </div>
          {selected === b.id && (
            <Button
              variant="destructive"
              onClick={() =>
                void run(async () => {
                  await call("backup", { spaceId });
                  await call("restore", { spaceId, backupId: b.id, confirm: true });
                  choose("");
                  reload((n) => n + 1);
                  refresh();
                  show(t("Restored", "已恢复"));
                })
              }
            >
              {t("Back up and replace current tables", "备份并覆盖当前业务表")}
            </Button>
          )}
        </div>
      ))}
    </>
  );
}

function Files({
  table,
  call,
  spaceId,
  refresh,
  run,
}: Pick<Props, "call" | "spaceId" | "refresh"> & Task & { table: DataTable }) {
  const t = useBotvisText();
  const [rows, stage] = useState<Values[]>([]);
  const [message, show] = useState("");
  const source = { spaceId, tableId: table.id };
  async function read(file: File) {
    show("");
    stage([]);
    if (file.size > 50 * 1024 * 1024) throw new Error(t("File exceeds 50 MB", "文件超过 50 MB"));
    const ext = file.name.split(".").pop()?.toLowerCase();
    const data =
      ext === "xlsx"
        ? await (await import("./DataHubTools.xlsx.ts")).readWorkbook(await file.arrayBuffer(), t)
        : ext === "json"
          ? JSON.parse(await file.text())
          : parseCsv(await file.text(), t);
    stage(importRows(table, data, ext === "json" ? "json" : "sheet", t));
  }
  async function save(ext: string) {
    const values = await exportRows(call, source, t);
    const bytes =
      ext === "json"
        ? JSON.stringify(values, null, 2)
        : ext === "csv"
          ? encodeCsv(spreadsheetRows(table, values))
          : await (
              await import("./DataHubTools.xlsx.ts")
            ).writeWorkbook(spreadsheetRows(table, values), t);
    await saveBlobToFile(
      new Blob([bytes], {
        type:
          ext === "json"
            ? "application/json"
            : ext === "csv"
              ? "text/csv"
              : "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      }),
      table.name + "." + ext,
    );
  }
  return (
    <>
      <h4>
        {t("Export all records", "导出全部记录")} · {table.name}
      </h4>
      <div className="flex gap-2">
        {["xlsx", "csv", "json"].map((ext) => (
          <Button variant="outline" key={ext} onClick={() => void run(() => save(ext))}>
            {ext.toUpperCase()}
          </Button>
        ))}
      </div>
      {!table.system && (
        <>
          <label className="grid gap-2 border-t pt-4">
            {t(
              "Append records. Use field names or IDs as headers. Excel reads the first sheet.",
              "追加记录。表头使用字段名称或 ID，Excel 读取首个工作表。",
            )}
            <input
              type="file"
              accept=".json,.csv,.xlsx"
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = "";
                if (file) void run(() => read(file));
              }}
            />
          </label>
          {!!rows.length && (
            <>
              <div className="max-h-44 overflow-auto">
                <table className="text-xs">
                  <thead>
                    <tr>
                      {table.fields.map((f) => (
                        <th className="p-2" key={f.id}>
                          {f.name}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {rows.slice(0, 5).map((row, i) => (
                      <tr key={JSON.stringify([i, Object.keys(row)])}>
                        {table.fields.map((f) => (
                          <td key={f.id} className="max-w-40 truncate p-2">
                            {String(row[f.id] ?? "")}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <Button
                onClick={() =>
                  void run(async () => {
                    await call("import_rows", { ...source, rows, confirm: true });
                    stage([]);
                    refresh();
                    show(t("Imported", "已导入") + " " + rows.length);
                  })
                }
              >
                {t("Back up and append", "备份并追加")} · {rows.length}
              </Button>
            </>
          )}
          {message && <p role="status">{message}</p>}
        </>
      )}
    </>
  );
}

export function DataHubTools(props: Props) {
  const { spaceId, tableId, spaces } = props;
  const t = useBotvisText();
  const [panel, open] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, show] = useState("");
  const space = spaces.find((s) => s.id === spaceId)!;
  const table = space.tables.find((item) => item.id === tableId);
  const tools = [
    ["transfer", ArrowLeftRightIcon, t("Analyze & transfer", "统计与跨库")],
    ["files", ArrowUpDownIcon, t("Import / export", "导入导出")],
    ["permissions", ShieldCheckIcon, t("AI App access", "AI 应用授权")],
    ["backup", DatabaseBackupIcon, t("Backups", "备份恢复")],
    ["history", HistoryIcon, t("History", "操作记录")],
  ] as const;
  async function run(action: () => Promise<void>) {
    if (busy) return;
    show("");
    setBusy(true);
    try {
      await action();
    } catch (err) {
      show(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="flex flex-wrap items-center gap-1 border-b border-border pb-2">
      {tools.map(([id, Icon, title]) => (
        <Button
          variant="ghost-muted"
          key={id}
          size="sm"
          disabled={!table && (id === "transfer" || id === "files")}
          onClick={() => {
            show("");
            open(id);
          }}
        >
          <Icon />
          {title}
        </Button>
      ))}
      {panel && (
        <Dialog
          open
          onOpenChange={(v) => {
            if (!v && !busy) open("");
          }}
        >
          <DialogPopup showCloseButton={!busy}>
            <DialogHeader>
              <DialogTitle>
                {tools.find(([id]) => id === panel)?.[2]} · {space.name}
              </DialogTitle>
            </DialogHeader>
            <DialogPanel>
              <fieldset disabled={busy} className="grid min-w-0 gap-3 text-sm">
                {panel === "permissions" && <Permissions {...props} run={run} space={space} />}
                {panel === "backup" && <Backups {...props} run={run} />}
                {panel === "history" && <History {...props} />}
                {table && panel === "files" && <Files {...props} table={table} run={run} />}
                {table && panel === "transfer" && (
                  <DataHubTransferPanel {...props} table={table} run={run} />
                )}
              </fieldset>
              {busy && <p role="status">{t("Working…", "处理中…")}</p>}
              {error && (
                <p role="alert" className="mt-2 break-all text-destructive">
                  {error}
                </p>
              )}
            </DialogPanel>
          </DialogPopup>
        </Dialog>
      )}
    </div>
  );
}
