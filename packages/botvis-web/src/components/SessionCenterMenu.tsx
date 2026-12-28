import {
  formatSessionCenterCountsSummary,
  resolveSessionCenterTabBadgeDisplay,
} from "@t3tools/client-runtime/state/session-center";
import { useGT } from "gt-react";
import { ChevronRightIcon, MessagesSquareIcon } from "lucide-react";
import { memo } from "react";

import { useBotvisText } from "../i18n.ts";
import { openSessionCenter, useSessionCenterState } from "./sessionCenterStore.ts";
import { useSessionCenterModel } from "./useSessionCenterModel.ts";

export const SessionCenterMenu = memo(function SessionCenterMenu() {
  const gt = useGT();
  const t = useBotvisText();
  const { counts } = useSessionCenterModel();
  const { open } = useSessionCenterState();
  const badge = resolveSessionCenterTabBadgeDisplay({ ...counts, waitingCount: 0 });

  return (
    <button
      type="button"
      aria-expanded={open}
      aria-description={
        badge ? (formatSessionCenterCountsSummary(badge.counts, t) ?? undefined) : undefined
      }
      data-track="sidebar.botvis.session_center"
      onClick={() => openSessionCenter()}
      className="group mx-2 flex h-9 shrink-0 cursor-pointer items-center gap-2 rounded-lg bg-sidebar-row-hover/55 px-3 text-sm font-medium text-sidebar-foreground hover:bg-sidebar-row-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring aria-expanded:bg-sidebar-row-hover"
    >
      <MessagesSquareIcon aria-hidden className="size-4 shrink-0" />
      <span className="min-w-0 flex-1 truncate text-left">{gt("Session Center")}</span>
      {badge ? (
        <span
          aria-hidden="true"
          data-testid="session-center-menu-count"
          className="inline-flex h-4.5 min-w-4.5 items-center justify-center rounded-full bg-primary px-1 text-2xs font-semibold text-primary-foreground tabular-nums"
        >
          {badge.text}
        </span>
      ) : null}
      <ChevronRightIcon
        aria-hidden
        className="size-4 shrink-0 text-sidebar-muted-foreground group-aria-expanded:rotate-180"
      />
    </button>
  );
});
