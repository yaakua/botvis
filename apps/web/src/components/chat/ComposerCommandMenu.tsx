import {
  type ComposerMentionCategory,
  type ComposerMentionCategoryTabDescriptor,
  type ComposerMentionSection,
} from "@t3tools/client-runtime/composer-mention-categories";
import { formatProviderSkillDisplayName } from "@t3tools/shared/inlineSkills";
import type { ComposerPathSearchTarget } from "@t3tools/client-runtime/state/threads";
import {
  resolveProviderSkillSourceKind,
  type ProviderSkillSourceKind,
} from "@t3tools/client-runtime/providerSkills";
import {
  type EnvironmentId,
  type EnvironmentMachineKind,
  type ProjectEntry,
  type ProviderDriverKind,
  type ProviderInstanceId,
  type PullRequestContextMetadata,
  type ScopedThreadRef,
  type ServerProviderSkill,
  type ServerProviderSlashCommand,
} from "@t3tools/contracts";
import {
  ArrowUpCircleIcon,
  BlocksIcon,
  BotIcon,
  ClockIcon,
  CloudUploadIcon,
  FileTextIcon,
  FolderIcon,
  MessagesSquareIcon,
  MonitorIcon,
  MoreHorizontalIcon,
  NetworkIcon,
  PackageIcon,
  SettingsIcon,
  UserRoundIcon,
  type LucideIcon,
} from "lucide-react";
import { msg, useGT, useMessages } from "gt-react";
import { memo, useLayoutEffect, useRef, useState, type ComponentType } from "react";

import { type ComposerSlashCommand, type ComposerTriggerKind } from "../../composer-logic";
import { cn } from "~/lib/utils";
import { Badge } from "../ui/badge";
import { Command, CommandGroup, CommandGroupLabel, CommandItem, CommandList } from "../ui/command";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { EnvironmentMachineIcon } from "../EnvironmentMachineIcon";
import { PierreEntryIcon } from "./PierreEntryIcon";
import { ProviderInstanceIcon } from "./ProviderInstanceIcon";
import { ComposerBanner } from "./ComposerBanner";
import { resolvePullRequestState } from "../pullRequest/pullRequestPresentation";

export type ComposerCommandItem =
  | {
      id: string;
      type: "path";
      path: string;
      pathKind: ProjectEntry["kind"];
      searchTarget: ComposerPathSearchTarget;
      label: string;
      description: string;
    }
  | {
      id: string;
      type: "slash-command";
      command: ComposerSlashCommand;
      label: string;
      description: string;
    }
  | {
      id: string;
      type: "provider-slash-command";
      provider: ProviderDriverKind;
      command: ServerProviderSlashCommand;
      label: string;
      description: string;
    }
  | {
      id: string;
      type: "skill";
      provider: ProviderDriverKind;
      skill: ServerProviderSkill;
      label: string;
      description: string;
    }
  | {
      id: string;
      type: "pull-request";
      pullRequest: PullRequestContextMetadata;
      label: string;
      description: string;
    }
  | {
      id: string;
      type: "thread";
      thread: ScopedThreadRef;
      label: string;
      description: string;
    }
  | {
      id: string;
      type: "environment";
      environmentId: EnvironmentId;
      machine: EnvironmentMachineKind;
      label: string;
      description: string;
    }
  | {
      id: string;
      type: "model";
      instanceId: ProviderInstanceId;
      model: string;
      driverKind: ProviderDriverKind;
      providerDisplayName: string;
      acpRegistryAgentId: string | undefined;
      acpRegistryIconUrl: string | undefined;
      label: string;
      description: string;
    }
  | {
      id: string;
      type: "recipient";
      recipientId: string;
      name: string;
      group?: string | undefined;
      icon: ComponentType<{ readonly className?: string }> | undefined;
      label: string;
      description: string;
      disabled?: boolean | undefined;
      disabledReason?: string | undefined;
    };

export const ComposerCommandMenu = memo(function ComposerCommandMenu(props: {
  listId: string;
  items: ComposerCommandItem[];
  resolvedTheme: "light" | "dark";
  isLoading: boolean;
  triggerKind: ComposerTriggerKind | null;
  emptyStateText?: string;
  activeItemId: string | null;
  onHighlightedItemChange: (itemId: string | null) => void;
  onSelect: (item: ComposerCommandItem) => void;
  mentionCategoryTabs?: ReadonlyArray<ComposerMentionCategoryTabDescriptor> | undefined;
  activeMentionCategory?: ComposerMentionCategory | undefined;
  onMentionCategoryChange?: ((category: ComposerMentionCategory) => void) | undefined;
  mentionSections?: ReadonlyArray<ComposerMentionSection<ComposerCommandItem>> | undefined;
  showRecipientCategoryBadge?: boolean | undefined;
}) {
  const gt = useGT();
  const m = useMessages();
  const listRef = useRef<HTMLDivElement>(null);

  const showMentionTabs =
    props.triggerKind === "path" &&
    props.mentionCategoryTabs !== undefined &&
    props.mentionCategoryTabs.length > 2;
  const activeMentionCategory = props.activeMentionCategory ?? "all";
  const mentionSections =
    props.triggerKind === "path" &&
    props.mentionSections !== undefined &&
    props.mentionSections.length > 0
      ? props.mentionSections
      : null;

  const mentionTabLabel = (tab: ComposerMentionCategoryTabDescriptor): string => {
    switch (tab.value) {
      case "all":
        return m(MENTION_CATEGORY_LABEL.all);
      case "project":
        return m(MENTION_CATEGORY_LABEL.project);
      case "file":
        return m(MENTION_CATEGORY_LABEL.file);
      case "bot":
        return m(MENTION_CATEGORY_LABEL.bot);
      case "schedule":
        return m(MENTION_CATEGORY_LABEL.schedule);
      case "more":
        return tab.moreLabelKind === "devices"
          ? m(MENTION_CATEGORY_LABEL.devices)
          : m(MENTION_CATEGORY_LABEL.more);
    }
  };

  const mentionSectionLabel = (section: ComposerMentionSection<ComposerCommandItem>): string => {
    switch (section.key) {
      case "project":
        return m(MENTION_CATEGORY_LABEL.project);
      case "bot":
        return m(MENTION_CATEGORY_LABEL.bot);
      case "file":
        return m(MENTION_CATEGORY_LABEL.projectFiles);
      case "schedule":
        return m(MENTION_CATEGORY_LABEL.schedule);
      case "more":
        return section.moreLabelKind === "devices"
          ? m(MENTION_CATEGORY_LABEL.devices)
          : m(MENTION_CATEGORY_LABEL.more);
    }
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- scrolls the highlighted menu item's DOM node into view
  useLayoutEffect(() => {
    if (!props.activeItemId || !listRef.current) return;
    const el = listRef.current.querySelector<HTMLElement>(
      `[data-composer-item-id="${CSS.escape(props.activeItemId)}"]`,
    );
    el?.scrollIntoView({ block: "nearest" });
  }, [props.activeItemId]);

  return (
    <Command
      autoHighlight={false}
      mode="none"
      onItemHighlighted={(highlightedValue) => {
        props.onHighlightedItemChange(
          typeof highlightedValue === "string" ? highlightedValue : null,
        );
      }}
    >
      <ComposerBanner.Surface
        ref={listRef}
        className="flex min-h-0 w-full flex-col overflow-hidden pb-(--chat-composer-attachment-overlap) **:data-[slot=command-item]:rounded-lg **:data-[slot=scroll-area-scrollbar]:data-[orientation=vertical]:my-4"
        data-composer-command-drawer="true"
      >
        {showMentionTabs ? (
          <div
            className="flex items-center justify-between gap-2 border-b border-border/60 px-2.5 py-2"
            data-testid="composer-mention-category-tabs"
          >
            <div
              role="tablist"
              aria-label={gt("Mention categories", {
                $context: "aria label for desktop composer mention category tabs",
              })}
              className="flex min-w-0 items-center gap-1 overflow-x-auto"
            >
              {props.mentionCategoryTabs!.map((tab) => {
                const selected = tab.value === activeMentionCategory;
                const TabIcon = resolveMentionCategoryIcon(tab.value, tab.moreLabelKind);
                return (
                  <button
                    key={tab.value}
                    type="button"
                    role="tab"
                    aria-selected={selected}
                    data-mention-category={tab.value}
                    onMouseDown={(event) => {
                      event.preventDefault();
                    }}
                    onClick={() => props.onMentionCategoryChange?.(tab.value)}
                    className={cn(
                      "inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-md px-2 py-1 font-medium text-xs transition-colors",
                      selected
                        ? "bg-accent text-accent-foreground shadow-2xs"
                        : "text-secondary-label hover:bg-foreground/[0.05] hover:text-foreground",
                    )}
                  >
                    {TabIcon ? <TabIcon aria-hidden="true" className="size-3.5 shrink-0" /> : null}
                    <span>{mentionTabLabel(tab)}</span>
                    <span
                      className={cn(
                        "text-2xs tabular-nums",
                        selected ? "text-accent-foreground/75" : "text-secondary-label/75",
                      )}
                    >
                      {tab.count}
                    </span>
                  </button>
                );
              })}
            </div>
            <span className="hidden shrink-0 items-center gap-1 text-2xs text-secondary-label/80 sm:inline-flex">
              <kbd className="rounded bg-foreground/[0.07] px-1.5 py-0.5 font-sans text-3xs font-medium text-secondary-label">
                Shift+Tab
              </kbd>
            </span>
          </div>
        ) : null}
        {props.items.length > 0 ? (
          <CommandList
            id={props.listId}
            aria-label={
              props.triggerKind ? m(LISTBOX_LABEL_BY_TRIGGER[props.triggerKind]) : undefined
            }
            className={cn(
              "min-h-0 scroll-pb-6",
              props.triggerKind === "path" ? "max-h-80" : "max-h-72",
            )}
          >
            {mentionSections ? (
              mentionSections.map((section) => (
                <CommandGroup key={section.key}>
                  <CommandGroupLabel>
                    <span className="inline-flex items-center gap-1.5">
                      <span>{mentionSectionLabel(section)}</span>
                      <span className="tabular-nums opacity-70">{section.items.length}</span>
                    </span>
                  </CommandGroupLabel>
                  {section.items.map((item) => (
                    <ComposerCommandMenuItem
                      key={item.id}
                      optionId={composerSuggestionOptionId(props.listId, item.id)}
                      item={item}
                      triggerKind={props.triggerKind}
                      resolvedTheme={props.resolvedTheme}
                      isActive={props.activeItemId === item.id}
                      showRecipientCategoryBadge={false}
                      onHighlight={props.onHighlightedItemChange}
                      onSelect={props.onSelect}
                    />
                  ))}
                </CommandGroup>
              ))
            ) : (
              <CommandGroup>
                {props.items.map((item) => (
                  <ComposerCommandMenuItem
                    key={item.id}
                    optionId={composerSuggestionOptionId(props.listId, item.id)}
                    item={item}
                    triggerKind={props.triggerKind}
                    resolvedTheme={props.resolvedTheme}
                    isActive={props.activeItemId === item.id}
                    showRecipientCategoryBadge={props.showRecipientCategoryBadge === true}
                    onHighlight={props.onHighlightedItemChange}
                    onSelect={props.onSelect}
                  />
                ))}
              </CommandGroup>
            )}
          </CommandList>
        ) : (
          <div className="px-5 pt-3.5 pb-7">
            <p className="text-secondary-label text-xs">
              {props.isLoading
                ? props.triggerKind === "skill" || props.triggerKind === "slash-command"
                  ? gt("Searching workspace skills...")
                  : props.triggerKind === "pull-request"
                    ? gt("Finding pull request...")
                    : gt("Searching workspace files...")
                : (props.emptyStateText ??
                  (props.triggerKind === "skill"
                    ? gt("No skills found. Try / to browse provider commands.")
                    : props.triggerKind === "path"
                      ? gt("No matching files or folders.")
                      : gt("No matching command.")))}
            </p>
          </div>
        )}
      </ComposerBanner.Surface>
    </Command>
  );
});

const ComposerCommandMenuItem = memo(function ComposerCommandMenuItem(props: {
  optionId: string;
  item: ComposerCommandItem;
  triggerKind: ComposerTriggerKind | null;
  resolvedTheme: "light" | "dark";
  isActive: boolean;
  showRecipientCategoryBadge: boolean;
  onHighlight: (itemId: string | null) => void;
  onSelect: (item: ComposerCommandItem) => void;
}) {
  const m = useMessages();
  const recipientGroupBadgeLabel =
    props.showRecipientCategoryBadge && props.item.type === "recipient"
      ? props.item.group === "project"
        ? m(RECIPIENT_GROUP_BADGE_LABEL.project)
        : props.item.group === "schedule"
          ? m(RECIPIENT_GROUP_BADGE_LABEL.schedule)
          : m(RECIPIENT_GROUP_BADGE_LABEL.bot)
      : null;
  const skillSourceKind =
    props.item.type === "skill" ? resolveProviderSkillSourceKind(props.item.skill) : null;
  const isFleet = props.item.type === "slash-command" && props.item.command === "fleet";
  const isPublishBot = props.item.type === "slash-command" && props.item.command === "publish-bot";
  const isUpdateBot = props.item.type === "slash-command" && props.item.command === "update-bot";
  const isSlashSkill =
    props.triggerKind === "slash-command" && props.item.type === "skill" ? props.item.skill : null;
  const pullRequestPresentation =
    props.item.type === "pull-request" ? resolvePullRequestState(props.item.pullRequest, m) : null;
  const descriptionRef = useRef<HTMLSpanElement>(null);
  const [descriptionTruncated, setDescriptionTruncated] = useState(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- measures the rendered description so only cut-off text gets a tooltip
  useLayoutEffect(() => {
    const description = descriptionRef.current;
    setDescriptionTruncated(
      props.isActive && !!description && description.scrollWidth > description.clientWidth,
    );
  }, [props.isActive]);

  const isDisabled = props.item.type === "recipient" && props.item.disabled === true;
  const disabledReason =
    props.item.type === "recipient" && props.item.disabled ? props.item.disabledReason : undefined;

  const itemNode = (
    <CommandItem
      render={<div id={props.optionId} />}
      aria-selected={!isDisabled && props.isActive}
      aria-disabled={isDisabled || undefined}
      value={props.item.id}
      data-composer-item-id={props.item.id}
      data-disabled={isDisabled || undefined}
      active={!isDisabled && props.isActive}
      className={cn(isDisabled && "cursor-not-allowed opacity-50")}
      onMouseMove={() => {
        if (!isDisabled && !props.isActive) props.onHighlight(props.item.id);
      }}
      onMouseDown={(event) => {
        event.preventDefault();
      }}
      onClick={() => {
        if (isDisabled) return;
        props.onSelect(props.item);
      }}
    >
      {props.item.type === "path" ? (
        <PierreEntryIcon
          pathValue={props.item.path}
          kind={props.item.pathKind}
          theme={props.resolvedTheme}
        />
      ) : null}
      {props.item.type === "thread" ? (
        <MessagesSquareIcon aria-hidden="true" className="size-4 shrink-0 text-secondary-label" />
      ) : null}
      {props.item.type === "environment" ? (
        <EnvironmentMachineIcon
          kind={props.item.machine}
          aria-hidden="true"
          className="size-4 shrink-0 text-secondary-label"
        />
      ) : null}
      {props.item.type === "model" ? (
        <ProviderInstanceIcon
          driverKind={props.item.driverKind}
          displayName={props.item.providerDisplayName}
          acpRegistryAgentId={props.item.acpRegistryAgentId}
          acpRegistryIconUrl={props.item.acpRegistryIconUrl}
          className="size-4 shrink-0"
          iconClassName="size-4"
        />
      ) : null}
      {props.item.type === "recipient" && props.item.icon ? (
        <props.item.icon className="size-4 shrink-0 text-secondary-label" />
      ) : null}
      {pullRequestPresentation ? (
        <pullRequestPresentation.Icon
          role="img"
          aria-label={pullRequestPresentation.label}
          className={cn("size-4 shrink-0", pullRequestPresentation.toneClassName)}
        />
      ) : null}
      {isFleet && <NetworkIcon aria-hidden="true" className="size-4 shrink-0 text-info" />}
      {isPublishBot && (
        <CloudUploadIcon aria-hidden="true" className="size-4 shrink-0 text-primary" />
      )}
      {isUpdateBot && (
        <ArrowUpCircleIcon aria-hidden="true" className="size-4 shrink-0 text-primary" />
      )}
      <span
        className={cn(
          "flex min-w-0 flex-1",
          isFleet ? "flex-col items-start gap-1" : "items-center gap-2",
        )}
      >
        <span className="min-w-0 max-w-[45%] shrink-0 truncate font-sans text-xs font-medium">
          {isSlashSkill ? (
            <>
              <span className="text-secondary-label">/skill:</span>
              {formatProviderSkillDisplayName(isSlashSkill)}
            </>
          ) : (
            props.item.label
          )}
        </span>
        <Tooltip open={!isDisabled && descriptionTruncated}>
          <TooltipTrigger
            tabIndex={-1}
            render={
              <span
                ref={descriptionRef}
                className={cn(
                  "min-w-0 flex-1 text-left text-secondary-label text-xs",
                  isFleet ? "whitespace-normal leading-relaxed" : "truncate",
                )}
              />
            }
          >
            {props.item.description}
          </TooltipTrigger>
          <TooltipPopup>{props.item.description}</TooltipPopup>
        </Tooltip>
        {skillSourceKind ? (
          <SkillSourceBadge
            kind={skillSourceKind}
            showSkillSuffix={props.triggerKind === "skill"}
          />
        ) : recipientGroupBadgeLabel ? (
          <Badge className="ms-auto shrink-0" variant="secondary">
            {recipientGroupBadgeLabel}
          </Badge>
        ) : null}
      </span>
    </CommandItem>
  );

  if (isDisabled && disabledReason) {
    return (
      <Tooltip>
        <TooltipTrigger render={<div className="w-full" />}>{itemNode}</TooltipTrigger>
        <TooltipPopup>{disabledReason}</TooltipPopup>
      </Tooltip>
    );
  }

  return itemNode;
});

export function composerSuggestionOptionId(listId: string, itemId: string): string {
  // JSON escapes lone UTF-16 surrogates before URI encoding without losing identity.
  return `${listId}-${encodeURIComponent(JSON.stringify(itemId))}`;
}

const MENTION_CATEGORY_LABEL = {
  all: msg("All", { $context: "composer mention category tab" }),
  project: msg("Projects", { $context: "composer mention category tab" }),
  file: msg("Files", { $context: "composer mention category tab" }),
  projectFiles: msg("Project files", { $context: "composer mention section heading" }),
  bot: msg("Bots", { $context: "composer mention category tab" }),
  schedule: msg("Schedules", { $context: "composer mention category tab" }),
  devices: msg("Devices", { $context: "composer mention category tab" }),
  more: msg("More", { $context: "composer mention category tab" }),
} as const;

const RECIPIENT_GROUP_BADGE_LABEL = {
  project: msg("Project", { $context: "composer mention item category badge" }),
  bot: msg("Bot", { $context: "composer mention item category badge" }),
  schedule: msg("Schedule", { $context: "composer mention item category badge" }),
} as const;

function resolveMentionCategoryIcon(
  category: ComposerMentionCategory,
  moreLabelKind?: "devices" | "more",
): LucideIcon | null {
  switch (category) {
    case "all":
      return null;
    case "project":
      return FolderIcon;
    case "bot":
      return BotIcon;
    case "file":
      return FileTextIcon;
    case "schedule":
      return ClockIcon;
    case "more":
      return moreLabelKind === "devices" ? MonitorIcon : MoreHorizontalIcon;
  }
}

const LISTBOX_LABEL_BY_TRIGGER: Record<ComposerTriggerKind, string> = {
  path: msg("Files and folders"),
  "pull-request": msg("Pull requests"),
  "slash-command": msg("Commands"),
  skill: msg("Skills"),
};

const SKILL_SOURCE_ICON_BY_KIND: Record<ProviderSkillSourceKind, LucideIcon> = {
  app: BlocksIcon,
  repo: FolderIcon,
  project: FolderIcon,
  personal: UserRoundIcon,
  system: SettingsIcon,
  other: PackageIcon,
};

const SKILL_SOURCE_LABEL_BY_KIND: Record<
  ProviderSkillSourceKind,
  { readonly label: string; readonly skillLabel: string }
> = {
  app: {
    label: msg("App", { $context: "skill source badge" }),
    skillLabel: msg("App Skill"),
  },
  repo: {
    label: msg("Repo", { $context: "skill source badge" }),
    skillLabel: msg("Repo Skill"),
  },
  project: {
    label: msg("Project", { $context: "skill source badge" }),
    skillLabel: msg("Project Skill"),
  },
  personal: {
    label: msg("Personal", { $context: "skill source badge" }),
    skillLabel: msg("Personal Skill"),
  },
  system: {
    label: msg("System", { $context: "skill source badge" }),
    skillLabel: msg("System Skill"),
  },
  other: {
    label: msg("Provider", { $context: "skill source badge" }),
    skillLabel: msg("Provider Skill"),
  },
};

function SkillSourceBadge(props: { kind: ProviderSkillSourceKind; showSkillSuffix: boolean }) {
  const m = useMessages();
  const Icon = SKILL_SOURCE_ICON_BY_KIND[props.kind];
  const labels = SKILL_SOURCE_LABEL_BY_KIND[props.kind];
  return (
    <Badge className="ms-auto" variant="secondary">
      <Icon aria-hidden="true" className="text-current" />
      {m(props.showSkillSuffix ? labels.skillLabel : labels.label)}
    </Badge>
  );
}
