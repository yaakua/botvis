// @effect-diagnostics nodeBuiltinImport:off
import * as NodeCrypto from "node:crypto";
import { stableStringify } from "@t3tools/shared/relaySigning";

interface ToolOperation {
  readonly toolId: string;
  readonly schemaVersion: string;
  readonly caller: {
    readonly environmentId: string;
    readonly threadId: string;
    readonly projectId: string | null;
    readonly botId: string | null;
    readonly sessionId: string;
    readonly taskId: string;
  };
  readonly args: Readonly<Record<string, unknown>>;
  readonly callId?: string | undefined;
  readonly receipt?: string | undefined;
}

interface RequiredClause {
  readonly id: string;
  readonly revision: string;
  readonly text: string;
  /** Only a server-side record of reading every page for this caller and revision qualifies. */
  readonly readComplete?: boolean;
}

export type TrustedToolPolicy = (
  operation: ToolOperation,
) =>
  | { readonly status: "allow"; readonly revision: string; readonly clause?: RequiredClause }
  | { readonly status: "deny"; readonly parameter: string }
  | { readonly status: "unavailable" };

export type PreflightBlock = {
  readonly status: "deny" | "unavailable" | "needs_context";
  readonly executed: false;
  readonly parameter?: string;
  readonly receipt?: string;
  readonly clause?: {
    readonly id: string;
    readonly revision: string;
    readonly complete: boolean;
    readonly text?: string;
    readonly read?: string;
  };
};

type Check =
  | PreflightBlock
  | { readonly status: "allow"; readonly commit: () => PreflightBlock | undefined };

const unavailable = { status: "unavailable", executed: false } as const;
const deny = (parameter: string): PreflightBlock => ({
  status: "deny",
  executed: false,
  parameter,
});
const digest = (value: unknown) =>
  NodeCrypto.createHash("sha256").update(stableStringify(value)).digest("hex");

interface Pending {
  readonly binding: string;
  readonly receipt: string;
  readonly expires: number;
  readonly inline: boolean;
  readonly consumed: boolean;
}

/** Process-local pilot. Only a server registration can require context or deny a call. */
export class ToolPreflight {
  private readonly pending = new Map<string, Pending>();
  private readonly registry: ReadonlyMap<string, TrustedToolPolicy>;
  private readonly now: () => number;

  constructor(registry: ReadonlyMap<string, TrustedToolPolicy>, now: () => number) {
    this.registry = registry;
    this.now = now;
  }

  has(toolId: string) {
    return this.registry.has(toolId);
  }

  check(operation: ToolOperation): Check {
    const { toolId, caller, callId, receipt, args, schemaVersion } = operation;
    const policy = this.registry.get(toolId);
    if (!policy || !caller.sessionId || !caller.taskId) return unavailable;
    try {
      const decision = policy(operation);
      if (decision.status === "deny") return deny(decision.parameter);
      if (decision.status !== "allow") return unavailable;
      const { clause, revision } = decision;
      if (!callId || callId.length > 128) return deny("callId");
      const key = digest([caller, toolId, callId]);
      const bind = (version: string, required?: RequiredClause) =>
        digest([schemaVersion, args, version, required?.id, required?.revision]);
      const binding = bind(revision, clause);
      const now = this.now();
      const existing = this.pending.get(key);
      if (
        existing &&
        (existing.consumed || existing.binding !== binding || existing.expires <= now)
      )
        return deny("callId");
      if (receipt !== undefined && receipt !== existing?.receipt) return deny("receipt");
      const inlineReceipt = existing?.inline && !!receipt;
      if (existing && !inlineReceipt && !clause?.readComplete) return deny("receipt");
      if (!existing && this.pending.size >= 1024) {
        for (const [id, item] of this.pending) if (item.expires <= now) this.pending.delete(id);
        if (this.pending.size >= 1024) return unavailable;
      }
      if (!existing && clause && !clause.readComplete) {
        const token = NodeCrypto.randomUUID();
        const prompt = { status: "needs_context", executed: false, receipt: token } as const;
        const { id, revision: clauseRevision, text } = clause;
        const base = { id, revision: clauseRevision };
        const full = { ...prompt, clause: { ...base, text, complete: true } };
        const inline = !!text && text.length <= 480 && JSON.stringify(full).length <= 480;
        const response = inline
          ? full
          : { ...prompt, clause: { ...base, read: "botvis_read_memory", complete: false } };
        if (JSON.stringify(response).length > 480) return unavailable;
        this.pending.set(key, {
          binding,
          receipt: token,
          expires: now + 60_000,
          inline,
          consumed: false,
        });
        return response;
      }
      return {
        status: "allow",
        commit: () => {
          try {
            const current = this.registry.get(toolId)?.(operation);
            if (!current || current.status === "unavailable") return unavailable;
            if (current.status === "deny") return deny(current.parameter);
            if (bind(current.revision, current.clause) !== binding) return deny("revision");
            if (current.clause && !inlineReceipt && !current.clause.readComplete)
              return deny("receipt");
            if (
              this.pending.get(key) !== existing ||
              existing?.consumed ||
              (existing && existing.expires <= this.now())
            )
              return deny("callId");
            this.pending.set(key, {
              binding,
              receipt: "",
              inline: false,
              expires: this.now() + 60_000,
              consumed: true,
            });
            return undefined;
          } catch {
            return unavailable;
          }
        },
      };
    } catch {
      return unavailable;
    }
  }
}
