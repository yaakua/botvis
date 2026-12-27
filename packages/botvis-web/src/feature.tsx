import { lazy, Suspense } from "react";
import {
  ArrowLeftRightIcon,
  CalendarClockIcon,
  FolderArchiveIcon,
  KeyRoundIcon,
  ListTodoIcon,
  PlugIcon,
  ServerIcon,
  ShieldCheckIcon,
  TerminalIcon,
  UserRoundIcon,
} from "lucide-react";
import { msg } from "gt-react";

// Pure host contract only at module load (matches packages/tasks-web/src/feature.tsx).
import type { EnvironmentId } from "@t3tools/contracts";
import {
  defineExperimentalWebFeature,
  type ExperimentalWebChatComposerAccessoryProps,
  type ExperimentalWebChatMessageFooterProps,
  type ExperimentalWebChatTopBannerProps,
  type ExperimentalWebCommandPaletteContext,
  type ExperimentalWebCommandPaletteItem,
  type ExperimentalWebComposerRecipient,
  type ExperimentalWebComposerRecipientContext,
  type ExperimentalWebRightPanelSurfaceProps,
  type ExperimentalWebThreadAccessoryProps,
} from "../../../apps/web/src/product/WebFeature.ts";
import { BOTVIS_WEB_FEATURE_META } from "./featureMeta.ts";

type BotvisThreadIntegrationModule = typeof import("./components/BotvisThreadIntegration.tsx");
let threadIntegrationModulePromise: Promise<BotvisThreadIntegrationModule> | null = null;
let loadedThreadIntegrationModule: BotvisThreadIntegrationModule | null = null;

function loadThreadIntegrationModule(): Promise<BotvisThreadIntegrationModule> {
  if (!threadIntegrationModulePromise) {
    threadIntegrationModulePromise = import("./components/BotvisThreadIntegration.tsx").then(
      (module) => {
        loadedThreadIntegrationModule = module;
        return module;
      },
    );
  }
  return threadIntegrationModulePromise;
}

const LazyBotvisSidebarSection = lazy(() =>
  import("./components/BotvisSidebarSection.tsx").then((module) => ({
    default: module.BotvisSidebarSection,
  })),
);

const LazyBotvisSessionCenterSidebar = lazy(() =>
  import("./components/SessionCenterSidebar.tsx").then((module) => ({
    default: module.SessionCenterSidebar,
  })),
);

const LazyBotvisCoordinator = lazy(() =>
  import("./components/BotvisNavBadges.tsx").then((module) => ({
    default: module.BotvisCoordinator,
  })),
);

const LazyBotvisRightPanel = lazy(() =>
  import("./components/BotvisNavBadges.tsx").then((module) => ({
    default: module.BotvisRightPanelSurface,
  })),
);

const LazyUnifiedQuickCommandsSurface = lazy(() =>
  import("./components/BotRightPanelSurfaces.tsx").then((module) => ({
    default: module.UnifiedQuickCommandsRightPanelSurface,
  })),
);

const LazyBotTasksRightPanelSurface = lazy(() =>
  import("./components/BotRightPanelSurfaces.tsx").then((module) => ({
    default: module.BotTasksRightPanelSurface,
  })),
);

const LazyBotSchedulesRightPanelSurface = lazy(() =>
  import("./components/BotRightPanelSurfaces.tsx").then((module) => ({
    default: module.BotSchedulesRightPanelSurface,
  })),
);

const LazyBotSystemsRightPanelSurface = lazy(() =>
  import("./components/BotRightPanelSurfaces.tsx").then((module) => ({
    default: module.BotSystemsRightPanelSurface,
  })),
);

const LazyBotConnectorsRightPanelSurface = lazy(() =>
  import("./components/BotRightPanelSurfaces.tsx").then((module) => ({
    default: module.BotConnectorsRightPanelSurface,
  })),
);

const LazyProjectQuickCommandsHeaderAccessory = lazy(() =>
  import("./components/ProjectQuickCommandsSurface.tsx").then((module) => ({
    default: module.ProjectQuickCommandsHeaderAccessory,
  })),
);

const LazyBotvisSessionNavBar = lazy(() =>
  import("./components/BotvisSessionNavBar.tsx").then((module) => ({
    default: module.BotvisSessionNavBar,
  })),
);

const LazyProjectQuickCommandsDetailsAccessory = lazy(() =>
  import("./components/ProjectQuickCommandsSurface.tsx").then((module) => ({
    default: module.ProjectQuickCommandsDetailsAccessory,
  })),
);

const LazyBotvisThreadComposerOverlay = lazy(() =>
  loadThreadIntegrationModule().then((module) => ({
    default: module.BotvisThreadComposerOverlay,
  })),
);

const LazyBotvisThreadMessageFooter = lazy(() =>
  loadThreadIntegrationModule().then((module) => ({
    default: module.BotvisThreadMessageFooter,
  })),
);

function BotvisSidebarSectionSlot() {
  return (
    <Suspense fallback={null}>
      <LazyBotvisSidebarSection />
    </Suspense>
  );
}

function BotvisSessionCenterSidebarSlot() {
  return (
    <Suspense fallback={null}>
      <LazyBotvisSessionCenterSidebar />
    </Suspense>
  );
}

function BotvisCoordinatorSlot() {
  return (
    <Suspense fallback={null}>
      <LazyBotvisCoordinator />
    </Suspense>
  );
}

function BotvisRightPanelSurfaceSlot(props: ExperimentalWebRightPanelSurfaceProps) {
  return (
    <Suspense fallback={null}>
      <LazyBotvisRightPanel {...props} />
    </Suspense>
  );
}

function UnifiedQuickCommandsSurfaceSlot(props: ExperimentalWebRightPanelSurfaceProps) {
  return (
    <Suspense fallback={null}>
      <LazyUnifiedQuickCommandsSurface {...props} />
    </Suspense>
  );
}

function BotTasksRightPanelSurfaceSlot(props: ExperimentalWebRightPanelSurfaceProps) {
  return (
    <Suspense fallback={null}>
      <LazyBotTasksRightPanelSurface {...props} />
    </Suspense>
  );
}

function BotSchedulesRightPanelSurfaceSlot(props: ExperimentalWebRightPanelSurfaceProps) {
  return (
    <Suspense fallback={null}>
      <LazyBotSchedulesRightPanelSurface {...props} />
    </Suspense>
  );
}

function BotSystemsRightPanelSurfaceSlot(props: ExperimentalWebRightPanelSurfaceProps) {
  return (
    <Suspense fallback={null}>
      <LazyBotSystemsRightPanelSurface {...props} />
    </Suspense>
  );
}

function BotConnectorsRightPanelSurfaceSlot(props: ExperimentalWebRightPanelSurfaceProps) {
  return (
    <Suspense fallback={null}>
      <LazyBotConnectorsRightPanelSurface {...props} />
    </Suspense>
  );
}

function ProjectQuickCommandsHeaderAccessorySlot(props: ExperimentalWebThreadAccessoryProps) {
  return (
    <Suspense fallback={null}>
      <LazyProjectQuickCommandsHeaderAccessory {...props} />
    </Suspense>
  );
}

function BotvisSessionNavBarSlot(props: ExperimentalWebChatTopBannerProps) {
  return (
    <Suspense fallback={null}>
      <LazyBotvisSessionNavBar {...props} />
    </Suspense>
  );
}

function ProjectQuickCommandsDetailsAccessorySlot(props: ExperimentalWebRightPanelSurfaceProps) {
  return (
    <Suspense fallback={null}>
      <LazyProjectQuickCommandsDetailsAccessory {...props} />
    </Suspense>
  );
}

function BotvisThreadComposerAccessorySlot(props: ExperimentalWebChatComposerAccessoryProps) {
  return (
    <Suspense fallback={null}>
      <LazyBotvisThreadComposerOverlay {...props} />
    </Suspense>
  );
}

function BotvisThreadMessageFooterSlot(props: ExperimentalWebChatMessageFooterProps) {
  return (
    <Suspense fallback={null}>
      <LazyBotvisThreadMessageFooter {...props} />
    </Suspense>
  );
}

function botvisComposerRecipientsLazy(
  context: ExperimentalWebComposerRecipientContext,
): ReadonlyArray<ExperimentalWebComposerRecipient> {
  if (!loadedThreadIntegrationModule) {
    void loadThreadIntegrationModule();
    return [];
  }
  return loadedThreadIntegrationModule.botvisComposerRecipients(context);
}

function subscribeBotvisComposerRecipientsLazy(
  environmentId: EnvironmentId,
  onChange: () => void,
): () => void {
  let cancelled = false;
  let unsubscribeInner: (() => void) | undefined;

  const subscribeWithModule = (module: BotvisThreadIntegrationModule) => {
    if (cancelled) return;
    unsubscribeInner = module.subscribeBotvisComposerRecipients(environmentId, onChange);
    onChange();
  };

  if (loadedThreadIntegrationModule) {
    subscribeWithModule(loadedThreadIntegrationModule);
  } else {
    void loadThreadIntegrationModule().then(subscribeWithModule);
  }

  return () => {
    cancelled = true;
    unsubscribeInner?.();
  };
}

type BotvisCommandPaletteModule = typeof import("./components/BotvisCommandPaletteItems.tsx");
let commandPaletteModulePromise: Promise<BotvisCommandPaletteModule> | null = null;
let loadedCommandPaletteModule: BotvisCommandPaletteModule | null = null;

function loadCommandPaletteModule(): Promise<BotvisCommandPaletteModule> {
  if (!commandPaletteModulePromise) {
    commandPaletteModulePromise = import("./components/BotvisCommandPaletteItems.tsx").then(
      (module) => {
        loadedCommandPaletteModule = module;
        return module;
      },
    );
  }
  return commandPaletteModulePromise;
}

function botvisCommandPaletteItemsLazy(
  context: ExperimentalWebCommandPaletteContext,
): ReadonlyArray<ExperimentalWebCommandPaletteItem> {
  if (!loadedCommandPaletteModule) {
    void loadCommandPaletteModule();
    return [];
  }
  return loadedCommandPaletteModule.buildBotvisCommandPaletteItems(context);
}

function subscribeBotvisCommandPaletteItemsLazy(
  context: ExperimentalWebCommandPaletteContext,
  onChange: () => void,
): () => void {
  let cancelled = false;
  let unsubscribeInner: (() => void) | undefined;

  const subscribeWithModule = (module: BotvisCommandPaletteModule) => {
    if (cancelled) return;
    unsubscribeInner = module.subscribeBotvisCommandPaletteItems(context, onChange);
    onChange();
  };

  if (loadedCommandPaletteModule) {
    subscribeWithModule(loadedCommandPaletteModule);
  } else {
    void loadCommandPaletteModule().then(subscribeWithModule);
  }

  return () => {
    cancelled = true;
    unsubscribeInner?.();
  };
}

/**
 * Trusted build-time registration for the Botvis Control Plane web feature.
 * Uses Botvis's official ExperimentalWebFeature APIs for routes, Bot-first
 * sidebar section, settings, coordinator, and right-panel handoff surface.
 */
export const BOTVIS_WEB_FEATURE = defineExperimentalWebFeature({
  id: BOTVIS_WEB_FEATURE_META.id,
  version: BOTVIS_WEB_FEATURE_META.version,
  sidebarSection: BotvisSidebarSectionSlot,
  secondarySidebar: BotvisSessionCenterSidebarSlot,
  coordinator: BotvisCoordinatorSlot,
  chatHeaderAccessory: ProjectQuickCommandsHeaderAccessorySlot,
  chatTopBanner: BotvisSessionNavBarSlot,
  threadDetailsAccessory: ProjectQuickCommandsDetailsAccessorySlot,
  chatComposerAccessory: BotvisThreadComposerAccessorySlot,
  chatMessageFooter: BotvisThreadMessageFooterSlot,
  composerRecipients: botvisComposerRecipientsLazy,
  subscribeComposerRecipients: subscribeBotvisComposerRecipientsLazy,
  commandPaletteItems: botvisCommandPaletteItemsLazy,
  subscribeCommandPaletteItems: subscribeBotvisCommandPaletteItemsLazy,
  routes: [
    { ...BOTVIS_WEB_FEATURE_META.routes[0], load: () => import("./views/BotvisHubRoute.tsx") },
    {
      ...BOTVIS_WEB_FEATURE_META.routes[1],
      load: () => import("./views/BotvisAllSessionsView.tsx"),
    },
    { ...BOTVIS_WEB_FEATURE_META.routes[2], load: () => import("./views/BotvisInboxView.tsx") },
    { ...BOTVIS_WEB_FEATURE_META.routes[3], load: () => import("./views/BotvisPortfolioView.tsx") },
    { ...BOTVIS_WEB_FEATURE_META.routes[4], load: () => import("./views/BotvisSchedulesView.tsx") },
    { ...BOTVIS_WEB_FEATURE_META.routes[5], load: () => import("./views/BotvisApprovalsView.tsx") },
    { ...BOTVIS_WEB_FEATURE_META.routes[6], load: () => import("./views/BotvisVaultView.tsx") },
    { ...BOTVIS_WEB_FEATURE_META.routes[7], load: () => import("./views/BotvisOntologyView.tsx") },
    { ...BOTVIS_WEB_FEATURE_META.routes[8], load: () => import("./views/BotvisAssetHubView.tsx") },
    { ...BOTVIS_WEB_FEATURE_META.routes[9], load: () => import("./views/BotvisAssetHubView.tsx") },
    { ...BOTVIS_WEB_FEATURE_META.routes[10], load: () => import("./views/BotvisBotStoreView.tsx") },
    {
      ...BOTVIS_WEB_FEATURE_META.routes[11],
      load: () => import("./views/BotvisDeveloperCenterView.tsx"),
    },
    {
      ...BOTVIS_WEB_FEATURE_META.routes[12],
      load: () => import("./views/BotvisConnectorsView.tsx"),
    },
    { ...BOTVIS_WEB_FEATURE_META.routes[13], load: () => import("./views/BotvisFeedbackView.tsx") },
  ],
  navigation: [],
  settings: [
    {
      ...BOTVIS_WEB_FEATURE_META.settings[0],
      label: msg("Account"),
      icon: UserRoundIcon,
      load: () =>
        import("./views/BotvisAccountGatewaySettings.tsx").then((module) => ({
          default: module.BotvisAccountGatewaySettingsPage,
        })),
    },
    {
      ...BOTVIS_WEB_FEATURE_META.settings[1],
      label: msg("Connectors"),
      icon: PlugIcon,
      load: () =>
        import("./views/BotvisConnectorsView.tsx").then((module) => ({
          default: module.BotvisConnectorsSettingsPage,
        })),
    },
    {
      ...BOTVIS_WEB_FEATURE_META.settings[2],
      label: msg("Approvals & Ops"),
      icon: ShieldCheckIcon,
      load: () =>
        import("./views/BotvisApprovalsView.tsx").then((module) => ({
          default: module.BotvisSettingsPage,
        })),
    },
    {
      ...BOTVIS_WEB_FEATURE_META.settings[3],
      label: msg("Vault & Migration"),
      icon: KeyRoundIcon,
      load: () =>
        import("./views/BotvisVaultView.tsx").then((module) => ({
          default: module.BotvisVaultSettingsPage,
        })),
    },
    {
      ...BOTVIS_WEB_FEATURE_META.settings[4],
      label: msg("Data Hub"),
      icon: FolderArchiveIcon,
      load: () =>
        import("./views/BotvisAssetHubView.tsx").then((module) => ({
          default: module.BotvisAssetHubSettingsPage,
        })),
    },
  ],
  rightPanelSurfaces: [
    {
      ...BOTVIS_WEB_FEATURE_META.rightPanelSurfaces[0],
      label: msg("Botvis Handoff"),
      description: msg("Cross-provider handoffs, approvals, and linked Botvis tasks."),
      icon: ArrowLeftRightIcon,
      load: () => Promise.resolve({ default: BotvisRightPanelSurfaceSlot }),
    },
    {
      ...BOTVIS_WEB_FEATURE_META.rightPanelSurfaces[1],
      label: msg("Quick Commands"),
      description: msg(
        "Project quick script commands, AI command proposals, and live structured logs.",
      ),
      icon: TerminalIcon,
      load: () => Promise.resolve({ default: UnifiedQuickCommandsSurfaceSlot }),
    },
    {
      ...BOTVIS_WEB_FEATURE_META.rightPanelSurfaces[2],
      label: msg("Bot Tasks"),
      description: msg(
        "Tasks dispatched by this Bot, pending confirmations, and recent completions.",
      ),
      icon: ListTodoIcon,
      load: () => Promise.resolve({ default: BotTasksRightPanelSurfaceSlot }),
    },
    {
      ...BOTVIS_WEB_FEATURE_META.rightPanelSurfaces[3],
      label: msg("Schedules"),
      description: msg("Scheduled tasks linked to this Bot and their recent execution history."),
      icon: CalendarClockIcon,
      load: () => Promise.resolve({ default: BotSchedulesRightPanelSurfaceSlot }),
    },
    {
      ...BOTVIS_WEB_FEATURE_META.rightPanelSurfaces[4],
      label: msg("Systems"),
      description: msg(
        "Managed business systems, built-in MCP tools, and embedded management UIs.",
      ),
      icon: ServerIcon,
      load: () => Promise.resolve({ default: BotSystemsRightPanelSurfaceSlot }),
    },
    {
      ...BOTVIS_WEB_FEATURE_META.rightPanelSurfaces[5],
      label: msg("Connectors"),
      description: msg("Connectors, MCP bindings, and capability models linked to this Bot."),
      icon: PlugIcon,
      load: () => Promise.resolve({ default: BotConnectorsRightPanelSurfaceSlot }),
    },
  ],
});
