import { lazy, Suspense } from "react";
import {
  ArrowLeftRightIcon,
  CalendarClockIcon,
  KeyRoundIcon,
  ShieldCheckIcon,
  TerminalIcon,
} from "lucide-react";
import { msg } from "gt-react";

// Pure host contract only at module load (matches packages/tasks-web/src/feature.tsx).
import type { EnvironmentId } from "@t3tools/contracts";
import {
  defineExperimentalWebFeature,
  type ExperimentalWebChatComposerAccessoryProps,
  type ExperimentalWebChatMessageFooterProps,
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

const LazyProjectQuickCommandsSurface = lazy(() =>
  import("./components/ProjectQuickCommandsSurface.tsx").then((module) => ({
    default: module.ProjectQuickCommandsSurface,
  })),
);

const LazyProjectQuickCommandsHeaderAccessory = lazy(() =>
  import("./components/ProjectQuickCommandsSurface.tsx").then((module) => ({
    default: module.ProjectQuickCommandsHeaderAccessory,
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

function ProjectQuickCommandsSurfaceSlot(props: ExperimentalWebRightPanelSurfaceProps) {
  return (
    <Suspense fallback={null}>
      <LazyProjectQuickCommandsSurface {...props} />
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

/**
 * Trusted build-time registration for the Botvis Control Plane web feature.
 * Uses Botvis's official ExperimentalWebFeature APIs for routes, Bot-first
 * sidebar section, settings, coordinator, and right-panel handoff surface.
 */
export const BOTVIS_WEB_FEATURE = defineExperimentalWebFeature({
  id: BOTVIS_WEB_FEATURE_META.id,
  version: BOTVIS_WEB_FEATURE_META.version,
  sidebarSection: BotvisSidebarSectionSlot,
  coordinator: BotvisCoordinatorSlot,
  chatHeaderAccessory: ProjectQuickCommandsHeaderAccessorySlot,
  threadDetailsAccessory: ProjectQuickCommandsDetailsAccessorySlot,
  chatComposerAccessory: BotvisThreadComposerAccessorySlot,
  chatMessageFooter: BotvisThreadMessageFooterSlot,
  composerRecipients: botvisComposerRecipientsLazy,
  subscribeComposerRecipients: subscribeBotvisComposerRecipientsLazy,
  routes: [
    { ...BOTVIS_WEB_FEATURE_META.routes[0], load: () => import("./views/BotvisHubRoute.tsx") },
    { ...BOTVIS_WEB_FEATURE_META.routes[1], load: () => import("./views/BotvisInboxView.tsx") },
    { ...BOTVIS_WEB_FEATURE_META.routes[2], load: () => import("./views/BotvisPortfolioView.tsx") },
    { ...BOTVIS_WEB_FEATURE_META.routes[3], load: () => import("./views/BotvisSchedulesView.tsx") },
    { ...BOTVIS_WEB_FEATURE_META.routes[4], load: () => import("./views/BotvisApprovalsView.tsx") },
    { ...BOTVIS_WEB_FEATURE_META.routes[5], load: () => import("./views/BotvisVaultView.tsx") },
    { ...BOTVIS_WEB_FEATURE_META.routes[6], load: () => import("./views/BotvisOntologyView.tsx") },
  ],
  navigation: [],
  settings: [
    {
      ...BOTVIS_WEB_FEATURE_META.settings[0],
      label: msg("Approvals & Ops"),
      icon: ShieldCheckIcon,
      load: () =>
        import("./views/BotvisApprovalsView.tsx").then((module) => ({
          default: module.BotvisSettingsPage,
        })),
    },
    {
      ...BOTVIS_WEB_FEATURE_META.settings[1],
      label: msg("Vault & Migration"),
      icon: KeyRoundIcon,
      load: () =>
        import("./views/BotvisVaultView.tsx").then((module) => ({
          default: module.BotvisVaultSettingsPage,
        })),
    },
    {
      ...BOTVIS_WEB_FEATURE_META.settings[2],
      label: msg("Bot Schedules"),
      icon: CalendarClockIcon,
      load: () =>
        import("./views/BotvisSchedulesView.tsx").then((module) => ({
          default: module.BotvisSchedulesSettingsPage,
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
      load: () => Promise.resolve({ default: ProjectQuickCommandsSurfaceSlot }),
    },
  ],
});
