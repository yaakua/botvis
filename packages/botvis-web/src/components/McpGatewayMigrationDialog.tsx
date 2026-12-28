import { useGT, useMessages } from "gt-react";
import {
  migrationRepairIssues,
  mcpRepairReason,
  repairHint,
  type McpRepairIssue,
} from "@t3tools/client-runtime/configuration-repair";
import { useEffect, useState } from "react";
import { AlertTriangleIcon, CheckCircle2Icon, LayersIcon, ShieldCheckIcon } from "lucide-react";
import type { McpMigrationApplyItemResult, McpMigrationPreviewItem } from "@botvis/contracts";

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
import { Switch } from "~/components/ui/switch";

import { useBotvisApi } from "../context/BotvisContext.tsx";
import { useBotvisText } from "../i18n.ts";
import { McpRepairButton } from "./McpRepairButton.tsx";

export interface McpGatewayMigrationDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onApplied: (message: string, failures: ReadonlyArray<McpRepairIssue>) => void;
}

function itemKey(item: McpMigrationPreviewItem): string {
  return `${item.client}::${item.configPath}::${item.projectPath ?? ""}::${item.serverName}`;
}

export function McpGatewayMigrationDialog({
  open,
  onOpenChange,
  onApplied,
}: McpGatewayMigrationDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {open ? (
        <McpGatewayMigrationDialogBody onOpenChange={onOpenChange} onApplied={onApplied} />
      ) : null}
    </Dialog>
  );
}

function McpGatewayMigrationDialogBody({
  onOpenChange,
  onApplied,
}: Omit<McpGatewayMigrationDialogProps, "open">) {
  const api = useBotvisApi();
  const t = useBotvisText();
  const gt = useGT();
  const m = useMessages();

  const [items, setItems] = useState<McpMigrationPreviewItem[] | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [stashOriginal, setStashOriginal] = useState(false);
  const [applying, setApplying] = useState(false);
  const [error, setError] = useState<{
    message: string;
    issues: ReadonlyArray<McpRepairIssue>;
  } | null>(null);
  const [result, setResult] = useState<{
    rows: ReadonlyArray<McpMigrationApplyItemResult & { key: string }>;
    failures: ReadonlyArray<McpRepairIssue>;
  } | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads latest migration preview when the dialog opens
  useEffect(() => {
    let cancelled = false;
    void api
      .previewMcpConnectorsMigration()
      .then((resp) => {
        if (cancelled) return;
        setItems([...resp.items]);
        setSelected(new Set());
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        const message = err instanceof Error ? err.message : String(err);
        setError({ message, issues: [{ serverName: "MCP gateway preview", error: message }] });
      });
    return () => {
      cancelled = true;
    };
  }, [api]);

  const toggleItem = (key: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const handleApply = async () => {
    if (!items || selected.size === 0) return;
    const chosen = items.filter((item) => item.eligible && selected.has(itemKey(item)));
    if (chosen.length === 0) return;
    setApplying(true);
    setError(null);
    try {
      const resp = await api.applyMcpConnectorsMigration(
        chosen.map((item) => ({
          serverName: item.serverName,
          client: item.client,
          configPath: item.configPath,
          projectPath: item.projectPath,
          expectedSourceRevision: item.sourceRevision,
          stashOriginal,
        })),
      );
      const failures = migrationRepairIssues(resp.results);
      const rows = resp.results
        .map((row, i) => ({
          ...row,
          key: itemKey(chosen[i]!),
        }))
        .sort((a, b) => Number(a.ok) - Number(b.ok));
      setResult({ rows, failures });
      const failCount = failures.length;
      const okCount = resp.results.length - failCount;
      onApplied(
        failCount === 0
          ? t(
              `Migrated ${okCount} connector(s) into the lazy-loading gateway.`,
              `已将 ${okCount} 个连接器接入统一懒加载网关。`,
            )
          : t(
              `Migrated ${okCount} connector(s); ${failCount} failed (direct config preserved).`,
              `已迁移 ${okCount} 个，${failCount} 个失败（已保留原有直连配置）。`,
            ),
        failures,
      );
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setError({
        message,
        issues: chosen.map(({ serverName, client }) => ({ serverName, client, error: message })),
      });
    } finally {
      setApplying(false);
    }
  };

  const repairTargets =
    result?.failures ??
    error?.issues ??
    (items ?? [])
      .filter((item) => !item.eligible && !item.reason?.includes("Loopback"))
      .map(({ serverName, client, reason }) => ({ serverName, client, error: reason }));
  const loading = items === null && error === null;

  return (
    <DialogPopup className="max-w-2xl" data-mcp-migration-dialog="">
      <DialogHeader>
        <DialogTitle className="flex items-center gap-2">
          <LayersIcon className="size-4 text-primary" />
          <span>
            {result
              ? gt("Gateway migration results")
              : t("Gateway Migration Preview", "统一网关托管迁移预览")}
          </span>
        </DialogTitle>
        <DialogDescription>
          {result
            ? result.failures.length > 0
              ? gt("{failed} failed. Direct connections were preserved. {hint}", {
                  failed: result.failures.length,
                  hint: m(repairHint),
                })
              : gt("All selected connectors were migrated.")
            : t(
                "Index external MCP servers behind on-demand tool_search and tool_call. Plaintext credentials are moved to Botvis Secret Vault before storing metadata. Local stdio indexing runs the configured command.",
                "将外部 MCP 服务接入统一懒加载网关（通过 tool_search 与 tool_call 按需发现和执行）。明文凭据会先迁入 Botvis Secret Vault。为本地 stdio 服务建立索引时会运行其配置命令。",
              )}
        </DialogDescription>
      </DialogHeader>

      <DialogPanel className="space-y-4">
        {error ? (
          <div className="flex items-start gap-2 rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-xs text-destructive">
            <AlertTriangleIcon className="mt-0.5 size-4 shrink-0" />
            <span>{error.message}</span>
          </div>
        ) : null}

        {loading ? (
          <div className="py-8 text-center text-xs text-muted-foreground">
            {t("Scanning local MCP configuration sources...", "正在扫描本机 MCP 配置来源...")}
          </div>
        ) : null}

        {items && items.length === 0 ? (
          <div className="py-8 text-center text-xs text-muted-foreground">
            {t(
              "No external MCP servers detected for gateway migration.",
              "暂未发现可迁移至统一网关的外部 MCP 服务。",
            )}
          </div>
        ) : null}

        {!result && items && items.length > 0 ? (
          <div className="space-y-2">
            <div className="flex items-center justify-between rounded-lg border border-border/70 bg-muted/30 px-3 py-2 text-xs">
              <div className="space-y-0.5">
                <div className="font-medium text-foreground">
                  {t(
                    "Stash duplicate direct CLI entry after verified indexing",
                    "索引验证成功后暂存原 CLI 直连配置",
                  )}
                </div>
                <div className="text-[11px] text-muted-foreground">
                  {t(
                    "Only applied after indexing succeeds. Start a new session or reconnect for changes to take effect.",
                    "仅在建索引成功后才会暂存原配置。新会话或重连后生效。",
                  )}
                </div>
              </div>
              <Switch
                disabled={applying}
                checked={stashOriginal}
                onCheckedChange={setStashOriginal}
                aria-label={t("Stash original direct entry", "暂存原直连配置")}
              />
            </div>

            <div className="max-h-80 space-y-2 overflow-y-auto pr-1">
              {items.map((item) => {
                const key = itemKey(item);
                const checked = selected.has(key);
                return (
                  <label
                    key={key}
                    data-mcp-migration-item={item.serverName}
                    className={`flex cursor-pointer items-start gap-3 rounded-lg border p-3 text-xs transition-colors ${
                      item.eligible
                        ? checked
                          ? "border-primary/50 bg-primary/5"
                          : "border-border/75 bg-background hover:bg-muted/20"
                        : "cursor-not-allowed border-border/50 bg-muted/20 opacity-75"
                    }`}
                  >
                    <input
                      type="checkbox"
                      className="mt-0.5 size-3.5 rounded border-border accent-primary"
                      disabled={!item.eligible || applying}
                      checked={checked}
                      onChange={() => toggleItem(key)}
                    />
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="font-medium text-foreground">{item.serverName}</span>
                        <Badge variant="outline" size="sm">
                          {item.client}
                        </Badge>
                        <Badge variant="secondary" size="sm">
                          {item.transport}
                        </Badge>
                        {item.eligible ? (
                          <Badge variant="success" size="sm">
                            {t("Eligible", "可迁移")}
                          </Badge>
                        ) : (
                          <Badge variant="warning" size="sm">
                            {t("Blocked", "需处理")}
                          </Badge>
                        )}
                      </div>
                      {item.endpointOrCommand ? (
                        <code className="block truncate font-mono text-[10px] text-muted-foreground">
                          {item.endpointOrCommand}
                        </code>
                      ) : null}
                      {item.reason ? (
                        <p className="text-[11px] text-amber-700 dark:text-amber-300">
                          {item.reason}
                        </p>
                      ) : null}
                      {item.proposedSecretKeys.length > 0 ? (
                        <div className="flex items-center gap-1 text-[11px] text-emerald-700 dark:text-emerald-400">
                          <ShieldCheckIcon className="size-3 shrink-0" />
                          <span>
                            {t(
                              `Vault keys: ${item.proposedSecretKeys.join(", ")}`,
                              `将迁入密钥库: ${item.proposedSecretKeys.join(", ")}`,
                            )}
                          </span>
                        </div>
                      ) : null}
                      {item.warnings.map((w) => (
                        <p key={`${key}:${w}`} className="text-[11px] text-muted-foreground">
                          {w}
                        </p>
                      ))}
                    </div>
                  </label>
                );
              })}
            </div>
          </div>
        ) : null}

        {result ? (
          <div className="space-y-1.5 rounded-lg border border-border/75 bg-muted/20 p-3 text-xs">
            {result.rows.map((r) => (
              <div key={r.key} className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1.5">
                  {r.ok ? (
                    <CheckCircle2Icon className="size-3.5 text-emerald-600" />
                  ) : (
                    <AlertTriangleIcon className="size-3.5 text-amber-600" />
                  )}
                  <span className="font-medium">{r.serverName}</span>
                  <span className="text-muted-foreground">({r.client})</span>
                </div>
                {r.ok ? (
                  <span className="text-emerald-700 dark:text-emerald-400">
                    {t(
                      `${r.indexedToolCount ?? 0} tool(s) indexed${r.stashedOriginal ? ", direct stashed" : ""}`,
                      `已索引 ${r.indexedToolCount ?? 0} 个工具${r.stashedOriginal ? "，已暂存直连" : ""}`,
                    )}
                  </span>
                ) : (
                  <details className="min-w-0 text-amber-700 dark:text-amber-300">
                    <summary className="cursor-pointer">{m(mcpRepairReason(r))}</summary>
                    <p className="mt-1 break-words text-muted-foreground">{r.error || r.code}</p>
                  </details>
                )}
              </div>
            ))}
          </div>
        ) : null}
      </DialogPanel>

      <DialogFooter>
        <Button variant="outline" size="sm" onClick={() => onOpenChange(false)}>
          {t("Close", "关闭")}
        </Button>
        {repairTargets.length > 0 ? (
          <McpRepairButton
            issues={repairTargets}
            migration={!!result || (!!error && !!items)}
            disabled={applying}
          />
        ) : null}
        {!result ? (
          <Button
            size="sm"
            disabled={applying || loading || selected.size === 0}
            onClick={() => void handleApply()}
          >
            {applying
              ? t("Migrating...", "迁移中...")
              : t(`Migrate Selected (${selected.size})`, `迁移所选 (${selected.size})`)}
          </Button>
        ) : null}
      </DialogFooter>
    </DialogPopup>
  );
}
