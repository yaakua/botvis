import {
  openBotvisAllSessionsDialog,
  openBotvisSessionCenter,
  openBotvisWelcomeOnboarding,
} from "@botvis/web";
import { useLocation, useNavigate } from "@tanstack/react-router";
import { memo } from "react";

import { useClientSettings } from "~/hooks/useSettings";
import { useIssuesShown } from "~/issuesSetting/issuesShown";
import { hasBotvisFeature } from "~/product/ProductSlots";
import { productSurface } from "~/product/productFlags";
import { SidebarNotifications } from "~/sidebarNotifications/SidebarNotifications";
import { setSidebarViewMode, useSidebarAssetHubEnabled } from "~/sidebarViewMode/sidebarViewMode";
import { resolveSidebarViewModePlacement } from "~/sidebarViewMode/sidebarViewVisibility";
import { useIssuesSupported, usePullRequestsSupported } from "~/state/environments";
import { readIssueListPreferences } from "../issue/issueListPreferences";
import { readPullRequestListPreferences } from "../pullRequest/pullRequestListPreferences";
import { useSidebar } from "../ui/sidebar";
import { BotvisSidebarMoreMenu } from "./BotvisSidebarMoreMenu";
import { isSidebarUtilityPage, useNavigateToMainApp } from "./mainAppLocation";
import { SidebarHostMenuSection, useSidebarHostSwitcherController } from "./SidebarHostSwitcher";

export const BotvisMoreActionsButton = memo(function BotvisMoreActionsButton({
  placement = "header",
  size = "sm",
  onBackdrop = false,
}: {
  readonly placement?: "header" | "footer";
  readonly size?: "sm" | "md";
  readonly onBackdrop?: boolean;
}) {
  const navigate = useNavigate();
  const navigateToMainApp = useNavigateToMainApp();
  const pathname = useLocation({ select: (location) => location.pathname });
  const { isMobile, setOpen, setOpenMobile } = useSidebar();
  const pullRequestsSupported = usePullRequestsSupported();
  const issuesShown = useIssuesShown();
  const issuesSupported = useIssuesSupported() && issuesShown;
  const assetHubEnabled = useSidebarAssetHubEnabled();
  const sidebarSessionCenterMode = useClientSettings(
    (settings) => settings.sidebarSessionCenterMode,
  );
  const sidebarRecentSessionsEnabled = useClientSettings(
    (settings) => settings.sidebarRecentSessionsEnabled,
  );
  const showSessionCenterEntry =
    sidebarSessionCenterMode === "hidden" || !sidebarRecentSessionsEnabled;
  const sidebarHostSwitcherEnabled = useClientSettings(
    (settings) => settings.sidebarHostSwitcherEnabled,
  );
  const sidebarViewSwitcherEnabled = useClientSettings(
    (settings) => settings.sidebarViewSwitcherEnabled,
  );
  const sidebarHiddenViewModes = useClientSettings((settings) => settings.sidebarHiddenViewModes);
  const { moreMenuModes } = resolveSidebarViewModePlacement({
    viewSwitcherEnabled: sidebarViewSwitcherEnabled,
    hiddenViewModes: sidebarHiddenViewModes,
  });

  const hostController = useSidebarHostSwitcherController();

  if (!hasBotvisFeature || productSurface("sidebarNotifications") !== "upcomputer") {
    return null;
  }

  const closeMobileSidebar = () => {
    if (isMobile) {
      setOpenMobile(false);
    }
  };

  const handlePullRequestsClick = () => {
    closeMobileSidebar();
    void navigate({
      to: "/pull-requests",
      search: readPullRequestListPreferences(),
    });
  };

  const handleIssuesClick = () => {
    closeMobileSidebar();
    void navigate({ to: "/issues", search: readIssueListPreferences() });
  };

  const handleSettingsClick = () => {
    closeMobileSidebar();
    void navigate({ to: "/settings" });
  };

  const handleUsageClick = () => {
    closeMobileSidebar();
    void navigate({ to: "/settings/usage" });
  };

  const handleEnvironmentsClick = () => {
    closeMobileSidebar();
    void navigate({ to: "/settings/connections" });
  };

  const handleOpenRecentSessions = () => {
    closeMobileSidebar();
    openBotvisAllSessionsDialog();
  };

  const handleOpenSessionCenter = () => {
    closeMobileSidebar();
    openBotvisSessionCenter();
  };

  const handleAccountClick = () => {
    closeMobileSidebar();
    void navigate({ to: "/settings/botvis-account" as never });
  };

  const handleSignInClick = () => {
    closeMobileSidebar();
    openBotvisWelcomeOnboarding();
  };

  const handleAgentSettingsClick = () => {
    closeMobileSidebar();
    void navigate({ to: "/settings/providers" });
  };

  const handleAssetsClick = () => {
    closeMobileSidebar();
    void navigate({ to: "/$", params: { _splat: "assets" } });
  };

  const handleAssetHubClick = () => {
    closeMobileSidebar();
    void navigate({ to: "/$", params: { _splat: "asset-hub" } });
  };

  const handleBotStoreClick = () => {
    closeMobileSidebar();
    void navigate({ to: "/$", params: { _splat: "bot-store" } });
  };

  const handleConnectorsClick = () => {
    closeMobileSidebar();
    void navigate({ to: "/$", params: { _splat: "connectors" } });
  };

  const handleVaultClick = () => {
    closeMobileSidebar();
    void navigate({ to: "/settings/botvis-vault" as never });
  };

  const handleSchedulesClick = () => {
    closeMobileSidebar();
    void navigate({ to: "/$", params: { _splat: "schedules" } });
  };

  const handleFeedbackClick = () => {
    closeMobileSidebar();
    void navigate({ to: "/$", params: { _splat: "feedback" } });
  };

  const renderMoreMenuHeader = (close: () => void) => (
    <BotvisSidebarMoreMenu
      close={close}
      pullRequestsSupported={pullRequestsSupported}
      issuesSupported={issuesSupported}
      assetHubEnabled={assetHubEnabled}
      moreMenuViewModes={moreMenuModes}
      showSessionCenterEntry={showSessionCenterEntry}
      showRecentSessionsEntry
      showHostSwitcherEntry={!sidebarHostSwitcherEnabled}
      hostSwitcherSection={
        !sidebarHostSwitcherEnabled ? (
          <SidebarHostMenuSection controller={hostController} onCloseMenu={close} />
        ) : undefined
      }
      onSelectViewMode={(mode) => {
        setSidebarViewMode(mode);
        if (isMobile) {
          setOpenMobile(true);
        } else {
          setOpen(true);
        }
        if (isSidebarUtilityPage(pathname)) {
          void navigateToMainApp();
        }
      }}
      onOpenSessionCenter={handleOpenSessionCenter}
      onOpenRecentSessions={handleOpenRecentSessions}
      onNavigateEnvironments={handleEnvironmentsClick}
      onNavigateAccount={handleAccountClick}
      onSignIn={handleSignInClick}
      onNavigateSettings={handleSettingsClick}
      onNavigateAgentSettings={handleAgentSettingsClick}
      onNavigateAssets={handleAssetsClick}
      onNavigateLocalAssetHub={handleAssetHubClick}
      onNavigateBotStore={handleBotStoreClick}
      onNavigateConnectors={handleConnectorsClick}
      onNavigateSchedules={handleSchedulesClick}
      onNavigateVault={handleVaultClick}
      onNavigateUsage={handleUsageClick}
      onNavigateFeedback={handleFeedbackClick}
      onNavigatePullRequests={handlePullRequestsClick}
      onNavigateIssues={handleIssuesClick}
    />
  );

  return (
    <SidebarNotifications
      triggerKind="more-actions"
      placement={placement}
      headerButtonSize={size}
      iconOnly={placement === "footer"}
      onBackdrop={onBackdrop}
      moreMenuHeader={renderMoreMenuHeader}
      extraDialogs={!sidebarHostSwitcherEnabled ? hostController.dialogs : undefined}
    />
  );
});
