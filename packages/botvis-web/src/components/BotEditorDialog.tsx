import { useCallback, useState } from "react";
import { useGT, useMessages } from "gt-react";
import {
  ChevronDownIcon,
  ChevronRightIcon,
  LockIcon,
  PlusIcon,
  RefreshCwIcon,
  ShuffleIcon,
  SparklesIcon,
  Trash2Icon,
} from "lucide-react";
import {
  MAX_BOT_STARTER_PROMPTS,
  sanitizeBotChatIntro,
  sanitizeBotStarterPrompts,
} from "@t3tools/client-runtime/bot-welcome";
import type {
  BotMemoryPolicy,
  BotProjectScope,
  BotProjectScopeMode,
  BotTemplate,
  PermissionMode,
  ProjectInstance,
  ProjectRootGroup,
} from "@botvis/contracts";

import { BotvisBrandCharacter } from "~/components/bot-character-configurable/BotvisBrandCharacter";
import { ConfigurableBotCharacter } from "~/components/bot-character-configurable/ConfigurableBotCharacter";
import { CustomBotCharacter } from "~/components/bot-character-configurable/CustomBotCharacter";
import { runtimeModeConfig } from "~/components/chat/runtimeModeConfig";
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
import { BotSettingsTextField } from "./BotSettingsText.tsx";
import { Textarea } from "~/components/ui/textarea";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { useEnvironmentSettings } from "~/hooks/useSettings";

import type { BotRosterItem, BotUpsertInput, BotvisProviderInfo } from "../api.ts";
import {
  BOTVIS_BRAND_AVATAR,
  botColors,
  botShapes,
  encodeBotAvatar,
  getDefaultNewBotAvatar,
  isBotvisBrandAvatar,
  isCustomBotAvatar,
  resolveBotAppearance,
  type BotColor,
  type BotShape,
} from "../botAvatar.ts";
import { hashAvatarKey, processCustomBotAvatarFile } from "../customBotAvatar.ts";
import { BotAvatarCustomControls } from "./BotAvatarCustomControls.tsx";
import { BotDeleteConfirmDialog } from "./BotDeleteConfirmDialog.tsx";
import { BotGroupPicker, useBotGroupSelection } from "./BotGroupPicker.tsx";
import {
  bumpBotvisEventVersion,
  setBotvisSettingsSection,
  useBotvisApi,
  useBotvisEnvironmentId,
  useBotvisRefreshEffect,
} from "../context/BotvisContext.tsx";
import { DEFAULT_BOT_ID } from "../hubSelection.ts";
import { useBotvisLocale, useBotvisText } from "../i18n.ts";
import {
  BOT_PERMISSION_MODES,
  BOT_PERMISSION_SYSTEM_DEFAULT_META,
  BOT_PERMISSION_SYSTEM_DEFAULT_VALUE,
  getBotPermissionModeMeta,
  type BotPermissionSelectValue,
} from "../permissionMode.ts";
import { parseCsvTokens } from "../sorting.ts";
import { BotConnectorBindingsSection } from "./BotConnectorBindingsSection.tsx";
import { BotvisProjectPicker } from "./BotvisProjectPicker.tsx";
import { ScheduleExecutorPicker } from "./ScheduleExecutorControls.tsx";
import type { ScheduleExecutorSelection } from "./scheduleExecutor.logic.ts";

export const FALLBACK_PROVIDERS: ReadonlyArray<BotvisProviderInfo> = [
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

const DEFAULT_MEMORY_POLICY: BotMemoryPolicy = {
  autoRecordRoutineFacts: true,
  confirmOnConflictUpdate: false,
  confirmOnForget: true,
  confirmOnCrossProjectPromote: true,
  inheritGlobalMemory: true,
  shareProjectMemory: true,
};

function botToExecutorSelection(
  bot: BotRosterItem | null,
  initialTemplate?: BotTemplate | null,
): ScheduleExecutorSelection | null {
  if (bot) {
    const instanceId = bot.defaultInstanceId?.trim() || undefined;
    const provider = bot.defaultProvider?.trim() || bot.provider?.trim() || undefined;
    const model = bot.defaultModel?.trim() || bot.model?.trim() || "";
    if (!instanceId && !provider && !model) return null;
    return {
      ...(instanceId ? { instanceId } : {}),
      ...(provider ? { provider } : {}),
      model,
      ...(bot.defaultModelOptions && bot.defaultModelOptions.length > 0
        ? {
            modelOptions: bot.defaultModelOptions.map((item) => ({
              id: item.id,
              value: item.value,
            })),
          }
        : {}),
    };
  }
  if (initialTemplate) {
    const provider = initialTemplate.defaultProvider?.trim() || undefined;
    const model = initialTemplate.defaultModel?.trim() || "";
    if (!provider && !model) return null;
    return {
      ...(provider ? { provider } : {}),
      model,
    };
  }
  return null;
}

export interface BotEditorDialogProps {
  readonly open: boolean;
  readonly bot: BotRosterItem | null;
  readonly initialTemplate?: BotTemplate | null | undefined;
  readonly templates: ReadonlyArray<BotTemplate>;
  readonly projects: ReadonlyArray<ProjectInstance>;
  readonly rootGroups: ReadonlyArray<ProjectRootGroup>;
  readonly onClose: () => void;
  readonly onSaved: (bot: BotRosterItem) => void;
  readonly onDeleted?: ((deletedId: string) => void) | undefined;
}

export interface BotEditorFormProps extends Omit<BotEditorDialogProps, "open" | "onClose"> {
  readonly inline?: boolean | undefined;
  readonly initialSavedNotice?: boolean | undefined;
  readonly onClose?: (() => void) | undefined;
}

export function BotEditorForm({
  bot,
  initialTemplate,
  templates,
  projects,
  rootGroups,
  inline = false,
  initialSavedNotice = false,
  onClose,
  onSaved,
  onDeleted,
}: BotEditorFormProps) {
  const api = useBotvisApi();
  const activeEnvironmentId = useBotvisEnvironmentId();
  const locale = useBotvisLocale();
  const t = useBotvisText();
  const gt = useGT();
  const m = useMessages();
  const primarySettings = useEnvironmentSettings(activeEnvironmentId);

  const initialAppearance = bot
    ? resolveBotAppearance(bot.avatar, bot.id)
    : getDefaultNewBotAvatar();
  const initialScope: BotProjectScope = bot?.projectScope ??
    initialTemplate?.projectScope ?? { mode: "all" };
  const initialPolicy: BotMemoryPolicy = bot?.memoryPolicy ??
    initialTemplate?.memoryPolicy ?? { ...DEFAULT_MEMORY_POLICY };

  const [customAvatarUrl, setCustomAvatarUrl] = useState<string | null>(() =>
    bot && isCustomBotAvatar(bot.avatar) ? bot.avatar : null,
  );
  const [customAvatarAnimated, setCustomAvatarAnimated] = useState<boolean | undefined>(undefined);
  const [avatarUploadError, setAvatarUploadError] = useState<string | null>(null);
  const [avatarDragging, setAvatarDragging] = useState(false);
  const [useBrandAvatar, setUseBrandAvatar] = useState<boolean>(() =>
    Boolean(bot && isBotvisBrandAvatar(bot.avatar, bot.id)),
  );
  const [avatarShape, setAvatarShape] = useState<BotShape>(initialAppearance.shape);
  const [avatarColor, setAvatarColor] = useState<BotColor>(initialAppearance.color);
  const [name, setName] = useState(bot?.name ?? initialTemplate?.name ?? "");
  const [customRoleLabel, setCustomRoleLabel] = useState(
    bot?.customRoleLabel ?? initialTemplate?.customRoleLabel ?? "",
  );
  const [description, setDescription] = useState(
    bot?.description ?? initialTemplate?.description ?? "",
  );
  const [chatIntro, setChatIntro] = useState(
    () => sanitizeBotChatIntro(bot?.chatIntro ?? initialTemplate?.chatIntro ?? null) ?? "",
  );
  const [starterPrompts, setStarterPrompts] = useState<
    Array<{ readonly id: string; readonly label: string; readonly prompt: string }>
  >(() =>
    sanitizeBotStarterPrompts(
      bot?.starterPrompts ?? initialTemplate?.starterPrompts ?? [],
      MAX_BOT_STARTER_PROMPTS,
    ).map((item, idx) => ({
      id: `starter-${idx}-${item.label}`,
      label: item.label,
      prompt: item.prompt,
    })),
  );
  const [regeneratingProfile, setRegeneratingProfile] = useState(false);
  const [profileNotice, setProfileNotice] = useState<string | null>(null);
  const [instructions, setInstructions] = useState(
    bot?.instructions ?? initialTemplate?.instructions ?? "",
  );
  const [localOverride, setLocalOverride] = useState(bot?.localOverride ?? "");
  const [enabledConnectorSlots, setEnabledConnectorSlots] = useState<string[]>(
    bot?.enabledConnectorSlots ?? [],
  );
  const [connectorBindings, setConnectorBindings] = useState<
    NonNullable<BotUpsertInput["connectorBindings"]>
  >(bot?.connectorBindings ?? {});
  const [capabilityModelOverrides, setCapabilityModelOverrides] = useState<
    NonNullable<BotUpsertInput["capabilityModelOverrides"]>
  >(bot?.capabilityModelOverrides ?? {});
  const [protectedBlueprintExpanded, setProtectedBlueprintExpanded] = useState(false);
  const isStoreProtected = bot?.protectionMode === "store_protected";
  const [executorSelection, setExecutorSelection] = useState<ScheduleExecutorSelection | null>(() =>
    botToExecutorSelection(bot, initialTemplate),
  );
  const [permissionMode, setPermissionMode] = useState<PermissionMode | null>(
    bot ? (bot.permissionMode ?? null) : (initialTemplate?.permissionMode ?? null),
  );
  const [scopeMode, setScopeMode] = useState<BotProjectScopeMode>(initialScope.mode);
  const [scopeTagsCsv, setScopeTagsCsv] = useState((initialScope.tags ?? []).join(", "));
  const [scopeRootGroupIds, setScopeRootGroupIds] = useState<string[]>(
    initialScope.rootGroupIds ?? [],
  );
  const [scopeProjectIds, setScopeProjectIds] = useState<string[]>(initialScope.projectIds ?? []);
  const [excludeProjectIds, setExcludeProjectIds] = useState<string[]>(
    initialScope.excludeProjectIds ?? [],
  );
  const [memoryPolicy, setMemoryPolicy] = useState<BotMemoryPolicy>(initialPolicy);
  const [tapFirstInteractive, setTapFirstInteractive] = useState<boolean>(
    bot?.tapFirstInteractive !== false,
  );

  const [submitting, setSubmitting] = useState(false);
  const [savedNotice, setSavedNotice] = useState(initialSavedNotice);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const groupSelection = useBotGroupSelection(!bot);
  const isDefaultBot = bot?.id === DEFAULT_BOT_ID;
  const [proactiveEnabled, setProactiveEnabled] = useState<boolean | null>(
    isDefaultBot ? true : null,
  );
  const [proactiveSaving, setProactiveSaving] = useState(false);

  const loadProactiveEnabled = useCallback(async () => {
    if (!isDefaultBot) {
      setProactiveEnabled(null);
      return;
    }
    try {
      const snapshot = await api.getProactiveSnapshot(DEFAULT_BOT_ID);
      setProactiveEnabled(snapshot.config.enabled);
    } catch {
      // Non-fatal: keep previous toggle state.
    }
  }, [api, isDefaultBot]);

  useBotvisRefreshEffect(loadProactiveEnabled, undefined, {
    aggregateTypes: ["proactive"],
  });

  const handleToggleProactive = (checked: boolean) => {
    if (!isDefaultBot) return;
    const prev = proactiveEnabled;
    setProactiveEnabled(checked);
    setProactiveSaving(true);
    setError(null);
    void api
      .updateProactiveConfig({
        botId: DEFAULT_BOT_ID,
        enabled: checked,
        onboardingCompleted: true,
      })
      .then((res) => {
        setProactiveEnabled(res.config.enabled);
        bumpBotvisEventVersion();
      })
      .catch((err) => {
        setProactiveEnabled(prev);
        setError(
          err instanceof Error
            ? err.message
            : t("Failed to update Proactive Assistant setting.", "更新主动助手开关失败。"),
        );
      })
      .finally(() => {
        setProactiveSaving(false);
      });
  };

  const applyTemplate = (tpl: BotTemplate) => {
    setName(tpl.name);
    setCustomRoleLabel(tpl.customRoleLabel);
    setDescription(tpl.description);
    setChatIntro(sanitizeBotChatIntro(tpl.chatIntro ?? null) ?? "");
    setStarterPrompts(
      sanitizeBotStarterPrompts(tpl.starterPrompts ?? [], MAX_BOT_STARTER_PROMPTS).map(
        (item, idx) => ({
          id: `tpl-${tpl.id}-${idx}-${item.label}`,
          label: item.label,
          prompt: item.prompt,
        }),
      ),
    );
    setInstructions(tpl.instructions);
    setExecutorSelection(botToExecutorSelection(null, tpl));
    setPermissionMode(tpl.permissionMode);
    setScopeMode(tpl.projectScope.mode);
    setScopeTagsCsv((tpl.projectScope.tags ?? []).join(", "));
    setScopeRootGroupIds(tpl.projectScope.rootGroupIds ?? []);
    setScopeProjectIds(tpl.projectScope.projectIds ?? []);
    setExcludeProjectIds(tpl.projectScope.excludeProjectIds ?? []);
    setMemoryPolicy({ ...tpl.memoryPolicy });
  };

  const toggleId = (list: string[], id: string, setter: (next: string[]) => void) => {
    setter(list.includes(id) ? list.filter((item) => item !== id) : [...list, id]);
  };

  const handleRegenerateChatProfile = async () => {
    if (!bot || regeneratingProfile) return;
    setRegeneratingProfile(true);
    setProfileNotice(null);
    setError(null);
    try {
      const res = await api.ensureBotChatProfile(bot.id, {
        locale,
        force: true,
        preview: true,
        draft: {
          name: name.trim() || bot.name,
          description: description.trim(),
          ...(!isStoreProtected ? { instructions: instructions.trim() } : {}),
          customRoleLabel: customRoleLabel.trim() || null,
        },
      });
      const nextIntro = sanitizeBotChatIntro(res.bot.chatIntro ?? null) ?? "";
      const nextPrompts = sanitizeBotStarterPrompts(
        res.bot.starterPrompts ?? [],
        MAX_BOT_STARTER_PROMPTS,
      );
      setChatIntro(nextIntro);
      setStarterPrompts(
        nextPrompts.map((item, idx) => ({
          id: `regen-${Date.now()}-${idx}`,
          label: item.label,
          prompt: item.prompt,
        })),
      );
      setProfileNotice(
        t(
          "Updated draft welcome intro & quick entries. Review and click Save to apply.",
          "已重新生成欢迎介绍与快捷入口，可微调后点击保存生效。",
        ),
      );
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : t("Failed to regenerate welcome intro.", "重新生成欢迎介绍失败。"),
      );
    } finally {
      setRegeneratingProfile(false);
    }
  };

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    const trimmedName = name.trim();
    if (!trimmedName) {
      setError(t("Bot name is required.", "请填写 Bot 名称。"));
      return;
    }

    setSubmitting(true);
    setError(null);

    const projectScope: BotProjectScope = {
      mode: scopeMode,
      ...(scopeMode === "filter"
        ? {
            tags: parseCsvTokens(scopeTagsCsv),
            rootGroupIds: scopeRootGroupIds,
          }
        : {}),
      ...(scopeMode === "explicit" ? { projectIds: scopeProjectIds } : {}),
      ...(excludeProjectIds.length > 0 ? { excludeProjectIds } : {}),
    };

    const payload: BotUpsertInput = {
      name: trimmedName,
      avatar: customAvatarUrl
        ? customAvatarUrl
        : useBrandAvatar
          ? BOTVIS_BRAND_AVATAR
          : encodeBotAvatar(avatarShape, avatarColor),
      description: description.trim(),
      chatIntro: chatIntro.trim() || null,
      starterPrompts: starterPrompts
        .map((item) => ({ label: item.label.trim(), prompt: item.prompt.trim() }))
        .filter((item) => item.label.length > 0 && item.prompt.length > 0)
        .slice(0, MAX_BOT_STARTER_PROMPTS),
      ...(!isStoreProtected ? { instructions: instructions.trim() } : {}),
      localOverride: localOverride.trim(),
      ...(enabledConnectorSlots.length > 0 || (bot?.enabledConnectorSlots?.length ?? 0) > 0
        ? { enabledConnectorSlots }
        : {}),
      ...(Object.keys(connectorBindings).length > 0 ||
      Object.keys(bot?.connectorBindings ?? {}).length > 0
        ? { connectorBindings }
        : {}),
      ...(Object.keys(capabilityModelOverrides).length > 0 ||
      Object.keys(bot?.capabilityModelOverrides ?? {}).length > 0
        ? { capabilityModelOverrides }
        : {}),
      customRoleLabel: customRoleLabel.trim() || null,
      defaultInstanceId: executorSelection?.instanceId?.trim() ?? "",
      defaultProvider: executorSelection?.provider?.trim() ?? "",
      defaultModel: executorSelection?.model.trim() ?? "",
      defaultModelOptions:
        executorSelection?.modelOptions && executorSelection.modelOptions.length > 0
          ? executorSelection.modelOptions.map((item) => ({ id: item.id, value: item.value }))
          : [],
      provider: executorSelection?.provider?.trim() ?? "",
      model: executorSelection?.model.trim() ?? "",
      permissionMode: permissionMode ?? "",
      projectScope,
      memoryPolicy,
      tapFirstInteractive,
      enabled: bot?.enabled ?? true,
      ...(!bot ? { autoOnboard: true, locale } : {}),
    };

    try {
      const saved = bot ? await api.updateBot(bot.id, payload) : await api.createBot(payload);
      if (!bot) {
        await groupSelection.persistForCreatedBot(saved.id);
      }
      bumpBotvisEventVersion();
      onSaved(saved);
      if (inline) {
        setSavedNotice(true);
      } else {
        onClose?.();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : t("Failed to save Bot", "保存 Bot 失败"));
    } finally {
      setSubmitting(false);
    }
  };

  const handleDelete = async () => {
    if (!bot || isDefaultBot) return;
    setSubmitting(true);
    setDeleteError(null);
    setError(null);
    try {
      await api.deleteBot(bot.id);
      setConfirmDelete(false);
      bumpBotvisEventVersion();
      onDeleted?.(bot.id);
      onClose?.();
    } catch (err) {
      const message =
        err instanceof Error ? err.message : t("Failed to delete Bot", "删除 Bot 失败");
      setDeleteError(message);
      setError(message);
    } finally {
      setSubmitting(false);
    }
  };

  const formBody = (
    <>
      {error ? (
        <div className="rounded-md border border-destructive/30 bg-destructive/8 px-3 py-2 text-xs text-destructive-foreground">
          {error}
        </div>
      ) : null}

      {savedNotice ? (
        <div className="rounded-md border border-emerald-500/30 bg-emerald-500/8 px-3 py-2 text-xs text-foreground">
          {t("Default settings saved.", "默认设置已保存。")}
        </div>
      ) : null}

      {!bot && templates.length > 0 ? (
        <div className="space-y-1.5 rounded-lg border border-border bg-background p-3">
          <div className="text-xs font-medium text-foreground">
            {t("Quick-fill from Starter Template (optional)", "从可选预设模板快速填充")}
          </div>
          <div className="flex flex-wrap gap-1.5">
            {templates.map((tpl) => (
              <Button
                key={tpl.id}
                type="button"
                size="xs"
                variant="outline"
                onClick={() => applyTemplate(tpl)}
              >
                {tpl.name}
              </Button>
            ))}
          </div>
        </div>
      ) : null}

      <div className="space-y-3 rounded-2xl border border-border bg-card/60 p-4">
        <div className="flex flex-wrap items-center gap-4">
          <div
            className={`relative flex size-18 shrink-0 items-center justify-center rounded-2xl bg-muted/40 transition-shadow ${
              avatarDragging ? "ring-2 ring-primary ring-offset-2 ring-offset-background" : ""
            }`}
            onDragOver={(event) => {
              event.preventDefault();
              if (!avatarDragging) setAvatarDragging(true);
            }}
            onDragLeave={() => setAvatarDragging(false)}
            onDrop={(event) => {
              event.preventDefault();
              setAvatarDragging(false);
              const file = event.dataTransfer.files?.[0];
              if (!file) return;
              setAvatarUploadError(null);
              void processCustomBotAvatarFile(file, locale)
                .then((processed) => {
                  setCustomAvatarUrl(processed.dataUrl);
                  setCustomAvatarAnimated(processed.animated);
                  setUseBrandAvatar(false);
                })
                .catch((err) => {
                  setAvatarUploadError(
                    err instanceof Error
                      ? err.message
                      : t("Failed to process custom icon.", "处理自定义图标失败。"),
                  );
                });
            }}
          >
            <div
              key={
                customAvatarUrl
                  ? hashAvatarKey(customAvatarUrl)
                  : useBrandAvatar
                    ? "brand"
                    : `${avatarShape}:${avatarColor}`
              }
              className="cbc-preview-pop"
            >
              {customAvatarUrl ? (
                <CustomBotCharacter
                  src={customAvatarUrl}
                  state="idle"
                  active
                  phaseSeed={bot?.id ?? "editor-preview"}
                  size={64}
                  decorative
                />
              ) : useBrandAvatar ? (
                <BotvisBrandCharacter state="idle" active size={64} decorative />
              ) : (
                <ConfigurableBotCharacter
                  appearance={{ shape: avatarShape, color: avatarColor, accessory: "none" }}
                  state="idle"
                  active
                  phaseSeed={bot?.id ?? "editor-preview"}
                  size={64}
                  decorative
                />
              )}
            </div>
            <Tooltip>
              <TooltipTrigger
                render={
                  <button
                    type="button"
                    aria-label={t("Randomize appearance", "随机外观")}
                    onClick={() => {
                      const nextShape = botShapes[Math.floor(Math.random() * botShapes.length)]?.id;
                      const nextColor = botColors[Math.floor(Math.random() * botColors.length)]?.id;
                      setCustomAvatarUrl(null);
                      setCustomAvatarAnimated(undefined);
                      setAvatarUploadError(null);
                      setUseBrandAvatar(false);
                      if (nextShape) setAvatarShape(nextShape);
                      if (nextColor) setAvatarColor(nextColor);
                    }}
                    className="absolute -right-1.5 -bottom-1.5 inline-flex size-6 cursor-pointer items-center justify-center rounded-full border border-border bg-background text-muted-foreground shadow-xs transition-transform hover:scale-105 hover:text-foreground active:scale-95"
                  >
                    <ShuffleIcon className="size-3" />
                  </button>
                }
              />
              <TooltipPopup side="bottom">{t("Randomize appearance", "随机外观")}</TooltipPopup>
            </Tooltip>
          </div>
          <div className="min-w-0 flex-1 space-y-2.5">
            <div className="flex flex-wrap gap-1.5">
              {isDefaultBot ? (
                <button
                  type="button"
                  aria-label="Botvis"
                  aria-pressed={!customAvatarUrl && useBrandAvatar}
                  data-bot-interactive=""
                  onClick={() => {
                    setCustomAvatarUrl(null);
                    setCustomAvatarAnimated(undefined);
                    setAvatarUploadError(null);
                    setUseBrandAvatar(true);
                  }}
                  className={`flex size-9 cursor-pointer items-center justify-center rounded-xl transition-colors ${
                    !customAvatarUrl && useBrandAvatar
                      ? "bg-accent ring-2 ring-foreground/40"
                      : "hover:bg-accent/55"
                  }`}
                >
                  <BotvisBrandCharacter state="idle" size={30} decorative />
                </button>
              ) : null}
              {botShapes.map((shape) => {
                const selected = !customAvatarUrl && !useBrandAvatar && avatarShape === shape.id;
                return (
                  <button
                    key={shape.id}
                    type="button"
                    aria-label={shape.id}
                    aria-pressed={selected}
                    data-bot-interactive=""
                    onClick={() => {
                      setCustomAvatarUrl(null);
                      setCustomAvatarAnimated(undefined);
                      setAvatarUploadError(null);
                      setUseBrandAvatar(false);
                      setAvatarShape(shape.id);
                    }}
                    className={`flex size-9 cursor-pointer items-center justify-center rounded-xl transition-colors ${
                      selected ? "bg-accent ring-2 ring-foreground/40" : "hover:bg-accent/55"
                    }`}
                  >
                    <ConfigurableBotCharacter
                      appearance={{ shape: shape.id, color: avatarColor, accessory: "none" }}
                      state="idle"
                      size={30}
                      decorative
                    />
                  </button>
                );
              })}
            </div>
            <div className="flex flex-wrap gap-2">
              {botColors.map((color) => {
                const selected = !customAvatarUrl && !useBrandAvatar && avatarColor === color.id;
                return (
                  <button
                    key={color.id}
                    type="button"
                    aria-label={color.id}
                    aria-pressed={selected}
                    onClick={() => {
                      setCustomAvatarUrl(null);
                      setCustomAvatarAnimated(undefined);
                      setAvatarUploadError(null);
                      setUseBrandAvatar(false);
                      setAvatarColor(color.id);
                    }}
                    className={`size-5.5 cursor-pointer rounded-full transition-transform ${
                      selected
                        ? "scale-110 ring-2 ring-foreground ring-offset-2 ring-offset-background"
                        : "hover:scale-110 active:scale-95"
                    }`}
                    style={{ backgroundColor: color.fill }}
                  />
                );
              })}
            </div>
          </div>
        </div>

        <BotAvatarCustomControls
          customAvatarUrl={customAvatarUrl}
          customAvatarAnimated={customAvatarAnimated}
          botName={name}
          description={description}
          uploadError={avatarUploadError}
          onUploadErrorChange={setAvatarUploadError}
          onApplyCustomAvatar={(processed) => {
            setCustomAvatarUrl(processed.dataUrl);
            setCustomAvatarAnimated(processed.animated);
            setUseBrandAvatar(false);
          }}
          onResetToBuiltIn={() => {
            setCustomAvatarUrl(null);
            setCustomAvatarAnimated(undefined);
            if (isDefaultBot) {
              setUseBrandAvatar(true);
            }
          }}
        />
      </div>

      <div
        className={
          inline
            ? "grid grid-cols-1 gap-4 rounded-xl border border-border bg-background p-4 @lg:grid-cols-2"
            : "grid gap-4 sm:grid-cols-2"
        }
      >
        <label className="min-w-0 space-y-1.5 text-[13px]">
          <span className="font-medium text-foreground">{t("Bot Name", "Bot 名称")}</span>
          <Input
            size="sm"
            required
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder={t("e.g. OpsAgent or Personal Dev Bot", "例如 OpsAgent 或 研发助手")}
          />
        </label>

        <label className="min-w-0 space-y-1.5 text-[13px]">
          <span className="font-medium text-foreground">
            {t("Custom Role Label (optional)", "自定义标签（可选）")}
          </span>
          <Input
            size="sm"
            value={customRoleLabel}
            onChange={(e) => setCustomRoleLabel(e.target.value)}
            placeholder={t("Display label only, no rigid restriction", "仅作展示标签，无权限限制")}
          />
        </label>
      </div>

      {!bot ? (
        <div className="rounded-lg border border-border/60 bg-muted/20 p-3">
          <BotGroupPicker state={groupSelection} disabled={submitting} />
        </div>
      ) : null}

      <label className="block space-y-1.5 text-[13px]">
        <span className="font-medium text-foreground">{t("Description", "简介")}</span>
        <Textarea
          rows={2}
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          placeholder={t("Short summary of what this Bot handles", "简要说明该 Bot 负责的工作方向")}
        />
      </label>

      {!isDefaultBot ? (
        <section
          data-botvis-welcome-profile-editor=""
          className={
            inline
              ? "space-y-3 rounded-xl border border-border bg-background p-4 text-[13px]"
              : "space-y-3 rounded-xl border border-border/80 bg-muted/20 p-3.5 text-[13px]"
          }
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="space-y-0.5">
              <span className="font-medium text-foreground">
                {t("Welcome Intro & Quick Entries", "新会话欢迎介绍与快捷入口")}
              </span>
              <p className="text-[11px] text-muted-foreground">
                {t(
                  "Plain-language feature overview and up to 4 quick-action buttons shown when starting a new chat. Leave quick entries empty to hide them.",
                  "面向普通用户的简单功能特点介绍，以及新会话下方最多 4 个快捷入口（留空则不显示）。",
                )}
              </p>
            </div>
            {bot ? (
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={regeneratingProfile || submitting}
                onClick={() => void handleRegenerateChatProfile()}
              >
                <RefreshCwIcon className={`size-3 ${regeneratingProfile ? "animate-spin" : ""}`} />
                {regeneratingProfile
                  ? t("Generating...", "正在生成...")
                  : t("AI Refresh", "AI 一键更新")}
              </Button>
            ) : null}
          </div>

          {profileNotice ? (
            <div className="rounded-md border border-primary/25 bg-primary/8 px-2.5 py-1.5 text-[11px] text-foreground">
              {profileNotice}
            </div>
          ) : null}

          <label className="block space-y-1 text-xs">
            <span className="font-medium text-foreground">
              {t("Feature Overview (User-Facing)", "功能与特点介绍（展示给用户）")}
            </span>
            <Textarea
              rows={2}
              value={chatIntro}
              onChange={(e) => {
                setChatIntro(e.target.value);
                setProfileNotice(null);
              }}
              placeholder={t(
                "1-2 friendly sentences explaining what this Bot helps with (leave blank to use Description)",
                "用 1-2 句大白话介绍这个 Bot 能帮你做什么、有什么特点（留空则默认使用上方简介）",
              )}
            />
          </label>

          <div className="space-y-2 text-xs">
            <div className="flex items-center justify-between gap-2">
              <span className="font-medium text-foreground">
                {t(
                  `Quick Entries (${starterPrompts.length}/${MAX_BOT_STARTER_PROMPTS})`,
                  `快捷功能入口（${starterPrompts.length}/${MAX_BOT_STARTER_PROMPTS}）`,
                )}
              </span>
              {starterPrompts.length < MAX_BOT_STARTER_PROMPTS ? (
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  onClick={() =>
                    setStarterPrompts((prev) =>
                      prev.length >= MAX_BOT_STARTER_PROMPTS
                        ? prev
                        : [
                            ...prev,
                            {
                              id: `entry-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
                              label: "",
                              prompt: "",
                            },
                          ],
                    )
                  }
                >
                  <PlusIcon className="size-3" />
                  {t("Add Entry", "添加入口")}
                </Button>
              ) : null}
            </div>

            {starterPrompts.length === 0 ? (
              <p className="rounded-lg border border-dashed border-border/80 px-3 py-2 text-[11px] text-muted-foreground">
                {t(
                  "No quick entries configured. New chats will stay clean without starter buttons.",
                  "当前未配置快捷入口，新会话将保持干净不展示按钮。",
                )}
              </p>
            ) : (
              <div className="space-y-2">
                {starterPrompts.map((entry) => (
                  <div
                    key={entry.id}
                    className="grid grid-cols-1 gap-1.5 rounded-lg border border-border/70 bg-card/60 p-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,1.6fr)_auto] sm:items-center"
                  >
                    <Input
                      size="sm"
                      value={entry.label}
                      onChange={(e) => {
                        const value = e.target.value;
                        setStarterPrompts((prev) =>
                          prev.map((item) =>
                            item.id === entry.id ? { ...item, label: value } : item,
                          ),
                        );
                      }}
                      placeholder={t(
                        "Button title (e.g. Organize ideas)",
                        "入口标题（如：拆解零散想法）",
                      )}
                    />
                    <Input
                      size="sm"
                      value={entry.prompt}
                      onChange={(e) => {
                        const value = e.target.value;
                        setStarterPrompts((prev) =>
                          prev.map((item) =>
                            item.id === entry.id ? { ...item, prompt: value } : item,
                          ),
                        );
                      }}
                      placeholder={t("Prompt filled when clicked", "点击后填入输入框的提示词")}
                    />
                    <Button
                      type="button"
                      size="icon-xs"
                      variant="ghost"
                      aria-label={t("Remove entry", "删除此入口")}
                      onClick={() =>
                        setStarterPrompts((prev) => prev.filter((item) => item.id !== entry.id))
                      }
                    >
                      <Trash2Icon className="size-3.5 text-muted-foreground" />
                    </Button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </section>
      ) : null}

      {isStoreProtected ? (
        <div
          data-protected-blueprint-card=""
          className="rounded-xl border border-amber-500/35 bg-amber-500/5 p-3 text-xs"
        >
          <button
            type="button"
            onClick={() => setProtectedBlueprintExpanded((prev) => !prev)}
            className="flex w-full cursor-pointer items-center justify-between gap-2 text-left"
          >
            <span className="flex flex-wrap items-center gap-2 font-medium text-foreground">
              <LockIcon className="size-3.5 text-amber-600 dark:text-amber-400" />
              <span>
                {t(
                  "Built-in App Capabilities (Managed by Developer)",
                  "商店正版应用核心能力（由作者维护）",
                )}
              </span>
              <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-medium text-amber-700 dark:text-amber-300">
                {bot?.publisherType === "official"
                  ? t("👑 Official", "👑 官方出品")
                  : t("🟦 Certified Developer", "🟦 认证开发者")}
              </span>
            </span>
            {protectedBlueprintExpanded ? (
              <ChevronDownIcon className="size-3.5 text-muted-foreground" />
            ) : (
              <ChevronRightIcon className="size-3.5 text-muted-foreground" />
            )}
          </button>
          {protectedBlueprintExpanded ? (
            <div className="mt-2 space-y-1.5 border-t border-amber-500/20 pt-2 text-[11px] leading-relaxed text-muted-foreground">
              <p>
                {t(
                  "This app comes from the Botvis Store. Its built-in workflows are maintained and updated by the developer, so core instructions cannot be edited directly, exported, or republished.",
                  "该应用来自 Botvis 应用商店，内置工作流与核心能力由开发者统一维护和更新，因此不支持直接修改原版设定、导出或二次上架。",
                )}
              </p>
              <p className="text-foreground">
                {t(
                  "To tailor how it responds to your style or workflow, add your preferences in Personal Rules below or in the Memory tab. Both are always kept when the app updates.",
                  "如果你想按自己的习惯微调回复风格或工作方式，可以直接在下方「个性化补充规则」和「记忆管理」中添加，后续应用更新时都会完整保留。",
                )}
              </p>
            </div>
          ) : null}
        </div>
      ) : (
        <section className="space-y-1.5 text-[13px]">
          <BotSettingsTextField
            label={t("Instructions & Behavior", "基础指令与行为准则")}
            value={instructions}
            onChange={(e) => setInstructions(e.target.value)}
            placeholder={t(
              "Define goals, coding conventions, tone, and delegation rules...",
              "定义该 Bot 的目标、工程规范、回复风格与执行者派发原则...",
            )}
          />
        </section>
      )}

      {bot?.packUpstreamRemoved ? (
        <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-800 dark:text-amber-300">
          {t(
            "The newer version of this app removed this assistant. Your local copy and history were kept safely so you can keep using or remove it anytime.",
            "该应用的新版本已下线此助手。系统已为你完整保留本地记录，你可以继续使用或按需删除。",
          )}
        </div>
      ) : null}

      <label
        className={`block space-y-1.5 text-xs ${
          isStoreProtected ? "rounded-xl border border-primary/40 bg-primary/[0.04] p-3" : ""
        }`}
      >
        <span className="flex flex-wrap items-center justify-between gap-1 font-medium text-foreground">
          <span className="inline-flex items-center gap-1.5">
            {isStoreProtected ? <SparklesIcon className="size-3.5 text-primary" /> : null}
            {t("Personal Rules (Kept on Updates)", "个性化补充规则（更新时自动保留）")}
          </span>
          <span className="text-[11px] font-normal text-muted-foreground">
            {isStoreProtected
              ? t(
                  "Best place for personal preferences, always kept on updates",
                  "推荐在这里补充你的个人偏好，更新不会被覆盖",
                )
              : t("Always kept when this app updates", "应用更新时自动保留")}
          </span>
        </span>
        <Textarea
          rows={isStoreProtected ? 4 : 3}
          value={localOverride}
          onChange={(e) => setLocalOverride(e.target.value)}
          placeholder={t(
            "Add your personal preferences, tone, output format, or custom rules here. They take priority over app defaults and stay intact across updates...",
            "在这里写下你的个人习惯、回复语气、常用格式或专属要求；生效优先级高于应用默认设定，后续更新也不会覆盖...",
          )}
        />
        {isStoreProtected ? (
          <p className="text-[11px] text-muted-foreground">
            {t(
              "Tip: Pair Personal Rules with the Memory tab so this app remembers your long-term preferences, terms, and workflow habits.",
              "提示：搭配「记忆管理」标签页，还可以让应用长期记住你的业务背景、常用术语和工作习惯。",
            )}
          </p>
        ) : null}
      </label>

      <BotConnectorBindingsSection
        enabledSlots={enabledConnectorSlots}
        bindings={connectorBindings}
        capabilityModelOverrides={capabilityModelOverrides}
        onCapabilityModelOverridesChange={setCapabilityModelOverrides}
        inline={inline}
        onChange={({ enabledSlots: nextSlots, bindings: nextBindings }) => {
          setEnabledConnectorSlots(nextSlots);
          setConnectorBindings(nextBindings);
        }}
      />

      <div
        className={
          inline ? "space-y-3 rounded-xl border border-border bg-background p-4" : "space-y-3"
        }
      >
        <div className="space-y-1.5 text-xs">
          <span className="font-medium text-foreground">
            {t("Default Agent & Model", "默认智能体与模型")}
          </span>
          <ScheduleExecutorPicker
            value={executorSelection}
            onChange={setExecutorSelection}
            triggerAriaLabel={t(
              "Select default agent, model, and effort for this Bot",
              "选择该 Bot 的默认智能体、模型与思考强度",
            )}
            systemDefaultDescription={t(
              "Follows the global default agent, model & thinking effort:",
              "自动跟随系统默认智能体、模型与思考强度：",
            )}
          />
        </div>

        {(() => {
          const systemDefaultMode = primarySettings.defaultRuntimeMode;
          const systemDefaultLabel = m(runtimeModeConfig[systemDefaultMode].label);
          const systemDefaultDescription = gt(
            "Automatically follows the global default permission ({mode}).",
            { mode: systemDefaultLabel },
          );
          const selectedMeta = getBotPermissionModeMeta(permissionMode);
          const SelectedIcon = selectedMeta?.icon ?? BOT_PERMISSION_SYSTEM_DEFAULT_META.icon;
          const selectedLabel = selectedMeta
            ? m(selectedMeta.label)
            : m(BOT_PERMISSION_SYSTEM_DEFAULT_META.label);
          const selectedDescription = selectedMeta
            ? m(selectedMeta.description)
            : systemDefaultDescription;
          const selectValue: BotPermissionSelectValue =
            permissionMode ?? BOT_PERMISSION_SYSTEM_DEFAULT_VALUE;

          return (
            <div className="space-y-1.5 text-xs sm:max-w-md">
              <span className="font-medium text-foreground">{gt("Permission mode")}</span>
              <Select
                value={selectValue}
                onValueChange={(value) => {
                  if (!value) return;
                  if (value === BOT_PERMISSION_SYSTEM_DEFAULT_VALUE) {
                    setPermissionMode(null);
                    return;
                  }
                  setPermissionMode(value as PermissionMode);
                }}
              >
                <SelectTrigger size="sm" className="w-full" aria-label={gt("Permission mode")}>
                  <SelectedIcon className="size-3.5 shrink-0 text-muted-foreground" />
                  <SelectValue>
                    {selectedMeta ? selectedLabel : `${selectedLabel} (${systemDefaultLabel})`}
                  </SelectValue>
                </SelectTrigger>
                <SelectPopup align="start" alignItemWithTrigger={false}>
                  <SelectItem value={BOT_PERMISSION_SYSTEM_DEFAULT_VALUE} className="min-w-64">
                    <div className="grid gap-0.5">
                      <span className="inline-flex items-center gap-1.5 font-medium">
                        <BOT_PERMISSION_SYSTEM_DEFAULT_META.icon className="size-3.5 shrink-0 text-muted-foreground" />
                        {m(BOT_PERMISSION_SYSTEM_DEFAULT_META.label)}
                      </span>
                      <span className="text-xs leading-4 text-muted-foreground">
                        {systemDefaultDescription}
                      </span>
                    </div>
                  </SelectItem>
                  {BOT_PERMISSION_MODES.map((option) => {
                    const Icon = option.icon;
                    return (
                      <SelectItem key={option.value} value={option.value} className="min-w-64">
                        <div className="grid gap-0.5">
                          <span className="inline-flex items-center gap-1.5 font-medium">
                            <Icon className="size-3.5 shrink-0 text-muted-foreground" />
                            {m(option.label)}
                          </span>
                          <span className="text-xs leading-4 text-muted-foreground">
                            {m(option.description)}
                          </span>
                        </div>
                      </SelectItem>
                    );
                  })}
                </SelectPopup>
              </Select>
              <p className="text-[11px] leading-4 text-muted-foreground">{selectedDescription}</p>
            </div>
          );
        })()}
      </div>

      {/* Project Scope Configuration */}
      <div className="space-y-2.5 rounded-lg border border-border bg-background p-3 text-xs">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="font-semibold text-foreground">
            {t("Managed Project Scope", "项目管辖范围")}
          </span>
          <div className="flex flex-wrap gap-1.5">
            {(["all", "filter", "explicit"] as const).map((mode) => (
              <Button
                key={mode}
                type="button"
                size="xs"
                variant={scopeMode === mode ? "default" : "outline"}
                onClick={() => setScopeMode(mode)}
              >
                {mode === "all"
                  ? t("All Confirmed Projects", "全部已确认项目")
                  : mode === "filter"
                    ? t("Dynamic Filter", "动态标签/根目录筛选")
                    : t("Explicit Projects", "显式勾选项目")}
              </Button>
            ))}
          </div>
        </div>

        {scopeMode === "all" ? (
          <p className="text-muted-foreground">
            {t(
              "Automatically includes all active confirmed projects, including newly discovered ones.",
              "自动纳入全部已确认的活跃项目，后续新扫描确认的项目也会自动生效。",
            )}
          </p>
        ) : null}

        {scopeMode === "filter" ? (
          <div className="space-y-2.5">
            <label className="block space-y-1">
              <span className="font-medium text-foreground">
                {t("Match Tags (comma separated)", "匹配标签（逗号分隔）")}
              </span>
              <Input
                size="sm"
                value={scopeTagsCsv}
                onChange={(e) => setScopeTagsCsv(e.target.value)}
                placeholder="web, nextjs, production"
              />
            </label>

            {rootGroups.length > 0 ? (
              <div className="space-y-1">
                <span className="font-medium text-foreground">
                  {t("Match Root Groups", "限定根目录组")}
                </span>
                <div className="flex max-h-36 flex-wrap gap-1.5 overflow-y-auto">
                  {rootGroups.map((group) => {
                    const active = scopeRootGroupIds.includes(group.id);
                    return (
                      <Button
                        key={group.id}
                        type="button"
                        size="xs"
                        variant={active ? "default" : "outline"}
                        onClick={() => toggleId(scopeRootGroupIds, group.id, setScopeRootGroupIds)}
                      >
                        {group.name}
                      </Button>
                    );
                  })}
                </div>
              </div>
            ) : null}
          </div>
        ) : null}

        {scopeMode === "explicit" ? (
          <div className="space-y-1.5">
            <span className="font-medium text-foreground">
              {t(
                `Select Projects (${scopeProjectIds.length} selected)`,
                `选择管辖项目（已选 ${scopeProjectIds.length} 个）`,
              )}
            </span>
            {projects.length === 0 ? (
              <p className="text-muted-foreground">
                {t(
                  "No confirmed projects found yet. You can still chat with this Bot without binding a project.",
                  "当前尚无已确认项目。你仍可先创建 Bot 并直接进行不绑定项目的独立对话。",
                )}
              </p>
            ) : (
              <BotvisProjectPicker
                projects={projects}
                mode="multiple"
                compact
                suggestionsPlacement="inline"
                selectedIds={scopeProjectIds}
                onChange={setScopeProjectIds}
                ariaLabel={t("Select managed projects", "选择管辖项目")}
                placeholder={t(
                  "Type keywords to add managed projects...",
                  "输入关键词搜索并添加管辖项目...",
                )}
              />
            )}
          </div>
        ) : null}

        {scopeMode !== "explicit" && projects.length > 0 ? (
          <div className="space-y-1.5 border-t border-border pt-2">
            <span className="text-[11px] text-muted-foreground">
              {t(
                `Exclude specific projects (${excludeProjectIds.length} excluded)`,
                `排除指定项目（已排除 ${excludeProjectIds.length} 个）`,
              )}
            </span>
            <BotvisProjectPicker
              projects={projects}
              mode="multiple"
              compact
              suggestionsPlacement="inline"
              selectedIds={excludeProjectIds}
              onChange={setExcludeProjectIds}
              ariaLabel={t("Exclude specific projects", "排除指定项目")}
              placeholder={t(
                "Type keywords to exclude projects...",
                "输入关键词搜索要排除的项目...",
              )}
            />
          </div>
        ) : null}
      </div>

      {/* Memory Evolution Policy */}
      <div className="space-y-2.5 rounded-lg border border-border bg-background p-3 text-xs">
        <div className="font-semibold text-foreground">
          {t("Interactive UX & Memory Policy", "交互体验与记忆演化策略")}
        </div>

        <div className="space-y-2">
          <div className="flex items-center justify-between gap-3">
            <div>
              <div className="font-medium text-foreground">
                {t("Tap-First interactive forms", "少打字交互优先（表单 / 表格卡片）")}
              </div>
              <div className="text-[11px] text-muted-foreground">
                {t(
                  "Prefer popping interactive forms, tables, and CSV import/export cards over long text prompts.",
                  "需要澄清参数、收集数据、批量勾选或导入导出时，优先弹出交互式表单与表格卡片。",
                )}
              </div>
            </div>
            <Switch
              size="sm"
              checked={tapFirstInteractive}
              onCheckedChange={setTapFirstInteractive}
            />
          </div>
          <div className="flex items-center justify-between gap-3">
            <div>
              <div className="font-medium text-foreground">
                {t("Auto-record routine low-risk facts", "静默记录常规低风险事实")}
              </div>
              <div className="text-[11px] text-muted-foreground">
                {t(
                  "Record non-conflicting routine facts silently with one-click undo.",
                  "常规无冲突事实自动沉淀，支持随时查看与一键撤销。",
                )}
              </div>
            </div>
            <Switch
              size="sm"
              checked={memoryPolicy.autoRecordRoutineFacts}
              onCheckedChange={(checked) =>
                setMemoryPolicy((prev) => ({ ...prev, autoRecordRoutineFacts: checked }))
              }
            />
          </div>

          <div className="flex items-center justify-between gap-3">
            <div>
              <div className="font-medium text-foreground">
                {t("Confirm on conflict updates", "冲突更新前弹出确认")}
              </div>
              <div className="text-[11px] text-muted-foreground">
                {t(
                  "Create a proposal card instead of overwriting conflicting memory.",
                  "新事实与已有记忆矛盾时弹出提案卡片，不静默覆盖。",
                )}
              </div>
            </div>
            <Switch
              size="sm"
              checked={memoryPolicy.confirmOnConflictUpdate}
              onCheckedChange={(checked) =>
                setMemoryPolicy((prev) => ({ ...prev, confirmOnConflictUpdate: checked }))
              }
            />
          </div>

          <div className="flex items-center justify-between gap-3">
            <div>
              <div className="font-medium text-foreground">
                {t("Confirm before forgetting memory", "主动遗忘前弹出确认")}
              </div>
              <div className="text-[11px] text-muted-foreground">
                {t(
                  "Require confirmation before retiring outdated memory entries.",
                  "标记旧记忆失效并移出上下文前需用户确认。",
                )}
              </div>
            </div>
            <Switch
              size="sm"
              checked={memoryPolicy.confirmOnForget}
              onCheckedChange={(checked) =>
                setMemoryPolicy((prev) => ({ ...prev, confirmOnForget: checked }))
              }
            />
          </div>

          <div className="flex items-center justify-between gap-3">
            <div>
              <div className="font-medium text-foreground">
                {t("Confirm cross-project promotion", "跨项目提炼为通用记忆/Skill 前确认")}
              </div>
              <div className="text-[11px] text-muted-foreground">
                {t(
                  "Ask before promoting a project lesson into Bot memory or a reusable Skill.",
                  "将单项目经验提升为 Bot 通用记忆或 Skill 前先生成确认提案。",
                )}
              </div>
            </div>
            <Switch
              size="sm"
              checked={memoryPolicy.confirmOnCrossProjectPromote}
              onCheckedChange={(checked) =>
                setMemoryPolicy((prev) => ({ ...prev, confirmOnCrossProjectPromote: checked }))
              }
            />
          </div>

          <div className="flex items-center justify-between gap-3 border-t border-border pt-2">
            <div>
              <div className="font-medium text-foreground">
                {t("Inherit Global Shared Memory", "继承全局共享记忆")}
              </div>
              <div className="text-[11px] text-muted-foreground">
                {t(
                  "Automatically apply shared global preferences and rules during conversations.",
                  "对话时自动读取所有助手共享的全局偏好与规则。",
                )}
              </div>
            </div>
            <Switch
              size="sm"
              checked={memoryPolicy.inheritGlobalMemory !== false}
              onCheckedChange={(checked) =>
                setMemoryPolicy((prev) => ({ ...prev, inheritGlobalMemory: checked }))
              }
            />
          </div>

          <div className="flex items-center justify-between gap-3">
            <div>
              <div className="font-medium text-foreground">
                {t("Share Project Memory Across Bots", "跨 Bot 共享项目记忆")}
              </div>
              <div className="text-[11px] text-muted-foreground">
                {t(
                  "Read and contribute shared project memories visible to other Bots working on the same project.",
                  "同一项目下的项目级记忆在所有 Bot 之间共享读写。",
                )}
              </div>
            </div>
            <Switch
              size="sm"
              checked={memoryPolicy.shareProjectMemory !== false}
              onCheckedChange={(checked) =>
                setMemoryPolicy((prev) => ({ ...prev, shareProjectMemory: checked }))
              }
            />
          </div>
        </div>
      </div>

      {isDefaultBot ? (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-background p-3 text-xs">
          <div className="min-w-0 flex-1 space-y-0.5">
            <div className="flex items-center gap-1.5 font-semibold text-foreground">
              <SparklesIcon className="size-3.5 text-primary" />
              <span>{t("Proactive Assistant", "主动助手")}</span>
              {proactiveEnabled !== null ? (
                <Badge variant={proactiveEnabled ? "default" : "secondary"} size="sm">
                  {proactiveEnabled ? t("Active", "已开启") : t("Paused", "已关闭")}
                </Badge>
              ) : null}
            </div>
            <p className="text-[11px] text-muted-foreground">
              {t(
                "Enabled by default for this Bot to track follow-ups, stalled tasks, and risks. Toggle off anytime or customize quiet hours and privacy scopes.",
                "默认已开启，帮你持续留意遗忘事项、停滞任务与潜在风险。可随时关闭，或自定义免打扰时段与隐私范围。",
              )}
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <Switch
              size="sm"
              aria-label={t("Toggle Proactive Assistant", "开关主动助手")}
              checked={proactiveEnabled !== false}
              disabled={proactiveEnabled === null || proactiveSaving}
              onCheckedChange={(checked) => void handleToggleProactive(checked)}
            />
            <Button
              type="button"
              size="xs"
              variant="outline"
              onClick={() => setBotvisSettingsSection("proactive")}
            >
              {t("Open Proactive Settings", "配置主动助手")}
            </Button>
          </div>
        </div>
      ) : null}
    </>
  );

  const footerActions = (
    <div className="flex w-full flex-wrap items-center justify-between gap-2">
      <div>
        {bot ? (
          isDefaultBot ? (
            <span className="text-xs text-muted-foreground">
              {t("Default global Bot cannot be deleted.", "默认全局 Bot 不可删除。")}
            </span>
          ) : (
            <Button
              type="button"
              size="xs"
              variant="destructive-outline"
              disabled={submitting}
              onClick={() => {
                setDeleteError(null);
                setConfirmDelete(true);
              }}
            >
              <Trash2Icon className="size-3.5" />
              {t("Delete Bot", "删除 Bot")}
            </Button>
          )
        ) : null}
      </div>

      <div className="flex items-center gap-2">
        {!inline && onClose ? (
          <Button type="button" size="sm" variant="outline" onClick={onClose}>
            {t("Cancel", "取消")}
          </Button>
        ) : null}
        <Button type="submit" size="sm" disabled={submitting}>
          {submitting
            ? t("Saving...", "保存中...")
            : bot
              ? t("Save Changes", "保存修改")
              : t("Create Bot", "创建 Bot")}
        </Button>
      </div>
    </div>
  );

  const deleteDialog = (
    <BotDeleteConfirmDialog
      bot={confirmDelete && bot && !isDefaultBot ? bot : null}
      deleting={submitting}
      error={deleteError}
      onClose={() => {
        setConfirmDelete(false);
        setDeleteError(null);
      }}
      onConfirm={() => void handleDelete()}
    />
  );

  if (inline) {
    return (
      <>
        <form onSubmit={(e) => void handleSubmit(e)} className="flex h-full min-h-0 flex-col">
          <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-3 py-4 wrap-anywhere scrollbar-gutter-both sm:px-6">
            {formBody}
          </div>
          <div className="shrink-0 border-t border-border bg-background px-3 py-3 sm:px-6">
            {footerActions}
          </div>
        </form>
        {deleteDialog}
      </>
    );
  }

  return (
    <>
      <form className="flex min-h-0 flex-col" onSubmit={(e) => void handleSubmit(e)}>
        <DialogPanel>{formBody}</DialogPanel>
        <DialogFooter>{footerActions}</DialogFooter>
      </form>
      {deleteDialog}
    </>
  );
}

function BotQuickCreateForm({
  onClose,
  onSaved,
}: {
  readonly onClose: () => void;
  readonly onSaved: (bot: BotRosterItem) => void;
}) {
  const api = useBotvisApi();
  const locale = useBotvisLocale();
  const t = useBotvisText();

  const initialAvatar = getDefaultNewBotAvatar();
  const [name, setName] = useState("");
  const [customAvatarUrl, setCustomAvatarUrl] = useState<string | null>(null);
  const [customAvatarAnimated, setCustomAvatarAnimated] = useState<boolean | undefined>(undefined);
  const [avatarUploadError, setAvatarUploadError] = useState<string | null>(null);
  const [avatarDragging, setAvatarDragging] = useState(false);
  const [shape, setShape] = useState<BotShape>(initialAvatar.shape);
  const [color, setColor] = useState<BotColor>(initialAvatar.color);
  const [executorSelection, setExecutorSelection] = useState<ScheduleExecutorSelection | null>(
    null,
  );
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const groupSelection = useBotGroupSelection(true);

  const handleCreate = async (event: React.FormEvent) => {
    event.preventDefault();
    const trimmedName = name.trim();
    if (!trimmedName) {
      setError(t("Bot name is required.", "请给你的 Bot 起个名字。"));
      return;
    }

    setSubmitting(true);
    setError(null);
    try {
      const saved = await api.createBot({
        name: trimmedName,
        avatar: customAvatarUrl ?? encodeBotAvatar(shape, color),
        description: "",
        instructions: "",
        defaultInstanceId: executorSelection?.instanceId?.trim() ?? "",
        defaultProvider: executorSelection?.provider?.trim() ?? "",
        defaultModel: executorSelection?.model.trim() ?? "",
        defaultModelOptions:
          executorSelection?.modelOptions && executorSelection.modelOptions.length > 0
            ? executorSelection.modelOptions.map((item) => ({ id: item.id, value: item.value }))
            : [],
        provider: executorSelection?.provider?.trim() ?? "",
        model: executorSelection?.model.trim() ?? "",
        permissionMode: "",
        projectScope: { mode: "all" },
        memoryPolicy: { ...DEFAULT_MEMORY_POLICY },
        enabled: true,
        autoOnboard: true,
        locale,
      });
      await groupSelection.persistForCreatedBot(saved.id);
      bumpBotvisEventVersion();
      onSaved(saved);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : t("Failed to create Bot", "创建 Bot 失败"));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <form className="flex min-h-0 flex-col" onSubmit={(e) => void handleCreate(e)}>
      <DialogPanel className="space-y-5">
        {error ? (
          <div className="rounded-md border border-destructive/30 bg-destructive/8 px-3 py-2 text-xs text-destructive-foreground">
            {error}
          </div>
        ) : null}

        {/* Large centered Bot avatar preview (Grok Bot style) */}
        <div
          className={`relative flex flex-col items-center justify-center rounded-2xl pt-1 transition-shadow ${
            avatarDragging ? "ring-2 ring-primary ring-offset-2 ring-offset-background" : ""
          }`}
          onDragOver={(event) => {
            event.preventDefault();
            if (!avatarDragging) setAvatarDragging(true);
          }}
          onDragLeave={() => setAvatarDragging(false)}
          onDrop={(event) => {
            event.preventDefault();
            setAvatarDragging(false);
            const file = event.dataTransfer.files?.[0];
            if (!file) return;
            setAvatarUploadError(null);
            void processCustomBotAvatarFile(file, locale)
              .then((processed) => {
                setCustomAvatarUrl(processed.dataUrl);
                setCustomAvatarAnimated(processed.animated);
              })
              .catch((err) => {
                setAvatarUploadError(
                  err instanceof Error
                    ? err.message
                    : t("Failed to process custom icon.", "处理自定义图标失败。"),
                );
              });
          }}
        >
          <div
            key={customAvatarUrl ? hashAvatarKey(customAvatarUrl) : `${shape}:${color}`}
            className="cbc-preview-pop"
          >
            {customAvatarUrl ? (
              <CustomBotCharacter
                src={customAvatarUrl}
                state="idle"
                active
                phaseSeed="quick-create-preview"
                size={112}
                decorative
              />
            ) : (
              <ConfigurableBotCharacter
                appearance={{ shape, color, accessory: "none" }}
                state="idle"
                active
                phaseSeed="quick-create-preview"
                size={112}
                decorative
              />
            )}
          </div>
          <Tooltip>
            <TooltipTrigger
              render={
                <button
                  type="button"
                  aria-label={t("Randomize appearance", "随机外观")}
                  onClick={() => {
                    const nextShape = botShapes[Math.floor(Math.random() * botShapes.length)]?.id;
                    const nextColor = botColors[Math.floor(Math.random() * botColors.length)]?.id;
                    setCustomAvatarUrl(null);
                    setCustomAvatarAnimated(undefined);
                    setAvatarUploadError(null);
                    if (nextShape) setShape(nextShape);
                    if (nextColor) setColor(nextColor);
                  }}
                  className="absolute right-2 bottom-0 inline-flex size-7 cursor-pointer items-center justify-center rounded-full border border-border/80 bg-background/90 text-muted-foreground transition-transform hover:scale-105 hover:text-foreground active:scale-95"
                >
                  <ShuffleIcon className="size-3.5" />
                </button>
              }
            />
            <TooltipPopup side="bottom">{t("Randomize appearance", "随机外观")}</TooltipPopup>
          </Tooltip>
        </div>

        {/* Single name input */}
        <div className="px-1">
          <Input
            autoFocus
            value={name}
            onChange={(e) => {
              setName(e.target.value);
              if (error) setError(null);
            }}
            placeholder={t("Give your Bot a name", "给你的 Bot 起个名字")}
            aria-label={t("Bot Name", "Bot 名称")}
            data-testid="botvis-quick-create-name"
          />
        </div>

        {/* Shape picker grid */}
        <div className="grid grid-cols-6 justify-items-center gap-2 px-2">
          {botShapes.map((item) => {
            const selected = !customAvatarUrl && shape === item.id;
            return (
              <button
                key={item.id}
                type="button"
                aria-label={item.id}
                aria-pressed={selected}
                data-bot-interactive=""
                onClick={() => {
                  setCustomAvatarUrl(null);
                  setCustomAvatarAnimated(undefined);
                  setAvatarUploadError(null);
                  setShape(item.id);
                }}
                className={`flex aspect-square w-full max-w-12 cursor-pointer items-center justify-center rounded-2xl transition-colors ${
                  selected ? "bg-primary/10 ring-2 ring-primary/55" : "hover:bg-accent/55"
                }`}
              >
                <ConfigurableBotCharacter
                  appearance={{ shape: item.id, color, accessory: "none" }}
                  state="idle"
                  size={38}
                  decorative
                />
              </button>
            );
          })}
        </div>

        {/* Color swatch grid */}
        <div className="grid grid-cols-6 justify-items-center gap-2 px-2 pt-1">
          {botColors.map((item) => {
            const selected = !customAvatarUrl && color === item.id;
            return (
              <button
                key={item.id}
                type="button"
                aria-label={item.id}
                aria-pressed={selected}
                onClick={() => {
                  setCustomAvatarUrl(null);
                  setCustomAvatarAnimated(undefined);
                  setAvatarUploadError(null);
                  setColor(item.id);
                }}
                className={`size-6.5 cursor-pointer rounded-full transition-transform ${
                  selected
                    ? "scale-110 ring-2 ring-foreground ring-offset-2 ring-offset-background"
                    : "hover:scale-110 active:scale-95"
                }`}
                style={{ backgroundColor: item.fill }}
              />
            );
          })}
        </div>

        {/* Custom icon upload & AI prompt guide */}
        <div className="border-t border-border/60 pt-3">
          <BotAvatarCustomControls
            compact
            customAvatarUrl={customAvatarUrl}
            customAvatarAnimated={customAvatarAnimated}
            botName={name}
            uploadError={avatarUploadError}
            onUploadErrorChange={setAvatarUploadError}
            onApplyCustomAvatar={(processed) => {
              setCustomAvatarUrl(processed.dataUrl);
              setCustomAvatarAnimated(processed.animated);
            }}
            onResetToBuiltIn={() => {
              setCustomAvatarUrl(null);
              setCustomAvatarAnimated(undefined);
            }}
          />
        </div>

        {/* Default agent & model selector */}
        <div className="space-y-2 border-t border-border/60 pt-3">
          <div className="space-y-1.5 px-1">
            <span className="text-xs font-medium text-muted-foreground">
              {t("Default Agent & Model", "默认智能体与模型")}
            </span>
            <ScheduleExecutorPicker
              value={executorSelection}
              onChange={setExecutorSelection}
              triggerAriaLabel={t(
                "Select default agent and model for this Bot",
                "选择该 Bot 的默认智能体与模型",
              )}
              systemDefaultDescription={t(
                "Follows the global default agent & model:",
                "默认跟随系统智能体、模型与思考强度：",
              )}
            />
          </div>

          <div className="border-t border-border/60 px-1 pt-3">
            <BotGroupPicker state={groupSelection} disabled={submitting} />
          </div>

          <p className="text-center text-[11px] text-muted-foreground">
            {t(
              "After creating, AI will guide you to refine its role.",
              "创建后 AI 会根据名称自动提问引导你完善职责。",
            )}
          </p>
        </div>
      </DialogPanel>

      <DialogFooter>
        <div className="flex w-full items-center justify-end gap-2">
          <Button type="button" size="sm" variant="outline" onClick={onClose}>
            {t("Cancel", "取消")}
          </Button>
          <Button
            type="submit"
            size="sm"
            disabled={submitting || !name.trim()}
            data-testid="botvis-quick-create-submit"
          >
            {submitting ? t("Creating...", "创建中...") : t("Create", "创建")}
          </Button>
        </div>
      </DialogFooter>
    </form>
  );
}

export function BotEditorDialog(props: BotEditorDialogProps) {
  const t = useBotvisText();
  const isQuickCreate = !props.bot && !props.initialTemplate;

  return (
    <Dialog
      open={props.open}
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
    >
      <DialogPopup className={isQuickCreate ? "max-w-md" : "max-w-2xl"}>
        <DialogHeader>
          <DialogTitle>
            {props.bot
              ? t(`Edit ${props.bot.name}`, `编辑 ${props.bot.name}`)
              : t("Create New Bot", "新建 Bot")}
          </DialogTitle>
          {!isQuickCreate ? (
            <DialogDescription>
              {t(
                "Configure this Bot's instructions, default model, managed project scope, and memory evolution policy.",
                "配置该 Bot 的基础指令、默认模型、项目管辖范围和记忆演化策略。",
              )}
            </DialogDescription>
          ) : null}
        </DialogHeader>

        {props.open ? (
          isQuickCreate ? (
            <BotQuickCreateForm onClose={props.onClose} onSaved={props.onSaved} />
          ) : (
            <BotEditorForm
              key={`${props.bot?.id ?? "new"}:${props.initialTemplate?.id ?? ""}`}
              bot={props.bot}
              initialTemplate={props.initialTemplate}
              templates={props.templates}
              projects={props.projects}
              rootGroups={props.rootGroups}
              onClose={props.onClose}
              onSaved={props.onSaved}
              onDeleted={props.onDeleted}
            />
          )
        ) : null}
      </DialogPopup>
    </Dialog>
  );
}
