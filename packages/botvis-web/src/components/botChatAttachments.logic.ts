import type { ChatAttachment } from "@t3tools/contracts";

export const BOT_CHAT_MAX_IMAGE_BYTES = 10 * 1024 * 1024;
export const BOT_CHAT_MAX_FILE_BYTES = 50 * 1024 * 1024;

const SUPPORTED_IMAGE_MIME_TYPES = new Set<string>([
  "image/gif",
  "image/jpeg",
  "image/png",
  "image/webp",
]);

export interface PendingComposerAttachment {
  readonly localId: string;
  readonly file: File;
  readonly kind: "image" | "file";
  readonly name: string;
  readonly mimeType: string;
  readonly sizeBytes: number;
  readonly previewUrl: string | null;
}

export type ClassifyComposerFileResult =
  | {
      readonly ok: true;
      readonly kind: "image" | "file";
      readonly name: string;
      readonly mimeType: string;
      readonly sizeBytes: number;
    }
  | {
      readonly ok: false;
      readonly reason: "empty" | "too_large";
      readonly maxBytes?: number | undefined;
    };

const IMAGE_MIME_BY_EXTENSION: Readonly<Record<string, string>> = {
  gif: "image/gif",
  jpeg: "image/jpeg",
  jpg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
};

export function inferMimeTypeForFile(file: Pick<File, "name" | "type">): string {
  const raw = file.type.trim().toLowerCase();
  if (raw && raw !== "application/octet-stream") {
    return raw;
  }
  const dotIdx = file.name.lastIndexOf(".");
  if (dotIdx > 0) {
    const ext = file.name.slice(dotIdx + 1).toLowerCase();
    const inferredImage = IMAGE_MIME_BY_EXTENSION[ext];
    if (inferredImage) return inferredImage;
  }
  return raw || "application/octet-stream";
}

export function classifyComposerFile(
  file: Pick<File, "name" | "type" | "size">,
): ClassifyComposerFileResult {
  const name = file.name.trim() || "attachment";
  const sizeBytes = file.size;
  if (sizeBytes <= 0) {
    return { ok: false, reason: "empty" };
  }
  const mimeType = inferMimeTypeForFile(file);
  if (SUPPORTED_IMAGE_MIME_TYPES.has(mimeType)) {
    if (sizeBytes > BOT_CHAT_MAX_IMAGE_BYTES) {
      return {
        ok: false,
        reason: "too_large",
        maxBytes: BOT_CHAT_MAX_IMAGE_BYTES,
      };
    }
    return { ok: true, kind: "image", name, mimeType, sizeBytes };
  }
  if (sizeBytes > BOT_CHAT_MAX_FILE_BYTES) {
    return {
      ok: false,
      reason: "too_large",
      maxBytes: BOT_CHAT_MAX_FILE_BYTES,
    };
  }
  return { ok: true, kind: "file", name, mimeType, sizeBytes };
}

export function formatAttachmentSize(sizeBytes: number): string {
  if (!Number.isFinite(sizeBytes) || sizeBytes <= 0) return "0 B";
  if (sizeBytes < 1024) return `${sizeBytes} B`;
  const kb = sizeBytes / 1024;
  if (kb < 1024) return `${kb < 10 ? kb.toFixed(1) : Math.round(kb)} KB`;
  const mb = kb / 1024;
  return `${mb < 10 ? mb.toFixed(1) : Math.round(mb)} MB`;
}

export function extractMessageAttachments(
  meta: Record<string, unknown> | undefined,
): ChatAttachment[] {
  const raw = meta?.attachments;
  if (!Array.isArray(raw)) return [];
  const out: ChatAttachment[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    if (
      (rec.type === "image" || rec.type === "file") &&
      typeof rec.id === "string" &&
      typeof rec.name === "string" &&
      typeof rec.mimeType === "string" &&
      typeof rec.sizeBytes === "number"
    ) {
      out.push(rec as unknown as ChatAttachment);
    }
  }
  return out;
}
