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
    { id: "botvis.inbox", path: "/inbox" as const },
    { id: "botvis.portfolio", path: "/portfolio" as const },
    { id: "botvis.schedules", path: "/schedules" as const },
    { id: "botvis.approvals", path: "/approvals" as const },
    { id: "botvis.vault", path: "/vault" as const },
    { id: "botvis.ontology", path: "/ontology" as const },
  ],
  navigation: [] as const,
  settings: [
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
      id: "botvis.schedules",
      label: "Bot Schedules",
      path: "/settings/botvis-schedules" as const,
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
  ],
} as const;
