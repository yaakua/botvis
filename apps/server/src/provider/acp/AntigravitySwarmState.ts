// @effect-diagnostics-next-line nodeBuiltinImport:off - Bounded read-only inspection of agy's local swarm files.
import * as NodeFSP from "node:fs/promises";
// @effect-diagnostics-next-line nodeBuiltinImport:off - Local path joins match agy's brain directory layout.
import * as NodePath from "node:path";

import type {
  OrchestrationV2SwarmBoardMessage,
  OrchestrationV2SwarmMember,
  OrchestrationV2SwarmMemberPhase,
  OrchestrationV2SwarmPlan,
  OrchestrationV2SwarmPlanGroup,
  OrchestrationV2SwarmState,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";

const MAX_BOARD_MESSAGES = 200;
const MAX_SWARM_FILE_BYTES = 2 * 1024 * 1024;
const SWARM_APP_DATA_DIRS = ["antigravity-acp", "antigravity-cli"] as const;

interface RawSwarmMeta {
  readonly swarm_id?: unknown;
  readonly created_at?: unknown;
}

interface RawSwarmMember {
  readonly conversation_id?: unknown;
  readonly role?: unknown;
  readonly desired_state?: unknown;
  readonly phase?: unknown;
  readonly wake_mode?: unknown;
  readonly model?: unknown;
  readonly applied_model?: unknown;
  readonly desired_model?: unknown;
  readonly workspace_mode?: unknown;
  readonly last_read_seq?: unknown;
  readonly killed?: unknown;
}

interface RawMembersFile {
  readonly title?: unknown;
  readonly members?: unknown;
}

interface RawPlanFile {
  readonly goal?: unknown;
  readonly tasks?: unknown;
  readonly threads?: unknown;
}

function asNonEmptyString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function normalizeMemberPhase(raw: RawSwarmMember): OrchestrationV2SwarmMemberPhase {
  const phase = typeof raw.phase === "string" ? raw.phase.trim().toUpperCase() : "";
  const desired =
    typeof raw.desired_state === "string" ? raw.desired_state.trim().toUpperCase() : "";
  const wakeMode = typeof raw.wake_mode === "string" ? raw.wake_mode.trim().toLowerCase() : "";
  if (raw.killed === true || phase === "KILLED" || desired === "KILLED") {
    return "killed";
  }
  if (phase === "STOPPED" || desired === "STOPPED") {
    return "stopped";
  }
  if (wakeMode === "working" || phase === "WORKING") {
    return "working";
  }
  if (
    wakeMode === "mentions" ||
    wakeMode === "waiting" ||
    wakeMode === "board" ||
    phase === "WAITING"
  ) {
    return "waiting";
  }
  if (phase === "RUNNING") {
    return "working";
  }
  return "waiting";
}

async function readOptionalText(filePath: string): Promise<string | undefined> {
  try {
    const stat = await NodeFSP.stat(filePath);
    if (!stat.isFile() || stat.size > MAX_SWARM_FILE_BYTES) {
      return undefined;
    }
    return await NodeFSP.readFile(filePath, "utf8");
  } catch {
    return undefined;
  }
}

async function readOptionalJson<T>(filePath: string): Promise<T | undefined> {
  const text = await readOptionalText(filePath);
  if (text === undefined) return undefined;
  try {
    return JSON.parse(text) as T;
  } catch {
    return undefined;
  }
}

async function resolveSwarmDir(
  profileDirectory: string,
  rootSessionId: string,
): Promise<string | undefined> {
  for (const appDataDir of SWARM_APP_DATA_DIRS) {
    const candidate = NodePath.join(
      profileDirectory,
      appDataDir,
      "brain",
      rootSessionId,
      ".system_generated",
      "swarm",
    );
    try {
      const stat = await NodeFSP.stat(candidate);
      if (stat.isDirectory()) return candidate;
    } catch {
      // Try next app data dir.
    }
  }
  return undefined;
}

function parsePlan(raw: RawPlanFile | undefined): {
  readonly plan: OrchestrationV2SwarmPlan | undefined;
  readonly tasksByMember: ReadonlyMap<string, string>;
} {
  const tasksByMember = new Map<string, string>();
  if (!raw) return { plan: undefined, tasksByMember };

  const tasksRecord = asRecord(raw.tasks);
  if (tasksRecord) {
    for (const [name, summary] of Object.entries(tasksRecord)) {
      const trimmed = asNonEmptyString(summary);
      if (trimmed) tasksByMember.set(name, trimmed);
    }
  }

  const goalRecord = asRecord(raw.goal);
  const goalTitle = asNonEmptyString(goalRecord?.title);
  const goalLine = asNonEmptyString(goalRecord?.line);

  const threads: OrchestrationV2SwarmPlanGroup[] = [];
  if (Array.isArray(raw.threads)) {
    for (const entry of raw.threads) {
      const rec = asRecord(entry);
      const id = asNonEmptyString(rec?.id);
      const title = asNonEmptyString(rec?.title);
      if (!id || !title) continue;
      const goal = asNonEmptyString(rec?.goal);
      const tasks = Array.isArray(rec?.tasks)
        ? rec.tasks.flatMap((item) => {
            const name = asNonEmptyString(item);
            return name ? [name] : [];
          })
        : [];
      threads.push({
        id,
        title,
        ...(goal ? { goal } : {}),
        tasks,
      });
    }
  }

  const hasPlan = goalTitle !== undefined || goalLine !== undefined || threads.length > 0;
  return {
    plan: hasPlan
      ? {
          ...(goalTitle ? { goalTitle } : {}),
          ...(goalLine ? { goalLine } : {}),
          threads,
        }
      : undefined,
    tasksByMember,
  };
}

function parseBoardMessages(text: string | undefined): {
  readonly messages: ReadonlyArray<OrchestrationV2SwarmBoardMessage>;
  readonly totalMessageCount: number;
} {
  if (!text) return { messages: [], totalMessageCount: 0 };
  const parsed: OrchestrationV2SwarmBoardMessage[] = [];
  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const raw = JSON.parse(trimmed) as Record<string, unknown>;
      const seq = typeof raw.seq === "number" ? raw.seq : parsed.length + 1;
      const agent = asNonEmptyString(raw.agent) ?? "unknown";
      const messageText = typeof raw.text === "string" ? raw.text : "";
      const time = asNonEmptyString(raw.time);
      const kind = asNonEmptyString(raw.kind);
      parsed.push({
        seq,
        agent,
        text: messageText,
        ...(time ? { time } : {}),
        ...(kind ? { kind } : {}),
      });
    } catch {
      // Skip partial trailing line while agy appends to board.jsonl.
    }
  }
  return {
    messages: parsed.length > MAX_BOARD_MESSAGES ? parsed.slice(-MAX_BOARD_MESSAGES) : parsed,
    totalMessageCount: parsed.length,
  };
}

/** Reads an Antigravity session's live `/swarm` roster, plan, and message board from disk. */
export const readAntigravitySwarmState = (input: {
  readonly profileDirectory: string;
  readonly rootSessionId: string;
}): Effect.Effect<OrchestrationV2SwarmState | null> =>
  Effect.promise(async () => {
    const swarmDir = await resolveSwarmDir(input.profileDirectory, input.rootSessionId);
    if (!swarmDir) return null;

    const [swarmMeta, membersFile, planFile, boardText] = await Promise.all([
      readOptionalJson<RawSwarmMeta>(NodePath.join(swarmDir, "swarm.json")),
      readOptionalJson<RawMembersFile>(NodePath.join(swarmDir, "members.json")),
      readOptionalJson<RawPlanFile>(NodePath.join(swarmDir, "plan.json")),
      readOptionalText(NodePath.join(swarmDir, "board.jsonl")),
    ]);

    if (!swarmMeta && !membersFile && !boardText) {
      return null;
    }

    const { plan, tasksByMember } = parsePlan(planFile);
    const membersRecord = asRecord(membersFile?.members);
    const members: OrchestrationV2SwarmMember[] = [];
    if (membersRecord) {
      for (const [name, entry] of Object.entries(membersRecord)) {
        const raw = asRecord(entry) as RawSwarmMember | undefined;
        if (!raw) continue;
        const conversationId = asNonEmptyString(raw.conversation_id);
        const role = raw.role === "coordinator" ? "coordinator" : "worker";
        const model =
          asNonEmptyString(raw.applied_model) ??
          asNonEmptyString(raw.model) ??
          asNonEmptyString(raw.desired_model);
        const workspaceMode = asNonEmptyString(raw.workspace_mode);
        const task = tasksByMember.get(name);
        const lastReadSeq = typeof raw.last_read_seq === "number" ? raw.last_read_seq : undefined;
        members.push({
          name,
          ...(conversationId ? { conversationId } : {}),
          role,
          phase: normalizeMemberPhase(raw),
          ...(model ? { model } : {}),
          ...(workspaceMode ? { workspaceMode } : {}),
          ...(task ? { task } : {}),
          ...(lastReadSeq !== undefined ? { lastReadSeq } : {}),
        });
      }
    }

    members.sort((left, right) => {
      if (left.role !== right.role) {
        return left.role === "coordinator" ? -1 : 1;
      }
      return left.name.localeCompare(right.name);
    });

    const { messages, totalMessageCount } = parseBoardMessages(boardText);
    const latestMessage = messages.at(-1);
    const coordinatorDeclaredDone =
      latestMessage !== undefined &&
      latestMessage.agent === "coordinator" &&
      /^\s*\[done\]/iu.test(latestMessage.text);

    const normalizedMembers = coordinatorDeclaredDone
      ? members.map((member) =>
          member.phase === "killed" ? member : { ...member, phase: "killed" as const },
        )
      : members;

    const swarmId = asNonEmptyString(swarmMeta?.swarm_id) ?? input.rootSessionId;
    const title = asNonEmptyString(membersFile?.title) ?? plan?.goalTitle ?? "Swarm";
    const createdAt = asNonEmptyString(swarmMeta?.created_at);

    return {
      swarmId,
      title,
      ...(createdAt ? { createdAt } : {}),
      members: normalizedMembers,
      ...(plan ? { plan } : {}),
      messages,
      totalMessageCount,
    };
  });
