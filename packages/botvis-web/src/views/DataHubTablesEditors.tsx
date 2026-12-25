import { useState } from "react";
import { PlusIcon, Trash2Icon, XIcon } from "lucide-react";
import type { DataCall, DataField, DataRow, DataSpace, DataTable } from "@botvis/contracts";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Textarea } from "~/components/ui/textarea";
import { useBotvisText } from "../i18n.ts";
import {
  createFieldId,
  isBlank,
  localDateTime,
  needsConfirmation,
  normalizeFields,
  recordPatch,
  recordTitle,
  relationTarget,
} from "./DataHubTables.logic.ts";
import {
  Choice,
  Editor,
  Pager,
  useDataRead,
  type Page,
  type Preview,
} from "./DataHubTablesControls.tsx";

type Common = { call: DataCall; spaceId: string; close: () => void };
const types = {
  text: ["Text", "文本"],
  longText: ["Long text", "长文本"],
  number: ["Number", "数字"],
  boolean: ["Yes / No", "布尔值"],
  date: ["Date", "日期"],
  datetime: ["Date and time", "日期时间"],
  url: ["URL", "网址"],
  select: ["Single choice", "单选"],
  multiSelect: ["Multiple choice", "多选"],
  asset: ["Asset", "资产"],
  assets: ["Multiple assets", "多资产"],
  project: ["Project", "项目"],
  package: ["Package", "内容包"],
  relation: ["Relation", "关联记录"],
} as const satisfies Record<DataField["type"], readonly [string, string]>;

export const FIELD_TYPE_KEYS = Object.keys(types) as Array<DataField["type"]>;

export function typeLabel(type: DataField["type"], t: ReturnType<typeof useBotvisText>) {
  const [en, zh] = types[type];
  return t(en, zh);
}

function newField(name: string): DataField {
  return {
    id: createFieldId(),
    name,
    type: "text",
  };
}

export function TableEditor({
  call,
  spaceId,
  spaces,
  table,
  close,
  saved,
  remove,
}: Common & {
  remove: () => void;
  spaces: DataSpace[];
  table: DataTable | undefined;
  saved: (id: string) => void;
}) {
  const t = useBotvisText();
  const [name, setName] = useState(table?.name ?? "");
  const [fields, setFields] = useState(() => table?.fields ?? [newField(t("Name", "名称"))]);
  const [confirmed, setConfirmed] = useState(false);
  const normalized = normalizeFields(fields);
  const danger = !!table && needsConfirmation(table, normalized, spaceId);
  function replace(next: DataField[]) {
    setFields(next);
    setConfirmed(false);
  }
  const invalid =
    !normalized.length ||
    normalized.some(
      (field) =>
        !field.name ||
        (field.type === "relation" && !field.targetTableId) ||
        field.options?.length === 0,
    );
  return (
    <Editor
      title={table ? t("Edit table", "编辑表") : t("New table", "新建表")}
      close={close}
      disabled={!name.trim() || invalid || (danger && !confirmed)}
      danger={danger}
      submit={table ? t("Save changes", "保存更改") : t("Create table", "创建表")}
      save={async () => {
        const input = { spaceId, name: name.trim(), fields: normalized };
        if (table) {
          await call("alter_table", {
            ...input,
            tableId: table.id,
            ...(danger ? { confirm: true } : {}),
          });
          saved(table.id);
        } else {
          const result = (await call("create_table", input)) as { table: DataTable };
          saved(result.table.id);
        }
      }}
    >
      <label className="grid gap-1.5">
        {t("Table name", "表名")}
        <Input required value={name} onChange={(e) => setName(e.target.value)} />
      </label>
      <div className="grid gap-2">
        <h3 className="font-medium">
          {t("Fields", "字段")} · {fields.length}
        </h3>
        {fields.map((field, index) => {
          const update = (patch: Partial<DataField>) =>
            replace(fields.map((item) => (item.id === field.id ? { ...item, ...patch } : item)));
          const target = spaces.find((item) => item.id === (field.targetSpaceId ?? spaceId));
          const fieldName = t("Field name", "字段名称") + " " + (index + 1);
          return (
            <div
              key={field.id}
              className="grid min-w-0 gap-2 rounded-lg border border-border bg-muted/25 p-3"
            >
              <div className="grid min-w-0 grid-cols-[minmax(0,1fr)_minmax(0,40%)_auto] items-center gap-2">
                <Input
                  required
                  aria-label={fieldName}
                  placeholder={fieldName}
                  value={field.name}
                  onChange={(e) => update({ name: e.target.value })}
                />
                <Choice
                  label={t("Field type", "字段类型") + " " + (index + 1)}
                  value={field.type}
                  onChange={(value) => update({ type: value as DataField["type"] })}
                >
                  {Object.keys(types).map((key) => (
                    <option key={key} value={key}>
                      {typeLabel(key as DataField["type"], t)}
                    </option>
                  ))}
                </Choice>
                <Button
                  variant="ghost-destructive"
                  size="icon-sm"
                  aria-label={t("Remove field", "移除字段") + " " + (field.name || index + 1)}
                  onClick={() => replace(fields.filter((item) => item.id !== field.id))}
                >
                  <Trash2Icon />
                </Button>
              </div>
              {(field.type === "select" || field.type === "multiSelect") && (
                <label className="grid gap-1 text-xs">
                  {t("Choices, one per line", "选项，每行一个")}
                  <Textarea
                    required
                    rows={2}
                    value={field.options?.join("\n") ?? ""}
                    onChange={(e) => update({ options: e.target.value.split("\n") })}
                  />
                </label>
              )}
              {field.type === "relation" && (
                <div className="grid grid-cols-2 gap-2">
                  <Choice
                    label={t("Target space", "目标空间")}
                    value={target?.id ?? ""}
                    onChange={(id) => update({ targetSpaceId: id, targetTableId: "" })}
                  >
                    {spaces.map((space) => (
                      <option key={space.id} value={space.id}>
                        {space.name}
                      </option>
                    ))}
                  </Choice>
                  <Choice
                    label={t("Target table", "目标表")}
                    value={field.targetTableId ?? ""}
                    onChange={(id) => update({ targetTableId: id })}
                  >
                    <option value="">{t("Choose table", "选择表")}</option>
                    {target?.tables.map((item) => (
                      <option key={item.id} value={item.id}>
                        {item.name}
                      </option>
                    ))}
                  </Choice>
                </div>
              )}
              <label className="flex items-center gap-2 text-xs">
                <input
                  type="checkbox"
                  checked={!!field.required}
                  onChange={(e) => update({ required: e.target.checked })}
                />
                {t("Required", "必填")}
              </label>
            </div>
          );
        })}
        <Button variant="outline" size="sm" onClick={() => replace([...fields, newField("")])}>
          <PlusIcon />
          {t("Add field", "添加字段")}
        </Button>
      </div>
      {table && (
        <Button variant="ghost-destructive" onClick={remove}>
          <Trash2Icon />
          {t("Delete table", "删除表")}
        </Button>
      )}
      {danger && (
        <label className="flex items-start gap-2 text-destructive">
          <input
            type="checkbox"
            className="mt-1"
            checked={confirmed}
            onChange={(e) => setConfirmed(e.target.checked)}
          />
          {t(
            "These schema changes may discard or invalidate existing values. Apply anyway.",
            "字段变更可能导致现有数据丢失或失效。我确认应用更改。",
          )}
        </label>
      )}
    </Editor>
  );
}

function RelatedRows({
  call,
  target,
  selected,
  pick,
  preview,
}: {
  call: DataCall;
  target: { spaceId: string; tableId: string };
  selected: string[];
  pick: (row: DataRow) => void;
  preview: Preview;
}) {
  const t = useBotvisText();
  const [search, setSearch] = useState("");
  const [offset, setOffset] = useState(0);
  const limit = 6;
  const { data, error, loading } = useDataRead<Page>(
    call,
    "query",
    { ...target, search, offset, limit },
    0,
    search ? 200 : 0,
  );
  return (
    <div className="grid min-w-0 gap-2 rounded-lg border border-border p-2">
      <Input
        type="search"
        size="compact"
        aria-label={t("Search records", "搜索记录")}
        placeholder={t("Search records", "搜索记录")}
        value={search}
        onKeyDown={(e) => {
          if (e.key === "Enter") e.preventDefault();
        }}
        onChange={(e) => {
          setSearch(e.target.value);
          setOffset(0);
        }}
      />
      {error && (
        <span role="alert" className="text-destructive">
          {error}
        </span>
      )}
      {loading && <span role="status">{t("Loading…", "加载中…")}</span>}
      {data?.rows.map((row) => (
        <div key={row.id} className="flex min-w-0 items-center gap-2">
          {preview?.(row.id)}
          <button
            type="button"
            aria-pressed={selected.includes(row.id)}
            className="min-w-0 flex-1 cursor-pointer rounded-md px-2 py-1 text-left hover:bg-muted aria-pressed:bg-primary/10 aria-pressed:text-primary"
            onClick={() => pick(row)}
          >
            <span className="block truncate">{recordTitle(row)}</span>
            <span className="block truncate font-mono text-xs text-muted-foreground">{row.id}</span>
          </button>
        </div>
      ))}
      {data && !data.total && (
        <span className="text-muted-foreground">{t("No matches", "没有匹配项")}</span>
      )}
      {data && (offset > 0 || data.total > limit) && (
        <Pager offset={offset} limit={limit} total={data.total} change={setOffset} />
      )}
    </div>
  );
}

function ValueInput({
  field,
  value,
  change,
  call,
  spaceId,
  preview,
}: {
  field: DataField;
  value: unknown;
  change: (value: unknown) => void;
  call: DataCall;
  spaceId: string;
  preview: Preview;
}) {
  const t = useBotvisText();
  const [open, setOpen] = useState(false);
  const [titles, setTitles] = useState<Record<string, string>>({});
  const target = relationTarget(field, spaceId);
  const text = value == null ? "" : String(value);
  const selected: string[] = Array.isArray(value) ? value : text ? [text] : [];
  function toggle(id: string) {
    change(selected.includes(id) ? selected.filter((item) => item !== id) : [...selected, id]);
  }
  if (target) {
    const asset = field.type === "assets" || field.type === "asset" ? preview : undefined;
    const multi = field.type === "assets";
    return (
      <div className="grid min-w-0 gap-2">
        {selected.map((id) => (
          <div key={id} className="flex min-w-0 items-center gap-2 rounded-md bg-muted px-2 py-1">
            {asset?.(id)}
            <span className="flex-1 truncate">{titles[id] ?? id}</span>
            <Button
              size="icon-xs"
              variant="ghost"
              aria-label={t("Remove", "移除") + " " + id}
              onClick={() => (multi ? toggle(id) : change(null))}
            >
              <XIcon />
            </Button>
          </div>
        ))}
        <Button variant="outline" size="sm" aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? t("Close picker", "收起选择器") : t("Choose record", "选择记录")}
        </Button>
        {open && (
          <RelatedRows
            call={call}
            target={target}
            selected={selected}
            preview={asset}
            pick={(row) => {
              setTitles({ ...titles, [row.id]: recordTitle(row) });
              if (multi) toggle(row.id);
              else {
                change(row.id);
                setOpen(false);
              }
            }}
          />
        )}
      </div>
    );
  }
  if (field.type === "multiSelect")
    return (
      <div className="flex flex-wrap gap-2">
        {field.options?.map((option) => (
          <label
            key={option}
            className="flex items-center gap-1.5 rounded-md bg-muted px-2 py-1 break-all"
          >
            <input
              type="checkbox"
              checked={selected.includes(option)}
              onChange={() => toggle(option)}
            />
            {option}
          </label>
        ))}
      </div>
    );
  if (field.type === "select" || field.type === "boolean")
    return (
      <Choice label={field.name} value={text} onChange={change}>
        <option value="">–</option>
        {field.type === "boolean" ? (
          <>
            <option value="true">{t("Yes", "是")}</option>
            <option value="false">{t("No", "否")}</option>
          </>
        ) : (
          field.options?.map((option) => <option key={option}>{option}</option>)
        )}
      </Choice>
    );
  if (field.type === "longText")
    return (
      <Textarea aria-label={field.name} value={text} onChange={(e) => change(e.target.value)} />
    );
  return (
    <Input
      aria-label={field.name}
      type={field.type === "datetime" ? "datetime-local" : field.type}
      step="any"
      value={text}
      onChange={(e) => change(e.target.value)}
    />
  );
}

export function RecordEditor({
  call,
  spaceId,
  table,
  row,
  initialValues,
  preview,
  close,
  saved,
}: Common & {
  table: DataTable;
  row: DataRow | undefined;
  initialValues?: Record<string, unknown> | undefined;
  preview: Preview;
  saved: () => void;
}) {
  const t = useBotvisText();
  const [edits, setEdits] = useState<Record<string, unknown>>(() =>
    !row && initialValues ? { ...initialValues } : {},
  );
  function current(field: DataField) {
    if (Object.hasOwn(edits, field.id)) return edits[field.id];
    const value = row?.values[field.id];
    return field.type === "datetime" && typeof value === "string" ? localDateTime(value) : value;
  }
  return (
    <Editor
      title={row ? t("Edit record", "编辑记录") : t("New record", "新建记录")}
      close={close}
      submit={t("Save", "保存")}
      disabled={
        table.fields.some((field) => field.required && isBlank(current(field))) ||
        (!!row && !Object.keys(edits).length)
      }
      save={async () => {
        await call(row ? "update" : "insert", {
          spaceId,
          tableId: table.id,
          ...(row ? { id: row.id } : {}),
          values: recordPatch(table.fields, edits),
        });
        saved();
      }}
    >
      {row && <span className="text-xs break-all text-muted-foreground">ID · {row.id}</span>}
      {table.fields.map((field) => (
        <fieldset key={field.id} className="grid min-w-0 gap-1.5">
          <legend className="mb-1.5 break-words">
            {field.name} {field.required && <span className="text-destructive">*</span>}{" "}
            <span className="text-xs text-muted-foreground">{typeLabel(field.type, t)}</span>
          </legend>
          <ValueInput
            field={field}
            call={call}
            spaceId={spaceId}
            preview={preview}
            value={current(field)}
            change={(value) => setEdits({ ...edits, [field.id]: value })}
          />
        </fieldset>
      ))}
    </Editor>
  );
}
