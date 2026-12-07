import type {
  ProjectInstance,
  QuickCommandCategory,
  QuickCommandProposalItem,
  QuickCommandScope,
} from "@botvis/contracts";

const QUICK_COMMAND_FENCE_RE = /```botvis-quick-command\s*\n([\s\S]*?)```/i;
const INCOMPLETE_QUICK_COMMAND_FENCE_RE = /```botvis-quick-command\b[\s\S]*$/i;

const VALID_CATEGORIES = new Set<QuickCommandCategory>([
  "dev",
  "test",
  "build",
  "lint",
  "deploy",
  "ops",
  "custom",
]);

export interface ParsedBotQuickCommandProposal {
  readonly scope: QuickCommandScope;
  readonly reason: string | null;
  readonly items: QuickCommandProposalItem[];
}

export interface ExtractBotQuickCommandOptions {
  readonly defaultScope?: QuickCommandScope | undefined;
  readonly defaultProjectId?: string | null | undefined;
  readonly defaultWorkspaceRoot?: string | null | undefined;
  readonly defaultBotId?: string | null | undefined;
  readonly availableProjects?: ReadonlyArray<ProjectInstance> | undefined;
}

function resolveProjectMatch(
  token: string,
  availableProjects: ReadonlyArray<ProjectInstance>,
): ProjectInstance | null {
  const trimmed = token.trim();
  if (!trimmed) return null;
  const lower = trimmed.toLowerCase();
  return (
    availableProjects.find((p) => p.id === trimmed) ??
    availableProjects.find((p) => p.name.toLowerCase() === lower) ??
    availableProjects.find((p) =>
      (p.aliases ?? []).some((alias) => alias.trim().toLowerCase() === lower),
    ) ??
    null
  );
}

function normalizeCategory(raw: unknown): QuickCommandCategory {
  if (typeof raw === "string") {
    const trimmed = raw.trim().toLowerCase() as QuickCommandCategory;
    if (VALID_CATEGORIES.has(trimmed)) return trimmed;
  }
  return "custom";
}

function normalizeProposalItem(
  raw: unknown,
  defaults: {
    scope: QuickCommandScope;
    projectId: string | null;
    workspaceRoot: string | null;
    botId: string | null;
    availableProjects: ReadonlyArray<ProjectInstance>;
  },
): QuickCommandProposalItem | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const rec = raw as Record<string, unknown>;
  const name = typeof rec.name === "string" ? rec.name.trim() : "";
  const command = typeof rec.command === "string" ? rec.command.trim() : "";
  if (!name || !command) return null;

  const rawProjectId =
    typeof rec.projectId === "string" && rec.projectId.trim() ? rec.projectId.trim() : null;
  const rawWorkspaceRoot =
    typeof rec.workspaceRoot === "string" && rec.workspaceRoot.trim()
      ? rec.workspaceRoot.trim()
      : null;

  let scope: QuickCommandScope;
  if (rec.scope === "project" || rec.scope === "bot") {
    scope = rec.scope;
  } else if (rawProjectId || rawWorkspaceRoot) {
    scope = "project";
  } else {
    scope = defaults.scope;
  }

  let projectId: string | null = null;
  let workspaceRoot: string | null = null;
  let botId: string | null = null;

  if (scope === "project") {
    const projToken = rawProjectId ?? defaults.projectId;
    const matched = projToken ? resolveProjectMatch(projToken, defaults.availableProjects) : null;
    projectId = matched?.id ?? projToken;
    workspaceRoot =
      rawWorkspaceRoot ??
      (matched ? matched.workspaceRoot || matched.realPath : defaults.workspaceRoot);
    if (!projectId && !workspaceRoot) return null;
  } else {
    botId = typeof rec.botId === "string" && rec.botId.trim() ? rec.botId.trim() : defaults.botId;
    if (!botId) return null;
  }

  const targetCommandId =
    typeof rec.targetCommandId === "string" && rec.targetCommandId.trim()
      ? rec.targetCommandId.trim()
      : undefined;
  const action = rec.action === "update" ? "update" : "create";
  const description =
    typeof rec.description === "string" && rec.description.trim()
      ? rec.description.trim()
      : undefined;
  const cwd = typeof rec.cwd === "string" && rec.cwd.trim() ? rec.cwd.trim() : undefined;

  return {
    action,
    ...(targetCommandId !== undefined ? { targetCommandId } : {}),
    scope,
    ...(projectId !== null ? { projectId } : {}),
    ...(workspaceRoot !== null ? { workspaceRoot } : {}),
    ...(botId !== null ? { botId } : {}),
    name,
    ...(description !== undefined ? { description } : {}),
    command,
    ...(cwd !== undefined ? { cwd } : {}),
    category: normalizeCategory(rec.category),
    ...(typeof rec.longRunning === "boolean" ? { longRunning: rec.longRunning } : {}),
    ...(typeof rec.confirmBeforeRun === "boolean"
      ? { confirmBeforeRun: rec.confirmBeforeRun }
      : {}),
  };
}

export function extractBotQuickCommandProposal(
  rawText: string,
  options: ExtractBotQuickCommandOptions = {},
): {
  readonly text: string;
  readonly proposal: ParsedBotQuickCommandProposal | null;
} {
  const match = QUICK_COMMAND_FENCE_RE.exec(rawText);
  if (!match || !match[1]) {
    return { text: rawText.trim(), proposal: null };
  }

  try {
    const parsed = JSON.parse(match[1].trim()) as unknown;
    const availableProjects = options.availableProjects ?? [];

    let reason: string | null = null;
    let rawScope: QuickCommandScope = options.defaultScope ?? "bot";
    let topProjectId = options.defaultProjectId ?? null;
    let topWorkspaceRoot = options.defaultWorkspaceRoot ?? null;
    let topBotId = options.defaultBotId ?? null;
    let rawItems: unknown[];

    if (Array.isArray(parsed)) {
      rawItems = parsed;
    } else if (parsed && typeof parsed === "object") {
      const record = parsed as Record<string, unknown>;
      if (typeof record.reason === "string" && record.reason.trim()) {
        reason = record.reason.trim();
      }
      if (record.scope === "project" || record.scope === "bot") {
        rawScope = record.scope;
      }
      if (typeof record.projectId === "string" && record.projectId.trim()) {
        topProjectId = record.projectId.trim();
      }
      if (typeof record.workspaceRoot === "string" && record.workspaceRoot.trim()) {
        topWorkspaceRoot = record.workspaceRoot.trim();
      }
      if (typeof record.botId === "string" && record.botId.trim()) {
        topBotId = record.botId.trim();
      }
      if (Array.isArray(record.items)) {
        rawItems = record.items;
      } else if (Array.isArray(record.commands)) {
        rawItems = record.commands;
      } else if (typeof record.name === "string" && typeof record.command === "string") {
        rawItems = [record];
      } else {
        return { text: rawText.trim(), proposal: null };
      }
    } else {
      return { text: rawText.trim(), proposal: null };
    }

    const items: QuickCommandProposalItem[] = [];
    for (const rawItem of rawItems) {
      const item = normalizeProposalItem(rawItem, {
        scope: rawScope,
        projectId: topProjectId,
        workspaceRoot: topWorkspaceRoot,
        botId: topBotId,
        availableProjects,
      });
      if (item) items.push(item);
    }

    if (items.length === 0) {
      return { text: rawText.trim(), proposal: null };
    }

    const effectiveScope: QuickCommandScope = items.every((item) => item.scope === "project")
      ? "project"
      : rawScope;
    const cleaned = rawText.replace(match[0], "").trim();
    return {
      text: cleaned,
      proposal: {
        scope: effectiveScope,
        reason,
        items,
      },
    };
  } catch {
    return { text: rawText.trim(), proposal: null };
  }
}

export function stripIncompleteQuickCommandBlock(streamingText: string): string {
  const withoutComplete = streamingText.replace(QUICK_COMMAND_FENCE_RE, "").trimEnd();
  return withoutComplete.replace(INCOMPLETE_QUICK_COMMAND_FENCE_RE, "").trimEnd();
}
