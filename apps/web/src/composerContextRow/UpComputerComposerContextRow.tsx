import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { isScratchProject } from "@t3tools/client-runtime/state/projects";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { CheckIcon, ChevronDownIcon, FolderIcon, FolderPlusIcon } from "lucide-react";
import { type Ref, memo, useImperativeHandle, useRef, useState } from "react";

import { openCommandPalette } from "../commandPaletteBus";
import type { BranchToolbarHandle } from "../components/BranchToolbar";
import {
  type EnvMode,
  type EnvironmentOption,
  resolvePreviousWorktreeLabel,
  resolvePreviousWorktreeSeed,
  shouldShowEnvironmentIndicator,
} from "../components/BranchToolbar.logic";
import {
  BranchToolbarBranchSelector,
  type BranchToolbarBranchSelectorHandle,
} from "../components/BranchToolbarBranchSelector";
import { BranchToolbarEnvironmentSelector } from "../components/BranchToolbarEnvironmentSelector";
import { BranchToolbarEnvModeSelector } from "../components/BranchToolbarEnvModeSelector";
import { ProjectFavicon } from "../components/ProjectFavicon";
import { sortScopedProjectsForSidebar } from "../components/Sidebar.logic";
import {
  Combobox,
  ComboboxEmpty,
  ComboboxItem,
  ComboboxList,
  ComboboxPopup,
  ComboboxSearchInput,
  ComboboxTrigger,
} from "../components/ui/combobox";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../components/ui/tooltip";
import { type DraftId, useComposerDraftStore } from "../composerDraftStore";
import { useNewThreadHandler } from "../hooks/useHandleNewThread";
import { useScratchProject } from "../hooks/useScratchProject";
import {
  useProject,
  useProjects,
  useQuietThreadShells,
  useThreadShell,
  useThreadShellsForProjectRefs,
} from "../state/entities";
import { hasContextRowControls, resolveContextRowControls } from "./contextRowControls";
import { searchProjectsByTitle } from "./contextRowProjects";
import { CONTEXT_ROW_QUIET_CONTROLS_CLASS, CONTEXT_ROW_SEPARATOR_CLASS } from "./contextRowStyles";
import { useRetargetDraftToProject } from "./useRetargetDraftToProject";

export interface UpComputerComposerContextRowProps {
  ref?: Ref<BranchToolbarHandle>;
  environmentId: EnvironmentId;
  threadId: ThreadId;
  draftId?: DraftId;
  isGitRepo: boolean;
  /** Several models selected: each starts in its own worktree. */
  forceNewWorktree: boolean;
  /** The thread's env mode as ChatView resolves it. */
  envMode: EnvMode;
  onEnvModeChange: (mode: EnvMode) => void;
  envLocked: boolean;
  activeThreadBranchOverride?: string | null;
  onActiveThreadBranchOverrideChange?: (branch: string | null) => void;
  startFromOrigin: boolean;
  onStartFromOriginChange: (startFromOrigin: boolean) => void;
  onCheckoutPullRequestRequest?: (reference: string) => void;
  onComposerFocusRequest?: () => void;
  availableEnvironments?: readonly EnvironmentOption[];
  onEnvironmentChange?: (environmentId: EnvironmentId) => void;
  autoEnvironmentLabel?: string | undefined;
  onAutoEnvironment?: (() => void) | undefined;
}

function ContextRowSeparator() {
  return <span aria-hidden="true" className={CONTEXT_ROW_SEPARATOR_CLASS} />;
}

const ADD_PROJECT_ITEM_VALUE = "__composer_add_project__";

const ComposerProjectSelector = memo(function ComposerProjectSelector(props: {
  readonly activeProject: EnvironmentProject;
  readonly isScratch: boolean;
  readonly draftId?: DraftId;
  readonly isServerThread: boolean;
  readonly onComposerFocusRequest?: () => void;
}) {
  const { activeProject, isScratch, draftId, isServerThread, onComposerFocusRequest } = props;
  const gt = useGT();
  const projects = useProjects();
  const threads = useQuietThreadShells();
  const { scratchWorkspaceRootFor } = useScratchProject();
  const retargetDraft = useRetargetDraftToProject();
  const openProjectDraft = useNewThreadHandler();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const triggerRef = useRef<HTMLButtonElement>(null);

  const ownProject = isScratch ? null : activeProject;
  const otherProjects = projects.filter(
    (project) =>
      (project.environmentId !== ownProject?.environmentId || project.id !== ownProject?.id) &&
      !isScratchProject(project, scratchWorkspaceRootFor(project.environmentId)),
  );
  const menuProjects = [
    ...(ownProject ? [ownProject] : []),
    ...(open ? sortScopedProjectsForSidebar(otherProjects, threads, "updated_at") : otherProjects),
  ];
  const projectKeyOf = (project: EnvironmentProject) => `${project.environmentId}:${project.id}`;
  const projectByKey = new Map(menuProjects.map((project) => [projectKeyOf(project), project]));
  const filteredProjects = searchProjectsByTitle(menuProjects, query);
  const itemValues = [...menuProjects.map(projectKeyOf), ADD_PROJECT_ITEM_VALUE];
  const filteredValues = [
    ...filteredProjects.map(projectKeyOf),
    ...(query.trim().length === 0 ? [ADD_PROJECT_ITEM_VALUE] : []),
  ];
  const currentValue = ownProject ? projectKeyOf(ownProject) : null;
  const label = ownProject ? ownProject.title : gt("No project");

  const close = () => {
    setOpen(false);
    setQuery("");
  };

  const handleValueChange = (nextValue: string | null) => {
    if (!nextValue) return;
    close();
    if (nextValue === ADD_PROJECT_ITEM_VALUE) {
      openCommandPalette({ open: "add-project" });
      return;
    }
    if (nextValue === currentValue) {
      onComposerFocusRequest?.();
      return;
    }
    const chosen = projectByKey.get(nextValue);
    if (!chosen) return;
    if (!isServerThread && draftId) {
      retargetDraft(draftId, chosen);
    } else {
      void openProjectDraft(scopeProjectRef(chosen.environmentId, chosen.id));
    }
    onComposerFocusRequest?.();
  };

  return (
    <Combobox
      items={itemValues}
      filteredItems={filteredValues}
      open={open}
      value={currentValue}
      onOpenChange={(nextOpen) => (nextOpen ? setOpen(true) : close())}
      onValueChange={handleValueChange}
    >
      <Tooltip>
        <TooltipTrigger
          render={
            <ComboboxTrigger
              ref={triggerRef}
              render={
                <button
                  type="button"
                  data-composer-project-selector=""
                  className="inline-flex h-8 min-w-0 max-w-48 cursor-pointer items-center gap-1.5 rounded-lg px-2 text-sm font-normal text-(--composer-muted) outline-none transition-colors hover:text-(--composer-bright) focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring aria-expanded:text-(--composer-bright)"
                />
              }
              aria-label={gt("Projects: {projects}", { projects: label })}
            />
          }
        >
          <FolderIcon aria-hidden="true" className="size-3.5 shrink-0 opacity-80" />
          <span className="min-w-0 truncate">{label}</span>
          <ChevronDownIcon aria-hidden="true" className="size-3 shrink-0 opacity-70" />
        </TooltipTrigger>
        <TooltipPopup side="top">
          {ownProject ? ownProject.workspaceRoot : gt("No project")}
        </TooltipPopup>
      </Tooltip>
      <ComboboxPopup align="start" side="top" anchor={triggerRef} className="w-72">
        <ComboboxSearchInput
          aria-label={gt("Search projects")}
          placeholder={gt("Search projects...")}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
        <ComboboxEmpty>
          <T>No matching projects.</T>
        </ComboboxEmpty>
        <ComboboxList>
          {(value: string) => {
            if (value === ADD_PROJECT_ITEM_VALUE) {
              return (
                <ComboboxItem key={value} value={value} hideIndicator>
                  <FolderPlusIcon
                    aria-hidden="true"
                    className="size-4 shrink-0 text-muted-foreground"
                  />
                  <span className="min-w-0 flex-1 truncate text-sm">
                    <T>Add project</T>
                  </span>
                </ComboboxItem>
              );
            }
            const project = projectByKey.get(value);
            if (!project) return null;
            const isSelected = value === currentValue;
            return (
              <ComboboxItem key={value} value={value} hideIndicator>
                <ProjectFavicon project={project} className="size-4 shrink-0" />
                <div className="min-w-0 flex-1">
                  <div className="truncate text-sm">{project.title}</div>
                  <div className="truncate text-xs text-muted-foreground">
                    {project.workspaceRoot}
                  </div>
                </div>
                {isSelected ? (
                  <CheckIcon aria-hidden="true" className="size-3.5 shrink-0 text-primary" />
                ) : null}
              </ComboboxItem>
            );
          }}
        </ComboboxList>
      </ComboboxPopup>
    </Combobox>
  );
});

/**
 * The row under the composer, as V1 had it: upstream's checkout mode, then `|`
 * upstream's branch. The chat's projects (`ThreadHeaderProjects`) and the panel
 * toggles are in the header, as upstream's. The workspace state and actions are upstream's
 * (`BranchToolbar` decides them the same way); only the form is V1's.
 */
export const UpComputerComposerContextRow = memo(function UpComputerComposerContextRow({
  ref,
  environmentId,
  threadId,
  draftId,
  isGitRepo,
  forceNewWorktree,
  envMode,
  onEnvModeChange,
  envLocked,
  activeThreadBranchOverride,
  onActiveThreadBranchOverrideChange,
  startFromOrigin,
  onStartFromOriginChange,
  onCheckoutPullRequestRequest,
  onComposerFocusRequest,
  availableEnvironments,
  onEnvironmentChange,
  autoEnvironmentLabel,
  onAutoEnvironment,
}: UpComputerComposerContextRowProps) {
  const branchSelectorRef = useRef<BranchToolbarBranchSelectorHandle>(null);
  const threadRef = scopeThreadRef(environmentId, threadId);
  const draftThread = useComposerDraftStore((store) =>
    draftId ? store.getDraftSession(draftId) : store.getDraftThreadByRef(threadRef),
  );
  const serverThread = useThreadShell(threadRef);
  const setDraftThreadContext = useComposerDraftStore((store) => store.setDraftThreadContext);
  const activeProjectRef = serverThread
    ? scopeProjectRef(serverThread.environmentId, serverThread.projectId)
    : draftThread
      ? scopeProjectRef(draftThread.environmentId, draftThread.projectId)
      : null;
  const activeProject = useProject(activeProjectRef);
  const { scratchWorkspaceRootFor } = useScratchProject();

  // The workspace state, decided as upstream's BranchToolbar decides it.
  const activeWorktreePath = forceNewWorktree
    ? null
    : (serverThread?.worktreePath ?? draftThread?.worktreePath ?? null);
  const effectiveEnvMode = forceNewWorktree ? "worktree" : envMode;
  const envModeLocked = envLocked || (serverThread !== null && activeWorktreePath !== null);
  const canUsePreviousWorktree =
    draftThread !== null && serverThread === null && !envModeLocked && !forceNewWorktree;
  const projectRefsForWorktreeLookup =
    canUsePreviousWorktree && activeProjectRef ? [activeProjectRef] : [];
  const projectThreads = useThreadShellsForProjectRefs(projectRefsForWorktreeLookup);
  const previousWorktreeSeed = canUsePreviousWorktree
    ? resolvePreviousWorktreeSeed({
        threads: projectThreads,
        currentWorktreePath: activeWorktreePath,
      })
    : null;
  const previousWorktreeLabel = previousWorktreeSeed
    ? resolvePreviousWorktreeLabel(previousWorktreeSeed)
    : null;
  const onUsePreviousWorktree = () => {
    if (!previousWorktreeSeed || !activeProjectRef) return;
    setDraftThreadContext(draftId ?? threadRef, {
      branch: previousWorktreeSeed.branch,
      worktreePath: previousWorktreeSeed.worktreePath,
      envMode: "worktree",
      projectRef: activeProjectRef,
    });
  };

  const isScratch =
    activeProject !== null &&
    isScratchProject(activeProject, scratchWorkspaceRootFor(activeProject.environmentId));
  const showEnvironmentPicker = Boolean(
    availableEnvironments && availableEnvironments.length > 1 && onEnvironmentChange,
  );
  const controls = resolveContextRowControls({
    isGitRepo,
    isScratch,
    showEnvironmentIndicator: shouldShowEnvironmentIndicator({
      activeEnvironment:
        availableEnvironments?.find((env) => env.environmentId === environmentId) ?? null,
      canPickEnvironment: showEnvironmentPicker,
    }),
  });
  const showProjectSelector = controls.project;
  const showEnvironmentIndicator = controls.environment;
  const showGitControls = controls.git;

  useImperativeHandle(
    ref,
    () => ({
      openBranchPicker: () => branchSelectorRef.current?.open(),
      usePreviousWorktree: () => {
        if (!showGitControls || !canUsePreviousWorktree || !previousWorktreeSeed) return;
        onUsePreviousWorktree();
        onComposerFocusRequest?.();
      },
    }),
    [
      canUsePreviousWorktree,
      onComposerFocusRequest,
      onUsePreviousWorktree,
      previousWorktreeSeed,
      showGitControls,
    ],
  );

  if (
    (serverThread === null && draftThread === null) ||
    !activeProject ||
    !hasContextRowControls(controls)
  ) {
    return null;
  }

  return (
    <div
      // V1's context bar spacing.
      className="flex w-full min-w-0 items-center justify-between gap-2 ps-3 pe-4 pt-1 pb-1"
      data-composer-context-row=""
    >
      <div className="flex min-w-0 flex-1 items-center gap-1 overflow-hidden">
        {showProjectSelector ? (
          <>
            <ComposerProjectSelector
              activeProject={activeProject}
              isScratch={isScratch}
              {...(draftId ? { draftId } : {})}
              isServerThread={serverThread !== null}
              {...(onComposerFocusRequest ? { onComposerFocusRequest } : {})}
            />
            {showEnvironmentIndicator || showGitControls ? <ContextRowSeparator /> : null}
          </>
        ) : null}
        {showEnvironmentIndicator || showGitControls ? (
          <div className={CONTEXT_ROW_QUIET_CONTROLS_CLASS} data-context-row-workspace="">
            {showEnvironmentIndicator && availableEnvironments ? (
              <>
                <BranchToolbarEnvironmentSelector
                  autoEnvironmentLabel={autoEnvironmentLabel}
                  onAutoEnvironment={onAutoEnvironment}
                  envLocked={envLocked}
                  environmentId={environmentId}
                  availableEnvironments={availableEnvironments}
                  {...(showEnvironmentPicker && onEnvironmentChange ? { onEnvironmentChange } : {})}
                />
                {showGitControls ? <ContextRowSeparator /> : null}
              </>
            ) : null}
            {showGitControls ? (
              <>
                <BranchToolbarEnvModeSelector
                  forceNewWorktree={forceNewWorktree}
                  envLocked={envModeLocked}
                  effectiveEnvMode={effectiveEnvMode}
                  activeWorktreePath={activeWorktreePath}
                  onEnvModeChange={onEnvModeChange}
                  previousWorktreeLabel={previousWorktreeLabel}
                  previousWorktreeBranch={previousWorktreeSeed?.branch ?? null}
                  onUsePreviousWorktree={onUsePreviousWorktree}
                />
                <ContextRowSeparator />
                <BranchToolbarBranchSelector
                  forceNewWorktree={forceNewWorktree}
                  ref={branchSelectorRef}
                  className="min-w-0"
                  showPullRequestBadge={false}
                  environmentId={environmentId}
                  threadId={threadId}
                  {...(draftId ? { draftId } : {})}
                  envLocked={envLocked}
                  effectiveEnvModeOverride={effectiveEnvMode}
                  {...(activeThreadBranchOverride !== undefined
                    ? { activeThreadBranchOverride }
                    : {})}
                  {...(onActiveThreadBranchOverrideChange
                    ? { onActiveThreadBranchOverrideChange }
                    : {})}
                  startFromOrigin={startFromOrigin}
                  onStartFromOriginChange={onStartFromOriginChange}
                  {...(onCheckoutPullRequestRequest ? { onCheckoutPullRequestRequest } : {})}
                  {...(onComposerFocusRequest ? { onComposerFocusRequest } : {})}
                />
              </>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  );
});
