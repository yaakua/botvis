/* oxlint-disable t3code/no-untranslated-copy -- offline sample demo workspace fixtures */
import type { EnvironmentId } from "@t3tools/contracts";
import { useSyncExternalStore } from "react";

import type { BotvisMobileLocale } from "./i18n";

const BOTVIS_BRAND_AVATAR = "brand:botvis" as const;
import {
  DEFAULT_BOT_SIDEBAR_APPEARANCE,
  mergeBotSidebarAppearancePatch,
} from "./sidebarAppearance.logic";
import type {
  BotRosterItem,
  BotSidebarAppearancePatch,
  BotSidebarLayout,
  BotSidebarPreferences,
  Conversation,
  ProjectInstance,
  Schedule,
  ScheduleOccurrence,
} from "./types";

export const DEMO_BOTVIS_ENVIRONMENT_ID = "botvis-demo-workspace" as EnvironmentId;
export const DEMO_BOTVIS_ENVIRONMENT_LABEL = "Demo Workspace (Offline)";

export interface DemoFileArtifact {
  readonly id: string;
  readonly name: string;
  readonly path: string;
  readonly language: "ts" | "tsx" | "json" | "md" | "diff" | "xml" | "sh";
  readonly summary: string;
  readonly additions?: number | undefined;
  readonly deletions?: number | undefined;
  readonly content: string;
}

export interface DemoApprovalCard {
  readonly id: string;
  readonly title: string;
  readonly detail: string;
  readonly targetLabel: string;
  readonly status: "pending" | "approved" | "dismissed";
}

export interface DemoChatMessage {
  readonly id: string;
  readonly role: "user" | "assistant";
  readonly text: string;
  readonly timestamp: string;
  readonly createdAt?: string | undefined;
  readonly badge?: string | undefined;
  readonly meta?: string | undefined;
  readonly files?: ReadonlyArray<DemoFileArtifact> | undefined;
  readonly approval?: DemoApprovalCard | undefined;
}

export type DemoProjectSessionStatus = "running" | "attention" | "unread" | "idle";

export interface DemoProjectSession {
  readonly id: string;
  readonly projectId: string;
  readonly botId: string;
  readonly conversationId: string;
  readonly title: string;
  readonly branch: string;
  readonly status: DemoProjectSessionStatus;
  readonly preview: string;
  readonly updatedAt: string;
  readonly fileCount: number;
}

const MINUTE_MS = 60_000;
const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;

function relativeIso(offsetMs: number, baseMs: number = Date.now()): string {
  return new Date(baseMs + offsetMs).toISOString();
}

function formatClockHHMM(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "now";
  return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

function nextHalfHourIso(baseMs: number = Date.now()): string {
  const next = new Date(baseMs);
  const mins = next.getMinutes();
  const delta = mins < 30 ? 30 - mins : 60 - mins;
  next.setMinutes(mins + delta, 0, 0);
  return next.toISOString();
}

function nextDailyHourIso(hour: number, minute: number, baseMs: number = Date.now()): string {
  const next = new Date(baseMs);
  next.setSeconds(0, 0);
  next.setHours(hour, minute, 0, 0);
  if (next.getTime() <= baseMs + 5 * MINUTE_MS) {
    next.setDate(next.getDate() + 1);
  }
  return next.toISOString();
}

function nextWeekdayMorningIso(hour: number, minute: number, baseMs: number = Date.now()): string {
  const next = new Date(baseMs);
  next.setSeconds(0, 0);
  next.setHours(hour, minute, 0, 0);
  if (next.getTime() <= baseMs + 5 * MINUTE_MS) {
    next.setDate(next.getDate() + 1);
  }
  while (next.getDay() === 0 || next.getDay() === 6) {
    next.setDate(next.getDate() + 1);
  }
  return next.toISOString();
}

let demoModeEnabled = false;
let demoChatBotId: string | null = null;
let demoWorkspaceRevision = 0;
const demoListeners = new Set<() => void>();

function notifyDemoListeners(): void {
  demoWorkspaceRevision += 1;
  for (const listener of demoListeners) {
    listener();
  }
}

export function useDemoWorkspaceRevision(): number {
  return useSyncExternalStore(
    subscribeBotvisDemoMode,
    () => demoWorkspaceRevision,
    () => demoWorkspaceRevision,
  );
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

const DEMO_FILES: Readonly<Record<string, DemoFileArtifact>> = {
  privacyManifest: {
    id: "demo-file-privacy",
    name: "PrivacyInfo.xcprivacy",
    path: "apps/mobile/ios/Botvis/PrivacyInfo.xcprivacy",
    language: "xml",
    summary: "Verified zero tracking domains and required-reason API declarations",
    additions: 12,
    deletions: 0,
    content: `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0">
<dict>
  <key>NSPrivacyTracking</key>
  <false/>
  <key>NSPrivacyTrackingDomains</key>
  <array/>
  <key>NSPrivacyCollectedDataTypes</key>
  <array/>
  <key>NSPrivacyAccessedAPITypes</key>
  <array>
    <dict>
      <key>NSPrivacyAccessedAPIType</key>
      <string>NSPrivacyAccessedAPICategoryUserDefaults</string>
      <key>NSPrivacyAccessedAPITypeReasons</key>
      <array><string>CA92.1</string></array>
    </dict>
  </array>
</dict>
</plist>`,
  },
  compactLayoutDiff: {
    id: "demo-file-layout-diff",
    name: "BotsHeaderControls.tsx",
    path: "apps/mobile/src/features/botvis/BotsHeaderControls.tsx",
    language: "diff",
    summary: "Keep header pill and unread badge readable on 375pt iPhone screens",
    additions: 14,
    deletions: 5,
    content: `@@ -178,10 +178,19 @@ export function BotsHeaderControls(props) {
-  const compactBrand = showUnreadPill && width < 408;
+  const compactBrand =
+    showUnreadPill &&
+    (props.maxWidth !== undefined
+      ? props.maxWidth < (shortHostLabel ? 240 : 288) * scale
+      : width < (shortHostLabel ? 360 : 408) * scale);
+
+  // Reserve horizontal room so the environment pill never clips on iPhone SE
+  const labelText = shortHostLabel ? t("Host", "主机") : deviceLabel;`,
  },
  releaseChecklist: {
    id: "demo-file-release-checklist",
    name: "release-preflight.md",
    path: "docs/checklists/mobile-preflight.md",
    language: "md",
    summary: "Local pre-release verification checklist for iOS & desktop sync",
    additions: 18,
    deletions: 3,
    content: `# Mobile Pre-Release Verification

- [x] Unit & React component tests passing (0 regressions)
- [x] TypeScript check clean via effect-tsgo
- [x] PrivacyInfo.xcprivacy declares NSPrivacyTracking = false
- [x] Compact screen audit (375pt width + Dynamic Type)
- [x] Offline Demo Workspace interactive across Bots, Projects & Schedules`,
  },
  relayHealthReport: {
    id: "demo-file-relay-json",
    name: "relay-health-sample.json",
    path: "apps/relay-server/diagnostics/sample-probe.json",
    language: "json",
    summary: "Sample outbound-only relay diagnostic snapshot (local fixture)",
    additions: 19,
    deletions: 0,
    content: `{
  "mode": "outbound-only-tunnel",
  "inboundPortsExposed": 0,
  "sampleNodes": [
    { "region": "us-west", "medianRttMs": 19, "status": "healthy" },
    { "region": "eu-central", "medianRttMs": 28, "status": "healthy" },
    { "region": "ap-east", "medianRttMs": 24, "status": "healthy" }
  ],
  "note": "Offline sample fixture for Demo Workspace preview"
}`,
  },
  splitViewSpec: {
    id: "demo-file-splitview",
    name: "AdaptiveWorkspaceLayout.tsx",
    path: "apps/mobile/src/features/layout/AdaptiveWorkspaceLayout.tsx",
    language: "tsx",
    summary: "iPad sidebar column metrics and iPhone compact bottom dock inset",
    additions: 22,
    deletions: 8,
    content: `export function resolveWorkspaceMetrics(width: number, height: number) {
  const usesSplitView = width >= 768;
  const sidebarWidth = usesSplitView ? Math.min(360, Math.round(width * 0.34)) : width;
  const compactDockClearance = usesSplitView ? 20 : 84;
  return { usesSplitView, sidebarWidth, compactDockClearance, isLandscape: width > height };
}`,
  },
  protocolSyncDoc: {
    id: "demo-file-protocol",
    name: "mobile-protocol-v1.md",
    path: "docs/internals/mobile-protocol-v1.md",
    language: "md",
    summary: "Event stream framing and reconnect cursor contract",
    additions: 11,
    deletions: 2,
    content: `## Reconnect Cursor Contract

1. Client persists the last committed sequence ID per environment.
2. On wake or network path change, mobile sends \`resumeFromSeq\`.
3. Desktop replays only missed turn frames without re-downloading full history.`,
  },
};

function createInitialState(baseMs: number = Date.now()) {
  const nowIso = relativeIso(0, baseMs);
  const minus4m = relativeIso(-4 * MINUTE_MS, baseMs);
  const minus16m = relativeIso(-16 * MINUTE_MS, baseMs);
  const minus48m = relativeIso(-48 * MINUTE_MS, baseMs);
  const minus2h = relativeIso(-2 * HOUR_MS, baseMs);
  const minus5h = relativeIso(-5 * HOUR_MS, baseMs);
  const minus1d = relativeIso(-DAY_MS - 35 * MINUTE_MS, baseMs);
  const minus2d = relativeIso(-2 * DAY_MS - 20 * MINUTE_MS, baseMs);
  const minus3d = relativeIso(-3 * DAY_MS - 10 * MINUTE_MS, baseMs);

  const nextProbe = nextHalfHourIso(baseMs);
  const nextMorning = nextWeekdayMorningIso(9, 0, baseMs);
  const nextNightly = nextDailyHourIso(2, 0, baseMs);

  const bots: BotRosterItem[] = [
    {
      id: "demo-bot-botvis",
      name: "Botvis",
      enabled: true,
      avatar: BOTVIS_BRAND_AVATAR,
      description:
        "Primary portfolio orchestrator. Coordinates multi-repo tasks, memory updates, and focused sub-agents.",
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
        "Audited @botvis-mobile compact header layout and confirmed PrivacyInfo.xcprivacy declares zero tracking.",
      lastMessageAt: minus4m,
      lastCompletedAt: minus4m,
      lastReadAt: null,
      hasUnreadCompletion: true,
      createdAt: minus3d,
      updatedAt: minus4m,
    },
    {
      id: "demo-bot-release",
      name: "Release Ops",
      enabled: true,
      avatar: "squircle:orange",
      description:
        "Prepares preflight checks, signing audits, changelogs, and release checklists across desktop & mobile.",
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
        "Pre-release checklist ready: 5/5 checks passed. Awaiting your approval to tag the sample build.",
      lastMessageAt: minus16m,
      lastCompletedAt: minus16m,
      lastReadAt: null,
      hasUnreadCompletion: true,
      createdAt: minus3d,
      updatedAt: minus16m,
    },
    {
      id: "demo-bot-frontend",
      name: "Frontend Craft",
      enabled: true,
      avatar: "cloud:blue",
      description:
        "UI polish, iPad split-view responsiveness, compact iPhone layout spacing, and design tokens.",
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
        "Verified adaptive sidebar layout on iPad 13-inch and compact dock clearance on 375pt iPhones.",
      lastMessageAt: minus2h,
      lastCompletedAt: minus2h,
      lastReadAt: nowIso,
      hasUnreadCompletion: false,
      createdAt: minus3d,
      updatedAt: minus2h,
    },
    {
      id: "demo-bot-infra",
      name: "Relay & Infra",
      enabled: true,
      avatar: "diamond:teal",
      description:
        "Monitors outbound-only relay tunnels, zero-inbound-port health, and scheduled diagnostics.",
      customRoleLabel: "Infrastructure",
      role: "observer",
      projectScope: { mode: "explicit", projectIds: ["demo-proj-relay"] },
      defaultProvider: "codex",
      defaultModel: "gpt-5-codex",
      permissionMode: "read_only",
      tags: ["relay", "security", "diagnostics"],
      unread: 0,
      needsAction: 0,
      approvals: 0,
      running: 0,
      waiting: 0,
      lastRunStatus: "completed",
      lastMessagePreview:
        "Sample probe healthy across 3 outbound tunnel regions · 24ms median RTT.",
      lastMessageAt: minus5h,
      lastCompletedAt: minus5h,
      lastReadAt: nowIso,
      hasUnreadCompletion: false,
      createdAt: minus3d,
      updatedAt: minus5h,
    },
  ];

  const projects: ProjectInstance[] = [
    {
      id: "demo-proj-mobile",
      rootGroupId: "demo-root-main",
      hostId: "demo-host-macbook",
      name: "botvis-mobile",
      realPath: "~/workspace/demo/botvis-mobile",
      workspaceRoot: "~/workspace/demo/botvis-mobile",
      gitCommonDir: "~/workspace/demo/botvis-mobile/.git",
      remoteUrl: "https://github.com/yaakua/botvis",
      defaultBranch: "main",
      scanFingerprint: "demo-fp-mobile",
      kind: "app",
      derivedTags: ["expo", "react-native", "ios"],
      userTags: ["mobile", "ui"],
      aliases: ["mobile", "ios"],
      logoRef: null,
      userLogoRef: null,
      status: "active",
      healthStatus: "healthy",
      healthSource: "git",
      healthSummary: "iOS & iPadOS compact layout checks passing",
      healthObservedAt: minus4m,
      lastSeenAt: nowIso,
      createdAt: minus3d,
      updatedAt: minus4m,
    },
    {
      id: "demo-proj-core",
      rootGroupId: "demo-root-main",
      hostId: "demo-host-macbook",
      name: "botvis-core",
      realPath: "~/workspace/demo/botvis-core",
      workspaceRoot: "~/workspace/demo/botvis-core",
      gitCommonDir: "~/workspace/demo/botvis-core/.git",
      remoteUrl: "https://github.com/yaakua/botvis",
      defaultBranch: "main",
      scanFingerprint: "demo-fp-core",
      kind: "desktop",
      derivedTags: ["go", "wails-v3", "sqlite"],
      userTags: ["control-plane"],
      aliases: ["core", "desktop"],
      logoRef: null,
      userLogoRef: null,
      status: "active",
      healthStatus: "healthy",
      healthSource: "ci",
      healthSummary: "All local control-plane unit tests passing",
      healthObservedAt: minus16m,
      lastSeenAt: nowIso,
      createdAt: minus3d,
      updatedAt: minus16m,
    },
    {
      id: "demo-proj-web",
      rootGroupId: "demo-root-main",
      hostId: "demo-host-macbook",
      name: "botvis-web",
      realPath: "~/workspace/demo/botvis-web",
      workspaceRoot: "~/workspace/demo/botvis-web",
      gitCommonDir: "~/workspace/demo/botvis-web/.git",
      remoteUrl: "https://github.com/yaakua/botvis",
      defaultBranch: "main",
      scanFingerprint: "demo-fp-web",
      kind: "web",
      derivedTags: ["react-19", "tailwind", "vite"],
      userTags: ["web", "ui"],
      aliases: ["web"],
      logoRef: null,
      userLogoRef: null,
      status: "active",
      healthStatus: "healthy",
      healthSource: "ci",
      healthSummary: "Production web bundle typechecked cleanly",
      healthObservedAt: minus2h,
      lastSeenAt: nowIso,
      createdAt: minus3d,
      updatedAt: minus2h,
    },
    {
      id: "demo-proj-relay",
      rootGroupId: "demo-root-main",
      hostId: "demo-host-macbook",
      name: "botvis-relay",
      realPath: "~/workspace/demo/botvis-relay",
      workspaceRoot: "~/workspace/demo/botvis-relay",
      gitCommonDir: "~/workspace/demo/botvis-relay/.git",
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
      healthSource: "schedule",
      healthSummary: "Outbound-only tunnel fixture healthy",
      healthObservedAt: minus48m,
      lastSeenAt: nowIso,
      createdAt: minus3d,
      updatedAt: minus48m,
    },
    {
      id: "demo-proj-docs",
      rootGroupId: "demo-root-main",
      hostId: "demo-host-macbook",
      name: "botvis-docs",
      realPath: "~/workspace/demo/botvis-docs",
      workspaceRoot: "~/workspace/demo/botvis-docs",
      gitCommonDir: "~/workspace/demo/botvis-docs/.git",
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
      healthSummary: "Mobile Protocol v1 spec notes synced",
      healthObservedAt: minus5h,
      lastSeenAt: nowIso,
      createdAt: minus3d,
      updatedAt: minus5h,
    },
  ];

  const conversations: Conversation[] = [
    {
      id: "demo-conv-1",
      botId: "demo-bot-botvis",
      title: "iOS privacy manifest & compact layout audit",
      scope: "bot",
      projectId: "demo-proj-mobile",
      lastMessagePreview:
        "Audited @botvis-mobile compact header layout and confirmed PrivacyInfo.xcprivacy declares zero tracking.",
      lastMessageRole: "assistant",
      lastMessageAt: minus4m,
      createdAt: minus2h,
      updatedAt: minus4m,
    },
    {
      id: "demo-conv-1b",
      botId: "demo-bot-botvis",
      title: "Reconnect cursor spec review",
      scope: "bot",
      projectId: "demo-proj-docs",
      lastMessagePreview:
        "Synced resumeFromSeq reconnect framing notes across desktop and mobile docs.",
      lastMessageRole: "assistant",
      lastMessageAt: minus1d,
      createdAt: minus2d,
      updatedAt: minus1d,
    },
    {
      id: "demo-conv-2",
      botId: "demo-bot-release",
      title: "Pre-release checklist & signing audit",
      scope: "bot",
      projectId: "demo-proj-core",
      lastMessagePreview:
        "Pre-release checklist ready: 5/5 checks passed. Awaiting your approval to tag the sample build.",
      lastMessageRole: "assistant",
      lastMessageAt: minus16m,
      createdAt: minus5h,
      updatedAt: minus16m,
    },
    {
      id: "demo-conv-2b",
      botId: "demo-bot-release",
      title: "Nightly test & typecheck summary",
      scope: "bot",
      projectId: "demo-proj-core",
      lastMessagePreview: "Unit tests and effect-tsgo typecheck passed with 0 errors.",
      lastMessageRole: "assistant",
      lastMessageAt: minus5h,
      createdAt: minus1d,
      updatedAt: minus5h,
    },
    {
      id: "demo-conv-3",
      botId: "demo-bot-frontend",
      title: "iPad split-view & 375pt header spacing",
      scope: "bot",
      projectId: "demo-proj-mobile",
      lastMessagePreview:
        "Verified adaptive sidebar layout on iPad 13-inch and compact dock clearance on 375pt iPhones.",
      lastMessageRole: "assistant",
      lastMessageAt: minus2h,
      createdAt: minus5h,
      updatedAt: minus2h,
    },
    {
      id: "demo-conv-3b",
      botId: "demo-bot-frontend",
      title: "Dark mode surface contrast pass",
      scope: "bot",
      projectId: "demo-proj-web",
      lastMessagePreview: "Checked border contrast and status pill readability across themes.",
      lastMessageRole: "assistant",
      lastMessageAt: minus1d,
      createdAt: minus2d,
      updatedAt: minus1d,
    },
    {
      id: "demo-conv-4",
      botId: "demo-bot-infra",
      title: "Outbound relay tunnel health report",
      scope: "bot",
      projectId: "demo-proj-relay",
      lastMessagePreview:
        "Sample probe healthy across 3 outbound tunnel regions · 24ms median RTT.",
      lastMessageRole: "assistant",
      lastMessageAt: minus48m,
      createdAt: minus5h,
      updatedAt: minus48m,
    },
  ];

  const projectSessions: DemoProjectSession[] = [
    {
      id: "demo-ps-1",
      projectId: "demo-proj-mobile",
      botId: "demo-bot-botvis",
      conversationId: "demo-conv-1",
      title: "iOS privacy manifest & compact layout audit",
      branch: "feat/mobile-demo-polish",
      status: "running",
      preview: "Verified PrivacyInfo.xcprivacy and 375pt header spacing with 2 sample diffs.",
      updatedAt: minus4m,
      fileCount: 2,
    },
    {
      id: "demo-ps-2",
      projectId: "demo-proj-mobile",
      botId: "demo-bot-frontend",
      conversationId: "demo-conv-3",
      title: "iPad split-view & 375pt header spacing",
      branch: "fix/compact-dock-insets",
      status: "unread",
      preview: "Updated adaptive sidebar width and compact dock clearance tokens.",
      updatedAt: minus2h,
      fileCount: 1,
    },
    {
      id: "demo-ps-3",
      projectId: "demo-proj-core",
      botId: "demo-bot-release",
      conversationId: "demo-conv-2",
      title: "Pre-release checklist & signing audit",
      branch: "release/preflight-audit",
      status: "attention",
      preview: "5/5 checks passed. Waiting for approval to finalize the sample release tag.",
      updatedAt: minus16m,
      fileCount: 1,
    },
    {
      id: "demo-ps-4",
      projectId: "demo-proj-relay",
      botId: "demo-bot-infra",
      conversationId: "demo-conv-4",
      title: "Outbound relay tunnel health report",
      branch: "ops/relay-probe",
      status: "idle",
      preview: "3/3 outbound tunnel regions healthy · 0 inbound ports exposed.",
      updatedAt: minus48m,
      fileCount: 1,
    },
    {
      id: "demo-ps-5",
      projectId: "demo-proj-web",
      botId: "demo-bot-frontend",
      conversationId: "demo-conv-3b",
      title: "Dark mode surface contrast pass",
      branch: "ui/surface-tokens",
      status: "idle",
      preview: "Aligned card border opacity and semantic status pill colors.",
      updatedAt: minus1d,
      fileCount: 1,
    },
    {
      id: "demo-ps-6",
      projectId: "demo-proj-docs",
      botId: "demo-bot-botvis",
      conversationId: "demo-conv-1b",
      title: "Reconnect cursor spec review",
      branch: "docs/protocol-v1-resume",
      status: "idle",
      preview: "Documented resumeFromSeq incremental frame replay contract.",
      updatedAt: minus1d,
      fileCount: 1,
    },
  ];

  const schedules: Schedule[] = [
    {
      id: "demo-sched-3",
      name: "Relay Health Probe",
      promptTemplate:
        "Check latency and frame throughput across regional relay endpoints and report anomalies.",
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
      nextRunAt: nextProbe,
      lastRunAt: minus16m,
      createdAt: minus3d,
      updatedAt: minus16m,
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
      nextRunAt: nextMorning,
      lastRunAt: minus2h,
      createdAt: minus3d,
      updatedAt: minus2h,
    },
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
      nextRunAt: nextNightly,
      lastRunAt: minus5h,
      createdAt: minus3d,
      updatedAt: minus5h,
    },
    {
      id: "demo-sched-4",
      name: "Weekly Changelog Digest",
      promptTemplate:
        "Compile merged commits, closed issues, and verification highlights into a concise weekly summary.",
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
      lastRunAt: minus3d,
      createdAt: minus3d,
      updatedAt: minus3d,
    },
  ];

  const occurrencesByScheduleId: Record<string, ScheduleOccurrence[]> = {
    "demo-sched-3": [
      {
        id: "demo-occ-3a",
        scheduleId: "demo-sched-3",
        botId: "demo-bot-infra",
        dedupeKey: "demo-sched-3-latest",
        rootTaskId: "demo-task-3a",
        resolvedProjectIds: ["demo-proj-relay"],
        contextSummary: "3/3 outbound tunnel regions healthy · 24ms median RTT · 0 dropped frames.",
        scheduledAt: minus16m,
        startedAt: minus16m,
        completedAt: relativeIso(-16 * MINUTE_MS + 19_000, baseMs),
        status: "completed",
        error: null,
      },
      {
        id: "demo-occ-3b",
        scheduleId: "demo-sched-3",
        botId: "demo-bot-infra",
        dedupeKey: "demo-sched-3-prev",
        rootTaskId: "demo-task-3b",
        resolvedProjectIds: ["demo-proj-relay"],
        contextSummary: "All 3 regional endpoints responded within SLA (21ms median RTT).",
        scheduledAt: minus48m,
        startedAt: minus48m,
        completedAt: relativeIso(-48 * MINUTE_MS + 17_000, baseMs),
        status: "completed",
        error: null,
      },
      {
        id: "demo-occ-3c",
        scheduleId: "demo-sched-3",
        botId: "demo-bot-infra",
        dedupeKey: "demo-sched-3-yesterday",
        rootTaskId: "demo-task-3c",
        resolvedProjectIds: ["demo-proj-relay"],
        contextSummary: "Yesterday routine check passed · reconnect cursor verified cleanly.",
        scheduledAt: minus1d,
        startedAt: minus1d,
        completedAt: relativeIso(-DAY_MS - 35 * MINUTE_MS + 22_000, baseMs),
        status: "completed",
        error: null,
      },
    ],
    "demo-sched-2": [
      {
        id: "demo-occ-2a",
        scheduleId: "demo-sched-2",
        botId: "demo-bot-botvis",
        dedupeKey: "demo-sched-2-latest",
        rootTaskId: "demo-task-2a",
        resolvedProjectIds: ["demo-proj-core", "demo-proj-mobile", "demo-proj-web"],
        contextSummary:
          "Triaged 4 open PRs, verified compact layout diff, and queued 1 approval for Release Ops.",
        scheduledAt: minus2h,
        startedAt: minus2h,
        completedAt: relativeIso(-2 * HOUR_MS + 44_000, baseMs),
        status: "completed",
        error: null,
      },
      {
        id: "demo-occ-2b",
        scheduleId: "demo-sched-2",
        botId: "demo-bot-botvis",
        dedupeKey: "demo-sched-2-yesterday",
        rootTaskId: "demo-task-2b",
        resolvedProjectIds: ["demo-proj-core", "demo-proj-mobile"],
        contextSummary: "Summarized 3 merged fixes and linked protocol v1 notes to botvis-docs.",
        scheduledAt: minus1d,
        startedAt: minus1d,
        completedAt: relativeIso(-DAY_MS - 35 * MINUTE_MS + 39_000, baseMs),
        status: "completed",
        error: null,
      },
    ],
    "demo-sched-1": [
      {
        id: "demo-occ-1a",
        scheduleId: "demo-sched-1",
        botId: "demo-bot-release",
        dedupeKey: "demo-sched-1-latest",
        rootTaskId: "demo-task-1a",
        resolvedProjectIds: ["demo-proj-core", "demo-proj-mobile"],
        contextSummary:
          "Unit tests and effect-tsgo typecheck passed across 2 repositories (0 errors).",
        scheduledAt: minus5h,
        startedAt: minus5h,
        completedAt: relativeIso(-5 * HOUR_MS + 78_000, baseMs),
        status: "completed",
        error: null,
      },
      {
        id: "demo-occ-1b",
        scheduleId: "demo-sched-1",
        botId: "demo-bot-release",
        dedupeKey: "demo-sched-1-earlier",
        rootTaskId: "demo-task-1b",
        resolvedProjectIds: ["demo-proj-core", "demo-proj-mobile"],
        contextSummary: "Earlier nightly build green · 0 type diagnostics and 0 lint warnings.",
        scheduledAt: minus2d,
        startedAt: minus2d,
        completedAt: relativeIso(-2 * DAY_MS - 20 * MINUTE_MS + 84_000, baseMs),
        status: "completed",
        error: null,
      },
    ],
    "demo-sched-4": [
      {
        id: "demo-occ-4a",
        scheduleId: "demo-sched-4",
        botId: "demo-bot-release",
        dedupeKey: "demo-sched-4-last-week",
        rootTaskId: "demo-task-4a",
        resolvedProjectIds: ["demo-proj-core", "demo-proj-mobile", "demo-proj-web"],
        contextSummary: "Compiled weekly engineering digest before pausing schedule.",
        scheduledAt: minus3d,
        startedAt: minus3d,
        completedAt: relativeIso(-3 * DAY_MS - 10 * MINUTE_MS + 31_000, baseMs),
        status: "completed",
        error: null,
      },
    ],
  };

  const messagesByConversationId: Record<string, DemoChatMessage[]> = {
    "demo-conv-1": [
      {
        id: "m-1",
        role: "user",
        text: "@botvis-mobile Audit PrivacyInfo.xcprivacy and check header pill spacing on 375pt iPhone screens.",
        timestamp: formatClockHHMM(relativeIso(-6 * MINUTE_MS, baseMs)),
        createdAt: relativeIso(-6 * MINUTE_MS, baseMs),
      },
      {
        id: "m-2",
        role: "assistant",
        text: "Completed local audit on botvis-mobile:\n\n• Privacy Manifest: NSPrivacyTracking = false, 0 collected data types, required-reason APIs declared\n• Compact Width: Header brand collapses cleanly below 360pt so the environment pill and unread badge never clip\n• Offline Preview: Tap either sample file below to inspect the exact diff and manifest",
        timestamp: formatClockHHMM(minus4m),
        createdAt: minus4m,
        badge: "botvis-mobile · main",
        meta: "2 files inspected · 42s",
        files: [DEMO_FILES.compactLayoutDiff!, DEMO_FILES.privacyManifest!],
      },
    ],
    "demo-conv-1b": [
      {
        id: "m-1b-1",
        role: "user",
        text: "Summarize the reconnect cursor notes in @botvis-docs.",
        timestamp: formatClockHHMM(relativeIso(-DAY_MS - 40 * MINUTE_MS, baseMs)),
        createdAt: relativeIso(-DAY_MS - 40 * MINUTE_MS, baseMs),
      },
      {
        id: "m-1b-2",
        role: "assistant",
        text: "Mobile Protocol v1 persists the last committed sequence ID per environment and replays only missed frames on wake or Wi-Fi/cellular switch.",
        timestamp: formatClockHHMM(minus1d),
        createdAt: minus1d,
        badge: "botvis-docs · main",
        files: [DEMO_FILES.protocolSyncDoc!],
      },
    ],
    "demo-conv-2": [
      {
        id: "m-3",
        role: "user",
        text: "Prepare the pre-release verification checklist for desktop and mobile.",
        timestamp: formatClockHHMM(relativeIso(-19 * MINUTE_MS, baseMs)),
        createdAt: relativeIso(-19 * MINUTE_MS, baseMs),
      },
      {
        id: "m-4",
        role: "assistant",
        text: "All 5 pre-release checks passed in this sample workspace:\n\n1. Unit tests & effect-tsgo typecheck clean\n2. PrivacyInfo.xcprivacy and Info.plist localized strings verified\n3. iPhone & iPad responsive layouts validated\n\nYou can test the local approval flow directly below.",
        timestamp: formatClockHHMM(minus16m),
        createdAt: minus16m,
        badge: "Approval Ready",
        meta: "5/5 checks passed · 1m 18s",
        files: [DEMO_FILES.releaseChecklist!],
        approval: {
          id: "demo-approval-release-tag",
          title: "Approve sample pre-release tag",
          detail:
            "Simulates approving a gated Release Ops action locally in Demo Workspace (no external publish or network call).",
          targetLabel: "botvis-core & botvis-mobile",
          status: "pending",
        },
      },
    ],
    "demo-conv-2b": [
      {
        id: "m-2b-1",
        role: "assistant",
        text: "Nightly Test & Typecheck completed across @botvis-core and @botvis-mobile with 0 test failures and 0 TypeScript diagnostics.",
        timestamp: formatClockHHMM(minus5h),
        createdAt: minus5h,
        badge: "Scheduled Run",
        meta: "1m 18s · Completed",
        files: [DEMO_FILES.releaseChecklist!],
      },
    ],
    "demo-conv-3": [
      {
        id: "m-5",
        role: "user",
        text: "Verify iPad 13-inch split view columns and compact iPhone bottom dock clearance.",
        timestamp: formatClockHHMM(relativeIso(-2 * HOUR_MS - 3 * MINUTE_MS, baseMs)),
        createdAt: relativeIso(-2 * HOUR_MS - 3 * MINUTE_MS, baseMs),
      },
      {
        id: "m-6",
        role: "assistant",
        text: "Verified both form factors:\n\n• iPadOS: Sidebar + detail split view aligns with safe areas in portrait and landscape\n• iOS Compact: Bottom dock clearance and pull-to-refresh offsets keep buttons tappable without clipping",
        timestamp: formatClockHHMM(minus2h),
        createdAt: minus2h,
        badge: "UI Verified",
        meta: "1 file updated · 36s",
        files: [DEMO_FILES.splitViewSpec!],
      },
    ],
    "demo-conv-3b": [
      {
        id: "m-3b-1",
        role: "user",
        text: "Check card borders and status pill legibility in dark mode.",
        timestamp: formatClockHHMM(relativeIso(-DAY_MS - 42 * MINUTE_MS, baseMs)),
        createdAt: relativeIso(-DAY_MS - 42 * MINUTE_MS, baseMs),
      },
      {
        id: "m-3b-2",
        role: "assistant",
        text: "Checked semantic color tokens across light and dark palettes: card hairlines, muted secondary copy, and amber/emerald/sky status pills all maintain clear contrast.",
        timestamp: formatClockHHMM(minus1d),
        createdAt: minus1d,
        badge: "botvis-web · main",
      },
    ],
    "demo-conv-4": [
      {
        id: "m-7",
        role: "user",
        text: "Run a health check on the sample outbound relay endpoints.",
        timestamp: formatClockHHMM(relativeIso(-49 * MINUTE_MS, baseMs)),
        createdAt: relativeIso(-49 * MINUTE_MS, baseMs),
      },
      {
        id: "m-8",
        role: "assistant",
        text: "All 3 sample outbound-only relay endpoints are healthy:\n\n• us-west: 19ms RTT\n• eu-central: 28ms RTT\n• ap-east: 24ms RTT\n\nDesktop hosts connect outbound only, with zero inbound ports exposed.",
        timestamp: formatClockHHMM(minus48m),
        createdAt: minus48m,
        badge: "3/3 Healthy",
        meta: "19s · Sample probe",
        files: [DEMO_FILES.relayHealthReport!],
      },
    ],
  };

  return {
    nowIso,
    bots,
    projects,
    conversations,
    projectSessions,
    schedules,
    occurrencesByScheduleId,
    messagesByConversationId,
  };
}

const INITIAL_DEMO_STATE = createInitialState();

let demoBotsState: BotRosterItem[] = [...INITIAL_DEMO_STATE.bots];
const DEMO_PROJECTS_INITIAL: ProjectInstance[] = [...INITIAL_DEMO_STATE.projects];
let demoConversationsState: Conversation[] = [...INITIAL_DEMO_STATE.conversations];
let demoProjectSessionsState: DemoProjectSession[] = [...INITIAL_DEMO_STATE.projectSessions];
let demoSchedulesState: Schedule[] = [...INITIAL_DEMO_STATE.schedules];
const demoOccurrencesByScheduleId: Record<string, ScheduleOccurrence[]> = {
  ...INITIAL_DEMO_STATE.occurrencesByScheduleId,
};
const demoMessagesByConversationId: Record<string, DemoChatMessage[]> = {
  ...INITIAL_DEMO_STATE.messagesByConversationId,
};

const DEFAULT_CONVERSATION_BY_BOT_ID: Record<string, string> = {
  "demo-bot-botvis": "demo-conv-1",
  "demo-bot-release": "demo-conv-2",
  "demo-bot-frontend": "demo-conv-3",
  "demo-bot-infra": "demo-conv-4",
};

export function resolveDefaultDemoConversationId(botId: string): string {
  const mapped = DEFAULT_CONVERSATION_BY_BOT_ID[botId];
  if (mapped && demoMessagesByConversationId[mapped]) return mapped;
  const firstConv = demoConversationsState.find((conv) => conv.botId === botId);
  if (firstConv) return firstConv.id;
  return "demo-conv-1";
}

export function getDemoBots(): BotRosterItem[] {
  return [...demoBotsState];
}

export function createDemoBot(input: {
  readonly name: string;
  readonly avatar?: string | undefined;
  readonly customRoleLabel?: string | undefined;
  readonly description?: string | undefined;
  readonly instructions?: string | undefined;
  readonly projectScope?: BotRosterItem["projectScope"] | undefined;
  readonly defaultProvider?: string | undefined;
  readonly defaultModel?: string | undefined;
}): BotRosterItem {
  const now = new Date().toISOString();
  const id = `demo-bot-${Date.now()}`;
  const convId = `demo-conv-${Date.now()}`;
  const trimmedName = input.name.trim();
  const trimmedDesc = input.description?.trim() || undefined;
  const trimmedRole = input.customRoleLabel?.trim() || null;
  const created: BotRosterItem = {
    id,
    name: trimmedName,
    enabled: true,
    avatar: input.avatar?.trim() || null,
    description: trimmedDesc,
    instructions: input.instructions?.trim() || undefined,
    customRoleLabel: trimmedRole,
    role: "domain",
    projectScope: input.projectScope ?? { mode: "all" },
    defaultProvider: input.defaultProvider?.trim() || undefined,
    defaultModel: input.defaultModel?.trim() || undefined,
    provider: input.defaultProvider?.trim() || undefined,
    model: input.defaultModel?.trim() || undefined,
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
  DEFAULT_CONVERSATION_BY_BOT_ID[id] = convId;
  demoConversationsState = [
    {
      id: convId,
      botId: id,
      title: `${trimmedName} · Demo Session`,
      scope: "bot",
      projectId: null,
      lastMessagePreview: trimmedDesc ?? "Ready in Demo Workspace.",
      lastMessageRole: "assistant",
      lastMessageAt: now,
      createdAt: now,
      updatedAt: now,
    },
    ...demoConversationsState,
  ];
  demoMessagesByConversationId[convId] = [
    {
      id: `m-init-${Date.now()}`,
      role: "assistant",
      text: `Hi! I'm ${trimmedName}${trimmedRole ? ` (${trimmedRole})` : ""}. Send a prompt or tap a suggestion below to test this Bot locally in Demo Workspace.`,
      timestamp: formatClockHHMM(now),
      createdAt: now,
      badge: "Demo Preview",
    },
  ];
  notifyDemoListeners();
  return created;
}

export function updateDemoBot(
  botId: string,
  input: {
    readonly name?: string | undefined;
    readonly avatar?: string | null | undefined;
    readonly customRoleLabel?: string | null | undefined;
    readonly description?: string | undefined;
    readonly instructions?: string | undefined;
    readonly projectScope?: BotRosterItem["projectScope"] | undefined;
    readonly defaultInstanceId?: string | null | undefined;
    readonly defaultProvider?: string | null | undefined;
    readonly defaultModel?: string | null | undefined;
    readonly defaultModelOptions?:
      | ReadonlyArray<{ readonly id: string; readonly value: string | boolean }>
      | undefined;
  },
): BotRosterItem {
  const existing = demoBotsState.find((b) => b.id === botId);
  if (!existing) {
    throw new Error(`Demo bot ${botId} not found`);
  }
  const now = new Date().toISOString();
  const updated: BotRosterItem = {
    ...existing,
    ...(input.name !== undefined ? { name: input.name.trim() || existing.name } : {}),
    ...(input.avatar !== undefined ? { avatar: input.avatar } : {}),
    ...(input.customRoleLabel !== undefined ? { customRoleLabel: input.customRoleLabel } : {}),
    ...(input.description !== undefined ? { description: input.description } : {}),
    ...(input.instructions !== undefined ? { instructions: input.instructions } : {}),
    ...(input.projectScope !== undefined ? { projectScope: input.projectScope } : {}),
    ...(input.defaultInstanceId !== undefined
      ? { defaultInstanceId: input.defaultInstanceId }
      : {}),
    ...(input.defaultProvider !== undefined
      ? {
          defaultProvider: input.defaultProvider ?? undefined,
          provider: input.defaultProvider ?? undefined,
        }
      : {}),
    ...(input.defaultModel !== undefined
      ? {
          defaultModel: input.defaultModel ?? undefined,
          model: input.defaultModel ?? undefined,
        }
      : {}),
    ...(input.defaultModelOptions !== undefined
      ? { defaultModelOptions: input.defaultModelOptions }
      : {}),
    updatedAt: now,
  };
  demoBotsState = demoBotsState.map((b) => (b.id === botId ? updated : b));
  notifyDemoListeners();
  return updated;
}

export function deleteDemoBot(botId: string): void {
  if (botId === "bot-default") {
    throw new Error("Default bot cannot be deleted");
  }
  demoBotsState = demoBotsState.filter((b) => b.id !== botId);
  demoConversationsState = demoConversationsState.filter((c) => c.botId !== botId);
  notifyDemoListeners();
}

export function getDemoProjects(): ProjectInstance[] {
  return [...DEMO_PROJECTS_INITIAL];
}

export function getDemoProjectSessions(projectId?: string): DemoProjectSession[] {
  if (!projectId) return [...demoProjectSessionsState];
  return demoProjectSessionsState.filter((session) => session.projectId === projectId);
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
  appearance: { ...DEFAULT_BOT_SIDEBAR_APPEARANCE },
  updatedAt: INITIAL_DEMO_STATE.nowIso,
};

export function getDemoBotSidebarPreferences(): BotSidebarPreferences {
  return {
    pinnedBotIds: [...demoSidebarPreferencesState.pinnedBotIds],
    layout: {
      groups: demoSidebarPreferencesState.layout.groups.map((g) => ({ ...g })),
      botGroupById: { ...demoSidebarPreferencesState.layout.botGroupById },
      botOrder: [...demoSidebarPreferencesState.layout.botOrder],
    },
    appearance: demoSidebarPreferencesState.appearance
      ? {
          ...demoSidebarPreferencesState.appearance,
          hiddenViewModes: [...demoSidebarPreferencesState.appearance.hiddenViewModes],
        }
      : { ...DEFAULT_BOT_SIDEBAR_APPEARANCE },
    updatedAt: demoSidebarPreferencesState.updatedAt,
  };
}

export function updateDemoBotSidebarPreferences(input: {
  readonly pinnedBotIds?: ReadonlyArray<string> | undefined;
  readonly layout?: BotSidebarLayout | undefined;
  readonly appearance?: BotSidebarAppearancePatch | undefined;
}): BotSidebarPreferences {
  demoSidebarPreferencesState = {
    pinnedBotIds:
      input.pinnedBotIds !== undefined
        ? [...input.pinnedBotIds]
        : demoSidebarPreferencesState.pinnedBotIds,
    layout: input.layout !== undefined ? input.layout : demoSidebarPreferencesState.layout,
    appearance:
      input.appearance !== undefined
        ? mergeBotSidebarAppearancePatch(demoSidebarPreferencesState.appearance, input.appearance)
        : demoSidebarPreferencesState.appearance,
    updatedAt: new Date().toISOString(),
  };
  notifyDemoListeners();
  return getDemoBotSidebarPreferences();
}

export function getDemoConversations(): Conversation[] {
  return [...demoConversationsState];
}

export function createDemoConversation(input: {
  readonly botId: string;
  readonly title?: string | undefined;
  readonly projectId?: string | null | undefined;
}): Conversation {
  const now = new Date().toISOString();
  const bot = demoBotsState.find((item) => item.id === input.botId) ?? demoBotsState[0];
  const project = input.projectId
    ? DEMO_PROJECTS_INITIAL.find((item) => item.id === input.projectId)
    : null;
  const convId = `demo-conv-${Date.now()}`;
  const title =
    input.title?.trim() ||
    (project ? `${project.name} · New demo session` : `${bot?.name ?? "Botvis"} · New session`);
  const created: Conversation = {
    id: convId,
    botId: bot?.id ?? input.botId,
    title,
    scope: project ? "project" : "bot",
    projectId: project?.id ?? null,
    lastMessagePreview: "Ready in Demo Workspace. Tap a quick prompt or type a message.",
    lastMessageRole: "assistant",
    lastMessageAt: now,
    createdAt: now,
    updatedAt: now,
  };
  demoConversationsState = [created, ...demoConversationsState];
  demoMessagesByConversationId[convId] = [
    {
      id: `m-new-${Date.now()}`,
      role: "assistant",
      text: project
        ? `Started a local sample session in ${project.name} (${project.workspaceRoot}). Ask about recent checks, inspect sample files, or connect your desktop host to run live agents.`
        : `Started a fresh Demo Workspace session with ${bot?.name ?? "Botvis"}. Try a prompt below or connect a desktop host in Settings.`,
      timestamp: formatClockHHMM(now),
      createdAt: now,
      badge: project ? `${project.name} · main` : "Demo Preview",
    },
  ];
  if (project) {
    demoProjectSessionsState = [
      {
        id: `demo-ps-${Date.now()}`,
        projectId: project.id,
        botId: bot?.id ?? "demo-bot-botvis",
        conversationId: convId,
        title,
        branch: project.defaultBranch ?? "main",
        status: "idle",
        preview: "Started a fresh local sample session.",
        updatedAt: now,
        fileCount: 0,
      },
      ...demoProjectSessionsState,
    ];
  }
  notifyDemoListeners();
  return created;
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
    const enabled = patch.enabled ?? item.enabled;
    updated = {
      ...item,
      ...patch,
      nextRunAt: enabled ? (item.nextRunAt ?? nextHalfHourIso()) : null,
      updatedAt: new Date().toISOString(),
    };
    return updated;
  });
  if (!updated) {
    throw new Error("Demo schedule not found");
  }
  notifyDemoListeners();
  return updated;
}

export function triggerDemoSchedule(scheduleId: string): ScheduleOccurrence {
  const nowMs = Date.now();
  const startedAt = relativeIso(0, nowMs);
  const completedAt = relativeIso(14_000, nowMs);
  const schedule = demoSchedulesState.find((item) => item.id === scheduleId);
  const botId = schedule?.botId ?? "demo-bot-botvis";
  const occurrence: ScheduleOccurrence = {
    id: `demo-occ-${nowMs}`,
    scheduleId,
    botId,
    dedupeKey: `${scheduleId}-${nowMs}`,
    rootTaskId: `demo-task-${nowMs}`,
    resolvedProjectIds: schedule?.targetProjectIds ?? [],
    contextSummary: schedule
      ? `Manual sample run for "${schedule.name}" completed cleanly in Demo Workspace.`
      : "Simulated run completed cleanly in Demo Workspace.",
    scheduledAt: startedAt,
    startedAt,
    completedAt,
    status: "completed",
    error: null,
  };
  const existing = demoOccurrencesByScheduleId[scheduleId] ?? [];
  demoOccurrencesByScheduleId[scheduleId] = [occurrence, ...existing];
  demoSchedulesState = demoSchedulesState.map((item) =>
    item.id === scheduleId ? { ...item, lastRunAt: startedAt, updatedAt: startedAt } : item,
  );
  notifyDemoListeners();
  return occurrence;
}

export function resolveDemoScheduleRunTarget(input: {
  readonly scheduleId: string;
  readonly botId?: string | null | undefined;
}): { readonly botId: string; readonly conversationId: string } {
  const schedule = demoSchedulesState.find((item) => item.id === input.scheduleId);
  const botId = input.botId ?? schedule?.botId ?? "demo-bot-botvis";
  if (input.scheduleId === "demo-sched-1") {
    return { botId: "demo-bot-release", conversationId: "demo-conv-2b" };
  }
  if (input.scheduleId === "demo-sched-3") {
    return { botId: "demo-bot-infra", conversationId: "demo-conv-4" };
  }
  return {
    botId,
    conversationId: resolveDefaultDemoConversationId(botId),
  };
}

export function getDemoMessagesForBot(
  botId: string,
  conversationId?: string | null,
): DemoChatMessage[] {
  const resolvedConvId = conversationId?.trim() || resolveDefaultDemoConversationId(botId);
  return [
    ...(demoMessagesByConversationId[resolvedConvId] ??
      demoMessagesByConversationId[resolveDefaultDemoConversationId(botId)] ??
      demoMessagesByConversationId["demo-conv-1"] ??
      []),
  ];
}

export function getDemoSuggestedPrompts(
  botId: string,
  locale: BotvisMobileLocale,
): ReadonlyArray<string> {
  if (locale === "zh") {
    switch (botId) {
      case "demo-bot-release":
        return ["查看发版检查清单", "检查隐私清单状态", "对比最近测试结果"];
      case "demo-bot-frontend":
        return ["检查小屏适配要点", "查看分栏布局代码", "检查深色模式对比度"];
      case "demo-bot-infra":
        return ["查看节点延迟快照", "检查出站隧道状态", "查看断线重连协议"];
      default:
        return ["查看改动文件与 Diff", "汇总当前活跃任务", "如何连接桌面主机？"];
    }
  }
  switch (botId) {
    case "demo-bot-release":
      return ["Inspect release checklist", "Check privacy manifest", "Summarize nightly tests"];
    case "demo-bot-frontend":
      return [
        "Check 375pt screen spacing",
        "Inspect split-view layout",
        "Review dark theme tokens",
      ];
    case "demo-bot-infra":
      return ["Inspect relay latency JSON", "Verify zero inbound ports", "Review reconnect cursor"];
    default:
      return ["Inspect changed files", "Summarize active tasks", "How do I pair my desktop?"];
  }
}

export function resolveDemoApproval(
  botId: string,
  messageId: string,
  decision: "approved" | "dismissed",
  conversationId?: string | null,
): DemoChatMessage[] {
  const convId = conversationId?.trim() || resolveDefaultDemoConversationId(botId);
  const current = getDemoMessagesForBot(botId, convId);
  const nowIso = new Date().toISOString();
  const updated = current.map((msg) => {
    if (msg.id !== messageId || !msg.approval) return msg;
    return {
      ...msg,
      approval: {
        ...msg.approval,
        status: decision,
      },
    };
  });
  const confirmation: DemoChatMessage = {
    id: `m-approval-${Date.now()}`,
    role: "assistant",
    text:
      decision === "approved"
        ? "Approval recorded locally in Demo Workspace. On a connected Botvis host, Release Ops would proceed with the gated step and post the commit SHA here."
        : "Action dismissed locally in Demo Workspace. No changes were applied.",
    timestamp: formatClockHHMM(nowIso),
    createdAt: nowIso,
    badge: decision === "approved" ? "Approved (Demo)" : "Dismissed (Demo)",
  };
  const next = [...updated, confirmation];
  demoMessagesByConversationId[convId] = next;

  demoBotsState = demoBotsState.map((bot) =>
    bot.id === botId
      ? {
          ...bot,
          needsAction: 0,
          approvals: 0,
          unread: 0,
          hasUnreadCompletion: false,
          lastMessagePreview:
            decision === "approved"
              ? "Sample pre-release approval recorded locally."
              : "Sample pre-release approval dismissed locally.",
          lastMessageAt: nowIso,
          updatedAt: nowIso,
        }
      : bot,
  );
  demoProjectSessionsState = demoProjectSessionsState.map((session) =>
    session.conversationId === convId
      ? {
          ...session,
          status: "idle",
          preview:
            decision === "approved"
              ? "Sample approval confirmed locally."
              : "Sample approval dismissed locally.",
          updatedAt: nowIso,
        }
      : session,
  );
  notifyDemoListeners();
  return next;
}

function buildDemoReply(
  botId: string,
  userText: string,
): {
  readonly text: string;
  readonly badge: string;
  readonly files?: ReadonlyArray<DemoFileArtifact> | undefined;
} {
  const lower = userText.toLowerCase();
  const isZh = /[\u4e00-\u9fff]/.test(userText);

  if (
    lower.includes("pair") ||
    lower.includes("connect") ||
    lower.includes("连接") ||
    lower.includes("配对")
  ) {
    return {
      badge: isZh ? "连接指引" : "Pairing Guide",
      text: isZh
        ? "连接真实桌面主机只需 3 步：\n\n1. 在 Mac/PC 启动 Botvis 桌面端\n2. 点击右上角「连接主机」或前往「设置 → 运行环境」\n3. 扫码配对或输入局域网 / Tailnet / Relay 地址，即可实时驱动本地仓库与代理。"
        : "To connect your real desktop host:\n\n1. Open Botvis Desktop on your Mac or PC\n2. Tap Connect above or open Settings → Environments\n3. Scan the pairing QR code or enter your LAN, Tailnet, or Relay URL.",
    };
  }

  if (lower.includes("privacy") || lower.includes("隐私")) {
    return {
      badge: "botvis-mobile · Privacy",
      text: isZh
        ? "已读取本地示例 PrivacyInfo.xcprivacy：NSPrivacyTracking 为 false，未收集用户追踪数据，仅声明系统必需原因 API。点击下方文件可查看完整内容。"
        : "Checked the sample PrivacyInfo.xcprivacy: NSPrivacyTracking is false with zero collected tracking data types. Tap the attached file to inspect.",
      files: [DEMO_FILES.privacyManifest!],
    };
  }

  if (
    lower.includes("file") ||
    lower.includes("diff") ||
    lower.includes("layout") ||
    lower.includes("spacing") ||
    lower.includes("375") ||
    lower.includes("文件") ||
    lower.includes("小屏") ||
    lower.includes("分栏")
  ) {
    const file =
      botId === "demo-bot-frontend" ? DEMO_FILES.splitViewSpec! : DEMO_FILES.compactLayoutDiff!;
    return {
      badge: "botvis-mobile · Diff",
      text: isZh
        ? `已整理当前示例会话的改动片段（${file.name}），点击下方文件卡片可直接展开查看代码与增删行。`
        : `Attached the relevant sample change (${file.name}). Tap the file card below to inspect the diff preview.`,
      files: [file],
    };
  }

  if (
    lower.includes("relay") ||
    lower.includes("latency") ||
    lower.includes("tunnel") ||
    lower.includes("节点") ||
    lower.includes("延迟") ||
    lower.includes("隧道") ||
    lower.includes("重连")
  ) {
    const file =
      lower.includes("cursor") || lower.includes("reconnect") || lower.includes("重连")
        ? DEMO_FILES.protocolSyncDoc!
        : DEMO_FILES.relayHealthReport!;
    return {
      badge: "botvis-relay · Probe",
      text: isZh
        ? "示例出站隧道探针正常：us-west 19ms、ap-east 24ms、eu-central 28ms，桌面端无需开放任何入站端口。"
        : "Sample outbound-only relay probe is green: us-west 19ms, ap-east 24ms, eu-central 28ms, with zero inbound ports required on desktop.",
      files: [file],
    };
  }

  if (
    lower.includes("check") ||
    lower.includes("release") ||
    lower.includes("test") ||
    lower.includes("清单") ||
    lower.includes("测试") ||
    lower.includes("任务")
  ) {
    return {
      badge: isZh ? "示例汇总" : "Sample Summary",
      text: isZh
        ? "当前离线演示空间概览：\n\n• 4 个示例 Bot（1 个运行中、1 个待确认审批）\n• 5 个示例仓库与 6 条活跃/历史会话\n• 4 个定时任务（支持立即模拟运行与近 7 天记录展开）"
        : "Current offline Demo Workspace summary:\n\n• 4 sample Bots (1 active, 1 awaiting local approval)\n• 5 sample repositories with 6 interactive sessions\n• 4 scheduled tasks with simulated Run Now and 7-day history",
      files: [DEMO_FILES.releaseChecklist!],
    };
  }

  return {
    badge: isZh ? "演示预览" : "Demo Preview",
    text: isZh
      ? `已在离线演示空间收到你的消息：「${userText}」。\n\n点击上方「连接主机」配置桌面环境后，即可将这条指令实时发送到本地仓库与编码代理执行。`
      : `Received in Demo Workspace: "${userText}"\n\nTap Connect above (or open Settings → Environments) to run this prompt live against your local repositories and coding agents.`,
  };
}

export function appendDemoMessage(
  botId: string,
  userText: string,
  conversationId?: string | null,
): DemoChatMessage[] {
  const convId = conversationId?.trim() || resolveDefaultDemoConversationId(botId);
  const current = getDemoMessagesForBot(botId, convId);
  const nowIso = new Date().toISOString();
  const hhmm = formatClockHHMM(nowIso);
  const userMsg: DemoChatMessage = {
    id: `m-user-${Date.now()}`,
    role: "user",
    text: userText,
    timestamp: hhmm,
    createdAt: nowIso,
  };
  const reply = buildDemoReply(botId, userText);
  const replyMsg: DemoChatMessage = {
    id: `m-bot-${Date.now() + 1}`,
    role: "assistant",
    text: reply.text,
    timestamp: hhmm,
    createdAt: nowIso,
    badge: reply.badge,
    files: reply.files,
  };
  const next = [...current, userMsg, replyMsg];
  demoMessagesByConversationId[convId] = next;
  demoBotsState = demoBotsState.map((bot) =>
    bot.id === botId
      ? {
          ...bot,
          lastMessagePreview: reply.text.split("\n")[0] ?? reply.text,
          lastMessageAt: nowIso,
          updatedAt: nowIso,
        }
      : bot,
  );
  demoConversationsState = demoConversationsState.map((conv) =>
    conv.id === convId
      ? {
          ...conv,
          lastMessagePreview: reply.text.split("\n")[0] ?? reply.text,
          lastMessageRole: "assistant",
          lastMessageAt: nowIso,
          updatedAt: nowIso,
        }
      : conv,
  );
  notifyDemoListeners();
  return next;
}
