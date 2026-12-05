import type {
  BotChoiceSelectionMode,
  BotProjectActionProposal,
  BotProjectExecutionMode,
  ProjectInstance,
} from "@botvis/contracts";

const PROJECT_ACTION_FENCE_RE = /```botvis-project-action\s*\n([\s\S]*?)```/i;
const INCOMPLETE_PROJECT_ACTION_FENCE_RE = /```botvis-project-action\b[\s\S]*$/i;

export function buildBotProjectActionGuidance(projects: ReadonlyArray<ProjectInstance>): string {
  const active = projects.filter((p) => p.status === "active").slice(0, 30);
  if (active.length === 0) return "";

  const catalog = active
    .map((p) => {
      const tags = [...(p.userTags ?? []), ...(p.derivedTags ?? [])].slice(0, 4).join(",");
      return `- id: "${p.id}" | name: "${p.name}"${p.kind ? ` | kind: ${p.kind}` : ""}${tags ? ` | tags: ${tags}` : ""}`;
    })
    .join("\n");

  return [
    "[Managed Projects & Project Operation Confirmation]",
    "Most messages here are direct conversations with you. Answer normally without forcing project selection.",
    "ONLY when the user's request genuinely requires running a session, inspecting files/code, deploying, or executing operations against one or more managed projects below, briefly explain your plan and append a ```botvis-project-action JSON block so the UI pops up a confirmation dialog for the user to confirm the exact projects:",
    "```botvis-project-action",
    "{",
    '  "title": "Short summary of the project operation",',
    '  "reason": "One-line reason why these project(s) need to be operated on",',
    '  "taskPrompt": "Concrete instruction to execute in the confirmed project(s)",',
    '  "selectionMode": "multiple",',
    '  "executionMode": "per_project",',
    '  "suggestedProjectIds": ["project-id-1"]',
    "}",
    "```",
    'Use "selectionMode": "single" when only one project makes sense, or "multiple" when operating across multiple projects.',
    'Use "executionMode": "single_session" when the change across multiple projects is small/uniform and one session can handle all of them; use "per_project" when each project needs substantial or independent changes in its own child session.',
    "Managed projects:",
    catalog,
  ].join("\n");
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
