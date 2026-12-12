// @effect-diagnostics globalDate:off
import type { GovernanceStore } from "./governance-store.ts";
import { memoryRelevance } from "@botvis/contracts/memory-relevance";
import { rankedMemories } from "./memory-recall.ts";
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
  OntologyEntity,
  OntologyRelationType,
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

const GRAPH_RETRIEVAL_RELATIONS = new Set<OntologyRelationType>([
  "depends_on",
  "belongs_to",
  "deploys_to",
  "consumes_api",
  "shares_infra",
  "continues",
  "decided_in",
  "supersedes",
  "references",
  "related_to",
  "discusses",
]);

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

function renderContext(
  context: AssembledBotContext,
  ranked: ReturnType<typeof rankedMemories>,
  maxChars: number,
  preserveLocked = false,
) {
  const permanent: string[] = [];
  const dynamic: string[] = [];
  const included = new Set<string>();
  const seen = new Set<string>();
  const highlights: OntologyContextHighlight[] = [];
  const suffix = "\n...[truncated]";
  let remaining = maxChars - suffix.length;
  let truncated = false;
  let permanentOverflow = false;
  let detailBudget = Math.min(1400, Math.floor(maxChars / 2));
  let detailSlots = 4;
  const add = (target: string[], line: string) => {
    if (line.length + 2 > remaining) {
      truncated = true;
      return false;
    }
    target.push(line);
    remaining -= line.length + 2;
    return true;
  };

  for (const { entry, body, priority } of ranked) {
    const key = body.normalize("NFKC").replace(/\s+/gu, " ");
    if (seen.has(key)) continue;
    const scope =
      "sourceProjectName" in entry && "viaRelation" in entry
        ? `via ${entry.viaRelation} -> ${entry.sourceProjectName}`
        : entry.scope;
    const lock = priority === 3 ? "[LOCKED CONSTRAINT] " : entry.userLocked ? "[LOCKED] " : "";
    const line = `- ${lock}[${scope}/${entry.category ?? "fact"}] ${body}`;
    const detailCost = line.length + (dynamic.length ? 1 : 0);
    if (priority === 0 && (detailSlots < 1 || detailCost > detailBudget)) continue;
    if (priority === 3 && preserveLocked) {
      permanent.push(line);
      remaining -= line.length + 2;
    } else if (!add(priority ? permanent : dynamic, line)) {
      if (priority) permanentOverflow = true;
      continue;
    }
    if (!priority) {
      detailBudget -= detailCost;
      detailSlots--;
    }
    seen.add(key);
    included.add(entry.id);
  }
  for (const h of context.ontologyHighlights) {
    const desc = h.summary && h.summary !== h.entityName ? ": " + h.summary : "";
    if (add(dynamic, `- [${h.entityKind} | ${h.relationType}] ${h.entityName}${desc}`))
      highlights.push(h);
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

  private candidates(input: AssembleContextInput) {
    const includeMemories = input.includeMemories ?? true;
    const inheritGlobal = input.bot.memoryPolicy?.inheritGlobalMemory !== false;
    const shareProject = input.bot.memoryPolicy?.shareProjectMemory !== false;

    const globalMemories =
      includeMemories && inheritGlobal
        ? this.governance.listBotMemories({
            scope: "global",
            status: "active",
          })
        : [];
    const botMemories = includeMemories
      ? this.governance.listBotMemories({
          botId: input.bot.id,
          scope: "bot",
          status: "active",
        })
      : [];
    const projectMemories =
      includeMemories &&
      input.projectId &&
      (!input.allowedProjectIds || input.allowedProjectIds.has(input.projectId))
        ? this.governance.listBotMemories({
            botId: shareProject ? undefined : input.bot.id,
            scope: "project",
            projectId: input.projectId,
            sharedProject: shareProject,
            status: "active",
          })
        : [];
    const conversationMemories =
      includeMemories && input.conversationId
        ? this.governance.listBotMemories({
            botId: input.bot.id,
            scope: "conversation",
            conversationId: input.conversationId,
            status: "active",
          })
        : [];
    const taskMemories =
      includeMemories && input.taskId
        ? this.governance.listBotMemories({
            botId: input.bot.id,
            scope: "task",
            taskId: input.taskId,
            status: "active",
          })
        : [];

    const { relatedProjectMemories, ontologyHighlights } = this.assembleGraphContext(
      input,
      includeMemories,
      shareProject,
      new Set<string>([
        ...globalMemories.map((m) => m.id),
        ...botMemories.map((m) => m.id),
        ...projectMemories.map((m) => m.id),
        ...conversationMemories.map((m) => m.id),
        ...taskMemories.map((m) => m.id),
      ]),
    );

    const entityHits = new Set(
      ontologyHighlights.filter((h) => h.hop === 0).map((h) => h.entityId),
    );
    return {
      globalMemories,
      botMemories,
      projectMemories,
      conversationMemories,
      taskMemories,
      relatedProjectMemories,
      ontologyHighlights,
      entityHits,
    };
  }

  search(input: AssembleContextInput) {
    const relevance = memoryRelevance(input.userMessage ?? "");
    const candidates = this.candidates(input);
    return rankedMemories(candidates, relevance, true, candidates.entityHits)
      .slice(0, 6)
      .map(({ entry }) => entry);
  }

  assemble(input: AssembleContextInput): AssembledBotContext {
    return this.assembleForTurn(input).context;
  }

  assembleForTurn(input: AssembleContextInput) {
    const candidates = this.candidates(input);
    const relevance = memoryRelevance(input.userMessage ?? "");
    const ranked = rankedMemories(candidates, relevance, false, candidates.entityHits);
    const matching = new Set(ranked.map(({ entry }) => entry.id));
    const matched = (m: BotMemoryEntry) => matching.has(m.id);
    const globalMemories = candidates.globalMemories.filter(matched);
    const projectMemories = candidates.projectMemories.filter(matched);
    const botMemories = candidates.botMemories.filter(matched);
    const conversationMemories = candidates.conversationMemories.filter(matched);
    const taskMemories = candidates.taskMemories.filter(matched);
    const relatedProjectMemories = candidates.relatedProjectMemories.filter(matched);
    const ontologyHighlights = candidates.ontologyHighlights
      .filter((h) => h.hop === 0 || relevance(h.entityName + " " + h.summary) > 0)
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
        for (const mem of globalMemories) {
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
        for (const mem of botMemories) {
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

    const rendered = renderContext(assembled, ranked, input.maxChars ?? 6000, true);
    const sent = (memory: BotMemoryEntry) => rendered.included.has(memory.id);
    assembled.globalMemories = globalMemories.filter(sent);
    assembled.botMemories = botMemories.filter(sent);
    assembled.projectMemories = projectMemories.filter(sent);
    assembled.relatedProjectMemories = relatedProjectMemories.filter(sent);
    assembled.conversationMemories = conversationMemories.filter(sent);
    assembled.taskMemories = taskMemories.filter(sent);
    assembled.ontologyHighlights = rendered.highlights;
    if (rendered.text) assembled.renderedContextPrompt = rendered.text;
    return {
      context: assembled,
      stableText: rendered.stableText,
      dynamicText: rendered.dynamicText,
      permanentOverflow: rendered.permanentOverflow,
    };
  }

  private assembleGraphContext(
    input: AssembleContextInput,
    includeMemories: boolean,
    shareProject: boolean,
    seenMemoryIds: Set<string>,
  ): {
    relatedProjectMemories: RelatedProjectMemoryEntry[];
    ontologyHighlights: OntologyContextHighlight[];
  } {
    if (!this.ontology || !includeMemories) {
      return { relatedProjectMemories: [], ontologyHighlights: [] };
    }

    const accessible = (entity: OntologyEntity) => {
      if (entity.kind === "bot") return false;
      const projectId = entity.kind === "project" ? entity.refId : entity.metadata.projectId;
      if (
        typeof projectId === "string" &&
        input.allowedProjectIds &&
        !input.allowedProjectIds.has(projectId)
      )
        return false;
      const botId = entity.metadata.botId;
      return (
        entity.kind !== "conversation" ||
        !botId ||
        botId === input.bot.id ||
        entity.refId === input.conversationId
      );
    };
    const anchorEntities = new Map<string, OntologyEntity>();
    const messageMatchedIds = new Set<string>();

    if (input.projectId) {
      const projEnt = this.ontology.getEntityByRef("project", input.projectId);
      if (projEnt && projEnt.status === "active" && accessible(projEnt)) {
        anchorEntities.set(projEnt.id, projEnt);
      }
    }
    if (input.conversationId) {
      const convEnt = this.ontology.getEntityByRef("conversation", input.conversationId);
      if (convEnt && convEnt.status === "active" && accessible(convEnt)) {
        anchorEntities.set(convEnt.id, convEnt);
      }
    }
    if (input.userMessage?.trim()) {
      const lowerMessage = input.userMessage.toLowerCase();
      const activeEntities = this.ontology.listEntities({ status: "active" });
      for (const entity of activeEntities) {
        if (!accessible(entity)) continue;
        const trimmedName = entity.name.trim();
        if (trimmedName.length < 2) continue;
        if (lowerMessage.includes(trimmedName.toLowerCase())) {
          if (!anchorEntities.has(entity.id)) {
            anchorEntities.set(entity.id, entity);
            messageMatchedIds.add(entity.id);
          }
        }
      }
    }

    if (anchorEntities.size === 0) {
      return { relatedProjectMemories: [], ontologyHighlights: [] };
    }

    const ontologyHighlights: OntologyContextHighlight[] = [];
    const seenHighlights = new Set<string>();
    const relatedProjectMemories: RelatedProjectMemoryEntry[] = [];

    const collectMemoriesForEntity = (
      entity: OntologyEntity,
      viaRelation: OntologyRelationType,
    ): void => {
      if (entity.kind === "project" && entity.refId && entity.refId !== input.projectId) {
        const projMems = this.governance.listBotMemories({
          botId: shareProject ? undefined : input.bot.id,
          scope: "project",
          projectId: entity.refId,
          sharedProject: shareProject,
          status: "active",
        });
        for (const mem of projMems) {
          if (seenMemoryIds.has(mem.id)) continue;
          seenMemoryIds.add(mem.id);
          relatedProjectMemories.push({
            ...mem,
            viaRelation,
            sourceProjectId: entity.refId,
            sourceProjectName: entity.name,
          });
        }
      }
    };

    for (const entityId of messageMatchedIds) {
      const entity = anchorEntities.get(entityId);
      if (!entity) continue;
      if (!seenHighlights.has(entity.id)) {
        seenHighlights.add(entity.id);
        ontologyHighlights.push({
          entityId: entity.id,
          entityKind: entity.kind,
          entityName: entity.name,
          relationType: "anchor",
          hop: 0,
          summary: entity.summary || entity.name,
        });
      }
      collectMemoriesForEntity(entity, "references");
    }

    const related = this.ontology.findRelatedEntities(Array.from(anchorEntities.keys()), 2);
    const hop1ConversationIds = new Set<string>(
      related
        .filter((r) => r.hop === 1 && r.entity.kind === "conversation" && accessible(r.entity))
        .map((r) => r.entity.id),
    );

    for (const rel of related) {
      if (!GRAPH_RETRIEVAL_RELATIONS.has(rel.viaRelation)) continue;
      if (rel.hop === 2) {
        // Only follow hop-2 decisions decided in hop-1 linked sessions (continues/supersedes/references)
        if (
          rel.entity.kind !== "decision" ||
          rel.viaRelation !== "decided_in" ||
          !hop1ConversationIds.has(rel.fromEntityId)
        ) {
          continue;
        }
      }
      if (!accessible(rel.entity)) continue;

      if (!seenHighlights.has(rel.entity.id)) {
        seenHighlights.add(rel.entity.id);
        ontologyHighlights.push({
          entityId: rel.entity.id,
          entityKind: rel.entity.kind,
          entityName: rel.entity.name,
          relationType: rel.viaRelation,
          hop: rel.hop,
          summary: rel.entity.summary || rel.entity.name,
        });
      }

      collectMemoriesForEntity(rel.entity, rel.viaRelation);
    }

    return { relatedProjectMemories, ontologyHighlights };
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
