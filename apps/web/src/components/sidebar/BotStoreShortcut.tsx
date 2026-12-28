import { Link } from "@tanstack/react-router";
import { Tooltip, TooltipTrigger, TooltipPopup } from "../ui/tooltip";
import { T, useGT } from "gt-react";
import { XIcon } from "lucide-react";
import { BotStoreIcon } from "./BotStoreIcon";
import { useBotStoreShortcutHidden } from "./useBotStoreShortcutHidden";
import { useSidebar } from "../ui/sidebar";

export function BotStoreShortcut({ compact }: { compact: boolean }) {
  const [hidden, setHidden] = useBotStoreShortcutHidden();
  const { isMobile, setOpenMobile } = useSidebar();
  const gt = useGT();
  if (hidden) return null;

  return (
    <div
      data-store-shortcut=""
      className="group/store relative flex min-w-0 shrink-0 items-center rounded-lg bg-sidebar-row-hover/55 text-sidebar-foreground hover:bg-sidebar-row-hover"
    >
      <Link
        to="/$"
        params={{ _splat: "bot-store" }}
        onClick={() => {
          if (isMobile) setOpenMobile(false);
        }}
        className="flex h-9 min-w-0 flex-1 items-center justify-center gap-2 rounded-lg px-2 text-xs font-medium"
      >
        <BotStoreIcon />
        <span className={compact ? "sr-only" : "flex-1 truncate"}>
          <T>Bot Store</T>
        </span>
      </Link>
      {!compact && (
        <Tooltip>
          <TooltipTrigger
            render={
              <button
                type="button"
                aria-label={gt("Hide")}
                onClick={() => setHidden(true)}
                className="mr-1 grid size-7 shrink-0 cursor-pointer place-items-center rounded-md text-muted-foreground hover:bg-primary/10 hover:text-foreground pointer-fine:absolute pointer-fine:right-0 pointer-fine:bg-sidebar pointer-fine:opacity-0 pointer-fine:pointer-events-none pointer-fine:group-hover/store:pointer-events-auto group-hover/store:opacity-100 focus-visible:opacity-100"
              >
                <XIcon aria-hidden className="size-3.5" />
              </button>
            }
          />
          <TooltipPopup>{gt("Hide")}</TooltipPopup>
        </Tooltip>
      )}
    </div>
  );
}
