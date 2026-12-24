import { useState } from "react";
import type { DataCall, DataSpace, DataTable } from "@botvis/contracts";
import { Button } from "~/components/ui/button";
import { useBotvisText } from "../i18n.ts";
import { Choice, Pager } from "./DataHubTablesControls.tsx";
import { matchFields } from "./DataHubTools.logic.ts";

type Props = {
  call: DataCall;
  spaceId: string;
  spaces: DataSpace[];
  table: DataTable;
  refresh: () => void;
  run: (action: () => Promise<void>) => Promise<void>;
};
type Report = {
  total: number;
  offset: number;
  limit: number;
  rows: Record<string, unknown>[];
  counts?: Record<string, number>;
  written?: number;
  preview?: boolean;
  valid?: boolean;
  error?: string;
  resumeOffset?: number;
  backupId?: string;
  planId?: string;
  schema?: { sourceOnly: string[]; targetOnly: string[]; changed: unknown[] };
};
const ops = [
  ["aggregate", "Aggregate", "分组统计"],
  ["joined", "Aggregate joined records", "跨库关联统计"],
  ["cross_query", "Join", "关联查询"],
  ["compare", "Compare", "比对"],
  ["validate", "Validate", "校验"],
  ["copy", "Copy", "复制"],
  ["merge", "Merge", "合并去重"],
  ["migrate", "Migrate", "迁移"],
] as const;

export function DataHubTransferPanel(props: Props) {
  const { spaces, spaceId, table } = props;
  const t = useBotvisText();
  const [op, setOp] = useState("aggregate");
  const [dest, setDest] = useState("");
  const write = ["copy", "merge", "migrate"].includes(op);
  const targets = spaces.flatMap((space) =>
    space.tables
      .filter((item) => !(space.id === spaceId && item.id === table.id) && !(write && item.system))
      .map((item) => ({
        key: JSON.stringify([space.id, item.id]),
        spaceId: space.id,
        table: item,
        label: space.name + " / " + item.name,
      })),
  );
  const target = targets.find((item) => item.key === dest) ?? targets[0];
  const needsTarget = op !== "aggregate" && op !== "validate";
  return (
    <>
      <span className="text-muted-foreground">
        {t("Source", "来源")} · {table.name}
      </span>
      <Choice label={t("Operation", "操作")} value={op} onChange={setOp}>
        {ops.map(([id, en, zh]) => (
          <option value={id} key={id}>
            {t(en, zh)}
          </option>
        ))}
      </Choice>
      {needsTarget && (
        <label className="grid gap-1">
          {t("Destination", "目标表")}
          <Choice label={t("Destination", "目标表")} value={target?.key ?? ""} onChange={setDest}>
            {targets.map((item) => (
              <option key={item.key} value={item.key}>
                {item.label}
              </option>
            ))}
          </Choice>
        </label>
      )}
      {needsTarget && !target ? (
        t("Create a second table first.", "请先创建另一张业务表。")
      ) : (
        <Operation
          key={op + target?.key}
          {...props}
          write={write}
          op={op}
          target={needsTarget ? target : undefined}
        />
      )}
    </>
  );
}

function Operation({
  op,
  write,
  table,
  spaceId,
  target,
  call,
  run,
  refresh,
}: Props & {
  op: string;
  write: boolean;
  target: { spaceId: string; table: DataTable } | undefined;
}) {
  const t = useBotvisText();
  const [metric, chooseMetric] = useState("count");
  const [groupBy, group] = useState("");
  const [column, setColumn] = useState("");
  const [left, setLeft] = useState(table.fields[0]?.id ?? "");
  const [right, setRight] = useState(target?.table.fields[0]?.id ?? "");
  const [mapping, map] = useState(() => (target ? matchFields(table, target.table) : {}));
  const [keyFieldId, setKey] = useState("");
  const [report, show] = useState<Report>();
  const aggregate = op === "aggregate" || op === "joined";
  const numeric = table.fields.filter((f) => f.type === "number");
  const input = {
    source: { spaceId, tableId: table.id },
    ...(target ? { target: { spaceId: target.spaceId, tableId: target.table.id } } : {}),
    ...(aggregate
      ? {
          metric,
          ...(op === "joined" ? { join: { leftFieldId: left, rightFieldId: right } } : {}),
          ...(groupBy ? { groupBy } : {}),
          ...(metric === "count" ? {} : { fieldId: column || numeric[0]?.id }),
        }
      : op === "cross_query"
        ? { join: { leftFieldId: left, rightFieldId: right } }
        : target
          ? {
              mapping: Object.fromEntries(Object.entries(mapping).filter(([, v]) => v)),
              ...(keyFieldId ? { keyFieldId } : {}),
            }
          : {}),
  };
  const query = (offset = 0, confirm = false) =>
    run(async () => {
      show(undefined);
      const result = (await call(aggregate ? "aggregate" : op, {
        ...input,
        offset,
        limit: 100,
        ...(confirm ? { confirm: true, planId: report?.planId } : {}),
      })) as Report;
      show(result);
      if (result.written) refresh();
    });
  const names: Record<string, string> = {
    insert: "新增",
    update: "更新",
    unchanged: "不变",
    conflict: "冲突",
    sourceOnly: "仅来源",
    targetOnly: "仅目标",
    equal: "相同",
    changed: "不同",
    count: "计数",
    sum: "求和",
    avg: "平均值",
    min: "最小值",
    max: "最大值",
  };
  const options = (item: DataTable) =>
    item.fields.map((f) => (
      <option key={f.id} value={f.id}>
        {f.name}
      </option>
    ));
  return (
    <>
      <div className="grid gap-2" onChange={() => show(undefined)}>
        {aggregate && (
          <>
            <Choice label={t("Group by", "分组字段")} value={groupBy} onChange={group}>
              <option value="">{t("All records", "全部记录")}</option>
              {options(table)}
            </Choice>
            <Choice label={t("Metric", "统计方式")} value={metric} onChange={chooseMetric}>
              {["count", "sum", "avg", "min", "max"].map((m) => (
                <option key={m} value={m} disabled={m !== "count" && !numeric.length}>
                  {t(m, names[m]!)}
                </option>
              ))}
            </Choice>
            {metric !== "count" && (
              <Choice
                label={t("Numeric field", "数字字段")}
                value={column || numeric[0]?.id || ""}
                onChange={setColumn}
              >
                {numeric.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.name}
                  </option>
                ))}
              </Choice>
            )}
          </>
        )}
        {target &&
          (op === "cross_query" || op === "joined" ? (
            <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-2">
              <Choice label={t("Source field", "源字段")} value={left} onChange={setLeft}>
                {options(table)}
              </Choice>
              =
              <Choice label={t("Target field", "目标字段")} value={right} onChange={setRight}>
                {options(target.table)}
              </Choice>
            </div>
          ) : (
            <>
              <p>{t("Match fields", "字段映射")}</p>
              {table.fields.map((f) => (
                <div className="grid grid-cols-2 items-center gap-2" key={f.id}>
                  <span className="truncate">{f.name} →</span>
                  <Choice
                    label={f.name}
                    value={mapping[f.id] ?? ""}
                    onChange={(v) => {
                      map({ ...mapping, [f.id]: v });
                      setKey("");
                    }}
                  >
                    <option value="">{t("Skip", "跳过")}</option>
                    {options(target.table)}
                  </Choice>
                </div>
              ))}
              <label className="grid gap-1">
                {t("Match records by", "匹配记录依据")}
                <Choice label={t("Key", "匹配键")} value={keyFieldId} onChange={setKey}>
                  <option value="">{t("Record ID", "记录 ID")}</option>
                  {target.table.fields
                    .filter(
                      (f) =>
                        Object.values(mapping).includes(f.id) &&
                        !["assets", "multiSelect"].includes(f.type),
                    )
                    .map((f) => (
                      <option key={f.id} value={f.id}>
                        {f.name}
                      </option>
                    ))}
                </Choice>
              </label>
            </>
          ))}
      </div>
      {write && (
        <p className="text-xs text-muted-foreground">
          {t(
            "Source records are kept. Each batch backs up the destination first. Only merge updates existing matches.",
            "保留源记录，每批写入前先备份目标空间。只有合并会更新已匹配的记录。",
          )}
        </p>
      )}
      <Button variant="outline" onClick={() => void query()}>
        {write ? t("Preview first batch", "预览首批变更") : t("Run", "执行查询")}
      </Button>
      {report && (
        <>
          <Pager {...report} change={(n) => void query(n)} />
          <div className="flex flex-wrap gap-2">
            {Object.entries(report.counts ?? {}).map(([key, value]) => (
              <span className="rounded-md bg-muted px-2 py-1 text-xs" key={key}>
                {t(key, names[key] ?? key)} · {value}
              </span>
            ))}
          </div>
          {report.schema && (
            <p className="text-xs text-muted-foreground">
              {t(
                "Fields only in source / target / changed",
                "仅源表字段 / 仅目标表字段 / 结构差异",
              )}{" "}
              · {report.schema.sourceOnly.length} / {report.schema.targetOnly.length} /{" "}
              {report.schema.changed.length}
            </p>
          )}
          {report.error && (
            <p role="alert" className="text-destructive">
              {report.error}
            </p>
          )}
          {!!report.written && (
            <p role="status">
              {t("Written", "已写入")} · {report.written} · {t("Backup", "备份")}{" "}
              {report.backupId?.slice(0, 8)}
            </p>
          )}
          {report.error && report.resumeOffset != null && (
            <Button onClick={() => void query(report.resumeOffset)}>
              {t("Preview remaining records", "预览剩余记录")}
            </Button>
          )}
          {write &&
            report.preview &&
            report.valid &&
            !!(report.counts?.insert || report.counts?.update) && (
              <Button onClick={() => void query(report.offset, true)}>
                {t("Confirm this batch", "确认写入本批")}
              </Button>
            )}
          <div className="max-h-64 divide-y overflow-auto rounded-md border text-xs">
            {report.rows.map((row) => (
              <div
                key={JSON.stringify([
                  row.sourceId,
                  row.sourceIds,
                  row.targetIds,
                  row.group,
                  (row.left as { id: string } | undefined)?.id,
                  (row.right as { id: string } | undefined)?.id,
                ])}
                className="flex justify-between gap-2 p-2 break-all"
              >
                {aggregate ? (
                  <>
                    <span>{String(row.group ?? t("Total", "合计"))}</span>
                    <strong>{String(row.value ?? "–")}</strong>
                  </>
                ) : op === "cross_query" ? (
                  <>
                    {["left", "right"].map((side) => (
                      <span key={side}>
                        {Object.values((row[side] as { values: Record<string, unknown> }).values)
                          .filter((v) => v != null)
                          .join(" · ")}
                      </span>
                    ))}
                  </>
                ) : (
                  <>
                    <span>
                      {String(
                        row.label ??
                          (Array.isArray(row.sourceIds) ? row.sourceIds[0] : null) ??
                          (Array.isArray(row.targetIds) ? row.targetIds[0] : ""),
                      )}
                    </span>
                    <span className="shrink-0 font-medium">
                      {t(String(row.status), names[String(row.status)] ?? String(row.status))}
                    </span>
                    {Array.isArray(row.issues) && !!row.issues.length && (
                      <span className="text-destructive">{row.issues.join(", ")}</span>
                    )}
                  </>
                )}
              </div>
            ))}
          </div>
        </>
      )}
    </>
  );
}
