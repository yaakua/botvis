import type {
  BotChoiceSelectionMode,
  BotProjectActionProposal,
  BotProjectExecutionMode,
  ProjectInstance,
} from "@botvis/contracts";

const PROJECT_ACTION_FENCE_RE = /```botvis-project-action\s*\n([\s\S]*?)```/i;
const INCOMPLETE_PROJECT_ACTION_FENCE_RE = /```botvis-project-action\b[\s\S]*$/i;

export function buildBotProjectActionGuidance(
  projects: ReadonlyArray<ProjectInstance>,
  options?: {
    readonly hintProjects?: ReadonlyArray<ProjectInstance> | undefined;
  },
): string {
  const active = projects.filter((p) => p.status === "active");
  const hints = (options?.hintProjects ?? []).filter((p) => p.status === "active").slice(0, 5);
  if (active.length === 0 && hints.length === 0) return "";

  const lines = [
    `[Workspace Context Note] ${active.length} local workspace project(s) are registered in this environment.`,
    "Focus directly on the user's request. Mentioning a project with `@project` provides project context and does NOT automatically mean you must dispatch a task to that project.",
    "Decide yourself whether to evaluate, answer, or execute the request directly in this conversation, interact with the referenced project as needed, or call `botvis_list_projects` and `botvis_dispatch_project_task` only when dedicated local repository work (such as code changes, commits, builds, or multi-project execution) genuinely needs to be dispatched.",
    "Similarly, when the user mentions another Bot with `@bot`, handle the request in this conversation first with full context; if information should be synced or work delegated to that Bot, synthesize the relevant self-contained context and call `botvis_list_bots` / `botvis_dispatch_bot_task`.",
    "When the user mentions a scheduled task with `@schedule` or asks to inspect, create, update, or delete this Bot's scheduled tasks, use `botvis_list_schedules` / `botvis_create_schedule` / `botvis_update_schedule` / `botvis_delete_schedule` (changes take effect immediately and appear in this Bot's Schedules panel; report clearly what changed). Decide yourself whether to manage the schedule directly here, dispatch a project sub-task via `botvis_dispatch_project_task`, or do both.",
    "When the user asks for reusable quick commands on the right-hand Quick Commands panel (dev, test, build, lint, deploy, or ops scripts), call `botvis_list_quick_commands` first to inspect existing commands and `botvis_propose_quick_commands` so the user can review and confirm them.",
  ];
  if (hints.length > 0) {
    const names = hints.map((p) => `${p.name} (${p.id}, path: ${p.realPath})`).join(", ");
    lines.push(`Optional reference project hint(s): ${names}.`);
  }
  return lines.join("\n");
}

function resolveSuggestedProjectIds(
  rawIds: unknown,
  availableProjects: ReadonlyArray<ProjectInstance>,
): string[] {
  if (!Array.isArray(rawIds)) return [];
  const byId = new Map(availableProjects.map((p) => [p.id, p.id]));
  const byNameLower = new Map<string, string>();
  for (const proj of availableProjects) {
    byNameLower.set(proj.name.toLowerCase(), proj.id);
    for (const alias of proj.aliases ?? []) {
      if (alias.trim()) byNameLower.set(alias.trim().toLowerCase(), proj.id);
    }
  }

  const resolved: string[] = [];
  const seen = new Set<string>();
  for (const item of rawIds) {
    if (typeof item !== "string" || !item.trim()) continue;
    const token = item.trim();
    const matchedId = byId.get(token) ?? byNameLower.get(token.toLowerCase());
    if (matchedId && !seen.has(matchedId)) {
      seen.add(matchedId);
      resolved.push(matchedId);
    }
  }
  return resolved;
}

export function extractBotProjectAction(
  rawText: string,
  availableProjects: ReadonlyArray<ProjectInstance>,
): {
  readonly text: string;
  readonly projectAction: BotProjectActionProposal | null;
} {
  const match = PROJECT_ACTION_FENCE_RE.exec(rawText);
  if (!match || !match[1]) {
    return { text: rawText.trim(), projectAction: null };
  }

  try {
    const parsed = JSON.parse(match[1].trim()) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { text: rawText.trim(), projectAction: null };
    }
    const record = parsed as Record<string, unknown>;
    const title = typeof record.title === "string" ? record.title.trim() : "";
    const taskPrompt =
      typeof record.taskPrompt === "string" && record.taskPrompt.trim()
        ? record.taskPrompt.trim()
        : title;
    if (!title || !taskPrompt) {
      return { text: rawText.trim(), projectAction: null };
    }

    const rawMode = record.selectionMode ?? record.mode;
    const selectionMode: BotChoiceSelectionMode =
      rawMode === "single" || rawMode === "radio" ? "single" : "multiple";
    const rawExecMode = record.executionMode;
    const executionMode: BotProjectExecutionMode =
      rawExecMode === "single_session" ? "single_session" : "per_project";
    const suggestedProjectIds = resolveSuggestedProjectIds(
      record.suggestedProjectIds ?? record.projectIds,
      availableProjects,
    );
    const reason =
      typeof record.reason === "string" && record.reason.trim() ? record.reason.trim() : undefined;

    const projectAction: BotProjectActionProposal = {
      title,
      ...(reason ? { reason } : {}),
      taskPrompt,
      selectionMode,
      executionMode,
      suggestedProjectIds,
      status: "pending",
    };

    const cleaned = rawText.replace(match[0], "").trim();
    return { text: cleaned, projectAction };
  } catch {
    return { text: rawText.trim(), projectAction: null };
  }
}

export function stripIncompleteProjectActionBlock(streamingText: string): string {
  const withoutComplete = streamingText.replace(PROJECT_ACTION_FENCE_RE, "").trimEnd();
  return withoutComplete.replace(INCOMPLETE_PROJECT_ACTION_FENCE_RE, "").trimEnd();
}
