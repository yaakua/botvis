import {
  resolveMemoryRecallMode,
  type BotMemoryCategory,
  type BotMemoryEntry,
  type BotMemoryRecallMode,
  type BotMemoryScope,
  type BotProfile,
  type ProjectInstance,
} from "@botvis/contracts";
import {
  MAX_INLINE_ALWAYS_CHARS,
  normalizedMemoryText,
  PlaintextSecretError,
} from "@botvis/execution";
import type { BotvisControlPlane } from "./runtime.ts";

export interface MemoryToolCaller {
  readonly threadId: string | null;
  readonly botId: string | null;
  readonly conversationId: string | null;
  readonly parentTaskId: string | null;
  readonly projectId: string | null;
  readonly isProjectThread: boolean;
}

export type WritableMemoryScope = "bot" | "project" | "conversation" | "global";

export interface BotvisSaveMemoryArgs {
  readonly content: string;
  readonly scope?: WritableMemoryScope | undefined;
  readonly category?: BotMemoryCategory | undefined;
  readonly summary?: string | undefined;
  readonly recallMode?: BotMemoryRecallMode | undefined;
  readonly projectId?: string | undefined;
  readonly topics?: ReadonlyArray<string> | undefined;
  readonly memoryId?: string | undefined;
  readonly reason?: string | undefined;
  readonly requireConfirmation?: boolean | undefined;
}

export interface BotvisForgetMemoryArgs {
  readonly id: string;
  readonly reason?: string | undefined;
}

const VALID_SCOPES = new Set<WritableMemoryScope>(["bot", "project", "conversation", "global"]);
const VALID_CATEGORIES = new Set<BotMemoryCategory>(["preference", "constraint", "fact", "lesson"]);
const VALID_RECALL_MODES = new Set<BotMemoryRecallMode>(["auto", "always", "on_demand"]);
const CONSTRAINT_PATTERN = /必须|禁止|不得|绝不|务必|严禁|\b(?:never|must|do not|must not)\b/iu;
const PREFERENCE_PATTERN =
  /偏好|默认|以后|始终|优先|一律|统一用|统一使用|全部在|\b(?:prefer|always|default to)\b/iu;

function inferMemoryCategory(content: string): BotMemoryCategory {
  if (CONSTRAINT_PATTERN.test(content)) return "constraint";
  if (PREFERENCE_PATTERN.test(content)) return "preference";
  return "fact";
}

function summarizeEntry(cp: BotvisControlPlane, entry: BotMemoryEntry) {
  return {
    id: entry.id,
    scope: entry.scope,
    botId: entry.botId,
    projectId: entry.projectId,
    conversationId: entry.conversationId ?? null,
    category: entry.category ?? "fact",
    recallMode: resolveMemoryRecallMode(entry),
    summary: entry.summary ?? null,
    content: entry.content ?? entry.contentRef,
    topics: entry.topics ?? [],
    filePath: cp.assetMirror.memoryDetailPath(entry),
  };
}

function matchManagedProject(
  projects: ReadonlyArray<ProjectInstance>,
  token: string,
): ProjectInstance | null {
  const trimmed = token.trim().replace(/^@/, "");
  if (!trimmed) return null;
  const lower = trimmed.toLowerCase();
  return (
    projects.find((p) => p.id === trimmed) ??
    projects.find((p) => p.name.trim().toLowerCase() === lower) ??
    projects.find((p) => (p.aliases ?? []).some((alias) => alias.trim().toLowerCase() === lower)) ??
    null
  );
}

function assertWritableMemoryOwnership(
  cp: BotvisControlPlane,
  caller: MemoryToolCaller,
  bot: BotProfile | null,
  existing: BotMemoryEntry,
  verb: "edit" | "forget",
): void {
  if (existing.scope === "global") {
    throw new Error(
      `Global memories cannot be ${verb === "edit" ? "edited" : "removed"} directly from chat. Ask the user to manage them in Ontology & Memory.`,
    );
  }
  if (bot) {
    if (existing.scope === "bot" || existing.scope === "conversation") {
      if (existing.botId !== bot.id) {
        throw new Error(`Memory "${existing.id}" does not belong to this Bot.`);
      }
      return;
    }
    if (existing.scope === "project") {
      const managedIds = new Set(cp.store.resolveBotManagedProjects(bot).map((p) => p.id));
      if (!existing.projectId || !managedIds.has(existing.projectId)) {
        throw new Error(`Memory "${existing.id}" belongs to a project outside this Bot's scope.`);
      }
      if (
        bot.memoryPolicy?.shareProjectMemory === false &&
        existing.botId &&
        existing.botId !== bot.id
      ) {
        throw new Error(`Memory "${existing.id}" belongs to another Bot.`);
      }
      return;
    }
    throw new Error(`Task memories cannot be ${verb === "edit" ? "edited" : "removed"} from chat.`);
  }
  if (caller.isProjectThread && caller.projectId) {
    if (existing.scope !== "project" || existing.projectId !== caller.projectId) {
      throw new Error(`Memory "${existing.id}" does not belong to this project.`);
    }
    return;
  }
  throw new Error("Memories can only be changed from an active Bot or Project chat.");
}

function proposalSourceKey(input: string): string {
  let hash = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

function normalizeTopics(raw: ReadonlyArray<string> | undefined): string[] | undefined {
  if (!raw) return undefined;
  const cleaned = raw
    .map((item) => item.trim())
    .filter((item) => item.length > 0)
    .slice(0, 12);
  return cleaned.length > 0 ? cleaned : undefined;
}

export function saveBotvisMemory(
  cp: BotvisControlPlane,
  caller: MemoryToolCaller,
  args: BotvisSaveMemoryArgs,
) {
  const content = args.content.trim();
  if (!content) {
    throw new Error("Field 'content' is required and cannot be empty.");
  }
  if (content.length > 4000) {
    throw new Error("Field 'content' exceeds the 4000-character limit.");
  }

  const summary = args.summary?.trim() ? args.summary.trim().slice(0, 200) : undefined;
  const category = args.category && VALID_CATEGORIES.has(args.category) ? args.category : undefined;
  const requestedRecallMode =
    args.recallMode && VALID_RECALL_MODES.has(args.recallMode) ? args.recallMode : undefined;
  const topics = normalizeTopics(args.topics);
  const bot = caller.botId ? cp.store.getBot(caller.botId) : null;
  const sourceRef = `mcp:chat:${caller.threadId ?? caller.conversationId ?? "unknown"}`;

  // Prevent AI agents from bloating always-loaded context with long procedures or checklists.
  // Long non-locked entries stay visible in the progressive summary/topic index and are read on demand.
  const resolveBotWriteRecallMode = (
    effectiveCat: BotMemoryCategory,
    existingRecall?: BotMemoryRecallMode,
  ): { mode: BotMemoryRecallMode | undefined; foldedNote?: string } => {
    const candidate = requestedRecallMode ?? existingRecall ?? "auto";
    const effectivelyAlways =
      candidate === "always" ||
      (candidate === "auto" && (effectiveCat === "constraint" || effectiveCat === "preference"));
    if (content.length > MAX_INLINE_ALWAYS_CHARS && effectivelyAlways) {
      return {
        mode: "on_demand",
        foldedNote: `Saved as on_demand because content exceeds ${MAX_INLINE_ALWAYS_CHARS} chars; its summary stays visible in the progressive memory index and can be read in full via botvis_read_memory.`,
      };
    }
    return { mode: requestedRecallMode };
  };

  // Update an existing unlocked memory in place (e.g. refining an auto-captured memory).
  const memoryId = args.memoryId?.trim();
  if (memoryId) {
    const existing = cp.store.governance.getBotMemory(memoryId);
    if (!existing) {
      throw new Error(`Memory "${memoryId}" not found.`);
    }
    assertWritableMemoryOwnership(cp, caller, bot, existing, "edit");
    const effectiveUpdateCategory = category ?? existing.category ?? "fact";
    if (args.requireConfirmation) {
      const proposalScope = existing.scope === "task" ? "bot" : existing.scope;
      const proposalSourceRef = `${sourceRef}:update:${proposalSourceKey(`${existing.id}:${normalizedMemoryText(content)}`)}`;
      try {
        const proposal = cp.store.governance.createMemoryProposal({
          botId: bot?.id ?? existing.botId ?? "global",
          conversationId: caller.conversationId ?? existing.conversationId ?? null,
          sourceRef: proposalSourceRef,
          action: "update",
          targetScope: proposalScope,
          targetProjectId: existing.projectId,
          targetMemoryId: existing.id,
          proposedContent: content,
          proposedSummary: summary ?? existing.summary ?? content.slice(0, 120),
          category: effectiveUpdateCategory,
          reason: args.reason?.trim() || "Suggested memory update awaiting user confirmation.",
        });
        cp.publishDomainEvent("memory_proposal", proposal.id, "memory_proposal.created", {
          proposal,
        });
        return {
          status: "pending_proposal" as const,
          scope: proposalScope,
          proposalId: proposal.id,
          proposal,
          message:
            "Submitted a memory update confirmation popup in this chat. Let the user click Save or Don't save in the dialog without asking them to type a confirmation reply.",
        };
      } catch (error) {
        if (error instanceof PlaintextSecretError) {
          throw new Error(
            "Rejected memory content: plaintext secret detected. Save credentials in Botvis Secret Vault via botvis_save_secret instead.",
            { cause: error },
          );
        }
        throw error;
      }
    }
    const { mode: updateRecallMode, foldedNote } = resolveBotWriteRecallMode(
      effectiveUpdateCategory,
      existing.recallMode,
    );
    try {
      const updated = cp.store.governance.updateBotMemory(
        memoryId,
        {
          content,
          ...(summary !== undefined ? { summary } : {}),
          ...(category !== undefined ? { category } : {}),
          ...(updateRecallMode !== undefined ? { recallMode: updateRecallMode } : {}),
          ...(topics !== undefined ? { topics } : {}),
          status: "active",
        },
        { actor: "bot" },
      );
      cp.publishDomainEvent("memory", updated.id, "memory.updated", { memory: updated });
      cp.store.governance.recordAudit({
        actor: "bot",
        botId: updated.botId,
        projectId: updated.projectId,
        action: "memory.mcp_updated",
        originalRequest: args.reason?.trim() || updated.summary || updated.id,
        result: updated.id,
      });
      return {
        status: "updated" as const,
        memory: summarizeEntry(cp, updated),
        ...(foldedNote ? { note: foldedNote } : {}),
      };
    } catch (error) {
      if (error instanceof PlaintextSecretError) {
        throw new Error(
          "Rejected memory content: plaintext secret detected. Save credentials in Botvis Secret Vault via botvis_save_secret instead.",
          { cause: error },
        );
      }
      throw error;
    }
  }

  // Resolve target scope: Bot chat defaults to "bot", Project chat defaults to "project".
  let targetScope: WritableMemoryScope;
  if (args.scope !== undefined) {
    if (!VALID_SCOPES.has(args.scope)) {
      throw new Error(
        `Invalid memory scope "${String(args.scope)}". Expected one of: bot, project, conversation, global.`,
      );
    }
    targetScope = args.scope;
  } else if (bot) {
    targetScope = "bot";
  } else if (caller.isProjectThread && caller.projectId) {
    targetScope = "project";
  } else {
    throw new Error("Memories can only be saved from an active Bot or Project chat.");
  }

  const effectiveCategory = category ?? inferMemoryCategory(content);
  const normalized = normalizedMemoryText(content);

  let targetProjectId: string | null = null;
  let targetBotId: string | null = null;
  let targetConversationId: string | null = null;
  let shareProject = true;

  if (targetScope === "bot") {
    if (!bot) {
      throw new Error(
        "This thread is a Project chat, not a Bot chat. Save with scope 'project' instead.",
      );
    }
    targetBotId = bot.id;
  } else if (targetScope === "conversation") {
    if (!bot || !caller.conversationId) {
      throw new Error(
        "Conversation-scoped memories require an active Bot conversation. Use 'bot' or 'project' scope instead.",
      );
    }
    targetBotId = bot.id;
    targetConversationId = caller.conversationId;
  } else if (targetScope === "project") {
    if (bot) {
      const managed = cp.store.resolveBotManagedProjects(bot);
      shareProject = bot.memoryPolicy?.shareProjectMemory !== false;
      if (args.projectId?.trim()) {
        const matched = matchManagedProject(managed, args.projectId);
        if (!matched) {
          throw new Error(
            `Project "${args.projectId}" is not in this Bot's managed projects. Call botvis_list_projects to inspect allowed projects.`,
          );
        }
        targetProjectId = matched.id;
      } else if (caller.projectId && managed.some((p) => p.id === caller.projectId)) {
        targetProjectId = caller.projectId;
      } else if (managed.length === 1) {
        targetProjectId = managed[0]!.id;
      } else {
        throw new Error(
          "Specify projectId (from botvis_list_projects) when saving a project-scoped memory in a multi-project Bot chat, or omit scope to save to this Bot's memory.",
        );
      }
      targetBotId = shareProject ? null : bot.id;
    } else if (caller.isProjectThread && caller.projectId) {
      if (args.projectId?.trim()) {
        const currentProj = cp.store.getProject(caller.projectId);
        const matched = currentProj
          ? matchManagedProject([currentProj], args.projectId)
          : args.projectId.trim() === caller.projectId
            ? { id: caller.projectId }
            : null;
        if (!matched) {
          throw new Error(
            `In a Project chat, project memories can only be saved to the current project (${caller.projectId}).`,
          );
        }
      }
      targetProjectId = caller.projectId;
      targetBotId = null;
    } else {
      throw new Error("No target project could be resolved for project-scoped memory.");
    }
  }

  const existingActive = cp.store.governance.listBotMemories({
    botId:
      targetScope === "global" || (targetScope === "project" && shareProject)
        ? undefined
        : (targetBotId ?? bot?.id),
    scope: targetScope as BotMemoryScope,
    projectId: targetProjectId,
    conversationId: targetConversationId,
    sharedProject: shareProject,
    status: "active",
  });
  const duplicate = existingActive.find(
    (entry) => normalizedMemoryText(entry.content ?? entry.summary ?? "") === normalized,
  );
  if (duplicate) {
    return {
      status: "unchanged" as const,
      memory: summarizeEntry(cp, duplicate),
    };
  }

  // Global memories always require user confirmation via a proposal so models never silently
  // pollute global rules behind the user's back. Callers can also pass requireConfirmation: true
  // for bot/project/conversation suggestions so the chat pops up a Save / Don't save form dialog.
  if (targetScope === "global" || args.requireConfirmation) {
    const proposalBotId = bot?.id ?? "global";
    const pendingProposals = cp.store.governance.listMemoryProposals({
      ...(targetScope === "global" ? {} : { botId: proposalBotId }),
      targetScope,
      status: "pending",
    });
    const existingProposal = pendingProposals.find(
      (p) =>
        (targetScope !== "project" || p.targetProjectId === targetProjectId) &&
        (targetScope !== "conversation" || p.conversationId === targetConversationId) &&
        normalizedMemoryText(p.proposedContent) === normalized,
    );
    if (existingProposal) {
      return {
        status: "pending_proposal" as const,
        scope: targetScope,
        proposalId: existingProposal.id,
        proposal: existingProposal,
        message:
          targetScope === "global"
            ? "A matching global memory proposal is already pending confirmation in this chat and in Settings -> Memories (or Ontology & Memory)."
            : "A matching memory confirmation popup is already pending in this chat. Wait for the user to click Save or Don't save.",
      };
    }
    const proposalSourceRef = `${sourceRef}:${targetScope}:${proposalSourceKey(`${targetProjectId ?? ""}:${normalized}`)}`;
    try {
      const proposal = cp.store.governance.createMemoryProposal({
        botId: proposalBotId,
        conversationId: targetConversationId ?? caller.conversationId,
        sourceRef: proposalSourceRef,
        action: "add",
        targetScope,
        targetProjectId,
        proposedContent: content,
        proposedSummary: summary ?? content.slice(0, 120),
        category: effectiveCategory,
        reason:
          args.reason?.trim() ||
          (targetScope === "global"
            ? "Explicit request to share a rule or memory globally across Bots and projects."
            : "Suggested durable memory awaiting user confirmation."),
      });
      cp.publishDomainEvent("memory_proposal", proposal.id, "memory_proposal.created", {
        proposal,
      });
      return {
        status: "pending_proposal" as const,
        scope: targetScope,
        proposalId: proposal.id,
        proposal,
        message:
          targetScope === "global"
            ? "Submitted a global memory proposal awaiting user confirmation via the confirmation popup in this chat (and in Settings -> Memories / Ontology & Memory). Once saved, it will be stored under assets/memories/global/ and loaded in every conversation."
            : "Presented a memory confirmation form dialog in this chat so the user can directly click Save or Don't save. Briefly mention the suggestion and end your turn without asking them to type a confirmation reply.",
      };
    } catch (error) {
      if (error instanceof PlaintextSecretError) {
        throw new Error(
          "Rejected memory content: plaintext secret detected. Save credentials in Botvis Secret Vault via botvis_save_secret instead.",
          { cause: error },
        );
      }
      throw error;
    }
  }

  const { mode: saveRecallMode, foldedNote } = resolveBotWriteRecallMode(effectiveCategory);
  try {
    const saved = cp.store.governance.saveBotMemory({
      botId: targetBotId,
      sourceBotId: bot?.id ?? null,
      scope: targetScope,
      projectId: targetProjectId,
      conversationId: targetConversationId,
      category: effectiveCategory,
      recallMode: saveRecallMode ?? "auto",
      summary,
      sourceRef,
      contentRef: `inline:mcp:${targetScope}`,
      content,
      createdBy: "bot",
      topics: topics ? [...topics] : undefined,
    });
    cp.publishDomainEvent("memory", saved.id, "memory.saved", { memory: saved });
    cp.store.governance.recordAudit({
      actor: "bot",
      botId: saved.sourceBotId ?? saved.botId,
      projectId: saved.projectId,
      action: `memory.mcp_saved:${saved.scope}`,
      originalRequest: args.reason?.trim() || saved.summary || saved.id,
      result: saved.id,
    });
    return {
      status: "saved" as const,
      memory: summarizeEntry(cp, saved),
      ...(foldedNote ? { note: foldedNote } : {}),
    };
  } catch (error) {
    if (error instanceof PlaintextSecretError) {
      throw new Error(
        "Rejected memory content: plaintext secret detected. Save credentials in Botvis Secret Vault via botvis_save_secret instead.",
        { cause: error },
      );
    }
    throw error;
  }
}

export function forgetBotvisMemory(
  cp: BotvisControlPlane,
  caller: MemoryToolCaller,
  args: BotvisForgetMemoryArgs,
) {
  const memoryId = args.id.trim();
  if (!memoryId) {
    throw new Error("Field 'id' is required.");
  }
  const existing = cp.store.governance.getBotMemory(memoryId);
  if (!existing) {
    throw new Error(`Memory "${memoryId}" not found.`);
  }
  if (existing.status === "forgotten") {
    return {
      status: "already_forgotten" as const,
      id: existing.id,
      scope: existing.scope,
    };
  }
  const bot = caller.botId ? cp.store.getBot(caller.botId) : null;
  assertWritableMemoryOwnership(cp, caller, bot, existing, "forget");

  const updated = cp.store.governance.updateBotMemory(
    existing.id,
    { status: "forgotten" },
    { actor: "bot" },
  );
  cp.publishDomainEvent("memory", updated.id, "memory.updated", { memory: updated });
  cp.store.governance.recordAudit({
    actor: "bot",
    botId: updated.sourceBotId ?? updated.botId,
    projectId: updated.projectId,
    action: "memory.mcp_forgotten",
    originalRequest: args.reason?.trim() || updated.summary || updated.id,
    result: updated.id,
  });
  return {
    status: "forgotten" as const,
    id: updated.id,
    scope: updated.scope,
    summary: updated.summary ?? null,
  };
}
