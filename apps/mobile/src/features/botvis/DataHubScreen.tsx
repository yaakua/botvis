import { StackActions, useNavigation } from "@react-navigation/native";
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
import { openSettings } from "../settings/settings-navigation";
import { botvisMobileApi } from "./api";
import type {
  MobileAssetHubPackage,
  MobileAssetHubProject,
  MobileBotAssetKind,
  MobileBotAssetRecord,
  MobileBotAssetStatus,
  MobileDataRow,
  MobileDataSpace,
  MobileLocalAssetHubStatus,
} from "./dataHub.types";
import { HostConnectionState } from "./HostConnectionState";
import { formatRelativeTime, useBotvisMobileLocale, useBotvisMobileText } from "./i18n";
import { usePrimaryBotvisEnvironment } from "./state";

type DataHubTab = "tables" | "files" | "hub";

const SYSTEM_TABLE_LABELS_ZH: Readonly<Record<string, string>> = {
  assets: "正式资产",
  projects: "项目",
  packages: "内容包",
  publish_records: "发布记录",
};

const ASSET_KIND_FILTERS: ReadonlyArray<{
  readonly value: "all" | MobileBotAssetKind;
  readonly en: string;
  readonly zh: string;
}> = [
  { value: "all", en: "All", zh: "全部" },
  { value: "image", en: "Images", zh: "图片" },
  { value: "video", en: "Videos", zh: "视频" },
  { value: "audio", en: "Audio", zh: "音频" },
  { value: "document", en: "Docs", zh: "文档" },
  { value: "markdown", en: "Markdown", zh: "文本/MD" },
  { value: "copy", en: "Copy", zh: "文案" },
];

function formatBytes(bytes?: number): string {
  if (!bytes || !Number.isFinite(bytes) || bytes <= 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatCellValue(value: unknown): string {
  if (value === null || value === undefined) return "-";
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "string") return value.trim() || "-";
  if (typeof value === "number") return String(value);
  if (Array.isArray(value)) {
    return value.map((item) => (typeof item === "string" ? item : JSON.stringify(item))).join(", ");
  }
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

export function DataHubScreen() {
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const t = useBotvisMobileText();
  const locale = useBotvisMobileLocale();

  const primaryEnv = usePrimaryBotvisEnvironment();
  const environmentId = primaryEnv.environmentId;

  const [activeTab, setActiveTab] = useState<DataHubTab>("tables");
  const [loading, setLoading] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Tab 1: Data Hub Spaces & Tables
  const [spaces, setSpaces] = useState<ReadonlyArray<MobileDataSpace>>([]);
  const [selectedSpaceId, setSelectedSpaceId] = useState<string>("hub");
  const [selectedTableId, setSelectedTableId] = useState<string>("");
  const [tableSearch, setTableSearch] = useState("");
  const [rows, setRows] = useState<ReadonlyArray<MobileDataRow>>([]);
  const [rowsTotal, setRowsTotal] = useState(0);
  const [loadingRows, setLoadingRows] = useState(false);
  const [selectedRow, setSelectedRow] = useState<MobileDataRow | null>(null);
  const [newRowModalOpen, setNewRowModalOpen] = useState(false);
  const [newRowValues, setNewRowValues] = useState<Record<string, string>>({});
  const [savingRow, setSavingRow] = useState(false);

  // Tab 2: Files & Bot Assets
  const [assets, setAssets] = useState<ReadonlyArray<MobileBotAssetRecord>>([]);
  const [assetKind, setAssetKind] = useState<"all" | MobileBotAssetKind>("all");
  const [assetQuery, setAssetQuery] = useState("");
  const [selectedAsset, setSelectedAsset] = useState<MobileBotAssetRecord | null>(null);
  const [assetBusyId, setAssetBusyId] = useState<string | null>(null);

  // Tab 3: Asset Hub Projects & Packages
  const [hubStatus, setHubStatus] = useState<MobileLocalAssetHubStatus | null>(null);
  const [hubProjects, setHubProjects] = useState<ReadonlyArray<MobileAssetHubProject>>([]);
  const [hubPackages, setHubPackages] = useState<ReadonlyArray<MobileAssetHubPackage>>([]);

  const tableSearchRef = useRef<TextInputInstance>(null);
  const assetSearchRef = useRef<TextInputInstance>(null);

  const currentSpace = useMemo(
    () => spaces.find((s) => s.id === selectedSpaceId) ?? spaces[0] ?? null,
    [selectedSpaceId, spaces],
  );

  const currentTable = useMemo(() => {
    if (!currentSpace) return null;
    return (
      currentSpace.tables.find((tb) => tb.id === selectedTableId) ??
      currentSpace.tables.find((tb) => !tb.system) ??
      currentSpace.tables[0] ??
      null
    );
  }, [currentSpace, selectedTableId]);

  const loadRows = useCallback(
    async (spaceId: string, tableId: string, search?: string) => {
      if (!environmentId || !primaryEnv.isConnected) return;
      setLoadingRows(true);
      const trimmedSearch = search?.trim();
      const queryParams = {
        spaceId,
        tableId,
        limit: 50,
        ...(trimmedSearch ? { search: trimmedSearch } : {}),
      };
      try {
        const res = await botvisMobileApi.queryDataHubRows(environmentId, queryParams);
        setRows(res.rows);
        setRowsTotal(res.total);
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      }
      setLoadingRows(false);
    },
    [environmentId, primaryEnv.isConnected],
  );

  const loadAll = useCallback(
    async (opts?: { readonly silent?: boolean }) => {
      if (!environmentId || !primaryEnv.isConnected) return;
      if (opts?.silent) setRefreshing(true);
      else setLoading(true);
      setError(null);
      try {
        const [spacesRes, assetsRes, statusRes, projectsRes, packagesRes] = await Promise.all([
          botvisMobileApi.listDataHubSpaces(environmentId).catch(() => []),
          botvisMobileApi.listBotAssets(environmentId, { limit: 100 }).catch(() => []),
          botvisMobileApi.getAssetHubStatus(environmentId),
          botvisMobileApi.listAssetHubProjects(environmentId),
          botvisMobileApi.listAssetHubPackages(environmentId),
        ]);
        setSpaces(spacesRes);
        setAssets(assetsRes);
        setHubStatus(statusRes);
        setHubProjects(projectsRes);
        setHubPackages(packagesRes);
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      }
      setLoading(false);
      setRefreshing(false);
    },
    [environmentId, primaryEnv.isConnected],
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- hydrates Data Hub spaces, assets, and projects when host connects
  useEffect(() => {
    if (!environmentId || !primaryEnv.isConnected) return;
    const timer = setTimeout(() => {
      void loadAll();
    }, 0);
    return () => clearTimeout(timer);
  }, [environmentId, loadAll, primaryEnv.isConnected]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- queries rows when active space/table changes
  useEffect(() => {
    if (!environmentId || !primaryEnv.isConnected || !currentSpace || !currentTable) return;
    const timer = setTimeout(() => {
      void loadRows(currentSpace.id, currentTable.id, tableSearch);
    }, 120);
    return () => clearTimeout(timer);
  }, [currentSpace, currentTable, environmentId, loadRows, primaryEnv.isConnected, tableSearch]);

  const filteredAssets = useMemo(() => {
    const q = assetQuery.trim().toLowerCase();
    return assets.filter((item) => {
      if (assetKind !== "all" && item.kind !== assetKind) return false;
      if (!q) return true;
      const hay = [
        item.title,
        item.previewText ?? "",
        item.contentText ?? "",
        item.mimeType,
        ...(item.tags ?? []),
      ]
        .join(" ")
        .toLowerCase();
      return hay.includes(q);
    });
  }, [assetKind, assetQuery, assets]);

  const handleInsertRow = async () => {
    if (!environmentId || !currentSpace || !currentTable || savingRow) return;
    setSavingRow(true);
    setError(null);
    const payloadValues: Record<string, unknown> = {};
    for (const field of currentTable.fields) {
      const raw = (newRowValues[field.id] ?? "").trim();
      if (!raw) continue;
      if (field.type === "number") {
        const num = Number(raw);
        payloadValues[field.id] = Number.isFinite(num) ? num : raw;
      } else if (field.type === "boolean") {
        payloadValues[field.id] = raw.toLowerCase() === "true" || raw === "1";
      } else {
        payloadValues[field.id] = raw;
      }
    }
    try {
      await botvisMobileApi.executeDataHub(environmentId, "insert", {
        spaceId: currentSpace.id,
        tableId: currentTable.id,
        values: payloadValues,
      });
      setNewRowModalOpen(false);
      setNewRowValues({});
      setNotice(t("Record added.", "已新增数据记录。"));
      await loadRows(currentSpace.id, currentTable.id, tableSearch);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
    setSavingRow(false);
  };

  const handleDeleteRow = async (rowId: string) => {
    if (!environmentId || !currentSpace || !currentTable) return;
    setError(null);
    try {
      await botvisMobileApi.executeDataHub(environmentId, "delete", {
        spaceId: currentSpace.id,
        tableId: currentTable.id,
        rowId,
      });
      setSelectedRow(null);
      setNotice(t("Record deleted.", "已删除数据记录。"));
      await loadRows(currentSpace.id, currentTable.id, tableSearch);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleUpdateAssetStatus = async (
    asset: MobileBotAssetRecord,
    nextStatus: MobileBotAssetStatus,
  ) => {
    if (!environmentId) return;
    setAssetBusyId(asset.id);
    setError(null);
    try {
      const updated = await botvisMobileApi.updateBotAsset(environmentId, asset.id, {
        status: nextStatus,
      });
      setAssets((prev) => prev.map((a) => (a.id === asset.id ? updated : a)));
      setSelectedAsset((prev) => (prev?.id === asset.id ? updated : prev));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
    setAssetBusyId(null);
  };

  const handleDeleteAsset = async (assetId: string) => {
    if (!environmentId) return;
    setAssetBusyId(assetId);
    setError(null);
    try {
      await botvisMobileApi.deleteBotAsset(environmentId, assetId);
      setAssets((prev) => prev.filter((a) => a.id !== assetId));
      setSelectedAsset(null);
      setNotice(t("Asset deleted.", "已删除素材文件。"));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
    setAssetBusyId(null);
  };

  const displaySpaceName = (space: MobileDataSpace) =>
    space.id === "hub" && space.name === "Data Hub" ? t("Data Hub", "默认空间") : space.name;

  const displayTableName = (table: {
    readonly id: string;
    readonly name: string;
    readonly system?: boolean;
  }) => (table.system ? t(table.name, SYSTEM_TABLE_LABELS_ZH[table.id] ?? table.name) : table.name);

  return (
    <View collapsable={false} style={{ flex: 1 }} className="flex-1 bg-screen">
      <AppBar
        title={t("Data Hub", "数据中心")}
        onBack={() => {
          if (navigation.canGoBack()) navigation.goBack();
          else navigation.dispatch(StackActions.replace("Home"));
        }}
        actions={
          primaryEnv.isConnected
            ? [
                {
                  accessibilityLabel: t("Refresh Data Hub", "刷新数据中心"),
                  icon: "arrow.clockwise",
                  onPress: () => void loadAll({ silent: true }),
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
          {/* Top Segmented Tabs: Tables / Files / Projects & Packs */}
          <View className="border-b border-border-subtle px-3.5 pt-2 pb-3">
            <View className="flex-row rounded-xl bg-subtle p-1">
              {(
                [
                  { id: "tables", en: "Tables", zh: "数据表" },
                  {
                    id: "files",
                    en: `Files (${assets.length})`,
                    zh: `文件素材 (${assets.length})`,
                  },
                  { id: "hub", en: "Projects", zh: "项目与内容包" },
                ] as const
              ).map((tab) => {
                const active = activeTab === tab.id;
                return (
                  <Pressable
                    key={tab.id}
                    accessibilityRole="tab"
                    accessibilityState={{ selected: active }}
                    onPress={() => {
                      void Haptics.selectionAsync();
                      setActiveTab(tab.id);
                    }}
                    className={cn(
                      "min-h-[36px] flex-1 items-center justify-center rounded-lg px-2",
                      active && "bg-card shadow-xs",
                    )}
                  >
                    <Text
                      textRole="caption"
                      className={cn(
                        active ? "font-t3-semibold text-foreground" : "text-foreground-muted",
                      )}
                    >
                      {t(tab.en, tab.zh)}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          </View>

          <ScrollView
            className="flex-1"
            showsVerticalScrollIndicator={false}
            contentContainerClassName="gap-3.5 px-3.5 pt-3.5"
            contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 16) + 20 }}
            refreshControl={
              <RefreshControl
                refreshing={refreshing}
                onRefresh={() => void loadAll({ silent: true })}
              />
            }
          >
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

            {/* TAB 1: Structured Data Tables */}
            {activeTab === "tables" ? (
              loading && spaces.length === 0 ? (
                <View className="items-center justify-center gap-3 py-16">
                  <AppActivityIndicator />
                  <Text textRole="caption" className="text-foreground-muted">
                    {t("Loading Data Hub tables...", "正在加载数据中心表结构...")}
                  </Text>
                </View>
              ) : spaces.length === 0 ? (
                <EmptyState
                  variant="plain"
                  title={t("No Data Spaces Yet", "暂无数据空间")}
                  detail={t(
                    "Spaces and tables created by your Bots or AI Apps will appear here.",
                    "你或 AI 应用创建的数据空间与业务表都会集中展示在这里。",
                  )}
                />
              ) : (
                <View className="gap-3">
                  {/* Space Selector */}
                  <View className="gap-1.5">
                    <Text textRole="micro" className="px-1 font-t3-semibold text-foreground-muted">
                      {t("DATA SPACES", "数据空间")}
                    </Text>
                    <ScrollView
                      horizontal
                      showsHorizontalScrollIndicator={false}
                      style={{ flexGrow: 0 }}
                      contentContainerClassName="gap-1.5"
                    >
                      {spaces.map((sp) => {
                        const active = currentSpace?.id === sp.id;
                        return (
                          <Pressable
                            key={sp.id}
                            accessibilityRole="button"
                            accessibilityState={{ selected: active }}
                            onPress={() => {
                              void Haptics.selectionAsync();
                              setSelectedSpaceId(sp.id);
                              setSelectedTableId("");
                            }}
                            style={{ minHeight: 34 }}
                            className={cn(
                              "flex-row items-center gap-1.5 rounded-lg px-3",
                              active ? "bg-primary" : "bg-subtle",
                            )}
                          >
                            <SymbolView
                              name="internaldrive"
                              size={12}
                              tintColorClassName={
                                active ? "accent-primary-foreground" : "accent-icon-muted"
                              }
                            />
                            <Text
                              textRole="caption"
                              className={cn(
                                "font-t3-medium tabular-nums",
                                active ? "text-primary-foreground" : "text-foreground-muted",
                              )}
                            >
                              {displaySpaceName(sp)} ({sp.tables.length})
                            </Text>
                          </Pressable>
                        );
                      })}
                    </ScrollView>
                  </View>

                  {/* Table Selector */}
                  {currentSpace && currentSpace.tables.length > 0 ? (
                    <View className="gap-1.5">
                      <Text
                        textRole="micro"
                        className="px-1 font-t3-semibold text-foreground-muted"
                      >
                        {t("TABLES", "数据表")}
                      </Text>
                      <ScrollView
                        horizontal
                        showsHorizontalScrollIndicator={false}
                        style={{ flexGrow: 0 }}
                        contentContainerClassName="gap-1.5"
                      >
                        {currentSpace.tables.map((tb) => {
                          const active = currentTable?.id === tb.id;
                          return (
                            <Pressable
                              key={tb.id}
                              accessibilityRole="button"
                              accessibilityState={{ selected: active }}
                              onPress={() => {
                                void Haptics.selectionAsync();
                                setSelectedTableId(tb.id);
                              }}
                              style={{ minHeight: 32 }}
                              className={cn(
                                "justify-center rounded-lg border px-3",
                                active
                                  ? "border-primary bg-primary/12"
                                  : "border-border-subtle bg-card",
                              )}
                            >
                              <Text
                                textRole="micro"
                                className={cn(
                                  "font-t3-medium",
                                  active ? "text-primary-text" : "text-foreground-muted",
                                )}
                              >
                                {displayTableName(tb)}
                              </Text>
                            </Pressable>
                          );
                        })}
                      </ScrollView>
                    </View>
                  ) : null}

                  {/* Active Table Toolbar & Records */}
                  {currentTable ? (
                    <View className="gap-2.5">
                      <View className="flex-row items-center gap-2">
                        <View className="flex-1">
                          <SearchField
                            inputRef={tableSearchRef}
                            autoFocus={false}
                            value={tableSearch}
                            onChangeText={setTableSearch}
                            placeholder={t("Filter records...", "筛选当前表记录...")}
                            accessibilityLabel={t("Filter table records", "筛选当前表记录")}
                            clearAccessibilityLabel={t("Clear filter", "清空筛选")}
                          />
                        </View>
                        {!currentTable.system ? (
                          <Pressable
                            accessibilityRole="button"
                            onPress={() => {
                              void Haptics.selectionAsync();
                              setNewRowValues({});
                              setNewRowModalOpen(true);
                            }}
                            style={{ minHeight: 40 }}
                            className="flex-row items-center gap-1 rounded-xl bg-primary px-3 active:opacity-80"
                          >
                            <SymbolView
                              name="plus"
                              size={13}
                              tintColorClassName="accent-primary-foreground"
                            />
                            <Text
                              textRole="caption"
                              className="font-t3-semibold text-primary-foreground"
                            >
                              {t("Add", "新增")}
                            </Text>
                          </Pressable>
                        ) : null}
                      </View>

                      <Text textRole="micro" className="px-1 text-foreground-muted">
                        {displayTableName(currentTable)} ·{" "}
                        {t(`${rowsTotal} record(s)`, `共 ${rowsTotal} 条记录`)} ·{" "}
                        {t(
                          `${currentTable.fields.length} field(s)`,
                          `${currentTable.fields.length} 列`,
                        )}
                      </Text>

                      {loadingRows ? (
                        <View className="items-center py-8">
                          <AppActivityIndicator />
                        </View>
                      ) : rows.length === 0 ? (
                        <EmptyState
                          variant="plain"
                          title={t("No Records", "暂无记录")}
                          detail={t(
                            "This table does not have matching rows yet.",
                            "当前数据表中暂无匹配的记录。",
                          )}
                        />
                      ) : (
                        <View className="gap-2.5">
                          {rows.map((row) => {
                            const visibleFields = currentTable.fields.slice(0, 4);
                            const primaryField = visibleFields[0];
                            const primaryVal = primaryField
                              ? formatCellValue(row.values[primaryField.id])
                              : row.id;
                            return (
                              <Pressable
                                key={row.id}
                                accessibilityRole="button"
                                onPress={() => {
                                  void Haptics.selectionAsync();
                                  setSelectedRow(row);
                                }}
                                className="gap-1.5 rounded-2xl border border-border-subtle bg-card p-3.5 active:opacity-80"
                              >
                                <View className="flex-row items-center justify-between gap-2">
                                  <Text
                                    textRole="footnote"
                                    numberOfLines={1}
                                    className="min-w-0 flex-1 font-t3-semibold text-foreground"
                                  >
                                    {primaryVal}
                                  </Text>
                                  <Text textRole="micro" className="text-foreground-muted">
                                    {formatRelativeTime(row.updatedAt, locale)}
                                  </Text>
                                </View>
                                {visibleFields.slice(1).map((field) => (
                                  <View key={field.id} className="flex-row items-start gap-2">
                                    <Text
                                      textRole="micro"
                                      className="w-24 shrink-0 text-foreground-muted"
                                      numberOfLines={1}
                                    >
                                      {field.name}
                                    </Text>
                                    <Text
                                      textRole="micro"
                                      numberOfLines={2}
                                      className="min-w-0 flex-1 text-foreground"
                                    >
                                      {formatCellValue(row.values[field.id])}
                                    </Text>
                                  </View>
                                ))}
                              </Pressable>
                            );
                          })}
                        </View>
                      )}
                    </View>
                  ) : null}
                </View>
              )
            ) : null}

            {/* TAB 2: Files & Bot Assets */}
            {activeTab === "files" ? (
              <View className="gap-3">
                <SearchField
                  inputRef={assetSearchRef}
                  autoFocus={false}
                  value={assetQuery}
                  onChangeText={setAssetQuery}
                  placeholder={t(
                    "Search files, media, or copy...",
                    "搜索文件、图片、视频或文案...",
                  )}
                  accessibilityLabel={t("Search files and assets", "搜索文件与素材")}
                  clearAccessibilityLabel={t("Clear search", "清空搜索")}
                />

                <ScrollView
                  horizontal
                  showsHorizontalScrollIndicator={false}
                  style={{ flexGrow: 0 }}
                  contentContainerClassName="gap-1.5"
                >
                  {ASSET_KIND_FILTERS.map((opt) => {
                    const active = assetKind === opt.value;
                    return (
                      <Pressable
                        key={opt.value}
                        accessibilityRole="button"
                        accessibilityState={{ selected: active }}
                        onPress={() => {
                          void Haptics.selectionAsync();
                          setAssetKind(opt.value);
                        }}
                        style={{ minHeight: 32 }}
                        className={cn(
                          "justify-center rounded-lg px-3",
                          active ? "bg-primary" : "bg-subtle",
                        )}
                      >
                        <Text
                          textRole="micro"
                          className={cn(
                            "font-t3-medium",
                            active ? "text-primary-foreground" : "text-foreground-muted",
                          )}
                        >
                          {t(opt.en, opt.zh)}
                        </Text>
                      </Pressable>
                    );
                  })}
                </ScrollView>

                {loading && assets.length === 0 ? (
                  <View className="items-center py-12">
                    <AppActivityIndicator />
                  </View>
                ) : filteredAssets.length === 0 ? (
                  <EmptyState
                    variant="plain"
                    title={t("No Files or Assets Yet", "暂无文件与素材")}
                    detail={t(
                      "Media, documents, and copy generated or saved by Bots appear here.",
                      "Bot 生成或归档的图片、视频、文档与文案资产会统一展示在这里。",
                    )}
                  />
                ) : (
                  <View className="gap-2.5">
                    {filteredAssets.map((asset) => (
                      <Pressable
                        key={asset.id}
                        accessibilityRole="button"
                        onPress={() => {
                          void Haptics.selectionAsync();
                          setSelectedAsset(asset);
                        }}
                        className="gap-1.5 rounded-xl border border-border-subtle bg-card p-3.5 active:opacity-80"
                      >
                        <View className="flex-row items-center justify-between gap-2">
                          <Text
                            textRole="footnote"
                            numberOfLines={1}
                            className="min-w-0 flex-1 font-t3-semibold text-foreground"
                          >
                            {asset.title}
                          </Text>
                          <View className="rounded-md bg-subtle px-2 py-0.5">
                            <Text textRole="micro" className="uppercase text-foreground-muted">
                              {asset.kind}
                            </Text>
                          </View>
                        </View>
                        {asset.previewText || asset.contentText ? (
                          <Text
                            textRole="caption"
                            numberOfLines={2}
                            className="text-foreground-muted"
                          >
                            {asset.previewText || asset.contentText}
                          </Text>
                        ) : null}
                        <View className="flex-row flex-wrap items-center gap-2 pt-0.5">
                          <Text textRole="micro" className="text-foreground-muted">
                            {asset.status === "starred"
                              ? t("Starred", "已标星")
                              : asset.status === "approved"
                                ? t("Approved", "已定稿")
                                : t("Draft", "草稿")}
                          </Text>
                          {asset.byteSize ? (
                            <Text textRole="micro" className="text-foreground-muted">
                              · {formatBytes(asset.byteSize)}
                            </Text>
                          ) : null}
                          <Text textRole="micro" className="text-foreground-muted">
                            · {formatRelativeTime(asset.updatedAt, locale)}
                          </Text>
                        </View>
                      </Pressable>
                    ))}
                  </View>
                )}
              </View>
            ) : null}

            {/* TAB 3: Asset Hub Projects & Packages */}
            {activeTab === "hub" ? (
              <View className="gap-3.5">
                {hubStatus ? (
                  <View className="gap-1 rounded-xl border border-border-subtle bg-card p-4">
                    <View className="flex-row items-center justify-between">
                      <Text textRole="footnote" className="font-t3-semibold text-foreground">
                        {t("Local Data & Asset Hub", "本机数据中心状态")}
                      </Text>
                      <View
                        className={cn(
                          "rounded-md px-2 py-0.5",
                          hubStatus.enabled ? "bg-emerald-500/15" : "bg-subtle",
                        )}
                      >
                        <Text
                          textRole="micro"
                          className={cn(
                            "font-t3-semibold",
                            hubStatus.enabled
                              ? "text-adaptive-emerald-700-300"
                              : "text-foreground-muted",
                          )}
                        >
                          {hubStatus.enabled ? t("Enabled", "已启用") : t("Disabled", "未启用")}
                        </Text>
                      </View>
                    </View>
                    {hubStatus.effectiveStorageDir ? (
                      <Text
                        textRole="micro"
                        numberOfLines={1}
                        className="font-mono text-foreground-muted"
                      >
                        {hubStatus.effectiveStorageDir}
                      </Text>
                    ) : null}
                  </View>
                ) : null}

                <View className="gap-2">
                  <Text textRole="caption" className="px-1 font-t3-semibold text-foreground-muted">
                    {t(`PROJECTS (${hubProjects.length})`, `资产项目（${hubProjects.length}）`)}
                  </Text>
                  {hubProjects.length === 0 ? (
                    <Text textRole="caption" className="px-1 text-foreground-muted">
                      {t("No Asset Hub projects yet.", "暂无资产项目。")}
                    </Text>
                  ) : (
                    hubProjects.map((proj) => (
                      <View
                        key={proj.id}
                        className="gap-1 rounded-xl border border-border-subtle bg-card p-3.5"
                      >
                        <Text textRole="footnote" className="font-t3-semibold text-foreground">
                          {proj.name}
                        </Text>
                        {proj.description ? (
                          <Text
                            textRole="micro"
                            numberOfLines={2}
                            className="text-foreground-muted"
                          >
                            {proj.description}
                          </Text>
                        ) : null}
                      </View>
                    ))
                  )}
                </View>

                <View className="gap-2">
                  <Text textRole="caption" className="px-1 font-t3-semibold text-foreground-muted">
                    {t(
                      `CONTENT PACKAGES (${hubPackages.length})`,
                      `内容包（${hubPackages.length}）`,
                    )}
                  </Text>
                  {hubPackages.length === 0 ? (
                    <Text textRole="caption" className="px-1 text-foreground-muted">
                      {t("No content packages yet.", "暂无内容包。")}
                    </Text>
                  ) : (
                    hubPackages.map((pkg) => (
                      <View
                        key={pkg.id}
                        className="gap-1 rounded-xl border border-border-subtle bg-card p-3.5"
                      >
                        <View className="flex-row items-center justify-between gap-2">
                          <Text
                            textRole="footnote"
                            numberOfLines={1}
                            className="min-w-0 flex-1 font-t3-semibold text-foreground"
                          >
                            {pkg.title}
                          </Text>
                          <View className="rounded-md bg-subtle px-2 py-0.5">
                            <Text textRole="micro" className="text-foreground-muted">
                              {pkg.status}
                            </Text>
                          </View>
                        </View>
                        {pkg.body_text ? (
                          <Text
                            textRole="micro"
                            numberOfLines={2}
                            className="text-foreground-muted"
                          >
                            {pkg.body_text}
                          </Text>
                        ) : null}
                      </View>
                    ))
                  )}
                </View>
              </View>
            ) : null}
          </ScrollView>
        </>
      )}

      {/* Row Detail Modal */}
      <Modal
        visible={selectedRow !== null}
        transparent
        animationType="fade"
        onRequestClose={() => setSelectedRow(null)}
      >
        <SafeAreaProvider style={{ flex: 1 }}>
          <View className="flex-1 justify-end bg-black/45">
            <SafeAreaView edges={["bottom"]} className="max-h-[82%] rounded-t-3xl bg-screen">
              <View className="flex-row items-center justify-between border-b border-border-subtle px-4 py-3.5">
                <Text textRole="headline" className="font-t3-bold text-foreground">
                  {t("Record Details", "记录详情")}
                </Text>
                <Pressable
                  accessibilityRole="button"
                  onPress={() => setSelectedRow(null)}
                  className="size-8 items-center justify-center rounded-full bg-subtle"
                >
                  <SymbolView name="xmark" size={14} tintColorClassName="accent-icon" />
                </Pressable>
              </View>
              {selectedRow && currentTable ? (
                <ScrollView contentContainerClassName="gap-3 p-4">
                  {currentTable.fields.map((field) => (
                    <View
                      key={field.id}
                      className="gap-1 rounded-xl border border-border-subtle bg-card p-3"
                    >
                      <Text textRole="micro" className="font-t3-semibold text-foreground-muted">
                        {field.name}
                      </Text>
                      <Text textRole="footnote" selectable className="text-foreground">
                        {formatCellValue(selectedRow.values[field.id])}
                      </Text>
                    </View>
                  ))}
                  {!currentTable.system ? (
                    <Button
                      fullWidth
                      tone="danger"
                      label={t("Delete Record", "删除记录")}
                      onPress={() => void handleDeleteRow(selectedRow.id)}
                    />
                  ) : null}
                </ScrollView>
              ) : null}
            </SafeAreaView>
          </View>
        </SafeAreaProvider>
      </Modal>

      {/* New Row Modal */}
      <Modal
        visible={newRowModalOpen}
        animationType="slide"
        presentationStyle={Platform.OS === "ios" ? "pageSheet" : "fullScreen"}
        onRequestClose={() => setNewRowModalOpen(false)}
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
                  {t("New Record", "新增数据记录")}
                </Text>
                <Pressable
                  accessibilityRole="button"
                  onPress={() => setNewRowModalOpen(false)}
                  className="size-8 items-center justify-center rounded-full bg-subtle"
                >
                  <SymbolView name="xmark" size={14} tintColorClassName="accent-icon" />
                </Pressable>
              </View>
              <ScrollView
                keyboardShouldPersistTaps="handled"
                className="flex-1"
                contentContainerClassName="gap-3.5 p-4 pb-8"
              >
                {(currentTable?.fields ?? []).map((field) => (
                  <View key={field.id} className="gap-1.5">
                    <Text textRole="caption" className="font-t3-semibold text-foreground">
                      {field.name}
                    </Text>
                    <TextInput
                      value={newRowValues[field.id] ?? ""}
                      onChangeText={(val) =>
                        setNewRowValues((prev) => ({ ...prev, [field.id]: val }))
                      }
                      placeholder={field.type}
                      placeholderTextColor="#888"
                      multiline={field.type === "longText"}
                      className="rounded-xl border border-border-subtle bg-card px-3.5 py-2.5 text-sm text-foreground"
                    />
                  </View>
                ))}
                <Button
                  fullWidth
                  tone="primary"
                  loading={savingRow}
                  label={t("Save Record", "保存记录")}
                  onPress={() => void handleInsertRow()}
                />
              </ScrollView>
            </SafeAreaView>
          </KeyboardAvoidingView>
        </SafeAreaProvider>
      </Modal>

      {/* Asset Detail Modal */}
      <Modal
        visible={selectedAsset !== null}
        transparent
        animationType="fade"
        onRequestClose={() => setSelectedAsset(null)}
      >
        <SafeAreaProvider style={{ flex: 1 }}>
          <View className="flex-1 justify-end bg-black/45">
            <SafeAreaView edges={["bottom"]} className="max-h-[82%] rounded-t-3xl bg-screen">
              <View className="flex-row items-center justify-between border-b border-border-subtle px-4 py-3.5">
                <Text
                  textRole="headline"
                  numberOfLines={1}
                  className="min-w-0 flex-1 pr-2 font-t3-bold text-foreground"
                >
                  {selectedAsset?.title}
                </Text>
                <Pressable
                  accessibilityRole="button"
                  onPress={() => setSelectedAsset(null)}
                  className="size-8 items-center justify-center rounded-full bg-subtle"
                >
                  <SymbolView name="xmark" size={14} tintColorClassName="accent-icon" />
                </Pressable>
              </View>
              {selectedAsset ? (
                <ScrollView contentContainerClassName="gap-3 p-4">
                  <View className="gap-1 rounded-xl border border-border-subtle bg-card p-3">
                    <Text textRole="micro" className="text-foreground-muted">
                      {selectedAsset.kind.toUpperCase()} · {selectedAsset.mimeType}
                      {selectedAsset.byteSize ? ` · ${formatBytes(selectedAsset.byteSize)}` : ""}
                    </Text>
                    {selectedAsset.localPath ? (
                      <Text textRole="micro" selectable className="font-mono text-foreground-muted">
                        {selectedAsset.localPath}
                      </Text>
                    ) : null}
                  </View>

                  {selectedAsset.contentText || selectedAsset.previewText ? (
                    <View className="rounded-xl border border-border-subtle bg-card p-3">
                      <Text textRole="footnote" selectable className="text-foreground">
                        {selectedAsset.contentText || selectedAsset.previewText}
                      </Text>
                    </View>
                  ) : null}

                  <View className="flex-row gap-2">
                    <View className="flex-1">
                      <Button
                        fullWidth
                        size="compact"
                        tone="secondary"
                        disabled={assetBusyId === selectedAsset.id}
                        label={
                          selectedAsset.status === "starred"
                            ? t("Unstar", "取消标星")
                            : t("Star", "标星")
                        }
                        onPress={() =>
                          void handleUpdateAssetStatus(
                            selectedAsset,
                            selectedAsset.status === "starred" ? "draft" : "starred",
                          )
                        }
                      />
                    </View>
                    <View className="flex-1">
                      <Button
                        fullWidth
                        size="compact"
                        tone="primary"
                        disabled={assetBusyId === selectedAsset.id}
                        label={
                          selectedAsset.status === "approved"
                            ? t("Approved", "已定稿")
                            : t("Approve", "设为定稿")
                        }
                        onPress={() => void handleUpdateAssetStatus(selectedAsset, "approved")}
                      />
                    </View>
                  </View>
                  <Button
                    fullWidth
                    size="compact"
                    tone="danger"
                    disabled={assetBusyId === selectedAsset.id}
                    label={t("Delete Asset", "删除素材")}
                    onPress={() => void handleDeleteAsset(selectedAsset.id)}
                  />
                </ScrollView>
              ) : null}
            </SafeAreaView>
          </View>
        </SafeAreaProvider>
      </Modal>
    </View>
  );
}
