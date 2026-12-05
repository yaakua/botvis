export const BOTVIS_RPC_CONTRACT_VERSION = 1 as const;
export const BOTVIS_RPC_NAMESPACE = "botvis" as const;
export const BOTVIS_RPC_CAPABILITY_ID = "botvis.rpc.v1" as const;
export const BOTVIS_RPC_CAPABILITY = {
  id: BOTVIS_RPC_CAPABILITY_ID,
  version: BOTVIS_RPC_CONTRACT_VERSION,
} as const;

export const BOTVIS_RPC_METHODS = {
  // Project Root Groups & Discovery (Section 7, 14.1)
  rootGroupsList: `${BOTVIS_RPC_NAMESPACE}.rootGroups.list`,
  rootGroupsCreate: `${BOTVIS_RPC_NAMESPACE}.rootGroups.create`,
  rootGroupsDelete: `${BOTVIS_RPC_NAMESPACE}.rootGroups.delete`,
  rootGroupsScan: `${BOTVIS_RPC_NAMESPACE}.rootGroups.scan`,
  rootGroupsCandidates: `${BOTVIS_RPC_NAMESPACE}.rootGroups.candidates`,
  candidatesConfirm: `${BOTVIS_RPC_NAMESPACE}.candidates.confirm`,
  candidatesIgnore: `${BOTVIS_RPC_NAMESPACE}.candidates.ignore`,
  candidatesMarkFolder: `${BOTVIS_RPC_NAMESPACE}.candidates.markFolder`,

  // Project Registry & Health (Section 7, 14.1)
  projectsList: `${BOTVIS_RPC_NAMESPACE}.projects.list`,
  projectsSearch: `${BOTVIS_RPC_NAMESPACE}.projects.search`,
  projectsGet: `${BOTVIS_RPC_NAMESPACE}.projects.get`,
  projectsUpdate: `${BOTVIS_RPC_NAMESPACE}.projects.update`,
  projectsHealth: `${BOTVIS_RPC_NAMESPACE}.projects.health`,
  projectsObserveHealth: `${BOTVIS_RPC_NAMESPACE}.projects.observeHealth`,
  projectsSessions: `${BOTVIS_RPC_NAMESPACE}.projects.sessions`,

  // Bots & Supervisor Routing (Section 8, 14.2)
  botsList: `${BOTVIS_RPC_NAMESPACE}.bots.list`,
  botsUpsert: `${BOTVIS_RPC_NAMESPACE}.bots.upsert`,
  botsActivity: `${BOTVIS_RPC_NAMESPACE}.bots.activity`,
  routerRoute: `${BOTVIS_RPC_NAMESPACE}.router.route`,
  routerDelegate: `${BOTVIS_RPC_NAMESPACE}.router.delegate`,

  // Conversations, Tasks, Inbox & Read Receipts (Section 9, 14.2)
  conversationsList: `${BOTVIS_RPC_NAMESPACE}.conversations.list`,
  conversationsCreate: `${BOTVIS_RPC_NAMESPACE}.conversations.create`,
  conversationsMessages: `${BOTVIS_RPC_NAMESPACE}.conversations.messages`,
  conversationsTimeline: `${BOTVIS_RPC_NAMESPACE}.conversations.timeline`,
  tasksList: `${BOTVIS_RPC_NAMESPACE}.tasks.list`,
  tasksCreate: `${BOTVIS_RPC_NAMESPACE}.tasks.create`,
  tasksCreateChild: `${BOTVIS_RPC_NAMESPACE}.tasks.createChild`,
  tasksInbox: `${BOTVIS_RPC_NAMESPACE}.tasks.inbox`,
  tasksMarkRead: `${BOTVIS_RPC_NAMESPACE}.tasks.markRead`,
  tasksBatch: `${BOTVIS_RPC_NAMESPACE}.tasks.batch`,
  tasksTimeline: `${BOTVIS_RPC_NAMESPACE}.tasks.timeline`,

  // Schedules & Occurrences (Section 9.5)
  schedulesList: `${BOTVIS_RPC_NAMESPACE}.schedules.list`,
  schedulesUpsert: `${BOTVIS_RPC_NAMESPACE}.schedules.upsert`,
  schedulesOccurrences: `${BOTVIS_RPC_NAMESPACE}.schedules.occurrences`,
  schedulesTrigger: `${BOTVIS_RPC_NAMESPACE}.schedules.trigger`,

  // Cross-Provider Handoffs & Runs (Section 10, 14.3)
  handoffsCreate: `${BOTVIS_RPC_NAMESPACE}.handoffs.create`,
  handoffsList: `${BOTVIS_RPC_NAMESPACE}.handoffs.list`,
  runsStatus: `${BOTVIS_RPC_NAMESPACE}.runs.status`,
  runsPause: `${BOTVIS_RPC_NAMESPACE}.runs.pause`,
  runsResume: `${BOTVIS_RPC_NAMESPACE}.runs.resume`,
  runsCancel: `${BOTVIS_RPC_NAMESPACE}.runs.cancel`,

  // Multi-Account, Quotas & Leases (Section 11, 14.4)
  providersList: `${BOTVIS_RPC_NAMESPACE}.providers.list`,
  accountsList: `${BOTVIS_RPC_NAMESPACE}.accounts.list`,
  accountsUpsert: `${BOTVIS_RPC_NAMESPACE}.accounts.upsert`,
  accountsHealthCheck: `${BOTVIS_RPC_NAMESPACE}.accounts.healthCheck`,
  usageSummary: `${BOTVIS_RPC_NAMESPACE}.usage.summary`,
  leasesReserve: `${BOTVIS_RPC_NAMESPACE}.leases.reserve`,
  leasesRelease: `${BOTVIS_RPC_NAMESPACE}.leases.release`,

  // Approvals, Audit, Memory, Events, Projections & Backup (Section 12, 14.4, 18)
  approvalsList: `${BOTVIS_RPC_NAMESPACE}.approvals.list`,
  approvalsDecide: `${BOTVIS_RPC_NAMESPACE}.approvals.decide`,
  auditList: `${BOTVIS_RPC_NAMESPACE}.audit.list`,
  memoriesList: `${BOTVIS_RPC_NAMESPACE}.memories.list`,
  memoriesUpsert: `${BOTVIS_RPC_NAMESPACE}.memories.upsert`,
  eventsList: `${BOTVIS_RPC_NAMESPACE}.events.list`,
  notificationsList: `${BOTVIS_RPC_NAMESPACE}.notifications.list`,
  projectionsRebuild: `${BOTVIS_RPC_NAMESPACE}.projections.rebuild`,
  backupExport: `${BOTVIS_RPC_NAMESPACE}.backup.export`,
  backupRestore: `${BOTVIS_RPC_NAMESPACE}.backup.restore`,
} as const;

export type BotvisRpcMethod = (typeof BOTVIS_RPC_METHODS)[keyof typeof BOTVIS_RPC_METHODS];
