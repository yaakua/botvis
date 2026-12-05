/**
 * Local bridge for `@botvis/contracts` runtime constants so `packages/botvis-web`
 * compiles and executes unit tests cleanly both before and after workspace `pnpm install`.
 */
export {
  BOT_TOOL_NAMES,
  BOTVIS_BRAND,
  BOTVIS_EXTENSION_OWNER_ID,
  BOTVIS_HTTP_BASE_PATH,
  BOTVIS_HTTP_ROUTES,
  BOTVIS_RPC_CAPABILITY,
  BOTVIS_RPC_METHODS,
  BOTVIS_RPC_NAMESPACE,
  INBOX_STATUS_RANK,
  SUPERVISOR_TOOL_NAMES,
} from "../../botvis-contracts/src/index.ts";
