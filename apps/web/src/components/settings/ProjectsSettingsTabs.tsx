import { useNavigate } from "@tanstack/react-router";
import { useMessages } from "gt-react";
import { FolderTreeIcon, GitBranchIcon, PanelsTopLeftIcon, type LucideIcon } from "lucide-react";

import { cn } from "../../lib/utils";
import { SETTINGS_NAV_LABELS, SETTINGS_SECTION_LABELS, type SettingsPath } from "./settingsSearch";

export type ProjectsSettingsTabPath =
  | "/settings/projects"
  | "/settings/worktrees"
  | "/settings/source-control";

const PROJECTS_SETTINGS_TABS: ReadonlyArray<{
  readonly to: ProjectsSettingsTabPath;
  readonly icon: LucideIcon;
}> = [
  { to: "/settings/projects", icon: PanelsTopLeftIcon },
  { to: "/settings/worktrees", icon: FolderTreeIcon },
  { to: "/settings/source-control", icon: GitBranchIcon },
];

export function isProjectsSettingsTabPath(pathname: string): pathname is ProjectsSettingsTabPath {
  const normalized = pathname.replace(/\/+$/, "") || "/";
  return (
    normalized === "/settings/projects" ||
    normalized === "/settings/worktrees" ||
    normalized === "/settings/source-control"
  );
}

export function ProjectsSettingsTabs({ pathname }: { readonly pathname: string }) {
  const m = useMessages();
  const navigate = useNavigate();
  const normalizedPathname = pathname.replace(/\/+$/, "") || "/";

  return (
    <nav
      aria-label={m(SETTINGS_SECTION_LABELS["/settings/projects"])}
      className="flex shrink-0 items-center gap-1 overflow-x-auto border-b border-border/60 px-5"
    >
      {PROJECTS_SETTINGS_TABS.map(({ to, icon: Icon }) => {
        const isActive = normalizedPathname === to;
        const sectionKey: SettingsPath = to;
        return (
          <button
            key={to}
            type="button"
            data-track={`settings.projects.tab.${to.slice("/settings/".length)}`}
            aria-current={isActive ? "page" : undefined}
            onClick={() => {
              if (isActive) return;
              void navigate({
                to,
                hash: "",
                replace: true,
                hashScrollIntoView: false,
              });
            }}
            className={cn(
              "relative inline-flex h-10 shrink-0 cursor-pointer items-center gap-1.5 px-2.5 text-sm font-medium whitespace-nowrap transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
              isActive
                ? "text-foreground after:absolute after:inset-x-1 after:bottom-0 after:h-0.5 after:rounded-full after:bg-foreground"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            <Icon className="size-3.5 shrink-0" aria-hidden />
            <span>{m(SETTINGS_NAV_LABELS[sectionKey])}</span>
          </button>
        );
      })}
    </nav>
  );
}
