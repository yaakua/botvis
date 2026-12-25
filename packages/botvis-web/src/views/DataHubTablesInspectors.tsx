import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  CheckIcon,
  CopyIcon,
  ExternalLinkIcon,
  EyeIcon,
  Link2Icon,
  Maximize2Icon,
  PencilIcon,
  Trash2Icon,
} from "lucide-react";
import type { DataField, DataRow, DataTable } from "@botvis/contracts";
import { Button } from "~/components/ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
import { useBotvisText } from "../i18n.ts";
import {
  contentStats,
  formatCellText,
  isBlank,
  isLargeContent,
  isRelationLookupField,
  optionBadgeClass,
  recordTitle,
} from "./DataHubTables.logic.ts";
import type { Preview } from "./DataHubTablesControls.tsx";
import { typeLabel } from "./DataHubTablesEditors.tsx";

export type ResolveRelationTitle = (field: DataField, id: string) => string | undefined;

function CopyValueButton({
  value,
  label,
  size = "sm",
}: {
  value: string;
  label?: string | undefined;
  size?: "sm" | "compact" | "icon-xs";
}) {
  const t = useBotvisText();
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<number | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Clean up copy feedback timeout on unmount.
  useEffect(() => {
    return () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    };
  }, []);

  const copy = () => {
    void navigator.clipboard?.writeText(value).then(() => {
      setCopied(true);
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
      timerRef.current = window.setTimeout(() => {
        setCopied(false);
        timerRef.current = null;
      }, 1500);
    });
  };

  if (size === "icon-xs") {
    return (
      <Button
        type="button"
        size="icon-xs"
        variant="ghost-muted"
        aria-label={copied ? t("Copied", "已复制") : (label ?? t("Copy", "复制"))}
        onClick={copy}
      >
        {copied ? <CheckIcon className="text-emerald-600 dark:text-emerald-400" /> : <CopyIcon />}
      </Button>
    );
  }

  return (
    <Button type="button" size={size} variant="outline" onClick={copy}>
      {copied ? <CheckIcon className="text-emerald-600 dark:text-emerald-400" /> : <CopyIcon />}
      <span>{copied ? t("Copied", "已复制") : (label ?? t("Copy", "复制"))}</span>
    </Button>
  );
}

function formatTimestamp(raw: string | undefined): string {
  if (!raw) return "";
  const date = new Date(raw);
  return Number.isFinite(date.getTime()) ? date.toLocaleString() : raw;
}

function FieldValueBody({
  field,
  value,
  preview,
  resolveRelationTitle,
  size,
}: {
  field: DataField;
  value: unknown;
  preview: Preview;
  resolveRelationTitle?: ResolveRelationTitle | undefined;
  size: "expanded" | "compact";
}) {
  const t = useBotvisText();
  const labels = { yes: t("Yes", "是"), no: t("No", "否") };
  if (isBlank(value)) {
    return <span className="text-sm text-muted-foreground">–</span>;
  }

  if (field.type === "asset" || field.type === "assets") {
    const ids = (Array.isArray(value) ? value : [value]).filter(
      (item): item is string => typeof item === "string" && item.length > 0,
    );
    return (
      <div className="flex flex-wrap gap-2">
        {ids.map((id) => (
          <div
            key={id}
            className="flex min-w-0 items-center gap-2 rounded-lg border border-border bg-muted/30 px-2.5 py-1.5 text-sm"
          >
            {preview ? preview(id, true) : <span className="font-mono text-xs">{id}</span>}
          </div>
        ))}
      </div>
    );
  }

  if (isRelationLookupField(field) && typeof value === "string") {
    const resolved = resolveRelationTitle?.(field, value);
    return (
      <div className="flex flex-wrap items-center gap-2">
        <span className="inline-flex max-w-full items-center gap-1.5 rounded-md border border-primary/20 bg-primary/8 px-2.5 py-1 text-sm font-medium text-foreground">
          <Link2Icon className="size-3.5 shrink-0 text-primary" />
          <span className="break-words">{resolved ?? value}</span>
        </span>
        {resolved && resolved !== value && (
          <span className="font-mono text-xs text-muted-foreground">{value}</span>
        )}
      </div>
    );
  }

  if (field.type === "multiSelect" && Array.isArray(value)) {
    return (
      <div className="flex flex-wrap gap-1.5">
        {value.map((item) => {
          const opt = String(item);
          return (
            <span
              key={opt}
              className={`inline-flex max-w-full break-words rounded-md border px-2.5 py-0.5 text-sm font-medium ${optionBadgeClass(field, opt)}`}
            >
              {opt}
            </span>
          );
        })}
      </div>
    );
  }

  if (field.type === "select") {
    const opt = String(value);
    return (
      <div className="flex flex-wrap">
        <span
          className={`inline-flex max-w-full break-words rounded-md border px-2.5 py-0.5 text-sm font-medium ${optionBadgeClass(field, opt)}`}
        >
          {opt}
        </span>
      </div>
    );
  }

  const text = formatCellText(value, labels, { multiline: true });

  if (field.type === "url" && /^https?:\/\//i.test(text)) {
    return (
      <div className="flex items-start gap-2 rounded-lg border border-border/70 bg-muted/25 px-3 py-2.5">
        <a
          href={text}
          target="_blank"
          rel="noreferrer"
          className="inline-flex min-w-0 flex-1 items-start gap-1.5 text-sm break-all text-primary underline-offset-2 hover:underline"
        >
          <span className="break-all">{text}</span>
          <ExternalLinkIcon className="mt-0.5 size-3.5 shrink-0" />
        </a>
      </div>
    );
  }

  const isStructured = typeof value === "object" && value !== null;
  const large = size === "expanded" || isStructured || isLargeContent(field, text);
  if (large) {
    return (
      <div
        className={`overflow-auto rounded-lg border border-border/80 bg-muted/25 px-4 py-3 leading-relaxed whitespace-pre-wrap break-words select-text ${
          isStructured ? "font-mono text-xs" : "text-sm"
        } ${size === "expanded" ? "max-h-[60vh] min-h-28" : "max-h-72"}`}
      >
        {text}
      </div>
    );
  }

  return (
    <div className="text-sm leading-relaxed whitespace-pre-wrap break-words select-text">
      {text}
    </div>
  );
}

export function CellDetailDialog({
  table,
  row,
  field,
  preview,
  resolveRelationTitle,
  close,
  openRecord,
}: {
  table: DataTable;
  row: DataRow;
  field: DataField;
  preview: Preview;
  resolveRelationTitle?: ResolveRelationTitle | undefined;
  close: () => void;
  openRecord: () => void;
}) {
  const t = useBotvisText();
  const labels = { yes: t("Yes", "是"), no: t("No", "否") };
  const value = row.values[field.id];
  const resolved =
    isRelationLookupField(field) && typeof value === "string"
      ? resolveRelationTitle?.(field, value)
      : undefined;
  const copyText = resolved ?? formatCellText(value, labels, { multiline: true });
  const stats = contentStats(copyText);
  const showStats =
    !isBlank(value) &&
    field.type !== "boolean" &&
    field.type !== "asset" &&
    field.type !== "assets";

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogPopup className="w-full max-w-3xl">
        <DialogHeader>
          <DialogTitle className="flex flex-wrap items-center gap-2 pr-8 text-lg">
            <span>{field.name}</span>
            <span className="rounded-md bg-muted px-2 py-0.5 text-xs font-normal text-muted-foreground">
              {typeLabel(field.type, t)}
            </span>
          </DialogTitle>
          <DialogDescription className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
            <span className="max-w-full truncate">
              {table.name} · {recordTitle(row)}
            </span>
            {showStats && (
              <span className="tabular-nums text-muted-foreground/80">
                · {stats.chars.toLocaleString()} {t("chars", "字")}
                {stats.lines > 1 ? ` · ${stats.lines} ${t("lines", "行")}` : ""}
              </span>
            )}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <FieldValueBody
            field={field}
            value={value}
            preview={preview}
            resolveRelationTitle={resolveRelationTitle}
            size="expanded"
          />
        </DialogPanel>
        <DialogFooter className="sm:items-center sm:justify-between">
          <Button type="button" variant="outline" size="sm" onClick={openRecord}>
            <EyeIcon />
            {t("View full record", "查看整条记录")}
          </Button>
          <div className="flex flex-wrap items-center justify-end gap-2">
            {copyText && <CopyValueButton value={copyText} label={t("Copy content", "复制内容")} />}
            <Button type="button" size="sm" onClick={close}>
              {t("Close", "关闭")}
            </Button>
          </div>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

export function RecordDetailDialog({
  table,
  row,
  preview,
  resolveRelationTitle,
  leadPreview,
  close,
  openCell,
  onEdit,
  onDelete,
}: {
  table: DataTable;
  row: DataRow;
  preview: Preview;
  resolveRelationTitle?: ResolveRelationTitle | undefined;
  leadPreview?: ReactNode | undefined;
  close: () => void;
  openCell: (field: DataField) => void;
  onEdit?: (() => void) | undefined;
  onDelete?: (() => void) | undefined;
}) {
  const t = useBotvisText();
  const labels = { yes: t("Yes", "是"), no: t("No", "否") };
  const created = formatTimestamp(row.createdAt);
  const updated = formatTimestamp(row.updatedAt);

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogPopup className="w-full max-w-3xl">
        <DialogHeader>
          <DialogTitle className="pr-8 text-lg">{recordTitle(row)}</DialogTitle>
          <DialogDescription className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-xs">
            <span>{table.name}</span>
            <span aria-hidden="true">·</span>
            <span className="font-mono">ID: {row.id}</span>
            {updated && (
              <span>
                · {t("Updated", "更新于")} {updated}
              </span>
            )}
            {created && created !== updated && (
              <span>
                · {t("Created", "创建于")} {created}
              </span>
            )}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="grid min-w-0 gap-3">
            {leadPreview && (
              <div className="flex items-center gap-3 rounded-lg border border-border/70 bg-muted/20 p-3">
                {leadPreview}
              </div>
            )}
            {table.fields.map((field) => {
              const value = row.values[field.id];
              const copyText = formatCellText(value, labels, { multiline: true });
              const hasValue = !isBlank(value);
              return (
                <section
                  key={field.id}
                  className="grid min-w-0 gap-2 rounded-lg border border-border/70 bg-card/50 p-3"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex min-w-0 flex-wrap items-center gap-2">
                      <h4 className="text-xs font-medium text-foreground">{field.name}</h4>
                      <span className="text-[11px] text-muted-foreground">
                        {typeLabel(field.type, t)}
                      </span>
                    </div>
                    {hasValue && (
                      <div className="flex shrink-0 items-center gap-1">
                        {copyText && (
                          <CopyValueButton
                            value={copyText}
                            size="icon-xs"
                            label={t("Copy", "复制") + " " + field.name}
                          />
                        )}
                        <Button
                          type="button"
                          size="icon-xs"
                          variant="ghost-muted"
                          aria-label={t("Expand", "放大查看") + " " + field.name}
                          onClick={() => openCell(field)}
                        >
                          <Maximize2Icon />
                        </Button>
                      </div>
                    )}
                  </div>
                  <FieldValueBody
                    field={field}
                    value={value}
                    preview={preview}
                    resolveRelationTitle={resolveRelationTitle}
                    size="compact"
                  />
                </section>
              );
            })}
          </div>
        </DialogPanel>
        <DialogFooter className="sm:items-center sm:justify-between">
          <div className="flex flex-wrap items-center gap-2">
            <CopyValueButton
              value={JSON.stringify(row.values, null, 2)}
              label={t("Copy JSON", "复制 JSON")}
            />
            {!table.system && onEdit && (
              <Button type="button" variant="outline" size="sm" onClick={onEdit}>
                <PencilIcon />
                {t("Edit", "编辑")}
              </Button>
            )}
            {!table.system && onDelete && (
              <Button type="button" variant="ghost-destructive" size="sm" onClick={onDelete}>
                <Trash2Icon />
                {t("Delete", "删除")}
              </Button>
            )}
          </div>
          <Button type="button" size="sm" onClick={close}>
            {t("Close", "关闭")}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
