import { useAtomValue } from "@effect/atom-react";
import { useLocation, useNavigate } from "@tanstack/react-router";
import {
  defaultInstanceIdForDriver,
  type EnvironmentId,
  ProviderInstanceId,
  type ProviderDriverKind,
} from "@t3tools/contracts";
import { msg, useGT, useMessages } from "gt-react";

import { serverEnvironment } from "../../state/server";
import { WEB_PRODUCT } from "../../product/productEntry";
import { findExperimentalWebSettingsPage } from "../../product/WebProduct";
import {
  WorkspaceBreadcrumb,
  WorkspaceBreadcrumbItem,
  WorkspaceBreadcrumbSeparator,
} from "../WorkspaceBreadcrumb";
import {
  PROVIDER_SETTINGS_RELAY_LABELS,
  parseProviderSettingsViewSearch,
  resolveProviderSettingsView,
  type ProviderDetailSection,
  type ProviderSettingsRelayKind,
  type ProviderSettingsView,
} from "./providerAccounts.logic";
import { providerClients } from "./providerDriverMeta";
import { useOptionalSettingsScope } from "./SettingsScopeContext";
import { SETTINGS_SECTION_LABELS } from "./settingsSearch";

const SETTINGS_LABEL = msg("Settings");
const LOCAL_IMPORT_LABEL = msg("Import local accounts");

const DETAIL_SECTION_LABELS: Readonly<Record<ProviderDetailSection, string>> = {
  account: msg("Account & authentication"),
  runtime: msg("Runtime"),
  environment: msg("Environment"),
  models: msg("Models"),
  sessions: msg("Sessions"),
};

// Section labels are read at render in settingsBreadcrumbLabel, not spread here.
const SETTINGS_BREADCRUMB_LABELS: Readonly<Record<string, string>> = {
  "/settings/diagnostics": msg("Diagnostics"),
  "/settings/open-source-licenses": msg("Open source licenses"),
};

function settingsBreadcrumbLabel(pathname: string): string | null {
  const normalizedPathname = pathname.replace(/\/+$/, "") || "/";
  // Read at render: some section labels depend on the product flags.
  return (
    (SETTINGS_SECTION_LABELS as Readonly<Record<string, string>>)[normalizedPathname] ??
    SETTINGS_BREADCRUMB_LABELS[normalizedPathname] ??
    findExperimentalWebSettingsPage(WEB_PRODUCT, normalizedPathname)?.label ??
    null
  );
}

function BreadcrumbButton({
  label,
  onClick,
}: {
  readonly label: string;
  readonly onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="cursor-pointer truncate rounded-sm text-left text-muted-foreground transition-colors outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
    >
      {label}
    </button>
  );
}

function resolveDefaultDriverForInstanceId(
  instanceId: ProviderInstanceId,
): ProviderDriverKind | undefined {
  for (const definition of providerClients.definitions) {
    if (defaultInstanceIdForDriver(definition.driverKind) === instanceId) {
      return definition.driverKind;
    }
  }
  return undefined;
}

function ProviderInstanceMetaBreadcrumbWithEnv({
  environmentId,
  instanceId,
  driverHint,
  relayHint,
  section,
  sectionLabel,
  onNavigate,
}: {
  readonly environmentId: EnvironmentId;
  readonly instanceId: ProviderInstanceId;
  readonly driverHint: ProviderDriverKind | undefined;
  readonly relayHint: ProviderSettingsRelayKind | undefined;
  readonly section: ProviderDetailSection | undefined;
  readonly sectionLabel: string;
  readonly onNavigate: (next: ProviderSettingsView) => void;
}) {
  const serverSettings = useAtomValue(serverEnvironment.settingsValueAtom(environmentId));
  const instance = serverSettings?.providerInstances?.[instanceId];
  return (
    <ProviderInstanceMetaBreadcrumbContent
      instanceId={instanceId}
      driverHint={driverHint ?? instance?.driver}
      relayHint={relayHint}
      displayName={instance?.displayName}
      section={section}
      sectionLabel={sectionLabel}
      onNavigate={onNavigate}
    />
  );
}

function ProviderInstanceMetaBreadcrumbContent({
  instanceId,
  driverHint,
  relayHint,
  displayName,
  section,
  sectionLabel,
  onNavigate,
}: {
  readonly instanceId: ProviderInstanceId;
  readonly driverHint: ProviderDriverKind | undefined;
  readonly relayHint: ProviderSettingsRelayKind | undefined;
  readonly displayName?: string | undefined;
  readonly section: ProviderDetailSection | undefined;
  readonly sectionLabel: string;
  readonly onNavigate: (next: ProviderSettingsView) => void;
}) {
  const m = useMessages();
  const driver = driverHint ?? resolveDefaultDriverForInstanceId(instanceId);
  const driverLabel = driver ? (providerClients.get(driver)?.label ?? String(driver)) : null;
  const relayLabel = relayHint ? PROVIDER_SETTINGS_RELAY_LABELS[relayHint] : null;
  const instanceLabel =
    displayName?.trim() ||
    (driver ? providerClients.get(driver)?.label : null) ||
    String(instanceId);

  return (
    <>
      <WorkspaceBreadcrumbItem>
        <BreadcrumbButton label={sectionLabel} onClick={() => onNavigate({ kind: "overview" })} />
      </WorkspaceBreadcrumbItem>
      {relayHint && relayLabel ? (
        <>
          <WorkspaceBreadcrumbSeparator />
          <WorkspaceBreadcrumbItem>
            <BreadcrumbButton
              label={relayLabel}
              onClick={() => onNavigate({ kind: "relay", relay: relayHint })}
            />
          </WorkspaceBreadcrumbItem>
        </>
      ) : driver && driverLabel ? (
        <>
          <WorkspaceBreadcrumbSeparator />
          <WorkspaceBreadcrumbItem>
            <BreadcrumbButton
              label={driverLabel}
              onClick={() => onNavigate({ kind: "category", driver })}
            />
          </WorkspaceBreadcrumbItem>
        </>
      ) : null}
      <WorkspaceBreadcrumbSeparator />
      {section ? (
        <>
          <WorkspaceBreadcrumbItem className="max-w-44">
            <BreadcrumbButton
              label={instanceLabel}
              onClick={() =>
                onNavigate({
                  kind: "instance",
                  instanceId,
                  ...(driver ? { driver } : {}),
                  ...(relayHint ? { relay: relayHint } : {}),
                })
              }
            />
          </WorkspaceBreadcrumbItem>
          <WorkspaceBreadcrumbSeparator />
          <WorkspaceBreadcrumbItem current className="truncate">
            {m(DETAIL_SECTION_LABELS[section])}
          </WorkspaceBreadcrumbItem>
        </>
      ) : (
        <WorkspaceBreadcrumbItem current className="truncate">
          {instanceLabel}
        </WorkspaceBreadcrumbItem>
      )}
    </>
  );
}

function ProviderInstanceMetaBreadcrumb({
  environmentId,
  instanceId,
  driverHint,
  relayHint,
  section,
  sectionLabel,
  onNavigate,
}: {
  readonly environmentId: EnvironmentId | undefined;
  readonly instanceId: ProviderInstanceId;
  readonly driverHint: ProviderDriverKind | undefined;
  readonly relayHint: ProviderSettingsRelayKind | undefined;
  readonly section: ProviderDetailSection | undefined;
  readonly sectionLabel: string;
  readonly onNavigate: (next: ProviderSettingsView) => void;
}) {
  if (environmentId !== undefined) {
    return (
      <ProviderInstanceMetaBreadcrumbWithEnv
        environmentId={environmentId}
        instanceId={instanceId}
        driverHint={driverHint}
        relayHint={relayHint}
        section={section}
        sectionLabel={sectionLabel}
        onNavigate={onNavigate}
      />
    );
  }
  return (
    <ProviderInstanceMetaBreadcrumbContent
      instanceId={instanceId}
      driverHint={driverHint}
      relayHint={relayHint}
      section={section}
      sectionLabel={sectionLabel}
      onNavigate={onNavigate}
    />
  );
}

function ProviderSettingsBreadcrumbTrail({ sectionLabel }: { readonly sectionLabel: string }) {
  const m = useMessages();
  const navigate = useNavigate();
  const scope = useOptionalSettingsScope();
  const rawSearch = useLocation({
    select: (location) => location.search as Record<string, unknown>,
  });
  const parsed = parseProviderSettingsViewSearch(rawSearch);
  const instanceId =
    typeof rawSearch.instanceId === "string" && rawSearch.instanceId.trim()
      ? ProviderInstanceId.make(rawSearch.instanceId)
      : undefined;
  const activeView = resolveProviderSettingsView({
    view: parsed.view,
    driver: parsed.driver,
    relay: parsed.relay,
    instanceId,
    section: parsed.section,
  });

  const navigateView = (next: ProviderSettingsView) => {
    const scroller = document.querySelector<HTMLElement>("[data-settings-page-scroll]");
    if (scroller) scroller.scrollTop = 0;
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

  if (activeView.kind === "overview") {
    return (
      <WorkspaceBreadcrumbItem current className="truncate">
        {sectionLabel}
      </WorkspaceBreadcrumbItem>
    );
  }

  if (activeView.kind === "import") {
    const driverLabel = activeView.driver
      ? (providerClients.get(activeView.driver)?.label ?? String(activeView.driver))
      : null;
    return (
      <>
        <WorkspaceBreadcrumbItem>
          <BreadcrumbButton
            label={sectionLabel}
            onClick={() => navigateView({ kind: "overview" })}
          />
        </WorkspaceBreadcrumbItem>
        {activeView.driver && driverLabel ? (
          <>
            <WorkspaceBreadcrumbSeparator />
            <WorkspaceBreadcrumbItem>
              <BreadcrumbButton
                label={driverLabel}
                onClick={() => navigateView({ kind: "category", driver: activeView.driver! })}
              />
            </WorkspaceBreadcrumbItem>
          </>
        ) : null}
        <WorkspaceBreadcrumbSeparator />
        <WorkspaceBreadcrumbItem current className="truncate">
          {m(LOCAL_IMPORT_LABEL)}
        </WorkspaceBreadcrumbItem>
      </>
    );
  }

  if (activeView.kind === "relay") {
    const relayLabel = PROVIDER_SETTINGS_RELAY_LABELS[activeView.relay];
    return (
      <>
        <WorkspaceBreadcrumbItem>
          <BreadcrumbButton
            label={sectionLabel}
            onClick={() => navigateView({ kind: "overview" })}
          />
        </WorkspaceBreadcrumbItem>
        <WorkspaceBreadcrumbSeparator />
        <WorkspaceBreadcrumbItem current className="truncate">
          {relayLabel}
        </WorkspaceBreadcrumbItem>
      </>
    );
  }

  if (activeView.kind === "category") {
    const driverLabel = providerClients.get(activeView.driver)?.label ?? String(activeView.driver);
    return (
      <>
        <WorkspaceBreadcrumbItem>
          <BreadcrumbButton
            label={sectionLabel}
            onClick={() => navigateView({ kind: "overview" })}
          />
        </WorkspaceBreadcrumbItem>
        <WorkspaceBreadcrumbSeparator />
        <WorkspaceBreadcrumbItem current className="truncate">
          {driverLabel}
        </WorkspaceBreadcrumbItem>
      </>
    );
  }

  return (
    <ProviderInstanceMetaBreadcrumb
      environmentId={scope?.environment?.environmentId}
      instanceId={activeView.instanceId}
      driverHint={activeView.driver}
      relayHint={activeView.relay}
      section={activeView.section}
      sectionLabel={sectionLabel}
      onNavigate={navigateView}
    />
  );
}

export function SettingsBreadcrumb({ pathname }: { pathname: string }) {
  const gt = useGT();
  const m = useMessages();
  const navigate = useNavigate();
  const normalizedPathname = pathname.replace(/\/+$/, "") || "/";
  const sectionLabel = settingsBreadcrumbLabel(normalizedPathname);
  const resolvedSectionLabel = m(sectionLabel ?? SETTINGS_LABEL);
  const isProjectSubpage =
    normalizedPathname === "/settings/worktrees" ||
    normalizedPathname === "/settings/source-control";

  return (
    <WorkspaceBreadcrumb ariaLabel={gt("Settings breadcrumb")}>
      {sectionLabel ? (
        <>
          <WorkspaceBreadcrumbItem>{m(SETTINGS_LABEL)}</WorkspaceBreadcrumbItem>
          <WorkspaceBreadcrumbSeparator />
        </>
      ) : null}
      {isProjectSubpage ? (
        <>
          <WorkspaceBreadcrumbItem>
            <BreadcrumbButton
              label={m(SETTINGS_SECTION_LABELS["/settings/projects"])}
              onClick={() => {
                void navigate({
                  to: "/settings/projects",
                  hash: "",
                  replace: true,
                  hashScrollIntoView: false,
                });
              }}
            />
          </WorkspaceBreadcrumbItem>
          <WorkspaceBreadcrumbSeparator />
          <WorkspaceBreadcrumbItem current className="truncate">
            {resolvedSectionLabel}
          </WorkspaceBreadcrumbItem>
        </>
      ) : normalizedPathname === "/settings/providers" && sectionLabel ? (
        <ProviderSettingsBreadcrumbTrail sectionLabel={resolvedSectionLabel} />
      ) : (
        <WorkspaceBreadcrumbItem current className="truncate">
          {resolvedSectionLabel}
        </WorkspaceBreadcrumbItem>
      )}
    </WorkspaceBreadcrumb>
  );
}
