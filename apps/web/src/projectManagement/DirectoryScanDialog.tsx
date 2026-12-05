import { useAtomValue } from "@effect/atom-react";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  AuthOrchestrationOperateScope,
  type DiscoveredDirectoryProject,
  type EnvironmentId,
  type ProjectDiscoveryScanDirectoryResult,
} from "@t3tools/contracts";
import { T, useGT, Var } from "gt-react";
import {
  AlertCircleIcon,
  FolderSearchIcon,
  GitBranchIcon,
  LoaderCircleIcon,
  SearchIcon,
} from "lucide-react";
import { useId, useState } from "react";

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
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "../components/ui/select";
import { stackedThreadToast, toastManager } from "../components/ui/toast";
import { newProjectId } from "../lib/utils";
import { projectEnvironment } from "../state/projects";
import { readEnvironmentScope, useEnvironmentScope } from "../state/session";
import { useAtomCommand } from "../state/use-atom-command";
import { DirectoryPathInput } from "./DirectoryPathInput";
import {
  defaultSelectedDirectoryCandidatePaths,
  filterDirectoryCandidates,
  findDuplicateDirectoryCandidatePackageNames,
  formatConfidencePercent,
  getDirectoryCandidateNameOptions,
  isDirectoryCandidateSelectable,
  resolveDirectoryCandidateDirectoryName,
  resolveDirectoryCandidateTitle,
  sortDirectoryCandidates,
  toggleAllSelectionKeys,
  toggleSelectionKey,
} from "./projectManagement.logic";

function candidateKindLabel(
  kind: DiscoveredDirectoryProject["kind"],
  gt: ReturnType<typeof useGT>,
): string {
  switch (kind) {
    case "git":
      return gt("Git");
    case "git-worktree":
      return gt("Worktree");
    case "monorepo":
      return gt("Monorepo");
    case "package":
      return gt("Package");
    case "project":
      return gt("Project");
  }
}

export function DirectoryScanDialog({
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
  const rootInputId = useId();
  const candidateIdPrefix = useId();
  const canScan = useAtomValue(projectEnvironment.scanDirectory.permissionAtom(environmentId));
  const canCreate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const scanDirectory = useAtomCommand(projectEnvironment.scanDirectory, { reportFailure: false });
  const createProject = useAtomCommand(projectEnvironment.create, { reportFailure: false });

  const [rootPath, setRootPath] = useState("");
  const [maxDepth, setMaxDepth] = useState<"1" | "2" | "3">("1");
  const [scanResult, setScanResult] = useState<ProjectDiscoveryScanDirectoryResult | null>(null);
  const [scanError, setScanError] = useState<string | null>(null);
  const [isScanning, setIsScanning] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedPaths, setSelectedPaths] = useState<ReadonlySet<string>>(() => new Set());
  const [titleOverrides, setTitleOverrides] = useState<ReadonlyMap<string, string>>(
    () => new Map(),
  );
  const [isAdding, setIsAdding] = useState(false);

  const candidates = sortDirectoryCandidates(scanResult?.candidates ?? []);
  const duplicatePackageNames = findDuplicateDirectoryCandidatePackageNames(candidates);
  const filteredCandidates = filterDirectoryCandidates(candidates, searchQuery, titleOverrides);
  const selectableVisiblePaths = filteredCandidates
    .filter(isDirectoryCandidateSelectable)
    .map((candidate) => candidate.path);
  const allVisibleSelected =
    selectableVisiblePaths.length > 0 &&
    selectableVisiblePaths.every((path) => selectedPaths.has(path));
  const selectedCandidates = candidates.filter(
    (candidate) => isDirectoryCandidateSelectable(candidate) && selectedPaths.has(candidate.path),
  );

  const handleClose = (nextOpen: boolean) => {
    if (!nextOpen && !isAdding) {
      setSearchQuery("");
      setScanError(null);
    }
    onOpenChange(nextOpen);
  };

  const handleScan = async () => {
    const trimmed = rootPath.trim();
    if (!trimmed || environmentId === null || !canScan || isScanning) return;
    setIsScanning(true);
    setScanError(null);

    const result = await scanDirectory({
      environmentId,
      input: {
        rootPath: trimmed,
        maxDepth: Number(maxDepth),
      },
    });
    setIsScanning(false);

    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        setScanError(error instanceof Error ? error.message : gt("Directory scan failed."));
      }
      return;
    }

    setScanResult(result.value);
    setSelectedPaths(defaultSelectedDirectoryCandidatePaths(result.value.candidates));
    setTitleOverrides(new Map());
  };

  const handleAddSelected = async () => {
    if (
      isAdding ||
      environmentId === null ||
      selectedCandidates.length === 0 ||
      !readEnvironmentScope(environmentId, AuthOrchestrationOperateScope)
    ) {
      return;
    }

    setIsAdding(true);
    let addedCount = 0;
    let failedCount = 0;
    let firstError: unknown = null;
    const addedPaths = new Set<string>();

    for (const candidate of selectedCandidates) {
      const result = await createProject({
        environmentId,
        input: {
          projectId: newProjectId(),
          title: resolveDirectoryCandidateTitle(candidate, titleOverrides),
          workspaceRoot: candidate.path,
          defaultModelSelection: null,
        },
      });
      if (result._tag === "Success") {
        addedCount += 1;
        addedPaths.add(candidate.path);
      } else if (!isAtomCommandInterrupted(result)) {
        failedCount += 1;
        if (firstError === null) firstError = squashAtomCommandFailure(result);
      }
    }

    setIsAdding(false);
    if (addedCount > 0) {
      setScanResult((previous) =>
        previous
          ? {
              ...previous,
              candidates: previous.candidates.map((candidate) =>
                addedPaths.has(candidate.path) ? { ...candidate, alreadyAdded: true } : candidate,
              ),
            }
          : null,
      );
      setSelectedPaths((previous) => {
        const next = new Set(previous);
        for (const path of addedPaths) next.delete(path);
        return next;
      });
      toastManager.add({
        type: "success",
        title: gt("Projects added"),
        description: gt(
          "{count, plural, one {Added {count} project from directory scan.} other {Added {count} projects from directory scan.}}",
          { count: addedCount },
        ),
      });
    }

    if (failedCount > 0) {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt(
            "{count, plural, one {Failed to add {count} project} other {Failed to add {count} projects}}",
            { count: failedCount },
          ),
          description: firstError ? errorToastDescription(firstError) : undefined,
        }),
      );
      return;
    }

    if (addedCount > 0) {
      handleClose(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={handleClose}>
      <DialogPopup className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>
            <T>Scan directory for projects</T>
          </DialogTitle>
          <DialogDescription>
            {environmentLabel
              ? gt(
                  "Find repositories and codebases under a folder on {environment} and add them in one step.",
                  { environment: environmentLabel },
                )
              : gt("Find repositories and codebases under a folder and add them in one step.")}
          </DialogDescription>
        </DialogHeader>

        <DialogPanel>
          <div className="space-y-4">
            {!canScan ? (
              <Alert variant="warning">
                <AlertCircleIcon aria-hidden />
                <AlertDescription>
                  <T>This connection cannot read directories on the selected environment.</T>
                </AlertDescription>
              </Alert>
            ) : null}

            <div className="space-y-2">
              <label htmlFor={rootInputId} className="block text-xs font-medium text-foreground">
                <T>Root directory</T>
              </label>
              <DirectoryPathInput
                inputId={rootInputId}
                environmentId={environmentId}
                value={rootPath}
                onChange={(nextPath) => {
                  setRootPath(nextPath);
                  setScanError(null);
                }}
                placeholder={gt("~/workspace")}
                ariaLabel={gt("Root directory")}
                disabled={isScanning || isAdding || !canScan}
                allowInlineBrowse={false}
                onPickError={setScanError}
                onSubmit={() => void handleScan()}
              />
              <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                <div className="flex items-center gap-2">
                  <span className="text-xs text-muted-foreground">
                    <T>Scan depth</T>
                  </span>
                  <div className="w-36">
                    <Select
                      value={maxDepth}
                      disabled={isScanning || isAdding || !canScan}
                      onValueChange={(value) => {
                        if (value === "1" || value === "2" || value === "3") {
                          setMaxDepth(value);
                        }
                      }}
                    >
                      <SelectTrigger size="xs" aria-label={gt("Scan depth")}>
                        <SelectValue>
                          {maxDepth === "1"
                            ? gt("1 level")
                            : maxDepth === "2"
                              ? gt("2 levels")
                              : gt("3 levels")}
                        </SelectValue>
                      </SelectTrigger>
                      <SelectPopup align="start">
                        <SelectItem value="1">{gt("1 level")}</SelectItem>
                        <SelectItem value="2">{gt("2 levels")}</SelectItem>
                        <SelectItem value="3">{gt("3 levels")}</SelectItem>
                      </SelectPopup>
                    </Select>
                  </div>
                </div>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={isScanning || isAdding || !canScan || rootPath.trim().length === 0}
                  onClick={() => void handleScan()}
                >
                  {isScanning ? (
                    <LoaderCircleIcon aria-hidden className="animate-spin" />
                  ) : (
                    <FolderSearchIcon aria-hidden />
                  )}
                  {isScanning ? <T>Scanning...</T> : <T>Scan</T>}
                </Button>
              </div>
            </div>

            {scanError ? (
              <Alert variant="error">
                <AlertCircleIcon aria-hidden />
                <AlertDescription>{scanError}</AlertDescription>
              </Alert>
            ) : null}

            {scanResult ? (
              <div className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
                  <span>
                    {gt("Found {found} candidate(s) across {scanned} scanned directories.", {
                      found: scanResult.candidates.length,
                      scanned: scanResult.scannedDirectories,
                    })}
                  </span>
                  {scanResult.truncated ? (
                    <Badge variant="warning" size="sm">
                      <T>Truncated at scan limit</T>
                    </Badge>
                  ) : null}
                </div>

                {candidates.length > 0 ? (
                  <>
                    <div className="flex flex-wrap items-center gap-2">
                      <div className="relative min-w-44 flex-1">
                        <Input
                          size="sm"
                          type="search"
                          aria-label={gt("Filter discovered projects")}
                          placeholder={gt("Filter by name, path, or marker...")}
                          value={searchQuery}
                          disabled={isAdding}
                          onChange={(event) => setSearchQuery(event.target.value)}
                        />
                      </div>
                      <Button
                        type="button"
                        size="xs"
                        variant="outline"
                        disabled={isAdding || selectableVisiblePaths.length === 0}
                        onClick={() =>
                          setSelectedPaths((previous) =>
                            toggleAllSelectionKeys(previous, selectableVisiblePaths),
                          )
                        }
                      >
                        {allVisibleSelected ? <T>Deselect visible</T> : <T>Select all new</T>}
                      </Button>
                      <Button
                        type="button"
                        size="xs"
                        variant="ghost-muted"
                        disabled={isAdding || selectedPaths.size === 0}
                        onClick={() => setSelectedPaths(new Set())}
                      >
                        <T>Clear</T>
                      </Button>
                    </div>

                    {filteredCandidates.length > 0 ? (
                      <div className="grid max-h-72 gap-1.5 overflow-y-auto pr-0.5">
                        {filteredCandidates.map((candidate, index) => {
                          const selectable = isDirectoryCandidateSelectable(candidate);
                          const checked = selectable && selectedPaths.has(candidate.path);
                          const topMarkers = candidate.markers.slice(0, 3);
                          const checkboxId = `${candidateIdPrefix}-${index}`;
                          const defaultTitle = resolveDirectoryCandidateDirectoryName(candidate);
                          const selectedTitle = resolveDirectoryCandidateTitle(
                            candidate,
                            titleOverrides,
                          );
                          const nameOptions = getDirectoryCandidateNameOptions(
                            candidate,
                            duplicatePackageNames,
                          );
                          return (
                            <div
                              key={candidate.path}
                              data-disabled={!selectable || isAdding ? "" : undefined}
                              className="flex items-start gap-2.5 rounded-lg border border-border/60 bg-background/80 px-3 py-2 text-left transition-colors hover:bg-accent/35 data-disabled:opacity-65"
                            >
                              <div className="pt-0.5">
                                <Checkbox
                                  id={checkboxId}
                                  checked={checked}
                                  disabled={!selectable || isAdding}
                                  onCheckedChange={() =>
                                    setSelectedPaths((previous) =>
                                      toggleSelectionKey(previous, candidate.path),
                                    )
                                  }
                                />
                              </div>
                              <div className="min-w-0 flex-1 space-y-1">
                                <div className="flex flex-wrap items-center gap-1.5">
                                  {nameOptions.length > 1 ? (
                                    <div className="max-w-60">
                                      <Select
                                        value={selectedTitle}
                                        disabled={!selectable || isAdding}
                                        onValueChange={(value) => {
                                          if (typeof value !== "string" || value.length === 0) {
                                            return;
                                          }
                                          setTitleOverrides((previous) => {
                                            const next = new Map(previous);
                                            if (value === defaultTitle) {
                                              next.delete(candidate.path);
                                            } else {
                                              next.set(candidate.path, value);
                                            }
                                            return next;
                                          });
                                        }}
                                      >
                                        <SelectTrigger
                                          size="xs"
                                          aria-label={gt("Project name for {path}", {
                                            path: candidate.displayPath,
                                          })}
                                        >
                                          <SelectValue>{selectedTitle}</SelectValue>
                                        </SelectTrigger>
                                        <SelectPopup align="start" matchTriggerWidth={false}>
                                          {nameOptions.map((option) => (
                                            <SelectItem
                                              key={`${option.source}:${option.value}`}
                                              value={option.value}
                                            >
                                              <span className="flex items-center justify-between gap-2">
                                                <span className="truncate font-medium">
                                                  {option.value}
                                                </span>
                                                <span className="shrink-0 text-xs text-muted-foreground">
                                                  {option.source === "directory"
                                                    ? gt("Folder")
                                                    : option.isDuplicate
                                                      ? gt("Package (duplicate)")
                                                      : gt("Package")}
                                                </span>
                                              </span>
                                            </SelectItem>
                                          ))}
                                        </SelectPopup>
                                      </Select>
                                    </div>
                                  ) : (
                                    <label
                                      htmlFor={checkboxId}
                                      className={
                                        selectable && !isAdding
                                          ? "cursor-pointer truncate text-sm font-medium text-foreground"
                                          : "truncate text-sm font-medium text-foreground"
                                      }
                                    >
                                      {selectedTitle}
                                    </label>
                                  )}
                                  <Badge variant="secondary" size="sm">
                                    {candidate.kind === "git" ||
                                    candidate.kind === "git-worktree" ? (
                                      <GitBranchIcon aria-hidden />
                                    ) : null}
                                    {candidateKindLabel(candidate.kind, gt)}
                                  </Badge>
                                  {topMarkers.map((marker) => (
                                    <Badge key={marker} variant="outline" size="sm">
                                      {marker}
                                    </Badge>
                                  ))}
                                  <Badge variant="info" size="sm">
                                    {formatConfidencePercent(candidate.confidence)}%
                                  </Badge>
                                  {candidate.alreadyAdded ? (
                                    <Badge variant="secondary" size="sm">
                                      <T>Already added</T>
                                    </Badge>
                                  ) : null}
                                </div>
                                <label
                                  htmlFor={checkboxId}
                                  className={
                                    selectable && !isAdding
                                      ? "block cursor-pointer truncate font-mono text-xs text-muted-foreground"
                                      : "block truncate font-mono text-xs text-muted-foreground"
                                  }
                                >
                                  {candidate.displayPath}
                                </label>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    ) : (
                      <div className="flex flex-col items-center gap-1.5 rounded-lg border border-dashed border-border/70 py-8 text-center text-xs text-muted-foreground">
                        <SearchIcon aria-hidden className="size-4 opacity-70" />
                        <p>
                          <T>No scanned projects match your filter.</T>
                        </p>
                      </div>
                    )}
                  </>
                ) : (
                  <div className="rounded-lg border border-dashed border-border/70 px-4 py-8 text-center text-xs text-muted-foreground">
                    <T>No project folders were detected under this directory.</T>
                  </div>
                )}
              </div>
            ) : null}
          </div>
        </DialogPanel>

        <DialogFooter>
          <DialogClose render={<Button variant="outline" size="sm" disabled={isAdding} />}>
            <T>Cancel</T>
          </DialogClose>
          <DialogAction
            size="sm"
            disabled={isAdding || !canCreate || selectedCandidates.length === 0}
            onClick={() => void handleAddSelected()}
          >
            {isAdding ? (
              <T>Adding...</T>
            ) : (
              <T>
                Add <Var>{selectedCandidates.length}</Var> projects
              </T>
            )}
          </DialogAction>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
