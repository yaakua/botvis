import {
  ArrowLeftIcon,
  ArrowRightIcon,
  ChartNoAxesColumnIcon,
  PlusIcon,
  SearchIcon,
  SettingsIcon,
} from "lucide-react";
import type { ReactNode } from "react";
import { T, useGT } from "gt-react";
import { memo } from "react";
import { Link, useLocation, useNavigate } from "@tanstack/react-router";

import { useAtomValue } from "@effect/atom-react";
import { useClientSettings, useEnvironmentIdentificationMode } from "../../hooks/useSettings";
import { shortcutLabelForCommand } from "../../keybindings";
import {
  navigateHistory,
  useCanNavigateHistory,
  type HistoryDirection,
} from "../../navigationHistory";
import { primaryServerKeybindingsAtom } from "../../state/server";
import { cn, isMacPlatform } from "../../lib/utils";
import { productSurface } from "../../product/productFlags";
import { useIssuesSupported, usePullRequestsSupported } from "../../state/environments";
import { useIssuesShown } from "../../issuesSetting/issuesShown";
import { T3Wordmark } from "../T3Wordmark";
import {
  resolveEnvironmentIdentificationPillLabel,
  resolveSidebarStageBackdropVariant,
  SidebarStageBackdrop,
  useEnvironmentStageLabel,
} from "../SidebarStageBackdrop";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import {
  SidebarFooter,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarTrigger,
  useSidebar,
} from "../ui/sidebar";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { readPullRequestListPreferences } from "../pullRequest/pullRequestListPreferences";
import { useShownPathname } from "../../hooks/useShownPathname";
import { readIssueListPreferences } from "../issue/issueListPreferences";
import { IssueGlyph } from "../issue/issuePresentation";
import { isSidebarUtilityPage, useNavigateToMainApp } from "./mainAppLocation";
import { openCommandPalette } from "../../commandPaletteBus";
import { useSidebarViewMode } from "../../sidebarViewMode/sidebarViewMode";
import { useSidebarCreateBot } from "./useSidebarCreateBot";
import { BotStoreShortcut } from "./BotStoreShortcut";
import { BotvisMoreActionsButton } from "./BotvisMoreActionsButton";
import { SidebarFooterNotices } from "./SidebarFooterNotices.upcomputer";
import { SidebarHostSwitcher } from "./SidebarHostSwitcher";
import { shouldPinHostSwitcherInSidebar } from "./SidebarHostSwitcher.logic";
import { SidebarThreadUndoNotice } from "./SidebarThreadUndoNotice";
import { useIsRemoteHostActive } from "../../state/activeHost";
import { SidebarNotifications } from "~/sidebarNotifications/SidebarNotifications";
import { SidebarProviderUpdatePill } from "./SidebarProviderUpdatePill";
import { SidebarUpdateArchitectureWarning, SidebarUpdatePill } from "./SidebarUpdatePill";
import { SidebarVersionBadge } from "./SidebarVersionBadge";
import { PullRequestGlyph } from "~/components/pullRequest/pullRequestIcons";
import { APP_BASE_NAME } from "~/branding";
import { observeResize } from "~/lib/observeResize";
import { hasBotvisFeature, ProductSidebarFooterNavigation } from "~/product/ProductSlots";
import { resolveSidebarViewModePlacement } from "~/sidebarViewMode/sidebarViewVisibility";
import { SidebarViewModeToggle } from "~/sidebarViewMode/SidebarViewModeToggle";
import {
  observeSidebarFooterHeight,
  useSidebarCompact,
  useSidebarFooterTooltipSide,
} from "~/adaptiveSidebar/adaptiveSidebar";

export const SidebarChromeHeader = memo(function SidebarChromeHeader({
  isElectron,
  hideVersionBadge = false,
}: {
  isElectron: boolean;
  /** True when the active sidebar view (e.g. Bots) renders the version badge inside its own titlebar row. */
  hideVersionBadge?: boolean;
}) {
  const stageLabel = useEnvironmentStageLabel();
  const environmentIdentificationMode = useEnvironmentIdentificationMode();
  const compact = useSidebarCompact();
  const gt = useGT();
  const backdropVariant = resolveSidebarStageBackdropVariant(
    stageLabel,
    environmentIdentificationMode,
  );
  const showBrand = productSurface("sidebarHeader") === "upstream";
  const pillLabel =
    showBrand && environmentIdentificationMode === "pill"
      ? resolveEnvironmentIdentificationPillLabel(stageLabel)
      : null;
  const hasMacTrafficLights =
    isElectron && typeof navigator !== "undefined" && isMacPlatform(navigator.platform);
  const showVersionBadge = !hideVersionBadge;
  const showHeaderMoreActions =
    hasBotvisFeature &&
    showVersionBadge &&
    !compact &&
    productSurface("sidebarNotifications") === "upcomputer";
  const isEmptyOnDesktop =
    !isElectron && !showBrand && !pillLabel && !showVersionBadge && backdropVariant === null;

  return (
    <div
      data-sidebar-chrome-header=""
      data-sidebar-chrome-header-empty={isEmptyOnDesktop ? "" : undefined}
      className={cn(
        "relative flex h-[var(--workspace-topbar-height)] shrink-0 flex-row items-center gap-2 pr-3",
        isElectron && "drag-region",
        isEmptyOnDesktop && "md:hidden",
      )}
    >
      {backdropVariant ? <SidebarStageBackdrop variant={backdropVariant} /> : null}
      <div className="relative top-[calc(var(--workspace-controls-top)-env(safe-area-inset-top))] z-10 ml-[calc(var(--workspace-controls-left)+1px-env(safe-area-inset-left))] flex shrink-0 items-center md:hidden">
        <SidebarTrigger
          variant={backdropVariant ? "media-navigation" : "ghost"}
          className="relative top-auto translate-y-0"
          aria-label={gt("Toggle main sidebar")}
        />
      </div>
      <div
        className={cn(
          "relative z-10 flex h-8 min-w-0 flex-1 flex-wrap content-center items-center gap-x-2 overflow-hidden py-0.5",
          !showBrand && (hasMacTrafficLights ? "md:pl-21.5" : "md:pl-3"),
        )}
      >
        {/* UpComputer: the sidebarHeader surface shows no brand; the history buttons sit with it. */}
        {showBrand ? (
          <div className="flex shrink-0 items-center gap-1">
            <SidebarBrand onBackdrop={backdropVariant !== null} />
            {isElectron ? (
              <div className="hidden items-center md:flex">
                <HistoryNavigationButton direction="back" onBackdrop={backdropVariant !== null} />
                <HistoryNavigationButton
                  direction="forward"
                  onBackdrop={backdropVariant !== null}
                />
              </div>
            ) : null}
          </div>
        ) : null}
        {pillLabel ? (
          <div className="ml-1 flex h-7 items-center">
            <Badge data-environment-identification="pill" size="sm" variant="secondary">
              {pillLabel}
            </Badge>
          </div>
        ) : null}
        {showVersionBadge ? (
          <div
            className={cn(
              "flex min-w-0 items-center",
              hasMacTrafficLights && !showBrand && "md:translate-y-0.5",
            )}
          >
            <SidebarVersionBadge onBackdrop={backdropVariant !== null} />
          </div>
        ) : null}
      </div>
      {showHeaderMoreActions ? (
        <div
          className={cn(
            "relative z-10 flex shrink-0 items-center [-webkit-app-region:no-drag]",
            hasMacTrafficLights && !showBrand && "md:translate-y-0.5",
          )}
        >
          <BotvisMoreActionsButton
            placement="header"
            size="sm"
            onBackdrop={backdropVariant !== null}
          />
        </div>
      ) : null}
    </div>
  );
});

export function SidebarBrandWidthProbe({
  isElectron,
  onWidthChange,
}: {
  isElectron: boolean;
  onWidthChange: (width: number) => void;
}) {
  const observeWidth = (probe: HTMLDivElement) => {
    return observeResize(probe, ([entry]) => {
      if (entry) onWidthChange(entry.borderBoxSize[0]?.inlineSize ?? probe.offsetWidth);
    });
  };

  return (
    <div
      aria-hidden="true"
      className="pointer-events-none invisible fixed top-0 left-0 flex w-max border-r border-transparent pr-3"
      ref={observeWidth}
    >
      <div className="ml-[var(--workspace-titlebar-content-left)] flex gap-1">
        <SidebarBrandMark onBackdrop={false} />
        {isElectron ? <div className="w-[calc(2*var(--workspace-titlebar-control-size))]" /> : null}
      </div>
    </div>
  );
}

function HistoryNavigationButton({
  direction,
  onBackdrop,
}: {
  direction: HistoryDirection;
  onBackdrop: boolean;
}) {
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const enabled = useCanNavigateHistory(direction);
  const gt = useGT();
  const label = direction === "back" ? gt("Go back") : gt("Go forward");
  const shortcutLabel = shortcutLabelForCommand(
    keybindings,
    direction === "back" ? "navigation.back" : "navigation.forward",
  );
  const Icon = direction === "back" ? ArrowLeftIcon : ArrowRightIcon;
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            aria-label={label}
            className={cn(
              "[-webkit-app-region:no-drag]",
              onBackdrop && "relative top-auto translate-y-0",
            )}
            disabled={!enabled}
            onClick={() => navigateHistory(direction)}
            size="icon-sm"
            variant={onBackdrop ? "media-navigation" : "ghost"}
          />
        }
      >
        <Icon className="size-3.5" />
      </TooltipTrigger>
      <TooltipPopup side="bottom">
        {label}
        {shortcutLabel ? ` (${shortcutLabel})` : ""}
      </TooltipPopup>
    </Tooltip>
  );
}

function SidebarBrand({ onBackdrop }: { onBackdrop: boolean }) {
  const gt = useGT();
  return (
    <Link
      aria-label={gt("Botvis home")}
      className={cn(
        "relative z-10 ml-[var(--workspace-titlebar-content-left)] hidden h-7 w-fit min-w-0 shrink-0 items-center overflow-hidden rounded-md outline-hidden ring-ring focus-visible:ring-2 focus-visible:ring-inset md:flex",
        onBackdrop ? "text-white" : "text-foreground",
      )}
      to="/"
    >
      <SidebarBrandMark onBackdrop={onBackdrop} />
    </Link>
  );
}

function SidebarBrandMark({ onBackdrop }: { onBackdrop: boolean }) {
  return (
    <span className="inline-flex min-w-0 items-baseline gap-1 text-sm font-medium tracking-tight">
      <T3Wordmark aria-hidden className="h-[1cap] w-auto shrink-0" />
      <span
        className={cn(
          "truncate [text-box:trim-both_cap_alphabetic] supports-[text-box:trim-both_cap_alphabetic]:py-1",
          onBackdrop ? "text-white/70" : "text-muted-foreground",
        )}
      >
        {APP_BASE_NAME}
      </span>
    </span>
  );
}

function SidebarUtilityItem({
  icon,
  label,
  track,
  onClick,
}: {
  icon: ReactNode;
  label: string;
  track: string;
  onClick: () => void;
}) {
  const tooltipSide = useSidebarFooterTooltipSide();
  return (
    <SidebarMenuItem className="shrink-0">
      <Tooltip>
        <TooltipTrigger
          render={
            <SidebarMenuButton aria-label={label} data-track={track} onClick={onClick} size="icon">
              {icon}
            </SidebarMenuButton>
          }
        />
        <TooltipPopup side={tooltipSide}>{label}</TooltipPopup>
      </Tooltip>
    </SidebarMenuItem>
  );
}

const SidebarUtilityMenu = memo(function SidebarUtilityMenu({
  compactOverride,
}: {
  readonly compactOverride?: boolean | undefined;
} = {}) {
  const navigate = useNavigate();
  const navigateToMainApp = useNavigateToMainApp();
  const gt = useGT();
  const { isMobile, setOpenMobile } = useSidebar();
  // UpComputer: follows the page on screen, like the settings nav that replaces
  // this sidebar, rather than a path whose page is still loading.
  const locationPathname = useLocation({ select: (location) => location.pathname });
  const sidebarCompact = useSidebarCompact();
  const compact = compactOverride ?? sidebarCompact;
  const isOnUtilityPage = isSidebarUtilityPage(useShownPathname() ?? locationPathname);
  const pullRequestsSupported = usePullRequestsSupported();
  const issuesShown = useIssuesShown();
  const issuesSupported = useIssuesSupported() && issuesShown;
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
    if (isMobile) {
      setOpenMobile(false);
    }
    void navigate({ to: "/settings/usage" });
  };

  const sidebarHostSwitcherEnabled = useClientSettings(
    (settings) => settings.sidebarHostSwitcherEnabled,
  );
  const isRemoteHostActive = useIsRemoteHostActive();
  const sidebarViewSwitcherEnabled = useClientSettings(
    (settings) => settings.sidebarViewSwitcherEnabled,
  );
  const { showBottomBar } = resolveSidebarViewModePlacement({
    viewSwitcherEnabled: sidebarViewSwitcherEnabled,
  });

  const handleBackClick = () => {
    closeMobileSidebar();
    void navigateToMainApp();
  };

  const showViews = hasBotvisFeature;
  const showHostSwitcher = shouldPinHostSwitcherInSidebar({
    hasBotvisFeature,
    sidebarHostSwitcherEnabled,
    isRemoteHostActive,
  });
  const isUpcomputerBotvis =
    hasBotvisFeature && productSurface("sidebarNotifications") === "upcomputer";
  const showUtilityRow = !isUpcomputerBotvis || compact;

  return (
    <>
      {showHostSwitcher && <SidebarHostSwitcher />}
      {showUtilityRow ? (
        <SidebarMenu className="flex-row items-center">
          {hasBotvisFeature ? (
            isUpcomputerBotvis ? (
              <BotvisMoreActionsButton placement="footer" />
            ) : (
              <>
                <SidebarUtilityItem
                  icon={<SettingsIcon />}
                  label={gt("Settings")}
                  track="sidebar.settings"
                  onClick={handleSettingsClick}
                />
                <SidebarUtilityItem
                  icon={<ChartNoAxesColumnIcon />}
                  label={gt("Usage")}
                  track="sidebar.usage"
                  onClick={handleUsageClick}
                />
              </>
            )
          ) : isOnUtilityPage ? (
            <SidebarMenuItem className="min-w-0 flex-1">
              <SidebarMenuButton data-track="sidebar.back" onClick={handleBackClick}>
                <ArrowLeftIcon />
                <span>
                  <T>Back</T>
                </span>
              </SidebarMenuButton>
            </SidebarMenuItem>
          ) : (
            <>
              <SidebarUtilityItem
                icon={<SettingsIcon />}
                label={gt("Settings")}
                track="sidebar.settings"
                onClick={handleSettingsClick}
              />
              <ProductSidebarFooterNavigation />
              {pullRequestsSupported ? (
                <SidebarUtilityItem
                  icon={<PullRequestGlyph.pullRequest />}
                  label={gt("Pull requests")}
                  track="sidebar.pull_requests"
                  onClick={handlePullRequestsClick}
                />
              ) : null}
              {issuesSupported ? (
                <SidebarUtilityItem
                  icon={<IssueGlyph.issue />}
                  label={gt("Issues", { $context: "sidebar link to the list of issues" })}
                  track="sidebar.issues"
                  onClick={handleIssuesClick}
                />
              ) : null}
              <SidebarUtilityItem
                icon={<ChartNoAxesColumnIcon />}
                label={gt("Usage")}
                track="sidebar.usage"
                onClick={handleUsageClick}
              />
            </>
          )}
          {/* UpComputer: the row holds only buttons; notices sit above it (SidebarFooterNotices). */}
          {!hasBotvisFeature ? (
            productSurface("sidebarNotifications") === "upcomputer" ? (
              <SidebarNotifications />
            ) : (
              <>
                <SidebarThreadUndoNotice />
                <SidebarUpdatePill />
              </>
            )
          ) : null}
        </SidebarMenu>
      ) : null}
      {showViews && showBottomBar && (
        <SidebarMenu>
          <SidebarViewModeToggle />
        </SidebarMenu>
      )}
    </>
  );
});

function SidebarShortcuts({ compact }: { compact: boolean }) {
  const [mode] = useSidebarViewMode();
  const gt = useGT();
  const createBot = useSidebarCreateBot();
  const showSearch = useClientSettings((settings) => settings.sidebarFooterSearchEnabled);
  const showCreateBot = useClientSettings((settings) => settings.sidebarFooterCreateBotEnabled);
  if (compact || mode !== "bots" || (!showSearch && !showCreateBot))
    return <BotStoreShortcut compact={compact} />;

  return (
    <div
      data-sidebar-shortcuts=""
      className="@container/shortcuts flex shrink-0 items-center gap-1.5 [&>[data-store-shortcut]]:flex-1"
    >
      <BotStoreShortcut compact={false} />
      {showSearch ? (
        <button
          type="button"
          data-testid="botvis-sidebar-search"
          data-track="sidebar.botvis.search"
          onClick={() => openCommandPalette()}
          className="flex h-9 min-w-9 cursor-pointer first:grow items-center justify-center gap-1.5 rounded-lg bg-sidebar-row-hover/55 px-2 text-xs font-medium text-sidebar-foreground hover:bg-sidebar-row-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        >
          <SearchIcon aria-hidden className="size-4 shrink-0" />
          <span className="sr-only @[232px]/shortcuts:not-sr-only">{gt("Search")}</span>
        </button>
      ) : null}
      {showCreateBot ? (
        <Tooltip>
          <TooltipTrigger
            render={
              <button
                type="button"
                aria-label={gt("Create Bot")}
                data-testid="botvis-sidebar-new-bot"
                data-track="sidebar.botvis.new_bot"
                onClick={createBot}
                className="inline-flex size-9 shrink-0 cursor-pointer items-center justify-center rounded-lg bg-sidebar-row-hover/55 text-sidebar-foreground hover:bg-sidebar-row-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              >
                <PlusIcon aria-hidden className="size-4" />
              </button>
            }
          />
          <TooltipPopup side="top">{gt("Create Bot")}</TooltipPopup>
        </Tooltip>
      ) : null}
    </div>
  );
}

export const SidebarChromeFooter = memo(function SidebarChromeFooter({
  compact,
}: {
  readonly compact?: boolean | undefined;
} = {}) {
  const sidebarCompact = useSidebarCompact();
  return (
    <SidebarFooter ref={observeSidebarFooterHeight}>
      <SidebarProviderUpdatePill />
      {productSurface("sidebarNotifications") === "upcomputer" ? (
        <SidebarFooterNotices />
      ) : (
        <SidebarUpdateArchitectureWarning />
      )}
      {hasBotvisFeature && <SidebarShortcuts compact={compact ?? sidebarCompact} />}
      <SidebarUtilityMenu compactOverride={compact} />
    </SidebarFooter>
  );
});
