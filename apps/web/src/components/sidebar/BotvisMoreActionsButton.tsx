import {
  openBotvisAllSessionsPage,
  openBotvisSessionCenter,
  openBotvisWelcomeOnboarding,
} from "@botvis/web";
import { useNavigate } from "@tanstack/react-router";
import { memo } from "react";

import { useClientSettings } from "~/hooks/useSettings";
import { useIssuesShown } from "~/issuesSetting/issuesShown";
import { hasBotvisFeature } from "~/product/ProductSlots";
import { productSurface } from "~/product/productFlags";
import { SidebarNotifications } from "~/sidebarNotifications/SidebarNotifications";
import { useSidebarAssetHubEnabled } from "~/sidebarViewMode/sidebarViewMode";
import { useIsRemoteHostActive } from "~/state/activeHost";
import { useIssuesSupported, usePullRequestsSupported } from "~/state/environments";
import { readIssueListPreferences } from "../issue/issueListPreferences";
import { readPullRequestListPreferences } from "../pullRequest/pullRequestListPreferences";
import { useSidebar } from "../ui/sidebar";
import { BotvisSidebarMoreMenu } from "./BotvisSidebarMoreMenu";
import { SidebarHostMenuSection, useSidebarHostSwitcherController } from "./SidebarHostSwitcher";
import { shouldPinHostSwitcherInSidebar } from "./SidebarHostSwitcher.logic";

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
  const { isMobile, setOpenMobile } = useSidebar();
  const pullRequestsSupported = usePullRequestsSupported();
  const issuesShown = useIssuesShown();
  const issuesSupported = useIssuesSupported() && issuesShown;
  const assetHubEnabled = useSidebarAssetHubEnabled();
  const sidebarHostSwitcherEnabled = useClientSettings(
    (settings) => settings.sidebarHostSwitcherEnabled,
  );
  const isRemoteHostActive = useIsRemoteHostActive();
  const hostSwitcherPinnedInSidebar = shouldPinHostSwitcherInSidebar({
    hasBotvisFeature,
    sidebarHostSwitcherEnabled,
    isRemoteHostActive,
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
    openBotvisAllSessionsPage();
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

  const openNewWindow =
    typeof window === "undefined" ? undefined : window.desktopBridge?.openNewWindow;
  const handleOpenNewWindow = openNewWindow
    ? () => {
        closeMobileSidebar();
        void openNewWindow().catch(() => undefined);
      }
    : undefined;

  const renderMoreMenuHeader = (close: () => void) => (
    <BotvisSidebarMoreMenu
      close={close}
      pullRequestsSupported={pullRequestsSupported}
      issuesSupported={issuesSupported}
      assetHubEnabled={assetHubEnabled}
      showRecentSessionsEntry
      showHostSwitcherEntry={!hostSwitcherPinnedInSidebar}
      hostSwitcherSection={
        !hostSwitcherPinnedInSidebar ? (
          <SidebarHostMenuSection controller={hostController} onCloseMenu={close} />
        ) : undefined
      }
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
      {...(handleOpenNewWindow ? { onOpenNewWindow: handleOpenNewWindow } : {})}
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
      extraDialogs={!hostSwitcherPinnedInSidebar ? hostController.dialogs : undefined}
    />
  );
});
