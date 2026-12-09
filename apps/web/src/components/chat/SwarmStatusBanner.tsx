import type {
  EnvironmentId,
  OrchestrationV2SwarmState,
  ScopedThreadRef,
  ThreadId,
} from "@t3tools/contracts";
import { useGT } from "gt-react";
import { PanelRightOpenIcon, UsersIcon } from "lucide-react";
import { useEffect } from "react";

import { cn } from "~/lib/utils";
import {
  selectActiveRightPanelSurface,
  selectThreadPanelOpen,
  useRightPanelStore,
} from "../../rightPanelStore";
import { Button } from "../ui/button";
import { useSwarmState } from "./useSwarmState";

export function SwarmStatusBanner(props: {
  readonly swarm: OrchestrationV2SwarmState;
  readonly boardOpen: boolean;
  readonly onToggleBoard: () => void;
}) {
  const { swarm, boardOpen, onToggleBoard } = props;
  const gt = useGT();
  const working = swarm.members.filter((m) => m.phase === "working");
  const waiting = swarm.members.filter((m) => m.phase === "waiting");
  const workers = swarm.members.filter((m) => m.role === "worker");
  const latestMessage = swarm.messages.at(-1);
  const summary =
    working.length > 0
      ? gt("{count} working", { count: working.length })
      : waiting.length > 0
        ? gt("{count} waiting", { count: waiting.length })
        : gt("{count} workers done", { count: workers.length });

  return (
    <div className="mx-auto mb-2 flex w-full max-w-3xl items-center justify-between gap-3 rounded-xl border border-border/70 bg-card/80 px-3 py-2 text-xs shadow-xs backdrop-blur-xs">
      <div className="flex min-w-0 items-center gap-2.5">
        <span
          className={cn(
            "flex size-6 shrink-0 items-center justify-center rounded-lg",
            working.length > 0 ? "bg-success/15 text-success" : "bg-primary/10 text-primary",
          )}
        >
          <UsersIcon className="size-3.5" />
        </span>
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <span className="truncate font-medium text-foreground">{swarm.title}</span>
            <span className="shrink-0 text-2xs text-muted-foreground tabular-nums">
              {gt("{summary} · {posts} posts", { summary, posts: swarm.totalMessageCount })}
            </span>
          </div>
          {latestMessage ? (
            <p className="truncate text-2xs text-muted-foreground">
              <span className="font-medium text-foreground/80">
                {latestMessage.agent === "coordinator"
                  ? latestMessage.agent
                  : `@${latestMessage.agent}`}
                :
              </span>{" "}
              {latestMessage.text.replace(/\s+/gu, " ").slice(0, 120)}
            </p>
          ) : null}
        </div>
      </div>
      <Button size="xs" variant={boardOpen ? "secondary" : "outline"} onClick={onToggleBoard}>
        <PanelRightOpenIcon className="size-3.5" />
        {boardOpen ? gt("Hide Swarm Board") : gt("Swarm Board")}
      </Button>
    </div>
  );
}

export function ThreadSwarmStatusBar(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly threadRef: ScopedThreadRef;
  readonly enabled: boolean;
}) {
  const { environmentId, threadId, threadRef, enabled } = props;
  const panelOpen = useRightPanelStore((state) => selectThreadPanelOpen(state, threadRef));
  const activeSurface = useRightPanelStore((state) =>
    selectActiveRightPanelSurface(state, threadRef),
  );
  const boardOpen = panelOpen && activeSurface?.kind === "swarm";
  const { swarm } = useSwarmState({
    environmentId,
    threadId,
    enabled,
    active: boardOpen,
  });

  const onToggleBoard = () => {
    useRightPanelStore.getState().toggle(threadRef, "swarm");
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Registers the Alt+S window keyboard listener while a swarm is active.
  useEffect(() => {
    if (!swarm) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        event.altKey &&
        !event.metaKey &&
        !event.ctrlKey &&
        !event.shiftKey &&
        event.code === "KeyS"
      ) {
        event.preventDefault();
        useRightPanelStore.getState().toggle(threadRef, "swarm");
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [swarm, threadRef]);

  if (!swarm) return null;
  return <SwarmStatusBanner swarm={swarm} boardOpen={boardOpen} onToggleBoard={onToggleBoard} />;
}
