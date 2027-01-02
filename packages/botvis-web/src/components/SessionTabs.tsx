import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { sessionTabs, type SessionTab } from "@t3tools/client-runtime/state/session-tabs";
import { useNavigate } from "@tanstack/react-router";
import { XIcon } from "lucide-react";
import { useProject } from "~/state/entities";
import { ProjectFavicon } from "~/components/ProjectFavicon";
import { ProjectMonogram } from "~/components/ProjectMonogram";
import { deriveProjectIdentity } from "~/projectIdentity";
import { BotvisBotAvatar } from "./BotvisBotAvatar.tsx";
import { useGT } from "gt-react";
import {
  useEffect,
  useEffectEvent,
  useMemo,
  useLayoutEffect,
  useRef,
  useSyncExternalStore,
} from "react";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import {
  WorkspaceBreadcrumb,
  WorkspaceBreadcrumbItem,
  WorkspaceBreadcrumbSeparator,
  WorkspaceBreadcrumbText,
} from "~/components/WorkspaceBreadcrumb";
import { openSessionWindow } from "~/lib/openSessionWindow";
import { readLocalApi } from "~/localApi";
import { DraftId } from "~/composerDraftStore";
import { useThreadRouteTarget } from "~/hooks/useThreadRouteTarget";
import {
  readResolvedActiveHostEnvironmentId,
  setActiveHostEnvironmentId,
} from "~/state/activeHost";
import { clearSessionNavStack } from "~/state/sessionNavStack";
import { buildThreadRouteParams } from "~/threadRoutes";
import type { ExperimentalWebChatTopBannerProps } from "~/product/WebFeature";
import {
  resetBotvisForEnvironmentSwitch,
  selectBotvisBot,
  selectBotvisConversation,
  setBotvisDraftConversation,
} from "../context/BotvisContext.tsx";
import { isCommandPaletteOpen } from "~/commandPaletteBus";
import { isTerminalFocused } from "~/lib/terminalFocus";
import { isModelPickerOpen } from "~/modelPickerVisibility";
import {
  matchesCloseConversationShortcut,
  resolveHorizontalWheelDelta,
} from "./BotConversationTabBar.logic.ts";

export function canCloseSessionWithShortcut(event: KeyboardEvent) {
  return !(
    event.defaultPrevented ||
    event.isComposing ||
    event.keyCode === 229 ||
    !matchesCloseConversationShortcut(event, navigator.platform) ||
    isCommandPaletteOpen() ||
    isModelPickerOpen() ||
    isTerminalFocused() ||
    (event.target instanceof HTMLElement && event.target.closest("[data-keybinding-capture]")) ||
    document.querySelector('[data-slot="dialog-popup"][data-open], [aria-modal="true"]') !== null
  );
}

export function selectBotSession(
  tab: Pick<Extract<SessionTab, { kind: "bot" }>, "botId" | "environmentId" | "conversationId">,
) {
  if (readResolvedActiveHostEnvironmentId() !== tab.environmentId) {
    setActiveHostEnvironmentId(tab.environmentId);
  }
  resetBotvisForEnvironmentSwitch(tab.environmentId);
  selectBotvisBot(tab.botId);
  setBotvisDraftConversation(tab.botId, tab.conversationId === null);
  if (tab.conversationId) selectBotvisConversation(tab.botId, tab.conversationId);
}

export function useSessionTabs(current: SessionTab | null) {
  const navigate = useNavigate();
  const tabs = useSyncExternalStore(sessionTabs.subscribe, sessionTabs.getSnapshot);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- register the resolved route, including history and external links
  useLayoutEffect(() => {
    if (current) sessionTabs.visit(current);
  }, [current]);

  const open = (tab: SessionTab) => {
    clearSessionNavStack();
    if (tab.kind === "bot") {
      selectBotSession(tab);
      void navigate({ to: "/$", params: { _splat: "botvis" } });
    } else if (tab.draftId) {
      void navigate({ to: "/draft/$draftId", params: { draftId: DraftId.make(tab.draftId) } });
    } else {
      void navigate({ to: "/$environmentId/$threadId", params: buildThreadRouteParams(tab) });
    }
  };
  const close = (tab: SessionTab) => {
    if (!current) return;
    const next = sessionTabs.close(tab, current);
    if (next) open(next);
  };
  const canCloseProject = current?.kind === "project" && tabs.length > 1;
  const closeProject = useEffectEvent((event: KeyboardEvent) => {
    if (!current || !canCloseProject || !canCloseSessionWithShortcut(event)) return;
    event.preventDefault();
    event.stopPropagation();
    if (!event.repeat) close(current);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- listen after the terminal and right panel have handled their shortcuts
  useEffect(() => {
    if (!canCloseProject) return;
    const onKeyDown = (event: KeyboardEvent) => closeProject(event);
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [canCloseProject]);

  if (
    !current ||
    !tabs.some(
      (tab) =>
        tab.kind === "project" ||
        current.kind !== "bot" ||
        tab.botId !== current.botId ||
        tab.environmentId !== current.environmentId,
    ) ||
    tabs.length < 2
  )
    return null;
  return {
    closeCurrent: () => close(current),
    strip: <SessionTabStrip tabs={tabs} current={current} onOpen={open} onClose={close} />,
  };
}

export function BotSessionTitle({ owner, title }: { owner: string; title: string }) {
  const gt = useGT();
  return (
    <WorkspaceBreadcrumb ariaLabel={gt("Thread breadcrumb")} className="flex-1 overflow-hidden">
      <WorkspaceBreadcrumbItem className="max-w-[40%]">
        <WorkspaceBreadcrumbText title={owner}>{owner}</WorkspaceBreadcrumbText>
      </WorkspaceBreadcrumbItem>
      <WorkspaceBreadcrumbSeparator>
        <WorkspaceBreadcrumbText>/</WorkspaceBreadcrumbText>
      </WorkspaceBreadcrumbSeparator>
      <WorkspaceBreadcrumbItem current className="flex-1">
        <WorkspaceBreadcrumbText title={title}>{title}</WorkspaceBreadcrumbText>
      </WorkspaceBreadcrumbItem>
    </WorkspaceBreadcrumb>
  );
}

export function ProjectSessionTabs(props: ExperimentalWebChatTopBannerProps) {
  const route = useThreadRouteTarget();
  const gt = useGT();
  const draftId = route?.kind === "draft" ? route.draftId : null;
  const enabled = route !== null;
  const current = useMemo(
    (): SessionTab | null =>
      enabled
        ? {
            environmentId: props.environmentId,
            threadId: props.threadId,
            kind: "project",
            draftId,
            ownerProjectId: props.projectId,
            owner: props.projectName ?? "",
            title: props.threadTitle?.trim() || gt("New Chat"),
          }
        : null,
    [
      enabled,
      draftId,
      props.environmentId,
      props.threadId,
      props.projectId,
      props.projectName,
      props.threadTitle,
      gt,
    ],
  );
  const tabs = useSessionTabs(current);
  return tabs ? (
    <div className="flex min-w-0 shrink-0 items-center border-b border-border/60 px-2 py-1">
      {tabs.strip}
    </div>
  ) : null;
}

function SessionTabIcon({ tab }: { tab: SessionTab }) {
  const project = useProject(
    tab.kind === "project" && tab.ownerProjectId
      ? { environmentId: tab.environmentId, projectId: tab.ownerProjectId }
      : null,
  );
  if (tab.kind === "bot") {
    return (
      <BotvisBotAvatar
        avatar={tab.avatar}
        botId={tab.botId}
        state="idle"
        size={16}
        className="shrink-0"
        decorative
      />
    );
  }
  if (project) return <ProjectFavicon project={project} className="size-4" />;
  const identity = deriveProjectIdentity(tab.owner || tab.title);
  return <ProjectMonogram text={identity.monogram} color={identity.color} />;
}

function SessionTabStrip({
  tabs,
  current,
  onOpen,
  onClose,
}: {
  readonly tabs: readonly SessionTab[];
  readonly current: SessionTab;
  readonly onOpen: (tab: SessionTab) => void;
  readonly onClose: (tab: SessionTab) => void;
}) {
  const gt = useGT();
  const viewport = useRef<HTMLDivElement>(null);
  const activeKey = scopedThreadKey(current);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keep the active tab visible in the horizontal viewport
  useLayoutEffect(() => {
    const element = viewport.current;
    if (!element || !tabs.some((tab) => scopedThreadKey(tab) === activeKey)) return;
    const reveal = () =>
      element
        .querySelector<HTMLElement>('[aria-current="page"]')
        ?.scrollIntoView({ block: "nearest", inline: "nearest" });
    reveal();
    const observer = new ResizeObserver(reveal);
    observer.observe(element);
    const scroll = (event: WheelEvent) => {
      if (element.scrollWidth <= element.clientWidth) return;
      const delta = resolveHorizontalWheelDelta(event);
      if (!delta) return;
      event.preventDefault();
      element.scrollLeft += delta;
    };
    element.addEventListener("wheel", scroll, { passive: false });
    return () => {
      observer.disconnect();
      element.removeEventListener("wheel", scroll);
    };
  }, [activeKey, tabs]);
  return (
    <div
      ref={viewport}
      role="navigation"
      aria-label={gt("Sessions")}
      className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto overscroll-x-contain [scrollbar-width:none] [&::-webkit-scrollbar]:hidden [-webkit-app-region:no-drag]"
    >
      {tabs.map((tab) => {
        const key = scopedThreadKey(tab);
        const active = activeKey === key;
        const owner = tab.owner !== tab.title ? tab.owner : "";
        const label = owner ? owner + " · " + tab.title : tab.title;
        return (
          <div
            key={key}
            onContextMenu={async (event) => {
              event.preventDefault();
              event.stopPropagation();
              const action = await readLocalApi()?.contextMenu.show(
                [
                  { id: "open-window", label: gt("Open in new window") },
                  { id: "close", label: gt("Close") },
                ],
                { x: event.clientX, y: event.clientY },
                "mouse",
              );
              if (action === "open-window") await openSessionWindow(tab);
              if (action === "close") onClose(tab);
            }}
            onAuxClick={(event) => {
              if (event.button === 1) onClose(tab);
            }}
            className={`relative inline-flex h-7 max-w-60 shrink-0 items-center rounded-md border text-xs pointer-coarse:h-11 ${active ? "border-border/80 bg-accent font-medium text-foreground after:absolute after:inset-x-2 after:bottom-0 after:h-0.5 after:rounded-full after:bg-primary" : "border-transparent bg-muted/35 text-muted-foreground hover:bg-accent/60 hover:text-foreground"}`}
          >
            <Tooltip>
              <TooltipTrigger
                render={
                  <button
                    type="button"
                    aria-label={label}
                    aria-current={active ? "page" : undefined}
                    onClick={() => {
                      if (!active) onOpen(tab);
                    }}
                    className="inline-flex h-full min-w-0 items-center gap-1.5 pl-2.5 pr-1"
                  />
                }
              >
                <SessionTabIcon tab={tab} />
                {owner ? (
                  <span className="max-w-20 shrink-0 truncate text-muted-foreground">
                    {owner} ·
                  </span>
                ) : null}
                <span className="truncate">{tab.title}</span>
              </TooltipTrigger>
              <TooltipPopup side="bottom">{label}</TooltipPopup>
            </Tooltip>
            <button
              type="button"
              aria-label={gt("Close tab {title}", { title: label })}
              onClick={() => onClose(tab)}
              className="mr-0.5 inline-flex size-6 shrink-0 items-center justify-center rounded-sm text-muted-foreground hover:bg-foreground/10 hover:text-foreground pointer-coarse:size-11"
            >
              <XIcon className="size-3.5" />
            </button>
          </div>
        );
      })}
    </div>
  );
}
