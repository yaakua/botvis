// @effect-diagnostics nodeBuiltinImport:off globalDate:off
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import {
  BOT_ASSET_KINDS,
  BOT_ASSET_LIFECYCLES,
  BOT_ASSET_STATUSES,
  BOTVIS_HTTP_ROUTES,
  botConversationThreadId,
  type BotAssetKind,
  type BotAssetLifecycle,
  type BotAssetStatus,
} from "@botvis/contracts";
import { HttpServerResponse } from "effect/http";
import type { HttpRouteContribution } from "../../../apps/server/src/extensionApi.ts";
import {
  computeStagingExpiresAt,
  inferMimeFromUrl,
  syncSavedBotAssetToHub,
  unlinkSyncedHubAsset,
} from "./assetAutoCollect.ts";
import { NotFoundError, ValidationError } from "./errors.ts";
import { syncAssetToFeishu } from "./feishuSync.ts";
import { defineBotvisRoute, jsonResponse, requireParam } from "./httpHelpers.ts";
import { serveMediaBufferResponse, serveMediaFileResponse } from "./mediaResponse.ts";

const VALID_KINDS = new Set<string>(BOT_ASSET_KINDS);
const VALID_STATUSES = new Set<string>(BOT_ASSET_STATUSES);
const VALID_LIFECYCLES = new Set<string>(BOT_ASSET_LIFECYCLES);

function parseKind(raw: unknown): BotAssetKind | undefined {
  if (typeof raw !== "string") return undefined;
  return VALID_KINDS.has(raw) ? (raw as BotAssetKind) : undefined;
}

function parseStatus(raw: unknown): BotAssetStatus | undefined {
  if (typeof raw !== "string") return undefined;
  return VALID_STATUSES.has(raw) ? (raw as BotAssetStatus) : undefined;
}

function parseLifecycle(raw: unknown): BotAssetLifecycle | undefined {
  if (typeof raw !== "string") return undefined;
  return VALID_LIFECYCLES.has(raw) ? (raw as BotAssetLifecycle) : undefined;
}

function parseLifecycleFilter(raw: unknown): BotAssetLifecycle | "all" | undefined {
  if (raw === "all") return "all";
  return parseLifecycle(raw);
}

export const BOTVIS_ASSET_ROUTES: ReadonlyArray<HttpRouteContribution> = [
  defineBotvisRoute("assets.list", "GET", BOTVIS_HTTP_ROUTES.assets, ({ cp, query }) => {
    const botId = query.get("botId")?.trim() || undefined;
    const conversationId = query.get("conversationId")?.trim() || undefined;
    const parentAssetId = query.get("parentAssetId")?.trim() || undefined;
    const kind = parseKind(query.get("kind") ?? undefined);
    const status = parseStatus(query.get("status") ?? undefined);
    const lifecycle = parseLifecycleFilter(query.get("lifecycle") ?? undefined);
    const q = query.get("q")?.trim() || undefined;
    const limitRaw = query.get("limit") ? Number(query.get("limit")) : undefined;
    const assets = cp.store.assets.listAssets({
      botId,
      conversationId,
      parentAssetId,
      kind,
      status,
      lifecycle,
      q,
      limit: Number.isFinite(limitRaw) ? limitRaw : undefined,
    });
    return jsonResponse({ assets });
  }),

  defineBotvisRoute("assets.create", "POST", BOTVIS_HTTP_ROUTES.assets, (ctx) => {
    const body = ctx.readBody<{
      title?: string;
      kind?: string;
      status?: string;
      lifecycle?: string;
      mimeType?: string;
      botId?: string | null;
      conversationId?: string | null;
      messageId?: string | null;
      runId?: string | null;
      parentAssetId?: string | null;
      capabilityCode?: string | null;
      modelCode?: string | null;
      sourceUrl?: string | null;
      localPath?: string | null;
      base64Data?: string | null;
      contentText?: string | null;
      previewText?: string | null;
      tags?: string[];
      metadata?: Record<string, unknown>;
    }>();

    const kind = parseKind(body.kind);
    if (!kind) {
      throw new ValidationError(`Field 'kind' must be one of: ${BOT_ASSET_KINDS.join(", ")}`);
    }
    const status = parseStatus(body.status) ?? "draft";
    // Explicit API creation defaults to permanent ("saved") unless caller explicitly requests "staging".
    const lifecycle: BotAssetLifecycle =
      parseLifecycle(body.lifecycle) ??
      (status === "starred" || status === "approved" ? "saved" : "saved");
    const expiresAt = lifecycle === "staging" ? computeStagingExpiresAt(ctx.cp) : null;
    const assetId = `asset_${NodeCrypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
    let localPath = body.localPath?.trim() || null;
    const mimeType =
      body.mimeType?.trim() ||
      (localPath ? inferMimeFromUrl(localPath, kind) : undefined) ||
      (body.sourceUrl ? inferMimeFromUrl(body.sourceUrl, kind) : undefined);
    let relativePath: string | null = null;
    let byteSize: number | undefined;
    let sha256: string | null = null;

    if (typeof body.base64Data === "string" && body.base64Data.trim()) {
      const cleaned = body.base64Data.trim().replace(/^data:[^;]+;base64,/, "");
      const buf = Buffer.from(cleaned, "base64");
      const saved = ctx.cp.store.assets.saveManagedFile(ctx.cp.dataDirLayout.assetsDir, {
        assetId,
        kind,
        mimeType: mimeType ?? "application/octet-stream",
        data: buf,
        lifecycle,
      });
      localPath = saved.localPath;
      relativePath = saved.relativePath;
      byteSize = saved.byteSize;
      sha256 = saved.sha256;
    } else if (localPath && NodeFS.existsSync(localPath) && NodeFS.statSync(localPath).isFile()) {
      const buf = NodeFS.readFileSync(localPath);
      const saved = ctx.cp.store.assets.saveManagedFile(ctx.cp.dataDirLayout.assetsDir, {
        assetId,
        kind,
        mimeType: mimeType ?? "application/octet-stream",
        data: buf,
        originalFilename: NodePath.basename(localPath),
        lifecycle,
      });
      localPath = saved.localPath;
      relativePath = saved.relativePath;
      byteSize = saved.byteSize;
      sha256 = saved.sha256;
    } else if (typeof body.contentText === "string" && body.contentText.length > 0) {
      const buf = Buffer.from(body.contentText, "utf8");
      const saved = ctx.cp.store.assets.saveManagedFile(ctx.cp.dataDirLayout.assetsDir, {
        assetId,
        kind,
        mimeType:
          mimeType ??
          (kind === "markdown" ? "text/markdown; charset=utf-8" : "text/plain; charset=utf-8"),
        data: buf,
        lifecycle,
      });
      localPath = saved.localPath;
      relativePath = saved.relativePath;
      byteSize = saved.byteSize;
      sha256 = saved.sha256;
    }

    let asset = ctx.cp.store.assets.createAsset({
      id: assetId,
      title: body.title?.trim() || `Asset ${assetId.slice(-6)}`,
      kind,
      status,
      lifecycle,
      expiresAt,
      mimeType,
      botId: body.botId ?? null,
      conversationId: body.conversationId ?? null,
      messageId: body.messageId ?? null,
      runId: body.runId ?? null,
      parentAssetId: body.parentAssetId ?? null,
      capabilityCode: body.capabilityCode ?? null,
      modelCode: body.modelCode ?? null,
      sourceUrl: body.sourceUrl ?? null,
      localPath,
      relativePath,
      byteSize,
      sha256,
      previewText: body.previewText ?? null,
      contentText: body.contentText ?? null,
      tags: Array.isArray(body.tags) ? body.tags.map(String) : [],
      metadata: body.metadata ?? {},
    });

    if (asset.lifecycle === "saved") {
      asset = syncSavedBotAssetToHub(ctx.cp, asset);
    }

    ctx.cp.publishDomainEvent("asset", asset.id, "asset.created", { asset });
    return jsonResponse({ asset }, 201);
  }),

  defineBotvisRoute("assets.batch-save", "POST", BOTVIS_HTTP_ROUTES.assetsBatchSave, (ctx) => {
    const body = ctx.readBody<{ assetIds?: string[] }>();
    const assetIds = Array.isArray(body.assetIds)
      ? body.assetIds.map((id) => String(id).trim()).filter(Boolean)
      : [];
    if (assetIds.length === 0) {
      throw new ValidationError("Field 'assetIds' must be a non-empty array");
    }
    const savedAssets = [];
    for (const assetId of assetIds) {
      const promoted = ctx.cp.store.assets.promoteAssetToSaved(
        ctx.cp.dataDirLayout.assetsDir,
        assetId,
      );
      if (promoted) {
        const synced = syncSavedBotAssetToHub(ctx.cp, promoted);
        savedAssets.push(synced);
        ctx.cp.publishDomainEvent("asset", synced.id, "asset.updated", { asset: synced });
      }
    }
    return jsonResponse({ assets: savedAssets, savedCount: savedAssets.length });
  }),

  defineBotvisRoute(
    "assets.purge-staging",
    "POST",
    BOTVIS_HTTP_ROUTES.assetsPurgeStaging,
    (ctx) => {
      const body = ctx.readBody<{ mode?: "expired" | "all"; botId?: string }>();
      const mode = body.mode === "all" ? "all" : "expired";
      const result = ctx.cp.store.assets.purgeStagingAssets({
        mode,
        botId: typeof body.botId === "string" ? body.botId.trim() || undefined : undefined,
      });
      if (result.purgedCount > 0) {
        ctx.cp.publishDomainEvent("asset", "maintenance", "asset.staging_purged", {
          mode,
          purgedCount: result.purgedCount,
          reclaimedBytes: result.reclaimedBytes,
        });
      }
      return jsonResponse({ ok: true, ...result });
    },
  ),

  defineBotvisRoute("assets.bundle", "POST", BOTVIS_HTTP_ROUTES.assetsBundle, (ctx) => {
    const body = ctx.readBody<{ assetIds?: string[] }>();
    const assetIds = Array.isArray(body.assetIds)
      ? body.assetIds.map((id) => String(id).trim()).filter(Boolean)
      : [];
    if (assetIds.length === 0) {
      throw new ValidationError("Field 'assetIds' must be a non-empty array");
    }
    const { buffer, includedCount } = ctx.cp.store.assets.buildAssetsZipBundle(assetIds);
    return HttpServerResponse.uint8Array(new Uint8Array(buffer), {
      status: 200,
      headers: {
        "content-type": "application/zip",
        "content-disposition": `attachment; filename="botvis-assets-${Date.now()}.zip"`,
        "x-botvis-included-assets": String(includedCount),
        "cache-control": "no-store",
      },
    });
  }),

  defineBotvisRoute("assets.get", "GET", BOTVIS_HTTP_ROUTES.assetById, ({ cp, params }) => {
    const assetId = requireParam(params, "assetId");
    const asset = cp.store.assets.getAsset(assetId);
    if (!asset) throw new NotFoundError(`Asset "${assetId}" not found`);
    return jsonResponse({ asset });
  }),

  defineBotvisRoute("assets.save", "POST", BOTVIS_HTTP_ROUTES.assetSave, (ctx) => {
    const assetId = requireParam(ctx.params, "assetId");
    const body = ctx.readBody<{ title?: string }>();
    const promoted = ctx.cp.store.assets.promoteAssetToSaved(
      ctx.cp.dataDirLayout.assetsDir,
      assetId,
      { title: typeof body.title === "string" ? body.title : undefined },
    );
    if (!promoted) throw new NotFoundError(`Asset "${assetId}" not found`);
    const synced = syncSavedBotAssetToHub(ctx.cp, promoted);
    ctx.cp.publishDomainEvent("asset", synced.id, "asset.updated", { asset: synced });
    return jsonResponse({ asset: synced });
  }),

  defineBotvisRoute("assets.update", "PATCH", BOTVIS_HTTP_ROUTES.assetById, (ctx) => {
    const assetId = requireParam(ctx.params, "assetId");
    const body = ctx.readBody<{
      title?: string;
      status?: string;
      lifecycle?: string;
      tags?: string[];
      metadata?: Record<string, unknown>;
    }>();
    if (body.status !== undefined && !parseStatus(body.status)) {
      throw new ValidationError(`Invalid status "${body.status}"`);
    }
    if (body.lifecycle !== undefined && !parseLifecycle(body.lifecycle)) {
      throw new ValidationError(`Invalid lifecycle "${body.lifecycle}"`);
    }
    const previous = ctx.cp.store.assets.getAsset(assetId);
    if (!previous) throw new NotFoundError(`Asset "${assetId}" not found`);

    const retentionDays = ctx.cp.assetHub.getSettings().stagingRetentionDays;
    let updated = ctx.cp.store.assets.updateAsset(
      assetId,
      {
        title: typeof body.title === "string" ? body.title : undefined,
        status: parseStatus(body.status),
        lifecycle: parseLifecycle(body.lifecycle),
        tags: Array.isArray(body.tags) ? body.tags.map(String) : undefined,
        metadata: body.metadata,
      },
      { assetsDir: ctx.cp.dataDirLayout.assetsDir, retentionDays },
    );
    if (!updated) throw new NotFoundError(`Asset "${assetId}" not found`);

    if (updated.lifecycle === "saved") {
      updated = syncSavedBotAssetToHub(ctx.cp, updated);
    } else if (
      previous.lifecycle === "saved" &&
      updated.lifecycle === "staging" &&
      updated.hubAssetId
    ) {
      unlinkSyncedHubAsset(ctx.cp, updated.hubAssetId);
      updated = ctx.cp.store.assets.updateAsset(updated.id, { hubAssetId: null }) ?? updated;
    }

    ctx.cp.publishDomainEvent("asset", updated.id, "asset.updated", { asset: updated });
    return jsonResponse({ asset: updated });
  }),

  defineBotvisRoute("assets.delete", "DELETE", BOTVIS_HTTP_ROUTES.assetById, (ctx) => {
    const assetId = requireParam(ctx.params, "assetId");
    const existing = ctx.cp.store.assets.getAsset(assetId);
    if (!existing) throw new NotFoundError(`Asset "${assetId}" not found`);
    const deleted = ctx.cp.store.assets.deleteAsset(assetId);
    if (!deleted) throw new NotFoundError(`Asset "${assetId}" not found`);
    if (existing.hubAssetId) {
      unlinkSyncedHubAsset(ctx.cp, existing.hubAssetId);
    }
    ctx.cp.publishDomainEvent("asset", assetId, "asset.deleted", { assetId });
    return jsonResponse({ ok: true, deletedId: assetId });
  }),

  defineBotvisRoute(
    "assets.content",
    "GET",
    BOTVIS_HTTP_ROUTES.assetContent,
    ({ cp, params, query, request }) => {
      const assetId = requireParam(params, "assetId");
      const asset = cp.store.assets.getAsset(assetId);
      if (!asset) throw new NotFoundError(`Asset "${assetId}" not found`);

      const isDownload = query.get("download") === "1" || query.get("download") === "true";

      if (asset.localPath && NodeFS.existsSync(asset.localPath)) {
        const filename = NodePath.basename(asset.localPath);
        const ext = NodePath.extname(filename);
        const rawTitle = asset.title.trim();
        const downloadName = rawTitle
          ? ext && rawTitle.toLowerCase().endsWith(ext.toLowerCase())
            ? rawTitle
            : `${rawTitle}${ext}`
          : filename;
        return serveMediaFileResponse(asset.localPath, {
          request,
          mimeType: asset.mimeType,
          filename: downloadName,
          download: isDownload,
        });
      }

      const bytes = cp.store.assets.readAssetBytes(asset);
      if (bytes) {
        return serveMediaBufferResponse(bytes.data, {
          request,
          mimeType: bytes.mimeType,
          filename: bytes.filename,
          download: isDownload,
        });
      }

      if (asset.sourceUrl && /^https?:\/\//i.test(asset.sourceUrl)) {
        return HttpServerResponse.empty({
          status: 302,
          headers: { location: asset.sourceUrl, "cache-control": "no-store" },
        });
      }

      throw new NotFoundError(`No previewable content available for asset "${assetId}"`);
    },
  ),

  defineBotvisRoute("assets.relay", "POST", BOTVIS_HTTP_ROUTES.assetRelay, (ctx) => {
    const assetId = requireParam(ctx.params, "assetId");
    const asset = ctx.cp.store.assets.getAsset(assetId);
    if (!asset) throw new NotFoundError(`Asset "${assetId}" not found`);

    const body = ctx.readBody<{
      targetBotId?: string;
      prompt?: string;
      conversationId?: string | null;
      title?: string;
    }>();
    const targetBotId = body.targetBotId?.trim();
    if (!targetBotId) {
      throw new ValidationError("Field 'targetBotId' is required");
    }
    const targetBot = ctx.cp.store.getBot(targetBotId);
    if (!targetBot) {
      throw new NotFoundError(`Target Bot "${targetBotId}" not found`);
    }

    const existingConv = body.conversationId
      ? ctx.cp.store.inbox.getConversation(body.conversationId)
      : null;
    const conversation =
      existingConv && existingConv.botId === targetBotId
        ? existingConv
        : ctx.cp.store.inbox.createConversation({
            botId: targetBotId,
            title: body.title?.trim() || `接力资产：${asset.title.slice(0, 40)}`,
            scope: "bot",
            projectId: null,
          });

    const refLines = [
      `[跨 Bot 资产接力 · Asset #${asset.id}]`,
      `- 标题：${asset.title}`,
      `- 类型：${asset.kind} (${asset.mimeType})`,
      ...(asset.localPath ? [`- 本地受管路径：${asset.localPath}`] : []),
      ...(asset.sourceUrl ? [`- 来源链接：${asset.sourceUrl}`] : []),
      ...(asset.previewText ? [`- 摘要：${asset.previewText}`] : []),
      "",
      body.prompt?.trim() ||
        "请基于以上接力资产继续下游创作或加工，并把新产出的成品继续登记到数据中心。",
    ];

    const message = ctx.cp.store.inbox.addConversationMessage({
      conversationId: conversation.id,
      senderType: "user",
      senderId: "user",
      targetBotId,
      sourceConversationId: asset.conversationId,
      kind: "text",
      content: refLines.join("\n"),
      metadata: {
        relayedAssetId: asset.id,
        relayedFromBotId: asset.botId,
        relayedFromConversationId: asset.conversationId,
        parentAssetId: asset.id,
      },
    });

    const threadId = botConversationThreadId(conversation.id);
    ctx.cp.publishDomainEvent("asset", asset.id, "asset.relayed", {
      assetId: asset.id,
      targetBotId,
      conversationId: conversation.id,
      messageId: message.id,
      threadId,
    });

    return jsonResponse(
      {
        asset,
        targetBotId,
        conversation,
        message,
        threadId,
      },
      200,
    );
  }),

  defineBotvisRoute(
    "assets.feishu-sync",
    "POST",
    BOTVIS_HTTP_ROUTES.assetFeishuSync,
    async (ctx) => {
      const assetId = requireParam(ctx.params, "assetId");
      const existing = ctx.cp.store.assets.getAsset(assetId);
      if (!existing) throw new NotFoundError(`Asset "${assetId}" not found`);

      const body = ctx.readBody<{
        appToken?: string;
        tableId?: string;
        docToken?: string;
        targetType?: "bitable" | "docx";
        note?: string;
      }>();
      const { asset, result } = await syncAssetToFeishu(ctx.cp, assetId, {
        appToken: typeof body.appToken === "string" ? body.appToken : undefined,
        tableId: typeof body.tableId === "string" ? body.tableId : undefined,
        docToken: typeof body.docToken === "string" ? body.docToken : undefined,
        targetType:
          body.targetType === "bitable" || body.targetType === "docx" ? body.targetType : undefined,
        note: typeof body.note === "string" ? body.note : undefined,
      });
      return jsonResponse({ asset, syncResult: result }, result.ok ? 200 : 422);
    },
  ),
];
