import { isAtomCommandInterrupted } from "@t3tools/client-runtime/state/runtime";
import {
  AuthOrchestrationOperateScope,
  CommandId,
  type AgentSessionSource,
  type EnvironmentId,
  type ProviderDriverKind,
} from "@t3tools/contracts";
import { FolderSearchIcon, SearchIcon, XIcon } from "lucide-react";
import { T, useGT, Var } from "gt-react";
import { useEffect, useRef, useState } from "react";

import { newProjectId } from "../../lib/utils";
import {
  resolveOnboardingProjectId,
  splitOnboardingProjectPath,
} from "../../onboarding/projectImport.logic";
import { agentSessionImport, agentSessionScanCommand } from "../../state/agentSessions";
import { readProjects } from "../../state/entities";
import { projectEnvironment } from "../../state/projects";
import { readEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { InputGroup, InputGroupAddon, InputGroupInput } from "../ui/input-group";
import { Spinner } from "../ui/spinner";
import { toastManager } from "../ui/toast";
import {
  POST_SIGNIN_IMPORT_PAGE_SIZE,
  POST_SIGNIN_IMPORT_SEARCH_THRESHOLD,
  filterPostSignInImportCandidates,
  selectPostSignInImportCandidates,
  toAgentSessionSources,
  type PostSignInImportCandidate,
  type PostSignInImportFilter,
} from "./postSignInProjectImport.logic";

function formatSourceLabel(source: AgentSessionSource): string {
  if (source === "codex") return "Codex";
  if (source === "claudeAgent") return "Claude Code";
  return "Pi";
}

export interface PostSignInImportProgress {
  readonly completed: number;
  readonly total: number;
}

export interface PostSignInProjectImportDialogProps {
  readonly open: boolean;
  readonly candidates: ReadonlyArray<PostSignInImportCandidate>;
  readonly selectedPaths: ReadonlySet<string>;
  readonly isImporting: boolean;
  readonly importProgress?: PostSignInImportProgress | null | undefined;
  readonly onTogglePath: (path: string, checked: boolean) => void;
  readonly onSetPathsSelected: (paths: ReadonlyArray<string>, checked: boolean) => void;
  readonly onImport: () => void;
  readonly onDismiss: () => void;
}

export function PostSignInProjectImportDialog({
  open,
  candidates,
  selectedPaths,
  isImporting,
  importProgress,
  onTogglePath,
  onSetPathsSelected,
  onImport,
  onDismiss,
}: PostSignInProjectImportDialogProps) {
  const gt = useGT();
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<PostSignInImportFilter>("all");
  const [visibleLimit, setVisibleLimit] = useState(POST_SIGNIN_IMPORT_PAGE_SIZE);

  const resetTransientState = () => {
    setQuery("");
    setFilter("all");
    setVisibleLimit(POST_SIGNIN_IMPORT_PAGE_SIZE);
  };

  const handleClose = () => {
    resetTransientState();
    onDismiss();
  };

  const totalThreads = candidates.reduce((sum, item) => sum + item.importableThreadCount, 0);
  const newCount = candidates.filter((item) => item.isNewProject).length;
  const hasMixedStatus = newCount > 0 && newCount < candidates.length;
  const selectedItems = candidates.filter((item) => selectedPaths.has(item.candidate.path));
  const selectedCount = selectedItems.length;
  const selectedThreadCount = selectedItems.reduce(
    (sum, item) => sum + item.importableThreadCount,
    0,
  );
  const showSearchAndFilters = candidates.length > POST_SIGNIN_IMPORT_SEARCH_THRESHOLD;

  const filteredCandidates = showSearchAndFilters
    ? filterPostSignInImportCandidates({ candidates, query, filter, selectedPaths })
    : candidates;
  const visibleCandidates = filteredCandidates.slice(0, visibleLimit);
  const remainingCount = Math.max(0, filteredCandidates.length - visibleCandidates.length);
  const nextBatchSize = Math.min(POST_SIGNIN_IMPORT_PAGE_SIZE, remainingCount);

  const isFiltered = showSearchAndFilters && (query.trim().length > 0 || filter !== "all");
  const filteredSelectedCount = filteredCandidates.filter((item) =>
    selectedPaths.has(item.candidate.path),
  ).length;
  const allFilteredSelected =
    filteredCandidates.length > 0 && filteredSelectedCount === filteredCandidates.length;

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen && !isImporting) {
          handleClose();
        }
      }}
    >
      <DialogPopup className="max-h-[85vh] max-w-lg">
        <DialogHeader>
          <div className="flex items-start gap-3">
            <div className="mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-lg border border-border/70 bg-muted/50 text-foreground">
              <FolderSearchIcon className="size-4" />
            </div>
            <div className="min-w-0 flex-1 space-y-1">
              <DialogTitle>
                <T>Import local projects and sessions?</T>
              </DialogTitle>
              <DialogDescription>
                {gt(
                  "Found {projects} with {sessions} on this computer. Select what you want to import now.",
                  {
                    projects: gt(
                      "{count, plural, one {{count} project} other {{count} projects}}",
                      { count: candidates.length },
                    ),
                    sessions: gt(
                      "{count, plural, one {{count} recent session} other {{count} recent sessions}}",
                      { count: totalThreads },
                    ),
                  },
                )}
              </DialogDescription>
            </div>
          </div>

          {showSearchAndFilters ? (
            <div className="mt-3 space-y-2">
              <InputGroup>
                <InputGroupAddon align="inline-start">
                  <SearchIcon className="size-3.5" aria-hidden />
                </InputGroupAddon>
                <InputGroupInput
                  type="search"
                  size="sm"
                  value={query}
                  disabled={isImporting}
                  aria-label={gt("Filter projects")}
                  placeholder={gt("Filter projects by name or path…")}
                  onChange={(event) => {
                    setQuery(event.target.value);
                    setVisibleLimit(POST_SIGNIN_IMPORT_PAGE_SIZE);
                  }}
                />
                {query.length > 0 ? (
                  <InputGroupAddon align="inline-end">
                    <Button
                      type="button"
                      size="icon-xs"
                      variant="ghost"
                      disabled={isImporting}
                      aria-label={gt("Clear filter")}
                      onClick={() => {
                        setQuery("");
                        setVisibleLimit(POST_SIGNIN_IMPORT_PAGE_SIZE);
                      }}
                    >
                      <XIcon className="size-3.5" />
                    </Button>
                  </InputGroupAddon>
                ) : null}
              </InputGroup>

              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1">
                  <Button
                    type="button"
                    size="xs"
                    variant={filter === "all" ? "secondary" : "ghost"}
                    disabled={isImporting}
                    onClick={() => {
                      setFilter("all");
                      setVisibleLimit(POST_SIGNIN_IMPORT_PAGE_SIZE);
                    }}
                  >
                    {gt("All ({count})", { count: candidates.length })}
                  </Button>
                  {hasMixedStatus ? (
                    <Button
                      type="button"
                      size="xs"
                      variant={filter === "new" ? "secondary" : "ghost"}
                      disabled={isImporting}
                      onClick={() => {
                        setFilter("new");
                        setVisibleLimit(POST_SIGNIN_IMPORT_PAGE_SIZE);
                      }}
                    >
                      {gt("New ({count})", { count: newCount })}
                    </Button>
                  ) : null}
                  <Button
                    type="button"
                    size="xs"
                    variant={filter === "selected" ? "secondary" : "ghost"}
                    disabled={isImporting}
                    onClick={() => {
                      setFilter("selected");
                      setVisibleLimit(POST_SIGNIN_IMPORT_PAGE_SIZE);
                    }}
                  >
                    {gt("Selected ({count})", { count: selectedCount })}
                  </Button>
                </div>

                {filteredCandidates.length > 0 ? (
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost"
                    disabled={isImporting}
                    onClick={() =>
                      onSetPathsSelected(
                        filteredCandidates.map((item) => item.candidate.path),
                        !allFilteredSelected,
                      )
                    }
                  >
                    {isFiltered
                      ? allFilteredSelected
                        ? gt("Clear matching")
                        : gt("Select matching")
                      : allFilteredSelected
                        ? gt("Clear selection")
                        : gt("Select all")}
                  </Button>
                ) : null}
              </div>
            </div>
          ) : candidates.length > 1 ? (
            <div className="mt-2 flex items-center justify-between text-xs text-muted-foreground">
              <span>
                <T>
                  <Var>{selectedCount}</Var> of <Var>{candidates.length}</Var> selected
                </T>
              </span>
              <Button
                type="button"
                size="xs"
                variant="ghost"
                disabled={isImporting}
                onClick={() =>
                  onSetPathsSelected(
                    candidates.map((item) => item.candidate.path),
                    !allFilteredSelected,
                  )
                }
              >
                {allFilteredSelected ? gt("Clear selection") : gt("Select all")}
              </Button>
            </div>
          ) : null}
        </DialogHeader>

        <DialogPanel>
          {visibleCandidates.length === 0 ? (
            <div className="rounded-lg border border-dashed border-border/80 px-4 py-8 text-center text-xs text-muted-foreground">
              <T>No projects match the current filter.</T>
            </div>
          ) : (
            <div className="space-y-2">
              <div className="divide-y divide-border/70 overflow-hidden rounded-lg border border-border/80 bg-card/40">
                {visibleCandidates.map((item) => {
                  const { candidate, isNewProject, importableThreadCount } = item;
                  const checked = selectedPaths.has(candidate.path);
                  const { name, parent } = splitOnboardingProjectPath(candidate.path);
                  return (
                    <label
                      key={candidate.path}
                      className="flex cursor-pointer items-start gap-3 px-3 py-2.5 transition-colors hover:bg-muted/40"
                    >
                      <Checkbox
                        className="mt-0.5 shrink-0"
                        checked={checked}
                        disabled={isImporting}
                        onCheckedChange={(nextChecked) =>
                          onTogglePath(candidate.path, nextChecked === true)
                        }
                      />
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="truncate text-sm font-medium text-foreground">
                            {candidate.title || name}
                          </span>
                          {!isNewProject ? (
                            <Badge size="sm" variant="secondary">
                              <T>Existing project</T>
                            </Badge>
                          ) : null}
                        </div>
                        {parent ? (
                          <p className="truncate text-xs text-muted-foreground">{parent}</p>
                        ) : null}
                      </div>
                      <div className="flex shrink-0 flex-col items-end gap-1 text-right">
                        <div className="flex flex-wrap justify-end gap-1">
                          {candidate.sources.map((source) => (
                            <Badge key={source} size="sm" variant="outline">
                              {formatSourceLabel(source)}
                            </Badge>
                          ))}
                        </div>
                        <span className="text-2xs text-muted-foreground tabular-nums">
                          {gt("{count, plural, one {{count} session} other {{count} sessions}}", {
                            count: importableThreadCount,
                          })}
                        </span>
                      </div>
                    </label>
                  );
                })}
              </div>

              {remainingCount > 0 ? (
                <div className="flex flex-wrap items-center justify-between gap-2 px-1 text-xs text-muted-foreground">
                  <span className="tabular-nums">
                    {gt("Showing {shown} of {total}", {
                      shown: visibleCandidates.length,
                      total: filteredCandidates.length,
                    })}
                  </span>
                  <div className="flex items-center gap-1.5">
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      disabled={isImporting}
                      onClick={() =>
                        setVisibleLimit((current) => current + POST_SIGNIN_IMPORT_PAGE_SIZE)
                      }
                    >
                      {gt("Show {count} more", { count: nextBatchSize })}
                    </Button>
                    {remainingCount > POST_SIGNIN_IMPORT_PAGE_SIZE ? (
                      <Button
                        type="button"
                        size="xs"
                        variant="ghost"
                        disabled={isImporting}
                        onClick={() => setVisibleLimit(filteredCandidates.length)}
                      >
                        <T>Show all</T>
                      </Button>
                    ) : null}
                  </div>
                </div>
              ) : null}
            </div>
          )}
        </DialogPanel>

        <DialogFooter className="sm:items-center sm:justify-between">
          <span className="text-xs text-muted-foreground tabular-nums">
            {selectedCount > 0
              ? gt(
                  "{count, plural, one {{count} recent session selected} other {{count} recent sessions selected}}",
                  { count: selectedThreadCount },
                )
              : null}
          </span>
          <div className="flex flex-col-reverse gap-2 sm:flex-row">
            <Button type="button" variant="outline" disabled={isImporting} onClick={handleClose}>
              <T>Not now</T>
            </Button>
            <Button
              type="button"
              disabled={selectedCount === 0 || isImporting}
              onClick={() => {
                resetTransientState();
                onImport();
              }}
            >
              {isImporting ? (
                <>
                  <Spinner className="size-3.5" />
                  {importProgress && importProgress.total > 1
                    ? gt("Importing {completed}/{total}…", {
                        completed: importProgress.completed,
                        total: importProgress.total,
                      })
                    : gt("Importing…")}
                </>
              ) : (
                gt(
                  "{count, plural, one {Import {count} project} other {Import {count} projects}}",
                  {
                    count: selectedCount,
                  },
                )
              )}
            </Button>
          </div>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

export function usePostSignInProjectImportPrompt(environmentId: EnvironmentId) {
  const gt = useGT();
  const scanAgentSessions = useAtomCommand(agentSessionScanCommand, { reportFailure: false });
  const createProject = useAtomCommand(projectEnvironment.create, { reportFailure: false });
  const importThreads = useAtomCommand(agentSessionImport, { reportFailure: false });

  const [candidates, setCandidates] = useState<ReadonlyArray<PostSignInImportCandidate>>([]);
  const [selectedPaths, setSelectedPaths] = useState<ReadonlySet<string>>(() => new Set());
  const [open, setOpen] = useState(false);
  const [isScanning, setIsScanning] = useState(false);
  const [isImporting, setIsImporting] = useState(false);
  const [importProgress, setImportProgress] = useState<PostSignInImportProgress | null>(null);

  const pendingDriversRef = useRef<Set<ProviderDriverKind>>(new Set());
  const scheduledRef = useRef(false);
  const scanGenerationRef = useRef(0);
  const mountedRef = useRef(true);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tracks mount lifetime so async scans drop results after unmount
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      scanGenerationRef.current += 1;
    };
  }, []);

  const runScan = async (
    drivers: ReadonlyArray<ProviderDriverKind>,
    options?: { readonly notifyWhenEmpty?: boolean },
  ) => {
    if (toAgentSessionSources(drivers).length === 0) return;
    if (!readEnvironmentScope(environmentId, AuthOrchestrationOperateScope)) return;

    const generation = (scanGenerationRef.current += 1);
    if (options?.notifyWhenEmpty) setIsScanning(true);
    const scanResult = await scanAgentSessions({ environmentId, input: {} });
    if (!mountedRef.current || generation !== scanGenerationRef.current) return;
    if (options?.notifyWhenEmpty) setIsScanning(false);

    if (scanResult._tag !== "Success") {
      if (options?.notifyWhenEmpty && !isAtomCommandInterrupted(scanResult)) {
        toastManager.add({
          type: "error",
          title: gt("Could not scan local sessions"),
          description: gt("Try again in a moment."),
        });
      }
      return;
    }

    const selection = selectPostSignInImportCandidates({
      candidates: scanResult.value.candidates,
      existingProjects: readProjects(),
      environmentId,
      drivers,
    });
    if (selection.candidates.length === 0) {
      if (options?.notifyWhenEmpty) {
        toastManager.add({
          type: "info",
          title: gt("No new local projects or sessions found"),
          description: gt(
            "All recent local sessions for this account have already been imported, or none were detected.",
          ),
        });
      }
      return;
    }

    setCandidates(selection.candidates);
    setSelectedPaths(new Set(selection.defaultSelectedPaths));
    setOpen(true);
  };

  const triggerScanForDrivers = (drivers: ReadonlyArray<ProviderDriverKind>) => {
    for (const driver of drivers) {
      if (toAgentSessionSources([driver]).length > 0) {
        pendingDriversRef.current.add(driver);
      }
    }
    if (pendingDriversRef.current.size === 0 || scheduledRef.current) return;
    scheduledRef.current = true;
    queueMicrotask(() => {
      scheduledRef.current = false;
      const batch = [...pendingDriversRef.current];
      pendingDriversRef.current.clear();
      if (batch.length > 0) {
        void runScan(batch);
      }
    });
  };

  const triggerManualScanForDrivers = (drivers: ReadonlyArray<ProviderDriverKind>) => {
    if (isScanning || isImporting) return;
    void runScan(drivers, { notifyWhenEmpty: true });
  };

  const handleTogglePath = (path: string, checked: boolean) => {
    setSelectedPaths((prev) => {
      const next = new Set(prev);
      if (checked) next.add(path);
      else next.delete(path);
      return next;
    });
  };

  const handleSetPathsSelected = (paths: ReadonlyArray<string>, checked: boolean) => {
    setSelectedPaths((prev) => {
      const next = new Set(prev);
      for (const path of paths) {
        if (checked) next.add(path);
        else next.delete(path);
      }
      return next;
    });
  };

  const handleDismiss = () => {
    if (isImporting) return;
    setOpen(false);
  };

  const handleImport = async () => {
    if (isImporting) return;
    const chosen = candidates.filter((item) => selectedPaths.has(item.candidate.path));
    if (chosen.length === 0) return;
    if (!readEnvironmentScope(environmentId, AuthOrchestrationOperateScope)) return;

    setIsImporting(true);
    setImportProgress({ completed: 0, total: chosen.length });
    let importedProjects = 0;
    let importedThreads = 0;
    let skippedThreads = 0;

    for (const [index, item] of chosen.entries()) {
      if (!mountedRef.current) return;
      const { candidate } = item;
      let projectId = resolveOnboardingProjectId(readProjects(), environmentId, candidate);
      if (projectId === null) {
        const nextProjectId = newProjectId();
        const createResult = await createProject({
          environmentId,
          input: {
            projectId: nextProjectId,
            commandId: CommandId.make(`post-signin:project:create:${nextProjectId}`),
            title: candidate.title,
            workspaceRoot: candidate.path,
            createWorkspaceRootIfMissing: false,
            defaultModelSelection: null,
          },
        });
        if (!mountedRef.current) return;
        if (createResult._tag !== "Success") {
          if (isAtomCommandInterrupted(createResult)) break;
          setImportProgress({ completed: index + 1, total: chosen.length });
          continue;
        }
        projectId = nextProjectId;
      }

      const importResult = await importThreads({
        environmentId,
        input: { projectId, expectedWorkspaceRoot: candidate.path },
      });
      if (!mountedRef.current) return;
      if (importResult._tag === "Success") {
        importedProjects += 1;
        importedThreads += importResult.value.importedCount;
        skippedThreads += importResult.value.skippedCount;
      } else if (isAtomCommandInterrupted(importResult)) {
        break;
      }
      setImportProgress({ completed: index + 1, total: chosen.length });
    }

    setIsImporting(false);
    setImportProgress(null);
    setOpen(false);

    if (importedProjects > 0 || importedThreads > 0) {
      toastManager.add({
        type: skippedThreads > 0 ? "warning" : "success",
        title: gt("Imported local projects and sessions"),
        description:
          skippedThreads > 0
            ? gt(
                "Imported {threads} recent sessions across {projects} projects ({skipped} could not be imported).",
                {
                  threads: importedThreads,
                  projects: importedProjects,
                  skipped: skippedThreads,
                },
              )
            : gt("Imported {threads} recent sessions across {projects} projects.", {
                threads: importedThreads,
                projects: importedProjects,
              }),
      });
    } else {
      toastManager.add({
        type: "warning",
        title: gt("Could not import sessions"),
        description: gt("No recent sessions were imported from the selected projects."),
      });
    }
  };

  return {
    isScanning,
    triggerScanForDrivers,
    triggerManualScanForDrivers,
    dialogProps: {
      open,
      candidates,
      selectedPaths,
      isImporting,
      importProgress,
      onTogglePath: handleTogglePath,
      onSetPathsSelected: handleSetPathsSelected,
      onImport: () => void handleImport(),
      onDismiss: handleDismiss,
    } satisfies PostSignInProjectImportDialogProps,
  };
}
