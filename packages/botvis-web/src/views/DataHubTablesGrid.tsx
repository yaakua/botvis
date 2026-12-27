import { Fragment, useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import {
  ArrowDownIcon,
  ArrowUpDownIcon,
  ArrowUpIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  Columns3Icon,
  EyeIcon,
  GripVerticalIcon,
  ImageIcon,
  LayersIcon,
  Link2Icon,
  ListFilterIcon,
  LockKeyholeIcon,
  Maximize2Icon,
  PencilIcon,
  PlusIcon,
  Rows3Icon,
  Settings2Icon,
  Trash2Icon,
  XIcon,
} from "lucide-react";
import type {
  DataCall,
  DataField,
  DataRow,
  DataSpace,
  DataSummaryOp,
  DataTable,
  DataViewConfig,
  DataViewFilter,
  DataViewType,
} from "@botvis/contracts";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { lockResizeCursor } from "~/lib/resizeCursor";
import { useBotvisText } from "../i18n.ts";
import {
  availableSummaryOps,
  clampColumnWidth,
  computeColumnSummary,
  createViewConfig,
  createViewId,
  defaultColumnWidth,
  defaultCoverField,
  defaultKanbanField,
  defaultSummaryOp,
  formatCellText,
  formatSummaryNumber,
  groupRowsByField,
  isBlank,
  isGroupableField,
  isInlineEditableField,
  isLargeContent,
  isRelationLookupField,
  localDateTime,
  optionBadgeClass,
  recordTitle,
  relationTarget,
  reorderFieldIds,
  resolveTableViews,
  saveCachedTableViews,
  typedValue,
  visibleOrderedFields,
  type RowDensity,
  type TableViewPrefs,
} from "./DataHubTables.logic.ts";
import {
  Choice,
  Editor,
  Pager,
  useDataRead,
  type Page,
  type Preview,
} from "./DataHubTablesControls.tsx";
import { RecordEditor, typeLabel } from "./DataHubTablesEditors.tsx";
import {
  CellDetailDialog,
  RecordDetailDialog,
  type ResolveRelationTitle,
} from "./DataHubTablesInspectors.tsx";
import {
  ColumnConfigPanel,
  InlineNewRow,
  QuickAddFieldDialog,
  relationTargetKey,
  type RelationOption,
  type RelationOptionsMap,
} from "./DataHubTablesQuickAdd.tsx";
import { DataHubGalleryView } from "./DataHubGalleryView.tsx";
import { DataHubKanbanView } from "./DataHubKanbanView.tsx";
import { DataHubViewTabs } from "./DataHubViewTabs.tsx";

type Filter = DataViewFilter;
type CellCoord = { rowId: string; fieldId: string };
type EditingCell = {
  rowId: string;
  fieldId: string;
  draft: unknown;
  saving: boolean;
  error: string;
};

const EMPTY_RELATION_OPTIONS: RelationOptionsMap = new Map();

function useRelationOptions(
  call: DataCall,
  spaceId: string,
  fields: readonly DataField[],
  revision: number,
): {
  optionsMap: RelationOptionsMap;
  resolveRelationTitle: ResolveRelationTitle;
} {
  const targetsKey = useMemo(() => {
    const seen = new Map<string, { spaceId: string; tableId: string }>();
    for (const field of fields) {
      if (!isRelationLookupField(field)) continue;
      const target = relationTarget(field, spaceId);
      if (!target || !target.tableId) continue;
      const key = `${target.spaceId}::${target.tableId}`;
      if (!seen.has(key)) seen.set(key, target);
    }
    return JSON.stringify(Array.from(seen.entries()));
  }, [fields, spaceId]);

  const [state, setState] = useState<{
    key: string;
    revision: number;
    map: Map<string, RelationOption[]>;
  }>(() => ({ key: "", revision: -1, map: new Map() }));

  const fetchTarget = useEffectEvent(
    (target: { spaceId: string; tableId: string }) =>
      call("query", {
        spaceId: target.spaceId,
        tableId: target.tableId,
        limit: 500,
        offset: 0,
      }) as Promise<Page>,
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Loads referenced table titles in batch for relation/project/package columns.
  useEffect(() => {
    const targets = JSON.parse(targetsKey) as Array<
      readonly [string, { spaceId: string; tableId: string }]
    >;
    if (!targets.length) return;
    let active = true;
    void Promise.all(
      targets.map(async ([key, target]) => {
        try {
          const page = await fetchTarget(target);
          const options: RelationOption[] = page.rows.map((row) => ({
            id: row.id,
            title: recordTitle(row),
          }));
          return [key, options] as const;
        } catch {
          return [key, [] as RelationOption[]] as const;
        }
      }),
    ).then((entries) => {
      if (!active) return;
      setState({ key: targetsKey, revision, map: new Map(entries) });
    });
    return () => {
      active = false;
    };
  }, [targetsKey, revision]);

  const optionsMap: RelationOptionsMap =
    targetsKey === "[]"
      ? EMPTY_RELATION_OPTIONS
      : state.key === targetsKey
        ? state.map
        : EMPTY_RELATION_OPTIONS;

  const titleLookup = useMemo(() => {
    const map = new Map<string, Map<string, string>>();
    for (const [key, list] of optionsMap.entries()) {
      map.set(key, new Map(list.map((item) => [item.id, item.title])));
    }
    return map;
  }, [optionsMap]);

  const resolveRelationTitle: ResolveRelationTitle = (field, id) => {
    const key = relationTargetKey(field, spaceId);
    if (!key) return undefined;
    return titleLookup.get(key)?.get(id);
  };

  return { optionsMap, resolveRelationTitle };
}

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
  const formatted = formatCellText(value, { yes: t("Yes", "是"), no: t("No", "否") });
  return formatted || "–";
}

function summaryOpLabel(op: DataSummaryOp, t: ReturnType<typeof useBotvisText>): string {
  switch (op) {
    case "none":
      return t("None", "无");
    case "count":
      return t("Count", "计数");
    case "filled":
      return t("Filled", "已填");
    case "empty":
      return t("Empty", "未填");
    case "sum":
      return t("Sum", "求和");
    case "avg":
      return t("Avg", "均值");
    case "min":
      return t("Min", "最小");
    case "max":
      return t("Max", "最大");
  }
}

function InlineCellEditor({
  field,
  editing,
  relationOptions,
  onChange,
  onCommit,
  onCancel,
}: {
  field: DataField;
  editing: EditingCell;
  relationOptions: readonly RelationOption[];
  onChange: (draft: unknown) => void;
  onCommit: (nextDraft?: unknown, moveDelta?: -1 | 0 | 1) => void;
  onCancel: () => void;
}) {
  const t = useBotvisText();
  const textVal = editing.draft == null ? "" : String(editing.draft);

  if (field.type === "select") {
    return (
      <div className="grid gap-1">
        <select
          aria-label={field.name}
          autoFocus
          disabled={editing.saving}
          value={textVal}
          onChange={(e) => onCommit(e.target.value, 0)}
          onBlur={() => onCancel()}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.preventDefault();
              onCancel();
            } else if (e.key === "Tab") {
              e.preventDefault();
              onCommit(editing.draft, e.shiftKey ? -1 : 1);
            }
          }}
          className="h-7 w-full min-w-0 rounded border border-primary bg-background px-1.5 text-xs text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
        >
          {!field.required && <option value="">–</option>}
          {field.options?.map((opt) => (
            <option key={opt} value={opt}>
              {opt}
            </option>
          ))}
        </select>
        {editing.error && (
          <span role="alert" className="text-[11px] text-destructive">
            {editing.error}
          </span>
        )}
      </div>
    );
  }

  if (isRelationLookupField(field)) {
    return (
      <div className="grid gap-1">
        <select
          aria-label={field.name}
          autoFocus
          disabled={editing.saving}
          value={textVal}
          onChange={(e) => onCommit(e.target.value, 0)}
          onBlur={() => onCancel()}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.preventDefault();
              onCancel();
            } else if (e.key === "Tab") {
              e.preventDefault();
              onCommit(editing.draft, e.shiftKey ? -1 : 1);
            }
          }}
          className="h-7 w-full min-w-0 rounded border border-primary bg-background px-1.5 text-xs text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
        >
          {!field.required && <option value="">–</option>}
          {relationOptions.map((opt) => (
            <option key={opt.id} value={opt.id}>
              {opt.title}
            </option>
          ))}
        </select>
        {editing.error && (
          <span role="alert" className="text-[11px] text-destructive">
            {editing.error}
          </span>
        )}
      </div>
    );
  }

  if (field.type === "multiSelect") {
    const selected = Array.isArray(editing.draft) ? (editing.draft as string[]) : [];
    return (
      <div
        className="grid gap-1.5 rounded-md border border-primary bg-background p-2 shadow-sm"
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.preventDefault();
            onCancel();
          } else if (e.key === "Enter") {
            e.preventDefault();
            onCommit(selected, 0);
          }
        }}
      >
        <div className="flex flex-wrap gap-1">
          {field.options?.map((opt) => {
            const active = selected.includes(opt);
            return (
              <button
                key={opt}
                type="button"
                disabled={editing.saving}
                onClick={() =>
                  onChange(active ? selected.filter((item) => item !== opt) : [...selected, opt])
                }
                className={`cursor-pointer rounded border px-1.5 py-0.5 text-[11px] font-medium transition ${
                  active
                    ? optionBadgeClass(field, opt)
                    : "border-border bg-muted/40 text-muted-foreground hover:bg-muted"
                }`}
              >
                {opt}
              </button>
            );
          })}
        </div>
        {editing.error && (
          <span role="alert" className="text-[11px] text-destructive">
            {editing.error}
          </span>
        )}
        <div className="flex items-center justify-end gap-1">
          <Button
            type="button"
            size="compact"
            variant="ghost"
            disabled={editing.saving}
            onClick={onCancel}
          >
            {t("Cancel", "取消")}
          </Button>
          <Button
            type="button"
            size="compact"
            disabled={editing.saving}
            onClick={() => onCommit(selected, 0)}
          >
            <CheckIcon className="size-3" />
            {t("Save", "保存")}
          </Button>
        </div>
      </div>
    );
  }

  if (field.type === "longText") {
    return (
      <div className="grid gap-1.5">
        <textarea
          aria-label={field.name}
          autoFocus
          rows={4}
          disabled={editing.saving}
          value={textVal}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.preventDefault();
              onCancel();
            } else if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
              e.preventDefault();
              onCommit(editing.draft, 0);
            }
          }}
          className="w-full min-w-0 resize-y rounded border border-primary bg-background p-2 text-xs leading-relaxed text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
        />
        {editing.error && (
          <span role="alert" className="text-[11px] text-destructive">
            {editing.error}
          </span>
        )}
        <div className="flex items-center justify-between gap-2">
          <span className="text-[10px] text-muted-foreground">
            {t("Ctrl/⌘+Enter to save · Esc", "⌘/Ctrl+Enter 保存 · Esc 取消")}
          </span>
          <div className="flex items-center gap-1">
            <Button
              type="button"
              size="compact"
              variant="ghost"
              disabled={editing.saving}
              onClick={onCancel}
            >
              {t("Cancel", "取消")}
            </Button>
            <Button
              type="button"
              size="compact"
              disabled={editing.saving}
              onClick={() => onCommit(editing.draft, 0)}
            >
              {t("Save", "保存")}
            </Button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="grid gap-1">
      <input
        aria-label={field.name}
        autoFocus
        disabled={editing.saving}
        type={
          field.type === "datetime"
            ? "datetime-local"
            : field.type === "number" || field.type === "date" || field.type === "url"
              ? field.type
              : "text"
        }
        step={field.type === "number" ? "any" : undefined}
        value={textVal}
        onChange={(e) => onChange(e.target.value)}
        onBlur={() => onCommit(editing.draft, 0)}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.preventDefault();
            onCancel();
          } else if (e.key === "Enter") {
            e.preventDefault();
            onCommit(editing.draft, 0);
          } else if (e.key === "Tab") {
            e.preventDefault();
            onCommit(editing.draft, e.shiftKey ? -1 : 1);
          }
        }}
        className="h-7 w-full min-w-0 rounded border border-primary bg-background px-2 text-xs text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
      />
      {editing.error && (
        <span role="alert" className="text-[11px] text-destructive">
          {editing.error}
        </span>
      )}
    </div>
  );
}

function Cell({
  field,
  value,
  density,
  writable,
  selected,
  editing,
  preview,
  resolveRelationTitle,
  relationOptions,
  onSelect,
  onStartEdit,
  onToggleBoolean,
  onInspect,
  onEditChange,
  onEditCommit,
  onEditCancel,
}: {
  field: DataField;
  value: unknown;
  density: RowDensity;
  writable: boolean;
  selected: boolean;
  editing: EditingCell | null;
  preview: Preview;
  resolveRelationTitle: ResolveRelationTitle;
  relationOptions: readonly RelationOption[];
  onSelect: () => void;
  onStartEdit: () => void;
  onToggleBoolean: (next: boolean) => void;
  onInspect: () => void;
  onEditChange: (draft: unknown) => void;
  onEditCommit: (nextDraft?: unknown, moveDelta?: -1 | 0 | 1) => void;
  onEditCancel: () => void;
}) {
  const t = useBotvisText();
  const blank = isBlank(value);
  const text = display(value, t);
  const resolvedRel =
    !blank && isRelationLookupField(field) && typeof value === "string"
      ? resolveRelationTitle(field, value)
      : undefined;
  const large = !blank && isLargeContent(field, text);
  const images =
    preview && (field.type === "asset" || field.type === "assets") && !blank
      ? Array.isArray(value)
        ? value
        : [value]
      : [];
  const inspectLabel = `${field.name}: ${t("View full content", "查看完整内容")}`;
  const canInlineEdit = writable && isInlineEditableField(field);
  const padY = density === "compact" ? "py-1.5" : density === "tall" ? "py-3" : "py-2.5";

  const textWrapClass =
    density === "tall"
      ? "line-clamp-4 whitespace-pre-wrap break-words"
      : density === "medium" && field.type === "longText"
        ? "line-clamp-2 whitespace-pre-wrap break-words"
        : "block truncate";

  if (editing) {
    return (
      <td className="bg-primary/5 px-2 py-1.5 align-top ring-2 ring-primary/60 ring-inset">
        <InlineCellEditor
          field={field}
          editing={editing}
          relationOptions={relationOptions}
          onChange={onEditChange}
          onCommit={onEditCommit}
          onCancel={onEditCancel}
        />
      </td>
    );
  }

  return (
    <td
      tabIndex={0}
      onClick={onSelect}
      onDoubleClick={(event) => {
        event.stopPropagation();
        if (canInlineEdit && field.type !== "boolean") {
          onStartEdit();
        } else if (!blank) {
          onInspect();
        }
      }}
      onKeyDown={(event) => {
        if (event.target !== event.currentTarget) return;
        if (event.key === "Enter" && canInlineEdit) {
          event.preventDefault();
          if (field.type === "boolean") onToggleBoolean(!(value === true));
          else onStartEdit();
        } else if (event.key === " " && !blank) {
          event.preventDefault();
          onInspect();
        }
      }}
      className={`group/cell relative px-3 ${padY} align-top outline-none ${
        selected ? "bg-primary/5 ring-2 ring-primary/55 ring-inset" : ""
      }`}
    >
      {field.type === "boolean" ? (
        <div className="flex items-center gap-2">
          {writable ? (
            <label
              className="inline-flex cursor-pointer items-center gap-1.5 select-none"
              onClick={(e) => e.stopPropagation()}
            >
              <input
                type="checkbox"
                aria-label={field.name}
                checked={value === true}
                onChange={(e) => onToggleBoolean(e.target.checked)}
                className="size-3.5 cursor-pointer accent-primary"
              />
              <span className="text-xs text-foreground">
                {value === true ? t("Yes", "是") : t("No", "否")}
              </span>
            </label>
          ) : (
            <span className="text-xs">{blank ? "–" : text}</span>
          )}
        </div>
      ) : blank ? (
        <span className="text-muted-foreground/70">–</span>
      ) : images.length ? (
        <div className="flex items-center gap-1.5">
          {images
            .slice(0, 3)
            .map((id) => typeof id === "string" && <span key={id}>{preview?.(id, true)}</span>)}
          {images.length > 3 ? (
            <span className="text-muted-foreground">+{images.length - 3}</span>
          ) : null}
          <Button
            type="button"
            variant="ghost-muted"
            size="icon-xs"
            aria-label={inspectLabel}
            className="ml-auto shrink-0 opacity-0 transition-opacity group-hover/cell:opacity-100 focus-visible:opacity-100"
            onClick={(e) => {
              e.stopPropagation();
              onInspect();
            }}
          >
            <Maximize2Icon className="size-3" />
          </Button>
        </div>
      ) : field.type === "url" && /^https?:\/\//i.test(text) ? (
        <div className="flex items-center gap-1.5">
          <a
            className="min-w-0 flex-1 truncate text-primary underline-offset-2 hover:underline"
            href={text}
            target="_blank"
            rel="noreferrer"
            onClick={(e) => e.stopPropagation()}
          >
            {text}
          </a>
          <Button
            type="button"
            variant="ghost-muted"
            size="icon-xs"
            aria-label={inspectLabel}
            className={`shrink-0 transition-opacity ${
              selected
                ? "opacity-80"
                : "opacity-0 group-hover/cell:opacity-100 focus-visible:opacity-100"
            }`}
            onClick={(e) => {
              e.stopPropagation();
              onInspect();
            }}
          >
            <Maximize2Icon className="size-3" />
          </Button>
        </div>
      ) : (
        <div className="flex items-start gap-1.5">
          <div className="min-w-0 flex-1">
            {field.type === "select" ? (
              <span
                className={`inline-block max-w-full truncate rounded-md border px-2 py-0.5 font-medium ${optionBadgeClass(field, String(value))}`}
              >
                {text}
              </span>
            ) : field.type === "multiSelect" && Array.isArray(value) ? (
              <div
                className={`flex gap-1 ${
                  density === "compact" ? "flex-nowrap overflow-hidden" : "flex-wrap"
                }`}
              >
                {value.map((item) => {
                  const opt = String(item);
                  return (
                    <span
                      key={opt}
                      className={`inline-block max-w-full shrink-0 truncate rounded-md border px-1.5 py-0.5 text-[11px] font-medium ${optionBadgeClass(field, opt)}`}
                    >
                      {opt}
                    </span>
                  );
                })}
              </div>
            ) : isRelationLookupField(field) && typeof value === "string" ? (
              <span className="inline-flex max-w-full items-center gap-1 rounded-md border border-primary/20 bg-primary/8 px-2 py-0.5 font-medium text-foreground">
                <Link2Icon className="size-3 shrink-0 text-primary" />
                <span className="truncate">{resolvedRel ?? value}</span>
              </span>
            ) : (
              <span className={textWrapClass}>{text}</span>
            )}
          </div>
          <Button
            type="button"
            variant="ghost-muted"
            size="icon-xs"
            aria-label={inspectLabel}
            className={`mt-0.5 shrink-0 transition-opacity ${
              large || selected
                ? "opacity-55 hover:opacity-100"
                : "opacity-0 group-hover/cell:opacity-90 focus-visible:opacity-100"
            }`}
            onClick={(e) => {
              e.stopPropagation();
              onInspect();
            }}
          >
            <Maximize2Icon className="size-3" />
          </Button>
        </div>
      )}
    </td>
  );
}

export function DataGrid({
  call,
  table,
  spaceId,
  spaces = [],
  revision,
  preview,
  editTable,
  refresh,
}: {
  call: DataCall;
  table: DataTable;
  spaceId: string;
  spaces?: DataSpace[];
  revision: number;
  preview: Preview;
  editTable: () => void;
  refresh: () => void;
}) {
  const t = useBotvisText();
  const writable = !table.system;
  const [views, setViews] = useState<DataViewConfig[]>(() =>
    resolveTableViews(spaceId, table, t("Grid view", "表格视图")),
  );
  const [activeViewId, setActiveViewId] = useState<string>(() => views[0]?.id ?? "v_default");
  const [offset, setOffset] = useState(0);
  const [search, setSearch] = useState("");
  const [filtering, setFiltering] = useState(false);
  const [configuringColumns, setConfiguringColumns] = useState(false);
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>({});
  const [editor, setEditor] = useState<
    { mode: "new"; initialValues?: Record<string, unknown> } | { mode: "edit"; row: DataRow }
  >();
  const [deleting, setDeleting] = useState<DataRow>();
  const [bulkDeleting, setBulkDeleting] = useState(false);
  const [selectedRowIds, setSelectedRowIds] = useState<string[]>([]);
  const [addingInline, setAddingInline] = useState(false);
  const [addingColumn, setAddingColumn] = useState(false);
  const [activeCell, setActiveCell] = useState<CellCoord | null>(null);
  const [editingCell, setEditingCell] = useState<EditingCell | null>(null);
  const [localOverrides, setLocalOverrides] = useState<{
    forData: Page | undefined;
    map: Record<string, Record<string, unknown>>;
  }>({ forData: undefined, map: {} });
  const [draggingColId, setDraggingColId] = useState<string | null>(null);
  const [dragOverColId, setDragOverColId] = useState<string | null>(null);
  const [inspectedCell, setInspectedCell] = useState<{ row: DataRow; field: DataField }>();
  const [inspectedRow, setInspectedRow] = useState<DataRow>();
  const resizeStateRef = useRef<{
    fieldId: string;
    pointerId: number;
    startX: number;
    startWidth: number;
    target: HTMLDivElement;
    releaseCursor: () => void;
    onBlur: () => void;
  } | null>(null);
  const saveViewsTimerRef = useRef<number | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Clean up debounced view save timer and active resize cursor lock on unmount.
  useEffect(() => {
    return () => {
      if (saveViewsTimerRef.current !== null) window.clearTimeout(saveViewsTimerRef.current);
      const active = resizeStateRef.current;
      if (active) {
        resizeStateRef.current = null;
        window.removeEventListener("blur", active.onBlur);
        active.target.removeAttribute("data-resizing");
        active.releaseCursor();
      }
    };
  }, []);

  const activeView = views.find((v) => v.id === activeViewId) ?? views[0]!;
  const filters = activeView.filters ?? [];
  const sort = activeView.sort;
  const viewType = activeView.type;
  const prefs: TableViewPrefs = useMemo(
    () => ({
      widths: activeView.widths ?? {},
      order: activeView.order ?? [],
      hidden: activeView.hidden ?? [],
      density: activeView.density ?? "medium",
    }),
    [activeView],
  );
  const summaries = activeView.summaries ?? {};

  const groupableFields = useMemo(() => table.fields.filter(isGroupableField), [table.fields]);
  const gridGroupField =
    viewType === "grid" && activeView.groupBy
      ? groupableFields.find((f) => f.id === activeView.groupBy)
      : undefined;
  const kanbanLaneField =
    viewType === "kanban"
      ? (groupableFields.find((f) => f.id === activeView.groupBy) ?? defaultKanbanField(table))
      : undefined;
  const assetFields = useMemo(
    () => table.fields.filter((f) => f.type === "asset" || f.type === "assets"),
    [table.fields],
  );
  const galleryCoverField =
    viewType === "gallery"
      ? activeView.coverFieldId === "__none__"
        ? undefined
        : (assetFields.find((f) => f.id === activeView.coverFieldId) ?? defaultCoverField(table))
      : undefined;

  const pageLimit = viewType !== "grid" || gridGroupField ? 200 : 25;

  const { data, loading, error } = useDataRead<Page>(
    call,
    "query",
    {
      spaceId,
      tableId: table.id,
      limit: pageLimit,
      offset,
      ...(search.trim() ? { search: search.trim() } : {}),
      ...(sort ? { sort } : {}),
      ...(filters.length ? { filters } : {}),
    },
    revision,
    search ? 200 : 0,
  );

  const { optionsMap: relationOptions, resolveRelationTitle } = useRelationOptions(
    call,
    spaceId,
    table.fields,
    revision,
  );

  const visibleFields = useMemo(
    () => visibleOrderedFields(table.fields, prefs),
    [table.fields, prefs],
  );
  const hiddenCount = Math.max(0, table.fields.length - visibleFields.length);

  function persistViews(nextViews: DataViewConfig[], immediate = false) {
    setViews(nextViews);
    saveCachedTableViews(spaceId, table.id, nextViews);
    if (!writable) return;
    const send = () => {
      void call("save_views", { spaceId, tableId: table.id, views: nextViews }).catch(() => {
        // Local cache already updated; ignore transient or older-server errors.
      });
    };
    if (saveViewsTimerRef.current !== null) {
      window.clearTimeout(saveViewsTimerRef.current);
      saveViewsTimerRef.current = null;
    }
    if (immediate) {
      send();
    } else {
      saveViewsTimerRef.current = window.setTimeout(() => {
        saveViewsTimerRef.current = null;
        send();
      }, 250);
    }
  }

  function patchActiveView(
    patch: { [K in keyof DataViewConfig]?: DataViewConfig[K] | undefined },
    immediate = false,
  ) {
    const nextViews = views.map((v) => {
      if (v.id !== activeView.id) return v;
      const merged = { ...v, ...patch } as DataViewConfig;
      if (merged.filters && !merged.filters.length) delete merged.filters;
      if (!merged.sort) delete merged.sort;
      if (!merged.groupBy) delete merged.groupBy;
      if (!merged.coverFieldId) delete merged.coverFieldId;
      return merged;
    });
    persistViews(nextViews, immediate);
  }

  function updatePrefs(next: TableViewPrefs) {
    patchActiveView({
      widths: next.widths,
      order: [...next.order],
      hidden: [...next.hidden],
      density: next.density,
    });
  }

  function resetPrefs() {
    patchActiveView({ widths: {}, order: [], hidden: [], density: "medium" }, true);
  }

  function createView(type: DataViewType) {
    const baseName =
      type === "kanban"
        ? t("Kanban", "看板视图")
        : type === "gallery"
          ? t("Gallery", "画廊视图")
          : t("Grid view", "表格视图");
    const sameCount = views.filter((v) => v.type === type).length;
    const name = sameCount > 0 ? `${baseName} ${sameCount + 1}` : baseName;
    const created = createViewConfig(type, name, table);
    const nextViews = [...views, created];
    persistViews(nextViews, true);
    setActiveViewId(created.id);
    setOffset(0);
    setSelectedRowIds([]);
    setAddingInline(false);
  }

  function renameView(viewId: string, name: string) {
    persistViews(
      views.map((v) => (v.id === viewId ? { ...v, name } : v)),
      true,
    );
  }

  function duplicateView(viewId: string) {
    const src = views.find((v) => v.id === viewId);
    if (!src) return;
    const copy: DataViewConfig = {
      ...structuredClone(src),
      id: createViewId(),
      name: `${src.name} ${t("copy", "副本")}`,
    };
    const nextViews = [...views, copy];
    persistViews(nextViews, true);
    setActiveViewId(copy.id);
  }

  function deleteView(viewId: string) {
    if (views.length <= 1) return;
    const idx = views.findIndex((v) => v.id === viewId);
    const nextViews = views.filter((v) => v.id !== viewId);
    persistViews(nextViews, true);
    if (activeViewId === viewId) {
      setActiveViewId(nextViews[Math.max(0, idx - 1)]!.id);
      setOffset(0);
    }
  }

  const activeOverrides = localOverrides.forData === data ? localOverrides.map : {};
  const rows = useMemo(
    () =>
      (data?.rows ?? []).map((row) =>
        activeOverrides[row.id]
          ? { ...row, values: { ...row.values, ...activeOverrides[row.id] } }
          : row,
      ),
    [data?.rows, activeOverrides],
  );

  const rowGroups = useMemo(() => {
    if (!gridGroupField) return null;
    return groupRowsByField(rows, gridGroupField, {
      resolveRelationTitle,
      yesLabel: t("Yes", "是"),
      noLabel: t("No", "否"),
      emptyLabel: t("Uncategorized", "未分类"),
    });
  }, [gridGroupField, rows, resolveRelationTitle, t]);

  const pageRowIds = useMemo(() => rows.map((row) => row.id), [rows]);
  const selectedSet = useMemo(() => new Set(selectedRowIds), [selectedRowIds]);
  const visibleSelectedIds = useMemo(
    () => pageRowIds.filter((id) => selectedSet.has(id)),
    [pageRowIds, selectedSet],
  );
  const allPageSelected = pageRowIds.length > 0 && visibleSelectedIds.length === pageRowIds.length;

  const assets = spaceId === "hub" && table.id === "assets" && preview;

  function order(fieldId: string) {
    const nextSort =
      sort?.fieldId !== fieldId
        ? ({ fieldId, direction: "asc" } as const)
        : sort.direction === "asc"
          ? ({ fieldId, direction: "desc" } as const)
          : undefined;
    patchActiveView({ sort: nextSort }, true);
    setOffset(0);
  }

  function clear() {
    setSearch("");
    patchActiveView({ filters: [] }, true);
    setOffset(0);
    setFiltering(false);
  }

  function startInlineEdit(row: DataRow, field: DataField) {
    if (!writable || !isInlineEditableField(field)) return;
    const raw = row.values[field.id];
    const draft =
      field.type === "datetime" && typeof raw === "string"
        ? localDateTime(raw)
        : field.type === "multiSelect"
          ? Array.isArray(raw)
            ? [...raw]
            : []
          : (raw ?? "");
    setActiveCell({ rowId: row.id, fieldId: field.id });
    setEditingCell({ rowId: row.id, fieldId: field.id, draft, saving: false, error: "" });
  }

  async function saveCellValue(row: DataRow, field: DataField, rawValue: unknown) {
    const typed = typedValue(field.type, rawValue);
    const current = row.values[field.id] ?? (field.type === "multiSelect" ? [] : null);
    if (JSON.stringify(typed) === JSON.stringify(current)) {
      return { changed: false as const };
    }
    if (field.required && isBlank(typed)) {
      throw new Error(t(`${field.name} is required`, `${field.name} 为必填项`));
    }
    await call("update", {
      spaceId,
      tableId: table.id,
      id: row.id,
      values: { [field.id]: typed },
    });
    setLocalOverrides((prev) => {
      const base = prev.forData === data ? prev.map : {};
      return {
        forData: data,
        map: {
          ...base,
          [row.id]: { ...base[row.id], [field.id]: typed },
        },
      };
    });
    refresh();
    return { changed: true as const };
  }

  async function commitInlineEdit(
    row: DataRow,
    field: DataField,
    nextDraft?: unknown,
    moveDelta: -1 | 0 | 1 = 0,
  ) {
    if (!editingCell || editingCell.saving) return;
    const valueToSave = nextDraft !== undefined ? nextDraft : editingCell.draft;
    setEditingCell((prev) => (prev ? { ...prev, saving: true, error: "" } : null));
    try {
      await saveCellValue(row, field, valueToSave);
      setEditingCell(null);
      if (moveDelta !== 0) {
        const editableCols = visibleFields.filter(
          (f) => isInlineEditableField(f) && f.type !== "boolean",
        );
        const idx = editableCols.findIndex((f) => f.id === field.id);
        const nextField = editableCols[idx + moveDelta];
        if (nextField) {
          startInlineEdit(row, nextField);
        }
      }
    } catch (err) {
      setEditingCell((prev) =>
        prev
          ? {
              ...prev,
              saving: false,
              error: err instanceof Error ? err.message : String(err),
            }
          : null,
      );
    }
  }

  function stopColumnResize(pointerId?: number) {
    const active = resizeStateRef.current;
    if (!active) return;
    if (pointerId !== undefined && active.pointerId !== pointerId) return;
    resizeStateRef.current = null;
    window.removeEventListener("blur", active.onBlur);
    active.target.removeAttribute("data-resizing");
    active.releaseCursor();
    try {
      if (active.target.hasPointerCapture(active.pointerId)) {
        active.target.releasePointerCapture(active.pointerId);
      }
    } catch {
      // Ignore release errors when capture was already lost.
    }
  }

  function startColumnResize(event: React.PointerEvent<HTMLDivElement>, field: DataField) {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    stopColumnResize();
    const startWidth = prefs.widths[field.id] ?? defaultColumnWidth(field);
    const target = event.currentTarget;
    const pointerId = event.pointerId;
    const onBlur = () => stopColumnResize(pointerId);
    window.addEventListener("blur", onBlur);
    const releaseCursor = lockResizeCursor("col-resize");
    target.setAttribute("data-resizing", "true");
    resizeStateRef.current = {
      fieldId: field.id,
      pointerId,
      startX: event.clientX,
      startWidth,
      target,
      releaseCursor,
      onBlur,
    };
    try {
      target.setPointerCapture(pointerId);
    } catch {
      // Ignore synthetic events without capture support.
    }
  }

  function moveColumnResize(event: React.PointerEvent<HTMLDivElement>) {
    const state = resizeStateRef.current;
    if (!state || state.pointerId !== event.pointerId) return;
    const nextWidth = clampColumnWidth(state.startWidth + (event.clientX - state.startX));
    updatePrefs({
      ...prefs,
      widths: { ...prefs.widths, [state.fieldId]: nextWidth },
    });
  }

  function endColumnResize(event: React.PointerEvent<HTMLDivElement>) {
    stopColumnResize(event.pointerId);
  }

  function toggleRowSelection(rowId: string) {
    setSelectedRowIds((prev) =>
      prev.includes(rowId) ? prev.filter((id) => id !== rowId) : [...prev, rowId],
    );
  }

  function toggleSelectAllPage() {
    if (allPageSelected) {
      setSelectedRowIds((prev) => prev.filter((id) => !pageRowIds.includes(id)));
    } else {
      setSelectedRowIds((prev) => [...new Set([...prev, ...pageRowIds])]);
    }
  }

  function renderDataRow(row: DataRow, rowNumber: number) {
    const isRowSelected = selectedSet.has(row.id);
    return (
      <tr
        key={row.id}
        className={`group/row ${isRowSelected ? "bg-primary/6" : "hover:bg-muted/30"}`}
      >
        <td className="sticky left-0 z-10 border-r border-border/50 bg-background px-2 py-2 text-center align-top text-[11px] tabular-nums text-muted-foreground">
          <div className="flex items-center justify-center gap-1.5">
            {writable && (
              <input
                type="checkbox"
                aria-label={t("Select row", "选择记录") + " " + recordTitle(row)}
                checked={isRowSelected}
                onChange={() => toggleRowSelection(row.id)}
                className="size-3.5 cursor-pointer accent-primary"
              />
            )}
            <span className="min-w-4 text-right">{rowNumber}</span>
          </div>
        </td>
        {assets && <td className="px-3 align-top">{assets(row.id)}</td>}
        {visibleFields.map((field) => {
          const isEditing = editingCell?.rowId === row.id && editingCell.fieldId === field.id;
          const isSelected = activeCell?.rowId === row.id && activeCell.fieldId === field.id;
          const relKey = relationTargetKey(field, spaceId);
          return (
            <Cell
              key={field.id}
              field={field}
              value={row.values[field.id]}
              density={prefs.density}
              writable={writable}
              selected={isSelected}
              editing={isEditing ? editingCell : null}
              preview={preview}
              resolveRelationTitle={resolveRelationTitle}
              relationOptions={relKey ? (relationOptions.get(relKey) ?? []) : []}
              onSelect={() => setActiveCell({ rowId: row.id, fieldId: field.id })}
              onStartEdit={() => startInlineEdit(row, field)}
              onToggleBoolean={(next) => {
                void saveCellValue(row, field, next);
              }}
              onInspect={() => setInspectedCell({ row, field })}
              onEditChange={(draft) =>
                setEditingCell((prev) => (prev ? { ...prev, draft, error: "" } : null))
              }
              onEditCommit={(nextDraft, moveDelta) => {
                void commitInlineEdit(row, field, nextDraft, moveDelta ?? 0);
              }}
              onEditCancel={() => setEditingCell(null)}
            />
          );
        })}
        <td className="sticky right-0 z-10 w-28 border-l border-border/60 bg-background px-2 py-1.5 align-top shadow-[-4px_0_8px_-6px_rgba(0,0,0,0.12)]">
          <div className="flex justify-end gap-1">
            <Button
              variant="ghost-muted"
              size="icon-sm"
              aria-label={t("View details", "查看详情") + " " + recordTitle(row)}
              onClick={() => setInspectedRow(row)}
            >
              <EyeIcon />
            </Button>
            {writable && (
              <>
                <Button
                  variant="ghost-muted"
                  size="icon-sm"
                  aria-label={t("Edit", "编辑") + " " + recordTitle(row)}
                  onClick={() => setEditor({ mode: "edit", row })}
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
              </>
            )}
          </div>
        </td>
      </tr>
    );
  }

  const operators = { eq: "=", lt: "<", gt: ">", contains: t("contains", "包含") };
  const densities: readonly [RowDensity, string][] = [
    ["compact", t("Compact", "紧凑")],
    ["medium", t("Medium", "标准")],
    ["tall", t("Tall", "加高")],
  ];
  const totalGridCols = visibleFields.length + (assets ? 1 : 0) + 2;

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
            <div className="ml-auto flex items-center gap-1.5">
              <Button size="sm" onClick={() => setEditor({ mode: "new" })}>
                <PlusIcon />
                {t("New record", "新建记录")}
              </Button>
            </div>
          </>
        )}
      </div>

      {/* Multi-View Tabs Bar */}
      <DataHubViewTabs
        views={views}
        activeViewId={activeView.id}
        writable={writable}
        onSelect={(id) => {
          setActiveViewId(id);
          setOffset(0);
          setSelectedRowIds([]);
          setAddingInline(false);
          setEditingCell(null);
        }}
        onCreate={createView}
        onRename={renameView}
        onDuplicate={duplicateView}
        onDelete={deleteView}
      />

      {/* Search + Bitable View Controls */}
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
          variant={filtering || filters.length > 0 ? "secondary" : "outline"}
          aria-expanded={filtering}
          disabled={!table.fields.length}
          onClick={() => setFiltering(!filtering)}
        >
          <ListFilterIcon />
          {t("Filter", "筛选")}
          {filters.length > 0 && (
            <span className="rounded bg-primary/15 px-1 text-[10px] font-medium text-primary">
              {filters.length}
            </span>
          )}
        </Button>

        {/* Grouping Selector (Grid / Kanban) */}
        {(viewType === "grid" || viewType === "kanban") && groupableFields.length > 0 && (
          <label
            className={`inline-flex h-8 items-center gap-1.5 rounded-md border px-2 text-xs transition ${
              (viewType === "grid" && gridGroupField) || viewType === "kanban"
                ? "border-primary/35 bg-primary/8 text-primary"
                : "border-input bg-background text-muted-foreground"
            }`}
          >
            <LayersIcon className="size-3.5 shrink-0" />
            <span className="shrink-0">
              {viewType === "kanban" ? t("Lanes", "分组依据") : t("Group", "分组")}
            </span>
            <select
              aria-label={
                viewType === "kanban"
                  ? t("Kanban lane field", "看板分组字段")
                  : t("Group by field", "分组字段")
              }
              value={
                viewType === "kanban" ? (kanbanLaneField?.id ?? "") : (gridGroupField?.id ?? "")
              }
              onChange={(e) => {
                patchActiveView({ groupBy: e.target.value || undefined }, true);
                setOffset(0);
                setCollapsedGroups({});
              }}
              className="max-w-32 cursor-pointer bg-transparent font-medium text-foreground focus:outline-none"
            >
              {viewType === "grid" && <option value="">{t("None", "不分组")}</option>}
              {groupableFields.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.name}
                </option>
              ))}
            </select>
          </label>
        )}

        {/* Cover Picker (Gallery) */}
        {viewType === "gallery" && assetFields.length > 0 && (
          <label className="inline-flex h-8 items-center gap-1.5 rounded-md border border-input bg-background px-2 text-xs text-muted-foreground">
            <ImageIcon className="size-3.5 shrink-0" />
            <span className="shrink-0">{t("Cover", "封面")}</span>
            <select
              aria-label={t("Cover field", "封面字段")}
              value={activeView.coverFieldId ?? galleryCoverField?.id ?? "__none__"}
              onChange={(e) => patchActiveView({ coverFieldId: e.target.value }, true)}
              className="max-w-32 cursor-pointer bg-transparent font-medium text-foreground focus:outline-none"
            >
              <option value="__none__">{t("None", "无封面")}</option>
              {assetFields.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.name}
                </option>
              ))}
            </select>
          </label>
        )}

        <Button
          size="sm"
          variant={configuringColumns || hiddenCount > 0 ? "secondary" : "outline"}
          aria-expanded={configuringColumns}
          disabled={!table.fields.length}
          onClick={() => setConfiguringColumns(!configuringColumns)}
        >
          <Columns3Icon />
          {t("Fields", "字段配置")}
          {hiddenCount > 0 && (
            <span className="rounded bg-primary/15 px-1 text-[10px] font-medium text-primary">
              {visibleFields.length}/{table.fields.length}
            </span>
          )}
        </Button>

        {viewType === "grid" && (
          <div
            role="group"
            aria-label={t("Row height", "行高")}
            className="inline-flex items-center rounded-md border border-border bg-muted/35 p-0.5 text-xs"
          >
            <Rows3Icon className="mx-1.5 size-3.5 text-muted-foreground" />
            {densities.map(([value, label]) => (
              <button
                key={value}
                type="button"
                aria-pressed={prefs.density === value}
                onClick={() => updatePrefs({ ...prefs, density: value })}
                className={`cursor-pointer rounded px-2 py-1 text-xs transition ${
                  prefs.density === value
                    ? "bg-background font-medium text-foreground shadow-2xs"
                    : "text-muted-foreground hover:text-foreground"
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        )}

        {(search || filters.length > 0) && (
          <Button size="compact" variant="ghost" onClick={clear}>
            {t("Clear", "清空")}
          </Button>
        )}
      </div>

      {configuringColumns && (
        <ColumnConfigPanel
          fields={table.fields}
          prefs={prefs}
          updatePrefs={updatePrefs}
          resetPrefs={resetPrefs}
          close={() => setConfiguringColumns(false)}
        />
      )}

      {filtering && (
        <FilterForm
          fields={table.fields}
          add={(filter) => {
            patchActiveView(
              {
                filters: [
                  ...filters.filter((item) => JSON.stringify(item) !== JSON.stringify(filter)),
                  filter,
                ],
              },
              true,
            );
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
                patchActiveView({ filters: filters.filter((_, i) => i !== index) }, true);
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

      {/* Bulk Selection Action Bar (Grid) */}
      {viewType === "grid" && writable && visibleSelectedIds.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-primary/30 bg-primary/6 px-3 py-2 text-xs">
          <span className="font-medium text-foreground">
            {t(`${visibleSelectedIds.length} selected`, `已选 ${visibleSelectedIds.length} 条记录`)}
          </span>
          <div className="flex items-center gap-2">
            <Button
              type="button"
              size="compact"
              variant="destructive"
              onClick={() => setBulkDeleting(true)}
            >
              <Trash2Icon className="size-3.5" />
              {t("Delete selected", "批量删除")}
            </Button>
            <Button
              type="button"
              size="compact"
              variant="ghost"
              onClick={() => setSelectedRowIds([])}
            >
              {t("Clear selection", "取消选择")}
            </Button>
          </div>
        </div>
      )}

      {/* Main View Surface */}
      {viewType === "kanban" ? (
        <div aria-busy={loading}>
          {error ? (
            <p className="p-4 text-sm break-all text-destructive" role="alert">
              {error}
            </p>
          ) : loading && !data ? (
            <p role="status" className="py-10 text-center text-sm text-muted-foreground">
              {t("Loading…", "加载中…")}
            </p>
          ) : (
            <DataHubKanbanView
              table={table}
              rows={rows}
              visibleFields={visibleFields}
              laneField={kanbanLaneField}
              writable={writable}
              preview={preview}
              resolveRelationTitle={resolveRelationTitle}
              onMoveRow={async (row, laneField, nextValue) => {
                await saveCellValue(row, laneField, nextValue);
              }}
              onQuickCreateInLane={async (laneField, titleField, laneValue, titleText) => {
                const values: Record<string, unknown> = {
                  [titleField.id]: titleText,
                  ...(laneValue != null ? { [laneField.id]: laneValue } : {}),
                };
                await call("insert", { spaceId, tableId: table.id, values });
                refresh();
              }}
              onOpenNewWithLane={(laneField, laneValue) => {
                setEditor({
                  mode: "new",
                  initialValues: laneValue != null ? { [laneField.id]: laneValue } : {},
                });
              }}
              onInspectRow={setInspectedRow}
              onEditRow={(row) => setEditor({ mode: "edit", row })}
              onAddStatusField={() => setAddingColumn(true)}
            />
          )}
        </div>
      ) : viewType === "gallery" ? (
        <div className="grid gap-3" aria-busy={loading}>
          {error ? (
            <p className="p-4 text-sm break-all text-destructive" role="alert">
              {error}
            </p>
          ) : loading && !data ? (
            <p role="status" className="py-10 text-center text-sm text-muted-foreground">
              {t("Loading…", "加载中…")}
            </p>
          ) : (
            <>
              <DataHubGalleryView
                table={table}
                rows={rows}
                visibleFields={visibleFields}
                coverField={galleryCoverField}
                writable={writable}
                preview={preview}
                resolveRelationTitle={resolveRelationTitle}
                onInspectRow={setInspectedRow}
                onEditRow={(row) => setEditor({ mode: "edit", row })}
                onDeleteRow={setDeleting}
                onNewRecord={() => setEditor({ mode: "new" })}
              />
              {data && data.total > pageLimit && (
                <div className="rounded-lg border border-border px-3 py-2">
                  <Pager limit={pageLimit} offset={offset} total={data.total} change={setOffset} />
                </div>
              )}
            </>
          )}
        </div>
      ) : (
        <div
          className="min-w-0 overflow-hidden rounded-lg border border-border"
          aria-busy={loading}
        >
          <div className="max-h-[58vh] overflow-auto">
            <table className="w-max min-w-full table-fixed border-collapse text-left text-xs">
              <thead className="sticky top-0 z-20 bg-muted text-muted-foreground">
                <tr className="border-b border-border">
                  <th className="sticky left-0 z-30 w-14 border-r border-border/60 bg-muted px-2 py-2 text-center font-medium">
                    {writable ? (
                      <input
                        type="checkbox"
                        aria-label={t("Select all rows", "全选当前页")}
                        checked={allPageSelected}
                        disabled={!pageRowIds.length}
                        onChange={toggleSelectAllPage}
                        className="size-3.5 cursor-pointer accent-primary"
                      />
                    ) : (
                      <span>#</span>
                    )}
                  </th>
                  {assets && <th className="w-16 px-3 font-medium">{t("Preview", "预览")}</th>}
                  {visibleFields.map((field) => {
                    const direction = sort?.fieldId === field.id ? sort.direction : undefined;
                    const Icon =
                      direction === "asc"
                        ? ArrowUpIcon
                        : direction === "desc"
                          ? ArrowDownIcon
                          : ArrowUpDownIcon;
                    const width = prefs.widths[field.id] ?? defaultColumnWidth(field);
                    const isDragTarget = dragOverColId === field.id && draggingColId !== field.id;
                    return (
                      <th
                        key={field.id}
                        scope="col"
                        draggable
                        style={{ width, minWidth: width, maxWidth: width }}
                        aria-sort={
                          direction === "asc"
                            ? "ascending"
                            : direction === "desc"
                              ? "descending"
                              : "none"
                        }
                        onDragStart={(e) => {
                          setDraggingColId(field.id);
                          e.dataTransfer.effectAllowed = "move";
                          e.dataTransfer.setData("text/plain", field.id);
                        }}
                        onDragOver={(e) => {
                          if (!draggingColId || draggingColId === field.id) return;
                          e.preventDefault();
                          e.dataTransfer.dropEffect = "move";
                          if (dragOverColId !== field.id) setDragOverColId(field.id);
                        }}
                        onDragLeave={() => {
                          if (dragOverColId === field.id) setDragOverColId(null);
                        }}
                        onDrop={(e) => {
                          e.preventDefault();
                          const fromId = draggingColId || e.dataTransfer.getData("text/plain");
                          if (fromId && fromId !== field.id) {
                            const baseIds = (
                              prefs.order.length ? prefs.order : table.fields.map((f) => f.id)
                            ).filter((id) => table.fields.some((f) => f.id === id));
                            for (const f of table.fields) {
                              if (!baseIds.includes(f.id)) baseIds.push(f.id);
                            }
                            updatePrefs({
                              ...prefs,
                              order: reorderFieldIds(baseIds, fromId, field.id),
                            });
                          }
                          setDraggingColId(null);
                          setDragOverColId(null);
                        }}
                        onDragEnd={() => {
                          setDraggingColId(null);
                          setDragOverColId(null);
                        }}
                        className={`group/col relative border-r border-border/50 p-0 select-none ${
                          isDragTarget ? "border-l-2 border-l-primary bg-primary/10" : ""
                        }`}
                      >
                        <div className="flex items-center">
                          <GripVerticalIcon className="ml-1 size-3 shrink-0 cursor-grab text-muted-foreground/40 opacity-0 transition-opacity group-hover/col:opacity-100" />
                          <button
                            type="button"
                            aria-description={typeLabel(field.type, t)}
                            className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 px-2 py-2.5 text-left font-medium whitespace-nowrap hover:text-foreground"
                            onClick={() => order(field.id)}
                          >
                            <span className="truncate">
                              {field.name}
                              {field.required ? " *" : ""}
                            </span>
                            <Icon className="size-3.5 shrink-0 opacity-70" />
                          </button>
                        </div>
                        <div
                          role="separator"
                          aria-orientation="vertical"
                          aria-label={t("Resize column", "调整列宽") + " " + field.name}
                          onPointerDown={(e) => startColumnResize(e, field)}
                          onPointerMove={moveColumnResize}
                          onPointerUp={endColumnResize}
                          onPointerCancel={endColumnResize}
                          onLostPointerCapture={endColumnResize}
                          onDoubleClick={(e) => {
                            e.stopPropagation();
                            const nextWidths = { ...prefs.widths };
                            delete nextWidths[field.id];
                            updatePrefs({ ...prefs, widths: nextWidths });
                          }}
                          className="group/col-resize absolute top-0 -right-1 z-10 h-full w-2.5 cursor-col-resize touch-none select-none"
                        >
                          <span
                            aria-hidden="true"
                            className="pointer-events-none absolute inset-y-0 left-1/2 w-[2px] -translate-x-1/2 bg-transparent transition-colors duration-150 group-hover/col-resize:bg-primary/45 group-active/col-resize:bg-primary group-data-[resizing=true]/col-resize:bg-primary"
                          />
                        </div>
                      </th>
                    );
                  })}
                  <th className="sticky right-0 z-30 w-28 border-l border-border/60 bg-muted px-2 py-1.5 text-right font-medium shadow-[-4px_0_8px_-6px_rgba(0,0,0,0.12)]">
                    <div className="flex items-center justify-end gap-1.5">
                      {writable && (
                        <Button
                          type="button"
                          size="icon-xs"
                          variant="ghost-muted"
                          aria-label={t("Add column", "添加字段")}
                          onClick={() => setAddingColumn(true)}
                        >
                          <PlusIcon className="size-3.5" />
                        </Button>
                      )}
                      <span>{t("Actions", "操作")}</span>
                    </div>
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border/70">
                {rowGroups
                  ? rowGroups.map((group) => {
                      const collapsed = !!collapsedGroups[group.key];
                      const numericSubtotals = visibleFields
                        .filter((f) => f.type === "number")
                        .map((f) => {
                          const op = summaries[f.id] ?? "sum";
                          if (op === "none") return null;
                          const val = computeColumnSummary(group.rows, f, op);
                          return val !== null
                            ? `${f.name} ${summaryOpLabel(op, t)}: ${formatSummaryNumber(val)}`
                            : null;
                        })
                        .filter(Boolean);

                      return (
                        <Fragment key={group.key}>
                          <tr className="bg-muted/45">
                            <td colSpan={totalGridCols} className="px-3 py-2">
                              <button
                                type="button"
                                aria-expanded={!collapsed}
                                onClick={() =>
                                  setCollapsedGroups((prev) => ({
                                    ...prev,
                                    [group.key]: !collapsed,
                                  }))
                                }
                                className="flex w-full cursor-pointer flex-wrap items-center gap-2 text-left"
                              >
                                {collapsed ? (
                                  <ChevronRightIcon className="size-3.5 shrink-0 text-muted-foreground" />
                                ) : (
                                  <ChevronDownIcon className="size-3.5 shrink-0 text-muted-foreground" />
                                )}
                                <span className="text-[11px] text-muted-foreground">
                                  {gridGroupField?.name}
                                </span>
                                {group.isEmpty ? (
                                  <span className="rounded-md border border-border bg-muted px-2 py-0.5 text-xs font-medium text-muted-foreground">
                                    {group.label}
                                  </span>
                                ) : gridGroupField?.type === "select" ? (
                                  <span
                                    className={`rounded-md border px-2 py-0.5 text-xs font-medium ${optionBadgeClass(gridGroupField, String(group.rawValue))}`}
                                  >
                                    {group.label}
                                  </span>
                                ) : gridGroupField && isRelationLookupField(gridGroupField) ? (
                                  <span className="inline-flex items-center gap-1 rounded-md border border-primary/20 bg-primary/8 px-2 py-0.5 text-xs font-medium text-foreground">
                                    <Link2Icon className="size-3 text-primary" />
                                    {group.label}
                                  </span>
                                ) : (
                                  <span className="text-xs font-semibold text-foreground">
                                    {group.label}
                                  </span>
                                )}
                                <span className="rounded-full bg-background/80 px-2 py-0.5 font-mono text-[11px] tabular-nums text-muted-foreground">
                                  {group.rows.length} {t("rows", "条")}
                                </span>
                                {numericSubtotals.length > 0 && (
                                  <span className="ml-auto flex flex-wrap gap-2 font-mono text-[11px] tabular-nums text-muted-foreground">
                                    {numericSubtotals.map((text) => (
                                      <span key={text}>{text}</span>
                                    ))}
                                  </span>
                                )}
                              </button>
                            </td>
                          </tr>
                          {!collapsed && group.rows.map((row, idx) => renderDataRow(row, idx + 1))}
                        </Fragment>
                      );
                    })
                  : rows.map((row, rowIndex) => renderDataRow(row, offset + rowIndex + 1))}

                {/* Inline Bottom Quick-Add Row */}
                {writable && addingInline && (
                  <InlineNewRow
                    table={table}
                    visibleFields={visibleFields}
                    spaceId={spaceId}
                    relationOptions={relationOptions}
                    hasAssetLead={!!assets}
                    call={call}
                    saved={() => {
                      setAddingInline(false);
                      setOffset(0);
                      refresh();
                    }}
                    cancel={() => setAddingInline(false)}
                  />
                )}
              </tbody>

              {/* Footer Column Summary Row */}
              {rows.length > 0 && (
                <tfoot className="sticky bottom-0 z-10 border-t border-border bg-muted/95 text-[11px] text-muted-foreground">
                  <tr>
                    <td className="sticky left-0 z-20 border-r border-border/60 bg-muted px-2 py-1.5 text-center font-medium">
                      {t("Sum", "汇总")}
                    </td>
                    {assets && <td className="bg-muted px-3 py-1.5" />}
                    {visibleFields.map((field, index) => {
                      const op = summaries[field.id] ?? defaultSummaryOp(field, index);
                      const ops = availableSummaryOps(field);
                      const val = computeColumnSummary(rows, field, op);
                      return (
                        <td
                          key={field.id}
                          className="border-r border-border/40 bg-muted/95 px-2 py-1.5"
                        >
                          <div className="flex items-center justify-between gap-1.5">
                            <select
                              aria-label={t("Summary for", "汇总方式") + " " + field.name}
                              value={op}
                              onChange={(e) =>
                                patchActiveView(
                                  {
                                    summaries: {
                                      ...summaries,
                                      [field.id]: e.target.value as DataSummaryOp,
                                    },
                                  },
                                  true,
                                )
                              }
                              className={`max-w-16 cursor-pointer rounded bg-transparent px-1 py-0.5 text-[11px] transition hover:bg-background/80 focus:bg-background focus:outline-none ${
                                op === "none" ? "text-muted-foreground/55" : "text-muted-foreground"
                              }`}
                            >
                              {ops.map((candidate) => (
                                <option key={candidate} value={candidate}>
                                  {summaryOpLabel(candidate, t)}
                                </option>
                              ))}
                            </select>
                            {op !== "none" && (
                              <span className="truncate font-mono font-semibold tabular-nums text-foreground">
                                {formatSummaryNumber(val)}
                              </span>
                            )}
                          </div>
                        </td>
                      );
                    })}
                    <td className="sticky right-0 z-20 w-28 border-l border-border/60 bg-muted px-2 py-1.5 shadow-[-4px_0_8px_-6px_rgba(0,0,0,0.12)]" />
                  </tr>
                </tfoot>
              )}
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
          {data && !rows.length && !addingInline && (
            <div className="py-10 text-center text-sm text-muted-foreground">
              {offset || filters.length || search
                ? t("No matching records", "没有匹配的记录")
                : t("No records yet", "暂无记录")}
            </div>
          )}

          {/* Bottom Bitable Bar: Quick Add Row + Hint + Pager */}
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border bg-muted/15 px-2.5 py-2">
            <div className="flex flex-wrap items-center gap-2">
              {writable && !addingInline && (
                <Button
                  type="button"
                  size="compact"
                  variant="ghost"
                  onClick={() => setAddingInline(true)}
                >
                  <PlusIcon className="size-3.5" />
                  {t("Add row", "新增一行")}
                </Button>
              )}
              {writable && (
                <span className="hidden text-[11px] text-muted-foreground sm:inline">
                  {t(
                    "Double-click any cell to edit inline · Click expand icon for full view",
                    "双击单元格原地编辑 · 点击放大图标看大内容",
                  )}
                </span>
              )}
            </div>
            {data && (
              <Pager limit={pageLimit} offset={offset} total={data.total} change={setOffset} />
            )}
          </div>
        </div>
      )}

      {inspectedCell && (
        <CellDetailDialog
          table={table}
          row={inspectedCell.row}
          field={inspectedCell.field}
          preview={preview}
          resolveRelationTitle={resolveRelationTitle}
          close={() => setInspectedCell(undefined)}
          openRecord={() => {
            const row = inspectedCell.row;
            setInspectedCell(undefined);
            setInspectedRow(row);
          }}
        />
      )}
      {inspectedRow && (
        <RecordDetailDialog
          table={table}
          row={inspectedRow}
          preview={preview}
          resolveRelationTitle={resolveRelationTitle}
          leadPreview={assets ? assets(inspectedRow.id) : undefined}
          close={() => setInspectedRow(undefined)}
          openCell={(field) => {
            const row = inspectedRow;
            setInspectedRow(undefined);
            setInspectedCell({ row, field });
          }}
          onEdit={
            table.system
              ? undefined
              : () => {
                  const row = inspectedRow;
                  setInspectedRow(undefined);
                  setEditor({ mode: "edit", row });
                }
          }
          onDelete={
            table.system
              ? undefined
              : () => {
                  const row = inspectedRow;
                  setInspectedRow(undefined);
                  setDeleting(row);
                }
          }
        />
      )}
      {addingColumn && (
        <QuickAddFieldDialog
          call={call}
          spaceId={spaceId}
          spaces={spaces}
          table={table}
          hasRows={(data?.total ?? 0) > 0}
          close={() => setAddingColumn(false)}
          saved={() => {
            setAddingColumn(false);
            refresh();
          }}
        />
      )}
      {editor && (
        <RecordEditor
          call={call}
          table={table}
          spaceId={spaceId}
          preview={preview}
          row={editor.mode === "edit" ? editor.row : undefined}
          initialValues={editor.mode === "new" ? editor.initialValues : undefined}
          close={() => setEditor(undefined)}
          saved={() => {
            if (editor.mode === "new") setOffset(0);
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
            setSelectedRowIds((prev) => prev.filter((id) => id !== deleting.id));
            if (rows.length === 1) setOffset(Math.max(0, offset - pageLimit));
            refresh();
          }}
        >
          <span className="break-all">{recordTitle(deleting)}</span>
          <span className="text-xs break-all text-muted-foreground">{deleting.id}</span>
          {t("This record will be permanently deleted.", "此记录将被永久删除。")}
        </Editor>
      )}
      {bulkDeleting && (
        <Editor
          title={t("Delete selected records?", "批量删除已选记录？")}
          danger
          submit={t("Delete", "删除") + ` (${visibleSelectedIds.length})`}
          close={() => setBulkDeleting(false)}
          save={async () => {
            const failures: string[] = [];
            for (const id of visibleSelectedIds) {
              try {
                await call("delete", { spaceId, tableId: table.id, id });
              } catch (err) {
                failures.push(`${id}: ${err instanceof Error ? err.message : String(err)}`);
              }
            }
            setSelectedRowIds([]);
            if (visibleSelectedIds.length >= rows.length && offset > 0) {
              setOffset(Math.max(0, offset - pageLimit));
            }
            refresh();
            if (failures.length) {
              throw new Error(failures.join("\n"));
            }
          }}
        >
          {t(
            `Permanently delete ${visibleSelectedIds.length} selected records?`,
            `将永久删除已选中的 ${visibleSelectedIds.length} 条记录，此操作不可撤销。`,
          )}
        </Editor>
      )}
    </section>
  );
}
