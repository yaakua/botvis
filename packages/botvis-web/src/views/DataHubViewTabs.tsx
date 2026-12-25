import { useState } from "react";
import {
  CheckIcon,
  CopyIcon,
  KanbanIcon,
  LayoutGridIcon,
  PencilIcon,
  PlusIcon,
  Table2Icon,
  Trash2Icon,
  XIcon,
} from "lucide-react";
import type { DataViewConfig, DataViewType } from "@botvis/contracts";
import { Button } from "~/components/ui/button";
import { useBotvisText } from "../i18n.ts";

function ViewTypeIcon({
  type,
  className = "size-3.5",
}: {
  type: DataViewType;
  className?: string;
}) {
  if (type === "kanban") return <KanbanIcon className={className} />;
  if (type === "gallery") return <LayoutGridIcon className={className} />;
  return <Table2Icon className={className} />;
}

export function DataHubViewTabs({
  views,
  activeViewId,
  writable,
  onSelect,
  onCreate,
  onRename,
  onDuplicate,
  onDelete,
}: {
  views: readonly DataViewConfig[];
  activeViewId: string;
  writable: boolean;
  onSelect: (viewId: string) => void;
  onCreate: (type: DataViewType) => void;
  onRename: (viewId: string, name: string) => void;
  onDuplicate: (viewId: string) => void;
  onDelete: (viewId: string) => void;
}) {
  const t = useBotvisText();
  const [adding, setAdding] = useState(false);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState("");

  function startRename(view: DataViewConfig) {
    setRenamingId(view.id);
    setRenameDraft(view.name);
  }

  function commitRename() {
    if (!renamingId) return;
    const trimmed = renameDraft.trim();
    if (trimmed) onRename(renamingId, trimmed);
    setRenamingId(null);
    setRenameDraft("");
  }

  const viewTypes: readonly [DataViewType, string][] = [
    ["grid", t("Grid view", "表格视图")],
    ["kanban", t("Kanban view", "看板视图")],
    ["gallery", t("Gallery view", "画廊视图")],
  ];

  return (
    <div className="flex flex-wrap items-center gap-1 border-b border-border pb-2">
      <div
        role="tablist"
        aria-label={t("Table views", "数据视图")}
        className="flex flex-wrap items-center gap-1"
      >
        {views.map((view) => {
          const active = view.id === activeViewId;
          const isRenaming = renamingId === view.id;

          if (isRenaming) {
            return (
              <div
                key={view.id}
                className="flex items-center gap-1 rounded-md border border-primary bg-background px-1.5 py-0.5"
              >
                <ViewTypeIcon type={view.type} className="size-3.5 shrink-0 text-primary" />
                <input
                  autoFocus
                  aria-label={t("View name", "视图名称")}
                  value={renameDraft}
                  onChange={(e) => setRenameDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      commitRename();
                    } else if (e.key === "Escape") {
                      e.preventDefault();
                      setRenamingId(null);
                    }
                  }}
                  className="h-6 w-28 bg-transparent text-xs text-foreground focus:outline-none"
                />
                <Button
                  type="button"
                  size="icon-xs"
                  variant="ghost-muted"
                  aria-label={t("Save view name", "保存视图名称")}
                  onClick={commitRename}
                >
                  <CheckIcon className="size-3" />
                </Button>
                <Button
                  type="button"
                  size="icon-xs"
                  variant="ghost-muted"
                  aria-label={t("Cancel rename", "取消重命名")}
                  onClick={() => setRenamingId(null)}
                >
                  <XIcon className="size-3" />
                </Button>
              </div>
            );
          }

          return (
            <div
              key={view.id}
              className={`group/tab flex items-center rounded-md border text-xs transition ${
                active
                  ? "border-primary/35 bg-primary/10 font-medium text-primary"
                  : "border-transparent text-muted-foreground hover:bg-muted/70 hover:text-foreground"
              }`}
            >
              <button
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => onSelect(view.id)}
                onDoubleClick={() => {
                  if (writable) startRename(view);
                }}
                className="flex cursor-pointer items-center gap-1.5 px-2.5 py-1.5"
              >
                <ViewTypeIcon type={view.type} />
                <span className="max-w-36 truncate">{view.name}</span>
              </button>
              {active && writable && (
                <div className="flex items-center gap-0.5 pr-1">
                  <Button
                    type="button"
                    size="icon-xs"
                    variant="ghost-muted"
                    aria-label={t("Rename view", "重命名视图")}
                    onClick={() => startRename(view)}
                  >
                    <PencilIcon className="size-3" />
                  </Button>
                  <Button
                    type="button"
                    size="icon-xs"
                    variant="ghost-muted"
                    aria-label={t("Duplicate view", "复制视图")}
                    onClick={() => onDuplicate(view.id)}
                  >
                    <CopyIcon className="size-3" />
                  </Button>
                  {views.length > 1 && (
                    <Button
                      type="button"
                      size="icon-xs"
                      variant="ghost-destructive"
                      aria-label={t("Delete view", "删除视图")}
                      onClick={() => onDelete(view.id)}
                    >
                      <Trash2Icon className="size-3" />
                    </Button>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>

      {writable && (
        <div className="relative flex items-center gap-1">
          {adding ? (
            <div className="flex flex-wrap items-center gap-1 rounded-md border border-border bg-card p-1 shadow-xs">
              {viewTypes.map(([type, label]) => (
                <Button
                  key={type}
                  type="button"
                  size="compact"
                  variant="ghost"
                  onClick={() => {
                    onCreate(type);
                    setAdding(false);
                  }}
                >
                  <ViewTypeIcon type={type} />
                  {label}
                </Button>
              ))}
              <Button
                type="button"
                size="icon-xs"
                variant="ghost-muted"
                aria-label={t("Cancel", "取消")}
                onClick={() => setAdding(false)}
              >
                <XIcon className="size-3" />
              </Button>
            </div>
          ) : (
            <Button
              type="button"
              size="compact"
              variant="ghost-muted"
              onClick={() => setAdding(true)}
            >
              <PlusIcon className="size-3.5" />
              {t("New view", "新建视图")}
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
