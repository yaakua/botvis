import { useCallback, useMemo, useState, useSyncExternalStore } from "react";
import {
  AlertTriangleIcon,
  DownloadIcon,
  FlaskConicalIcon,
  FolderGit2Icon,
  HammerIcon,
  Loader2Icon,
  PanelRightIcon,
  PencilIcon,
  PinIcon,
  PlayIcon,
  PlusIcon,
  RocketIcon,
  RotateCcwIcon,
  ScrollTextIcon,
  ShieldCheckIcon,
  SquareIcon,
  TerminalIcon,
  Trash2Icon,
  WrenchIcon,
} from "lucide-react";
import {
  scopeProjectRef,
  scopeThreadRef,
  scopedThreadKey,
} from "@t3tools/client-runtime/environment";
import { isScratchProject } from "@t3tools/client-runtime/state/projects";
import {
  AuthOrchestrationOperateScope,
  type EnvironmentId,
  type ThreadId,
} from "@t3tools/contracts";
import { resolveProjectScripts } from "@t3tools/shared/projectScripts";
import type {
  ProjectInstance,
  QuickCommand,
  QuickCommandCategory,
  QuickCommandProposal,
  QuickCommandRun,
  QuickCommandRunStatus,
  SessionBackgroundRun,
} from "@botvis/contracts";

import { deriveThreadPendingBackgroundTasks } from "~/components/ChatView.logic";
import { ThreadDetailsControl } from "~/components/chat/ThreadDetailsControl";
import { ThreadDetailsSection } from "~/components/chat/ThreadDetailsSection";
import {
  THREAD_DETAILS_PANEL_ICON_CLASS,
  THREAD_DETAILS_PANEL_LABEL_CLASS,
} from "~/components/chat/threadDetailsPanelStyles";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "~/components/ui/alert-dialog";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { stackedThreadToast, toastManager } from "~/components/ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { useComposerDraftStore } from "~/composerDraftStore";
import { useEnvironmentSettings } from "~/hooks/useSettings";
import { useT3ProjectFileScripts } from "~/hooks/useT3ProjectFileScripts";
import type {
  ExperimentalWebRightPanelSurfaceProps,
  ExperimentalWebThreadAccessoryProps,
} from "~/product/WebFeature";
import { useRightPanelStore } from "~/rightPanelStore";
import {
  useProject,
  useServerConfigs,
  useQuietThreadProjection,
  useQuietThreadShell,
} from "~/state/entities";
import { readEnvironmentScope } from "~/state/session";
import { threadEnvironment } from "~/state/threads";
import { useOrchestrationCommand } from "~/state/use-orchestration-command";

import type { ResolveQuickCommandProposalInput } from "../api.ts";
import {
  bumpBotvisEventVersion,
  useBotvisApi,
  useBotvisRefreshEffect,
} from "../context/BotvisContext.tsx";
import { useBotvisText } from "../i18n.ts";
import {
  QuickCommandEditorDialog,
  type QuickCommandEditorDraft,
} from "./QuickCommandEditorDialog.tsx";
import { QuickCommandLogViewer } from "./QuickCommandLogViewer.tsx";
import { QuickCommandProposalCard } from "./QuickCommandProposalCard.tsx";
import { BreathingStatusDot } from "./StatusBadges.tsx";
import { SessionBackgroundLogViewer } from "./SessionBackgroundLogViewer.tsx";
import { SessionBackgroundTasksSection } from "./SessionBackgroundTasksSection.tsx";
import {
  clearProjectQuickCommandFocus,
  collectImportableProjectScripts,
  countRunningQuickCommands,
  filterToProjectQuickCommandProposals,
  filterToProjectQuickCommands,
  focusProjectBackgroundTask,
  focusProjectQuickCommand,
  getProjectQuickCommandFocusSnapshot,
  resolveSelectedProjectQuickCommand,
  subscribeProjectQuickCommandFocus,
  type ProjectQuickCommandFocus,
} from "./projectQuickCommands.logic.ts";
import {
  filterQuickCommands,
  getAvailableQuickCommandCategories,
  isClientHighRiskCommand,
} from "./quickCommands.logic.ts";
import {
  buildSessionBackgroundSaveDraft,
  extractProviderSessionBackgroundTasks,
  filterSessionBackgroundTasks,
  managedRunToSessionBackgroundTask,
  mergeSessionBackgroundTasks,
  type SessionBackgroundTaskItem,
} from "./sessionBackgroundTasks.logic.ts";

export { focusProjectBackgroundTask, focusProjectQuickCommand };

const QUICK_COMMANDS_SURFACE_ID = "botvis.quick-commands";
const DETAILS_MAX_VISIBLE_COMMANDS = 5;

const CATEGORY_LABELS: Readonly<Record<QuickCommandCategory, readonly [string, string]>> = {
  dev: ["dev", "开发"],
  test: ["test", "测试"],
  build: ["build", "构建"],
  lint: ["lint", "检查"],
  deploy: ["deploy", "部署"],
  ops: ["ops", "运维"],
  custom: ["custom", "自定义"],
};

export function useFocusedProjectQuickCommand(
  threadKey: string | null,
): ProjectQuickCommandFocus | null {
  const subscribe = useCallback(
    (listener: () => void) => subscribeProjectQuickCommandFocus(threadKey, listener),
    [threadKey],
  );
  const getSnapshot = useCallback(
    () => getProjectQuickCommandFocusSnapshot(threadKey),
    [threadKey],
  );
  return useSyncExternalStore(subscribe, getSnapshot, () => null);
}

function CategoryGlyph({
  category,
  className = "size-3.5 shrink-0 text-muted-foreground",
}: {
  readonly category: QuickCommandCategory;
  readonly className?: string;
}) {
  if (category === "dev") return <PlayIcon className={className} aria-hidden />;
  if (category === "test") return <FlaskConicalIcon className={className} aria-hidden />;
  if (category === "build") return <HammerIcon className={className} aria-hidden />;
  if (category === "lint") return <ShieldCheckIcon className={className} aria-hidden />;
  if (category === "deploy") return <RocketIcon className={className} aria-hidden />;
  if (category === "ops") return <WrenchIcon className={className} aria-hidden />;
  return <TerminalIcon className={className} aria-hidden />;
}

function statusDotClass(status: QuickCommandRunStatus | null): string {
  if (status === "succeeded") return "bg-emerald-600 dark:bg-emerald-500";
  if (status === "failed") return "bg-destructive";
  if (status === "stopped") return "bg-amber-500";
  return "bg-muted-foreground/40";
}

function getRunStatusMeta(
  status: QuickCommandRunStatus | null,
  t: (en: string, zh: string) => string,
): {
  readonly label: string;
  readonly variant: "info" | "success" | "error" | "warning" | "secondary";
} | null {
  if (status === "running") return { label: t("Running", "处理中"), variant: "info" };
  if (status === "succeeded") return { label: t("Passed", "成功"), variant: "success" };
  if (status === "failed") return { label: t("Failed", "失败"), variant: "error" };
  if (status === "stopped") return { label: t("Stopped", "已停止"), variant: "warning" };
  return null;
}

function useActiveProjectWorkspace(
  environmentId: ExperimentalWebRightPanelSurfaceProps["environmentId"],
  projectId: ExperimentalWebRightPanelSurfaceProps["projectId"],
  threadId: ExperimentalWebRightPanelSurfaceProps["threadId"],
) {
  const threadRef = useMemo(
    () => scopeThreadRef(environmentId, threadId),
    [environmentId, threadId],
  );
  const threadKey = useMemo(() => scopedThreadKey(threadRef), [threadRef]);
  const threadShell = useQuietThreadShell(threadRef);
  const effectiveProjectId = projectId ?? threadShell?.projectId ?? null;
  const projectRef = useMemo(
    () => (effectiveProjectId ? scopeProjectRef(environmentId, effectiveProjectId) : null),
    [effectiveProjectId, environmentId],
  );
  const project = useProject(projectRef);
  const serverConfig = useServerConfigs().get(environmentId);
  const isScratch =
    project !== null && isScratchProject(project, serverConfig?.scratchWorkspaceRoot);
  const workspaceRoot = project && !isScratch ? project.workspaceRoot : null;

  return {
    threadRef,
    threadKey,
    project: project && !isScratch ? project : null,
    workspaceRoot,
  };
}

interface ProjectQuickCommandsStateSnapshot {
  readonly scopeKey: string;
  readonly workspaceRoot: string;
  readonly commands: QuickCommand[];
  readonly activeRuns: QuickCommandRun[];
  readonly pendingProposals: QuickCommandProposal[];
  readonly backgroundRuns: SessionBackgroundRun[];
  readonly catalogProjects: ProjectInstance[];
}

function useProjectQuickCommandsState(
  environmentId: EnvironmentId,
  workspaceRoot: string | null,
  threadId: string,
  options?: { readonly includeCatalogProjects?: boolean },
) {
  const api = useBotvisApi(environmentId);
  const includeCatalogProjects = options?.includeCatalogProjects === true;
  const scopeKey = workspaceRoot ? `${String(environmentId)}::${workspaceRoot}` : null;
  const [snapshot, setSnapshot] = useState<ProjectQuickCommandsStateSnapshot | null>(null);

  const loadData = useCallback(async () => {
    if (!workspaceRoot || !scopeKey) return;
    try {
      const [cmdRes, propRes, bgRes, catalogRes] = await Promise.all([
        api.listQuickCommands({ workspaceRoot }).catch(() => null),
        api
          .listQuickCommandProposals({
            threadId,
            workspaceRoot,
            status: "pending",
          })
          .catch(() => null),
        api.listBackgroundRuns({ scope: "project", workspaceRoot }).catch(() => null),
        includeCatalogProjects ? api.searchProjects().catch(() => null) : Promise.resolve(null),
      ]);

      setSnapshot((prev) => {
        const base =
          prev && prev.scopeKey === scopeKey
            ? prev
            : {
                scopeKey,
                workspaceRoot,
                commands: [],
                activeRuns: [],
                pendingProposals: [],
                backgroundRuns: [],
                catalogProjects: [],
              };
        return {
          scopeKey,
          workspaceRoot,
          commands: cmdRes !== null ? filterToProjectQuickCommands(cmdRes.commands) : base.commands,
          activeRuns: cmdRes !== null ? cmdRes.activeRuns : base.activeRuns,
          pendingProposals:
            propRes !== null
              ? filterToProjectQuickCommandProposals(propRes)
              : base.pendingProposals,
          backgroundRuns: bgRes !== null ? bgRes : base.backgroundRuns,
          catalogProjects: catalogRes !== null ? catalogRes : base.catalogProjects,
        };
      });
    } catch {
      // Preserve last known state if the control plane is temporarily unreachable.
    }
  }, [api, includeCatalogProjects, scopeKey, threadId, workspaceRoot]);

  useBotvisRefreshEffect(loadData, environmentId);

  const active = scopeKey && snapshot?.scopeKey === scopeKey ? snapshot : null;

  return {
    commands: active?.commands ?? [],
    activeRuns: active?.activeRuns ?? [],
    pendingProposals: active?.pendingProposals ?? [],
    backgroundRuns: active?.backgroundRuns ?? [],
    catalogProjects: active?.catalogProjects ?? [],
    loaded: active !== null,
    reload: loadData,
  };
}

function useProjectSessionBackgroundTasks(input: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly projectId: string | null;
  readonly projectName: string | null;
  readonly workspaceRoot: string | null;
  readonly managedRuns: ReadonlyArray<SessionBackgroundRun>;
  readonly reload: () => Promise<void>;
  readonly onError?: ((message: string) => void) | undefined;
}) {
  const api = useBotvisApi(input.environmentId);
  const t = useBotvisText();
  const threadProjection = useQuietThreadProjection(
    scopeThreadRef(input.environmentId, input.threadId),
  )?.projection;
  const interruptThreadTurn = useOrchestrationCommand(threadEnvironment.interruptTurn, {
    reportFailure: false,
  });
  const [busyBackgroundTaskId, setBusyBackgroundTaskId] = useState<string | null>(null);

  const providerTasks = useMemo(() => {
    if (!threadProjection || !input.workspaceRoot) return [];
    const pendingTasks = deriveThreadPendingBackgroundTasks(threadProjection);
    return extractProviderSessionBackgroundTasks({
      environmentId: input.environmentId,
      threadId: input.threadId,
      pendingTasks,
      turnItems: threadProjection.turnItems,
      projectId: input.projectId,
      projectName: input.projectName,
      cwd: input.workspaceRoot,
    });
  }, [
    input.environmentId,
    input.projectId,
    input.projectName,
    input.threadId,
    input.workspaceRoot,
    threadProjection,
  ]);

  const sessionBackgroundTasks = useMemo(
    () =>
      input.workspaceRoot ? mergeSessionBackgroundTasks(input.managedRuns, providerTasks) : [],
    [input.managedRuns, input.workspaceRoot, providerTasks],
  );

  const stopBackgroundTask = useCallback(
    async (task: SessionBackgroundTaskItem) => {
      setBusyBackgroundTaskId(task.id);
      try {
        if (task.kind === "managed") {
          await api.stopBackgroundRun(task.runId);
        } else if (readEnvironmentScope(task.environmentId, AuthOrchestrationOperateScope)) {
          await interruptThreadTurn({
            environmentId: task.environmentId,
            input: { threadId: task.sourceThreadId },
          });
        }
        bumpBotvisEventVersion();
        await input.reload();
      } catch (err) {
        input.onError?.(
          err instanceof Error
            ? err.message
            : t("Failed to stop background task", "停止后台任务失败"),
        );
      } finally {
        setBusyBackgroundTaskId(null);
      }
    },
    [api, input, interruptThreadTurn, t],
  );

  const restartBackgroundTask = useCallback(
    async (task: SessionBackgroundTaskItem): Promise<SessionBackgroundTaskItem | null> => {
      setBusyBackgroundTaskId(task.id);
      try {
        let nextTask: SessionBackgroundTaskItem | null = null;
        if (task.kind === "managed") {
          const restarted = await api.restartBackgroundRun(task.runId, "project_ui");
          nextTask = managedRunToSessionBackgroundTask(restarted);
        } else {
          if (readEnvironmentScope(task.environmentId, AuthOrchestrationOperateScope)) {
            await interruptThreadTurn({
              environmentId: task.environmentId,
              input: { threadId: task.sourceThreadId },
            });
          }
          if (task.command && input.workspaceRoot) {
            const started = await api.startBackgroundRun({
              label: task.label,
              scope: "project",
              projectId: task.projectId ?? input.projectId,
              workspaceRoot: input.workspaceRoot,
              threadId: task.sourceThreadId,
              command: task.command,
              cwd: task.cwd,
              triggeredBy: "project_ui",
            });
            nextTask = managedRunToSessionBackgroundTask(started);
          }
        }
        bumpBotvisEventVersion();
        await input.reload();
        return nextTask;
      } catch (err) {
        input.onError?.(
          err instanceof Error
            ? err.message
            : t("Failed to restart background task", "重启后台任务失败"),
        );
        return null;
      } finally {
        setBusyBackgroundTaskId(null);
      }
    },
    [api, input, interruptThreadTurn, t],
  );

  return {
    sessionBackgroundTasks,
    busyBackgroundTaskId,
    stopBackgroundTask,
    restartBackgroundTask,
  };
}

function QuickCommandRunConfirmDialog({
  command,
  onOpenChange,
  onConfirm,
}: {
  readonly command: QuickCommand | null;
  readonly onOpenChange: (open: boolean) => void;
  readonly onConfirm: (command: QuickCommand) => void;
}) {
  const t = useBotvisText();
  const isHighRisk = command !== null && isClientHighRiskCommand(command.command);

  return (
    <AlertDialog open={command !== null} onOpenChange={onOpenChange}>
      <AlertDialogPopup>
        <AlertDialogHeader>
          <AlertDialogTitle>
            <span className="inline-flex items-center gap-2">
              <AlertTriangleIcon className="size-4 text-warning-foreground" />
              {t("Confirm Quick Command Run", "确认执行快捷命令")}
            </span>
          </AlertDialogTitle>
          <AlertDialogDescription>
            {isHighRisk
              ? t(
                  "This command matches a high-risk pattern. Review the command before executing.",
                  "该命令包含高风险操作模式，请在执行前确认。",
                )
              : t(
                  "This command requires confirmation before execution.",
                  "该命令已设置运行前确认，是否继续执行？",
                )}
          </AlertDialogDescription>
        </AlertDialogHeader>
        {command ? (
          <div className="space-y-1.5 px-6 pb-4 text-xs">
            <div className="font-medium text-foreground">{command.name}</div>
            <code className="block rounded border border-border bg-muted px-2.5 py-1.5 font-mono text-[11px] text-foreground">
              {command.command}
            </code>
            {command.cwd ? (
              <div className="font-mono text-[11px] text-muted-foreground">cwd: {command.cwd}</div>
            ) : null}
          </div>
        ) : null}
        <AlertDialogFooter>
          <AlertDialogClose render={<Button variant="outline" size="sm" />}>
            {t("Cancel", "取消")}
          </AlertDialogClose>
          <Button
            type="button"
            size="sm"
            variant={isHighRisk ? "destructive" : "default"}
            onClick={() => {
              if (!command) return;
              onConfirm(command);
            }}
          >
            {t("Run Command", "确认运行")}
          </Button>
        </AlertDialogFooter>
      </AlertDialogPopup>
    </AlertDialog>
  );
}

export function ProjectQuickCommandsSurface(props: ExperimentalWebRightPanelSurfaceProps) {
  const api = useBotvisApi(props.environmentId);
  const t = useBotvisText();
  const { threadRef, threadKey, project, workspaceRoot } = useActiveProjectWorkspace(
    props.environmentId,
    props.projectId,
    props.threadId,
  );
  const { commands, activeRuns, pendingProposals, backgroundRuns, catalogProjects, reload } =
    useProjectQuickCommandsState(props.environmentId, workspaceRoot, props.threadId, {
      includeCatalogProjects: true,
    });
  const focused = useFocusedProjectQuickCommand(threadKey);

  const environmentSettings = useEnvironmentSettings(props.environmentId);
  const fileScripts = useT3ProjectFileScripts(props.environmentId, workspaceRoot);

  const [query, setQuery] = useState("");
  const [categoryFilter, setCategoryFilter] = useState<QuickCommandCategory | "all">("all");
  const [runningOnly, setRunningOnly] = useState(false);

  const [editorOpen, setEditorOpen] = useState(false);
  const [editingCommand, setEditingCommand] = useState<QuickCommand | null>(null);
  const [saveDraft, setSaveDraft] = useState<QuickCommandEditorDraft | null>(null);
  const [confirmRunCommand, setConfirmRunCommand] = useState<QuickCommand | null>(null);
  const [confirmDeleteCommand, setConfirmDeleteCommand] = useState<QuickCommand | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const {
    sessionBackgroundTasks,
    busyBackgroundTaskId,
    stopBackgroundTask,
    restartBackgroundTask,
  } = useProjectSessionBackgroundTasks({
    environmentId: props.environmentId,
    threadId: props.threadId,
    projectId: project?.id ?? null,
    projectName: project?.title ?? null,
    workspaceRoot,
    managedRuns: backgroundRuns,
    reload,
    onError: setActionError,
  });

  const projectScripts = useMemo(
    () => (project ? resolveProjectScripts(environmentSettings, project) : []),
    [environmentSettings, project],
  );

  const importableScripts = useMemo(
    () =>
      workspaceRoot
        ? collectImportableProjectScripts({
            projectScripts,
            fileScripts,
            existingCommands: commands,
          })
        : [],
    [commands, fileScripts, projectScripts, workspaceRoot],
  );

  const projectsById = useMemo(
    () => new Map(catalogProjects.map((proj) => [proj.id, proj])),
    [catalogProjects],
  );

  const commandsById = useMemo(() => new Map(commands.map((cmd) => [cmd.id, cmd])), [commands]);

  const activeRunsByCommandId = useMemo(() => {
    const map = new Map<string, QuickCommandRun>();
    for (const run of activeRuns) {
      if (run.status === "running") {
        map.set(run.commandId, run);
      }
    }
    return map;
  }, [activeRuns]);

  const activeRunCommandIds = useMemo(
    () => new Set(activeRunsByCommandId.keys()),
    [activeRunsByCommandId],
  );

  const savedRunningCount = useMemo(
    () => countRunningQuickCommands(commands, activeRuns),
    [activeRuns, commands],
  );
  const runningCount = savedRunningCount + sessionBackgroundTasks.length;

  const filteredBackgroundTasks = useMemo(
    () => filterSessionBackgroundTasks(sessionBackgroundTasks, { query }),
    [query, sessionBackgroundTasks],
  );

  const availableCategories = useMemo(
    () => getAvailableQuickCommandCategories(commands),
    [commands],
  );

  const effectiveCategoryFilter =
    categoryFilter !== "all" && availableCategories.includes(categoryFilter)
      ? categoryFilter
      : "all";

  const filteredCommands = useMemo(
    () =>
      filterQuickCommands(commands, {
        query,
        scopeFilter: "all",
        categoryFilter: effectiveCategoryFilter,
        runningOnly,
        activeRunCommandIds,
        projectsById,
      }),
    [activeRunCommandIds, commands, effectiveCategoryFilter, projectsById, query, runningOnly],
  );

  const focusedBackgroundTask = useMemo(() => {
    if (focused?.kind !== "background" || !focused.backgroundTaskId) return null;
    return (
      sessionBackgroundTasks.find((task) => task.id === focused.backgroundTaskId) ??
      focused.backgroundTask ??
      null
    );
  }, [focused, sessionBackgroundTasks]);

  const selected = useMemo(
    () =>
      resolveSelectedProjectQuickCommand({
        commands,
        activeRuns,
        focused,
      }),
    [activeRuns, commands, focused],
  );

  const executeRun = async (command: QuickCommand) => {
    setBusyKey(`run:${command.id}`);
    setActionError(null);
    try {
      const res = await api.runQuickCommand(command.id, { triggeredBy: "project_ui" });
      bumpBotvisEventVersion();
      await reload();
      focusProjectQuickCommand(threadKey, { commandId: command.id, runId: res.run.id });
    } catch (err) {
      setActionError(err instanceof Error ? err.message : t("Failed to run command", "运行失败"));
    } finally {
      setBusyKey(null);
    }
  };

  const handleRunClick = (command: QuickCommand) => {
    if (command.confirmBeforeRun || isClientHighRiskCommand(command.command)) {
      setConfirmRunCommand(command);
      return;
    }
    void executeRun(command);
  };

  const handleStopClick = async (command: QuickCommand, run: QuickCommandRun) => {
    setBusyKey(`stop:${command.id}`);
    setActionError(null);
    try {
      await api.stopQuickCommandRun(run.id);
      bumpBotvisEventVersion();
      await reload();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : t("Failed to stop command", "停止失败"));
    } finally {
      setBusyKey(null);
    }
  };

  const handleTogglePin = async (command: QuickCommand) => {
    setBusyKey(`pin:${command.id}`);
    setActionError(null);
    try {
      await api.updateQuickCommand(command.id, { pinned: !command.pinned });
      bumpBotvisEventVersion();
      await reload();
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : t("Failed to update pin", "更新置顶失败"),
      );
    } finally {
      setBusyKey(null);
    }
  };

  const handleConfirmDelete = async () => {
    if (!confirmDeleteCommand) return;
    const target = confirmDeleteCommand;
    setConfirmDeleteCommand(null);
    setBusyKey(`delete:${target.id}`);
    setActionError(null);
    try {
      await api.deleteQuickCommand(target.id);
      if (focused?.commandId === target.id) {
        clearProjectQuickCommandFocus(threadKey);
      }
      bumpBotvisEventVersion();
      await reload();
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : t("Failed to delete command", "删除失败"),
      );
    } finally {
      setBusyKey(null);
    }
  };

  const handleResolveProposal = async (
    proposal: QuickCommandProposal,
    input: ResolveQuickCommandProposalInput,
  ) => {
    setBusyKey(`proposal:${proposal.id}`);
    setActionError(null);
    try {
      const res = await api.resolveQuickCommandProposal(proposal.id, input);
      bumpBotvisEventVersion();
      await reload();
      if (res.commands[0]) {
        focusProjectQuickCommand(threadKey, { commandId: res.commands[0].id });
      }
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : t("Failed to resolve proposal", "处理建议失败"),
      );
    } finally {
      setBusyKey(null);
    }
  };

  const handleImportProjectScripts = async () => {
    if (!workspaceRoot || importableScripts.length === 0) return;
    setBusyKey("import");
    setActionError(null);
    try {
      const created: QuickCommand[] = [];
      for (const script of importableScripts) {
        const item = await api.createQuickCommand({
          scope: "project",
          workspaceRoot,
          name: script.name,
          command: script.command,
          category: script.category,
          longRunning: script.longRunning,
          confirmBeforeRun: script.confirmBeforeRun,
          source: "imported_t3_json",
          sourceThreadId: props.threadId,
        });
        created.push(item);
      }
      bumpBotvisEventVersion();
      await reload();
      if (!selected.command && created[0]) {
        focusProjectQuickCommand(threadKey, { commandId: created[0].id });
      }
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : t("Failed to import project scripts", "导入脚本失败"),
      );
    } finally {
      setBusyKey(null);
    }
  };

  const handleSendToAi = (prompt: string) => {
    useComposerDraftStore.getState().setPrompt(threadRef, prompt);
    toastManager.add(
      stackedThreadToast({
        type: "success",
        title: t("Debug prompt added to chat input", "已将排查提示词填入对话输入框"),
        description: t(
          "Review the prompt in the composer and send it when ready.",
          "请在下方输入框确认内容后发送给 AI 分析。",
        ),
        data: { threadRef },
      }),
    );
  };

  if (!workspaceRoot) {
    return (
      <div
        className="flex h-full flex-col items-center justify-center gap-2 p-6 text-center text-xs text-muted-foreground"
        data-botvis-project-quick-commands-empty=""
      >
        <FolderGit2Icon className="size-6 opacity-50" aria-hidden />
        <div className="font-medium text-foreground">
          {t("Quick commands require an active project folder", "快捷命令需要绑定有效项目目录")}
        </div>
        <div className="max-w-xs leading-relaxed">
          {t(
            "Open or attach a project workspace to create, import, and run project quick commands.",
            "打开或关联具体项目文件夹后，即可在此管理项目快捷命令并查看实时日志。",
          )}
        </div>
      </div>
    );
  }

  return (
    <div
      className="flex min-h-0 flex-1 flex-col bg-background text-xs"
      data-botvis-project-quick-commands=""
    >
      {/* Top Pane: Header, Filters, Pending AI Proposals, Project Commands */}
      <div className="flex max-h-[48%] min-h-0 shrink-0 flex-col border-b border-border">
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border/70 px-3 py-2">
          <div className="flex min-w-0 items-center gap-1.5">
            <TerminalIcon className="size-3.5 shrink-0 text-primary" aria-hidden />
            <span className="truncate font-semibold text-foreground">
              {t("Quick Commands", "快捷命令")}
            </span>
            {project?.title ? (
              <Badge variant="secondary" size="sm">
                <span className="max-w-28 truncate">{project.title}</span>
              </Badge>
            ) : null}
            <span className="rounded bg-muted px-1 font-mono text-[10px] tabular-nums text-muted-foreground">
              {commands.length}
            </span>
            {runningCount > 0 ? (
              <Badge variant="info" size="sm">
                <Loader2Icon className="size-2.5 animate-spin" />
                {runningCount}
              </Badge>
            ) : null}
          </div>

          <div className="flex items-center gap-1.5">
            {importableScripts.length > 0 ? (
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={busyKey === "import"}
                onClick={() => void handleImportProjectScripts()}
              >
                <DownloadIcon className="size-3" />
                <span>{t("Import project scripts", "导入项目脚本")}</span>
                <Badge variant="secondary" size="sm">
                  {importableScripts.length}
                </Badge>
              </Button>
            ) : null}
            <Button
              type="button"
              size="xs"
              variant="default"
              onClick={() => {
                setEditingCommand(null);
                setSaveDraft(null);
                setEditorOpen(true);
              }}
            >
              <PlusIcon className="size-3" />
              {t("Add", "新建")}
            </Button>
          </div>
        </div>

        {/* Search & Filter Bar */}
        <div className="shrink-0 space-y-1.5 border-b border-border/60 px-3 py-2">
          <Input
            size="compact"
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t("Search project commands...", "搜索当前项目快捷命令...")}
          />

          {commands.length > 0 || sessionBackgroundTasks.length > 0 ? (
            <div className="flex flex-wrap items-center gap-1">
              <button
                type="button"
                onClick={() => {
                  setCategoryFilter("all");
                  setRunningOnly(false);
                }}
                className={`rounded-md border px-1.5 py-0.5 text-[10.5px] transition-colors ${
                  effectiveCategoryFilter === "all" && !runningOnly
                    ? "border-primary/45 bg-primary/10 font-medium text-foreground"
                    : "border-border/70 bg-background/60 text-muted-foreground hover:text-foreground"
                }`}
              >
                {t("All", "全部")}
              </button>
              <button
                type="button"
                onClick={() => setRunningOnly((prev) => !prev)}
                className={`inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[10.5px] transition-colors ${
                  runningOnly
                    ? "border-primary/45 bg-primary/10 font-medium text-foreground"
                    : "border-border/70 bg-background/60 text-muted-foreground hover:text-foreground"
                }`}
              >
                {runningCount > 0 ? (
                  <BreathingStatusDot
                    className="size-1.5"
                    dotClassName="bg-sky-500"
                    haloClassName="bg-sky-500/45"
                  />
                ) : null}
                <span>{t("Running", "处理中")}</span>
                {runningCount > 0 ? (
                  <span className="font-mono text-[10px] tabular-nums">{runningCount}</span>
                ) : null}
              </button>
              {availableCategories.map((cat) => {
                const active = effectiveCategoryFilter === cat;
                return (
                  <button
                    key={cat}
                    type="button"
                    onClick={() => setCategoryFilter((prev) => (prev === cat ? "all" : cat))}
                    className={`rounded-md border px-1.5 py-0.5 text-[10.5px] transition-colors ${
                      active
                        ? "border-primary/45 bg-primary/10 font-medium text-foreground"
                        : "border-border/70 bg-background/60 text-muted-foreground hover:text-foreground"
                    }`}
                  >
                    {t(CATEGORY_LABELS[cat][0], CATEGORY_LABELS[cat][1])}
                  </button>
                );
              })}
            </div>
          ) : null}
        </div>

        {/* Scrollable Proposals & Project Commands List */}
        <div className="min-h-0 flex-1 space-y-2.5 overflow-y-auto px-3 py-2">
          {actionError ? (
            <div className="rounded-lg border border-destructive/40 bg-destructive/10 px-2.5 py-1.5 text-[11px] text-destructive-foreground">
              {actionError}
            </div>
          ) : null}

          {filteredBackgroundTasks.length > 0 ? (
            <SessionBackgroundTasksSection
              tasks={filteredBackgroundTasks}
              projectsById={projectsById}
              compact
              busyTaskId={busyBackgroundTaskId}
              focusedTaskId={focusedBackgroundTask?.id ?? null}
              onOpenLogs={(task) => focusProjectBackgroundTask(threadKey, task.id, task)}
              onStopTask={async (task) => {
                if (focusedBackgroundTask?.id === task.id) {
                  focusProjectBackgroundTask(threadKey, task.id, task);
                }
                await stopBackgroundTask(task);
              }}
              onRestartTask={async (task) => {
                const nextTask = await restartBackgroundTask(task);
                if (nextTask) {
                  focusProjectBackgroundTask(threadKey, nextTask.id, nextTask);
                }
              }}
              onSaveAsQuickCommand={(task) => {
                setEditingCommand(null);
                setSaveDraft(buildSessionBackgroundSaveDraft(task));
                setEditorOpen(true);
              }}
            />
          ) : null}

          {pendingProposals.length > 0 ? (
            <div className="space-y-1.5" data-botvis-project-quick-command-proposals="">
              <div className="text-[10.5px] font-medium text-warning-foreground">
                {t(
                  `Pending AI Suggestions (${pendingProposals.length})`,
                  `待确认的 AI 建议 (${pendingProposals.length})`,
                )}
              </div>
              {pendingProposals.map((proposal) => (
                <QuickCommandProposalCard
                  key={proposal.id}
                  proposal={proposal}
                  projects={catalogProjects}
                  projectsById={projectsById}
                  commandsById={commandsById}
                  allowProjectSwitch={false}
                  compact
                  busy={busyKey === `proposal:${proposal.id}`}
                  onResolve={handleResolveProposal}
                  onViewCommand={(cmdId) =>
                    focusProjectQuickCommand(threadKey, { commandId: cmdId })
                  }
                  onRunCommand={(cmdId) => {
                    const cmd = commandsById.get(cmdId);
                    if (cmd) handleRunClick(cmd);
                  }}
                />
              ))}
            </div>
          ) : null}

          {filteredCommands.length === 0 && filteredBackgroundTasks.length === 0 ? (
            <div className="space-y-2 rounded-lg border border-dashed border-border/80 px-3 py-4 text-center text-xs text-muted-foreground">
              <div>
                {commands.length === 0
                  ? t(
                      "No project quick commands yet. Add one manually, import project scripts, or ask the agent to suggest commands.",
                      "当前项目暂无快捷命令。可点击「新建」手动添加、导入项目脚本，或让 Agent 生成建议。",
                    )
                  : t("No quick commands match this filter.", "当前筛选条件下没有匹配的命令。")}
              </div>
              {commands.length > 0 &&
              (query || effectiveCategoryFilter !== "all" || runningOnly) ? (
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  onClick={() => {
                    setQuery("");
                    setCategoryFilter("all");
                    setRunningOnly(false);
                  }}
                >
                  {t("Reset filters", "重置筛选")}
                </Button>
              ) : null}
            </div>
          ) : (
            <div className="space-y-1.5">
              {filteredCommands.map((cmd) => {
                const activeRun = activeRunsByCommandId.get(cmd.id) ?? null;
                const displayStatus: QuickCommandRunStatus | null = activeRun
                  ? activeRun.status
                  : cmd.lastRunStatus;
                const statusMeta = getRunStatusMeta(displayStatus, t);
                const isSelected = !focusedBackgroundTask && selected.command?.id === cmd.id;
                const isHighRisk = cmd.confirmBeforeRun || isClientHighRiskCommand(cmd.command);
                const isBusy =
                  busyKey === `run:${cmd.id}` ||
                  busyKey === `stop:${cmd.id}` ||
                  busyKey === `delete:${cmd.id}`;

                return (
                  <div
                    key={cmd.id}
                    data-botvis-project-quick-command-id={cmd.id}
                    className={`rounded-lg border p-2 transition-colors ${
                      isSelected
                        ? "border-primary/50 bg-primary/5"
                        : "border-border/75 bg-card/60 hover:border-border"
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <button
                        type="button"
                        onClick={() =>
                          focusProjectQuickCommand(threadKey, {
                            commandId: cmd.id,
                            runId: activeRun?.id ?? cmd.lastRunId ?? null,
                          })
                        }
                        className="flex min-w-0 flex-1 flex-col gap-1 text-left"
                      >
                        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                          {displayStatus === "running" ? (
                            <BreathingStatusDot
                              className="size-1.5"
                              dotClassName="bg-sky-500"
                              haloClassName="bg-sky-500/45"
                            />
                          ) : (
                            <span
                              className={`size-1.5 shrink-0 rounded-full ${statusDotClass(displayStatus)}`}
                              aria-hidden="true"
                            />
                          )}
                          <CategoryGlyph category={cmd.category} />
                          {cmd.pinned ? (
                            <PinIcon className="size-3 shrink-0 text-primary" aria-hidden />
                          ) : null}
                          <span className="truncate font-medium text-foreground">{cmd.name}</span>
                          {statusMeta ? (
                            <Badge variant={statusMeta.variant} size="sm">
                              {statusMeta.label}
                            </Badge>
                          ) : null}
                          {isHighRisk ? (
                            <AlertTriangleIcon
                              className="size-3 shrink-0 text-warning-foreground"
                              aria-label={t("Confirmation required", "运行前需确认")}
                            />
                          ) : null}
                        </div>
                        <code className="block truncate rounded bg-muted/55 px-1.5 py-0.5 font-mono text-[10.5px] text-muted-foreground">
                          {cmd.command}
                        </code>
                        {cmd.cwd && cmd.cwd !== "." ? (
                          <div className="truncate font-mono text-[10px] text-muted-foreground">
                            cwd: {cmd.cwd}
                          </div>
                        ) : null}
                      </button>

                      <div className="flex shrink-0 items-center gap-1">
                        {activeRun ? (
                          <Button
                            type="button"
                            size="micro"
                            variant="destructive-outline"
                            disabled={isBusy}
                            onClick={() => void handleStopClick(cmd, activeRun)}
                          >
                            <SquareIcon className="size-2.5" />
                            {t("Stop", "停止")}
                          </Button>
                        ) : (
                          <Button
                            type="button"
                            size="micro"
                            variant="outline"
                            disabled={isBusy}
                            onClick={() => handleRunClick(cmd)}
                          >
                            <PlayIcon className="size-2.5" />
                            {t("Run", "运行")}
                          </Button>
                        )}
                        <Button
                          type="button"
                          size="icon-micro"
                          variant={isSelected ? "secondary" : "ghost"}
                          aria-label={t("View logs", "查看日志")}
                          onClick={() =>
                            focusProjectQuickCommand(threadKey, {
                              commandId: cmd.id,
                              runId: activeRun?.id ?? cmd.lastRunId ?? null,
                            })
                          }
                        >
                          <ScrollTextIcon className="size-3" />
                        </Button>
                        <Button
                          type="button"
                          size="icon-micro"
                          variant={cmd.pinned ? "secondary" : "ghost"}
                          disabled={busyKey === `pin:${cmd.id}`}
                          aria-label={cmd.pinned ? t("Unpin", "取消置顶") : t("Pin", "置顶")}
                          onClick={() => void handleTogglePin(cmd)}
                        >
                          <PinIcon className="size-2.5" />
                        </Button>
                        <Button
                          type="button"
                          size="icon-micro"
                          variant="ghost"
                          aria-label={t("Edit command", "编辑命令")}
                          onClick={() => {
                            setEditingCommand(cmd);
                            setEditorOpen(true);
                          }}
                        >
                          <PencilIcon className="size-2.5" />
                        </Button>
                        <Button
                          type="button"
                          size="icon-micro"
                          variant="ghost-destructive"
                          disabled={isBusy}
                          aria-label={t("Delete command", "删除命令")}
                          onClick={() => setConfirmDeleteCommand(cmd)}
                        >
                          <Trash2Icon className="size-2.5" />
                        </Button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* Bottom Pane: Live Structured Log Viewer */}
      <div className="flex min-h-0 flex-1 flex-col p-3">
        {focusedBackgroundTask ? (
          <SessionBackgroundLogViewer
            environmentId={props.environmentId}
            key={focusedBackgroundTask.id}
            task={focusedBackgroundTask}
            projectsById={projectsById}
            triggeredBy="project_ui"
            compact
            onStop={async (task) => {
              focusProjectBackgroundTask(threadKey, task.id, task);
              await stopBackgroundTask(task);
            }}
            onRestart={async (task) => {
              const nextTask = await restartBackgroundTask(task);
              if (nextTask) {
                focusProjectBackgroundTask(threadKey, nextTask.id, nextTask);
              }
              return nextTask;
            }}
            onSendToAi={handleSendToAi}
            onSaveAsQuickCommand={(task) => {
              setEditingCommand(null);
              setSaveDraft(buildSessionBackgroundSaveDraft(task));
              setEditorOpen(true);
            }}
            onBackgroundChanged={reload}
          />
        ) : selected.command ? (
          <QuickCommandLogViewer
            environmentId={props.environmentId}
            commandId={selected.command.id}
            initialRunId={selected.initialRunId}
            initialCommand={selected.command}
            projectsById={projectsById}
            triggeredBy="project_ui"
            compact
            onRunUpdated={(run) => {
              focusProjectQuickCommand(threadKey, { commandId: run.commandId, runId: run.id });
              void reload();
            }}
            onSendToAi={handleSendToAi}
          />
        ) : (
          <div className="flex flex-1 flex-col items-center justify-center gap-2 rounded-lg border border-dashed border-border/80 p-6 text-center text-xs text-muted-foreground">
            <ScrollTextIcon className="size-5 opacity-55" aria-hidden />
            <div>
              {t(
                "Select or run a project quick command above to inspect live structured logs.",
                "在上方选择或运行任意快捷命令，即可在此实时查看结构化输出日志。",
              )}
            </div>
          </div>
        )}
      </div>

      <QuickCommandEditorDialog
        environmentId={props.environmentId}
        open={editorOpen}
        onOpenChange={(open) => {
          setEditorOpen(open);
          if (!open) setSaveDraft(null);
        }}
        command={editingCommand}
        initialDraft={saveDraft}
        allowScopeSelection={false}
        defaultScope="project"
        lockedProjectId={editingCommand?.projectId ?? null}
        lockedWorkspaceRoot={workspaceRoot}
        lockedProjectName={project?.title ?? null}
        onSaved={(saved) => {
          setSaveDraft(null);
          void reload();
          focusProjectQuickCommand(threadKey, { commandId: saved.id });
        }}
      />

      <QuickCommandRunConfirmDialog
        command={confirmRunCommand}
        onOpenChange={(open) => {
          if (!open) setConfirmRunCommand(null);
        }}
        onConfirm={(target) => {
          setConfirmRunCommand(null);
          void executeRun(target);
        }}
      />

      <AlertDialog
        open={confirmDeleteCommand !== null}
        onOpenChange={(open) => {
          if (!open) setConfirmDeleteCommand(null);
        }}
      >
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("Delete Quick Command", "删除快捷命令")}</AlertDialogTitle>
            <AlertDialogDescription>
              {confirmDeleteCommand
                ? t(
                    `Delete "${confirmDeleteCommand.name}"? Saved run logs will no longer appear in the quick commands list.`,
                    `确定删除快捷命令「${confirmDeleteCommand.name}」吗？删除后将不再显示在快捷命令列表中。`,
                  )
                : ""}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="outline" size="sm" />}>
              {t("Cancel", "取消")}
            </AlertDialogClose>
            <Button
              type="button"
              size="sm"
              variant="destructive"
              onClick={() => void handleConfirmDelete()}
            >
              {t("Delete", "删除")}
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </div>
  );
}

export function ProjectQuickCommandsHeaderAccessory(props: ExperimentalWebThreadAccessoryProps) {
  const t = useBotvisText();
  const { threadRef, project, workspaceRoot } = useActiveProjectWorkspace(
    props.environmentId,
    null,
    props.threadId,
  );
  const { commands, activeRuns, pendingProposals, backgroundRuns, reload } =
    useProjectQuickCommandsState(props.environmentId, workspaceRoot, props.threadId);
  const { sessionBackgroundTasks } = useProjectSessionBackgroundTasks({
    environmentId: props.environmentId,
    threadId: props.threadId,
    projectId: project?.id ?? null,
    projectName: project?.title ?? null,
    workspaceRoot,
    managedRuns: backgroundRuns,
    reload,
  });

  if (!workspaceRoot) return null;

  const runningCount =
    countRunningQuickCommands(commands, activeRuns) + sessionBackgroundTasks.length;
  const pendingCount = pendingProposals.length;
  const totalCount = commands.length;

  const tooltipText =
    runningCount > 0 && pendingCount > 0
      ? t(
          `Quick Commands (${runningCount} running, ${pendingCount} suggestions)`,
          `快捷命令 (${runningCount} 处理中，${pendingCount} 条待确认)`,
        )
      : runningCount > 0
        ? t(`Quick Commands (${runningCount} running)`, `快捷命令 (${runningCount} 处理中)`)
        : pendingCount > 0
          ? t(
              `Quick Commands (${pendingCount} pending suggestions)`,
              `快捷命令 (${pendingCount} 条待确认建议)`,
            )
          : totalCount > 0
            ? t(`Quick Commands (${totalCount})`, `快捷命令 (${totalCount})`)
            : t("Quick Commands", "快捷命令");

  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            type="button"
            size="xs"
            variant="ghost"
            aria-label={tooltipText}
            data-botvis-quick-commands-header=""
            onClick={() =>
              useRightPanelStore.getState().openFeature(threadRef, QUICK_COMMANDS_SURFACE_ID)
            }
          />
        }
      >
        <TerminalIcon className="size-3.5" aria-hidden />
        {runningCount > 0 ? (
          <span className="inline-flex items-center gap-1 font-mono text-[11px] tabular-nums text-sky-700 dark:text-sky-300">
            <BreathingStatusDot
              className="size-1.5"
              dotClassName="bg-sky-500"
              haloClassName="bg-sky-500/45"
            />
            {runningCount}
          </span>
        ) : totalCount > 0 ? (
          <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
            {totalCount}
          </span>
        ) : null}
        {pendingCount > 0 ? (
          <Badge variant="warning" size="sm">
            {pendingCount}
          </Badge>
        ) : null}
      </TooltipTrigger>
      <TooltipPopup side="bottom">{tooltipText}</TooltipPopup>
    </Tooltip>
  );
}

export function ProjectQuickCommandsDetailsAccessory(props: ExperimentalWebRightPanelSurfaceProps) {
  const api = useBotvisApi(props.environmentId);
  const t = useBotvisText();
  const { threadRef, threadKey, project, workspaceRoot } = useActiveProjectWorkspace(
    props.environmentId,
    props.projectId,
    props.threadId,
  );
  const { commands, activeRuns, pendingProposals, backgroundRuns, reload } =
    useProjectQuickCommandsState(props.environmentId, workspaceRoot, props.threadId);
  const {
    sessionBackgroundTasks,
    busyBackgroundTaskId,
    stopBackgroundTask,
    restartBackgroundTask,
  } = useProjectSessionBackgroundTasks({
    environmentId: props.environmentId,
    threadId: props.threadId,
    projectId: project?.id ?? null,
    projectName: project?.title ?? null,
    workspaceRoot,
    managedRuns: backgroundRuns,
    reload,
    onError: (description) => {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: t("Background task action failed", "后台任务操作失败"),
          description,
          data: { threadRef },
        }),
      );
    },
  });
  const [confirmRunCommand, setConfirmRunCommand] = useState<QuickCommand | null>(null);
  const [busyCommandId, setBusyCommandId] = useState<string | null>(null);

  if (!workspaceRoot) return null;

  const activeRunsByCommandId = new Map<string, QuickCommandRun>();
  for (const run of activeRuns) {
    if (run.status === "running") {
      activeRunsByCommandId.set(run.commandId, run);
    }
  }

  const openQuickCommandsPanel = (commandId?: string, runId?: string | null) => {
    if (commandId) {
      focusProjectQuickCommand(threadKey, { commandId, runId: runId ?? null });
    }
    useRightPanelStore.getState().openFeature(threadRef, QUICK_COMMANDS_SURFACE_ID);
  };

  const openQuickCommandsBackgroundPanel = (task: SessionBackgroundTaskItem) => {
    focusProjectBackgroundTask(threadKey, task.id, task);
    useRightPanelStore.getState().openFeature(threadRef, QUICK_COMMANDS_SURFACE_ID);
  };

  const executeRun = async (command: QuickCommand) => {
    setBusyCommandId(command.id);
    try {
      const res = await api.runQuickCommand(command.id, { triggeredBy: "project_ui" });
      bumpBotvisEventVersion();
      void reload();
      openQuickCommandsPanel(command.id, res.run.id);
    } catch (err) {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: t("Could not run quick command", "无法运行快捷命令"),
          description: err instanceof Error ? err.message : String(err),
          data: { threadRef },
        }),
      );
    } finally {
      setBusyCommandId(null);
    }
  };

  const handleRunClick = (command: QuickCommand) => {
    if (command.confirmBeforeRun || isClientHighRiskCommand(command.command)) {
      setConfirmRunCommand(command);
      return;
    }
    void executeRun(command);
  };

  const handleStopClick = async (command: QuickCommand, run: QuickCommandRun) => {
    setBusyCommandId(command.id);
    try {
      await api.stopQuickCommandRun(run.id);
      bumpBotvisEventVersion();
      await reload();
    } catch (err) {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: t("Could not stop quick command", "无法停止快捷命令"),
          description: err instanceof Error ? err.message : String(err),
          data: { threadRef },
        }),
      );
    } finally {
      setBusyCommandId(null);
    }
  };

  const hasEntries =
    commands.length > 0 || pendingProposals.length > 0 || sessionBackgroundTasks.length > 0;
  const visibleCommands = commands.slice(0, DETAILS_MAX_VISIBLE_COMMANDS);
  const hiddenCount = Math.max(0, commands.length - visibleCommands.length);

  return (
    <>
      <ThreadDetailsSection
        headingId="thread-details-quick-commands-heading"
        title={t("Quick Commands", "快捷命令")}
        showHeading={hasEntries}
        actions={
          hasEntries ? (
            <Tooltip>
              <TooltipTrigger
                render={
                  <ThreadDetailsControl
                    size="icon-xs"
                    variant="ghost"
                    part="icon"
                    aria-label={t("Open Quick Commands panel", "打开快捷命令面板")}
                    onClick={() => openQuickCommandsPanel()}
                  />
                }
              >
                <PanelRightIcon aria-hidden className="size-3.5" />
              </TooltipTrigger>
              <TooltipPopup side="left">
                {t("Open Quick Commands panel", "打开快捷命令面板")}
              </TooltipPopup>
            </Tooltip>
          ) : undefined
        }
      >
        <div className="flex flex-col" data-botvis-thread-details-quick-commands="">
          {sessionBackgroundTasks.length > 0 ? (
            <div className="mb-1 space-y-0.5 rounded-md border border-dashed border-primary/35 bg-primary/[0.04] p-1">
              <div className="flex items-center justify-between px-1 py-0.5">
                <span className="text-[10.5px] font-medium text-foreground">
                  {t("Session Temp", "会话临时后台")}
                </span>
                <Badge variant="info" size="sm">
                  {sessionBackgroundTasks.length}
                </Badge>
              </div>
              <ul className="m-0 list-none p-0">
                {sessionBackgroundTasks.map((task) => {
                  const isBusy = busyBackgroundTaskId === task.id;
                  return (
                    <li key={task.id} className="group relative flex items-center rounded-md">
                      <ThreadDetailsControl
                        size="sm"
                        variant="ghost"
                        part="row"
                        onClick={() => openQuickCommandsBackgroundPanel(task)}
                      >
                        <BreathingStatusDot
                          className="size-1.5"
                          dotClassName="bg-sky-500"
                          haloClassName="bg-sky-500/45"
                        />
                        <span
                          className={`min-w-0 flex-1 truncate pe-14 ${THREAD_DETAILS_PANEL_LABEL_CLASS}`}
                        >
                          {task.label}
                        </span>
                      </ThreadDetailsControl>

                      <div className="absolute right-1 top-1/2 flex -translate-y-1/2 items-center gap-0.5">
                        <Tooltip>
                          <TooltipTrigger
                            render={
                              <ThreadDetailsControl
                                size="icon-xs"
                                variant="ghost"
                                part="icon"
                                aria-label={t(`Restart ${task.label}`, `重启 ${task.label}`)}
                                disabled={isBusy}
                                onClick={() => {
                                  void restartBackgroundTask(task).then((nextTask) => {
                                    if (nextTask) openQuickCommandsBackgroundPanel(nextTask);
                                  });
                                }}
                              />
                            }
                          >
                            <RotateCcwIcon aria-hidden className="size-3" />
                          </TooltipTrigger>
                          <TooltipPopup side="left">{t("Restart", "重启")}</TooltipPopup>
                        </Tooltip>

                        <Tooltip>
                          <TooltipTrigger
                            render={
                              <ThreadDetailsControl
                                size="icon-xs"
                                variant="ghost"
                                part="icon"
                                tone="destructive"
                                aria-label={t(`Stop ${task.label}`, `停止 ${task.label}`)}
                                disabled={isBusy}
                                onClick={() => void stopBackgroundTask(task)}
                              />
                            }
                          >
                            <SquareIcon aria-hidden className="size-3 fill-current" />
                          </TooltipTrigger>
                          <TooltipPopup side="left">
                            {t("Stop background task", "停止后台任务")}
                          </TooltipPopup>
                        </Tooltip>
                      </div>
                    </li>
                  );
                })}
              </ul>
            </div>
          ) : null}

          {pendingProposals.length > 0 ? (
            <ThreadDetailsControl
              size="sm"
              variant="ghost"
              part="row"
              tone="primary"
              onClick={() => openQuickCommandsPanel()}
            >
              <TerminalIcon aria-hidden className={THREAD_DETAILS_PANEL_ICON_CLASS} />
              <span className={`min-w-0 flex-1 truncate ${THREAD_DETAILS_PANEL_LABEL_CLASS}`}>
                {t("Review suggested commands", "查看待确认快捷命令")}
              </span>
              <Badge variant="warning" size="sm">
                {pendingProposals.length}
              </Badge>
            </ThreadDetailsControl>
          ) : null}

          {visibleCommands.length > 0 ? (
            <ul className="m-0 list-none p-0">
              {visibleCommands.map((cmd) => {
                const activeRun = activeRunsByCommandId.get(cmd.id) ?? null;
                const displayStatus = activeRun ? activeRun.status : cmd.lastRunStatus;
                const isRunning = activeRun !== null;
                const isBusy = busyCommandId === cmd.id;

                return (
                  <li key={cmd.id} className="group relative flex items-center rounded-lg">
                    <ThreadDetailsControl
                      size="sm"
                      variant="ghost"
                      part="row"
                      onClick={() =>
                        openQuickCommandsPanel(cmd.id, activeRun?.id ?? cmd.lastRunId ?? null)
                      }
                    >
                      {displayStatus === "running" ? (
                        <BreathingStatusDot
                          className="size-1.5"
                          dotClassName="bg-sky-500"
                          haloClassName="bg-sky-500/45"
                        />
                      ) : (
                        <span
                          className={`size-1.5 shrink-0 rounded-full ${statusDotClass(displayStatus)}`}
                          aria-hidden="true"
                        />
                      )}
                      <span
                        className={`min-w-0 flex-1 truncate pe-12 ${THREAD_DETAILS_PANEL_LABEL_CLASS}`}
                      >
                        {cmd.name}
                      </span>
                    </ThreadDetailsControl>

                    <div
                      className={`absolute right-1 top-1/2 flex -translate-y-1/2 items-center gap-0.5 ${
                        isRunning
                          ? ""
                          : "pointer-events-none opacity-0 group-hover:pointer-events-auto group-hover:opacity-100 group-focus-within:pointer-events-auto group-focus-within:opacity-100 pointer-coarse:pointer-events-auto pointer-coarse:opacity-100 [@media(hover:none)]:pointer-events-auto [@media(hover:none)]:opacity-100"
                      }`}
                    >
                      <Tooltip>
                        <TooltipTrigger
                          render={
                            <ThreadDetailsControl
                              size="icon-xs"
                              variant="ghost"
                              part="icon"
                              tone={isRunning ? "destructive" : "default"}
                              aria-label={
                                isRunning
                                  ? t(`Stop ${cmd.name}`, `停止 ${cmd.name}`)
                                  : t(`Run ${cmd.name}`, `运行 ${cmd.name}`)
                              }
                              disabled={isBusy}
                              onClick={() =>
                                isRunning
                                  ? void handleStopClick(cmd, activeRun)
                                  : handleRunClick(cmd)
                              }
                            />
                          }
                        >
                          {isRunning ? (
                            <SquareIcon aria-hidden className="size-3 fill-current" />
                          ) : (
                            <PlayIcon aria-hidden className="size-3" />
                          )}
                        </TooltipTrigger>
                        <TooltipPopup side="left">
                          {isRunning ? t("Stop command", "停止命令") : t("Run command", "运行命令")}
                        </TooltipPopup>
                      </Tooltip>

                      <Tooltip>
                        <TooltipTrigger
                          render={
                            <ThreadDetailsControl
                              size="icon-xs"
                              variant="ghost"
                              part="icon"
                              aria-label={t(`View logs for ${cmd.name}`, `查看 ${cmd.name} 日志`)}
                              onClick={() =>
                                openQuickCommandsPanel(
                                  cmd.id,
                                  activeRun?.id ?? cmd.lastRunId ?? null,
                                )
                              }
                            />
                          }
                        >
                          <ScrollTextIcon aria-hidden className="size-3" />
                        </TooltipTrigger>
                        <TooltipPopup side="left">{t("View logs", "查看日志")}</TooltipPopup>
                      </Tooltip>
                    </div>
                  </li>
                );
              })}
            </ul>
          ) : !hasEntries ? (
            <ThreadDetailsControl
              size="xs"
              variant="ghost"
              part="row"
              onClick={() => openQuickCommandsPanel()}
            >
              <TerminalIcon aria-hidden className={THREAD_DETAILS_PANEL_ICON_CLASS} />
              <span className={`min-w-0 flex-1 truncate ${THREAD_DETAILS_PANEL_LABEL_CLASS}`}>
                {t("Quick Commands", "快捷命令")}
              </span>
              <PlusIcon aria-hidden className={THREAD_DETAILS_PANEL_ICON_CLASS} />
            </ThreadDetailsControl>
          ) : null}

          {hiddenCount > 0 ? (
            <ThreadDetailsControl
              size="xs"
              variant="ghost"
              part="row"
              tone="muted"
              onClick={() => openQuickCommandsPanel()}
            >
              <PanelRightIcon aria-hidden className={THREAD_DETAILS_PANEL_ICON_CLASS} />
              <span className={THREAD_DETAILS_PANEL_LABEL_CLASS}>
                {t(`View all ${commands.length} commands`, `查看全部 ${commands.length} 条命令`)}
              </span>
            </ThreadDetailsControl>
          ) : null}
        </div>
      </ThreadDetailsSection>

      <QuickCommandRunConfirmDialog
        command={confirmRunCommand}
        onOpenChange={(open) => {
          if (!open) setConfirmRunCommand(null);
        }}
        onConfirm={(target) => {
          setConfirmRunCommand(null);
          void executeRun(target);
        }}
      />
    </>
  );
}
