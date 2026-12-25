import { useEffect, useMemo, useState } from "react";
import type { AgentAccount, HandoffRecord, PermissionMode } from "@botvis/contracts";
import { useGT, useMessages } from "gt-react";

import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
import { Input } from "~/components/ui/input";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/components/ui/select";
import { Textarea } from "~/components/ui/textarea";

import type { BotvisProviderInfo } from "../api.ts";
import {
  bumpBotvisEventVersion,
  closeBotvisHandoffModal,
  type BotvisHandoffModalTarget,
  useBotvisApi,
  useBotvisStore,
} from "../context/BotvisContext.tsx";
import { useBotvisText } from "../i18n.ts";
import { BOT_PERMISSION_MODES, getBotPermissionModeMeta } from "../permissionMode.ts";
import { ChatGptDotForwardSection } from "./ChatGptDotSettings.tsx";

const AUTO_ACCOUNT_SENTINEL = "__auto__";

const FALLBACK_PROVIDERS: ReadonlyArray<BotvisProviderInfo> = [
  {
    id: "claude",
    name: "Claude Code",
    available: true,
    models: ["claude-sonnet-4", "claude-opus-4"],
  },
  { id: "codex", name: "Codex", available: true, models: ["gpt-5.2-codex", "gpt-5.1-codex"] },
  { id: "opencode", name: "OpenCode", available: true, models: ["opencode-default"] },
  { id: "cursor", name: "Cursor", available: true, models: ["cursor-agent"] },
];

function HandoffModalForm({ target }: { readonly target: BotvisHandoffModalTarget }) {
  const api = useBotvisApi();
  const t = useBotvisText();
  const gt = useGT();
  const m = useMessages();
  const [providers, setProviders] = useState<BotvisProviderInfo[]>(() => [...FALLBACK_PROVIDERS]);
  const [accounts, setAccounts] = useState<AgentAccount[]>([]);
  const [targetProvider, setTargetProvider] = useState("codex");
  const [targetAccountId, setTargetAccountId] = useState("");
  const [targetModel, setTargetModel] = useState("gpt-5.2-codex");
  const [permissionMode, setPermissionMode] = useState<PermissionMode>("full");
  const [reason, setReason] = useState(() =>
    t(
      "Switch agent/provider while preserving task and worktree context",
      "切换执行器/模型，同时保留任务与 worktree 上下文",
    ),
  );
  const [nextActionsText, setNextActionsText] = useState(() =>
    target.defaultGoal ? `${t("Continue", "继续")}: ${target.defaultGoal}` : "",
  );
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<HandoffRecord | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads provider and broker account choices once per modal open; never resets result on SSE events
  useEffect(() => {
    let active = true;
    void Promise.all([
      api.listProviders().catch(() => [] as BotvisProviderInfo[]),
      api.listAccounts().catch(() => [] as AgentAccount[]),
    ]).then(([provList, accList]) => {
      if (!active) return;
      const effectiveProviders = provList.length > 0 ? provList : [...FALLBACK_PROVIDERS];
      setProviders(effectiveProviders);
      setAccounts(accList);
      const preferred = effectiveProviders.find((p) => p.id === "codex") ?? effectiveProviders[0];
      if (preferred) {
        setTargetProvider(preferred.id);
        setTargetModel(preferred.models[0] ?? "");
      }
    });
    return () => {
      active = false;
    };
  }, [api]);

  const matchingAccounts = useMemo(
    () => accounts.filter((account) => account.provider === targetProvider && account.enabled),
    [accounts, targetProvider],
  );

  const selectedProvider = useMemo(
    () => providers.find((provider) => provider.id === targetProvider) ?? null,
    [providers, targetProvider],
  );

  const effectiveAccountId = matchingAccounts.some((account) => account.id === targetAccountId)
    ? targetAccountId
    : (matchingAccounts[0]?.id ?? "");

  const providerItems = useMemo(
    () =>
      providers.map((provider) => ({
        value: provider.id,
        label: `${provider.name} (${provider.id})`,
      })),
    [providers],
  );

  const accountItems = useMemo(
    () => [
      {
        value: AUTO_ACCOUNT_SENTINEL,
        label: t("Auto-select healthiest account", "自动选择最健康账号"),
      },
      ...matchingAccounts.map((account) => ({
        value: account.id,
        label: `${account.displayName} (${account.health})`,
      })),
    ],
    [matchingAccounts, t],
  );

  const selectedPermissionMeta = getBotPermissionModeMeta(permissionMode);
  const SelectedPermissionIcon = selectedPermissionMeta?.icon;

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      const nextActions = nextActionsText
        .split("\n")
        .map((line) => line.trim())
        .filter((line) => line.length > 0);
      const handoff = await api.createTaskHandoff(target.taskId, {
        sourceRunId: target.sourceRunId ?? null,
        targetProvider,
        targetAccountId: effectiveAccountId || null,
        targetModel: targetModel.trim() || selectedProvider?.models[0] || null,
        reason: reason.trim() || t("Manual cross-provider handoff", "手动跨 Provider 交接"),
        goal: target.defaultGoal,
        nextActions,
        permissionMode,
      });
      setResult(handoff);
      bumpBotvisEventVersion();
    } catch (err) {
      setError(err instanceof Error ? err.message : t("Failed to create handoff", "创建交接失败"));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <form onSubmit={(e) => void handleSubmit(e)}>
      <DialogPanel className="space-y-4">
        {error ? (
          <div className="rounded-lg border border-destructive/30 bg-destructive/8 px-3 py-2 text-xs text-destructive-foreground">
            {error}
          </div>
        ) : null}

        {result ? (
          <div className="space-y-1.5 workspace-card p-3 text-xs">
            <div className="flex items-center justify-between gap-2">
              <span className="flex items-center gap-2 font-semibold text-foreground">
                <span className="inline-block size-1.5 rounded-full bg-success" />
                {t("Handoff Created", "交接已创建")}
              </span>
              <Badge size="sm" variant="success">
                {result.status}
              </Badge>
            </div>
            <div className="font-mono text-[11px] text-muted-foreground">
              id={result.id} · source={result.sourceRunId}
              {result.targetRunId ? ` -> target=${result.targetRunId}` : ""}
            </div>
          </div>
        ) : null}

        {/* Source Context Metadata Strip */}
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 workspace-card px-3 py-2 font-mono text-[11px] text-muted-foreground">
          <span>
            {t("task", "任务")}={target.taskId}
          </span>
          {target.sourceRunId ? (
            <span>
              · {t("sourceRun", "源运行")}={target.sourceRunId}
            </span>
          ) : null}
          {target.conversationId ? (
            <span>
              · {t("conv", "会话")}={target.conversationId}
            </span>
          ) : null}
        </div>

        {/* Target Runtime */}
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1 text-xs">
            <span className="block font-medium text-foreground">
              {t("Target Provider", "目标 Provider")}
            </span>
            <Select
              value={targetProvider}
              onValueChange={(nextId) => {
                if (!nextId) return;
                setTargetProvider(nextId);
                const nextProv = providers.find((p) => p.id === nextId);
                if (nextProv?.models[0]) setTargetModel(nextProv.models[0]);
              }}
              items={providerItems}
            >
              <SelectTrigger size="sm" aria-label={t("Target Provider", "目标 Provider")}>
                <SelectValue />
              </SelectTrigger>
              <SelectPopup align="start" alignItemWithTrigger={false}>
                {providerItems.map((item) => (
                  <SelectItem key={item.value} value={item.value}>
                    {item.label}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          </div>

          <div className="space-y-1 text-xs">
            <span className="block font-medium text-foreground">
              {t("Target Account (Broker)", "目标账号（代理池）")}
            </span>
            <Select
              value={effectiveAccountId || AUTO_ACCOUNT_SENTINEL}
              onValueChange={(value) =>
                setTargetAccountId(!value || value === AUTO_ACCOUNT_SENTINEL ? "" : value)
              }
              items={accountItems}
            >
              <SelectTrigger size="sm" aria-label={t("Target Account", "目标账号")}>
                <SelectValue />
              </SelectTrigger>
              <SelectPopup align="start" alignItemWithTrigger={false}>
                {accountItems.map((item) => (
                  <SelectItem key={item.value} value={item.value}>
                    {item.label}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          </div>
        </div>

        <div className="grid gap-3 sm:grid-cols-2">
          <label className="space-y-1 text-xs">
            <span className="font-medium text-foreground">{t("Target Model", "目标模型")}</span>
            <Input
              size="sm"
              font="mono"
              value={targetModel}
              onChange={(e) => setTargetModel(e.target.value)}
              placeholder={selectedProvider?.models[0] ?? "gpt-5.2-codex"}
            />
          </label>

          <div className="space-y-1 text-xs">
            <span className="block font-medium text-foreground">{gt("Permission mode")}</span>
            <Select
              value={permissionMode}
              onValueChange={(value) => {
                if (value) setPermissionMode(value as PermissionMode);
              }}
            >
              <SelectTrigger size="sm" aria-label={gt("Permission mode")}>
                {SelectedPermissionIcon ? (
                  <SelectedPermissionIcon className="size-3.5 shrink-0 text-muted-foreground" />
                ) : null}
                <SelectValue>
                  {selectedPermissionMeta ? m(selectedPermissionMeta.label) : permissionMode}
                </SelectValue>
              </SelectTrigger>
              <SelectPopup align="start" alignItemWithTrigger={false}>
                {BOT_PERMISSION_MODES.map((item) => {
                  const Icon = item.icon;
                  return (
                    <SelectItem key={item.value} value={item.value} className="min-w-64">
                      <div className="grid gap-0.5">
                        <span className="inline-flex items-center gap-1.5 font-medium">
                          <Icon className="size-3.5 shrink-0 text-muted-foreground" />
                          {m(item.label)}
                        </span>
                        <span className="text-xs leading-4 text-muted-foreground">
                          {m(item.description)}
                        </span>
                      </div>
                    </SelectItem>
                  );
                })}
              </SelectPopup>
            </Select>
          </div>
        </div>

        {/* Handoff Details */}
        <div className="space-y-3 border-t border-border pt-3">
          <label className="block space-y-1 text-xs">
            <span className="font-medium text-foreground">{t("Handoff Reason", "交接原因")}</span>
            <Input
              size="sm"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder={t(
                "Quota exhausted, specialist review, or provider failover",
                "配额耗尽、专项审查或 Provider 故障切换",
              )}
            />
          </label>

          <label className="block space-y-1 text-xs">
            <span className="font-medium text-foreground">
              {t(
                "Next Actions (one per line; secrets are automatically redacted)",
                "下一步动作（每行一条，敏感密钥将自动脱敏）",
              )}
            </span>
            <Textarea
              rows={3}
              value={nextActionsText}
              onChange={(e) => setNextActionsText(e.target.value)}
              placeholder={t(
                "Verify failing test\nSummarize diff for review",
                "复核失败用例\n汇总变更 diff 供审查",
              )}
            />
          </label>
        </div>

        <ChatGptDotForwardSection
          sourceTitle={target.defaultGoal || target.taskId}
          sourceSessionId={target.conversationId ?? target.taskId}
          onForwarded={() => closeBotvisHandoffModal()}
        />
      </DialogPanel>

      <DialogFooter>
        <Button type="button" size="sm" variant="outline" onClick={() => closeBotvisHandoffModal()}>
          {t("Close", "关闭")}
        </Button>
        <Button type="submit" size="sm" disabled={submitting}>
          {submitting ? t("Handing off...", "交接中...") : t("Execute Handoff", "执行交接")}
        </Button>
      </DialogFooter>
    </form>
  );
}

export function HandoffModal() {
  const { handoffTarget } = useBotvisStore();
  const t = useBotvisText();

  return (
    <Dialog
      open={handoffTarget !== null}
      onOpenChange={(open) => {
        if (!open) closeBotvisHandoffModal();
      }}
    >
      <DialogPopup className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{t("Hand off to another Agent", "交接给其他 Agent")}</DialogTitle>
          <DialogDescription>
            {t(
              "Freeze a redacted HandoffContext snapshot and continue task ",
              "冻结脱敏后的 HandoffContext 快照，并继续执行任务 ",
            )}
            <span className="font-mono text-foreground">{handoffTarget?.taskId}</span>
            {t(
              " on another provider or account without losing conversation or worktree continuity.",
              "，切换 Provider 或账号的同时保持对话与 worktree 连续性。",
            )}
          </DialogDescription>
        </DialogHeader>

        {handoffTarget ? (
          <HandoffModalForm
            key={`${handoffTarget.taskId}:${handoffTarget.sourceRunId ?? ""}`}
            target={handoffTarget}
          />
        ) : null}
      </DialogPopup>
    </Dialog>
  );
}
