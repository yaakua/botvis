import { useState } from "react";
import { useGT } from "gt-react";
import {
  CalendarClockIcon,
  ListTodoIcon,
  PlugIcon,
  PlusIcon,
  ServerIcon,
  TerminalIcon,
} from "lucide-react";

import { Button } from "~/components/ui/button";
import { EmptyMedia } from "~/components/ui/empty";
import type { ExperimentalWebRightPanelSurfaceProps } from "~/product/WebFeature";

import { BotConnectorsPanel } from "./BotConnectorsPanel.tsx";
import { BotManagedSystemsPanel } from "./BotManagedSystemsPanel.tsx";
import { BotQuickCommandsPane } from "./BotQuickCommandsPane.tsx";
import { BotSchedulesPanelContent, BotTasksPanelContent } from "./BotTaskStatusBar.tsx";
import { useBotRightPanelBridgeState } from "./botRightPanelBridge.ts";
import { ProjectQuickCommandsSurface } from "./ProjectQuickCommandsSurface.tsx";

export function BotTasksRightPanelSurface(props: ExperimentalWebRightPanelSurfaceProps) {
  const gt = useGT();
  const state = useBotRightPanelBridgeState(props.environmentId, props.threadId);

  if (!state) {
    return (
      <div
        className="flex h-full flex-col items-center justify-center gap-2 p-6 text-center text-xs text-muted-foreground"
        data-botvis-bot-tasks-empty=""
      >
        <EmptyMedia variant="icon">
          <ListTodoIcon aria-hidden="true" />
        </EmptyMedia>
        <div className="font-medium text-foreground">{gt("No active Bot context")}</div>
        <div className="max-w-xs leading-relaxed">
          {gt("Open a Bot conversation to view and manage tasks dispatched by that Bot.")}
        </div>
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-background text-xs">
      <BotTasksPanelContent
        botTasks={state.botTasks}
        projectsById={state.projectsById}
        pendingProposalCount={state.pendingProposalCount}
        pendingProjectActions={state.pendingProjectActions}
        onLocatePendingProjectAction={state.onLocatePendingProjectAction}
        onReviewPendingProjectAction={state.onReviewPendingProjectAction}
        onCancelPendingProjectAction={state.onCancelPendingProjectAction}
        cancellingProjectActionId={state.cancellingProjectActionId}
        currentConversationId={state.currentConversationId}
        onOpenSession={state.onOpenSession}
        onOpenTaskDetail={state.onOpenTaskDetail}
        onAbandonTask={state.onAbandonTask}
        abandoningTaskId={state.abandoningTaskId}
        onDismissAttention={state.onDismissAttention}
        dismissingAttention={state.dismissingAttention}
        onOpenAllTasks={state.onOpenAllTasks}
        showHeader
      />
    </div>
  );
}

export function BotSchedulesRightPanelSurface(props: ExperimentalWebRightPanelSurfaceProps) {
  const gt = useGT();
  const state = useBotRightPanelBridgeState(props.environmentId, props.threadId);

  if (!state) {
    return (
      <div
        className="flex h-full flex-col items-center justify-center gap-2 p-6 text-center text-xs text-muted-foreground"
        data-botvis-bot-schedules-empty=""
      >
        <EmptyMedia variant="icon">
          <CalendarClockIcon aria-hidden="true" />
        </EmptyMedia>
        <div className="font-medium text-foreground">{gt("No active Bot context")}</div>
        <div className="max-w-xs leading-relaxed">
          {gt("Open a Bot conversation to inspect and edit scheduled tasks linked to that Bot.")}
        </div>
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-background text-xs">
      <BotSchedulesPanelContent
        botSchedules={state.botSchedules}
        hostScheduledTasks={state.hostScheduledTasks}
        scheduleOccurrencesById={state.scheduleOccurrencesById}
        onOpenScheduleDetail={state.onOpenScheduleDetail}
        onEditSchedule={state.onEditSchedule}
        onToggleSchedule={state.onToggleSchedule}
        onOpenHostScheduleDetail={state.onOpenHostScheduleDetail}
        onEditHostSchedule={state.onEditHostSchedule}
        onToggleHostSchedule={state.onToggleHostSchedule}
        togglingScheduleKeys={state.togglingScheduleKeys}
        canToggleHostSchedule={state.canToggleHostSchedule}
        onOpenAllSchedules={state.onOpenAllSchedules}
        onOpenBotSchedules={state.onOpenBotSchedules}
        showHeader
      />
    </div>
  );
}

export function BotSystemsRightPanelSurface(props: ExperimentalWebRightPanelSurfaceProps) {
  const gt = useGT();
  const state = useBotRightPanelBridgeState(props.environmentId, props.threadId);

  if (!state) {
    return (
      <div
        className="flex h-full flex-col items-center justify-center gap-2 p-6 text-center text-xs text-muted-foreground"
        data-botvis-bot-systems-empty=""
      >
        <EmptyMedia variant="icon">
          <ServerIcon aria-hidden="true" />
        </EmptyMedia>
        <div className="font-medium text-foreground">{gt("No active Bot context")}</div>
        <div className="max-w-xs leading-relaxed">
          {gt(
            "Open a Bot conversation to manage its associated business systems and embedded views.",
          )}
        </div>
      </div>
    );
  }

  return (
    <BotManagedSystemsPanel
      botId={state.botId}
      onSendPrompt={state.onSendPrompt}
      onInsertPrompt={state.onInsertPrompt}
    />
  );
}

export function BotConnectorsRightPanelSurface(props: ExperimentalWebRightPanelSurfaceProps) {
  const gt = useGT();
  const state = useBotRightPanelBridgeState(props.environmentId, props.threadId);

  if (!state?.bot) {
    return (
      <div
        className="flex h-full flex-col items-center justify-center gap-2 p-6 text-center text-xs text-muted-foreground"
        data-botvis-bot-connectors-empty=""
      >
        <EmptyMedia variant="icon">
          <PlugIcon aria-hidden="true" />
        </EmptyMedia>
        <div className="font-medium text-foreground">{gt("No active Bot context")}</div>
        <div className="max-w-xs leading-relaxed">
          {gt("Open a Bot conversation to inspect and configure connectors linked to that Bot.")}
        </div>
      </div>
    );
  }

  return <BotConnectorsPanel bot={state.bot} onBotConnectorsChanged={state.onConnectorsChanged} />;
}

export function UnifiedQuickCommandsRightPanelSurface(
  props: ExperimentalWebRightPanelSurfaceProps,
) {
  const gt = useGT();
  const botState = useBotRightPanelBridgeState(props.environmentId, props.threadId);
  const [createDialogOpen, setCreateDialogOpen] = useState(false);

  if (!botState) {
    return <ProjectQuickCommandsSurface {...props} />;
  }

  return (
    <div
      className="flex min-h-0 flex-1 flex-col bg-background text-xs"
      data-botvis-bot-quick-commands-surface=""
    >
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border/70 px-3 py-2">
        <div className="flex min-w-0 flex-1 items-center gap-1.5 text-xs font-semibold text-foreground">
          <TerminalIcon className="size-3.5 shrink-0 text-muted-foreground" />
          <span className="truncate">{gt("Quick Commands")}</span>
        </div>
        <Button
          type="button"
          size="icon-xs"
          variant="ghost"
          aria-label={gt("Add quick command")}
          data-botvis-quick-commands-add=""
          onClick={() => setCreateDialogOpen(true)}
        >
          <PlusIcon className="size-3.5" />
        </Button>
      </div>
      <BotQuickCommandsPane
        botId={botState.botId}
        commands={botState.quickCommands}
        activeRuns={botState.activeQuickCommandRuns}
        pendingProposals={botState.pendingQuickCommandProposals}
        managedProjects={botState.managedProjects}
        allProjects={botState.allProjects}
        projectsById={botState.projectsById}
        hideHeader
        createDialogOpen={createDialogOpen}
        onCreateDialogOpenChange={setCreateDialogOpen}
        onOpenLogs={botState.onOpenQuickCommandLogs}
        onCommandsChanged={botState.onQuickCommandsChanged}
        sessionBackgroundTasks={botState.sessionBackgroundTasks}
        busyBackgroundTaskId={botState.busyBackgroundTaskId}
        onStopSessionBackgroundTask={botState.onStopSessionBackgroundTask}
        onRestartSessionBackgroundTask={botState.onRestartSessionBackgroundTask}
        onOpenSessionBackgroundLogs={botState.onOpenSessionBackgroundLogs}
      />
    </div>
  );
}
