import type {
  ProjectInstance,
  QuickCommand,
  QuickCommandCategory,
  QuickCommandProposal,
  QuickCommandProposalItem,
  QuickCommandProposalStatus,
  QuickCommandRun,
  QuickCommandScope,
} from "@botvis/contracts";

export const QUICK_COMMAND_CATEGORIES = [
  "dev",
  "test",
  "build",
  "lint",
  "deploy",
  "ops",
  "custom",
] as const satisfies ReadonlyArray<QuickCommandCategory>;

const CATEGORY_SET = new Set<string>(QUICK_COMMAND_CATEGORIES);

const HIGH_RISK_COMMAND_PATTERNS: readonly RegExp[] = [
  /(?:^|\s|;|&|\|)rm\s+(?:-[A-Za-z]*[rRf][A-Za-z]*\b|--recursive\b|--force\b)/i,
  /(?:^|\s|;|&|\|)(?:sudo|doas)\s+/i,
  /(?:^|\s|;|&|\|)(?:mkfs(?:\.[a-z0-9]+)?|fdisk|parted|wipefs|shred)\b/i,
  /\bdd\s+if=/i,
  /(?:^|\s|;|&|\|)(?:shutdown|reboot|poweroff|halt)\b/i,
  /(?:^|\s|;|&|\|)chmod\s+(?:-R\s+)?777\b/i,
  /(?:^|\s|;|&|\|)chown\s+-R\b/i,
  /\bgit\s+push\b[^\n;|&]*(?:--force(?:-with-lease)?|\s-f\b)/i,
  /\bgit\s+reset\s+--hard\b/i,
  /\bgit\s+clean\s+-[A-Za-z]*f/i,
  /\bgit\s+branch\s+-D\b/,
  /\b(?:drop\s+(?:table|database|schema)|truncate\s+table)\b/i,
  /\bprisma\s+(?:migrate\s+reset|db\s+push\s+--force-reset)\b/i,
  /\b(?:terraform\s+destroy|kubectl\s+delete|helm\s+(?:uninstall|delete))\b/i,
  /\bdocker(?:\s+compose|-compose)?\s+(?:system\s+prune|volume\s+rm|down\s+-v)\b/i,
  /\b(?:npm|pnpm|yarn|bun|cargo)\s+publish\b/i,
  /\b(?:curl|wget)\b[^\n|]*\|\s*(?:sh|bash|zsh)\b/i,
  /(?:^|\s|;|&|\|)(?:killall|pkill|kill\s+-9)\b/i,
  /\brsync\b[^\n;|&]*--delete\b/i,
];

/**
 * Mirrors server-side high-risk command heuristics for immediate client visual warnings.
 */
export function isClientHighRiskCommand(command: string): boolean {
  const trimmed = command.trim();
  if (!trimmed) return false;
  return HIGH_RISK_COMMAND_PATTERNS.some((pattern) => pattern.test(trimmed));
}

export type AnsiSegmentColor =
  | "black"
  | "red"
  | "green"
  | "yellow"
  | "blue"
  | "magenta"
  | "cyan"
  | "white"
  | "brightBlack"
  | "brightRed"
  | "brightGreen"
  | "brightYellow"
  | "brightBlue"
  | "brightMagenta"
  | "brightCyan"
  | "brightWhite";

export interface AnsiTextSegment {
  readonly text: string;
  readonly bold: boolean;
  readonly dim: boolean;
  readonly italic: boolean;
  readonly underline: boolean;
  readonly fg: AnsiSegmentColor | null;
  readonly bg: AnsiSegmentColor | null;
}

interface AnsiStyleState {
  bold: boolean;
  dim: boolean;
  italic: boolean;
  underline: boolean;
  fg: AnsiSegmentColor | null;
  bg: AnsiSegmentColor | null;
}

const STANDARD_COLORS: ReadonlyArray<AnsiSegmentColor> = [
  "black",
  "red",
  "green",
  "yellow",
  "blue",
  "magenta",
  "cyan",
  "white",
];

const BRIGHT_COLORS: ReadonlyArray<AnsiSegmentColor> = [
  "brightBlack",
  "brightRed",
  "brightGreen",
  "brightYellow",
  "brightBlue",
  "brightMagenta",
  "brightCyan",
  "brightWhite",
];

function createDefaultAnsiStyle(): AnsiStyleState {
  return {
    bold: false,
    dim: false,
    italic: false,
    underline: false,
    fg: null,
    bg: null,
  };
}

function sameAnsiStyle(a: AnsiTextSegment, b: AnsiStyleState): boolean {
  return (
    a.bold === b.bold &&
    a.dim === b.dim &&
    a.italic === b.italic &&
    a.underline === b.underline &&
    a.fg === b.fg &&
    a.bg === b.bg
  );
}

function map256Color(index: number): AnsiSegmentColor | null {
  if (index >= 0 && index <= 7) return STANDARD_COLORS[index] ?? null;
  if (index >= 8 && index <= 15) return BRIGHT_COLORS[index - 8] ?? null;
  return null;
}

function applySgrParams(paramsRaw: string, style: AnsiStyleState): void {
  const parts = paramsRaw === "" ? [0] : paramsRaw.split(";").map((part) => Number(part || "0"));
  for (let i = 0; i < parts.length; i += 1) {
    const code = parts[i];
    if (code === undefined || Number.isNaN(code)) continue;
    if (code === 0) {
      style.bold = false;
      style.dim = false;
      style.italic = false;
      style.underline = false;
      style.fg = null;
      style.bg = null;
    } else if (code === 1) {
      style.bold = true;
    } else if (code === 2) {
      style.dim = true;
    } else if (code === 3) {
      style.italic = true;
    } else if (code === 4) {
      style.underline = true;
    } else if (code === 22) {
      style.bold = false;
      style.dim = false;
    } else if (code === 23) {
      style.italic = false;
    } else if (code === 24) {
      style.underline = false;
    } else if (code >= 30 && code <= 37) {
      style.fg = STANDARD_COLORS[code - 30] ?? null;
    } else if (code === 39) {
      style.fg = null;
    } else if (code >= 40 && code <= 47) {
      style.bg = STANDARD_COLORS[code - 40] ?? null;
    } else if (code === 49) {
      style.bg = null;
    } else if (code >= 90 && code <= 97) {
      style.fg = BRIGHT_COLORS[code - 90] ?? null;
    } else if (code >= 100 && code <= 107) {
      style.bg = BRIGHT_COLORS[code - 100] ?? null;
    } else if (code === 38 || code === 48) {
      const mode = parts[i + 1];
      if (mode === 5) {
        const colorIndex = parts[i + 2];
        if (typeof colorIndex === "number" && !Number.isNaN(colorIndex)) {
          const mapped = map256Color(colorIndex);
          if (mapped) {
            if (code === 38) style.fg = mapped;
            else style.bg = mapped;
          }
        }
        i += 2;
      } else if (mode === 2) {
        if (code === 38) style.fg = null;
        else style.bg = null;
        i += 4;
      }
    }
  }
}

// Matches OSC sequences (\x1b]...BEL or ST) and CSI sequences (\x1b[...finalByte).
const ANSI_TOKEN_RE = /\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b\[([0-9;?]*)([A-Za-z@~])/g;

/**
 * Parses ANSI SGR escape sequences into safe structured segments for React rendering.
 */
export function parseAnsiTextToSegments(rawText: string): AnsiTextSegment[] {
  if (!rawText) return [];
  const text = rawText.replace(/\r\n/g, "\n").replace(/\r/g, "");
  const segments: AnsiTextSegment[] = [];
  const style = createDefaultAnsiStyle();
  let lastIndex = 0;

  const pushText = (chunk: string) => {
    if (!chunk) return;
    const prev = segments[segments.length - 1];
    if (prev && sameAnsiStyle(prev, style)) {
      segments[segments.length - 1] = { ...prev, text: prev.text + chunk };
      return;
    }
    segments.push({
      text: chunk,
      bold: style.bold,
      dim: style.dim,
      italic: style.italic,
      underline: style.underline,
      fg: style.fg,
      bg: style.bg,
    });
  };

  ANSI_TOKEN_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = ANSI_TOKEN_RE.exec(text)) !== null) {
    if (match.index > lastIndex) {
      pushText(text.slice(lastIndex, match.index));
    }
    const params = match[1];
    const finalByte = match[2];
    if (finalByte === "m" && params !== undefined) {
      applySgrParams(params, style);
    }
    lastIndex = ANSI_TOKEN_RE.lastIndex;
  }

  if (lastIndex < text.length) {
    pushText(text.slice(lastIndex));
  }

  return segments;
}

export function stripAnsiSequences(rawText: string): string {
  return parseAnsiTextToSegments(rawText)
    .map((segment) => segment.text)
    .join("");
}

export interface HighlightedAnsiTextSegment extends AnsiTextSegment {
  readonly highlight: boolean;
}

export function highlightAnsiSegments(
  segments: ReadonlyArray<AnsiTextSegment>,
  query: string,
): HighlightedAnsiTextSegment[] {
  const needle = query.trim().toLowerCase();
  if (!needle) {
    return segments.map((seg) => ({ ...seg, highlight: false }));
  }

  const out: HighlightedAnsiTextSegment[] = [];
  for (const seg of segments) {
    const lower = seg.text.toLowerCase();
    let cursor = 0;
    let foundAt = lower.indexOf(needle, cursor);
    while (foundAt !== -1) {
      if (foundAt > cursor) {
        out.push({ ...seg, text: seg.text.slice(cursor, foundAt), highlight: false });
      }
      out.push({
        ...seg,
        text: seg.text.slice(foundAt, foundAt + needle.length),
        highlight: true,
      });
      cursor = foundAt + needle.length;
      foundAt = lower.indexOf(needle, cursor);
    }
    if (cursor < seg.text.length) {
      out.push({ ...seg, text: seg.text.slice(cursor), highlight: false });
    }
  }
  return out;
}

export function countLogMatches(rawText: string, query: string): number {
  const needle = query.trim().toLowerCase();
  if (!needle) return 0;
  const plain = stripAnsiSequences(rawText).toLowerCase();
  let count = 0;
  let cursor = 0;
  let foundAt = plain.indexOf(needle, cursor);
  while (foundAt !== -1) {
    count += 1;
    cursor = foundAt + needle.length;
    foundAt = plain.indexOf(needle, cursor);
  }
  return count;
}

export function sortQuickCommands(commands: ReadonlyArray<QuickCommand>): QuickCommand[] {
  return [...commands].sort((a, b) => {
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
    if (a.sortOrder !== b.sortOrder) return a.sortOrder - b.sortOrder;
    const updatedCmp = b.updatedAt.localeCompare(a.updatedAt);
    if (updatedCmp !== 0) return updatedCmp;
    return a.name.localeCompare(b.name);
  });
}

export interface FilterQuickCommandsOptions {
  readonly query?: string | undefined;
  readonly scopeFilter?: "all" | "bot" | string | undefined;
  readonly projectIds?: ReadonlyArray<string> | undefined;
  readonly categoryFilter?: QuickCommandCategory | "all" | "" | undefined;
  readonly runningOnly?: boolean | undefined;
  readonly activeRunCommandIds?: ReadonlySet<string> | undefined;
  readonly projectsById?: ReadonlyMap<string, ProjectInstance> | undefined;
}

/**
 * Filters quick commands by scope/project, category, running state, and query text,
 * returning pinned commands first.
 */
export function filterQuickCommands(
  commands: ReadonlyArray<QuickCommand>,
  options: FilterQuickCommandsOptions = {},
): QuickCommand[] {
  const query = (options.query ?? "").trim().toLowerCase();
  const scopeFilter = options.scopeFilter ?? "all";
  const selectedProjectIds =
    options.projectIds && options.projectIds.length > 0 ? new Set(options.projectIds) : null;
  const categoryFilter = options.categoryFilter ?? "all";
  const runningOnly = Boolean(options.runningOnly);

  const filtered = commands.filter((cmd) => {
    if (selectedProjectIds !== null) {
      if (cmd.scope !== "project" || !cmd.projectId || !selectedProjectIds.has(cmd.projectId)) {
        return false;
      }
    } else if (scopeFilter === "bot") {
      if (cmd.scope !== "bot") return false;
    } else if (scopeFilter && scopeFilter !== "all") {
      if (cmd.scope !== "project" || cmd.projectId !== scopeFilter) return false;
    }

    if (categoryFilter && categoryFilter !== "all") {
      if (cmd.category !== categoryFilter) return false;
    }

    if (runningOnly) {
      const isRunning =
        Boolean(options.activeRunCommandIds?.has(cmd.id)) || cmd.lastRunStatus === "running";
      if (!isRunning) return false;
    }

    if (query) {
      const projectName = cmd.projectId
        ? (options.projectsById?.get(cmd.projectId)?.name ?? "")
        : "";
      const haystack = [
        cmd.name,
        cmd.command,
        cmd.description ?? "",
        cmd.cwd ?? "",
        cmd.category,
        projectName,
      ]
        .join("\n")
        .toLowerCase();
      if (!haystack.includes(query)) return false;
    }

    return true;
  });

  return sortQuickCommands(filtered);
}

export interface QuickCommandScopeGroup {
  readonly key: string;
  readonly scope: QuickCommandScope;
  readonly projectId: string | null;
  readonly project: ProjectInstance | null;
  readonly label: string;
  readonly commands: ReadonlyArray<QuickCommand>;
}

/**
 * Groups quick commands with Bot Global commands first, followed by per-project groups sorted by name.
 */
export function groupQuickCommandsByScope(
  commands: ReadonlyArray<QuickCommand>,
  projectsById?: ReadonlyMap<string, ProjectInstance>,
): QuickCommandScopeGroup[] {
  const botCommands: QuickCommand[] = [];
  const projectBuckets = new Map<string, QuickCommand[]>();

  for (const cmd of commands) {
    if (cmd.scope === "bot") {
      botCommands.push(cmd);
    } else {
      const bucketKey = cmd.projectId ?? "__unassigned__";
      const existing = projectBuckets.get(bucketKey);
      if (existing) existing.push(cmd);
      else projectBuckets.set(bucketKey, [cmd]);
    }
  }

  const groups: QuickCommandScopeGroup[] = [];
  if (botCommands.length > 0) {
    groups.push({
      key: "bot",
      scope: "bot",
      projectId: null,
      project: null,
      label: "Bot Global",
      commands: sortQuickCommands(botCommands),
    });
  }

  const projectGroups: QuickCommandScopeGroup[] = [];
  for (const [bucketKey, bucketCommands] of projectBuckets) {
    const projectId = bucketKey === "__unassigned__" ? null : bucketKey;
    const project = projectId ? (projectsById?.get(projectId) ?? null) : null;
    const label = project?.name ?? projectId ?? "Project";
    projectGroups.push({
      key: projectId ? `project:${projectId}` : "project:unknown",
      scope: "project",
      projectId,
      project,
      label,
      commands: sortQuickCommands(bucketCommands),
    });
  }

  projectGroups.sort((a, b) => {
    const aKnown = a.projectId !== null ? 0 : 1;
    const bKnown = b.projectId !== null ? 0 : 1;
    if (aKnown !== bKnown) return aKnown - bKnown;
    const nameCmp = a.label.localeCompare(b.label, undefined, { sensitivity: "base" });
    if (nameCmp !== 0) return nameCmp;
    return (a.projectId ?? "").localeCompare(b.projectId ?? "");
  });

  return [...groups, ...projectGroups];
}

export function getAvailableQuickCommandCategories(
  commands: ReadonlyArray<QuickCommand>,
): QuickCommandCategory[] {
  const present = new Set<QuickCommandCategory>();
  for (const cmd of commands) {
    present.add(cmd.category);
  }
  return QUICK_COMMAND_CATEGORIES.filter((cat) => present.has(cat));
}

export interface BuildQuickCommandAiDebugPromptInput {
  readonly command?: QuickCommand | null | undefined;
  readonly run?:
    | Pick<
        QuickCommandRun,
        "commandName" | "commandSnapshot" | "cwd" | "scope" | "status" | "exitCode"
      >
    | null
    | undefined;
  readonly projectName?: string | null | undefined;
  readonly logText: string;
  readonly locale?: "en" | "zh" | undefined;
  readonly maxLines?: number | undefined;
}

export function buildQuickCommandAiDebugPrompt(input: BuildQuickCommandAiDebugPromptInput): string {
  const maxLines = Math.max(1, input.maxLines ?? 80);
  const plainLog = stripAnsiSequences(input.logText).trimEnd();
  const lines = plainLog ? plainLog.split("\n") : [];
  const tailLines = lines.slice(-maxLines);
  const tailText = tailLines.join("\n");

  const name = input.command?.name ?? input.run?.commandName ?? "Quick Command";
  const commandStr = input.run?.commandSnapshot ?? input.command?.command ?? "";
  const cwd = input.run?.cwd ?? input.command?.cwd ?? ".";
  const scope = input.command?.scope ?? input.run?.scope ?? "project";
  const projectLabel =
    input.projectName ??
    (scope === "bot" ? (input.locale === "zh" ? "Bot 全局" : "Bot Global") : "-");
  const status = input.run?.status ?? "unknown";
  const exitCode =
    input.run?.exitCode !== null && input.run?.exitCode !== undefined
      ? String(input.run.exitCode)
      : "-";

  if (input.locale === "zh") {
    return [
      `请帮我分析这条快捷命令的执行结果并给出修复或排查建议：`,
      `- 名称: ${name}`,
      `- 命令: \`${commandStr}\``,
      `- 所属项目/范围: ${projectLabel}`,
      `- 工作目录: \`${cwd}\``,
      `- 状态: ${status} (退出码: ${exitCode})`,
      tailText
        ? `\n最近日志（末尾 ${tailLines.length} 行）：\n\`\`\`text\n${tailText}\n\`\`\``
        : `\n（暂无输出日志）`,
    ].join("\n");
  }

  return [
    `Please analyze this quick command execution and suggest fixes or next steps:`,
    `- Name: ${name}`,
    `- Command: \`${commandStr}\``,
    `- Project / Scope: ${projectLabel}`,
    `- Working directory: \`${cwd}\``,
    `- Status: ${status} (exitCode: ${exitCode})`,
    tailText
      ? `\nRecent logs (last ${tailLines.length} lines):\n\`\`\`text\n${tailText}\n\`\`\``
      : `\n(No log output captured)`,
  ].join("\n");
}

function normalizeProposalItem(raw: unknown): QuickCommandProposalItem | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const rec = raw as Record<string, unknown>;
  const name = typeof rec.name === "string" ? rec.name.trim() : "";
  const command = typeof rec.command === "string" ? rec.command.trim() : "";
  if (!name || !command) return null;

  const action = rec.action === "update" ? "update" : "create";
  const scope: QuickCommandScope = rec.scope === "bot" ? "bot" : "project";
  const rawCategory = typeof rec.category === "string" ? rec.category.trim() : "";
  const category = CATEGORY_SET.has(rawCategory) ? (rawCategory as QuickCommandCategory) : "custom";

  return {
    action,
    ...(typeof rec.targetCommandId === "string" && rec.targetCommandId.trim()
      ? { targetCommandId: rec.targetCommandId.trim() }
      : {}),
    scope,
    ...(typeof rec.projectId === "string" && rec.projectId.trim()
      ? { projectId: rec.projectId.trim() }
      : rec.projectId === null
        ? { projectId: null }
        : {}),
    ...(typeof rec.workspaceRoot === "string" && rec.workspaceRoot.trim()
      ? { workspaceRoot: rec.workspaceRoot.trim() }
      : rec.workspaceRoot === null
        ? { workspaceRoot: null }
        : {}),
    ...(typeof rec.botId === "string" && rec.botId.trim()
      ? { botId: rec.botId.trim() }
      : rec.botId === null
        ? { botId: null }
        : {}),
    name,
    ...(typeof rec.description === "string" && rec.description.trim()
      ? { description: rec.description.trim() }
      : rec.description === null
        ? { description: null }
        : {}),
    command,
    ...(typeof rec.cwd === "string" && rec.cwd.trim()
      ? { cwd: rec.cwd.trim() }
      : rec.cwd === null
        ? { cwd: null }
        : {}),
    category,
    ...(typeof rec.longRunning === "boolean" ? { longRunning: rec.longRunning } : {}),
    ...(typeof rec.confirmBeforeRun === "boolean"
      ? { confirmBeforeRun: rec.confirmBeforeRun }
      : {}),
  };
}

/**
 * Safely parses `meta.quickCommandProposal` attached to a Bot/Chat message.
 */
export function extractMessageQuickCommandProposal(
  meta: Record<string, unknown> | undefined,
): QuickCommandProposal | null {
  if (!meta) return null;
  const raw = meta.quickCommandProposal;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const rec = raw as Record<string, unknown>;
  const id = typeof rec.id === "string" ? rec.id.trim() : "";
  if (!id || !Array.isArray(rec.items)) return null;

  const items = rec.items
    .map(normalizeProposalItem)
    .filter((item): item is QuickCommandProposalItem => item !== null);
  if (items.length === 0) return null;

  const status: QuickCommandProposalStatus =
    rec.status === "confirmed" || rec.status === "partially_confirmed" || rec.status === "dismissed"
      ? rec.status
      : "pending";
  const scope: QuickCommandScope = rec.scope === "bot" ? "bot" : "project";
  const createdCommandIds = Array.isArray(rec.createdCommandIds)
    ? rec.createdCommandIds.filter(
        (cid): cid is string => typeof cid === "string" && cid.trim().length > 0,
      )
    : undefined;

  return {
    id,
    scope,
    botId: typeof rec.botId === "string" && rec.botId.trim() ? rec.botId.trim() : null,
    conversationId:
      typeof rec.conversationId === "string" && rec.conversationId.trim()
        ? rec.conversationId.trim()
        : null,
    threadId: typeof rec.threadId === "string" && rec.threadId.trim() ? rec.threadId.trim() : null,
    projectId:
      typeof rec.projectId === "string" && rec.projectId.trim() ? rec.projectId.trim() : null,
    workspaceRoot:
      typeof rec.workspaceRoot === "string" && rec.workspaceRoot.trim()
        ? rec.workspaceRoot.trim()
        : null,
    messageId:
      typeof rec.messageId === "string" && rec.messageId.trim() ? rec.messageId.trim() : null,
    reason: typeof rec.reason === "string" && rec.reason.trim() ? rec.reason.trim() : null,
    items,
    status,
    ...(createdCommandIds && createdCommandIds.length > 0 ? { createdCommandIds } : {}),
    createdAt: typeof rec.createdAt === "string" ? rec.createdAt : "",
    resolvedAt: typeof rec.resolvedAt === "string" ? rec.resolvedAt : null,
  };
}

export function formatQuickCommandDuration(
  durationMs: number | null | undefined,
  startedAt?: string | null,
  finishedAt?: string | null,
): string {
  let ms = durationMs ?? null;
  if (ms === null && startedAt && finishedAt) {
    const start = Date.parse(startedAt);
    const end = Date.parse(finishedAt);
    if (!Number.isNaN(start) && !Number.isNaN(end) && end >= start) {
      ms = end - start;
    }
  }
  if (ms === null || ms < 0) return "-";
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const totalSec = ms / 1000;
  if (totalSec < 60) return `${totalSec.toFixed(totalSec < 10 ? 1 : 0)}s`;
  const minutes = Math.floor(totalSec / 60);
  const seconds = Math.round(totalSec % 60);
  if (minutes < 60) return seconds > 0 ? `${minutes}m ${seconds}s` : `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  const remMin = minutes % 60;
  return remMin > 0 ? `${hours}h ${remMin}m` : `${hours}h`;
}

export const ANSI_SEGMENT_FG_CLASSES: Readonly<Record<AnsiSegmentColor, string>> = {
  black: "text-zinc-900",
  red: "text-red-400",
  green: "text-emerald-400",
  yellow: "text-amber-300",
  blue: "text-sky-400",
  magenta: "text-fuchsia-400",
  cyan: "text-cyan-400",
  white: "text-zinc-100",
  brightBlack: "text-zinc-500",
  brightRed: "text-red-300",
  brightGreen: "text-emerald-300",
  brightYellow: "text-amber-200",
  brightBlue: "text-sky-300",
  brightMagenta: "text-fuchsia-300",
  brightCyan: "text-cyan-300",
  brightWhite: "text-white",
};

export const ANSI_SEGMENT_BG_CLASSES: Readonly<Record<AnsiSegmentColor, string>> = {
  black: "bg-zinc-900",
  red: "bg-red-950/80",
  green: "bg-emerald-950/80",
  yellow: "bg-amber-950/80",
  blue: "bg-sky-950/80",
  magenta: "bg-fuchsia-950/80",
  cyan: "bg-cyan-950/80",
  white: "bg-zinc-200 text-zinc-950",
  brightBlack: "bg-zinc-700",
  brightRed: "bg-red-900/80",
  brightGreen: "bg-emerald-900/80",
  brightYellow: "bg-amber-900/80",
  brightBlue: "bg-sky-900/80",
  brightMagenta: "bg-fuchsia-900/80",
  brightCyan: "bg-cyan-900/80",
  brightWhite: "bg-white text-zinc-950",
};

export function getAnsiSegmentClassName(seg: HighlightedAnsiTextSegment): string | undefined {
  const classes: string[] = [];
  if (seg.fg) classes.push(ANSI_SEGMENT_FG_CLASSES[seg.fg]);
  if (seg.bg) classes.push(ANSI_SEGMENT_BG_CLASSES[seg.bg]);
  if (seg.bold) classes.push("font-semibold");
  if (seg.dim) classes.push("opacity-65");
  if (seg.italic) classes.push("italic");
  if (seg.underline) classes.push("underline");
  return classes.length > 0 ? classes.join(" ") : undefined;
}
