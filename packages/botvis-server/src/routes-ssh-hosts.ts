import { BOTVIS_HTTP_ROUTES } from "@botvis/contracts";
import type { HttpRouteContribution } from "../../../apps/server/src/extensionApi.ts";
import { NotFoundError, ValidationError } from "./errors.ts";
import { defineBotvisRoute, jsonResponse, requireParam } from "./httpHelpers.ts";
import {
  deleteSshHost,
  execOnSshHost,
  findSshHost,
  listSshHosts,
  testSshHostConnection,
  updateSshHost,
  upsertSshHost,
} from "./sshHosts.ts";

export const BOTVIS_SSH_HOST_ROUTES: ReadonlyArray<HttpRouteContribution> = [
  defineBotvisRoute("ssh-hosts.list", "GET", BOTVIS_HTTP_ROUTES.sshHosts, ({ cp }) => {
    return jsonResponse({
      hosts: listSshHosts(cp.dataDirLayout.dataDir),
    });
  }),

  defineBotvisRoute("ssh-hosts.create", "POST", BOTVIS_HTTP_ROUTES.sshHosts, (ctx) => {
    const body = ctx.readBody<{
      label?: string;
      alias?: string;
      hostname?: string;
      username?: string | null;
      port?: number | null;
      description?: string | null;
      tags?: string[];
      os?: string | null;
      arch?: string | null;
      hasBotvisServer?: boolean | null;
      lastCheckedAt?: string | null;
    }>();
    const alias = (body.alias ?? body.hostname ?? "").trim();
    if (!alias) {
      throw new ValidationError("Field 'alias' or 'hostname' is required");
    }
    const host = upsertSshHost(ctx.cp.dataDirLayout.dataDir, {
      label: body.label,
      alias,
      hostname: body.hostname,
      username: body.username ?? null,
      port: body.port ?? null,
      description: body.description ?? null,
      tags: body.tags,
      os: body.os ?? null,
      arch: body.arch ?? null,
      hasBotvisServer: body.hasBotvisServer ?? null,
      lastCheckedAt: body.lastCheckedAt ?? null,
    });
    return jsonResponse({ host }, 201);
  }),

  defineBotvisRoute("ssh-hosts.update", "PATCH", BOTVIS_HTTP_ROUTES.sshHostById, (ctx) => {
    const hostId = requireParam(ctx.params, "hostId");
    const body = ctx.readBody<{
      label?: string;
      hostname?: string;
      username?: string | null;
      port?: number | null;
      description?: string | null;
      tags?: string[];
      os?: string | null;
      arch?: string | null;
      hasBotvisServer?: boolean | null;
      lastCheckedAt?: string | null;
    }>();
    const host = updateSshHost(ctx.cp.dataDirLayout.dataDir, hostId, body);
    if (!host) {
      throw new NotFoundError(`SSH host "${hostId}" not found`);
    }
    return jsonResponse({ host });
  }),

  defineBotvisRoute("ssh-hosts.delete", "DELETE", BOTVIS_HTTP_ROUTES.sshHostById, (ctx) => {
    const hostId = requireParam(ctx.params, "hostId");
    const deleted = deleteSshHost(ctx.cp.dataDirLayout.dataDir, hostId);
    if (!deleted) {
      throw new NotFoundError(`SSH host "${hostId}" not found`);
    }
    return jsonResponse({ ok: true, deletedId: hostId });
  }),

  defineBotvisRoute("ssh-hosts.test", "POST", BOTVIS_HTTP_ROUTES.sshHostTest, async (ctx) => {
    const hostId = requireParam(ctx.params, "hostId");
    const host = findSshHost(ctx.cp.dataDirLayout.dataDir, hostId);
    if (!host) {
      throw new NotFoundError(`SSH host "${hostId}" not found`);
    }
    const result = await testSshHostConnection(host);
    if (result.ok) {
      updateSshHost(ctx.cp.dataDirLayout.dataDir, host.id, {
        os: result.os ?? host.os,
        arch: result.arch ?? host.arch,
        hasBotvisServer: result.hasBotvisServer ?? host.hasBotvisServer,
        lastCheckedAt: new Date().toISOString(),
      });
    }
    return jsonResponse(result);
  }),

  defineBotvisRoute("ssh-hosts.exec", "POST", BOTVIS_HTTP_ROUTES.sshHostExec, async (ctx) => {
    const hostId = requireParam(ctx.params, "hostId");
    const host = findSshHost(ctx.cp.dataDirLayout.dataDir, hostId);
    if (!host) {
      throw new NotFoundError(`SSH host "${hostId}" not found`);
    }
    const body = ctx.readBody<{
      command?: string;
      cwd?: string;
      timeoutSeconds?: number;
    }>();
    if (!body.command?.trim()) {
      throw new ValidationError("Field 'command' is required");
    }
    const result = await execOnSshHost(host, {
      command: body.command,
      cwd: body.cwd,
      timeoutSeconds: body.timeoutSeconds,
    });
    return jsonResponse(result);
  }),
];
