import { useState } from "react";
import {
  ArrowDownIcon,
  ArrowUpIcon,
  CheckIcon,
  EyeIcon,
  EyeOffIcon,
  RotateCcwIcon,
  XIcon,
} from "lucide-react";
import type { DataCall, DataField, DataSpace, DataTable } from "@botvis/contracts";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Textarea } from "~/components/ui/textarea";
import { useBotvisText } from "../i18n.ts";
import {
  createFieldId,
  isBlank,
  isRelationLookupField,
  normalizeFields,
  optionBadgeClass,
  orderedFields,
  recordPatch,
  relationTarget,
  reorderFieldIds,
  type TableViewPrefs,
} from "./DataHubTables.logic.ts";
import { Choice, Editor } from "./DataHubTablesControls.tsx";
import { FIELD_TYPE_KEYS, typeLabel } from "./DataHubTablesEditors.tsx";

export type RelationOption = { readonly id: string; readonly title: string };
export type RelationOptionsMap = ReadonlyMap<string, readonly RelationOption[]>;

export function relationTargetKey(field: DataField, spaceId: string): string | null {
  const target = relationTarget(field, spaceId);
  if (!target || !target.tableId) return null;
  return `${target.spaceId}::${target.tableId}`;
}

export function QuickAddFieldDialog({
  call,
  spaceId,
  spaces,
  table,
  hasRows,
  close,
  saved,
}: {
  call: DataCall;
  spaceId: string;
  spaces: DataSpace[];
  table: DataTable;
  hasRows: boolean;
  close: () => void;
  saved: () => void;
}) {
  const t = useBotvisText();
  const [name, setName] = useState("");
  const [type, setType] = useState<DataField["type"]>("text");
  const [optionsText, setOptionsText] = useState("");
  const [targetSpaceId, setTargetSpaceId] = useState(spaceId);
  const [targetTableId, setTargetTableId] = useState("");
  const [required, setRequired] = useState(false);

  const options = [
    ...new Set(
      optionsText
        .split("\n")
        .map((item) => item.trim())
        .filter(Boolean),
    ),
  ];
  const targetSpace = spaces.find((s) => s.id === targetSpaceId) ?? spaces[0];
  const duplicateName = table.fields.some(
    (f) => f.name.trim().toLowerCase() === name.trim().toLowerCase(),
  );
  const invalid =
    !name.trim() ||
    duplicateName ||
    ((type === "select" || type === "multiSelect") && options.length === 0) ||
    (type === "relation" && !targetTableId);

  return (
    <Editor
      title={t("Add column", "添加字段")}
      close={close}
      submit={t("Add field", "添加字段")}
      disabled={invalid}
      save={async () => {
        const nextField: DataField = {
          id: createFieldId(),
          name: name.trim(),
          type,
          ...(required && !hasRows ? { required: true } : {}),
          ...(type === "select" || type === "multiSelect" ? { options } : {}),
          ...(type === "relation"
            ? {
                targetTableId,
                ...(targetSpaceId !== spaceId ? { targetSpaceId } : {}),
              }
            : {}),
        };
        const fields = normalizeFields([...table.fields, nextField]);
        await call("alter_table", {
          spaceId,
          tableId: table.id,
          name: table.name,
          fields,
        });
        saved();
      }}
    >
      <label className="grid gap-1.5">
        {t("Field name", "字段名称")}
        <Input
          required
          autoFocus
          placeholder={t("e.g. Status, Owner, Notes", "如：状态、负责人、备注")}
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
        {duplicateName && (
          <span className="text-xs text-destructive">
            {t("A field with this name already exists.", "已存在同名字段。")}
          </span>
        )}
      </label>
      <label className="grid gap-1.5">
        {t("Field type", "字段类型")}
        <Choice
          label={t("Field type", "字段类型")}
          value={type}
          onChange={(value) => setType(value as DataField["type"])}
        >
          {FIELD_TYPE_KEYS.map((key) => (
            <option key={key} value={key}>
              {typeLabel(key, t)}
            </option>
          ))}
        </Choice>
      </label>
      {(type === "select" || type === "multiSelect") && (
        <label className="grid gap-1.5 text-xs">
          {t("Choices, one per line", "选项，每行一个")}
          <Textarea
            required
            rows={4}
            placeholder={t("Todo\nIn progress\nDone", "待处理\n进行中\n已完成")}
            value={optionsText}
            onChange={(e) => setOptionsText(e.target.value)}
          />
        </label>
      )}
      {type === "relation" && (
        <div className="grid grid-cols-2 gap-2">
          <label className="grid gap-1 text-xs">
            {t("Target space", "目标空间")}
            <Choice
              label={t("Target space", "目标空间")}
              value={targetSpace?.id ?? ""}
              onChange={(id) => {
                setTargetSpaceId(id);
                setTargetTableId("");
              }}
            >
              {spaces.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </Choice>
          </label>
          <label className="grid gap-1 text-xs">
            {t("Target table", "目标表")}
            <Choice
              label={t("Target table", "目标表")}
              value={targetTableId}
              onChange={setTargetTableId}
            >
              <option value="">{t("Choose table", "选择表")}</option>
              {targetSpace?.tables.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name}
                </option>
              ))}
            </Choice>
          </label>
        </div>
      )}
      {!hasRows && (
        <label className="flex items-center gap-2 text-xs">
          <input
            type="checkbox"
            checked={required}
            onChange={(e) => setRequired(e.target.checked)}
          />
          {t("Required", "必填")}
        </label>
      )}
    </Editor>
  );
}

export function ColumnConfigPanel({
  fields,
  prefs,
  updatePrefs,
  resetPrefs,
  close,
}: {
  fields: readonly DataField[];
  prefs: TableViewPrefs;
  updatePrefs: (next: TableViewPrefs) => void;
  resetPrefs: () => void;
  close: () => void;
}) {
  const t = useBotvisText();
  const ordered = orderedFields(fields, prefs.order);
  const hiddenSet = new Set(prefs.hidden);
  const visibleCount = ordered.filter((f) => !hiddenSet.has(f.id)).length;

  function toggleHidden(fieldId: string) {
    const isHidden = hiddenSet.has(fieldId);
    if (!isHidden && visibleCount <= 1) return;
    const nextHidden = isHidden
      ? prefs.hidden.filter((id) => id !== fieldId)
      : [...prefs.hidden, fieldId];
    updatePrefs({ ...prefs, hidden: nextHidden });
  }

  function move(fieldId: string, delta: -1 | 1) {
    const ids = ordered.map((f) => f.id);
    const index = ids.indexOf(fieldId);
    const targetIdx = index + delta;
    if (index < 0 || targetIdx < 0 || targetIdx >= ids.length) return;
    const nextOrder = reorderFieldIds(ids, fieldId, ids[targetIdx]!);
    updatePrefs({ ...prefs, order: nextOrder });
  }

  return (
    <div
      role="region"
      aria-label={t("Field visibility and order", "字段显隐与顺序")}
      className="grid gap-2 rounded-lg border border-border bg-card p-3 shadow-xs"
    >
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-medium text-foreground">
          {t("Fields", "字段配置")} · {visibleCount}/{ordered.length}
        </span>
        <div className="flex items-center gap-1">
          <Button type="button" size="compact" variant="ghost-muted" onClick={resetPrefs}>
            <RotateCcwIcon className="size-3" />
            {t("Reset layout", "重置列宽与顺序")}
          </Button>
          <Button
            type="button"
            size="icon-xs"
            variant="ghost-muted"
            aria-label={t("Close", "关闭")}
            onClick={close}
          >
            <XIcon />
          </Button>
        </div>
      </div>
      <div className="grid max-h-60 gap-1 overflow-auto">
        {ordered.map((field, index) => {
          const hidden = hiddenSet.has(field.id);
          const lockedVisible = !hidden && visibleCount <= 1;
          return (
            <div
              key={field.id}
              className="flex items-center justify-between gap-2 rounded-md px-2 py-1 text-xs hover:bg-muted/50"
            >
              <button
                type="button"
                disabled={lockedVisible}
                aria-pressed={!hidden}
                onClick={() => toggleHidden(field.id)}
                className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-left disabled:cursor-not-allowed disabled:opacity-60"
              >
                {hidden ? (
                  <EyeOffIcon className="size-3.5 shrink-0 text-muted-foreground" />
                ) : (
                  <EyeIcon className="size-3.5 shrink-0 text-primary" />
                )}
                <span className={`truncate ${hidden ? "text-muted-foreground line-through" : ""}`}>
                  {field.name}
                </span>
                <span className="shrink-0 text-[11px] text-muted-foreground">
                  {typeLabel(field.type, t)}
                </span>
              </button>
              <div className="flex shrink-0 items-center gap-0.5">
                <Button
                  type="button"
                  size="icon-xs"
                  variant="ghost-muted"
                  disabled={index === 0}
                  aria-label={t("Move up", "上移") + " " + field.name}
                  onClick={() => move(field.id, -1)}
                >
                  <ArrowUpIcon />
                </Button>
                <Button
                  type="button"
                  size="icon-xs"
                  variant="ghost-muted"
                  disabled={index === ordered.length - 1}
                  aria-label={t("Move down", "下移") + " " + field.name}
                  onClick={() => move(field.id, 1)}
                >
                  <ArrowDownIcon />
                </Button>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

export function InlineNewRow({
  table,
  visibleFields,
  spaceId,
  relationOptions,
  hasAssetLead,
  call,
  saved,
  cancel,
}: {
  table: DataTable;
  visibleFields: readonly DataField[];
  spaceId: string;
  relationOptions: RelationOptionsMap;
  hasAssetLead: boolean;
  call: DataCall;
  saved: () => void;
  cancel: () => void;
}) {
  const t = useBotvisText();
  const [draft, setDraft] = useState<Record<string, unknown>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const missingRequired = table.fields.filter(
    (field) => field.required && isBlank(draft[field.id]),
  );

  async function commit() {
    if (busy) return;
    if (missingRequired.length) {
      setError(
        t(
          `Fill required fields: ${missingRequired.map((f) => f.name).join(", ")}`,
          `请填写必填字段：${missingRequired.map((f) => f.name).join("、")}`,
        ),
      );
      return;
    }
    setBusy(true);
    setError("");
    try {
      await call("insert", {
        spaceId,
        tableId: table.id,
        values: recordPatch(table.fields, draft),
      });
      saved();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setBusy(false);
    }
  }

  const update = (fieldId: string, value: unknown) => {
    setDraft((prev) => ({ ...prev, [fieldId]: value }));
    if (error) setError("");
  };

  const onKeyDown = (event: React.KeyboardEvent) => {
    if (event.key === "Escape") {
      event.preventDefault();
      cancel();
    } else if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      void commit();
    }
  };

  return (
    <>
      <tr className="bg-primary/4">
        <td className="sticky left-0 z-10 border-r border-border/50 bg-background px-2 text-center text-[11px] font-medium text-primary">
          +
        </td>
        {hasAssetLead && <td className="px-3 text-muted-foreground">–</td>}
        {visibleFields.map((field, index) => {
          const val = draft[field.id];
          const textVal = val == null ? "" : String(val);
          const autoFocus = index === 0;
          const relKey = relationTargetKey(field, spaceId);
          const relOpts = relKey ? (relationOptions.get(relKey) ?? []) : [];

          return (
            <td key={field.id} className="px-2 py-1.5 align-middle">
              {field.type === "boolean" ? (
                <label className="inline-flex cursor-pointer items-center gap-1.5 text-xs">
                  <input
                    type="checkbox"
                    checked={val === true}
                    onChange={(e) => update(field.id, e.target.checked)}
                  />
                  <span>{val === true ? t("Yes", "是") : t("No", "否")}</span>
                </label>
              ) : field.type === "select" ? (
                <select
                  aria-label={field.name}
                  autoFocus={autoFocus}
                  disabled={busy}
                  value={textVal}
                  onChange={(e) => update(field.id, e.target.value)}
                  onKeyDown={onKeyDown}
                  className="h-7 w-full min-w-0 rounded border border-input bg-background px-1.5 text-xs text-foreground focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <option value="">{field.required ? `* ${field.name}` : "–"}</option>
                  {field.options?.map((opt) => (
                    <option key={opt} value={opt}>
                      {opt}
                    </option>
                  ))}
                </select>
              ) : field.type === "multiSelect" ? (
                <div className="flex flex-wrap gap-1">
                  {field.options?.map((opt) => {
                    const selected = Array.isArray(val) ? val.includes(opt) : false;
                    return (
                      <button
                        key={opt}
                        type="button"
                        disabled={busy}
                        onClick={() => {
                          const prev = Array.isArray(val) ? (val as string[]) : [];
                          update(
                            field.id,
                            selected ? prev.filter((item) => item !== opt) : [...prev, opt],
                          );
                        }}
                        className={`cursor-pointer rounded border px-1.5 py-0.5 text-[11px] transition ${
                          selected
                            ? optionBadgeClass(field, opt)
                            : "border-border bg-background text-muted-foreground hover:bg-muted"
                        }`}
                      >
                        {opt}
                      </button>
                    );
                  })}
                </div>
              ) : isRelationLookupField(field) ? (
                <select
                  aria-label={field.name}
                  autoFocus={autoFocus}
                  disabled={busy}
                  value={textVal}
                  onChange={(e) => update(field.id, e.target.value)}
                  onKeyDown={onKeyDown}
                  className="h-7 w-full min-w-0 rounded border border-input bg-background px-1.5 text-xs text-foreground focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <option value="">{field.required ? `* ${field.name}` : "–"}</option>
                  {relOpts.map((opt) => (
                    <option key={opt.id} value={opt.id}>
                      {opt.title}
                    </option>
                  ))}
                </select>
              ) : field.type === "asset" || field.type === "assets" ? (
                <span className="text-[11px] text-muted-foreground">
                  {t("Add after save", "保存后关联")}
                </span>
              ) : (
                <input
                  aria-label={field.name}
                  autoFocus={autoFocus}
                  disabled={busy}
                  type={
                    field.type === "datetime"
                      ? "datetime-local"
                      : field.type === "number" || field.type === "date" || field.type === "url"
                        ? field.type
                        : "text"
                  }
                  step={field.type === "number" ? "any" : undefined}
                  placeholder={field.required ? `${field.name} *` : field.name}
                  value={textVal}
                  onChange={(e) => update(field.id, e.target.value)}
                  onKeyDown={onKeyDown}
                  className="h-7 w-full min-w-0 rounded border border-input bg-background px-2 text-xs text-foreground placeholder:text-muted-foreground/70 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                />
              )}
            </td>
          );
        })}
        <td className="sticky right-0 z-10 w-28 border-l border-border/60 bg-background px-2 py-1.5 shadow-[-4px_0_8px_-6px_rgba(0,0,0,0.12)]">
          <div className="flex items-center justify-end gap-1">
            <Button
              type="button"
              size="icon-sm"
              variant="default"
              disabled={busy}
              aria-label={t("Save new row", "保存新记录")}
              onClick={() => void commit()}
            >
              <CheckIcon />
            </Button>
            <Button
              type="button"
              size="icon-sm"
              variant="ghost-muted"
              disabled={busy}
              aria-label={t("Cancel new row", "取消新增")}
              onClick={cancel}
            >
              <XIcon />
            </Button>
          </div>
        </td>
      </tr>
      {error && (
        <tr>
          <td
            colSpan={visibleFields.length + (hasAssetLead ? 1 : 0) + 2}
            className="bg-destructive/8 px-3 py-1.5 text-xs text-destructive"
            role="alert"
          >
            {error}
          </td>
        </tr>
      )}
    </>
  );
}
