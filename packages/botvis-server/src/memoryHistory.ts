import type { MemoryHistoryOptimizationStatus } from "@botvis/contracts";
import {
  type BotvisProjectionsStore,
  containsPlaintextSecret,
  id,
  normalizeWorkspacePath,
  PlaintextSecretError,
  sha256Hex,
  stableId,
  stableProjectKey,
} from "@botvis/execution";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import type {
  MemoryHistoryCursor,
  MemoryHistoryMessage,
} from "../../../apps/server/src/extensionApi.ts";
import { ConflictError } from "./errors.ts";
import { completionMemoryStatement, userMemoryStatement } from "./memoryCapture.ts";
import { extractInlineMentionTokens, extractProjectHintsFromText } from "./projectMentions.ts";
import { TASKS_BOT_SOURCE_TAG } from "./tasksBotSync.ts";

const KEY = "memory.history.v1";
const PAGE_SIZE = 100;
type Progress = Omit<MemoryHistoryOptimizationStatus, "canRollback"> & {
  cutoff: string;
  cursor: MemoryHistoryCursor | null;
  imports: Record<string, string>;
};
type Inbox = BotvisProjectionsStore["inbox"];
type Message =
  | MemoryHistoryMessage
  | ReturnType<Inbox["listMemoryHistoryPage"]>["messages"][number];
type ReadPage = (input: {
  cutoff: string;
  cursor: MemoryHistoryCursor | null;
  limit: number;
}) => Effect.Effect<
  {
    messages: readonly MemoryHistoryMessage[];
    nextCursor: MemoryHistoryCursor | null;
  },
  unknown
>;

function compare(a: MemoryHistoryCursor, b: MemoryHistoryCursor) {
  if (a.createdAt !== b.createdAt) return a.createdAt > b.createdAt ? -1 : 1;
  return a.messageId === b.messageId ? 0 : a.messageId > b.messageId ? -1 : 1;
}

function resolveSource(store: BotvisProjectionsStore, msg: Message) {
  const inbox = "conversationId" in msg;
  const threadId = inbox ? "botvis:conv:" + msg.conversationId : msg.threadId;
  const sourceRef = inbox
    ? `conversation:${msg.conversationId}:${msg.messageId}`
    : `turn:${threadId}:${msg.messageId}`;
  const sourceRefs = [sourceRef];
  if (inbox) sourceRefs.push(`turn:${threadId}:botvis:msg:${msg.messageId}`);
  if (msg.role === "assistant") sourceRefs.push(`reply:${threadId}:${msg.messageId}`);
  const linked = threadId.startsWith("botvis:conv:");
  if (!linked && (threadId.startsWith("botvis:") || threadId.startsWith("bot-chat:"))) return null;
  const conversationId = linked ? threadId.slice("botvis:conv:".length).split(":")[0]! : threadId;
  if (conversationId.startsWith("conv_sched_")) return null;
  const owner = store.inbox.getConversationOwner(conversationId);
  if (linked && !owner) return null;
  const tagged =
    !owner &&
    store
      .listBots()
      .find((b) =>
        b.tags?.includes(
          threadId.startsWith("host-thread:") ? threadId : "host-thread:" + threadId,
        ),
      );
  if (owner || tagged) {
    const botId = owner?.botId || (tagged && tagged.id);
    if (!botId || (inbox && msg.botId && msg.botId !== botId)) return null;
    const bot = store.getBot(botId);
    if (
      !bot?.enabled ||
      bot.memoryPolicy?.autoRecordRoutineFacts === false ||
      bot.tags?.includes(TASKS_BOT_SOURCE_TAG)
    )
      return null;
    // Turn enrichment can name the only managed project even when the user never chose it.
    const bound = owner?.projectId ?? null;
    const mentions = extractInlineMentionTokens(msg.text);
    const allowed = bound || mentions.length ? store.resolveBotManagedProjects(bot) : [];
    const hints = mentions.length
      ? extractProjectHintsFromText(msg.text, store.listBots(), allowed)
      : [];
    if (
      mentions.length &&
      (mentions.length !== 1 || hints.length !== 1 || (bound && bound !== hints[0]?.id))
    )
      return null;
    const projectId = bound ?? hints[0]?.id ?? null;
    if (
      projectId &&
      (!allowed.some((p) => p.id === projectId) || bot.memoryPolicy?.shareProjectMemory === false)
    )
      return null;
    return {
      botId,
      projectId,
      conversationId: owner ? conversationId : null,
      sourceRef,
      sourceRefs,
    };
  }
  if (
    inbox ||
    threadId.startsWith("host-thread:") ||
    msg.projectId === "botvis-chat-project" ||
    !msg.workspaceRoot.trim()
  )
    return null;
  const path = normalizeWorkspacePath(msg.workspaceRoot);
  const project =
    store.getProject(msg.projectId) ??
    store
      .listProjects()
      .find((p) =>
        [p.workspaceRoot, p.realPath].some(
          (root) => root?.trim() && normalizeWorkspacePath(root) === path,
        ),
      );
  if (project && project.status !== "active") return null;
  // The first desktop sync may register a host workspace after this scan.
  const projectId = project?.id ?? stableId("project", stableProjectKey("local", path, null));
  return { botId: "global", projectId, conversationId: null, sourceRef, sourceRefs };
}

const SAFE_PREFERENCE =
  /^(?:我偏好(?:用|使用)?(?:简体中文|繁体中文|中文|英文|英语)(?:回复|回答|交流)?|i prefer (?:replies in )?(?:english|chinese)(?: replies| responses)?)\s*[.。!！]?$/iu;
const SENSITIVE =
  /密码|口令|密钥|验证码|私钥|令牌|助记词|\b(?:password|passphrase|secret|token|api[ _-]?key|otp|private key)\b/iu;

function processMessage(
  store: BotvisProjectionsStore,
  guard: ReturnType<BotvisProjectionsStore["governance"]["memoryHistoryGuard"]>,
  msg: Message,
  state: Progress,
) {
  const intent =
    msg.role === "user" ? userMemoryStatement(msg.text) : completionMemoryStatement(msg.text);
  if (!intent || SENSITIVE.test(intent.content) || containsPlaintextSecret(intent.content)) return;
  const source = resolveSource(store, msg);
  if (!source) return;
  const { content, category } = intent;
  const { botId, projectId, sourceRef, conversationId } = source;
  const scope = intent.global ? "global" : projectId ? "project" : "bot";
  const candidate = { ...source, scope, content, category } as const;
  const decision = guard(candidate);
  if (decision === "skip") return;
  // Older desktop clients dropped the instruction prefix before saving.
  if (
    "body" in intent &&
    intent.body !== content &&
    guard({ ...candidate, content: intent.body }) === "skip"
  )
    return;
  const refId = projectId ?? botId;
  const kind = projectId ? "project" : "bot";
  let entity = scope === "global" ? null : store.ontology.getEntityByRef(kind, refId);
  if (!entity && scope !== "global") {
    const name = projectId ? store.getProject(projectId)?.name : store.getBot(botId)?.name;
    if (name)
      entity = store.ontology.upsertEntity({
        kind,
        refType: kind,
        refId,
        name,
        origin: "discovered",
      });
  }
  const linkedEntityIds =
    entity?.status === "active" && entity.ownerId === "local" ? [entity.id] : [];
  try {
    if (
      decision === "allow" &&
      scope === "bot" &&
      category === "preference" &&
      SAFE_PREFERENCE.test(msg.text.trim())
    ) {
      const memory = store.governance.saveBotMemory({
        id: id("history_v1_memory"),
        botId,
        scope,
        conversationId,
        sourceRef,
        content,
        category,
        createdBy: "history_v1",
        contentRef: "inline:" + sha256Hex(content),
        linkedEntityIds,
      });
      state.imports[memory.id] = sha256Hex(
        JSON.stringify(store.governance.getBotMemory(memory.id)),
      );
      state.saved++;
    } else {
      const proposalId = id("history_v1_proposal");
      const proposal = store.governance.createMemoryProposal({
        id: proposalId,
        botId,
        conversationId,
        sourceRef,
        action: "add",
        targetScope: scope,
        targetProjectId: scope === "project" ? projectId : null,
        proposedContent: content,
        category,
        linkedEntityIds,
        reason:
          msg.role === "user"
            ? "Historical user request. Review before saving."
            : "Historical assistant conclusion. Review before saving.",
      });
      if (proposal.id === proposalId) state.proposed++;
    }
  } catch (error) {
    if (!(error instanceof PlaintextSecretError)) throw error;
  }
}

export function makeMemoryHistory(store: BotvisProjectionsStore, now: () => Date) {
  const read = (): Progress => {
    const raw = store.getMeta(KEY);
    return raw
      ? JSON.parse(raw)
      : {
          status: "pending",
          cutoff: now().toISOString(),
          cursor: null,
          scanned: 0,
          saved: 0,
          proposed: 0,
          skipped: 0,
          imports: {},
        };
  };
  const write = (s: Progress) => store.setMeta(KEY, JSON.stringify(s));
  const untouched = ([key, digest]: [string, string]) => {
    const memory = store.governance.getBotMemory(key);
    return (
      memory?.createdBy === "history_v1" &&
      memory.status === "active" &&
      !memory.userLocked &&
      sha256Hex(JSON.stringify(memory)) === digest
    );
  };
  const status = (): MemoryHistoryOptimizationStatus => {
    const { status, scanned, saved, proposed, skipped, imports } = read();
    const canRollback =
      (status === "completed" || status === "failed") &&
      (store.database.memoryHistory.hasPendingProposals() ||
        Object.entries(imports).some(untouched));
    return { status, scanned, saved, proposed, skipped, canRollback };
  };
  let wake: (() => void) | undefined;
  const control = (action: "resume" | "rollback") => {
    store.database.transaction(() => {
      const state = read();
      if (action === "resume") {
        if (state.status !== "failed")
          throw new ConflictError("Only a failed history scan can resume.");
        state.status = "pending";
      } else {
        if (state.status !== "completed" && state.status !== "failed")
          throw new ConflictError("History scan is not ready for rollback.");
        for (const entry of Object.entries(state.imports)) {
          if (untouched(entry)) store.governance.deleteBotMemory(entry[0]);
        }
        store.database.memoryHistory.removePendingProposals();
        state.status = "rolled_back";
        state.imports = {};
      }
      write(state);
    });
    wake?.();
    return status();
  };
  const run = Effect.fn("BotvisMemoryHistory.run")(function* (readPage: ReadPage) {
    const state = store.database.transaction(() => {
      const current = read();
      if (current.status !== "completed" && current.status !== "rolled_back") {
        current.status = "running";
        write(current);
      }
      return current;
    });
    if (state.status !== "running") return status();
    const guard = store.governance.memoryHistoryGuard();
    while (state.status === "running") {
      const input = { cutoff: state.cutoff, cursor: state.cursor, limit: PAGE_SIZE };
      const expected = JSON.stringify(state);
      const step = yield* Effect.exit(
        readPage(input).pipe(
          Effect.map((host) =>
            store.database.transaction(() => {
              if (store.getMeta(KEY) !== expected) return false;
              const inbox = store.inbox.listMemoryHistoryPage(input);
              // Stop at the newer page boundary. The other source's tail must be read again.
              const floor =
                [host.nextCursor, inbox.nextCursor].filter((c) => c !== null).sort(compare)[0] ??
                null;
              if (floor && input.cursor && compare(floor, input.cursor) <= 0)
                throw new Error("Non-advancing history cursor");
              for (const message of [...host.messages, ...inbox.messages].sort(compare)) {
                if (floor && compare(message, floor) > 0) break;
                state.scanned++;
                processMessage(store, guard, message, state);
              }
              state.skipped = state.scanned - state.saved - state.proposed;
              state.cursor = floor;
              if (!floor) state.status = "completed";
              write(state);
              return true;
            }),
          ),
        ),
      );
      if (step._tag === "Failure") {
        store.database.transaction(() => {
          if (store.getMeta(KEY) === expected) write({ ...read(), status: "failed" });
        });
        break;
      }
      if (!step.value) break;
      yield* Effect.yieldNow;
    }
    return status();
  });
  const watch = Effect.fn("BotvisMemoryHistory.watch")(function* (readPage: ReadPage) {
    const retry = yield* Queue.unbounded<void>();
    wake = () => Queue.offerUnsafe(retry, undefined);
    try {
      while ((yield* run(readPage)).status === "failed") yield* Queue.take(retry);
    } finally {
      wake = undefined;
    }
  });
  return { status, control, run, watch };
}
