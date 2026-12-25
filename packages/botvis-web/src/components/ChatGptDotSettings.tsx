import { useCallback, useEffect, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import type { EnvironmentId } from "@t3tools/contracts";
import {
  ArrowRightIcon,
  CheckCircle2Icon,
  CheckIcon,
  ExternalLinkIcon,
  Globe2Icon,
  MessageSquareIcon,
  PauseIcon,
  PlayIcon,
  PlusIcon,
  RefreshCwIcon,
  Settings2Icon,
  ShieldCheckIcon,
  Trash2Icon,
} from "lucide-react";
import type {
  ChatGptDotBindingWithRuntime,
  ChatGptDotBrowserAvailability,
  ChatGptDotDeliveryMode,
  ChatGptDotDetectedCodexAccount,
  ChatGptDotForwardMode,
  ChatGptDotStatusResponse,
  ChatGptDotTransport,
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
  bumpBotvisEventVersion,
  selectBotvisBot,
  selectBotvisConversation,
  setBotvisWorkspaceMode,
  useBotvisApi,
  useBotvisRefreshEffect,
} from "../context/BotvisContext.tsx";
import { useBotvisLocale, useBotvisText } from "../i18n.ts";
import {
  findMatchingDotBindingForCodex,
  getChatGptDotBindingSyncPatch,
  isOfficialChatGptCodexInstance,
  resolveDotStatusMeta,
  type OfficialChatGptCodexCheckInput,
} from "./ChatGptDotSettings.logic.ts";

export interface ChatGptDotBindingDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly binding: ChatGptDotBindingWithRuntime | null;
  readonly browserAvailability: ChatGptDotBrowserAvailability | null;
  readonly environmentId?: EnvironmentId | null | undefined;
  readonly seedCodexAccount?: {
    readonly instanceId: string;
    readonly displayName: string;
    readonly email: string | null;
  } | null;
  readonly onChanged?: ((binding: ChatGptDotBindingWithRuntime | null) => void) | undefined;
  readonly onOpenChat?: ((binding: ChatGptDotBindingWithRuntime) => void) | undefined;
}

export function ChatGptDotBindingDialog(props: ChatGptDotBindingDialogProps) {
  const { open, onOpenChange } = props;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {open ? <ChatGptDotBindingDialogBody {...props} /> : null}
    </Dialog>
  );
}

function ChatGptDotBindingDialogBody({
  onOpenChange,
  binding: initialBinding,
  browserAvailability,
  environmentId,
  seedCodexAccount,
  onChanged,
  onOpenChat,
}: ChatGptDotBindingDialogProps) {
  const api = useBotvisApi(environmentId);
  const t = useBotvisText();
  const locale = useBotvisLocale();

  const [binding, setBinding] = useState<ChatGptDotBindingWithRuntime | null>(initialBinding);
  const [loadedAvailability, setLoadedAvailability] =
    useState<ChatGptDotBrowserAvailability | null>(null);
  const [displayName, setDisplayName] = useState(
    initialBinding?.displayName ??
      (seedCodexAccount
        ? `ChatGPT Dot · ${seedCodexAccount.displayName}`
        : t("ChatGPT Dot", "ChatGPT Dot")),
  );
  const [deliveryMode, setDeliveryMode] = useState<ChatGptDotDeliveryMode>(
    initialBinding?.deliveryMode ?? "local_reference",
  );
  const [transport, setTransport] = useState<ChatGptDotTransport>(
    initialBinding?.transport ?? "managed_chrome",
  );
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirmUnbind, setConfirmUnbind] = useState(false);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fetches browser engine availability once when caller did not preload it
  useEffect(() => {
    if (browserAvailability) return;
    let cancelled = false;
    void api
      .getChatGptDotStatus()
      .then((next) => {
        if (!cancelled) setLoadedAvailability(next.browserAvailability);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [api, browserAvailability]);

  const ensureBindingSynced = async (): Promise<ChatGptDotBindingWithRuntime> => {
    if (!binding) {
      const created = await api.createChatGptDotBinding({
        displayName: displayName.trim() || undefined,
        codexInstanceId: seedCodexAccount?.instanceId ?? null,
        expectedEmail: seedCodexAccount?.email ?? null,
        transport,
        deliveryMode,
      });
      setBinding(created);
      onChanged?.(created);
      bumpBotvisEventVersion();
      return created;
    }
    const patch = getChatGptDotBindingSyncPatch(binding, {
      displayName,
      transport,
      deliveryMode,
    });
    if (!patch) return binding;
    const updated = await api.updateChatGptDotBinding(binding.id, patch);
    setBinding(updated);
    onChanged?.(updated);
    bumpBotvisEventVersion();
    return updated;
  };

  const handleTransportChange = async (nextTransport: ChatGptDotTransport) => {
    setTransport(nextTransport);
    setError(null);
    if (!binding || binding.transport === nextTransport) return;
    setBusy("transport");
    try {
      const updated = await api.updateChatGptDotBinding(binding.id, {
        transport: nextTransport,
      });
      setBinding(updated);
      onChanged?.(updated);
      bumpBotvisEventVersion();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };

  const handlePrepare = async () => {
    setBusy("prepare");
    setError(null);
    try {
      const target = await ensureBindingSynced();
      const updated = await api.prepareChatGptDotLogin(target.id);
      setBinding(updated);
      onChanged?.(updated);
      bumpBotvisEventVersion();
      if (updated.runtime.lastError) {
        setError(updated.runtime.lastError);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };

  const handleVerify = async () => {
    setBusy("verify");
    setError(null);
    try {
      const target = await ensureBindingSynced();
      const updated = await api.verifyChatGptDotBinding(target.id);
      setBinding(updated);
      onChanged?.(updated);
      bumpBotvisEventVersion();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };

  const handleSavePrefs = async () => {
    if (!binding) return;
    setBusy("save");
    setError(null);
    try {
      const updated = await api.updateChatGptDotBinding(binding.id, {
        displayName: displayName.trim() || undefined,
        deliveryMode,
        transport,
      });
      setBinding(updated);
      onChanged?.(updated);
      bumpBotvisEventVersion();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };

  const handleToggle = async (enabled: boolean) => {
    if (!binding) return;
    setBusy("toggle");
    setError(null);
    try {
      const updated = await api.toggleChatGptDotBinding(binding.id, enabled);
      setBinding(updated);
      onChanged?.(updated);
      bumpBotvisEventVersion();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };

  const handleSync = async () => {
    if (!binding) return;
    setBusy("sync");
    setError(null);
    try {
      const target = await ensureBindingSynced();
      const res = await api.syncChatGptDotBinding(target.id);
      setBinding(res.binding);
      onChanged?.(res.binding);
      bumpBotvisEventVersion();
      if (res.binding.runtime.lastError) setError(res.binding.runtime.lastError);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };

  const handleDelete = async (clearProfile: boolean) => {
    if (!binding) return;
    setBusy("delete");
    setError(null);
    try {
      await api.deleteChatGptDotBinding(binding.id, { clearProfile });
      setBinding(null);
      onChanged?.(null);
      bumpBotvisEventVersion();
      onOpenChange(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };

  const statusMeta = binding ? resolveDotStatusMeta(binding.runtime.status, locale) : null;
  const isBound = Boolean(binding?.dotUrl);
  const isAwaitingLogin = binding?.runtime.awaitingLogin === true;
  const effectiveAvailability = browserAvailability ?? loadedAvailability;
  const egoAvailable = effectiveAvailability?.egoBrowserInstalled === true;

  return (
    <DialogPopup className="max-w-lg">
      <DialogHeader>
        <DialogTitle className="flex items-center gap-2">
          <Globe2Icon className="size-4 text-primary" />
          <span>{t("ChatGPT Dot Companion", "ChatGPT Dot 网页伴生助手")}</span>
          {statusMeta ? (
            <Badge variant={statusMeta.variant} size="sm">
              {statusMeta.label}
            </Badge>
          ) : null}
        </DialogTitle>
        <DialogDescription>
          {t(
            "Optional bridge to your official chatgpt.com/dots page in a dedicated isolated browser profile. No private APIs, no cookie extraction, and independent quota from Codex CLI.",
            "通过独立隔离的浏览器 Profile 连接官方 chatgpt.com/dots 页面。不调用私有接口、不提取 Cookie，使用独立于 Codex CLI 的网页额度。",
          )}
        </DialogDescription>
      </DialogHeader>

      <DialogPanel className="space-y-4 text-xs">
        {error ? (
          <div className="rounded-lg border border-destructive/30 bg-destructive/8 px-3 py-2 text-destructive-foreground">
            {error}
          </div>
        ) : null}

        <div className="space-y-1.5">
          <label className="font-medium text-foreground">{t("Display name", "会话名称")}</label>
          <Input
            value={displayName}
            onChange={(e) => setDisplayName(e.target.value)}
            placeholder={t("e.g. Dot · Maintenance", "例如：Dot · 主力维护")}
          />
        </div>

        {seedCodexAccount?.email || binding?.expectedEmail ? (
          <div className="flex items-center gap-2 rounded-lg border border-border/70 bg-muted/30 px-3 py-2">
            <ShieldCheckIcon className="size-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
            <div className="min-w-0">
              <div className="font-medium text-foreground">
                {t("Email verification lock", "邮箱防串号校验")}
              </div>
              <div className="truncate text-muted-foreground">
                {binding?.verifiedEmail ?? binding?.expectedEmail ?? seedCodexAccount?.email}
              </div>
            </div>
          </div>
        ) : null}

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="space-y-1.5">
            <label className="font-medium text-foreground">
              {t("Attachment & handoff mode", "图片与转发模式")}
            </label>
            <Select
              value={deliveryMode}
              onValueChange={(value) => {
                if (value === "local_reference" || value === "inline_text") {
                  setDeliveryMode(value);
                }
              }}
            >
              <SelectTrigger size="sm" className="w-full">
                <SelectValue>
                  {deliveryMode === "local_reference"
                    ? t("Local snapshot reference", "本机快照引用（推荐）")
                    : t("Inline text + web upload", "纯文字与网页上传")}
                </SelectValue>
              </SelectTrigger>
              <SelectPopup>
                <SelectItem value="local_reference">
                  {t("Local snapshot reference (for Mac-connected Dot)", "本机快照引用（推荐）")}
                </SelectItem>
                <SelectItem value="inline_text">
                  {t("Inline text + web upload (fallback)", "纯文字与网页上传（兜底）")}
                </SelectItem>
              </SelectPopup>
            </Select>
          </div>

          {egoAvailable || transport === "ego_browser" ? (
            <div className="space-y-1.5">
              <label className="font-medium text-foreground">
                {t("Browser runtime", "浏览器引擎")}
              </label>
              <Select
                value={transport}
                disabled={busy !== null}
                onValueChange={(value) => {
                  if (value === "managed_chrome" || value === "ego_browser") {
                    void handleTransportChange(value);
                  }
                }}
              >
                <SelectTrigger size="sm" className="w-full">
                  <SelectValue>
                    {transport === "managed_chrome"
                      ? t("Managed Chrome/Edge", "内置受管 Chrome/Edge")
                      : "ego-browser"}
                  </SelectValue>
                </SelectTrigger>
                <SelectPopup>
                  <SelectItem value="managed_chrome">
                    {t("Managed Chrome/Edge (recommended)", "内置受管 Chrome/Edge（推荐）")}
                  </SelectItem>
                  <SelectItem value="ego_browser">
                    {t("ego-browser (reuses sign-in)", "ego-browser（可复用已登录态）")}
                  </SelectItem>
                </SelectPopup>
              </Select>
            </div>
          ) : null}
        </div>

        {!isBound ? (
          <div className="space-y-2 rounded-xl border border-border/70 bg-muted/20 p-3">
            <div className="flex items-center justify-between gap-2">
              <div className="font-medium text-foreground">
                {t("Two-step safe binding", "两步安全绑定")}
              </div>
              <span className="text-[11px] font-medium text-muted-foreground">
                {isAwaitingLogin
                  ? t("Step 2 of 2 · Ready to verify", "第 2 / 2 步 · 待验证绑定")
                  : t("Step 1 of 2 · Open & sign in", "第 1 / 2 步 · 先打开登录页")}
              </span>
            </div>

            <div className="space-y-2">
              <div
                className={
                  !isAwaitingLogin
                    ? "rounded-lg border border-primary/40 bg-background p-2.5 shadow-xs transition-colors"
                    : "rounded-lg border border-border/70 bg-background/60 p-2.5 transition-colors"
                }
              >
                <div className="flex items-start gap-2.5">
                  <span
                    className={
                      isAwaitingLogin
                        ? "mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full bg-emerald-500/15 text-emerald-600 dark:text-emerald-400"
                        : "mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full bg-primary text-[11px] font-semibold text-primary-foreground"
                    }
                  >
                    {isAwaitingLogin ? <CheckIcon className="size-3" /> : "1"}
                  </span>
                  <div className="min-w-0 flex-1 space-y-1.5">
                    <div className="space-y-0.5">
                      <div className="flex flex-wrap items-center gap-1.5 font-medium text-foreground">
                        <span>
                          {transport === "ego_browser"
                            ? t(
                                "Step 1 · Open Dot in ego-browser",
                                "第一步 · 在 ego-browser 中打开 Dot 页面",
                              )
                            : t(
                                "Step 1 · Open browser & sign in",
                                "第一步 · 打开专属浏览器登录并进入 Dot",
                              )}
                        </span>
                        {!isAwaitingLogin ? (
                          <Badge
                            variant="outline"
                            size="sm"
                            className="border-primary/30 bg-primary/10 text-primary"
                          >
                            {t("Do this first", "先执行")}
                          </Badge>
                        ) : (
                          <Badge variant="secondary" size="sm">
                            {t("Opened", "已打开")}
                          </Badge>
                        )}
                      </div>
                      <p className="leading-relaxed text-muted-foreground">
                        {transport === "ego_browser"
                          ? t(
                              "Reuses your existing ego-browser ChatGPT sign-in. Open your Dot conversation.",
                              "可复用 ego-browser 已有 ChatGPT 登录态，进入目标 Dot 会话页。",
                            )
                          : t(
                              "Opens an isolated Chrome/Edge window. Sign in and enter your Dot page.",
                              "打开专属隔离 Chrome/Edge 窗口，登录对应账号并进入 Dot 会话页。",
                            )}
                      </p>
                    </div>
                    <div>
                      <Button
                        type="button"
                        size="sm"
                        variant={isAwaitingLogin ? "outline" : "default"}
                        disabled={busy !== null}
                        onClick={() => void handlePrepare()}
                      >
                        <ExternalLinkIcon className="size-3.5" />
                        {busy === "prepare"
                          ? t("Opening…", "正在打开…")
                          : isAwaitingLogin
                            ? t("Reopen sign-in window", "重新打开登录页面")
                            : t("Open sign-in window", "打开登录页面")}
                      </Button>
                    </div>
                  </div>
                </div>
              </div>

              <div
                className={
                  isAwaitingLogin
                    ? "rounded-lg border border-primary/40 bg-background p-2.5 shadow-xs transition-colors"
                    : "rounded-lg border border-border/70 bg-background/60 p-2.5 transition-colors"
                }
              >
                <div className="flex items-start gap-2.5">
                  <span
                    className={
                      isAwaitingLogin
                        ? "mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full bg-primary text-[11px] font-semibold text-primary-foreground"
                        : "mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full bg-muted text-[11px] font-semibold text-muted-foreground"
                    }
                  >
                    2
                  </span>
                  <div className="min-w-0 flex-1 space-y-1.5">
                    <div className="space-y-0.5">
                      <div className="flex flex-wrap items-center gap-1.5 font-medium text-foreground">
                        <span>
                          {t("Step 2 · Verify & lock binding", "第二步 · 校验邮箱并锁定绑定")}
                        </span>
                        {isAwaitingLogin ? (
                          <Badge
                            variant="outline"
                            size="sm"
                            className="border-primary/30 bg-primary/10 text-primary"
                          >
                            {t("Next step", "下一步")}
                          </Badge>
                        ) : null}
                      </div>
                      <p className="leading-relaxed text-muted-foreground">
                        {t(
                          "Checks your signed-in email in a temporary settings tab and locks the Dot URL. Already signed in? Click directly.",
                          "临时校验官方设置页邮箱并锁定 Dot 会话 URL；若已登录成功，可直接点击此步。",
                        )}
                      </p>
                    </div>
                    <div>
                      <Button
                        type="button"
                        size="sm"
                        variant={isAwaitingLogin ? "default" : "outline"}
                        disabled={busy !== null}
                        onClick={() => void handleVerify()}
                      >
                        <CheckCircle2Icon className="size-3.5" />
                        {busy === "verify"
                          ? t("Verifying…", "正在验证…")
                          : t("Verify and bind", "验证并绑定")}
                      </Button>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        ) : (
          <div className="space-y-3 rounded-xl border border-border/70 bg-muted/20 p-3">
            <div className="flex items-center justify-between gap-3">
              <div className="min-w-0">
                <div className="font-medium text-foreground">
                  {t("Enable Dot sync", "启用 Dot 实时连接")}
                </div>
                <div className="truncate text-muted-foreground">{binding?.dotUrl}</div>
              </div>
              <Switch
                checked={binding?.enabled ?? false}
                disabled={busy !== null}
                onCheckedChange={(checked) => void handleToggle(Boolean(checked))}
              />
            </div>
            <p className="text-muted-foreground">
              {t(
                "Pausing stops background sync and closes the isolated browser process while keeping local history and binding intact.",
                "暂停后停止收发与后台同步并关闭隔离浏览器进程，保留账号绑定与本地历史记录。",
              )}
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={busy !== null || !binding?.enabled}
                onClick={() => void handleSync()}
              >
                <RefreshCwIcon className="size-3.5" />
                {t("Sync now", "立即同步")}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={busy !== null}
                onClick={() => void handlePrepare()}
              >
                <ExternalLinkIcon className="size-3.5" />
                {busy === "prepare"
                  ? t("Opening…", "正在打开…")
                  : t("Open sign-in window", "打开登录页面")}
              </Button>
              {binding?.runtime.awaitingLogin || !binding?.runtime.connected ? (
                <Button
                  type="button"
                  size="sm"
                  variant={binding?.runtime.awaitingLogin ? "default" : "outline"}
                  disabled={busy !== null}
                  onClick={() => void handleVerify()}
                >
                  <CheckCircle2Icon className="size-3.5" />
                  {busy === "verify"
                    ? t("Verifying…", "正在验证…")
                    : t("Verify and bind", "验证并绑定")}
                </Button>
              ) : null}
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={busy !== null}
                onClick={() => void handleSavePrefs()}
              >
                {t("Save preferences", "保存偏好")}
              </Button>
              {onOpenChat && binding ? (
                <Button
                  type="button"
                  size="sm"
                  onClick={() => {
                    onOpenChat(binding);
                    onOpenChange(false);
                  }}
                >
                  <MessageSquareIcon className="size-3.5" />
                  {t("Open chat", "打开对话")}
                </Button>
              ) : null}
            </div>
            {confirmUnbind ? (
              <div className="space-y-2 rounded-lg border border-destructive/35 bg-destructive/6 p-2.5">
                <div className="text-foreground">
                  {t(
                    "Remove this Dot companion? You can also wipe its isolated browser cookies and cache.",
                    "确定解除绑定？你也可以同时清空该账号专属浏览器的登录态与缓存。",
                  )}
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button
                    type="button"
                    size="xs"
                    variant="destructive"
                    disabled={busy !== null}
                    onClick={() => void handleDelete(true)}
                  >
                    {t("Unbind & clear browser data", "解绑并清除浏览器数据")}
                  </Button>
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    disabled={busy !== null}
                    onClick={() => void handleDelete(false)}
                  >
                    {t("Unbind only", "仅解绑")}
                  </Button>
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost"
                    disabled={busy !== null}
                    onClick={() => setConfirmUnbind(false)}
                  >
                    {t("Cancel", "取消")}
                  </Button>
                </div>
              </div>
            ) : (
              <div className="pt-1">
                <Button
                  type="button"
                  size="xs"
                  variant="ghost-destructive"
                  disabled={busy !== null}
                  onClick={() => setConfirmUnbind(true)}
                >
                  <Trash2Icon className="size-3.5" />
                  {t("Unbind Dot", "解除绑定")}
                </Button>
              </div>
            )}
          </div>
        )}
      </DialogPanel>

      <DialogFooter>
        <Button type="button" size="sm" variant="outline" onClick={() => onOpenChange(false)}>
          {t("Done", "完成")}
        </Button>
      </DialogFooter>
    </DialogPopup>
  );
}

export interface ChatGptDotIntegrationsSectionProps {
  readonly environmentId?: EnvironmentId | null | undefined;
  readonly readOnly?: boolean | undefined;
}

export function ChatGptDotIntegrationsSection({
  environmentId,
  readOnly = false,
}: ChatGptDotIntegrationsSectionProps = {}) {
  const navigate = useNavigate();
  const api = useBotvisApi(environmentId);
  const t = useBotvisText();
  const locale = useBotvisLocale();

  const [status, setStatus] = useState<ChatGptDotStatusResponse | null>(null);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [activeBinding, setActiveBinding] = useState<ChatGptDotBindingWithRuntime | null>(null);
  const [seedAccount, setSeedAccount] = useState<{
    instanceId: string;
    displayName: string;
    email: string | null;
  } | null>(null);

  const loadStatus = useCallback(async () => {
    try {
      const next = await api.getChatGptDotStatus();
      setStatus(next);
    } catch {
      // Optional feature: stay quiet if backend endpoint is unavailable.
    }
  }, [api]);

  useBotvisRefreshEffect(loadStatus, environmentId, {
    aggregateTypes: ["chatgpt_dot"],
  });

  const openDotChat = useCallback(
    (binding: ChatGptDotBindingWithRuntime) => {
      setBotvisWorkspaceMode("bot");
      selectBotvisBot(binding.companionBotId);
      selectBotvisConversation(binding.companionBotId, binding.companionConversationId);
      void navigate({ to: "/$", params: { _splat: "botvis" } });
    },
    [navigate],
  );

  const openForBinding = (binding: ChatGptDotBindingWithRuntime) => {
    setSeedAccount(null);
    setActiveBinding(binding);
    setDialogOpen(true);
  };

  const openForCodexAccount = (account: ChatGptDotDetectedCodexAccount) => {
    const existing = status?.bindings.find((b) => b.id === account.bindingId) ?? null;
    setActiveBinding(existing);
    setSeedAccount(
      existing
        ? null
        : {
            instanceId: account.instanceId,
            displayName: account.displayName,
            email: account.email,
          },
    );
    setDialogOpen(true);
  };

  const openStandaloneCreate = () => {
    setActiveBinding(null);
    setSeedAccount(null);
    setDialogOpen(true);
  };

  const unboundCodexAccounts = (status?.detectedCodexAccounts ?? []).filter((a) => !a.bindingId);

  return (
    <section
      className="space-y-3 rounded-xl border border-border/70 bg-card p-4"
      data-botvis-chatgpt-dot-section=""
    >
      <div className="flex flex-wrap items-start justify-between gap-3 sm:flex-nowrap">
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex items-center gap-2">
            <Globe2Icon className="size-4 text-primary" />
            <h3 className="text-sm font-semibold text-foreground">
              {t("ChatGPT Dot Web Companion", "ChatGPT Dot 网页伴生助手")}
            </h3>
            <Badge variant="secondary" size="sm">
              {t("Optional", "可选")}
            </Badge>
          </div>
          <p className="text-xs text-muted-foreground">
            {t(
              "Connect your official chatgpt.com/dots conversations using isolated Chrome/Edge profiles. Disabled by default until you bind an account.",
              "通过独立隔离的 Chrome/Edge Profile 连接官方 chatgpt.com/dots 对话。默认关闭、零后台开销，按需绑定开启。",
            )}
          </p>
        </div>
        {!readOnly ? (
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="shrink-0"
            onClick={openStandaloneCreate}
          >
            <PlusIcon className="size-3.5" />
            {t("Add standalone Dot", "添加独立 Dot")}
          </Button>
        ) : null}
      </div>

      {(status?.bindings.length ?? 0) > 0 ? (
        <div className="space-y-2">
          {status!.bindings.map((binding) => {
            const meta = resolveDotStatusMeta(binding.runtime.status, locale);
            return (
              <div
                key={binding.id}
                className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border/70 bg-background/60 px-3 py-2.5 text-xs"
              >
                <div className="min-w-0 flex-1 space-y-0.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-medium text-foreground">{binding.displayName}</span>
                    <Badge variant={meta.variant} size="sm">
                      {meta.label}
                    </Badge>
                    {binding.codexInstanceId ? (
                      <Badge variant="outline" size="sm">
                        {binding.codexInstanceId}
                      </Badge>
                    ) : null}
                  </div>
                  <div className="truncate text-muted-foreground">
                    {binding.verifiedEmail ??
                      binding.expectedEmail ??
                      t("Standalone profile", "独立账号")}
                    {binding.runtime.activity ? ` · ${binding.runtime.activity}` : ""}
                    {binding.runtime.lastError ? ` · ${binding.runtime.lastError}` : ""}
                  </div>
                </div>
                <div className="flex items-center gap-1.5">
                  {binding.dotUrl ? (
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      onClick={() => openDotChat(binding)}
                    >
                      <MessageSquareIcon className="size-3" />
                      {t("Chat", "对话")}
                    </Button>
                  ) : null}
                  {!readOnly ? (
                    <Button
                      type="button"
                      size="xs"
                      variant="ghost"
                      onClick={() => openForBinding(binding)}
                    >
                      <Settings2Icon className="size-3" />
                      {t("Manage", "管理")}
                    </Button>
                  ) : null}
                </div>
              </div>
            );
          })}
        </div>
      ) : null}

      {unboundCodexAccounts.length > 0 ? (
        <div className="space-y-2 border-t border-border/60 pt-3">
          <div className="text-xs font-medium text-muted-foreground">
            {t(
              "Detected official ChatGPT Codex accounts (ready to pair)",
              "检测到以下官方 ChatGPT Codex 账号（可一键开启伴生 Dot）",
            )}
          </div>
          <div className="space-y-1.5">
            {unboundCodexAccounts.map((acc) => (
              <div
                key={acc.instanceId}
                className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-dashed border-border/80 bg-muted/20 px-3 py-2 text-xs"
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-2 font-medium text-foreground">
                    <span>{acc.displayName}</span>
                    {acc.rateLimited ? (
                      <Badge variant="warning" size="sm">
                        {t("Rate-limited", "额度限流")}
                      </Badge>
                    ) : null}
                  </div>
                  <div className="truncate text-muted-foreground">
                    {acc.email ?? acc.planLabel ?? acc.instanceId}
                  </div>
                </div>
                {!readOnly ? (
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    onClick={() => openForCodexAccount(acc)}
                  >
                    {t("Enable Dot", "开启伴生 Dot")}
                    <ArrowRightIcon className="size-3" />
                  </Button>
                ) : null}
              </div>
            ))}
          </div>
        </div>
      ) : null}

      {status && status.bindings.length === 0 && unboundCodexAccounts.length === 0 ? (
        <div className="rounded-lg border border-dashed border-border/70 px-3 py-3 text-xs text-muted-foreground">
          {t(
            "No Dot companions enabled yet. Sign in to an official ChatGPT Codex account to see one-click pairing here, or add a standalone Dot manually.",
            "尚未开启任何 Dot 伴生助手。登录官方 ChatGPT Codex 账号后可在这里一键配对，或点击右上角“添加独立 Dot”。",
          )}
        </div>
      ) : null}

      <ChatGptDotBindingDialog
        open={dialogOpen}
        onOpenChange={setDialogOpen}
        binding={activeBinding}
        browserAvailability={status?.browserAvailability ?? null}
        environmentId={environmentId}
        seedCodexAccount={seedAccount}
        onChanged={() => void loadStatus()}
        onOpenChat={openDotChat}
      />
    </section>
  );
}

export interface CodexCompanionDotRowProps extends OfficialChatGptCodexCheckInput {
  readonly displayName: string;
}

export function CodexCompanionDotRow(props: CodexCompanionDotRowProps) {
  const navigate = useNavigate();
  const api = useBotvisApi();
  const t = useBotvisText();
  const locale = useBotvisLocale();
  const [status, setStatus] = useState<ChatGptDotStatusResponse | null>(null);
  const [dialogOpen, setDialogOpen] = useState(false);

  const eligible = isOfficialChatGptCodexInstance(props);

  const load = useCallback(async () => {
    if (!eligible) return;
    try {
      const next = await api.getChatGptDotStatus();
      setStatus(next);
    } catch {
      // Silently ignore when Botvis server extension is unavailable (e.g. isolated unit tests).
    }
  }, [api, eligible]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads optional ChatGPT Dot companion status once for eligible Codex cards
  useEffect(() => {
    if (!eligible) return;
    let cancelled = false;
    void api
      .getChatGptDotStatus()
      .then((next) => {
        if (!cancelled) setStatus(next);
      })
      .catch(() => {
        // Silently ignore when Botvis server extension is unavailable (e.g. isolated unit tests).
      });
    return () => {
      cancelled = true;
    };
  }, [api, eligible]);

  if (!eligible) return null;

  const matched = status
    ? findMatchingDotBindingForCodex(status.bindings, props.instanceId, props.authEmail)
    : null;
  const badgeMeta = matched ? resolveDotStatusMeta(matched.runtime.status, locale) : null;

  const openDotChat = (binding: ChatGptDotBindingWithRuntime) => {
    setBotvisWorkspaceMode("bot");
    selectBotvisBot(binding.companionBotId);
    selectBotvisConversation(binding.companionBotId, binding.companionConversationId);
    void navigate({ to: "/$", params: { _splat: "botvis" } });
  };

  return (
    <div
      className="flex flex-wrap items-center justify-between gap-2 border-t border-border/60 px-3 py-2.5 text-xs sm:px-4"
      data-codex-chatgpt-dot-row={props.instanceId}
    >
      <div className="min-w-0 space-y-0.5">
        <div className="flex flex-wrap items-center gap-1.5 font-medium text-foreground">
          <Globe2Icon className="size-3.5 text-primary" />
          <span>{t("ChatGPT Dot companion", "ChatGPT Dot 网页伴生助手")}</span>
          {badgeMeta ? (
            <Badge variant={badgeMeta.variant} size="sm">
              {badgeMeta.label}
            </Badge>
          ) : (
            <Badge variant="outline" size="sm">
              {t("Independent quota", "独立网页额度")}
            </Badge>
          )}
        </div>
        <p className="text-muted-foreground">
          {matched?.dotUrl
            ? t(
                "Bound via isolated browser profile. Open chat or hand off work when CLI quota is low.",
                "已通过独立浏览器 Profile 绑定，CLI 限流时可直接接力继续任务。",
              )
            : t(
                "Optional: connect this account's official chatgpt.com/dots page in an isolated browser profile.",
                "可选：在独立浏览器 Profile 中绑定此账号的官方 chatgpt.com/dots 页面。",
              )}
        </p>
      </div>
      <div className="flex items-center gap-1.5">
        {matched?.dotUrl ? (
          <Button type="button" size="xs" variant="outline" onClick={() => openDotChat(matched)}>
            {t("Open chat", "打开对话")}
          </Button>
        ) : null}
        <Button
          type="button"
          size="xs"
          variant={matched ? "ghost" : "outline"}
          onClick={() => setDialogOpen(true)}
        >
          {matched ? t("Manage", "管理") : t("Enable & bind", "开启并绑定")}
        </Button>
      </div>

      <ChatGptDotBindingDialog
        open={dialogOpen}
        onOpenChange={setDialogOpen}
        binding={matched}
        browserAvailability={status?.browserAvailability ?? null}
        seedCodexAccount={
          matched
            ? null
            : {
                instanceId: props.instanceId,
                displayName: props.displayName,
                email: props.authEmail ?? null,
              }
        }
        onChanged={() => void load()}
        onOpenChat={openDotChat}
      />
    </div>
  );
}

export function ChatGptDotRateLimitNudge({
  instanceId,
  displayName,
  accountEmail,
}: {
  readonly instanceId?: string | undefined;
  readonly displayName?: string | undefined;
  readonly accountEmail?: string | undefined;
}) {
  const navigate = useNavigate();
  const api = useBotvisApi();
  const t = useBotvisText();
  const [status, setStatus] = useState<ChatGptDotStatusResponse | null>(null);
  const [dialogOpen, setDialogOpen] = useState(false);

  const load = useCallback(async () => {
    try {
      const next = await api.getChatGptDotStatus();
      setStatus(next);
    } catch {
      // Optional feature: stay silent when API unavailable.
    }
  }, [api]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads optional Dot status when a Codex account is rate-limited
  useEffect(() => {
    let cancelled = false;
    void api
      .getChatGptDotStatus()
      .then((next) => {
        if (!cancelled) setStatus(next);
      })
      .catch(() => {
        // Optional feature: stay silent when API unavailable.
      });
    return () => {
      cancelled = true;
    };
  }, [api]);

  if (status === null) return null;

  const normalized = accountEmail?.trim().toLowerCase();
  const matched = instanceId
    ? findMatchingDotBindingForCodex(status.bindings, instanceId, accountEmail)
    : normalized
      ? (status.bindings.find(
          (b) =>
            b.verifiedEmail?.toLowerCase() === normalized ||
            b.expectedEmail?.toLowerCase() === normalized,
        ) ?? null)
      : null;
  const resolvedInstanceId =
    instanceId ??
    (normalized
      ? status.detectedCodexAccounts.find((a) => a.email?.toLowerCase() === normalized)?.instanceId
      : undefined) ??
    null;

  return (
    <div className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-primary/25 bg-primary/5 px-3 py-2 text-xs">
      <div className="flex min-w-0 items-center gap-2 text-foreground">
        <Globe2Icon className="size-3.5 shrink-0 text-primary" />
        <span className="truncate">
          {matched?.dotUrl
            ? t(
                "CLI limit reached. Continue with your paired ChatGPT Dot (independent quota).",
                "Codex CLI 额度已达上限，可切换至同账号 ChatGPT Dot 继续（独立额度）。",
              )
            : t(
                "CLI limit reached. Optional: pair this account's ChatGPT Dot web companion.",
                "Codex CLI 额度已达上限，可按需开启同账号 ChatGPT Dot 网页伴生助手接力。",
              )}
        </span>
      </div>
      <Button
        type="button"
        size="xs"
        variant="outline"
        onClick={() => {
          if (matched?.dotUrl) {
            setBotvisWorkspaceMode("bot");
            selectBotvisBot(matched.companionBotId);
            selectBotvisConversation(matched.companionBotId, matched.companionConversationId);
            void navigate({ to: "/$", params: { _splat: "botvis" } });
          } else {
            setDialogOpen(true);
          }
        }}
      >
        {matched?.dotUrl ? t("Open Dot", "前往 Dot") : t("Bind Dot", "绑定 Dot")}
      </Button>

      <ChatGptDotBindingDialog
        open={dialogOpen}
        onOpenChange={setDialogOpen}
        binding={matched}
        browserAvailability={status.browserAvailability}
        seedCodexAccount={
          matched || !resolvedInstanceId
            ? null
            : {
                instanceId: resolvedInstanceId,
                displayName: displayName ?? accountEmail ?? "ChatGPT",
                email: accountEmail ?? null,
              }
        }
        onChanged={() => void load()}
      />
    </div>
  );
}

export interface ChatGptDotConversationBarProps {
  readonly binding: ChatGptDotBindingWithRuntime;
  readonly onBindingChange: (next: ChatGptDotBindingWithRuntime | null) => void;
  readonly onSynced: () => void | Promise<void>;
}

export function ChatGptDotConversationBar({
  binding,
  onBindingChange,
  onSynced,
}: ChatGptDotConversationBarProps) {
  const api = useBotvisApi();
  const t = useBotvisText();
  const locale = useBotvisLocale();
  const [busy, setBusy] = useState<string | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);

  const meta = resolveDotStatusMeta(binding.runtime.status, locale);

  const handleToggle = async () => {
    setBusy("toggle");
    try {
      const updated = await api.toggleChatGptDotBinding(binding.id, !binding.enabled);
      onBindingChange(updated);
      bumpBotvisEventVersion();
    } finally {
      setBusy(null);
    }
  };

  const handleSync = async () => {
    setBusy("sync");
    try {
      const res = await api.syncChatGptDotBinding(binding.id);
      onBindingChange(res.binding);
      await onSynced();
    } finally {
      setBusy(null);
    }
  };

  const handleClearLocal = async () => {
    setBusy("clear");
    try {
      const updated = await api.clearChatGptDotLocalHistory(binding.id);
      onBindingChange(updated);
      setConfirmClear(false);
      await onSynced();
    } finally {
      setBusy(null);
    }
  };

  return (
    <div
      className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border/70 bg-muted/20 px-3 py-2 text-xs"
      data-botvis-chatgpt-dot-bar={binding.id}
    >
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <Globe2Icon className="size-3.5 shrink-0 text-primary" />
        <Badge variant={meta.variant} size="sm">
          {meta.label}
        </Badge>
        <span className="truncate text-muted-foreground">
          {binding.verifiedEmail ?? binding.expectedEmail ?? "chatgpt.com/dots"}
        </span>
        {binding.runtime.activity ? (
          <span className="text-primary">{binding.runtime.activity}</span>
        ) : null}
        {binding.runtime.lastError ? (
          <span className="truncate text-amber-700 dark:text-amber-300">
            {binding.runtime.lastError}
          </span>
        ) : null}
      </div>

      <div className="flex flex-wrap items-center gap-1">
        <Button
          type="button"
          size="xs"
          variant="ghost"
          disabled={busy !== null}
          onClick={() => void handleToggle()}
        >
          {binding.enabled ? <PauseIcon className="size-3" /> : <PlayIcon className="size-3" />}
          {binding.enabled ? t("Pause", "暂停") : t("Resume", "恢复")}
        </Button>
        <Button
          type="button"
          size="xs"
          variant="ghost"
          disabled={busy !== null || !binding.enabled}
          onClick={() => void handleSync()}
        >
          <RefreshCwIcon className="size-3" />
          {t("Sync", "同步")}
        </Button>
        {confirmClear ? (
          <>
            <Button
              type="button"
              size="xs"
              variant="destructive"
              disabled={busy !== null}
              onClick={() => void handleClearLocal()}
            >
              {t("Confirm clear local", "确认仅清空本地")}
            </Button>
            <Button type="button" size="xs" variant="ghost" onClick={() => setConfirmClear(false)}>
              {t("Cancel", "取消")}
            </Button>
          </>
        ) : (
          <Button
            type="button"
            size="xs"
            variant="ghost"
            disabled={busy !== null}
            onClick={() => setConfirmClear(true)}
            title={t(
              "Clears local Botvis history only; official ChatGPT conversation stays untouched.",
              "仅清空 Botvis 本地记录，不影响官方 ChatGPT 对话。",
            )}
          >
            <Trash2Icon className="size-3" />
            {t("Clear local", "清空本地")}
          </Button>
        )}
        <Button type="button" size="xs" variant="outline" onClick={() => setSettingsOpen(true)}>
          <Settings2Icon className="size-3" />
          {t("Binding", "连接设置")}
        </Button>
      </div>

      <ChatGptDotBindingDialog
        open={settingsOpen}
        onOpenChange={setSettingsOpen}
        binding={binding}
        browserAvailability={null}
        onChanged={onBindingChange}
      />
    </div>
  );
}

export interface ChatGptDotForwardSectionProps {
  readonly sourceTitle: string;
  readonly sourceSessionId?: string | null | undefined;
  readonly sourceWorkspaceRoot?: string | null | undefined;
  readonly messages?:
    | ReadonlyArray<{
        readonly role: "user" | "assistant" | "system";
        readonly text: string;
        readonly createdAt?: string | undefined;
      }>
    | undefined;
  readonly onForwarded?: (() => void) | undefined;
}

export function ChatGptDotForwardSection({
  sourceTitle,
  sourceSessionId,
  sourceWorkspaceRoot,
  messages,
  onForwarded,
}: ChatGptDotForwardSectionProps) {
  const api = useBotvisApi();
  const t = useBotvisText();
  const [bindings, setBindings] = useState<ChatGptDotBindingWithRuntime[]>([]);
  const [targetId, setTargetId] = useState("");
  const [mode, setMode] = useState<ChatGptDotForwardMode>("local_reference");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const list = await api.listChatGptDotBindings();
      const ready = list.filter((b) => b.enabled && Boolean(b.dotUrl));
      setBindings(ready);
      setTargetId((prev) => (ready.some((b) => b.id === prev) ? prev : (ready[0]?.id ?? "")));
    } catch {
      setBindings([]);
    }
  }, [api]);

  useBotvisRefreshEffect(load, undefined, { aggregateTypes: ["chatgpt_dot"] });

  if (bindings.length === 0) return null;

  const handleForward = async () => {
    if (!targetId) return;
    setBusy(true);
    setNotice(null);
    try {
      const res = await api.forwardToChatGptDot(targetId, {
        sourceTitle,
        sourceSessionId: sourceSessionId ?? null,
        sourceWorkspaceRoot: sourceWorkspaceRoot ?? null,
        mode,
        messages,
      });
      setNotice(
        res.snapshotPath
          ? t("Snapshot reference queued for ChatGPT Dot.", "已生成只读快照引用并提交给 Dot。")
          : t("Task handoff queued for ChatGPT Dot.", "已提交转发任务给 Dot。"),
      );
      setBotvisWorkspaceMode("bot");
      selectBotvisBot(res.companionBotId);
      selectBotvisConversation(res.companionBotId, res.companionConversationId);
      onForwarded?.();
    } catch (err) {
      setNotice(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-2 rounded-xl border border-border/70 bg-muted/20 p-3 text-xs">
      <div className="flex items-center gap-1.5 font-medium text-foreground">
        <Globe2Icon className="size-3.5 text-primary" />
        <span>
          {t("Forward to ChatGPT Dot (independent quota)", "转发到 ChatGPT Dot 接力（独立额度）")}
        </span>
      </div>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        <Select value={targetId} onValueChange={(v) => setTargetId(String(v ?? ""))}>
          <SelectTrigger size="sm" className="w-full">
            <SelectValue>
              {bindings.find((b) => b.id === targetId)?.displayName ?? t("Select Dot", "选择 Dot")}
            </SelectValue>
          </SelectTrigger>
          <SelectPopup>
            {bindings.map((b) => (
              <SelectItem key={b.id} value={b.id}>
                {b.displayName}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
        <Select
          value={mode}
          onValueChange={(v) => {
            if (v === "local_reference" || v === "recent" || v === "full" || v === "reference") {
              setMode(v);
            }
          }}
        >
          <SelectTrigger size="sm" className="w-full">
            <SelectValue>
              {mode === "local_reference"
                ? t("Local snapshot reference", "本地快照引用（推荐）")
                : mode === "recent"
                  ? t("Recent 20 messages", "最近 20 条文字")
                  : mode === "full"
                    ? t("Full transcript", "全部文字记录")
                    : t("Session ID only", "仅会话标识")}
            </SelectValue>
          </SelectTrigger>
          <SelectPopup>
            <SelectItem value="local_reference">
              {t("Local snapshot reference (recommended)", "本地快照引用（推荐）")}
            </SelectItem>
            <SelectItem value="recent">{t("Recent 20 messages", "最近 20 条文字")}</SelectItem>
            <SelectItem value="full">{t("Full transcript", "全部文字记录")}</SelectItem>
            <SelectItem value="reference">{t("Session ID only", "仅会话标识")}</SelectItem>
          </SelectPopup>
        </Select>
      </div>
      {notice ? <div className="text-muted-foreground">{notice}</div> : null}
      <Button
        type="button"
        size="xs"
        variant="outline"
        disabled={busy || !targetId}
        onClick={() => void handleForward()}
      >
        {busy ? t("Forwarding…", "正在转发…") : t("Forward to Dot", "一键转发至 Dot")}
      </Button>
    </div>
  );
}
