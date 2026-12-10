import type { EnvironmentId } from "@t3tools/contracts";
import { useSyncExternalStore } from "react";

import type {
  BotRosterItem,
  BotSidebarLayout,
  BotSidebarPreferences,
  Conversation,
  ProjectInstance,
  Schedule,
  ScheduleOccurrence,
} from "./types";

export const DEMO_BOTVIS_ENVIRONMENT_ID = "botvis-demo-workspace" as EnvironmentId;
export const DEMO_BOTVIS_ENVIRONMENT_LABEL = "Demo Workspace (Offline)";

export interface DemoChatMessage {
  readonly id: string;
  readonly role: "user" | "assistant";
  readonly text: string;
  readonly timestamp: string;
  readonly badge?: string;
}

let demoModeEnabled = false;
let demoChatBotId: string | null = null;
const demoListeners = new Set<() => void>();

function notifyDemoListeners(): void {
  for (const listener of demoListeners) {
    listener();
  }
}

export function setDemoChatBotId(botId: string | null): void {
  if (demoChatBotId === botId) return;
  demoChatBotId = botId;
  notifyDemoListeners();
}

export function useDemoChatBotId(): string | null {
  return useSyncExternalStore(
    subscribeBotvisDemoMode,
    () => demoChatBotId,
    () => demoChatBotId,
  );
}

export function isBotvisDemoModeEnabled(): boolean {
  return demoModeEnabled;
}

export function isBotvisDemoEnvironmentId(
  environmentId: EnvironmentId | string | null | undefined,
): boolean {
  return environmentId === DEMO_BOTVIS_ENVIRONMENT_ID;
}

export function enableBotvisDemoMode(): void {
  if (demoModeEnabled) return;
  demoModeEnabled = true;
  notifyDemoListeners();
}

export function disableBotvisDemoMode(): void {
  if (!demoModeEnabled) return;
  demoModeEnabled = false;
  notifyDemoListeners();
}

export function subscribeBotvisDemoMode(listener: () => void): () => void {
  demoListeners.add(listener);
  return () => {
    demoListeners.delete(listener);
  };
}

export function useBotvisDemoMode(): boolean {
  return useSyncExternalStore(
    subscribeBotvisDemoMode,
    () => demoModeEnabled,
    () => demoModeEnabled,
  );
}

const NOW_ISO = new Date().toISOString();
const MINUS_4M = new Date(Date.now() - 4 * 60_000).toISOString();
const MINUS_18M = new Date(Date.now() - 18 * 60_000).toISOString();
const MINUS_2H = new Date(Date.now() - 2 * 3600_000).toISOString();
const MINUS_6H = new Date(Date.now() - 6 * 3600_000).toISOString();
const PLUS_3H = new Date(Date.now() + 3 * 3600_000).toISOString();
const PLUS_14H = new Date(Date.now() + 14 * 3600_000).toISOString();

const DEMO_BOTS_INITIAL: BotRosterItem[] = [
  {
    id: "demo-bot-botvis",
    name: "Botvis",
    enabled: true,
    description:
      "Primary portfolio orchestrator. Coordinates cross-repo tasks, memory updates, and dynamic sub-executors.",
    customRoleLabel: "Orchestrator",
    role: "supervisor",
    projectScope: { mode: "all" },
    defaultProvider: "claude-code",
    defaultModel: "claude-sonnet-4-6",
    permissionMode: "approval_required",
    tags: ["portfolio", "triage", "architecture"],
    unread: 1,
    needsAction: 0,
    approvals: 0,
    running: 1,
    waiting: 0,
    lastRunStatus: "running",
    lastMessagePreview:
      "Dispatched @botvis-mobile iOS preflight and verified zero tracking in PrivacyInfo.xcprivacy.",
    lastMessageAt: MINUS_4M,
    lastCompletedAt: MINUS_4M,
    lastReadAt: null,
    hasUnreadCompletion: true,
    createdAt: MINUS_6H,
    updatedAt: MINUS_4M,
  },
  {
    id: "demo-bot-release",
    name: "Release Ops",
    enabled: true,
    description:
      "Handles Xcode archives, signing audits, changelogs, and release checklists across desktop & mobile.",
    customRoleLabel: "Release",
    role: "domain",
    projectScope: { mode: "explicit", projectIds: ["demo-proj-core", "demo-proj-mobile"] },
    defaultProvider: "codex",
    defaultModel: "gpt-5-codex",
    permissionMode: "approval_required",
    tags: ["ios", "ci", "release"],
    unread: 1,
    needsAction: 1,
    approvals: 1,
    running: 0,
    waiting: 0,
    lastRunStatus: "completed",
    lastMessagePreview:
      "v1.0.0 release checklist ready: 5/5 checks green. Awaiting approval to tag build.",
    lastMessageAt: MINUS_18M,
    lastCompletedAt: MINUS_18M,
    lastReadAt: null,
    hasUnreadCompletion: true,
    createdAt: MINUS_6H,
    updatedAt: MINUS_18M,
  },
  {
    id: "demo-bot-frontend",
    name: "Frontend Craft",
    enabled: true,
    description:
      "UI polish, iPad split-view responsiveness, design tokens, and interaction audits.",
    customRoleLabel: "UI & Design",
    role: "worker",
    projectScope: { mode: "filter", tags: ["ui", "mobile", "web"] },
    defaultProvider: "claude-code",
    defaultModel: "claude-sonnet-4-6",
    permissionMode: "workspace_write",
    tags: ["react-native", "swiftui", "tokens"],
    unread: 0,
    needsAction: 0,
    approvals: 0,
    running: 0,
    waiting: 1,
    lastRunStatus: "waiting",
    lastMessagePreview:
      "Verified adaptive sidebar layout on iPad 13-inch and compact bottom dock on iPhone.",
    lastMessageAt: MINUS_2H,
    lastCompletedAt: MINUS_2H,
    lastReadAt: NOW_ISO,
    hasUnreadCompletion: false,
    createdAt: MINUS_6H,
    updatedAt: MINUS_2H,
  },
  {
    id: "demo-bot-infra",
    name: "Relay & Infra",
    enabled: true,
    description:
      "Monitors outbound-only relay tunnels, zero-inbound-port health, and scheduled backups.",
    customRoleLabel: "Infrastructure",
    role: "observer",
    projectScope: { mode: "explicit", projectIds: ["demo-proj-relay"] },
    defaultProvider: "codex",
    defaultModel: "gpt-5-codex",
    permissionMode: "read_only",
    tags: ["relay", "security", "cloudflare"],
    unread: 0,
    needsAction: 0,
    approvals: 0,
    running: 0,
    waiting: 0,
    lastRunStatus: "completed",
    lastMessagePreview: "All 3 regional relay nodes healthy · median frame RTT 24ms.",
    lastMessageAt: MINUS_6H,
    lastCompletedAt: MINUS_6H,
    lastReadAt: NOW_ISO,
    hasUnreadCompletion: false,
    createdAt: MINUS_6H,
    updatedAt: MINUS_6H,
  },
];

const DEMO_PROJECTS_INITIAL: ProjectInstance[] = [
  {
    id: "demo-proj-core",
    rootGroupId: "demo-root-main",
    hostId: "demo-host-macbook",
    name: "botvis-core",
    realPath: "~/workspace/botvis/apps/desktop-wails",
    workspaceRoot: "~/workspace/botvis/apps/desktop-wails",
    gitCommonDir: "~/workspace/botvis/.git",
    remoteUrl: "https://github.com/yaakua/botvis",
    defaultBranch: "main",
    scanFingerprint: "demo-fp-core",
    kind: "desktop",
    derivedTags: ["go", "wails-v3", "sqlite-wal"],
    userTags: ["control-plane"],
    aliases: ["core", "desktop"],
    logoRef: null,
    userLogoRef: null,
    status: "active",
    healthStatus: "healthy",
    healthSource: "ci",
    healthSummary: "All 142 Go tests passing on main",
    healthObservedAt: MINUS_4M,
    lastSeenAt: NOW_ISO,
    createdAt: MINUS_6H,
    updatedAt: MINUS_4M,
  },
  {
    id: "demo-proj-mobile",
    rootGroupId: "demo-root-main",
    hostId: "demo-host-macbook",
    name: "botvis-mobile",
    realPath: "~/workspace/botvis/apps/mobile",
    workspaceRoot: "~/workspace/botvis/apps/mobile",
    gitCommonDir: "~/workspace/botvis/.git",
    remoteUrl: "https://github.com/yaakua/botvis",
    defaultBranch: "main",
    scanFingerprint: "demo-fp-mobile",
    kind: "app",
    derivedTags: ["expo", "react-native", "ios", "ipad"],
    userTags: ["mobile", "ui"],
    aliases: ["mobile", "ios"],
    logoRef: null,
    userLogoRef: null,
    status: "active",
    healthStatus: "healthy",
    healthSource: "git",
    healthSummary: "v1.0.0 iOS & iPadOS release candidate ready",
    healthObservedAt: MINUS_18M,
    lastSeenAt: NOW_ISO,
    createdAt: MINUS_6H,
    updatedAt: MINUS_18M,
  },
  {
    id: "demo-proj-relay",
    rootGroupId: "demo-root-main",
    hostId: "demo-host-macbook",
    name: "botvis-relay",
    realPath: "~/workspace/botvis/apps/relay-server",
    workspaceRoot: "~/workspace/botvis/apps/relay-server",
    gitCommonDir: "~/workspace/botvis/.git",
    remoteUrl: "https://github.com/yaakua/botvis",
    defaultBranch: "main",
    scanFingerprint: "demo-fp-relay",
    kind: "infra",
    derivedTags: ["websocket", "tunnel", "zero-port"],
    userTags: ["relay", "infra"],
    aliases: ["relay"],
    logoRef: null,
    userLogoRef: null,
    status: "active",
    healthStatus: "healthy",
    healthSource: "deployment",
    healthSummary: "3 edge relay nodes online · 99.98% uptime",
    healthObservedAt: MINUS_2H,
    lastSeenAt: NOW_ISO,
    createdAt: MINUS_6H,
    updatedAt: MINUS_2H,
  },
  {
    id: "demo-proj-web",
    rootGroupId: "demo-root-main",
    hostId: "demo-host-macbook",
    name: "botvis-web",
    realPath: "~/workspace/botvis/apps/web",
    workspaceRoot: "~/workspace/botvis/apps/web",
    gitCommonDir: "~/workspace/botvis/.git",
    remoteUrl: "https://github.com/yaakua/botvis",
    defaultBranch: "main",
    scanFingerprint: "demo-fp-web",
    kind: "web",
    derivedTags: ["react-19", "tailwind", "tanstack"],
    userTags: ["web", "ui"],
    aliases: ["web"],
    logoRef: null,
    userLogoRef: null,
    status: "active",
    healthStatus: "healthy",
    healthSource: "ci",
    healthSummary: "Vite production bundle verified (418 kB gzip)",
    healthObservedAt: MINUS_2H,
    lastSeenAt: NOW_ISO,
    createdAt: MINUS_6H,
    updatedAt: MINUS_2H,
  },
  {
    id: "demo-proj-docs",
    rootGroupId: "demo-root-main",
    hostId: "demo-host-macbook",
    name: "botvis-docs",
    realPath: "~/workspace/botvis/docs",
    workspaceRoot: "~/workspace/botvis/docs",
    gitCommonDir: "~/workspace/botvis/.git",
    remoteUrl: "https://github.com/yaakua/botvis",
    defaultBranch: "main",
    scanFingerprint: "demo-fp-docs",
    kind: "library",
    derivedTags: ["markdown", "protocol-v1"],
    userTags: ["docs"],
    aliases: ["docs"],
    logoRef: null,
    userLogoRef: null,
    status: "active",
    healthStatus: "healthy",
    healthSource: "git",
    healthSummary: "Relay & Mobile Protocol v1 specification synced",
    healthObservedAt: MINUS_6H,
    lastSeenAt: NOW_ISO,
    createdAt: MINUS_6H,
    updatedAt: MINUS_6H,
  },
];

const DEMO_CONVERSATIONS_INITIAL: Conversation[] = [
  {
    id: "demo-conv-1",
    botId: "demo-bot-botvis",
    title: "v1.0.0 iOS & iPadOS preflight review",
    scope: "bot",
    projectId: "demo-proj-mobile",
    createdAt: MINUS_2H,
    updatedAt: MINUS_4M,
  },
  {
    id: "demo-conv-2",
    botId: "demo-bot-release",
    title: "Release checklist & signing audit",
    scope: "bot",
    projectId: "demo-proj-core",
    createdAt: MINUS_6H,
    updatedAt: MINUS_18M,
  },
  {
    id: "demo-conv-3",
    botId: "demo-bot-frontend",
    title: "iPad split-view & compact dock polish",
    scope: "bot",
    projectId: "demo-proj-mobile",
    createdAt: MINUS_6H,
    updatedAt: MINUS_2H,
  },
  {
    id: "demo-conv-4",
    botId: "demo-bot-infra",
    title: "Multi-region relay latency report",
    scope: "bot",
    projectId: "demo-proj-relay",
    createdAt: MINUS_6H,
    updatedAt: MINUS_6H,
  },
];

let demoSchedulesState: Schedule[] = [
  {
    id: "demo-sched-1",
    name: "Nightly Test & Typecheck",
    promptTemplate:
      "Run unit tests and typecheck across @botvis-core and @botvis-mobile, then summarize any regressions.",
    cron: "0 2 * * *",
    timezone: "UTC",
    enabled: true,
    targetScope: "portfolio",
    projectScopeMode: "explicit",
    targetProjectIds: ["demo-proj-core", "demo-proj-mobile"],
    botId: "demo-bot-release",
    inheritBotMemory: true,
    inheritBotSkills: true,
    concurrencyPolicy: "skip",
    misfirePolicy: "run_once",
    maxActiveOccurrences: 1,
    nextRunAt: PLUS_14H,
    lastRunAt: MINUS_6H,
    createdAt: MINUS_6H,
    updatedAt: MINUS_6H,
  },
  {
    id: "demo-sched-2",
    name: "Morning PR & Issue Triage",
    promptTemplate:
      "Review open pull requests and new issues, group by priority, and draft concise action items.",
    cron: "0 9 * * 1-5",
    timezone: "UTC",
    enabled: true,
    targetScope: "bot",
    projectScopeMode: "inherit_bot",
    targetProjectIds: [],
    botId: "demo-bot-botvis",
    inheritBotMemory: true,
    inheritBotSkills: true,
    concurrencyPolicy: "queue",
    misfirePolicy: "skip",
    maxActiveOccurrences: 1,
    nextRunAt: PLUS_3H,
    lastRunAt: MINUS_2H,
    createdAt: MINUS_6H,
    updatedAt: MINUS_2H,
  },
  {
    id: "demo-sched-3",
    name: "Relay Health Probe",
    promptTemplate:
      "Check latency and frame throughput across regional relay nodes and report anomalies.",
    cron: "*/30 * * * *",
    timezone: "UTC",
    enabled: true,
    targetScope: "project",
    projectScopeMode: "explicit",
    targetProjectIds: ["demo-proj-relay"],
    botId: "demo-bot-infra",
    inheritBotMemory: true,
    inheritBotSkills: true,
    concurrencyPolicy: "skip",
    misfirePolicy: "skip",
    maxActiveOccurrences: 1,
    nextRunAt: PLUS_3H,
    lastRunAt: MINUS_18M,
    createdAt: MINUS_6H,
    updatedAt: MINUS_18M,
  },
  {
    id: "demo-sched-4",
    name: "Weekly Release Digest",
    promptTemplate:
      "Compile merged commits, closed issues, and changelog highlights into a Friday release brief.",
    cron: "0 17 * * 5",
    timezone: "UTC",
    enabled: false,
    targetScope: "portfolio",
    projectScopeMode: "inherit_bot",
    targetProjectIds: [],
    botId: "demo-bot-release",
    inheritBotMemory: true,
    inheritBotSkills: true,
    concurrencyPolicy: "skip",
    misfirePolicy: "skip",
    maxActiveOccurrences: 1,
    nextRunAt: null,
    lastRunAt: MINUS_6H,
    createdAt: MINUS_6H,
    updatedAt: MINUS_6H,
  },
];

const demoOccurrencesByScheduleId: Record<string, ScheduleOccurrence[]> = {
  "demo-sched-1": [
    {
      id: "demo-occ-1",
      scheduleId: "demo-sched-1",
      botId: "demo-bot-release",
      dedupeKey: "demo-sched-1-latest",
      rootTaskId: "demo-task-1",
      resolvedProjectIds: ["demo-proj-core", "demo-proj-mobile"],
      contextSummary: "142/142 Go tests and mobile typecheck passed with 0 errors.",
      scheduledAt: MINUS_6H,
      startedAt: MINUS_6H,
      completedAt: MINUS_6H,
      status: "completed",
      error: null,
    },
  ],
  "demo-sched-2": [
    {
      id: "demo-occ-2",
      scheduleId: "demo-sched-2",
      botId: "demo-bot-botvis",
      dedupeKey: "demo-sched-2-latest",
      rootTaskId: "demo-task-2",
      resolvedProjectIds: ["demo-proj-core", "demo-proj-mobile", "demo-proj-web"],
      contextSummary: "Triaged 4 PRs and flagged 1 release approval waiting on Release Ops.",
      scheduledAt: MINUS_2H,
      startedAt: MINUS_2H,
      completedAt: MINUS_2H,
      status: "completed",
      error: null,
    },
  ],
  "demo-sched-3": [
    {
      id: "demo-occ-3",
      scheduleId: "demo-sched-3",
      botId: "demo-bot-infra",
      dedupeKey: "demo-sched-3-latest",
      rootTaskId: "demo-task-3",
      resolvedProjectIds: ["demo-proj-relay"],
      contextSummary: "3/3 regional relay nodes healthy (24ms median RTT).",
      scheduledAt: MINUS_18M,
      startedAt: MINUS_18M,
      completedAt: MINUS_18M,
      status: "completed",
      error: null,
    },
  ],
  "demo-sched-4": [],
};

const demoMessagesByBotId: Record<string, DemoChatMessage[]> = {
  "demo-bot-botvis": [
    {
      id: "m-1",
      role: "user",
      text: "@botvis-mobile Run a pre-submission audit for iOS 1.0.0 and check PrivacyInfo.xcprivacy.",
      timestamp: "09:36",
    },
    {
      id: "m-2",
      role: "assistant",
      text: "Audit complete across botvis-mobile:\n\n• App Icon: 1024×1024 opaque RGB (no alpha channel)\n• Privacy Manifest: NSPrivacyTracking = false, 0 collected data types\n• Targets: iPhone & iPad adaptive layouts verified\n• Offline Demo Workspace: Ready for zero-setup exploration",
      timestamp: "09:37",
      badge: "botvis-mobile · main",
    },
  ],
  "demo-bot-release": [
    {
      id: "m-3",
      role: "user",
      text: "Prepare the v1.0.0 release summary for desktop and mobile.",
      timestamp: "09:20",
    },
    {
      id: "m-4",
      role: "assistant",
      text: "v1.0.0 release checklist is green:\n\n1. Go + Wails v3 desktop binaries signed\n2. Relay & Mobile Protocol v1 verified\n3. iOS & iPadOS Build 1 archive ready for App Store Connect\n\nReply 'approve' whenever you want to publish the release notes.",
      timestamp: "09:22",
      badge: "Approval Ready",
    },
  ],
  "demo-bot-frontend": [
    {
      id: "m-5",
      role: "user",
      text: "Check the iPad 13-inch split view spacing and iPhone bottom dock clearance.",
      timestamp: "07:45",
    },
    {
      id: "m-6",
      role: "assistant",
      text: "Verified both layouts:\n\n• iPadOS: Sidebar + detail split view aligns with safe areas in portrait and landscape\n• iOS: Bottom dock clearance and pull-to-refresh spacing match native metrics",
      timestamp: "07:48",
      badge: "UI Verified",
    },
  ],
  "demo-bot-infra": [
    {
      id: "m-7",
      role: "user",
      text: "Status check on all regional relay endpoints.",
      timestamp: "03:50",
    },
    {
      id: "m-8",
      role: "assistant",
      text: "All 3 outbound-only relay nodes are online:\n\n• us-west: 19ms RTT · healthy\n• eu-central: 28ms RTT · healthy\n• ap-east: 24ms RTT · healthy\n\nZero inbound ports exposed on desktop hosts.",
      timestamp: "03:51",
      badge: "3/3 Healthy",
    },
  ],
};

let demoBotsState: BotRosterItem[] = [...DEMO_BOTS_INITIAL];

export function getDemoBots(): BotRosterItem[] {
  return [...demoBotsState];
}

export function createDemoBot(input: {
  readonly name: string;
  readonly customRoleLabel?: string | undefined;
  readonly description?: string | undefined;
  readonly instructions?: string | undefined;
  readonly projectScope?: BotRosterItem["projectScope"] | undefined;
}): BotRosterItem {
  const now = new Date().toISOString();
  const id = `demo-bot-${Date.now()}`;
  const trimmedName = input.name.trim();
  const trimmedDesc = input.description?.trim() || undefined;
  const trimmedRole = input.customRoleLabel?.trim() || null;
  const created: BotRosterItem = {
    id,
    name: trimmedName,
    enabled: true,
    description: trimmedDesc,
    instructions: input.instructions?.trim() || undefined,
    customRoleLabel: trimmedRole,
    role: "domain",
    projectScope: input.projectScope ?? { mode: "all" },
    unread: 0,
    needsAction: 0,
    approvals: 0,
    running: 0,
    waiting: 0,
    lastRunStatus: null,
    lastMessagePreview: trimmedDesc ?? null,
    lastMessageAt: now,
    lastCompletedAt: null,
    lastReadAt: now,
    hasUnreadCompletion: false,
    createdAt: now,
    updatedAt: now,
  };
  demoBotsState = [created, ...demoBotsState];
  demoMessagesByBotId[id] = [
    {
      id: `m-init-${Date.now()}`,
      role: "assistant",
      text: `Hi! I'm ${trimmedName}${trimmedRole ? ` (${trimmedRole})` : ""}. Send a message to start collaborating in Demo Workspace.`,
      timestamp: "now",
      badge: "Demo Preview",
    },
  ];
  notifyDemoListeners();
  return created;
}

export function getDemoProjects(): ProjectInstance[] {
  return [...DEMO_PROJECTS_INITIAL];
}

let demoSidebarPreferencesState: BotSidebarPreferences = {
  pinnedBotIds: ["bot-default", "demo-bot-botvis", "demo-bot-release"],
  layout: {
    groups: [
      { id: "demo-grp-eng", name: "Engineering", parentId: null, collapsed: false },
      { id: "demo-grp-ops", name: "Operations", parentId: null, collapsed: false },
    ],
    botGroupById: {
      "demo-bot-frontend": "demo-grp-eng",
      "demo-bot-infra": "demo-grp-ops",
    },
    botOrder: ["demo-bot-frontend", "demo-bot-infra"],
  },
  updatedAt: NOW_ISO,
};

export function getDemoBotSidebarPreferences(): BotSidebarPreferences {
  return {
    pinnedBotIds: [...demoSidebarPreferencesState.pinnedBotIds],
    layout: {
      groups: demoSidebarPreferencesState.layout.groups.map((g) => ({ ...g })),
      botGroupById: { ...demoSidebarPreferencesState.layout.botGroupById },
      botOrder: [...demoSidebarPreferencesState.layout.botOrder],
    },
    updatedAt: demoSidebarPreferencesState.updatedAt,
  };
}

export function updateDemoBotSidebarPreferences(input: {
  readonly pinnedBotIds?: ReadonlyArray<string> | undefined;
  readonly layout?: BotSidebarLayout | undefined;
}): BotSidebarPreferences {
  demoSidebarPreferencesState = {
    pinnedBotIds:
      input.pinnedBotIds !== undefined
        ? [...input.pinnedBotIds]
        : demoSidebarPreferencesState.pinnedBotIds,
    layout: input.layout !== undefined ? input.layout : demoSidebarPreferencesState.layout,
    updatedAt: new Date().toISOString(),
  };
  notifyDemoListeners();
  return getDemoBotSidebarPreferences();
}

export function getDemoConversations(): Conversation[] {
  return [...DEMO_CONVERSATIONS_INITIAL];
}

export function getDemoSchedules(): Schedule[] {
  return [...demoSchedulesState];
}

export function getDemoScheduleOccurrences(scheduleId: string): ScheduleOccurrence[] {
  return [...(demoOccurrencesByScheduleId[scheduleId] ?? [])];
}

export function updateDemoSchedule(
  scheduleId: string,
  patch: Partial<Pick<Schedule, "enabled" | "name" | "cron" | "promptTemplate">>,
): Schedule {
  let updated: Schedule | null = null;
  demoSchedulesState = demoSchedulesState.map((item) => {
    if (item.id !== scheduleId) return item;
    updated = {
      ...item,
      ...patch,
      updatedAt: new Date().toISOString(),
    };
    return updated;
  });
  if (!updated) {
    throw new Error("Demo schedule not found");
  }
  return updated;
}

export function triggerDemoSchedule(scheduleId: string): ScheduleOccurrence {
  const now = new Date().toISOString();
  const occurrence: ScheduleOccurrence = {
    id: `demo-occ-${Date.now()}`,
    scheduleId,
    dedupeKey: `${scheduleId}-${Date.now()}`,
    rootTaskId: `demo-task-${Date.now()}`,
    contextSummary: "Simulated run completed in Demo Workspace.",
    scheduledAt: now,
    startedAt: now,
    completedAt: now,
    status: "completed",
    error: null,
  };
  const existing = demoOccurrencesByScheduleId[scheduleId] ?? [];
  demoOccurrencesByScheduleId[scheduleId] = [occurrence, ...existing];
  demoSchedulesState = demoSchedulesState.map((item) =>
    item.id === scheduleId ? { ...item, lastRunAt: now, updatedAt: now } : item,
  );
  return occurrence;
}

export function getDemoMessagesForBot(botId: string): DemoChatMessage[] {
  return [...(demoMessagesByBotId[botId] ?? demoMessagesByBotId["demo-bot-botvis"] ?? [])];
}

export function appendDemoMessage(botId: string, userText: string): DemoChatMessage[] {
  const current = getDemoMessagesForBot(botId);
  const now = new Date();
  const hhmm = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
  const userMsg: DemoChatMessage = {
    id: `m-user-${Date.now()}`,
    role: "user",
    text: userText,
    timestamp: hhmm,
  };
  const replyMsg: DemoChatMessage = {
    id: `m-bot-${Date.now() + 1}`,
    role: "assistant",
    text: `Received in Demo Workspace: "${userText}"\n\nConnect your Botvis desktop host in Settings → Environments to run this prompt live against your local repositories and coding agents.`,
    timestamp: hhmm,
    badge: "Demo Preview",
  };
  const next = [...current, userMsg, replyMsg];
  demoMessagesByBotId[botId] = next;
  return next;
}
