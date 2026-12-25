import { useState } from "react";
import {
  CheckIcon,
  EyeIcon,
  GripVerticalIcon,
  KanbanIcon,
  Link2Icon,
  PencilIcon,
  PlusIcon,
  XIcon,
} from "lucide-react";
import type { DataField, DataRow, DataTable } from "@botvis/contracts";
import { Button } from "~/components/ui/button";
import { useBotvisText } from "../i18n.ts";
import {
  formatCellText,
  groupRowsByField,
  isBlank,
  isRelationLookupField,
  optionBadgeClass,
  recordTitle,
  type RowGroup,
} from "./DataHubTables.logic.ts";
import type { Preview } from "./DataHubTablesControls.tsx";
import type { ResolveRelationTitle } from "./DataHubTablesInspectors.tsx";

function firstTitleField(table: DataTable, laneFieldId: string): DataField | undefined {
  return (
    table.fields.find(
      (f) => f.id !== laneFieldId && f.required && (f.type === "text" || f.type === "longText"),
    ) ??
    table.fields.find((f) => f.id !== laneFieldId && (f.type === "text" || f.type === "longText"))
  );
}

function canInlineCreateInLane(table: DataTable, laneField: DataField): boolean {
  const titleField = firstTitleField(table, laneField.id);
  if (!titleField) return false;
  return !table.fields.some((f) => f.required && f.id !== titleField.id && f.id !== laneField.id);
}

export function DataHubKanbanView({
  table,
  rows,
  visibleFields,
  laneField,
  writable,
  preview,
  resolveRelationTitle,
  onMoveRow,
  onQuickCreateInLane,
  onOpenNewWithLane,
  onInspectRow,
  onEditRow,
  onAddStatusField,
}: {
  table: DataTable;
  rows: readonly DataRow[];
  visibleFields: readonly DataField[];
  laneField: DataField | undefined;
  writable: boolean;
  preview: Preview;
  resolveRelationTitle: ResolveRelationTitle;
  onMoveRow: (row: DataRow, laneField: DataField, nextValue: unknown) => Promise<void>;
  onQuickCreateInLane: (
    laneField: DataField,
    titleField: DataField,
    laneValue: unknown,
    titleText: string,
  ) => Promise<void>;
  onOpenNewWithLane: (laneField: DataField, laneValue: unknown) => void;
  onInspectRow: (row: DataRow) => void;
  onEditRow: (row: DataRow) => void;
  onAddStatusField: () => void;
}) {
  const t = useBotvisText();
  const [draggingRowId, setDraggingRowId] = useState<string | null>(null);
  const [dragOverLaneKey, setDragOverLaneKey] = useState<string | null>(null);
  const [addingLaneKey, setAddingLaneKey] = useState<string | null>(null);
  const [draftTitle, setDraftTitle] = useState("");
  const [creating, setCreating] = useState(false);
  const [moveError, setMoveError] = useState("");

  if (!laneField) {
    return (
      <div className="grid justify-items-center gap-3 rounded-xl border border-dashed border-border px-6 py-14 text-center text-sm text-muted-foreground">
        <KanbanIcon className="size-8 opacity-60" />
        <div className="max-w-md space-y-1">
          <p className="font-medium text-foreground">
            {t("No grouping field for Kanban yet", "当前表还没有适合看板分组的字段")}
          </p>
          <p className="text-xs">
            {t(
              "Add a Single choice (e.g. Status) or Relation field to group cards into lanes.",
              "添加一个单选字段（如「状态」）或关联字段，即可按阶段分列并拖拽流转。",
            )}
          </p>
        </div>
        {writable && (
          <Button size="sm" onClick={onAddStatusField}>
            <PlusIcon />
            {t("Add status field", "添加单选字段")}
          </Button>
        )}
      </div>
    );
  }

  const labels = { yes: t("Yes", "是"), no: t("No", "否") };
  const lanes = groupRowsByField(rows, laneField, {
    resolveRelationTitle,
    yesLabel: labels.yes,
    noLabel: labels.no,
    emptyLabel: t("Uncategorized", "未分类"),
    includeEmptyOptions: true,
  });

  const titleField = firstTitleField(table, laneField.id);
  const inlineCreateSupported = writable && canInlineCreateInLane(table, laneField);
  const assetField = table.fields.find((f) => f.type === "asset" || f.type === "assets");
  const cardFields = visibleFields
    .filter((f) => f.id !== laneField.id && f.id !== titleField?.id && f.id !== assetField?.id)
    .slice(0, 4);

  async function handleDrop(lane: RowGroup, droppedRowId: string) {
    if (!writable || !laneField) return;
    const row = rows.find((item) => item.id === droppedRowId);
    if (!row) return;
    if (lane.isEmpty && laneField.required) {
      setMoveError(
        t(
          `${laneField.name} is required and cannot be cleared.`,
          `${laneField.name} 为必填字段，不能拖入未分类。`,
        ),
      );
      return;
    }
    setMoveError("");
    try {
      await onMoveRow(row, laneField, lane.isEmpty ? null : lane.rawValue);
    } catch (err) {
      setMoveError(err instanceof Error ? err.message : String(err));
    }
  }

  async function submitInlineCard(lane: RowGroup) {
    if (!laneField || !titleField || !draftTitle.trim() || creating) return;
    setCreating(true);
    setMoveError("");
    try {
      await onQuickCreateInLane(
        laneField,
        titleField,
        lane.isEmpty ? null : lane.rawValue,
        draftTitle.trim(),
      );
      setDraftTitle("");
      setAddingLaneKey(null);
    } catch (err) {
      setMoveError(err instanceof Error ? err.message : String(err));
    } finally {
      setCreating(false);
    }
  }

  return (
    <div className="grid min-w-0 gap-2">
      {moveError && (
        <p
          role="alert"
          className="rounded-lg border border-destructive/30 bg-destructive/8 px-3 py-2 text-xs text-destructive"
        >
          {moveError}
        </p>
      )}
      <div className="flex min-h-[420px] items-start gap-3 overflow-x-auto pb-2">
        {lanes.map((lane) => {
          const isOver = dragOverLaneKey === lane.key;
          const canAddInLane = writable && (!lane.isEmpty || !laneField.required);
          return (
            <section
              key={lane.key}
              aria-label={`${laneField.name}: ${lane.label}`}
              onDragOver={(e) => {
                if (!writable || !draggingRowId) return;
                e.preventDefault();
                e.dataTransfer.dropEffect = "move";
                if (dragOverLaneKey !== lane.key) setDragOverLaneKey(lane.key);
              }}
              onDragLeave={(e) => {
                if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                  if (dragOverLaneKey === lane.key) setDragOverLaneKey(null);
                }
              }}
              onDrop={(e) => {
                e.preventDefault();
                const id = draggingRowId || e.dataTransfer.getData("text/plain");
                setDraggingRowId(null);
                setDragOverLaneKey(null);
                if (id) void handleDrop(lane, id);
              }}
              className={`flex w-72 shrink-0 flex-col gap-2.5 rounded-xl border p-2.5 transition-colors ${
                isOver
                  ? "border-primary bg-primary/6 ring-2 ring-primary/30"
                  : "border-border bg-muted/25"
              }`}
            >
              {/* Lane Header */}
              <div className="flex items-center justify-between gap-2 px-1">
                <div className="flex min-w-0 items-center gap-2">
                  {lane.isEmpty ? (
                    <span className="truncate rounded-md border border-border bg-muted px-2 py-0.5 text-xs font-medium text-muted-foreground">
                      {lane.label}
                    </span>
                  ) : laneField.type === "select" ? (
                    <span
                      className={`truncate rounded-md border px-2 py-0.5 text-xs font-medium ${optionBadgeClass(laneField, String(lane.rawValue))}`}
                    >
                      {lane.label}
                    </span>
                  ) : isRelationLookupField(laneField) ? (
                    <span className="inline-flex min-w-0 items-center gap-1 rounded-md border border-primary/20 bg-primary/8 px-2 py-0.5 text-xs font-medium text-foreground">
                      <Link2Icon className="size-3 shrink-0 text-primary" />
                      <span className="truncate">{lane.label}</span>
                    </span>
                  ) : (
                    <span className="truncate text-xs font-semibold text-foreground">
                      {lane.label}
                    </span>
                  )}
                  <span className="rounded-full bg-muted px-1.5 py-0.5 font-mono text-[11px] tabular-nums text-muted-foreground">
                    {lane.rows.length}
                  </span>
                </div>
              </div>

              {/* Cards */}
              <div className="grid gap-2">
                {lane.rows.map((row) => {
                  const assetVal = assetField ? row.values[assetField.id] : undefined;
                  const firstAssetId =
                    typeof assetVal === "string"
                      ? assetVal
                      : Array.isArray(assetVal) && typeof assetVal[0] === "string"
                        ? assetVal[0]
                        : undefined;
                  return (
                    <article
                      key={row.id}
                      draggable={writable}
                      onDragStart={(e) => {
                        setDraggingRowId(row.id);
                        e.dataTransfer.effectAllowed = "move";
                        e.dataTransfer.setData("text/plain", row.id);
                      }}
                      onDragEnd={() => {
                        setDraggingRowId(null);
                        setDragOverLaneKey(null);
                      }}
                      className={`group grid gap-2 rounded-lg border border-border bg-card p-3 shadow-2xs transition hover:border-primary/45 hover:shadow-xs ${
                        draggingRowId === row.id ? "opacity-50" : ""
                      }`}
                    >
                      {firstAssetId && preview && (
                        <div className="overflow-hidden rounded-md bg-muted/40">
                          {preview(firstAssetId, false)}
                        </div>
                      )}
                      <div className="flex items-start justify-between gap-1.5">
                        <button
                          type="button"
                          onClick={() => onInspectRow(row)}
                          className="line-clamp-2 min-w-0 flex-1 cursor-pointer text-left text-sm leading-snug font-medium text-foreground hover:text-primary"
                        >
                          {recordTitle(row)}
                        </button>
                        {writable && (
                          <GripVerticalIcon className="mt-0.5 size-3.5 shrink-0 cursor-grab text-muted-foreground/45 opacity-0 transition-opacity group-hover:opacity-100" />
                        )}
                      </div>

                      {cardFields.length > 0 && (
                        <div className="grid gap-1.5 text-xs">
                          {cardFields.map((field) => {
                            const value = row.values[field.id];
                            if (isBlank(value)) return null;
                            if (field.type === "select") {
                              const opt = String(value);
                              return (
                                <div key={field.id} className="flex flex-wrap gap-1">
                                  <span
                                    className={`inline-block max-w-full truncate rounded border px-1.5 py-0.5 text-[11px] font-medium ${optionBadgeClass(field, opt)}`}
                                  >
                                    {opt}
                                  </span>
                                </div>
                              );
                            }
                            if (field.type === "multiSelect" && Array.isArray(value)) {
                              return (
                                <div key={field.id} className="flex flex-wrap gap-1">
                                  {value.slice(0, 4).map((item) => {
                                    const opt = String(item);
                                    return (
                                      <span
                                        key={opt}
                                        className={`inline-block max-w-full truncate rounded border px-1.5 py-0.5 text-[11px] font-medium ${optionBadgeClass(field, opt)}`}
                                      >
                                        {opt}
                                      </span>
                                    );
                                  })}
                                </div>
                              );
                            }
                            if (isRelationLookupField(field) && typeof value === "string") {
                              const resolved = resolveRelationTitle(field, value);
                              return (
                                <div key={field.id} className="flex min-w-0 items-center gap-1">
                                  <span className="inline-flex max-w-full items-center gap-1 rounded border border-primary/20 bg-primary/8 px-1.5 py-0.5 text-[11px] font-medium text-foreground">
                                    <Link2Icon className="size-3 shrink-0 text-primary" />
                                    <span className="truncate">{resolved ?? value}</span>
                                  </span>
                                </div>
                              );
                            }
                            const text = formatCellText(value, labels);
                            return (
                              <div
                                key={field.id}
                                className="flex min-w-0 items-baseline gap-1.5 text-[11px]"
                              >
                                <span className="shrink-0 text-muted-foreground">
                                  {field.name}:
                                </span>
                                <span className="line-clamp-2 min-w-0 text-foreground/90">
                                  {text}
                                </span>
                              </div>
                            );
                          })}
                        </div>
                      )}

                      {/* Card Footer Actions */}
                      <div className="flex items-center justify-between gap-1 border-t border-border/50 pt-1.5">
                        {writable && lanes.length > 1 ? (
                          <select
                            aria-label={t("Move card to", "移动到") + " " + recordTitle(row)}
                            value={lane.key}
                            onChange={(e) => {
                              const targetLane = lanes.find((l) => l.key === e.target.value);
                              if (targetLane && targetLane.key !== lane.key) {
                                void handleDrop(targetLane, row.id);
                              }
                            }}
                            className="h-6 max-w-36 rounded border border-transparent bg-transparent px-1 text-[11px] text-muted-foreground hover:border-border hover:bg-muted/50 hover:text-foreground focus-visible:border-primary focus-visible:outline-none"
                          >
                            {lanes.map((optionLane) => (
                              <option
                                key={optionLane.key}
                                value={optionLane.key}
                                disabled={optionLane.isEmpty && laneField.required}
                              >
                                {optionLane.label}
                              </option>
                            ))}
                          </select>
                        ) : (
                          <span />
                        )}
                        <div className="flex items-center gap-0.5">
                          <Button
                            type="button"
                            size="icon-xs"
                            variant="ghost-muted"
                            aria-label={t("View details", "查看详情") + " " + recordTitle(row)}
                            onClick={() => onInspectRow(row)}
                          >
                            <EyeIcon />
                          </Button>
                          {writable && (
                            <Button
                              type="button"
                              size="icon-xs"
                              variant="ghost-muted"
                              aria-label={t("Edit", "编辑") + " " + recordTitle(row)}
                              onClick={() => onEditRow(row)}
                            >
                              <PencilIcon />
                            </Button>
                          )}
                        </div>
                      </div>
                    </article>
                  );
                })}
              </div>

              {/* Quick Add Card in Lane */}
              {canAddInLane &&
                (addingLaneKey === lane.key && inlineCreateSupported ? (
                  <div className="grid gap-1.5 rounded-lg border border-primary/50 bg-card p-2">
                    <input
                      autoFocus
                      disabled={creating}
                      aria-label={t("New card title", "新卡片标题")}
                      placeholder={t("Enter title and press Enter…", "输入标题后回车创建…")}
                      value={draftTitle}
                      onChange={(e) => setDraftTitle(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Escape") {
                          e.preventDefault();
                          setAddingLaneKey(null);
                          setDraftTitle("");
                        } else if (e.key === "Enter") {
                          e.preventDefault();
                          void submitInlineCard(lane);
                        }
                      }}
                      className="h-7 w-full rounded border border-input bg-background px-2 text-xs text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                    />
                    <div className="flex items-center justify-end gap-1">
                      <Button
                        type="button"
                        size="compact"
                        variant="ghost"
                        disabled={creating}
                        onClick={() => {
                          setAddingLaneKey(null);
                          setDraftTitle("");
                        }}
                      >
                        <XIcon className="size-3" />
                        {t("Cancel", "取消")}
                      </Button>
                      <Button
                        type="button"
                        size="compact"
                        disabled={creating || !draftTitle.trim()}
                        onClick={() => void submitInlineCard(lane)}
                      >
                        <CheckIcon className="size-3" />
                        {t("Add", "添加")}
                      </Button>
                    </div>
                  </div>
                ) : (
                  <Button
                    type="button"
                    size="compact"
                    variant="ghost-muted"
                    className="justify-start"
                    onClick={() => {
                      if (inlineCreateSupported) {
                        setAddingLaneKey(lane.key);
                        setDraftTitle("");
                      } else {
                        onOpenNewWithLane(laneField, lane.isEmpty ? null : lane.rawValue);
                      }
                    }}
                  >
                    <PlusIcon className="size-3.5" />
                    {t("Add card", "添加记录")}
                  </Button>
                ))}
            </section>
          );
        })}
      </div>
    </div>
  );
}
