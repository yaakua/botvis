import { useAtomValue } from "@effect/atom-react";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  AuthOrchestrationOperateScope,
  type EnvironmentId,
  type ExternalProjectSource,
  type ProjectDiscoveryDiscoverExternalResult,
} from "@t3tools/contracts";
import { T, useGT, Var } from "gt-react";
import {
  AlertCircleIcon,
  GitBranchIcon,
  LoaderCircleIcon,
  RefreshCwIcon,
  SearchIcon,
} from "lucide-react";
import { useEffect, useState } from "react";

import { errorToastDescription } from "~/components/errors/ErrorDetails";
import { Alert, AlertDescription } from "../components/ui/alert";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { Checkbox } from "../components/ui/checkbox";
import {
  Dialog,
  DialogAction,
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../components/ui/dialog";
import { Input } from "../components/ui/input";
import { Switch } from "../components/ui/switch";
import { stackedThreadToast, toastManager } from "../components/ui/toast";
import { newProjectId } from "../lib/utils";
import { projectEnvironment } from "../state/projects";
import { readEnvironmentScope, useEnvironmentScope } from "../state/session";
import { useAtomCommand } from "../state/use-atom-command";
import {
  countExternalProjectsBySource,
  defaultSelectedExternalProjectPaths,
  EXTERNAL_PROJECT_SOURCE_LABELS,
  filterExternalProjects,
  isExternalProjectSelectable,
  toggleAllSelectionKeys,
  toggleSelectionKey,
} from "./projectManagement.logic";

export function ExternalProjectImportDialog({
  open,
  onOpenChange,
  environmentId,
  environmentLabel,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly environmentId: EnvironmentId | null;
  readonly environmentLabel: string | null;
}) {
  const gt = useGT();
  const canDiscover = useAtomValue(
    projectEnvironment.discoverExternal.permissionAtom(environmentId),
  );
  const canCreate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const discoverExternal = useAtomCommand(projectEnvironment.discoverExternal, {
    reportFailure: false,
  });
  const createProject = useAtomCommand(projectEnvironment.create, { reportFailure: false });

  const [result, setResult] = useState<ProjectDiscoveryDiscoverExternalResult | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [scanRevision, setScanRevision] = useState(0);
  const [completedRevision, setCompletedRevision] = useState(-1);
  const [activeSource, setActiveSource] = useState<ExternalProjectSource | "all">("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [onlyExisting, setOnlyExisting] = useState(true);
  const [hideAlreadyAdded, setHideAlreadyAdded] = useState(false);
  const [selectedPaths, setSelectedPaths] = useState<ReadonlySet<string>>(() => new Set());
  const [isImporting, setIsImporting] = useState(false);

  const isScanning =
    open && environmentId !== null && canDiscover && completedRevision < scanRevision;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fetches host-side external app projects over RPC when the dialog opens or rescans
  useEffect(() => {
    if (!open || environmentId === null || !canDiscover) return;
    let cancelled = false;
    const revision = scanRevision;
    void discoverExternal({ environmentId, input: {} }).then((response) => {
      if (cancelled) return;
      setCompletedRevision(revision);
      if (response._tag !== "Success") {
        if (!isAtomCommandInterrupted(response)) {
          const error = squashAtomCommandFailure(response);
          setErrorMessage(
            error instanceof Error ? error.message : gt("Could not discover external projects."),
          );
        }
        return;
      }
      setErrorMessage(null);
      setResult(response.value);
      setActiveSource("all");
      setSelectedPaths(defaultSelectedExternalProjectPaths(response.value.projects));
    });
    return () => {
      cancelled = true;
    };
  }, [open, environmentId, canDiscover, scanRevision, discoverExternal, gt]);

  const projects = result?.projects ?? [];
  const detectedSources = result?.detectedSources ?? [];
  const sourceCounts = countExternalProjectsBySource(projects, {
    onlyExisting,
    hideAlreadyAdded,
  });
  const filteredProjects = filterExternalProjects(projects, {
    source: activeSource,
    query: searchQuery,
    onlyExisting,
    hideAlreadyAdded,
  });
  const selectableVisiblePaths = filteredProjects
    .filter(isExternalProjectSelectable)
    .map((project) => project.path);
  const allVisibleSelected =
    selectableVisiblePaths.length > 0 &&
    selectableVisiblePaths.every((path) => selectedPaths.has(path));
  const selectedProjects = projects.filter(
    (project) => isExternalProjectSelectable(project) && selectedPaths.has(project.path),
  );

  const handleClose = (nextOpen: boolean) => {
    if (!nextOpen && !isImporting) {
      setSearchQuery("");
      setErrorMessage(null);
      setCompletedRevision(-1);
    }
    onOpenChange(nextOpen);
  };

  const handleRescan = () => {
    if (isScanning || isImporting || !canDiscover) return;
    setErrorMessage(null);
    setScanRevision((value) => value + 1);
  };

  const handleImportSelected = async () => {
    if (
      isImporting ||
      environmentId === null ||
      selectedProjects.length === 0 ||
      !readEnvironmentScope(environmentId, AuthOrchestrationOperateScope)
    ) {
      return;
    }

    setIsImporting(true);
    let importedCount = 0;
    let failedCount = 0;
    let firstError: unknown = null;
    const importedPaths = new Set<string>();

    for (const project of selectedProjects) {
      const response = await createProject({
        environmentId,
        input: {
          projectId: newProjectId(),
          title: project.suggestedTitle,
          workspaceRoot: project.path,
          defaultModelSelection: null,
        },
      });
      if (response._tag === "Success") {
        importedCount += 1;
        importedPaths.add(project.path);
      } else if (!isAtomCommandInterrupted(response)) {
        failedCount += 1;
        if (firstError === null) firstError = squashAtomCommandFailure(response);
      }
    }

    setIsImporting(false);
    if (importedCount > 0) {
      setResult((previous) =>
        previous
          ? {
              ...previous,
              projects: previous.projects.map((item) =>
                importedPaths.has(item.path) ? { ...item, alreadyAdded: true } : item,
              ),
            }
          : null,
      );
      setSelectedPaths((previous) => {
        const next = new Set(previous);
        for (const path of importedPaths) next.delete(path);
        return next;
      });
      toastManager.add({
        type: "success",
        title: gt("Projects imported"),
        description: gt(
          "{count, plural, one {Imported {count} project from external apps.} other {Imported {count} projects from external apps.}}",
          { count: importedCount },
        ),
      });
    }

    if (failedCount > 0) {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt(
            "{count, plural, one {Failed to import {count} project} other {Failed to import {count} projects}}",
            { count: failedCount },
          ),
          description: firstError ? errorToastDescription(firstError) : undefined,
        }),
      );
      return;
    }

    if (importedCount > 0) {
      handleClose(false);
    }
  };

  const totalMatchingAllSources = filterExternalProjects(projects, {
    source: "all",
    query: "",
    onlyExisting,
    hideAlreadyAdded,
  }).length;

  return (
    <Dialog open={open} onOpenChange={handleClose}>
      <DialogPopup className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>
            <T>Import projects from external apps</T>
          </DialogTitle>
          <DialogDescription>
            {environmentLabel
              ? gt(
                  "Detect workspaces from T3 Code, Paseo, Orca, Codex, Claude Code, OpenCode, BotVais, VS Code, and Cursor on {environment}.",
                  { environment: environmentLabel },
                )
              : gt(
                  "Detect workspaces from T3 Code, Paseo, Orca, Codex, Claude Code, OpenCode, BotVais, VS Code, and Cursor.",
                )}
          </DialogDescription>
        </DialogHeader>

        <DialogPanel>
          <div className="space-y-4">
            {!canDiscover ? (
              <Alert variant="warning">
                <AlertCircleIcon aria-hidden />
                <AlertDescription>
                  <T>This connection cannot scan local app history on the selected environment.</T>
                </AlertDescription>
              </Alert>
            ) : null}

            {errorMessage ? (
              <Alert variant="error">
                <AlertCircleIcon aria-hidden />
                <AlertDescription>{errorMessage}</AlertDescription>
              </Alert>
            ) : null}

            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1.5">
                <Button
                  type="button"
                  size="xs"
                  variant={activeSource === "all" ? "secondary" : "outline"}
                  disabled={isScanning || isImporting}
                  onClick={() => setActiveSource("all")}
                >
                  {gt("All ({count})", { count: totalMatchingAllSources })}
                </Button>
                {detectedSources.map((source) => (
                  <Button
                    key={source}
                    type="button"
                    size="xs"
                    variant={activeSource === source ? "secondary" : "outline"}
                    disabled={isScanning || isImporting}
                    onClick={() => setActiveSource(source)}
                  >
                    {gt("{label} ({count})", {
                      label: EXTERNAL_PROJECT_SOURCE_LABELS[source],
                      count: sourceCounts.get(source) ?? 0,
                    })}
                  </Button>
                ))}
              </div>
              <Button
                type="button"
                size="xs"
                variant="ghost-muted"
                disabled={isScanning || isImporting || !canDiscover}
                onClick={handleRescan}
              >
                <RefreshCwIcon aria-hidden />
                {isScanning ? <T>Scanning...</T> : <T>Rescan</T>}
              </Button>
            </div>

            <div className="flex flex-wrap items-center gap-3">
              <div className="min-w-44 flex-1">
                <Input
                  size="sm"
                  type="search"
                  aria-label={gt("Filter external projects")}
                  placeholder={gt("Filter by project name, path, or source...")}
                  value={searchQuery}
                  disabled={isImporting}
                  onChange={(event) => setSearchQuery(event.target.value)}
                />
              </div>
              <label className="flex cursor-pointer items-center gap-2 text-xs text-muted-foreground">
                <Switch
                  size="sm"
                  checked={onlyExisting}
                  disabled={isImporting}
                  onCheckedChange={(checked) => setOnlyExisting(Boolean(checked))}
                />
                <span>
                  <T>Existing folders only</T>
                </span>
              </label>
              <label className="flex cursor-pointer items-center gap-2 text-xs text-muted-foreground">
                <Switch
                  size="sm"
                  checked={hideAlreadyAdded}
                  disabled={isImporting}
                  onCheckedChange={(checked) => setHideAlreadyAdded(Boolean(checked))}
                />
                <span>
                  <T>Hide already added</T>
                </span>
              </label>
            </div>

            {isScanning && result === null ? (
              <div className="flex items-center justify-center gap-2 rounded-lg border border-border/60 py-10 text-sm text-muted-foreground">
                <LoaderCircleIcon aria-hidden className="size-4 animate-spin" />
                <T>Scanning installed apps for projects...</T>
              </div>
            ) : filteredProjects.length > 0 ? (
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
                  <span>
                    {gt("{selected} of {total} selected", {
                      selected: selectedProjects.length,
                      total: projects.filter(isExternalProjectSelectable).length,
                    })}
                  </span>
                  <div className="flex items-center gap-1.5">
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      disabled={isImporting || selectableVisiblePaths.length === 0}
                      onClick={() =>
                        setSelectedPaths((previous) =>
                          toggleAllSelectionKeys(previous, selectableVisiblePaths),
                        )
                      }
                    >
                      {allVisibleSelected ? <T>Deselect visible</T> : <T>Select all visible</T>}
                    </Button>
                    <Button
                      type="button"
                      size="xs"
                      variant="ghost-muted"
                      disabled={isImporting || selectedPaths.size === 0}
                      onClick={() => setSelectedPaths(new Set())}
                    >
                      <T>Clear</T>
                    </Button>
                  </div>
                </div>

                <div className="grid max-h-72 gap-1.5 overflow-y-auto pr-0.5">
                  {filteredProjects.map((project) => {
                    const selectable = isExternalProjectSelectable(project);
                    const checked = selectable && selectedPaths.has(project.path);
                    return (
                      <label
                        key={project.path}
                        className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-border/60 bg-background/80 px-3 py-2 text-left transition-colors hover:bg-accent/35 has-data-disabled:cursor-default has-data-disabled:opacity-65"
                      >
                        <div className="pt-0.5">
                          <Checkbox
                            checked={checked}
                            disabled={!selectable || isImporting}
                            onCheckedChange={() =>
                              setSelectedPaths((previous) =>
                                toggleSelectionKey(previous, project.path),
                              )
                            }
                          />
                        </div>
                        <div className="min-w-0 flex-1 space-y-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="truncate text-sm font-medium text-foreground">
                              {project.suggestedTitle}
                            </span>
                            {project.sources.map((source) => (
                              <Badge key={source} variant="secondary" size="sm">
                                {EXTERNAL_PROJECT_SOURCE_LABELS[source]}
                              </Badge>
                            ))}
                            {project.isGitRepo ? (
                              <Badge variant="outline" size="sm">
                                <GitBranchIcon aria-hidden />
                                <T>Git</T>
                              </Badge>
                            ) : null}
                            {!project.existsOnDisk ? (
                              <Badge variant="warning" size="sm">
                                <T>Missing on disk</T>
                              </Badge>
                            ) : null}
                            {project.alreadyAdded ? (
                              <Badge variant="secondary" size="sm">
                                <T>Already added</T>
                              </Badge>
                            ) : null}
                          </div>
                          <p className="truncate font-mono text-xs text-muted-foreground">
                            {project.displayPath}
                          </p>
                        </div>
                      </label>
                    );
                  })}
                </div>
              </div>
            ) : (
              <div className="flex flex-col items-center gap-1.5 rounded-lg border border-dashed border-border/70 py-10 text-center text-xs text-muted-foreground">
                <SearchIcon aria-hidden className="size-4 opacity-70" />
                <p>
                  {projects.length === 0
                    ? gt("No projects were detected from external apps on this machine.")
                    : gt("No external projects match your current filters.")}
                </p>
              </div>
            )}
          </div>
        </DialogPanel>

        <DialogFooter>
          <DialogClose render={<Button variant="outline" size="sm" disabled={isImporting} />}>
            <T>Cancel</T>
          </DialogClose>
          <DialogAction
            size="sm"
            disabled={isImporting || !canCreate || selectedProjects.length === 0}
            onClick={() => void handleImportSelected()}
          >
            {isImporting ? (
              <T>Importing...</T>
            ) : (
              <T>
                Import <Var>{selectedProjects.length}</Var> projects
              </T>
            )}
          </DialogAction>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
