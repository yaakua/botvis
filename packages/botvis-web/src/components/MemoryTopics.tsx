import { useCallback, useId, useMemo, useState } from "react";
import { XIcon } from "lucide-react";
import type { BotMemoryEntry, OntologyEntity } from "@botvis/contracts";

import { Input } from "~/components/ui/input";
import { useBotvisApi, useBotvisRefreshEffect } from "../context/BotvisContext.tsx";
import { BOTVIS_V02_LABELS, useBotvisText } from "../i18n.ts";
import {
  groupMemoriesByTopic,
  parseMemoryTopics,
  visibleMemoryTopics,
} from "./memoryTopics.logic.ts";

export function useMemoryTopicFilter(memories: readonly BotMemoryEntry[]) {
  const t = useBotvisText();
  const [topic, setTopic] = useState("");
  const groups = useMemo(() => groupMemoriesByTopic(memories), [memories]);
  const paths = useMemo(() => [...groups.keys()].sort((a, b) => a.localeCompare(b)), [groups]);
  const selected = groups.get(topic);
  return {
    memories: selected ?? memories,
    filter:
      paths.length > 0 ? (
        <select
          aria-label={t("Filter by topic", "按主题筛选")}
          className="h-7 max-w-48 truncate rounded-md border border-input bg-background px-2 text-xs text-foreground"
          value={selected ? topic : ""}
          onChange={(e) => setTopic(e.target.value)}
        >
          <option value="">{t("All topics", "全部主题")}</option>
          {paths.map((path) => (
            <option key={path} value={path}>
              {path} ({groups.get(path)?.length})
            </option>
          ))}
        </select>
      ) : null,
  };
}

export function MemoryTopicLabels({ entry }: { readonly entry: BotMemoryEntry }) {
  const t = useBotvisText();
  const topics = visibleMemoryTopics(entry);
  if (!topics.length) return null;
  const source = entry.topics?.length ? t("Topics", "主题") : t("Automatic topics", "自动主题");
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-muted-foreground">
      <span>{source}</span>
      {topics.map((topic) => (
        <span key={topic} className="break-all font-medium text-foreground/80">
          {topic}
        </span>
      ))}
    </div>
  );
}

export function useMemoryOrganization() {
  const [topicText, setTopicText] = useState<string>();
  const [linkedEntityIds, setLinkedEntityIds] = useState<string[]>();
  const topics = topicText === undefined ? undefined : parseMemoryTopics(topicText);
  return {
    topicText,
    setTopicText,
    linkedEntityIds,
    setLinkedEntityIds,
    invalid: topics === null,
    patch: {
      ...(topics ? { topics } : {}),
      ...(linkedEntityIds ? { linkedEntityIds } : {}),
    },
    reset() {
      setTopicText(undefined);
      setLinkedEntityIds(undefined);
    },
  };
}

export function MemoryOrganizationFields({
  draft,
  entry,
  entities,
  anchorId,
}: {
  readonly draft: ReturnType<typeof useMemoryOrganization>;
  readonly entry?: BotMemoryEntry;
  readonly entities?: readonly OntologyEntity[];
  readonly anchorId?: string;
}) {
  const t = useBotvisText();
  const hintId = useId();
  const api = useBotvisApi();
  const [options, setOptions] = useState<OntologyEntity[]>([]);
  const loadEntities = useCallback(async () => {
    if (entities === undefined) setOptions(await api.listOntologyEntities().catch(() => []));
  }, [api, entities]);
  useBotvisRefreshEffect(loadEntities);
  const available = entities ?? options;
  const selected = draft.linkedEntityIds ?? entry?.linkedEntityIds ?? [];
  const byId = useMemo(() => new Map(available.map((e) => [e.id, e])), [available]);
  if (entry?.status && entry.status !== "active") {
    return (
      <p className="text-[11px] text-muted-foreground">
        {t(
          "Only active memories can have topics and linked entities.",
          "只有生效中的记忆可以设置主题和关联实体。",
        )}
      </p>
    );
  }
  const choices = available.filter(
    (e) => e.status !== "archived" && e.id !== anchorId && !selected.includes(e.id),
  );
  return (
    <div className="flex flex-wrap items-start gap-x-3 gap-y-2">
      <label className="min-w-0 flex-[1_1_13rem] space-y-1 text-xs">
        <span className="font-medium text-foreground">{t("Topics", "主题")}</span>
        <Input
          size="sm"
          value={draft.topicText ?? entry?.topics?.join(", ") ?? ""}
          onChange={(e) => draft.setTopicText(e.target.value)}
          placeholder={t("Release/iOS, Testing", "发布/iOS，测试")}
          aria-label={t("Topics", "主题")}
          aria-describedby={hintId}
          aria-invalid={draft.invalid}
        />
        <span
          id={hintId}
          className={
            draft.invalid
              ? "block text-[11px] text-destructive"
              : "block text-[11px] text-muted-foreground"
          }
        >
          {draft.invalid
            ? t(
                "Use up to 12 paths, each with 1 to 4 levels of 1 to 48 characters.",
                "最多 12 个主题，每条路径 1 至 4 级，每级 1 至 48 个字符。",
              )
            : t(
                "Separate paths with commas. Leave blank for automatic topics.",
                "用逗号分隔多个路径，留空自动归类。",
              )}
        </span>
      </label>
      <div className="min-w-0 flex-[1_1_12rem] space-y-1 text-xs">
        <label className="block space-y-1">
          <span className="font-medium text-foreground">
            {anchorId ? t("Other entities", "其他关联实体") : t("Linked entities", "关联实体")}
          </span>
          <select
            className="h-7 w-full truncate rounded-md border border-input bg-background px-2 text-xs text-foreground"
            value=""
            disabled={choices.length === 0}
            onChange={(e) => {
              if (e.target.value) draft.setLinkedEntityIds([...selected, e.target.value]);
            }}
          >
            <option value="">
              {choices.length
                ? t("Add an entity…", "选择要关联的实体…")
                : t("No more entities", "暂无可选实体")}
            </option>
            {choices.map((e) => {
              const label = BOTVIS_V02_LABELS.ontologyEntityKinds[e.kind];
              return (
                <option key={e.id} value={e.id}>
                  [{label ? t(label[0], label[1]) : e.kind}] {e.name}
                </option>
              );
            })}
          </select>
        </label>
        {selected.length > 0 ? (
          <div className="flex flex-wrap gap-1">
            {selected.map((id) => {
              const name = byId.get(id)?.name ?? id;
              return (
                <button
                  key={id}
                  type="button"
                  aria-label={t(`Remove ${name}`, `移除 ${name}`)}
                  onClick={() =>
                    draft.setLinkedEntityIds(selected.filter((current) => current !== id))
                  }
                  className="inline-flex max-w-full items-center gap-1 rounded-md border border-border bg-card px-1.5 py-0.5 text-[11px] text-foreground hover:bg-muted"
                >
                  <span className="truncate">{name}</span>
                  <XIcon className="size-3 shrink-0" />
                </button>
              );
            })}
          </div>
        ) : null}
      </div>
    </div>
  );
}
