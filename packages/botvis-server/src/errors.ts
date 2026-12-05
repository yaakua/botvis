// @effect-diagnostics extendsNativeError:off
import {
  AccountConcurrencyError,
  AccountUnavailableError,
  BudgetExceededError,
  HandoffFailedError,
  InvalidRiskActionError,
  PlaintextSecretError,
  WorktreeLeaseConflictError,
  WorktreeWriteBlockedError,
  redactString,
} from "@botvis/execution";

export class NotFoundError extends Error {
  readonly code = "NOT_FOUND";
  readonly status = 404;

  constructor(message: string) {
    super(message);
    this.name = "NotFoundError";
  }
}

export class ValidationError extends Error {
  readonly code = "VALIDATION_ERROR";
  readonly status = 400;

  constructor(message: string) {
    super(message);
    this.name = "ValidationError";
  }
}

export class ConflictError extends Error {
  readonly code = "CONFLICT";
  readonly status = 409;

  constructor(message: string) {
    super(message);
    this.name = "ConflictError";
  }
}

export interface MappedHttpError {
  readonly status: number;
  readonly code: string;
  readonly error: string;
}

const VALIDATION_MESSAGE_RE =
  /invalid|required|must be|cannot resume|is already|denied by approval policy|untrusted content|unsupported backup|only failed|plaintext secret|cron/i;

const CONFLICT_MESSAGE_RE =
  /unique constraint|already exclusively leased|maxConcurrentRuns|lease conflict/i;

const NOT_FOUND_MESSAGE_RE = /\bnot found\b/i;

export function mapErrorToHttp(err: unknown): MappedHttpError {
  const rawMessage = err instanceof Error ? err.message : String(err);
  const message = redactString(rawMessage).redacted;

  if (err instanceof ValidationError) {
    return { status: 400, code: err.code, error: message };
  }
  if (err instanceof InvalidRiskActionError) {
    return { status: 400, code: err.code, error: message };
  }
  if (err instanceof PlaintextSecretError) {
    return { status: 400, code: err.code, error: message };
  }
  if (err instanceof NotFoundError) {
    return { status: 404, code: err.code, error: message };
  }
  if (err instanceof ConflictError) {
    return { status: 409, code: err.code, error: message };
  }
  if (
    err instanceof WorktreeLeaseConflictError ||
    err instanceof WorktreeWriteBlockedError ||
    err instanceof AccountConcurrencyError ||
    err instanceof BudgetExceededError
  ) {
    return { status: 409, code: err.code, error: message };
  }
  if (err instanceof AccountUnavailableError) {
    if (NOT_FOUND_MESSAGE_RE.test(message)) {
      return { status: 404, code: "NOT_FOUND", error: message };
    }
    return { status: 409, code: err.code, error: message };
  }
  if (err instanceof HandoffFailedError) {
    return { status: 409, code: err.code, error: message };
  }

  if (NOT_FOUND_MESSAGE_RE.test(message)) {
    return { status: 404, code: "NOT_FOUND", error: message };
  }
  if (CONFLICT_MESSAGE_RE.test(message)) {
    return { status: 409, code: "CONFLICT", error: message };
  }
  if (VALIDATION_MESSAGE_RE.test(message)) {
    return { status: 400, code: "VALIDATION_ERROR", error: message };
  }

  return { status: 500, code: "INTERNAL_ERROR", error: message || "Internal server error" };
}
