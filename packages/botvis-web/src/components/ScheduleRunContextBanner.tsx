import { useCallback, useState } from "react";
import type { Schedule, ScheduleOccurrence } from "@botvis/contracts";
import {
  AlertCircleIcon,
  CalendarClockIcon,
  FileTextIcon,
  Loader2Icon,
  PlayIcon,
  SlidersHorizontalIcon,
} from "lucide-react";

import { Button } from "~/components/ui/button";

import type { TaskDetailResponse } from "../api.ts";
import {
  bumpBotvisEventVersion,
  openBotvisScheduleDrawer,
  openBotvisTaskDrawer,
  useBotvisApi,
  useBotvisRefreshEffect,
} from "../context/BotvisContext.tsx";
import { localizeBotvisError, useBotvisLocale, useBotvisText } from "../i18n.ts";
import { formatShortTimestamp } from "../sorting.ts";
import {
  extractRootTaskIdFromScheduleConversationId,
  formatRunDuration,
} from "./BotvisTasksSidebarSection.logic.ts";
import { OccurrenceStatusBadge } from "./StatusBadges.tsx";

export interface ScheduleRunContextBannerProps {
  readonly conversationId: string;
  readonly botName?: string | null | undefined;
}

export function ScheduleRunContextBanner({
  conversationId,
  botName,
}: ScheduleRunContextBannerProps) {
  const api = useBotvisApi();
  const locale = useBotvisLocale();
  const t = useBotvisText();
  const rawSuffix = extractRootTaskIdFromScheduleConversationId(conversationId);
  const occurrenceIdFromConv = rawSuffix?.startsWith("occ_") ? rawSuffix.slice(4) : null;
  const rootTaskId = occurrenceIdFromConv ? null : rawSuffix;

  const [detail, setDetail] = useState<TaskDetailResponse | null>(null);
  const [schedule, setSchedule] = useState<Schedule | null>(null);
  const [occurrence, setOccurrence] = useState<ScheduleOccurrence | null>(null);
  const [triggering, setTriggering] = useState(false);

  const loadRunContext = useCallback(async () => {
    if (!rootTaskId && !occurrenceIdFromConv) {
      setDetail(null);
      setSchedule(null);
      setOccurrence(null);
      return;
    }
    try {
      if (occurrenceIdFromConv) {
        setDetail(null);
        const [allSchedules, allOccs] = await Promise.all([
          api.listSchedules().catch(() => [] as Schedule[]),
          api.listAllScheduleOccurrences({ limit: 400 }).catch(() => [] as ScheduleOccurrence[]),
        ]);
        const matchedOcc = allOccs.find((occ) => occ.id === occurrenceIdFromConv) ?? null;
        setOccurrence(matchedOcc);
        setSchedule(
          matchedOcc
            ? (allSchedules.find((item) => item.id === matchedOcc.scheduleId) ?? null)
            : null,
        );
        return;
      }

      const taskDetail = await api.getTaskDetail(rootTaskId!);
      setDetail(taskDetail);
      const scheduleId = taskDetail.task.scheduleId;
      if (!scheduleId) {
        setSchedule(null);
        setOccurrence(null);
        return;
      }
      const [allSchedules, occList] = await Promise.all([
        api.listSchedules().catch(() => [] as Schedule[]),
        api.listScheduleOccurrences(scheduleId).catch(() => [] as ScheduleOccurrence[]),
      ]);
      setSchedule(allSchedules.find((item) => item.id === scheduleId) ?? null);
      const matchedOcc =
        occList.find((occ) => occ.id === taskDetail.task.occurrenceId) ??
        occList.find((occ) => occ.rootTaskId === rootTaskId) ??
        null;
      setOccurrence(matchedOcc);
    } catch {
      // Keep banner hidden if task metadata is unavailable.
    }
  }, [api, occurrenceIdFromConv, rootTaskId]);

  useBotvisRefreshEffect(loadRunContext);

  if ((!rootTaskId && !occurrenceIdFromConv) || (!detail && !schedule && !occurrence)) {
    return null;
  }

  const effectiveStatus =
    occurrence?.status ??
    (detail?.task.status === "done"
      ? "completed"
      : detail?.task.status === "failed"
        ? "failed"
        : detail?.task.status === "cancelled"
          ? "skipped"
          : detail?.task.status === "queued"
            ? "pending"
            : "running");

  const rawErrorMessage =
    occurrence?.error?.trim() ||
    (typeof detail?.task.metadata?.error === "string" ? detail.task.metadata.error.trim() : "") ||
    null;
  const errorMessage = localizeBotvisError(rawErrorMessage, locale);

  const scheduleName =
    schedule?.name ??
    detail?.task.title.replace(/^\[Schedule\]\s*/i, "") ??
    t("Scheduled Run", "定时任务执行");
  const scheduledAt = occurrence?.scheduledAt ?? detail?.task.createdAt ?? null;
  const duration = formatRunDuration(
    occurrence?.startedAt ?? detail?.task.createdAt,
    occurrence?.completedAt ??
      (effectiveStatus === "completed" || effectiveStatus === "failed"
        ? detail?.task.updatedAt
        : null),
  );

  const handleTriggerAgain = async () => {
    if (!schedule || triggering) return;
    setTriggering(true);
    try {
      const retryOccurrenceId = occurrence?.id ?? occurrenceIdFromConv ?? undefined;
      await api.triggerSchedule(schedule.id, {
        ...(retryOccurrenceId ? { occurrenceId: retryOccurrenceId } : {}),
        conversationId,
      });
      await loadRunContext();
      bumpBotvisEventVersion();
    } finally {
      setTriggering(false);
    }
  };

  return (
    <div
      data-testid="schedule-run-context-banner"
      className="shrink-0 border-b border-border/75 bg-muted/35 px-4 py-2 text-xs"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <OccurrenceStatusBadge status={effectiveStatus} />
          <span className="inline-flex min-w-0 items-center gap-1.5 font-medium text-foreground">
            <CalendarClockIcon className="size-3.5 shrink-0 text-muted-foreground" />
            <span className="truncate">{scheduleName}</span>
          </span>
          {schedule?.cron ? (
            <span className="rounded bg-background/80 px-1.5 py-0.5 font-mono text-[10.5px] text-muted-foreground ring-1 ring-border/70">
              {schedule.cron}
            </span>
          ) : null}
          {botName ? (
            <span className="text-[11px] text-muted-foreground">
              {t(`Bot: ${botName}`, `归属 Bot：${botName}`)}
            </span>
          ) : null}
          {scheduledAt ? (
            <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
              {formatShortTimestamp(scheduledAt)}
              {duration ? ` · ${duration}` : ""}
            </span>
          ) : null}
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {schedule ? (
            <>
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={triggering}
                onClick={() => void handleTriggerAgain()}
              >
                {triggering ? (
                  <Loader2Icon className="size-3 animate-spin" />
                ) : (
                  <PlayIcon className="size-3" />
                )}
                <span>{t("Run Again", "再次执行")}</span>
              </Button>
              <Button
                type="button"
                size="xs"
                variant="ghost"
                onClick={() => openBotvisScheduleDrawer(schedule.id)}
              >
                <SlidersHorizontalIcon className="size-3" />
                <span>{t("Schedule", "所属定时器")}</span>
              </Button>
            </>
          ) : null}
          {rootTaskId ? (
            <Button
              type="button"
              size="xs"
              variant="ghost"
              onClick={() => openBotvisTaskDrawer(rootTaskId)}
            >
              <FileTextIcon className="size-3" />
              <span>{t("Task", "任务详情")}</span>
            </Button>
          ) : null}
        </div>
      </div>

      {errorMessage ? (
        <div className="mt-1.5 flex items-start gap-1.5 rounded-md border border-[#E54826]/25 bg-[#E54826]/8 px-2.5 py-1.5 text-[11.5px] leading-snug text-[#D9381E] dark:text-[#FF785A]">
          <AlertCircleIcon className="mt-0.5 size-3.5 shrink-0" />
          <span className="break-words">{errorMessage}</span>
        </div>
      ) : null}
    </div>
  );
}
