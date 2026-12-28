import { openBotvisCreateDialog } from "@botvis/web";
import { useLocation, useNavigate } from "@tanstack/react-router";
import { useSidebar } from "../ui/sidebar";

export function useSidebarCreateBot() {
  const { isMobile, setOpenMobile } = useSidebar();
  const navigate = useNavigate();
  const pathname = useLocation({ select: (location) => location.pathname });
  return () => {
    if (isMobile) setOpenMobile(false);
    openBotvisCreateDialog();
    if (pathname !== "/botvis") {
      void navigate({ to: "/$", params: { _splat: "botvis" } });
    }
  };
}
