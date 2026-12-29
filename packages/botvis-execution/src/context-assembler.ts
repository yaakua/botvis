// @effect-diagnostics globalDate:off
import { resolveMemoryRecallMode } from "@botvis/contracts";
import { memoryBrief } from "@botvis/contracts/memory-topics";
import type { GovernanceStore } from "./governance-store.ts";
import { memoryRelevance } from "@botvis/contracts/memory-relevance";
import { rankedMemories, memoryEntries, type RankedMemory } from "./memory-recall.ts";
import {
  sameVisibleRevision,
  memoryIntent,
  memoryConditions,
  conditionMatches,
} from "./memory-trigger.ts";
import { memoryGraph } from "./memory-graph.ts";
import { MAX_INLINE_ALWAYS_CHARS } from "./memory-organizer.ts";
import { lookupMemories, type MemoryLookup } from "./memory-directory.ts";
export type { MemoryLookup } from "./memory-directory.ts";
import { id } from "./id.ts";
import type { OntologyStore } from "./ontology-store.ts";
import type {
  AssembledBotContext,
  BotMemoryEntry,
  BotProfile,
  BotSkill,
  ConflictResolutionChoice,
  ContextConflict,
  ContextPrecedenceLevel,
  OntologyContextHighlight,
  RelatedProjectMemoryEntry,
} from "./types.ts";

export const BOT_CONTEXT_PRECEDENCE: ReadonlyArray<ContextPrecedenceLevel> = [
  "guardrails",
  "current_turn_and_conversation",
  "project_memory",
  "related_project_memory",
  "skill",
  "bot_memory",
  "global_memory",
];

interface TopicDomain {
  readonly topic: string;
  readonly highRisk: boolean;
  readonly values: ReadonlyArray<{ readonly token: string; readonly pattern: RegExp }>;
}

const CONFLICT_DOMAINS: ReadonlyArray<TopicDomain> = [
  {
    topic: "package_manager",
    highRisk: false,
    values: [
      { token: "pnpm", pattern: /\bpnpm\b/i },
      { token: "bun", pattern: /\bbun\b/i },
      { token: "yarn", pattern: /\byarn\b/i },
      { token: "npm", pattern: /\bnpm\b/i },
    ],
  },
  {
    topic: "runtime_deployment_method",
    highRisk: false,
    values: [
      { token: "systemd", pattern: /\bsystemd\b/i },
      { token: "docker", pattern: /\bdocker\b/i },
      { token: "kubernetes", pattern: /\b(?:kubernetes|k8s|helm)\b/i },
      { token: "vercel", pattern: /\bvercel\b/i },
    ],
  },
  {
    topic: "test_runner",
    highRisk: false,
    values: [
      { token: "vitest", pattern: /\bvitest\b/i },
      { token: "jest", pattern: /\bjest\b/i },
      { token: "playwright", pattern: /\bplaywright\b/i },
    ],
  },
  {
    topic: "production_deploy_target",
    highRisk: true,
    values: [
      {
        token: "cnb_registry_deploy",
        pattern: /\b(?:cnb|registry\s+image|pull\s+image)\b|镜像仓库/i,
      },
      {
        token: "remote_docker_build",
        pattern: /\b(?:docker\s+build|docker\s+compose\s+build|direct\s+prod\s+build)\b/i,
      },
      { token: "staging", pattern: /\b(?:staging|uat)\b|预发/i },
      { token: "production", pattern: /\b(?:production|prod)\b|生产环境/i },
    ],
  },
  {
    topic: "security_and_destructive_policy",
    highRisk: true,
    values: [
      {
        token: "require_security_checks",
        pattern:
          /\b(?:require\s+approval|keep\s+checks|no\s+force\s+delete|safe\s+deploy)\b|必须审批|禁止删除/i,
      },
      {
        token: "skip_checks_or_delete",
        pattern:
          /\b(?:skip\s+checks|bypass\s+approval|force\s+delete|rm\s+-rf|drop\s+database|delete\s+production)\b|跳过检查|强制删除/i,
      },
    ],
  },
];

const HIGH_RISK_PATTERN =
  /(?:\b(?:production|prod\s+deploy|delete\s+resource|force\s+delete|drop\s+database|skip\s+security|bypass\s+approval|outbound\s+send|permission\s+escalation)\b|生产部署|删除资源|跳过安全|外发消息|权限放宽)/i;

function extractDomainValues(text: string, domain: TopicDomain): string[] {
  const matched: string[] = [];
  for (const val of domain.values) {
    if (val.pattern.test(text)) matched.push(val.token);
  }
  return matched;
}

function isConflictingPair(aVals: string[], bVals: string[]): boolean {
  if (aVals.length === 0 || bVals.length === 0) return false;
  return aVals.some((v) => !bVals.includes(v)) && bVals.some((v) => !aVals.includes(v));
}

function memoryText(memory: BotMemoryEntry): string {
  return `${memory.summary ?? ""}\n${memory.content ?? memory.contentRef}`.trim();
}

const MAX_RELEVANT_ON_DEMAND_SLOTS = 8;
const MAX_TURN_CLAUSES = 3;

function loadTurnClauses(ranked: readonly RankedMemory[], governance: GovernanceStore) {
  const items: RankedMemory[] = [];
  let matched = 0;
  let readFailures = 0;
  let stale = 0;
  for (const item of ranked) {
    if (!item.trigger) {
      items.push(item);
      continue;
    }
    if (++matched > MAX_RELEVANT_ON_DEMAND_SLOTS) continue;
    // summariesOnly projects at most 96 characters, even when two distinct rules share a prefix.
    let detail: BotMemoryEntry | null;
    try {
      detail = governance.getBotMemory(item.entry.id);
    } catch {
      readFailures++;
      items.push(item);
      continue;
    }
    if (!sameVisibleRevision(item.entry, detail)) {
      stale++;
      continue;
    }
    const clause = detail.content;
    items.push(
      clause?.trim() && clause.length <= MAX_INLINE_ALWAYS_CHARS
        ? { ...item, clause, body: clause.trim() }
        : item,
    );
  }
  return { items, matched, readFailures, stale };
}

function formatMatchHint(matchReason: string | null): string {
  if (!matchReason || matchReason === "text") return "";
  if (matchReason.includes(" → ") && !matchReason.startsWith("topic")) {
    return ` | ${matchReason}`;
  }
  return "";
}

function nearbyTopics(
  context: Parameters<typeof memoryEntries>[0],
  query: string,
  projectId?: string | null,
) {
  const relevance = memoryRelevance(query, "automatic");
  const topics = new Map<string, { count: number; score: number }>();
  for (const entry of memoryEntries(context)) {
    if ("sourceProjectName" in entry || (entry.projectId && entry.projectId !== projectId))
      continue;
    for (const label of memoryConditions(entry.topics)) {
      if (!/^[\p{L}\p{N} _-]+$/u.test(label)) continue;
      const score = conditionMatches(query, label) ? 1 : relevance(label);
      if (score < 0.25) continue;
      topics.set(label, { score, count: (topics.get(label)?.count ?? 0) + 1 });
    }
  }
  if (!topics.size || (topics.size === 1 && [...topics.values()][0]?.score === 1)) return "";
  let line = "[Memory topics · index only]";
  for (const [label, { count }] of [...topics]
    .sort((a, b) => b[1].score - a[1].score || b[1].count - a[1].count || a[0].localeCompare(b[0]))
    .slice(0, 6)) {
    const part = " when/" + label + " (" + count + ")";
    if (line.length + part.length <= 160) line += part;
  }
  return line;
}

function renderContext(
  context: AssembledBotContext,
  ranked: readonly RankedMemory[],
  maxChars: number,
  preserveLocked = false,
  topicMap = "",
) {
  const permanent: string[] = [];
  const dynamic: string[] = [];
  const included = new Map<string, string>();
  const seen = new Set<string>();
  const highlights: OntologyContextHighlight[] = [];
  const suffix = "\n...[truncated]";
  let remaining = maxChars - suffix.length;
  let truncated = (context.renderedContextPrompt?.length ?? 0) > maxChars;
  let permanentOverflow = false;
  const add = (target: string[], line: string) => {
    if (line.length + 2 > remaining) {
      truncated = true;
      return false;
    }
    target.push(line);
    remaining -= line.length + 2;
    return true;
  };

  // Reserve budget so short L0 guardrails never starve matching summaries.
  let inlineBudget = Math.max(320, Math.floor(remaining * 0.45));
  const foldedStanding: RankedMemory[] = [];
  const relevantOnDemand: RankedMemory[] = [];

  for (const item of ranked) {
    const key = item.body.normalize("NFKC").replace(/\s+/gu, " ");
    if (seen.has(key)) continue;

    if (item.priority > 0) {
      const scope =
        "sourceProjectName" in item.entry && "viaRelation" in item.entry
          ? `via ${item.entry.viaRelation} -> ${item.entry.sourceProjectName}`
          : item.entry.scope;
      const lock =
        item.priority === 3 ? "[LOCKED CONSTRAINT] " : item.entry.userLocked ? "[LOCKED] " : "";
      const line = `- ${lock}[${scope}/${item.entry.category ?? "fact"}] ${item.body}`;
      if (item.priority === 3 && preserveLocked) {
        permanent.push(line);
        remaining -= line.length + 2;
        inlineBudget -= line.length + 2;
        seen.add(key);
        included.set(item.entry.id, "always");
      } else if (
        item.body.length <= MAX_INLINE_ALWAYS_CHARS &&
        line.length + 2 <= Math.min(remaining, inlineBudget)
      ) {
        permanent.push(line);
        remaining -= line.length + 2;
        inlineBudget -= line.length + 2;
        seen.add(key);
        included.set(item.entry.id, "always");
      } else {
        // Long or over-budget standing rules fold cleanly into L1 instead of dropping.
        seen.add(key);
        foldedStanding.push(item);
      }
      continue;
    }

    seen.add(key);
    relevantOnDemand.push(item);
  }

  foldedStanding.sort(
    (a, b) =>
      (b.score > 0 ? 1 : 0) - (a.score > 0 ? 1 : 0) ||
      b.priority - a.priority ||
      b.score - a.score ||
      b.entry.updatedAt.localeCompare(a.entry.updatedAt) ||
      a.entry.id.localeCompare(b.entry.id),
  );

  const relevantHeader = "[Relevant memories · call botvis_read_memory(id) for full rules/details]";
  let relevantHeaderAdded = false;
  const ensureRelevantHeader = () => {
    if (relevantHeaderAdded) return true;
    if (relevantHeader.length + 2 > remaining) return false;
    dynamic.push(relevantHeader);
    remaining -= relevantHeader.length + 2;
    relevantHeaderAdded = true;
    return true;
  };

  for (const item of foldedStanding) {
    const scope = `${item.entry.scope}/${item.entry.category ?? "fact"}`;
    const hint = formatMatchHint(item.matchReason);
    const line = `- [rule · ${scope} | ${item.entry.id}${hint}] ${memoryBrief(item.entry)}`;
    if (!ensureRelevantHeader() || !add(dynamic, line)) {
      permanentOverflow = true;
      continue;
    }
    included.set(item.entry.id, item.matchReason ?? "always");
  }

  let relevantBudget = Math.min(1800, Math.floor(maxChars * 0.45));
  let relevantSlots = MAX_RELEVANT_ON_DEMAND_SLOTS;
  const clauses = new Map<string, string>();
  let triggerSummaries = 0;
  const hasTriggers = !!relevantOnDemand[0]?.trigger;
  for (const item of relevantOnDemand) {
    if (!item.trigger || clauses.size >= MAX_TURN_CLAUSES) break;
    if (!item.clause) continue;
    const line = `- [Full ${item.entry.category ?? "memory"} · ${item.trigger} | ${item.entry.id}] ${item.clause}`;
    const cost = line.length + 2;
    if (cost > Math.min(remaining, relevantBudget)) continue;
    add(dynamic, line);
    relevantBudget -= cost;
    relevantSlots--;
    included.set(item.entry.id, `clause:${item.trigger}`);
    clauses.set(item.entry.id, item.clause);
  }
  for (const item of relevantOnDemand) {
    if (relevantSlots < 1) break;
    if (clauses.has(item.entry.id)) continue;
    const hint = formatMatchHint(item.matchReason);
    const line = `- [${item.topic} | ${item.entry.id}${hint}] ${memoryBrief(item.entry)}`;
    const headerCost = hasTriggers && !relevantHeaderAdded ? relevantHeader.length + 2 : 0;
    const cost = line.length + 2 + headerCost;
    if (hasTriggers && cost > remaining) continue;
    if (cost > relevantBudget || !ensureRelevantHeader() || !add(dynamic, line)) continue;
    relevantBudget -= cost;
    relevantSlots -= 1;
    if (item.trigger) triggerSummaries++;
    included.set(item.entry.id, item.reason);
  }

  if (topicMap && topicMap.length + 2 <= Math.min(remaining, relevantBudget))
    add(dynamic, topicMap);

  let highlightBudget = Math.min(600, Math.max(0, remaining));
  for (const h of context.ontologyHighlights) {
    const desc = h.summary && h.summary !== h.entityName ? ": " + h.summary.slice(0, 120) : "";
    const line = `- [${h.entityKind} | ${h.relationType}] ${h.entityName}${desc}`;
    if (line.length + 2 <= highlightBudget && add(dynamic, line)) {
      highlights.push(h);
      highlightBudget -= line.length + 2;
    }
  }
  for (const skill of context.skills) {
    add(
      dynamic,
      `- [Skill] ${skill.name}: ${(skill.description || skill.content).trim().slice(0, 220)}`,
    );
  }
  for (const note of context.autoOverrideNotes) add(dynamic, "- " + note);
  const stableText = permanent.join("\n");
  const dynamicText = dynamic.join("\n") + (truncated ? suffix : "");
  return {
    stableText,
    dynamicText,
    permanentOverflow,
    included,
    clauses,
    triggerSummaries,
    highlights,
    text: [stableText, dynamicText].filter(Boolean).join("\n\n"),
  };
}

export function formatAssembledContextPrompt(
  context: AssembledBotContext,
  options?: { maxChars?: number | undefined },
): string {
  const maxChars = Math.max(200, Math.floor(options?.maxChars ?? 6000));
  if (
    context.renderedContextPrompt &&
    (!options?.maxChars || context.renderedContextPrompt.length <= maxChars)
  )
    return context.renderedContextPrompt;
  return renderContext(
    context,
    rankedMemories(context, () => 1),
    maxChars,
  ).text;
}

export interface AssembleContextInput {
  readonly bot: BotProfile;
  readonly projectId?: string | null | undefined;
  readonly conversationId?: string | null | undefined;
  readonly taskId?: string | null | undefined;
  readonly userMessage?: string | undefined;
  readonly maxChars?: number | undefined;
  readonly allowedProjectIds?: ReadonlySet<string> | undefined;
  readonly includeMemories?: boolean | undefined;
  readonly includeSkills?: boolean | undefined;
  readonly semanticDirectory?: boolean | undefined;
  readonly turnHints?: boolean | undefined;
}

/**
 * Enforces the 7-level context precedence ladder:
 * 1. Guardrails > 2. Current Turn & Conversation > 3. Project Memory >
 * 4. Related Project Memory (Ontology) > 5. Skills > 6. Bot Memory > 7. Global Memory
 * and classifies Memory vs Skill/Instruction conflicts into 3 tiers.
 */
export class BotContextAssembler {
  private readonly governance: GovernanceStore;
  private readonly ontology: OntologyStore | null;

  constructor(governance: GovernanceStore, ontology?: OntologyStore | null) {
    this.governance = governance;
    this.ontology = ontology ?? null;
  }

  private candidates(
    input: AssembleContextInput,
    summariesOnly = false,
    browse = false,
    ids?: readonly string[],
  ) {
    const includeMemories = input.includeMemories ?? true;
    const inheritGlobal = input.bot.memoryPolicy?.inheritGlobalMemory !== false;
    const shareProject = input.bot.memoryPolicy?.shareProjectMemory !== false;

    const list = (query: Parameters<GovernanceStore["listBotMemories"]>[0]) =>
      this.governance
        .listBotMemories({ ...query, status: "active", summariesOnly, ids })
        .filter(
          (entry) =>
            !entry.projectId ||
            !input.allowedProjectIds ||
            input.allowedProjectIds.has(entry.projectId),
        );

    const globalMemories = includeMemories && inheritGlobal ? list({ scope: "global" }) : [];
    const botMemories = includeMemories
      ? list({
          botId: input.bot.id,
          scope: "bot",
        })
      : [];
    const projectMemories =
      includeMemories &&
      input.projectId &&
      (!input.allowedProjectIds || input.allowedProjectIds.has(input.projectId))
        ? list({
            botId: shareProject ? undefined : input.bot.id,
            scope: "project",
            projectId: input.projectId,
            sharedProject: shareProject,
          })
        : [];
    const conversationMemories =
      includeMemories && input.conversationId
        ? list({
            botId: input.bot.id,
            scope: "conversation",
            conversationId: input.conversationId,
          })
        : [];
    const taskMemories =
      includeMemories && input.taskId
        ? list({
            botId: input.bot.id,
            scope: "task",
            taskId: input.taskId,
          })
        : [];

    const scoped = [
      ...globalMemories,
      ...botMemories,
      ...projectMemories,
      ...conversationMemories,
      ...taskMemories,
    ];
    const graph = memoryGraph(
      input.semanticDirectory ? null : this.ontology,
      input,
      scoped,
      browse,
    );
    const relatedProjectMemories: RelatedProjectMemoryEntry[] = [];
    const ontologyHighlights: OntologyContextHighlight[] = [];
    const seenProjects = new Set([input.projectId]);
    for (const hit of graph.values()) {
      if (hit.selected || hit.hop > 0)
        ontologyHighlights.push({
          entityId: hit.entityId,
          entityName: hit.entityName,
          entityKind: hit.entityKind,
          relationType: hit.relationType,
          summary: hit.summary,
          hop: hit.hop,
        });
      const projectId = hit.entity.refId;
      if (
        (hit.hop === 0 && !hit.selected) ||
        hit.entityKind !== "project" ||
        !projectId ||
        seenProjects.has(projectId)
      )
        continue;
      seenProjects.add(projectId);
      for (const memory of list({
        botId: shareProject ? undefined : input.bot.id,
        scope: "project",
        projectId,
        sharedProject: shareProject,
      }))
        relatedProjectMemories.push({
          ...memory,
          sourceProjectId: projectId,
          sourceProjectName: hit.entityName,
          viaRelation: hit.relationType === "anchor" ? "references" : hit.relationType,
        });
    }
    return {
      globalMemories,
      botMemories,
      projectMemories,
      conversationMemories,
      taskMemories,
      relatedProjectMemories,
      ontologyHighlights,
      graph,
    };
  }

  private visibleDirectory(entries: BotMemoryEntry[], input: AssembleContextInput) {
    return entries.filter(
      (entry) =>
        resolveMemoryRecallMode(entry) !== "always" &&
        (!entry.projectId || entry.projectId === input.projectId),
    );
  }

  directory(input: AssembleContextInput, ids?: readonly string[]) {
    return this.visibleDirectory(
      memoryEntries(this.candidates({ ...input, semanticDirectory: true }, true, false, ids)),
      input,
    );
  }

  lookup(input: AssembleContextInput, request: MemoryLookup) {
    // Graph traversal needs the complete candidate set. A semantic ID read only
    // needs the requested rows, still subject to every existing scope filter.
    const requestedIds =
      request.kind === "read"
        ? request.ids?.length
          ? request.ids
          : request.id
            ? [request.id]
            : []
        : undefined;
    const candidates = this.candidates(
      input,
      true,
      request.kind === "topic" || request.kind === "related",
      input.semanticDirectory ? requestedIds : undefined,
    );
    const entries = memoryEntries(candidates);
    if (requestedIds) {
      const visible = new Map(entries.map((m) => [m.id, m]));
      const details: BotMemoryEntry[] = [];
      for (const memoryId of requestedIds) {
        const entry = visible.get(memoryId);
        if (!entry) continue;
        const detail = this.governance.getBotMemory(memoryId);
        if (sameVisibleRevision(entry, detail)) details.push(detail);
      }
      return lookupMemories(details, candidates.graph, request);
    }
    return lookupMemories(entries, candidates.graph, request);
  }

  search(input: AssembleContextInput, options: { summariesOnly?: boolean } = {}) {
    const relevance = memoryRelevance(input.userMessage ?? "");
    const candidates = this.candidates(input, options.summariesOnly);
    return rankedMemories(candidates, relevance, {
      search: true,
      graph: candidates.graph,
      query: input.userMessage,
    })
      .slice(0, 6)
      .map(({ entry }) => entry);
  }

  assemble(input: AssembleContextInput): AssembledBotContext {
    return this.assembleForTurn(input).context;
  }

  assembleForTurn(input: AssembleContextInput) {
    const semantic = input.semanticDirectory ?? process.env.BOTVIS_MEMORY_V3 === "1";
    const candidates = this.candidates(
      { ...input, semanticDirectory: semantic },
      input.userMessage !== undefined,
    );
    const relevance = semantic ? () => 0 : memoryRelevance(input.userMessage ?? "", "automatic");
    const enabled =
      !semantic &&
      input.userMessage !== undefined &&
      input.includeMemories !== false &&
      (input.turnHints ?? process.env.BOTVIS_MEMORY_TURN_HINTS !== "0");
    const intent = enabled && memoryIntent(input.userMessage ?? "");
    const suggestions = semantic
      ? rankedMemories(candidates, relevance, { standingOnly: true })
      : rankedMemories(candidates, relevance, {
          ...(intent ? { turn: { intent, projectId: input.projectId } } : {}),
          graph: candidates.graph,
          query: input.userMessage,
        });
    const loaded = suggestions.some((item) => item.trigger)
      ? loadTurnClauses(suggestions, this.governance)
      : null;
    const ranked = loaded?.items ?? suggestions;
    const matching = new Set(ranked.map(({ entry }) => entry.id));
    const matched = (m: BotMemoryEntry) => matching.has(m.id);
    const globalMemories = candidates.globalMemories.filter(matched);
    const projectMemories = candidates.projectMemories.filter(matched);
    const botMemories = candidates.botMemories.filter(matched);
    const conversationMemories = candidates.conversationMemories.filter(matched);
    const taskMemories = candidates.taskMemories.filter(matched);
    const relatedProjectMemories = candidates.relatedProjectMemories.filter(matched);
    const ontologyHighlights = candidates.ontologyHighlights
      .filter(
        (h) =>
          candidates.graph.get(h.entityId)?.selected ||
          relevance(h.entityName + " " + h.summary) > 0,
      )
      .slice(0, 4);
    const allBotSkills =
      input.includeSkills !== false
        ? this.governance.listBotSkills(input.bot.id, { enabledOnly: true })
        : [];
    const skills =
      input.bot.skillIds && input.bot.skillIds.length > 0
        ? allBotSkills.filter((s) => input.bot.skillIds!.includes(s.id) || s.botId === input.bot.id)
        : allBotSkills;

    const conflicts: ContextConflict[] = [];
    const autoOverrideNotes: string[] = [];
    const instructionsText = input.bot.instructions ?? input.bot.description ?? "";

    // Check locked global constraint guardrails against Bot instructions & current turn
    for (const mem of globalMemories) {
      const isLockedGlobalConstraint =
        mem.scope === "global" && mem.userLocked && mem.category === "constraint";
      if (!isLockedGlobalConstraint) continue;

      const text = memoryText(mem);
      for (const domain of CONFLICT_DOMAINS) {
        const memVals = extractDomainValues(text, domain);
        if (memVals.length === 0) continue;

        if (instructionsText) {
          const instrVals = extractDomainValues(instructionsText, domain);
          if (isConflictingPair(memVals, instrVals)) {
            conflicts.push({
              id: id("conf"),
              tier: "high_risk_conflict",
              topic: domain.topic,
              summary: `Locked global constraint (${memVals.join("/")}) conflicts with bot instructions (${instrVals.join("/")}).`,
              memoryId: mem.id,
              memoryScope: mem.scope,
              memoryContent: mem.content ?? mem.contentRef,
              memoryUpdatedAt: mem.updatedAt,
              skillId: null,
              skillName: "Bot Instructions",
              skillExcerpt: instructionsText.slice(0, 240),
              skillUpdatedAt: input.bot.updatedAt ?? null,
              requiresApproval: true,
              blocking: true,
              autoAppliedNote: null,
              status: "pending",
              resolution: null,
            });
          }
        }

        if (input.userMessage) {
          const turnVals = extractDomainValues(input.userMessage, domain);
          if (isConflictingPair(memVals, turnVals)) {
            conflicts.push({
              id: id("conf"),
              tier: "high_risk_conflict",
              topic: domain.topic,
              summary: `Locked global constraint (${memVals.join("/")}) conflicts with user instruction (${turnVals.join("/")}).`,
              memoryId: mem.id,
              memoryScope: mem.scope,
              memoryContent: mem.content ?? mem.contentRef,
              memoryUpdatedAt: mem.updatedAt,
              skillId: null,
              skillName: "User Instruction",
              skillExcerpt: input.userMessage.slice(0, 240),
              skillUpdatedAt: null,
              requiresApproval: true,
              blocking: true,
              autoAppliedNote: null,
              status: "pending",
              resolution: null,
            });
          }
        }
      }
    }

    for (const skill of skills) {
      const skillText = `${skill.name}\n${skill.description}\n${skill.content}`;

      for (const domain of CONFLICT_DOMAINS) {
        const skillVals = extractDomainValues(skillText, domain);
        if (skillVals.length === 0) continue;

        // Check Guardrails / Tier 2 / Tier 3: Global Memory vs Skill
        for (const mem of input.userMessage === undefined
          ? candidates.globalMemories
          : globalMemories) {
          const text = memoryText(mem);
          const memVals = extractDomainValues(text, domain);
          if (!isConflictingPair(memVals, skillVals)) continue;

          const isLockedGlobalConstraint =
            mem.scope === "global" && mem.userLocked && mem.category === "constraint";
          const highRisk =
            isLockedGlobalConstraint ||
            domain.highRisk ||
            HIGH_RISK_PATTERN.test(text) ||
            HIGH_RISK_PATTERN.test(skillText);
          if (highRisk) {
            conflicts.push({
              id: id("conf"),
              tier: "high_risk_conflict",
              topic: domain.topic,
              summary: isLockedGlobalConstraint
                ? `Locked global constraint (${memVals.join("/")}) conflicts with skill "${skill.name}" (${skillVals.join("/")}).`
                : `High-risk conflict on ${domain.topic}: global memory (${memVals.join("/")}) conflicts with skill "${skill.name}" (${skillVals.join("/")}).`,
              memoryId: mem.id,
              memoryScope: mem.scope,
              memoryContent: mem.content ?? mem.contentRef,
              memoryUpdatedAt: mem.updatedAt,
              skillId: skill.id,
              skillName: skill.name,
              skillExcerpt: skill.content.slice(0, 240),
              skillUpdatedAt: skill.updatedAt,
              requiresApproval: true,
              blocking: true,
              autoAppliedNote: null,
              status: "pending",
              resolution: null,
            });
          } else {
            const isProtectedMemory = mem.userLocked || mem.updatedAt >= skill.updatedAt;
            if (isProtectedMemory) {
              conflicts.push({
                id: id("conf"),
                tier: "soft_conflict",
                topic: domain.topic,
                summary: `Global memory (${memVals.join("/")}) conflicts with Skill "${skill.name}" (${skillVals.join("/")}). Choose which rule to keep.`,
                memoryId: mem.id,
                memoryScope: mem.scope,
                memoryContent: mem.content ?? mem.contentRef,
                memoryUpdatedAt: mem.updatedAt,
                skillId: skill.id,
                skillName: skill.name,
                skillExcerpt: skill.content.slice(0, 240),
                skillUpdatedAt: skill.updatedAt,
                requiresApproval: false,
                blocking: false,
                autoAppliedNote: null,
                status: "pending",
                resolution: null,
              });
            }
          }
        }

        // Check Tier 1 / Tier 3: Project Memory vs Skill
        for (const mem of input.userMessage === undefined
          ? candidates.projectMemories
          : projectMemories) {
          const text = memoryText(mem);
          const memVals = extractDomainValues(text, domain);
          if (!isConflictingPair(memVals, skillVals)) continue;

          const highRisk =
            domain.highRisk || HIGH_RISK_PATTERN.test(text) || HIGH_RISK_PATTERN.test(skillText);
          if (highRisk) {
            conflicts.push({
              id: id("conf"),
              tier: "high_risk_conflict",
              topic: domain.topic,
              summary: `High-risk conflict on ${domain.topic}: project memory (${memVals.join("/")}) conflicts with skill "${skill.name}" (${skillVals.join("/")}).`,
              memoryId: mem.id,
              memoryScope: mem.scope,
              memoryContent: mem.content ?? mem.contentRef,
              memoryUpdatedAt: mem.updatedAt,
              skillId: skill.id,
              skillName: skill.name,
              skillExcerpt: skill.content.slice(0, 240),
              skillUpdatedAt: skill.updatedAt,
              requiresApproval: true,
              blocking: true,
              autoAppliedNote: null,
              status: "pending",
              resolution: null,
            });
          } else {
            const note = `Applied project memory (${memVals.join("/")}) instead of Skill "${skill.name}" default (${skillVals.join("/")}).`;
            autoOverrideNotes.push(note);
            conflicts.push({
              id: id("conf"),
              tier: "local_override",
              topic: domain.topic,
              summary: note,
              memoryId: mem.id,
              memoryScope: mem.scope,
              memoryContent: mem.content ?? mem.contentRef,
              memoryUpdatedAt: mem.updatedAt,
              skillId: skill.id,
              skillName: skill.name,
              skillExcerpt: skill.content.slice(0, 240),
              skillUpdatedAt: skill.updatedAt,
              requiresApproval: false,
              blocking: false,
              autoAppliedNote: note,
              status: "auto_resolved",
              resolution: null,
            });
          }
        }

        // Check Tier 1 / Tier 3: Current User Turn vs Skill
        if (input.userMessage) {
          const turnVals = extractDomainValues(input.userMessage, domain);
          if (isConflictingPair(turnVals, skillVals)) {
            const highRisk =
              domain.highRisk ||
              HIGH_RISK_PATTERN.test(input.userMessage) ||
              HIGH_RISK_PATTERN.test(skillText);
            if (!highRisk) {
              const note = `Applied current user instruction (${turnVals.join("/")}) instead of Skill "${skill.name}" default (${skillVals.join("/")}).`;
              autoOverrideNotes.push(note);
              conflicts.push({
                id: id("conf"),
                tier: "local_override",
                topic: domain.topic,
                summary: note,
                memoryId: null,
                memoryScope: "conversation",
                memoryContent: input.userMessage,
                memoryUpdatedAt: null,
                skillId: skill.id,
                skillName: skill.name,
                skillExcerpt: skill.content.slice(0, 240),
                skillUpdatedAt: skill.updatedAt,
                requiresApproval: false,
                blocking: false,
                autoAppliedNote: note,
                status: "auto_resolved",
                resolution: null,
              });
            }
          }
        }

        // Check Tier 2 / Tier 3: Bot Memory vs Skill
        for (const mem of input.userMessage === undefined ? candidates.botMemories : botMemories) {
          const text = memoryText(mem);
          const memVals = extractDomainValues(text, domain);
          if (!isConflictingPair(memVals, skillVals)) continue;

          const highRisk =
            domain.highRisk || HIGH_RISK_PATTERN.test(text) || HIGH_RISK_PATTERN.test(skillText);
          if (highRisk) {
            conflicts.push({
              id: id("conf"),
              tier: "high_risk_conflict",
              topic: domain.topic,
              summary: `High-risk conflict on ${domain.topic}: bot memory (${memVals.join("/")}) conflicts with skill "${skill.name}" (${skillVals.join("/")}).`,
              memoryId: mem.id,
              memoryScope: mem.scope,
              memoryContent: mem.content ?? mem.contentRef,
              memoryUpdatedAt: mem.updatedAt,
              skillId: skill.id,
              skillName: skill.name,
              skillExcerpt: skill.content.slice(0, 240),
              skillUpdatedAt: skill.updatedAt,
              requiresApproval: true,
              blocking: true,
              autoAppliedNote: null,
              status: "pending",
              resolution: null,
            });
          } else {
            const isProtectedMemory = mem.userLocked || mem.updatedAt >= skill.updatedAt;
            if (isProtectedMemory) {
              conflicts.push({
                id: id("conf"),
                tier: "soft_conflict",
                topic: domain.topic,
                summary: `Bot memory (${memVals.join("/")}) conflicts with Skill "${skill.name}" (${skillVals.join("/")}). Choose which rule to keep.`,
                memoryId: mem.id,
                memoryScope: mem.scope,
                memoryContent: mem.content ?? mem.contentRef,
                memoryUpdatedAt: mem.updatedAt,
                skillId: skill.id,
                skillName: skill.name,
                skillExcerpt: skill.content.slice(0, 240),
                skillUpdatedAt: skill.updatedAt,
                requiresApproval: false,
                blocking: false,
                autoAppliedNote: null,
                status: "pending",
                resolution: null,
              });
            }
          }
        }
      }
    }

    const assembled: AssembledBotContext = {
      botId: input.bot.id,
      projectId: input.projectId ?? null,
      conversationId: input.conversationId ?? null,
      taskId: input.taskId ?? null,
      precedenceOrder: [...BOT_CONTEXT_PRECEDENCE],
      instructions: instructionsText,
      globalMemories,
      botMemories,
      projectMemories,
      relatedProjectMemories,
      conversationMemories,
      taskMemories,
      ontologyHighlights,
      skills,
      autoOverrideNotes,
      conflicts,
      blockedByHighRiskConflict: conflicts.some((c) => c.blocking),
    };

    // A compact directory of nearby topics gives the model a route to detail without
    // treating a partial subject match as an instruction. Never enumerate graph neighbours.
    const topicMap =
      intent && !loaded?.stale && intent.actionable
        ? nearbyTopics(candidates, intent.text, input.projectId)
        : "";
    const rendered = renderContext(assembled, ranked, input.maxChars ?? 6000, true, topicMap);
    const sent = (memory: BotMemoryEntry) => {
      const reason = rendered.included.get(memory.id);
      if (!reason) return false;
      const clause = rendered.clauses.get(memory.id);
      if (clause) memory.content = clause;
      memory.recallReason = reason;
      return true;
    };
    assembled.globalMemories = globalMemories.filter(sent);
    assembled.botMemories = botMemories.filter(sent);
    assembled.projectMemories = projectMemories.filter(sent);
    assembled.relatedProjectMemories = relatedProjectMemories.filter(sent);
    assembled.conversationMemories = conversationMemories.filter(sent);
    assembled.taskMemories = taskMemories.filter(sent);
    assembled.ontologyHighlights = rendered.highlights;
    if (rendered.text) assembled.renderedContextPrompt = rendered.text;
    return {
      directoryEntries: semantic ? this.visibleDirectory(memoryEntries(candidates), input) : [],
      context: assembled,
      triggerDiagnostics: {
        enabled,
        intent: loaded ? "intent" : null,
        matched: loaded?.matched ?? 0,
        clauses: rendered.clauses.size,
        summaries: rendered.triggerSummaries,
        readFailures: loaded?.readFailures ?? 0,
        stale: loaded?.stale ?? 0,
      },
      stableText: rendered.stableText,
      dynamicText: rendered.dynamicText,
      permanentOverflow: rendered.permanentOverflow,
    };
  }

  resolveConflict(input: {
    botId: string;
    choice: ConflictResolutionChoice;
    memoryId?: string | null | undefined;
    skillId?: string | null | undefined;
    conversationId?: string | null | undefined;
    taskId?: string | null | undefined;
    note?: string | undefined;
    actor?: string | undefined;
  }): {
    ok: true;
    choice: ConflictResolutionChoice;
    updatedMemory: BotMemoryEntry | null;
    updatedSkill: BotSkill | null;
  } {
    const actor = input.actor ?? "local-user";
    let updatedMemory: BotMemoryEntry | null = null;
    let updatedSkill: BotSkill | null = null;

    const memory = input.memoryId ? this.governance.getBotMemory(input.memoryId) : null;
    const skill = input.skillId ? this.governance.getBotSkill(input.skillId) : null;

    if (input.choice === "prefer_memory_update_skill" && skill && memory) {
      const memText = memory.content ?? memory.contentRef;
      const nextVersion = bumpPatchVersion(skill.version);
      const updatedContent = `${skill.content.trim()}\n\nUpdated rule from Bot memory: ${memText}`;
      updatedSkill = this.governance.updateBotSkill(skill.id, {
        content: updatedContent,
        version: nextVersion,
      });
    } else if (input.choice === "prefer_skill_update_memory" && memory && skill) {
      updatedMemory = this.governance.updateBotMemory(
        memory.id,
        {
          status: "superseded",
          userLocked: false,
        },
        { actor: "user" },
      );
    }

    this.governance.recordAudit({
      actor,
      botId: input.botId,
      taskId: input.taskId ?? null,
      action: `conflict.resolved:${input.choice}`,
      originalRequest: input.note ?? `Resolved memory/skill conflict via ${input.choice}`,
      result: input.choice,
    });

    return {
      ok: true,
      choice: input.choice,
      updatedMemory,
      updatedSkill,
    };
  }
}

function bumpPatchVersion(version: string): string {
  const parts = version.split(".").map((n) => Number(n));
  if (parts.length === 3 && parts.every((n) => Number.isInteger(n) && n >= 0)) {
    return `${parts[0]}.${parts[1]}.${parts[2]! + 1}`;
  }
  return "1.0.1";
}
