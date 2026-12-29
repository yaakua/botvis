import { useMessages } from "gt-react";
import { useCallback, useMemo, useRef, useState } from "react";
import {
  AlertTriangleIcon,
  BotIcon,
  CheckCircle2Icon,
  CheckIcon,
  CopyIcon,
  EyeIcon,
  KeyRoundIcon,
  LayersIcon,
  LockIcon,
  PlugIcon,
  PlusIcon,
  RefreshCwIcon,
  SearchIcon,
  ServerIcon,
  SlidersHorizontalIcon,
  SparklesIcon,
  TerminalIcon,
  Trash2Icon,
  WrenchIcon,
  XIcon,
} from "lucide-react";
import {
  MCP_CONNECTOR_DOMAINS,
  type BotvisCapabilityCatalog,
  type BotvisCapabilityConfigMap,
  type ManagedConnectorAction,
  type ManagedConnectorLifecycleState,
  type McpConfigAutoRepairRecord,
  type McpConfigRepairIssue,
  type McpConnectorDomain,
  type McpConnectorItem,
  type McpConnectorSourceRef,
  type McpConnectorSourceTarget,
  type McpConnectorsInventoryResponse,
  type McpConnectorStatus,
  type McpConnectorTransport,
  type McpOrganizeOperation,
} from "@botvis/contracts";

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
import { Switch } from "~/components/ui/switch";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "~/components/ui/table";
import { Textarea } from "~/components/ui/textarea";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";

import {
  connectorRepairIssue,
  gatewayRepairIssues,
  gatewayIssuesLabel,
  startupRepairIssues,
  type McpRepairIssue,
} from "@t3tools/client-runtime/configuration-repair";
import { McpRepairButton } from "../components/McpRepairButton.tsx";
import { BotvisShell } from "../components/BotvisShell.tsx";
import { resolveCapabilityDefaultDisplaySummary } from "../components/capabilityModelDisplay.logic.ts";
import { McpConnectorCredentialDialog } from "../components/McpConnectorCredentialDialog.tsx";
import { McpGatewayMigrationDialog } from "../components/McpGatewayMigrationDialog.tsx";
import { McpOrganizeDialog } from "../components/McpOrganizeDialog.tsx";
import { McpUpstreamServiceBadge } from "../components/McpUpstreamBrandIcon.tsx";
import { useBotvisApi, useBotvisRefreshEffect } from "../context/BotvisContext.tsx";
import { useBotvisLocale, useBotvisText } from "../i18n.ts";
import {
  buildMcpSnippetPreview,
  collectDetectedSourceClients,
  collectDomainCounts,
  filterMcpConnectors,
  getMcpDomainLabel,
  isConnectorUnavailableInSession,
  normalizeUnavailableServerNames,
  parseKeyValueLines,
  sortConnectorsWithUnavailableFirst,
  type ConnectorDomainFilter,
  type ConnectorProviderFilter,
  type ConnectorSourceFilter,
} from "./botvisConnectors.logic.ts";

function transportLabel(
  transport: McpConnectorTransport,
  t: (en: string, zh: string) => string,
): string {
  switch (transport) {
    case "builtin":
      return t("Built-in", "内置");
    case "stdio":
      return "STDIO";
    case "http":
      return "HTTP";
    case "sse":
      return "SSE";
    case "streamable_http":
      return "Streamable HTTP";
  }
}

function statusMeta(
  status: McpConnectorStatus,
  t: (en: string, zh: string) => string,
): {
  readonly label: string;
  readonly variant: "success" | "warning" | "secondary";
} {
  switch (status) {
    case "ready":
      return { label: t("Ready", "已就绪"), variant: "success" };
    case "requires_auth":
      return { label: t("Sign in required", "需登录"), variant: "warning" };
    case "needs_config":
      return { label: t("Needs setup", "待配置"), variant: "warning" };
    case "disabled":
      return { label: t("Disabled", "已禁用"), variant: "secondary" };
  }
}

function managedLifecycleMeta(
  state: ManagedConnectorLifecycleState,
  t: (en: string, zh: string) => string,
): {
  readonly label: string;
  readonly variant: "success" | "warning" | "secondary" | "info" | "outline";
} {
  switch (state) {
    case "index_ready":
      return { label: t("Gateway Ready", "网关已索引"), variant: "success" };
    case "managed_enabled":
      return { label: t("Pending Index", "待建索引"), variant: "info" };
    case "offline_or_stale":
      return { label: t("Stale / Offline", "索引过期/离线"), variant: "warning" };
    case "requires_auth":
      return { label: t("Auth Expired", "凭据过期"), variant: "warning" };
    case "disabled":
      return { label: t("Gateway Disabled", "网关已禁用"), variant: "secondary" };
    case "discovered":
      return { label: t("Discovered", "已发现"), variant: "outline" };
  }
}

function localizedTitle(item: McpConnectorItem, locale: "en" | "zh"): string {
  if (locale === "zh") {
    return item.titleZh || item.titleEn || item.name;
  }
  return item.titleEn || item.titleZh || item.name;
}

function localizedDescription(item: McpConnectorItem, locale: "en" | "zh"): string {
  if (locale === "zh") {
    return item.descriptionZh || item.descriptionEn || "";
  }
  return item.descriptionEn || item.descriptionZh || "";
}

function localizedStatusReason(
  item: McpConnectorItem,
  t: (en: string, zh: string) => string,
): string | null {
  if (item.status === "ready") return null;
  if (item.status === "requires_auth") {
    return item.customKeyPolicy?.allowCustomKey
      ? t(
          "Sign in to Botvis account to activate official credits, or configure BYOK.",
          "登录 Botvis 官方账号后自动启用，或配置自定义 BYOK。",
        )
      : t(
          "Sign in to Botvis account to activate this official exclusive connector.",
          "登录 Botvis 官方账号后自动启用（该能力为官方专属服务，暂不支持自定义密钥）。",
        );
  }
  if (item.id === "official:audio.sfx") {
    const ag = item.codexAudioGen;
    if (item.status === "disabled") {
      return t(
        `Manually disabled (${ag?.readyAccountCount ?? 0} eligible official Codex account(s) detected).`,
        `已手动关闭（本机检测到 ${ag?.readyAccountCount ?? 0} 个可用官方 Codex 账号）。`,
      );
    }
    if (ag && !ag.codexAvailable) {
      return t(
        "Codex CLI binary not found in PATH. Install Codex CLI and sign in with an official ChatGPT account.",
        "未在系统 PATH 中检测到 codex CLI，请安装并登录官方 ChatGPT Codex 账号。",
      );
    }
    return t(
      "Requires at least 1 enabled official non-relay ChatGPT Codex account (setupMode=existing, no custom relay base_url, Logged in using ChatGPT) with the audiogen@openai-curated-remote plugin ready.",
      "需本机至少有 1 个已启用的官方非中转 ChatGPT Codex 账号（非中转 base_url、非纯 API Key、已就绪 audiogen@openai-curated-remote 插件），满足后自动默认启用且 0 积分消耗。",
    );
  }
  if (item.status === "needs_config") {
    if (item.id === "official:feishu-sync") {
      return t(
        "Configure Feishu App credentials or OAuth in Account settings.",
        "需先配置飞书应用凭据或 OAuth 授权。",
      );
    }
    return t("BYOK endpoint or API key is incomplete.", "自定义 BYOK 地址或密钥未配置完整。");
  }
  if (item.id === "official:local-asset-hub") {
    return t(
      "Enable Local Data Hub in Settings to expose its MCP tools.",
      "在设置中启用本地数据中心后即可激活该 MCP。",
    );
  }
  return item.statusReason ?? t("Disabled in configuration.", "当前配置已禁用。");
}

export interface BotvisConnectorsContentProps {
  readonly embedded: boolean;
  readonly unavailableServerNames?: ReadonlyArray<string> | undefined;
  readonly initialQuery?: string | undefined;
  readonly inModal?: boolean | undefined;
}

export function BotvisConnectorsContent({
  embedded,
  unavailableServerNames,
  initialQuery = "",
  inModal = false,
}: BotvisConnectorsContentProps) {
  const api = useBotvisApi();
  const m = useMessages();
  const t = useBotvisText();
  const locale = useBotvisLocale();

  const [inventory, setInventory] = useState<McpConnectorsInventoryResponse | null>(null);
  const [capCatalog, setCapCatalog] = useState<BotvisCapabilityCatalog | null>(null);
  const [capConfig, setCapConfig] = useState<BotvisCapabilityConfigMap | null>(null);
  const [credentialTarget, setCredentialTarget] = useState<McpConnectorItem | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<{
    kind: "ok" | "error";
    text: string;
    migrationFailures?: ReadonlyArray<McpRepairIssue>;
  } | null>(null);

  // Filters
  const [query, setQuery] = useState(initialQuery);
  const [providerFilter, setProviderFilter] = useState<ConnectorProviderFilter>("all");
  const [domainFilter, setDomainFilter] = useState<ConnectorDomainFilter>("all");
  const [sourceFilter, setSourceFilter] = useState<ConnectorSourceFilter>("all");
  const [onlyUnavailable, setOnlyUnavailable] = useState(false);

  // Detail modal
  const [selectedConnector, setSelectedConnector] = useState<McpConnectorItem | null>(null);
  const selectedIssue = selectedConnector && connectorRepairIssue(selectedConnector);
  const [copiedSnippet, setCopiedSnippet] = useState(false);
  const [copiedConfigPath, setCopiedConfigPath] = useState<string | null>(null);

  // Organize, Migration & Delete confirmation dialogs
  const [organizeOpen, setOrganizeOpen] = useState(false);
  const [migrationOpen, setMigrationOpen] = useState(false);
  const [deleteConfirmTarget, setDeleteConfirmTarget] = useState<{
    readonly connector: McpConnectorItem;
    readonly sources: ReadonlyArray<McpConnectorSourceRef>;
  } | null>(null);

  // Add custom MCP modal
  const [addOpen, setAddOpen] = useState(false);
  const [newName, setNewName] = useState("");
  const [newDescription, setNewDescription] = useState("");
  const [newDomain, setNewDomain] = useState<"auto" | McpConnectorDomain>("auto");
  const [newAllowCustomKey, setNewAllowCustomKey] = useState(true);
  const [newTransport, setNewTransport] = useState<"stdio" | "http" | "sse">("stdio");
  const [newCommand, setNewCommand] = useState("");
  const [newArgs, setNewArgs] = useState("");
  const [newUrl, setNewUrl] = useState("");
  const [newKeyValues, setNewKeyValues] = useState("");
  const [busyId, setBusyId] = useState<string | null>(null);
  const [addError, setAddError] = useState<string | null>(null);
  const [recentAutoRepairs, setRecentAutoRepairs] = useState<McpConfigAutoRepairRecord[]>([]);
  const [repairingAll, setRepairingAll] = useState(false);

  const loadSeqRef = useRef(0);

  const loadInventory = useCallback(
    async (options?: { readonly silent?: boolean }) => {
      const seq = ++loadSeqRef.current;
      if (options?.silent) {
        setRefreshing(true);
      } else {
        setLoading(true);
      }
      setError(null);
      try {
        const [res, catRes] = await Promise.all([
          api.listMcpConnectors(),
          api.getCapabilitiesCatalog({ refresh: false }).catch(() => null),
        ]);
        if (seq !== loadSeqRef.current) return;
        setInventory(res);
        if (res.autoRepairs && res.autoRepairs.length > 0) {
          setRecentAutoRepairs(res.autoRepairs);
        }
        setSelectedConnector((prev) =>
          prev ? (res.connectors.find((c) => c.id === prev.id) ?? null) : null,
        );
        if (catRes) {
          setCapCatalog(catRes.catalog);
          setCapConfig(catRes.config);
        }
        setError(null);
      } catch (err) {
        if (seq !== loadSeqRef.current) return;
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        if (seq === loadSeqRef.current) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    },
    [api],
  );

  const refreshLoader = useCallback(
    (reason: "mount" | "event") => loadInventory({ silent: reason === "event" }),
    [loadInventory],
  );

  useBotvisRefreshEffect(refreshLoader);

  const connectors = inventory?.connectors ?? [];
  const gatewayIssues = useMemo(
    () => gatewayRepairIssues(inventory?.connectors ?? []),
    [inventory],
  );
  const repairIssues = useMemo(() => inventory?.repairIssues ?? [], [inventory?.repairIssues]);
  const autoFixableIssues = useMemo(
    () => repairIssues.filter((issue) => issue.autoFixable && Boolean(issue.suggestedCommand)),
    [repairIssues],
  );
  const repairIssuesByServer = useMemo(() => {
    const map = new Map<string, McpConfigRepairIssue[]>();
    for (const issue of repairIssues) {
      const key = issue.serverName.trim().toLowerCase();
      const list = map.get(key) ?? [];
      list.push(issue);
      map.set(key, list);
    }
    return map;
  }, [repairIssues]);
  const autoRepairEnabled = inventory?.repairSettings?.autoRepairBrokenPaths ?? true;
  const summary = inventory?.summary ?? {
    total: 0,
    officialCount: 0,
    userCount: 0,
    managedAppCount: 0,
    readyCount: 0,
    disabledCount: 0,
    scannedSources: 0,
    duplicateGroupCount: 0,
    repairIssueCount: 0,
    autoFixableIssueCount: 0,
  };

  const sourceClients = useMemo(() => collectDetectedSourceClients(connectors), [connectors]);
  const domainCounts = useMemo(() => collectDomainCounts(connectors), [connectors]);
  const normalizedUnavailableList = useMemo(
    () => [...new Set((unavailableServerNames ?? []).map((name) => name.trim()).filter(Boolean))],
    [unavailableServerNames],
  );
  const unavailableNameSet = useMemo(
    () => normalizeUnavailableServerNames(normalizedUnavailableList),
    [normalizedUnavailableList],
  );
  const connectorsByLowerName = useMemo(() => {
    const map = new Map<string, McpConnectorItem>();
    for (const item of connectors) {
      map.set(item.name.trim().toLowerCase(), item);
    }
    return map;
  }, [connectors]);
  const matchedUnavailableCount = useMemo(
    () =>
      normalizedUnavailableList.filter((name) => connectorsByLowerName.has(name.toLowerCase()))
        .length,
    [connectorsByLowerName, normalizedUnavailableList],
  );

  const filteredConnectors = useMemo(() => {
    const filtered = filterMcpConnectors(connectors, {
      query,
      providerFilter,
      sourceFilter,
      domainFilter,
      ...(onlyUnavailable && normalizedUnavailableList.length > 0
        ? { onlyServerNames: normalizedUnavailableList }
        : {}),
    });
    return sortConnectorsWithUnavailableFirst(filtered, unavailableNameSet);
  }, [
    connectors,
    query,
    providerFilter,
    sourceFilter,
    domainFilter,
    onlyUnavailable,
    normalizedUnavailableList,
    unavailableNameSet,
  ]);

  const resetAddForm = () => {
    setNewName("");
    setNewDescription("");
    setNewDomain("auto");
    setNewAllowCustomKey(true);
    setNewTransport("stdio");
    setNewCommand("");
    setNewArgs("");
    setNewUrl("");
    setNewKeyValues("");
    setAddError(null);
  };

  const handleCreateCustom = async () => {
    setAddError(null);
    const name = newName.trim();
    if (!name) {
      setAddError(t("Please enter a connector name.", "请填写 MCP 服务名称。"));
      return;
    }
    if (newTransport === "stdio" && !newCommand.trim()) {
      setAddError(t("Please enter a launch command.", "请填写启动命令（例如 npx 或 node）。"));
      return;
    }
    if (newTransport !== "stdio" && !/^https?:\/\//i.test(newUrl.trim())) {
      setAddError(
        t(
          "Please enter a valid http:// or https:// URL.",
          "请填写有效的 http:// 或 https:// 地址。",
        ),
      );
      return;
    }

    setBusyId("create");
    try {
      const kv = parseKeyValueLines(newKeyValues);
      await api.createCustomMcpConnector({
        name,
        description: newDescription.trim() || undefined,
        ...(newDomain !== "auto" ? { domain: newDomain } : {}),
        allowCustomKey: newAllowCustomKey,
        transport: newTransport,
        ...(newTransport === "stdio"
          ? {
              command: newCommand.trim(),
              args: newArgs.trim().split(/\s+/u).filter(Boolean),
              env: kv,
            }
          : {
              url: newUrl.trim(),
              headers: kv,
            }),
      });
      setAddOpen(false);
      resetAddForm();
      setNotice({
        kind: "ok",
        text: t(`Added MCP connector "${name}".`, `已添加自定义 MCP 连接器「${name}」。`),
      });
      await loadInventory({ silent: true });
    } catch (err) {
      setAddError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  };

  const handleToggleCodexAudioGen = async (item: McpConnectorItem, enabled: boolean) => {
    setBusyId(item.id);
    setNotice(null);
    try {
      const updated = await api.updateCodexAudioGenSettings({ enabled });
      setNotice({
        kind: "ok",
        text: enabled
          ? updated.active
            ? t(
                `Enabled Codex AudioGen SFX (${updated.readyAccountCount} official Codex account(s) ready).`,
                `已启用 Codex AudioGen 音效生成（当前 ${updated.readyAccountCount} 个官方 Codex 账号可用，0 积分）。`,
              )
            : t(
                "Enabled Codex AudioGen SFX. Waiting for an eligible official non-relay ChatGPT Codex account.",
                "已开启 Codex AudioGen 音效开关；当前未检测到符合条件的官方非中转 ChatGPT Codex 账号。",
              )
          : t("Disabled Codex AudioGen SFX connector.", "已关闭内置 Codex AudioGen 音效连接器。"),
      });
      await loadInventory({ silent: true });
      setSelectedConnector((prev) =>
        prev?.id === "official:audio.sfx"
          ? {
              ...prev,
              codexAudioGen: updated,
              status: !updated.enabled ? "disabled" : updated.active ? "ready" : "needs_config",
              statusReason: updated.reason,
            }
          : prev,
      );
    } catch (err) {
      setNotice({
        kind: "error",
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setBusyId(null);
    }
  };

  const handleToggleCustom = async (item: McpConnectorItem, enabled: boolean) => {
    setBusyId(item.id);
    setNotice(null);
    try {
      await api.updateCustomMcpConnector(item.id, { enabled });
      if (!enabled && (item.referencedByBots?.length ?? 0) > 0) {
        const botNames = item.referencedByBots.map((r) => r.botName).join("、");
        setNotice({
          kind: "ok",
          text: t(
            `Disabled "${item.name}". Note: referenced by ${item.referencedByBots.length} Bot(s): ${botNames}.`,
            `已禁用「${item.name}」。注意：以下 Bot 正在引用此连接器：${botNames}，建议前往 Bot 设置替换绑定。`,
          ),
        });
      }
      await loadInventory({ silent: true });
    } catch (err) {
      setNotice({
        kind: "error",
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setBusyId(null);
    }
  };

  const handleDeleteCustom = async (item: McpConnectorItem) => {
    setBusyId(item.id);
    setNotice(null);
    try {
      const impactedBots = item.referencedByBots ?? [];
      await api.deleteCustomMcpConnector(item.id);
      if (selectedConnector?.id === item.id) {
        setSelectedConnector(null);
      }
      setNotice({
        kind: "ok",
        text:
          impactedBots.length > 0
            ? t(
                `Removed "${item.name}". Impacted Bot(s): ${impactedBots.map((r) => r.botName).join(", ")}. Update their bindings in Bot Settings.`,
                `已移除「${item.name}」。受影响的 Bot：${impactedBots.map((r) => r.botName).join("、")}，请前往对应 Bot 设置重新绑定连接器。`,
              )
            : t(
                `Removed MCP connector "${item.name}".`,
                `已移除自定义 MCP 连接器「${item.name}」。`,
              ),
      });
      await loadInventory({ silent: true });
    } catch (err) {
      setNotice({
        kind: "error",
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setBusyId(null);
    }
  };

  const toSourceTargets = (
    serverName: string,
    sources: ReadonlyArray<McpConnectorSourceRef>,
  ): McpConnectorSourceTarget[] =>
    sources
      .filter((src): src is McpConnectorSourceRef & { configPath: string } =>
        Boolean(src.configPath && src.manageable),
      )
      .map((src) => ({
        serverName,
        client: src.client,
        configPath: src.configPath,
        projectPath: src.projectPath,
      }));

  const handleToggleExternalSources = async (
    item: McpConnectorItem,
    sources: ReadonlyArray<McpConnectorSourceRef>,
    enabled: boolean,
  ) => {
    const targets = toSourceTargets(item.name, sources);
    if (targets.length === 0) return;
    setBusyId(item.id);
    setNotice(null);
    try {
      const res = await api.toggleMcpConnectorSources(targets, enabled);
      if (!res.ok && res.errors.length > 0) {
        setNotice({
          kind: "error",
          text: res.errors.map((e) => `${e.target}: ${e.message}`).join("; "),
        });
      } else {
        const hasClaudeStash = !enabled && targets.some((s) => s.client === "claude");
        setNotice({
          kind: "ok",
          text: enabled
            ? t(
                `Enabled "${item.name}" across ${res.modifiedCount} config source(s).`,
                `已重新启用「${item.name}」（更新 ${res.modifiedCount} 个配置文件）。`,
              )
            : hasClaudeStash
              ? t(
                  `Disabled "${item.name}" (${res.modifiedCount} source(s) updated; Claude Code entry safely stashed for 1-click restore).`,
                  `已临时禁用「${item.name}」（已更新 ${res.modifiedCount} 个配置源；Claude Code 配置已安全暂存，随时可一键恢复）。`,
                )
              : t(
                  `Disabled "${item.name}" across ${res.modifiedCount} config source(s).`,
                  `已临时禁用「${item.name}」（更新 ${res.modifiedCount} 个配置文件）。`,
                ),
        });
      }
      await loadInventory({ silent: true });
    } catch (err) {
      setNotice({
        kind: "error",
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setBusyId(null);
    }
  };

  const handleDeleteExternalSources = async (
    item: McpConnectorItem,
    sources: ReadonlyArray<McpConnectorSourceRef>,
  ) => {
    const targets = toSourceTargets(item.name, sources);
    if (targets.length === 0) return;
    setBusyId(item.id);
    setNotice(null);
    try {
      const res = await api.deleteMcpConnectorSources(targets);
      setDeleteConfirmTarget(null);
      if (!res.ok && res.errors.length > 0) {
        setNotice({
          kind: "error",
          text: res.errors.map((e) => `${e.target}: ${e.message}`).join("; "),
        });
      } else {
        setNotice({
          kind: "ok",
          text:
            res.backupFiles.length > 0
              ? t(
                  `Uninstalled "${item.name}" from ${res.modifiedCount} config source(s) (backup saved locally).`,
                  `已从 ${res.modifiedCount} 个配置文件中卸载删除「${item.name}」（已自动保存本地 0600 备份）。`,
                )
              : t(
                  `Removed "${item.name}" from ${res.modifiedCount} config source(s).`,
                  `已移除「${item.name}」（更新 ${res.modifiedCount} 个配置源）。`,
                ),
        });
      }
      await loadInventory({ silent: true });
    } catch (err) {
      setNotice({
        kind: "error",
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setBusyId(null);
    }
  };

  const handleCopySnippet = async (item: McpConnectorItem) => {
    try {
      await navigator.clipboard.writeText(buildMcpSnippetPreview(item));
      setCopiedSnippet(true);
      setTimeout(() => setCopiedSnippet(false), 1800);
    } catch {
      // Ignore clipboard permission errors
    }
  };

  const handleManagedRefresh = async (connector: McpConnectorItem) => {
    const managedId = connector.managedConnector?.id;
    if (!managedId) return;
    setBusyId(connector.id);
    setNotice(null);
    try {
      const res = await api.refreshManagedMcpConnector(managedId);
      setNotice({
        kind: res.ok ? "ok" : "error",
        text: res.ok
          ? t(
              `Indexed ${res.indexedToolCount} tool(s) for "${connector.name}".`,
              `已为「${connector.name}」刷新索引，共 ${res.indexedToolCount} 个工具。`,
            )
          : res.error || t("Failed to refresh index.", "刷新索引失败。"),
      });
      await loadInventory({ silent: true });
    } catch (err) {
      await loadInventory({ silent: true });
      setNotice({ kind: "error", text: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusyId(null);
    }
  };

  const handleManagedAction = async (
    connector: McpConnectorItem,
    action: ManagedConnectorAction,
  ) => {
    const managedId = connector.managedConnector?.id;
    if (!managedId) return;
    setBusyId(connector.id);
    setNotice(null);
    try {
      const res = await api.runManagedMcpConnectorAction(managedId, action);
      setNotice({
        kind: res.ok ? "ok" : "error",
        text: res.ok
          ? t(`Action "${action}" completed.`, `操作「${action}」已完成。`)
          : res.error || t("Gateway action failed.", "网关操作失败。"),
      });
      if (action === "unmanage" && res.ok) {
        setSelectedConnector(null);
      }
      await loadInventory({ silent: true });
    } catch (err) {
      setNotice({ kind: "error", text: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusyId(null);
    }
  };

  const handleCopyConfigPath = async (configPath: string) => {
    try {
      await navigator.clipboard.writeText(configPath);
      setCopiedConfigPath(configPath);
      setTimeout(() => {
        setCopiedConfigPath((current) => (current === configPath ? null : current));
      }, 1800);
    } catch {
      // Ignore clipboard permission errors
    }
  };

  const handleToggleAutoRepair = async (enabled: boolean) => {
    setBusyId("repair-settings");
    setNotice(null);
    try {
      await api.updateMcpConnectorsRepairSettings({ autoRepairBrokenPaths: enabled });
      setNotice({
        kind: "ok",
        text: enabled
          ? t(
              "Auto-repair enabled. Botvis will automatically repair broken MCP executable paths with local 0600 backups.",
              "已开启自动修复：Botvis 扫描连接器时将自动修复失效的 MCP 启动路径（修改前自动本地 0600 备份）。",
            )
          : t(
              "Auto-repair paused. Broken paths will still be detected for manual 1-click repair.",
              "已暂停自动修复：仍会检测并提示失效路径，由你手动点击一键修复。",
            ),
      });
      await loadInventory({ silent: true });
    } catch (err) {
      setNotice({ kind: "error", text: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusyId(null);
    }
  };

  const handleRepairIssuesNow = async (issuesToFix: ReadonlyArray<McpConfigRepairIssue>) => {
    const ops: McpOrganizeOperation[] = [];
    for (const issue of issuesToFix) {
      if (!issue.autoFixable || !issue.suggestedCommand) continue;
      const envUpdates: Record<string, string> = {};
      for (const patch of issue.envPatches ?? []) {
        envUpdates[patch.key] = patch.suggestedValue;
      }
      ops.push({
        op: "repair_path",
        serverName: issue.serverName,
        client: issue.client,
        configPath: issue.configPath,
        projectPath: issue.projectPath,
        newCommand: issue.suggestedCommand,
        ...(issue.suggestedCwd ? { newCwd: issue.suggestedCwd } : {}),
        ...(Object.keys(envUpdates).length > 0 ? { envUpdates } : {}),
      });
    }
    if (ops.length === 0) return;
    setRepairingAll(true);
    setNotice(null);
    try {
      const res = await api.applyMcpConnectorsOrganize(ops);
      if (!res.ok && res.errors.length > 0) {
        setNotice({
          kind: "error",
          text: res.errors.map((e) => `${e.target}: ${e.message}`).join("; "),
        });
      } else {
        setNotice({
          kind: "ok",
          text: t(
            `Repaired ${res.appliedCount} broken MCP config(s) with local 0600 backup(s).`,
            `已自动修复 ${res.appliedCount} 项失效的 MCP 路径，并在修改前保存了本地 0600 备份。`,
          ),
        });
      }
      await loadInventory({ silent: true });
    } catch (err) {
      setNotice({ kind: "error", text: err instanceof Error ? err.message : String(err) });
    } finally {
      setRepairingAll(false);
    }
  };

  const handleDisableBrokenIssue = async (issue: McpConfigRepairIssue) => {
    setBusyId(issue.id);
    setNotice(null);
    try {
      const res = await api.toggleMcpConnectorSources(
        [
          {
            serverName: issue.serverName,
            client: issue.client,
            configPath: issue.configPath,
            projectPath: issue.projectPath,
          },
        ],
        false,
      );
      if (!res.ok && res.errors.length > 0) {
        setNotice({
          kind: "error",
          text: res.errors.map((e) => `${e.target}: ${e.message}`).join("; "),
        });
      } else {
        setNotice({
          kind: "ok",
          text: t(
            `Disabled missing MCP "${issue.serverName}" in ${issue.clientLabel} (reversible).`,
            `已临时禁用 ${issue.clientLabel} 中缺失启动文件的「${issue.serverName}」（随时可恢复）。`,
          ),
        });
      }
      await loadInventory({ silent: true });
    } catch (err) {
      setNotice({ kind: "error", text: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusyId(null);
    }
  };

  const duplicateBadgeCount = (summary.duplicateGroupCount ?? 0) + (summary.repairIssueCount ?? 0);

  const pageToolsBar = (
    <div className="flex flex-wrap items-center gap-2">
      <Tooltip>
        <TooltipTrigger
          render={
            <label className="inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-lg border border-border/80 bg-background px-2.5 text-xs font-medium text-foreground">
              <Switch
                checked={autoRepairEnabled}
                disabled={loading || busyId === "repair-settings"}
                data-mcp-auto-repair-toggle=""
                aria-label={t("Auto-repair broken paths", "发现失效路径时自动修复")}
                onCheckedChange={(checked) => void handleToggleAutoRepair(checked)}
              />
              <span>{t("Auto-repair", "自动修复")}</span>
            </label>
          }
        />
        <TooltipPopup>
          {t(
            "Automatically repair broken local MCP executable paths on scan (0600 backup saved before any edit).",
            "感知连接器时自动修复失效的本机 MCP 启动路径（任何修改前均自动保存 0600 备份）。",
          )}
        </TooltipPopup>
      </Tooltip>
      <Button
        size="xs"
        variant="outline"
        data-mcp-migration-button=""
        disabled={loading}
        onClick={() => setMigrationOpen(true)}
      >
        <LayersIcon className="size-3.5 text-muted-foreground" />
        <span>{t("Gateway", "网关托管")}</span>
      </Button>
      <Button
        size="xs"
        variant="outline"
        data-mcp-organize-button=""
        disabled={loading}
        onClick={() => setOrganizeOpen(true)}
      >
        <SparklesIcon className="size-3.5 text-muted-foreground" />
        <span>{t("Organize", "一键整理")}</span>
        {duplicateBadgeCount > 0 ? (
          <Badge variant="warning" size="sm" className="ml-0.5 px-1 font-mono text-[10px]">
            {duplicateBadgeCount}
          </Badge>
        ) : null}
      </Button>
    </div>
  );

  const headerActions = (
    <div className="flex items-center gap-1.5">
      <Button
        size="xs"
        variant="outline"
        disabled={refreshing || loading}
        onClick={() => void loadInventory({ silent: true })}
      >
        <RefreshCwIcon className={`size-3.5 ${refreshing ? "animate-spin" : ""}`} />
        <span className="hidden sm:inline">{t("Rescan", "重新感知")}</span>
      </Button>
      <Button
        size="xs"
        onClick={() => {
          resetAddForm();
          setAddOpen(true);
        }}
      >
        <PlusIcon className="size-3.5" />
        <span>{t("Add MCP", "添加 MCP")}</span>
      </Button>
    </div>
  );

  const body = (
    <div data-botvis-connectors-view="" className="mx-auto flex w-full max-w-6xl flex-col gap-5">
      {/* Header Banner */}
      <div
        className={`flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between ${inModal ? "pr-10" : ""}`}
      >
        <div className="min-w-0 space-y-1">
          <div className="flex items-center gap-2">
            <PlugIcon className="size-4 shrink-0 text-primary" />
            <h2 className="text-lg font-semibold tracking-tight text-foreground">
              {t("Connectors", "连接器")}
            </h2>
          </div>
          <p className="max-w-3xl text-xs leading-relaxed text-muted-foreground">
            {t(
              "Unified directory of Botvis built-in MCPs (audio, TTS, image, video) and locally installed MCP servers across Claude Code, Codex, Cursor, Antigravity, Gemini, OpenCode, and Kiro.",
              "统一管理 Botvis 官方内置 MCP（音频、配音、图片、视频等）与本机各客户端安装的 MCP 服务，支持按能力分类筛选与自定义密钥配置。",
            )}
          </p>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          {pageToolsBar}
          {embedded ? headerActions : null}
        </div>
      </div>

      {/* Auto-repaired paths confirmation banner */}
      {recentAutoRepairs.length > 0 ? (
        <div
          data-mcp-auto-repaired-banner=""
          className="space-y-2 rounded-xl border border-emerald-500/35 bg-emerald-500/8 px-3.5 py-3 text-xs"
        >
          <div className="flex items-start justify-between gap-2">
            <div className="flex items-center gap-1.5 font-medium text-emerald-800 dark:text-emerald-300">
              <WrenchIcon className="size-3.5 shrink-0" />
              <span>
                {t(
                  `Botvis automatically repaired ${recentAutoRepairs.length} broken MCP path(s) (0600 backup saved):`,
                  `Botvis 已自动修复 ${recentAutoRepairs.length} 个失效的 MCP 启动路径（修改前已自动本地 0600 备份）：`,
                )}
              </span>
            </div>
            <button
              type="button"
              onClick={() => setRecentAutoRepairs([])}
              className="cursor-pointer text-emerald-700/75 hover:text-emerald-900 dark:text-emerald-300"
              aria-label={t("Dismiss", "关闭提示")}
            >
              <XIcon className="size-3.5" />
            </button>
          </div>
          <div className="space-y-1">
            {recentAutoRepairs.map((rec) => (
              <div
                key={`${rec.id}:${rec.repairedAt}`}
                className="flex flex-wrap items-center gap-x-2 gap-y-0.5 rounded-lg border border-emerald-500/20 bg-background/80 px-2.5 py-1.5 font-mono text-[11px]"
              >
                <span className="font-semibold text-foreground">{rec.serverName}</span>
                <Badge variant="outline" size="sm">
                  {rec.clientLabel}
                </Badge>
                <span className="truncate text-muted-foreground line-through">
                  {rec.previousCommand}
                </span>
                <span className="text-emerald-700 dark:text-emerald-400">
                  → {rec.repairedCommand}
                </span>
                {rec.envKeysUpdated.length > 0 ? (
                  <span className="text-[10px] text-muted-foreground">
                    {t(
                      `(+${rec.envKeysUpdated.length} env)`,
                      `（同步修复 ${rec.envKeysUpdated.length} 项环境变量）`,
                    )}
                  </span>
                ) : null}
              </div>
            ))}
          </div>
        </div>
      ) : null}

      {/* Broken MCP startup paths & auto-repair diagnostics banner */}
      {repairIssues.length > 0 ? (
        <div
          data-mcp-repair-issues-banner=""
          className="space-y-2.5 rounded-xl border border-amber-500/40 bg-amber-500/8 px-3.5 py-3 text-xs"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 font-medium text-amber-900 dark:text-amber-300">
              <WrenchIcon className="size-3.5 shrink-0" />
              <span>
                {t(
                  `Detected ${repairIssues.length} broken MCP executable path(s) (os error 2 / ENOENT)`,
                  `检测到 ${repairIssues.length} 项 MCP 启动路径异常（os error 2 / 文件不存在）`,
                )}
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <McpRepairButton issues={startupRepairIssues(repairIssues)} disabled={repairingAll} />
              {autoFixableIssues.length > 0 ? (
                <Button
                  size="xs"
                  data-mcp-repair-all-button=""
                  disabled={repairingAll}
                  onClick={() => void handleRepairIssuesNow(autoFixableIssues)}
                >
                  <WrenchIcon className="size-3" />
                  <span>
                    {repairingAll
                      ? t("Repairing...", "修复中...")
                      : t(
                          `Repair all (${autoFixableIssues.length})`,
                          `一键修复 (${autoFixableIssues.length})`,
                        )}
                  </span>
                </Button>
              ) : null}
            </div>
          </div>

          <div className="space-y-1.5">
            {repairIssues.map((issue) => (
              <div
                key={issue.id}
                data-mcp-repair-row={issue.serverName}
                className="flex flex-wrap items-start justify-between gap-2 rounded-lg border border-amber-500/25 bg-background/90 px-2.5 py-2"
              >
                <div className="min-w-0 flex-1 space-y-0.5">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <code className="font-mono font-medium text-foreground">
                      {issue.serverName}
                    </code>
                    <Badge variant="outline" size="sm">
                      {issue.clientLabel}
                    </Badge>
                    {issue.autoFixable ? (
                      <Badge variant="success" size="sm">
                        {t("Auto-repairable", "可自动修复")}
                      </Badge>
                    ) : (
                      <Badge variant="warning" size="sm">
                        {t("Missing binary", "未找到替代文件")}
                      </Badge>
                    )}
                  </div>
                  <p className="text-[11px] text-muted-foreground">
                    {locale === "zh" ? issue.summaryZh : issue.summaryEn}
                  </p>
                  <div className="space-y-0.5 font-mono text-[10px]">
                    <div className="truncate text-destructive/85 line-through">
                      {issue.currentCommand}
                    </div>
                    {issue.suggestedCommand ? (
                      <div className="truncate text-emerald-700 dark:text-emerald-400">
                        → {issue.suggestedCommand}
                      </div>
                    ) : null}
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  {issue.autoFixable ? (
                    <Button
                      size="xs"
                      variant="outline"
                      disabled={repairingAll}
                      onClick={() => void handleRepairIssuesNow([issue])}
                    >
                      {t("Repair", "修复")}
                    </Button>
                  ) : (
                    <Button
                      size="xs"
                      variant="outline"
                      disabled={busyId === issue.id}
                      onClick={() => void handleDisableBrokenIssue(issue)}
                    >
                      {t("Disable", "临时禁用")}
                    </Button>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      ) : null}

      {/* Session-unavailable MCP servers banner */}
      {normalizedUnavailableList.length > 0 ? (
        <div
          data-mcp-unavailable-callout=""
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-500/35 bg-amber-500/8 px-3.5 py-2.5 text-xs"
        >
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1.5 font-medium text-amber-800 dark:text-amber-300">
              <AlertTriangleIcon className="size-3.5 shrink-0" />
              <span>{t("Unavailable in current session:", "当前会话不可用的 MCP 服务器：")}</span>
            </span>
            <div className="flex flex-wrap items-center gap-1.5">
              {normalizedUnavailableList.map((serverName) => {
                const matched = connectorsByLowerName.get(serverName.toLowerCase());
                return matched ? (
                  <button
                    key={serverName}
                    type="button"
                    data-mcp-unavailable-pill={serverName}
                    onClick={() => {
                      setCopiedSnippet(false);
                      setCopiedConfigPath(null);
                      setSelectedConnector(matched);
                    }}
                    className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-amber-500/40 bg-background px-2 py-0.5 font-mono text-[11px] font-medium text-foreground transition-colors hover:border-amber-500/70 hover:bg-amber-500/10"
                  >
                    <span>{serverName}</span>
                    <EyeIcon className="size-3 text-muted-foreground" />
                  </button>
                ) : (
                  <span
                    key={serverName}
                    data-mcp-unavailable-pill={serverName}
                    className="inline-flex items-center gap-1 rounded-md border border-border/75 bg-background/80 px-2 py-0.5 text-[11px] text-muted-foreground"
                  >
                    <code className="font-mono text-foreground">{serverName}</code>
                    <span>{t("(not in scanned configs)", "（未在已扫描配置中发现）")}</span>
                  </span>
                );
              })}
            </div>
          </div>
          <McpRepairButton
            issues={normalizedUnavailableList.map((serverName) => ({
              serverName,
              code: "offline",
            }))}
          />
          {matchedUnavailableCount > 0 ? (
            <Button
              size="xs"
              variant={onlyUnavailable ? "default" : "outline"}
              data-mcp-filter-unavailable-toggle=""
              onClick={() => setOnlyUnavailable((prev) => !prev)}
            >
              {onlyUnavailable
                ? t("Show all connectors", "显示全部连接器")
                : t(
                    `Show only unavailable (${matchedUnavailableCount})`,
                    `仅看不可用 (${matchedUnavailableCount})`,
                  )}
            </Button>
          ) : null}
        </div>
      ) : null}

      {gatewayIssues.length > 0 && !notice?.migrationFailures?.length ? (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-500/35 bg-amber-500/8 px-3.5 py-2.5 text-xs">
          <span className="min-w-0 flex-1 break-words text-amber-800 dark:text-amber-300">
            {m(gatewayIssuesLabel)} ({gatewayIssues.length}) ·{" "}
            {gatewayIssues.map((issue) => issue.serverName).join(", ")}
          </span>
          <McpRepairButton migration issues={gatewayIssues} disabled={busyId !== null} />
        </div>
      ) : null}

      {/* Notice / Error Banner */}
      {notice ? (
        <div
          className={`flex items-center justify-between gap-2 rounded-lg border px-3 py-2 text-xs ${
            notice.kind === "ok"
              ? "border-emerald-500/30 bg-emerald-500/8 text-emerald-700 dark:text-emerald-300"
              : "border-destructive/30 bg-destructive/8 text-destructive"
          }`}
        >
          <span className="flex-1">{notice.text}</span>
          {notice.migrationFailures?.length ? (
            <McpRepairButton migration issues={notice.migrationFailures} />
          ) : null}
          <button
            type="button"
            onClick={() => setNotice(null)}
            className="cursor-pointer opacity-70 hover:opacity-100"
            aria-label={t("Dismiss", "关闭提示")}
          >
            <XIcon className="size-3.5" />
          </button>
        </div>
      ) : null}

      {error ? (
        <div className="rounded-lg border border-destructive/30 bg-destructive/8 px-3 py-2.5 text-xs text-destructive">
          {t(`Failed to load MCP connectors: ${error}`, `加载连接器列表失败：${error}`)}
        </div>
      ) : null}

      {/* Summary Metric Strip */}
      <div className="grid grid-cols-2 divide-border/70 overflow-hidden rounded-xl border border-border/80 bg-card sm:grid-cols-4 sm:divide-x">
        <div className="border-r border-b border-border/70 p-3 sm:border-r-0 sm:border-b-0 sm:p-4">
          <div className="flex items-center justify-between text-xs text-muted-foreground">
            <span>{t("Total MCP Services", "已感知 MCP 总数")}</span>
            <LayersIcon className="size-3.5 text-muted-foreground/75" />
          </div>
          <div className="mt-1 font-mono text-xl font-semibold tabular-nums text-foreground">
            {summary.total}
          </div>
          <div className="mt-0.5 text-[11px] text-muted-foreground">
            {t(
              `${summary.scannedSources} local source(s) scanned`,
              `已扫描 ${summary.scannedSources} 个本机配置源`,
            )}
          </div>
        </div>

        <div className="border-b border-border/70 p-3 sm:border-b-0 sm:p-4">
          <div className="flex items-center justify-between text-xs text-muted-foreground">
            <span>{t("Official Built-in", "官方提供")}</span>
            <SparklesIcon className="size-3.5 text-muted-foreground/75" />
          </div>
          <div className="mt-1 font-mono text-xl font-semibold tabular-nums text-foreground">
            {summary.officialCount}
          </div>
          <div className="mt-0.5 text-[11px] text-muted-foreground">
            {t("Audio, TTS, Media & Core", "音频 / 配音 / 音视频与核心")}
          </div>
        </div>

        <div className="border-r border-border/70 p-3 sm:border-r-0 sm:p-4">
          <div className="flex items-center justify-between text-xs text-muted-foreground">
            <span>{t("User Installed MCP", "用户安装 MCP")}</span>
            <TerminalIcon className="size-3.5 text-muted-foreground/75" />
          </div>
          <div className="mt-1 font-mono text-xl font-semibold tabular-nums text-foreground">
            {summary.userCount}
          </div>
          <div className="mt-0.5 text-[11px] text-muted-foreground">
            {t("Local CLI & Custom Registry", "本机客户端与自定义注册")}
          </div>
        </div>

        <div className="p-3 sm:p-4">
          <div className="flex items-center justify-between text-xs text-muted-foreground">
            <span>{t("Ready to Use", "当前可用")}</span>
            <CheckCircle2Icon className="size-3.5 text-emerald-600 dark:text-emerald-400" />
          </div>
          <div className="mt-1 font-mono text-xl font-semibold tabular-nums text-emerald-600 dark:text-emerald-400">
            {summary.readyCount}
          </div>
          <div className="mt-0.5 text-[11px] text-muted-foreground">
            {summary.disabledCount > 0
              ? t(`${summary.disabledCount} disabled`, `${summary.disabledCount} 个已禁用`)
              : t("Active & perceivable", "运行与配置正常")}
          </div>
        </div>
      </div>

      {/* Filter & Search Toolbar */}
      <div className="flex flex-col gap-2.5 lg:flex-row lg:items-center lg:justify-between">
        <div className="inline-flex flex-wrap items-center gap-1 self-start rounded-xl border border-border/75 bg-muted/35 p-1">
          {(
            [
              { key: "all", label: t(`All (${summary.total})`, `全部 (${summary.total})`) },
              {
                key: "official",
                label: t(
                  `Official (${summary.officialCount})`,
                  `官方提供 (${summary.officialCount})`,
                ),
              },
              {
                key: "user",
                label: t(`User MCP (${summary.userCount})`, `用户安装 (${summary.userCount})`),
              },
              ...(summary.managedAppCount > 0
                ? [
                    {
                      key: "botvis_app" as const,
                      label: t(
                        `Apps (${summary.managedAppCount})`,
                        `托管应用 (${summary.managedAppCount})`,
                      ),
                    },
                  ]
                : []),
            ] as const
          ).map((tab) => (
            <button
              key={tab.key}
              type="button"
              onClick={() => setProviderFilter(tab.key)}
              className={`cursor-pointer rounded-lg px-2.5 py-1.5 text-xs tabular-nums transition-colors ${
                providerFilter === tab.key
                  ? "bg-background font-medium text-foreground shadow-xs"
                  : "text-muted-foreground hover:bg-background/60 hover:text-foreground"
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="min-w-0 flex-1 sm:w-40 sm:flex-none">
            <Select
              value={domainFilter}
              onValueChange={(value) => {
                if (value) setDomainFilter(value as ConnectorDomainFilter);
              }}
            >
              <SelectTrigger size="sm">
                <SelectValue>
                  {domainFilter === "all"
                    ? t("All categories", "全部能力分类")
                    : getMcpDomainLabel(domainFilter, locale)}
                </SelectValue>
              </SelectTrigger>
              <SelectPopup align="end">
                <SelectItem value="all">{t("All categories", "全部能力分类")}</SelectItem>
                {domainCounts.map((entry) => (
                  <SelectItem key={entry.domain} value={entry.domain}>
                    {getMcpDomainLabel(entry.domain, locale)} ({entry.count})
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          </div>

          <div className="min-w-0 flex-1 sm:w-40 sm:flex-none">
            <Select
              value={sourceFilter}
              onValueChange={(value) => {
                if (value) setSourceFilter(value as ConnectorSourceFilter);
              }}
            >
              <SelectTrigger size="sm">
                <SelectValue>
                  {sourceFilter === "all"
                    ? t("All sources", "全部感知来源")
                    : (sourceClients.find((c) => c.client === sourceFilter)?.label ?? sourceFilter)}
                </SelectValue>
              </SelectTrigger>
              <SelectPopup align="end">
                <SelectItem value="all">{t("All sources", "全部感知来源")}</SelectItem>
                {sourceClients.map((client) => (
                  <SelectItem key={client.client} value={client.client}>
                    {client.label} ({client.count})
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          </div>

          <div className="relative w-full sm:w-56">
            <SearchIcon className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input
              size="sm"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t(
                "Search MCP, service, protocol...",
                "搜索 MCP、第三方服务、协议、来源...",
              )}
              className="pl-8 pr-7"
            />
            {query ? (
              <button
                type="button"
                onClick={() => setQuery("")}
                aria-label={t("Clear search", "清空搜索")}
                className="absolute top-1/2 right-2 -translate-y-1/2 cursor-pointer text-muted-foreground hover:text-foreground"
              >
                <XIcon className="size-3.5" />
              </button>
            ) : null}
          </div>
        </div>
      </div>

      {/* Main MCP Connectors Table */}
      <div className="@container overflow-x-auto rounded-xl border border-border/80 bg-card">
        {loading && !inventory ? (
          <div className="flex items-center justify-center py-16 text-xs text-muted-foreground">
            {t("Scanning MCP connectors...", "正在扫描本机与官方 MCP 连接器...")}
          </div>
        ) : filteredConnectors.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-2 py-16 text-center">
            <PlugIcon className="size-8 text-muted-foreground/45" />
            <div className="text-sm font-medium text-foreground">
              {t("No matching MCP connectors", "未找到匹配的 MCP 连接器")}
            </div>
            <p className="max-w-md text-xs text-muted-foreground">
              {t(
                "Try clearing filters, or click Add MCP to register a custom MCP server.",
                "请尝试清空筛选条件，或点击右上角「添加 MCP」注册自定义 MCP 服务。",
              )}
            </p>
          </div>
        ) : (
          <Table className="w-full">
            <TableHeader className="bg-muted/35">
              <TableRow className="hover:bg-transparent">
                <TableHead className="pl-4">{t("Connector / MCP", "连接器 / MCP 名称")}</TableHead>
                <TableHead className="hidden @3xl:table-cell">
                  {t("Services & Key Policy", "关联服务与密钥策略")}
                </TableHead>
                <TableHead className="hidden @5xl:table-cell">
                  {t("Category", "能力分类")}
                </TableHead>
                <TableHead className="hidden @4xl:table-cell">
                  {t("Provider & Source", "提供方与来源")}
                </TableHead>
                <TableHead className="hidden @5xl:table-cell">
                  {t("Transport & Endpoint", "协议与入口")}
                </TableHead>
                <TableHead className="hidden whitespace-nowrap @4xl:table-cell">
                  {t("Status", "状态")}
                </TableHead>
                <TableHead className="w-px whitespace-nowrap pr-4 text-right">
                  {t("Actions", "操作")}
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {filteredConnectors.map((item) => {
                const st = statusMeta(item.status, t);
                const title = localizedTitle(item, locale);
                const desc = localizedDescription(item, locale);
                const distinctSources = item.sources.filter(
                  (src, idx, arr) => arr.findIndex((o) => o.client === src.client) === idx,
                );
                const visibleSources = distinctSources.slice(0, 2);
                const extraSourceCount = Math.max(
                  0,
                  distinctSources.length - visibleSources.length,
                );
                const upstreamServices = item.upstreamServices ?? [];
                const visibleServices = upstreamServices.slice(0, 2);
                const extraServiceCount = Math.max(
                  0,
                  upstreamServices.length - visibleServices.length,
                );
                const keyPolicy = item.customKeyPolicy;
                const allowCustomKey = keyPolicy?.allowCustomKey ?? false;
                const policyProtocolLabel = keyPolicy
                  ? locale === "zh"
                    ? keyPolicy.protocolLabelZh
                    : keyPolicy.protocolLabelEn
                  : "";
                const policyReason = keyPolicy
                  ? locale === "zh"
                    ? keyPolicy.reasonZh || keyPolicy.reasonEn || ""
                    : keyPolicy.reasonEn || keyPolicy.reasonZh || ""
                  : "";
                const isCodexAudioGen = item.id === "official:audio.sfx";
                const codexAudioGen = item.codexAudioGen ?? null;
                const catalogEntry =
                  item.capabilityCode && !isCodexAudioGen
                    ? capCatalog?.capabilities.find((c) => c.code === item.capabilityCode)
                    : undefined;
                const capSummary =
                  item.capabilityCode && !isCodexAudioGen
                    ? resolveCapabilityDefaultDisplaySummary({
                        capability: item.capabilityCode,
                        slot: capConfig?.slots?.[item.capabilityCode],
                        catalogItem: catalogEntry,
                        locale,
                      })
                    : null;
                const displayDefaultLabel =
                  capSummary?.compactBadgeText ??
                  (item.modelSummary
                    ? t(`Default: ${item.modelSummary}`, `默认：${item.modelSummary}`)
                    : null);
                const hasOfficialFallbackWarning = Boolean(
                  capSummary?.isOfficialFallback || item.pricingNotice,
                );
                const hasSelectableGatewayModels = (catalogEntry?.models.length ?? 0) > 1;
                const manageableExternalSources =
                  item.category === "external_mcp" && !item.editable
                    ? item.sources.filter((src) => src.manageable && Boolean(src.configPath))
                    : [];
                const isSessionUnavailable = isConnectorUnavailableInSession(
                  item,
                  unavailableNameSet,
                );
                const itemRepairIssues =
                  repairIssuesByServer.get(item.name.trim().toLowerCase()) ?? [];

                return (
                  <TableRow
                    key={item.id}
                    data-mcp-connector-row={item.name}
                    data-mcp-session-unavailable={isSessionUnavailable ? "true" : undefined}
                    className={`group ${isSessionUnavailable ? "bg-amber-500/6 hover:bg-amber-500/10" : ""}`}
                  >
                    {/* Connector Name & Summary */}
                    <TableCell className="min-w-0 whitespace-normal py-3 pl-4">
                      <div className="flex min-w-0 flex-col gap-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-medium text-foreground">{title}</span>
                          <span className="@4xl:hidden">
                            <Badge variant={st.variant} size="sm">
                              {st.label}
                            </Badge>
                          </span>
                          {itemRepairIssues.length > 0 ? (
                            <Badge variant="warning" size="sm" className="gap-1">
                              <WrenchIcon className="size-2.5" />
                              <span>
                                {itemRepairIssues.some((i) => i.autoFixable)
                                  ? t("Broken path (fixable)", "路径失效 · 可修复")
                                  : t("Missing binary", "启动文件缺失")}
                              </span>
                            </Badge>
                          ) : null}
                          {isSessionUnavailable ? (
                            <Badge variant="warning" size="sm" className="gap-1">
                              <AlertTriangleIcon className="size-2.5" />
                              <span>{t("Unavailable in session", "当前会话不可用")}</span>
                            </Badge>
                          ) : null}
                          {title !== item.name ? (
                            <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
                              {item.name}
                            </code>
                          ) : null}
                          {item.toolNames.length > 0 ? (
                            <span className="rounded-md bg-muted/75 px-1.5 py-0.5 font-mono text-[10px] tabular-nums text-muted-foreground">
                              {item.toolNames.length} {t("tools", "工具")}
                            </span>
                          ) : null}
                          {item.managedLifecycleState ? (
                            <Badge
                              variant={managedLifecycleMeta(item.managedLifecycleState, t).variant}
                              size="sm"
                              data-mcp-managed-state={item.managedLifecycleState}
                            >
                              {managedLifecycleMeta(item.managedLifecycleState, t).label}
                            </Badge>
                          ) : null}
                          {(item.referencedByBots?.length ?? 0) > 0 ? (
                            <span
                              data-mcp-bot-refs={item.name}
                              className="inline-flex items-center gap-0.5 rounded-md bg-primary/10 px-1.5 py-0.5 text-[10px] font-medium tabular-nums text-primary"
                            >
                              <BotIcon className="size-2.5" />
                              {t(
                                `${item.referencedByBots.length} Bot(s)`,
                                `被 ${item.referencedByBots.length} 个 Bot 引用`,
                              )}
                            </span>
                          ) : null}
                        </div>
                        {desc ? (
                          <p className="line-clamp-1 text-[11px] text-muted-foreground">{desc}</p>
                        ) : null}
                        {isCodexAudioGen ? (
                          <div className="mt-1 flex flex-wrap items-center gap-1.5">
                            <span
                              data-codex-audiogen-status-pill=""
                              className={`inline-flex max-w-full items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] font-medium ${
                                codexAudioGen?.active
                                  ? "border-emerald-500/35 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
                                  : "border-border/75 bg-muted/50 text-muted-foreground"
                              }`}
                            >
                              <SparklesIcon className="size-3 shrink-0" />
                              <span className="truncate">
                                {codexAudioGen?.active
                                  ? t(
                                      `Auto-active · ${codexAudioGen.readyAccountCount} official Codex account(s) · 0 credits`,
                                      `自动启用 · ${codexAudioGen.readyAccountCount} 个官方 Codex 账号可用 · 0 积分`,
                                    )
                                  : codexAudioGen && !codexAudioGen.enabled
                                    ? t(
                                        `Disabled manually (${codexAudioGen.readyAccountCount} account(s) detected)`,
                                        `已手动关闭（本机 ${codexAudioGen.readyAccountCount} 个账号可用）`,
                                      )
                                    : t(
                                        "Inactive · Needs >=1 official non-relay Codex account",
                                        "未激活 · 需 ≥1 个官方非中转 Codex 账号",
                                      )}
                              </span>
                            </span>
                          </div>
                        ) : item.capabilityCode && displayDefaultLabel ? (
                          <div className="mt-1 flex flex-wrap items-center gap-1.5">
                            <Tooltip>
                              <TooltipTrigger
                                render={
                                  <button
                                    type="button"
                                    data-connector-default-model-pill={item.capabilityCode}
                                    onClick={() => setCredentialTarget(item)}
                                    className="inline-flex max-w-full cursor-pointer items-center gap-1 rounded-md border border-primary/25 bg-primary/5 px-2 py-0.5 text-[11px] font-medium text-foreground transition-colors hover:border-primary/45 hover:bg-primary/10"
                                  >
                                    <SlidersHorizontalIcon className="size-3 shrink-0 text-primary" />
                                    <span className="truncate">{displayDefaultLabel}</span>
                                  </button>
                                }
                              />
                              <TooltipPopup>
                                {t(
                                  "Click to adjust default model or custom API key",
                                  "点击调整全局默认模型、分辨率或自定义密钥",
                                )}
                              </TooltipPopup>
                            </Tooltip>
                            {hasOfficialFallbackWarning ? (
                              <span className="inline-flex items-center gap-0.5 rounded-md border border-amber-500/35 bg-amber-500/10 px-1.5 py-0.5 text-[10px] font-medium text-amber-800 dark:text-amber-300">
                                <AlertTriangleIcon className="size-2.5" />
                                <span>{t("High-Cost Fallback", "官方高价兜底")}</span>
                              </span>
                            ) : null}
                          </div>
                        ) : null}
                      </div>
                    </TableCell>

                    {/* Upstream Third-Party Services & Custom Key Policy */}
                    <TableCell className="hidden max-w-[220px] whitespace-normal py-3 @3xl:table-cell">
                      <div className="flex flex-col gap-1">
                        <div className="flex flex-wrap items-center gap-1">
                          {visibleServices.map((svc) => (
                            <McpUpstreamServiceBadge
                              key={`${svc.brand}:${svc.name}`}
                              service={svc}
                              locale={locale}
                              size="xs"
                            />
                          ))}
                          {extraServiceCount > 0 ? (
                            <span className="inline-flex items-center rounded-md bg-muted px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
                              +{extraServiceCount}
                            </span>
                          ) : null}
                        </div>
                        {keyPolicy ? (
                          <Tooltip>
                            <TooltipTrigger
                              render={
                                <div
                                  data-mcp-key-policy={allowCustomKey ? "customizable" : "locked"}
                                  className={`inline-flex items-center gap-1 text-[10px] ${
                                    allowCustomKey
                                      ? "text-emerald-700 dark:text-emerald-400"
                                      : "text-muted-foreground"
                                  }`}
                                >
                                  {allowCustomKey ? (
                                    <KeyRoundIcon className="size-2.5 shrink-0" />
                                  ) : (
                                    <LockIcon className="size-2.5 shrink-0" />
                                  )}
                                  <span className="truncate">
                                    {allowCustomKey
                                      ? item.providerKind === "official"
                                        ? t(
                                            `Custom Key · ${policyProtocolLabel}`,
                                            `可自定义密钥 · ${policyProtocolLabel}`,
                                          )
                                        : t("Custom Key / Env", "支持自定义密钥")
                                      : isCodexAudioGen
                                        ? t(
                                            "Zero-Config · Local Official Codex",
                                            "零配置 · 本机官方 Codex（0 积分）",
                                          )
                                        : item.capabilityCode
                                          ? t("Official Exclusive · Fixed", "官方专属 · 不可自定义")
                                          : item.providerKind === "official"
                                            ? t("Built-in · No Key", "本地内置 · 无需密钥")
                                            : policyProtocolLabel ||
                                              t("Managed in Client Config", "由外部客户端配置管理")}
                                  </span>
                                </div>
                              }
                            />
                            <TooltipPopup>{policyReason || policyProtocolLabel}</TooltipPopup>
                          </Tooltip>
                        ) : null}
                      </div>
                    </TableCell>

                    {/* Capability Domain Category */}
                    <TableCell className="hidden whitespace-nowrap py-3 @5xl:table-cell">
                      <Badge variant="outline" size="sm" data-mcp-domain-badge={item.domain}>
                        {getMcpDomainLabel(item.domain, locale)}
                      </Badge>
                    </TableCell>

                    {/* Provider & Detected Sources */}
                    <TableCell className="hidden max-w-[180px] whitespace-normal py-3 @4xl:table-cell">
                      <div className="flex flex-col gap-1">
                        <div>
                          {item.providerKind === "official" ? (
                            <Badge variant="info" size="sm" className="gap-1">
                              <SparklesIcon className="size-3" />
                              <span>{t("Official", "官方提供")}</span>
                            </Badge>
                          ) : item.providerKind === "botvis_app" ? (
                            <Badge variant="outline" size="sm" className="gap-1">
                              <ServerIcon className="size-3" />
                              <span>{t("Managed App", "托管应用")}</span>
                            </Badge>
                          ) : (
                            <Badge variant="secondary" size="sm" className="gap-1">
                              <PlugIcon className="size-3" />
                              <span>{t("User", "用户安装")}</span>
                            </Badge>
                          )}
                        </div>
                        <div className="flex flex-wrap items-center gap-1">
                          {visibleSources.map((src) => (
                            <span
                              key={`${src.client}:${src.scope}`}
                              className="inline-flex items-center rounded-md border border-border/70 bg-background px-1.5 py-0.5 text-[10px] font-medium text-foreground/85"
                            >
                              {src.client === "botvis_official"
                                ? t("Botvis Built-in", "Botvis 内置")
                                : src.client === "botvis_custom"
                                  ? t("Botvis Custom", "Botvis 自定义")
                                  : src.clientLabel}
                              {src.scope === "project" ? (
                                <span className="ml-1 text-muted-foreground">
                                  ({t("proj", "项目")})
                                </span>
                              ) : null}
                            </span>
                          ))}
                          {extraSourceCount > 0 ? (
                            <span className="inline-flex items-center rounded-md bg-muted px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
                              +{extraSourceCount}
                            </span>
                          ) : null}
                        </div>
                      </div>
                    </TableCell>

                    {/* Transport & Endpoint */}
                    <TableCell className="hidden max-w-[200px] py-3 @5xl:table-cell">
                      <div className="flex min-w-0 flex-col gap-0.5">
                        <div className="flex items-center gap-1.5">
                          <span className="inline-flex rounded-md bg-muted px-1.5 py-0.5 font-mono text-[10px] font-medium text-foreground/80">
                            {transportLabel(item.transport, t)}
                          </span>
                          {item.channelMode ? (
                            <span className="truncate text-[10px] text-muted-foreground">
                              {item.channelMode === "byok"
                                ? "BYOK"
                                : t("Official Channel", "官方通道")}
                            </span>
                          ) : null}
                        </div>
                        {item.endpointOrCommand ? (
                          <code className="truncate font-mono text-[11px] text-muted-foreground">
                            {item.endpointOrCommand}
                          </code>
                        ) : null}
                      </div>
                    </TableCell>

                    {/* Status */}
                    <TableCell className="hidden whitespace-nowrap py-3 @4xl:table-cell">
                      <Badge variant={st.variant} size="sm">
                        {st.label}
                      </Badge>
                    </TableCell>

                    {/* Actions */}
                    <TableCell className="w-px whitespace-nowrap py-3 pr-4 text-right">
                      <div className="inline-flex items-center justify-end gap-1.5">
                        {isCodexAudioGen ? (
                          <Switch
                            checked={codexAudioGen?.enabled !== false}
                            disabled={busyId === item.id}
                            data-codex-audiogen-toggle=""
                            aria-label={t(
                              "Toggle Codex AudioGen SFX",
                              "开启或关闭内置 Codex AudioGen 音效生成",
                            )}
                            onCheckedChange={(checked) =>
                              void handleToggleCodexAudioGen(item, checked)
                            }
                          />
                        ) : manageableExternalSources.length > 0 ? (
                          <>
                            <Switch
                              checked={item.status !== "disabled"}
                              disabled={busyId === item.id}
                              data-mcp-external-toggle={item.name}
                              aria-label={t(`Toggle ${item.name}`, `启用或禁用 ${item.name}`)}
                              onCheckedChange={(checked) =>
                                void handleToggleExternalSources(
                                  item,
                                  manageableExternalSources,
                                  checked,
                                )
                              }
                            />
                            <Button
                              size="icon-xs"
                              variant="ghost"
                              disabled={busyId === item.id}
                              data-mcp-external-delete={item.name}
                              aria-label={t(`Uninstall ${item.name}`, `卸载删除 ${item.name}`)}
                              onClick={() =>
                                setDeleteConfirmTarget({
                                  connector: item,
                                  sources: manageableExternalSources,
                                })
                              }
                            >
                              <Trash2Icon className="size-3.5 text-muted-foreground hover:text-destructive" />
                            </Button>
                          </>
                        ) : item.editable ? (
                          <>
                            <Switch
                              checked={item.status !== "disabled"}
                              disabled={busyId === item.id}
                              aria-label={t(`Toggle ${item.name}`, `启用或禁用 ${item.name}`)}
                              onCheckedChange={(checked) => void handleToggleCustom(item, checked)}
                            />
                            <Button
                              size="icon-xs"
                              variant="ghost"
                              disabled={busyId === item.id}
                              aria-label={t(`Delete ${item.name}`, `删除 ${item.name}`)}
                              onClick={() => void handleDeleteCustom(item)}
                            >
                              <Trash2Icon className="size-3.5 text-muted-foreground hover:text-destructive" />
                            </Button>
                          </>
                        ) : item.id === "official:feishu-sync" ? (
                          <Button
                            size="xs"
                            variant="ghost"
                            data-mcp-action-credential={item.name}
                            onClick={() => {
                              setCredentialTarget(item);
                            }}
                          >
                            <KeyRoundIcon className="size-3" />
                            <span>{t("Credentials", "凭据")}</span>
                          </Button>
                        ) : item.capabilityCode && allowCustomKey ? (
                          <Button
                            size="xs"
                            variant="ghost"
                            data-mcp-action-credential={item.name}
                            onClick={() => {
                              setCredentialTarget(item);
                            }}
                          >
                            <KeyRoundIcon className="size-3" />
                            <span>{t("Model / Key", "模型 / 密钥")}</span>
                          </Button>
                        ) : item.capabilityCode && hasSelectableGatewayModels ? (
                          <Button
                            size="xs"
                            variant="ghost"
                            data-mcp-action-model={item.name}
                            onClick={() => {
                              setCredentialTarget(item);
                            }}
                          >
                            <SlidersHorizontalIcon className="size-3" />
                            <span>{t("Model", "模型")}</span>
                          </Button>
                        ) : null}
                        <Button
                          size="xs"
                          variant="outline"
                          onClick={() => {
                            setCopiedSnippet(false);
                            setCopiedConfigPath(null);
                            setSelectedConnector(item);
                          }}
                        >
                          <EyeIcon className="size-3" />
                          <span>{t("Details", "详情")}</span>
                        </Button>
                      </div>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        )}
      </div>

      {/* Footer footnote */}
      <p className="text-[11px] text-muted-foreground">
        {t(
          "Botvis automatically perceives MCP configurations from ~/.claude.json, ~/.codex/config.toml, ~/.cursor/mcp.json, ~/.gemini/config/mcp_config.json, ~/.gemini/settings.json, ~/.config/opencode/opencode.json, ~/.kiro/settings/mcp.json, and workspace .mcp.json files. Secret values are never displayed.",
          "Botvis 自动感知 ~/.claude.json、~/.codex/config.toml、~/.cursor/mcp.json、~/.gemini/config/mcp_config.json、~/.gemini/settings.json、~/.config/opencode/opencode.json、~/.kiro/settings/mcp.json 以及已纳管项目中的 .mcp.json 配置；所有密钥与 Token 均已脱敏。",
        )}
      </p>

      {/* Connector Detail Dialog */}
      <Dialog
        open={selectedConnector !== null}
        onOpenChange={(open) => {
          if (!open) setSelectedConnector(null);
        }}
      >
        <DialogPopup className="max-w-xl">
          {selectedConnector ? (
            <>
              <DialogHeader>
                <DialogTitle className="flex flex-wrap items-center gap-2">
                  <span>{localizedTitle(selectedConnector, locale)}</span>
                  <Badge variant={statusMeta(selectedConnector.status, t).variant} size="sm">
                    {statusMeta(selectedConnector.status, t).label}
                  </Badge>
                </DialogTitle>
                <DialogDescription>
                  {localizedDescription(selectedConnector, locale)}
                </DialogDescription>
              </DialogHeader>

              <DialogPanel className="space-y-4">
                {localizedStatusReason(selectedConnector, t) ? (
                  <div className="rounded-lg border border-amber-500/30 bg-amber-500/8 px-3 py-2 text-xs text-amber-800 dark:text-amber-300">
                    {localizedStatusReason(selectedConnector, t)}
                  </div>
                ) : null}

                {selectedIssue ? (
                  <McpRepairButton
                    issues={[selectedIssue]}
                    disabled={busyId === selectedConnector.id}
                  />
                ) : null}
                <div className="grid grid-cols-2 gap-3 rounded-lg border border-border/70 bg-muted/25 p-3 text-xs">
                  <div>
                    <div className="text-[11px] text-muted-foreground">
                      {t("Server ID / Name", "服务标识")}
                    </div>
                    <code className="mt-0.5 block font-mono text-foreground">
                      {selectedConnector.name}
                    </code>
                  </div>
                  <div>
                    <div className="text-[11px] text-muted-foreground">
                      {t("Provider", "提供方")}
                    </div>
                    <div className="mt-0.5 font-medium text-foreground">
                      {selectedConnector.providerKind === "official"
                        ? t("Botvis Official", "Botvis 官方提供")
                        : selectedConnector.providerKind === "botvis_app"
                          ? t("Botvis Managed App", "Botvis 托管应用")
                          : t("User Installed MCP", "用户安装 MCP")}
                    </div>
                  </div>
                  <div>
                    <div className="text-[11px] text-muted-foreground">
                      {t("Category", "能力分类")}
                    </div>
                    <div className="mt-0.5 font-medium text-foreground">
                      {getMcpDomainLabel(selectedConnector.domain, locale)}
                    </div>
                  </div>
                  <div>
                    <div className="text-[11px] text-muted-foreground">
                      {t("Transport", "传输协议")}
                    </div>
                    <div className="mt-0.5 font-mono text-foreground">
                      {transportLabel(selectedConnector.transport, t)}
                    </div>
                  </div>
                  <div>
                    <div className="text-[11px] text-muted-foreground">
                      {t("Endpoint / Command", "入口地址 / 启动命令")}
                    </div>
                    <code className="mt-0.5 block break-all font-mono text-[11px] text-foreground">
                      {selectedConnector.endpointOrCommand ?? "-"}
                    </code>
                  </div>
                </div>

                {selectedConnector.id === "official:audio.sfx" &&
                selectedConnector.codexAudioGen ? (
                  <div className="space-y-3 rounded-lg border border-border/75 bg-muted/20 p-3">
                    <div className="flex items-center justify-between gap-3">
                      <div className="space-y-0.5">
                        <div className="text-xs font-medium text-foreground">
                          {t(
                            "Zero-Config Official Codex Account Pool",
                            "本机官方非中转 Codex 账号池（零配置）",
                          )}
                        </div>
                        <div className="text-[11px] text-muted-foreground">
                          {selectedConnector.codexAudioGen.active
                            ? t(
                                `Automatically active with ${selectedConnector.codexAudioGen.readyAccountCount} eligible official ChatGPT Codex account(s). Automatic rate-limit failover enabled; 0 credit cost.`,
                                `已自动激活：检测到 ${selectedConnector.codexAudioGen.readyAccountCount} 个合格的官方非中转 ChatGPT Codex 账号，支持限流自动切换，不消耗积分。`,
                              )
                            : selectedConnector.codexAudioGen.enabled
                              ? t(
                                  "Auto-activates as soon as at least 1 official non-relay ChatGPT Codex account with the audiogen plugin is detected.",
                                  "检测到 ≥1 个已登录且含 audiogen 插件的官方非中转 ChatGPT Codex 账号后自动激活。",
                                )
                              : t(
                                  "Currently switched off manually. Toggle back on to re-enable botvis_generate_sound.",
                                  "当前已手动关闭，重新开启后所有 Bot 即可调用 botvis_generate_sound。",
                                )}
                        </div>
                      </div>
                      <Switch
                        checked={selectedConnector.codexAudioGen.enabled}
                        disabled={busyId === selectedConnector.id}
                        aria-label={t(
                          "Toggle Codex AudioGen SFX",
                          "开启或关闭内置 Codex AudioGen 音效生成",
                        )}
                        onCheckedChange={(checked) =>
                          void handleToggleCodexAudioGen(selectedConnector, checked)
                        }
                      />
                    </div>

                    {selectedConnector.codexAudioGen.accounts.length > 0 ? (
                      <div className="space-y-1.5 border-t border-border/60 pt-2.5">
                        <div className="text-[11px] font-medium text-muted-foreground">
                          {t("Eligible Official Codex Accounts", "已识别可用官方 Codex 账号")} (
                          {selectedConnector.codexAudioGen.accounts.length})
                        </div>
                        <div className="space-y-1.5">
                          {selectedConnector.codexAudioGen.accounts.map((acc) => (
                            <div
                              key={acc.instanceId}
                              className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border/65 bg-background px-2.5 py-1.5 text-xs"
                            >
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className="font-medium text-foreground">
                                  {acc.displayName}
                                </span>
                                <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
                                  {acc.instanceId}
                                </code>
                                <span className="text-[11px] text-muted-foreground">
                                  {acc.homeLabel}
                                </span>
                              </div>
                              <div className="flex items-center gap-1.5">
                                {acc.pluginVersions.length > 0 ? (
                                  <Badge variant="outline" size="sm" className="font-mono">
                                    audiogen {acc.pluginVersions[acc.pluginVersions.length - 1]}
                                  </Badge>
                                ) : null}
                                {acc.cooldownUntil ? (
                                  <Badge variant="warning" size="sm">
                                    {t("Cooldown", "限流冷却中")}
                                  </Badge>
                                ) : (
                                  <Badge variant="success" size="sm">
                                    {t("Ready", "可用")}
                                  </Badge>
                                )}
                              </div>
                            </div>
                          ))}
                        </div>
                      </div>
                    ) : null}

                    <div className="border-t border-border/60 pt-2 text-[11px] text-muted-foreground">
                      {t(
                        "Scope: 48kHz stereo SFX, ambience, and pure instrumental soundtracks only (with .dat continuation & optional MP3 export via ffmpeg). Existing TTS voiceover and voice cloning remain unaffected.",
                        "适用范围：仅用于 48kHz 立体声音效、环境音与纯器乐配乐生成/续写（支持 .dat 续写与 ffmpeg 导出 MP3），不影响现有 AI 配音与声音克隆。",
                      )}
                    </div>
                  </div>
                ) : null}

                {/* Upstream Third-Party Services & Custom Key Policy */}
                {(selectedConnector.upstreamServices?.length ?? 0) > 0 ||
                selectedConnector.customKeyPolicy ? (
                  <div className="space-y-2.5 rounded-lg border border-border/75 bg-muted/20 p-3">
                    {(selectedConnector.upstreamServices?.length ?? 0) > 0 ? (
                      <div className="space-y-1.5">
                        <div className="text-[11px] font-medium text-muted-foreground">
                          {t("Upstream Third-Party Services", "关联第三方服务")}
                        </div>
                        <div className="flex flex-wrap items-center gap-1.5">
                          {selectedConnector.upstreamServices.map((svc) => (
                            <McpUpstreamServiceBadge
                              key={`${svc.brand}:${svc.name}`}
                              service={svc}
                              locale={locale}
                              size="sm"
                            />
                          ))}
                        </div>
                      </div>
                    ) : null}

                    {selectedConnector.customKeyPolicy ? (
                      <div className="space-y-1 border-t border-border/60 pt-2.5">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="text-[11px] font-medium text-muted-foreground">
                            {t("Custom API Key Policy", "自定义密钥策略")}
                          </span>
                          {selectedConnector.customKeyPolicy.allowCustomKey ? (
                            <Badge variant="success" size="sm" className="gap-1">
                              <KeyRoundIcon className="size-3" />
                              <span>{t("Customizable (BYOK)", "允许自定义密钥")}</span>
                            </Badge>
                          ) : (
                            <Badge variant="secondary" size="sm" className="gap-1">
                              <LockIcon className="size-3" />
                              <span>
                                {!selectedConnector.capabilityCode &&
                                selectedConnector.providerKind === "user"
                                  ? t("Managed in Client Config", "由外部客户端配置管理")
                                  : t("Not Customizable", "不可自定义（官方专属）")}
                              </span>
                            </Badge>
                          )}
                        </div>
                        <div className="flex flex-wrap items-center gap-1.5 text-xs text-foreground">
                          <span className="font-medium">
                            {locale === "zh"
                              ? selectedConnector.customKeyPolicy.protocolLabelZh
                              : selectedConnector.customKeyPolicy.protocolLabelEn}
                          </span>
                          {selectedConnector.customKeyPolicy.defaultEndpointPath ? (
                            <code className="rounded bg-background px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground ring-1 ring-border/60">
                              {selectedConnector.customKeyPolicy.defaultEndpointPath}
                            </code>
                          ) : null}
                        </div>
                        {(
                          locale === "zh"
                            ? selectedConnector.customKeyPolicy.reasonZh ||
                              selectedConnector.customKeyPolicy.reasonEn
                            : selectedConnector.customKeyPolicy.reasonEn ||
                              selectedConnector.customKeyPolicy.reasonZh
                        ) ? (
                          <p className="text-[11px] text-muted-foreground">
                            {locale === "zh"
                              ? selectedConnector.customKeyPolicy.reasonZh ||
                                selectedConnector.customKeyPolicy.reasonEn
                              : selectedConnector.customKeyPolicy.reasonEn ||
                                selectedConnector.customKeyPolicy.reasonZh}
                          </p>
                        ) : null}
                      </div>
                    ) : null}
                  </div>
                ) : null}

                {/* Referencing Bots */}
                {(selectedConnector.referencedByBots?.length ?? 0) > 0 ? (
                  <div className="space-y-1.5">
                    <div className="text-xs font-medium text-foreground">
                      {t("Referenced by Bots", "当前引用此连接器的 Bot")} (
                      {selectedConnector.referencedByBots.length})
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {selectedConnector.referencedByBots.map((ref) => (
                        <Badge
                          key={`${ref.botId}:${ref.slotKey}`}
                          variant="info"
                          size="sm"
                          className="gap-1"
                        >
                          <BotIcon className="size-3" />
                          <span>{ref.botName}</span>
                          <span className="opacity-70">({ref.slotKey})</span>
                        </Badge>
                      ))}
                    </div>
                  </div>
                ) : null}

                {/* Managed Gateway Lifecycle Panel */}
                {selectedConnector.managedConnector ? (
                  <div
                    data-mcp-managed-panel={selectedConnector.name}
                    className="space-y-2.5 rounded-lg border border-primary/25 bg-primary/5 p-3"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="space-y-0.5">
                        <div className="flex flex-wrap items-center gap-1.5 text-xs font-medium text-foreground">
                          <LayersIcon className="size-3.5 text-primary" />
                          <span>{t("Managed Lazy-Loading Gateway", "统一懒加载网关托管")}</span>
                          <Badge
                            variant={
                              managedLifecycleMeta(
                                selectedConnector.managedConnector.lifecycleState,
                                t,
                              ).variant
                            }
                            size="sm"
                          >
                            {
                              managedLifecycleMeta(
                                selectedConnector.managedConnector.lifecycleState,
                                t,
                              ).label
                            }
                          </Badge>
                        </div>
                        <div className="text-[11px] text-muted-foreground">
                          {t(
                            `Indexed tools: ${selectedConnector.managedConnector.indexedToolCount} · Gen #${selectedConnector.managedConnector.activeGeneration}`,
                            `已索引工具：${selectedConnector.managedConnector.indexedToolCount} · 代次 #${selectedConnector.managedConnector.activeGeneration}`,
                          )}
                          {selectedConnector.managedConnector.lastRefreshedAt
                            ? ` · ${selectedConnector.managedConnector.lastRefreshedAt}`
                            : ""}
                        </div>
                      </div>
                    </div>
                    {selectedConnector.managedConnector.lastError ? (
                      <div className="rounded-md border border-amber-500/35 bg-amber-500/10 px-2.5 py-1.5 text-[11px] text-amber-800 dark:text-amber-300">
                        {selectedConnector.managedConnector.lastError}
                      </div>
                    ) : null}
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Button
                        size="xs"
                        variant="outline"
                        disabled={busyId === selectedConnector.id}
                        onClick={() => void handleManagedRefresh(selectedConnector)}
                      >
                        <RefreshCwIcon className="size-3" />
                        <span>{t("Refresh Index", "刷新索引")}</span>
                      </Button>
                      <Button
                        size="xs"
                        variant="outline"
                        disabled={busyId === selectedConnector.id}
                        onClick={() =>
                          void handleManagedAction(
                            selectedConnector,
                            selectedConnector.managedConnector!.enabled
                              ? "disable_managed"
                              : "enable_managed",
                          )
                        }
                      >
                        <span>
                          {selectedConnector.managedConnector.enabled
                            ? t("Disable Managed", "停用托管")
                            : t("Enable Managed", "启用托管")}
                        </span>
                      </Button>
                      <Button
                        size="xs"
                        variant="outline"
                        disabled={busyId === selectedConnector.id}
                        onClick={() => void handleManagedAction(selectedConnector, "clear_cache")}
                      >
                        <span>{t("Clear Cache", "清除缓存")}</span>
                      </Button>
                      {selectedConnector.managedConnector.canRestoreDirect ? (
                        <Button
                          size="xs"
                          variant="outline"
                          disabled={busyId === selectedConnector.id}
                          onClick={() =>
                            void handleManagedAction(selectedConnector, "restore_direct")
                          }
                        >
                          <span>{t("Restore Direct", "恢复直连")}</span>
                        </Button>
                      ) : null}
                      <Button
                        size="xs"
                        variant="ghost"
                        disabled={busyId === selectedConnector.id}
                        onClick={() => void handleManagedAction(selectedConnector, "unmanage")}
                      >
                        <span className="text-destructive">{t("Unmanage", "解除托管")}</span>
                      </Button>
                    </div>
                  </div>
                ) : null}

                {/* Detected Config Sources */}
                <div className="space-y-1.5">
                  <div className="text-xs font-medium text-foreground">
                    {t("Detected Sources", "感知来源与配置文件")} (
                    {selectedConnector.sources.length})
                  </div>
                  <div className="space-y-1.5">
                    {selectedConnector.sources.map((src, idx) => (
                      <div
                        key={`${src.client}:${src.configPath ?? idx}:${src.projectPath ?? ""}`}
                        data-mcp-detail-source={`${src.client}:${selectedConnector.name}`}
                        className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/70 bg-background px-3 py-2 text-xs"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-1.5 font-medium text-foreground">
                            <span>{src.clientLabel}</span>
                            <Badge variant="outline" size="sm">
                              {src.scope === "builtin"
                                ? t("Built-in", "内置")
                                : src.scope === "project"
                                  ? t("Project", "项目级")
                                  : t("User", "用户级")}
                            </Badge>
                            {src.stashed ? (
                              <Badge variant="warning" size="sm">
                                {t("Stashed", "已暂存")}
                              </Badge>
                            ) : null}
                          </div>
                          {src.endpointOrCommand &&
                          src.endpointOrCommand !== selectedConnector.endpointOrCommand ? (
                            <code className="mt-0.5 block truncate font-mono text-[10px] text-amber-700 dark:text-amber-300">
                              {src.endpointOrCommand}
                            </code>
                          ) : null}
                          {src.configPath ? (
                            <div className="mt-0.5 flex items-center gap-1.5">
                              <code className="min-w-0 truncate font-mono text-[11px] text-muted-foreground">
                                {src.configPath}
                              </code>
                              <Button
                                size="xs"
                                variant="ghost"
                                className="h-5 shrink-0 px-1.5 text-[10px]"
                                onClick={() => void handleCopyConfigPath(src.configPath!)}
                              >
                                {copiedConfigPath === src.configPath ? (
                                  <>
                                    <CheckIcon className="size-2.5 text-emerald-500" />
                                    <span>{t("Copied", "已复制")}</span>
                                  </>
                                ) : (
                                  <>
                                    <CopyIcon className="size-2.5" />
                                    <span>{t("Copy path", "复制路径")}</span>
                                  </>
                                )}
                              </Button>
                            </div>
                          ) : null}
                        </div>
                        <div className="flex shrink-0 items-center gap-1.5">
                          <Badge variant={src.enabled ? "success" : "secondary"} size="sm">
                            {src.enabled ? t("Enabled", "已启用") : t("Disabled", "已禁用")}
                          </Badge>
                          {src.manageable && src.configPath ? (
                            <>
                              <Switch
                                checked={src.enabled}
                                disabled={busyId === selectedConnector.id}
                                aria-label={t(
                                  `Toggle ${selectedConnector.name} in ${src.clientLabel}`,
                                  `在 ${src.clientLabel} 中启用或禁用 ${selectedConnector.name}`,
                                )}
                                onCheckedChange={(checked) =>
                                  void handleToggleExternalSources(
                                    selectedConnector,
                                    [src],
                                    checked,
                                  )
                                }
                              />
                              <Button
                                size="icon-xs"
                                variant="ghost"
                                disabled={busyId === selectedConnector.id}
                                aria-label={t(
                                  `Uninstall ${selectedConnector.name} from ${src.clientLabel}`,
                                  `从 ${src.clientLabel} 中卸载 ${selectedConnector.name}`,
                                )}
                                onClick={() =>
                                  setDeleteConfirmTarget({
                                    connector: selectedConnector,
                                    sources: [src],
                                  })
                                }
                              >
                                <Trash2Icon className="size-3.5 text-muted-foreground hover:text-destructive" />
                              </Button>
                            </>
                          ) : null}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>

                {/* Tools */}
                {selectedConnector.toolNames.length > 0 ? (
                  <div className="space-y-1.5">
                    <div className="text-xs font-medium text-foreground">
                      {t("Known Tools", "已感知工具")} ({selectedConnector.toolNames.length})
                    </div>
                    <div className="flex max-h-32 flex-wrap gap-1.5 overflow-y-auto rounded-lg border border-border/70 bg-muted/20 p-2.5">
                      {selectedConnector.toolNames.map((tool) => (
                        <code
                          key={tool}
                          className="rounded bg-background px-1.5 py-0.5 font-mono text-[11px] text-foreground shadow-2xs ring-1 ring-border/60"
                        >
                          {tool}
                        </code>
                      ))}
                    </div>
                  </div>
                ) : null}

                {/* Env & Header Keys */}
                {selectedConnector.envKeys.length > 0 || selectedConnector.headerKeys.length > 0 ? (
                  <div className="space-y-1.5">
                    <div className="text-xs font-medium text-foreground">
                      {t(
                        "Credential / Environment Keys (values redacted)",
                        "环境变量与请求头键名（值已脱敏）",
                      )}
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {selectedConnector.envKeys.map((k) => (
                        <Badge key={`env:${k}`} variant="outline" size="sm" className="font-mono">
                          ENV: {k}
                        </Badge>
                      ))}
                      {selectedConnector.headerKeys.map((k) => (
                        <Badge key={`hdr:${k}`} variant="outline" size="sm" className="font-mono">
                          HEADER: {k}
                        </Badge>
                      ))}
                    </div>
                  </div>
                ) : null}

                {/* Copyable Config Snippet */}
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-medium text-foreground">
                      {t("Configuration Preview", "配置摘要预览")}
                    </span>
                    <Button
                      size="xs"
                      variant="ghost"
                      onClick={() => void handleCopySnippet(selectedConnector)}
                    >
                      {copiedSnippet ? (
                        <>
                          <CheckIcon className="size-3 text-emerald-500" />
                          <span>{t("Copied", "已复制")}</span>
                        </>
                      ) : (
                        <>
                          <CopyIcon className="size-3" />
                          <span>{t("Copy JSON", "复制 JSON")}</span>
                        </>
                      )}
                    </Button>
                  </div>
                  <pre className="max-h-44 overflow-auto rounded-lg border border-border/70 bg-muted/35 p-3 font-mono text-[11px] text-foreground">
                    {buildMcpSnippetPreview(selectedConnector)}
                  </pre>
                </div>
              </DialogPanel>

              <DialogFooter>
                {selectedConnector.id === "official:feishu-sync" ? (
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      const target = selectedConnector;
                      setSelectedConnector(null);
                      setCredentialTarget(target);
                    }}
                  >
                    <KeyRoundIcon className="size-3.5" />
                    <span>{t("Configure Credentials", "配置飞书凭据")}</span>
                  </Button>
                ) : selectedConnector.capabilityCode &&
                  selectedConnector.customKeyPolicy?.allowCustomKey ? (
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      const target = selectedConnector;
                      setSelectedConnector(null);
                      setCredentialTarget(target);
                    }}
                  >
                    <KeyRoundIcon className="size-3.5" />
                    <span>{t("Configure Model & Key", "配置默认模型与密钥")}</span>
                  </Button>
                ) : selectedConnector.id ===
                  "official:audio.sfx" ? null : selectedConnector.capabilityCode ? (
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      const target = selectedConnector;
                      setSelectedConnector(null);
                      setCredentialTarget(target);
                    }}
                  >
                    <SlidersHorizontalIcon className="size-3.5" />
                    <span>{t("View Official Model", "查看官方默认模型")}</span>
                  </Button>
                ) : null}
                <Button size="sm" onClick={() => setSelectedConnector(null)}>
                  {t("Close", "关闭")}
                </Button>
              </DialogFooter>
            </>
          ) : null}
        </DialogPopup>
      </Dialog>

      {/* Add Custom MCP Dialog */}
      <Dialog
        open={addOpen}
        onOpenChange={(open) => {
          setAddOpen(open);
          if (!open) setAddError(null);
        }}
      >
        <DialogPopup className="max-w-lg">
          <DialogHeader>
            <DialogTitle>{t("Add Custom MCP Connector", "添加自定义 MCP 连接器")}</DialogTitle>
            <DialogDescription>
              {t(
                "Register a custom STDIO, HTTP, or SSE MCP server in Botvis. Credentials are stored locally with 0600 permissions.",
                "在 Botvis 中登记你的自定义 STDIO / HTTP / SSE MCP 服务，凭据仅以 0600 权限保存在本机。",
              )}
            </DialogDescription>
          </DialogHeader>

          <DialogPanel className="space-y-3.5">
            {addError ? (
              <div className="rounded-lg border border-destructive/30 bg-destructive/8 px-3 py-2 text-xs text-destructive">
                {addError}
              </div>
            ) : null}

            <div className="grid gap-3 sm:grid-cols-2">
              <div className="grid gap-1">
                <label className="text-[11px] font-medium text-muted-foreground">
                  {t("Connector Name *", "MCP 服务名称 *")}
                </label>
                <Input
                  size="sm"
                  font="mono"
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  placeholder="my-mcp-server"
                />
              </div>
              <div className="grid gap-1">
                <label className="text-[11px] font-medium text-muted-foreground">
                  {t("Transport *", "传输协议 *")}
                </label>
                <Select
                  value={newTransport}
                  onValueChange={(v) => {
                    if (v === "stdio" || v === "http" || v === "sse") {
                      setNewTransport(v);
                    }
                  }}
                >
                  <SelectTrigger size="sm">
                    <SelectValue>{transportLabel(newTransport, t)}</SelectValue>
                  </SelectTrigger>
                  <SelectPopup align="start">
                    <SelectItem value="stdio">STDIO ({t("Local command", "本地命令")})</SelectItem>
                    <SelectItem value="http">HTTP ({t("Remote URL", "远程接口")})</SelectItem>
                    <SelectItem value="sse">SSE ({t("Server-Sent Events", "流式事件")})</SelectItem>
                  </SelectPopup>
                </Select>
              </div>
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <div className="grid gap-1">
                <label className="text-[11px] font-medium text-muted-foreground">
                  {t("Capability Category", "能力分类（防止替换错选）")}
                </label>
                <Select
                  value={newDomain}
                  onValueChange={(v) => {
                    if (v) setNewDomain(v as "auto" | McpConnectorDomain);
                  }}
                >
                  <SelectTrigger size="sm">
                    <SelectValue>
                      {newDomain === "auto"
                        ? t("Auto-detect from name & URL", "自动识别分类")
                        : getMcpDomainLabel(newDomain, locale)}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectPopup align="start">
                    <SelectItem value="auto">
                      {t("Auto-detect from name & URL", "自动识别分类")}
                    </SelectItem>
                    {MCP_CONNECTOR_DOMAINS.map((d) => (
                      <SelectItem key={d} value={d}>
                        {getMcpDomainLabel(d, locale)}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
              </div>
              <div className="grid gap-1">
                <label className="text-[11px] font-medium text-muted-foreground">
                  {t("Description (optional)", "简介说明（可选）")}
                </label>
                <Input
                  size="sm"
                  value={newDescription}
                  onChange={(e) => setNewDescription(e.target.value)}
                  placeholder={t("e.g. Internal analytics query MCP", "例如：内部数据分析查询 MCP")}
                />
              </div>
            </div>

            {newTransport === "stdio" ? (
              <div className="grid gap-3 sm:grid-cols-3">
                <div className="grid gap-1">
                  <label className="text-[11px] font-medium text-muted-foreground">
                    {t("Command *", "启动命令 *")}
                  </label>
                  <Input
                    size="sm"
                    font="mono"
                    value={newCommand}
                    onChange={(e) => setNewCommand(e.target.value)}
                    placeholder="npx"
                  />
                </div>
                <div className="grid gap-1 sm:col-span-2">
                  <label className="text-[11px] font-medium text-muted-foreground">
                    {t("Arguments (space-separated)", "命令参数（空格分隔）")}
                  </label>
                  <Input
                    size="sm"
                    font="mono"
                    value={newArgs}
                    onChange={(e) => setNewArgs(e.target.value)}
                    placeholder="-y @modelcontextprotocol/server-filesystem /path"
                  />
                </div>
              </div>
            ) : (
              <div className="grid gap-1">
                <label className="text-[11px] font-medium text-muted-foreground">
                  {t("Endpoint URL *", "服务 URL *")}
                </label>
                <Input
                  size="sm"
                  font="mono"
                  value={newUrl}
                  onChange={(e) => setNewUrl(e.target.value)}
                  placeholder="https://mcp.example.com/mcp"
                />
              </div>
            )}

            <div className="flex items-center justify-between gap-3 rounded-lg border border-border/70 bg-muted/20 px-3 py-2">
              <div>
                <div className="text-xs font-medium text-foreground">
                  {t("Allow Custom API Key / Credentials", "允许用户自定义密钥")}
                </div>
                <div className="text-[11px] text-muted-foreground">
                  {t(
                    "Declare whether users can supply their own API key or auth headers for this MCP.",
                    "声明该 MCP 是否基于标准协议开放用户填写自己的 API Key 或认证凭据。",
                  )}
                </div>
              </div>
              <Switch
                checked={newAllowCustomKey}
                onCheckedChange={setNewAllowCustomKey}
                aria-label={t("Allow custom API key", "允许自定义密钥")}
              />
            </div>

            <div className="grid gap-1">
              <label className="text-[11px] font-medium text-muted-foreground">
                {newTransport === "stdio"
                  ? t(
                      "Environment Variables (optional, KEY=VALUE per line)",
                      "环境变量（可选，每行一个 KEY=VALUE）",
                    )
                  : t(
                      "HTTP Headers (optional, Header=Value per line)",
                      "HTTP 请求头（可选，每行一个 Header=Value）",
                    )}
              </label>
              <Textarea
                rows={3}
                value={newKeyValues}
                onChange={(e) => setNewKeyValues(e.target.value)}
                placeholder={
                  newTransport === "stdio" ? "API_KEY=your_key" : "Authorization=Bearer your_token"
                }
                className="font-mono text-xs"
              />
            </div>
          </DialogPanel>

          <DialogFooter>
            <Button size="sm" variant="ghost" onClick={() => setAddOpen(false)}>
              {t("Cancel", "取消")}
            </Button>
            <Button
              size="sm"
              disabled={busyId === "create"}
              onClick={() => void handleCreateCustom()}
            >
              {busyId === "create" ? t("Saving...", "保存中...") : t("Add Connector", "确认添加")}
            </Button>
          </DialogFooter>
        </DialogPopup>
      </Dialog>

      <McpConnectorCredentialDialog
        connector={credentialTarget}
        onClose={() => setCredentialTarget(null)}
        onSaved={(message) => {
          setNotice({ kind: "ok", text: message });
          void loadInventory({ silent: true });
        }}
      />

      <McpOrganizeDialog
        open={organizeOpen}
        onOpenChange={setOrganizeOpen}
        onApplied={(message) => {
          setNotice({ kind: "ok", text: message });
          void loadInventory({ silent: true });
        }}
      />

      <McpGatewayMigrationDialog
        open={migrationOpen}
        onOpenChange={setMigrationOpen}
        onApplied={(message, migrationFailures) => {
          setNotice({
            kind: migrationFailures.length ? "error" : "ok",
            text: message,
            migrationFailures,
          });
          void loadInventory({ silent: true });
        }}
      />

      {/* Uninstall / Delete External MCP Confirmation Dialog */}
      <Dialog
        open={deleteConfirmTarget !== null}
        onOpenChange={(open) => {
          if (!open) setDeleteConfirmTarget(null);
        }}
      >
        <DialogPopup className="max-w-md" data-testid="mcp-delete-confirm-dialog">
          {deleteConfirmTarget ? (
            <>
              <DialogHeader>
                <DialogTitle className="flex items-center gap-2">
                  <Trash2Icon className="size-4 text-destructive" />
                  <span>
                    {t(
                      `Uninstall "${deleteConfirmTarget.connector.name}"?`,
                      `卸载删除「${deleteConfirmTarget.connector.name}」？`,
                    )}
                  </span>
                </DialogTitle>
                <DialogDescription>
                  {t(
                    "This removes the entry from the listed client config file(s). A local 0600 backup is saved automatically before modifying any file.",
                    "将从以下客户端配置文件中移除该 MCP 条目；修改前会自动在 Botvis 本地保存 0600 权限备份。",
                  )}
                </DialogDescription>
              </DialogHeader>
              <DialogPanel className="space-y-3 text-xs">
                {(deleteConfirmTarget.connector.referencedByBots?.length ?? 0) > 0 ? (
                  <div className="rounded-lg border border-amber-500/35 bg-amber-500/10 px-3 py-2 text-amber-800 dark:text-amber-300">
                    {t(
                      `Referenced by ${deleteConfirmTarget.connector.referencedByBots.length} Bot(s): ${deleteConfirmTarget.connector.referencedByBots.map((r) => r.botName).join(", ")}.`,
                      `注意：当前被以下 Bot 引用：${deleteConfirmTarget.connector.referencedByBots.map((r) => r.botName).join("、")}。`,
                    )}
                  </div>
                ) : null}
                <div className="space-y-1.5">
                  {deleteConfirmTarget.sources.map((src, idx) => (
                    <div
                      key={`${src.client}:${src.configPath ?? idx}:${src.projectPath ?? ""}`}
                      className="rounded-lg border border-border/70 bg-muted/30 px-2.5 py-2"
                    >
                      <div className="flex items-center gap-1.5 font-medium text-foreground">
                        <span>{src.clientLabel}</span>
                        <Badge variant="outline" size="sm">
                          {src.scope === "project" ? t("Project", "项目级") : t("User", "用户级")}
                        </Badge>
                      </div>
                      {src.configPath ? (
                        <code className="mt-0.5 block break-all font-mono text-[10px] text-muted-foreground">
                          {src.configPath}
                        </code>
                      ) : null}
                    </div>
                  ))}
                </div>
              </DialogPanel>
              <DialogFooter className="flex flex-wrap items-center justify-between gap-2">
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busyId === deleteConfirmTarget.connector.id}
                  onClick={() => {
                    const target = deleteConfirmTarget;
                    setDeleteConfirmTarget(null);
                    void handleToggleExternalSources(target.connector, target.sources, false);
                  }}
                >
                  {t("Disable instead", "改为临时禁用")}
                </Button>
                <div className="flex items-center gap-2">
                  <Button size="sm" variant="ghost" onClick={() => setDeleteConfirmTarget(null)}>
                    {t("Cancel", "取消")}
                  </Button>
                  <Button
                    size="sm"
                    variant="destructive"
                    data-mcp-delete-confirm-button=""
                    disabled={busyId === deleteConfirmTarget.connector.id}
                    onClick={() =>
                      void handleDeleteExternalSources(
                        deleteConfirmTarget.connector,
                        deleteConfirmTarget.sources,
                      )
                    }
                  >
                    {busyId === deleteConfirmTarget.connector.id
                      ? t("Removing...", "移除中...")
                      : t("Uninstall & Delete", "确认卸载删除")}
                  </Button>
                </div>
              </DialogFooter>
            </>
          ) : null}
        </DialogPopup>
      </Dialog>
    </div>
  );

  if (embedded) return body;

  return (
    <BotvisShell section="connectors" title={t("Connectors", "连接器")} actions={headerActions}>
      {body}
    </BotvisShell>
  );
}

export default function BotvisConnectorsView() {
  return <BotvisConnectorsContent embedded={false} />;
}

export function BotvisConnectorsSettingsPage() {
  return (
    <div
      className="topbar-scroll-fade scrollbar-gutter-both min-h-0 flex-1 overflow-y-auto p-4 pb-8 sm:p-6 sm:pb-10"
      data-settings-page-scroll
    >
      <BotvisConnectorsContent embedded />
    </div>
  );
}
