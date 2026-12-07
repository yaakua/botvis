import { memo, useState } from "react";
import { ChevronDownIcon, ChevronRightIcon, FileDiffIcon, LocateFixedIcon } from "lucide-react";

import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import {
  Dialog,
  DialogDescription,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
import type { AggregatedConversationFileChanges } from "./BotChatChangedFilesDrawer.logic.ts";

export const BotChatChangedFilesDrawer = memo(function BotChatChangedFilesDrawer(props: {
  readonly open: boolean;
  readonly changes: AggregatedConversationFileChanges;
  readonly onOpenChange: (open: boolean) => void;
  readonly onJumpToMessage: (messageId: string) => void;
  readonly t: (en: string, zh: string) => string;
}) {
  const { open, changes, onOpenChange, onJumpToMessage, t } = props;
  const [expandedPaths, setExpandedPaths] = useState<ReadonlySet<string>>(() => new Set());

  const togglePath = (path: string) => {
    setExpandedPaths((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup className="max-w-2xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <FileDiffIcon className="size-4" />
            <span>{t("Changed Files in Conversation", "本轮对话文件变更")}</span>
            <Badge variant="outline" size="sm">
              {changes.files.length}
            </Badge>
            {changes.totalAdditions > 0 || changes.totalDeletions > 0 ? (
              <span className="font-mono text-xs tabular-nums">
                {changes.totalAdditions > 0 ? (
                  <span className="text-emerald-600 dark:text-emerald-400">
                    +{changes.totalAdditions}
                  </span>
                ) : null}{" "}
                {changes.totalDeletions > 0 ? (
                  <span className="text-rose-600 dark:text-rose-400">
                    -{changes.totalDeletions}
                  </span>
                ) : null}
              </span>
            ) : null}
          </DialogTitle>
          <DialogDescription>
            {t(
              "Aggregated file changes across projects touched in this conversation.",
              "汇总本对话中 Bot 修改过的所有文件记录与 Diff 预览。",
            )}
          </DialogDescription>
        </DialogHeader>

        <DialogPanel className="max-h-[65vh] space-y-2 overflow-y-auto">
          {changes.files.length === 0 ? (
            <div className="py-8 text-center text-xs text-muted-foreground">
              {t("No file changes recorded yet.", "暂无文件变更记录。")}
            </div>
          ) : (
            changes.files.map((file) => {
              const hasDiff = Boolean(file.diff && file.diff.trim().length > 0);
              const isExpanded = expandedPaths.has(file.path);
              return (
                <div
                  key={file.path}
                  className="overflow-hidden rounded-lg border border-border bg-card"
                >
                  <div className="flex items-center justify-between gap-2 px-3 py-2">
                    <button
                      type="button"
                      disabled={!hasDiff}
                      onClick={() => {
                        if (hasDiff) togglePath(file.path);
                      }}
                      className={`flex min-w-0 flex-1 items-center gap-2 text-left text-xs ${
                        hasDiff ? "cursor-pointer hover:text-foreground" : "cursor-default"
                      }`}
                    >
                      {hasDiff ? (
                        isExpanded ? (
                          <ChevronDownIcon className="size-3.5 shrink-0 text-muted-foreground" />
                        ) : (
                          <ChevronRightIcon className="size-3.5 shrink-0 text-muted-foreground" />
                        )
                      ) : null}
                      <span className="min-w-0 truncate font-mono text-foreground">
                        {file.path}
                      </span>
                      {file.changeCount > 1 ? (
                        <Badge variant="outline" size="sm">
                          {file.changeCount}x
                        </Badge>
                      ) : null}
                    </button>

                    <div className="flex shrink-0 items-center gap-2">
                      <span className="font-mono text-[11px] tabular-nums">
                        {file.additions > 0 ? (
                          <span className="text-emerald-600 dark:text-emerald-400">
                            +{file.additions}
                          </span>
                        ) : null}{" "}
                        {file.deletions > 0 ? (
                          <span className="text-rose-600 dark:text-rose-400">
                            -{file.deletions}
                          </span>
                        ) : null}
                      </span>
                      <Button
                        type="button"
                        size="xs"
                        variant="ghost"
                        onClick={() => {
                          onOpenChange(false);
                          onJumpToMessage(file.messageId);
                        }}
                      >
                        <LocateFixedIcon className="size-3" />
                        <span>{t("Locate", "定位")}</span>
                      </Button>
                    </div>
                  </div>

                  {isExpanded && file.diff ? (
                    <pre className="max-h-64 overflow-auto border-t border-border bg-muted/35 px-3 py-2 font-mono text-[11px] leading-relaxed whitespace-pre-wrap break-words text-muted-foreground">
                      {file.diff}
                    </pre>
                  ) : null}
                </div>
              );
            })
          )}
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
});
