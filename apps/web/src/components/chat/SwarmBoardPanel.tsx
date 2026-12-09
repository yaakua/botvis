import type {
  EnvironmentId,
  OrchestrationV2SwarmBoardMessage,
  OrchestrationV2SwarmMember,
  OrchestrationV2SwarmMemberPhase,
  ThreadId,
} from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import {
  BotIcon,
  CheckCircle2Icon,
  ClockIcon,
  LayersIcon,
  MessageSquareTextIcon,
  RefreshCwIcon,
  UsersIcon,
  XCircleIcon,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { cn } from "~/lib/utils";
import { Button } from "../ui/button";
import { useSwarmState } from "./useSwarmState";

type SwarmBoardTab = "overview" | "board";

function phaseBadgeStyle(
  phase: OrchestrationV2SwarmMemberPhase,
  gt: ReturnType<typeof useGT>,
): {
  readonly dot: string;
  readonly pill: string;
  readonly label: string;
} {
  switch (phase) {
    case "working":
      return {
        dot: "bg-success animate-pulse",
        pill: "bg-success/12 text-success border-success/25",
        label: gt("Working"),
      };
    case "waiting":
      return {
        dot: "bg-warning",
        pill: "bg-warning/12 text-warning border-warning/25",
        label: gt("Waiting"),
      };
    case "stopped":
      return {
        dot: "bg-muted-foreground/60",
        pill: "bg-muted/70 text-muted-foreground border-border/60",
        label: gt("Stopped"),
      };
    case "killed":
      return {
        dot: "bg-muted-foreground/40",
        pill: "bg-muted/50 text-muted-foreground/80 border-border/50",
        label: gt("Done"),
      };
  }
}

function MemberCard({
  member,
  messageCount,
  onSelectAgent,
}: {
  readonly member: OrchestrationV2SwarmMember;
  readonly messageCount: number;
  readonly onSelectAgent: (name: string) => void;
}) {
  const gt = useGT();
  const style = phaseBadgeStyle(member.phase, gt);
  return (
    <button
      type="button"
      onClick={() => onSelectAgent(member.name)}
      className="group flex w-full flex-col gap-1.5 rounded-xl border border-border/70 bg-card/60 p-3 text-left transition-colors hover:border-border hover:bg-accent/40"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <span className={cn("size-2 shrink-0 rounded-full", style.dot)} />
          <span className="truncate font-medium text-sm text-foreground">
            {member.role === "coordinator" ? member.name : `@${member.name}`}
          </span>
          {member.role === "coordinator" ? (
            <span className="shrink-0 rounded-md bg-primary/10 px-1.5 py-0.5 font-medium text-2xs text-primary">
              <T>Coordinator</T>
            </span>
          ) : null}
        </div>
        <span
          className={cn(
            "shrink-0 rounded-full border px-2 py-0.5 font-medium text-2xs",
            style.pill,
          )}
        >
          {style.label}
        </span>
      </div>
      {member.task ? (
        <p className="line-clamp-2 text-xs text-muted-foreground leading-relaxed">{member.task}</p>
      ) : null}
      <div className="flex flex-wrap items-center gap-2 pt-0.5 text-2xs text-muted-foreground/80">
        {member.model ? (
          <span className="inline-flex items-center gap-1 rounded bg-muted/60 px-1.5 py-0.5 font-mono text-2xs">
            <BotIcon className="size-3" />
            {member.model}
          </span>
        ) : null}
        {member.workspaceMode && member.workspaceMode !== "inherit" ? (
          <span className="rounded bg-muted/60 px-1.5 py-0.5 font-mono text-2xs">
            {member.workspaceMode}
          </span>
        ) : null}
        <span className="ml-auto inline-flex items-center gap-1 tabular-nums">
          <MessageSquareTextIcon className="size-3" />
          {messageCount}
        </span>
      </div>
    </button>
  );
}

function BoardMessageCard({
  message,
  memberByName,
}: {
  readonly message: OrchestrationV2SwarmBoardMessage;
  readonly memberByName: ReadonlyMap<string, OrchestrationV2SwarmMember>;
}) {
  const member = memberByName.get(message.agent);
  const isCoordinator = member?.role === "coordinator" || message.agent === "coordinator";
  return (
    <div className="rounded-xl border border-border/60 bg-card/50 p-3">
      <div className="mb-1.5 flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <span
            className={cn(
              "inline-flex items-center rounded-md px-1.5 py-0.5 font-medium text-2xs",
              isCoordinator
                ? "bg-primary/12 text-primary"
                : "bg-secondary text-secondary-foreground",
            )}
          >
            {isCoordinator ? message.agent : `@${message.agent}`}
          </span>
          {message.kind ? (
            <span className="rounded border border-border/60 px-1.5 py-0.5 text-2xs text-muted-foreground">
              {message.kind}
            </span>
          ) : null}
          <span className="font-mono text-2xs text-muted-foreground/70">#{message.seq}</span>
        </div>
        {message.time ? (
          <span className="shrink-0 font-mono text-2xs text-muted-foreground/70 tabular-nums">
            {message.time}
          </span>
        ) : null}
      </div>
      <div className="whitespace-pre-wrap break-words text-xs text-foreground/90 leading-relaxed">
        {message.text}
      </div>
    </div>
  );
}

export function SwarmBoardPanel(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly visible: boolean;
}) {
  const gt = useGT();
  const { swarm, isLoading, refresh } = useSwarmState({
    environmentId: props.environmentId,
    threadId: props.threadId,
    enabled: props.visible,
    active: props.visible,
  });
  const [tab, setTab] = useState<SwarmBoardTab>("overview");
  const [agentFilter, setAgentFilter] = useState<string | null>(null);
  const boardEndRef = useRef<HTMLDivElement | null>(null);
  const prevMessageCountRef = useRef(0);

  const messageCount = swarm?.totalMessageCount ?? 0;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Scrolls the board DOM container to the newest message when posts arrive.
  useEffect(() => {
    if (tab === "board" && messageCount > prevMessageCountRef.current) {
      boardEndRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
    }
    prevMessageCountRef.current = messageCount;
  }, [tab, messageCount]);

  if (!swarm) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center">
        <UsersIcon className="size-8 text-muted-foreground/40" />
        <div className="space-y-1">
          <p className="font-medium text-sm text-foreground">
            {isLoading ? gt("Loading Swarm Board...") : gt("No active Swarm for this thread")}
          </p>
          <p className="max-w-xs text-xs text-muted-foreground">
            <T>
              Run <code className="rounded bg-muted px-1 py-0.5 font-mono">/swarm</code> with
              Antigravity to orchestrate parallel workers and monitor their live board here.
            </T>
          </p>
        </div>
        <Button size="sm" variant="outline" onClick={refresh}>
          <RefreshCwIcon className="size-3.5" />
          <T>Refresh</T>
        </Button>
      </div>
    );
  }

  const memberByName = new Map(swarm.members.map((member) => [member.name, member] as const));
  const messageCountsByAgent = new Map<string, number>();
  for (const message of swarm.messages) {
    messageCountsByAgent.set(message.agent, (messageCountsByAgent.get(message.agent) ?? 0) + 1);
  }

  const workingCount = swarm.members.filter((m) => m.phase === "working").length;
  const waitingCount = swarm.members.filter((m) => m.phase === "waiting").length;
  const doneCount = swarm.members.filter(
    (m) => m.phase === "killed" || m.phase === "stopped",
  ).length;

  const filteredMessages =
    agentFilter === null
      ? swarm.messages
      : swarm.messages.filter((message) => message.agent === agentFilter);

  return (
    <div className="flex h-full min-h-0 flex-col bg-background">
      <div className="flex shrink-0 items-start justify-between gap-2 border-b border-border/60 px-4 py-3">
        <div className="min-w-0 space-y-1">
          <div className="flex items-center gap-2">
            <h2 className="truncate font-semibold text-sm text-foreground">{swarm.title}</h2>
            {workingCount > 0 ? (
              <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-success/12 px-2 py-0.5 font-medium text-2xs text-success">
                <span className="size-1.5 rounded-full bg-success animate-pulse" />
                {gt("{count} working", { count: workingCount })}
              </span>
            ) : waitingCount > 0 ? (
              <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-warning/12 px-2 py-0.5 font-medium text-2xs text-warning">
                <ClockIcon className="size-3" />
                {gt("{count} waiting", { count: waitingCount })}
              </span>
            ) : (
              <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-muted px-2 py-0.5 font-medium text-2xs text-muted-foreground">
                <CheckCircle2Icon className="size-3" />
                <T>Completed</T>
              </span>
            )}
          </div>
          {swarm.plan?.goalLine ? (
            <p className="line-clamp-2 text-xs text-muted-foreground">{swarm.plan.goalLine}</p>
          ) : null}
        </div>
        <Button
          size="icon-xs"
          variant="ghost"
          onClick={refresh}
          title={gt("Refresh Swarm Board")}
          aria-label={gt("Refresh Swarm Board")}
        >
          <RefreshCwIcon className="size-3.5" />
        </Button>
      </div>

      <div className="flex shrink-0 items-center gap-1 border-b border-border/60 px-4 py-2">
        <button
          type="button"
          onClick={() => setTab("overview")}
          className={cn(
            "inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 font-medium text-xs transition-colors",
            tab === "overview"
              ? "bg-accent text-foreground"
              : "text-muted-foreground hover:bg-accent/50 hover:text-foreground",
          )}
        >
          <UsersIcon className="size-3.5" />
          <T>Overview</T>
          <span className="rounded bg-background/70 px-1 py-0.5 font-mono text-2xs tabular-nums">
            {swarm.members.length}
          </span>
        </button>
        <button
          type="button"
          onClick={() => setTab("board")}
          className={cn(
            "inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 font-medium text-xs transition-colors",
            tab === "board"
              ? "bg-accent text-foreground"
              : "text-muted-foreground hover:bg-accent/50 hover:text-foreground",
          )}
        >
          <MessageSquareTextIcon className="size-3.5" />
          <T>Board</T>
          <span className="rounded bg-background/70 px-1 py-0.5 font-mono text-2xs tabular-nums">
            {swarm.totalMessageCount}
          </span>
        </button>
        <div className="ml-auto flex items-center gap-2 text-2xs text-muted-foreground tabular-nums">
          {workingCount > 0 ? <span>{gt("{count} active", { count: workingCount })}</span> : null}
          {doneCount > 0 ? <span>{gt("{count} done", { count: doneCount })}</span> : null}
        </div>
      </div>

      {tab === "overview" ? (
        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4">
          {swarm.plan && swarm.plan.threads.length > 0 ? (
            <section className="space-y-2">
              <div className="flex items-center gap-1.5 font-medium text-xs text-muted-foreground">
                <LayersIcon className="size-3.5" />
                <T>Work Groups</T>
              </div>
              <div className="space-y-2">
                {swarm.plan.threads.map((group) => (
                  <div
                    key={group.id}
                    className="space-y-1.5 rounded-xl border border-border/60 bg-card/40 p-3"
                  >
                    <div className="font-medium text-xs text-foreground">{group.title}</div>
                    {group.goal ? (
                      <p className="text-2xs text-muted-foreground">{group.goal}</p>
                    ) : null}
                    {group.tasks.length > 0 ? (
                      <div className="flex flex-wrap gap-1.5 pt-1">
                        {group.tasks.map((memberName) => {
                          const member = memberByName.get(memberName);
                          const style = phaseBadgeStyle(member?.phase ?? "waiting", gt);
                          return (
                            <button
                              key={memberName}
                              type="button"
                              onClick={() => {
                                setAgentFilter(memberName);
                                setTab("board");
                              }}
                              className={cn(
                                "inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-medium text-2xs transition-opacity hover:opacity-80",
                                style.pill,
                              )}
                            >
                              <span className={cn("size-1.5 rounded-full", style.dot)} />@
                              {memberName}
                            </button>
                          );
                        })}
                      </div>
                    ) : null}
                  </div>
                ))}
              </div>
            </section>
          ) : null}

          <section className="space-y-2">
            <div className="flex items-center gap-1.5 font-medium text-xs text-muted-foreground">
              <UsersIcon className="size-3.5" />
              <T>Team Roster</T>
            </div>
            <div className="space-y-2">
              {swarm.members.map((member) => (
                <MemberCard
                  key={member.name}
                  member={member}
                  messageCount={messageCountsByAgent.get(member.name) ?? 0}
                  onSelectAgent={(name) => {
                    setAgentFilter(name);
                    setTab("board");
                  }}
                />
              ))}
            </div>
          </section>

          {swarm.messages.length > 0 ? (
            <section className="space-y-2">
              <div className="flex items-center justify-between">
                <span className="flex items-center gap-1.5 font-medium text-xs text-muted-foreground">
                  <MessageSquareTextIcon className="size-3.5" />
                  <T>Latest on Board</T>
                </span>
                <button
                  type="button"
                  onClick={() => {
                    setAgentFilter(null);
                    setTab("board");
                  }}
                  className="text-2xs text-primary hover:underline"
                >
                  {gt("View all ({count})", { count: swarm.totalMessageCount })}
                </button>
              </div>
              <div className="space-y-2">
                {swarm.messages.slice(-3).map((message) => (
                  <BoardMessageCard
                    key={message.seq}
                    message={message}
                    memberByName={memberByName}
                  />
                ))}
              </div>
            </section>
          ) : null}
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col">
          <div className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-border/50 px-4 py-2">
            <button
              type="button"
              onClick={() => setAgentFilter(null)}
              className={cn(
                "rounded-full px-2.5 py-0.5 font-medium text-2xs transition-colors",
                agentFilter === null
                  ? "bg-primary text-primary-foreground"
                  : "bg-muted/70 text-muted-foreground hover:text-foreground",
              )}
            >
              {gt("All ({count})", { count: swarm.messages.length })}
            </button>
            {swarm.members.map((member) => {
              const count = messageCountsByAgent.get(member.name) ?? 0;
              return (
                <button
                  key={member.name}
                  type="button"
                  onClick={() =>
                    setAgentFilter((current) => (current === member.name ? null : member.name))
                  }
                  className={cn(
                    "inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 font-medium text-2xs transition-colors",
                    agentFilter === member.name
                      ? "bg-primary text-primary-foreground"
                      : "bg-muted/70 text-muted-foreground hover:text-foreground",
                  )}
                >
                  <span
                    className={cn("size-1.5 rounded-full", phaseBadgeStyle(member.phase, gt).dot)}
                  />
                  {member.role === "coordinator" ? member.name : `@${member.name}`} ({count})
                </button>
              );
            })}
            {agentFilter !== null ? (
              <button
                type="button"
                onClick={() => setAgentFilter(null)}
                className="ml-auto inline-flex items-center gap-1 text-2xs text-muted-foreground hover:text-foreground"
              >
                <XCircleIcon className="size-3" />
                <T>Clear</T>
              </button>
            ) : null}
          </div>

          <div className="min-h-0 flex-1 space-y-2.5 overflow-y-auto p-4">
            {filteredMessages.length === 0 ? (
              <p className="py-8 text-center text-xs text-muted-foreground">
                <T>No board messages yet.</T>
              </p>
            ) : (
              filteredMessages.map((message) => (
                <BoardMessageCard key={message.seq} message={message} memberByName={memberByName} />
              ))
            )}
            <div ref={boardEndRef} />
          </div>
        </div>
      )}
    </div>
  );
}
