import { collectFormAttachments } from "@t3tools/client-runtime/bot-form-card";
import { useMemo, useState } from "react";
import {
  CheckCircle2Icon,
  CheckIcon,
  DownloadIcon,
  FileSpreadsheetIcon,
  LockIcon,
  SparklesIcon,
  UploadIcon,
} from "lucide-react";
import type {
  BotFormCard,
  BotFormCsvImportValue,
  BotFormField,
  BotFormTableRow,
  BotFormUploadedFileValue,
} from "@botvis/contracts";

import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { useBotvisText } from "../i18n.ts";
import {
  buildInitialFormValues,
  extractSelectedDataTableIds,
  formatFormSubmissionForChat,
  normalizeSubmittedValues,
  parseDelimitedText,
  serializeTableToCsv,
  serializeTableToJson,
  validateFormValues,
} from "./BotFormCard.logic.ts";

export interface BotFormCardViewProps {
  readonly card: BotFormCard;
  readonly disabled?: boolean;
  readonly transient?: boolean;
  readonly onSubmitChat: (
    formattedReply: string,
    values: Record<string, unknown>,
    attachments?: File[],
  ) => Promise<void> | void;
  readonly onSubmitMcpTool?:
    | ((input: {
        card: BotFormCard;
        values: Record<string, unknown>;
      }) => Promise<{ summary?: string | undefined; notifyChatText?: string | undefined }>)
    | undefined;
}

function triggerFileDownload(fileName: string, content: string, mimeType: string): void {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = fileName;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

export function BotFormCardView({
  card,
  disabled = false,
  transient = false,
  onSubmitChat,
  onSubmitMcpTool,
}: BotFormCardViewProps) {
  const t = useBotvisText();
  const isZh = t("en", "zh") === "zh";
  const [picked] = useState(() => new WeakMap<object, File>());
  const [values, setValues] = useState<Record<string, unknown>>(() => buildInitialFormValues(card));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [submitting, setSubmitting] = useState(false);
  const [lockedSubmitted, setLockedSubmitted] = useState(Boolean(card.submitted));
  const [submitSummary, setSubmitSummary] = useState<string | null>(card.submissionSummary ?? null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [tableFilter, setTableFilter] = useState<Record<string, string>>({});

  const choiceOnly =
    card.fields.length === 1 &&
    (card.fields[0]?.type === "select" || card.fields[0]?.type === "multi_select");
  const isSubmitted = Boolean(card.submitted) || lockedSubmitted;
  const effectiveSummary =
    card.submissionSummary === "Submitted" ? null : (card.submissionSummary ?? submitSummary);
  const displayedValues =
    card.submitted && card.submittedValues && !lockedSubmitted ? card.submittedValues : values;
  const isLocked = disabled || isSubmitted || submitting;
  const hasInteractiveInputs = useMemo(
    () => card.fields.some((f) => f.type !== "export_action"),
    [card.fields],
  );

  const setFieldValue = (name: string, nextValue: unknown) => {
    setValues((prev) => ({ ...prev, [name]: nextValue }));
    setErrors((prev) => {
      if (!prev[name]) return prev;
      const copy = { ...prev };
      delete copy[name];
      return copy;
    });
  };

  const applyPreset = (presetValues: Record<string, unknown>) => {
    if (isLocked) return;
    setValues((prev) => ({ ...prev, ...presetValues }));
    setErrors({});
  };

  const handleFileUpload = async (field: BotFormField, fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    const files: BotFormUploadedFileValue[] = [];
    for (const file of Array.from(fileList)) {
      if (card.submitTarget?.mode !== "mcp_tool") {
        const item = {
          name: file.name,
          size: file.size,
          mimeType: file.type || "application/octet-stream",
        };
        picked.set(item, file);
        files.push(item);
        continue;
      }
      const isText =
        file.type.startsWith("text/") || /\.(json|csv|tsv|md|txt|xml|yaml|yml)$/i.test(file.name);
      if (isText) {
        const contentText = await file.text();
        files.push({
          name: file.name,
          size: file.size,
          mimeType: file.type || "text/plain",
          contentText: contentText.slice(0, 200_000),
        });
      } else {
        const buf = await file.arrayBuffer();
        const bytes = new Uint8Array(buf.slice(0, 512 * 1024));
        let binary = "";
        for (const byte of bytes) binary += String.fromCharCode(byte);
        files.push({
          name: file.name,
          size: file.size,
          mimeType: file.type || "application/octet-stream",
          dataBase64: btoa(binary),
        });
      }
    }
    setFieldValue(field.name, field.multiple ? files : files.slice(0, 1));
  };

  const handleCsvFileUpload = async (field: BotFormField, fileList: FileList | null) => {
    const file = fileList?.[0];
    if (!file) return;
    const text = await file.text();
    const parsed = parseDelimitedText(text, file.name);
    setFieldValue(field.name, parsed);
  };

  const handleSubmit = async () => {
    if (isLocked) return;
    const validationErrors = validateFormValues(card, values, isZh);
    if (Object.keys(validationErrors).length > 0) {
      setErrors(validationErrors);
      return;
    }

    const normalized = normalizeSubmittedValues(card, values);
    setSubmitting(true);
    setSubmitError(null);
    try {
      if (card.submitTarget?.mode === "mcp_tool" && onSubmitMcpTool) {
        const result = await onSubmitMcpTool({ card, values: normalized });
        setLockedSubmitted(true);
        setSubmitSummary(
          result.summary ??
            t(
              `Submitted to ${card.submitTarget.appSlug}.${card.submitTarget.toolName}`,
              `已提交到关联系统 ${card.submitTarget.appSlug}.${card.submitTarget.toolName}`,
            ),
        );
        if (card.submitTarget.alsoNotifyChat && result.notifyChatText) {
          await onSubmitChat(result.notifyChatText, normalized);
        }
      } else {
        const formatted = formatFormSubmissionForChat(card, normalized, isZh);
        await onSubmitChat(formatted, normalized, collectFormAttachments(card, values, picked));
        if (transient) return;
        setLockedSubmitted(true);
        setSubmitSummary(t("Submitted to conversation", "已提交并回传给 AI"));
      }
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className={`mt-3 space-y-3 workspace-card p-4 ${choiceOnly ? "max-w-lg" : ""}`}
      data-botvis-form-card={card.id}
      data-submitted={isSubmitted ? "true" : "false"}
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 flex-1 space-y-0.5">
          <div className="flex items-center gap-1.5">
            <SparklesIcon className="size-3.5 shrink-0 text-primary" />
            <p className="text-[13px] font-semibold text-foreground">{card.title}</p>
          </div>
          {card.description ? (
            <p className="text-xs leading-relaxed text-muted-foreground">{card.description}</p>
          ) : null}
        </div>
        <div className="flex items-center gap-1.5">
          {card.submitTarget?.mode === "mcp_tool" ? (
            <Badge variant="secondary" size="sm">
              MCP · {card.submitTarget.appSlug}
            </Badge>
          ) : null}
          {isSubmitted ? (
            <Badge
              variant="outline"
              size="sm"
              className="border-emerald-500/40 text-emerald-600 dark:text-emerald-400"
            >
              <LockIcon className="mr-1 size-3" />
              {t("Submitted", "已提交锁定")}
            </Badge>
          ) : null}
        </div>
      </div>

      {card.presets && card.presets.length > 0 && !isSubmitted ? (
        <div className="flex flex-wrap items-center gap-1.5" data-botvis-form-presets="">
          <span className="text-[11px] text-muted-foreground">
            {t("Quick presets:", "快捷预设：")}
          </span>
          {card.presets.map((preset) => (
            <Button
              key={preset.id}
              type="button"
              size="xs"
              variant="outline"
              disabled={isLocked}
              title={preset.description}
              onClick={() => applyPreset(preset.values)}
            >
              {preset.label}
            </Button>
          ))}
        </div>
      ) : null}

      <div className="space-y-3">
        {card.fields.map((field) => {
          const val = displayedValues[field.name];
          const fieldError = errors[field.name];

          return (
            <div key={field.name} className="space-y-1" data-botvis-form-field={field.name}>
              <div className="flex items-center justify-between gap-2">
                <label className="text-xs font-medium text-foreground">
                  {field.label}
                  {field.required ? <span className="ml-0.5 text-destructive">*</span> : null}
                </label>
                {field.description ? (
                  <span className="text-[11px] text-muted-foreground">{field.description}</span>
                ) : null}
              </div>

              {field.type === "text" || field.type === "date" || field.type === "number" ? (
                <Input
                  size="sm"
                  type={
                    field.type === "number" ? "number" : field.type === "date" ? "date" : "text"
                  }
                  value={val === null || val === undefined ? "" : String(val)}
                  min={field.min}
                  max={field.max}
                  step={field.step}
                  disabled={isLocked}
                  placeholder={field.placeholder}
                  onChange={(e) => setFieldValue(field.name, e.target.value)}
                />
              ) : null}

              {field.type === "textarea" ? (
                <textarea
                  rows={3}
                  disabled={isLocked}
                  value={typeof val === "string" ? val : ""}
                  placeholder={field.placeholder}
                  onChange={(e) => setFieldValue(field.name, e.target.value)}
                  className="w-full rounded-md border border-input bg-background px-2.5 py-1.5 text-xs text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:opacity-60"
                />
              ) : null}

              {field.type === "select" ? (
                field.options && field.options.length <= 6 ? (
                  <div
                    className={choiceOnly ? "grid gap-2" : "flex flex-wrap gap-1.5"}
                    role="radiogroup"
                    aria-label={field.label}
                  >
                    {field.options.map((opt) => {
                      const active = val === opt.value;
                      return (
                        <button
                          key={opt.value}
                          type="button"
                          role="radio"
                          aria-checked={active}
                          disabled={isLocked}
                          onClick={() => setFieldValue(field.name, opt.value)}
                          className={`${choiceOnly ? "flex min-h-11 items-center gap-2 rounded-lg px-3 py-2 text-left text-sm" : "rounded-md px-2.5 py-1 text-xs"} border transition-colors disabled:opacity-60 ${
                            active
                              ? "border-primary bg-primary/10 font-medium text-primary"
                              : "border-border/70 bg-background/60 text-foreground hover:bg-accent/50"
                          }`}
                        >
                          {choiceOnly ? (
                            <span
                              aria-hidden
                              className={`size-4 shrink-0 rounded-full border ${active ? "border-4 border-primary" : "border-muted-foreground"}`}
                            />
                          ) : null}
                          {opt.label}
                        </button>
                      );
                    })}
                  </div>
                ) : (
                  <select
                    disabled={isLocked}
                    value={typeof val === "string" ? val : ""}
                    onChange={(e) => setFieldValue(field.name, e.target.value)}
                    className="h-8 w-full rounded-md border border-input bg-background px-2.5 text-xs text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:opacity-60"
                  >
                    <option value="">{field.placeholder ?? t("Select...", "请选择...")}</option>
                    {(field.options ?? []).map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                )
              ) : null}

              {field.type === "multi_select" ? (
                <div
                  className={choiceOnly ? "grid grid-cols-2 gap-2" : "flex flex-wrap gap-1.5"}
                  role="group"
                  aria-label={field.label}
                >
                  {(field.options ?? []).map((opt) => {
                    const selected = Array.isArray(val) ? val.includes(opt.value) : false;
                    return (
                      <button
                        key={opt.value}
                        type="button"
                        role="checkbox"
                        aria-checked={selected}
                        disabled={isLocked}
                        onClick={() => {
                          const prev = Array.isArray(val) ? (val as string[]) : [];
                          const next = selected
                            ? prev.filter((item) => item !== opt.value)
                            : [...prev, opt.value];
                          setFieldValue(field.name, next);
                        }}
                        className={`inline-flex items-center border transition-colors disabled:opacity-60 ${choiceOnly ? "min-h-11 gap-2 rounded-lg px-3 py-2 text-left text-sm" : "gap-1 rounded-md px-2.5 py-1 text-xs"} ${
                          selected
                            ? "border-primary bg-primary/10 font-medium text-primary"
                            : "border-border/70 bg-background/60 text-foreground hover:bg-accent/50"
                        }`}
                      >
                        {choiceOnly ? (
                          <span
                            aria-hidden
                            className="grid size-4 shrink-0 place-items-center rounded-sm border border-current"
                          >
                            {selected ? <CheckIcon className="size-3" /> : null}
                          </span>
                        ) : selected ? (
                          <CheckIcon className="size-3" />
                        ) : null}
                        <span className="min-w-0 break-words">{opt.label}</span>
                      </button>
                    );
                  })}
                </div>
              ) : null}

              {field.type === "toggle" ? (
                <button
                  type="button"
                  role="switch"
                  aria-checked={Boolean(val)}
                  disabled={isLocked}
                  onClick={() => setFieldValue(field.name, !val)}
                  className={`inline-flex items-center gap-2 rounded-md border px-2.5 py-1 text-xs transition-colors disabled:opacity-60 ${
                    val
                      ? "border-primary/60 bg-primary/10 text-primary"
                      : "border-border/70 bg-background/50 text-muted-foreground"
                  }`}
                >
                  <span
                    className={`inline-block size-2.5 rounded-full ${
                      val ? "bg-primary" : "bg-muted-foreground/40"
                    }`}
                  />
                  <span>{val ? t("Enabled", "已开启") : t("Disabled", "已关闭")}</span>
                </button>
              ) : null}

              {field.type === "file_upload" ? (
                <div className="space-y-1.5">
                  <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-dashed border-border bg-muted/20 px-3 py-1.5 text-xs text-foreground hover:bg-accent/40">
                    <UploadIcon className="size-3.5 text-muted-foreground" />
                    <span>{t("Choose file(s)", "选择文件")}</span>
                    <input
                      type="file"
                      className="hidden"
                      disabled={isLocked}
                      accept={field.accept}
                      multiple={field.multiple}
                      onChange={(e) => void handleFileUpload(field, e.target.files)}
                    />
                  </label>
                  {Array.isArray(val) && val.length > 0 ? (
                    <div className="flex flex-wrap gap-1.5">
                      {(val as BotFormUploadedFileValue[]).map((file) => (
                        <Badge
                          key={`${file.name}-${file.size}-${file.mimeType}`}
                          variant="secondary"
                          size="sm"
                        >
                          {file.name} ({Math.max(1, Math.round(file.size / 1024))} KB)
                        </Badge>
                      ))}
                    </div>
                  ) : null}
                </div>
              ) : null}

              {field.type === "csv_import" ? (
                <div className="space-y-2 rounded-md border border-border/70 bg-muted/20 p-2.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-border bg-background px-2.5 py-1 text-xs font-medium text-foreground hover:bg-accent/40">
                      <FileSpreadsheetIcon className="size-3.5 text-primary" />
                      <span>{t("Upload CSV / TSV", "导入 CSV / TSV 文件")}</span>
                      <input
                        type="file"
                        className="hidden"
                        disabled={isLocked}
                        accept={field.accept ?? ".csv,.tsv,text/csv,text/tab-separated-values"}
                        onChange={(e) => void handleCsvFileUpload(field, e.target.files)}
                      />
                    </label>
                    <span className="text-[11px] text-muted-foreground">
                      {t("or paste CSV/TSV below", "或直接粘贴表格文本")}
                    </span>
                  </div>
                  <textarea
                    rows={3}
                    disabled={isLocked}
                    placeholder={
                      field.placeholder ??
                      t(
                        "name,amount,status\nAcme,1200,active",
                        "名称,金额,状态\n示例客户,1200,跟进中",
                      )
                    }
                    onChange={(e) => {
                      const parsed = parseDelimitedText(e.target.value, null);
                      setFieldValue(field.name, parsed.totalRows > 0 ? parsed : null);
                    }}
                    className="w-full rounded-md border border-input bg-background px-2 py-1 font-mono text-[11px] text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:opacity-60"
                  />
                  {val && typeof val === "object" && "headers" in val
                    ? (() => {
                        const csv = val as BotFormCsvImportValue;
                        const previewRows = csv.rows.slice(0, field.maxPreviewRows ?? 5);
                        return (
                          <div className="space-y-1.5" data-botvis-csv-preview="">
                            <div className="flex items-center justify-between text-[11px] text-muted-foreground">
                              <span>
                                {csv.fileName ? `${csv.fileName} · ` : ""}
                                {t(
                                  `Parsed ${csv.totalRows} row(s), ${csv.headers.length} column(s)`,
                                  `已解析 ${csv.totalRows} 行 · ${csv.headers.length} 列`,
                                )}
                              </span>
                            </div>
                            <div className="max-h-40 overflow-auto rounded border border-border/60 bg-background">
                              <table className="w-full border-collapse text-left text-[11px]">
                                <thead className="bg-muted/50">
                                  <tr>
                                    {csv.headers.map((header) => (
                                      <th
                                        key={header}
                                        className="border-b border-border/60 px-2 py-1 font-medium"
                                      >
                                        {header}
                                      </th>
                                    ))}
                                  </tr>
                                </thead>
                                <tbody>
                                  {previewRows.map((row) => (
                                    <tr
                                      key={csv.headers.map((h) => row[h] ?? "").join("\u001f")}
                                      className="border-b border-border/40 last:border-b-0"
                                    >
                                      {csv.headers.map((header) => (
                                        <td key={header} className="px-2 py-1 text-foreground">
                                          {row[header] ?? ""}
                                        </td>
                                      ))}
                                    </tr>
                                  ))}
                                </tbody>
                              </table>
                            </div>
                          </div>
                        );
                      })()
                    : null}
                </div>
              ) : null}

              {field.type === "data_table"
                ? (() => {
                    const rows: ReadonlyArray<BotFormTableRow> = field.rows ?? [];
                    const cols =
                      field.columns && field.columns.length > 0
                        ? field.columns
                        : rows.length > 0
                          ? Object.keys(rows[0]!)
                              .filter((k) => k !== "id")
                              .map((key) => ({ key, label: key }))
                          : [];
                    const selectedIds = new Set(extractSelectedDataTableIds(val));
                    const selectable = field.selectable !== false;
                    const query = (tableFilter[field.name] ?? "").trim().toLowerCase();
                    const filteredRows = query
                      ? rows.filter((row) =>
                          cols.some((col) =>
                            String(row[col.key] ?? "")
                              .toLowerCase()
                              .includes(query),
                          ),
                        )
                      : rows;
                    const allFilteredSelected =
                      filteredRows.length > 0 &&
                      filteredRows.every((row) => selectedIds.has(String(row.id)));

                    return (
                      <div className="space-y-1.5" data-botvis-data-table={field.name}>
                        {rows.length > 5 ? (
                          <Input
                            size="sm"
                            value={tableFilter[field.name] ?? ""}
                            placeholder={t("Filter rows...", "筛选表格行...")}
                            onChange={(e) =>
                              setTableFilter((prev) => ({ ...prev, [field.name]: e.target.value }))
                            }
                          />
                        ) : null}
                        <div className="max-h-56 overflow-auto rounded-md border border-border/70 bg-background">
                          <table className="w-full border-collapse text-left text-xs">
                            <thead className="sticky top-0 bg-muted/60">
                              <tr>
                                {selectable ? (
                                  <th className="w-8 border-b border-border/70 px-2 py-1.5">
                                    <input
                                      type="checkbox"
                                      disabled={isLocked}
                                      checked={allFilteredSelected}
                                      aria-label={t("Select all rows", "全选当前行")}
                                      onChange={() => {
                                        const next = new Set(selectedIds);
                                        if (allFilteredSelected) {
                                          for (const r of filteredRows) next.delete(String(r.id));
                                        } else {
                                          for (const r of filteredRows) next.add(String(r.id));
                                        }
                                        setFieldValue(field.name, Array.from(next));
                                      }}
                                    />
                                  </th>
                                ) : null}
                                {cols.map((col) => (
                                  <th
                                    key={col.key}
                                    className="border-b border-border/70 px-2 py-1.5 font-medium"
                                  >
                                    {col.label}
                                  </th>
                                ))}
                              </tr>
                            </thead>
                            <tbody>
                              {filteredRows.map((row) => {
                                const checked = selectedIds.has(String(row.id));
                                return (
                                  <tr
                                    key={row.id}
                                    className={`border-b border-border/40 last:border-b-0 ${
                                      checked ? "bg-primary/6" : "hover:bg-accent/30"
                                    }`}
                                  >
                                    {selectable ? (
                                      <td className="px-2 py-1.5">
                                        <input
                                          type="checkbox"
                                          disabled={isLocked}
                                          checked={checked}
                                          onChange={() => {
                                            const next = new Set(selectedIds);
                                            if (checked) next.delete(String(row.id));
                                            else next.add(String(row.id));
                                            setFieldValue(field.name, Array.from(next));
                                          }}
                                        />
                                      </td>
                                    ) : null}
                                    {cols.map((col) => (
                                      <td key={col.key} className="px-2 py-1.5 text-foreground">
                                        {row[col.key] === null || row[col.key] === undefined
                                          ? ""
                                          : String(row[col.key])}
                                      </td>
                                    ))}
                                  </tr>
                                );
                              })}
                            </tbody>
                          </table>
                        </div>
                        {selectable ? (
                          <div className="text-[11px] text-muted-foreground">
                            {t(
                              `Selected ${selectedIds.size} of ${rows.length} row(s)`,
                              `已勾选 ${selectedIds.size} / ${rows.length} 行`,
                            )}
                          </div>
                        ) : null}
                      </div>
                    );
                  })()
                : null}

              {field.type === "export_action" ? (
                <div className="flex flex-wrap items-center gap-2">
                  {(field.exportFormats ?? ["csv", "json"]).includes("csv") ? (
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      onClick={() => {
                        const csv = serializeTableToCsv(field.columns, field.rows ?? []);
                        const base = field.exportFileName ?? field.name;
                        triggerFileDownload(`${base}.csv`, csv, "text/csv;charset=utf-8");
                      }}
                    >
                      <DownloadIcon className="size-3" />
                      {t("Export CSV", "一键导出 CSV")}
                    </Button>
                  ) : null}
                  {(field.exportFormats ?? ["csv", "json"]).includes("json") ? (
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      onClick={() => {
                        const json = serializeTableToJson(field.rows ?? []);
                        const base = field.exportFileName ?? field.name;
                        triggerFileDownload(`${base}.json`, json, "application/json;charset=utf-8");
                      }}
                    >
                      <DownloadIcon className="size-3" />
                      {t("Export JSON", "一键导出 JSON")}
                    </Button>
                  ) : null}
                </div>
              ) : null}

              {fieldError ? (
                <p className="text-[11px] font-medium text-destructive">{fieldError}</p>
              ) : null}
            </div>
          );
        })}
      </div>

      {submitError ? (
        <p className="rounded-md border border-destructive/40 bg-destructive/10 px-2.5 py-1.5 text-xs text-destructive">
          {submitError}
        </p>
      ) : null}

      {isSubmitted ? (
        <div className="flex items-center gap-1.5 rounded-md border border-emerald-500/30 bg-emerald-500/8 px-2.5 py-1.5 text-xs text-emerald-700 dark:text-emerald-300">
          <CheckCircle2Icon className="size-3.5 shrink-0" />
          <span>{effectiveSummary ?? t("Form submitted and locked", "表单已提交并锁定")}</span>
        </div>
      ) : hasInteractiveInputs ? (
        <div className="flex items-center justify-end gap-2 pt-1">
          <Button
            type="button"
            size={choiceOnly ? "lg" : "xs"}
            variant="default"
            disabled={
              isLocked ||
              (choiceOnly &&
                card.fields[0]?.required === true &&
                !String(values[card.fields[0].name] ?? ""))
            }
            onClick={() => void handleSubmit()}
          >
            {submitting
              ? t("Submitting...", "提交中...")
              : (card.submitLabel ?? t("Submit", "确认提交"))}
          </Button>
        </div>
      ) : null}
    </div>
  );
}
