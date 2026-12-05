import { BOTVIS_EXTENSION_OWNER_ID } from "@botvis/contracts";
import {
  defineExperimentalServerFeature,
  eraseExperimentalServerLayer,
} from "../../../apps/server/src/extensionApi.ts";
import { BOTVIS_HTTP_ROUTE_CONTRIBUTIONS } from "./httpRoutes.ts";
import { BOTVIS_RPC_CONTRIBUTION } from "./rpc.ts";
import { BotvisControlPlaneLive } from "./runtime.ts";
import { BotvisTelemetryPingLive } from "./telemetry/index.ts";

export const BOTVIS_SERVER_FEATURE = defineExperimentalServerFeature({
  id: BOTVIS_EXTENSION_OWNER_ID,
  version: 1,
  layers: [
    {
      id: "botvis-control-plane",
      ownerId: BOTVIS_EXTENSION_OWNER_ID,
      version: 1,
      layer: eraseExperimentalServerLayer(BotvisControlPlaneLive),
    },
    {
      id: "botvis-telemetry",
      ownerId: BOTVIS_EXTENSION_OWNER_ID,
      version: 1,
      layer: eraseExperimentalServerLayer(BotvisTelemetryPingLive),
    },
  ],
  httpRoutes: BOTVIS_HTTP_ROUTE_CONTRIBUTIONS,
  rpc: [BOTVIS_RPC_CONTRIBUTION],
});
