import {
  buildDeveloperSidebarTree,
  canAccessDeveloperCenter,
  type DeveloperSidebarAppEntry,
  type DeveloperSidebarTree,
} from "@t3tools/client-runtime/developer-center";
import type { EnvironmentId } from "@t3tools/contracts";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Modal, Pressable, View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { cn } from "../../lib/cn";
import { botvisMobileApi } from "./api";
import type {
  MobileDeveloperAccountState,
  MobileDeveloperAppOverviewItem,
  MobileDeveloperWorkspaceStatus,
  MobileSandboxEnvironmentInstance,
} from "./developerCenter.types";
import { useBotvisMobileText } from "./i18n";
import type { BotRosterItem } from "./types";

interface MobileCloudStoreLinkLike {
  readonly botId?: string | null | undefined;
  readonly listingId?: string | null | undefined;
  readonly slug?: string | null | undefined;
  readonly role: string;
  readonly publishedVersion?: string | null | undefined;
}

interface MobileCloudListingLike {
  readonly id: string;
  readonly slug: string;
  readonly name: string;
  readonly latestVersion?: string | null | undefined;
  readonly avatar?: string | null | undefined;
  readonly isOwner?: boolean | null | undefined;
  readonly status?: string | null | undefined;
  readonly reviewStatus?: string | null | undefined;
}

export function useMobileDeveloperAppsDirectory(params: {
  readonly environmentId: EnvironmentId | null;
  readonly isConnected: boolean;
  readonly isActive: boolean;
  readonly bots: ReadonlyArray<BotRosterItem>;
}): {
  readonly tree: DeveloperSidebarTree<BotRosterItem, MobileSandboxEnvironmentInstance>;
  readonly refresh: () => Promise<void>;
} {
  const { environmentId, isConnected, isActive, bots } = params;
  const [accountState, setAccountState] = useState<MobileDeveloperAccountState | null>(null);
  const [overviewApps, setOverviewApps] = useState<ReadonlyArray<MobileDeveloperAppOverviewItem>>(
    [],
  );
  const [ownedListings, setOwnedListings] = useState<ReadonlyArray<MobileCloudListingLike>>([]);
  const [localStoreLinks, setLocalStoreLinks] = useState<ReadonlyArray<MobileCloudStoreLinkLike>>(
    [],
  );
  const [workspaces, setWorkspaces] = useState<ReadonlyArray<MobileDeveloperWorkspaceStatus>>([]);
  const [sandboxes, setSandboxes] = useState<ReadonlyArray<MobileSandboxEnvironmentInstance>>([]);

  const refresh = useCallback(async () => {
    if (!environmentId || !isConnected) {
      setAccountState(null);
      setOverviewApps([]);
      setOwnedListings([]);
      setLocalStoreLinks([]);
      setWorkspaces([]);
      setSandboxes([]);
      return;
    }

    const acct = await botvisMobileApi.getAccountDeveloperState(environmentId);
    setAccountState(acct);
    if (!acct?.connected) {
      setOverviewApps([]);
      setOwnedListings([]);
      setLocalStoreLinks([]);
      setWorkspaces([]);
      setSandboxes([]);
      return;
    }

    const storeRes = await botvisMobileApi
      .listCloudBotStoreListings(environmentId, { limit: 100 })
      .catch(() => null);
    const links = storeRes?.localLinks ?? [];
    const owned = (storeRes?.items ?? []).filter((item) => item.isOwner === true);
    setLocalStoreLinks(links);
    setOwnedListings(owned);

    if (!canAccessDeveloperCenter(acct, links, owned)) {
      setOverviewApps([]);
      setWorkspaces([]);
      setSandboxes([]);
      return;
    }

    const [ovRes, wsRes, sbxRes] = await Promise.allSettled([
      botvisMobileApi.getDeveloperOverview(environmentId, "30d"),
      botvisMobileApi.listDeveloperWorkspaces(environmentId),
      botvisMobileApi.listDeveloperSandboxes(environmentId),
    ]);
    if (ovRes.status === "fulfilled") setOverviewApps(ovRes.value.apps);
    if (wsRes.status === "fulfilled") setWorkspaces(wsRes.value);
    if (sbxRes.status === "fulfilled") setSandboxes(sbxRes.value);
  }, [environmentId, isConnected]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads developer apps directory when host connects or Bots tab activates
  useEffect(() => {
    if (!isActive || !isConnected || !environmentId) return;
    const timer = setTimeout(() => {
      void refresh();
    }, 0);
    return () => clearTimeout(timer);
  }, [environmentId, isActive, isConnected, refresh]);

  const tree = useMemo(
    () =>
      buildDeveloperSidebarTree<BotRosterItem, MobileSandboxEnvironmentInstance>({
        accountState,
        overviewApps,
        ownedListings,
        workspaces,
        sandboxes,
        localStoreLinks,
        bots,
      }),
    [accountState, bots, localStoreLinks, overviewApps, ownedListings, sandboxes, workspaces],
  );

  return { tree, refresh };
}

export interface MobileDeveloperAppsDirectorySectionProps {
  readonly environmentId: EnvironmentId | null;
  readonly tree: DeveloperSidebarTree<BotRosterItem, MobileSandboxEnvironmentInstance>;
  readonly onOpenBot: (bot: BotRosterItem) => void;
  readonly onRefresh: () => Promise<void>;
  readonly onRefreshBots: () => Promise<void>;
}

export function MobileDeveloperAppsDirectorySection({
  environmentId,
  tree,
  onOpenBot,
  onRefresh,
  onRefreshBots,
}: MobileDeveloperAppsDirectorySectionProps) {
  const t = useBotvisMobileText();
  const [rootExpanded, setRootExpanded] = useState(true);
  const [devExpanded, setDevExpanded] = useState(true);
  const [testExpanded, setTestExpanded] = useState(true);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [checkoutTarget, setCheckoutTarget] =
    useState<DeveloperSidebarAppEntry<BotRosterItem> | null>(null);

  if (!tree.visible) return null;

  const handleCheckout = async (app: DeveloperSidebarAppEntry<BotRosterItem>) => {
    if (!environmentId || !app.listingId || busyKey) return;
    setBusyKey(`checkout:${app.slug}`);
    setError(null);
    try {
      await botvisMobileApi.checkoutDeveloperWorkspace(environmentId, app.slug, {
        listingId: app.listingId,
        slug: app.slug,
      });
      await Promise.all([onRefreshBots(), onRefresh()]);
      setCheckoutTarget(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
    setBusyKey(null);
  };

  const handleToggleSandbox = async (
    sbx: MobileSandboxEnvironmentInstance,
    action: "start" | "stop",
  ) => {
    if (!environmentId || busyKey) return;
    setBusyKey(`sbx:${action}:${sbx.id}`);
    setError(null);
    try {
      if (action === "start") {
        await botvisMobileApi.startDeveloperSandbox(environmentId, {
          mode: sbx.mode,
          profileId: sbx.profileId,
          label: sbx.label,
          inheritHostMcp: sbx.inheritHostMcp,
        });
      } else {
        await botvisMobileApi.stopDeveloperSandbox(environmentId, sbx.id);
      }
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
    setBusyKey(null);
  };

  const handleQuickStartSandbox = async (mode: "persistent" | "fresh") => {
    if (!environmentId || busyKey) return;
    setBusyKey(`sbx:new:${mode}`);
    setError(null);
    const firstLinked = tree.devApps.find((app) => app.linked);
    const payload = firstLinked
      ? { mode, inheritHostMcp: true, autoSideloadSlug: firstLinked.slug }
      : { mode, inheritHostMcp: true };
    try {
      await botvisMobileApi.startDeveloperSandbox(environmentId, payload);
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
    setBusyKey(null);
  };

  const testCount = tree.testSandboxes.length + tree.testBots.length;

  return (
    <>
      <View className="mx-3.5 mb-2.5 overflow-hidden rounded-[18px] border border-border-subtle bg-card">
        {/* Level 1: Developer Apps */}
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded: rootExpanded }}
          onPress={() => setRootExpanded((prev) => !prev)}
          className="min-h-[44px] flex-row items-center gap-2 px-3.5 py-2.5 active:bg-subtle/70"
        >
          <SymbolView
            name={rootExpanded ? "chevron.down" : "chevron.right"}
            size={12}
            tintColorClassName="accent-icon-muted"
          />
          <SymbolView
            name="chevron.left.forwardslash.chevron.right"
            size={14}
            tintColorClassName="accent-icon"
          />
          <Text textRole="footnote" className="min-w-0 flex-1 font-t3-semibold text-foreground">
            {t("Developer Apps", "开发者应用")}
          </Text>
          {tree.runningSandboxCount > 0 ? (
            <View className="flex-row items-center gap-1 rounded-full bg-emerald-500/15 px-2 py-0.5">
              <View className="size-1.5 rounded-full bg-emerald-500" />
              <Text textRole="micro" className="font-mono font-t3-semibold text-emerald-600">
                {tree.runningSandboxCount}
              </Text>
            </View>
          ) : null}
          <Text textRole="micro" className="font-mono font-t3-medium text-foreground-tertiary">
            {tree.devApps.length}
          </Text>
        </Pressable>

        {rootExpanded ? (
          <View className="ml-4 border-l border-border-subtle pl-1.5 pb-1.5">
            {error ? (
              <View className="mx-2 mb-1.5 rounded-lg bg-red-500/10 px-2.5 py-1.5">
                <Text textRole="micro" className="text-red-500">
                  {error}
                </Text>
              </View>
            ) : null}

            {/* Level 2A: Development (开发环境) */}
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ expanded: devExpanded }}
              onPress={() => setDevExpanded((prev) => !prev)}
              className="min-h-[40px] flex-row items-center gap-2 px-2.5 py-2 active:bg-subtle/70"
            >
              <SymbolView
                name={devExpanded ? "chevron.down" : "chevron.right"}
                size={11}
                tintColorClassName="accent-icon-muted"
              />
              <SymbolView
                name="wrench.and.screwdriver"
                size={13}
                tintColorClassName="accent-icon-muted"
              />
              <Text
                textRole="caption"
                className="min-w-0 flex-1 font-t3-semibold text-foreground-secondary"
              >
                {t("Development", "开发环境")}
              </Text>
              <Text textRole="micro" className="font-mono text-foreground-tertiary">
                {tree.devApps.length}
              </Text>
            </Pressable>

            {devExpanded ? (
              <View className="ml-3 border-l border-border-subtle pl-2 pr-2.5 pb-1">
                {tree.devApps.length === 0 ? (
                  <Text textRole="caption" className="py-1.5 text-foreground-tertiary">
                    {t("No developer apps yet.", "暂无开发者应用")}
                  </Text>
                ) : (
                  tree.devApps.map((app) => (
                    <Pressable
                      key={app.slug}
                      onPress={() => {
                        if (app.linkedBot) {
                          onOpenBot(app.linkedBot);
                        } else {
                          setError(null);
                          setCheckoutTarget(app);
                        }
                      }}
                      className="min-h-[42px] flex-row items-center justify-between gap-2 rounded-xl px-2 py-2 active:bg-subtle/70"
                    >
                      <View className="min-w-0 flex-1">
                        <View className="flex-row items-center gap-1.5">
                          <Text
                            textRole="footnote"
                            numberOfLines={1}
                            className="min-w-0 flex-1 font-t3-medium text-foreground"
                          >
                            {app.name}
                          </Text>
                          {!app.linked ? (
                            <View className="rounded bg-subtle px-1.5 py-0.5">
                              <Text textRole="micro" className="text-foreground-muted">
                                {t("Cloud", "未检出")}
                              </Text>
                            </View>
                          ) : app.dirtyFileCount > 0 ? (
                            <View className="size-1.5 rounded-full bg-amber-500" />
                          ) : null}
                        </View>
                        <Text textRole="micro" className="font-mono text-foreground-muted">
                          {app.latestVersion ? `v${app.latestVersion}` : app.slug} ·{" "}
                          {app.linked
                            ? t("Tap to chat & edit", "点击与 AI 对话修改")
                            : t("Tap to checkout", "点击检出源码")}
                        </Text>
                      </View>
                      <SymbolView
                        name="chevron.right"
                        size={11}
                        tintColorClassName="accent-icon-muted"
                      />
                    </Pressable>
                  ))
                )}
              </View>
            ) : null}

            {/* Level 2B: Testing (测试环境) */}
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ expanded: testExpanded }}
              onPress={() => setTestExpanded((prev) => !prev)}
              className="min-h-[40px] flex-row items-center gap-2 px-2.5 py-2 active:bg-subtle/70"
            >
              <SymbolView
                name={testExpanded ? "chevron.down" : "chevron.right"}
                size={11}
                tintColorClassName="accent-icon-muted"
              />
              <SymbolView name="flask" size={13} tintColorClassName="accent-icon-muted" />
              <Text
                textRole="caption"
                className="min-w-0 flex-1 font-t3-semibold text-foreground-secondary"
              >
                {t("Testing", "测试环境")}
              </Text>
              <Text textRole="micro" className="font-mono text-foreground-tertiary">
                {testCount}
              </Text>
            </Pressable>

            {testExpanded ? (
              <View className="ml-3 gap-1.5 border-l border-border-subtle pl-2 pr-2.5 pb-1">
                {tree.testBots.map((entry) => {
                  const isDev = entry.channel === "dev_local";
                  return (
                    <Pressable
                      key={entry.bot.id}
                      onPress={() => onOpenBot(entry.bot)}
                      className="min-h-[40px] flex-row items-center justify-between gap-2 rounded-xl px-2 py-1.5 active:bg-subtle/70"
                    >
                      <View className="min-w-0 flex-1 flex-row items-center gap-2">
                        <Text
                          textRole="footnote"
                          numberOfLines={1}
                          className="min-w-0 flex-1 font-t3-medium text-foreground"
                        >
                          {entry.bot.name}
                        </Text>
                        <View
                          className={cn(
                            "rounded px-1.5 py-0.5",
                            isDev ? "bg-amber-500/15" : "bg-sky-500/15",
                          )}
                        >
                          <Text
                            textRole="micro"
                            className={cn(
                              "font-t3-semibold",
                              isDev ? "text-amber-600" : "text-sky-600",
                            )}
                          >
                            {isDev ? t("DEV", "开发版") : t("Live", "线上版")}
                          </Text>
                        </View>
                      </View>
                    </Pressable>
                  );
                })}

                {tree.testSandboxes.map((sbx) => {
                  const isRunning = sbx.status === "running";
                  return (
                    <View
                      key={sbx.id}
                      className="flex-row items-center justify-between gap-2 rounded-xl border border-border-subtle bg-screen px-2.5 py-2"
                    >
                      <View className="min-w-0 flex-1">
                        <Text
                          textRole="caption"
                          numberOfLines={1}
                          className="font-t3-semibold text-foreground"
                        >
                          {sbx.label}
                        </Text>
                        <Text textRole="micro" className="text-foreground-muted">
                          {sbx.mode === "fresh"
                            ? t("Fresh", "全新模式")
                            : t("Persistent", "复用模式")}{" "}
                          · {isRunning ? t("Running", "运行中") : t("Stopped", "已停止")}
                        </Text>
                      </View>
                      <Button
                        size="compact"
                        tone={isRunning ? "secondary" : "primary"}
                        disabled={busyKey !== null}
                        label={isRunning ? t("Stop", "停止") : t("Start", "启动")}
                        onPress={() => void handleToggleSandbox(sbx, isRunning ? "stop" : "start")}
                      />
                    </View>
                  );
                })}

                <View className="flex-row gap-2 pt-0.5">
                  <Button
                    size="compact"
                    tone="secondary"
                    disabled={busyKey !== null}
                    label={t("Persistent Test", "启动复用测试")}
                    onPress={() => void handleQuickStartSandbox("persistent")}
                  />
                  <Button
                    size="compact"
                    tone="secondary"
                    disabled={busyKey !== null}
                    label={t("Fresh Test", "启动全新空白")}
                    onPress={() => void handleQuickStartSandbox("fresh")}
                  />
                </View>
              </View>
            ) : null}
          </View>
        ) : null}
      </View>

      <Modal
        visible={checkoutTarget !== null}
        transparent
        animationType="fade"
        onRequestClose={() => setCheckoutTarget(null)}
      >
        <View className="flex-1 items-center justify-center bg-black/50 px-5">
          <View className="w-full max-w-sm gap-3 rounded-2xl border border-border-subtle bg-card p-4">
            <Text textRole="headline" className="font-t3-bold text-foreground">
              {checkoutTarget?.name}
            </Text>
            <Text textRole="footnote" className="text-foreground-muted">
              {t(
                "This app is in your Developer Center but not linked locally yet. Check out source code on your host to start editing via AI chat.",
                "该应用尚未在宿主机检出源码。立即检出后即可直接通过 AI 对话修改、验证并发布新版。",
              )}
            </Text>
            {error ? (
              <Text textRole="micro" className="text-red-500">
                {error}
              </Text>
            ) : null}
            <View className="flex-row justify-end gap-2">
              <Button
                size="compact"
                tone="secondary"
                label={t("Cancel", "取消")}
                onPress={() => setCheckoutTarget(null)}
              />
              <Button
                size="compact"
                tone="primary"
                disabled={!checkoutTarget?.listingId || busyKey !== null}
                label={
                  busyKey?.startsWith("checkout:")
                    ? t("Checking out...", "检出中...")
                    : t("Checkout Source", "检出源码")
                }
                onPress={() => checkoutTarget && void handleCheckout(checkoutTarget)}
              />
            </View>
          </View>
        </View>
      </Modal>
    </>
  );
}
