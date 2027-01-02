import { useCallback, useEffect, useMemo, useState } from "react";
import { CheckIcon, FolderIcon, PlusIcon, XIcon } from "lucide-react";

import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";

import { filterStoreAppVersions } from "@t3tools/client-runtime/bot-store";
import {
  collectDeveloperDirectoryBotIds,
  resolveVisibleSidebarGroupsForDeveloperDirectory,
} from "@t3tools/client-runtime/developer-center";

import { useBotvisApi, useBotvisStore } from "../context/BotvisContext.tsx";
import { useBotvisText } from "../i18n.ts";
import {
  applyCreatedBotGroupSelection,
  type BotSidebarGroup,
  type BotSidebarLayout,
  buildBotGroupOptions,
  createBotGroupId,
  EMPTY_BOT_SIDEBAR_LAYOUT,
  normalizeBotSidebarLayout,
  readStoredBotSidebarLayout,
  writeStoredBotSidebarLayout,
} from "./BotvisSidebarSection.logic.ts";
import { useDeveloperAppsDirectory } from "./useDeveloperAppsDirectory.ts";

export interface BotGroupSelectionState {
  readonly groups: ReadonlyArray<BotSidebarGroup>;
  readonly selectedGroupId: string | null;
  readonly setSelectedGroupId: (groupId: string | null) => void;
  readonly creatingGroup: boolean;
  readonly draftGroupName: string;
  readonly setDraftGroupName: (value: string) => void;
  readonly startCreatingGroup: () => void;
  readonly cancelCreatingGroup: () => void;
  readonly confirmCreateGroup: () => void;
  readonly persistForCreatedBot: (botId: string) => Promise<void>;
}

export function useBotGroupSelection(enabled = true): BotGroupSelectionState {
  const api = useBotvisApi();
  const { bots } = useBotvisStore();
  const devDirectory = useDeveloperAppsDirectory(bots);
  const [serverLayout, setServerLayout] = useState<BotSidebarLayout>(() =>
    enabled ? readStoredBotSidebarLayout() : EMPTY_BOT_SIDEBAR_LAYOUT,
  );
  const [pendingGroups, setPendingGroups] = useState<ReadonlyArray<BotSidebarGroup>>([]);
  const [selectedGroupId, setSelectedGroupId] = useState<string | null>(null);
  const [creatingGroup, setCreatingGroup] = useState(false);
  const [draftGroupName, setDraftGroupName] = useState("");

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads latest server-persisted bot groups when the create form mounts
  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    void api
      .getBotSidebarPreferences()
      .then((prefs) => {
        if (cancelled) return;
        if (prefs.updatedAt !== null) {
          const normalized = normalizeBotSidebarLayout(prefs.layout);
          setServerLayout(normalized);
          writeStoredBotSidebarLayout(normalized);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [api, enabled]);

  const visibleServerGroups = useMemo(() => {
    const developerBotIds = collectDeveloperDirectoryBotIds(devDirectory.tree);
    return resolveVisibleSidebarGroupsForDeveloperDirectory({
      groups: serverLayout.groups,
      botGroupById: serverLayout.botGroupById,
      bots: filterStoreAppVersions(bots),
      developerBotIds,
    }).visibleGroups;
  }, [bots, devDirectory.tree, serverLayout.botGroupById, serverLayout.groups]);

  const groups = useMemo(() => {
    if (pendingGroups.length === 0) return visibleServerGroups;
    const seen = new Set(visibleServerGroups.map((group) => group.id));
    const merged = [...visibleServerGroups];
    for (const group of pendingGroups) {
      if (!seen.has(group.id)) {
        seen.add(group.id);
        merged.push(group);
      }
    }
    return merged;
  }, [pendingGroups, visibleServerGroups]);

  const startCreatingGroup = useCallback(() => {
    setDraftGroupName("");
    setCreatingGroup(true);
  }, []);

  const cancelCreatingGroup = useCallback(() => {
    setDraftGroupName("");
    setCreatingGroup(false);
  }, []);

  const confirmCreateGroup = useCallback(() => {
    const trimmed = draftGroupName.trim();
    if (!trimmed) return;
    const existing = groups.find((group) => group.parentId === null && group.name === trimmed);
    if (existing) {
      setSelectedGroupId(existing.id);
      setDraftGroupName("");
      setCreatingGroup(false);
      return;
    }
    const newGroup: BotSidebarGroup = {
      id: createBotGroupId(),
      name: trimmed,
      parentId: null,
      collapsed: false,
    };
    setPendingGroups((prev) => [...prev, newGroup]);
    setSelectedGroupId(newGroup.id);
    setDraftGroupName("");
    setCreatingGroup(false);
  }, [draftGroupName, groups]);

  const persistForCreatedBot = useCallback(
    async (botId: string) => {
      if (!enabled) return;
      const trimmedDraft = draftGroupName.trim();
      if (selectedGroupId === null && trimmedDraft.length === 0) {
        return;
      }

      let baseLayout = readStoredBotSidebarLayout();
      try {
        const prefs = await api.getBotSidebarPreferences();
        if (prefs.updatedAt !== null) {
          baseLayout = normalizeBotSidebarLayout(prefs.layout);
        }
      } catch {
        // Fall back to localStorage layout when preferences fetch fails.
      }

      const applied = applyCreatedBotGroupSelection(baseLayout, {
        botId,
        selectedGroupId,
        pendingGroups,
        draftGroupName: trimmedDraft,
      });
      if (!applied.changed) return;

      writeStoredBotSidebarLayout(applied.layout);
      try {
        await api.updateBotSidebarPreferences({ layout: applied.layout });
      } catch {
        // Keep localStorage update even if syncing preferences fails.
      }
    },
    [api, draftGroupName, enabled, pendingGroups, selectedGroupId],
  );

  return {
    groups,
    selectedGroupId,
    setSelectedGroupId,
    creatingGroup,
    draftGroupName,
    setDraftGroupName,
    startCreatingGroup,
    cancelCreatingGroup,
    confirmCreateGroup,
    persistForCreatedBot,
  };
}

export function BotGroupPicker({
  state,
  disabled = false,
  className = "",
}: {
  readonly state: BotGroupSelectionState;
  readonly disabled?: boolean;
  readonly className?: string;
}) {
  const t = useBotvisText();
  const options = useMemo(() => buildBotGroupOptions(state.groups), [state.groups]);

  return (
    <div className={`space-y-2 ${className}`}>
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-medium text-muted-foreground">
          {t("Group (optional)", "分组（可选）")}
        </span>
        {!state.creatingGroup ? (
          <button
            type="button"
            disabled={disabled}
            onClick={state.startCreatingGroup}
            data-testid="botvis-create-group-trigger"
            className="inline-flex cursor-pointer items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:pointer-events-none disabled:opacity-50"
          >
            <PlusIcon className="size-3" />
            {t("New Group", "新建分组")}
          </button>
        ) : null}
      </div>

      {state.creatingGroup ? (
        <div className="flex items-center gap-1.5">
          <Input
            autoFocus
            size="sm"
            maxLength={40}
            disabled={disabled}
            value={state.draftGroupName}
            onChange={(event) => state.setDraftGroupName(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                event.stopPropagation();
                state.confirmCreateGroup();
              } else if (event.key === "Escape") {
                event.preventDefault();
                event.stopPropagation();
                state.cancelCreatingGroup();
              }
            }}
            placeholder={t("New group name", "输入新分组名称")}
            aria-label={t("New group name", "新分组名称")}
            data-testid="botvis-create-group-input"
            className="flex-1"
          />
          <Button
            type="button"
            size="xs"
            variant="secondary"
            disabled={disabled || state.draftGroupName.trim().length === 0}
            onClick={state.confirmCreateGroup}
            aria-label={t("Confirm new group", "确认新建分组")}
            data-testid="botvis-create-group-confirm"
          >
            <CheckIcon className="size-3.5" />
          </Button>
          <Button
            type="button"
            size="xs"
            variant="ghost"
            disabled={disabled}
            onClick={state.cancelCreatingGroup}
            aria-label={t("Cancel new group", "取消新建分组")}
          >
            <XIcon className="size-3.5" />
          </Button>
        </div>
      ) : null}

      {options.length > 0 ? (
        <div
          className="flex max-h-28 flex-wrap gap-1.5 overflow-y-auto"
          role="group"
          aria-label={t("Bot groups", "Bot 分组")}
        >
          <button
            type="button"
            disabled={disabled}
            aria-pressed={state.selectedGroupId === null}
            onClick={() => state.setSelectedGroupId(null)}
            data-testid="botvis-group-option-none"
            className={`inline-flex cursor-pointer items-center gap-1 rounded-full border px-2.5 py-1 text-xs transition-colors disabled:pointer-events-none disabled:opacity-50 ${
              state.selectedGroupId === null
                ? "border-foreground/45 bg-accent font-medium text-foreground"
                : "border-border/70 bg-background text-muted-foreground hover:border-border hover:bg-accent/50 hover:text-foreground"
            }`}
          >
            {t("No group", "不分组")}
          </button>

          {options.map((option) => {
            const selected = state.selectedGroupId === option.id;
            return (
              <button
                key={option.id}
                type="button"
                disabled={disabled}
                aria-pressed={selected}
                onClick={() => state.setSelectedGroupId(selected ? null : option.id)}
                data-testid={`botvis-group-option-${option.id}`}
                className={`inline-flex max-w-full cursor-pointer items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs transition-colors disabled:pointer-events-none disabled:opacity-50 ${
                  selected
                    ? "border-foreground/45 bg-accent font-medium text-foreground"
                    : "border-border/70 bg-background text-muted-foreground hover:border-border hover:bg-accent/50 hover:text-foreground"
                }`}
              >
                <FolderIcon className="size-3 shrink-0 opacity-75" />
                <span className="max-w-[180px] truncate">{option.displayLabel}</span>
                {selected ? <CheckIcon className="size-3 shrink-0" /> : null}
              </button>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}
