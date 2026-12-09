import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { canCreateProjectInEnvironment } from "@t3tools/client-runtime/operations/projects";
import {
  mapAtomCommandResult,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  AuthOrchestrationOperateScope,
  EnvironmentId,
  resolveEnvironmentMachineKind,
} from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT, useMessages, Var } from "gt-react";
import {
  ChevronRightIcon,
  CopyIcon,
  DownloadIcon,
  FolderOpenIcon,
  FolderPlusIcon,
  FolderSearchIcon,
  MessageSquareIcon,
  MessageSquarePlusIcon,
  SettingsIcon,
  Trash2Icon,
} from "lucide-react";
import { useState } from "react";

import { errorToastDescription } from "~/components/errors/ErrorDetails";
import { EnvironmentMachineIcon } from "../components/EnvironmentMachineIcon";
import { ProjectFavicon } from "../components/ProjectFavicon";
import { ProjectTags } from "../components/ProjectTags";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../components/ui/alert-dialog";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { Checkbox } from "../components/ui/checkbox";
import { Input } from "../components/ui/input";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "../components/ui/select";
import { stackedThreadToast, toastManager } from "../components/ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../components/ui/tooltip";
import { SettingsPageContainer } from "../components/settings/settingsLayout";
import { useSettingsScope } from "../components/settings/SettingsScopeContext";
import {
  selectProjectAxis,
  settingsScopeEnvironmentLabel,
} from "../components/settings/settingsScopeAxis";
import { useComposerDraftStore } from "../composerDraftStore";
import { useCopyToClipboard } from "../hooks/useCopyToClipboard";
import { useNewThreadHandler } from "../hooks/useHandleNewThread";
import { reportProjectFailure } from "../hooks/useProjectGroupUpdate";
import { releaseProjectDraftUploads } from "../lib/composerDraftUploads";
import { cn } from "../lib/utils";
import type { SidebarProjectGroupMember } from "../sidebarProjectGrouping";
import { useEnvironments, usePrimaryEnvironmentId } from "../state/environments";
import { useServerConfigs, useThreadShells, waitForProjectRemoval } from "../state/entities";
import { readUnloadedThreadCount } from "../state/olderSettledShelf";
import { projectEnvironment } from "../state/projects";
import { readEnvironmentScope, useEnvironmentsWithScope } from "../state/session";
import { shellEnvironment } from "../state/shell";
import { useAtomCommand } from "../state/use-atom-command";
import { useOrchestrationCommand } from "../state/use-orchestration-command";
import { buildThreadRouteParams } from "../threadRoutes";
import { formatRelativeTimeLabel } from "../timestampFormat";
import { DirectoryScanDialog } from "./DirectoryScanDialog";
import { ExternalProjectImportDialog } from "./ExternalProjectImportDialog";
import { ManualAddProjectDialog } from "./ManualAddProjectDialog";
import {
  computeBatchDeleteSummary,
  filterAndSortProjectGroups,
  getThreadActivityState,
  groupThreadsByProjectGroup,
  pruneSelectionKeys,
  toggleAllSelectionKeys,
  toggleSelectionKey,
  type ProjectManagementAction,
  type ProjectSortMode,
  type ProjectStatusFilter,
  type ThreadActivityState,
} from "./projectManagement.logic";

function threadStatusBadge(
  state: ThreadActivityState,
  gt: ReturnType<typeof useGT>,
): { readonly label: string; readonly variant: "info" | "warning" | "secondary" } | null {
  switch (state) {
    case "running":
      return { label: gt("Running"), variant: "info" };
    case "attention":
      return { label: gt("Needs input"), variant: "warning" };
    case "unread":
      return { label: gt("Unread"), variant: "info" };
    case "archived":
      return { label: gt("Archived", { $context: "thread state" }), variant: "secondary" };
    case "idle":
      return null;
  }
}

export function ProjectManagementView({
  initialAction,
  onClearInitialAction,
}: {
  readonly initialAction?: ProjectManagementAction | undefined;
  readonly onClearInitialAction?: (() => void) | undefined;
}) {
  const gt = useGT();
  const messages = useMessages();
  const navigate = useNavigate();
  const { search: scopeSearch, groups, selectScope } = useSettingsScope();
  const { environments } = useEnvironments();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const serverConfigs = useServerConfigs();
  const threads = useThreadShells();
  const handleNewThread = useNewThreadHandler();

  const deleteProject = useOrchestrationCommand(projectEnvironment.delete, {
    reportFailure: false,
  });
  const openInEditor = useAtomCommand(shellEnvironment.openInEditor, {
    reportFailure: false,
  });
  const { copyToClipboard } = useCopyToClipboard<{ path: string }>({
    onCopy: ({ path }) => {
      toastManager.add({ type: "success", title: gt("Path copied"), description: path });
    },
    onError: (error) => {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt("Failed to copy path"),
          description: errorToastDescription(error),
        }),
      );
    },
  });

  const [searchQuery, setSearchQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<ProjectStatusFilter>("active");
  const [sortMode, setSortMode] = useState<ProjectSortMode>("recent");
  const [selectedKeys, setSelectedKeys] = useState<ReadonlySet<string>>(() => new Set());
  const [expandedKeys, setExpandedKeys] = useState<ReadonlySet<string>>(() => new Set());
  const [actionEnvironmentOverride, setActionEnvironmentOverride] = useState<EnvironmentId | null>(
    null,
  );
  const [activeDialog, setActiveDialog] = useState<ProjectManagementAction | null>(
    initialAction ?? null,
  );
  const [lastInitialAction, setLastInitialAction] = useState<ProjectManagementAction | undefined>(
    initialAction,
  );
  if (initialAction !== lastInitialAction) {
    setLastInitialAction(initialAction);
    if (initialAction !== undefined) {
      setActiveDialog(initialAction);
    }
  }
  const [deleteTargetKeys, setDeleteTargetKeys] = useState<ReadonlyArray<string> | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);

  const scopedEnvironmentId = scopeSearch.machine ? EnvironmentId.make(scopeSearch.machine) : null;
  const connectedEnvironments = environments.filter((environment) =>
    canCreateProjectInEnvironment(environment.connection.phase),
  );
  const resolvedActionEnvironment =
    (scopedEnvironmentId
      ? connectedEnvironments.find((entry) => entry.environmentId === scopedEnvironmentId)
      : undefined) ??
    (actionEnvironmentOverride
      ? connectedEnvironments.find((entry) => entry.environmentId === actionEnvironmentOverride)
      : undefined) ??
    connectedEnvironments.find((entry) => entry.environmentId === primaryEnvironmentId) ??
    connectedEnvironments[0] ??
    null;
  const actionEnvironmentId = resolvedActionEnvironment?.environmentId ?? null;
  const actionEnvironmentLabel = resolvedActionEnvironment
    ? settingsScopeEnvironmentLabel(resolvedActionEnvironment, environments)
    : null;

  const editableEnvironmentIds = useEnvironmentsWithScope(
    environments,
    AuthOrchestrationOperateScope,
  );
  const canOperateActionEnvironment =
    actionEnvironmentId !== null && editableEnvironmentIds.has(actionEnvironmentId);

  const threadsByGroupKey = groupThreadsByProjectGroup(groups, threads);
  const visibleEntries = filterAndSortProjectGroups({
    groups,
    environmentId: scopedEnvironmentId,
    status: statusFilter,
    query: searchQuery,
    sortMode,
    threadsByGroupKey,
  });

  const validGroupKeys = new Set(groups.map((group) => group.projectKey));
  const activeSelectedKeys = pruneSelectionKeys(selectedKeys, validGroupKeys);
  const entryByKey = new Map(visibleEntries.map((entry) => [entry.group.projectKey, entry]));
  const canDeleteMembers = (members: ReadonlyArray<SidebarProjectGroupMember>) =>
    members.length > 0 &&
    members.every((member) => editableEnvironmentIds.has(member.environmentId));

  const selectableVisibleKeys = visibleEntries
    .filter((entry) => canDeleteMembers(entry.members))
    .map((entry) => entry.group.projectKey);
  const selectedVisibleCount = selectableVisibleKeys.filter((key) =>
    activeSelectedKeys.has(key),
  ).length;
  const allVisibleSelected =
    selectableVisibleKeys.length > 0 && selectedVisibleCount === selectableVisibleKeys.length;
  const someVisibleSelected = selectedVisibleCount > 0 && !allVisibleSelected;

  const selectedEntries = [...activeSelectedKeys].flatMap((key) => {
    const visible = entryByKey.get(key);
    if (visible) return [visible];
    const group = groups.find((candidate) => candidate.projectKey === key);
    if (!group) return [];
    const members =
      scopedEnvironmentId === null
        ? group.memberProjects
        : group.memberProjects.filter((member) => member.environmentId === scopedEnvironmentId);
    return members.length > 0 ? [{ group, members }] : [];
  });

  const deleteTargets = (deleteTargetKeys ?? []).flatMap((key) => {
    const visible = entryByKey.get(key);
    if (visible) return [visible];
    const group = groups.find((candidate) => candidate.projectKey === key);
    if (!group) return [];
    const members =
      scopedEnvironmentId === null
        ? group.memberProjects
        : group.memberProjects.filter((member) => member.environmentId === scopedEnvironmentId);
    return members.length > 0 ? [{ group, members }] : [];
  });
  const deleteSummary = computeBatchDeleteSummary({
    selectedGroups: deleteTargets,
    threadsByGroupKey,
    readUnloadedCount: (members) => readUnloadedThreadCount(members, threads),
  });

  const closeActiveDialog = (open: boolean) => {
    if (!open) {
      setActiveDialog(null);
      if (initialAction !== undefined) {
        onClearInitialAction?.();
      }
    }
  };

  const canOpenMemberFolder = (member: SidebarProjectGroupMember) =>
    editableEnvironmentIds.has(member.environmentId) &&
    serverConfigs.get(member.environmentId)?.availableEditors.includes("file-manager") === true;

  const handleOpenFolder = async (member: SidebarProjectGroupMember) => {
    if (!readEnvironmentScope(member.environmentId, AuthOrchestrationOperateScope)) return;
    const result = await openInEditor({
      environmentId: member.environmentId,
      input: {
        cwd: member.workspaceRoot,
        editor: "file-manager",
      },
    });
    if (result._tag === "Failure") {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt("Failed to open folder"),
          description: errorToastDescription(squashAtomCommandFailure(result)),
        }),
      );
    }
  };

  const handleConfirmDelete = async () => {
    if (isDeleting || deleteTargets.length === 0) return;
    setIsDeleting(true);
    const draftStore = useComposerDraftStore.getState();
    let deletedProjectCount = 0;
    let failedCount = 0;
    const deletedGroupKeys = new Set<string>();

    for (const target of deleteTargets) {
      let groupSucceeded = true;
      for (const member of target.members) {
        if (!readEnvironmentScope(member.environmentId, AuthOrchestrationOperateScope)) {
          groupSucceeded = false;
          failedCount += 1;
          continue;
        }
        const memberThreads = threads.filter(
          (thread) =>
            thread.deletedAt === null &&
            thread.environmentId === member.environmentId &&
            thread.projectId === member.id,
        );
        const result = mapAtomCommandResult(
          await deleteProject({
            environmentId: member.environmentId,
            input: {
              projectId: member.id,
              force: true,
            },
          }),
          () => undefined,
        );
        if (result._tag === "Failure") {
          groupSucceeded = false;
          failedCount += 1;
          reportProjectFailure(gt('Failed to remove "{title}"', { title: member.title }), result);
          continue;
        }

        const projectRef = scopeProjectRef(member.environmentId, member.id);
        await waitForProjectRemoval(projectRef);
        releaseProjectDraftUploads(
          projectRef,
          memberThreads.map((thread) => scopeThreadRef(thread.environmentId, thread.id)),
        );
        const projectDraftThread = draftStore.getDraftThreadByProjectRef(projectRef);
        if (projectDraftThread) {
          draftStore.clearDraftThread(projectDraftThread.draftId);
        }
        draftStore.clearProjectDraftThreadId(projectRef);
      }

      if (groupSucceeded) {
        deletedProjectCount += 1;
        deletedGroupKeys.add(target.group.projectKey);
      }
    }

    setIsDeleting(false);
    setDeleteTargetKeys(null);
    if (deletedGroupKeys.size > 0) {
      setSelectedKeys((previous) => {
        const next = new Set(previous);
        for (const key of deletedGroupKeys) next.delete(key);
        return next;
      });
      setExpandedKeys((previous) => {
        const next = new Set(previous);
        for (const key of deletedGroupKeys) next.delete(key);
        return next;
      });
      toastManager.add({
        type: "success",
        title: gt(
          "{count, plural, one {Deleted {count} project} other {Deleted {count} projects}}",
          { count: deletedProjectCount },
        ),
      });
    } else if (failedCount > 0) {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt("Could not delete selected projects"),
        }),
      );
    }
  };

  const hasMultipleEnvironments = environments.length > 1;
  const environmentNameById = new Map(
    environments.map((environment) => [
      environment.environmentId,
      settingsScopeEnvironmentLabel(environment, environments),
    ]),
  );

  return (
    <>
      <SettingsPageContainer className="gap-5">
        <div id="project-management" className="space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-3 px-3 sm:px-4">
            <div className="min-w-0 space-y-1">
              <h2 className="text-base font-semibold text-foreground">
                <T>Project management</T>
              </h2>
              <p className="text-xs text-muted-foreground">
                <T>
                  Add workspaces, scan folders, import from other coding apps, and manage project
                  sessions.
                </T>
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {connectedEnvironments.length > 1 && scopedEnvironmentId === null ? (
                <div className="w-44">
                  <Select
                    value={actionEnvironmentId ?? ""}
                    onValueChange={(next) => {
                      if (typeof next === "string" && next.length > 0) {
                        setActionEnvironmentOverride(EnvironmentId.make(next));
                      }
                    }}
                  >
                    <SelectTrigger size="sm" aria-label={gt("Target environment for new projects")}>
                      <SelectValue>
                        {actionEnvironmentLabel ?? gt("Select environment")}
                      </SelectValue>
                    </SelectTrigger>
                    <SelectPopup align="end">
                      {connectedEnvironments.map((environment) => (
                        <SelectItem
                          key={environment.environmentId}
                          value={environment.environmentId}
                        >
                          <span className="flex items-center gap-2">
                            <EnvironmentMachineIcon
                              aria-hidden
                              kind={resolveEnvironmentMachineKind(environment.serverConfig)}
                              className="size-3.5 shrink-0"
                            />
                            <span className="truncate">
                              {settingsScopeEnvironmentLabel(environment, environments)}
                            </span>
                          </span>
                        </SelectItem>
                      ))}
                    </SelectPopup>
                  </Select>
                </div>
              ) : null}
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={!canOperateActionEnvironment}
                onClick={() => setActiveDialog("add")}
              >
                <FolderPlusIcon aria-hidden />
                <T>Add project</T>
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={actionEnvironmentId === null}
                onClick={() => setActiveDialog("scan")}
              >
                <FolderSearchIcon aria-hidden />
                <T>Scan directory</T>
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={actionEnvironmentId === null}
                onClick={() => setActiveDialog("import")}
              >
                <DownloadIcon aria-hidden />
                <T>Import from apps</T>
              </Button>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 px-3 sm:px-4">
            <div className="min-w-52 flex-1">
              <Input
                size="sm"
                type="search"
                aria-label={gt("Search projects")}
                placeholder={gt("Search by project name or path...")}
                value={searchQuery}
                onChange={(event) => setSearchQuery(event.target.value)}
              />
            </div>
            <div className="w-36">
              <Select
                value={statusFilter}
                onValueChange={(next) => {
                  if (next === "active" || next === "archived" || next === "all") {
                    setStatusFilter(next);
                  }
                }}
              >
                <SelectTrigger size="sm" aria-label={gt("Project status filter")}>
                  <SelectValue>
                    {statusFilter === "active"
                      ? gt("Active")
                      : statusFilter === "archived"
                        ? gt("Archived", { $context: "project state" })
                        : gt("All statuses")}
                  </SelectValue>
                </SelectTrigger>
                <SelectPopup align="end">
                  <SelectItem value="active">{gt("Active")}</SelectItem>
                  <SelectItem value="archived">
                    {gt("Archived", { $context: "project state" })}
                  </SelectItem>
                  <SelectItem value="all">{gt("All statuses")}</SelectItem>
                </SelectPopup>
              </Select>
            </div>
            <div className="w-36">
              <Select
                value={sortMode}
                onValueChange={(next) => {
                  if (next === "name" || next === "recent" || next === "threads") {
                    setSortMode(next);
                  }
                }}
              >
                <SelectTrigger size="sm" aria-label={gt("Sort projects")}>
                  <SelectValue>
                    {sortMode === "name"
                      ? gt("Name")
                      : sortMode === "recent"
                        ? gt("Recent activity")
                        : gt("Most sessions")}
                  </SelectValue>
                </SelectTrigger>
                <SelectPopup align="end">
                  <SelectItem value="name">{gt("Name")}</SelectItem>
                  <SelectItem value="recent">{gt("Recent activity")}</SelectItem>
                  <SelectItem value="threads">{gt("Most sessions")}</SelectItem>
                </SelectPopup>
              </Select>
            </div>
          </div>

          <div
            id="project-batch-actions"
            className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border/70 bg-muted/25 px-3 py-2 sm:px-4"
          >
            <label className="flex cursor-pointer items-center gap-2.5 text-xs text-muted-foreground">
              <Checkbox
                checked={allVisibleSelected}
                indeterminate={someVisibleSelected}
                disabled={selectableVisibleKeys.length === 0 || isDeleting}
                aria-label={gt("Select all visible projects")}
                onCheckedChange={() =>
                  setSelectedKeys((previous) =>
                    toggleAllSelectionKeys(
                      pruneSelectionKeys(previous, validGroupKeys),
                      selectableVisibleKeys,
                    ),
                  )
                }
              />
              <span>
                {selectedEntries.length > 0 ? (
                  <T>
                    <Var>{selectedEntries.length}</Var> selected
                  </T>
                ) : (
                  gt("{count, plural, one {{count} project} other {{count} projects}}", {
                    count: visibleEntries.length,
                  })
                )}
              </span>
            </label>

            {selectedEntries.length > 0 ? (
              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  size="xs"
                  variant="ghost-muted"
                  disabled={isDeleting}
                  onClick={() => setSelectedKeys(new Set())}
                >
                  <T>Clear selection</T>
                </Button>
                <Button
                  type="button"
                  size="xs"
                  variant="destructive"
                  disabled={isDeleting}
                  onClick={() =>
                    setDeleteTargetKeys(selectedEntries.map((entry) => entry.group.projectKey))
                  }
                >
                  <Trash2Icon aria-hidden />
                  <T>Delete selected</T>
                </Button>
              </div>
            ) : null}
          </div>

          {visibleEntries.length === 0 ? (
            <div className="flex flex-col items-center justify-center gap-3 rounded-xl border border-dashed border-border/70 px-6 py-12 text-center">
              <p className="text-sm text-muted-foreground">
                {groups.length === 0
                  ? gt(
                      "No projects yet. Add a folder, scan a directory, or import from other apps.",
                    )
                  : gt("No projects match your current search and filter.")}
              </p>
              {groups.length === 0 && actionEnvironmentId !== null ? (
                <div className="flex flex-wrap items-center justify-center gap-2">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={!canOperateActionEnvironment}
                    onClick={() => setActiveDialog("add")}
                  >
                    <FolderPlusIcon aria-hidden />
                    <T>Add project</T>
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => setActiveDialog("scan")}
                  >
                    <FolderSearchIcon aria-hidden />
                    <T>Scan directory</T>
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => setActiveDialog("import")}
                  >
                    <DownloadIcon aria-hidden />
                    <T>Import from apps</T>
                  </Button>
                </div>
              ) : null}
            </div>
          ) : (
            <div className="divide-y divide-border/70 overflow-hidden rounded-xl border border-border/70 bg-card/50">
              {visibleEntries.map(({ group, members }) => {
                const leadMember = members[0]!;
                const projectThreads = threadsByGroupKey.get(group.projectKey) ?? [];
                const unloadedCount = readUnloadedThreadCount(members, threads);
                const totalThreadCount = projectThreads.length + unloadedCount;
                const isExpanded = expandedKeys.has(group.projectKey);
                const canDeleteGroup = canDeleteMembers(members);
                const isChecked = activeSelectedKeys.has(group.projectKey);
                const canOpenLeadFolder = canOpenMemberFolder(leadMember);
                const memberEnvironmentNames = [
                  ...new Set(
                    members.map(
                      (member) =>
                        environmentNameById.get(member.environmentId) ??
                        member.environmentLabel ??
                        member.environmentId,
                    ),
                  ),
                ];

                return (
                  <div key={group.projectKey} className="bg-background/40">
                    <div className="flex items-center gap-2 px-3 py-2.5 sm:px-4">
                      <Checkbox
                        checked={isChecked}
                        disabled={!canDeleteGroup || isDeleting}
                        aria-label={gt("Select {project}", { project: group.displayName })}
                        onCheckedChange={() =>
                          setSelectedKeys((previous) =>
                            toggleSelectionKey(
                              pruneSelectionKeys(previous, validGroupKeys),
                              group.projectKey,
                            ),
                          )
                        }
                      />

                      <Button
                        type="button"
                        size="icon-xs"
                        variant="ghost-muted"
                        aria-expanded={isExpanded}
                        aria-label={
                          isExpanded
                            ? gt("Collapse sessions for {project}", { project: group.displayName })
                            : gt("Expand sessions for {project}", { project: group.displayName })
                        }
                        onClick={() =>
                          setExpandedKeys((previous) =>
                            toggleSelectionKey(previous, group.projectKey),
                          )
                        }
                      >
                        <ChevronRightIcon
                          aria-hidden
                          className={cn("transition-transform", isExpanded && "rotate-90")}
                        />
                      </Button>

                      <button
                        type="button"
                        onClick={() =>
                          selectScope(selectProjectAxis(scopeSearch, group.projectKey))
                        }
                        className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 rounded-md py-0.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                      >
                        <ProjectFavicon project={group} className="size-4 shrink-0" />
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="truncate text-sm font-medium text-foreground">
                              {group.displayName}
                            </span>
                            <ProjectTags project={group} maxTags={3} />
                            {group.archived ? (
                              <Badge variant="secondary" size="sm">
                                <T context="project state">Archived</T>
                              </Badge>
                            ) : null}
                            {hasMultipleEnvironments
                              ? memberEnvironmentNames.map((envLabel) => (
                                  <Badge key={envLabel} variant="outline" size="sm">
                                    {envLabel}
                                  </Badge>
                                ))
                              : null}
                          </div>
                          <Tooltip>
                            <TooltipTrigger
                              render={
                                <span className="block truncate font-mono text-xs text-muted-foreground" />
                              }
                            >
                              {leadMember.workspaceRoot}
                            </TooltipTrigger>
                            <TooltipPopup>{leadMember.workspaceRoot}</TooltipPopup>
                          </Tooltip>
                        </div>
                      </button>

                      <div className="flex shrink-0 items-center gap-1">
                        <Button
                          type="button"
                          size="xs"
                          variant="ghost-muted"
                          aria-label={gt(
                            "{count, plural, one {{count} session} other {{count} sessions}}",
                            { count: totalThreadCount },
                          )}
                          onClick={() =>
                            setExpandedKeys((previous) =>
                              toggleSelectionKey(previous, group.projectKey),
                            )
                          }
                        >
                          <MessageSquareIcon aria-hidden />
                          <span>{totalThreadCount}</span>
                        </Button>

                        {canOpenLeadFolder ? (
                          <Tooltip>
                            <TooltipTrigger
                              render={
                                <Button
                                  type="button"
                                  size="icon-xs"
                                  variant="ghost-muted"
                                  aria-label={gt("Open folder for {project}", {
                                    project: group.displayName,
                                  })}
                                  onClick={() => void handleOpenFolder(leadMember)}
                                >
                                  <FolderOpenIcon aria-hidden />
                                </Button>
                              }
                            />
                            <TooltipPopup side="top">
                              <T>Open folder</T>
                            </TooltipPopup>
                          </Tooltip>
                        ) : null}

                        <Tooltip>
                          <TooltipTrigger
                            render={
                              <Button
                                type="button"
                                size="icon-xs"
                                variant="ghost-muted"
                                aria-label={gt("New session in {project}", {
                                  project: group.displayName,
                                })}
                                onClick={() =>
                                  void handleNewThread(
                                    scopeProjectRef(leadMember.environmentId, leadMember.id),
                                  )
                                }
                              >
                                <MessageSquarePlusIcon aria-hidden />
                              </Button>
                            }
                          />
                          <TooltipPopup side="top">
                            <T>New session</T>
                          </TooltipPopup>
                        </Tooltip>

                        <Tooltip>
                          <TooltipTrigger
                            render={
                              <Button
                                type="button"
                                size="icon-xs"
                                variant="ghost-muted"
                                aria-label={gt("Project settings for {project}", {
                                  project: group.displayName,
                                })}
                                onClick={() =>
                                  selectScope(selectProjectAxis(scopeSearch, group.projectKey))
                                }
                              >
                                <SettingsIcon aria-hidden />
                              </Button>
                            }
                          />
                          <TooltipPopup side="top">
                            <T>Project settings</T>
                          </TooltipPopup>
                        </Tooltip>

                        <Tooltip>
                          <TooltipTrigger
                            render={
                              <Button
                                type="button"
                                size="icon-xs"
                                variant="ghost-destructive"
                                disabled={!canDeleteGroup || isDeleting}
                                aria-label={gt("Delete {project}", { project: group.displayName })}
                                onClick={() => setDeleteTargetKeys([group.projectKey])}
                              >
                                <Trash2Icon aria-hidden />
                              </Button>
                            }
                          />
                          <TooltipPopup side="top">
                            <T>Delete project</T>
                          </TooltipPopup>
                        </Tooltip>
                      </div>
                    </div>

                    {isExpanded ? (
                      <div className="border-t border-border/50 bg-muted/20 px-4 py-3 sm:ps-12">
                        <div className="space-y-3">
                          <div className="space-y-1.5">
                            {members.map((member) => (
                              <div
                                key={member.physicalProjectKey}
                                className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border/50 bg-background/70 px-2.5 py-1.5"
                              >
                                <div className="min-w-0 flex-1">
                                  {members.length > 1 ? (
                                    <span className="mr-2 text-xs font-medium text-foreground">
                                      {environmentNameById.get(member.environmentId) ??
                                        member.environmentLabel ??
                                        member.environmentId}
                                    </span>
                                  ) : null}
                                  <span className="break-all font-mono text-xs text-muted-foreground">
                                    {member.workspaceRoot}
                                  </span>
                                </div>
                                <div className="flex shrink-0 items-center gap-1">
                                  <Button
                                    type="button"
                                    size="xs"
                                    variant="ghost-muted"
                                    onClick={() =>
                                      copyToClipboard(member.workspaceRoot, {
                                        path: member.workspaceRoot,
                                      })
                                    }
                                  >
                                    <CopyIcon aria-hidden />
                                    <T>Copy path</T>
                                  </Button>
                                  {canOpenMemberFolder(member) ? (
                                    <Button
                                      type="button"
                                      size="xs"
                                      variant="ghost-muted"
                                      onClick={() => void handleOpenFolder(member)}
                                    >
                                      <FolderOpenIcon aria-hidden />
                                      <T>Open folder</T>
                                    </Button>
                                  ) : null}
                                </div>
                              </div>
                            ))}
                          </div>

                          <div className="space-y-1.5">
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-xs font-medium text-muted-foreground">
                                <T>Sessions</T>
                              </span>
                              <Button
                                type="button"
                                size="xs"
                                variant="ghost-muted"
                                onClick={() =>
                                  void handleNewThread(
                                    scopeProjectRef(leadMember.environmentId, leadMember.id),
                                  )
                                }
                              >
                                <MessageSquarePlusIcon aria-hidden />
                                <T>New session</T>
                              </Button>
                            </div>

                            {projectThreads.length > 0 ? (
                              <div className="grid gap-1">
                                {projectThreads.map((thread) => {
                                  const activity = getThreadActivityState(thread);
                                  const badge = threadStatusBadge(activity, gt);
                                  const updatedLabel = formatRelativeTimeLabel(
                                    thread.updatedAt,
                                    undefined,
                                    messages,
                                  );
                                  return (
                                    <button
                                      key={`${thread.environmentId}:${thread.id}`}
                                      type="button"
                                      onClick={() =>
                                        void navigate({
                                          to: "/$environmentId/$threadId",
                                          params: buildThreadRouteParams(
                                            scopeThreadRef(thread.environmentId, thread.id),
                                          ),
                                        })
                                      }
                                      className="flex w-full min-w-0 cursor-pointer items-center justify-between gap-2 rounded-md border border-transparent px-2.5 py-1.5 text-left transition-colors hover:border-border/60 hover:bg-background/90 focus-visible:outline-2 focus-visible:outline-ring"
                                    >
                                      <div className="flex min-w-0 flex-1 items-center gap-2">
                                        <MessageSquareIcon
                                          aria-hidden
                                          className="size-3.5 shrink-0 text-muted-foreground"
                                        />
                                        <span className="truncate text-xs font-medium text-foreground">
                                          {thread.title.trim() || gt("Untitled session")}
                                        </span>
                                        {badge ? (
                                          <Badge variant={badge.variant} size="sm">
                                            {badge.label}
                                          </Badge>
                                        ) : null}
                                      </div>
                                      {updatedLabel ? (
                                        <span className="shrink-0 text-2xs text-muted-foreground">
                                          {updatedLabel}
                                        </span>
                                      ) : null}
                                    </button>
                                  );
                                })}
                              </div>
                            ) : (
                              <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-dashed border-border/60 px-3 py-2.5 text-xs text-muted-foreground">
                                <span>
                                  <T>No sessions in this project yet.</T>
                                </span>
                                <Button
                                  type="button"
                                  size="xs"
                                  variant="outline"
                                  onClick={() =>
                                    void handleNewThread(
                                      scopeProjectRef(leadMember.environmentId, leadMember.id),
                                    )
                                  }
                                >
                                  <MessageSquarePlusIcon aria-hidden />
                                  <T>Start first thread</T>
                                </Button>
                              </div>
                            )}

                            {unloadedCount > 0 ? (
                              <p className="text-2xs text-muted-foreground">
                                {gt(
                                  "{count, plural, one {{count} older session is not loaded in this view.} other {{count} older sessions are not loaded in this view.}}",
                                  { count: unloadedCount },
                                )}
                              </p>
                            ) : null}
                          </div>
                        </div>
                      </div>
                    ) : null}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </SettingsPageContainer>

      <ManualAddProjectDialog
        open={activeDialog === "add"}
        onOpenChange={closeActiveDialog}
        environmentId={actionEnvironmentId}
        environmentLabel={actionEnvironmentLabel}
      />
      <DirectoryScanDialog
        open={activeDialog === "scan"}
        onOpenChange={closeActiveDialog}
        environmentId={actionEnvironmentId}
        environmentLabel={actionEnvironmentLabel}
      />
      <ExternalProjectImportDialog
        open={activeDialog === "import"}
        onOpenChange={closeActiveDialog}
        environmentId={actionEnvironmentId}
        environmentLabel={actionEnvironmentLabel}
      />

      <AlertDialog
        open={deleteTargetKeys !== null && deleteTargets.length > 0}
        onOpenChange={(open) => {
          if (!open && !isDeleting) setDeleteTargetKeys(null);
        }}
      >
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {deleteSummary.projectCount === 1
                ? gt("Delete project?")
                : gt("Delete {count} projects?", { count: deleteSummary.projectCount })}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {deleteSummary.threadCount > 0
                ? gt(
                    "This permanently deletes {projects, plural, one {{projects} project} other {{projects} projects}} and {threads, plural, one {{threads} session} other {{threads} sessions}} from the app. Files on disk are not touched.",
                    {
                      projects: deleteSummary.projectCount,
                      threads: deleteSummary.threadCount,
                    },
                  )
                : gt(
                    "This permanently deletes {projects, plural, one {{projects} project} other {{projects} projects}} from the app. Files on disk are not touched.",
                    { projects: deleteSummary.projectCount },
                  )}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="outline" size="sm" disabled={isDeleting} />}>
              <T>Cancel</T>
            </AlertDialogClose>
            <Button
              type="button"
              variant="destructive"
              size="sm"
              disabled={isDeleting}
              onClick={() => void handleConfirmDelete()}
            >
              {isDeleting ? <T>Deleting...</T> : <T>Delete permanently</T>}
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </>
  );
}
