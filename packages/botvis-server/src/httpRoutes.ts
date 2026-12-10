import type { HttpRouteContribution } from "../../../apps/server/src/extensionApi.ts";
import { BOTVIS_ACCOUNT_ROUTES } from "./routes-accounts.ts";
import { BOTVIS_DISCOVERY_ROUTES } from "./routes-discovery.ts";
import { BOTVIS_GOVERNANCE_ROUTES } from "./routes-governance.ts";
import { BOTVIS_ONTOLOGY_ROUTES } from "./routes-ontology.ts";
import { BOTVIS_QUICK_COMMAND_ROUTES } from "./routes-quick-commands.ts";
import { BOTVIS_RUN_SCHEDULE_ROUTES } from "./routes-runs-schedules.ts";
import { BOTVIS_SSH_HOST_ROUTES } from "./routes-ssh-hosts.ts";
import { BOTVIS_TASK_ROUTES } from "./routes-tasks.ts";
import { BOTVIS_VAULT_ROUTES } from "./routes-vault.ts";

export { BOTVIS_DISCOVERY_ROUTES } from "./routes-discovery.ts";
export { BOTVIS_TASK_ROUTES } from "./routes-tasks.ts";
export { BOTVIS_RUN_SCHEDULE_ROUTES } from "./routes-runs-schedules.ts";
export { BOTVIS_ACCOUNT_ROUTES } from "./routes-accounts.ts";
export { BOTVIS_GOVERNANCE_ROUTES } from "./routes-governance.ts";
export { BOTVIS_ONTOLOGY_ROUTES } from "./routes-ontology.ts";
export { BOTVIS_QUICK_COMMAND_ROUTES } from "./routes-quick-commands.ts";
export { BOTVIS_SSH_HOST_ROUTES } from "./routes-ssh-hosts.ts";
export { BOTVIS_VAULT_ROUTES } from "./routes-vault.ts";

export const BOTVIS_HTTP_ROUTE_CONTRIBUTIONS: ReadonlyArray<HttpRouteContribution> = [
  ...BOTVIS_DISCOVERY_ROUTES,
  ...BOTVIS_TASK_ROUTES,
  ...BOTVIS_RUN_SCHEDULE_ROUTES,
  ...BOTVIS_ACCOUNT_ROUTES,
  ...BOTVIS_GOVERNANCE_ROUTES,
  ...BOTVIS_ONTOLOGY_ROUTES,
  ...BOTVIS_QUICK_COMMAND_ROUTES,
  ...BOTVIS_SSH_HOST_ROUTES,
  ...BOTVIS_VAULT_ROUTES,
];
