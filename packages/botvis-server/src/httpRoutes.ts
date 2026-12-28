import type { HttpRouteContribution } from "../../../apps/server/src/extensionApi.ts";
import { BOTVIS_ACCOUNT_ROUTES } from "./routes-accounts.ts";
import { BOTVIS_ASSET_HUB_ROUTES } from "./routes-asset-hub.ts";
import { BOTVIS_ASSET_ROUTES } from "./routes-assets.ts";
import { BOTVIS_CHATGPT_DOT_ROUTES } from "./routes-chatgpt-dot.ts";
import { BOTVIS_CONNECTOR_ROUTES } from "./routes-connectors.ts";
import { BOTVIS_DEVELOPER_CENTER_ROUTES } from "./routes-developer-center.ts";
import { BOTVIS_DEVELOPER_SANDBOX_ROUTES } from "./routes-developer-sandbox.ts";
import { BOTVIS_DEVELOPER_WORKSPACE_ROUTES } from "./routes-developer-workspace.ts";
import { BOTVIS_DISCOVERY_ROUTES } from "./routes-discovery.ts";
import { BOTVIS_FEEDBACK_ROUTES } from "./routes-feedback.ts";
import { BOTVIS_GATEWAY_ROUTES } from "./routes-gateway.ts";
import { BOTVIS_GETTOKEN_ROUTES } from "./routes-gettoken.ts";
import { BOTVIS_GOVERNANCE_ROUTES } from "./routes-governance.ts";
import { BOTVIS_ONTOLOGY_ROUTES } from "./routes-ontology.ts";
import { BOTVIS_OS_PLATFORM_ROUTES } from "./routes-os-platform.ts";
import { BOTVIS_PROACTIVE_ROUTES } from "./routes-proactive.ts";
import { BOTVIS_QUICK_COMMAND_ROUTES } from "./routes-quick-commands.ts";
import { BOTVIS_RUN_SCHEDULE_ROUTES } from "./routes-runs-schedules.ts";
import { BOTVIS_SSH_HOST_ROUTES } from "./routes-ssh-hosts.ts";
import { BOTVIS_TASK_ROUTES } from "./routes-tasks.ts";
import { BOTVIS_VAULT_ROUTES } from "./routes-vault.ts";
import { THREAD_DIAGNOSE_MEMORY_ROUTE } from "./sessionAnomalyDiagnostics.ts";

export { BOTVIS_DISCOVERY_ROUTES } from "./routes-discovery.ts";
export { BOTVIS_TASK_ROUTES } from "./routes-tasks.ts";
export { BOTVIS_RUN_SCHEDULE_ROUTES } from "./routes-runs-schedules.ts";
export { BOTVIS_ACCOUNT_ROUTES } from "./routes-accounts.ts";
export { BOTVIS_ASSET_HUB_ROUTES } from "./routes-asset-hub.ts";
export { BOTVIS_GOVERNANCE_ROUTES } from "./routes-governance.ts";
export { BOTVIS_ONTOLOGY_ROUTES } from "./routes-ontology.ts";
export { BOTVIS_OS_PLATFORM_ROUTES } from "./routes-os-platform.ts";
export { BOTVIS_PROACTIVE_ROUTES } from "./routes-proactive.ts";
export { BOTVIS_QUICK_COMMAND_ROUTES } from "./routes-quick-commands.ts";
export { BOTVIS_SSH_HOST_ROUTES } from "./routes-ssh-hosts.ts";
export { BOTVIS_VAULT_ROUTES } from "./routes-vault.ts";
export { BOTVIS_FEEDBACK_ROUTES } from "./routes-feedback.ts";
export { BOTVIS_GATEWAY_ROUTES } from "./routes-gateway.ts";
export { BOTVIS_GETTOKEN_ROUTES } from "./routes-gettoken.ts";
export { BOTVIS_ASSET_ROUTES } from "./routes-assets.ts";
export { BOTVIS_CHATGPT_DOT_ROUTES } from "./routes-chatgpt-dot.ts";
export { BOTVIS_CONNECTOR_ROUTES } from "./routes-connectors.ts";
export { BOTVIS_DEVELOPER_CENTER_ROUTES } from "./routes-developer-center.ts";
export { BOTVIS_DEVELOPER_WORKSPACE_ROUTES } from "./routes-developer-workspace.ts";
export { BOTVIS_DEVELOPER_SANDBOX_ROUTES } from "./routes-developer-sandbox.ts";

export const BOTVIS_HTTP_ROUTE_CONTRIBUTIONS: ReadonlyArray<HttpRouteContribution> = [
  ...BOTVIS_DISCOVERY_ROUTES,
  ...BOTVIS_TASK_ROUTES,
  ...BOTVIS_RUN_SCHEDULE_ROUTES,
  ...BOTVIS_ACCOUNT_ROUTES,
  ...BOTVIS_ASSET_HUB_ROUTES,
  ...BOTVIS_GOVERNANCE_ROUTES,
  ...BOTVIS_ONTOLOGY_ROUTES,
  ...BOTVIS_OS_PLATFORM_ROUTES,
  ...BOTVIS_PROACTIVE_ROUTES,
  ...BOTVIS_QUICK_COMMAND_ROUTES,
  ...BOTVIS_SSH_HOST_ROUTES,
  ...BOTVIS_VAULT_ROUTES,
  ...BOTVIS_FEEDBACK_ROUTES,
  ...BOTVIS_GATEWAY_ROUTES,
  ...BOTVIS_GETTOKEN_ROUTES,
  ...BOTVIS_ASSET_ROUTES,
  ...BOTVIS_CHATGPT_DOT_ROUTES,
  ...BOTVIS_CONNECTOR_ROUTES,
  ...BOTVIS_DEVELOPER_CENTER_ROUTES,
  ...BOTVIS_DEVELOPER_WORKSPACE_ROUTES,
  ...BOTVIS_DEVELOPER_SANDBOX_ROUTES,
  THREAD_DIAGNOSE_MEMORY_ROUTE,
];
