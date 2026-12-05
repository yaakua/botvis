import {
  BOTVIS_HTTP_ROUTES,
  type MigrationAssetBundle,
  type SecretKind,
  type SecretScope,
  type VaultImportFormat,
  type VaultImportStrategy,
} from "@botvis/contracts";
import type { HttpRouteContribution } from "../../../apps/server/src/extensionApi.ts";
import { NotFoundError, ValidationError } from "./errors.ts";
import {
  defineBotvisRoute,
  jsonResponse,
  requireParam,
  runWithIdempotency,
} from "./httpHelpers.ts";

export const BOTVIS_VAULT_ROUTES: ReadonlyArray<HttpRouteContribution> = [
  defineBotvisRoute("vault.secrets.list", "GET", BOTVIS_HTTP_ROUTES.secrets, ({ cp, query }) => {
    const scope = (query.get("scope") as SecretScope | null) || undefined;
    const botId = query.get("botId") || undefined;
    const projectId = query.get("projectId") || undefined;
    return jsonResponse({
      secrets: cp.vault.listSecrets({ scope, botId, projectId }),
    });
  }),

  defineBotvisRoute("vault.secrets.create", "POST", BOTVIS_HTTP_ROUTES.secrets, async (ctx) => {
    const body = ctx.readBody<{
      key?: string;
      label?: string;
      value?: string;
      kind?: SecretKind;
      scope?: SecretScope;
      botId?: string | null;
      projectId?: string | null;
      allowedBotIds?: string[];
      allowedSkillIds?: string[];
      requireApproval?: boolean;
    }>();
    if (!body.key?.trim() || typeof body.value !== "string" || body.value.length === 0) {
      throw new ValidationError("Fields 'key' and non-empty 'value' are required");
    }
    const key = body.key;
    const value = body.value;
    return runWithIdempotency(ctx, "vault.secret.create", async () => {
      const secret = ctx.cp.vault.createSecret({
        key,
        label: body.label,
        value,
        kind: body.kind,
        scope: body.scope,
        botId: body.botId ?? null,
        projectId: body.projectId ?? null,
        allowedBotIds: Array.isArray(body.allowedBotIds)
          ? body.allowedBotIds.map(String)
          : undefined,
        allowedSkillIds: Array.isArray(body.allowedSkillIds)
          ? body.allowedSkillIds.map(String)
          : undefined,
        requireApproval: Boolean(body.requireApproval),
      });
      return { body: { secret }, status: 201, resourceType: "secret", resourceId: secret.id };
    });
  }),

  defineBotvisRoute("vault.secrets.update", "PATCH", BOTVIS_HTTP_ROUTES.secretById, async (ctx) => {
    const secretId = requireParam(ctx.params, "secretId");
    if (!ctx.cp.vault.getSecretMetadata(secretId)) {
      throw new NotFoundError(`Secret "${secretId}" not found`);
    }
    const body = ctx.readBody<{
      label?: string;
      value?: string;
      kind?: SecretKind;
      scope?: SecretScope;
      botId?: string | null;
      projectId?: string | null;
      allowedBotIds?: string[];
      allowedSkillIds?: string[];
      requireApproval?: boolean;
    }>();
    return runWithIdempotency(ctx, "vault.secret.update", async () => {
      const secret = ctx.cp.vault.updateSecret(secretId, body);
      return { body: { secret }, status: 200, resourceType: "secret", resourceId: secret.id };
    });
  }),

  defineBotvisRoute(
    "vault.secrets.delete",
    "DELETE",
    BOTVIS_HTTP_ROUTES.secretById,
    async (ctx) => {
      const secretId = requireParam(ctx.params, "secretId");
      return runWithIdempotency(ctx, "vault.secret.delete", async () => {
        const deleted = ctx.cp.vault.deleteSecret(secretId);
        if (!deleted) throw new NotFoundError(`Secret "${secretId}" not found`);
        return {
          body: { ok: true, deletedId: secretId },
          status: 200,
          resourceType: "secret",
          resourceId: secretId,
        };
      });
    },
  ),

  defineBotvisRoute(
    "vault.secrets.all-access-logs",
    "GET",
    BOTVIS_HTTP_ROUTES.secretsAllAccessLogs,
    ({ cp, query }) => {
      const limit = query.get("limit") ? Number(query.get("limit")) : 100;
      return jsonResponse({
        logs: cp.vault.listAccessLogs(undefined, Number.isFinite(limit) ? limit : 100),
      });
    },
  ),

  defineBotvisRoute(
    "vault.secrets.access-logs",
    "GET",
    BOTVIS_HTTP_ROUTES.secretAccessLogs,
    ({ cp, params, query }) => {
      const secretId = requireParam(params, "secretId");
      const limit = query.get("limit") ? Number(query.get("limit")) : 100;
      return jsonResponse({
        logs: cp.vault.listAccessLogs(secretId, Number.isFinite(limit) ? limit : 100),
      });
    },
  ),

  defineBotvisRoute(
    "vault.secrets.export",
    "POST",
    BOTVIS_HTTP_ROUTES.secretsExport,
    async (ctx) => {
      const body = ctx.readBody<{ passphrase?: string }>();
      if (typeof body.passphrase !== "string" || body.passphrase.length < 4) {
        throw new ValidationError("Field 'passphrase' (minimum 4 characters) is required");
      }
      const passphrase = body.passphrase;
      return runWithIdempotency(ctx, "vault.export", async () => {
        const envelope = ctx.cp.vault.exportEncrypted(passphrase);
        const stamp = envelope.exportedAt.slice(0, 10);
        return {
          body: { filename: `botvis-secrets-${stamp}.botvis-vault.enc`, envelope },
          status: 200,
          resourceType: "vault_export",
        };
      });
    },
  ),

  defineBotvisRoute(
    "vault.secrets.import-preview",
    "POST",
    BOTVIS_HTTP_ROUTES.secretsImportPreview,
    ({ cp, readBody }) => {
      const body = readBody<{
        format?: VaultImportFormat;
        payload?: string;
        passphrase?: string;
        strategy?: VaultImportStrategy;
      }>();
      if (
        (body.format !== "botvis_vault" && body.format !== "dotenv") ||
        typeof body.payload !== "string"
      ) {
        throw new ValidationError(
          "Fields 'format' ('botvis_vault' | 'dotenv') and 'payload' are required",
        );
      }
      const preview = cp.vault.previewImport({
        format: body.format,
        payload: body.payload,
        passphrase: body.passphrase,
        strategy: body.strategy,
      });
      return jsonResponse({ preview });
    },
  ),

  defineBotvisRoute(
    "vault.secrets.import",
    "POST",
    BOTVIS_HTTP_ROUTES.secretsImport,
    async (ctx) => {
      const body = ctx.readBody<{
        format?: VaultImportFormat;
        payload?: string;
        passphrase?: string;
        strategy?: VaultImportStrategy;
      }>();
      if (
        (body.format !== "botvis_vault" && body.format !== "dotenv") ||
        typeof body.payload !== "string"
      ) {
        throw new ValidationError(
          "Fields 'format' ('botvis_vault' | 'dotenv') and 'payload' are required",
        );
      }
      const format = body.format;
      const payload = body.payload;
      const strategy: VaultImportStrategy =
        body.strategy === "overwrite" || body.strategy === "rename" ? body.strategy : "skip";
      return runWithIdempotency(ctx, "vault.import", async () => {
        const result = ctx.cp.vault.applyImport({
          format,
          payload,
          passphrase: body.passphrase,
          strategy,
        });
        return { body: { result }, status: 200, resourceType: "vault_import" };
      });
    },
  ),

  defineBotvisRoute("system.data-dir", "GET", BOTVIS_HTTP_ROUTES.systemDataDir, ({ cp }) =>
    jsonResponse({ dataDir: cp.getExternalDataDirStatus() }),
  ),

  defineBotvisRoute("migration.export", "POST", BOTVIS_HTTP_ROUTES.migrationExport, async (ctx) =>
    runWithIdempotency(ctx, "migration.export", async () => {
      const exported = ctx.cp.exportMigrationBundle();
      return { body: exported, status: 200, resourceType: "migration_export" };
    }),
  ),

  defineBotvisRoute("migration.import", "POST", BOTVIS_HTTP_ROUTES.migrationImport, async (ctx) => {
    const body = ctx.readBody<{
      bundle?: MigrationAssetBundle;
      validatePaths?: boolean;
      format?: string;
    }>();
    const bundle =
      body.bundle ??
      (body.format === "botvis-migration-v1" ? (body as unknown as MigrationAssetBundle) : null);
    if (!bundle) throw new ValidationError("Field 'bundle' is required");
    return runWithIdempotency(ctx, "migration.import", async () => {
      const report = ctx.cp.importMigrationBundle(bundle, { validatePaths: body.validatePaths });
      return { body: { report }, status: 200, resourceType: "migration_import" };
    });
  }),
];
