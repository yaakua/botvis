import { useCallback, useMemo, useState } from "react";
import type { ProjectInstance } from "@botvis/contracts";

import {
  Sheet,
  SheetDescription,
  SheetHeader,
  SheetPopup,
  SheetTitle,
} from "~/components/ui/sheet";

import {
  bumpBotvisEventVersion,
  closeBotvisQuickCommandLogDrawer,
  useBotvisApi,
  useBotvisRefreshEffect,
  useBotvisStore,
} from "../context/BotvisContext.tsx";
import { useBotvisText } from "../i18n.ts";
import {
  QuickCommandEditorDialog,
  type QuickCommandEditorDraft,
} from "./QuickCommandEditorDialog.tsx";
import { QuickCommandLogViewer } from "./QuickCommandLogViewer.tsx";
import { SessionBackgroundLogViewer } from "./SessionBackgroundLogViewer.tsx";
import { buildSessionBackgroundSaveDraft } from "./sessionBackgroundTasks.logic.ts";

export function QuickCommandLogDrawer() {
  const t = useBotvisText();
  const { activeQuickCommandLogTarget } = useBotvisStore();
  const targetEnvironmentId = activeQuickCommandLogTarget?.environmentId;
  const api = useBotvisApi(targetEnvironmentId);
  const [projects, setProjects] = useState<ProjectInstance[]>([]);
  const [saveDraft, setSaveDraft] = useState<QuickCommandEditorDraft | null>(null);
  const [saveBotId, setSaveBotId] = useState<string | null>(null);

  const loadProjects = useCallback(async () => {
    if (!activeQuickCommandLogTarget) return;
    try {
      const list = await api.searchProjects();
      setProjects(list);
    } catch {
      // Non-fatal; project badge falls back to ID.
    }
  }, [activeQuickCommandLogTarget, api]);

  useBotvisRefreshEffect(loadProjects, targetEnvironmentId);

  const projectsById = useMemo(() => new Map(projects.map((proj) => [proj.id, proj])), [projects]);
  const isBackgroundTarget = activeQuickCommandLogTarget?.kind === "session_background";

  return (
    <>
      <Sheet
        open={activeQuickCommandLogTarget !== null}
        onOpenChange={(open) => {
          if (!open) closeBotvisQuickCommandLogDrawer();
        }}
      >
        <SheetPopup side="right" className="w-full max-w-3xl">
          <SheetHeader>
            <SheetTitle>
              {isBackgroundTarget
                ? t("Session Background Task Logs", "会话后台任务日志")
                : t("Quick Command Logs", "快捷命令执行日志")}
            </SheetTitle>
            <SheetDescription>
              {isBackgroundTarget
                ? t(
                    "Inspect live session background task output, stop or restart it, or save it as a quick command.",
                    "查看会话临时后台任务实时输出，支持停止、重启或保存为常用快捷命令。",
                  )
                : t(
                    "Inspect live output, search logs, switch run history, or send errors to AI.",
                    "查看实时输出、搜索日志、切换历史运行记录，或一键发给 AI 分析排查。",
                  )}
            </SheetDescription>
          </SheetHeader>

          {activeQuickCommandLogTarget ? (
            <div className="flex min-h-0 flex-1 flex-col overflow-hidden px-6 pb-5">
              {activeQuickCommandLogTarget.kind === "session_background" ? (
                <SessionBackgroundLogViewer
                  key={activeQuickCommandLogTarget.task.id}
                  environmentId={targetEnvironmentId}
                  task={activeQuickCommandLogTarget.task}
                  projectsById={projectsById}
                  triggeredBy="bot_ui"
                  onStop={activeQuickCommandLogTarget.onStop}
                  onRestart={activeQuickCommandLogTarget.onRestart}
                  onSaveAsQuickCommand={(task) => {
                    if (activeQuickCommandLogTarget.onSaveAsQuickCommand) {
                      activeQuickCommandLogTarget.onSaveAsQuickCommand(task);
                      return;
                    }
                    setSaveBotId(task.kind === "managed" ? task.botId : null);
                    setSaveDraft(buildSessionBackgroundSaveDraft(task));
                  }}
                  onBackgroundChanged={activeQuickCommandLogTarget.onBackgroundChanged}
                  onSendToAi={
                    activeQuickCommandLogTarget.onSendToAi
                      ? (prompt) => {
                          activeQuickCommandLogTarget.onSendToAi?.(prompt);
                          closeBotvisQuickCommandLogDrawer();
                        }
                      : undefined
                  }
                />
              ) : (
                <QuickCommandLogViewer
                  key={`${activeQuickCommandLogTarget.commandId}:${activeQuickCommandLogTarget.runId ?? ""}`}
                  environmentId={targetEnvironmentId}
                  commandId={activeQuickCommandLogTarget.commandId}
                  initialRunId={activeQuickCommandLogTarget.runId}
                  projectsById={projectsById}
                  triggeredBy="bot_ui"
                  onSendToAi={
                    activeQuickCommandLogTarget.onSendToAi
                      ? (prompt) => {
                          activeQuickCommandLogTarget.onSendToAi?.(prompt);
                          closeBotvisQuickCommandLogDrawer();
                        }
                      : undefined
                  }
                />
              )}
            </div>
          ) : null}
        </SheetPopup>
      </Sheet>

      <QuickCommandEditorDialog
        environmentId={targetEnvironmentId}
        open={saveDraft !== null}
        onOpenChange={(open) => {
          if (!open) {
            setSaveDraft(null);
            setSaveBotId(null);
          }
        }}
        initialDraft={saveDraft}
        allowScopeSelection={Boolean(saveBotId)}
        defaultScope={saveDraft?.scope ?? "project"}
        defaultProjectIds={saveDraft?.projectId ? [saveDraft.projectId] : []}
        botId={saveBotId}
        projects={projects}
        onSaved={() => {
          bumpBotvisEventVersion();
          setSaveDraft(null);
          setSaveBotId(null);
        }}
      />
    </>
  );
}
