import { useEffect, useMemo, useState, type ComponentProps } from "react";
import { ShuffleIcon, Trash2Icon } from "lucide-react";
import type {
  BotMemoryPolicy,
  BotProjectScope,
  BotProjectScopeMode,
  BotTemplate,
  PermissionMode,
  ProjectInstance,
  ProjectRootGroup,
} from "@botvis/contracts";

import { ProviderModelPicker } from "~/components/chat/ProviderModelPicker";
import { BotvisBrandCharacter } from "~/components/bot-character-configurable/BotvisBrandCharacter";
import { ConfigurableBotCharacter } from "~/components/bot-character-configurable/ConfigurableBotCharacter";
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
import { Switch } from "~/components/ui/switch";
import { Textarea } from "~/components/ui/textarea";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { usePrimarySettings } from "~/hooks/useSettings";
import { getCustomModelOptionsByInstance } from "~/modelSelection";
import { providerInstanceEntriesFor } from "~/providerInstances";
import { useEnvironmentProviders, usePrimaryEnvironment } from "~/state/environments";
import { EMPTY_SERVER_PROVIDERS } from "~/state/server";

import type { BotRosterItem, BotUpsertInput, BotvisProviderInfo } from "../api.ts";
import {
  BOTVIS_BRAND_AVATAR,
  botColors,
  botShapes,
  encodeBotAvatar,
  getDefaultNewBotAvatar,
  isBotvisBrandAvatar,
  resolveBotAppearance,
  type BotColor,
  type BotShape,
} from "../botAvatar.ts";
import { bumpBotvisEventVersion, useBotvisApi } from "../context/BotvisContext.tsx";
import {
  pickFirstValidModelWithQuota,
  resolveGlobalDefaultAgentModel,
  useGlobalDefaultAgentModel,
} from "../defaultAgentModel.ts";
import { DEFAULT_BOT_ID } from "../hubSelection.ts";
import { useBotvisLocale, useBotvisText } from "../i18n.ts";
import { parseCsvTokens } from "../sorting.ts";
import { BotvisProjectPicker } from "./BotvisProjectPicker.tsx";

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
  confirmOnConflictUpdate: true,
  confirmOnForget: true,
  confirmOnCrossProjectPromote: true,
  inheritGlobalMemory: true,
  shareProjectMemory: true,
};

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
  const locale = useBotvisLocale();
  const t = useBotvisText();
  const globalDefault = useGlobalDefaultAgentModel();

  const initialAppearance = bot
    ? resolveBotAppearance(bot.avatar, bot.id)
    : getDefaultNewBotAvatar();
  const initialScope: BotProjectScope = bot?.projectScope ??
    initialTemplate?.projectScope ?? { mode: "all" };
  const initialPolicy: BotMemoryPolicy = bot?.memoryPolicy ??
    initialTemplate?.memoryPolicy ?? { ...DEFAULT_MEMORY_POLICY };

  const [providers, setProviders] = useState<BotvisProviderInfo[]>(() => [...FALLBACK_PROVIDERS]);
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
  const [instructions, setInstructions] = useState(
    bot?.instructions ?? initialTemplate?.instructions ?? "",
  );
  const [defaultProvider, setDefaultProvider] = useState(
    bot?.defaultProvider ??
      bot?.provider ??
      initialTemplate?.defaultProvider ??
      globalDefault.provider,
  );
  const [defaultModel, setDefaultModel] = useState(
    bot?.defaultModel ?? bot?.model ?? initialTemplate?.defaultModel ?? globalDefault.model,
  );
  const [permissionMode, setPermissionMode] = useState<PermissionMode>(
    bot?.permissionMode ?? initialTemplate?.permissionMode ?? "workspace_write",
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

  const [submitting, setSubmitting] = useState(false);
  const [savedNotice, setSavedNotice] = useState(initialSavedNotice);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fetches available providers once when dialog opens
  useEffect(() => {
    let active = true;
    void api
      .listProviders()
      .then((list) => {
        if (!active || list.length === 0) return;
        setProviders(list);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [api]);

  const applyTemplate = (tpl: BotTemplate) => {
    setName(tpl.name);
    setCustomRoleLabel(tpl.customRoleLabel);
    setDescription(tpl.description);
    setInstructions(tpl.instructions);
    setDefaultProvider(tpl.defaultProvider);
    setDefaultModel(tpl.defaultModel);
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
      avatar: useBrandAvatar ? BOTVIS_BRAND_AVATAR : encodeBotAvatar(avatarShape, avatarColor),
      description: description.trim(),
      instructions: instructions.trim(),
      customRoleLabel: customRoleLabel.trim() || null,
      defaultProvider,
      defaultModel: defaultModel.trim() || undefined,
      provider: defaultProvider,
      model: defaultModel.trim() || undefined,
      permissionMode,
      projectScope,
      memoryPolicy,
      enabled: bot?.enabled ?? true,
      ...(!bot ? { autoOnboard: true, locale } : {}),
    };

    try {
      const saved = bot ? await api.updateBot(bot.id, payload) : await api.createBot(payload);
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

  const isDefaultBot = bot?.id === DEFAULT_BOT_ID;

  const handleDelete = async () => {
    if (!bot || isDefaultBot) return;
    setSubmitting(true);
    setError(null);
    try {
      await api.deleteBot(bot.id);
      bumpBotvisEventVersion();
      onDeleted?.(bot.id);
      onClose?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : t("Failed to delete Bot", "删除 Bot 失败"));
    } finally {
      setSubmitting(false);
    }
  };

  const selectedProviderInfo = providers.find((p) => p.id === defaultProvider) ?? null;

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

      <div className="flex flex-wrap items-center gap-4 rounded-xl border border-border bg-background p-3.5">
        <div className="relative flex size-18 shrink-0 items-center justify-center rounded-2xl bg-muted/40">
          <div
            key={useBrandAvatar ? "brand" : `${avatarShape}:${avatarColor}`}
            className="cbc-preview-pop"
          >
            {useBrandAvatar ? (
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
                aria-pressed={useBrandAvatar}
                data-bot-interactive=""
                onClick={() => setUseBrandAvatar(true)}
                className={`flex size-9 cursor-pointer items-center justify-center rounded-xl transition-colors ${
                  useBrandAvatar ? "bg-accent ring-2 ring-foreground/40" : "hover:bg-accent/55"
                }`}
              >
                <BotvisBrandCharacter state="idle" size={30} decorative />
              </button>
            ) : null}
            {botShapes.map((shape) => {
              const selected = !useBrandAvatar && avatarShape === shape.id;
              return (
                <button
                  key={shape.id}
                  type="button"
                  aria-label={shape.id}
                  aria-pressed={selected}
                  data-bot-interactive=""
                  onClick={() => {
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
              const selected = !useBrandAvatar && avatarColor === color.id;
              return (
                <button
                  key={color.id}
                  type="button"
                  aria-label={color.id}
                  aria-pressed={selected}
                  onClick={() => {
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

      <div className="grid gap-3 sm:grid-cols-2">
        <label className="space-y-1 text-xs">
          <span className="font-medium text-foreground">{t("Bot Name", "Bot 名称")}</span>
          <Input
            size="sm"
            required
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder={t("e.g. OpsAgent or Personal Dev Bot", "例如 OpsAgent 或 研发助手")}
          />
        </label>

        <label className="space-y-1 text-xs">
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

      <label className="block space-y-1 text-xs">
        <span className="font-medium text-foreground">{t("Description", "简介")}</span>
        <Input
          size="sm"
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          placeholder={t("Short summary of what this Bot handles", "简要说明该 Bot 负责的工作方向")}
        />
      </label>

      <label className="block space-y-1 text-xs">
        <span className="font-medium text-foreground">
          {t("Instructions & Behavior", "基础指令与行为准则")}
        </span>
        <Textarea
          rows={3}
          value={instructions}
          onChange={(e) => setInstructions(e.target.value)}
          placeholder={t(
            "Define goals, coding conventions, tone, and delegation rules...",
            "定义该 Bot 的目标、工程规范、回复风格与执行者派发原则...",
          )}
        />
      </label>

      <div className="grid gap-3 sm:grid-cols-3">
        <label className="space-y-1 text-xs">
          <span className="font-medium text-foreground">
            {t("Default Provider", "默认 Provider")}
          </span>
          <select
            className="h-8 w-full rounded-md border border-input bg-background px-2.5 text-xs text-foreground outline-none focus:border-ring"
            value={defaultProvider}
            onChange={(e) => {
              const nextId = e.target.value;
              setDefaultProvider(nextId);
              const found = providers.find((p) => p.id === nextId);
              if (found?.models[0]) setDefaultModel(found.models[0]);
            }}
          >
            {providers.map((provider) => (
              <option key={provider.id} value={provider.id}>
                {provider.name} ({provider.id})
              </option>
            ))}
          </select>
        </label>

        <label className="space-y-1 text-xs">
          <span className="font-medium text-foreground">{t("Default Model", "默认模型")}</span>
          <Input
            size="sm"
            value={defaultModel}
            onChange={(e) => setDefaultModel(e.target.value)}
            placeholder={selectedProviderInfo?.models[0] ?? "claude-sonnet-4"}
          />
        </label>

        <label className="space-y-1 text-xs">
          <span className="font-medium text-foreground">{t("Permission Mode", "权限模式")}</span>
          <select
            className="h-8 w-full rounded-md border border-input bg-background px-2.5 text-xs text-foreground outline-none focus:border-ring"
            value={permissionMode}
            onChange={(e) => setPermissionMode(e.target.value as PermissionMode)}
          >
            <option value="read_only">read_only</option>
            <option value="workspace_write">workspace_write</option>
            <option value="approval_required">approval_required</option>
            <option value="full">full</option>
          </select>
        </label>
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
                <div className="flex flex-wrap gap-1.5">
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
          {t("Memory Evolution Policy", "记忆演化策略")}
        </div>

        <div className="space-y-2">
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
                  "Read cross-Bot global memories and guardrails when assembling context.",
                  "组装上下文时自动读取全部 Bot 共享的全局记忆与护栏。",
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
          ) : confirmDelete ? (
            <div className="flex items-center gap-1.5">
              <Button
                type="button"
                size="xs"
                variant="destructive"
                disabled={submitting}
                onClick={() => void handleDelete()}
              >
                {t("Confirm Delete", "确认删除")}
              </Button>
              <Button
                type="button"
                size="xs"
                variant="ghost"
                onClick={() => setConfirmDelete(false)}
              >
                {t("Cancel", "取消")}
              </Button>
            </div>
          ) : (
            <Button
              type="button"
              size="xs"
              variant="destructive-outline"
              disabled={submitting}
              onClick={() => setConfirmDelete(true)}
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

  if (inline) {
    return (
      <form onSubmit={(e) => void handleSubmit(e)} className="space-y-5">
        <div className="space-y-4">{formBody}</div>
        <div className="border-t border-border pt-4">{footerActions}</div>
      </form>
    );
  }

  return (
    <form onSubmit={(e) => void handleSubmit(e)}>
      <DialogPanel className="max-h-[72vh] space-y-4 overflow-y-auto">{formBody}</DialogPanel>
      <DialogFooter>{footerActions}</DialogFooter>
    </form>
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
  const primaryEnvironment = usePrimaryEnvironment();
  const primarySettings = usePrimarySettings();
  const providersByEnvironment = useEnvironmentProviders();

  type PickerInstanceId = ComponentProps<typeof ProviderModelPicker>["activeInstanceId"];

  const serverProviders =
    (primaryEnvironment?.serverConfig
      ? providersByEnvironment.get(primaryEnvironment.environmentId)
      : undefined) ?? EMPTY_SERVER_PROVIDERS;

  const entries = useMemo(
    () => providerInstanceEntriesFor(serverProviders, primarySettings, null),
    [primarySettings, serverProviders],
  );

  const fallback = useMemo(() => pickFirstValidModelWithQuota(entries), [entries]);

  const initialAvatar = getDefaultNewBotAvatar();
  const [name, setName] = useState("");
  const [shape, setShape] = useState<BotShape>(initialAvatar.shape);
  const [color, setColor] = useState<BotColor>(initialAvatar.color);
  const [overrideSelection, setOverrideSelection] = useState<{
    readonly instanceId: PickerInstanceId;
    readonly model: string;
  } | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const savedSelection = primarySettings.defaultModelSelection;
  const activeInstanceId =
    overrideSelection?.instanceId ??
    savedSelection?.instanceId ??
    fallback?.entry.instanceId ??
    null;
  const activeModel = overrideSelection?.model ?? savedSelection?.model ?? fallback?.model ?? "";

  const resolvedModel = useMemo(
    () => resolveGlobalDefaultAgentModel(overrideSelection ?? savedSelection, entries),
    [entries, overrideSelection, savedSelection],
  );

  const modelOptionsByInstance = useMemo(
    () =>
      activeInstanceId
        ? getCustomModelOptionsByInstance(
            primarySettings,
            serverProviders,
            activeInstanceId,
            activeModel,
          )
        : undefined,
    [activeInstanceId, activeModel, primarySettings, serverProviders],
  );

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
        avatar: encodeBotAvatar(shape, color),
        description: "",
        instructions: "",
        defaultProvider: resolvedModel.provider,
        defaultModel: resolvedModel.model,
        provider: resolvedModel.provider,
        model: resolvedModel.model,
        permissionMode: "workspace_write",
        projectScope: { mode: "all" },
        memoryPolicy: { ...DEFAULT_MEMORY_POLICY },
        enabled: true,
        autoOnboard: true,
        locale,
      });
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
    <form onSubmit={(e) => void handleCreate(e)}>
      <DialogPanel className="space-y-5">
        {error ? (
          <div className="rounded-md border border-destructive/30 bg-destructive/8 px-3 py-2 text-xs text-destructive-foreground">
            {error}
          </div>
        ) : null}

        {/* Large centered Bot avatar preview (Grok Bot style) */}
        <div className="relative flex flex-col items-center justify-center pt-1">
          <div key={`${shape}:${color}`} className="cbc-preview-pop">
            <ConfigurableBotCharacter
              appearance={{ shape, color, accessory: "none" }}
              state="idle"
              active
              phaseSeed="quick-create-preview"
              size={112}
              decorative
            />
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
            const selected = shape === item.id;
            return (
              <button
                key={item.id}
                type="button"
                aria-label={item.id}
                aria-pressed={selected}
                data-bot-interactive=""
                onClick={() => setShape(item.id)}
                className={`flex size-12 cursor-pointer items-center justify-center rounded-2xl transition-colors ${
                  selected ? "bg-accent ring-2 ring-foreground/45" : "hover:bg-accent/55"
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
        <div className="grid grid-cols-6 justify-items-center gap-3 px-6 pt-1">
          {botColors.map((item) => {
            const selected = color === item.id;
            return (
              <button
                key={item.id}
                type="button"
                aria-label={item.id}
                aria-pressed={selected}
                onClick={() => setColor(item.id)}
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

        {/* Default agent & model selector */}
        <div className="space-y-2 border-t border-border/60 pt-3">
          <div className="flex items-center justify-between gap-3 px-1">
            <span className="shrink-0 text-xs font-medium text-muted-foreground">
              {t("Default Model", "默认模型")}
            </span>
            {activeInstanceId && modelOptionsByInstance ? (
              <div className="min-w-0">
                <ProviderModelPicker
                  environmentId={primaryEnvironment?.environmentId ?? null}
                  activeInstanceId={activeInstanceId}
                  model={activeModel}
                  lockedProvider={null}
                  instanceEntries={entries}
                  modelOptionsByInstance={modelOptionsByInstance}
                  popupAlign="end"
                  triggerAriaLabel={t("Select default model for this Bot", "选择该 Bot 的默认模型")}
                  onInstanceModelChange={(instanceId, model) => {
                    setOverrideSelection({ instanceId, model });
                  }}
                />
              </div>
            ) : (
              <span className="truncate text-xs text-muted-foreground">
                {resolvedModel.provider} · {resolvedModel.model}
              </span>
            )}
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
              : t("Create New Bot", "创建新 Bot")}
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
