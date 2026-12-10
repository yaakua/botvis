import type { DesktopUpdateReleaseNote } from "@t3tools/contracts";

import { normalizeVersionString } from "./sidebarVersionBadge.logic";

export const DEFAULT_CHANGELOG_URL = "https://downloads.botvis.dev/changelog.json";

export type ChangelogLocale = "zh" | "en";

export interface ChangelogLocaleBlock {
  readonly summary: string;
  readonly items: ReadonlyArray<string>;
}

export interface ChangelogEntry {
  readonly version: string;
  readonly channel: "latest" | "nightly";
  readonly releaseType: "shell" | "ota";
  readonly releasedAt: string | null;
  readonly zh: ChangelogLocaleBlock | null;
  readonly en: ChangelogLocaleBlock | null;
}

export function resolveChangelogLocale(uiLocale: string | null | undefined): ChangelogLocale {
  return uiLocale?.toLowerCase().startsWith("zh") ? "zh" : "en";
}

function parseLocaleBlock(raw: unknown): ChangelogLocaleBlock | null {
  if (!raw || typeof raw !== "object") return null;
  const candidate = raw as { summary?: unknown; items?: unknown };
  const summary = typeof candidate.summary === "string" ? candidate.summary.trim() : "";
  const items = Array.isArray(candidate.items)
    ? candidate.items
        .map((item) => (typeof item === "string" ? item.trim() : ""))
        .filter((item) => item.length > 0)
    : [];
  if (!summary && items.length === 0) return null;
  return { summary, items };
}

export function parseChangelogPayload(payload: unknown): ReadonlyArray<ChangelogEntry> {
  const rawEntries = Array.isArray(payload)
    ? payload
    : payload &&
        typeof payload === "object" &&
        Array.isArray((payload as { entries?: unknown }).entries)
      ? (payload as { entries: unknown[] }).entries
      : [];

  const result: ChangelogEntry[] = [];
  const seen = new Set<string>();

  for (const raw of rawEntries) {
    if (!raw || typeof raw !== "object") continue;
    const record = raw as Record<string, unknown>;
    if (typeof record.version !== "string" || !record.version.trim()) continue;
    const version = normalizeVersionString(record.version);
    if (seen.has(version)) continue;

    const zh = parseLocaleBlock(record.zh);
    const en = parseLocaleBlock(record.en);
    if (!zh && !en) continue;

    seen.add(version);
    result.push({
      version,
      channel: record.channel === "nightly" ? "nightly" : "latest",
      releaseType: record.releaseType === "ota" ? "ota" : "shell",
      releasedAt:
        typeof record.releasedAt === "string" && record.releasedAt.trim().length > 0
          ? record.releasedAt.trim()
          : null,
      zh,
      en,
    });
  }

  return result;
}

/**
 * Merges remote bilingual changelog entries with any live updater release notes
 * (deduplicating by normalized version, preferring the richer bilingual entry).
 */
export function mergeChangelogWithUpdaterNotes(
  remoteEntries: ReadonlyArray<ChangelogEntry>,
  updaterNotes: ReadonlyArray<DesktopUpdateReleaseNote> | undefined,
): ReadonlyArray<ChangelogEntry> {
  if (!updaterNotes || updaterNotes.length === 0) return remoteEntries;

  const byVersion = new Map<string, ChangelogEntry>();
  for (const entry of remoteEntries) {
    byVersion.set(entry.version, entry);
  }

  const additions: ChangelogEntry[] = [];
  for (const note of updaterNotes) {
    const version = normalizeVersionString(note.version);
    if (byVersion.has(version)) continue;
    const items = note.items.map((item) => item.trim()).filter((item) => item.length > 0);
    const summary = note.intro?.trim() ?? "";
    if (!summary && items.length === 0) continue;
    const block: ChangelogLocaleBlock = { summary, items };
    const entry: ChangelogEntry = {
      version,
      channel: version.includes("nightly") ? "nightly" : "latest",
      releaseType: "shell",
      releasedAt: note.releasedAt?.trim() || null,
      zh: null,
      en: block,
    };
    byVersion.set(version, entry);
    additions.push(entry);
  }

  return [...additions, ...remoteEntries];
}

export function selectEntryLocaleBlock(
  entry: ChangelogEntry,
  preferred: ChangelogLocale,
): ChangelogLocaleBlock {
  if (preferred === "zh") {
    return entry.zh ?? entry.en ?? { summary: "", items: [] };
  }
  return entry.en ?? entry.zh ?? { summary: "", items: [] };
}
