import { LegendList } from "@legendapp/list/react-native";
import { StackActions, useNavigation } from "@react-navigation/native";
import {
  MCP_CONNECTOR_DOMAINS,
  collectDomainCounts,
  filterMcpConnectors,
  getMcpDomainLabel,
  type McpConnectorDomain,
} from "@t3tools/client-runtime/mcp-connectors";
import { useMessages } from "gt-react-native";
import {
  buildMcpRepair,
  connectorRepairIssue,
  gatewayRepairIssues,
  gatewayIssuesLabel,
  startupRepairIssues,
  mcpRepairReason,
  repairAction,
  repairHint,
  repairFailed,
  repairBotUnavailable,
  type McpRepairIssue,
} from "@t3tools/client-runtime/configuration-repair";
import * as Haptics from "expo-haptics";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  TextInput,
  type TextInputInstance,
  View,
} from "react-native";
import { SafeAreaProvider, SafeAreaView, useSafeAreaInsets } from "react-native-safe-area-context";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { AppBar } from "../../components/ui/AppBar";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { EmptyState } from "../../components/ui/EmptyState";
import { RefreshControl } from "../../components/ui/RefreshControl";
import { SearchField } from "../../components/ui/SearchField";
import { cn } from "../../lib/cn";
import { NativeScrollView } from "../../native/NativeScrollViewMarker";
import { openSettings } from "../settings/settings-navigation";
import { botvisMobileApi } from "./api";
import type {
  MobileMcpConnectorItem,
  MobileMcpConnectorSourceRef,
  MobileMcpConnectorStatus,
  MobileMcpConnectorTransport,
  MobileMcpConnectorsInventoryResponse,
} from "./connectors.types";
import { HostConnectionState } from "./HostConnectionState";
import { useBotvisMobileLocale, useBotvisMobileText } from "./i18n";
import { startMobileConfigurationRepair, usePrimaryBotvisEnvironment } from "./state";

function transportLabel(
  transport: MobileMcpConnectorTransport,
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
      return t("Streamable HTTP", "Streamable HTTP");
  }
}

function statusMeta(
  status: MobileMcpConnectorStatus,
  t: (en: string, zh: string) => string,
): { readonly label: string; readonly bgClass: string; readonly textClass: string } {
  switch (status) {
    case "ready":
      return {
        label: t("Ready", "已就绪"),
        bgClass: "bg-emerald-500/15",
        textClass: "text-adaptive-emerald-700-300",
      };
    case "requires_auth":
      return {
        label: t("Sign in required", "需登录"),
        bgClass: "bg-amber-500/15",
        textClass: "text-adaptive-amber-700-300",
      };
    case "needs_config":
      return {
        label: t("Needs setup", "待配置"),
        bgClass: "bg-amber-500/15",
        textClass: "text-adaptive-amber-700-300",
      };
    case "disabled":
      return {
        label: t("Disabled", "已禁用"),
        bgClass: "bg-subtle",
        textClass: "text-foreground-muted",
      };
  }
}

function ConnectorListSeparator() {
  return <View className="h-3" />;
}

export function ConnectorsScreen() {
  const navigation = useNavigation();
  const m = useMessages();
  const insets = useSafeAreaInsets();
  const t = useBotvisMobileText();
  const locale = useBotvisMobileLocale();
  const uiLocale: "en" | "zh" = locale === "zh" ? "zh" : "en";

  const primaryEnv = usePrimaryBotvisEnvironment();
  const environmentId = primaryEnv.environmentId;

  const [inventory, setInventory] = useState<MobileMcpConnectorsInventoryResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [query, setQuery] = useState("");
  const [providerFilter, setProviderFilter] = useState<"all" | "official" | "user" | "managed_app">(
    "all",
  );
  const [domainFilter, setDomainFilter] = useState<"all" | McpConnectorDomain>("all");
  const [expandedToolsId, setExpandedToolsId] = useState<string | null>(null);

  // Add custom MCP dialog state
  const [addModalOpen, setAddModalOpen] = useState(false);
  const [newName, setNewName] = useState("");
  const [newDesc, setNewDesc] = useState("");
  const [newTransport, setNewTransport] = useState<"http" | "sse" | "stdio">("http");
  const [newUrl, setNewUrl] = useState("");
  const [newCommand, setNewCommand] = useState("");
  const [newDomain, setNewDomain] = useState<McpConnectorDomain>("other");
  const [creating, setCreating] = useState(false);

  const searchInputRef = useRef<TextInputInstance>(null);

  const loadInventory = useCallback(
    async (opts?: { readonly silent?: boolean }) => {
      if (!environmentId || !primaryEnv.isConnected) return;
      if (opts?.silent) setRefreshing(true);
      else setLoading(true);
      setError(null);
      try {
        const res = await botvisMobileApi.listMcpConnectors(environmentId);
        setInventory(res);
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      }
      setLoading(false);
      setRefreshing(false);
    },
    [environmentId, primaryEnv.isConnected],
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads host MCP connectors inventory when connected
  useEffect(() => {
    if (!environmentId || !primaryEnv.isConnected) return;
    const timer = setTimeout(() => {
      void loadInventory();
    }, 0);
    return () => clearTimeout(timer);
  }, [environmentId, loadInventory, primaryEnv.isConnected]);

  const connectors = useMemo(() => inventory?.connectors ?? [], [inventory]);

  const gatewayIssues = useMemo(() => gatewayRepairIssues(connectors), [connectors]);
  const domainCounts = useMemo(() => collectDomainCounts(connectors), [connectors]);

  const filtered = useMemo(
    () =>
      filterMcpConnectors(connectors, {
        query,
        providerFilter,
        sourceFilter: "all",
        domainFilter,
      }),
    [connectors, domainFilter, providerFilter, query],
  );

  const [repairError, setRepairError] = useState<{ id: string; message: string } | null>(null);
  const handleRepair = async (id: string, issues: ReadonlyArray<McpRepairIssue>) => {
    if (!environmentId || busyId !== null) return;
    setBusyId(id);
    setRepairError(null);
    try {
      const opened = await startMobileConfigurationRepair(
        environmentId,
        buildMcpRepair(issues, m, id === "repair-gateway"),
      );
      if (!opened) {
        setRepairError({ id, message: m(repairBotUnavailable) });
      } else {
        navigation.dispatch(StackActions.push("Thread", opened));
      }
    } catch {
      setRepairError({ id, message: m(repairFailed) });
    }
    setBusyId(null);
  };

  const renderRepair = (id: string, issues: ReadonlyArray<McpRepairIssue>) => (
    <View className="gap-1.5">
      <Button
        size="compact"
        label={m(repairAction)}
        accessibilityHint={m(repairHint)}
        loading={busyId === id}
        disabled={busyId !== null}
        onPress={() => void handleRepair(id, issues)}
      />
      {repairError?.id === id ? (
        <Text textRole="caption" className="text-red-500">
          {repairError.message}
        </Text>
      ) : null}
    </View>
  );

  const handleToggleSource = async (
    connector: MobileMcpConnectorItem,
    source: MobileMcpConnectorSourceRef,
    nextEnabled: boolean,
  ) => {
    if (!environmentId) return;
    setBusyId(`${connector.id}:${source.clientLabel}:${source.serverName}`);
    setError(null);
    setNotice(null);
    const successMessage = nextEnabled
      ? t(
          `Enabled "${connector.name}" for ${source.clientLabel}.`,
          `已为 ${source.clientLabel} 启用「${connector.name}」。`,
        )
      : t(
          `Disabled "${connector.name}" for ${source.clientLabel}.`,
          `已为 ${source.clientLabel} 停用「${connector.name}」。`,
        );
    try {
      await botvisMobileApi.toggleMcpConnectorSources(environmentId, [source], nextEnabled);
      await loadInventory({ silent: true });
      setNotice(successMessage);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
    setBusyId(null);
  };

  const handleRefreshConnector = async (connector: MobileMcpConnectorItem) => {
    if (!environmentId || !connector.managedConnectorId) return;
    setBusyId(connector.id);
    setError(null);
    setNotice(null);
    try {
      await botvisMobileApi.refreshMcpConnector(environmentId, connector.managedConnectorId);
      await loadInventory({ silent: true });
      setNotice(
        t(`Refreshed "${connector.name}" tool index.`, `已刷新「${connector.name}」工具索引。`),
      );
    } catch (err) {
      await loadInventory({ silent: true });
      setError(err instanceof Error ? err.message : String(err));
    }
    setBusyId(null);
  };

  const handleDeleteCustom = async (connector: MobileMcpConnectorItem) => {
    if (!environmentId || !connector.editable) return;
    const rawId = connector.id.startsWith("custom:")
      ? connector.id.slice("custom:".length)
      : connector.id;
    setBusyId(connector.id);
    setError(null);
    setNotice(null);
    try {
      await botvisMobileApi.deleteCustomMcpConnector(environmentId, rawId);
      await loadInventory({ silent: true });
      setNotice(t(`Deleted "${connector.name}".`, `已删除自定义连接器「${connector.name}」。`));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
    setBusyId(null);
  };

  const handleCreateCustom = async () => {
    if (!environmentId || creating) return;
    const trimmedName = newName.trim();
    if (!trimmedName) {
      setError(t("Connector name is required.", "请填写连接器名称。"));
      return;
    }
    if (newTransport === "stdio" && !newCommand.trim()) {
      setError(t("Command is required for STDIO connectors.", "STDIO 类型必须填写启动命令。"));
      return;
    }
    if (newTransport !== "stdio" && !newUrl.trim()) {
      setError(t("Endpoint URL is required.", "请填写 MCP 服务地址 URL。"));
      return;
    }
    setCreating(true);
    setError(null);
    const commandParts = newCommand.trim().split(/\s+/u).filter(Boolean);
    const createPayload = {
      name: trimmedName,
      description: newDesc.trim() || undefined,
      domain: newDomain,
      transport: newTransport,
      ...(newTransport === "stdio"
        ? { command: commandParts[0], args: commandParts.slice(1) }
        : { url: newUrl.trim() }),
      enabled: true,
    } as const;
    try {
      await botvisMobileApi.createCustomMcpConnector(environmentId, createPayload);
      setAddModalOpen(false);
      setNewName("");
      setNewDesc("");
      setNewUrl("");
      setNewCommand("");
      await loadInventory({ silent: true });
      setNotice(t(`Added MCP connector "${trimmedName}".`, `已添加自定义 MCP「${trimmedName}」。`));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
    setCreating(false);
  };

  const summary = inventory?.summary;

  return (
    <View collapsable={false} style={{ flex: 1 }} className="flex-1 bg-screen">
      <AppBar
        title={t("Connectors & MCP", "连接器与 MCP")}
        onBack={() => {
          if (navigation.canGoBack()) navigation.goBack();
          else navigation.dispatch(StackActions.replace("Home"));
        }}
        actions={
          primaryEnv.isConnected
            ? [
                {
                  accessibilityLabel: t("Add MCP Connector", "添加 MCP 连接器"),
                  icon: "plus",
                  onPress: () => {
                    void Haptics.selectionAsync();
                    setAddModalOpen(true);
                  },
                },
                {
                  accessibilityLabel: t("Refresh", "刷新"),
                  icon: "arrow.clockwise",
                  onPress: () => void loadInventory({ silent: true }),
                },
              ]
            : undefined
        }
        hideBottomBorder
      />

      {!primaryEnv.hasConnections || !primaryEnv.isConnected ? (
        <View className="flex-1 items-center justify-center px-4 pb-8">
          <HostConnectionState
            connecting={primaryEnv.isConnecting}
            host={primaryEnv.hasConnections ? primaryEnv.label : null}
            onManage={() => openSettings(navigation, "SettingsEnvironments")}
          />
        </View>
      ) : (
        <>
          {/* Search + Filters */}
          <View className="gap-2.5 border-b border-border-subtle px-3.5 pt-2 pb-3">
            <SearchField
              inputRef={searchInputRef}
              autoFocus={false}
              value={query}
              onChangeText={setQuery}
              placeholder={t(
                "Search MCP servers, tools, or domains...",
                "搜索 MCP 服务、工具或领域...",
              )}
              accessibilityLabel={t("Search MCP connectors", "搜索 MCP 连接器")}
              clearAccessibilityLabel={t("Clear search", "清空搜索")}
            />

            {/* Provider Kind Filter */}
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              style={{ flexGrow: 0 }}
              contentContainerClassName="gap-1.5"
            >
              {(
                [
                  {
                    id: "all",
                    en: `All (${summary?.total ?? connectors.length})`,
                    zh: `全部 (${summary?.total ?? connectors.length})`,
                  },
                  {
                    id: "user",
                    en: `Local MCP (${summary?.userCount ?? 0})`,
                    zh: `本机 MCP (${summary?.userCount ?? 0})`,
                  },
                  {
                    id: "official",
                    en: `Official (${summary?.officialCount ?? 0})`,
                    zh: `官方内置 (${summary?.officialCount ?? 0})`,
                  },
                  {
                    id: "managed_app",
                    en: `Apps (${summary?.managedAppCount ?? 0})`,
                    zh: `托管应用 (${summary?.managedAppCount ?? 0})`,
                  },
                ] as const
              ).map((item) => {
                const active = providerFilter === item.id;
                return (
                  <Pressable
                    key={item.id}
                    accessibilityRole="button"
                    accessibilityState={{ selected: active }}
                    onPress={() => {
                      void Haptics.selectionAsync();
                      setProviderFilter(item.id);
                    }}
                    style={{ minHeight: 34 }}
                    className={cn(
                      "justify-center rounded-lg px-3",
                      active ? "bg-primary" : "bg-subtle",
                    )}
                  >
                    <Text
                      textRole="caption"
                      className={cn(
                        "font-t3-medium tabular-nums",
                        active ? "text-primary-foreground" : "text-foreground-muted",
                      )}
                    >
                      {t(item.en, item.zh)}
                    </Text>
                  </Pressable>
                );
              })}
            </ScrollView>

            {/* Domain Filter Pills */}
            {domainCounts.length > 0 ? (
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                style={{ flexGrow: 0 }}
                contentContainerClassName="gap-1.5"
              >
                <Pressable
                  accessibilityRole="button"
                  accessibilityState={{ selected: domainFilter === "all" }}
                  onPress={() => {
                    void Haptics.selectionAsync();
                    setDomainFilter("all");
                  }}
                  style={{ minHeight: 30 }}
                  className={cn(
                    "justify-center rounded-lg border px-2.5",
                    domainFilter === "all"
                      ? "border-primary bg-primary/12"
                      : "border-border-subtle bg-card",
                  )}
                >
                  <Text
                    textRole="micro"
                    className={cn(
                      "font-t3-medium",
                      domainFilter === "all" ? "text-primary-text" : "text-foreground-muted",
                    )}
                  >
                    {t("All Domains", "全部领域")}
                  </Text>
                </Pressable>
                {domainCounts.map((entry) => {
                  const active = domainFilter === entry.domain;
                  return (
                    <Pressable
                      key={entry.domain}
                      accessibilityRole="button"
                      accessibilityState={{ selected: active }}
                      onPress={() => {
                        void Haptics.selectionAsync();
                        setDomainFilter(entry.domain);
                      }}
                      style={{ minHeight: 30 }}
                      className={cn(
                        "justify-center rounded-lg border px-2.5",
                        active ? "border-primary bg-primary/12" : "border-border-subtle bg-card",
                      )}
                    >
                      <Text
                        textRole="micro"
                        className={cn(
                          "font-t3-medium tabular-nums",
                          active ? "text-primary-text" : "text-foreground-muted",
                        )}
                      >
                        {getMcpDomainLabel(entry.domain, uiLocale)} ({entry.count})
                      </Text>
                    </Pressable>
                  );
                })}
              </ScrollView>
            ) : null}
          </View>

          <LegendList
            data={filtered}
            keyExtractor={(item) => item.id}
            estimatedItemSize={190}
            extraData={{ expandedToolsId, busyId, uiLocale }}
            renderScrollComponent={NativeScrollView}
            showsVerticalScrollIndicator={false}
            style={{ flex: 1 }}
            contentContainerStyle={{
              paddingHorizontal: 14,
              paddingTop: 14,
              paddingBottom: Math.max(insets.bottom, 16) + 20,
            }}
            ItemSeparatorComponent={ConnectorListSeparator}
            refreshControl={
              <RefreshControl
                refreshing={refreshing}
                onRefresh={() => void loadInventory({ silent: true })}
              />
            }
            ListHeaderComponent={
              <View className="gap-3 pb-3">
                {/* Summary Strip */}
                <View className="flex-row items-center justify-between gap-2 rounded-xl border border-border-subtle bg-card px-4 py-3">
                  <View className="min-w-0 flex-1 flex-row items-center gap-2.5">
                    <SymbolView
                      name="cable.connector"
                      size={18}
                      tintColorClassName="accent-foreground-muted"
                    />
                    <View className="min-w-0 flex-1">
                      <Text
                        textRole="footnote"
                        className="font-t3-semibold tabular-nums text-foreground"
                      >
                        {t(
                          `${summary?.readyCount ?? 0} Ready / ${summary?.total ?? connectors.length} Total`,
                          `已就绪 ${summary?.readyCount ?? 0} / 共 ${summary?.total ?? connectors.length} 项`,
                        )}
                      </Text>
                      <Text textRole="micro" className="tabular-nums text-foreground-muted">
                        {t(
                          `Scanned ${summary?.scannedSources ?? 0} host MCP source(s)`,
                          `已自动发现主机 ${summary?.scannedSources ?? 0} 个 MCP 配置源`,
                        )}
                      </Text>
                    </View>
                  </View>
                  <Pressable
                    accessibilityRole="button"
                    onPress={() => {
                      void Haptics.selectionAsync();
                      setAddModalOpen(true);
                    }}
                    className="flex-row items-center gap-1 rounded-lg bg-primary px-3 py-1.5 active:opacity-80"
                  >
                    <SymbolView
                      name="plus"
                      size={12}
                      tintColorClassName="accent-primary-foreground"
                    />
                    <Text textRole="micro" className="font-t3-semibold text-primary-foreground">
                      {t("Add MCP", "添加")}
                    </Text>
                  </Pressable>
                </View>

                {/* Feedback Banners */}
                {notice ? (
                  <View className="rounded-xl border border-emerald-500/35 bg-emerald-500/10 px-3.5 py-2.5">
                    <Text textRole="caption" className="text-adaptive-emerald-700-300">
                      {notice}
                    </Text>
                  </View>
                ) : null}

                {error ? (
                  <View className="rounded-xl border border-red-500/35 bg-red-500/10 px-3.5 py-2.5">
                    <Text textRole="caption" className="text-red-500">
                      {error}
                    </Text>
                  </View>
                ) : null}

                {gatewayIssues.length > 0 ? (
                  <View className="gap-2 rounded-xl border border-amber-500/35 bg-amber-500/10 px-3.5 py-2.5">
                    <Text textRole="caption" className="font-t3-medium text-adaptive-amber-700-300">
                      {m(gatewayIssuesLabel)} ({gatewayIssues.length}) ·{" "}
                      {gatewayIssues.map((issue) => issue.serverName).join(", ")}
                    </Text>
                    {renderRepair("repair-gateway", gatewayIssues)}
                  </View>
                ) : null}
                {inventory?.repairIssues?.length ? (
                  <View className="gap-2 rounded-xl border border-amber-500/35 bg-amber-500/10 px-3.5 py-2.5">
                    <Text textRole="caption" className="font-t3-medium text-adaptive-amber-700-300">
                      {t(
                        `${inventory.repairIssues.length} host MCP config issue(s) detected (missing binary or stale path).`,
                        `检测到主机有 ${inventory.repairIssues.length} 项 MCP 配置异常（缺失可执行文件或过期路径）。`,
                      )}
                    </Text>
                    {renderRepair("repair-paths", startupRepairIssues(inventory.repairIssues))}
                  </View>
                ) : null}
              </View>
            }
            ListEmptyComponent={
              loading && connectors.length === 0 ? (
                <View className="items-center justify-center gap-3 py-16">
                  <AppActivityIndicator />
                  <Text textRole="caption" className="text-foreground-muted">
                    {t("Scanning host MCP connectors...", "正在扫描主机 MCP 连接器...")}
                  </Text>
                </View>
              ) : (
                <EmptyState
                  variant="plain"
                  title={t("No MCP Connectors Found", "暂无匹配的 MCP 连接器")}
                  detail={t(
                    "Add a custom MCP server or adjust your filters.",
                    "可点击右上角添加自定义 MCP 服务，或调整筛选条件。",
                  )}
                />
              )
            }
            renderItem={({ item }) => {
              const title =
                uiLocale === "zh"
                  ? item.titleZh || item.titleEn || item.name
                  : item.titleEn || item.titleZh || item.name;
              const desc =
                uiLocale === "zh"
                  ? item.descriptionZh || item.descriptionEn || ""
                  : item.descriptionEn || item.descriptionZh || "";
              const st = statusMeta(item.status, t);
              const issue = connectorRepairIssue(item);
              const toolsExpanded = expandedToolsId === item.id;
              const toolCount = item.indexedToolCount ?? item.toolNames.length;

              return (
                <View className="gap-2.5 rounded-xl border border-border-subtle bg-card p-4">
                  {/* Title & Status */}
                  <View className="flex-row items-start justify-between gap-2">
                    <View className="min-w-0 flex-1 gap-0.5">
                      <Text
                        textRole="footnote"
                        numberOfLines={1}
                        className="font-t3-semibold text-foreground"
                      >
                        {title}
                      </Text>
                      {title !== item.name ? (
                        <Text textRole="micro" numberOfLines={1} className="text-foreground-muted">
                          {item.name}
                        </Text>
                      ) : null}
                    </View>
                    <View className={cn("shrink-0 rounded-md px-2 py-0.5", st.bgClass)}>
                      <Text textRole="micro" className={cn("font-t3-semibold", st.textClass)}>
                        {st.label}
                      </Text>
                    </View>
                  </View>

                  {desc ? (
                    <Text
                      textRole="caption"
                      numberOfLines={2}
                      className="leading-relaxed text-foreground-muted"
                    >
                      {desc}
                    </Text>
                  ) : null}

                  {/* Badges */}
                  <View className="flex-row flex-wrap items-center gap-1.5">
                    <View className="rounded-md bg-subtle px-2 py-0.5">
                      <Text textRole="micro" className="text-foreground-muted">
                        {transportLabel(item.transport, t)}
                      </Text>
                    </View>
                    <View className="rounded-md bg-subtle px-2 py-0.5">
                      <Text textRole="micro" className="text-foreground-muted">
                        {getMcpDomainLabel(item.domain, uiLocale)}
                      </Text>
                    </View>
                    {toolCount > 0 ? (
                      <Pressable
                        accessibilityRole="button"
                        onPress={() =>
                          setExpandedToolsId((prev) => (prev === item.id ? null : item.id))
                        }
                        className="flex-row items-center gap-1 rounded-md bg-primary/12 px-2 py-0.5 active:opacity-75"
                      >
                        <Text
                          textRole="micro"
                          className="font-t3-medium tabular-nums text-primary-text"
                        >
                          {t(`${toolCount} tools`, `${toolCount} 个工具`)}
                        </Text>
                        <SymbolView
                          name={toolsExpanded ? "chevron.up" : "chevron.down"}
                          size={10}
                          tintColorClassName="accent-primary-text"
                        />
                      </Pressable>
                    ) : null}
                    {item.referencedByBots.length > 0 ? (
                      <View className="rounded-md bg-subtle px-2 py-0.5">
                        <Text textRole="micro" className="tabular-nums text-foreground-muted">
                          {t(
                            `Used by ${item.referencedByBots.length} Bot`,
                            `${item.referencedByBots.length} 个 Bot 绑定`,
                          )}
                        </Text>
                      </View>
                    ) : null}
                  </View>

                  {/* Endpoint or Command */}
                  {item.endpointOrCommand ? (
                    <View className="rounded-lg bg-screen px-2.5 py-1.5">
                      <Text
                        textRole="micro"
                        numberOfLines={1}
                        className="font-mono text-foreground-muted"
                      >
                        {item.endpointOrCommand}
                      </Text>
                    </View>
                  ) : null}

                  {issue ? (
                    <View className="gap-2">
                      {item.lastError ? (
                        <Text textRole="caption" className="text-adaptive-amber-700-300">
                          {m(mcpRepairReason(issue))}
                        </Text>
                      ) : null}
                      {renderRepair(`repair:${item.id}`, [issue])}
                    </View>
                  ) : null}

                  {/* Expandable Tools List */}
                  {toolsExpanded && item.toolNames.length > 0 ? (
                    <View className="flex-row flex-wrap gap-1 rounded-xl border border-border-subtle bg-screen p-2.5">
                      {item.toolNames.slice(0, 30).map((tool) => (
                        <View key={tool} className="rounded-md bg-subtle px-2 py-0.5">
                          <Text textRole="micro" className="font-mono text-foreground">
                            {tool}
                          </Text>
                        </View>
                      ))}
                      {item.toolNames.length > 30 ? (
                        <Text textRole="micro" className="px-1 text-foreground-muted">
                          +{item.toolNames.length - 30}
                        </Text>
                      ) : null}
                    </View>
                  ) : null}

                  {/* Detected Client Sources with Lightweight Pill Toggles */}
                  {item.sources.length > 0 ? (
                    <View className="gap-1.5 border-t border-border-subtle pt-2">
                      {item.sources.map((src, srcIdx) => {
                        const srcKey = `${item.id}:${src.clientLabel}:${src.serverName}:${src.configPath ?? srcIdx}`;
                        const toggleable = src.toggleable !== false && src.scope !== "system";
                        return (
                          <View
                            key={srcKey}
                            className="flex-row items-center justify-between gap-2"
                          >
                            <View className="min-w-0 flex-1">
                              <Text textRole="micro" className="font-t3-medium text-foreground">
                                {src.clientLabel}
                              </Text>
                              {src.configPath ? (
                                <Text
                                  textRole="micro"
                                  numberOfLines={1}
                                  className="text-foreground-muted"
                                >
                                  {src.configPath}
                                </Text>
                              ) : null}
                            </View>
                            {toggleable ? (
                              <Pressable
                                accessibilityRole="switch"
                                accessibilityState={{ checked: src.enabled }}
                                disabled={busyId !== null}
                                onPress={() => {
                                  void Haptics.selectionAsync();
                                  void handleToggleSource(item, src, !src.enabled);
                                }}
                                className={cn(
                                  "rounded-lg border px-2.5 py-1 active:opacity-75",
                                  src.enabled
                                    ? "border-emerald-500/35 bg-emerald-500/15"
                                    : "border-border-subtle bg-subtle",
                                )}
                              >
                                <Text
                                  textRole="micro"
                                  className={cn(
                                    "font-t3-semibold",
                                    src.enabled
                                      ? "text-adaptive-emerald-700-300"
                                      : "text-foreground-muted",
                                  )}
                                >
                                  {src.enabled ? t("On", "已启用") : t("Off", "已停用")}
                                </Text>
                              </Pressable>
                            ) : (
                              <Text textRole="micro" className="text-foreground-muted">
                                {src.enabled ? t("Active", "已启用") : t("Off", "未启用")}
                              </Text>
                            )}
                          </View>
                        );
                      })}
                    </View>
                  ) : null}

                  {/* Action Footer */}
                  {item.managedConnectorId || item.editable ? (
                    <View className="flex-row flex-wrap items-center gap-2 border-t border-border-subtle pt-2">
                      {item.managedConnectorId ? (
                        <Pressable
                          accessibilityRole="button"
                          disabled={busyId !== null}
                          onPress={() => void handleRefreshConnector(item)}
                          className="rounded-lg border border-border-subtle bg-screen px-2.5 py-1 active:opacity-75"
                        >
                          <Text textRole="micro" className="font-t3-medium text-foreground">
                            {busyId === item.id
                              ? t("Refreshing...", "刷新中...")
                              : t("Refresh Index", "刷新工具索引")}
                          </Text>
                        </Pressable>
                      ) : null}
                      {item.editable ? (
                        <Pressable
                          accessibilityRole="button"
                          disabled={busyId !== null}
                          onPress={() => void handleDeleteCustom(item)}
                          className="rounded-lg border border-red-500/30 bg-red-500/10 px-2.5 py-1 active:opacity-75"
                        >
                          <Text textRole="micro" className="font-t3-medium text-red-500">
                            {t("Delete", "删除")}
                          </Text>
                        </Pressable>
                      ) : null}
                    </View>
                  ) : null}
                </View>
              );
            }}
          />
        </>
      )}

      {/* Add Custom MCP Modal */}
      <Modal
        visible={addModalOpen}
        animationType="slide"
        presentationStyle={Platform.OS === "ios" ? "pageSheet" : "fullScreen"}
        onRequestClose={() => setAddModalOpen(false)}
      >
        <SafeAreaProvider style={{ flex: 1 }}>
          <KeyboardAvoidingView
            behavior={Platform.OS === "ios" ? "padding" : undefined}
            style={{ flex: 1 }}
            className="bg-screen"
          >
            <SafeAreaView
              edges={Platform.OS === "ios" ? ["bottom"] : ["top", "bottom"]}
              style={{ flex: 1 }}
            >
              <View className="flex-row items-center justify-between border-b border-border-subtle px-4 py-3">
                <Text textRole="headline" className="font-t3-bold text-foreground">
                  {t("Add Custom MCP", "添加自定义 MCP 连接器")}
                </Text>
                <Pressable
                  accessibilityRole="button"
                  onPress={() => setAddModalOpen(false)}
                  className="size-8 items-center justify-center rounded-full bg-subtle"
                >
                  <SymbolView name="xmark" size={14} tintColorClassName="accent-icon" />
                </Pressable>
              </View>

              <ScrollView
                keyboardShouldPersistTaps="handled"
                className="flex-1"
                contentContainerClassName="gap-4 p-4 pb-8"
              >
                <View className="gap-1.5">
                  <Text textRole="caption" className="font-t3-semibold text-foreground">
                    {t("Name", "服务名称")}
                  </Text>
                  <TextInput
                    value={newName}
                    onChangeText={setNewName}
                    placeholder={t("e.g. my-crm-mcp", "例如 my-crm-mcp")}
                    placeholderTextColor="#888"
                    className="rounded-xl border border-border-subtle bg-card px-3.5 py-2.5 text-sm text-foreground"
                  />
                </View>

                <View className="gap-1.5">
                  <Text textRole="caption" className="font-t3-semibold text-foreground">
                    {t("Transport", "传输协议")}
                  </Text>
                  <View className="flex-row gap-2">
                    {(["http", "sse", "stdio"] as const).map((tr) => {
                      const active = newTransport === tr;
                      return (
                        <Pressable
                          key={tr}
                          accessibilityRole="button"
                          onPress={() => setNewTransport(tr)}
                          className={cn(
                            "flex-1 items-center rounded-xl border py-2.5",
                            active
                              ? "border-primary bg-primary/15"
                              : "border-border-subtle bg-card",
                          )}
                        >
                          <Text
                            textRole="caption"
                            className={cn(
                              "uppercase",
                              active ? "font-t3-bold text-primary-text" : "text-foreground-muted",
                            )}
                          >
                            {tr}
                          </Text>
                        </Pressable>
                      );
                    })}
                  </View>
                </View>

                {newTransport === "stdio" ? (
                  <View className="gap-1.5">
                    <Text textRole="caption" className="font-t3-semibold text-foreground">
                      {t("Command & Arguments", "启动命令与参数")}
                    </Text>
                    <TextInput
                      value={newCommand}
                      onChangeText={setNewCommand}
                      autoCapitalize="none"
                      autoCorrect={false}
                      placeholder={t(
                        "e.g. npx -y @modelcontextprotocol/server-github",
                        "例如 npx -y @modelcontextprotocol/server-github",
                      )}
                      placeholderTextColor="#888"
                      className="rounded-xl border border-border-subtle bg-card px-3.5 py-2.5 text-sm text-foreground"
                    />
                  </View>
                ) : (
                  <View className="gap-1.5">
                    <Text textRole="caption" className="font-t3-semibold text-foreground">
                      {t("Endpoint URL", "服务 URL")}
                    </Text>
                    <TextInput
                      value={newUrl}
                      onChangeText={setNewUrl}
                      autoCapitalize="none"
                      autoCorrect={false}
                      keyboardType="url"
                      placeholder="https://example.com/mcp"
                      placeholderTextColor="#888"
                      className="rounded-xl border border-border-subtle bg-card px-3.5 py-2.5 text-sm text-foreground"
                    />
                  </View>
                )}

                <View className="gap-1.5">
                  <Text textRole="caption" className="font-t3-semibold text-foreground">
                    {t("Domain", "能力领域")}
                  </Text>
                  <View className="flex-row flex-wrap gap-1.5">
                    {MCP_CONNECTOR_DOMAINS.map((dom) => {
                      const active = newDomain === dom;
                      return (
                        <Pressable
                          key={dom}
                          accessibilityRole="button"
                          onPress={() => setNewDomain(dom)}
                          className={cn(
                            "rounded-lg border px-2.5 py-1.5",
                            active
                              ? "border-primary bg-primary/15"
                              : "border-border-subtle bg-card",
                          )}
                        >
                          <Text
                            textRole="micro"
                            className={cn(
                              active
                                ? "font-t3-semibold text-primary-text"
                                : "text-foreground-muted",
                            )}
                          >
                            {getMcpDomainLabel(dom, uiLocale)}
                          </Text>
                        </Pressable>
                      );
                    })}
                  </View>
                </View>

                <View className="gap-1.5">
                  <Text textRole="caption" className="font-t3-semibold text-foreground">
                    {t("Description (optional)", "说明（可选）")}
                  </Text>
                  <TextInput
                    value={newDesc}
                    onChangeText={setNewDesc}
                    placeholder={t(
                      "What does this MCP server provide?",
                      "简要说明该 MCP 提供的能力",
                    )}
                    placeholderTextColor="#888"
                    className="rounded-xl border border-border-subtle bg-card px-3.5 py-2.5 text-sm text-foreground"
                  />
                </View>

                <Button
                  fullWidth
                  tone="primary"
                  loading={creating}
                  label={t("Save MCP Connector", "保存并启用")}
                  onPress={() => void handleCreateCustom()}
                />
              </ScrollView>
            </SafeAreaView>
          </KeyboardAvoidingView>
        </SafeAreaProvider>
      </Modal>
    </View>
  );
}
