import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { BotIcon, ClockIcon, FolderIcon, SearchIcon, XIcon } from "lucide-react";
import { useState } from "react";

import { useProductComposerRecipients } from "../../composerRecipients/composerRecipients";
import type { ExperimentalWebComposerRecipient } from "../../product/WebFeature";
import { cn } from "~/lib/utils";
import { Sheet, SheetHeader, SheetPopup, SheetTitle } from "../ui/sheet";
import {
  filterMobileMentionRecipients,
  groupMobileMentionRecipients,
  MOBILE_MENTION_QUICK_GROUPS,
  type MobileMentionGroupKey,
} from "./MobileComposerMentionBar.logic";

interface MobileComposerMentionBarProps {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId | null;
  readonly disabled?: boolean;
  readonly onBeforeOpen?: () => void;
  readonly onSelectRecipient: (recipient: ExperimentalWebComposerRecipient) => void;
}

function defaultGroupIcon(group: MobileMentionGroupKey) {
  switch (group) {
    case "project":
      return FolderIcon;
    case "bot":
      return BotIcon;
    case "schedule":
      return ClockIcon;
  }
}

export function MobileComposerMentionBar({
  environmentId,
  threadId,
  disabled = false,
  onBeforeOpen,
  onSelectRecipient,
}: MobileComposerMentionBarProps) {
  const gt = useGT();
  const recipients = useProductComposerRecipients(environmentId, threadId);
  const buckets = groupMobileMentionRecipients(recipients);
  const quickBuckets = MOBILE_MENTION_QUICK_GROUPS.flatMap((group) => {
    const bucket = buckets.find((entry) => entry.group === group);
    return bucket ? [bucket] : [];
  });

  const [openGroup, setOpenGroup] = useState<MobileMentionGroupKey | null>(null);
  const [searchQuery, setSearchQuery] = useState("");

  if (quickBuckets.length === 0) {
    return null;
  }

  const groupLabel = (group: MobileMentionGroupKey): string => {
    switch (group) {
      case "project":
        return gt("Project", { $context: "mobile composer quick mention button and picker tab" });
      case "bot":
        return gt("Bot", { $context: "mobile composer quick mention button and picker tab" });
      case "schedule":
        return gt("Schedule", { $context: "mobile composer quick mention picker tab" });
    }
  };

  const sheetTitle = (group: MobileMentionGroupKey): string => {
    switch (group) {
      case "project":
        return gt("Mention a project", { $context: "mobile mention picker sheet title" });
      case "bot":
        return gt("Mention a Bot", { $context: "mobile mention picker sheet title" });
      case "schedule":
        return gt("Mention a schedule", { $context: "mobile mention picker sheet title" });
    }
  };

  const searchPlaceholder = (group: MobileMentionGroupKey): string => {
    switch (group) {
      case "project":
        return gt("Search projects...", { $context: "mobile mention picker search input" });
      case "bot":
        return gt("Search Bots...", { $context: "mobile mention picker search input" });
      case "schedule":
        return gt("Search schedules...", { $context: "mobile mention picker search input" });
    }
  };

  const activeBucket = openGroup
    ? (buckets.find((entry) => entry.group === openGroup) ?? buckets[0] ?? null)
    : null;
  const activeGroup = activeBucket?.group ?? null;
  const filteredRecipients = activeBucket
    ? filterMobileMentionRecipients(activeBucket.recipients, searchQuery)
    : [];

  const handleOpenGroup = (group: MobileMentionGroupKey) => {
    if (disabled) return;
    onBeforeOpen?.();
    setSearchQuery("");
    setOpenGroup(group);
  };

  const handleOpenChange = (nextOpen: boolean) => {
    if (!nextOpen) {
      setOpenGroup(null);
      setSearchQuery("");
    }
  };

  const handlePickRecipient = (recipient: ExperimentalWebComposerRecipient) => {
    if (recipient.disabled) return;
    setOpenGroup(null);
    setSearchQuery("");
    onSelectRecipient(recipient);
  };

  return (
    <>
      <div
        className="mb-1.5 flex items-center gap-1.5 px-1"
        data-testid="mobile-composer-mention-bar"
      >
        {quickBuckets.map((bucket) => {
          const GroupIcon = defaultGroupIcon(bucket.group);
          const label = groupLabel(bucket.group);
          return (
            <button
              key={bucket.group}
              type="button"
              disabled={disabled}
              data-testid={`mobile-mention-trigger-${bucket.group}`}
              className={cn(
                "inline-flex min-h-7 items-center gap-1 rounded-full border border-border/75 bg-card/85 px-2.5 py-1 font-medium text-xs text-muted-foreground shadow-2xs transition-colors",
                "active:scale-[0.98] active:bg-accent/70 hover:bg-accent/50 hover:text-foreground",
                "disabled:pointer-events-none disabled:opacity-50",
              )}
              onClick={() => handleOpenGroup(bucket.group)}
            >
              <GroupIcon className="size-3.5 shrink-0 opacity-80" />
              <span>@{label}</span>
            </button>
          );
        })}
      </div>

      <Sheet open={activeGroup !== null} onOpenChange={handleOpenChange}>
        <SheetPopup
          side="bottom"
          className="max-h-[75dvh]"
          data-testid="mobile-mention-picker-sheet"
        >
          {activeGroup ? (
            <>
              <SheetHeader>
                <SheetTitle>{sheetTitle(activeGroup)}</SheetTitle>

                {buckets.length > 1 ? (
                  <div
                    className="flex items-center gap-1.5 overflow-x-auto pb-0.5"
                    role="tablist"
                    aria-label={gt("Mention categories", {
                      $context: "aria label for mobile mention category tabs",
                    })}
                  >
                    {buckets.map((bucket) => {
                      const selected = bucket.group === activeGroup;
                      const GroupIcon = defaultGroupIcon(bucket.group);
                      return (
                        <button
                          key={bucket.group}
                          type="button"
                          role="tab"
                          aria-selected={selected}
                          data-testid={`mobile-mention-tab-${bucket.group}`}
                          className={cn(
                            "inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium transition-colors",
                            selected
                              ? "border-primary/40 bg-primary/12 text-foreground"
                              : "border-border/70 bg-transparent text-muted-foreground hover:bg-accent/50 hover:text-foreground",
                          )}
                          onClick={() => {
                            setOpenGroup(bucket.group);
                            setSearchQuery("");
                          }}
                        >
                          <GroupIcon className="size-3.5 shrink-0" />
                          <span>{groupLabel(bucket.group)}</span>
                          <span className="text-2xs opacity-70">{bucket.enabledCount}</span>
                        </button>
                      );
                    })}
                  </div>
                ) : null}

                <div className="relative flex items-center">
                  <SearchIcon className="pointer-events-none absolute left-3 size-4 text-muted-foreground" />
                  <input
                    type="search"
                    value={searchQuery}
                    onChange={(event) => setSearchQuery(event.target.value)}
                    placeholder={searchPlaceholder(activeGroup)}
                    aria-label={searchPlaceholder(activeGroup)}
                    data-testid="mobile-mention-search-input"
                    className="h-9 w-full rounded-xl border border-border/80 bg-background/80 pr-8 pl-9 text-sm text-foreground outline-none placeholder:text-muted-foreground focus:border-ring"
                  />
                  {searchQuery.length > 0 ? (
                    <button
                      type="button"
                      aria-label={gt("Clear search", {
                        $context: "button clearing mobile mention search input",
                      })}
                      className="absolute right-2 inline-flex size-6 items-center justify-center rounded-full text-muted-foreground hover:bg-accent hover:text-foreground"
                      onClick={() => setSearchQuery("")}
                    >
                      <XIcon className="size-3.5" />
                    </button>
                  ) : null}
                </div>
              </SheetHeader>

              <div
                className="min-h-0 flex-1 overflow-y-auto px-2 pb-4"
                data-testid="mobile-mention-option-list"
              >
                {filteredRecipients.length === 0 ? (
                  <p className="px-3 py-8 text-center text-sm text-muted-foreground">
                    {gt("No matching items", {
                      $context: "empty state in mobile mention picker",
                    })}
                  </p>
                ) : (
                  <div className="flex flex-col gap-0.5">
                    {filteredRecipients.map((recipient) => {
                      const ItemIcon = recipient.icon ?? defaultGroupIcon(activeGroup);
                      const isDisabled = Boolean(recipient.disabled);
                      return (
                        <button
                          key={recipient.id}
                          type="button"
                          disabled={isDisabled}
                          data-testid={`mobile-mention-option-${recipient.id}`}
                          className={cn(
                            "flex w-full items-start gap-2.5 rounded-xl px-3 py-2.5 text-left transition-colors",
                            isDisabled
                              ? "cursor-not-allowed opacity-50"
                              : "active:bg-accent/80 hover:bg-accent/55",
                          )}
                          onClick={() => handlePickRecipient(recipient)}
                        >
                          <span className="mt-0.5 inline-flex size-7 shrink-0 items-center justify-center rounded-lg bg-muted/70 text-muted-foreground">
                            <ItemIcon className="size-4" />
                          </span>
                          <span className="min-w-0 flex-1">
                            <span className="block truncate font-medium text-sm text-foreground">
                              {recipient.name}
                            </span>
                            <span className="block truncate text-xs text-muted-foreground">
                              {isDisabled && recipient.disabledReason
                                ? recipient.disabledReason
                                : recipient.description}
                            </span>
                          </span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            </>
          ) : null}
        </SheetPopup>
      </Sheet>
    </>
  );
}
