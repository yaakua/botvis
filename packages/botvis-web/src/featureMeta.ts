/**
 * Pure declarative metadata for `BOTVIS_WEB_FEATURE` (routes, navigation,
 * settings, right-panel surface). Consumed by `feature.tsx` so registration
 * invariants can be validated without mounting React or DOM dependencies.
 */
export const BOTVIS_WEB_FEATURE_META = {
  id: "botvis.web",
  version: 1,
  routes: [
    { id: "botvis.hub", path: "/botvis" as const },
    { id: "botvis.sessions", path: "/sessions" as const },
    { id: "botvis.inbox", path: "/inbox" as const },
    { id: "botvis.portfolio", path: "/portfolio" as const },
    { id: "botvis.schedules", path: "/schedules" as const },
    { id: "botvis.approvals", path: "/approvals" as const },
    { id: "botvis.vault", path: "/vault" as const },
    { id: "botvis.ontology", path: "/ontology" as const },
    { id: "botvis.asset-hub", path: "/asset-hub" as const },
    { id: "botvis.assets", path: "/assets" as const },
    { id: "botvis.bot-store", path: "/bot-store" as const },
    { id: "botvis.developer-center", path: "/developer-center" as const },
    { id: "botvis.connectors", path: "/connectors" as const },
    { id: "botvis.feedback", path: "/feedback" as const },
  ],
  navigation: [] as const,
  settings: [
    {
      id: "botvis.account",
      label: "Account",
      path: "/settings/botvis-account" as const,
      order: 1,
    },
    {
      id: "botvis.connectors",
      label: "Connectors",
      path: "/settings/botvis-connectors" as const,
      order: 48,
    },
    {
      id: "botvis",
      label: "Approvals & Ops",
      path: "/settings/botvis" as const,
      order: 50,
    },
    {
      id: "botvis.vault",
      label: "Vault & Migration",
      path: "/settings/botvis-vault" as const,
      order: 52,
    },
    {
      id: "botvis.asset-hub",
      label: "Data Hub",
      path: "/settings/botvis-asset-hub" as const,
      order: 54,
    },
  ],
  rightPanelSurfaces: [
    {
      id: "botvis.handoff",
      label: "Botvis Handoff",
      description: "Cross-provider handoffs, approvals, and linked Botvis tasks.",
      shortcut: "H" as const,
    },
    {
      id: "botvis.quick-commands",
      label: "Quick Commands",
      description: "Project quick script commands, AI command proposals, and live structured logs.",
      shortcut: "Q" as const,
    },
    {
      id: "botvis.bot-tasks",
      label: "Bot Tasks",
      description: "Tasks dispatched by this Bot, pending confirmations, and recent completions.",
      shortcut: "J" as const,
    },
    {
      id: "botvis.bot-schedules",
      label: "Schedules",
      description: "Scheduled tasks linked to this Bot and their recent execution history.",
      shortcut: "C" as const,
    },
    {
      id: "botvis.bot-systems",
      label: "Systems",
      description: "Managed business systems, built-in MCP tools, and embedded management UIs.",
      shortcut: "S" as const,
    },
    {
      id: "botvis.bot-connectors",
      label: "Connectors",
      description: "Connectors, MCP bindings, and capability models linked to this Bot.",
      shortcut: "N" as const,
    },
  ],
} as const;
