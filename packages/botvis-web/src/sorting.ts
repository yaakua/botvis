import type { InboxTask, InboxTaskPriority, TaskStatus } from "@botvis/contracts";

import { INBOX_STATUS_RANK } from "./contracts.ts";

const PRIORITY_RANK: Readonly<Record<InboxTaskPriority, number>> = {
  urgent: 0,
  high: 1,
  normal: 2,
  low: 3,
};

export const INBOX_STATUS_ORDER: ReadonlyArray<TaskStatus> = [
  "needs_user",
  "approval",
  "blocked",
  "failed",
  "in_progress",
  "to_verify",
  "queued",
  "idea",
  "done",
  "cancelled",
];

/**
 * Strict 9-tier (+ idea) priority ordering for Botvis Global Task Center:
 * needs_user -> approval -> blocked -> failed -> in_progress -> to_verify -> queued -> (idea) -> done -> cancelled
 */
export function sortInboxTasks<
  T extends Pick<InboxTask, "status" | "priority" | "updatedAt" | "id">,
>(tasks: ReadonlyArray<T>): T[] {
  return [...tasks].sort((a, b) => {
    const statusDiff = (INBOX_STATUS_RANK[a.status] ?? 99) - (INBOX_STATUS_RANK[b.status] ?? 99);
    if (statusDiff !== 0) return statusDiff;
    const priorityDiff = (PRIORITY_RANK[a.priority] ?? 2) - (PRIORITY_RANK[b.priority] ?? 2);
    if (priorityDiff !== 0) return priorityDiff;
    const timeDiff = Date.parse(b.updatedAt || "0") - Date.parse(a.updatedAt || "0");
    if (!Number.isNaN(timeDiff) && timeDiff !== 0) return timeDiff;
    return a.id.localeCompare(b.id);
  });
}

/**
 * Default Bot ordering: newest created first (`createdAt` DESC),
 * with deterministic tie-breaking by name then id.
 */
export function sortBotsByCreatedAt<
  T extends { readonly id: string; readonly name: string; readonly createdAt?: string | undefined },
>(bots: ReadonlyArray<T>): T[] {
  return [...bots].sort((a, b) => {
    const aMs = a.createdAt ? Date.parse(a.createdAt) : Number.NaN;
    const bMs = b.createdAt ? Date.parse(b.createdAt) : Number.NaN;
    const aValid = !Number.isNaN(aMs);
    const bValid = !Number.isNaN(bMs);
    if (aValid && bValid && aMs !== bMs) {
      return bMs - aMs;
    }
    if (aValid !== bValid) {
      return aValid ? -1 : 1;
    }
    const aRaw = a.createdAt ?? "";
    const bRaw = b.createdAt ?? "";
    if (aRaw !== bRaw) {
      return bRaw.localeCompare(aRaw);
    }
    const nameDiff = a.name.localeCompare(b.name);
    if (nameDiff !== 0) return nameDiff;
    return a.id.localeCompare(b.id);
  });
}

export function formatRelativeTime(iso: string | null | undefined): string {
  if (!iso) return "Never";
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return iso;
  const diffSec = Math.floor((Date.now() - ms) / 1000);
  if (diffSec < 0) {
    const aheadMin = Math.ceil(Math.abs(diffSec) / 60);
    if (aheadMin < 60) return `in ${aheadMin}m`;
    const aheadHr = Math.ceil(aheadMin / 60);
    if (aheadHr < 24) return `in ${aheadHr}h`;
    return `in ${Math.ceil(aheadHr / 24)}d`;
  }
  if (diffSec < 45) return "just now";
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  return `${days}d ago`;
}

export function formatShortTimestamp(iso: string | null | undefined): string {
  if (!iso) return "-";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function parseCsvTokens(input: string): string[] {
  return Array.from(
    new Set(
      input
        .split(/[,\n]/)
        .map((item) => item.trim())
        .filter((item) => item.length > 0),
    ),
  );
}
