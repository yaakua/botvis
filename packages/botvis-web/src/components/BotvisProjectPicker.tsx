import { useMemo, useRef, useState } from "react";
import { CheckIcon, GlobeIcon, SearchIcon, XIcon } from "lucide-react";
import type { ProjectInstance } from "@botvis/contracts";

import { cn } from "~/lib/utils";

import { useBotvisText } from "../i18n.ts";
import { BotvisProjectIcon } from "./BotvisProjectIdentity.tsx";
import {
  addProjectSelection,
  filterExtraOptionsByKeyword,
  filterProjectsByKeyword,
  formatProjectPathTail,
  removeProjectSelection,
  toggleProjectSelection,
  type BotvisProjectPickerExtraOption,
} from "./botvisProjectPicker.logic.ts";

export interface BotvisProjectPickerProps {
  readonly projects: ReadonlyArray<ProjectInstance>;
  readonly mode?: "single" | "multiple" | undefined;
  readonly selectedIds: ReadonlyArray<string>;
  readonly onChange: (nextIds: string[]) => void;
  readonly extraOptions?: ReadonlyArray<BotvisProjectPickerExtraOption> | undefined;
  readonly placeholder?: string | undefined;
  readonly ariaLabel?: string | undefined;
  readonly disabled?: boolean | undefined;
  readonly compact?: boolean | undefined;
  readonly maxSuggestions?: number | undefined;
  readonly allowClear?: boolean | undefined;
  readonly suggestionsPlacement?: "popover" | "inline" | undefined;
  readonly className?: string | undefined;
}

type SuggestionEntry =
  | { readonly kind: "extra"; readonly option: BotvisProjectPickerExtraOption }
  | { readonly kind: "project"; readonly project: ProjectInstance };

export function BotvisProjectPicker({
  projects,
  mode = "multiple",
  selectedIds,
  onChange,
  extraOptions = [],
  placeholder,
  ariaLabel,
  disabled = false,
  compact = false,
  maxSuggestions = 12,
  allowClear = true,
  suggestionsPlacement = "popover",
  className,
}: BotvisProjectPickerProps) {
  const t = useBotvisText();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const skipNextFocusOpenRef = useRef(false);

  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [highlightedIndex, setHighlightedIndex] = useState(0);

  const projectsById = useMemo(
    () => new Map(projects.map((project) => [project.id, project])),
    [projects],
  );
  const extraById = useMemo(
    () => new Map(extraOptions.map((option) => [option.id, option])),
    [extraOptions],
  );
  const selectedSet = useMemo(() => new Set(selectedIds), [selectedIds]);

  const filteredExtras = useMemo(
    () => filterExtraOptionsByKeyword(extraOptions, query),
    [extraOptions, query],
  );

  const projectResults = useMemo(
    () => filterProjectsByKeyword(projects, query, { limit: maxSuggestions }),
    [maxSuggestions, projects, query],
  );

  const suggestionEntries = useMemo<ReadonlyArray<SuggestionEntry>>(
    () => [
      ...filteredExtras.map((option) => ({ kind: "extra" as const, option })),
      ...projectResults.matches.map((project) => ({ kind: "project" as const, project })),
    ],
    [filteredExtras, projectResults.matches],
  );

  const safeHighlightedIndex =
    suggestionEntries.length === 0
      ? -1
      : Math.min(Math.max(0, highlightedIndex), suggestionEntries.length - 1);

  const handleSelect = (id: string) => {
    if (disabled) return;
    const hadQuery = query.trim().length > 0;
    const next =
      mode === "multiple"
        ? toggleProjectSelection(selectedIds, id, "multiple")
        : addProjectSelection(selectedIds, id, "single");
    onChange(next);
    setQuery("");
    setHighlightedIndex(0);
    const shouldClose = mode === "single" || suggestionsPlacement === "popover" || hadQuery;
    if (shouldClose) {
      setOpen(false);
    }
    if (mode === "multiple") {
      if (shouldClose && document.activeElement !== inputRef.current) {
        skipNextFocusOpenRef.current = true;
      }
      inputRef.current?.focus();
    }
  };

  const handleRemoveChip = (id: string) => {
    if (disabled) return;
    if (!allowClear && selectedIds.length <= 1) return;
    onChange(removeProjectSelection(selectedIds, id));
    inputRef.current?.focus();
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (disabled) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      if (!open) {
        setOpen(true);
        setHighlightedIndex(0);
        return;
      }
      if (suggestionEntries.length > 0) {
        setHighlightedIndex((prev) => (prev + 1) % suggestionEntries.length);
      }
      return;
    }

    if (event.key === "ArrowUp") {
      event.preventDefault();
      if (!open) {
        setOpen(true);
        setHighlightedIndex(Math.max(0, suggestionEntries.length - 1));
        return;
      }
      if (suggestionEntries.length > 0) {
        setHighlightedIndex(
          (prev) => (prev - 1 + suggestionEntries.length) % suggestionEntries.length,
        );
      }
      return;
    }

    if (event.key === "Enter") {
      if (open && safeHighlightedIndex >= 0) {
        const entry = suggestionEntries[safeHighlightedIndex];
        if (entry) {
          event.preventDefault();
          handleSelect(entry.kind === "extra" ? entry.option.id : entry.project.id);
        }
      }
      return;
    }

    if (event.key === "Escape") {
      if (open) {
        event.preventDefault();
        setOpen(false);
        setHighlightedIndex(0);
      }
      return;
    }

    if (event.key === "Backspace" && query === "" && selectedIds.length > 0) {
      if (allowClear || selectedIds.length > 1) {
        const lastId = selectedIds[selectedIds.length - 1];
        if (lastId) {
          event.preventDefault();
          onChange(removeProjectSelection(selectedIds, lastId));
        }
      }
    }
  };

  const showList = open && !disabled;
  const resolvedPlaceholder =
    selectedIds.length > 0
      ? mode === "single"
        ? t("Type to switch...", "输入关键词切换...")
        : t("Add project...", "继续添加项目...")
      : (placeholder ?? t("Type project keyword...", "输入关键词搜索项目..."));

  return (
    <div
      ref={containerRef}
      data-botvis-project-picker=""
      data-mode={mode}
      className={cn("relative min-w-0", className)}
      onBlur={(event) => {
        const nextFocus = event.relatedTarget as Node | null;
        if (!nextFocus || !containerRef.current?.contains(nextFocus)) {
          setOpen(false);
        }
      }}
    >
      <div
        onClick={() => {
          if (!disabled) {
            inputRef.current?.focus();
            setOpen(true);
          }
        }}
        className={cn(
          "flex flex-wrap items-center gap-1 rounded-lg border border-input bg-background transition-colors focus-within:border-ring focus-within:ring-1 focus-within:ring-ring/40",
          compact ? "min-h-7 px-2 py-0.5 text-xs" : "min-h-8 px-2.5 py-1 text-xs",
          disabled && "cursor-not-allowed opacity-60",
        )}
      >
        <SearchIcon className="size-3 shrink-0 text-muted-foreground" />

        {selectedIds.map((id) => {
          const project = projectsById.get(id);
          const extra = extraById.get(id);
          const label = project?.name ?? extra?.label ?? id;
          const canRemoveChip = !disabled && (allowClear || selectedIds.length > 1);
          return (
            <span
              key={id}
              data-botvis-project-chip={id}
              className="inline-flex max-w-full items-center gap-1 rounded-md border border-border/80 bg-muted/65 px-1.5 py-0.5 text-[11px] font-medium text-foreground"
            >
              {project ? (
                <BotvisProjectIcon project={project} className="size-3 shrink-0" />
              ) : (
                <GlobeIcon className="size-3 shrink-0 text-muted-foreground" />
              )}
              <span className="max-w-[10rem] truncate">{label}</span>
              {canRemoveChip ? (
                <button
                  type="button"
                  disabled={disabled}
                  aria-label={t(`Remove ${label}`, `移除 ${label}`)}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                  }}
                  onClick={(e) => {
                    e.stopPropagation();
                    handleRemoveChip(id);
                  }}
                  className="inline-flex size-3.5 shrink-0 items-center justify-center rounded-sm text-muted-foreground hover:bg-background hover:text-foreground"
                >
                  <XIcon className="size-2.5" />
                </button>
              ) : null}
            </span>
          );
        })}

        <input
          ref={inputRef}
          type="text"
          role="combobox"
          aria-autocomplete="list"
          aria-expanded={showList}
          aria-label={ariaLabel ?? t("Select project by keyword", "按关键词选择项目")}
          disabled={disabled}
          value={query}
          placeholder={resolvedPlaceholder}
          onFocus={() => {
            if (skipNextFocusOpenRef.current) {
              skipNextFocusOpenRef.current = false;
              return;
            }
            setOpen(true);
          }}
          onChange={(e) => {
            setQuery(e.target.value);
            setHighlightedIndex(0);
            if (!open) setOpen(true);
          }}
          onKeyDown={handleKeyDown}
          className={cn(
            "min-w-[6.5rem] flex-1 bg-transparent text-xs text-foreground outline-none placeholder:text-muted-foreground/75",
            compact ? "h-5" : "h-6",
          )}
        />

        {mode === "multiple" && allowClear && selectedIds.length > 1 && !disabled ? (
          <button
            type="button"
            aria-label={t("Clear selected projects", "清空已选项目")}
            onMouseDown={(e) => {
              e.preventDefault();
              e.stopPropagation();
            }}
            onClick={(e) => {
              e.stopPropagation();
              onChange([]);
              inputRef.current?.focus();
            }}
            className="inline-flex shrink-0 items-center gap-0.5 rounded px-1 py-0.5 text-[10.5px] text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            <XIcon className="size-2.5" />
          </button>
        ) : null}
      </div>

      {showList ? (
        <div
          role="listbox"
          data-botvis-project-picker-list=""
          className={cn(
            "rounded-lg border border-border bg-popover p-1 text-xs shadow-md",
            suggestionsPlacement === "popover"
              ? "absolute top-full right-0 left-0 z-50 mt-1 max-h-56 overflow-y-auto"
              : "mt-1 max-h-44 overflow-y-auto shadow-xs",
          )}
        >
          {suggestionEntries.length === 0 ? (
            <div className="px-2.5 py-2 text-[11px] text-muted-foreground">
              {t("No matching projects found.", "未找到匹配的项目。")}
            </div>
          ) : (
            suggestionEntries.map((entry, idx) => {
              const id = entry.kind === "extra" ? entry.option.id : entry.project.id;
              const isSelected = selectedSet.has(id);
              const isHighlighted = idx === safeHighlightedIndex;
              const pathTail =
                entry.kind === "project" ? formatProjectPathTail(entry.project.realPath) : "";

              return (
                <button
                  key={entry.kind === "extra" ? `extra:${id}` : `project:${id}`}
                  type="button"
                  role="option"
                  aria-selected={isSelected}
                  onMouseDown={(e) => e.preventDefault()}
                  onMouseEnter={() => setHighlightedIndex(idx)}
                  onClick={() => handleSelect(id)}
                  className={cn(
                    "flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left transition-colors",
                    isHighlighted
                      ? "bg-accent text-accent-foreground"
                      : isSelected
                        ? "bg-muted/60 text-foreground"
                        : "text-foreground hover:bg-accent/60",
                  )}
                >
                  <div className="flex min-w-0 flex-1 items-center gap-2">
                    {entry.kind === "project" ? (
                      <BotvisProjectIcon project={entry.project} className="size-3.5 shrink-0" />
                    ) : (
                      <GlobeIcon className="size-3.5 shrink-0 text-muted-foreground" />
                    )}
                    <div className="min-w-0 flex-1">
                      <div className="truncate font-medium">
                        {entry.kind === "extra" ? entry.option.label : entry.project.name}
                      </div>
                      {entry.kind === "extra" && entry.option.description ? (
                        <div className="truncate text-[10.5px] text-muted-foreground">
                          {entry.option.description}
                        </div>
                      ) : pathTail ? (
                        <div className="truncate font-mono text-[10px] text-muted-foreground">
                          {pathTail}
                        </div>
                      ) : null}
                    </div>
                  </div>
                  {isSelected ? <CheckIcon className="size-3.5 shrink-0 text-primary" /> : null}
                </button>
              );
            })
          )}

          {projectResults.totalMatches > projectResults.matches.length ? (
            <div className="border-t border-border/60 px-2 py-1 text-[10.5px] text-muted-foreground">
              {t(
                `Showing top ${projectResults.matches.length} of ${projectResults.totalMatches} matches. Type keywords to narrow.`,
                `已显示前 ${projectResults.matches.length} / ${projectResults.totalMatches} 个匹配项，输入关键词可进一步缩小范围。`,
              )}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
