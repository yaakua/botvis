import {
  DEFAULT_CLIENT_SETTINGS,
  DEFAULT_SIDEBAR_BOT_LAYOUT,
  DEFAULT_SIDEBAR_SESSION_CENTER_MODE,
  type SidebarBotLayout,
  type SidebarSessionCenterMode,
  type SidebarViewTab,
} from "@t3tools/contracts/settings";
import { msg, useGT, useMessages } from "gt-react";
import { BotIcon, CalendarClockIcon, CheckIcon, FolderIcon, PinIcon } from "lucide-react";

import { updateClientSettings, useClientSettings } from "../../hooks/useSettings";
import { cn } from "../../lib/utils";
import { hasBotvisFeature } from "../../product/ProductSlots";
import {
  ALL_SIDEBAR_VIEW_MODES,
  resolveSidebarViewModePlacement,
} from "../../sidebarViewMode/sidebarViewVisibility";
import { Switch } from "../ui/switch";
import { SettingResetButton, SettingsRow, SettingsSection } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

const SESSION_CENTER_MODE_OPTIONS: ReadonlyArray<{
  readonly value: SidebarSessionCenterMode;
  readonly label: string;
  readonly description: string;
}> = [
  {
    value: "status_bar",
    label: msg("Status reminders"),
    description: msg("Show compact reminder pills that open Session Center."),
  },
  {
    value: "inline",
    label: msg("Inline list"),
    description: msg("Keep the expandable Recent Sessions list inside the primary sidebar."),
  },
  {
    value: "hidden",
    label: msg("Hide reminders"),
    description: msg("Hide the dynamic row; Session Center stays in the toolbar."),
  },
];

const BOT_LAYOUT_OPTIONS: ReadonlyArray<{
  readonly value: SidebarBotLayout;
  readonly label: string;
  readonly description: string;
}> = [
  {
    value: "hybrid",
    label: msg("Pinned cards + list"),
    description: msg("Pinned Bots as top cards, others as list rows."),
  },
  {
    value: "list",
    label: msg("List only"),
    description: msg("All Bots as rows; pinned Bots stay on top with a pin icon."),
  },
  {
    value: "cards",
    label: msg("Cards only"),
    description: msg("Show all Bots as compact grid cards."),
  },
];

function BotLayoutMiniPreview({
  variant,
  selected,
}: {
  readonly variant: SidebarBotLayout;
  readonly selected: boolean;
}) {
  const accent = selected ? "bg-primary/20 border-primary/35" : "bg-muted/80 border-border/70";
  const line = selected ? "bg-foreground/30" : "bg-foreground/20";
  const subtle = selected ? "bg-foreground/15" : "bg-foreground/10";

  if (variant === "hybrid") {
    return (
      <div
        aria-hidden
        className="flex h-16 w-full flex-col gap-1.5 rounded-lg border border-border/60 bg-background/80 p-2"
      >
        <div className="grid grid-cols-3 gap-1">
          {[0, 1, 2].map((index) => (
            <div
              key={index}
              className={cn(
                "flex h-6 flex-col items-center justify-center gap-0.5 rounded-md border",
                accent,
              )}
            >
              <span className={cn("size-2.5 rounded-full", line)} />
              <span className={cn("h-0.5 w-3 rounded-full", subtle)} />
            </div>
          ))}
        </div>
        <div className="flex flex-col gap-1">
          {[0, 1].map((index) => (
            <div key={index} className="flex items-center gap-1.5">
              <span className={cn("size-2.5 shrink-0 rounded-full", subtle)} />
              <span className={cn("h-1.5 flex-1 rounded-full", subtle)} />
            </div>
          ))}
        </div>
      </div>
    );
  }

  if (variant === "list") {
    const previewRows = [
      { id: "pinned", pinned: true },
      { id: "row-1", pinned: false },
      { id: "row-2", pinned: false },
    ] as const;
    return (
      <div
        aria-hidden
        className="flex h-16 w-full flex-col justify-between rounded-lg border border-border/60 bg-background/80 p-2"
      >
        {previewRows.map(({ id, pinned }) => (
          <div key={id} className="flex items-center gap-1.5">
            <span className={cn("size-3 shrink-0 rounded-full", pinned ? line : subtle)} />
            <div className="flex min-w-0 flex-1 items-center gap-1">
              {pinned ? (
                <PinIcon
                  className={cn(
                    "size-2.5 shrink-0",
                    selected ? "text-primary" : "text-muted-foreground",
                  )}
                />
              ) : null}
              <span className={cn("h-1.5 flex-1 rounded-full", pinned ? line : subtle)} />
            </div>
          </div>
        ))}
      </div>
    );
  }

  const previewCards = [
    { id: "card-1", pinned: true },
    { id: "card-2", pinned: true },
    { id: "card-3", pinned: false },
    { id: "card-4", pinned: false },
    { id: "card-5", pinned: false },
    { id: "card-6", pinned: false },
  ] as const;
  return (
    <div
      aria-hidden
      className="grid h-16 w-full grid-cols-3 gap-1 rounded-lg border border-border/60 bg-background/80 p-2"
    >
      {previewCards.map(({ id, pinned }) => (
        <div
          key={id}
          className={cn(
            "relative flex flex-col items-center justify-center gap-0.5 rounded-md border",
            pinned ? accent : "border-border/50 bg-muted/45",
          )}
        >
          <span className={cn("size-2 rounded-full", pinned ? line : subtle)} />
          <span className={cn("h-0.5 w-3 rounded-full", subtle)} />
        </div>
      ))}
    </div>
  );
}

export function SidebarLayoutSettingsSection() {
  const gt = useGT();
  const m = useMessages();
  const searchableSetting = useSearchableSetting();

  const sidebarBotLayout = useClientSettings((settings) => settings.sidebarBotLayout);
  const sidebarSessionCenterMode = useClientSettings(
    (settings) => settings.sidebarSessionCenterMode,
  );
  const sidebarRecentSessionsEnabled = useClientSettings(
    (settings) => settings.sidebarRecentSessionsEnabled,
  );
  const effectiveSessionCenterMode: SidebarSessionCenterMode =
    sidebarSessionCenterMode === "inline" || sidebarSessionCenterMode === "hidden"
      ? sidebarSessionCenterMode
      : sidebarRecentSessionsEnabled === false
        ? "hidden"
        : "status_bar";
  const sidebarHostSwitcherEnabled = useClientSettings(
    (settings) => settings.sidebarHostSwitcherEnabled,
  );
  const sidebarViewSwitcherEnabled = useClientSettings(
    (settings) => settings.sidebarViewSwitcherEnabled,
  );
  const sidebarHiddenViewModes = useClientSettings((settings) => settings.sidebarHiddenViewModes);

  if (!hasBotvisFeature) return null;

  const hiddenSet = new Set<SidebarViewTab>(sidebarHiddenViewModes);
  const placement = resolveSidebarViewModePlacement({
    viewSwitcherEnabled: sidebarViewSwitcherEnabled,
    hiddenViewModes: sidebarHiddenViewModes,
  });

  const viewTabMeta: Record<
    SidebarViewTab,
    { readonly label: string; readonly icon: typeof BotIcon }
  > = {
    bots: { label: gt("Bot", { $context: "sidebar view mode toggle" }), icon: BotIcon },
    projects: { label: gt("Projects"), icon: FolderIcon },
    tasks: {
      label: gt("Tasks", { $context: "sidebar view mode toggle" }),
      icon: CalendarClockIcon,
    },
  };

  const toggleBottomViewTab = (tab: SidebarViewTab) => {
    const nextHidden = hiddenSet.has(tab)
      ? sidebarHiddenViewModes.filter((entry) => entry !== tab)
      : [...sidebarHiddenViewModes, tab];
    void updateClientSettings({ sidebarHiddenViewModes: nextHidden });
  };

  return (
    <SettingsSection id="appearance-sidebar" title={gt("Sidebar layout")}>
      <SettingsRow
        {...searchableSetting("sidebar-bot-layout")}
        description={gt("Choose how pinned and regular Bots are arranged in the Bot sidebar.")}
        resetAction={
          sidebarBotLayout !== DEFAULT_SIDEBAR_BOT_LAYOUT ? (
            <SettingResetButton
              ariaLabel={gt("Reset Bot list layout to default")}
              onClick={() =>
                void updateClientSettings({ sidebarBotLayout: DEFAULT_SIDEBAR_BOT_LAYOUT })
              }
            />
          ) : null
        }
      >
        <div
          role="radiogroup"
          aria-label={gt("Bot list layout")}
          className="grid grid-cols-1 gap-2.5 pt-1 sm:grid-cols-3"
        >
          {BOT_LAYOUT_OPTIONS.map((option) => {
            const selected = sidebarBotLayout === option.value;
            const label = m(option.label);
            const description = m(option.description);
            return (
              <button
                key={option.value}
                type="button"
                role="radio"
                aria-checked={selected}
                data-testid={`sidebar-bot-layout-${option.value}`}
                onClick={() => void updateClientSettings({ sidebarBotLayout: option.value })}
                className={cn(
                  "flex cursor-pointer flex-col gap-2 rounded-xl border p-2.5 text-left transition-colors outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                  selected
                    ? "border-primary/60 bg-primary/[0.05] shadow-2xs"
                    : "border-border/75 bg-card/40 hover:border-border hover:bg-muted/40",
                )}
              >
                <BotLayoutMiniPreview variant={option.value} selected={selected} />
                <div className="flex items-start justify-between gap-1.5">
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-foreground">{label}</div>
                    <p className="mt-0.5 text-2xs leading-snug text-muted-foreground">
                      {description}
                    </p>
                  </div>
                  {selected ? (
                    <span className="mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground">
                      <CheckIcon aria-hidden className="size-2.5" />
                    </span>
                  ) : null}
                </div>
              </button>
            );
          })}
        </div>
      </SettingsRow>

      <SettingsRow
        {...searchableSetting("sidebar-recent-sessions")}
        description={gt(
          "Choose how active session reminders appear in the primary sidebar. Session Center remains available from the toolbar and More actions.",
        )}
        resetAction={
          effectiveSessionCenterMode !== DEFAULT_SIDEBAR_SESSION_CENTER_MODE ? (
            <SettingResetButton
              ariaLabel={gt("Reset Session Center display mode to default")}
              onClick={() =>
                void updateClientSettings({
                  sidebarSessionCenterMode: DEFAULT_SIDEBAR_SESSION_CENTER_MODE,
                  sidebarRecentSessionsEnabled: true,
                })
              }
            />
          ) : null
        }
      >
        <div
          role="radiogroup"
          aria-label={gt("Session Center reminders")}
          className="grid grid-cols-1 gap-2 pt-1 sm:grid-cols-3"
        >
          {SESSION_CENTER_MODE_OPTIONS.map((option) => {
            const selected = effectiveSessionCenterMode === option.value;
            const label = m(option.label);
            const description = m(option.description);
            return (
              <button
                key={option.value}
                type="button"
                role="radio"
                aria-checked={selected}
                data-testid={`sidebar-session-center-mode-${option.value}`}
                onClick={() =>
                  void updateClientSettings({
                    sidebarSessionCenterMode: option.value,
                    sidebarRecentSessionsEnabled: option.value !== "hidden",
                  })
                }
                className={cn(
                  "flex cursor-pointer flex-col gap-1 rounded-xl border p-2.5 text-left transition-colors outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                  selected
                    ? "border-primary/60 bg-primary/[0.05] shadow-2xs"
                    : "border-border/75 bg-card/40 hover:border-border hover:bg-muted/40",
                )}
              >
                <div className="flex items-center justify-between gap-1.5">
                  <span className="text-xs font-semibold text-foreground">{label}</span>
                  {selected ? (
                    <span className="flex size-4 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground">
                      <CheckIcon aria-hidden className="size-2.5" />
                    </span>
                  ) : null}
                </div>
                <p className="text-2xs leading-snug text-muted-foreground">{description}</p>
              </button>
            );
          })}
        </div>
      </SettingsRow>

      <SettingsRow
        {...searchableSetting("sidebar-host-switcher")}
        description={gt(
          "Pin the host switcher at the bottom of the sidebar. When off, manage hosts and paired devices from More actions.",
        )}
        resetAction={
          sidebarHostSwitcherEnabled !== DEFAULT_CLIENT_SETTINGS.sidebarHostSwitcherEnabled ? (
            <SettingResetButton
              ariaLabel={gt("Reset host switcher visibility to default")}
              onClick={() =>
                void updateClientSettings({
                  sidebarHostSwitcherEnabled: DEFAULT_CLIENT_SETTINGS.sidebarHostSwitcherEnabled,
                })
              }
            />
          ) : null
        }
        control={
          <Switch
            checked={sidebarHostSwitcherEnabled}
            onCheckedChange={(checked) =>
              void updateClientSettings({ sidebarHostSwitcherEnabled: Boolean(checked) })
            }
            aria-label={gt("Show host switcher in sidebar")}
          />
        }
      />

      <SettingsRow
        {...searchableSetting("sidebar-view-tabs")}
        description={gt(
          "Show the Bot, Projects, and Tasks tabs at the bottom of the sidebar. More actions stays visible and includes any hidden views.",
        )}
        resetAction={
          sidebarViewSwitcherEnabled !== DEFAULT_CLIENT_SETTINGS.sidebarViewSwitcherEnabled ||
          sidebarHiddenViewModes.length > 0 ? (
            <SettingResetButton
              ariaLabel={gt("Reset bottom view tabs to default")}
              onClick={() =>
                void updateClientSettings({
                  sidebarViewSwitcherEnabled: DEFAULT_CLIENT_SETTINGS.sidebarViewSwitcherEnabled,
                  sidebarHiddenViewModes: DEFAULT_CLIENT_SETTINGS.sidebarHiddenViewModes,
                })
              }
            />
          ) : null
        }
        control={
          <Switch
            checked={sidebarViewSwitcherEnabled}
            onCheckedChange={(checked) =>
              void updateClientSettings({ sidebarViewSwitcherEnabled: Boolean(checked) })
            }
            aria-label={gt("Show bottom view tabs")}
          />
        }
      >
        {sidebarViewSwitcherEnabled ? (
          <div className="flex flex-col gap-2 pt-1">
            <div className="flex flex-wrap items-center gap-2">
              {ALL_SIDEBAR_VIEW_MODES.map((tab) => {
                const { label, icon: Icon } = viewTabMeta[tab];
                const shown = !hiddenSet.has(tab);
                return (
                  <button
                    key={tab}
                    type="button"
                    role="switch"
                    aria-checked={shown}
                    data-testid={`sidebar-view-tab-toggle-${tab}`}
                    onClick={() => toggleBottomViewTab(tab)}
                    className={cn(
                      "inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                      shown
                        ? "border-primary/45 bg-primary/[0.08] text-foreground"
                        : "border-border/75 bg-muted/30 text-muted-foreground hover:bg-muted/60 hover:text-foreground",
                    )}
                  >
                    <Icon
                      aria-hidden
                      className={cn("size-3.5 shrink-0", shown && "text-primary")}
                    />
                    <span>{label}</span>
                    {shown ? (
                      <CheckIcon aria-hidden className="size-3 shrink-0 text-primary" />
                    ) : null}
                  </button>
                );
              })}
            </div>
            <p className="text-xs text-muted-foreground">
              {!placement.showBottomBar
                ? gt(
                    "Fewer than two tabs are selected, so the bottom bar is hidden and all three views appear in More actions.",
                  )
                : placement.moreMenuModes.length > 0
                  ? gt("Hidden tabs automatically move into More actions.")
                  : gt(
                      "Turn off individual tabs to move them into More actions without losing access.",
                    )}
            </p>
          </div>
        ) : null}
      </SettingsRow>
    </SettingsSection>
  );
}
