// @effect-diagnostics nodeBuiltinImport:off globalDate:off
import * as NodePath from "node:path";
import type {
  BotProfile,
  BotProjectScope,
  BotvisBotRole,
  ConversationScope,
  DynamicExecutorSpec,
  InboxTaskPriority,
  ParsedMentions,
  ProjectHealthObservation,
  ProjectHealthStatus,
  ProjectInstance,
  ProjectKind,
  ProjectStatus,
  RouteCandidate,
  RouteInput,
  RouteIntentKind,
  RoutePlan,
  Run,
  SupervisorDataStore,
  Task,
  TaskStatus,
} from "@botvis/contracts";

const { basename, resolve } = NodePath;

const DEFAULT_CONFIRM_THRESHOLD = 0.58;

function normalizeToken(value: string): string {
  return value
    .trim()
    .replace(/^@/, "")
    .replace(/[.,!?;:]+$/, "")
    .toLocaleLowerCase();
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function normalizeRepoUrl(url: string): string {
  return url
    .trim()
    .toLocaleLowerCase()
    .replace(/^git@([^:]+):/, "https://$1/")
    .replace(/\.git$/, "")
    .replace(/\/+$/, "");
}

function extractUrlSlug(url: string): string | null {
  const normalized = normalizeRepoUrl(url);
  const match = normalized.match(/^https?:\/\/[^/]+\/(.+)$/);
  return match?.[1] ?? null;
}

function projectMatchesToken(project: ProjectInstance, token: string): boolean {
  const normalized = normalizeToken(token);
  if (!normalized) return false;
  const values = [project.id, project.name, ...project.aliases, basename(project.realPath)].map(
    normalizeToken,
  );
  return values.includes(normalized);
}

function projectMatchesUrl(project: ProjectInstance, url: string): boolean {
  const normalizedInput = normalizeRepoUrl(url);
  if (project.remoteUrl) {
    const normalizedRemote = normalizeRepoUrl(project.remoteUrl);
    if (normalizedRemote === normalizedInput) return true;
    const inputSlug = extractUrlSlug(normalizedInput);
    const remoteSlug = extractUrlSlug(normalizedRemote);
    if (
      inputSlug &&
      remoteSlug &&
      (inputSlug === remoteSlug || inputSlug.startsWith(`${remoteSlug}/`))
    ) {
      return true;
    }
  }
  // Match URL hostname/domain against project name or aliases (e.g., https://plotlyzer.com -> alias plotlyzer.com)
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.toLocaleLowerCase().replace(/^www\./, "");
    const candidates = [project.name, ...project.aliases].map((v) => v.toLocaleLowerCase());
    if (candidates.some((c) => c === host || (host.includes(c) && c.length >= 4))) {
      return true;
    }
  } catch {
    // ignore malformed URL
  }
  return false;
}

function botMatchesToken(bot: BotProfile, token: string): boolean {
  const normalized = normalizeToken(token);
  if (!normalized) return false;
  const fields = [bot.id, bot.name, bot.role, bot.customRoleLabel].filter(
    (v): v is string => typeof v === "string" && v.trim().length > 0,
  );
  return fields.map(normalizeToken).includes(normalized);
}

export function resolveBotProjectScope(
  bot: BotProfile | null | undefined,
  projects: ProjectInstance[],
): ProjectInstance[] {
  const active = projects.filter((p) => p.status === "active");
  if (!bot) return active;

  let scope: BotProjectScope;
  if (bot.projectScope) {
    scope = bot.projectScope;
  } else if (
    (bot.allowedRootGroupIds && bot.allowedRootGroupIds.length > 0) ||
    (bot.allowedTags && bot.allowedTags.length > 0)
  ) {
    scope = {
      mode: "filter",
      rootGroupIds: bot.allowedRootGroupIds,
      tags: bot.allowedTags,
    };
  } else {
    scope = { mode: "all" };
  }

  const excluded = new Set(scope.excludeProjectIds ?? []);
  const nonExcluded = active.filter((p) => !excluded.has(p.id));
  if (scope.mode === "explicit") {
    const explicitIds = new Set(scope.projectIds ?? []);
    return nonExcluded.filter((p) => explicitIds.has(p.id));
  }
  if (scope.mode === "filter") {
    const groupIds = new Set(scope.rootGroupIds ?? []);
    const tagSet = new Set((scope.tags ?? []).map((t) => t.toLocaleLowerCase()));
    return nonExcluded.filter((p) => {
      if (groupIds.size > 0 && !groupIds.has(p.rootGroupId)) return false;
      if (tagSet.size > 0) {
        const allTags = [...p.userTags, ...p.derivedTags, p.kind].map((t) => t.toLocaleLowerCase());
        if (!allTags.some((t) => tagSet.has(t))) return false;
      }
      return true;
    });
  }
  return nonExcluded;
}

export function deriveDynamicExecutor(
  bot: BotProfile | null | undefined,
  text: string,
  _project?: ProjectInstance | null,
): DynamicExecutorSpec {
  const normalized = text.toLocaleLowerCase();
  let roleHint = "general-executor";
  let permissionMode = bot?.permissionMode ?? "full";

  if (/(?:\b(?:deploy|release|rollout|rollback)\b|部署|发布|上线|回滚)/i.test(normalized)) {
    roleHint = "release-operator";
    permissionMode = "approval_required";
  } else if (
    /(?:\b(?:review|audit|qa|regression|security)\b|审查|回归|质检|安全检查)/i.test(normalized)
  ) {
    roleHint = "readonly-audit";
    permissionMode = "read_only";
  } else if (
    /(?:\b(?:observe|monitor|health|check|status|inspect|logs?)\b|检查|巡检|监控|健康|日志)/i.test(
      normalized,
    ) &&
    !/(?:\b(?:fix|repair|patch|edit|update|implement|refactor)\b|修复|修改|实现|重构)/i.test(
      normalized,
    )
  ) {
    roleHint = "readonly-diagnostics";
    permissionMode = "read_only";
  } else if (
    /(?:\b(?:frontend|ui|css|layout|homepage|web)\b|前端|页面|首页|样式)/i.test(normalized)
  ) {
    roleHint = "frontend-fix";
  }

  return {
    roleHint,
    ...(bot?.defaultInstanceId ? { instanceId: bot.defaultInstanceId } : {}),
    provider: bot?.defaultProvider ?? bot?.provider,
    model: bot?.defaultModel ?? bot?.model,
    ...(bot?.defaultModelOptions && bot.defaultModelOptions.length > 0
      ? { modelOptions: bot.defaultModelOptions }
      : {}),
    permissionMode,
    skillIds: bot?.skillIds ?? bot?.skills ?? [],
  };
}

const MEMORY_OR_GUIDELINE_CHAT_PREFIX =
  /^(?:please\s+)?(?:remember(?:\s+that)?|note(?:\s+that)?|forget(?:\s+that)?|i\s+prefer|we\s+prefer|let'?s\s+(?:discuss|design|plan|talk)|请记住|记住|遗忘|我偏好|我们来聊|讨论一下)/i;

const PURE_CHAT_MANAGEMENT_PATTERN =
  /(?:\b(?:remember|memory|memories|forget|skill|skills|schedule|schedules|cron|brainstorm|discuss|guidelines?|checklist|hello|hi|hey|thanks|thank\s+you|how\s+are\s+you|what\s+can\s+you\s+do)\b|记住|记忆|遗忘|技能|定时任务|定时器|聊一聊|讨论|规范|思路|方案设计|你好|谢谢)/i;

const PROJECT_EXECUTION_SIGNAL_PATTERN =
  /(?:\b(?:fix|patch|refactor|build|deploy|release|rollback|inspect|investigate|check|audit|test|regression|lint|error|errors|broken|crash|logs?|homepage|layout|repo|repository|project|projects|website|websites|site|sites|branch|commit|pr|pull\s+request|worktree|export|ssl)\b|修复|排查|检查|巡检|部署|发布|测试|回归|报错|错误|故障|日志|首页|项目|仓库|网站|站点)/i;

export function classifyIntent(
  text: string,
  mentions: ParsedMentions,
  options: {
    conversationScope?: ConversationScope | undefined;
    currentProjectId?: string | null | undefined;
    requestedTags?: string[] | undefined;
    hasAliasMatch?: boolean | undefined;
    forceFanout?: boolean | undefined;
  } = {},
): RouteIntentKind {
  if (options.forceFanout) return "portfolio_fanout";
  // In a Bot-scoped conversation (not bound to a specific project), keep messages in bot_chat
  // even when the user mentions @project, a path, a URL, or a project alias. Mentioned projects
  // are attached as reference context so the active Bot can judge whether to answer/execute
  // directly or dispatch a project task.
  if (options.conversationScope === "bot" && !options.currentProjectId) {
    return "bot_chat";
  }
  if (mentions.project || mentions.path || mentions.url) return "single_project";
  if (options.currentProjectId && options.conversationScope === "project") {
    return "single_project";
  }
  if (MEMORY_OR_GUIDELINE_CHAT_PREFIX.test(text.trim())) {
    return "bot_chat";
  }
  if (options.hasAliasMatch) return "single_project";
  if (!options.currentProjectId && isPortfolioRequest(text)) {
    return "portfolio_fanout";
  }
  if (
    PURE_CHAT_MANAGEMENT_PATTERN.test(text) &&
    !PROJECT_EXECUTION_SIGNAL_PATTERN.test(text) &&
    (options.requestedTags?.length ?? 0) === 0
  ) {
    return "bot_chat";
  }
  if (
    !PROJECT_EXECUTION_SIGNAL_PATTERN.test(text) &&
    (options.requestedTags?.length ?? 0) === 0 &&
    !options.currentProjectId
  ) {
    return "bot_chat";
  }
  return "single_project";
}

export function parseMentionsAndPaths(
  text: string,
  bots: BotProfile[] = [],
  projects: ProjectInstance[] = [],
): ParsedMentions {
  const rawTokens =
    text.match(/(?:^|\s)@([^\s]+)/g)?.map((token) =>
      token
        .trim()
        .slice(1)
        .replace(/[.,!?;:]+$/, ""),
    ) ?? [];
  const botTokens = rawTokens.filter((token) => bots.some((bot) => botMatchesToken(bot, token)));
  const projectTokens = rawTokens.filter((token) =>
    projects.some((project) => projectMatchesToken(project, token)),
  );
  const botToken = botTokens[0] ?? null;
  const projectToken = projectTokens[0] ?? null;
  const pathToken =
    text.match(
      /(?:^|\s)(\/(?:Users|Volumes|private|tmp|var|opt|home|srv|Applications)[^\s,;]*)/,
    )?.[1] ?? null;
  const urlToken = text.match(/https?:\/\/[^\s<>()]+/i)?.[0]?.replace(/[.,!?;:]+$/, "") ?? null;

  return {
    bot: botToken,
    project: projectToken,
    path: pathToken ? resolve(pathToken) : null,
    url: urlToken,
    tokens: rawTokens,
    botTokens,
    projectTokens,
  };
}

export function inferTags(text: string): string[] {
  const normalized = text.toLocaleLowerCase();
  const tags = new Set<string>();
  const rules: [RegExp, string][] = [
    [/(?:\b(?:websites?|web|frontend|site|sites|ssl|seo|html|css)\b|网站|网页|首页|站点)/i, "web"],
    [/(?:\bnext(?:\.js|js)?\b)/i, "nextjs"],
    [/(?:\bastro\b)/i, "astro"],
    [/(?:\bvite\b)/i, "vite"],
    [/(?:\bnuxt\b)/i, "nuxt"],
    [/(?:\bsvelte\b)/i, "svelte"],
    [/(?:\b(?:ios|macos|iphone|ipad|xcode|swift|swiftui|cocoapods)\b|苹果|桌面端)/i, "apple"],
    [/(?:\belectron\b|桌面软件|桌面应用)/i, "desktop"],
    [/(?:\b(?:android|gradle|kotlin)\b|安卓)/i, "android"],
    [/(?:\bflutter\b)/i, "flutter"],
    [/(?:\b(?:expo|react-native|mobile)\b|移动端|手机端|app)/i, "mobile"],
    [
      /(?:\b(?:deploy|deployment|release|cnb|docker|kubernetes|k8s|helm|terraform|infra|ci|cd)\b|发布|部署|运维|基础设施)/i,
      "infra",
    ],
    [/(?:\b(?:deploy|deployment|release|cnb)\b|发布|部署)/i, "deployable"],
    [/(?:\b(?:python|django|fastapi|flask)\b)/i, "python"],
    [/(?:\b(?:golang|go\s+service|go\s+module)\b|\bgo\b)/i, "go"],
    [/(?:\b(?:rust|cargo)\b)/i, "rust"],
    [/(?:\b(?:java|maven|spring)\b)/i, "java"],
    [/(?:\b(?:test|testing|regression|qa|lint|audit)\b|测试|回归|质检)/i, "qa"],
  ];
  for (const [pattern, tag] of rules) {
    if (pattern.test(normalized)) tags.add(tag);
  }
  return [...tags];
}

export function inferCapabilities(text: string): string[] {
  const normalized = text.toLocaleLowerCase();
  const caps = new Set<string>();
  if (
    /(?:\b(?:read|inspect|check|audit|status|health|logs?|monitor)\b|检查|查看|状态|日志|监控|健康)/i.test(
      normalized,
    )
  ) {
    caps.add("read");
  }
  if (
    /(?:\b(?:fix|implement|build|refactor|update|edit|add|write|patch)\b|修复|实现|修改|新增|重构|优化)/i.test(
      normalized,
    )
  ) {
    caps.add("write");
  }
  if (
    /(?:\b(?:tests?|testing|verify|regression|lint|review)\b|测试|验证|回归|审查)/i.test(normalized)
  ) {
    caps.add("test");
  }
  if (/(?:\b(?:deploy|release|publish|rollout|rollback)\b|部署|发布|上线|回滚)/i.test(normalized)) {
    caps.add("deploy");
  }
  return [...caps];
}

function isHealthFocusedRequest(text: string): boolean {
  return /(?:\b(?:fail|failed|failing|error|errors|broken|down|unhealthy|health|alert|incident|crash|warning)\b|失败|报错|错误|异常|故障|告警|健康)/i.test(
    text,
  );
}

function isPortfolioRequest(text: string): boolean {
  return /(?:\b(?:all|every|each)\b|所有|全部|每个|各个)/i.test(text);
}

function selectBot(
  input: RouteInput,
  mentions: ParsedMentions,
  selectedProject: ProjectInstance | null,
  requestedTags: string[],
): BotProfile | null {
  // Priority 3: Explicit @Bot always wins for Bot selection
  if (mentions.bot) {
    const botToken = mentions.bot;
    return input.bots.find((bot) => botMatchesToken(bot, botToken)) ?? null;
  }

  if (input.currentBotId) {
    const current = input.bots.find((bot) => bot.id === input.currentBotId && bot.enabled);
    if (current) return current;
  }

  const enabledBots = input.bots.filter((bot) => bot.enabled);
  const normalized = input.text.toLocaleLowerCase();

  // Match specialized domain/reviewer/observer bots when request strongly signals them
  if (/(?:\b(?:deploy|release|rollout)\b|发布|部署)/i.test(normalized)) {
    const releaseBot = enabledBots.find(
      (bot) =>
        bot.role === "domain" && (bot.tags?.includes("infra") || bot.tags?.includes("deployable")),
    );
    if (releaseBot) return releaseBot;
  }
  if (/(?:\b(?:review|audit|qa|regression)\b|审查|回归)/i.test(normalized)) {
    const reviewer = enabledBots.find((bot) => bot.role === "reviewer");
    if (reviewer) return reviewer;
  }

  // Domain bot tag match when single project or specific tag requested
  if (selectedProject || requestedTags.length > 0) {
    const projectTags = new Set([
      ...(selectedProject?.userTags ?? []),
      ...(selectedProject?.derivedTags ?? []),
      ...requestedTags,
    ]);
    const domainBot = enabledBots.find(
      (bot) => bot.role === "domain" && bot.tags && bot.tags.some((t) => projectTags.has(t)),
    );
    if (domainBot) return domainBot;
  }

  return (
    enabledBots.find((bot) => bot.role === "supervisor") ??
    (selectedProject ? enabledBots[0] : null) ??
    enabledBots[0] ??
    null
  );
}

function workerRoleFor(project: ProjectInstance | null, text: string): BotvisBotRole {
  const normalized = text.toLocaleLowerCase();
  if (/(?:\b(?:review|test|regression|lint|audit)\b|测试|回归|审查)/i.test(normalized)) {
    return "reviewer";
  }
  if (
    /(?:\b(?:observe|monitor|status|health|check\s+status)\b|监控|观察|巡检)/i.test(normalized) &&
    !/(?:\b(?:fix|repair|patch|edit|update)\b|修复|修改)/i.test(normalized)
  ) {
    return "observer";
  }
  if (!project) return "worker";
  return "worker";
}

function selectWorkerBot(
  bots: BotProfile[],
  workerRole: BotvisBotRole,
  project: ProjectInstance | null,
  requestedTags: string[],
): BotProfile | null {
  const enabled = bots.filter((b) => b.enabled);
  const roleMatches = enabled.filter((b) => b.role === workerRole);
  if (roleMatches.length === 0) return null;

  const projectTags = new Set([
    ...(project?.userTags ?? []),
    ...(project?.derivedTags ?? []),
    ...(project ? [project.kind] : []),
    ...requestedTags,
  ]);
  const scored = roleMatches
    .map((bot) => {
      const tagOverlap = (bot.tags ?? []).filter((t) => projectTags.has(t)).length;
      const allowedGroupMatch =
        project && bot.allowedRootGroupIds && bot.allowedRootGroupIds.includes(project.rootGroupId)
          ? 1
          : 0;
      return { bot, score: tagOverlap * 10 + allowedGroupMatch * 5 };
    })
    .sort((a, b) => b.score - a.score);
  return scored[0]?.bot ?? roleMatches[0] ?? null;
}

function getEffectiveHealth(
  project: ProjectInstance,
  healthMap?: Record<string, ProjectHealthObservation>,
): ProjectHealthStatus {
  return healthMap?.[project.id]?.healthStatus ?? project.healthStatus ?? "unknown";
}

export function buildRoutePlan(input: RouteInput): RoutePlan {
  const mentions = parseMentionsAndPaths(input.text, input.bots, input.projects);
  const requestedTags = inferTags(input.text);
  const requestedCapabilities = inferCapabilities(input.text);
  const healthFocused = isHealthFocusedRequest(input.text);
  const confirmThreshold = input.confirmThreshold ?? DEFAULT_CONFIRM_THRESHOLD;

  // Priority 1: Explicit @Project / path / URL
  let explicitProject: ProjectInstance | null = null;
  let explicitSource: string | null = null;

  if (mentions.project) {
    const projectToken = mentions.project;
    explicitProject = input.projects.find((p) => projectMatchesToken(p, projectToken)) ?? null;
    if (explicitProject) explicitSource = "explicit @Project mention";
  }
  if (!explicitProject && mentions.path) {
    const resolvedPath = resolve(mentions.path);
    explicitProject =
      input.projects.find(
        (p) =>
          resolve(p.realPath) === resolvedPath ||
          resolve(p.workspaceRoot) === resolvedPath ||
          resolvedPath.startsWith(`${resolve(p.realPath)}/`),
      ) ?? null;
    if (explicitProject) explicitSource = "explicit project path";
  }
  if (!explicitProject && mentions.url) {
    const urlToken = mentions.url;
    explicitProject = input.projects.find((p) => projectMatchesUrl(p, urlToken)) ?? null;
    if (explicitProject) explicitSource = "explicit project URL";
  }

  // Explicit @Bot info (Priority 3: affects bot selection & domain affinity)
  const explicitBot = mentions.bot
    ? (input.bots.find((b) => botMatchesToken(b, mentions.bot!)) ?? null)
    : null;
  const activeBot =
    explicitBot ??
    (input.currentBotId
      ? (input.bots.find((b) => b.id === input.currentBotId && b.enabled) ?? null)
      : null);

  const normalizedText = input.text.toLocaleLowerCase();
  const hasAliasMatch = input.projects.some((project) =>
    [project.name, ...project.aliases].some(
      (alias) => alias.trim().length >= 3 && normalizedText.includes(alias.toLocaleLowerCase()),
    ),
  );
  const intentKind = classifyIntent(input.text, mentions, {
    conversationScope: input.conversationScope,
    currentProjectId: input.currentProjectId,
    requestedTags,
    hasAliasMatch,
  });

  // v0.2 Unbound pure Bot chat: never force project picker / needs_confirmation when discussing,
  // brainstorming, managing memories/skills/schedules, or when talking in a bot-scoped conversation.
  // Explicitly mentioned projects (@project, path, URL) are attached as targetProjects context
  // so the Bot can judge whether to answer/execute directly or dispatch a project task.
  if (intentKind === "bot_chat") {
    const chatBot = activeBot ?? selectBot(input, mentions, null, requestedTags);
    const referencedProjects: ProjectInstance[] = [];
    const seenProjectIds = new Set<string>();
    for (const token of mentions.projectTokens ?? []) {
      const matched = input.projects.find((p) => projectMatchesToken(p, token));
      if (matched && !seenProjectIds.has(matched.id)) {
        seenProjectIds.add(matched.id);
        referencedProjects.push(matched);
      }
    }
    if (explicitProject && !seenProjectIds.has(explicitProject.id)) {
      seenProjectIds.add(explicitProject.id);
      referencedProjects.push(explicitProject);
    }
    return {
      status: "ready",
      intentKind: "bot_chat",
      bot: chatBot,
      workerBot: null,
      project: null,
      targetProjects: referencedProjects,
      executorSpec: deriveDynamicExecutor(chatBot, input.text, referencedProjects[0] ?? null),
      candidates: [],
      taskScope: "bot",
      workerRole: "worker",
      reasons:
        referencedProjects.length > 0
          ? ["bot conversation with referenced project context (bot decides whether to dispatch)"]
          : ["unbound bot conversation (no project binding required)"],
      explicitMentions: mentions,
      inferredTags: requestedTags,
      inferredCapabilities: requestedCapabilities,
      requiresConfirmation: false,
    };
  }

  // Scope eligible projects to the active Bot's managed projectScope when configured
  const scopedProjects = activeBot
    ? resolveBotProjectScope(activeBot, input.projects)
    : input.projects.filter((project) => project.status === "active");
  const scopedIds = new Set(scopedProjects.map((p) => p.id));

  // Eligible projects: active projects in bot's scope (plus explicitProject even if missing/outside so user gets feedback)
  const candidatePool = input.projects.filter(
    (project) => scopedIds.has(project.id) || project.id === explicitProject?.id,
  );

  const recentIds = input.recentProjectIds ?? [];

  const candidates: RouteCandidate[] = candidatePool
    .map((project) => {
      let score = 0;
      const reasons: string[] = [];

      // 1. Explicit @Project / path / URL (highest priority)
      if (explicitProject?.id === project.id) {
        score += 100;
        reasons.push(explicitSource ?? "explicit project mention");
      }

      // 2. Current conversation scope
      if (input.currentProjectId && input.currentProjectId === project.id) {
        score += input.conversationScope === "project" ? 72 : 34;
        reasons.push("current conversation scope");
      }

      // 3. Explicit @Bot domain affinity
      if (explicitBot) {
        const botTags = [...(explicitBot.tags ?? []), ...(explicitBot.allowedTags ?? [])];
        const projAllTags = new Set([...project.userTags, ...project.derivedTags, project.kind]);
        if (botTags.some((t) => projAllTags.has(t))) {
          score += 12;
          reasons.push(`matches @${explicitBot.name} domain`);
        }
        if (explicitBot.allowedRootGroupIds?.includes(project.rootGroupId)) {
          score += 10;
          reasons.push(`in @${explicitBot.name} root group`);
        }
      }

      // 4. Project aliases & name match (word boundary > substring)
      const aliasValues = [project.name, ...project.aliases].filter((v) => v.trim().length > 0);
      let aliasMatched = false;
      for (const alias of aliasValues) {
        const lowerAlias = alias.toLocaleLowerCase();
        const wordRegex = new RegExp(
          `(?:^|[^a-z0-9_-])${escapeRegExp(lowerAlias)}(?:$|[^a-z0-9_-])`,
          "i",
        );
        if (wordRegex.test(normalizedText)) {
          score += 62;
          reasons.push(`exact project alias match: ${alias}`);
          aliasMatched = true;
          break;
        }
      }
      if (
        !aliasMatched &&
        aliasValues.some((v) => v.length >= 3 && normalizedText.includes(v.toLocaleLowerCase()))
      ) {
        score += 38;
        reasons.push("project name or alias in request");
      }

      // 5. Project tags & framework capabilities (userTags slightly stronger than derivedTags)
      const userTagMatches = requestedTags.filter((tag) => project.userTags.includes(tag));
      const derivedTagMatches = requestedTags.filter(
        (tag) => !project.userTags.includes(tag) && project.derivedTags.includes(tag),
      );
      if (userTagMatches.length > 0) {
        score += 22 * userTagMatches.length;
        reasons.push(`matching user tags: ${userTagMatches.join(", ")}`);
      }
      if (derivedTagMatches.length > 0) {
        score += 16 * derivedTagMatches.length;
        reasons.push(`matching derived tags: ${derivedTagMatches.join(", ")}`);
      }
      if (
        requestedTags.includes(project.kind) &&
        !userTagMatches.includes(project.kind) &&
        !derivedTagMatches.includes(project.kind)
      ) {
        score += 14;
        reasons.push(`matching project kind: ${project.kind}`);
      }

      // 6. Recent project continuity
      const recentIdx = recentIds.indexOf(project.id);
      if (recentIdx >= 0) {
        const recencyBoost = Math.max(4, 16 - recentIdx * 3);
        score += recencyBoost;
        reasons.push("recent project continuity");
      }

      // 7. Project health status & events
      const health = getEffectiveHealth(project, input.projectHealth);
      if (healthFocused) {
        if (health === "failing") {
          score += 18;
          reasons.push("project health is failing");
        } else if (health === "warning") {
          score += 10;
          reasons.push("project health has warnings");
        }
      } else if (health === "failing") {
        score += 2;
      }

      if (project.kind !== "unknown" && requestedTags.length === 0 && score === 0) {
        score += 4;
        reasons.push("recognized project");
      }

      const confidence = Math.max(0, Math.min(1, Number((score / 100).toFixed(2))));
      return { project, score, confidence, reasons };
    })
    .sort((a, b) => b.score - a.score || a.project.name.localeCompare(b.project.name));

  // Multi-project portfolio matching (e.g. "check all web projects", "检查所有网站今天的错误")
  const portfolioQuery =
    !explicitProject &&
    !mentions.path &&
    !mentions.url &&
    !input.currentProjectId &&
    isPortfolioRequest(input.text);

  if (portfolioQuery) {
    const matchedCandidates =
      requestedTags.length > 0
        ? candidates.filter((c) => {
            const pTags = new Set([
              ...c.project.userTags,
              ...c.project.derivedTags,
              c.project.kind,
            ]);
            return requestedTags.some((t) => pTags.has(t));
          })
        : candidates;

    const healthFiltered =
      healthFocused &&
      matchedCandidates.some((c) =>
        ["failing", "warning"].includes(getEffectiveHealth(c.project, input.projectHealth)),
      )
        ? matchedCandidates.filter((c) =>
            ["failing", "warning"].includes(getEffectiveHealth(c.project, input.projectHealth)),
          )
        : matchedCandidates;

    const targetProjects = healthFiltered.map((c) => c.project);
    const bot = selectBot(input, mentions, null, requestedTags);
    const workerRole = workerRoleFor(null, input.text);
    const workerBot = selectWorkerBot(input.bots, workerRole, null, requestedTags);

    if (targetProjects.length === 0) {
      return {
        status: "no_match",
        intentKind: "portfolio_fanout",
        bot,
        workerBot,
        project: null,
        targetProjects: [],
        executorSpec: deriveDynamicExecutor(bot, input.text, null),
        candidates: candidates.slice(0, 5),
        taskScope: "portfolio",
        workerRole,
        reasons: ["portfolio request matched no active projects"],
        explicitMentions: mentions,
        inferredTags: requestedTags,
        inferredCapabilities: requestedCapabilities,
        requiresConfirmation: true,
      };
    }

    // Multiple matched projects -> ready for parent+child portfolio creation;
    // Single weak tag-only match (e.g. only 1 project in registry & low confidence) -> ask confirmation with top 5 candidates
    const isMultiProjectPortfolio = targetProjects.length >= 2;
    const topConfidence = healthFiltered[0]?.confidence ?? 0;
    const status: RoutePlan["status"] =
      isMultiProjectPortfolio || topConfidence >= confirmThreshold ? "ready" : "needs_confirmation";

    const chosenBot =
      bot ?? input.bots.find((b) => b.role === "supervisor" && b.enabled) ?? activeBot ?? null;
    return {
      status,
      intentKind: "portfolio_fanout",
      bot: chosenBot,
      workerBot,
      project: null,
      targetProjects,
      executorSpec: deriveDynamicExecutor(chosenBot, input.text, null),
      candidates: status === "ready" ? healthFiltered.slice(0, 20) : healthFiltered.slice(0, 5),
      taskScope: "portfolio",
      workerRole,
      reasons:
        status === "ready"
          ? [
              `portfolio request matched ${targetProjects.length} project(s)`,
              ...(requestedTags.length > 0 ? [`filter tags: ${requestedTags.join(", ")}`] : []),
            ]
          : [
              "portfolio route confidence is below confirmation threshold",
              ...(healthFiltered[0]?.reasons ?? []),
            ],
      explicitMentions: mentions,
      inferredTags: requestedTags,
      inferredCapabilities: requestedCapabilities,
      requiresConfirmation: status !== "ready",
    };
  }

  const selected = explicitProject ?? candidates[0]?.project ?? null;
  const selectedCandidate = candidates.find((c) => c.project.id === selected?.id) ?? null;
  const bot = selectBot(input, mentions, selected, requestedTags);
  const workerRole = workerRoleFor(selected, input.text);
  const workerBot = selectWorkerBot(input.bots, workerRole, selected, requestedTags);
  const reasons = [...(selectedCandidate?.reasons ?? [])];
  if (mentions.bot) reasons.push("explicit @Bot mention");

  if (!selected) {
    return {
      status: "no_match",
      intentKind: "single_project",
      bot,
      workerBot,
      project: null,
      targetProjects: [],
      executorSpec: deriveDynamicExecutor(bot, input.text, null),
      candidates: candidates.slice(0, 5),
      taskScope:
        input.conversationScope === "project"
          ? "project"
          : requestedTags.length > 0
            ? "portfolio"
            : "bot",
      workerRole,
      reasons: ["no active project matched the request"],
      explicitMentions: mentions,
      inferredTags: requestedTags,
      inferredCapabilities: requestedCapabilities,
      requiresConfirmation: true,
    };
  }

  const hasExplicitProjectOrScope = Boolean(
    explicitProject || (input.currentProjectId && input.conversationScope === "project"),
  );
  const effectiveThreshold = hasExplicitProjectOrScope ? 0.2 : confirmThreshold;
  const status: RoutePlan["status"] =
    selectedCandidate && selectedCandidate.confidence >= effectiveThreshold
      ? "ready"
      : "needs_confirmation";

  return {
    status,
    intentKind: "single_project",
    bot,
    workerBot,
    project: status === "ready" ? selected : null,
    targetProjects: status === "ready" ? [selected] : [],
    executorSpec: deriveDynamicExecutor(bot, input.text, status === "ready" ? selected : null),
    candidates: candidates.slice(0, 5),
    taskScope:
      input.conversationScope === "project" || selected
        ? "project"
        : requestedTags.length > 0
          ? "portfolio"
          : "bot",
    workerRole,
    reasons:
      status === "ready"
        ? reasons
        : ["route confidence is below confirmation threshold", ...reasons],
    explicitMentions: mentions,
    inferredTags: requestedTags,
    inferredCapabilities: requestedCapabilities,
    requiresConfirmation: status !== "ready",
  };
}

export interface SupervisorToolContext {
  store: SupervisorDataStore;
}

export async function project_search(
  ctx: SupervisorToolContext,
  params: {
    q?: string | undefined;
    tag?: string | undefined;
    kind?: ProjectKind | undefined;
    status?: ProjectStatus | undefined;
    limit?: number | undefined;
  } = {},
): Promise<
  {
    id: string;
    name: string;
    kind: ProjectKind;
    status: ProjectStatus;
    realPath: string;
    tags: string[];
    aliases: string[];
    healthStatus: ProjectHealthStatus;
    defaultBranch: string | null;
  }[]
> {
  const projects = await ctx.store.listProjects({
    q: params.q,
    tag: params.tag,
    kind: params.kind,
    status: params.status,
  });
  return projects.slice(0, params.limit ?? 25).map((p) => ({
    id: p.id,
    name: p.name,
    kind: p.kind,
    status: p.status,
    realPath: p.realPath,
    tags: [...new Set([...p.userTags, ...p.derivedTags])],
    aliases: [...p.aliases],
    healthStatus: p.healthStatus ?? "unknown",
    defaultBranch: p.defaultBranch,
  }));
}

export async function project_get(
  ctx: SupervisorToolContext,
  params: { projectId: string },
): Promise<{
  project: ProjectInstance;
  latestHealth: ProjectHealthObservation | null;
  taskCounts: { total: number; running: number; needsAction: number; failed: number };
} | null> {
  const project = await ctx.store.getProject(params.projectId);
  if (!project) return null;
  const [latestHealth, tasks] = await Promise.all([
    ctx.store.getLatestProjectHealth(project.id),
    ctx.store.listTasks({ projectId: project.id, limit: 1000 }),
  ]);
  return {
    project,
    latestHealth,
    taskCounts: {
      total: tasks.length,
      running: tasks.filter((t) => t.status === "in_progress").length,
      needsAction: tasks.filter((t) => t.needsAction).length,
      failed: tasks.filter((t) => t.status === "failed").length,
    },
  };
}

export async function project_health(
  ctx: SupervisorToolContext,
  params: {
    projectId?: string | undefined;
    status?: ProjectHealthStatus | undefined;
    limit?: number | undefined;
  } = {},
): Promise<ProjectHealthObservation[]> {
  const observations = await ctx.store.listProjectHealth(params.projectId, params.limit ?? 50);
  if (!params.status) return observations;
  return observations.filter((obs) => obs.healthStatus === params.status);
}

export async function project_sessions(
  ctx: SupervisorToolContext,
  params: {
    projectId: string;
    botId?: string | undefined;
    status?: TaskStatus | undefined;
    limit?: number | undefined;
  },
): Promise<{
  projectId: string;
  tasks: Task[];
  runs: Run[];
  conversations: { id: string; title: string; botId: string | null; updatedAt: string }[];
}> {
  const [tasks, conversations] = await Promise.all([
    ctx.store.listTasks({
      projectId: params.projectId,
      botId: params.botId,
      status: params.status,
      limit: params.limit ?? 50,
    }),
    ctx.store.listConversations({ projectId: params.projectId, botId: params.botId }),
  ]);
  const runsNested = await Promise.all(tasks.map((t) => ctx.store.listRuns(t.id)));
  const runs = runsNested.flat();
  return {
    projectId: params.projectId,
    tasks,
    runs,
    conversations: conversations.map((c) => ({
      id: c.id,
      title: c.title,
      botId: c.botId,
      updatedAt: c.updatedAt,
    })),
  };
}

export async function task_route(
  ctx: SupervisorToolContext,
  params: {
    text: string;
    currentProjectId?: string | null | undefined;
    currentBotId?: string | null | undefined;
    conversationScope?: ConversationScope | undefined;
    recentProjectIds?: string[] | undefined;
  },
): Promise<RoutePlan> {
  const [projects, bots, healthList] = await Promise.all([
    ctx.store.listProjects(),
    ctx.store.listBots(),
    ctx.store.listProjectHealth(undefined, 500),
  ]);
  const projectHealth: Record<string, ProjectHealthObservation> = {};
  for (const obs of healthList) {
    if (!projectHealth[obs.projectId]) {
      projectHealth[obs.projectId] = obs;
    }
  }
  return buildRoutePlan({
    text: params.text,
    projects,
    bots,
    currentProjectId: params.currentProjectId,
    currentBotId: params.currentBotId,
    conversationScope: params.conversationScope,
    recentProjectIds: params.recentProjectIds,
    projectHealth,
  });
}

export async function task_create_child(
  ctx: SupervisorToolContext,
  params: {
    parentTaskId: string;
    projectId: string;
    title: string;
    description?: string | undefined;
    priority?: InboxTaskPriority | undefined;
    botId?: string | null | undefined;
  },
): Promise<Task> {
  const project = await ctx.store.getProject(params.projectId);
  if (!project) {
    throw new Error(`Project ${params.projectId} not found in registry`);
  }
  return ctx.store.createChildTask(params.parentTaskId, {
    title: params.title,
    description: params.description,
    scope: "project",
    primaryProjectId: project.id,
    assignedBotId: params.botId ?? null,
    priority: params.priority ?? "normal",
    source: "system",
  });
}

export async function bot_delegate(
  ctx: SupervisorToolContext,
  params: {
    taskId: string;
    targetBotId: string;
    reason?: string | undefined;
    conversationId?: string | null | undefined;
  },
): Promise<{
  taskId: string;
  targetBot: BotProfile;
  delegatedAt: string;
}> {
  const [task, bot] = await Promise.all([
    ctx.store.getTask(params.taskId),
    ctx.store.getBot(params.targetBotId),
  ]);
  if (!task) throw new Error(`Task ${params.taskId} not found`);
  if (!bot) throw new Error(`Bot ${params.targetBotId} not found`);
  if (!bot.enabled) throw new Error(`Bot ${params.targetBotId} is disabled`);

  // Check project scope authorization if bot restricts root groups
  if (task.primaryProjectId && bot.allowedRootGroupIds && bot.allowedRootGroupIds.length > 0) {
    const project = await ctx.store.getProject(task.primaryProjectId);
    if (project && !bot.allowedRootGroupIds.includes(project.rootGroupId)) {
      throw new Error(
        `Bot ${bot.id} is not authorized for project ${project.id} (rootGroup ${project.rootGroupId})`,
      );
    }
  }

  const delegatedAt = new Date().toISOString();
  await ctx.store.appendEvent("task", task.id, "task.bot_delegated", {
    taskId: task.id,
    targetBotId: bot.id,
    targetBotName: bot.name,
    reason: params.reason ?? null,
    delegatedAt,
  });

  const convId = params.conversationId ?? task.sourceConversationId;
  if (convId) {
    const conv = await ctx.store.getConversation(convId);
    if (conv) {
      await ctx.store.addConversationMessage({
        conversationId: convId,
        senderType: "system",
        senderId: "supervisor",
        targetBotId: bot.id,
        taskId: task.id,
        kind: "status",
        content: `Delegated task "${task.title}" to @${bot.name}${params.reason ? `: ${params.reason}` : ""}`,
        metadata: { targetBotId: bot.id, reason: params.reason ?? null },
      });
    }
  }

  return { taskId: task.id, targetBot: bot, delegatedAt };
}

export async function run_status(
  ctx: SupervisorToolContext,
  params: { taskId?: string | undefined; runId?: string | undefined } = {},
): Promise<{
  runs: Run[];
  activeCount: number;
  failedCount: number;
  completedCount: number;
}> {
  let runs: Run[];
  if (params.runId) {
    const run = await ctx.store.getRun(params.runId);
    runs = run ? [run] : [];
  } else {
    runs = await ctx.store.listRuns(params.taskId);
  }
  return {
    runs,
    activeCount: runs.filter((r) =>
      ["queued", "running", "checkpointing", "handoff"].includes(r.status),
    ).length,
    failedCount: runs.filter((r) => r.status === "failed").length,
    completedCount: runs.filter((r) => r.status === "completed").length,
  };
}

export async function usage_summary(
  ctx: SupervisorToolContext,
  params: { provider?: string | undefined; accountId?: string | undefined } = {},
): Promise<{
  accounts: {
    id: string;
    provider: string;
    displayName: string;
    health: string;
    enabled: boolean;
    maxConcurrentRuns: number;
    activeLeases: number;
    latestQuotas: {
      window: string;
      model: string | null;
      remaining: number | null;
      resetAt: string | null;
      confidence: string;
      observedAt: string;
    }[];
  }[];
  totalActiveLeases: number;
  totalEstimatedCost: number;
}> {
  const [accounts, quotas, leases] = await Promise.all([
    ctx.store.listAccounts(params.provider),
    ctx.store.listQuotaSnapshots(params.accountId, 500),
    ctx.store.listAccountLeases(params.accountId, false),
  ]);

  const nowIso = new Date().toISOString();
  const filteredAccounts = params.accountId
    ? accounts.filter((a) => a.id === params.accountId)
    : accounts;

  const activeLeases = leases.filter((l) => !l.releasedAt && l.expiresAt > nowIso);
  let totalEstimatedCost = 0;
  for (const lease of leases) {
    if (lease.estimatedCost) totalEstimatedCost += lease.estimatedCost;
  }

  return {
    accounts: filteredAccounts.map((account) => {
      const accountQuotas = quotas.filter((q) => q.accountId === account.id);
      const latestByWindow = new Map<string, (typeof accountQuotas)[number]>();
      for (const q of accountQuotas) {
        const key = `${q.window}:${q.model ?? "*"}`;
        if (!latestByWindow.has(key)) latestByWindow.set(key, q);
      }
      return {
        id: account.id,
        provider: account.provider,
        displayName: account.displayName,
        health: account.health,
        enabled: account.enabled,
        maxConcurrentRuns: account.maxConcurrentRuns,
        activeLeases: activeLeases.filter((l) => l.accountId === account.id).length,
        latestQuotas: [...latestByWindow.values()].map((q) => ({
          window: q.window,
          model: q.model,
          remaining: q.remaining,
          resetAt: q.resetAt,
          confidence: q.confidence,
          observedAt: q.observedAt,
        })),
      };
    }),
    totalActiveLeases: activeLeases.length,
    totalEstimatedCost: Number(totalEstimatedCost.toFixed(4)),
  };
}

export class SupervisorToolkit {
  private readonly ctx: SupervisorToolContext;

  constructor(store: SupervisorDataStore) {
    this.ctx = { store };
  }

  project_search = (params?: Parameters<typeof project_search>[1]) =>
    project_search(this.ctx, params);
  project_get = (params: Parameters<typeof project_get>[1]) => project_get(this.ctx, params);
  project_health = (params?: Parameters<typeof project_health>[1]) =>
    project_health(this.ctx, params);
  project_sessions = (params: Parameters<typeof project_sessions>[1]) =>
    project_sessions(this.ctx, params);
  task_route = (params: Parameters<typeof task_route>[1]) => task_route(this.ctx, params);
  task_create_child = (params: Parameters<typeof task_create_child>[1]) =>
    task_create_child(this.ctx, params);
  bot_delegate = (params: Parameters<typeof bot_delegate>[1]) => bot_delegate(this.ctx, params);
  run_status = (params?: Parameters<typeof run_status>[1]) => run_status(this.ctx, params);
  usage_summary = (params?: Parameters<typeof usage_summary>[1]) => usage_summary(this.ctx, params);
}
