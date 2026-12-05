import { findExistingAddProject } from "@t3tools/client-runtime/operations/projects";
import { inferProjectTitleFromPath } from "@t3tools/client-runtime/state/projects";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { AuthOrchestrationOperateScope, type EnvironmentId } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { AlertCircleIcon } from "lucide-react";
import { useId, useState } from "react";

import { errorToastDescription } from "~/components/errors/ErrorDetails";
import { Alert, AlertDescription } from "../components/ui/alert";
import { Button } from "../components/ui/button";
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
import { stackedThreadToast, toastManager } from "../components/ui/toast";
import { newProjectId } from "../lib/utils";
import { useProjects } from "../state/entities";
import { projectEnvironment } from "../state/projects";
import { readEnvironmentScope, useEnvironmentScope } from "../state/session";
import { useAtomCommand } from "../state/use-atom-command";
import { DirectoryPathInput } from "./DirectoryPathInput";

export function ManualAddProjectDialog({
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
  const pathInputId = useId();
  const titleInputId = useId();
  const projects = useProjects();
  const canCreate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const createProject = useAtomCommand(projectEnvironment.create, { reportFailure: false });

  const [workspaceRoot, setWorkspaceRoot] = useState("");
  const [customTitle, setCustomTitle] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);

  const trimmedPath = workspaceRoot.trim();
  const existingProject =
    environmentId !== null && trimmedPath.length > 0
      ? findExistingAddProject({
          projects,
          environmentId,
          path: trimmedPath,
        })
      : null;
  const inferredTitle = trimmedPath.length > 0 ? inferProjectTitleFromPath(trimmedPath) : "";
  const effectiveTitle = customTitle.trim() || inferredTitle;
  const canSubmit =
    !isSubmitting &&
    environmentId !== null &&
    canCreate &&
    trimmedPath.length > 0 &&
    existingProject === null;

  const handleClose = (nextOpen: boolean) => {
    if (!nextOpen) {
      setWorkspaceRoot("");
      setCustomTitle("");
    }
    onOpenChange(nextOpen);
  };

  const handleSubmit = async () => {
    if (!canSubmit || environmentId === null) return;
    if (!readEnvironmentScope(environmentId, AuthOrchestrationOperateScope)) {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt("Cannot add project"),
          description: gt("This connection cannot add projects."),
        }),
      );
      return;
    }

    setIsSubmitting(true);
    const result = await createProject({
      environmentId,
      input: {
        projectId: newProjectId(),
        title: effectiveTitle || trimmedPath,
        workspaceRoot: trimmedPath,
        defaultModelSelection: null,
      },
    });
    setIsSubmitting(false);

    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) {
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: gt("Failed to add project"),
            description: errorToastDescription(squashAtomCommandFailure(result)),
          }),
        );
      }
      return;
    }

    toastManager.add({
      type: "success",
      title: gt("Project added"),
      description: gt('Added "{title}".', { title: effectiveTitle || trimmedPath }),
    });
    handleClose(false);
  };

  return (
    <Dialog open={open} onOpenChange={handleClose}>
      <DialogPopup className="max-w-xl">
        <DialogHeader>
          <DialogTitle>
            <T>Add project</T>
          </DialogTitle>
          <DialogDescription>
            {environmentLabel
              ? gt("Choose a folder on {environment} to add as a project.", {
                  environment: environmentLabel,
                })
              : gt("Choose a folder to add as a project.")}
          </DialogDescription>
        </DialogHeader>

        <DialogPanel>
          <div className="space-y-4">
            {!canCreate ? (
              <Alert variant="warning">
                <AlertCircleIcon aria-hidden />
                <AlertDescription>
                  <T>This connection does not have permission to add projects.</T>
                </AlertDescription>
              </Alert>
            ) : null}

            <div className="space-y-1.5">
              <label htmlFor={pathInputId} className="block text-xs font-medium text-foreground">
                <T>Folder path</T>
              </label>
              <DirectoryPathInput
                inputId={pathInputId}
                environmentId={environmentId}
                value={workspaceRoot}
                onChange={setWorkspaceRoot}
                placeholder={gt("~/projects/my-app")}
                ariaLabel={gt("Folder path")}
                disabled={isSubmitting || !canCreate}
                onSubmit={() => void handleSubmit()}
              />
              {existingProject ? (
                <p className="text-xs text-warning-foreground">
                  {gt('This folder is already added as "{title}".', {
                    title: existingProject.title,
                  })}
                </p>
              ) : null}
            </div>

            <div className="space-y-1.5">
              <label htmlFor={titleInputId} className="block text-xs font-medium text-foreground">
                <T>Project name (optional)</T>
              </label>
              <Input
                id={titleInputId}
                size="sm"
                aria-label={gt("Project name (optional)")}
                placeholder={inferredTitle || gt("Defaults to folder name")}
                value={customTitle}
                disabled={isSubmitting || !canCreate}
                onChange={(event) => setCustomTitle(event.target.value)}
                onKeyDown={(event) => {
                  if (event.nativeEvent.isComposing || event.keyCode === 229) return;
                  if (event.key === "Enter") {
                    event.preventDefault();
                    void handleSubmit();
                  }
                }}
              />
            </div>
          </div>
        </DialogPanel>

        <DialogFooter>
          <DialogClose render={<Button variant="outline" size="sm" disabled={isSubmitting} />}>
            <T>Cancel</T>
          </DialogClose>
          <DialogAction size="sm" disabled={!canSubmit} onClick={() => void handleSubmit()}>
            {isSubmitting ? <T>Adding...</T> : <T>Add project</T>}
          </DialogAction>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
