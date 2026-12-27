// @effect-diagnostics nodeBuiltinImport:off globalDate:off
import * as NodeCrypto from "node:crypto";
import type {
  BotFormCard,
  BotFormField,
  BotFormFieldType,
  BotFormOption,
  BotFormPreset,
  BotFormSubmitTarget,
  BotFormTableColumn,
  BotFormTableRow,
  BotProfile,
} from "@botvis/contracts";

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

const FORM_FENCE_RE = /```botvis-form\s*\n([\s\S]*?)```/i;
const INCOMPLETE_FORM_FENCE_RE = /```botvis-form\b[\s\S]*$/i;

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

function normalizeField(raw: unknown, index: number): BotFormField | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const rec = raw as Record<string, unknown>;
  const rawType = typeof rec.type === "string" ? rec.type.trim() : "text";
  const type: BotFormFieldType = VALID_FIELD_TYPES.has(rawType as BotFormFieldType)
    ? (rawType as BotFormFieldType)
    : "text";
  const name =
    typeof rec.name === "string" && rec.name.trim() ? rec.name.trim() : `field_${index + 1}`;
  const label = typeof rec.label === "string" && rec.label.trim() ? rec.label.trim() : name;

  const options = normalizeOptions(rec.options);
  const columns = normalizeColumns(rec.columns);
  const rows = normalizeRows(rec.rows);
  const exportFormats = Array.isArray(rec.exportFormats)
    ? rec.exportFormats.filter((fmt): fmt is "csv" | "json" => fmt === "csv" || fmt === "json")
    : undefined;

  return {
    name,
    label,
    type,
    ...(typeof rec.description === "string" && rec.description.trim()
      ? { description: rec.description.trim() }
      : {}),
    ...(typeof rec.placeholder === "string" && rec.placeholder.trim()
      ? { placeholder: rec.placeholder.trim() }
      : {}),
    ...(typeof rec.required === "boolean" ? { required: rec.required } : {}),
    ...(rec.defaultValue !== undefined ? { defaultValue: rec.defaultValue } : {}),
    ...(options ? { options } : {}),
    ...(typeof rec.min === "number" && Number.isFinite(rec.min) ? { min: rec.min } : {}),
    ...(typeof rec.max === "number" && Number.isFinite(rec.max) ? { max: rec.max } : {}),
    ...(typeof rec.step === "number" && Number.isFinite(rec.step) ? { step: rec.step } : {}),
    ...(typeof rec.accept === "string" && rec.accept.trim() ? { accept: rec.accept.trim() } : {}),
    ...(typeof rec.multiple === "boolean" ? { multiple: rec.multiple } : {}),
    ...(columns ? { columns } : {}),
    ...(rows ? { rows } : {}),
    ...(typeof rec.selectable === "boolean" ? { selectable: rec.selectable } : {}),
    ...(exportFormats && exportFormats.length > 0 ? { exportFormats } : {}),
    ...(typeof rec.exportFileName === "string" && rec.exportFileName.trim()
      ? { exportFileName: rec.exportFileName.trim() }
      : {}),
    ...(typeof rec.maxPreviewRows === "number" && Number.isFinite(rec.maxPreviewRows)
      ? { maxPreviewRows: Math.max(1, Math.min(200, Math.floor(rec.maxPreviewRows))) }
      : {}),
  };
}

export function normalizeBotFormCard(raw: unknown): BotFormCard | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const rec = raw as Record<string, unknown>;
  const title = typeof rec.title === "string" ? rec.title.trim() : "";
  if (!title) return null;
  const rawFields = Array.isArray(rec.fields) ? rec.fields : [];
  const fields: BotFormField[] = [];
  const seenNames = new Set<string>();
  for (let i = 0; i < rawFields.length; i += 1) {
    const field = normalizeField(rawFields[i], i);
    if (!field || seenNames.has(field.name)) continue;
    seenNames.add(field.name);
    fields.push(field);
  }
  if (fields.length === 0) return null;

  const id =
    typeof rec.id === "string" && rec.id.trim()
      ? rec.id.trim()
      : `form_${NodeCrypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
  const presets = normalizePresets(rec.presets);
  const submitTarget = normalizeSubmitTarget(rec.submitTarget);

  return {
    id,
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

export function extractBotFormCard(rawText: string): {
  readonly text: string;
  readonly formCard: BotFormCard | null;
} {
  const match = FORM_FENCE_RE.exec(rawText);
  if (!match || !match[1]) {
    return { text: rawText.trim(), formCard: null };
  }
  try {
    const parsed = JSON.parse(match[1].trim()) as unknown;
    const formCard = normalizeBotFormCard(parsed);
    if (!formCard) {
      return { text: rawText.trim(), formCard: null };
    }
    const cleaned = rawText.replace(match[0], "").trim();
    return { text: cleaned, formCard };
  } catch {
    return { text: rawText.trim(), formCard: null };
  }
}

export function stripIncompleteFormBlock(streamingText: string): string {
  const extracted = extractBotFormCard(streamingText);
  if (extracted.formCard) return extracted.text;
  return streamingText.replace(INCOMPLETE_FORM_FENCE_RE, "").trimEnd();
}

export interface BotFormValidationResult {
  readonly valid: boolean;
  readonly errors: Readonly<Record<string, string>>;
}

export function validateBotFormSubmission(
  card: BotFormCard,
  values: Readonly<Record<string, unknown>>,
): BotFormValidationResult {
  const errors: Record<string, string> = {};
  for (const field of card.fields) {
    if (field.type === "export_action") continue;
    const value = values[field.name];
    if (field.required) {
      const emptyDataTable =
        field.type === "data_table" &&
        !Array.isArray(value) &&
        (typeof value !== "object" ||
          value === null ||
          !Array.isArray((value as { selectedIds?: unknown }).selectedIds) ||
          ((value as { selectedIds?: unknown[] }).selectedIds?.length ?? 0) === 0);
      const empty =
        value === undefined ||
        value === null ||
        (typeof value === "string" && value.trim().length === 0) ||
        (Array.isArray(value) && value.length === 0) ||
        emptyDataTable ||
        (field.type === "csv_import" &&
          (typeof value !== "object" ||
            !Array.isArray((value as { rows?: unknown }).rows) ||
            ((value as { rows?: unknown[] }).rows?.length ?? 0) === 0));
      if (empty) {
        errors[field.name] = `Field "${field.label}" is required`;
        continue;
      }
    }
    if (value === undefined || value === null || value === "") continue;
    if (field.type === "number") {
      const num = typeof value === "number" ? value : Number(value);
      if (!Number.isFinite(num)) {
        errors[field.name] = `Field "${field.label}" must be a valid number`;
      } else {
        if (field.min !== undefined && num < field.min) {
          errors[field.name] = `Field "${field.label}" must be >= ${field.min}`;
        }
        if (field.max !== undefined && num > field.max) {
          errors[field.name] = `Field "${field.label}" must be <= ${field.max}`;
        }
      }
    } else if (field.type === "select" && field.options && field.options.length > 0) {
      const allowed = new Set(field.options.map((opt) => opt.value));
      if (typeof value !== "string" || !allowed.has(value)) {
        errors[field.name] = `Field "${field.label}" has an invalid option`;
      }
    } else if (field.type === "multi_select" && field.options && field.options.length > 0) {
      const allowed = new Set(field.options.map((opt) => opt.value));
      if (
        !Array.isArray(value) ||
        value.some((item) => typeof item !== "string" || !allowed.has(item))
      ) {
        errors[field.name] = `Field "${field.label}" contains invalid option(s)`;
      }
    }
  }
  return { valid: Object.keys(errors).length === 0, errors };
}

export function buildTapFirstGuidance(
  bot: Pick<BotProfile, "tapFirstInteractive"> | null,
): string | null {
  if (bot && bot.tapFirstInteractive === false) {
    return null;
  }
  return "[Tap-First] Act directly when intent is clear; when user choices, params, CSV import, or table picks are genuinely needed, prefer `botvis_ask_form`.";
}
