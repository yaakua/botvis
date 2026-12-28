import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentId } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { useGT } from "gt-react";
import {
  FolderCogIcon,
  FolderIcon,
  MessagesSquareIcon,
  PlusIcon,
  SquarePenIcon,
} from "lucide-react";
import { useRouter } from "@tanstack/react-router";
import type { MouseEvent as ReactMouseEvent, ReactNode } from "react";

import { SidebarCompactNewThread } from "../adaptiveSidebar/adaptiveSidebar";
import { SlidingTabIndicator } from "../components/ui/motion";
import { SidebarMenu, useSidebar } from "../components/ui/sidebar";
import { useLocalStorage } from "../hooks/useLocalStorage";
import { useNewThreadHandler } from "../hooks/useHandleNewThread";
import { sidebarComputerScratchTarget } from "../sidebarComputers/sidebarComputerSelection";
import { useScratchProject } from "../hooks/useScratchProject";
import { productSurface } from "../product/productFlags";
import type { SidebarProjectSnapshot } from "../sidebarProjectGrouping";
import { usePrimaryEnvironmentId } from "../state/environments";
import { cn } from "../lib/utils";
import {
  SIDEBAR_AFTER_SEARCH_GAP,
  SIDEBAR_MENU_SCOPE,
  SIDEBAR_ROW_HEIGHT,
  SIDEBAR_ROW_INSET_END,
} from "../sidebarMetrics/sidebarMetrics";
import type { SidebarThreadListMode } from "../sidebarThreadsFilter/sidebarThreadFilter.logic";
import { SidebarEmptyRow } from "./SidebarEmptyRow";
import { SidebarSectionHeader, SidebarSectionHeaderAction } from "./SidebarSectionHeader";
import { useIsScratchProjectGroup } from "./sidebarProjectIcons";

export const SIDEBAR_THREADS_OPEN_STORAGE_KEY = "upcomputer:sidebar-threads-open";

export const useSidebarThreadsOpen = () =>
  useLocalStorage(SIDEBAR_THREADS_OPEN_STORAGE_KEY, true, Schema.Boolean);

const SIDEBAR_PINNED_OPEN_STORAGE_KEY = "upcomputer:sidebar-pinned-open";

/** Whether the Pinned section above Threads is open. */
export const useSidebarPinnedOpen = () =>
  useLocalStorage(SIDEBAR_PINNED_OPEN_STORAGE_KEY, true, Schema.Boolean);

/**
 * The header of the Pinned section. It sits in upstream's thread list, above
 * the Threads header, so threads drag between the two to pin and unpin.
 */
export function SidebarPinnedSectionHeader() {
  const gt = useGT();
  const [open, setOpen] = useSidebarPinnedOpen();
  return (
    <SidebarSectionHeader
      title={gt("Pinned", { $context: "sidebar section of pinned threads" })}
      open={open}
      onToggle={() => setOpen(!open)}
      testId="sidebar-pinned-toggle"
    />
  );
}

/**
 * Whether upstream's thread list shows: false only while the UpComputer
 * Threads section (surface `sidebarProjects`) is collapsed.
 */
export function useSidebarThreadListShown(): boolean {
  const [open] = useSidebarThreadsOpen();
  return productSurface("sidebarProjects") === "upstream" || open;
}

/**
 * Under the `sidebarProjects` surface, New thread (the Threads pencil and
 * `chat.new`) opens an empty chat without a project, as V1 did; the project is
 * picked inside the chat. It uses upstream's "No project" path, the scratch
 * project. The boring sidebar keeps upstream's New thread.
 */
export function newThreadStartsWithoutProject(boringSidebarEnabled: boolean): boolean {
  return !boringSidebarEnabled && productSurface("sidebarProjects") === "upcomputer";
}

/** Upstream's new thread action, and where the open thread or draft is. */
interface NewThreadProps {
  /** Upstream's new thread action, for Shift+click and when no environment offers a chat without a project. */
  readonly onNewThread: (event?: ReactMouseEvent) => void;
  /** The environment of the open thread or draft, if any. */
  readonly currentEnvironmentId: EnvironmentId | null;
}

/** The Threads header's New thread: a chat without a project, where one can start. */
function useNewThreadWithoutProject({ onNewThread, currentEnvironmentId }: NewThreadProps) {
  const { isMobile, setOpenMobile } = useSidebar();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const scratch = useScratchProject();
  // The same target as the command palette's "No project" item.
  const scratchTarget = scratch.scratchEnvironmentId(currentEnvironmentId ?? primaryEnvironmentId);
  const start = (event?: ReactMouseEvent) => {
    // The computer the sidebar shows, if it offers a chat without a project.
    const target = sidebarComputerScratchTarget(
      scratch,
      currentEnvironmentId ?? primaryEnvironmentId,
    );
    // Shift+click runs upstream's plain click: the "New thread in..." picker
    // with several projects, the one project otherwise.
    if (event?.shiftKey || target === null) {
      onNewThread();
      return;
    }
    if (isMobile) setOpenMobile(false);
    void scratch.startScratchThread(target);
  };
  return { start, available: scratchTarget !== null };
}

/** Standalone New thread icon button sharing the Threads header's scratch-first behavior. */
export function SidebarThreadsNewThreadButton(
  props: NewThreadProps & {
    readonly newThreadDisabled: boolean;
    readonly newThreadShortcutLabel: string | null | undefined;
    readonly className?: string;
  },
) {
  const { newThreadDisabled, newThreadShortcutLabel, className } = props;
  const gt = useGT();
  const newThread = useNewThreadWithoutProject(props);
  const newThreadTooltip = newThreadShortcutLabel
    ? gt("New thread: start a conversation ({shortcut})", { shortcut: newThreadShortcutLabel })
    : gt("New thread: start a conversation");
  const newThreadShown = !(newThreadDisabled && !newThread.available);
  if (!newThreadShown) return null;
  return (
    <SidebarSectionHeaderAction
      label={gt("New thread")}
      track="sidebar.new_thread"
      tooltip={newThreadTooltip}
      {...(className ? { className } : {})}
      onClick={newThread.start}
    >
      <SquarePenIcon />
    </SidebarSectionHeaderAction>
  );
}

/**
 * The header of the sidebar's Threads section, over upstream's thread list. It
 * collapses the list (see `useSidebarThreadListShown`) and carries New thread.
 * The full sidebar draws it in the list, below Pinned; the icon column, which
 * leaves the list out, keeps only its New thread, under the nav rows.
 */
export function SidebarThreadsSectionHeader(
  props: NewThreadProps & {
    /** Upstream's disabled state (no projects); a chat without a project needs none. */
    readonly newThreadDisabled: boolean;
    readonly newThreadShortcutLabel: string | null | undefined;
    readonly placement: "list" | "compact-only";
    readonly isProjectsView?: boolean;
    readonly listMode?: SidebarThreadListMode;
    readonly onChangeListMode?: (mode: SidebarThreadListMode) => void;
    readonly onAddProject?: () => void;
  },
) {
  const {
    newThreadDisabled,
    newThreadShortcutLabel,
    placement,
    isProjectsView,
    listMode = "projects",
    onChangeListMode,
    onAddProject,
  } = props;
  const gt = useGT();
  const router = useRouter();
  const { isMobile, setOpenMobile } = useSidebar();
  const [open, setOpen] = useSidebarThreadsOpen();
  const newThread = useNewThreadWithoutProject(props);
  const newThreadTooltip = newThreadShortcutLabel
    ? gt("New thread: start a conversation ({shortcut})", { shortcut: newThreadShortcutLabel })
    : gt("New thread: start a conversation");
  const newThreadShown = !(newThreadDisabled && !newThread.available);
  const showProjectActions = isProjectsView && listMode === "projects";
  const headerActions = (
    <>
      {showProjectActions ? (
        <>
          <SidebarSectionHeaderAction
            label={gt("Manage projects")}
            tooltip={gt("Manage projects: view, scan, import, or delete")}
            track="sidebar.manage_projects"
            onClick={() => {
              if (isMobile) setOpenMobile(false);
              void router.navigate({
                to: "/settings/projects",
                search: { project: undefined, machine: undefined, checkout: undefined },
              });
            }}
          >
            <FolderCogIcon />
          </SidebarSectionHeaderAction>
          {onAddProject ? (
            <SidebarSectionHeaderAction
              label={gt("Add project")}
              tooltip={gt("Add project: open folder, scan root directory, or clone")}
              track="sidebar.add_project"
              onClick={onAddProject}
            >
              <PlusIcon />
            </SidebarSectionHeaderAction>
          ) : null}
        </>
      ) : null}
      <SidebarThreadsNewThreadButton
        onNewThread={props.onNewThread}
        currentEnvironmentId={props.currentEnvironmentId}
        newThreadDisabled={newThreadDisabled}
        newThreadShortcutLabel={newThreadShortcutLabel}
      />
    </>
  );
  const header =
    isProjectsView && onChangeListMode ? (
      <div
        data-sidebar-section-header=""
        data-open="true"
        className={cn(
          "group/sidebar-section-header flex items-center justify-between gap-1.5 pl-1.5",
          SIDEBAR_ROW_HEIGHT,
          SIDEBAR_ROW_INSET_END,
        )}
      >
        <div
          role="tablist"
          aria-label={gt("Switch sidebar list view")}
          data-testid="sidebar-list-mode-toggle"
          className="relative isolate inline-flex h-6 shrink-0 items-center gap-0.5 rounded-full border border-sidebar-border/80 bg-sidebar-row-hover/40 p-0.5"
        >
          <SlidingTabIndicator variant="compact" />
          <button
            type="button"
            role="tab"
            aria-selected={listMode === "sessions"}
            data-testid="sidebar-list-mode-sessions"
            data-track="sidebar.list_mode.sessions"
            onClick={() => onChangeListMode("sessions")}
            className={cn(
              "relative z-1 inline-flex h-full cursor-pointer items-center gap-1 rounded-full px-2 text-2xs whitespace-nowrap transition-colors outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
              listMode === "sessions"
                ? "bg-background font-medium text-sidebar-foreground shadow-2xs in-[[data-sliding-indicator-ready]]:bg-transparent in-[[data-sliding-indicator-ready]]:shadow-none"
                : "text-sidebar-muted-foreground hover:text-sidebar-foreground",
            )}
          >
            <MessagesSquareIcon aria-hidden className="size-3 shrink-0" />
            <span>{gt("Sessions")}</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={listMode === "projects"}
            data-testid="sidebar-list-mode-projects"
            data-track="sidebar.list_mode.projects"
            onClick={() => onChangeListMode("projects")}
            className={cn(
              "relative z-1 inline-flex h-full cursor-pointer items-center gap-1 rounded-full px-2 text-2xs whitespace-nowrap transition-colors outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
              listMode === "projects"
                ? "bg-background font-medium text-sidebar-foreground shadow-2xs in-[[data-sliding-indicator-ready]]:bg-transparent in-[[data-sliding-indicator-ready]]:shadow-none"
                : "text-sidebar-muted-foreground hover:text-sidebar-foreground",
            )}
          >
            <FolderIcon aria-hidden className="size-3 shrink-0" />
            <span>{gt("Projects")}</span>
          </button>
        </div>
        <div className="flex shrink-0 items-center gap-0.5">{headerActions}</div>
      </div>
    ) : (
      <SidebarSectionHeader
        title={isProjectsView ? gt("Projects") : gt("Threads")}
        open={open}
        onToggle={() => setOpen(!open)}
        testId="sidebar-threads-toggle"
        action={headerActions}
      />
    );
  if (placement === "list") return header;
  return (
    <div data-sidebar-threads-section="" className={cn("hidden", SIDEBAR_AFTER_SEARCH_GAP)}>
      {newThreadShown ? (
        <SidebarCompactNewThread tooltip={newThreadTooltip} onClick={newThread.start} />
      ) : null}
    </div>
  );
}

/**
 * Upstream's empty thread list. Under the `sidebarProjects` surface, with the
 * workspace loaded, it is one row like an empty section's: New thread in the
 * filter's project, or where the header's New thread starts one. Otherwise it
 * is upstream's own notice, `children`.
 */
export function SidebarThreadListEmpty(
  props: NewThreadProps & {
    /** The sidebar waits for an environment; upstream's notice says so. */
    readonly waiting: boolean;
    readonly scopedProjectGroups: ReadonlyArray<SidebarProjectSnapshot>;
    readonly children: ReactNode;
  },
) {
  if (props.waiting || productSurface("sidebarProjects") !== "upcomputer") {
    return (
      <div className="flex flex-col items-center gap-2 px-2 py-6 text-center text-xs text-muted-foreground/60">
        {props.children}
      </div>
    );
  }
  return <NewThreadRow {...props} />;
}

function NewThreadRow(
  props: NewThreadProps & { readonly scopedProjectGroups: ReadonlyArray<SidebarProjectSnapshot> },
) {
  const gt = useGT();
  const { isMobile, setOpenMobile } = useSidebar();
  const handleNewThread = useNewThreadHandler();
  const isScratch = useIsScratchProjectGroup();
  const withoutProject = useNewThreadWithoutProject(props);
  // Several selected projects start it in the first, so it stays in the filtered list.
  const project = props.scopedProjectGroups[0];
  const named = props.scopedProjectGroups.length === 1 && project && !isScratch(project);
  return (
    <div className={SIDEBAR_MENU_SCOPE}>
      <SidebarMenu>
        <SidebarEmptyRow
          label={
            named
              ? gt("New thread in {project}", { project: project.displayName })
              : gt("New thread")
          }
          onClick={() => {
            if (!project) return withoutProject.start();
            if (isMobile) setOpenMobile(false);
            void handleNewThread(scopeProjectRef(project.environmentId, project.id));
          }}
        />
      </SidebarMenu>
    </div>
  );
}
