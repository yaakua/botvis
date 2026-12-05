import { useCallback, useState } from "react";
import {
  ArrowUpRightIcon,
  FolderGit2Icon,
  MessageSquareIcon,
  RefreshCwIcon,
  SlidersHorizontalIcon,
} from "lucide-react";
import type { BotProjectScope, ProjectInstance } from "@botvis/contracts";

import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";

import type { BotRosterItem } from "../api.ts";
import { HealthStatusBadge, ProjectStatusBadge } from "./StatusBadges.tsx";
import {
  setBotvisWorkspaceMode,
  useBotvisApi,
  useBotvisRefreshEffect,
} from "../context/BotvisContext.tsx";
import { useBotvisText } from "../i18n.ts";

export interface BotProjectsTabProps {
  readonly bot: BotRosterItem;
  readonly onEditScope: () => void;
  readonly onChatAboutProject: (project: ProjectInstance) => void;
}

export function BotProjectsTab({ bot, onEditScope, onChatAboutProject }: BotProjectsTabProps) {
  const api = useBotvisApi();
  const t = useBotvisText();

  const [scope, setScope] = useState<BotProjectScope>(bot.projectScope ?? { mode: "all" });
  const [managedProjects, setManagedProjects] = useState<ProjectInstance[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadManagedProjects = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.getBotProjects(bot.id);
      setScope(res.projectScope);
      setManagedProjects(res.projects);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : t("Failed to load managed projects", "加载管辖项目失败"),
      );
    } finally {
      setLoading(false);
    }
  }, [api, bot.id, t]);

  useBotvisRefreshEffect(loadManagedProjects);

  const scopeModeLabel =
    scope.mode === "all"
      ? t("All confirmed projects", "全部已确认项目")
      : scope.mode === "filter"
        ? t("Dynamic filter", "动态筛选")
        : t("Explicit project list", "显式勾选项目");

  return (
    <div className="space-y-4 p-4 text-xs">
      {error ? (
        <div className="rounded-lg border border-destructive/30 bg-destructive/8 px-3 py-2 text-destructive-foreground">
          {error}
        </div>
      ) : null}

      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-background p-3">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="font-semibold text-foreground">
              {t("Live Project Scope Preview", "当前管辖项目实时预览")}
            </span>
            <Badge size="sm" variant="info">
              {scopeModeLabel}
            </Badge>
            <Badge size="sm" variant="secondary">
              {t(`${managedProjects.length} matched`, `已匹配 ${managedProjects.length} 个`)}
            </Badge>
          </div>

          <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
            {scope.tags && scope.tags.length > 0 ? (
              <span>
                {t("Tags:", "标签：")} {scope.tags.join(", ")}
              </span>
            ) : null}
            {scope.rootGroupIds && scope.rootGroupIds.length > 0 ? (
              <span>
                {t("Root groups:", "根目录组：")} {scope.rootGroupIds.length}
              </span>
            ) : null}
            {scope.excludeProjectIds && scope.excludeProjectIds.length > 0 ? (
              <span>
                {t("Excluded:", "已排除：")} {scope.excludeProjectIds.length}
              </span>
            ) : null}
          </div>
        </div>

        <div className="flex items-center gap-1.5">
          <Button size="xs" variant="outline" onClick={() => setBotvisWorkspaceMode("projects")}>
            {t("All Projects", "全部项目")}
            <ArrowUpRightIcon className="size-3.5" />
          </Button>
          <Button size="xs" variant="outline" onClick={onEditScope}>
            <SlidersHorizontalIcon className="size-3.5" />
            {t("Edit Scope", "修改管辖范围")}
          </Button>
          <Button
            size="xs"
            variant="ghost"
            disabled={loading}
            onClick={() => void loadManagedProjects()}
          >
            <RefreshCwIcon className="size-3.5" />
            {t("Refresh", "刷新")}
          </Button>
        </div>
      </div>

      {loading && managedProjects.length === 0 ? (
        <div className="py-10 text-center text-muted-foreground">
          {t("Resolving managed projects...", "正在解析管辖项目...")}
        </div>
      ) : managedProjects.length === 0 ? (
        <div className="flex flex-col items-center gap-2 rounded-xl border border-border bg-background py-10 text-center text-muted-foreground">
          <FolderGit2Icon className="size-5" />
          <p>
            {t(
              "No confirmed projects match this Bot's current scope yet.",
              "当前管辖范围下还没有匹配到已确认的项目。",
            )}
          </p>
          <Button size="xs" variant="outline" onClick={() => setBotvisWorkspaceMode("projects")}>
            {t("Open All Projects", "前往全部项目与扫描")}
          </Button>
        </div>
      ) : (
        <div className="grid gap-2.5 sm:grid-cols-2">
          {managedProjects.map((project) => (
            <div
              key={project.id}
              className="flex flex-col justify-between gap-2 rounded-lg border border-border bg-background p-3"
            >
              <div className="space-y-1">
                <div className="flex flex-wrap items-center justify-between gap-1.5">
                  <div className="flex min-w-0 items-center gap-1.5">
                    <FolderGit2Icon className="size-3.5 shrink-0 text-muted-foreground" />
                    <span className="truncate font-semibold text-foreground">{project.name}</span>
                  </div>
                  <div className="flex items-center gap-1">
                    <ProjectStatusBadge status={project.status} />
                    <HealthStatusBadge status={project.healthStatus} />
                  </div>
                </div>
                <div className="truncate font-mono text-[11px] text-muted-foreground">
                  {project.realPath}
                </div>
                <div className="flex flex-wrap gap-1 pt-0.5">
                  <Badge size="sm" variant="outline">
                    {project.kind}
                  </Badge>
                  {[...project.userTags, ...project.derivedTags].slice(0, 5).map((tag) => (
                    <Badge key={tag} size="sm" variant="secondary">
                      {tag}
                    </Badge>
                  ))}
                </div>
              </div>

              <div className="flex items-center justify-end gap-1.5 border-t border-border pt-2">
                <Button size="xs" variant="outline" onClick={() => onChatAboutProject(project)}>
                  <MessageSquareIcon className="size-3" />
                  {t("Message @Project", "向该项目发指令")}
                </Button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
