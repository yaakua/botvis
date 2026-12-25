import {
  ExternalLinkIcon,
  EyeIcon,
  ImageIcon,
  Link2Icon,
  PencilIcon,
  PlusIcon,
  Trash2Icon,
} from "lucide-react";
import type { DataField, DataRow, DataTable } from "@botvis/contracts";
import { Button } from "~/components/ui/button";
import { useBotvisText } from "../i18n.ts";
import {
  formatCellText,
  isBlank,
  isRelationLookupField,
  optionBadgeClass,
  recordTitle,
} from "./DataHubTables.logic.ts";
import type { Preview } from "./DataHubTablesControls.tsx";
import type { ResolveRelationTitle } from "./DataHubTablesInspectors.tsx";

export function DataHubGalleryView({
  table,
  rows,
  visibleFields,
  coverField,
  writable,
  preview,
  resolveRelationTitle,
  onInspectRow,
  onEditRow,
  onDeleteRow,
  onNewRecord,
}: {
  table: DataTable;
  rows: readonly DataRow[];
  visibleFields: readonly DataField[];
  coverField: DataField | undefined;
  writable: boolean;
  preview: Preview;
  resolveRelationTitle: ResolveRelationTitle;
  onInspectRow: (row: DataRow) => void;
  onEditRow: (row: DataRow) => void;
  onDeleteRow: (row: DataRow) => void;
  onNewRecord: () => void;
}) {
  const t = useBotvisText();
  const labels = { yes: t("Yes", "是"), no: t("No", "否") };
  const titleField = visibleFields.find((f) => f.type === "text") ?? visibleFields[0];
  const bodyFields = visibleFields.filter(
    (f) => f.id !== coverField?.id && f.id !== titleField?.id,
  );

  if (!rows.length) {
    return (
      <div className="grid justify-items-center gap-3 rounded-xl border border-dashed border-border px-6 py-14 text-sm text-muted-foreground">
        <ImageIcon className="size-8 opacity-60" />
        <span>{t("No records yet", "暂无记录")}</span>
        {writable && (
          <Button size="sm" onClick={onNewRecord}>
            <PlusIcon />
            {t("New record", "新建记录")}
          </Button>
        )}
      </div>
    );
  }

  return (
    <div className="grid gap-3.5 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
      {rows.map((row) => {
        const rawCover = coverField ? row.values[coverField.id] : undefined;
        const coverIds =
          coverField && !isBlank(rawCover)
            ? (Array.isArray(rawCover) ? rawCover : [rawCover]).filter(
                (item): item is string => typeof item === "string" && item.length > 0,
              )
            : [];
        const firstSelect = bodyFields.find(
          (f) => f.type === "select" && !isBlank(row.values[f.id]),
        );

        return (
          <article
            key={row.id}
            className="group flex flex-col overflow-hidden rounded-xl border border-border bg-card shadow-2xs transition hover:border-primary/45 hover:shadow-sm"
          >
            {coverField && (
              <div className="relative flex h-36 items-center justify-center overflow-hidden border-b border-border/70 bg-muted/35 p-3">
                {coverIds.length > 0 && preview ? (
                  <div className="flex items-center gap-2">
                    {preview(coverIds[0]!, true)}
                    {coverIds.length > 1 && (
                      <span className="rounded-full bg-background/90 px-2 py-0.5 font-mono text-[11px] text-muted-foreground shadow-2xs">
                        +{coverIds.length - 1}
                      </span>
                    )}
                  </div>
                ) : (
                  <div className="flex flex-col items-center gap-1 text-xs text-muted-foreground/70">
                    <ImageIcon className="size-6 opacity-50" />
                    <span>{t("No cover", "暂无封面")}</span>
                  </div>
                )}
              </div>
            )}

            <div className="flex flex-1 flex-col gap-2.5 p-3.5">
              <div className="flex items-start justify-between gap-2">
                <button
                  type="button"
                  onClick={() => onInspectRow(row)}
                  className="line-clamp-2 min-w-0 flex-1 cursor-pointer text-left text-sm leading-snug font-semibold text-foreground hover:text-primary"
                >
                  {recordTitle(row)}
                </button>
                {firstSelect && (
                  <span
                    className={`shrink-0 rounded-md border px-2 py-0.5 text-[11px] font-medium ${optionBadgeClass(firstSelect, String(row.values[firstSelect.id]))}`}
                  >
                    {String(row.values[firstSelect.id])}
                  </span>
                )}
              </div>

              <div className="grid gap-1.5 text-xs">
                {bodyFields
                  .filter((f) => f.id !== firstSelect?.id)
                  .slice(0, 5)
                  .map((field) => {
                    const value = row.values[field.id];
                    if (isBlank(value)) return null;

                    if (field.type === "select") {
                      const opt = String(value);
                      return (
                        <div key={field.id} className="flex items-center gap-1.5">
                          <span className="shrink-0 text-[11px] text-muted-foreground">
                            {field.name}
                          </span>
                          <span
                            className={`truncate rounded border px-1.5 py-0.5 text-[11px] font-medium ${optionBadgeClass(field, opt)}`}
                          >
                            {opt}
                          </span>
                        </div>
                      );
                    }

                    if (field.type === "multiSelect" && Array.isArray(value)) {
                      return (
                        <div key={field.id} className="flex flex-wrap items-center gap-1">
                          {value.slice(0, 4).map((item) => {
                            const opt = String(item);
                            return (
                              <span
                                key={opt}
                                className={`truncate rounded border px-1.5 py-0.5 text-[11px] font-medium ${optionBadgeClass(field, opt)}`}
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
                        <div key={field.id} className="flex min-w-0 items-center gap-1.5">
                          <span className="shrink-0 text-[11px] text-muted-foreground">
                            {field.name}
                          </span>
                          <span className="inline-flex min-w-0 items-center gap-1 rounded border border-primary/20 bg-primary/8 px-1.5 py-0.5 text-[11px] font-medium text-foreground">
                            <Link2Icon className="size-3 shrink-0 text-primary" />
                            <span className="truncate">{resolved ?? value}</span>
                          </span>
                        </div>
                      );
                    }

                    const text = formatCellText(value, labels);
                    if (field.type === "url" && /^https?:\/\//i.test(text)) {
                      return (
                        <div key={field.id} className="flex min-w-0 items-center gap-1.5">
                          <span className="shrink-0 text-[11px] text-muted-foreground">
                            {field.name}
                          </span>
                          <a
                            href={text}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex min-w-0 items-center gap-1 truncate text-[11px] text-primary hover:underline"
                          >
                            <span className="truncate">{text}</span>
                            <ExternalLinkIcon className="size-3 shrink-0" />
                          </a>
                        </div>
                      );
                    }

                    return (
                      <div key={field.id} className="grid gap-0.5">
                        <span className="text-[11px] text-muted-foreground">{field.name}</span>
                        <span
                          className={`text-xs text-foreground/90 ${
                            field.type === "longText"
                              ? "line-clamp-3 whitespace-pre-wrap break-words"
                              : "truncate"
                          }`}
                        >
                          {text}
                        </span>
                      </div>
                    );
                  })}
              </div>
            </div>

            <div className="flex items-center justify-between gap-2 border-t border-border/60 bg-muted/20 px-3 py-2">
              <span className="truncate font-mono text-[10px] text-muted-foreground">
                {table.name} · {row.id.slice(0, 12)}
              </span>
              <div className="flex shrink-0 items-center gap-0.5">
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
                  <>
                    <Button
                      type="button"
                      size="icon-xs"
                      variant="ghost-muted"
                      aria-label={t("Edit", "编辑") + " " + recordTitle(row)}
                      onClick={() => onEditRow(row)}
                    >
                      <PencilIcon />
                    </Button>
                    <Button
                      type="button"
                      size="icon-xs"
                      variant="ghost-destructive"
                      aria-label={t("Delete", "删除") + " " + recordTitle(row)}
                      onClick={() => onDeleteRow(row)}
                    >
                      <Trash2Icon />
                    </Button>
                  </>
                )}
              </div>
            </div>
          </article>
        );
      })}

      {writable && (
        <button
          type="button"
          onClick={onNewRecord}
          className="flex min-h-44 cursor-pointer flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-border bg-muted/15 p-4 text-xs font-medium text-muted-foreground transition hover:border-primary/50 hover:bg-primary/5 hover:text-primary"
        >
          <PlusIcon className="size-5" />
          <span>{t("New record", "新建记录")}</span>
        </button>
      )}
    </div>
  );
}
