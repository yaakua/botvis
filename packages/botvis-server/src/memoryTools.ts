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
  containsPlaintextSecret,
  MAX_INLINE_ALWAYS_CHARS,
  normalizedMemoryText,
  PlaintextSecretError,
} from "@botvis/execution";
import type { BotvisControlPlane } from "./runtime.ts";

export interface MemoryToolCaller {
  readonly threadId: string | null;
  readonly botId: string | null;
  readonly conversationId: string | null;
  readonly userSources?: ReadonlyArray<{ id: string; text: string }> | undefined;
  readonly secretInActiveTurn?: boolean | undefined;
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
  if (existing.userLocked) {
    throw new Error(
      `Memory "${existing.id}" is locked by the user and cannot be ${verb === "edit" ? "edited" : "removed"} automatically.`,
    );
  }
  if (existing.scope === "global") {
    if (!bot && !(caller.isProjectThread && caller.projectId)) {
      throw new Error("Memories can only be changed from an active Bot or Project chat.");
    }
    return;
  }
  if (bot) {
    if (
      existing.scope === "conversation" &&
      (!caller.conversationId || existing.conversationId !== caller.conversationId)
    ) {
      throw new Error("Memory is outside this conversation.");
    }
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
  let content = args.content.trim();
  if (process.env.BOTVIS_MEMORY_V3 === "1") {
    // Remove only a standalone trailing housekeeping sentence. Preserve qualifiers
    // and verify the remaining excerpts against the original messages below.
    content = content
      .replace(
        /([。！？.!?])\s*(?:只保留这条新规则|请记住这项偏好|请记住这条规则|请简短确认|请记住这项偏好，简短确认)[。！!]?$/u,
        "$1",
      )
      .trim();
  }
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
  let sourceRef = `mcp:chat:${caller.threadId ?? caller.conversationId ?? "unknown"}`;

  if (containsPlaintextSecret(content) || caller.secretInActiveTurn) {
    throw new Error(
      "Rejected memory write: plaintext secret detected in this turn. Store credentials only via botvis_save_secret and do not retry botvis_save_memory for this turn.",
    );
  }

  if (process.env.BOTVIS_MEMORY_V3 === "1") {
    if (
      caller.parentTaskId ||
      caller.conversationId?.startsWith("conv_sched_") ||
      bot?.memoryPolicy?.autoRecordRoutineFacts === false
    )
      throw new Error("Automatic memory writes disabled for this context.");
    const sources = caller.userSources ?? [];
    if (sources.length === 0) {
      throw new Error(
        "No eligible personal user message in this turn can be saved to memory. Do not retry botvis_save_memory.",
      );
    }
    // Match from the latest turn so a repeated confirmation cannot bind to an older message.
    const ids = new Set<string>();
    let index = sources.length - 1;
    let end = sources[index]?.text.length ?? 0;
    for (const quote of content
      .split("\n")
      .map((s) => s.trim())
      .filter(Boolean)
      .reverse()) {
      while (index >= 0) {
        const position = sources[index]!.text.slice(0, end).lastIndexOf(quote);
        if (position >= 0) {
          ids.add(sources[index]!.id);
          end = position;
          break;
        }
        index--;
        end = sources[index]?.text.length ?? 0;
      }
      if (index < 0)
        throw new Error(
          "Use only exact user excerpts, one per line, in chronological order. Include the current confirmation.",
        );
    }
    if (!ids.has(sources.at(-1)?.id ?? ""))
      throw new Error("Include the current user's exact confirmation.");
    if (!summary || !topics?.length)
      throw new Error(
        'Provide summary (short English text) and topics (array of English paths, e.g. ["Design/Labels"]).',
      );
    sourceRef += "#" + [...ids].reverse().map(encodeURIComponent).join(",");
  }

  // Prevent AI agents from bloating always-loaded context with long procedures or checklists.
  // Default ("auto") and global AI writes always use on_demand progressive recall; fold oversized explicit "always" writes too.
  const resolveBotWriteRecallMode = (
    scope: WritableMemoryScope | BotMemoryScope,
    existingRecall?: BotMemoryRecallMode,
  ): { mode: BotMemoryRecallMode; foldedNote?: string } => {
    if (scope === "global") {
      return {
        mode: "on_demand",
        ...(requestedRecallMode === "always"
          ? {
              foldedNote:
                "Global memories saved automatically always use on_demand progressive recall so they never bloat every chat and can be undone in one click.",
            }
          : {}),
      };
    }
    const candidate = requestedRecallMode ?? existingRecall ?? "on_demand";
    if (content.length > MAX_INLINE_ALWAYS_CHARS && candidate === "always") {
      return {
        mode: "on_demand",
        foldedNote: `Saved as on_demand because content exceeds ${MAX_INLINE_ALWAYS_CHARS} chars; its summary stays visible in the progressive memory index and can be read in full via botvis_read_memory.`,
      };
    }
    return { mode: requestedRecallMode ?? existingRecall ?? "on_demand" };
  };

  // Update an existing unlocked memory via non-destructive supersede so any edit can be undone in one click.
  const memoryId = args.memoryId?.trim();
  if (memoryId) {
    const existing = cp.store.governance.getBotMemory(memoryId);
    if (!existing) {
      throw new Error(`Memory "${memoryId}" not found.`);
    }
    assertWritableMemoryOwnership(cp, caller, bot, existing, "edit");
    if (existing.status && existing.status !== "active")
      throw new Error("Cannot edit an inactive memory.");
    const { mode: updateRecallMode, foldedNote } = resolveBotWriteRecallMode(
      existing.scope,
      existing.recallMode,
    );
    try {
      const { memory: updated, superseded } = cp.store.governance.supersedeBotMemory(memoryId, {
        content,
        ...(summary !== undefined ? { summary } : {}),
        ...(category !== undefined ? { category } : {}),
        recallMode: updateRecallMode,
        ...(topics !== undefined ? { topics } : {}),
        sourceRef,
        createdBy: "bot",
        actor: "bot",
        reason: args.reason?.trim() || summary || existing.summary || memoryId,
      });
      cp.publishDomainEvent("memory", updated.id, "memory.saved", { memory: updated });
      cp.publishDomainEvent("memory", superseded.id, "memory.updated", { memory: superseded });
      cp.store.governance.recordAudit({
        actor: "bot",
        botId: updated.sourceBotId ?? updated.botId,
        projectId: updated.projectId,
        action: "memory.mcp_updated",
        originalRequest: args.reason?.trim() || updated.summary || updated.id,
        result: `${superseded.id}->${updated.id}`,
      });
      return {
        status: "updated" as const,
        memory: summarizeEntry(cp, updated),
        supersededMemoryId: superseded.id,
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

  const { mode: saveRecallMode, foldedNote } = resolveBotWriteRecallMode(targetScope);
  try {
    const saved = cp.store.governance.saveBotMemory({
      botId: targetScope === "global" ? null : targetBotId,
      sourceBotId: bot?.id ?? null,
      scope: targetScope,
      projectId: targetScope === "global" ? null : targetProjectId,
      conversationId: targetScope === "global" ? null : targetConversationId,
      category: effectiveCategory,
      recallMode: saveRecallMode,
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
  const bot = caller.botId ? cp.store.getBot(caller.botId) : null;
  assertWritableMemoryOwnership(cp, caller, bot, existing, "forget");

  if (existing.status === "forgotten") {
    return {
      status: "already_forgotten" as const,
      id: existing.id,
      scope: existing.scope,
    };
  }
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
