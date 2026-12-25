import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import type { DesktopUpdateReleaseNote } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import { Atom } from "effect/reactivity";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { T, useGT, useLocale } from "gt-react";
import { ArrowUpRightIcon, HistoryIcon, RefreshCwIcon } from "lucide-react";
import { useState } from "react";

import { cn } from "~/lib/utils";
import { getDesktopUpdateReleaseHistoryUrl } from "../desktopUpdate.logic";
import { openDesktopUpdateReleaseNotes } from "../desktopUpdate.toast";
import { T3Wordmark } from "../T3Wordmark";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import {
  DEFAULT_CHANGELOG_URL,
  mergeChangelogWithUpdaterNotes,
  parseChangelogPayload,
  resolveChangelogLocale,
  selectEntryLocaleBlock,
  type ChangelogEntry,
  type ChangelogLocale,
} from "./releaseChangelog";
import { normalizeVersionString } from "./sidebarVersionBadge.logic";

const LOCALE_OPTIONS: ReadonlyArray<{ readonly code: ChangelogLocale; readonly label: string }> = [
  // oxlint-disable-next-line t3code/no-untranslated-copy -- native language endonym
  { code: "zh", label: "中文" },
  { code: "en", label: "EN" },
];

async function fetchRemoteChangelog(signal: AbortSignal): Promise<ReadonlyArray<ChangelogEntry>> {
  const response = await fetch(DEFAULT_CHANGELOG_URL, {
    headers: { Accept: "application/json" },
    cache: "no-cache",
    signal,
  });
  if (response.status === 404) {
    return [];
  }
  if (!response.ok) {
    throw new Error(`HTTP ${response.status}`);
  }
  const payload = await response.json();
  return parseChangelogPayload(payload);
}

const remoteChangelogAtom = Atom.make(
  Effect.tryPromise({
    try: (signal) => fetchRemoteChangelog(signal),
    catch: (error) => (error instanceof Error ? error.message : String(error)),
  }),
).pipe(Atom.withLabel("botvis:release-changelog"));

function formatReleaseDate(releasedAt: string | null, locale: ChangelogLocale): string | null {
  if (!releasedAt) return null;
  const parsed = new Date(releasedAt);
  if (Number.isNaN(parsed.getTime())) return releasedAt;
  return new Intl.DateTimeFormat(locale === "zh" ? "zh-CN" : "en-US", {
    year: "numeric",
    month: "short",
    day: "numeric",
  }).format(parsed);
}

export function ReleaseHistoryDialog({
  open,
  onOpenChange,
  currentVersion,
  updaterNotes,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly currentVersion: string;
  readonly updaterNotes?: ReadonlyArray<DesktopUpdateReleaseNote> | undefined;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {open ? (
        <ReleaseHistoryDialogContent currentVersion={currentVersion} updaterNotes={updaterNotes} />
      ) : null}
    </Dialog>
  );
}

function ReleaseHistoryDialogContent({
  currentVersion,
  updaterNotes,
}: {
  readonly currentVersion: string;
  readonly updaterNotes?: ReadonlyArray<DesktopUpdateReleaseNote> | undefined;
}) {
  const gt = useGT();
  const uiLocale = useLocale();
  const defaultLocale = resolveChangelogLocale(uiLocale);
  const [overrideLocale, setOverrideLocale] = useState<ChangelogLocale | null>(null);
  const selectedLocale = overrideLocale ?? defaultLocale;

  const changelogResult = useAtomValue(remoteChangelogAtom);
  const refreshChangelog = useAtomRefresh(remoteChangelogAtom);

  const remoteEntries = AsyncResult.getOrElse(changelogResult, () => []);
  const entries = mergeChangelogWithUpdaterNotes(remoteEntries, updaterNotes);
  const loading = changelogResult.waiting;
  const error = AsyncResult.isFailure(changelogResult)
    ? gt("Could not load release history.")
    : null;
  const normalizedCurrent = normalizeVersionString(currentVersion);
  const changelogHistoryUrl = getDesktopUpdateReleaseHistoryUrl(selectedLocale);

  const openWebsiteChangelog = () => {
    const bridge = typeof window === "undefined" ? undefined : window.desktopBridge;
    if (bridge) {
      void openDesktopUpdateReleaseNotes(bridge, changelogHistoryUrl);
      return;
    }
    window.open(changelogHistoryUrl, "_blank", "noopener,noreferrer");
  };

  return (
    <DialogPopup className="max-w-lg">
      <DialogHeader>
        <div className="flex items-center justify-between gap-3 pr-7">
          <div className="flex min-w-0 items-center gap-2">
            <T3Wordmark aria-hidden className="size-5 shrink-0 rounded-xs" />
            <DialogTitle>
              <T>Release notes</T>
            </DialogTitle>
          </div>
          <div
            role="group"
            aria-label={gt("Release notes language")}
            className="inline-flex shrink-0 items-center rounded-md border border-border/70 bg-muted/40 p-0.5 text-2xs font-medium"
          >
            {LOCALE_OPTIONS.map((option) => (
              <button
                key={option.code}
                type="button"
                onClick={() => setOverrideLocale(option.code)}
                className={cn(
                  "cursor-pointer rounded-xs px-2 py-0.5 transition-colors",
                  selectedLocale === option.code
                    ? "bg-background text-foreground shadow-xs"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                {option.label}
              </button>
            ))}
          </div>
        </div>
        <DialogDescription>
          <T>Recent Botvis updates and improvements.</T>
        </DialogDescription>
      </DialogHeader>

      <DialogPanel className="max-h-96">
        {loading && entries.length === 0 ? (
          <div className="flex items-center justify-center gap-2 py-10 text-xs text-muted-foreground">
            <RefreshCwIcon aria-hidden className="size-3.5 animate-spin" />
            <span>
              <T>Loading release notes…</T>
            </span>
          </div>
        ) : error && entries.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-2.5 py-8 text-center">
            <p className="text-xs text-muted-foreground">{error}</p>
            <Button size="xs" variant="outline" onClick={refreshChangelog}>
              <RefreshCwIcon aria-hidden className="size-3" />
              <T>Try again</T>
            </Button>
          </div>
        ) : entries.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-2 py-8 text-center">
            <HistoryIcon aria-hidden className="size-4 text-muted-foreground/70" />
            <p className="text-xs font-medium text-foreground">
              {gt("Botvis v{version}", { version: normalizedCurrent })}
            </p>
            <p className="max-w-xs text-2xs leading-4 text-muted-foreground">
              <T>
                Bilingual release history will appear here automatically after the next release is
                published.
              </T>
            </p>
          </div>
        ) : (
          <div className="flex flex-col gap-4">
            {entries.map((entry) => {
              const block = selectEntryLocaleBlock(entry, selectedLocale);
              const isCurrent = entry.version === normalizedCurrent;
              const dateLabel = formatReleaseDate(entry.releasedAt, selectedLocale);
              return (
                <section
                  key={entry.version}
                  className="rounded-lg border border-border/60 bg-muted/25 p-3"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-mono text-xs font-semibold text-foreground tabular-nums">
                        v{entry.version}
                      </span>
                      {isCurrent ? (
                        <span className="rounded-full bg-success/15 px-1.5 py-0.5 text-2xs leading-none font-medium text-success-foreground">
                          <T>Current</T>
                        </span>
                      ) : null}
                      {entry.releaseType === "ota" ? (
                        <span className="rounded-full bg-info/15 px-1.5 py-0.5 text-2xs leading-none font-medium text-info-foreground">
                          OTA
                        </span>
                      ) : null}
                      {entry.channel === "nightly" ? (
                        <span className="rounded-full bg-muted px-1.5 py-0.5 text-2xs leading-none font-medium text-muted-foreground">
                          <T>Nightly</T>
                        </span>
                      ) : null}
                    </div>
                    {dateLabel ? (
                      <span className="text-2xs text-muted-foreground">{dateLabel}</span>
                    ) : null}
                  </div>
                  {block.summary ? (
                    <p className="mt-1.5 text-xs leading-5 text-foreground/90">{block.summary}</p>
                  ) : null}
                  {block.items.length > 0 ? (
                    <ul className="mt-2 space-y-1 text-xs leading-5 text-muted-foreground">
                      {block.items.map((item) => (
                        <li key={item} className="pl-3 -indent-3">
                          · {item}
                        </li>
                      ))}
                    </ul>
                  ) : null}
                </section>
              );
            })}
          </div>
        )}
      </DialogPanel>

      <DialogFooter variant="bare" className="items-center justify-between sm:justify-between">
        <button
          type="button"
          onClick={openWebsiteChangelog}
          className="inline-flex cursor-pointer items-center gap-1 rounded-sm text-2xs text-muted-foreground transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        >
          <span>
            <T>View on botvis.dev</T>
          </span>
          <ArrowUpRightIcon aria-hidden className="size-3" />
        </button>
        <Button size="xs" variant="outline" onClick={refreshChangelog} disabled={loading}>
          <RefreshCwIcon aria-hidden className={cn("size-3", loading && "animate-spin")} />
          <T>Refresh</T>
        </Button>
      </DialogFooter>
    </DialogPopup>
  );
}
