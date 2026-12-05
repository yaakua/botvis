import { useCallback, useState } from "react";
import { Edit3Icon, KeyRoundIcon, PlusIcon, Trash2Icon, WrenchIcon } from "lucide-react";
import type { BotSkill } from "@botvis/contracts";

import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Switch } from "~/components/ui/switch";
import { Textarea } from "~/components/ui/textarea";

import {
  bumpBotvisEventVersion,
  useBotvisApi,
  useBotvisRefreshEffect,
} from "../context/BotvisContext.tsx";
import { useBotvisText } from "../i18n.ts";
import { formatShortTimestamp, parseCsvTokens } from "../sorting.ts";

export interface BotSkillsTabProps {
  readonly botId: string;
}

export function BotSkillsTab({ botId }: BotSkillsTabProps) {
  const api = useBotvisApi();
  const t = useBotvisText();

  const [skills, setSkills] = useState<BotSkill[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [showForm, setShowForm] = useState(false);
  const [editingSkillId, setEditingSkillId] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [version, setVersion] = useState("1.0.0");
  const [triggersCsv, setTriggersCsv] = useState("");
  const [secretRefsCsv, setSecretRefsCsv] = useState("");
  const [content, setContent] = useState("");
  const [enabled, setEnabled] = useState(true);

  const loadSkills = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const list = await api.listBotSkills(botId);
      setSkills(list);
    } catch (err) {
      setError(err instanceof Error ? err.message : t("Failed to load skills", "加载技能失败"));
    } finally {
      setLoading(false);
    }
  }, [api, botId, t]);

  useBotvisRefreshEffect(loadSkills);

  const resetForm = () => {
    setEditingSkillId(null);
    setName("");
    setDescription("");
    setVersion("1.0.0");
    setTriggersCsv("");
    setSecretRefsCsv("");
    setContent("");
    setEnabled(true);
    setShowForm(false);
  };

  const openEdit = (skill: BotSkill) => {
    setEditingSkillId(skill.id);
    setName(skill.name);
    setDescription(skill.description);
    setVersion(skill.version);
    setTriggersCsv(skill.triggers.join(", "));
    setSecretRefsCsv((skill.secretRefs ?? []).join(", "));
    setContent(skill.content);
    setEnabled(skill.enabled);
    setShowForm(true);
  };

  const handleSaveSkill = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!name.trim() || !content.trim()) return;
    setBusyKey("save");
    setError(null);
    const payload = {
      name: name.trim(),
      description: description.trim(),
      version: version.trim() || "1.0.0",
      triggers: parseCsvTokens(triggersCsv),
      secretRefs: parseCsvTokens(secretRefsCsv),
      content: content.trim(),
      enabled,
    };
    try {
      if (editingSkillId) {
        await api.updateBotSkill(botId, editingSkillId, payload);
      } else {
        await api.createBotSkill(botId, payload);
      }
      resetForm();
      bumpBotvisEventVersion();
      await loadSkills();
    } catch (err) {
      setError(err instanceof Error ? err.message : t("Failed to save skill", "保存技能失败"));
    } finally {
      setBusyKey(null);
    }
  };

  const handleToggleEnabled = async (skill: BotSkill) => {
    setBusyKey(`toggle:${skill.id}`);
    setError(null);
    try {
      await api.updateBotSkill(botId, skill.id, { enabled: !skill.enabled });
      bumpBotvisEventVersion();
      await loadSkills();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : t("Failed to toggle skill", "切换技能状态失败"),
      );
    } finally {
      setBusyKey(null);
    }
  };

  const handleDeleteSkill = async (skillId: string) => {
    setBusyKey(`delete:${skillId}`);
    setError(null);
    try {
      await api.deleteBotSkill(botId, skillId);
      bumpBotvisEventVersion();
      await loadSkills();
    } catch (err) {
      setError(err instanceof Error ? err.message : t("Failed to delete skill", "删除技能失败"));
    } finally {
      setBusyKey(null);
    }
  };

  return (
    <div className="space-y-4 p-4 text-xs">
      {error ? (
        <div className="rounded-lg border border-destructive/30 bg-destructive/8 px-3 py-2 text-destructive-foreground">
          {error}
        </div>
      ) : null}

      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-muted-foreground">
          {t(
            "Skills define reusable step-by-step SOPs loaded on demand. Use secret:// references instead of plaintext keys.",
            "Skill 用于沉淀可复用的标准操作流程（SOP）并按需加载。请使用 secret:// 引用而非明文密钥。",
          )}
        </p>
        <Button
          size="xs"
          variant="outline"
          onClick={() => {
            if (showForm && !editingSkillId) {
              resetForm();
            } else {
              resetForm();
              setShowForm(true);
            }
          }}
        >
          <PlusIcon className="size-3.5" />
          {t("New Skill", "新建 Skill")}
        </Button>
      </div>

      {showForm ? (
        <form
          onSubmit={(e) => void handleSaveSkill(e)}
          className="grid gap-3 rounded-xl border border-border bg-background p-3.5 sm:grid-cols-2"
        >
          <label className="space-y-1">
            <span className="font-medium text-foreground">{t("Skill Name", "Skill 名称")}</span>
            <Input
              size="sm"
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={t("e.g. Deploy Health Check SOP", "例如 站点发布健康检查 SOP")}
            />
          </label>

          <label className="space-y-1">
            <span className="font-medium text-foreground">{t("Version", "版本")}</span>
            <Input
              size="sm"
              font="mono"
              value={version}
              onChange={(e) => setVersion(e.target.value)}
              placeholder="1.0.0"
            />
          </label>

          <label className="space-y-1 sm:col-span-2">
            <span className="font-medium text-foreground">{t("Description", "描述")}</span>
            <Input
              size="sm"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder={t(
                "When this skill applies and what outcome it guarantees",
                "说明触发场景和执行目标",
              )}
            />
          </label>

          <label className="space-y-1">
            <span className="font-medium text-foreground">
              {t("Trigger Keywords (CSV)", "触发关键词（逗号分隔）")}
            </span>
            <Input
              size="sm"
              value={triggersCsv}
              onChange={(e) => setTriggersCsv(e.target.value)}
              placeholder="deploy, healthcheck, ssl"
            />
          </label>

          <label className="space-y-1">
            <span className="font-medium text-foreground">
              {t("Secret References (CSV)", "所需密钥引用（逗号分隔）")}
            </span>
            <Input
              size="sm"
              font="mono"
              value={secretRefsCsv}
              onChange={(e) => setSecretRefsCsv(e.target.value)}
              placeholder="secret://cloudflare/api-token"
            />
          </label>

          <label className="space-y-1 sm:col-span-2">
            <span className="font-medium text-foreground">
              {t("Playbook / SOP Content", "流程步骤内容")}
            </span>
            <Textarea
              rows={5}
              required
              value={content}
              onChange={(e) => setContent(e.target.value)}
              placeholder={t(
                "1. Inspect status\n2. Run verification checks\n3. Report findings",
                "1. 检查状态\n2. 运行验证检查\n3. 汇总结果与风险",
              )}
            />
          </label>

          <div className="flex flex-wrap items-center justify-between gap-2 sm:col-span-2">
            <div className="flex items-center gap-2">
              <Switch size="sm" checked={enabled} onCheckedChange={setEnabled} />
              <span className="text-muted-foreground">{t("Enabled", "启用该技能")}</span>
            </div>
            <div className="flex items-center gap-1.5">
              <Button type="button" size="xs" variant="ghost" onClick={resetForm}>
                {t("Cancel", "取消")}
              </Button>
              <Button type="submit" size="xs" disabled={busyKey === "save"}>
                {busyKey === "save"
                  ? t("Saving...", "保存中...")
                  : editingSkillId
                    ? t("Update Skill", "更新技能")
                    : t("Create Skill", "创建技能")}
              </Button>
            </div>
          </div>
        </form>
      ) : null}

      {loading && skills.length === 0 ? (
        <div className="py-10 text-center text-muted-foreground">
          {t("Loading skills...", "正在加载技能...")}
        </div>
      ) : skills.length === 0 ? (
        <div className="flex flex-col items-center gap-2 rounded-xl border border-border bg-background py-10 text-center text-muted-foreground">
          <WrenchIcon className="size-5" />
          <p>
            {t(
              "No skills configured for this Bot yet. Create one or promote lessons from memory proposals.",
              "该 Bot 暂无 Skill。你可以手动创建，或通过记忆提案将跨项目经验沉淀为 Skill。",
            )}
          </p>
        </div>
      ) : (
        <div className="space-y-2.5">
          {skills.map((skill) => (
            <div
              key={skill.id}
              className="space-y-2 rounded-lg border border-border bg-background p-3"
            >
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-sm font-semibold text-foreground">{skill.name}</span>
                    <Badge size="sm" variant="outline">
                      v{skill.version}
                    </Badge>
                    <Badge size="sm" variant={skill.enabled ? "success" : "secondary"}>
                      {skill.enabled ? t("Enabled", "已启用") : t("Disabled", "已停用")}
                    </Badge>
                  </div>
                  {skill.description ? (
                    <p className="text-muted-foreground">{skill.description}</p>
                  ) : null}
                </div>

                <div className="flex items-center gap-2">
                  <Switch
                    size="sm"
                    checked={skill.enabled}
                    disabled={busyKey !== null}
                    onCheckedChange={() => void handleToggleEnabled(skill)}
                  />
                  <Button size="xs" variant="ghost" onClick={() => openEdit(skill)}>
                    <Edit3Icon className="size-3" />
                    {t("Edit", "编辑")}
                  </Button>
                  <Button
                    size="xs"
                    variant="ghost-destructive"
                    disabled={busyKey !== null}
                    onClick={() => void handleDeleteSkill(skill.id)}
                  >
                    <Trash2Icon className="size-3" />
                    {t("Delete", "删除")}
                  </Button>
                </div>
              </div>

              {skill.triggers.length > 0 || (skill.secretRefs && skill.secretRefs.length > 0) ? (
                <div className="flex flex-wrap items-center gap-1.5">
                  {skill.triggers.map((trigger) => (
                    <Badge key={trigger} size="sm" variant="secondary">
                      #{trigger}
                    </Badge>
                  ))}
                  {(skill.secretRefs ?? []).map((ref) => (
                    <Badge key={ref} size="sm" variant="info">
                      <KeyRoundIcon className="size-3" />
                      {ref}
                    </Badge>
                  ))}
                </div>
              ) : null}

              <pre className="max-h-32 overflow-auto whitespace-pre-wrap rounded-md border border-border bg-card p-2 font-mono text-[11px] text-foreground">
                {skill.content}
              </pre>

              <div className="text-[11px] text-muted-foreground">
                {t("Updated", "更新于")} {formatShortTimestamp(skill.updatedAt)}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
