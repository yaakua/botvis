import { FileCode2Icon, ServerIcon, XIcon } from "lucide-react";

import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { useBotvisText } from "../i18n.ts";

export interface BotSystemOnboardingCardProps {
  readonly onSelectManagedSystem: () => void;
  readonly onSelectOneOffScript: () => void;
  readonly onClose?: (() => void) | undefined;
  readonly layout?: "grid" | "stack" | undefined;
  readonly submitMode?: "send" | "prefill" | undefined;
}

type Translator = (en: string, zh: string) => string;

export function buildManagedSystemOnboardingPrompt(t: Translator): string {
  return t(
    "I want to build a Botvis Managed System (Golden Stack, botvis_app_create). Please use an interactive form (botvis_ask_form) to ask me about the system name, core use case, and key modules.",
    "我想搭建一个「Botvis 托管业务系统（黄金栈，botvis_app_create）」。请用交互表单（botvis_ask_form）向我提问，帮我确认系统名称、核心业务场景和主要功能模块。",
  );
}

export function buildOneOffScriptOnboardingPrompt(t: Translator): string {
  return t(
    "I want to build a one-off script / lightweight prototype (no managed hosting or cross-Bot MCP needed). Please use an interactive form (botvis_ask_form) to ask me about my goal, inputs/outputs, and how I want to run it.",
    "我想做一个「一次性脚本 / 轻量原型」（无需后台托管与跨 Bot MCP）。请用交互表单（botvis_ask_form）向我提问，帮我明确目标、输入输出和运行方式。",
  );
}

/**
 * Novice 2-in-1 onboarding card:
 * Guides everyday users to pick between a full Botvis Managed System (Golden Stack, recommended)
 * vs a lightweight one-off script/prototype.
 */
export function BotSystemOnboardingCard({
  onSelectManagedSystem,
  onSelectOneOffScript,
  onClose,
  layout = "grid",
  submitMode = "send",
}: BotSystemOnboardingCardProps) {
  const t = useBotvisText();

  return (
    <div
      className="w-full space-y-2.5 rounded-xl border border-primary/35 bg-card p-3.5 text-left text-xs shadow-xs"
      data-botvis-system-onboarding-card=""
    >
      <div className="flex items-start justify-between gap-2">
        <div>
          <div className="font-semibold text-foreground">
            {t("How would you like to build this?", "选择搭建方式（2 选 1）")}
          </div>
          <p className="mt-0.5 text-[11px] text-muted-foreground">
            {submitMode === "prefill"
              ? t(
                  "Pick an option to prefill the composer: send it and the AI will guide you through the details with an interactive form.",
                  "点击任一方案后填入输入框，发送即可由 AI 通过交互表单向你逐步确认需求细节。",
                )
              : t(
                  "Pick an option to send right away: the AI will guide you through the details with an interactive form.",
                  "点击任一方案后立即发给 AI，由 AI 通过交互表单向你逐步确认需求细节。",
                )}
          </p>
        </div>
        {onClose ? (
          <Button
            type="button"
            size="icon-xs"
            variant="ghost"
            aria-label={t("Close", "关闭")}
            onClick={onClose}
          >
            <XIcon className="size-3.5" />
          </Button>
        ) : null}
      </div>

      <div className={`grid gap-2 ${layout === "stack" ? "grid-cols-1" : "sm:grid-cols-2"}`}>
        <button
          type="button"
          onClick={onSelectManagedSystem}
          data-botvis-onboarding-choice="managed-system"
          className="flex cursor-pointer flex-col items-start gap-1.5 rounded-lg border border-primary/45 bg-primary/6 p-3 text-left transition-colors hover:border-primary hover:bg-primary/10"
        >
          <div className="flex items-center gap-1.5 font-semibold text-foreground">
            <ServerIcon className="size-3.5 text-primary" />
            <span>{t("Botvis Managed System", "Botvis 托管业务系统")}</span>
            <Badge variant="default" size="sm">
              {t("Recommended", "推荐")}
            </Badge>
          </div>
          <p className="text-[11px] leading-relaxed text-muted-foreground">
            {t(
              "Golden Stack with isolated DB schema, embedded UI, cross-Bot /mcp tools, repo/ vs releases/current/ isolation & one-click release/rollback.",
              "黄金栈底盘：独立隔离数据库与自动备份、同源内嵌管理界面、全工作区跨 Bot /mcp 调用、源码与线上物理隔离并支持一键发布与回滚。",
            )}
          </p>
        </button>

        <button
          type="button"
          onClick={onSelectOneOffScript}
          data-botvis-onboarding-choice="one-off-script"
          className="flex cursor-pointer flex-col items-start gap-1.5 rounded-lg border border-border bg-background/70 p-3 text-left transition-colors hover:border-foreground/30 hover:bg-muted/40"
        >
          <div className="flex items-center gap-1.5 font-semibold text-foreground">
            <FileCode2Icon className="size-3.5 text-muted-foreground" />
            <span>{t("One-Off Script / Prototype", "一次性脚本 / 轻量原型")}</span>
          </div>
          <p className="text-[11px] leading-relaxed text-muted-foreground">
            {t(
              "Generate a temporary script or single-use HTML page directly in chat without background hosting or cross-Bot MCP registration.",
              "仅在当前对话生成单次脚本或临时页面，不常驻后台运行，不分配独立数据库，也不注册跨 Bot MCP 工具。",
            )}
          </p>
        </button>
      </div>
    </div>
  );
}
