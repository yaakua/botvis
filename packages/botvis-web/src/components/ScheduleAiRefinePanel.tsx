import { useRef, useState } from "react";
import {
  ArrowUpIcon,
  CheckIcon,
  Loader2Icon,
  PencilIcon,
  RotateCcwIcon,
  SparklesIcon,
  XIcon,
} from "lucide-react";

import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Textarea } from "~/components/ui/textarea";

import type { ScheduleAiRefinePatch } from "../api.ts";
import { useBotvisApi } from "../context/BotvisContext.tsx";
import { useBotvisLocale, useBotvisText } from "../i18n.ts";
import { hasAiRefinePatchChanges } from "../views/botvisSchedules.logic.ts";

interface AiRefineMessage {
  readonly id: string;
  readonly role: "user" | "assistant";
  readonly content: string;
  readonly summary?: string | null | undefined;
  readonly patch?: ScheduleAiRefinePatch | undefined;
  readonly modelLabel?: string | null | undefined;
  readonly applied?: boolean | undefined;
}

export interface ScheduleAiRefinePanelProps {
  readonly kind: "botvis" | "host";
  readonly scheduleId?: string | undefined;
  readonly botId?: string | undefined;
  readonly draft: {
    readonly name?: string | undefined;
    readonly cron?: string | undefined;
    readonly timezone?: string | undefined;
    readonly promptTemplate?: string | undefined;
    readonly enabled?: boolean | undefined;
    readonly projectScopeMode?: string | undefined;
    readonly concurrencyPolicy?: string | undefined;
    readonly misfirePolicy?: string | undefined;
  };
  readonly saving?: boolean | undefined;
  readonly onApplyAndSave: (patch: ScheduleAiRefinePatch) => Promise<void>;
  readonly onLoadIntoEditor: (patch: ScheduleAiRefinePatch) => void;
  readonly onClose: () => void;
}

export function ScheduleAiRefinePanel({
  kind,
  scheduleId,
  botId,
  draft,
  saving = false,
  onApplyAndSave,
  onLoadIntoEditor,
  onClose,
}: ScheduleAiRefinePanelProps) {
  const api = useBotvisApi();
  const t = useBotvisText();
  const locale = useBotvisLocale();

  const [messages, setMessages] = useState<AiRefineMessage[]>([]);
  const msgSeqRef = useRef(0);
  const [inputText, setInputText] = useState("");
  const [thinking, setThinking] = useState(false);
  const [applyingMsgId, setApplyingMsgId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const quickPrompts =
    kind === "botvis"
      ? [
          t("Change to weekdays at 09:00", "改为工作日早 9 点执行"),
          t("Tighten steps and highlight key metrics", "精简步骤并突出关键指标"),
          t("Add anomaly alert & failure summary", "补充异常告警与失败汇报要求"),
        ]
      : [
          t("Tighten execution steps", "精简执行步骤"),
          t("Add structured output summary", "补充结构化汇报格式"),
          t("Add error handling guardrails", "增加异常处理约束"),
        ];

  const handleSend = async (rawInstruction?: string) => {
    const instruction = (rawInstruction ?? inputText).trim();
    if (!instruction || thinking) return;

    msgSeqRef.current += 1;
    const userMsg: AiRefineMessage = {
      id: `user-${msgSeqRef.current}`,
      role: "user",
      content: instruction,
    };
    const history = messages.map((m) => ({ role: m.role, content: m.content }));
    setMessages((prev) => [...prev, userMsg]);
    if (!rawInstruction) setInputText("");
    setThinking(true);
    setError(null);

    try {
      const res = await api.refineScheduleWithAi({
        kind,
        scheduleId,
        botId,
        instruction,
        draft,
        history,
        locale,
      });
      msgSeqRef.current += 1;
      const assistantMsg: AiRefineMessage = {
        id: `assistant-${msgSeqRef.current}`,
        role: "assistant",
        content: res.reply,
        summary: res.summary,
        patch: res.patch,
        modelLabel: res.modelLabel,
      };
      setMessages((prev) => [...prev, assistantMsg]);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : t("AI schedule refinement failed", "AI 调整任务失败，请重试"),
      );
    } finally {
      setThinking(false);
    }
  };

  const handleApplyMessage = async (msg: AiRefineMessage) => {
    if (!msg.patch || !hasAiRefinePatchChanges(msg.patch)) return;
    setApplyingMsgId(msg.id);
    setError(null);
    try {
      await onApplyAndSave(msg.patch);
      setMessages((prev) =>
        prev.map((item) => (item.id === msg.id ? { ...item, applied: true } : item)),
      );
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : t("Failed to save schedule changes", "保存定时任务修改失败"),
      );
    } finally {
      setApplyingMsgId(null);
    }
  };

  return (
    <div
      className="space-y-3 rounded-lg border border-primary/30 bg-card/60 p-3.5 text-xs"
      data-botvis-schedule-ai-refine=""
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 font-medium text-foreground">
          <SparklesIcon className="size-3.5 text-primary" />
          <span>{t("AI Schedule Assistant", "AI 对话调整任务")}</span>
        </div>
        <div className="flex items-center gap-1">
          {messages.length > 0 ? (
            <Button
              type="button"
              size="xs"
              variant="ghost"
              disabled={thinking}
              onClick={() => {
                setMessages([]);
                setError(null);
              }}
            >
              <RotateCcwIcon className="size-3" />
              {t("Clear", "清空")}
            </Button>
          ) : null}
          <Button
            type="button"
            size="icon-xs"
            variant="ghost"
            aria-label={t("Close AI assistant", "关闭 AI 对话调整")}
            onClick={onClose}
          >
            <XIcon className="size-3.5" />
          </Button>
        </div>
      </div>

      {messages.length === 0 ? (
        <div className="space-y-2">
          <p className="text-[11px] leading-relaxed text-muted-foreground">
            {t(
              "Describe how you want to modify this schedule (timing, steps, output format, constraints). AI will generate a reviewable patch you can save or fine-tune.",
              "直接用自然语言说明你想如何调整该定时任务（执行时间、步骤、汇报格式或约束条件），AI 会生成可预览的修改方案，支持一键保存或填入表单微调。",
            )}
          </p>
          <div className="flex flex-wrap gap-1.5">
            {quickPrompts.map((chip) => (
              <Button
                key={chip}
                type="button"
                size="xs"
                variant="outline"
                disabled={thinking}
                onClick={() => void handleSend(chip)}
              >
                {chip}
              </Button>
            ))}
          </div>
        </div>
      ) : (
        <div className="max-h-72 space-y-2.5 overflow-y-auto pr-1">
          {messages.map((msg) => {
            const hasChanges = Boolean(msg.patch && hasAiRefinePatchChanges(msg.patch));
            return (
              <div
                key={msg.id}
                className={
                  msg.role === "user"
                    ? "ml-8 rounded-lg border border-border bg-muted/60 px-3 py-2 text-foreground"
                    : "mr-4 space-y-2 rounded-lg border border-border bg-background px-3 py-2.5 text-foreground"
                }
              >
                <div className="flex items-center justify-between gap-2 text-[10.5px] text-muted-foreground">
                  <span className="font-medium">
                    {msg.role === "user" ? t("You", "你") : t("AI Assistant", "AI 助手")}
                  </span>
                  {msg.modelLabel ? <span className="font-mono">{msg.modelLabel}</span> : null}
                </div>

                <p className="whitespace-pre-wrap leading-relaxed">{msg.content}</p>

                {hasChanges && msg.patch ? (
                  <div className="space-y-2 rounded-md border border-border/80 bg-card p-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-1.5">
                      <span className="text-[11px] font-medium text-foreground">
                        {msg.summary ?? t("Proposed changes", "建议修改内容")}
                      </span>
                      {msg.applied ? (
                        <Badge size="sm" variant="success">
                          <CheckIcon className="size-3" />
                          {t("Saved", "已保存")}
                        </Badge>
                      ) : null}
                    </div>

                    <div className="space-y-1 font-mono text-[11px] text-muted-foreground">
                      {msg.patch.name !== undefined ? (
                        <div>
                          <span className="text-foreground/75">{t("Name:", "名称:")}</span>{" "}
                          <span className="text-foreground">{msg.patch.name}</span>
                        </div>
                      ) : null}
                      {msg.patch.cron !== undefined ? (
                        <div>
                          <span className="text-foreground/75">Cron:</span>{" "}
                          <span className="text-foreground">{msg.patch.cron}</span>
                        </div>
                      ) : null}
                      {msg.patch.timezone !== undefined ? (
                        <div>
                          <span className="text-foreground/75">{t("Timezone:", "时区:")}</span>{" "}
                          <span className="text-foreground">{msg.patch.timezone}</span>
                        </div>
                      ) : null}
                      {msg.patch.enabled !== undefined ? (
                        <div>
                          <span className="text-foreground/75">{t("Status:", "状态:")}</span>{" "}
                          <span className="text-foreground">
                            {msg.patch.enabled ? t("Enabled", "启用") : t("Paused", "暂停")}
                          </span>
                        </div>
                      ) : null}
                      {msg.patch.promptTemplate !== undefined ? (
                        <div className="space-y-0.5 pt-0.5">
                          <div className="text-foreground/75">{t("Prompt:", "指令模板:")}</div>
                          <div className="max-h-36 overflow-y-auto whitespace-pre-wrap rounded border border-border/70 bg-background px-2.5 py-1.5 font-sans text-[11.5px] leading-relaxed text-foreground">
                            {msg.patch.promptTemplate}
                          </div>
                        </div>
                      ) : null}
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5 pt-1">
                      <Button
                        type="button"
                        size="xs"
                        variant="default"
                        disabled={saving || applyingMsgId !== null}
                        onClick={() => void handleApplyMessage(msg)}
                      >
                        <CheckIcon className="size-3" />
                        {applyingMsgId === msg.id
                          ? t("Saving...", "保存中...")
                          : msg.applied
                            ? t("Apply Again", "重新保存")
                            : t("Apply & Save", "直接保存修改")}
                      </Button>
                      <Button
                        type="button"
                        size="xs"
                        variant="outline"
                        disabled={saving || applyingMsgId !== null}
                        onClick={() => {
                          if (msg.patch) onLoadIntoEditor(msg.patch);
                        }}
                      >
                        <PencilIcon className="size-3" />
                        {t("Load into Editor", "填入表单微调")}
                      </Button>
                    </div>
                  </div>
                ) : null}
              </div>
            );
          })}

          {thinking ? (
            <div className="mr-4 flex items-center gap-2 rounded-lg border border-border bg-background px-3 py-2 text-muted-foreground">
              <Loader2Icon className="size-3.5 animate-spin text-primary" />
              <span>{t("AI is refining this schedule...", "AI 正在分析并生成调整方案...")}</span>
            </div>
          ) : null}
        </div>
      )}

      {error ? (
        <div className="rounded-md border border-destructive/30 bg-destructive/8 px-2.5 py-1.5 text-[11px] text-destructive-foreground">
          {error}
        </div>
      ) : null}

      <form
        onSubmit={(e) => {
          e.preventDefault();
          void handleSend();
        }}
        className="flex items-end gap-2"
      >
        <div className="min-w-0 flex-1">
          <Textarea
            rows={2}
            value={inputText}
            disabled={thinking}
            onChange={(e) => setInputText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                void handleSend();
              }
            }}
            placeholder={t(
              "Tell AI how to adjust this schedule (Enter to send, Shift+Enter for newline)...",
              "告诉 AI 如何调整这个定时任务（如：改成每天 21:30、删掉某步骤、增加竞品对比）...",
            )}
          />
        </div>
        <Button
          type="submit"
          size="icon-sm"
          aria-label={t("Send to AI", "发送给 AI")}
          disabled={thinking || !inputText.trim()}
        >
          {thinking ? (
            <Loader2Icon className="size-3.5 animate-spin" />
          ) : (
            <ArrowUpIcon className="size-3.5" />
          )}
        </Button>
      </form>
    </div>
  );
}
