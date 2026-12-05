import { createFileRoute } from "@tanstack/react-router";
import { ProjectsSettings } from "../components/settings/ProjectsSettings";
import { parseProjectManagementAction } from "../projectManagement/projectManagement.logic";

function SettingsProjectsRoute() {
  const { action } = Route.useSearch();
  const navigate = Route.useNavigate();
  return (
    <ProjectsSettings
      initialAction={action}
      onClearInitialAction={() => {
        void navigate({
          search: ({ project, machine, checkout }) => ({ project, machine, checkout }),
          replace: true,
        });
      }}
    />
  );
}

export const Route = createFileRoute("/_chat/settings/projects")({
  validateSearch: (raw: Record<string, unknown>) => {
    const action = parseProjectManagementAction(raw.action);
    return action === undefined ? {} : { action };
  },
  component: SettingsProjectsRoute,
});
