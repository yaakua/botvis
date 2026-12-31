// @effect-diagnostics nodeBuiltinImport:off globalDate:off
import type * as NodeHttp from "node:http";
import type { DistributionTargetStatus, DistributionReadbackField } from "@botvis/contracts";
import type { LocalAssetHubStore } from "@botvis/execution";

export interface DistributionHttpContext {
  readonly req: NodeHttp.IncomingMessage;
  readonly res: NodeHttp.ServerResponse;
  readonly pathname: string;
  readonly method: string;
  readonly store: LocalAssetHubStore;
  readonly hubApiToken: string;
  readonly readJsonBody: <T extends Record<string, unknown>>(
    req: NodeHttp.IncomingMessage,
  ) => Promise<T>;
  readonly writeJson: (res: NodeHttp.ServerResponse, statusCode: number, payload: unknown) => void;
  readonly onMutated?: ((eventName: string, payload?: Record<string, unknown>) => void) | undefined;
}

function extractBearerToken(req: NodeHttp.IncomingMessage): string | null {
  const authHeader = req.headers.authorization;
  if (typeof authHeader !== "string") return null;
  const trimmed = authHeader.trim();
  if (!trimmed.toLowerCase().startsWith("bearer ")) return null;
  const token = trimmed.slice(7).trim();
  return token || null;
}

export async function handleDistributionExecutorHttp(
  ctx: DistributionHttpContext,
): Promise<boolean> {
  const { req, res, pathname, method, store, hubApiToken, readJsonBody, writeJson, onMutated } =
    ctx;
  if (!pathname.startsWith("/api/distribution/executors/")) return false;

  // Handshake requires either Hub API Token OR one-time pairing code (never bare loopback!)
  if (method === "POST" && pathname === "/api/distribution/executors/handshake") {
    const bearer = extractBearerToken(req);
    const pairingCodeRaw = req.headers["x-botvis-pairing-code"];
    const pairingCode = typeof pairingCodeRaw === "string" ? pairingCodeRaw.trim() : "";

    const authorizedByHubToken = Boolean(bearer && bearer === hubApiToken);
    const authorizedByCode =
      !authorizedByHubToken && pairingCode
        ? store.distribution.consumePairingCode(pairingCode)
        : false;

    if (!authorizedByHubToken && !authorizedByCode) {
      writeJson(res, 401, {
        ok: false,
        error:
          "Unauthorized: valid Bearer API token or one-time X-Botvis-Pairing-Code is required.",
      });
      return true;
    }

    const body = await readJsonBody<{
      protocol_version?: string;
      name?: string;
      browser_instance?: string;
      browser_name?: string;
      browser_version?: string;
      extension_version?: string;
      supported_platforms?: string[];
      capabilities?: Record<string, Record<string, string>>;
    }>(req);

    try {
      const result = store.distribution.registerExecutorHandshake({
        protocol_version: String(body.protocol_version ?? ""),
        name: body.name,
        browser_instance: String(body.browser_instance ?? "default"),
        browser_name: body.browser_name ?? null,
        browser_version: body.browser_version ?? null,
        extension_version: body.extension_version ?? null,
        supported_platforms: body.supported_platforms,
        capabilities: body.capabilities,
      });
      onMutated?.("asset_hub.distribution.executor_paired", {
        executorId: result.executor_id,
      });
      writeJson(res, 201, { ok: true, ...result });
    } catch (err) {
      const e = err as Error & { status?: number; code?: string };
      writeJson(res, e.status ?? 400, {
        ok: false,
        code: e.code ?? "HANDSHAKE_FAILED",
        error: e.message,
      });
    }
    return true;
  }

  // All remaining executor endpoints require an active executor_token
  const executorToken = extractBearerToken(req);
  const executor = executorToken
    ? store.distribution.authenticateExecutorToken(executorToken)
    : null;
  if (!executor) {
    writeJson(res, 401, {
      ok: false,
      error: "Unauthorized: valid paired executor token is required.",
    });
    return true;
  }

  try {
    if (method === "POST" && pathname === "/api/distribution/executors/heartbeat") {
      const result = store.distribution.heartbeatExecutor(executor.executor_id);
      writeJson(res, 200, {
        ...result,
        executor_id: executor.executor_id,
        flags: store.distribution.getFlags(),
      });
      return true;
    }

    if (method === "GET" && pathname === "/api/distribution/executors/targets") {
      const targets = store.distribution.listTargetsForExecutor();
      writeJson(res, 200, { ok: true, targets });
      return true;
    }

    if (method === "POST" && pathname === "/api/distribution/executors/claim") {
      const body = await readJsonBody<{ platforms?: string[]; plan_id?: string }>(req);
      const claimed = store.distribution.claimNextTarget(executor.executor_id, {
        platforms: Array.isArray(body.platforms) ? body.platforms.map(String) : undefined,
        plan_id: typeof body.plan_id === "string" ? body.plan_id : undefined,
      });
      if (!claimed) {
        writeJson(res, 200, { ok: true, claimed: null });
        return true;
      }
      onMutated?.("asset_hub.distribution.target_claimed", {
        targetId: claimed.target.id,
        executorId: executor.executor_id,
      });
      writeJson(res, 200, { ok: true, claimed });
      return true;
    }

    const assetsMatch = /^\/api\/distribution\/executors\/target-assets\/([^/]+)$/.exec(pathname);
    if (method === "GET" && assetsMatch) {
      const targetId = decodeURIComponent(assetsMatch[1]!);
      const leaseTokenRaw = req.headers["x-botvis-lease-token"];
      const leaseToken = typeof leaseTokenRaw === "string" ? leaseTokenRaw.trim() : "";
      const result = store.distribution.getTargetAssetsForExecutor(
        executor.executor_id,
        targetId,
        leaseToken,
      );
      writeJson(res, 200, { ok: true, ...result });
      return true;
    }

    if (method === "POST" && pathname === "/api/distribution/executors/progress") {
      const body = await readJsonBody<{
        target_id?: string;
        lease_token?: string;
        expected_state_version?: number;
        stage?: DistributionTargetStatus;
        external_action_starting?: boolean;
        message?: string;
        evidence?: Record<string, unknown>;
      }>(req);
      const target = store.distribution.reportProgress(executor.executor_id, {
        target_id: String(body.target_id ?? ""),
        lease_token: String(body.lease_token ?? ""),
        expected_state_version:
          typeof body.expected_state_version === "number" ? body.expected_state_version : undefined,
        stage: body.stage,
        external_action_starting: Boolean(body.external_action_starting),
        message: body.message,
        evidence: body.evidence,
      });
      onMutated?.("asset_hub.distribution.target_progress", {
        targetId: target.id,
        status: target.status,
      });
      writeJson(res, 200, { ok: true, target });
      return true;
    }

    if (method === "POST" && pathname === "/api/distribution/executors/receipt") {
      const body = await readJsonBody<{
        target_id?: string;
        lease_token?: string;
        expected_state_version?: number;
        outcome?: Parameters<typeof store.distribution.reportReceipt>[1]["outcome"];
        readback?: Record<string, DistributionReadbackField>;
        account_detected?: { account_id?: string; account_handle?: string };
        page_displayed_schedule?: string | null;
        platform_actual_schedule?: string | null;
        post_id?: string | null;
        post_url?: string | null;
        evidence_source?: string | null;
        error_code?: string | null;
        error_message?: string | null;
        evidence?: Record<string, unknown>;
      }>(req);
      if (!body.outcome) {
        writeJson(res, 400, { ok: false, error: "outcome is required" });
        return true;
      }
      const target = store.distribution.reportReceipt(executor.executor_id, {
        target_id: String(body.target_id ?? ""),
        lease_token: String(body.lease_token ?? ""),
        expected_state_version:
          typeof body.expected_state_version === "number" ? body.expected_state_version : undefined,
        outcome: body.outcome,
        readback: body.readback,
        account_detected: body.account_detected,
        page_displayed_schedule: body.page_displayed_schedule ?? null,
        platform_actual_schedule: body.platform_actual_schedule ?? null,
        post_id: body.post_id ?? null,
        post_url: body.post_url ?? null,
        evidence_source: body.evidence_source ?? null,
        error_code: body.error_code ?? null,
        error_message: body.error_message ?? null,
        evidence: body.evidence,
      });
      onMutated?.("asset_hub.distribution.target_receipt", {
        targetId: target.id,
        status: target.status,
      });
      writeJson(res, 200, { ok: true, target });
      return true;
    }

    if (method === "POST" && pathname === "/api/distribution/executors/release") {
      const body = await readJsonBody<{
        target_id?: string;
        lease_token?: string;
        reason?: string;
      }>(req);
      const target = store.distribution.releaseTarget(
        executor.executor_id,
        String(body.target_id ?? ""),
        String(body.lease_token ?? ""),
        body.reason,
      );
      onMutated?.("asset_hub.distribution.target_released", {
        targetId: target.id,
        status: target.status,
      });
      writeJson(res, 200, { ok: true, target });
      return true;
    }

    writeJson(res, 404, { ok: false, error: `Unknown executor endpoint: ${method} ${pathname}` });
    return true;
  } catch (err) {
    const e = err as Error & { status?: number };
    writeJson(res, e.status ?? 400, { ok: false, error: e.message });
    return true;
  }
}
