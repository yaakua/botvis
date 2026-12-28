import {
  formatSessionCenterCountsSummary,
  resolveSessionCenterTabBadgeDisplay,
  sessionCenterShortcuts,
  sessionCenterLabels,
} from "@t3tools/client-runtime/state/session-center";
import { HistoryIcon, FolderIcon, ListChecksIcon } from "lucide-react";
import { memo } from "react";

import { useBotvisText } from "../i18n.ts";
import { openSessionCenter, useSessionCenterState } from "./sessionCenterStore.ts";
import { useSessionCenterModel } from "./useSessionCenterModel.ts";

export const SessionCenterStatusStrip = memo(function SessionCenterStatusStrip({
  compact = false,
}: {
  readonly compact?: boolean | undefined;
}) {
  const t = useBotvisText();
  const { counts } = useSessionCenterModel();
  const panelState = useSessionCenterState();

  if (compact) return null;

  const recentBadge = resolveSessionCenterTabBadgeDisplay({ ...counts, waitingCount: 0 });
  const labels = sessionCenterLabels(t);
  const icons = { recent: HistoryIcon, project: FolderIcon, tasks: ListChecksIcon };
  return (
    <div className="flex gap-1 px-2 pb-2">
      {sessionCenterShortcuts.map((id) => {
        const badge = id === "recent" ? recentBadge : null;
        const summary = badge ? formatSessionCenterCountsSummary(badge.counts, t) : null;
        const Icon = icons[id];
        return (
          <button
            type="button"
            key={id}
            aria-description={summary ?? undefined}
            aria-pressed={panelState.open && panelState.groupingMode === id}
            onClick={() => openSessionCenter({ groupingMode: id, statusFilter: "all" })}
            className="relative flex h-8 min-w-0 flex-1 cursor-pointer items-center justify-center gap-1 rounded-lg text-xs font-medium text-sidebar-foreground hover:bg-sidebar-row-hover aria-pressed:bg-primary/10 aria-pressed:text-primary"
          >
            <Icon className="size-3.5 shrink-0" />
            <span className="truncate">{labels[id]}</span>
            {badge ? (
              <span
                aria-hidden="true"
                data-testid="session-center-recent-count"
                className="absolute -top-1.5 -right-0.5 inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-primary px-1 text-[10px] font-semibold text-primary-foreground tabular-nums"
              >
                {badge.text}
              </span>
            ) : null}
          </button>
        );
      })}
    </div>
  );
});
