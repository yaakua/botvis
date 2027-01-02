import { useEnvironmentPresentation } from "~/state/presentation";
import { useGT } from "gt-react";
import { EnvironmentId } from "@t3tools/contracts";
import { useLocation, useNavigate } from "@tanstack/react-router";
import { useEffect } from "react";
import { setActiveHostEnvironmentId } from "~/state/activeHost";
import { selectBotSession } from "../components/SessionTabs.tsx";
import { setBotvisSurfaceMode, useBotvisEnvironmentId } from "../context/BotvisContext.tsx";
import { BotvisHubView } from "./BotvisHubView.tsx";

export default function BotvisHubRoute() {
  const search = useLocation({ select: (location) => location.searchStr });
  const params = new URLSearchParams(search);
  const environmentId = params.get("environmentId");
  const botId = params.get("botId");
  const conversationId = params.get("conversationId");
  const rawSurface = params.get("surface");
  const surface = rawSurface === "workspace_app" || rawSurface === "chat" ? rawSurface : undefined;
  if (environmentId && botId && conversationId !== null) {
    return (
      <OpenBotSession
        environmentId={EnvironmentId.make(environmentId)}
        botId={botId}
        conversationId={conversationId || null}
        surface={surface}
      />
    );
  }
  return <BotvisHubView />;
}

function OpenBotSession({
  environmentId,
  botId,
  conversationId,
  surface,
}: Parameters<typeof selectBotSession>[0] & {
  readonly surface?: "workspace_app" | "chat" | undefined;
}) {
  const active = useBotvisEnvironmentId();
  const { isReady, presentation } = useEnvironmentPresentation(environmentId);
  const gt = useGT();
  const available = presentation?.entry.enabled;

  const navigate = useNavigate();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- consume the window target once, after resolving the destination host
  useEffect(() => {
    if (!available) return;
    if (active !== environmentId) {
      setActiveHostEnvironmentId(environmentId);
      return;
    }
    selectBotSession({ environmentId, botId, conversationId });
    if (surface) {
      setBotvisSurfaceMode(botId, surface);
    }
    void navigate({ to: "/$", params: { _splat: "botvis" }, search: {}, replace: true });
  }, [available, active, environmentId, botId, conversationId, surface, navigate]);
  return !available && isReady ? (
    <div className="m-auto text-sm text-muted-foreground">{gt("Environment unavailable")}</div>
  ) : null;
}
