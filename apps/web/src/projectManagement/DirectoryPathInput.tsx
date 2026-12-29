import { useAtomValue } from "@effect/atom-react";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import {
  ChevronUpIcon,
  FolderIcon,
  FolderOpenIcon,
  FolderSearchIcon,
  LoaderCircleIcon,
} from "lucide-react";
import { useState } from "react";

import { errorToastDescription } from "~/components/errors/ErrorDetails";
import { Button } from "../components/ui/button";
import { Input } from "../components/ui/input";
import { stackedThreadToast, toastManager } from "../components/ui/toast";
import { isDesktopLocalConnectionTarget } from "../connection/desktopLocal";
import { useDesktopLocalBootstraps } from "../connection/useDesktopLocalBootstraps";
import { readLocalApi } from "../localApi";
import { useEnvironments, usePrimaryEnvironmentId } from "../state/environments";
import { filesystemEnvironment, useFilesystemReadAccess } from "../state/filesystem";
import { projectEnvironment } from "../state/projects";
import { useEnvironmentQuery } from "../state/query";
import { useAtomCommand } from "../state/use-atom-command";
import { resolveProjectPickerTarget } from "../wslPaths";

function parentDirectoryOf(path: string): string {
  const trimmed = path.replace(/[\\/]+$/u, "");
  if (trimmed === "" || trimmed === "~" || trimmed === "/") return "/";
  const separatorIndex = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
  if (separatorIndex <= 0) return "/";
  return trimmed.slice(0, separatorIndex);
}

export function DirectoryPathInput({
  environmentId,
  value,
  onChange,
  placeholder,
  disabled = false,
  inputId,
  ariaLabel,
  onSubmit,
  allowInlineBrowse = true,
  onPickError,
}: {
  readonly environmentId: EnvironmentId | null;
  readonly value: string;
  readonly onChange: (nextPath: string) => void;
  readonly placeholder: string;
  readonly disabled?: boolean;
  readonly inputId?: string;
  readonly ariaLabel: string;
  readonly onSubmit?: () => void;
  readonly allowInlineBrowse?: boolean;
  readonly onPickError?: (message: string) => void;
}) {
  const gt = useGT();
  const { environments } = useEnvironments();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const desktopLocalBootstraps = useDesktopLocalBootstraps();
  const canPickServerDirectory = useAtomValue(
    projectEnvironment.pickDirectory.permissionAtom(environmentId),
  );
  const pickServerDirectory = useAtomCommand(projectEnvironment.pickDirectory, {
    reportFailure: false,
  });
  const [browseOpen, setBrowseOpen] = useState(false);
  const [isPicking, setIsPicking] = useState(false);

  const environment =
    environments.find((candidate) => candidate.environmentId === environmentId) ?? null;
  const isDesktopLocal =
    environment !== null && isDesktopLocalConnectionTarget(environment.entry.target);
  const canUseNativePicker =
    typeof window !== "undefined" &&
    window.desktopBridge !== undefined &&
    environmentId !== null &&
    (isDesktopLocal || environmentId === primaryEnvironmentId);
  const canPickFolder = canUseNativePicker || (environmentId !== null && canPickServerDirectory);

  const browseAccess = useFilesystemReadAccess(environmentId);
  const showInlineBrowse = allowInlineBrowse && browseAccess.canReadFiles;
  const browseTarget = value.trim().length > 0 ? value.trim() : "~/";
  const browseQuery = useEnvironmentQuery(
    showInlineBrowse && browseOpen && environmentId !== null
      ? filesystemEnvironment.browse({
          environmentId,
          input: { partialPath: browseTarget },
        })
      : null,
  );

  const runPickFolder = async (initialPath: string | undefined) => {
    if (environmentId === null) return;
    if (canUseNativePicker) {
      const api = readLocalApi();
      if (!api) return;
      const desktopInstanceId =
        isDesktopLocal && environment?.displayUrl
          ? (desktopLocalBootstraps.find(
              (bootstrap) => bootstrap.httpBaseUrl === environment.displayUrl,
            )?.id ?? null)
          : null;
      const targetEnvironmentId = resolveProjectPickerTarget({
        browseEnvironmentId: environmentId,
        primaryEnvironmentId,
        desktopInstanceId,
        wslConfiguration: null,
      });
      const picked = await api.dialogs.pickFolder({
        ...(initialPath ? { initialPath } : {}),
        ...(targetEnvironmentId ? { targetEnvironmentId } : {}),
      });
      if (picked) {
        onChange(picked);
      }
      return;
    }

    const result = await pickServerDirectory({
      environmentId,
      input: initialPath ? { initialPath } : {},
    });
    if (result._tag === "Success") {
      if (result.value.path) {
        onChange(result.value.path);
      }
    } else if (!isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      const message =
        error instanceof Error ? error.message : gt("Could not open the folder picker.");
      if (onPickError) {
        onPickError(message);
      } else {
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: gt("Could not open the folder picker."),
            description: errorToastDescription(error),
          }),
        );
      }
    }
  };

  const handlePickFolder = async () => {
    if (!canPickFolder || isPicking || environmentId === null) return;
    const initialPath = value.trim() || undefined;
    setIsPicking(true);
    await runPickFolder(initialPath).finally(() => {
      setIsPicking(false);
    });
  };

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <div className="min-w-0 flex-1">
          <Input
            id={inputId}
            size="sm"
            font="mono"
            aria-label={ariaLabel}
            placeholder={placeholder}
            value={value}
            disabled={disabled}
            onChange={(event) => onChange(event.target.value)}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing || event.keyCode === 229) return;
              if (event.key === "Enter" && onSubmit) {
                event.preventDefault();
                onSubmit();
              }
            }}
          />
        </div>
        {canPickFolder ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={disabled || isPicking}
            onClick={() => void handlePickFolder()}
          >
            {isPicking ? (
              <LoaderCircleIcon aria-hidden className="animate-spin" />
            ) : (
              <FolderOpenIcon aria-hidden />
            )}
            <T>Choose folder</T>
          </Button>
        ) : null}
        {showInlineBrowse ? (
          <Button
            type="button"
            variant={browseOpen ? "secondary" : "outline"}
            size="sm"
            disabled={disabled || environmentId === null}
            onClick={() => setBrowseOpen((current) => !current)}
          >
            <FolderSearchIcon aria-hidden />
            {browseOpen ? <T>Hide folders</T> : <T>Browse</T>}
          </Button>
        ) : null}
      </div>

      {showInlineBrowse && browseOpen ? (
        <div className="rounded-lg border border-border/70 bg-muted/25 p-2">
          <div className="flex items-center justify-between gap-2 border-b border-border/60 pb-1.5">
            <span className="min-w-0 truncate font-mono text-xs text-muted-foreground">
              {browseQuery.data?.parentPath ?? browseTarget}
            </span>
            <Button
              type="button"
              variant="ghost-muted"
              size="xs"
              disabled={disabled}
              onClick={() =>
                onChange(parentDirectoryOf(browseQuery.data?.parentPath ?? browseTarget))
              }
            >
              <ChevronUpIcon aria-hidden />
              <T>Up</T>
            </Button>
          </div>
          {browseQuery.isPending ? (
            <div className="flex items-center gap-2 px-2 py-3 text-xs text-muted-foreground">
              <LoaderCircleIcon aria-hidden className="size-3.5 animate-spin" />
              <T>Loading folders...</T>
            </div>
          ) : browseQuery.error ? (
            <p className="px-2 py-2 text-xs text-destructive-foreground">
              {browseQuery.error || gt("Could not read this folder.")}
            </p>
          ) : browseQuery.data && browseQuery.data.entries.length > 0 ? (
            <div className="mt-1.5 grid max-h-44 gap-0.5 overflow-y-auto">
              {browseQuery.data.entries.map((entry) => (
                <button
                  key={entry.fullPath}
                  type="button"
                  disabled={disabled}
                  onClick={() => onChange(entry.fullPath)}
                  className="flex min-w-0 cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs text-foreground transition-colors hover:bg-accent/60 focus-visible:outline-2 focus-visible:outline-ring"
                >
                  <FolderIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
                  <span className="min-w-0 flex-1 truncate">{entry.name}</span>
                </button>
              ))}
            </div>
          ) : (
            <p className="px-2 py-2 text-xs text-muted-foreground">
              <T>No subfolders found in this directory.</T>
            </p>
          )}
        </div>
      ) : null}
    </div>
  );
}
