import {
  buildDeveloperSidebarTree,
  devInstallProgress,
  loadInstalledDevBot,
  type DevInstallStep,
  canAccessDeveloperCenter,
  type DeveloperSidebarAppEntry,
  type DeveloperSidebarTree,
} from "@t3tools/client-runtime/developer-center";
import type { EnvironmentId } from "@t3tools/contracts";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Modal, Pressable, ScrollView, View } from "react-native";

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

  const refresh = useCallback(async () => {
    if (!environmentId || !isConnected) {
      setAccountState(null);
      setOverviewApps([]);
      setOwnedListings([]);
      setLocalStoreLinks([]);
      setWorkspaces([]);
      return;
    }

    const acct = await botvisMobileApi.getAccountDeveloperState(environmentId);
    setAccountState(acct);
    if (!acct?.connected) {
      setOverviewApps([]);
      setOwnedListings([]);
      setLocalStoreLinks([]);
      setWorkspaces([]);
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
      return;
    }

    const [ovRes, wsRes] = await Promise.allSettled([
      botvisMobileApi.getDeveloperOverview(environmentId, "30d"),
      botvisMobileApi.listDeveloperWorkspaces(environmentId),
    ]);
    if (ovRes.status === "fulfilled") setOverviewApps(ovRes.value.apps);
    if (wsRes.status === "fulfilled") setWorkspaces(wsRes.value);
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
        sandboxes: [],
        localStoreLinks,
        bots,
      }),
    [accountState, bots, localStoreLinks, overviewApps, ownedListings, workspaces],
  );

  return { tree, refresh };
}

export interface MobileDeveloperAppsDirectorySectionProps {
  readonly environmentId: EnvironmentId | null;
  readonly tree: DeveloperSidebarTree<BotRosterItem, MobileSandboxEnvironmentInstance>;
  readonly onOpenBot: (bot: BotRosterItem) => Promise<boolean>;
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
  const [installStep, setInstallStep] = useState<DevInstallStep>("install");
  const progress = devInstallProgress(installStep, t);
  const [installPickerOpen, setInstallPickerOpen] = useState(false);

  const linkedDevApps = useMemo(() => tree.devApps.filter((app) => app.linked), [tree.devApps]);
  const devTestSlugs = useMemo(() => {
    const set = new Set<string>();
    for (const entry of tree.testBots) {
      if (entry.channel === "dev_local" && entry.slug) set.add(entry.slug);
    }
    return set;
  }, [tree.testBots]);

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

  const handleInstallDevApp = async (
    slug: string,
    botIds?: ReadonlyArray<string>,
    openAfter = true,
  ) => {
    if (!environmentId || busyKey) return;
    setInstallStep("install");
    if (openAfter) setInstallPickerOpen(true);
    let installed = false;
    setBusyKey(`install-dev:${slug}`);
    setError(null);
    const payload =
      botIds && botIds.length > 0 ? { botIds, autoStartSystems: true } : { autoStartSystems: true };
    try {
      const result = await botvisMobileApi.installDeveloperWorkspaceDevApp(
        environmentId,
        slug,
        payload,
      );
      installed = true;
      setInstallStep("sync");
      void Promise.allSettled([onRefreshBots(), onRefresh()]);
      if (!openAfter) return;
      const target = await loadInstalledDevBot(result.primaryBotId, () =>
        botvisMobileApi.listBots(environmentId),
      );
      if (!target) throw new Error(t("Bot unavailable in Testing.", "测试环境中暂未找到该 Bot。"));
      setInstallStep("open");
      if (await onOpenBot(target.bot)) setInstallPickerOpen(false);
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      setError(
        installed
          ? t(`Installed, but could not open. ${detail}`, `已安装，但打开失败。${detail}`)
          : detail,
      );
    } finally {
      setBusyKey(null);
    }
  };

  const handleUninstallDevApp = async (slug: string) => {
    if (!environmentId || busyKey) return;
    setBusyKey(`uninstall-dev:${slug}`);
    setError(null);
    try {
      await botvisMobileApi.uninstallDeveloperWorkspaceDevApp(environmentId, slug);
      await Promise.all([onRefreshBots(), onRefresh()]);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
    setBusyKey(null);
  };

  const handleOpenInstallEntry = () => {
    setError(null);
    if (linkedDevApps.length === 1 && linkedDevApps[0]) {
      const single = linkedDevApps[0];
      void handleInstallDevApp(
        single.slug,
        single.workspace?.linkedBotIds.length
          ? single.workspace.linkedBotIds
          : single.linkedBotId
            ? [single.linkedBotId]
            : undefined,
      );
      return;
    }
    setInstallPickerOpen(true);
  };

  const testCount = tree.testBots.length;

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
                {tree.testBots.length === 0 ? (
                  <Text textRole="caption" className="py-1 text-foreground-tertiary">
                    {t(
                      "Install a DEV build below to test like a regular app.",
                      "暂无测试应用，可直接安装开发版进行验证",
                    )}
                  </Text>
                ) : (
                  tree.testBots.map((entry) => {
                    const isDev = entry.channel === "dev_local";
                    const entrySlug = entry.slug;
                    return (
                      <View
                        key={entry.bot.id}
                        className="flex-row items-center justify-between gap-2 rounded-xl px-2 py-1.5"
                      >
                        <Pressable
                          onPress={() => onOpenBot(entry.bot)}
                          className="min-h-[38px] min-w-0 flex-1 flex-row items-center gap-2 active:opacity-75"
                        >
                          <View className="min-w-0 flex-1">
                            <View className="flex-row items-center gap-1.5">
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
                            {entry.versionLabel ? (
                              <Text textRole="micro" className="font-mono text-foreground-muted">
                                v{entry.versionLabel}
                              </Text>
                            ) : null}
                          </View>
                        </Pressable>
                        {isDev && entrySlug ? (
                          <View className="flex-row items-center gap-1">
                            <Button
                              size="compact"
                              tone="secondary"
                              disabled={busyKey !== null}
                              label={t("Reload", "热更新")}
                              onPress={() => void handleInstallDevApp(entrySlug, undefined, false)}
                            />
                            <Button
                              size="compact"
                              tone="secondary"
                              disabled={busyKey !== null}
                              label={t("Remove", "卸载")}
                              onPress={() => void handleUninstallDevApp(entrySlug)}
                            />
                          </View>
                        ) : null}
                      </View>
                    );
                  })
                )}

                {linkedDevApps.length > 0 ? (
                  <View className="flex-row gap-2 pt-0.5">
                    <Button
                      size="compact"
                      tone="secondary"
                      disabled={busyKey !== null}
                      label={t("Install DEV App", "安装开发版测试")}
                      onPress={handleOpenInstallEntry}
                    />
                  </View>
                ) : null}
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

      <Modal
        visible={installPickerOpen}
        transparent
        animationType="fade"
        onRequestClose={() => setInstallPickerOpen(false)}
      >
        <View className="flex-1 items-center justify-center bg-black/50 px-5">
          <View className="w-full max-w-sm gap-3 rounded-2xl border border-border-subtle bg-card p-4">
            <Text textRole="headline" className="font-t3-bold text-foreground">
              {t("Install DEV App to Testing", "安装开发版到测试环境")}
            </Text>
            <Text textRole="footnote" className="text-foreground-muted">
              {t(
                "Install an isolated DEV copy into Testing so you can test and hot-reload it just like a regular AI App.",
                "直接将开发版装入「测试环境」（带 DEV 角标、独立数据空间），像普通应用一样点开对话验证与热更新。",
              )}
            </Text>
            {error ? (
              <Text textRole="footnote" className="text-red-500">
                {error}
              </Text>
            ) : null}
            <ScrollView className="max-h-96" contentContainerClassName="gap-2">
              {linkedDevApps.map((app) => {
                const installing = busyKey === `install-dev:${app.slug}`;
                const alreadyInstalled = devTestSlugs.has(app.slug);
                return (
                  <View
                    key={app.slug}
                    className="gap-2 rounded-xl border border-border-subtle bg-screen px-3 py-2"
                  >
                    <View className="flex-row items-center justify-between gap-2">
                      <View className="min-w-0 flex-1">
                        <Text
                          textRole="footnote"
                          numberOfLines={1}
                          className="font-t3-medium text-foreground"
                        >
                          {app.name}
                        </Text>
                        <Text textRole="micro" className="font-mono text-foreground-muted">
                          {app.latestVersion ? `v${app.latestVersion}` : app.slug}
                        </Text>
                      </View>
                      <Button
                        size="compact"
                        tone={alreadyInstalled ? "secondary" : "primary"}
                        disabled={busyKey !== null}
                        label={
                          installing
                            ? progress.label
                            : alreadyInstalled
                              ? t("Reload & Open", "热更新并打开")
                              : t("Install & Open", "安装并打开")
                        }
                        onPress={() =>
                          void handleInstallDevApp(
                            app.slug,
                            app.workspace?.linkedBotIds.length
                              ? app.workspace.linkedBotIds
                              : app.linkedBotId
                                ? [app.linkedBotId]
                                : undefined,
                          )
                        }
                      />
                    </View>
                    {installing ? (
                      <View
                        accessibilityRole="progressbar"
                        accessibilityLabel={app.name}
                        accessibilityValue={{
                          min: 0,
                          max: 3,
                          now: progress.value,
                          text: progress.label,
                        }}
                        className="h-1 overflow-hidden rounded-full bg-border-subtle"
                      >
                        <View
                          className="h-full bg-foreground"
                          style={{ width: `${(progress.value * 100) / 3}%` }}
                        />
                      </View>
                    ) : null}
                  </View>
                );
              })}
            </ScrollView>
            <View className="flex-row justify-end">
              <Button
                size="compact"
                tone="secondary"
                label={t("Close", "关闭")}
                onPress={() => setInstallPickerOpen(false)}
              />
            </View>
          </View>
        </View>
      </Modal>
    </>
  );
}
