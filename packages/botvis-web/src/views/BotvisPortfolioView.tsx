import { useCallback, useMemo, useRef, useState } from "react";
import {
  ActivityIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  FolderIcon,
  FolderPlusIcon,
  GitBranchIcon,
  PlayIcon,
  RefreshCwIcon,
  RotateCcwIcon,
  SquareIcon,
  XIcon,
} from "lucide-react";
import type {
  ProjectCandidate,
  ProjectHealthStatus,
  ProjectInstance,
  ProjectKind,
  ProjectRootGroup,
  ProjectStatus,
} from "@botvis/contracts";

import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { AnimatedNumber, SlidingTabIndicator } from "~/components/ui/motion";
import { useProjects } from "~/state/entities";
import { refreshProjectFaviconUrl } from "~/state/assets";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/components/ui/select";

import type { ProjectDetailResponse } from "../api.ts";
import { BotvisProjectIcon, BotvisProjectTags } from "../components/BotvisProjectIdentity.tsx";
import {
  isInternalBotvisChatProject,
  normalizeProjectRootPath,
  selectCoreProjectTags,
  selectWorkspaceProjectsNeedingSync,
} from "../components/projectIdentity.logic.ts";
import { BotvisShell } from "../components/BotvisShell.tsx";
import {
  HealthStatusBadge,
  ProjectStatusBadge,
  TaskStatusBadge,
} from "../components/StatusBadges.tsx";
import {
  bumpBotvisEventVersion,
  openBotvisTaskDrawer,
  useBotvisApi,
  useBotvisEnvironmentId,
  useBotvisRefreshEffect,
} from "../context/BotvisContext.tsx";
import { useBotvisText } from "../i18n.ts";
import { formatRelativeTime, formatShortTimestamp, parseCsvTokens } from "../sorting.ts";

interface CandidateDraft {
  readonly name: string;
  readonly userTags: string;
  readonly aliases: string;
  readonly userLogoRef: string;
}

const ALL_SENTINEL = "__all__";

const PROJECT_KINDS: ReadonlyArray<ProjectKind> = [
  "web",
  "app",
  "desktop",
  "backend",
  "infra",
  "library",
  "container",
  "unknown",
];

const PROJECT_STATUSES: ReadonlyArray<ProjectStatus> = [
  "active",
  "missing",
  "unavailable",
  "ignored",
];

function healthDotClass(status: ProjectHealthStatus | undefined): string {
  switch (status) {
    case "healthy":
      return "bg-emerald-600 dark:bg-emerald-500";
    case "warning":
      return "bg-amber-500 dark:bg-amber-400";
    case "failing":
      return "bg-[#E54826] dark:bg-[#FF5A36]";
    default:
      return "bg-muted-foreground/45";
  }
}

function rootGroupDotClass(status: ProjectRootGroup["status"]): string {
  switch (status) {
    case "scanning":
      return "bg-foreground";
    case "needs_review":
      return "bg-amber-500 dark:bg-amber-400";
    case "error":
      return "bg-[#E54826] dark:bg-[#FF5A36]";
    default:
      return "bg-emerald-600 dark:bg-emerald-500";
  }
}

export function BotvisPortfolioContent({ embedded = true }: { readonly embedded?: boolean }) {
  const api = useBotvisApi();
  const t = useBotvisText();
  const workspaceProjects = useProjects();
  const primaryEnvironmentId = useBotvisEnvironmentId();

  const workspaceSyncCandidates = useMemo(() => {
    const seen = new Set<string>();
    const list: Array<{ readonly name: string; readonly path: string }> = [];
    for (const project of workspaceProjects) {
      if (project.isScratch) continue;
      if (primaryEnvironmentId && project.environmentId !== primaryEnvironmentId) continue;
      const trimmedPath = project.workspaceRoot.trim();
      if (
        !trimmedPath ||
        seen.has(trimmedPath) ||
        isInternalBotvisChatProject({ id: project.id, name: project.title, path: trimmedPath })
      ) {
        continue;
      }
      seen.add(trimmedPath);
      list.push({
        name: project.title,
        path: trimmedPath,
      });
    }
    return list;
  }, [primaryEnvironmentId, workspaceProjects]);

  const attemptedWorkspaceSyncRef = useRef<Set<string>>(new Set());

  const [rootGroups, setRootGroups] = useState<ProjectRootGroup[]>([]);
  const [candidatesByGroup, setCandidatesByGroup] = useState<Record<string, ProjectCandidate[]>>(
    {},
  );
  const [projects, setProjects] = useState<ProjectInstance[]>([]);
  const [activeTab, setActiveTab] = useState<"confirmed" | "pending">("confirmed");
  const [rootsExpanded, setRootsExpanded] = useState(true);

  const [searchQuery, setSearchQuery] = useState("");
  const [tagFilter, setTagFilter] = useState("");
  const [kindFilter, setKindFilter] = useState<ProjectKind | "">("");
  const [statusFilter, setStatusFilter] = useState<ProjectStatus | "">("");

  const [selectedProjectId, setSelectedProjectId] = useState<string | null>(null);
  const [projectDetail, setProjectDetail] = useState<ProjectDetailResponse | null>(null);
  const [detailFilter, setDetailFilter] = useState("");
  const [editName, setEditName] = useState("");
  const [editUserTags, setEditUserTags] = useState("");
  const [editAliases, setEditAliases] = useState("");
  const [editUserLogoRef, setEditUserLogoRef] = useState("");

  const [showAddGroup, setShowAddGroup] = useState(false);
  const [groupName, setGroupName] = useState("");
  const [groupPath, setGroupPath] = useState("");
  const [groupDepth, setGroupDepth] = useState(3);
  const [groupExcludes, setGroupExcludes] = useState("node_modules, .git, dist, build, target");

  const [candidateDrafts, setCandidateDrafts] = useState<Record<string, CandidateDraft>>({});
  const [loading, setLoading] = useState(true);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadPortfolio = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [groups, initialProjectList] = await Promise.all([
        api.listRootGroups().catch(() => [] as ProjectRootGroup[]),
        api.searchProjects().catch(() => [] as ProjectInstance[]),
      ]);
      let projectList = initialProjectList;
      if (workspaceSyncCandidates.length > 0) {
        const needingSync = selectWorkspaceProjectsNeedingSync(
          projectList,
          workspaceSyncCandidates,
        ).filter(
          (item) => !attemptedWorkspaceSyncRef.current.has(normalizeProjectRootPath(item.path)),
        );
        if (needingSync.length > 0) {
          for (const item of needingSync) {
            attemptedWorkspaceSyncRef.current.add(normalizeProjectRootPath(item.path));
          }
          const synced = await api.syncWorkspaceProjects(needingSync).catch(() => null);
          if (synced && synced.projects.length > 0) {
            projectList = synced.projects;
          }
        }
      }
      setRootGroups(groups);
      setProjects(projectList);

      const candidateEntries = await Promise.all(
        groups.map(async (group) => {
          const list = await api
            .listRootGroupCandidates(group.id, "pending")
            .catch(() => [] as ProjectCandidate[]);
          return [group.id, list] as const;
        }),
      );
      setCandidatesByGroup(Object.fromEntries(candidateEntries));

      setSelectedProjectId((prev) =>
        prev && projectList.some((p) => p.id === prev) ? prev : (projectList[0]?.id ?? null),
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load Projects Registry");
    } finally {
      setLoading(false);
    }
  }, [api, workspaceSyncCandidates]);

  useBotvisRefreshEffect(loadPortfolio);

  const loadProjectDetail = useCallback(async () => {
    if (!selectedProjectId) {
      setProjectDetail(null);
      return;
    }
    try {
      const detail = await api.getProject(selectedProjectId);
      setProjectDetail(detail);
      setEditName(detail.project.name);
      setEditUserTags(detail.project.userTags.join(", "));
      setEditAliases(detail.project.aliases.join(", "));
      setEditUserLogoRef(detail.project.userLogoRef ?? "");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load project detail");
    }
  }, [api, selectedProjectId]);

  useBotvisRefreshEffect(loadProjectDetail);

  const pendingCandidates = useMemo(
    () =>
      (Object.values(candidatesByGroup) as ProjectCandidate[][])
        .flat()
        .filter((candidate) => candidate.reviewState === "pending")
        .sort((a, b) => b.confidence - a.confidence),
    [candidatesByGroup],
  );

  const filteredProjects = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const tag = tagFilter.trim().toLowerCase();
    return projects.filter((project) => {
      if (kindFilter && project.kind !== kindFilter) return false;
      if (statusFilter && project.status !== statusFilter) return false;
      if (
        tag &&
        !project.userTags.some((item) => item.toLowerCase().includes(tag)) &&
        !project.derivedTags.some((item) => item.toLowerCase().includes(tag))
      ) {
        return false;
      }
      if (
        q &&
        !project.name.toLowerCase().includes(q) &&
        !project.realPath.toLowerCase().includes(q) &&
        !project.aliases.some((alias) => alias.toLowerCase().includes(q)) &&
        !project.userTags.some((item) => item.toLowerCase().includes(q)) &&
        !project.derivedTags.some((item) => item.toLowerCase().includes(q))
      ) {
        return false;
      }
      return true;
    });
  }, [kindFilter, projects, searchQuery, statusFilter, tagFilter]);

  const getDraft = (candidate: ProjectCandidate): CandidateDraft => {
    const existing = candidateDrafts[candidate.id];
    if (existing) return existing;
    const baseName =
      candidate.name ?? candidate.realPath.split(/[\\/]/).filter(Boolean).at(-1) ?? candidate.id;
    return {
      name: baseName,
      userTags: "",
      aliases: "",
      userLogoRef: candidate.logoRef ?? "",
    };
  };

  const patchDraft = (candidate: ProjectCandidate, patch: Partial<CandidateDraft>) => {
    setCandidateDrafts((prev) => ({
      ...prev,
      [candidate.id]: { ...getDraft(candidate), ...patch },
    }));
  };

  const handleCreateRootGroup = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!groupName.trim() || !groupPath.trim()) return;
    setBusyKey("create-group");
    setError(null);
    try {
      await api.createRootGroup({
        name: groupName.trim(),
        path: groupPath.trim(),
        maxDepth: Math.max(1, Math.min(3, groupDepth)),
        excludePatterns: parseCsvTokens(groupExcludes),
      });
      setGroupName("");
      setGroupPath("");
      setShowAddGroup(false);
      bumpBotvisEventVersion();
      await loadPortfolio();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to add project root group");
    } finally {
      setBusyKey(null);
    }
  };

  const handleScanGroup = async (groupId: string) => {
    setBusyKey(`scan:${groupId}`);
    setError(null);
    try {
      await api.triggerRootGroupScan(groupId);
      setActiveTab("pending");
      bumpBotvisEventVersion();
      await loadPortfolio();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to trigger 3-level scan");
    } finally {
      setBusyKey(null);
    }
  };

  const handleCancelScan = async (groupId: string) => {
    setBusyKey(`cancel:${groupId}`);
    setError(null);
    try {
      await api.cancelRootGroupScan(groupId);
      bumpBotvisEventVersion();
      await loadPortfolio();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to cancel scan");
    } finally {
      setBusyKey(null);
    }
  };

  const handleCandidateAction = async (
    candidate: ProjectCandidate,
    action: "confirmed_project" | "confirmed_folder" | "ignore",
  ) => {
    setBusyKey(`cand:${candidate.id}:${action}`);
    setError(null);
    try {
      if (action === "ignore") {
        await api.ignoreCandidate(candidate.id);
      } else {
        const draft = getDraft(candidate);
        await api.confirmCandidate(candidate.id, {
          decision: action,
          name: draft.name.trim() || undefined,
          userTags: parseCsvTokens(draft.userTags),
          aliases: parseCsvTokens(draft.aliases),
          userLogoRef: draft.userLogoRef.trim() || null,
        });
      }
      bumpBotvisEventVersion();
      await loadPortfolio();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to review project candidate");
    } finally {
      setBusyKey(null);
    }
  };

  const handleSaveProjectOverrides = async (resetAutoDetection = false) => {
    if (!selectedProjectId) return;
    setBusyKey(resetAutoDetection ? "reset-project" : "save-project");
    setError(null);
    try {
      const updated = await api.updateProject(selectedProjectId, {
        name: editName.trim() || undefined,
        userTags: parseCsvTokens(editUserTags),
        aliases: parseCsvTokens(editAliases),
        userLogoRef: editUserLogoRef.trim() || null,
        ...(resetAutoDetection ? { resetAutoDetection: true } : {}),
      });
      const updatedPath = normalizeProjectRootPath(updated.workspaceRoot || updated.realPath);
      for (const envProject of workspaceProjects) {
        if (normalizeProjectRootPath(envProject.workspaceRoot) === updatedPath) {
          refreshProjectFaviconUrl({
            environmentId: envProject.environmentId,
            cwd: envProject.workspaceRoot,
            faviconPath: resetAutoDetection ? null : (updated.userLogoRef ?? null),
          });
        }
      }
      bumpBotvisEventVersion();
      await loadPortfolio();
      await loadProjectDetail();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to update project metadata");
    } finally {
      setBusyKey(null);
    }
  };

  const handleCheckProjectHealth = async () => {
    if (!selectedProjectId) return;
    setBusyKey("health-check");
    setError(null);
    try {
      await api.checkProjectHealth(selectedProjectId);
      bumpBotvisEventVersion();
      await loadPortfolio();
      await loadProjectDetail();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to run Git health check");
    } finally {
      setBusyKey(null);
    }
  };

  const filteredDetailSessions = useMemo(() => {
    const q = detailFilter.trim().toLowerCase();
    const list = projectDetail?.sessions ?? [];
    if (!q) return list;
    return list.filter(
      (session) =>
        session.title.toLowerCase().includes(q) ||
        session.id.toLowerCase().includes(q) ||
        (session.botId ?? "").toLowerCase().includes(q),
    );
  }, [detailFilter, projectDetail?.sessions]);

  const filteredDetailTasks = useMemo(() => {
    const q = detailFilter.trim().toLowerCase();
    const list = projectDetail?.tasks ?? [];
    if (!q) return list;
    return list.filter(
      (task) =>
        task.title.toLowerCase().includes(q) ||
        task.status.toLowerCase().includes(q) ||
        task.id.toLowerCase().includes(q),
    );
  }, [detailFilter, projectDetail?.tasks]);

  const formatRootStatus = (status: ProjectRootGroup["status"]): string => {
    switch (status) {
      case "scanning":
        return t("scanning", "扫描中");
      case "needs_review":
        return t("needs review", "待审核");
      case "error":
        return t("error", "异常");
      default:
        return t("ready", "就绪");
    }
  };

  const formatProjectKind = (kind: ProjectKind): string => {
    switch (kind) {
      case "web":
        return t("Web", "Web");
      case "app":
        return t("App", "应用");
      case "desktop":
        return t("Desktop", "桌面端");
      case "backend":
        return t("Backend", "后端");
      case "infra":
        return t("Infra", "基础设施");
      case "library":
        return t("Library", "代码库");
      case "container":
        return t("Container", "容器");
      default:
        return t("Unknown", "未知");
    }
  };

  const formatProjectStatus = (status: ProjectStatus): string => {
    switch (status) {
      case "active":
        return t("Active", "活跃");
      case "missing":
        return t("Missing", "缺失");
      case "unavailable":
        return t("Unavailable", "不可用");
      case "ignored":
        return t("Ignored", "已忽略");
      default:
        return status;
    }
  };

  const headerActions = (
    <div className="flex items-center gap-1.5">
      <Button
        size="xs"
        variant="outline"
        onClick={() => {
          setShowAddGroup((prev) => {
            const next = !prev;
            if (next) setRootsExpanded(true);
            return next;
          });
        }}
      >
        <FolderPlusIcon className="size-3.5" />
        <span className="sm:hidden">{t("Add Root", "添加目录")}</span>
        <span className="hidden sm:inline">{t("Add Root Directory", "添加根目录")}</span>
      </Button>
      <Button size="xs" variant="ghost" disabled={loading} onClick={() => void loadPortfolio()}>
        <RefreshCwIcon className="size-3.5" />
        <span className="hidden sm:inline">{t("Refresh", "刷新")}</span>
      </Button>
    </div>
  );

  const body = (
    <div className="mx-auto flex w-full min-w-0 max-w-7xl flex-col gap-5">
      {embedded ? (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold text-foreground">
              {t("All Projects", "全部项目")}
            </h2>
            <p className="text-xs text-muted-foreground">
              {t(
                "Discover local repositories, confirm managed projects, and inspect project health.",
                "扫描本地目录发现项目、确认纳入管理，并查看各项目健康状态与任务。",
              )}
            </p>
          </div>
          {headerActions}
        </div>
      ) : null}
      {error ? (
        <div className="rounded-lg border border-destructive/30 bg-destructive/8 px-3 py-2 text-xs text-destructive-foreground">
          {error}
        </div>
      ) : null}

      {/* Collapsible Root Directories Strip */}
      <section className="overflow-hidden workspace-card">
        <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2">
          <button
            type="button"
            onClick={() => setRootsExpanded((prev) => !prev)}
            className="flex cursor-pointer items-center gap-1.5 text-left text-xs font-medium text-foreground hover:text-foreground/80"
          >
            {rootsExpanded ? (
              <ChevronDownIcon className="size-3.5 text-muted-foreground" />
            ) : (
              <ChevronRightIcon className="size-3.5 text-muted-foreground" />
            )}
            <span>{t("Root Directories", "扫描根目录")}</span>
            <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
              {rootGroups.length}
            </span>
          </button>
          <span className="text-[11px] text-muted-foreground">
            {t(
              "Bounded 3-level discovery · Manual review before promotion",
              "3 级受限扫描 · 经人工审核后纳入项目库",
            )}
          </span>
        </div>

        {rootsExpanded ? (
          <div className="border-t border-border">
            {showAddGroup ? (
              <form
                onSubmit={(e) => void handleCreateRootGroup(e)}
                className="grid gap-3 border-b border-border bg-background/70 p-3.5 text-xs sm:grid-cols-2"
              >
                <label className="space-y-1">
                  <span className="text-[11px] font-medium text-foreground">
                    {t("Root Directory Name", "根目录名称")}
                  </span>
                  <Input
                    size="compact"
                    required
                    value={groupName}
                    onChange={(e) => setGroupName(e.target.value)}
                    placeholder={t("e.g. GitHub Workspace", "例如：GitHub 工作区")}
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-[11px] font-medium text-foreground">
                    {t("Directory Path", "目录路径")}
                  </span>
                  <Input
                    size="compact"
                    required
                    font="mono"
                    value={groupPath}
                    onChange={(e) => setGroupPath(e.target.value)}
                    placeholder="/Users/you/workspace"
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-[11px] font-medium text-foreground">
                    {t("Max Scan Depth (1-3 bounded)", "最大扫描深度（1-3 级）")}
                  </span>
                  <Input
                    size="compact"
                    type="number"
                    min={1}
                    max={3}
                    value={String(groupDepth)}
                    onChange={(e) => setGroupDepth(Number(e.target.value) || 3)}
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-[11px] font-medium text-foreground">
                    {t("Exclude Patterns (CSV)", "排除模式（逗号分隔）")}
                  </span>
                  <Input
                    size="compact"
                    font="mono"
                    value={groupExcludes}
                    onChange={(e) => setGroupExcludes(e.target.value)}
                  />
                </label>
                <div className="flex items-center justify-end gap-1.5 sm:col-span-2">
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost"
                    onClick={() => setShowAddGroup(false)}
                  >
                    {t("Cancel", "取消")}
                  </Button>
                  <Button
                    type="submit"
                    size="xs"
                    disabled={busyKey === "create-group" || !groupName.trim() || !groupPath.trim()}
                  >
                    {busyKey === "create-group"
                      ? t("Saving...", "保存中...")
                      : t("Save Root Directory", "保存根目录")}
                  </Button>
                </div>
              </form>
            ) : null}

            {rootGroups.length === 0 ? (
              <div className="px-4 py-5 text-center text-xs text-muted-foreground">
                {t(
                  "No root directories configured. Add a workspace folder to start bounded discovery.",
                  "暂未配置扫描根目录。添加一个工作区目录即可开始项目发现。",
                )}
              </div>
            ) : (
              <div className="divide-y divide-border bg-background">
                {rootGroups.map((group) => (
                  <div
                    key={group.id}
                    className="flex flex-wrap items-center justify-between gap-2.5 px-3.5 py-2 text-xs"
                  >
                    <div className="flex min-w-0 flex-1 items-center gap-2.5">
                      <span
                        className={`size-1.5 shrink-0 rounded-full ${rootGroupDotClass(group.status)}`}
                      />
                      <span className="shrink-0 font-medium text-foreground">{group.name}</span>
                      <span className="min-w-0 truncate font-mono text-[11px] text-muted-foreground">
                        {group.path}
                      </span>
                    </div>
                    <div className="flex shrink-0 items-center gap-3">
                      <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
                        {t(`depth <= ${group.maxDepth}`, `深度 <= ${group.maxDepth}`)}
                        {" · "}
                        {formatRootStatus(group.status)}
                        {" · "}
                        {formatRelativeTime(group.lastScanAt)}
                      </span>
                      <div className="flex items-center gap-1.5">
                        <Button
                          size="xs"
                          variant="outline"
                          disabled={busyKey !== null}
                          onClick={() => void handleScanGroup(group.id)}
                        >
                          <PlayIcon className="size-3" />
                          {busyKey === `scan:${group.id}`
                            ? t("Scanning...", "扫描中...")
                            : t("Scan", "扫描")}
                        </Button>
                        {group.status === "scanning" ? (
                          <Button
                            size="xs"
                            variant="destructive-outline"
                            disabled={busyKey !== null}
                            onClick={() => void handleCancelScan(group.id)}
                          >
                            <SquareIcon className="size-3" />
                            {t("Stop", "停止")}
                          </Button>
                        ) : null}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        ) : null}
      </section>

      {/* Hairline Segmented Switcher & Crisp Filter Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div
          role="tablist"
          aria-label={t("Portfolio views", "项目库视图")}
          className="relative isolate inline-flex items-center gap-0.5 rounded-lg border border-border bg-muted/40 p-0.5"
        >
          <SlidingTabIndicator variant="hairline" />
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "confirmed"}
            onClick={() => setActiveTab("confirmed")}
            className={`relative z-1 inline-flex h-6.5 cursor-pointer items-center gap-1.5 rounded-md px-2.5 text-xs transition-colors ${
              activeTab === "confirmed"
                ? "bg-background font-medium text-foreground shadow-2xs ring-1 ring-border/70 in-[[data-sliding-indicator-ready]]:bg-transparent in-[[data-sliding-indicator-ready]]:shadow-none in-[[data-sliding-indicator-ready]]:ring-0"
                : "text-muted-foreground hover:text-foreground"
            }`}
          >
            <span>{t("Confirmed Projects", "已确认项目")}</span>
            <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
              <AnimatedNumber value={projects.length} />
            </span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "pending"}
            onClick={() => setActiveTab("pending")}
            className={`relative z-1 inline-flex h-6.5 cursor-pointer items-center gap-1.5 rounded-md px-2.5 text-xs transition-colors ${
              activeTab === "pending"
                ? "bg-background font-medium text-foreground shadow-2xs ring-1 ring-border/70 in-[[data-sliding-indicator-ready]]:bg-transparent in-[[data-sliding-indicator-ready]]:shadow-none in-[[data-sliding-indicator-ready]]:ring-0"
                : "text-muted-foreground hover:text-foreground"
            }`}
          >
            {pendingCandidates.length > 0 ? (
              <span className="size-1.5 rounded-full bg-[#E54826] dark:bg-[#FF5A36]" />
            ) : null}
            <span>{t("Pending Candidates", "待审候选")}</span>
            <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
              <AnimatedNumber value={pendingCandidates.length} />
            </span>
          </button>
        </div>

        {activeTab === "confirmed" ? (
          <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto">
            <div className="w-full sm:w-44">
              <Input
                size="compact"
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder={t("Search name, path, alias...", "搜索名称、路径、别名...")}
              />
            </div>
            <div className="w-36 sm:w-32">
              <Input
                size="compact"
                value={tagFilter}
                onChange={(e) => setTagFilter(e.target.value)}
                placeholder={t("Filter tag...", "筛选标签...")}
              />
            </div>
            <div className="w-36">
              <Select
                value={kindFilter || ALL_SENTINEL}
                onValueChange={(value) => {
                  setKindFilter(!value || value === ALL_SENTINEL ? "" : (value as ProjectKind));
                }}
              >
                <SelectTrigger size="compact" aria-label={t("Filter by kind", "按类型筛选")}>
                  <SelectValue>
                    {kindFilter ? formatProjectKind(kindFilter) : t("All kinds", "全部类型")}
                  </SelectValue>
                </SelectTrigger>
                <SelectPopup align="end" alignItemWithTrigger={false}>
                  <SelectItem hideIndicator value={ALL_SENTINEL}>
                    {t("All kinds", "全部类型")}
                  </SelectItem>
                  {PROJECT_KINDS.map((kind) => (
                    <SelectItem hideIndicator key={kind} value={kind}>
                      {formatProjectKind(kind)}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            </div>
            <div className="w-36">
              <Select
                value={statusFilter || ALL_SENTINEL}
                onValueChange={(value) => {
                  setStatusFilter(!value || value === ALL_SENTINEL ? "" : (value as ProjectStatus));
                }}
              >
                <SelectTrigger size="compact" aria-label={t("Filter by status", "按状态筛选")}>
                  <SelectValue>
                    {statusFilter
                      ? formatProjectStatus(statusFilter)
                      : t("All statuses", "全部状态")}
                  </SelectValue>
                </SelectTrigger>
                <SelectPopup align="end" alignItemWithTrigger={false}>
                  <SelectItem hideIndicator value={ALL_SENTINEL}>
                    {t("All statuses", "全部状态")}
                  </SelectItem>
                  {PROJECT_STATUSES.map((status) => (
                    <SelectItem hideIndicator key={status} value={status}>
                      {formatProjectStatus(status)}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            </div>
          </div>
        ) : null}
      </div>

      {/* Tab Panel: Pending Candidates */}
      {activeTab === "pending" ? (
        <section className="workspace-card overflow-hidden bg-background">
          {pendingCandidates.length === 0 ? (
            <div className="py-14 text-center text-xs text-muted-foreground">
              {t(
                "No pending project candidates. Run a 3-level scan on a root directory to discover repositories.",
                "暂无待审核的候选项目。可在上方对任意根目录发起扫描以发现新仓库。",
              )}
            </div>
          ) : (
            <div className="divide-y divide-border">
              {pendingCandidates.map((candidate) => {
                const draft = getDraft(candidate);
                const pct = Math.round(candidate.confidence * 100);
                return (
                  <div key={candidate.id} className="space-y-3 p-4 text-xs">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <BotvisProjectIcon
                            project={{
                              name: draft.name,
                              realPath: candidate.realPath,
                              workspaceRoot: candidate.workspaceRoot,
                              logoRef: candidate.logoRef ?? null,
                              userLogoRef: draft.userLogoRef || null,
                            }}
                            className="size-4 shrink-0"
                          />
                          <span className="text-[13px] font-semibold text-foreground">
                            {draft.name}
                          </span>
                          <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
                            {pct}% {t("match", "匹配")}
                          </span>
                          <span className="rounded border border-border bg-muted/40 px-1.5 py-0.5 font-mono text-[10.5px] text-muted-foreground">
                            {candidate.projectKind}
                          </span>
                          <span className="rounded border border-border bg-muted/40 px-1.5 py-0.5 font-mono text-[10.5px] text-muted-foreground">
                            {candidate.kind}
                          </span>
                        </div>
                        <div className="truncate font-mono text-[11px] text-muted-foreground">
                          {candidate.realPath}
                        </div>
                      </div>

                      <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                        <Button
                          size="xs"
                          disabled={busyKey !== null}
                          onClick={() => void handleCandidateAction(candidate, "confirmed_project")}
                        >
                          <CheckIcon className="size-3.5" />
                          {t("Confirm Project", "确认为项目")}
                        </Button>
                        <Button
                          size="xs"
                          variant="outline"
                          disabled={busyKey !== null}
                          onClick={() => void handleCandidateAction(candidate, "confirmed_folder")}
                        >
                          <FolderIcon className="size-3.5" />
                          {t("Mark Folder", "标记为目录")}
                        </Button>
                        <Button
                          size="xs"
                          variant="ghost"
                          disabled={busyKey !== null}
                          onClick={() => void handleCandidateAction(candidate, "ignore")}
                        >
                          <XIcon className="size-3.5" />
                          {t("Ignore", "忽略")}
                        </Button>
                      </div>
                    </div>

                    {/* Hairline Confidence Meter */}
                    <div className="h-1 w-full overflow-hidden rounded-full bg-muted">
                      <div
                        className="h-full rounded-full bg-foreground"
                        style={{ width: `${Math.max(4, Math.min(100, pct))}%` }}
                      />
                    </div>

                    {/* Detection Evidence */}
                    <div className="space-y-1.5 border-t border-border pt-2.5">
                      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-muted-foreground">
                        <span>
                          {t(
                            `Detection evidence (${candidate.evidence.length})`,
                            `识别依据（${candidate.evidence.length}）`,
                          )}
                        </span>
                        <span className="font-mono">
                          {t("Derived tags", "自动标签")}:{" "}
                          {candidate.derivedTags.length > 0
                            ? candidate.derivedTags.join(", ")
                            : t("none", "无")}
                        </span>
                      </div>
                      <div className="grid gap-1 sm:grid-cols-2">
                        {candidate.evidence.map((ev) => (
                          <div
                            key={`${ev.signal}:${ev.sourcePath}:${ev.detail}`}
                            className="flex items-center justify-between gap-2 rounded-md border border-border/70 bg-card px-2.5 py-1 text-[11px]"
                          >
                            <div className="min-w-0 truncate">
                              <span className="font-mono font-medium text-foreground">
                                {ev.signal}
                              </span>
                              <span className="ml-1.5 text-muted-foreground">{ev.detail}</span>
                            </div>
                            <span className="shrink-0 font-mono tabular-nums text-muted-foreground">
                              +{ev.weight}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>

                    {/* Inline Confirm Overrides */}
                    <div className="grid gap-2.5 border-t border-border pt-2.5 sm:grid-cols-4">
                      <label className="space-y-1">
                        <span className="text-[11px] text-muted-foreground">
                          {t("Project Name", "项目名称")}
                        </span>
                        <Input
                          size="compact"
                          value={draft.name}
                          onChange={(e) => patchDraft(candidate, { name: e.target.value })}
                        />
                      </label>
                      <label className="space-y-1">
                        <span className="text-[11px] text-muted-foreground">
                          {t("User Tags (CSV)", "自定义标签（逗号分隔）")}
                        </span>
                        <Input
                          size="compact"
                          value={draft.userTags}
                          onChange={(e) => patchDraft(candidate, { userTags: e.target.value })}
                          placeholder="prod, tier-1"
                        />
                      </label>
                      <label className="space-y-1">
                        <span className="text-[11px] text-muted-foreground">
                          {t("Aliases (CSV)", "别名（逗号分隔）")}
                        </span>
                        <Input
                          size="compact"
                          value={draft.aliases}
                          onChange={(e) => patchDraft(candidate, { aliases: e.target.value })}
                          placeholder="web, portal"
                        />
                      </label>
                      <label className="space-y-1">
                        <span className="text-[11px] text-muted-foreground">
                          {t("Logo Ref", "图标引用")}
                        </span>
                        <Input
                          size="compact"
                          font="mono"
                          value={draft.userLogoRef}
                          onChange={(e) => patchDraft(candidate, { userLogoRef: e.target.value })}
                          placeholder={t("Optional path or ref", "可选图标路径或引用")}
                        />
                      </label>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      ) : (
        /* Two-Pane Split: Project List + Structured Inspector */
        <div className="grid workspace-card overflow-hidden bg-background lg:grid-cols-[minmax(0,22rem)_minmax(0,1fr)]">
          {/* Left Pane: High-Density Project List */}
          <section
            aria-label={t("Confirmed projects list", "已确认项目列表")}
            className="min-w-0 border-b border-border lg:border-r lg:border-b-0"
          >
            {filteredProjects.length === 0 ? (
              <div className="px-4 py-14 text-center text-xs text-muted-foreground">
                {t(
                  "No confirmed projects match the active filters.",
                  "没有符合当前筛选条件的项目。",
                )}
              </div>
            ) : (
              <div className="divide-y divide-border">
                {filteredProjects.map((project) => {
                  const selected = project.id === selectedProjectId;
                  const coreTags = selectCoreProjectTags(project, 3);
                  const totalUniqueTags = new Set(
                    [...project.userTags, ...project.derivedTags]
                      .map((t) => t.trim().toLowerCase())
                      .filter((t) => t && t !== "unknown"),
                  ).size;
                  const hiddenTagCount = Math.max(0, totalUniqueTags - coreTags.length);

                  return (
                    <button
                      key={project.id}
                      type="button"
                      onClick={() => setSelectedProjectId(project.id)}
                      className={`relative flex w-full cursor-pointer flex-col gap-1.5 px-3.5 py-2.5 text-left text-xs transition-colors ${
                        selected ? "bg-muted/55" : "hover:bg-muted/30"
                      }`}
                    >
                      {selected ? (
                        <span
                          aria-hidden
                          className="absolute inset-y-0 left-0 w-0.5 bg-foreground"
                        />
                      ) : null}

                      <div className="flex items-center justify-between gap-2">
                        <div className="flex min-w-0 items-center gap-2">
                          <BotvisProjectIcon project={project} className="size-4 shrink-0" />
                          <span
                            className={`size-1.5 shrink-0 rounded-full ${healthDotClass(project.healthStatus)}`}
                          />
                          <span className="truncate text-[13px] font-medium text-foreground">
                            {project.name}
                          </span>
                        </div>
                        <div className="flex shrink-0 items-center gap-1.5">
                          {project.status !== "active" ? (
                            <ProjectStatusBadge status={project.status} />
                          ) : null}
                          {project.kind && project.kind !== "unknown" ? (
                            <span className="font-mono text-[10.5px] text-muted-foreground">
                              {project.kind}
                            </span>
                          ) : null}
                        </div>
                      </div>

                      <div className="flex min-w-0 items-center justify-between gap-2 pl-6 font-mono text-[11px] text-muted-foreground">
                        <span className="min-w-0 flex-1 truncate">{project.realPath}</span>
                        {project.defaultBranch ? (
                          <span className="inline-flex shrink-0 items-center gap-1 text-[10.5px]">
                            <GitBranchIcon className="size-3 opacity-70" />
                            {project.defaultBranch}
                          </span>
                        ) : null}
                      </div>

                      {coreTags.length > 0 ? (
                        <div className="flex flex-wrap items-center gap-1 pl-6 pt-0.5">
                          {coreTags.map((tag) => (
                            <span
                              key={tag}
                              className="inline-flex items-center rounded border border-border/70 bg-muted/35 px-1.5 py-px font-mono text-[10.5px] text-muted-foreground"
                            >
                              {tag}
                            </span>
                          ))}
                          {hiddenTagCount > 0 ? (
                            <span className="font-mono text-[10.5px] tabular-nums text-muted-foreground">
                              +{hiddenTagCount}
                            </span>
                          ) : null}
                        </div>
                      ) : null}
                    </button>
                  );
                })}
              </div>
            )}
          </section>

          {/* Right Pane: Structured Project Inspector */}
          <section
            aria-label={t("Project inspector", "项目检查器")}
            className="min-w-0 bg-background text-xs"
          >
            {!projectDetail ? (
              <div className="px-6 py-16 text-center text-muted-foreground">
                {t(
                  "Select a confirmed project to inspect Git health, identity overrides, and linked tasks.",
                  "选择一个已确认项目，查看 Git 健康状态、元数据覆盖和关联任务。",
                )}
              </div>
            ) : (
              <div className="divide-y divide-border">
                {/* Section 1: Status & Health Summary */}
                <div className="space-y-3 p-4">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <BotvisProjectIcon
                          project={projectDetail.project}
                          className="size-5 shrink-0"
                        />
                        <span
                          className={`size-2 shrink-0 rounded-full ${healthDotClass(projectDetail.project.healthStatus)}`}
                        />
                        <h3 className="text-[15px] font-semibold tracking-tight text-foreground">
                          {projectDetail.project.name}
                        </h3>
                        <BotvisProjectTags project={projectDetail.project} maxTags={3} />
                        <HealthStatusBadge status={projectDetail.project.healthStatus} />
                        <ProjectStatusBadge status={projectDetail.project.status} />
                      </div>
                      <div className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1 font-mono text-[11px] text-muted-foreground">
                        <span className="max-w-full min-w-0 truncate">
                          {projectDetail.project.realPath}
                        </span>
                        {projectDetail.project.defaultBranch ? (
                          <span className="inline-flex items-center gap-1 text-foreground/80">
                            <GitBranchIcon className="size-3" />
                            {projectDetail.project.defaultBranch}
                          </span>
                        ) : null}
                        {projectDetail.project.lastSeenAt ? (
                          <span className="tabular-nums">
                            {t("Seen", "最近检测")}{" "}
                            {formatRelativeTime(projectDetail.project.lastSeenAt)}
                          </span>
                        ) : null}
                      </div>
                    </div>

                    <Button
                      size="xs"
                      variant="outline"
                      disabled={busyKey !== null}
                      onClick={() => void handleCheckProjectHealth()}
                    >
                      <ActivityIcon className="size-3.5" />
                      {busyKey === "health-check"
                        ? t("Checking Git...", "正在检查 Git...")
                        : t("Git Health Check", "Git 健康检查")}
                    </Button>
                  </div>

                  {projectDetail.project.status === "missing" ? (
                    <div className="rounded-md border border-warning/35 bg-warning/8 px-3 py-2 text-[11px] text-warning-foreground">
                      {t(
                        "Directory missing on disk. User tags, aliases, and task history remain preserved.",
                        "磁盘目录已缺失。您的自定义标签、别名与历史记录仍完整保留。",
                      )}
                    </div>
                  ) : null}

                  {projectDetail.healthObservations.length > 0 ? (
                    <div className="space-y-1.5 pt-1">
                      <div className="flex items-center justify-between text-[11px] font-medium text-muted-foreground">
                        <span>{t("Health Observations", "健康观测记录")}</span>
                        <span className="font-mono tabular-nums">
                          {projectDetail.healthObservations.length}
                        </span>
                      </div>
                      <div className="divide-y divide-border overflow-hidden rounded-md border border-border bg-card">
                        {projectDetail.healthObservations.slice(0, 4).map((obs) => (
                          <div
                            key={obs.id ?? `${obs.source}:${obs.observedAt}`}
                            className="flex items-center justify-between gap-2.5 px-2.5 py-1.5"
                          >
                            <div className="flex min-w-0 items-center gap-2">
                              <span
                                className={`size-1.5 shrink-0 rounded-full ${healthDotClass(obs.healthStatus)}`}
                              />
                              <span className="shrink-0 font-mono text-[10.5px] text-muted-foreground">
                                {obs.source}
                              </span>
                              <span className="truncate text-foreground">
                                {obs.summary ?? obs.lastError ?? t("Observed", "已观测")}
                              </span>
                            </div>
                            <span className="shrink-0 font-mono text-[10.5px] tabular-nums text-muted-foreground">
                              {formatShortTimestamp(obs.observedAt)}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  ) : null}
                </div>

                {/* Section 2: Editable Identity, Tags & Aliases */}
                <div className="space-y-3 p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h4 className="text-xs font-semibold text-foreground">
                        {t("Identity, Tags & Aliases", "名称、标签与别名")}
                      </h4>
                      <p className="text-[11px] text-muted-foreground">
                        {t(
                          "User overrides stay protected across rescans.",
                          "自定义覆盖字段在重新扫描时不会被覆盖。",
                        )}
                      </p>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <Button
                        size="xs"
                        variant="outline"
                        disabled={busyKey !== null}
                        onClick={() => void handleSaveProjectOverrides(true)}
                      >
                        <RotateCcwIcon className="size-3" />
                        {t("Reset Auto-Detection", "重置自动识别")}
                      </Button>
                      <Button
                        size="xs"
                        disabled={busyKey !== null}
                        onClick={() => void handleSaveProjectOverrides(false)}
                      >
                        {busyKey === "save-project"
                          ? t("Saving...", "保存中...")
                          : t("Save Changes", "保存更改")}
                      </Button>
                    </div>
                  </div>

                  {/* Separated User vs Auto Tags */}
                  <div className="grid gap-3 rounded-lg bg-muted/30 p-3 sm:grid-cols-2">
                    <div className="space-y-1.5">
                      <div className="text-[11px] font-medium text-foreground">
                        {t("User Tags (Protected)", "自定义标签（受保护）")}
                      </div>
                      <div className="flex flex-wrap gap-1">
                        {projectDetail.project.userTags.length > 0 ? (
                          projectDetail.project.userTags.map((tag) => (
                            <span
                              key={tag}
                              className="inline-flex items-center rounded border border-border bg-background px-1.5 py-0.5 font-mono text-[10.5px] text-foreground"
                            >
                              {tag}
                            </span>
                          ))
                        ) : (
                          <span className="text-[11px] text-muted-foreground">
                            {t("None", "无")}
                          </span>
                        )}
                      </div>
                    </div>
                    <div className="space-y-1.5 sm:border-l sm:border-border sm:pl-3">
                      <div className="text-[11px] font-medium text-muted-foreground">
                        {t("Derived Tags (Auto-detected)", "派生标签（自动识别）")}
                      </div>
                      <div className="flex flex-wrap gap-1">
                        {projectDetail.project.derivedTags.length > 0 ? (
                          projectDetail.project.derivedTags.map((tag) => (
                            <span
                              key={tag}
                              className="inline-flex items-center rounded border border-border/70 bg-muted/40 px-1.5 py-0.5 font-mono text-[10.5px] text-muted-foreground"
                            >
                              {tag}
                            </span>
                          ))
                        ) : (
                          <span className="text-[11px] text-muted-foreground">
                            {t("None", "无")}
                          </span>
                        )}
                      </div>
                    </div>
                  </div>

                  <div className="grid gap-2.5 sm:grid-cols-2">
                    <label className="space-y-1">
                      <span className="text-[11px] text-muted-foreground">
                        {t("Display Name", "显示名称")}
                      </span>
                      <Input
                        size="compact"
                        value={editName}
                        onChange={(e) => setEditName(e.target.value)}
                      />
                    </label>
                    <label className="space-y-1">
                      <span className="text-[11px] text-muted-foreground">
                        {t("User Tags (CSV)", "自定义标签（逗号分隔）")}
                      </span>
                      <Input
                        size="compact"
                        value={editUserTags}
                        onChange={(e) => setEditUserTags(e.target.value)}
                        placeholder="prod, frontend"
                      />
                    </label>
                    <label className="space-y-1">
                      <span className="text-[11px] text-muted-foreground">
                        {t("Aliases (CSV)", "别名（逗号分隔）")}
                      </span>
                      <Input
                        size="compact"
                        value={editAliases}
                        onChange={(e) => setEditAliases(e.target.value)}
                        placeholder="portal, app"
                      />
                    </label>
                    <label className="space-y-1">
                      <span className="text-[11px] text-muted-foreground">
                        {t("Logo Ref (overrides auto logo)", "图标引用（覆盖自动图标）")}
                      </span>
                      <Input
                        size="compact"
                        font="mono"
                        value={editUserLogoRef}
                        onChange={(e) => setEditUserLogoRef(e.target.value)}
                        placeholder={t("Optional path or ref", "可选图标路径或引用")}
                      />
                    </label>
                  </div>
                </div>

                {/* Section 3: Linked Tasks, Sessions & Worktrees */}
                <div className="space-y-3 p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <h4 className="text-xs font-semibold text-foreground">
                        {t("Linked Tasks, Sessions & Worktrees", "关联任务、会话与 Worktree")}
                      </h4>
                      <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
                        {filteredDetailTasks.length} {t("tasks", "任务")} ·{" "}
                        {filteredDetailSessions.length} {t("sessions", "会话")}
                      </span>
                    </div>
                    <div className="w-48">
                      <Input
                        size="compact"
                        type="search"
                        value={detailFilter}
                        onChange={(e) => setDetailFilter(e.target.value)}
                        placeholder={t("Filter sessions & tasks...", "筛选会话与任务...")}
                      />
                    </div>
                  </div>

                  {/* Git / Worktree Context Strip */}
                  {projectDetail.project.gitCommonDir ||
                  projectDetail.project.remoteUrl ||
                  projectDetail.project.workspaceRoot ? (
                    <div className="grid gap-1.5 rounded-md border border-border bg-card px-3 py-2 font-mono text-[11px] sm:grid-cols-2">
                      <div className="min-w-0 truncate">
                        <span className="text-muted-foreground">
                          {t("worktree root", "工作区根")}:{" "}
                        </span>
                        <span className="text-foreground">
                          {projectDetail.project.workspaceRoot}
                        </span>
                      </div>
                      {projectDetail.project.gitCommonDir ? (
                        <div className="min-w-0 truncate">
                          <span className="text-muted-foreground">git dir: </span>
                          <span className="text-foreground">
                            {projectDetail.project.gitCommonDir}
                          </span>
                        </div>
                      ) : null}
                      {projectDetail.project.remoteUrl ? (
                        <div className="min-w-0 truncate sm:col-span-2">
                          <span className="text-muted-foreground">remote: </span>
                          <span className="text-foreground">{projectDetail.project.remoteUrl}</span>
                        </div>
                      ) : null}
                    </div>
                  ) : null}

                  <div className="grid gap-3 md:grid-cols-2">
                    <div className="overflow-hidden rounded-md border border-border bg-card">
                      <div className="flex items-center justify-between border-b border-border px-3 py-1.5 text-[11px] font-medium text-muted-foreground">
                        <span>{t("Linked Tasks", "关联任务")}</span>
                        <span className="font-mono tabular-nums">{filteredDetailTasks.length}</span>
                      </div>
                      {filteredDetailTasks.length === 0 ? (
                        <div className="px-3 py-5 text-center text-[11px] text-muted-foreground">
                          {t("No tasks linked to this project.", "暂无关联到此项目的任务。")}
                        </div>
                      ) : (
                        <div className="divide-y divide-border bg-background">
                          {filteredDetailTasks.map((task) => (
                            <button
                              key={task.id}
                              type="button"
                              onClick={() => openBotvisTaskDrawer(task.id)}
                              className="flex w-full cursor-pointer items-center justify-between gap-2 px-3 py-2 text-left transition-colors hover:bg-muted/35"
                            >
                              <div className="min-w-0">
                                <div className="truncate font-medium text-foreground">
                                  {task.title}
                                </div>
                                <div className="font-mono text-[10.5px] text-muted-foreground">
                                  {task.id}
                                </div>
                              </div>
                              <TaskStatusBadge status={task.status} task={task} />
                            </button>
                          ))}
                        </div>
                      )}
                    </div>

                    <div className="overflow-hidden rounded-md border border-border bg-card">
                      <div className="flex items-center justify-between border-b border-border px-3 py-1.5 text-[11px] font-medium text-muted-foreground">
                        <span>{t("Project Sessions", "项目会话")}</span>
                        <span className="font-mono tabular-nums">
                          {filteredDetailSessions.length}
                        </span>
                      </div>
                      {filteredDetailSessions.length === 0 ? (
                        <div className="px-3 py-5 text-center text-[11px] text-muted-foreground">
                          {t("No project sessions recorded.", "暂无项目会话记录。")}
                        </div>
                      ) : (
                        <div className="divide-y divide-border bg-background">
                          {filteredDetailSessions.map((session) => (
                            <div
                              key={session.id}
                              className="flex items-center justify-between gap-2 px-3 py-2"
                            >
                              <div className="min-w-0">
                                <div className="truncate font-medium text-foreground">
                                  {session.title}
                                </div>
                                <div className="font-mono text-[10.5px] text-muted-foreground">
                                  {session.botId ?? session.scope}
                                </div>
                              </div>
                              <span className="shrink-0 font-mono text-[10.5px] tabular-nums text-muted-foreground">
                                {formatRelativeTime(session.updatedAt)}
                              </span>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              </div>
            )}
          </section>
        </div>
      )}
    </div>
  );

  if (embedded) return body;

  return (
    <BotvisShell
      section="portfolio"
      title={t("Projects & Discovery", "项目与发现")}
      actions={headerActions}
    >
      {body}
    </BotvisShell>
  );
}

export default function BotvisPortfolioView() {
  return <BotvisPortfolioContent embedded={false} />;
}
