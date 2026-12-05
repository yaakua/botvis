import { EnvironmentId } from "@t3tools/contracts";
import { T } from "gt-react";
import { ArrowLeftIcon, LayersIcon } from "lucide-react";

import { ProjectManagementView } from "../../projectManagement/ProjectManagementView";
import type { ProjectManagementAction } from "../../projectManagement/projectManagement.logic";
import { Button } from "../ui/button";
import { ProjectSettingsPanel } from "./ProjectSettingsPanel";
import { useSettingsScope } from "./SettingsScopeContext";
import { SettingsPageContainer } from "./settingsLayout";
import {
  ALL_ENVIRONMENTS_VALUE,
  ALL_PROJECTS_VALUE,
  selectEnvironmentAxis,
  selectProjectAxis,
} from "./settingsScopeAxis";

export function ProjectsSettings({
  initialAction,
  onClearInitialAction,
}: {
  readonly initialAction?: ProjectManagementAction | undefined;
  readonly onClearInitialAction?: () => void;
} = {}) {
  const { search: value, scope, selectScope } = useSettingsScope();
  const unavailable =
    scope.kind === "unavailable" ? (
      <SettingsPageContainer>
        <div className="flex flex-col items-start gap-3">
          <p className="text-sm text-muted-foreground">{scope.message}</p>
          {value.machine || value.checkout ? (
            <Button
              variant="outline"
              size="xs"
              onClick={() => selectScope(selectEnvironmentAxis(value, ALL_ENVIRONMENTS_VALUE))}
            >
              <LayersIcon />
              <T>Show all environments</T>
            </Button>
          ) : null}
        </div>
      </SettingsPageContainer>
    ) : null;
  // Keep the panel mounted so it can follow members when regrouping changes the project key.
  const projectScope =
    scope.kind === "project" ||
    scope.kind === "checkout" ||
    (scope.kind === "unavailable" &&
      (scope.reason === "project-missing" || scope.reason === "checkout-missing"));
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {value.project && projectScope ? (
        <>
          <div className="flex shrink-0 items-center border-b border-border/60 px-4 py-2">
            <Button
              type="button"
              variant="ghost-muted"
              size="xs"
              onClick={() => selectScope(selectProjectAxis(value, ALL_PROJECTS_VALUE))}
            >
              <ArrowLeftIcon aria-hidden />
              <T>All projects</T>
            </Button>
          </div>
          <ProjectSettingsPanel
            projectKey={value.project}
            environmentId={value.machine ? EnvironmentId.make(value.machine) : null}
            checkoutKey={value.checkout ?? null}
            unavailable={unavailable}
          />
        </>
      ) : unavailable ? (
        unavailable
      ) : (
        <ProjectManagementView
          initialAction={initialAction}
          onClearInitialAction={onClearInitialAction}
        />
      )}
    </div>
  );
}
