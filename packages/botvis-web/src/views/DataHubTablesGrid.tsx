import { useState } from "react";
import {
  ArrowDownIcon,
  ArrowUpDownIcon,
  ArrowUpIcon,
  ListFilterIcon,
  LockKeyholeIcon,
  PencilIcon,
  PlusIcon,
  Settings2Icon,
  Trash2Icon,
  XIcon,
} from "lucide-react";
import type { DataCall, DataField, DataRow, DataTable } from "@botvis/contracts";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { useBotvisText } from "../i18n.ts";
import { isBlank, recordTitle, typedValue } from "./DataHubTables.logic.ts";
import {
  Choice,
  Editor,
  Pager,
  useDataRead,
  type Page,
  type Preview,
} from "./DataHubTablesControls.tsx";
import { RecordEditor, typeLabel } from "./DataHubTablesEditors.tsx";

type Filter = { fieldId: string; op: "eq" | "contains" | "gt" | "lt"; value: unknown };
type Sort = { fieldId: string; direction: "asc" | "desc" };
const limit = 25;

function FilterForm({ fields, add }: { fields: DataField[]; add: (filter: Filter) => void }) {
  const t = useBotvisText();
  const [id, setId] = useState("");
  const [op, setOp] = useState<Filter["op"]>("eq");
  const [value, setValue] = useState("");
  const field = fields.find((item) => item.id === id) ?? fields[0];
  if (!field) return null;
  const type = field.type;
  const inputType =
    type === "datetime" ? "datetime-local" : type === "number" || type === "date" ? type : "text";
  const numeric = type === "number" || type === "datetime" || type === "date";
  const array = type === "multiSelect" || type === "assets";
  return (
    <form
      className="flex flex-wrap items-center gap-2 rounded-lg bg-muted/40 p-2"
      onSubmit={(event) => {
        event.preventDefault();
        if (!isBlank(value))
          add({ fieldId: field.id, op: array ? "contains" : op, value: typedValue(type, value) });
      }}
    >
      <Choice
        label={t("Filter field", "筛选字段")}
        value={field.id}
        onChange={(next) => {
          const item = fields.find((f) => f.id === next);
          setId(next);
          setValue("");
          setOp(item?.type === "assets" || item?.type === "multiSelect" ? "contains" : "eq");
        }}
      >
        {fields.map((item) => (
          <option key={item.id} value={item.id}>
            {item.name}
          </option>
        ))}
      </Choice>
      <Choice
        label={t("Condition", "条件")}
        value={array ? "contains" : op}
        onChange={(next) => setOp(next as Filter["op"])}
      >
        {!array && <option value="eq">{t("Equals", "等于")}</option>}
        {!numeric && type !== "boolean" && (
          <option value="contains">{t("Contains", "包含")}</option>
        )}
        {numeric && (
          <>
            <option value="gt">{t("Greater than", "大于")}</option>
            <option value="lt">{t("Less than", "小于")}</option>
          </>
        )}
      </Choice>
      {type === "boolean" || field.options ? (
        <Choice label={t("Value", "值")} value={value} onChange={setValue}>
          <option value="">–</option>
          {type === "boolean" ? (
            <>
              <option value="true">{t("Yes", "是")}</option>
              <option value="false">{t("No", "否")}</option>
            </>
          ) : (
            field.options?.map((item) => <option key={item}>{item}</option>)
          )}
        </Choice>
      ) : (
        <div className="min-w-28 flex-1">
          <Input
            type={inputType}
            step="any"
            aria-label={t("Value", "值")}
            placeholder={t("Value", "值")}
            value={value}
            onChange={(e) => setValue(e.target.value)}
          />
        </div>
      )}
      <Button size="sm" type="submit" disabled={isBlank(value)}>
        {t("Apply", "应用")}
      </Button>
    </form>
  );
}

function display(value: unknown, t: ReturnType<typeof useBotvisText>): string {
  if (isBlank(value)) return "–";
  if (typeof value === "boolean") return value ? t("Yes", "是") : t("No", "否");
  if (Array.isArray(value)) return value.join(", ");
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

function Cell({ field, value, preview }: { field: DataField; value: unknown; preview: Preview }) {
  const t = useBotvisText();
  const text = display(value, t);
  const images =
    preview && (field.type === "asset" || field.type === "assets") && !isBlank(value)
      ? Array.isArray(value)
        ? value
        : [value]
      : [];
  return (
    <td className="max-w-72 min-w-28 px-3 py-2.5">
      <div className="flex items-center gap-1.5">
        {images
          .slice(0, 3)
          .map((id) => typeof id === "string" && <span key={id}>{preview?.(id, true)}</span>)}
        {images.length ? (
          images.length > 3 ? (
            <span>+{images.length - 3}</span>
          ) : null
        ) : field.type === "select" && !isBlank(value) ? (
          <span className="inline-block max-w-full truncate rounded-md border border-border/60 bg-muted px-2 py-0.5 font-medium text-foreground">
            {text}
          </span>
        ) : field.type === "url" && /^https?:\/\//i.test(text) ? (
          <a
            className="truncate text-primary underline-offset-2 hover:underline"

            href={text}
            target="_blank"
            rel="noreferrer"
          >
            {text}
          </a>
        ) : (
          <span className="truncate">{text}</span>
        )}
      </div>
    </td>
  );
}

export function DataGrid({
  call,
  table,
  spaceId,
  revision,
  preview,
  editTable,
  refresh,
}: {
  call: DataCall;
  table: DataTable;
  spaceId: string;
  revision: number;
  preview: Preview;
  editTable: () => void;
  refresh: () => void;
}) {
  const t = useBotvisText();
  const [offset, setOffset] = useState(0);
  const [search, setSearch] = useState("");
  const [sort, setSort] = useState<Sort>();
  const [filters, setFilters] = useState<Filter[]>([]);
  const [filtering, setFiltering] = useState(false);
  const [editor, setEditor] = useState<"new" | DataRow>();
  const [deleting, setDeleting] = useState<DataRow>();
  const { data, loading, error } = useDataRead<Page>(
    call,
    "query",
    {
      spaceId,
      tableId: table.id,
      limit,
      offset,
      ...(search.trim() ? { search: search.trim() } : {}),
      ...(sort ? { sort } : {}),
      ...(filters.length ? { filters } : {}),
    },
    revision,
    search ? 200 : 0,
  );
  const assets = spaceId === "hub" && table.id === "assets" && preview;
  function order(fieldId: string) {
    setSort(
      sort?.fieldId !== fieldId
        ? { fieldId, direction: "asc" }
        : sort.direction === "asc"
          ? { fieldId, direction: "desc" }
          : undefined,
    );
    setOffset(0);
  }
  function clear() {
    setSearch("");
    setFilters([]);
    setOffset(0);
    setFiltering(false);
  }
  const operators = { eq: "=", lt: "<", gt: ">", contains: t("contains", "包含") };
  return (
    <section className="grid min-w-0 gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="min-w-0 truncate font-semibold">{table.name}</h3>
        {table.system ? (
          <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
            <LockKeyholeIcon className="size-3" />
            {t("Read only", "只读")}
          </span>
        ) : (
          <>
            <Button variant="ghost-muted" size="compact" onClick={editTable}>
              <Settings2Icon />
              {t("Edit table", "编辑表")}
            </Button>
            <div className="ml-auto">
              <Button size="sm" onClick={() => setEditor("new")}>
                <PlusIcon />
                {t("New record", "新建记录")}
              </Button>
            </div>
          </>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <div className="min-w-32 flex-1">
          <Input
            type="search"
            value={search}
            placeholder={t("Search records…", "搜索记录…")}
            aria-label={t("Search records", "搜索记录")}
            onChange={(e) => {
              setSearch(e.target.value);
              setOffset(0);
            }}
          />
        </div>
        <Button
          size="sm"
          variant={filtering ? "secondary" : "outline"}
          aria-expanded={filtering}
          disabled={!table.fields.length}
          onClick={() => setFiltering(!filtering)}
        >
          <ListFilterIcon />
          {t("Filter", "筛选")}
        </Button>
        {(search || filters.length > 0) && (
          <Button size="compact" variant="ghost" onClick={clear}>
            {t("Clear", "清空")}
          </Button>
        )}
      </div>
      {filtering && (
        <FilterForm
          fields={table.fields}
          add={(filter) => {
            setFilters([
              ...filters.filter((item) => JSON.stringify(item) !== JSON.stringify(filter)),
              filter,
            ]);
            setOffset(0);
            setFiltering(false);
          }}
        />
      )}
      {!!filters.length && (
        <div className="flex flex-wrap gap-1.5">
          {filters.map((filter, index) => (
            <button
              key={JSON.stringify(filter)}
              type="button"
              className="flex max-w-full cursor-pointer items-center gap-1.5 rounded-md bg-primary/10 px-2 py-1 text-xs text-primary hover:bg-primary/15"
              onClick={() => {
                setFilters(filters.filter((_, i) => i !== index));
                setOffset(0);
              }}
            >
              <span className="truncate">
                {table.fields.find((field) => field.id === filter.fieldId)?.name}{" "}
                {operators[filter.op]} {display(filter.value, t)}
              </span>
              <XIcon className="size-3 shrink-0" />
            </button>
          ))}
        </div>
      )}
      <div className="min-w-0 overflow-hidden rounded-lg border border-border" aria-busy={loading}>
        <div className="max-h-[55vh] overflow-auto">
          <table className="w-full text-left text-xs">
            <thead className="sticky top-0 z-10 bg-muted text-muted-foreground">
              <tr>
                {assets && <th className="px-3">{t("Preview", "预览")}</th>}
                {table.fields.map((field) => {
                  const direction = sort?.fieldId === field.id ? sort.direction : undefined;
                  const Icon =
                    direction === "asc"
                      ? ArrowUpIcon
                      : direction === "desc"
                        ? ArrowDownIcon
                        : ArrowUpDownIcon;
                  return (
                    <th
                      key={field.id}
                      scope="col"
                      aria-sort={
                        direction === "asc"
                          ? "ascending"
                          : direction === "desc"
                            ? "descending"
                            : "none"
                      }
                    >
                      <button
                        type="button"
                        aria-description={typeLabel(field.type, t)}
                        className="flex w-full cursor-pointer items-center gap-2 px-3 py-2.5 text-left font-medium whitespace-nowrap hover:text-foreground"
                        onClick={() => order(field.id)}
                      >
                        {field.name}
                        {field.required ? " *" : ""}
                        <Icon className="size-3.5 shrink-0" />
                      </button>
                    </th>
                  );
                })}
                {!table.system && (
                  <th className="sticky right-0 bg-muted px-3 text-right font-medium">
                    {t("Actions", "操作")}
                  </th>
                )}
              </tr>
            </thead>
            <tbody className="divide-y divide-border/70">
              {data?.rows.map((row) => (
                <tr key={row.id} className="hover:bg-muted/30">
                  {assets && <td className="px-3">{assets(row.id)}</td>}
                  {table.fields.map((field) => (
                    <Cell
                      key={field.id}
                      field={field}
                      value={row.values[field.id]}
                      preview={preview}
                    />
                  ))}
                  {!table.system && (
                    <td className="sticky right-0 w-px bg-background px-2">
                      <div className="flex justify-end gap-1">
                        <Button
                          variant="ghost-muted"
                          size="icon-sm"
                          aria-label={t("Edit", "编辑") + " " + recordTitle(row)}
                          onClick={() => setEditor(row)}
                        >
                          <PencilIcon />
                        </Button>
                        <Button
                          variant="ghost-destructive"
                          size="icon-sm"
                          aria-label={t("Delete", "删除") + " " + recordTitle(row)}
                          onClick={() => setDeleting(row)}
                        >
                          <Trash2Icon />
                        </Button>
                      </div>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {error && (
          <p className="p-4 text-sm break-all text-destructive" role="alert">
            {error}
          </p>
        )}
        {loading && !data && (
          <p role="status" className="py-10 text-center text-sm text-muted-foreground">
            {t("Loading…", "加载中…")}
          </p>
        )}
        {data && !data.rows.length && (
          <div className="py-10 text-center text-sm text-muted-foreground">
            {offset || filters.length || search
              ? t("No matching records", "没有匹配的记录")
              : t("No records yet", "暂无记录")}
          </div>
        )}
        {data && (
          <div className="border-t border-border p-2">
            <Pager limit={limit} offset={offset} total={data.total} change={setOffset} />
          </div>
        )}
      </div>
      {editor && (
        <RecordEditor
          call={call}
          table={table}
          spaceId={spaceId}
          preview={preview}
          row={editor === "new" ? undefined : editor}
          close={() => setEditor(undefined)}
          saved={() => {
            if (editor === "new") setOffset(0);
            refresh();
          }}
        />
      )}
      {deleting && (
        <Editor
          title={t("Delete record?", "删除记录？")}
          danger
          submit={t("Delete", "删除")}
          close={() => setDeleting(undefined)}
          save={async () => {
            await call("delete", { spaceId, tableId: table.id, id: deleting.id });
            if (data?.rows.length === 1) setOffset(Math.max(0, offset - limit));
            refresh();
          }}
        >
          <span className="break-all">{recordTitle(deleting)}</span>
          <span className="text-xs break-all text-muted-foreground">{deleting.id}</span>
          {t("This record will be permanently deleted.", "此记录将被永久删除。")}
        </Editor>
      )}
    </section>
  );
}
