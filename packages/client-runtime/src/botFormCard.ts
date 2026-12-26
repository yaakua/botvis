export type BotFormFieldType =
  | "text"
  | "textarea"
  | "number"
  | "date"
  | "select"
  | "multi_select"
  | "toggle"
  | "file_upload"
  | "csv_import"
  | "data_table"
  | "export_action";

export interface BotFormOption {
  value: string;
  label: string;
  description?: string | undefined;
}

export interface BotFormTableColumn {
  key: string;
  label: string;
  align?: "left" | "center" | "right" | undefined;
}

export type BotFormTableRow = Record<string, unknown> & {
  id: string;
};

export interface BotFormPreset {
  id: string;
  label: string;
  description?: string | undefined;
  values: Record<string, unknown>;
}

export interface BotFormField {
  name: string;
  label: string;
  type: BotFormFieldType;
  description?: string | undefined;
  placeholder?: string | undefined;
  required?: boolean | undefined;
  defaultValue?: unknown;
  options?: BotFormOption[] | undefined;
  min?: number | undefined;
  max?: number | undefined;
  step?: number | undefined;
  accept?: string | undefined;
  multiple?: boolean | undefined;
  columns?: BotFormTableColumn[] | undefined;
  rows?: BotFormTableRow[] | undefined;
  selectable?: boolean | undefined;
  exportFormats?: Array<"csv" | "json"> | undefined;
  exportFileName?: string | undefined;
  maxPreviewRows?: number | undefined;
}

export type BotFormSubmitTarget =
  | {
      mode: "chat";
    }
  | {
      mode: "mcp_tool";
      appSlug: string;
      toolName: string;
      alsoNotifyChat?: boolean | undefined;
    };

export interface BotFormCard {
  id: string;
  title: string;
  description?: string | undefined;
  fields: BotFormField[];
  presets?: BotFormPreset[] | undefined;
  submitLabel?: string | undefined;
  cancelLabel?: string | undefined;
  submitTarget?: BotFormSubmitTarget | undefined;
  submitted?: boolean | undefined;
  submittedAt?: string | null | undefined;
  submittedValues?: Record<string, unknown> | null | undefined;
  submissionSummary?: string | null | undefined;
}

export interface BotFormUploadedFileValue {
  name: string;
  size: number;
  mimeType: string;
  contentText?: string | undefined;
  dataBase64?: string | undefined;
}

export interface BotFormCsvImportValue {
  fileName: string | null;
  delimiter: "," | "\t" | ";";
  headers: string[];
  rows: Record<string, string>[];
  totalRows: number;
}

const VALID_FIELD_TYPES = new Set<BotFormFieldType>([
  "text",
  "textarea",
  "number",
  "date",
  "select",
  "multi_select",
  "toggle",
  "file_upload",
  "csv_import",
  "data_table",
  "export_action",
]);

function normalizeOptions(raw: unknown): BotFormOption[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const options: BotFormOption[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (typeof item === "string" && item.trim()) {
      const value = item.trim();
      if (!seen.has(value)) {
        seen.add(value);
        options.push({ value, label: value });
      }
      continue;
    }
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const rec = item as Record<string, unknown>;
    const rawValue =
      typeof rec.value === "string"
        ? rec.value.trim()
        : typeof rec.id === "string"
          ? rec.id.trim()
          : typeof rec.label === "string"
            ? rec.label.trim()
            : "";
    const rawLabel =
      typeof rec.label === "string" && rec.label.trim() ? rec.label.trim() : rawValue;
    if (!rawValue || !rawLabel || seen.has(rawValue)) continue;
    seen.add(rawValue);
    const description =
      typeof rec.description === "string" && rec.description.trim()
        ? rec.description.trim()
        : undefined;
    options.push(
      description
        ? { value: rawValue, label: rawLabel, description }
        : { value: rawValue, label: rawLabel },
    );
  }
  return options.length > 0 ? options : undefined;
}

function normalizeColumns(raw: unknown): BotFormTableColumn[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const cols: BotFormTableColumn[] = [];
  for (const item of raw) {
    if (typeof item === "string" && item.trim()) {
      const key = item.trim();
      cols.push({ key, label: key });
      continue;
    }
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const rec = item as Record<string, unknown>;
    const key = typeof rec.key === "string" ? rec.key.trim() : "";
    if (!key) continue;
    const label = typeof rec.label === "string" && rec.label.trim() ? rec.label.trim() : key;
    const align =
      rec.align === "center" || rec.align === "right" || rec.align === "left"
        ? rec.align
        : undefined;
    cols.push(align ? { key, label, align } : { key, label });
  }
  return cols.length > 0 ? cols : undefined;
}

function normalizeRows(raw: unknown): BotFormTableRow[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const rows: BotFormTableRow[] = [];
  for (let i = 0; i < raw.length; i += 1) {
    const item = raw[i];
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const rec = item as Record<string, unknown>;
    const id =
      typeof rec.id === "string" && rec.id.trim()
        ? rec.id.trim()
        : typeof rec.id === "number"
          ? String(rec.id)
          : `row-${i + 1}`;
    rows.push({ ...rec, id });
  }
  return rows;
}

function normalizePresets(raw: unknown): BotFormPreset[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const presets: BotFormPreset[] = [];
  for (let i = 0; i < raw.length; i += 1) {
    const item = raw[i];
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const rec = item as Record<string, unknown>;
    const label = typeof rec.label === "string" ? rec.label.trim() : "";
    const values =
      rec.values && typeof rec.values === "object" && !Array.isArray(rec.values)
        ? (rec.values as Record<string, unknown>)
        : null;
    if (!label || !values) continue;
    const id = typeof rec.id === "string" && rec.id.trim() ? rec.id.trim() : `preset-${i + 1}`;
    const description =
      typeof rec.description === "string" && rec.description.trim()
        ? rec.description.trim()
        : undefined;
    presets.push(description ? { id, label, description, values } : { id, label, values });
  }
  return presets.length > 0 ? presets : undefined;
}

function normalizeSubmitTarget(raw: unknown): BotFormSubmitTarget | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const rec = raw as Record<string, unknown>;
  if (rec.mode === "mcp_tool") {
    const appSlug = typeof rec.appSlug === "string" ? rec.appSlug.trim() : "";
    const toolName = typeof rec.toolName === "string" ? rec.toolName.trim() : "";
    if (!appSlug || !toolName) return undefined;
    return {
      mode: "mcp_tool",
      appSlug,
      toolName,
      ...(typeof rec.alsoNotifyChat === "boolean" ? { alsoNotifyChat: rec.alsoNotifyChat } : {}),
    };
  }
  if (rec.mode === "chat") {
    return { mode: "chat" };
  }
  return undefined;
}

export function normalizeBotFormCard(raw: unknown): BotFormCard | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const rec = raw as Record<string, unknown>;
  const title = typeof rec.title === "string" ? rec.title.trim() : "";
  const rawFields = Array.isArray(rec.fields) ? rec.fields : [];
  if (!title || rawFields.length === 0) return null;

  const fields: BotFormField[] = [];
  const seenNames = new Set<string>();
  for (let i = 0; i < rawFields.length; i += 1) {
    const item = rawFields[i];
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const f = item as Record<string, unknown>;
    const rawType = typeof f.type === "string" ? f.type.trim() : "text";
    const type: BotFormFieldType = VALID_FIELD_TYPES.has(rawType as BotFormFieldType)
      ? (rawType as BotFormFieldType)
      : "text";
    const name = typeof f.name === "string" && f.name.trim() ? f.name.trim() : `field_${i + 1}`;
    if (seenNames.has(name)) continue;
    seenNames.add(name);
    const label = typeof f.label === "string" && f.label.trim() ? f.label.trim() : name;
    const options = normalizeOptions(f.options);
    const columns = normalizeColumns(f.columns);
    const rows = normalizeRows(f.rows);
    const exportFormats = Array.isArray(f.exportFormats)
      ? f.exportFormats.filter((fmt): fmt is "csv" | "json" => fmt === "csv" || fmt === "json")
      : undefined;

    fields.push({
      name,
      label,
      type,
      ...(typeof f.description === "string" && f.description.trim()
        ? { description: f.description.trim() }
        : {}),
      ...(typeof f.placeholder === "string" && f.placeholder.trim()
        ? { placeholder: f.placeholder.trim() }
        : {}),
      ...(typeof f.required === "boolean" ? { required: f.required } : {}),
      ...(f.defaultValue !== undefined ? { defaultValue: f.defaultValue } : {}),
      ...(options ? { options } : {}),
      ...(typeof f.min === "number" && Number.isFinite(f.min) ? { min: f.min } : {}),
      ...(typeof f.max === "number" && Number.isFinite(f.max) ? { max: f.max } : {}),
      ...(typeof f.step === "number" && Number.isFinite(f.step) ? { step: f.step } : {}),
      ...(typeof f.accept === "string" && f.accept.trim() ? { accept: f.accept.trim() } : {}),
      ...(typeof f.multiple === "boolean" ? { multiple: f.multiple } : {}),
      ...(columns ? { columns } : {}),
      ...(rows ? { rows } : {}),
      ...(typeof f.selectable === "boolean" ? { selectable: f.selectable } : {}),
      ...(exportFormats && exportFormats.length > 0 ? { exportFormats } : {}),
      ...(typeof f.exportFileName === "string" && f.exportFileName.trim()
        ? { exportFileName: f.exportFileName.trim() }
        : {}),
      ...(typeof f.maxPreviewRows === "number" && Number.isFinite(f.maxPreviewRows)
        ? { maxPreviewRows: Math.max(1, Math.min(200, Math.floor(f.maxPreviewRows))) }
        : {}),
    });
  }
  if (fields.length === 0) return null;

  const presets = normalizePresets(rec.presets);
  const submitTarget = normalizeSubmitTarget(rec.submitTarget);

  return {
    id: typeof rec.id === "string" && rec.id.trim() ? rec.id.trim() : "form-card",
    title,
    ...(typeof rec.description === "string" && rec.description.trim()
      ? { description: rec.description.trim() }
      : {}),
    fields,
    ...(presets ? { presets } : {}),
    ...(typeof rec.submitLabel === "string" && rec.submitLabel.trim()
      ? { submitLabel: rec.submitLabel.trim() }
      : {}),
    ...(typeof rec.cancelLabel === "string" && rec.cancelLabel.trim()
      ? { cancelLabel: rec.cancelLabel.trim() }
      : {}),
    ...(submitTarget ? { submitTarget } : {}),
    ...(typeof rec.submitted === "boolean" ? { submitted: rec.submitted } : {}),
    ...(typeof rec.submittedAt === "string" ? { submittedAt: rec.submittedAt } : {}),
    ...(rec.submittedValues &&
    typeof rec.submittedValues === "object" &&
    !Array.isArray(rec.submittedValues)
      ? { submittedValues: rec.submittedValues as Record<string, unknown> }
      : {}),
    ...(typeof rec.submissionSummary === "string"
      ? { submissionSummary: rec.submissionSummary }
      : {}),
  };
}

export function extractMessageFormCard(
  meta: Readonly<Record<string, unknown>> | null | undefined,
): BotFormCard | null {
  if (!meta) return null;
  return normalizeBotFormCard(meta.formCard);
}

function detectDelimiter(text: string): "," | "\t" | ";" {
  const firstLine = text.split(/\r?\n/).find((line) => line.trim().length > 0) ?? "";
  const tabs = (firstLine.match(/\t/g) ?? []).length;
  const commas = (firstLine.match(/,/g) ?? []).length;
  const semis = (firstLine.match(/;/g) ?? []).length;
  if (tabs >= commas && tabs >= semis && tabs > 0) return "\t";
  if (semis > commas && semis > 0) return ";";
  return ",";
}

/** RFC-4180 aware CSV/TSV parser supporting quoted values and escaped quotes. */
export function parseDelimitedText(
  rawText: string,
  fileName: string | null = null,
): BotFormCsvImportValue {
  const cleaned = rawText.replace(/^\uFEFF/, "").trim();
  const delimiter = detectDelimiter(cleaned);
  if (!cleaned) {
    return { fileName, delimiter, headers: [], rows: [], totalRows: 0 };
  }

  const parsedRows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let inQuotes = false;

  for (let i = 0; i < cleaned.length; i += 1) {
    const ch = cleaned[i]!;
    const next = cleaned[i + 1];
    if (inQuotes) {
      if (ch === '"' && next === '"') {
        cell += '"';
        i += 1;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cell += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(cell.trim());
      cell = "";
    } else if (ch === "\r" && next === "\n") {
      row.push(cell.trim());
      parsedRows.push(row);
      row = [];
      cell = "";
      i += 1;
    } else if (ch === "\n" || ch === "\r") {
      row.push(cell.trim());
      parsedRows.push(row);
      row = [];
      cell = "";
    } else {
      cell += ch;
    }
  }
  row.push(cell.trim());
  if (row.some((c) => c.length > 0)) {
    parsedRows.push(row);
  }

  if (parsedRows.length === 0) {
    return { fileName, delimiter, headers: [], rows: [], totalRows: 0 };
  }

  const rawHeaders = parsedRows[0] ?? [];
  const headers = rawHeaders.map((h, idx) => h || `col_${idx + 1}`);
  const rows: Record<string, string>[] = [];
  for (let r = 1; r < parsedRows.length; r += 1) {
    const cells = parsedRows[r]!;
    if (cells.every((c) => c.length === 0)) continue;
    const obj: Record<string, string> = {};
    for (let c = 0; c < headers.length; c += 1) {
      obj[headers[c]!] = cells[c] ?? "";
    }
    rows.push(obj);
  }

  return {
    fileName,
    delimiter,
    headers,
    rows,
    totalRows: rows.length,
  };
}

function escapeCsvCell(value: unknown): string {
  const str = value === null || value === undefined ? "" : String(value);
  if (/[",\r\n]/.test(str)) {
    return `"${str.replaceAll('"', '""')}"`;
  }
  return str;
}

export function serializeTableToCsv(
  columns: ReadonlyArray<BotFormTableColumn> | undefined,
  rows: ReadonlyArray<Record<string, unknown>>,
): string {
  const resolvedColumns: ReadonlyArray<BotFormTableColumn> =
    columns && columns.length > 0
      ? columns
      : rows.length > 0
        ? Object.keys(rows[0]!).map((key) => ({ key, label: key }))
        : [];
  if (resolvedColumns.length === 0) return "";
  const headerLine = resolvedColumns.map((col) => escapeCsvCell(col.label)).join(",");
  const bodyLines = rows.map((row) =>
    resolvedColumns.map((col) => escapeCsvCell(row[col.key])).join(","),
  );
  return [headerLine, ...bodyLines].join("\n");
}

export function serializeTableToJson(rows: ReadonlyArray<Record<string, unknown>>): string {
  return JSON.stringify(rows, null, 2);
}

export function extractSelectedDataTableIds(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.map(String);
  }
  if (
    value &&
    typeof value === "object" &&
    Array.isArray((value as { selectedIds?: unknown }).selectedIds)
  ) {
    return ((value as { selectedIds: unknown[] }).selectedIds ?? []).map(String);
  }
  return [];
}

export function buildInitialFormValues(card: BotFormCard): Record<string, unknown> {
  if (card.submitted && card.submittedValues) {
    return { ...card.submittedValues };
  }
  const initial: Record<string, unknown> = {};
  for (const field of card.fields) {
    if (field.defaultValue !== undefined) {
      initial[field.name] = field.defaultValue;
      continue;
    }
    switch (field.type) {
      case "toggle":
        initial[field.name] = false;
        break;
      case "multi_select":
      case "data_table":
      case "file_upload":
        initial[field.name] = [];
        break;
      case "number":
        initial[field.name] = "";
        break;
      case "csv_import":
        initial[field.name] = null;
        break;
      case "export_action":
        break;
      default:
        initial[field.name] = "";
        break;
    }
  }
  return initial;
}

export function validateFormValues(
  card: BotFormCard,
  values: Readonly<Record<string, unknown>>,
  isZh: boolean,
): Record<string, string> {
  const errors: Record<string, string> = {};
  for (const field of card.fields) {
    if (field.type === "export_action") continue;
    const value = values[field.name];
    if (field.required) {
      const emptyDataTable =
        field.type === "data_table" && extractSelectedDataTableIds(value).length === 0;
      const empty =
        value === undefined ||
        value === null ||
        (typeof value === "string" && value.trim().length === 0) ||
        (Array.isArray(value) && value.length === 0) ||
        emptyDataTable ||
        (field.type === "csv_import" &&
          (typeof value !== "object" ||
            !Array.isArray((value as BotFormCsvImportValue).rows) ||
            (value as BotFormCsvImportValue).rows.length === 0));
      if (empty) {
        errors[field.name] = isZh ? `请填写「${field.label}」` : `"${field.label}" is required`;
        continue;
      }
    }
    if (field.type === "number" && value !== "" && value !== null && value !== undefined) {
      const num = typeof value === "number" ? value : Number(value);
      if (!Number.isFinite(num)) {
        errors[field.name] = isZh ? "请输入有效数字" : "Enter a valid number";
      } else {
        if (field.min !== undefined && num < field.min) {
          errors[field.name] = isZh ? `不能小于 ${field.min}` : `Must be >= ${field.min}`;
        }
        if (field.max !== undefined && num > field.max) {
          errors[field.name] = isZh ? `不能大于 ${field.max}` : `Must be <= ${field.max}`;
        }
      }
    }
  }
  return errors;
}

export function normalizeSubmittedValues(
  card: BotFormCard,
  rawValues: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  const normalized: Record<string, unknown> = {};
  for (const field of card.fields) {
    if (field.type === "export_action") continue;
    const value = rawValues[field.name];
    if (field.type === "number") {
      if (value === "" || value === null || value === undefined) {
        normalized[field.name] = null;
      } else {
        const parsed = Number(value);
        normalized[field.name] = Number.isFinite(parsed) ? parsed : value;
      }
      continue;
    }
    if (field.type === "data_table" && field.rows) {
      const selectedIdSet = new Set(extractSelectedDataTableIds(value));
      const selectedRows = field.rows.filter((row: BotFormTableRow) =>
        selectedIdSet.has(String(row.id)),
      );
      normalized[field.name] = {
        selectedIds: Array.from(selectedIdSet),
        selectedRows,
      };
      continue;
    }
    normalized[field.name] = value;
  }
  return normalized;
}

export function formatFormSubmissionForChat(
  card: BotFormCard,
  submittedValues: Readonly<Record<string, unknown>>,
  isZh: boolean,
): string {
  const header = isZh ? `已提交表单「${card.title}」：` : `Submitted form "${card.title}":`;
  const payload = {
    formId: card.id,
    title: card.title,
    values: submittedValues,
  };
  return `${header}\n\`\`\`json\n${JSON.stringify(payload, null, 2)}\n\`\`\``;
}

export function formatMcpFormSubmissionForChat(
  card: BotFormCard,
  summary: string | undefined,
  resultPayload: unknown,
  isZh: boolean,
): string {
  const target = summary ?? "MCP Tool";
  const header = isZh
    ? `已通过表单「${card.title}」调用 ${target}：`
    : `Invoked ${target} via form "${card.title}":`;
  return `${header}\n\`\`\`json\n${JSON.stringify(resultPayload, null, 2)}\n\`\`\``;
}
