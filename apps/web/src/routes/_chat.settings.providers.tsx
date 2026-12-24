import { createFileRoute } from "@tanstack/react-router";
import { EnvironmentId, ProviderInstanceId } from "@t3tools/contracts";
import { useGT } from "gt-react";

import { ProviderSettingsPanel } from "../components/settings/ProviderSettingsPanel";
import {
  parseProviderSettingsViewSearch,
  resolveProviderSettingsView,
  type ProviderSettingsView,
} from "../components/settings/providerAccounts.logic";
import { useSettingsScope } from "../components/settings/SettingsScopeContext";

function scrollSettingsPageToTop() {
  const scroller = document.querySelector<HTMLElement>("[data-settings-page-scroll]");
  if (scroller) scroller.scrollTop = 0;
}

function SettingsProvidersRoute() {
  const target = Route.useSearch();
  const navigate = Route.useNavigate();
  const { environment, scope } = useSettingsScope();
  const gt = useGT();
  if (!environment) {
    return (
      <p className="p-8 text-sm text-muted-foreground">
        {scope.kind === "environment"
          ? gt("Reconnect {label} to set up its providers.", { label: scope.label })
          : gt("Connect an environment to set up its providers.")}
      </p>
    );
  }
  const activeView = resolveProviderSettingsView({
    view: target.view,
    driver: target.driver,
    relay: target.relay,
    instanceId: target.instanceId,
    section: target.section,
  });
  const handleNavigateView = (next: ProviderSettingsView) => {
    scrollSettingsPageToTop();
    void navigate({
      to: "/settings/providers",
      search: (previous) => {
        const {
          view: _view,
          driver: _driver,
          relay: _relay,
          instanceId: _instanceId,
          section: _section,
          ...rest
        } = previous;
        const nextDriver =
          next.kind === "category"
            ? next.driver
            : next.kind === "import" || next.kind === "instance"
              ? next.driver
              : undefined;
        const nextRelay =
          next.kind === "relay" ? next.relay : next.kind === "instance" ? next.relay : undefined;
        return {
          ...rest,
          ...(next.kind === "import" ? { view: "import" as const } : {}),
          ...(nextDriver !== undefined ? { driver: nextDriver } : {}),
          ...(nextRelay !== undefined ? { relay: nextRelay } : {}),
          ...(next.kind === "instance" ? { instanceId: next.instanceId } : {}),
          ...(next.kind === "instance" && next.section !== undefined
            ? { section: next.section }
            : {}),
        };
      },
      hash: "",
      resetScroll: true,
    });
  };
  return (
    <ProviderSettingsPanel
      environmentId={environment.environmentId}
      {...(target.instanceId ? { instanceId: target.instanceId } : {})}
      activeView={activeView}
      onNavigateView={handleNavigateView}
      projectIds={
        scope.kind === "project" || scope.kind === "checkout"
          ? scope.members
              .filter((member) => member.environmentId === environment.environmentId)
              .map((member) => member.id)
          : []
      }
      scoped
    />
  );
}

export const Route = createFileRoute("/_chat/settings/providers")({
  validateSearch: (raw: Record<string, unknown>) => ({
    ...(typeof raw.environmentId === "string" && raw.environmentId.trim()
      ? { environmentId: EnvironmentId.make(raw.environmentId) }
      : {}),
    ...(typeof raw.instanceId === "string" && raw.instanceId.trim()
      ? { instanceId: ProviderInstanceId.make(raw.instanceId) }
      : {}),
    ...parseProviderSettingsViewSearch(raw),
  }),
  component: SettingsProvidersRoute,
});
