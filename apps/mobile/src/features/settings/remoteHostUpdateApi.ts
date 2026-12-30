import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import {
  HOST_UPDATE_API_PATHS,
  parseRemoteHostUpdateActionResponse,
  parseRemoteHostUpdateCheckResponse,
  parseRemoteHostUpdateState,
  type RemoteHostUpdateActionResponse,
  type RemoteHostUpdateCheckResponse,
  type RemoteHostUpdateState,
} from "@t3tools/client-runtime/host-update";
import {
  executeConnectedEnvironmentJsonRequest,
  type ExecuteConnectedEnvironmentJsonRequestInput,
} from "@t3tools/client-runtime/state/environmentHttpAuth";
import {
  createEnvironmentCommand,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts";
import { msg } from "gt-react-native";

import { connectionAtomRuntime } from "../../connection/runtime";
import { m } from "../../i18n/messages";
import { appAtomRegistry } from "../../state/atom-registry";
import { isBotvisDemoEnvironmentId } from "../botvis/demoWorkspace";

const executeHostUpdateJsonCommand = createEnvironmentCommand(connectionAtomRuntime, {
  label: "hostUpdateJsonRequest",
  execute: (input: ExecuteConnectedEnvironmentJsonRequestInput) =>
    executeConnectedEnvironmentJsonRequest(input),
});

function extractHttpStatus(error: unknown): number | null {
  if (!error || typeof error !== "object") return null;
  const rec = error as Record<string, unknown>;
  if (typeof rec.status === "number") return rec.status;
  if (typeof rec.statusCode === "number") return rec.statusCode;
  const response = rec.response;
  if (
    response &&
    typeof response === "object" &&
    typeof (response as { status?: unknown }).status === "number"
  ) {
    return (response as { status: number }).status;
  }
  const message = typeof rec.message === "string" ? rec.message : "";
  const match = /\b(404|501)\b/.exec(message);
  return match ? Number(match[1]) : null;
}

async function requestHostUpdateJson(
  environmentId: EnvironmentId,
  input: ExecuteConnectedEnvironmentJsonRequestInput,
): Promise<unknown> {
  const result = await runAtomCommand(
    appAtomRegistry,
    executeHostUpdateJsonCommand,
    { environmentId, input },
    { reportFailure: false },
  );
  if (result._tag !== "Success") {
    const failure = squashAtomCommandFailure(result);
    if (failure instanceof Error) {
      throw failure;
    }
    throw new Error(errorDisplayMessage(failure, m) ?? m(msg("Request failed")));
  }
  return result.value;
}

export type RemoteHostUpdateStateResult =
  | { readonly supported: true; readonly host: RemoteHostUpdateState }
  | { readonly supported: false; readonly host: null };

export async function fetchRemoteHostUpdateState(
  environmentId: EnvironmentId,
): Promise<RemoteHostUpdateStateResult> {
  if (isBotvisDemoEnvironmentId(environmentId)) {
    return { supported: false, host: null };
  }
  try {
    const payload = await requestHostUpdateJson(environmentId, {
      method: "GET",
      path: HOST_UPDATE_API_PATHS.state,
    });
    const host = parseRemoteHostUpdateState(payload);
    if (!host) {
      return { supported: false, host: null };
    }
    return { supported: true, host };
  } catch (error) {
    const status = extractHttpStatus(error);
    if (status === 404 || status === 501) {
      return { supported: false, host: null };
    }
    throw error;
  }
}

export async function checkRemoteHostUpdate(
  environmentId: EnvironmentId,
): Promise<RemoteHostUpdateCheckResponse> {
  const payload = await requestHostUpdateJson(environmentId, {
    method: "POST",
    path: HOST_UPDATE_API_PATHS.check,
  });
  const parsed = parseRemoteHostUpdateCheckResponse(payload);
  if (!parsed) {
    throw new Error(m(msg("The host returned an unexpected update status.")));
  }
  return parsed;
}

export async function downloadRemoteHostUpdate(
  environmentId: EnvironmentId,
): Promise<RemoteHostUpdateActionResponse> {
  const payload = await requestHostUpdateJson(environmentId, {
    method: "POST",
    path: HOST_UPDATE_API_PATHS.download,
  });
  const parsed = parseRemoteHostUpdateActionResponse(payload);
  if (!parsed) {
    throw new Error(m(msg("The host returned an unexpected update status.")));
  }
  return parsed;
}

export async function installRemoteHostUpdate(
  environmentId: EnvironmentId,
  expectedVersion?: string,
): Promise<RemoteHostUpdateActionResponse> {
  const payload = await requestHostUpdateJson(environmentId, {
    method: "POST",
    path: HOST_UPDATE_API_PATHS.install,
    body: expectedVersion ? { expectedVersion } : {},
  });
  const parsed = parseRemoteHostUpdateActionResponse(payload);
  if (!parsed) {
    throw new Error(m(msg("The host returned an unexpected update status.")));
  }
  return parsed;
}

export async function applyRemoteHostPendingOta(
  environmentId: EnvironmentId,
  expectedVersion?: string,
): Promise<RemoteHostUpdateActionResponse> {
  const payload = await requestHostUpdateJson(environmentId, {
    method: "POST",
    path: HOST_UPDATE_API_PATHS.applyOta,
    body: expectedVersion ? { expectedVersion } : {},
  });
  const parsed = parseRemoteHostUpdateActionResponse(payload);
  if (!parsed) {
    throw new Error(m(msg("The host returned an unexpected update status.")));
  }
  return parsed;
}

export async function scheduleRemoteHostInstallWhenIdle(
  environmentId: EnvironmentId,
  scheduled: boolean,
): Promise<RemoteHostUpdateState> {
  const payload = await requestHostUpdateJson(environmentId, {
    method: "POST",
    path: HOST_UPDATE_API_PATHS.scheduleIdle,
    body: { scheduled },
  });
  const parsed = parseRemoteHostUpdateState(payload);
  if (!parsed) {
    throw new Error(m(msg("The host returned an unexpected update status.")));
  }
  return parsed;
}
