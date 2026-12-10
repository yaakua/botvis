import { useAtomValue } from "@effect/atom-react";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  AuthOrchestrationOperateScope,
  type DiscoveredDirectoryProject,
  type DiscoveredDirectorySubproject,
  type EnvironmentId,
  type ProjectDiscoveryScanDirectoryResult,
} from "@t3tools/contracts";
import { T, useGT, Var } from "gt-react";
import {
  AlertCircleIcon,
  ChevronDownIcon,
  ChevronUpIcon,
  FolderIcon,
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
  defaultSplitDirectoryCandidatePaths,
  filterDirectoryCandidates,
  findDuplicateDirectoryCandidatePackageNames,
  formatConfidencePercent,
  getDirectoryCandidateNameOptions,
  getSelectedDirectoryCandidates,
  getVisibleSelectableDirectoryCandidatePaths,
  hasAnyDirectorySubprojects,
  hasDirectorySubprojects,
  hasSeparateGitRepoSubprojects,
  isDirectoryCandidateSelectable,
  resolveDirectoryCandidateDefaultTitle,
  resolveDirectoryCandidateTitle,
  setAllDirectoryCandidatesSplitMode,
  sortDirectoryCandidates,
  toggleAllSelectionKeys,
  toggleDirectoryCandidateSelection,
  toggleDirectoryCandidateSplitMode,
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
    case "multi-platform":
      return gt("Multi-platform");
    case "package":
      return gt("Package");
    case "project":
      return gt("Project");
  }
}

function CandidateNameControl({
  candidate,
  checkboxId,
  selectable,
  isAdding,
  duplicatePackageNames,
  titleOverrides,
  onTitleOverridesChange,
}: {
  readonly candidate: DiscoveredDirectorySubproject;
  readonly checkboxId: string;
  readonly selectable: boolean;
  readonly isAdding: boolean;
  readonly duplicatePackageNames: ReadonlySet<string>;
  readonly titleOverrides: ReadonlyMap<string, string>;
  readonly onTitleOverridesChange: (
    updater: (previous: ReadonlyMap<string, string>) => ReadonlyMap<string, string>,
  ) => void;
}) {
  const gt = useGT();
  const defaultTitle = resolveDirectoryCandidateDefaultTitle(candidate);
  const selectedTitle = resolveDirectoryCandidateTitle(candidate, titleOverrides);
  const nameOptions = getDirectoryCandidateNameOptions(candidate, duplicatePackageNames);

  if (nameOptions.length > 1) {
    return (
      <div className="max-w-64">
        <Select
          value={selectedTitle}
          disabled={!selectable || isAdding}
          onValueChange={(value) => {
            if (typeof value !== "string" || value.length === 0) {
              return;
            }
            onTitleOverridesChange((previous) => {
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
              <SelectItem key={`${option.source}:${option.value}`} value={option.value}>
                <span className="flex items-center justify-between gap-2">
                  <span className="truncate font-medium">{option.value}</span>
                  <span className="shrink-0 text-xs text-muted-foreground">
                    {option.source === "qualified"
                      ? gt("Parent / Folder")
                      : option.source === "directory"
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
    );
  }

  return (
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
  );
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
  const [splitParentPaths, setSplitParentPaths] = useState<ReadonlySet<string>>(() => new Set());
  const [selectedPaths, setSelectedPaths] = useState<ReadonlySet<string>>(() => new Set());
  const [titleOverrides, setTitleOverrides] = useState<ReadonlyMap<string, string>>(
    () => new Map(),
  );
  const [isAdding, setIsAdding] = useState(false);

  const candidates = sortDirectoryCandidates(scanResult?.candidates ?? []);
  const duplicatePackageNames = findDuplicateDirectoryCandidatePackageNames(candidates);
  const filteredCandidates = filterDirectoryCandidates(candidates, searchQuery, titleOverrides);
  const hasSubprojects = hasAnyDirectorySubprojects(candidates);
  const splittableCandidates = candidates.filter(hasDirectorySubprojects);
  const splitCount = splittableCandidates.filter((candidate) =>
    splitParentPaths.has(candidate.path),
  ).length;
  const globalGroupingMode: "merged" | "split" | "mixed" =
    splitCount === 0 ? "merged" : splitCount === splittableCandidates.length ? "split" : "mixed";
  const selectableVisiblePaths = getVisibleSelectableDirectoryCandidatePaths(
    filteredCandidates,
    splitParentPaths,
  );
  const allVisibleSelected =
    selectableVisiblePaths.length > 0 &&
    selectableVisiblePaths.every((path) => selectedPaths.has(path));
  const selectedCandidates = getSelectedDirectoryCandidates(candidates, selectedPaths);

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

    const initialSplitPaths = defaultSplitDirectoryCandidatePaths(result.value.candidates);
    setScanResult(result.value);
    setSplitParentPaths(initialSplitPaths);
    setSelectedPaths(
      defaultSelectedDirectoryCandidatePaths(result.value.candidates, initialSplitPaths),
    );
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
              candidates: previous.candidates.map((candidate) => ({
                ...candidate,
                alreadyAdded: candidate.alreadyAdded || addedPaths.has(candidate.path),
                ...(candidate.subprojects
                  ? {
                      subprojects: candidate.subprojects.map((subproject) => ({
                        ...subproject,
                        alreadyAdded: subproject.alreadyAdded || addedPaths.has(subproject.path),
                      })),
                    }
                  : {}),
              })),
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
                      {hasSubprojects ? (
                        <div className="w-40">
                          <Select
                            value={globalGroupingMode}
                            disabled={isAdding}
                            onValueChange={(value) => {
                              if (value !== "merged" && value !== "split") return;
                              const next = setAllDirectoryCandidatesSplitMode({
                                candidates,
                                split: value === "split",
                                splitParentPaths,
                                selectedPaths,
                              });
                              setSplitParentPaths(next.splitParentPaths);
                              setSelectedPaths(next.selectedPaths);
                            }}
                          >
                            <SelectTrigger size="xs" aria-label={gt("Subproject grouping")}>
                              <SelectValue>
                                {globalGroupingMode === "merged"
                                  ? gt("Group by parent")
                                  : globalGroupingMode === "split"
                                    ? gt("Split subprojects")
                                    : gt("Custom grouping")}
                              </SelectValue>
                            </SelectTrigger>
                            <SelectPopup align="end" matchTriggerWidth={false}>
                              <SelectItem value="merged">{gt("Group by parent")}</SelectItem>
                              <SelectItem value="split">{gt("Split subprojects")}</SelectItem>
                            </SelectPopup>
                          </Select>
                        </div>
                      ) : null}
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
                          const subprojects = candidate.subprojects ?? [];
                          const hasChildren = subprojects.length > 0;
                          const isSplit = hasChildren && splitParentPaths.has(candidate.path);
                          const checked =
                            !isSplit && selectable && selectedPaths.has(candidate.path);
                          const topMarkers = candidate.markers.slice(0, hasChildren ? 4 : 3);
                          const checkboxId = `${candidateIdPrefix}-${index}`;
                          const separateGitSubrepos =
                            hasChildren && !isSplit && hasSeparateGitRepoSubprojects(candidate);

                          return (
                            <div
                              key={candidate.path}
                              data-disabled={!isSplit && (!selectable || isAdding) ? "" : undefined}
                              className="rounded-lg border border-border/60 bg-background/80 px-3 py-2 text-left transition-colors hover:bg-accent/25 data-disabled:opacity-65"
                            >
                              <div className="flex items-start gap-2.5">
                                <div className="pt-0.5">
                                  {isSplit ? (
                                    <FolderIcon
                                      aria-hidden
                                      className="size-4 text-muted-foreground"
                                    />
                                  ) : (
                                    <Checkbox
                                      id={checkboxId}
                                      checked={checked}
                                      disabled={!selectable || isAdding}
                                      onCheckedChange={() =>
                                        setSelectedPaths((previous) =>
                                          toggleDirectoryCandidateSelection({
                                            targetPath: candidate.path,
                                            candidates,
                                            selectedPaths: previous,
                                          }),
                                        )
                                      }
                                    />
                                  )}
                                </div>
                                <div className="min-w-0 flex-1 space-y-1">
                                  <div className="flex flex-wrap items-center justify-between gap-1.5">
                                    <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                                      {isSplit ? (
                                        <span className="truncate text-sm font-medium text-foreground">
                                          {resolveDirectoryCandidateDefaultTitle(candidate)}
                                        </span>
                                      ) : (
                                        <CandidateNameControl
                                          candidate={candidate}
                                          checkboxId={checkboxId}
                                          selectable={selectable}
                                          isAdding={isAdding}
                                          duplicatePackageNames={duplicatePackageNames}
                                          titleOverrides={titleOverrides}
                                          onTitleOverridesChange={setTitleOverrides}
                                        />
                                      )}
                                      <Badge variant="secondary" size="sm">
                                        {candidate.kind === "git" ||
                                        candidate.kind === "git-worktree" ? (
                                          <GitBranchIcon aria-hidden />
                                        ) : null}
                                        {candidateKindLabel(candidate.kind, gt)}
                                      </Badge>
                                      {!isSplit
                                        ? topMarkers.map((marker) => (
                                            <Badge key={marker} variant="outline" size="sm">
                                              {marker}
                                            </Badge>
                                          ))
                                        : null}
                                      {!isSplit ? (
                                        <Badge variant="info" size="sm">
                                          {formatConfidencePercent(candidate.confidence)}%
                                        </Badge>
                                      ) : null}
                                      {candidate.alreadyAdded ? (
                                        <Badge variant="secondary" size="sm">
                                          <T>Already added</T>
                                        </Badge>
                                      ) : null}
                                    </div>
                                    {hasChildren ? (
                                      <Button
                                        type="button"
                                        size="xs"
                                        variant="ghost-muted"
                                        disabled={isAdding}
                                        className="shrink-0"
                                        onClick={() => {
                                          const next = toggleDirectoryCandidateSplitMode({
                                            candidate,
                                            splitParentPaths,
                                            selectedPaths,
                                          });
                                          setSplitParentPaths(next.splitParentPaths);
                                          setSelectedPaths(next.selectedPaths);
                                        }}
                                      >
                                        {isSplit ? (
                                          <>
                                            <ChevronUpIcon aria-hidden className="size-3.5" />
                                            <T>Merge parent</T>
                                          </>
                                        ) : (
                                          <>
                                            <ChevronDownIcon aria-hidden className="size-3.5" />
                                            {gt("Split ({count})", { count: subprojects.length })}
                                          </>
                                        )}
                                      </Button>
                                    ) : null}
                                  </div>
                                  {isSplit ? (
                                    <div className="truncate font-mono text-xs text-muted-foreground">
                                      {candidate.displayPath}
                                    </div>
                                  ) : (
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
                                  )}
                                  {separateGitSubrepos ? (
                                    <p className="flex items-center gap-1 text-2xs text-muted-foreground">
                                      <GitBranchIcon aria-hidden className="size-3 shrink-0" />
                                      <T>
                                        Subprojects are separate Git repos. Split to use per-repo
                                        worktrees and diffs.
                                      </T>
                                    </p>
                                  ) : null}
                                </div>
                              </div>

                              {isSplit ? (
                                <div className="mt-2 space-y-1.5 border-t border-border/50 pt-2 pl-4">
                                  {subprojects.map((subproject, subIndex) => {
                                    const subSelectable =
                                      isDirectoryCandidateSelectable(subproject);
                                    const subChecked =
                                      subSelectable && selectedPaths.has(subproject.path);
                                    const subCheckboxId = `${candidateIdPrefix}-${index}-sub-${subIndex}`;
                                    const subMarkers = subproject.markers.slice(0, 3);
                                    return (
                                      <div
                                        key={subproject.path}
                                        data-disabled={!subSelectable || isAdding ? "" : undefined}
                                        className="flex items-start gap-2.5 rounded-md border border-border/50 bg-background/60 px-2.5 py-1.5 transition-colors hover:bg-accent/35 data-disabled:opacity-65"
                                      >
                                        <div className="pt-0.5">
                                          <Checkbox
                                            id={subCheckboxId}
                                            checked={subChecked}
                                            disabled={!subSelectable || isAdding}
                                            onCheckedChange={() =>
                                              setSelectedPaths((previous) =>
                                                toggleDirectoryCandidateSelection({
                                                  targetPath: subproject.path,
                                                  candidates,
                                                  selectedPaths: previous,
                                                }),
                                              )
                                            }
                                          />
                                        </div>
                                        <div className="min-w-0 flex-1 space-y-0.5">
                                          <div className="flex flex-wrap items-center gap-1.5">
                                            <CandidateNameControl
                                              candidate={subproject}
                                              checkboxId={subCheckboxId}
                                              selectable={subSelectable}
                                              isAdding={isAdding}
                                              duplicatePackageNames={duplicatePackageNames}
                                              titleOverrides={titleOverrides}
                                              onTitleOverridesChange={setTitleOverrides}
                                            />
                                            <Badge variant="secondary" size="sm">
                                              {subproject.kind === "git" ||
                                              subproject.kind === "git-worktree" ? (
                                                <GitBranchIcon aria-hidden />
                                              ) : null}
                                              {candidateKindLabel(subproject.kind, gt)}
                                            </Badge>
                                            {subMarkers.map((marker) => (
                                              <Badge key={marker} variant="outline" size="sm">
                                                {marker}
                                              </Badge>
                                            ))}
                                            <Badge variant="info" size="sm">
                                              {formatConfidencePercent(subproject.confidence)}%
                                            </Badge>
                                            {subproject.alreadyAdded ? (
                                              <Badge variant="secondary" size="sm">
                                                <T>Already added</T>
                                              </Badge>
                                            ) : null}
                                          </div>
                                          <label
                                            htmlFor={subCheckboxId}
                                            className={
                                              subSelectable && !isAdding
                                                ? "block cursor-pointer truncate font-mono text-xs text-muted-foreground"
                                                : "block truncate font-mono text-xs text-muted-foreground"
                                            }
                                          >
                                            {subproject.displayPath}
                                          </label>
                                        </div>
                                      </div>
                                    );
                                  })}
                                </div>
                              ) : null}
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
