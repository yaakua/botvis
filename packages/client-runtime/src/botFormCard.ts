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

export function formatBotPreviewText(raw: string | null | undefined): string | null {
  if (!raw) return null;
  // The sidebar may receive an already truncated message without the closing tag.
  const cleaned = raw
    .replace(/<botvis_form_submission>\s*\{[\s\S]*$/i, "")
    .replace(/```botvis-form\b[\s\S]*?(?:```|$)/gi, " ")
    .replace(/[\u200B-\u200D\uFEFF]/g, "")
    .replace(/^\s*(?:#{1,6}\s+|>\s*|[-*•]\s+|\d+\.\s+)/gm, "")
    .replace(/\*\*|__|~~|`/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return cleaned.length > 0 ? cleaned : null;
}

export function stripBotFormFence(text: string, streaming: boolean): string {
  if (!text.includes("```")) return text;
  const start = /^```botvis-form\b/im.exec(text);
  if (!start) return text;
  const body = start.index + start[0].length;
  const end = text.indexOf("```", body);
  if (end < 0) return streaming ? text.slice(0, start.index).trimEnd() : text;
  try {
    if (!normalizeBotFormCard(JSON.parse(text.slice(body, end)))) return text;
    return (text.slice(0, start.index) + text.slice(end + 3)).trim();
  } catch {
    return text;
  }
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

export function collectFormAttachments<T>(
  card: BotFormCard,
  values: Readonly<Record<string, unknown>>,
  selected: WeakMap<object, T>,
): T[] {
  const attachments: T[] = [];
  for (const field of card.fields) {
    const files = values[field.name];
    if (field.type !== "file_upload" || !Array.isArray(files)) continue;
    for (const file of files) {
      const attachment = selected.get(file);
      if (attachment !== undefined) attachments.push(attachment);
    }
  }
  return attachments;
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
    if (
      field.type === "file_upload" &&
      card.submitTarget?.mode !== "mcp_tool" &&
      Array.isArray(value)
    ) {
      normalized[field.name] = value
        .filter(isPlainRecord)
        .map(({ name, size, mimeType }) => ({ name, size, mimeType }));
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

export interface BotFormSubmissionStructuredField {
  readonly name: string;
  readonly label: string;
  readonly type: BotFormFieldType;
  readonly value: unknown;
  readonly displayValue: string;
}

const BOT_FORM_SUBMISSION_OPEN_TAG = "<botvis_form_submission>";
const BOT_FORM_SUBMISSION_CLOSE_TAG = "</botvis_form_submission>";
const FORM_SUBMISSION_BLOCK_RE =
  /(?:\r?\n)*<botvis_form_submission>\s*([\s\S]*?)\s*<\/botvis_form_submission>\s*$/;
const LEGACY_FORM_SUBMISSION_RE =
  /^(已提交表单「([^」]+)」：|Submitted form "([^"]+)":)\r?\n```json\r?\n([\s\S]+?)\r?\n```\s*$/;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function summarizeTableRowLabel(
  row: Record<string, unknown>,
  columns: ReadonlyArray<BotFormTableColumn> | undefined,
): string {
  if (columns && columns.length > 0) {
    for (const col of columns) {
      const cell = row[col.key];
      if (typeof cell === "string" && cell.trim().length > 0) return cell.trim();
      if (typeof cell === "number" && Number.isFinite(cell)) return String(cell);
    }
  }
  for (const key of ["name", "title", "label", "sku", "id"]) {
    const cell = row[key];
    if (typeof cell === "string" && cell.trim().length > 0) return cell.trim();
    if (typeof cell === "number" && Number.isFinite(cell)) return String(cell);
  }
  return "";
}

function formatBooleanAnswer(value: boolean, isZh: boolean): string {
  // oxlint-disable-next-line t3code/no-untranslated-copy -- bilingual zh/en form submission text chosen via isZh
  return isZh ? (value ? "是" : "否") : value ? "Yes" : "No";
}

function formatFallbackSubmittedSummary(title: string, isZh: boolean): string {
  // oxlint-disable-next-line t3code/no-untranslated-copy -- bilingual zh/en form submission text chosen via isZh
  return isZh ? `已提交表单「${title}」` : `Submitted form "${title}"`;
}

function formatFormFieldDisplayValue(
  field: BotFormField,
  value: unknown,
  isZh: boolean,
): string | null {
  if (value === undefined || value === null) return null;
  const listSep = isZh ? "、" : ", ";

  switch (field.type) {
    case "export_action":
      return null;
    case "select": {
      if (typeof value !== "string") return null;
      const trimmed = value.trim();
      if (!trimmed) return null;
      const option = field.options?.find((opt) => opt.value === trimmed);
      return option?.label ?? trimmed;
    }
    case "multi_select": {
      if (!Array.isArray(value) || value.length === 0) return null;
      const labels = value
        .map((item) => {
          const raw = String(item).trim();
          if (!raw) return "";
          const option = field.options?.find((opt) => opt.value === raw);
          return option?.label ?? raw;
        })
        .filter((item) => item.length > 0);
      return labels.length > 0 ? labels.join(listSep) : null;
    }
    case "toggle": {
      if (typeof value !== "boolean") return null;
      return formatBooleanAnswer(value, isZh);
    }
    case "number": {
      if (typeof value === "number" && Number.isFinite(value)) return String(value);
      if (typeof value === "string" && value.trim().length > 0) return value.trim();
      return null;
    }
    case "text":
    case "date":
    case "textarea": {
      if (typeof value !== "string") return null;
      const trimmed = value.trim();
      return trimmed.length > 0 ? trimmed : null;
    }
    case "file_upload": {
      if (!Array.isArray(value) || value.length === 0) return null;
      const names = value
        .map((item) =>
          isPlainRecord(item) && typeof item.name === "string" ? item.name.trim() : "",
        )
        .filter((name) => name.length > 0);
      return names.length > 0 ? names.join(listSep) : null;
    }
    case "csv_import": {
      if (!isPlainRecord(value)) return null;
      const rows = Array.isArray(value.rows) ? value.rows : [];
      const totalRows =
        typeof value.totalRows === "number" && Number.isFinite(value.totalRows)
          ? value.totalRows
          : rows.length;
      if (totalRows <= 0) return null;
      const fileName =
        typeof value.fileName === "string" && value.fileName.trim().length > 0
          ? value.fileName.trim()
          : null;
      return isZh
        ? fileName
          ? `${fileName}（共 ${totalRows} 行）`
          : `共 ${totalRows} 行`
        : fileName
          ? `${fileName} (${totalRows} rows)`
          : `${totalRows} rows`;
    }
    case "data_table": {
      const selectedRows =
        isPlainRecord(value) && Array.isArray(value.selectedRows)
          ? value.selectedRows.filter(isPlainRecord)
          : [];
      const selectedIds = extractSelectedDataTableIds(value);
      const labels: string[] = [];
      if (selectedRows.length > 0) {
        for (const row of selectedRows) {
          const label = summarizeTableRowLabel(row, field.columns);
          if (label) labels.push(label);
        }
      } else if (selectedIds.length > 0) {
        const rowById = new Map((field.rows ?? []).map((row) => [String(row.id), row]));
        for (const id of selectedIds) {
          const matched = rowById.get(id);
          const label = matched ? summarizeTableRowLabel(matched, field.columns) : id;
          if (label) labels.push(label);
        }
      }
      if (labels.length === 0) return null;
      if (labels.length <= 5) return labels.join(listSep);
      return isZh
        ? `${labels.slice(0, 3).join(listSep)} 等共 ${labels.length} 项`
        : `${labels.slice(0, 3).join(listSep)} and ${labels.length - 3} more (${labels.length} selected)`;
    }
  }
}

function formatFieldAnswerLine(label: string, displayValue: string, isZh: boolean): string {
  const sep = isZh ? "：" : ": ";
  return displayValue.includes("\n")
    ? `${label}${sep}\n${displayValue}`
    : `${label}${sep}${displayValue}`;
}

function buildFormSubmissionStructuredFields(
  card: BotFormCard,
  submittedValues: Readonly<Record<string, unknown>>,
  isZh: boolean,
): BotFormSubmissionStructuredField[] {
  const entries: BotFormSubmissionStructuredField[] = [];
  for (const field of card.fields) {
    if (field.type === "export_action") continue;
    const value = submittedValues[field.name];
    const displayValue = formatFormFieldDisplayValue(field, value, isZh);
    if (displayValue === null) continue;
    entries.push({
      name: field.name,
      label: field.label,
      type: field.type,
      value,
      displayValue,
    });
  }
  return entries;
}

export function formatFormSubmissionDisplayText(
  card: BotFormCard,
  submittedValues: Readonly<Record<string, unknown>>,
  isZh: boolean,
): string {
  const fields = buildFormSubmissionStructuredFields(card, submittedValues, isZh);
  if (fields.length === 0) {
    return formatFallbackSubmittedSummary(card.title, isZh);
  }
  return fields
    .map((entry) => formatFieldAnswerLine(entry.label, entry.displayValue, isZh))
    .join("\n");
}

function wrapFormSubmissionPayload(displayText: string, payload: Record<string, unknown>): string {
  return `${displayText}\n\n${BOT_FORM_SUBMISSION_OPEN_TAG}\n${JSON.stringify(payload, null, 2)}\n${BOT_FORM_SUBMISSION_CLOSE_TAG}`;
}

export function formatFormSubmissionForChat(
  card: BotFormCard,
  submittedValues: Readonly<Record<string, unknown>>,
  isZh: boolean,
): string {
  const fields = buildFormSubmissionStructuredFields(card, submittedValues, isZh);
  const displayText =
    fields.length > 0
      ? fields
          .map((entry) => formatFieldAnswerLine(entry.label, entry.displayValue, isZh))
          .join("\n")
      : formatFallbackSubmittedSummary(card.title, isZh);
  return wrapFormSubmissionPayload(displayText, {
    formId: card.id,
    title: card.title,
    fields,
    values: submittedValues,
  });
}

export function formatMcpFormSubmissionForChat(
  card: BotFormCard,
  summary: string | undefined,
  resultPayload: unknown,
  isZh: boolean,
  submittedValues?: Readonly<Record<string, unknown>>,
): string {
  const target = summary ?? "MCP Tool";
  const fields = submittedValues
    ? buildFormSubmissionStructuredFields(card, submittedValues, isZh)
    : [];
  const actionLine = isZh
    ? fields.length > 0
      ? `执行操作：已调用 ${target}`
      : `已通过「${card.title}」调用 ${target}`
    : fields.length > 0
      ? `Action: Invoked ${target}`
      : `Invoked ${target} via "${card.title}"`;
  const displayText =
    fields.length > 0
      ? `${fields
          .map((entry) => formatFieldAnswerLine(entry.label, entry.displayValue, isZh))
          .join("\n")}\n${actionLine}`
      : actionLine;
  return wrapFormSubmissionPayload(displayText, {
    formId: card.id,
    title: card.title,
    target,
    ...(fields.length > 0 ? { fields } : {}),
    ...(submittedValues ? { values: submittedValues } : {}),
    result: resultPayload,
  });
}

function formatFallbackJsonValue(value: unknown, isZh: boolean): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value === "boolean") return formatBooleanAnswer(value, isZh);
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
  }
  if (Array.isArray(value)) {
    const items = value
      .map((item) => formatFallbackJsonValue(item, isZh))
      .filter((item): item is string => item !== null);
    return items.length > 0 ? items.join(isZh ? "、" : ", ") : null;
  }
  if (isPlainRecord(value)) {
    if (Array.isArray(value.selectedRows) && value.selectedRows.length > 0) {
      const labels = value.selectedRows
        .filter(isPlainRecord)
        .map((row) => summarizeTableRowLabel(row, undefined))
        .filter((label) => label.length > 0);
      if (labels.length > 0) return labels.join(isZh ? "、" : ", ");
    }
    if (Array.isArray(value.selectedIds) && value.selectedIds.length > 0) {
      return value.selectedIds.map(String).join(isZh ? "、" : ", ");
    }
    if (Array.isArray(value.rows) && typeof value.totalRows === "number" && value.totalRows > 0) {
      const fileName =
        typeof value.fileName === "string" && value.fileName.trim() ? value.fileName.trim() : null;
      return isZh
        ? fileName
          ? `${fileName}（共 ${value.totalRows} 行）`
          : `共 ${value.totalRows} 行`
        : fileName
          ? `${fileName} (${value.totalRows} rows)`
          : `${value.totalRows} rows`;
    }
  }
  return null;
}

/**
 * Strips the structured AI payload from form submission messages so chat bubbles,
 * queued previews, minimaps, and prompt history render clean plain-text Q&A.
 */
export function stripBotFormSubmissionPayload(text: string): string {
  const blockMatch = FORM_SUBMISSION_BLOCK_RE.exec(text);
  if (blockMatch && blockMatch[1]) {
    try {
      const parsed: unknown = JSON.parse(blockMatch[1]);
      if (
        isPlainRecord(parsed) &&
        typeof parsed.formId === "string" &&
        (parsed.values !== undefined || parsed.fields !== undefined || parsed.result !== undefined)
      ) {
        const leading = text.slice(0, blockMatch.index).trimEnd();
        if (leading.length > 0) return leading;
        if (Array.isArray(parsed.fields)) {
          const lines = parsed.fields
            .filter(
              (item): item is Record<string, unknown> =>
                isPlainRecord(item) &&
                typeof item.label === "string" &&
                typeof item.displayValue === "string",
            )
            .map((item) => `${item.label}: ${item.displayValue}`);
          if (lines.length > 0) return lines.join("\n");
        }
        if (typeof parsed.title === "string" && parsed.title.trim()) {
          return parsed.title.trim();
        }
      }
    } catch {
      // Leave unrelated text untouched.
    }
  }

  const legacyMatch = LEGACY_FORM_SUBMISSION_RE.exec(text);
  if (legacyMatch && legacyMatch[4]) {
    try {
      const parsed: unknown = JSON.parse(legacyMatch[4]);
      if (
        isPlainRecord(parsed) &&
        typeof parsed.formId === "string" &&
        isPlainRecord(parsed.values)
      ) {
        const isZh = legacyMatch[1]!.startsWith("已提交表单");
        const lines: string[] = [];
        for (const [key, val] of Object.entries(parsed.values)) {
          const formatted = formatFallbackJsonValue(val, isZh);
          if (formatted !== null) {
            lines.push(formatFieldAnswerLine(key, formatted, isZh));
          }
        }
        if (lines.length > 0) return lines.join("\n");
        const title = legacyMatch[2] ?? legacyMatch[3] ?? parsed.title;
        if (typeof title === "string" && title.trim()) {
          return formatFallbackSubmittedSummary(title.trim(), isZh);
        }
      }
    } catch {
      // Leave unrelated text untouched.
    }
  }

  return text;
}
