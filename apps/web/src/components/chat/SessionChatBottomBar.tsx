import { useGT } from "gt-react";
import { CircleDotIcon, Loader2Icon } from "lucide-react";
import { useSyncExternalStore } from "react";

import { cn } from "~/lib/utils";
import {
  getSidebarViewUnreadCounts,
  subscribeSidebarViewUnreadCounts,
} from "~/sidebarViewMode/sidebarViewMode";
import { requestOpenSessionCenterFilter } from "~/state/sessionCenterBridge";

export function SessionChatBottomBar() {
  const gt = useGT();
  const unreadCounts = useSyncExternalStore(
    subscribeSidebarViewUnreadCounts,
    getSidebarViewUnreadCounts,
    getSidebarViewUnreadCounts,
  );
  const totalUnread =
    unreadCounts.bots.unread + unreadCounts.projects.unread + unreadCounts.tasks.unread;
  const totalRunning =
    unreadCounts.bots.running + unreadCounts.projects.running + unreadCounts.tasks.running;

  return (
    <div
      data-testid="session-chat-bottom-bar"
      className="pointer-events-auto flex h-9 min-w-0 flex-auto items-center justify-between gap-2 px-1 text-xs"
    >
      <div className="flex items-center gap-1">
        <button
          type="button"
          data-testid="chat-bottom-unread-btn"
          onClick={() => {
            requestOpenSessionCenterFilter("unread");
          }}
          className="inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-md px-2 text-muted-foreground tabular-nums transition-colors hover:bg-muted/70 hover:text-foreground"
        >
          <CircleDotIcon className="size-3.5 text-success" />
          <span>{gt("Unread {count}", { count: totalUnread })}</span>
        </button>
        <button
          type="button"
          data-testid="chat-bottom-running-btn"
          onClick={() => {
            requestOpenSessionCenterFilter("running");
          }}
          className="inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-md px-2 text-muted-foreground tabular-nums transition-colors hover:bg-muted/70 hover:text-foreground"
        >
          <Loader2Icon
            className={cn("size-3.5 text-info", totalRunning > 0 && "motion-safe:animate-spin")}
          />
          <span>{gt("Running {count}", { count: totalRunning })}</span>
        </button>
      </div>
    </div>
  );
}
