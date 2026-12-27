import type { BotTemplate, CloudBotStoreListing } from "@botvis/contracts";
import {
  extractCloudListingDetailMeta as extractSharedCloudListingDetailMeta,
  formatStoreLocalesLabel,
  matchesStoreLocale,
  normalizeCloudListingToStoreItem,
  normalizeStoreLocale,
  resolveStoreTemplateCategory,
  type CloudListingConnectorSummary,
  type CloudListingDataModelSummary,
  type CloudListingDetailMeta,
  type CloudListingEmbeddedSystemSummary,
  type CloudListingExposedApiSummary,
  type CloudListingKnowledgeSeedSummary,
  type CloudListingMemberSummary,
  type CloudListingQuickCommandSummary,
  type CloudListingScheduleSummary,
  type CloudListingSecurityAuditSummary,
  type CloudListingSkillSummary,
  type CloudListingTelemetrySummary,
  type CloudListingTopologyEdgeSummary,
  type CloudListingWebhookSummary,
  type StoreCategoryFilter,
} from "@t3tools/client-runtime/bot-store";

export type {
  CloudListingConnectorSummary,
  CloudListingDataModelSummary,
  CloudListingDetailMeta,
  CloudListingEmbeddedSystemSummary,
  CloudListingExposedApiSummary,
  CloudListingKnowledgeSeedSummary,
  CloudListingMemberSummary,
  CloudListingQuickCommandSummary,
  CloudListingScheduleSummary,
  CloudListingSecurityAuditSummary,
  CloudListingSkillSummary,
  CloudListingTelemetrySummary,
  CloudListingTopologyEdgeSummary,
  CloudListingWebhookSummary,
  StoreCategoryFilter,
};

export {
  formatStoreLocalesLabel,
  matchesStoreLocale,
  normalizeStoreLocale,
  resolveStoreTemplateCategory,
};

/**
 * Converts a CloudBotStoreListing into a UI-ready BotTemplate, reading both
 * top-level `listing.manifest` (used by redacted public catalog endpoints)
 * and `listing.templatePayload`, and localizing display copy according to
 * the active app locale.
 */
export function cloudListingToBotTemplate(
  listing: CloudBotStoreListing,
  locale: string = "zh",
): BotTemplate {
  const item = normalizeCloudListingToStoreItem(listing, locale);
  return {
    ...item,
    highlights: [...item.highlights],
    starterPrompts: item.starterPrompts?.map((entry) => ({ ...entry })),
    linkedCapabilities: item.linkedCapabilities as BotTemplate["linkedCapabilities"],
    capabilityDetails: item.capabilityDetails?.map((entry) => ({ ...entry })),
    availableLocales: item.availableLocales ? [...item.availableLocales] : undefined,
    searchKeywords: item.searchKeywords ? [...item.searchKeywords] : undefined,
    clusterMembers: item.clusterMembers?.map((member) => ({
      ...member,
      linkedCapabilities: member.linkedCapabilities as NonNullable<
        BotTemplate["clusterMembers"]
      >[number]["linkedCapabilities"],
    })),
    demoVideo: item.demoVideo
      ? {
          ...item.demoVideo,
          chapters: item.demoVideo.chapters?.map((ch) => ({
            ...ch,
            capability: ch.capability as NonNullable<
              NonNullable<BotTemplate["demoVideo"]>["chapters"]
            >[number]["capability"],
          })),
        }
      : undefined,
    projectScope: { mode: "all" },
    permissionMode: "approval_required",
    memoryPolicy: {
      autoRecordRoutineFacts: true,
      confirmOnConflictUpdate: false,
      confirmOnForget: true,
      confirmOnCrossProjectPromote: true,
    },
    toolWhitelist: [...item.toolWhitelist],
    suggestedTags: [...item.suggestedTags],
    listingStatus: listing.status,
    reviewStatus: listing.reviewStatus,
    reviewNote: listing.reviewNote,
    pendingVersion: listing.pendingVersion,
  };
}

/**
 * Extracts rich catalog detail metadata (OS compatibility, model tier, security audit,
 * telemetry, member topology, skills, schedules, quick commands, knowledge seeds,
 * and connectors) from a CloudBotStoreListing for the client detail view.
 */
export function extractCloudListingDetailMeta(
  listing: CloudBotStoreListing | null | undefined,
): CloudListingDetailMeta | null {
  return extractSharedCloudListingDetailMeta(listing);
}
