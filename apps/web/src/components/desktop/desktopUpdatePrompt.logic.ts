import type { DesktopUpdateState } from "@t3tools/contracts";

export const UPDATE_PROMPT_SNOOZE_STORAGE_KEY = "botvis:desktop-update-prompt-snooze:v1";
export const UPDATE_PROMPT_SNOOZE_MS = 4 * 60 * 60 * 1000;
export const USER_ACTIVITY_REPORT_INTERVAL_MS = 60 * 1000;

export interface UpdatePromptSnooze {
  readonly version: string;
  readonly untilMs: number;
}

export function readUpdatePromptSnooze(
  storage: Pick<Storage, "getItem"> | undefined = typeof window !== "undefined"
    ? window.localStorage
    : undefined,
): UpdatePromptSnooze | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(UPDATE_PROMPT_SNOOZE_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<UpdatePromptSnooze>;
    if (
      typeof parsed.version === "string" &&
      parsed.version.trim().length > 0 &&
      typeof parsed.untilMs === "number" &&
      Number.isFinite(parsed.untilMs)
    ) {
      return { version: parsed.version, untilMs: parsed.untilMs };
    }
    return null;
  } catch {
    return null;
  }
}

export function writeUpdatePromptSnooze(
  version: string,
  nowMs: number,
  storage: Pick<Storage, "setItem"> | undefined = typeof window !== "undefined"
    ? window.localStorage
    : undefined,
): UpdatePromptSnooze {
  const entry: UpdatePromptSnooze = {
    version,
    untilMs: nowMs + UPDATE_PROMPT_SNOOZE_MS,
  };
  if (storage) {
    try {
      storage.setItem(UPDATE_PROMPT_SNOOZE_STORAGE_KEY, JSON.stringify(entry));
    } catch {}
  }
  return entry;
}

export function shouldPromptDownloadedUpdate(input: {
  readonly state: DesktopUpdateState | null;
  readonly snooze: UpdatePromptSnooze | null;
  readonly nowMs: number;
}): boolean {
  const { state, snooze, nowMs } = input;
  if (!state || !state.enabled) return false;
  if (state.status !== "downloaded") return false;
  if (!state.downloadedVersion) return false;
  if (state.installPendingIdle) return false;
  if (snooze && snooze.version === state.downloadedVersion && nowMs < snooze.untilMs) {
    return false;
  }
  return true;
}

export function shouldReportUserActivity(
  lastReportedAtMs: number | null,
  nowMs: number,
): boolean {
  if (lastReportedAtMs === null) return true;
  return nowMs - lastReportedAtMs >= USER_ACTIVITY_REPORT_INTERVAL_MS;
}
