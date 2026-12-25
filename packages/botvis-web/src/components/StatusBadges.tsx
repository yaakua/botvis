import type {
  AgentAccountHealth,
  ApprovalDecision,
  BotvisBotRole,
  ProjectHealthStatus,
  ProjectStatus,
  RiskLevel,
  RunStatus,
  ScheduleOccurrenceStatus,
  Task,
  TaskStatus,
} from "@botvis/contracts";

import { cn } from "~/lib/utils";
import { observeVisibleAnimation } from "~/lib/visibleAnimation";

import { isPendingInboxProposal, readInboxProposal } from "../contracts.ts";
import { useBotvisLocale } from "../i18n.ts";
import type { BotSidebarStatusKind } from "./BotvisSidebarSection.logic.ts";

export function BreathingStatusDot({
  className = "size-1.5",
  dotClassName = "bg-sky-500",
  haloClassName = "bg-sky-500/45",
  observe = true,
  label,
}: {
  readonly className?: string | undefined;
  readonly dotClassName?: string | undefined;
  readonly haloClassName?: string | undefined;
  /** Set false when an ancestor already registers observeVisibleAnimation + data-visible-animation. */
  readonly observe?: boolean | undefined;
  readonly label?: string | null | undefined;
}) {
  return (
    <span
      ref={observe ? observeVisibleAnimation : undefined}
      data-visible-animation={observe ? "" : undefined}
      aria-label={label ?? undefined}
      aria-hidden={label ? undefined : true}
      className={cn("relative inline-flex shrink-0 items-center justify-center", className)}
    >
      <span
        aria-hidden="true"
        data-visible-animation-child=""
        className={cn(
          "pointer-events-none absolute inset-0 rounded-full motion-safe:animate-status-breathe-halo",
          haloClassName,
        )}
      />
      <span
        aria-hidden="true"
        data-visible-animation-child=""
        className={cn(
          "relative inline-flex size-full rounded-full motion-safe:animate-status-breathe-dot",
          dotClassName,
        )}
      />
    </span>
  );
}

export const SIDEBAR_STATUS_DOT_CLASS: Readonly<Record<BotSidebarStatusKind, string>> = {
  running: "bg-sky-500",
  attention: "bg-amber-500",
  unread: "bg-emerald-500",
  waiting: "bg-muted-foreground",
  idle: "bg-muted-foreground/60",
};

const SIDEBAR_STATUS_PILL_SURFACE: Readonly<Record<BotSidebarStatusKind, string>> = {
  running:
    "bg-sky-500/12 text-sky-700 ring-1 ring-inset ring-sky-500/20 motion-safe:animate-status-breathe dark:bg-sky-400/15 dark:text-sky-300 dark:ring-sky-400/25",
  attention:
    "bg-amber-500/12 text-amber-700 ring-1 ring-inset ring-amber-500/20 dark:bg-amber-400/15 dark:text-amber-300 dark:ring-amber-400/25",
  unread:
    "bg-emerald-500/12 text-emerald-700 ring-1 ring-inset ring-emerald-500/20 dark:bg-emerald-400/15 dark:text-emerald-400 dark:ring-emerald-400/25",
  waiting: "bg-muted text-muted-foreground ring-1 ring-inset ring-border/60",
  idle: "bg-muted/70 text-muted-foreground ring-1 ring-inset ring-border/50",
};

export function SidebarStatusPill({
  kind,
  label,
  className,
  ariaHidden,
  statusAttribute,
}: {
  readonly kind: BotSidebarStatusKind;
  readonly label: string;
  readonly className?: string | undefined;
  readonly ariaHidden?: boolean | undefined;
  readonly statusAttribute?: string | undefined;
}) {
  const breathing = kind === "running";
  return (
    <span
      ref={breathing ? observeVisibleAnimation : undefined}
      data-visible-animation={breathing ? "" : undefined}
      data-botvis-status-pill={kind}
      data-botvis-recent-sessions-status={statusAttribute}
      aria-hidden={ariaHidden || undefined}
      className={cn(
        "inline-flex shrink-0 items-center gap-1.5 rounded-full px-2 py-0.5 text-[10px] leading-none font-medium tabular-nums",
        SIDEBAR_STATUS_PILL_SURFACE[kind],
        className,
      )}
    >
      {breathing ? (
        <BreathingStatusDot
          observe={false}
          className="size-1.5"
          dotClassName="bg-sky-500"
          haloClassName="bg-sky-500/45"
        />
      ) : (
        <span
          aria-hidden="true"
          className={cn("size-1.5 shrink-0 rounded-full", SIDEBAR_STATUS_DOT_CLASS[kind])}
        />
      )}
      <span className="truncate">{label}</span>
    </span>
  );
}

export type StatusTone =
  | "signal"
  | "error"
  | "warning"
  | "info"
  | "active"
  | "success"
  | "neutral"
  | "role";

const TONE_SURFACE: Readonly<Record<StatusTone, string>> = {
  signal: "border-border bg-card text-foreground",
  error: "border-destructive/30 bg-card text-destructive-foreground",
  warning: "border-border bg-card text-warning-foreground",
  info: "border-sky-500/30 bg-card text-sky-700 dark:text-sky-300",
  active: "border-border bg-card text-foreground",
  success: "border-border bg-card text-foreground",
  neutral: "border-border bg-muted/60 text-muted-foreground",
  role: "border-border/80 bg-muted/50 text-muted-foreground",
};

const TONE_DOT: Readonly<Record<Exclude<StatusTone, "role">, string>> = {
  signal: "bg-[var(--botvis-signal,#e54826)]",
  error: "bg-destructive",
  warning: "bg-amber-500",
  info: "bg-sky-500",
  active: "bg-foreground",
  success: "bg-emerald-600 dark:bg-emerald-500",
  neutral: "bg-muted-foreground/55",
};

function TactileStatusBadge({
  tone,
  children,
}: {
  readonly tone: StatusTone;
  readonly children: string;
}) {
  const breathing = tone === "active";
  return (
    <span
      ref={breathing ? observeVisibleAnimation : undefined}
      data-visible-animation={breathing ? "" : undefined}
      className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded border px-1.5 py-0.5 text-[11px] font-medium leading-4 ${TONE_SURFACE[tone]} ${
        breathing ? "motion-safe:animate-status-breathe" : ""
      }`}
    >
      {tone === "active" ? (
        <BreathingStatusDot
          observe={false}
          className="size-1.5"
          dotClassName="bg-sky-500"
          haloClassName="bg-sky-500/45"
        />
      ) : tone !== "role" ? (
        <span className={`size-1.5 shrink-0 rounded-full ${TONE_DOT[tone]}`} aria-hidden="true" />
      ) : null}
      <span>{children}</span>
    </span>
  );
}

const TASK_STATUS_LABEL: Readonly<Record<TaskStatus, readonly [string, string]>> = {
  needs_user: ["Needs User", "待处理"],
  approval: ["Approval", "待审批"],
  blocked: ["Blocked", "已阻塞"],
  failed: ["Failed", "失败"],
  in_progress: ["In Progress", "进行中"],
  to_verify: ["To Verify", "待验证"],
  queued: ["Queued", "排队中"],
  idea: ["Idea", "想法"],
  done: ["Done", "已完成"],
  cancelled: ["Cancelled", "已取消"],
};

const TASK_STATUS_TONE: Readonly<Record<TaskStatus, StatusTone>> = {
  needs_user: "signal",
  approval: "signal",
  blocked: "error",
  failed: "error",
  in_progress: "active",
  to_verify: "warning",
  queued: "neutral",
  idea: "neutral",
  done: "success",
  cancelled: "neutral",
};

export type TaskStatusBadgeTask = Pick<Task, "status"> & {
  readonly needsAction?: boolean | undefined;
  readonly metadata?: Task["metadata"] | undefined;
  readonly archivedAt?: Task["archivedAt"] | undefined;
};

export interface ResolvedTaskStatusBadge {
  readonly tone: StatusTone;
  readonly labelEn: string;
  readonly labelZh: string;
}

export function resolveTaskStatusBadge(
  status: TaskStatus,
  task?: TaskStatusBadgeTask | null,
): ResolvedTaskStatusBadge {
  if (task) {
    const proposal = readInboxProposal(task);
    if (proposal) {
      if (
        task.needsAction !== undefined &&
        isPendingInboxProposal({
          status: task.status,
          needsAction: task.needsAction,
          metadata: task.metadata,
          archivedAt: task.archivedAt ?? null,
        })
      ) {
        return proposal.kind === "finding"
          ? { tone: "info", labelEn: "Needs Review", labelZh: "待查看" }
          : { tone: "warning", labelEn: "Action Needed", labelZh: "待确认" };
      }
      if (proposal.resolution && status === "idea") {
        if (proposal.resolution === "acknowledged") {
          return { tone: "success", labelEn: "Acknowledged", labelZh: "已知悉" };
        }
        if (proposal.resolution === "accepted") {
          return { tone: "success", labelEn: "Accepted", labelZh: "已接受" };
        }
        return { tone: "neutral", labelEn: "Dismissed", labelZh: "已忽略" };
      }
    }
  }

  const label = TASK_STATUS_LABEL[status];
  return {
    tone: TASK_STATUS_TONE[status] ?? "neutral",
    labelEn: label ? label[0] : status,
    labelZh: label ? label[1] : status,
  };
}

export function TaskStatusBadge({
  status,
  task,
}: {
  readonly status: TaskStatus;
  readonly task?: TaskStatusBadgeTask | null | undefined;
}) {
  const locale = useBotvisLocale();
  const resolved = resolveTaskStatusBadge(status, task);
  return (
    <TactileStatusBadge tone={resolved.tone}>
      {locale === "zh" ? resolved.labelZh : resolved.labelEn}
    </TactileStatusBadge>
  );
}

const ROLE_LABELS: Readonly<Record<BotvisBotRole, readonly [string, string]>> = {
  supervisor: ["Supervisor", "总控"],
  domain: ["Domain Bot", "领域 Bot"],
  worker: ["Worker", "执行器"],
  reviewer: ["Reviewer", "审查器"],
  observer: ["Observer", "观察器"],
};

export function BotRoleBadge({
  role,
  customLabel,
}: {
  readonly role?: BotvisBotRole | undefined;
  readonly customLabel?: string | null | undefined;
}) {
  const locale = useBotvisLocale();
  const trimmedCustom = customLabel?.trim();
  if (trimmedCustom) {
    return <TactileStatusBadge tone="role">{trimmedCustom}</TactileStatusBadge>;
  }
  if (!role) return null;
  const label = ROLE_LABELS[role];
  const text = label ? (locale === "zh" ? label[1] : label[0]) : role;
  if (role === "supervisor") {
    return (
      <span className="inline-flex shrink-0 items-center whitespace-nowrap rounded border border-border bg-card px-1.5 py-0.5 text-[11px] font-medium leading-4 text-foreground">
        {text}
      </span>
    );
  }
  return <TactileStatusBadge tone="role">{text}</TactileStatusBadge>;
}

const HEALTH_LABELS: Readonly<Record<string, readonly [string, string]>> = {
  healthy: ["healthy", "健康"],
  warning: ["warning", "警告"],
  failing: ["failing", "异常"],
  unknown: ["unknown", "未知"],
};

export function HealthStatusBadge({
  status,
}: {
  readonly status: ProjectHealthStatus | undefined;
}) {
  const locale = useBotvisLocale();
  const value = status ?? "unknown";
  const tone: StatusTone =
    value === "healthy"
      ? "success"
      : value === "warning"
        ? "warning"
        : value === "failing"
          ? "error"
          : "neutral";
  const label = HEALTH_LABELS[value];
  return (
    <TactileStatusBadge tone={tone}>
      {label ? (locale === "zh" ? label[1] : label[0]) : value}
    </TactileStatusBadge>
  );
}

const PROJECT_STATUS_LABELS: Readonly<Record<string, readonly [string, string]>> = {
  active: ["active", "活跃"],
  missing: ["missing", "缺失"],
  unavailable: ["unavailable", "不可用"],
  archived: ["archived", "已归档"],
};

export function ProjectStatusBadge({ status }: { readonly status: ProjectStatus }) {
  const locale = useBotvisLocale();
  const tone: StatusTone =
    status === "active"
      ? "success"
      : status === "missing"
        ? "warning"
        : status === "unavailable"
          ? "error"
          : "neutral";
  const label = PROJECT_STATUS_LABELS[status];
  return (
    <TactileStatusBadge tone={tone}>
      {label ? (locale === "zh" ? label[1] : label[0]) : status}
    </TactileStatusBadge>
  );
}

const RISK_LABELS: Readonly<Record<string, readonly [string, string]>> = {
  critical: ["critical", "严重"],
  high: ["high", "高风险"],
  medium: ["medium", "中风险"],
  low: ["low", "低风险"],
};

export function RiskLevelBadge({ level }: { readonly level: RiskLevel }) {
  const locale = useBotvisLocale();
  const tone: StatusTone =
    level === "critical"
      ? "error"
      : level === "high"
        ? "signal"
        : level === "medium"
          ? "warning"
          : "neutral";
  const label = RISK_LABELS[level];
  return (
    <TactileStatusBadge tone={tone}>
      {label ? (locale === "zh" ? label[1] : label[0]) : level}
    </TactileStatusBadge>
  );
}

const APPROVAL_LABELS: Readonly<Record<string, readonly [string, string]>> = {
  approved: ["approved", "已批准"],
  rejected: ["rejected", "已拒绝"],
  pending: ["pending", "待审批"],
  expired: ["expired", "已过期"],
};

export function ApprovalStatusBadge({ status }: { readonly status: ApprovalDecision }) {
  const locale = useBotvisLocale();
  const tone: StatusTone =
    status === "approved"
      ? "success"
      : status === "rejected"
        ? "error"
        : status === "pending"
          ? "signal"
          : "neutral";
  const label = APPROVAL_LABELS[status];
  return (
    <TactileStatusBadge tone={tone}>
      {label ? (locale === "zh" ? label[1] : label[0]) : status}
    </TactileStatusBadge>
  );
}

const RUN_STATUS_LABELS: Readonly<Record<string, readonly [string, string]>> = {
  running: ["running", "处理中"],
  checkpointing: ["checkpointing", "保存检查点"],
  handoff: ["handoff", "交接中"],
  completed: ["completed", "已完成"],
  failed: ["failed", "失败"],
  paused: ["paused", "已暂停"],
  queued: ["queued", "排队中"],
  cancelled: ["cancelled", "已取消"],
};

export function RunStatusBadge({ status }: { readonly status: RunStatus }) {
  const locale = useBotvisLocale();
  const tone: StatusTone =
    status === "running" || status === "checkpointing" || status === "handoff"
      ? "active"
      : status === "completed"
        ? "success"
        : status === "failed"
          ? "error"
          : status === "paused"
            ? "warning"
            : "neutral";
  const label = RUN_STATUS_LABELS[status];
  return (
    <TactileStatusBadge tone={tone}>
      {label ? (locale === "zh" ? label[1] : label[0]) : status}
    </TactileStatusBadge>
  );
}

const ACCOUNT_HEALTH_LABELS: Readonly<Record<string, readonly [string, string]>> = {
  healthy: ["healthy", "健康"],
  degraded: ["degraded", "降级"],
  expired: ["expired", "已过期"],
  unknown: ["unknown", "未知"],
};

export function AccountHealthBadge({ health }: { readonly health: AgentAccountHealth }) {
  const locale = useBotvisLocale();
  const tone: StatusTone =
    health === "healthy"
      ? "success"
      : health === "degraded"
        ? "warning"
        : health === "expired"
          ? "error"
          : "neutral";
  const label = ACCOUNT_HEALTH_LABELS[health];
  return (
    <TactileStatusBadge tone={tone}>
      {label ? (locale === "zh" ? label[1] : label[0]) : health}
    </TactileStatusBadge>
  );
}

const OCCURRENCE_LABELS: Readonly<Record<string, readonly [string, string]>> = {
  completed: ["completed", "已完成"],
  running: ["running", "处理中"],
  failed: ["failed", "失败"],
  pending: ["pending", "等待中"],
  skipped: ["skipped", "已跳过"],
};

export function OccurrenceStatusBadge({ status }: { readonly status: ScheduleOccurrenceStatus }) {
  const locale = useBotvisLocale();
  const tone: StatusTone =
    status === "completed"
      ? "success"
      : status === "running"
        ? "active"
        : status === "failed"
          ? "error"
          : status === "pending"
            ? "warning"
            : "neutral";
  const label = OCCURRENCE_LABELS[status];
  return (
    <TactileStatusBadge tone={tone}>
      {label ? (locale === "zh" ? label[1] : label[0]) : status}
    </TactileStatusBadge>
  );
}
