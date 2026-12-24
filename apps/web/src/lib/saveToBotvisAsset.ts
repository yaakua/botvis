import type { EnvironmentId } from "@t3tools/contracts";

import { createEnvironmentFetch } from "../state/environmentFetch";
import { readPreparedConnection } from "../state/session";

const BOTVIS_ASSETS_ENDPOINT = "/api/extensions/botvis.core/assets";
const DOCUMENT_EXT_RE = /\.(pdf|docx?|xlsx?|pptx?|csv)(?:$|[?#])/i;

export type BotvisSaveAssetKind =
  | "image"
  | "video"
  | "audio"
  | "document"
  | "markdown"
  | "copy"
  | "file";

export interface SaveToBotvisAssetInput {
  readonly environmentId?: EnvironmentId | null | undefined;
  readonly title: string;
  readonly kind: BotvisSaveAssetKind;
  readonly localPath?: string | null | undefined;
  readonly sourceUrl?: string | null | undefined;
  readonly contentText?: string | null | undefined;
  readonly conversationId?: string | null | undefined;
  readonly messageId?: string | null | undefined;
  readonly tags?: ReadonlyArray<string> | undefined;
}

export function inferSaveAssetKind(
  mediaKind: "image" | "video" | "audio" | "file",
  pathOrName?: string | null,
): BotvisSaveAssetKind {
  if (mediaKind === "image" || mediaKind === "video" || mediaKind === "audio") {
    return mediaKind;
  }
  if (pathOrName && DOCUMENT_EXT_RE.test(pathOrName)) {
    return "document";
  }
  return "file";
}

export function deriveMarkdownAssetTitle(markdown: string, fallback = "markdown"): string {
  const headingMatch = /^#{1,3}\s+(.+)$/m.exec(markdown);
  const heading = headingMatch?.[1]?.trim();
  if (heading && heading.length > 0) {
    return heading.slice(0, 80);
  }
  const firstLine = markdown
    .split(/\r?\n/)
    .map((line) => line.replace(/^[#>*\-\d.\s]+/, "").trim())
    .find((line) => line.length > 0);
  return (firstLine ?? fallback).slice(0, 80);
}

export async function saveToBotvisAsset(input: SaveToBotvisAssetInput): Promise<{
  readonly id: string;
  readonly title: string;
}> {
  const baseUrl = input.environmentId
    ? (readPreparedConnection(input.environmentId)?.httpBaseUrl ?? "")
    : "";
  const fetchImpl = input.environmentId ? createEnvironmentFetch(input.environmentId) : fetch;
  const response = await fetchImpl(`${baseUrl}${BOTVIS_ASSETS_ENDPOINT}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      title: input.title.trim() || input.kind,
      kind: input.kind,
      lifecycle: "saved",
      localPath: input.localPath ?? undefined,
      sourceUrl: input.sourceUrl ?? undefined,
      contentText: input.contentText ?? undefined,
      conversationId: input.conversationId ?? undefined,
      messageId: input.messageId ?? undefined,
      tags: input.tags ? [...input.tags] : ["user-saved"],
      metadata: { source: "chat_manual_save" },
    }),
  });
  if (!response.ok) {
    const text = await response.text().catch(() => "");
    throw new Error(text || `Failed to save asset (HTTP ${response.status})`);
  }
  const parsed = (await response.json()) as { asset?: { id: string; title: string } };
  if (!parsed.asset?.id) {
    throw new Error("Unexpected response from Data Hub");
  }
  return parsed.asset;
}
