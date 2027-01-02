import { useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { useMessages } from "gt-react";
import { SparklesIcon } from "lucide-react";
import {
  buildMcpRepair,
  repairAction,
  repairHint,
  repairFailed,
  repairBotUnavailable,
  startConfigurationRepair,
  type McpRepairIssue,
  type ConfigurationRepair,
} from "@t3tools/client-runtime/configuration-repair";
import { Button } from "~/components/ui/button";
import {
  bumpBotvisEventVersion,
  selectBotvisBot,
  selectBotvisConversation,
  setBotvisDraftConversation,
  upsertBotvisConversation,
  useBotvisApi,
} from "../context/BotvisContext.tsx";

export function McpRepairButton({
  issues,
  migration = false,
  disabled = false,
}: {
  readonly issues: ReadonlyArray<McpRepairIssue>;
  readonly migration?: boolean;
  readonly disabled?: boolean;
}) {
  const m = useMessages();
  return (
    <ConfigurationRepairButton
      request={buildMcpRepair(issues, m, migration)}
      disabled={disabled}
      size={migration ? "sm" : "xs"}
      variant={migration ? "default" : "outline"}
    />
  );
}

export function ConfigurationRepairButton({
  request,
  disabled = false,
  size = "sm",
  variant = "outline",
}: {
  readonly request: ConfigurationRepair;
  readonly disabled?: boolean;
  readonly size?: "sm" | "xs";
  readonly variant?: "default" | "outline";
}) {
  const api = useBotvisApi();
  const navigate = useNavigate();
  const m = useMessages();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const send = async () => {
    if (pending || disabled) return;
    setPending(true);
    setError(null);
    try {
      const result = await startConfigurationRepair(api, request);
      if (!result) {
        setError(m(repairBotUnavailable));
        return;
      }
      const { botId, conversation } = result;
      upsertBotvisConversation(conversation);
      setBotvisDraftConversation(botId, false);
      selectBotvisBot(botId);
      selectBotvisConversation(botId, conversation.id);
      bumpBotvisEventVersion();
      await navigate({ to: "/$", params: { _splat: "botvis" } });
    } catch {
      setError(m(repairFailed));
    } finally {
      setPending(false);
    }
  };

  return (
    <div className="flex flex-wrap items-center gap-2">
      {error ? (
        <span role="alert" className="text-xs text-destructive">
          {error}
        </span>
      ) : null}
      <Button
        type="button"
        size={size}
        variant={variant}
        disabled={pending || disabled}
        aria-busy={pending}
        title={m(repairHint)}
        onClick={() => void send()}
      >
        <SparklesIcon className="size-3.5" />
        {m(repairAction)}
      </Button>
    </div>
  );
}
