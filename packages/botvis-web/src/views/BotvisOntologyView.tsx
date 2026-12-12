import { useCallback, useMemo, useRef, useState } from "react";
import {
  ArrowLeftIcon,
  ArrowUpRightIcon,
  BrainIcon,
  CheckIcon,
  Edit3Icon,
  EyeOffIcon,
  GitBranchIcon,
  GlobeIcon,
  Link2Icon,
  LockIcon,
  NetworkIcon,
  PlusIcon,
  RefreshCwIcon,
  RotateCcwIcon,
  SearchIcon,
  SparklesIcon,
  TablePropertiesIcon,
  Trash2Icon,
  UnlinkIcon,
  UnlockIcon,
  XIcon,
} from "lucide-react";
import { useNavigate } from "@tanstack/react-router";
import type {
  BotMemoryCategory,
  BotMemoryEntry,
  BotMemoryRecallMode,
  BotMemoryStatus,
  Conversation,
  MemoryProposal,
  OntologyEntity,
  OntologyEntityDetail,
  OntologyEntityKind,
  OntologyGraphSnapshot,
  OntologyRelationType,
  ProjectInstance,
} from "@botvis/contracts";

import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Switch } from "~/components/ui/switch";
import { Textarea } from "~/components/ui/textarea";

import type { BotRosterItem } from "../api.ts";
import { BotvisProjectPicker } from "../components/BotvisProjectPicker.tsx";
import { BotvisShell } from "../components/BotvisShell.tsx";
import {
  MemoryCategoryBadge,
  MemoryRecallBadge,
  MemoryRecallField,
} from "../components/MemoryRecall.tsx";
import {
  MemoryOrganizationFields,
  MemoryTopicLabels,
  useMemoryOrganization,
  useMemoryTopicFilter,
} from "../components/MemoryTopics.tsx";
import { visibleMemoryTopics } from "../components/memoryTopics.logic.ts";
import { OntologyGraphCanvas } from "../components/OntologyGraphCanvas.tsx";
import type { OntologyFilterPreset } from "../components/ontologyGraph.logic.ts";
import {
  bumpBotvisEventVersion,
  useBotvisApi,
  useBotvisRefreshEffect,
} from "../context/BotvisContext.tsx";
import { BOTVIS_V02_LABELS, MEMORY_CATEGORY_LABELS, useBotvisText } from "../i18n.ts";
import { formatShortTimestamp, parseCsvTokens } from "../sorting.ts";

type WorkspaceViewMode = "graph" | "registry";
type RegistryTab = "global" | "project" | "ontology";
type QuickPanelKind = "none" | "global_memory" | "entity_relation" | "session_link";

const ENTITY_KINDS: ReadonlyArray<OntologyEntityKind> = [
  "product_line",
  "project",
  "environment",
  "conversation",
  "decision",
  "bot",
  "concept",
];

const RELATION_TYPES: ReadonlyArray<OntologyRelationType> = [
  "depends_on",
  "belongs_to",
  "deploys_to",
  "consumes_api",
  "shares_infra",
  "replaces",
  "continues",
  "discusses",
  "decided_in",
  "supersedes",
  "references",
  "manages",
  "related_to",
];

const SESSION_LINK_TYPES = ["continues", "supersedes", "references"] as const;

const EMPTY_GRAPH: OntologyGraphSnapshot = {
  entities: [],
  relations: [],
  memoryLinks: [],
  memories: [],
  stats: {
    entityCount: 0,
    relationCount: 0,
    globalMemoryCount: 0,
    sharedProjectMemoryCount: 0,
    linkedMemoryCount: 0,
  },
};

export function BotvisOntologyContent({ embedded = false }: { readonly embedded?: boolean }) {
  const api = useBotvisApi();
  const navigate = useNavigate();
  const t = useBotvisText();

  const [graph, setGraph] = useState<OntologyGraphSnapshot>(EMPTY_GRAPH);
  const [globalMemories, setGlobalMemories] = useState<BotMemoryEntry[]>([]);
  const [globalProposals, setGlobalProposals] = useState<MemoryProposal[]>([]);
  const [projects, setProjects] = useState<ProjectInstance[]>([]);
  const [bots, setBots] = useState<BotRosterItem[]>([]);
  const [conversations, setConversations] = useState<Conversation[]>([]);

  const [viewMode, setViewMode] = useState<WorkspaceViewMode>("graph");
  const [registryTab, setRegistryTab] = useState<RegistryTab>("global");
  const [preset, setPreset] = useState<OntologyFilterPreset>("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [globalStatusFilter, setGlobalStatusFilter] = useState<BotMemoryStatus | "">("active");
  const [projectFilterIds, setProjectFilterIds] = useState<string[]>([]);

  const [selectedEntityId, setSelectedEntityId] = useState<string | null>(null);
  const selectedEntityIdRef = useRef<string | null>(null);
  const [entityDetail, setEntityDetail] = useState<OntologyEntityDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);

  const [quickPanel, setQuickPanel] = useState<QuickPanelKind>("none");
  const [loading, setLoading] = useState(true);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Proposal edit state
  const [editingProposalId, setEditingProposalId] = useState<string | null>(null);
  const [proposalDraftContent, setProposalDraftContent] = useState("");
  const [proposalDraftSummary, setProposalDraftSummary] = useState("");

  // New global memory form
  const [newGlobalCategory, setNewGlobalCategory] = useState<BotMemoryCategory>("preference");
  const [newGlobalSummary, setNewGlobalSummary] = useState("");
  const [newGlobalContent, setNewGlobalContent] = useState("");
  const [newGlobalLocked, setNewGlobalLocked] = useState(false);
  const [newGlobalRecallMode, setNewGlobalRecallMode] = useState<BotMemoryRecallMode>("auto");
  const globalOrganization = useMemoryOrganization();

  // New entity / relation quick form
  const [newEntityKind, setNewEntityKind] = useState<OntologyEntityKind>("concept");
  const [newEntityName, setNewEntityName] = useState("");
  const [newEntitySummary, setNewEntitySummary] = useState("");
  const [newEntityTagsCsv, setNewEntityTagsCsv] = useState("");
  const [newRelSourceId, setNewRelSourceId] = useState("");
  const [newRelTargetId, setNewRelTargetId] = useState("");
  const [newRelType, setNewRelType] = useState<OntologyRelationType>("depends_on");
  const [newRelLabel, setNewRelLabel] = useState("");

  // Link sessions quick form
  const [linkSourceConvId, setLinkSourceConvId] = useState("");
  const [linkTargetConvId, setLinkTargetConvId] = useState("");
  const [linkSessionRelType, setLinkSessionRelType] =
    useState<(typeof SESSION_LINK_TYPES)[number]>("continues");
  const [linkSessionLabel, setLinkSessionLabel] = useState("");

  // Inspector inline forms
  const [inspectorRelTargetId, setInspectorRelTargetId] = useState("");
  const [inspectorRelType, setInspectorRelType] = useState<OntologyRelationType>("related_to");
  const [inspectorRelLabel, setInspectorRelLabel] = useState("");
  const [inspectorShowAddRel, setInspectorShowAddRel] = useState(false);

  const [inspectorShowAddMem, setInspectorShowAddMem] = useState(false);
  const [inspectorMemScope, setInspectorMemScope] = useState<"global" | "project">("global");
  const [inspectorMemCategory, setInspectorMemCategory] = useState<BotMemoryCategory>("fact");
  const [inspectorMemSummary, setInspectorMemSummary] = useState("");
  const [inspectorMemContent, setInspectorMemContent] = useState("");
  const [inspectorMemLocked, setInspectorMemLocked] = useState(false);
  const [inspectorRecallMode, setInspectorRecallMode] = useState<BotMemoryRecallMode>("auto");

  const inspectorOrganization = useMemoryOrganization();

  // Memory inline edit state
  const editOrganization = useMemoryOrganization();
  const [editingMemoryId, setEditingMemoryId] = useState<string | null>(null);
  const [editMemorySummary, setEditMemorySummary] = useState("");
  const [editMemoryContent, setEditMemoryContent] = useState("");
  const [editRecallMode, setEditRecallMode] = useState<BotMemoryRecallMode>("auto");
  const [linkingMemoryId, setLinkingMemoryId] = useState<string | null>(null);
  const [linkMemoryTargetEntityId, setLinkMemoryTargetEntityId] = useState("");

  const detailVersion = useRef(0);
  const workspaceVersion = useRef(0);
  const loadEntityDetail = useCallback(
    async (entityId: string | null) => {
      const version = ++detailVersion.current;
      if (!entityId) {
        setDetailLoading(false);
        setEntityDetail(null);
        return;
      }
      setDetailLoading(true);
      try {
        const detail = await api.getOntologyEntityDetail(entityId);
        if (version === detailVersion.current) {
          setEntityDetail(detail);
        }
      } catch {
        if (version === detailVersion.current) {
          setEntityDetail(null);
        }
      } finally {
        if (version === detailVersion.current) {
          setDetailLoading(false);
        }
      }
    },
    [api],
  );

  const handleSelectEntity = useCallback(
    (entityId: string | null) => {
      selectedEntityIdRef.current = entityId;
      setSelectedEntityId(entityId);
      setEntityDetail((previous) => (previous?.entity.id === entityId ? previous : null));
      setInspectorShowAddRel(false);
      setInspectorShowAddMem(false);
      void loadEntityDetail(entityId);
    },
    [loadEntityDetail],
  );

  const loadWorkspace = useCallback(async () => {
    const version = ++workspaceVersion.current;
    setLoading(true);
    setError(null);
    try {
      const [graphSnap, globalData, allProposals, projectList, botList, convList] =
        await Promise.all([
          api.getOntologyGraph().catch(() => null),
          api.listGlobalMemories(globalStatusFilter || undefined).catch(() => null),
          api
            .listAllMemoryProposals({ status: "pending", targetScope: "global" })
            .catch(() => null),
          api.searchProjects().catch(() => null),
          api.listBots().catch(() => null),
          api.listConversations().catch(() => null),
        ]);

      if (version !== workspaceVersion.current) return;
      if (graphSnap !== null) setGraph(graphSnap);
      if (globalData !== null) {
        setGlobalMemories(globalData.memories);
        if (allProposals === null) {
          setGlobalProposals(globalData.proposals);
        }
      }
      if (allProposals !== null) setGlobalProposals(allProposals);
      if (projectList !== null) setProjects(projectList);
      if (botList !== null) setBots(botList);
      if (convList !== null) setConversations(convList);

      if (selectedEntityIdRef.current) {
        await loadEntityDetail(selectedEntityIdRef.current);
      }
    } catch (err) {
      if (version !== workspaceVersion.current) return;
      setError(
        err instanceof Error
          ? err.message
          : t("Failed to load ontology workspace", "加载知识本体工作台失败"),
      );
    } finally {
      if (version === workspaceVersion.current) setLoading(false);
    }
  }, [api, globalStatusFilter, loadEntityDetail, t]);

  useBotvisRefreshEffect(loadWorkspace);

  const botsById = useMemo(() => new Map(bots.map((b) => [b.id, b])), [bots]);
  const projectsById = useMemo(() => new Map(projects.map((p) => [p.id, p])), [projects]);
  const entitiesById = useMemo(
    () => new Map(graph.entities.map((e) => [e.id, e])),
    [graph.entities],
  );

  const projectMatches = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();
    const projectFilterSet = new Set(projectFilterIds);
    return graph.memories.filter((mem) => {
      if (mem.scope !== "project") return false;
      if (projectFilterSet.size > 0 && (!mem.projectId || !projectFilterSet.has(mem.projectId))) {
        return false;
      }
      if (!query) return true;
      const projectName = mem.projectId ? (projectsById.get(mem.projectId)?.name ?? "") : "";
      const haystack = [
        mem.summary ?? "",
        mem.content ?? "",
        projectName,
        ...visibleMemoryTopics(mem),
      ]
        .join(" ")
        .toLowerCase();
      return haystack.includes(query);
    });
  }, [graph.memories, projectFilterIds, projectsById, searchQuery]);

  const globalMatches = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();
    if (!query) return globalMemories;
    return globalMemories.filter((mem) => {
      const haystack = [
        mem.summary ?? "",
        mem.content ?? "",
        mem.category ?? "",
        ...visibleMemoryTopics(mem),
      ]
        .join(" ")
        .toLowerCase();
      return haystack.includes(query);
    });
  }, [globalMemories, searchQuery]);

  const { memories: sharedProjectMemories, filter: projectTopics } =
    useMemoryTopicFilter(projectMatches);
  const { memories: filteredGlobalMemories, filter: globalTopics } =
    useMemoryTopicFilter(globalMatches);

  const inspectorTopics = useMemoryTopicFilter(entityDetail?.memories ?? []);

  const filteredRegistryEntities = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();
    if (!query) return graph.entities;
    return graph.entities.filter((entity) => {
      const haystack = [entity.name, entity.summary, entity.kind, ...entity.tags]
        .join(" ")
        .toLowerCase();
      return haystack.includes(query);
    });
  }, [graph.entities, searchQuery]);

  const filteredRegistryRelations = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();
    if (!query) return graph.relations;
    return graph.relations.filter((rel) => {
      const src = entitiesById.get(rel.sourceEntityId)?.name ?? rel.sourceEntityId;
      const dst = entitiesById.get(rel.targetEntityId)?.name ?? rel.targetEntityId;
      const haystack = [src, dst, rel.relationType, rel.label].join(" ").toLowerCase();
      return haystack.includes(query);
    });
  }, [entitiesById, graph.relations, searchQuery]);

  const kindLabel = (kind: OntologyEntityKind) => {
    const pair = BOTVIS_V02_LABELS.ontologyEntityKinds[kind];
    return pair ? t(pair[0], pair[1]) : kind;
  };

  const relationLabel = (type: OntologyRelationType) => {
    const pair = BOTVIS_V02_LABELS.ontologyRelationTypes[type];
    return pair ? t(pair[0], pair[1]) : type;
  };

  const originLabel = (origin: OntologyEntity["origin"]) => {
    const pair = BOTVIS_V02_LABELS.ontologyOrigins[origin];
    return pair ? t(pair[0], pair[1]) : origin;
  };

  const botNameFor = (botId: string | null | undefined) => {
    if (!botId) return null;
    return botsById.get(botId)?.name ?? botId;
  };

  const handleDiscoverOntology = async () => {
    setBusyKey("discover");
    setError(null);
    setNotice(null);
    try {
      const result = await api.discoverOntology();
      setGraph(result.graph);
      const entCount = result.discoveredEntities ?? result.graph.stats.entityCount;
      const relCount = result.discoveredRelations ?? result.graph.stats.relationCount;
      setNotice(
        t(
          `Discovery finished: ${entCount} entities and ${relCount} relations synced.`,
          `项目关系自动发现完成: 已同步 ${entCount} 个实体与 ${relCount} 条关系。`,
        ),
      );
      bumpBotvisEventVersion();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : t("Ontology discovery failed", "自动发现项目关系失败"),
      );
    } finally {
      setBusyKey(null);
    }
  };

  const handleResolveGlobalProposal = async (
    proposal: MemoryProposal,
    decision: "accept" | "reject" | "edit",
  ) => {
    setBusyKey(`proposal:${proposal.id}`);
    setError(null);
    try {
      await api.resolveGlobalMemoryProposal(proposal.id, {
        decision,
        ...(decision === "edit"
          ? {
              editedContent: proposalDraftContent.trim() || proposal.proposedContent,
              editedSummary: proposalDraftSummary.trim() || undefined,
            }
          : {}),
      });
      setEditingProposalId(null);
      bumpBotvisEventVersion();
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : t("Failed to resolve global memory proposal", "处理全局记忆提案失败"),
      );
    } finally {
      setBusyKey(null);
    }
  };

  const handleCreateGlobalMemory = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!newGlobalContent.trim() || globalOrganization.invalid) return;
    setBusyKey("create-global");
    setError(null);
    try {
      await api.createGlobalMemory({
        category: newGlobalCategory,
        recallMode: newGlobalRecallMode,
        summary: newGlobalSummary.trim() || undefined,
        content: newGlobalContent.trim(),
        userLocked: newGlobalLocked,
        createdBy: "user",
        ...globalOrganization.patch,
      });
      setNewGlobalSummary("");
      setNewGlobalContent("");
      setNewGlobalLocked(false);
      setNewGlobalRecallMode("auto");
      globalOrganization.reset();
      setQuickPanel("none");
      bumpBotvisEventVersion();
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : t("Failed to create global memory", "创建全局记忆失败"),
      );
    } finally {
      setBusyKey(null);
    }
  };

  const handleCreateEntity = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!newEntityName.trim()) return;
    setBusyKey("create-entity");
    setError(null);
    try {
      const created = await api.createOntologyEntity({
        kind: newEntityKind,
        name: newEntityName.trim(),
        summary: newEntitySummary.trim(),
        tags: parseCsvTokens(newEntityTagsCsv),
        origin: "manual",
      });
      setNewEntityName("");
      setNewEntitySummary("");
      setNewEntityTagsCsv("");
      bumpBotvisEventVersion();
      handleSelectEntity(created.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : t("Failed to create entity", "创建实体失败"));
    } finally {
      setBusyKey(null);
    }
  };

  const handleCreateRelation = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!newRelSourceId || !newRelTargetId || newRelSourceId === newRelTargetId) return;
    setBusyKey("create-relation");
    setError(null);
    try {
      await api.createOntologyRelation({
        sourceEntityId: newRelSourceId,
        targetEntityId: newRelTargetId,
        relationType: newRelType,
        label: newRelLabel.trim() || undefined,
        origin: "manual",
      });
      setNewRelLabel("");
      bumpBotvisEventVersion();
    } catch (err) {
      setError(err instanceof Error ? err.message : t("Failed to create relation", "创建关系失败"));
    } finally {
      setBusyKey(null);
    }
  };

  const handleLinkSessions = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!linkSourceConvId || !linkTargetConvId || linkSourceConvId === linkTargetConvId) return;
    setBusyKey("link-sessions");
    setError(null);
    try {
      await api.linkOntologySessions({
        sourceConversationId: linkSourceConvId,
        targetConversationId: linkTargetConvId,
        relationType: linkSessionRelType,
        label: linkSessionLabel.trim() || undefined,
      });
      setLinkSessionLabel("");
      setQuickPanel("none");
      setNotice(t("Sessions linked in ontology graph.", "已完成跨会话关系关联。"));
      bumpBotvisEventVersion();
    } catch (err) {
      setError(err instanceof Error ? err.message : t("Failed to link sessions", "关联会话失败"));
    } finally {
      setBusyKey(null);
    }
  };

  const handleInspectorAddRelation = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!selectedEntityId || !inspectorRelTargetId || selectedEntityId === inspectorRelTargetId) {
      return;
    }
    setBusyKey("inspector-add-rel");
    setError(null);
    try {
      await api.createOntologyRelation({
        sourceEntityId: selectedEntityId,
        targetEntityId: inspectorRelTargetId,
        relationType: inspectorRelType,
        label: inspectorRelLabel.trim() || undefined,
        origin: "manual",
      });
      setInspectorRelTargetId("");
      setInspectorRelLabel("");
      setInspectorShowAddRel(false);
      bumpBotvisEventVersion();
    } catch (err) {
      setError(err instanceof Error ? err.message : t("Failed to add relation", "添加关系失败"));
    } finally {
      setBusyKey(null);
    }
  };

  const handleInspectorAddMemory = async (event: React.FormEvent) => {
    event.preventDefault();
    if (
      !selectedEntityId ||
      !entityDetail ||
      !inspectorMemContent.trim() ||
      inspectorOrganization.invalid
    )
      return;
    setBusyKey("inspector-add-mem");
    setError(null);
    try {
      const entity = entityDetail.entity;
      const organization = {
        ...inspectorOrganization.patch,
        linkedEntityIds: [entity.id, ...(inspectorOrganization.linkedEntityIds ?? [])],
      };
      if (inspectorMemScope === "project" && entity.refType === "project" && entity.refId) {
        const defaultBotId = bots[0]?.id ?? "bot-default";
        await api.createBotMemory(defaultBotId, {
          scope: "project",
          projectId: entity.refId,
          category: inspectorMemCategory,
          recallMode: inspectorRecallMode,
          summary: inspectorMemSummary.trim() || undefined,
          content: inspectorMemContent.trim(),
          userLocked: inspectorMemLocked,
          createdBy: "user",
          ...organization,
        });
      } else {
        await api.createGlobalMemory({
          category: inspectorMemCategory,
          recallMode: inspectorRecallMode,
          summary: inspectorMemSummary.trim() || undefined,
          content: inspectorMemContent.trim(),
          userLocked: inspectorMemLocked,
          createdBy: "user",
          ...organization,
        });
      }
      setInspectorMemSummary("");
      setInspectorMemContent("");
      setInspectorMemLocked(false);
      setInspectorRecallMode("auto");
      inspectorOrganization.reset();
      setInspectorShowAddMem(false);
      bumpBotvisEventVersion();
    } catch (err) {
      setError(err instanceof Error ? err.message : t("Failed to add memory", "添加记忆失败"));
    } finally {
      setBusyKey(null);
    }
  };

  const handleDeleteEntity = async (entityId: string) => {
    setBusyKey(`del-entity:${entityId}`);
    setError(null);
    try {
      await api.deleteOntologyEntity(entityId);
      if (selectedEntityId === entityId) {
        handleSelectEntity(null);
      }
      bumpBotvisEventVersion();
    } catch (err) {
      setError(err instanceof Error ? err.message : t("Failed to delete entity", "删除实体失败"));
    } finally {
      setBusyKey(null);
    }
  };

  const handleDeleteRelation = async (relationId: string) => {
    setBusyKey(`del-rel:${relationId}`);
    setError(null);
    try {
      await api.deleteOntologyRelation(relationId);
      bumpBotvisEventVersion();
    } catch (err) {
      setError(err instanceof Error ? err.message : t("Failed to delete relation", "删除关系失败"));
    } finally {
      setBusyKey(null);
    }
  };

  const handleSaveEditedMemory = async (memoryId: string) => {
    setBusyKey(`edit-mem:${memoryId}`);
    setError(null);
    try {
      await api.updateMemory(memoryId, {
        summary: editMemorySummary.trim(),
        content: editMemoryContent.trim(),
        recallMode: editRecallMode,
        ...editOrganization.patch,
      });
      setEditingMemoryId(null);
      bumpBotvisEventVersion();
    } catch (err) {
      setError(err instanceof Error ? err.message : t("Failed to update memory", "更新记忆失败"));
    } finally {
      setBusyKey(null);
    }
  };

  const handleToggleMemoryLock = async (entry: BotMemoryEntry) => {
    setBusyKey(`lock-mem:${entry.id}`);
    setError(null);
    try {
      await api.updateMemory(entry.id, { userLocked: !entry.userLocked });
      bumpBotvisEventVersion();
    } catch (err) {
      setError(err instanceof Error ? err.message : t("Failed to toggle lock", "切换锁定失败"));
    } finally {
      setBusyKey(null);
    }
  };

  const handleSetMemoryStatus = async (entry: BotMemoryEntry, status: BotMemoryStatus) => {
    setBusyKey(`status-mem:${entry.id}`);
    setError(null);
    try {
      await api.updateMemory(entry.id, { status });
      bumpBotvisEventVersion();
    } catch (err) {
      setError(err instanceof Error ? err.message : t("Failed to update status", "更新状态失败"));
    } finally {
      setBusyKey(null);
    }
  };

  const handleDeleteMemory = async (memoryId: string) => {
    setBusyKey(`del-mem:${memoryId}`);
    setError(null);
    try {
      await api.deleteMemory(memoryId);
      bumpBotvisEventVersion();
    } catch (err) {
      setError(err instanceof Error ? err.message : t("Failed to delete memory", "删除记忆失败"));
    } finally {
      setBusyKey(null);
    }
  };

  const handlePromoteToGlobal = async (entry: BotMemoryEntry) => {
    setBusyKey(`promote:${entry.id}`);
    setError(null);
    try {
      await api.promoteMemory(entry.id, {
        targetScope: "global",
        botId: entry.sourceBotId ?? entry.botId ?? null,
        reason: "Promoted from Ontology & Shared Memory workspace",
      });
      setNotice(
        t(
          "Memory promoted to Global Shared scope (visible to all Bots).",
          "已将该记忆提升为全局共享记忆（全部 Bot 可见）。",
        ),
      );
      bumpBotvisEventVersion();
    } catch (err) {
      setError(err instanceof Error ? err.message : t("Failed to promote memory", "提升记忆失败"));
    } finally {
      setBusyKey(null);
    }
  };

  const handleLinkMemoryToEntity = async (memoryId: string, entityId: string) => {
    if (!entityId) return;
    setBusyKey(`link-mem:${memoryId}`);
    setError(null);
    try {
      await api.linkMemoryToEntity(memoryId, entityId, "subject");
      setLinkingMemoryId(null);
      setLinkMemoryTargetEntityId("");
      bumpBotvisEventVersion();
    } catch (err) {
      setError(err instanceof Error ? err.message : t("Failed to link entity", "关联实体失败"));
    } finally {
      setBusyKey(null);
    }
  };

  const handleUnlinkMemoryFromEntity = async (memoryId: string, entityId: string) => {
    setBusyKey(`unlink-mem:${memoryId}:${entityId}`);
    setError(null);
    try {
      await api.unlinkMemoryFromEntity(memoryId, entityId);
      bumpBotvisEventVersion();
    } catch (err) {
      setError(err instanceof Error ? err.message : t("Failed to unlink entity", "取消关联失败"));
    } finally {
      setBusyKey(null);
    }
  };

  const renderMemoryCard = (
    entry: BotMemoryEntry,
    options?: { readonly unlinkEntityId?: string | undefined },
  ) => {
    const isEditing = editingMemoryId === entry.id;
    const projectName = entry.projectId
      ? (projectsById.get(entry.projectId)?.name ?? entry.projectId)
      : null;
    const authorBot = botNameFor(entry.sourceBotId ?? entry.botId);
    const linkedIds = entry.linkedEntityIds ?? [];

    return (
      <div key={entry.id} className="space-y-2 rounded-lg border border-border bg-background p-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            <Badge size="sm" variant={entry.scope === "global" ? "success" : "info"}>
              {entry.scope === "global"
                ? t("Global Shared · All Bots", "全局共享 · 全部 Bot 可见")
                : entry.scope === "project"
                  ? t("Project Shared · Cross-Bot", "项目共享 · 跨 Bot")
                  : entry.scope}
            </Badge>
            <MemoryCategoryBadge category={entry.category} />
            <MemoryRecallBadge entry={entry} />
            {projectName ? (
              <Badge size="sm" variant="outline">
                {projectName}
              </Badge>
            ) : null}
            {authorBot ? (
              <Badge size="sm" variant="outline">
                {t(`By ${authorBot}`, `来源: ${authorBot}`)}
              </Badge>
            ) : null}
            {entry.userLocked ? (
              <Badge size="sm" variant="warning">
                <LockIcon className="size-3" />
                {t("Locked", "已锁定")}
              </Badge>
            ) : null}
            {entry.status && entry.status !== "active" ? (
              <Badge size="sm" variant="outline">
                {entry.status}
              </Badge>
            ) : null}
          </div>
          <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
            {formatShortTimestamp(entry.updatedAt)}
          </span>
        </div>

        {isEditing ? (
          <div className="space-y-2">
            <Input
              size="sm"
              value={editMemorySummary}
              onChange={(e) => setEditMemorySummary(e.target.value)}
              placeholder={t("Summary", "摘要")}
            />
            <Textarea
              rows={2}
              value={editMemoryContent}
              onChange={(e) => setEditMemoryContent(e.target.value)}
            />
            <MemoryOrganizationFields
              draft={editOrganization}
              entry={entry}
              entities={graph.entities}
            />
            <MemoryRecallField
              value={editRecallMode}
              onChange={setEditRecallMode}
              category={entry.category}
              userLocked={entry.userLocked}
            />
            <div className="flex items-center gap-1.5">
              <Button
                size="xs"
                disabled={busyKey !== null || editOrganization.invalid}
                onClick={() => void handleSaveEditedMemory(entry.id)}
              >
                {t("Save", "保存")}
              </Button>
              <Button size="xs" variant="ghost" onClick={() => setEditingMemoryId(null)}>
                {t("Cancel", "取消")}
              </Button>
            </div>
          </div>
        ) : (
          <>
            {entry.summary ? (
              <div className="font-medium text-foreground">{entry.summary}</div>
            ) : null}
            <p className="whitespace-pre-wrap text-foreground">
              {entry.content ?? entry.contentRef}
            </p>

            <MemoryTopicLabels entry={entry} />
            {/* Linked Ontology Entities */}
            {linkedIds.length > 0 ? (
              <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                {linkedIds.map((eid) => {
                  const ent = entitiesById.get(eid);
                  return (
                    <span
                      key={eid}
                      className="inline-flex items-center gap-1 rounded-md border border-border bg-card px-1.5 py-0.5 text-[11px] text-foreground"
                    >
                      <button
                        type="button"
                        className="cursor-pointer hover:underline"
                        onClick={() => handleSelectEntity(eid)}
                      >
                        {ent?.name ?? eid}
                      </button>
                      <button
                        type="button"
                        aria-label={t("Unlink entity", "取消关联实体")}
                        className="cursor-pointer text-muted-foreground hover:text-destructive"
                        onClick={() => void handleUnlinkMemoryFromEntity(entry.id, eid)}
                      >
                        <XIcon className="size-2.5" />
                      </button>
                    </span>
                  );
                })}
              </div>
            ) : null}

            {/* Inline Entity Linker */}
            {linkingMemoryId === entry.id ? (
              <div className="flex flex-wrap items-center gap-1.5 pt-1">
                <select
                  aria-label={t("Select entity to link", "选择要关联的实体")}
                  className="h-7 rounded-md border border-input bg-card px-2 text-xs text-foreground"
                  value={linkMemoryTargetEntityId}
                  onChange={(e) => setLinkMemoryTargetEntityId(e.target.value)}
                >
                  <option value="">{t("Choose entity...", "选择本体实体...")}</option>
                  {graph.entities
                    .filter((ent) => !linkedIds.includes(ent.id))
                    .map((ent) => (
                      <option key={ent.id} value={ent.id}>
                        [{kindLabel(ent.kind)}] {ent.name}
                      </option>
                    ))}
                </select>
                <Button
                  size="xs"
                  disabled={!linkMemoryTargetEntityId || busyKey !== null}
                  onClick={() => void handleLinkMemoryToEntity(entry.id, linkMemoryTargetEntityId)}
                >
                  {t("Link", "关联")}
                </Button>
                <Button size="xs" variant="ghost" onClick={() => setLinkingMemoryId(null)}>
                  {t("Cancel", "取消")}
                </Button>
              </div>
            ) : null}

            <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
              <span className="font-mono text-[11px] text-muted-foreground">{entry.sourceRef}</span>
              <div className="flex flex-wrap items-center gap-1">
                <Button
                  size="xs"
                  variant="ghost"
                  disabled={busyKey !== null}
                  onClick={() => {
                    editOrganization.reset();
                    setEditingMemoryId(entry.id);
                    setEditMemorySummary(entry.summary ?? "");
                    setEditMemoryContent(entry.content ?? entry.contentRef);
                    setEditRecallMode(entry.recallMode ?? "auto");
                  }}
                >
                  <Edit3Icon className="size-3" />
                  {t("Edit", "编辑")}
                </Button>
                <Button
                  size="xs"
                  variant="ghost"
                  disabled={busyKey !== null}
                  onClick={() => void handleToggleMemoryLock(entry)}
                >
                  {entry.userLocked ? (
                    <UnlockIcon className="size-3" />
                  ) : (
                    <LockIcon className="size-3" />
                  )}
                  {entry.userLocked ? t("Unlock", "解锁") : t("Lock", "锁定")}
                </Button>
                {entry.scope !== "global" && entry.status !== "forgotten" ? (
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={busyKey !== null}
                    onClick={() => void handlePromoteToGlobal(entry)}
                  >
                    <GlobeIcon className="size-3" />
                    {t("Promote to Global", "提升为全局")}
                  </Button>
                ) : null}
                {options?.unlinkEntityId && linkedIds.includes(options.unlinkEntityId) ? (
                  <Button
                    size="xs"
                    variant="ghost"
                    disabled={busyKey !== null}
                    onClick={() =>
                      void handleUnlinkMemoryFromEntity(entry.id, options.unlinkEntityId!)
                    }
                  >
                    <UnlinkIcon className="size-3" />
                    {t("Unlink", "解绑")}
                  </Button>
                ) : (
                  <Button
                    size="xs"
                    variant="ghost"
                    disabled={
                      busyKey !== null ||
                      graph.entities.length === 0 ||
                      (entry.status !== undefined && entry.status !== "active")
                    }
                    onClick={() => {
                      setLinkingMemoryId((prev) => (prev === entry.id ? null : entry.id));
                      setLinkMemoryTargetEntityId("");
                    }}
                  >
                    <Link2Icon className="size-3" />
                    {t("Link Entity", "关联实体")}
                  </Button>
                )}
                {entry.status === "forgotten" ? (
                  <Button
                    size="xs"
                    variant="ghost"
                    disabled={busyKey !== null}
                    onClick={() => void handleSetMemoryStatus(entry, "active")}
                  >
                    <RotateCcwIcon className="size-3" />
                    {t("Restore", "恢复")}
                  </Button>
                ) : (
                  <Button
                    size="xs"
                    variant="ghost"
                    disabled={busyKey !== null || entry.userLocked}
                    onClick={() => void handleSetMemoryStatus(entry, "forgotten")}
                  >
                    <EyeOffIcon className="size-3" />
                    {t("Forget", "遗忘")}
                  </Button>
                )}
                <Button
                  size="xs"
                  variant="ghost-destructive"
                  disabled={busyKey !== null}
                  onClick={() => void handleDeleteMemory(entry.id)}
                >
                  <Trash2Icon className="size-3" />
                  {t("Delete", "删除")}
                </Button>
              </div>
            </div>
          </>
        )}
      </div>
    );
  };

  const renderInspectorDrawer = () => {
    if (!selectedEntityId) return null;
    const entity = entityDetail?.entity ?? entitiesById.get(selectedEntityId) ?? null;

    return (
      <aside className="flex w-full shrink-0 flex-col gap-3 rounded-xl border border-border bg-card p-4 text-xs lg:w-[370px]">
        <div className="flex items-start justify-between gap-2 border-b border-border pb-3">
          <div className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-center gap-1.5">
              {entity ? (
                <>
                  <Badge size="sm" variant="info">
                    {kindLabel(entity.kind)}
                  </Badge>
                  <Badge size="sm" variant="outline">
                    {originLabel(entity.origin)}
                  </Badge>
                </>
              ) : null}
            </div>
            <h2 className="truncate text-sm font-semibold text-foreground">
              {entity?.name ?? selectedEntityId}
            </h2>
            {entity?.summary ? <p className="text-muted-foreground">{entity.summary}</p> : null}
            {entity && entity.tags.length > 0 ? (
              <div className="flex flex-wrap gap-1 pt-0.5">
                {entity.tags.map((tag) => (
                  <Badge key={tag} size="sm" variant="secondary">
                    {tag}
                  </Badge>
                ))}
              </div>
            ) : null}
          </div>

          <div className="flex shrink-0 items-center gap-1">
            {entity ? (
              <Button
                size="icon-xs"
                variant="ghost-destructive"
                aria-label={t("Delete entity", "删除实体")}
                disabled={busyKey !== null}
                onClick={() => void handleDeleteEntity(entity.id)}
              >
                <Trash2Icon className="size-3.5" />
              </Button>
            ) : null}
            <Button
              size="icon-xs"
              variant="ghost"
              aria-label={t("Close inspector", "关闭检查器")}
              onClick={() => handleSelectEntity(null)}
            >
              <XIcon className="size-3.5" />
            </Button>
          </div>
        </div>

        {detailLoading && !entityDetail ? (
          <div className="py-6 text-center text-muted-foreground">
            {t("Loading entity details...", "正在加载实体详情...")}
          </div>
        ) : entityDetail ? (
          <div className="space-y-4 overflow-y-auto pr-0.5">
            {/* Relations section */}
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold text-foreground">
                  {t(
                    `Relations (${entityDetail.outgoingRelations.length + entityDetail.incomingRelations.length})`,
                    `关联关系（${entityDetail.outgoingRelations.length + entityDetail.incomingRelations.length}）`,
                  )}
                </span>
                <Button
                  size="xs"
                  variant="outline"
                  onClick={() => setInspectorShowAddRel((prev) => !prev)}
                >
                  <PlusIcon className="size-3" />
                  {t("Add Relation", "添加关系")}
                </Button>
              </div>

              {inspectorShowAddRel ? (
                <form
                  onSubmit={(e) => void handleInspectorAddRelation(e)}
                  className="space-y-2 rounded-lg border border-border bg-background p-2.5"
                >
                  <select
                    className="h-7 w-full rounded-md border border-input bg-card px-2 text-xs text-foreground"
                    value={inspectorRelType}
                    onChange={(e) => setInspectorRelType(e.target.value as OntologyRelationType)}
                  >
                    {RELATION_TYPES.map((rt) => (
                      <option key={rt} value={rt}>
                        {relationLabel(rt)} ({rt})
                      </option>
                    ))}
                  </select>
                  <select
                    className="h-7 w-full rounded-md border border-input bg-card px-2 text-xs text-foreground"
                    value={inspectorRelTargetId}
                    onChange={(e) => setInspectorRelTargetId(e.target.value)}
                  >
                    <option value="">{t("Select target entity...", "选择目标实体...")}</option>
                    {graph.entities
                      .filter((ent) => ent.id !== selectedEntityId)
                      .map((ent) => (
                        <option key={ent.id} value={ent.id}>
                          [{kindLabel(ent.kind)}] {ent.name}
                        </option>
                      ))}
                  </select>
                  <Input
                    size="sm"
                    value={inspectorRelLabel}
                    onChange={(e) => setInspectorRelLabel(e.target.value)}
                    placeholder={t("Optional custom label", "可选关系说明")}
                  />
                  <div className="flex items-center justify-end gap-1.5">
                    <Button
                      type="button"
                      size="xs"
                      variant="ghost"
                      onClick={() => setInspectorShowAddRel(false)}
                    >
                      {t("Cancel", "取消")}
                    </Button>
                    <Button
                      type="submit"
                      size="xs"
                      disabled={!inspectorRelTargetId || busyKey !== null}
                    >
                      {t("Save", "保存")}
                    </Button>
                  </div>
                </form>
              ) : null}

              {entityDetail.outgoingRelations.length === 0 &&
              entityDetail.incomingRelations.length === 0 ? (
                <p className="text-muted-foreground">
                  {t("No relations connected yet.", "暂无关联关系。")}
                </p>
              ) : (
                <div className="space-y-1.5">
                  {entityDetail.outgoingRelations.map((rel) => (
                    <div
                      key={rel.id}
                      className="flex items-center justify-between gap-2 rounded-md border border-border bg-background px-2.5 py-1.5"
                    >
                      <div className="min-w-0 truncate">
                        <span className="font-mono text-[11px] text-muted-foreground">
                          {relationLabel(rel.relationType)}
                        </span>
                        <span className="mx-1 text-muted-foreground">→</span>
                        <button
                          type="button"
                          className="cursor-pointer font-medium text-foreground hover:underline"
                          onClick={() => handleSelectEntity(rel.targetEntityId)}
                        >
                          {rel.targetEntity?.name ?? rel.targetEntityId}
                        </button>
                      </div>
                      <Button
                        size="icon-xs"
                        variant="ghost-destructive"
                        aria-label={t("Delete relation", "删除关系")}
                        disabled={busyKey !== null}
                        onClick={() => void handleDeleteRelation(rel.id)}
                      >
                        <Trash2Icon className="size-3" />
                      </Button>
                    </div>
                  ))}
                  {entityDetail.incomingRelations.map((rel) => (
                    <div
                      key={rel.id}
                      className="flex items-center justify-between gap-2 rounded-md border border-border bg-background px-2.5 py-1.5"
                    >
                      <div className="min-w-0 truncate">
                        <button
                          type="button"
                          className="cursor-pointer font-medium text-foreground hover:underline"
                          onClick={() => handleSelectEntity(rel.sourceEntityId)}
                        >
                          {rel.sourceEntity?.name ?? rel.sourceEntityId}
                        </button>
                        <span className="mx-1 text-muted-foreground">→</span>
                        <span className="font-mono text-[11px] text-muted-foreground">
                          {relationLabel(rel.relationType)}
                        </span>
                      </div>
                      <Button
                        size="icon-xs"
                        variant="ghost-destructive"
                        aria-label={t("Delete relation", "删除关系")}
                        disabled={busyKey !== null}
                        onClick={() => void handleDeleteRelation(rel.id)}
                      >
                        <Trash2Icon className="size-3" />
                      </Button>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Attached Memories section */}
            <div className="space-y-2 border-t border-border pt-3">
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold text-foreground">
                  {t(
                    `Attached Memories (${inspectorTopics.memories.length})`,
                    `关联记忆（${inspectorTopics.memories.length}）`,
                  )}
                </span>
                <Button
                  size="xs"
                  variant="outline"
                  onClick={() => {
                    if (!inspectorShowAddMem) inspectorOrganization.reset();
                    setInspectorMemScope(
                      entityDetail.entity.refType === "project" ? "project" : "global",
                    );
                    setInspectorShowAddMem((prev) => !prev);
                  }}
                >
                  <PlusIcon className="size-3" />
                  {t("Add Memory", "为此实体添加记忆")}
                </Button>
              </div>

              {inspectorShowAddMem ? (
                <form
                  onSubmit={(e) => void handleInspectorAddMemory(e)}
                  className="space-y-2 rounded-lg border border-border bg-background p-2.5"
                >
                  <div className="grid grid-cols-2 gap-2">
                    <select
                      className="h-7 rounded-md border border-input bg-card px-2 text-xs text-foreground"
                      value={inspectorMemScope}
                      onChange={(e) => setInspectorMemScope(e.target.value as "global" | "project")}
                    >
                      <option value="global">{t("Global Shared", "全局共享")}</option>
                      {entityDetail.entity.refType === "project" ? (
                        <option value="project">{t("Project Shared", "项目共享")}</option>
                      ) : null}
                    </select>
                    <select
                      className="h-7 rounded-md border border-input bg-card px-2 text-xs text-foreground"
                      value={inspectorMemCategory}
                      onChange={(e) => setInspectorMemCategory(e.target.value as BotMemoryCategory)}
                    >
                      {Object.entries(MEMORY_CATEGORY_LABELS).map(([cat, label]) => (
                        <option key={cat} value={cat}>
                          {t(...label)}
                        </option>
                      ))}
                    </select>
                  </div>
                  <Input
                    size="sm"
                    value={inspectorMemSummary}
                    onChange={(e) => setInspectorMemSummary(e.target.value)}
                    placeholder={t("Short headline (optional)", "简短标题（可选）")}
                  />
                  <Textarea
                    rows={2}
                    required
                    value={inspectorMemContent}
                    onChange={(e) => setInspectorMemContent(e.target.value)}
                    placeholder={t("Fact, convention, or constraint...", "事实、约定或约束...")}
                  />
                  <MemoryOrganizationFields
                    draft={inspectorOrganization}
                    entities={graph.entities}
                    anchorId={entityDetail.entity.id}
                  />
                  <MemoryRecallField
                    value={inspectorRecallMode}
                    onChange={setInspectorRecallMode}
                    category={inspectorMemCategory}
                    userLocked={inspectorMemLocked}
                  />
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5">
                      <Switch
                        size="sm"
                        checked={inspectorMemLocked}
                        onCheckedChange={setInspectorMemLocked}
                      />
                      <span className="text-muted-foreground">{t("Lock", "锁定")}</span>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <Button
                        type="button"
                        size="xs"
                        variant="ghost"
                        onClick={() => setInspectorShowAddMem(false)}
                      >
                        {t("Cancel", "取消")}
                      </Button>
                      <Button
                        type="submit"
                        size="xs"
                        disabled={busyKey !== null || inspectorOrganization.invalid}
                      >
                        {t("Save", "保存")}
                      </Button>
                    </div>
                  </div>
                </form>
              ) : null}

              {inspectorTopics.filter}
              {inspectorTopics.memories.length === 0 ? (
                <p className="text-muted-foreground">
                  {t("No memories attached to this entity yet.", "该实体尚未关联记忆条目。")}
                </p>
              ) : (
                <div className="space-y-2">
                  {inspectorTopics.memories.map((mem) =>
                    renderMemoryCard(mem, { unlinkEntityId: entityDetail.entity.id }),
                  )}
                </div>
              )}
            </div>

            {/* Linked Sessions */}
            {entityDetail.linkedSessions.length > 0 ? (
              <div className="space-y-2 border-t border-border pt-3">
                <div className="font-semibold text-foreground">
                  {t(
                    `Linked Sessions (${entityDetail.linkedSessions.length})`,
                    `关联历史会话（${entityDetail.linkedSessions.length}）`,
                  )}
                </div>
                <div className="space-y-1.5">
                  {entityDetail.linkedSessions.map((sessionEntity) => (
                    <button
                      key={sessionEntity.id}
                      type="button"
                      onClick={() => handleSelectEntity(sessionEntity.id)}
                      className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-md border border-border bg-background px-2.5 py-1.5 text-left hover:bg-accent/50"
                    >
                      <span className="truncate font-medium text-foreground">
                        {sessionEntity.name}
                      </span>
                      <ArrowUpRightIcon className="size-3 shrink-0 text-muted-foreground" />
                    </button>
                  ))}
                </div>
              </div>
            ) : null}
          </div>
        ) : null}
      </aside>
    );
  };

  const body = (
    <div className="mx-auto flex w-full max-w-[1440px] flex-col gap-4 text-xs">
      {error ? (
        <div className="rounded-lg border border-destructive/30 bg-destructive/8 px-3 py-2 text-destructive-foreground">
          {error}
        </div>
      ) : null}

      {notice ? (
        <div className="flex items-center justify-between gap-2 rounded-lg border border-emerald-500/30 bg-emerald-500/8 px-3 py-2 text-foreground">
          <span>{notice}</span>
          <Button size="icon-xs" variant="ghost" onClick={() => setNotice(null)}>
            <XIcon className="size-3" />
          </Button>
        </div>
      ) : null}

      {/* Top Summary Strip */}
      <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-5">
        <div className="rounded-xl border border-border bg-card p-3">
          <div className="text-[11px] text-muted-foreground">
            {t("Ontology Entities", "本体实体")}
          </div>
          <div className="mt-1 font-mono text-lg font-semibold tabular-nums text-foreground">
            {graph.stats.entityCount}
          </div>
        </div>
        <div className="rounded-xl border border-border bg-card p-3">
          <div className="text-[11px] text-muted-foreground">{t("Relations", "关系边数")}</div>
          <div className="mt-1 font-mono text-lg font-semibold tabular-nums text-foreground">
            {graph.stats.relationCount}
          </div>
        </div>
        <div className="rounded-xl border border-border bg-card p-3">
          <div className="text-[11px] text-muted-foreground">
            {t("Global Shared Memories", "全局共享记忆")}
          </div>
          <div className="mt-1 font-mono text-lg font-semibold tabular-nums text-foreground">
            {Math.max(graph.stats.globalMemoryCount, globalMemories.length)}
          </div>
        </div>
        <div className="rounded-xl border border-border bg-card p-3">
          <div className="text-[11px] text-muted-foreground">
            {t("Project Shared Memories", "跨 Bot 项目记忆")}
          </div>
          <div className="mt-1 font-mono text-lg font-semibold tabular-nums text-foreground">
            {graph.stats.sharedProjectMemoryCount}
          </div>
        </div>
        <div className="rounded-xl border border-border bg-card p-3">
          <div className="flex items-center justify-between">
            <span className="text-[11px] text-muted-foreground">
              {t("Pending Global Proposals", "待确认全局提案")}
            </span>
            {globalProposals.length > 0 ? (
              <Badge size="sm" variant="warning">
                {t("Action needed", "待确认")}
              </Badge>
            ) : null}
          </div>
          <div className="mt-1 font-mono text-lg font-semibold tabular-nums text-foreground">
            {globalProposals.length}
          </div>
        </div>
      </div>

      {/* Pending Global Memory Proposals Banner */}
      {globalProposals.length > 0 ? (
        <div className="space-y-2.5 rounded-xl border border-warning/40 bg-warning/8 p-3.5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 font-semibold text-foreground">
              <GlobeIcon className="size-4 text-warning-foreground" />
              <span>
                {t(
                  `Pending Global Shared Memory Proposals (${globalProposals.length})`,
                  `待确认全局共享记忆提案（${globalProposals.length}）`,
                )}
              </span>
            </div>
            <span className="text-[11px] text-muted-foreground">
              {t(
                "Once approved, all Bots will read these memories.",
                "确认后将写入全局共享记忆，所有 Bot 均可读取。",
              )}
            </span>
          </div>

          <div className="grid gap-2 md:grid-cols-2">
            {globalProposals.map((proposal) => {
              const isEditing = editingProposalId === proposal.id;
              const busy = busyKey === `proposal:${proposal.id}`;
              const fromBot = botNameFor(proposal.botId);
              return (
                <div
                  key={proposal.id}
                  className="space-y-2 rounded-lg border border-border bg-card p-3"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Badge size="sm" variant="warning">
                        {t("Global Shared", "全局共享")}
                      </Badge>
                      {fromBot ? (
                        <Badge size="sm" variant="outline">
                          {fromBot}
                        </Badge>
                      ) : null}
                    </div>
                    <span className="font-mono text-[11px] text-muted-foreground">
                      {formatShortTimestamp(proposal.createdAt)}
                    </span>
                  </div>

                  {proposal.reason ? (
                    <p className="text-muted-foreground">{proposal.reason}</p>
                  ) : null}

                  {isEditing ? (
                    <div className="space-y-2">
                      <Input
                        size="sm"
                        value={proposalDraftSummary}
                        onChange={(e) => setProposalDraftSummary(e.target.value)}
                        placeholder={t("Summary (optional)", "摘要（可选）")}
                      />
                      <Textarea
                        rows={3}
                        value={proposalDraftContent}
                        onChange={(e) => setProposalDraftContent(e.target.value)}
                      />
                      <div className="flex items-center gap-1.5">
                        <Button
                          size="xs"
                          disabled={busy}
                          onClick={() => void handleResolveGlobalProposal(proposal, "edit")}
                        >
                          <CheckIcon className="size-3" />
                          {t("Save & Apply", "保存并应用")}
                        </Button>
                        <Button
                          size="xs"
                          variant="ghost"
                          onClick={() => setEditingProposalId(null)}
                        >
                          {t("Cancel", "取消")}
                        </Button>
                      </div>
                    </div>
                  ) : (
                    <>
                      <div className="rounded-md border border-border bg-background p-2 whitespace-pre-wrap text-foreground">
                        {proposal.proposedContent}
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <Button
                          size="xs"
                          disabled={busy}
                          onClick={() => void handleResolveGlobalProposal(proposal, "accept")}
                        >
                          <CheckIcon className="size-3" />
                          {t("Accept Globally", "确认并全局生效")}
                        </Button>
                        <Button
                          size="xs"
                          variant="outline"
                          disabled={busy}
                          onClick={() => {
                            setEditingProposalId(proposal.id);
                            setProposalDraftContent(proposal.proposedContent);
                            setProposalDraftSummary(proposal.proposedSummary ?? "");
                          }}
                        >
                          <Edit3Icon className="size-3" />
                          {t("Edit", "编辑")}
                        </Button>
                        <Button
                          size="xs"
                          variant="destructive-outline"
                          disabled={busy}
                          onClick={() => void handleResolveGlobalProposal(proposal, "reject")}
                        >
                          <XIcon className="size-3" />
                          {t("Reject", "拒绝")}
                        </Button>
                      </div>
                    </>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      ) : null}

      {/* Main Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2.5 rounded-xl border border-border bg-card p-3">
        <div className="flex flex-wrap items-center gap-2">
          {/* View mode switcher */}
          <div className="inline-flex items-center rounded-lg border border-border bg-background p-0.5">
            <Button
              size="xs"
              variant={viewMode === "graph" ? "secondary" : "ghost"}
              onClick={() => setViewMode("graph")}
            >
              <NetworkIcon className="size-3.5" />
              {t("Graph View", "关系图谱")}
            </Button>
            <Button
              size="xs"
              variant={viewMode === "registry" ? "secondary" : "ghost"}
              onClick={() => setViewMode("registry")}
            >
              <TablePropertiesIcon className="size-3.5" />
              {t("Memory & Registry", "全局记忆与台账")}
            </Button>
          </div>

          {viewMode === "graph" ? (
            <div className="flex flex-wrap items-center gap-1">
              {(
                [
                  { id: "all", label: ["All", "全部"] },
                  { id: "projects", label: ["Projects & Deps", "项目与依赖"] },
                  { id: "sessions", label: ["Sessions & Decisions", "会话与决策"] },
                  { id: "infra", label: ["Env & Product Lines", "环境与产品线"] },
                ] as const
              ).map((item) => (
                <Button
                  key={item.id}
                  size="xs"
                  variant={preset === item.id ? "secondary" : "ghost"}
                  onClick={() => setPreset(item.id)}
                >
                  {t(item.label[0], item.label[1])}
                </Button>
              ))}
            </div>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <div className="relative w-48">
            <Input
              size="sm"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder={t("Search entities, memories, topics...", "搜索实体、记忆或主题...")}
              aria-label={t("Search ontology", "搜索知识本体")}
            />
          </div>

          <Button
            size="xs"
            variant="default"
            disabled={busyKey === "discover"}
            onClick={() => void handleDiscoverOntology()}
          >
            <SparklesIcon className="size-3.5" />
            {busyKey === "discover"
              ? t("Discovering...", "正在发现...")
              : t("Auto-Discover Relations", "自动发现项目关系")}
          </Button>

          <Button
            size="xs"
            variant={quickPanel === "global_memory" ? "secondary" : "outline"}
            onClick={() =>
              setQuickPanel((prev) => (prev === "global_memory" ? "none" : "global_memory"))
            }
          >
            <GlobeIcon className="size-3.5" />
            {t("New Global Memory", "新建全局记忆")}
          </Button>

          <Button
            size="xs"
            variant={quickPanel === "entity_relation" ? "secondary" : "outline"}
            onClick={() =>
              setQuickPanel((prev) => (prev === "entity_relation" ? "none" : "entity_relation"))
            }
          >
            <PlusIcon className="size-3.5" />
            {t("Entity / Relation", "新建实体 / 关系")}
          </Button>

          <Button
            size="xs"
            variant={quickPanel === "session_link" ? "secondary" : "outline"}
            onClick={() =>
              setQuickPanel((prev) => (prev === "session_link" ? "none" : "session_link"))
            }
          >
            <GitBranchIcon className="size-3.5" />
            {t("Link Sessions", "关联会话")}
          </Button>
        </div>
      </div>

      {/* Quick Action Panels */}
      {quickPanel === "global_memory" ? (
        <form
          onSubmit={(e) => void handleCreateGlobalMemory(e)}
          className="grid gap-3 rounded-xl border border-border bg-card p-4 sm:grid-cols-3"
        >
          <div className="sm:col-span-3 flex items-center justify-between">
            <span className="font-semibold text-foreground">
              {t(
                "Create Global Shared Memory (Visible to all Bots)",
                "新建全局共享记忆（全部 Bot 可见）",
              )}
            </span>
            <Button
              type="button"
              size="icon-xs"
              variant="ghost"
              onClick={() => setQuickPanel("none")}
            >
              <XIcon className="size-3.5" />
            </Button>
          </div>

          <label className="space-y-1">
            <span className="font-medium text-foreground">{t("Category", "分类")}</span>
            <select
              className="h-8 w-full rounded-md border border-input bg-background px-2 text-xs text-foreground"
              value={newGlobalCategory}
              onChange={(e) => setNewGlobalCategory(e.target.value as BotMemoryCategory)}
            >
              {Object.entries(MEMORY_CATEGORY_LABELS).map(([cat, label]) => (
                <option key={cat} value={cat}>
                  {t(...label)}
                </option>
              ))}
            </select>
          </label>

          <label className="space-y-1 sm:col-span-2">
            <span className="font-medium text-foreground">
              {t("Summary (optional)", "摘要（可选）")}
            </span>
            <Input
              size="sm"
              value={newGlobalSummary}
              onChange={(e) => setNewGlobalSummary(e.target.value)}
              placeholder={t("Short headline", "简短标题")}
            />
          </label>

          <label className="space-y-1 sm:col-span-3">
            <span className="font-medium text-foreground">{t("Memory Content", "记忆内容")}</span>
            <Textarea
              rows={2}
              required
              value={newGlobalContent}
              onChange={(e) => setNewGlobalContent(e.target.value)}
              placeholder={t(
                "Cross-Bot preference, global rule, or shared constraint (no plaintext secrets).",
                "跨 Bot 通用偏好、全局红线或组织规范（请勿写入明文密钥）。",
              )}
            />
          </label>

          <div className="space-y-3 sm:col-span-3">
            <MemoryOrganizationFields draft={globalOrganization} entities={graph.entities} />
            <MemoryRecallField
              value={newGlobalRecallMode}
              onChange={setNewGlobalRecallMode}
              category={newGlobalCategory}
              userLocked={newGlobalLocked}
            />
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 sm:col-span-3">
            <div className="flex items-center gap-2">
              <Switch size="sm" checked={newGlobalLocked} onCheckedChange={setNewGlobalLocked} />
              <span className="text-muted-foreground">
                {t("Lock memory to prevent automatic changes", "锁定记忆，防止自动更改")}
              </span>
            </div>
            <div className="flex items-center gap-1.5">
              <Button type="button" size="xs" variant="ghost" onClick={() => setQuickPanel("none")}>
                {t("Cancel", "取消")}
              </Button>
              <Button
                type="submit"
                size="xs"
                disabled={busyKey === "create-global" || globalOrganization.invalid}
              >
                {t("Save Global Memory", "保存全局记忆")}
              </Button>
            </div>
          </div>
        </form>
      ) : null}

      {quickPanel === "entity_relation" ? (
        <div className="grid gap-4 rounded-xl border border-border bg-card p-4 lg:grid-cols-2">
          <form onSubmit={(e) => void handleCreateEntity(e)} className="space-y-2.5">
            <div className="font-semibold text-foreground">
              {t("Create Ontology Entity", "新建本体实体")}
            </div>
            <div className="grid gap-2 sm:grid-cols-2">
              <select
                className="h-8 rounded-md border border-input bg-background px-2 text-xs text-foreground"
                value={newEntityKind}
                onChange={(e) => setNewEntityKind(e.target.value as OntologyEntityKind)}
              >
                {ENTITY_KINDS.map((kind) => (
                  <option key={kind} value={kind}>
                    {kindLabel(kind)} ({kind})
                  </option>
                ))}
              </select>
              <Input
                size="sm"
                required
                value={newEntityName}
                onChange={(e) => setNewEntityName(e.target.value)}
                placeholder={t("Entity name", "实体名称")}
              />
            </div>
            <Input
              size="sm"
              value={newEntitySummary}
              onChange={(e) => setNewEntitySummary(e.target.value)}
              placeholder={t("Summary (optional)", "简要说明（可选）")}
            />
            <Input
              size="sm"
              value={newEntityTagsCsv}
              onChange={(e) => setNewEntityTagsCsv(e.target.value)}
              placeholder={t("Tags (comma separated)", "标签（逗号分隔）")}
            />
            <div className="flex justify-end">
              <Button type="submit" size="xs" disabled={busyKey === "create-entity"}>
                <PlusIcon className="size-3" />
                {t("Add Entity", "创建实体")}
              </Button>
            </div>
          </form>

          <form
            onSubmit={(e) => void handleCreateRelation(e)}
            className="space-y-2.5 border-t border-border pt-3 lg:border-t-0 lg:border-l lg:pt-0 lg:pl-4"
          >
            <div className="flex items-center justify-between">
              <span className="font-semibold text-foreground">
                {t("Create Relation Edge", "新建实体关系")}
              </span>
              <Button
                type="button"
                size="icon-xs"
                variant="ghost"
                onClick={() => setQuickPanel("none")}
              >
                <XIcon className="size-3.5" />
              </Button>
            </div>
            <div className="grid gap-2 sm:grid-cols-2">
              <select
                className="h-8 rounded-md border border-input bg-background px-2 text-xs text-foreground"
                value={newRelSourceId}
                onChange={(e) => setNewRelSourceId(e.target.value)}
              >
                <option value="">{t("Source entity...", "源实体...")}</option>
                {graph.entities.map((ent) => (
                  <option key={ent.id} value={ent.id}>
                    [{kindLabel(ent.kind)}] {ent.name}
                  </option>
                ))}
              </select>
              <select
                className="h-8 rounded-md border border-input bg-background px-2 text-xs text-foreground"
                value={newRelTargetId}
                onChange={(e) => setNewRelTargetId(e.target.value)}
              >
                <option value="">{t("Target entity...", "目标实体...")}</option>
                {graph.entities.map((ent) => (
                  <option key={ent.id} value={ent.id}>
                    [{kindLabel(ent.kind)}] {ent.name}
                  </option>
                ))}
              </select>
            </div>
            <div className="grid gap-2 sm:grid-cols-2">
              <select
                className="h-8 rounded-md border border-input bg-background px-2 text-xs text-foreground"
                value={newRelType}
                onChange={(e) => setNewRelType(e.target.value as OntologyRelationType)}
              >
                {RELATION_TYPES.map((rt) => (
                  <option key={rt} value={rt}>
                    {relationLabel(rt)} ({rt})
                  </option>
                ))}
              </select>
              <Input
                size="sm"
                value={newRelLabel}
                onChange={(e) => setNewRelLabel(e.target.value)}
                placeholder={t("Optional label", "可选标签")}
              />
            </div>
            <div className="flex justify-end">
              <Button
                type="submit"
                size="xs"
                disabled={
                  !newRelSourceId ||
                  !newRelTargetId ||
                  newRelSourceId === newRelTargetId ||
                  busyKey === "create-relation"
                }
              >
                <Link2Icon className="size-3" />
                {t("Connect Entities", "建立关系")}
              </Button>
            </div>
          </form>
        </div>
      ) : null}

      {quickPanel === "session_link" ? (
        <form
          onSubmit={(e) => void handleLinkSessions(e)}
          className="grid gap-3 rounded-xl border border-border bg-card p-4 sm:grid-cols-4"
        >
          <div className="sm:col-span-4 flex items-center justify-between">
            <span className="font-semibold text-foreground">
              {t(
                "Link Related Sessions (Continuity / Supersedes / Reference)",
                "关联历史会话（延续 / 覆盖 / 引用）",
              )}
            </span>
            <Button
              type="button"
              size="icon-xs"
              variant="ghost"
              onClick={() => setQuickPanel("none")}
            >
              <XIcon className="size-3.5" />
            </Button>
          </div>

          <label className="space-y-1">
            <span className="font-medium text-foreground">
              {t("Source Session", "当前/新会话")}
            </span>
            <select
              className="h-8 w-full rounded-md border border-input bg-background px-2 text-xs text-foreground"
              value={linkSourceConvId}
              onChange={(e) => setLinkSourceConvId(e.target.value)}
            >
              <option value="">{t("Select session...", "选择会话...")}</option>
              {conversations.map((conv) => (
                <option key={conv.id} value={conv.id}>
                  {conv.title}
                </option>
              ))}
            </select>
          </label>

          <label className="space-y-1">
            <span className="font-medium text-foreground">{t("Relation", "关联方式")}</span>
            <select
              className="h-8 w-full rounded-md border border-input bg-background px-2 text-xs text-foreground"
              value={linkSessionRelType}
              onChange={(e) =>
                setLinkSessionRelType(e.target.value as (typeof SESSION_LINK_TYPES)[number])
              }
            >
              {SESSION_LINK_TYPES.map((rt) => (
                <option key={rt} value={rt}>
                  {relationLabel(rt)} ({rt})
                </option>
              ))}
            </select>
          </label>

          <label className="space-y-1">
            <span className="font-medium text-foreground">
              {t("Target Session", "目标/历史会话")}
            </span>
            <select
              className="h-8 w-full rounded-md border border-input bg-background px-2 text-xs text-foreground"
              value={linkTargetConvId}
              onChange={(e) => setLinkTargetConvId(e.target.value)}
            >
              <option value="">{t("Select session...", "选择会话...")}</option>
              {conversations.map((conv) => (
                <option key={conv.id} value={conv.id}>
                  {conv.title}
                </option>
              ))}
            </select>
          </label>

          <label className="space-y-1">
            <span className="font-medium text-foreground">
              {t("Note (optional)", "备注（可选）")}
            </span>
            <Input
              size="sm"
              value={linkSessionLabel}
              onChange={(e) => setLinkSessionLabel(e.target.value)}
              placeholder={t("e.g. Continues auth refactor", "例如 延续鉴权改造")}
            />
          </label>

          <div className="flex justify-end gap-1.5 sm:col-span-4">
            <Button type="button" size="xs" variant="ghost" onClick={() => setQuickPanel("none")}>
              {t("Cancel", "取消")}
            </Button>
            <Button
              type="submit"
              size="xs"
              disabled={
                !linkSourceConvId ||
                !linkTargetConvId ||
                linkSourceConvId === linkTargetConvId ||
                busyKey === "link-sessions"
              }
            >
              {t("Link Sessions", "确认关联")}
            </Button>
          </div>
        </form>
      ) : null}

      {/* Main Content Area + Right Inspector Drawer */}
      <div className="flex flex-col gap-4 lg:flex-row lg:items-start">
        <div className="min-w-0 flex-1">
          {viewMode === "graph" ? (
            <OntologyGraphCanvas
              snapshot={graph}
              preset={preset}
              searchQuery={searchQuery}
              selectedEntityId={selectedEntityId}
              onSelectEntity={handleSelectEntity}
            />
          ) : (
            <div className="space-y-3 rounded-xl border border-border bg-card p-4">
              {/* Registry Sub-Tabs */}
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-3">
                <div className="flex flex-wrap items-center gap-1.5">
                  <Button
                    size="xs"
                    variant={registryTab === "global" ? "secondary" : "ghost"}
                    onClick={() => setRegistryTab("global")}
                  >
                    <GlobeIcon className="size-3.5" />
                    {t(
                      `Global Shared (${filteredGlobalMemories.length})`,
                      `全局共享记忆（${filteredGlobalMemories.length}）`,
                    )}
                  </Button>
                  <Button
                    size="xs"
                    variant={registryTab === "project" ? "secondary" : "ghost"}
                    onClick={() => setRegistryTab("project")}
                  >
                    <BrainIcon className="size-3.5" />
                    {t(
                      `Project Shared (${sharedProjectMemories.length})`,
                      `跨 Bot 项目记忆（${sharedProjectMemories.length}）`,
                    )}
                  </Button>
                  <Button
                    size="xs"
                    variant={registryTab === "ontology" ? "secondary" : "ghost"}
                    onClick={() => setRegistryTab("ontology")}
                  >
                    <NetworkIcon className="size-3.5" />
                    {t(
                      `Ontology Registry (${filteredRegistryEntities.length})`,
                      `本体实体与关系台账（${filteredRegistryEntities.length}）`,
                    )}
                  </Button>
                </div>

                {registryTab === "global"
                  ? globalTopics
                  : registryTab === "project"
                    ? projectTopics
                    : null}
                {registryTab === "global" ? (
                  <select
                    aria-label={t("Filter global memory status", "按状态筛选全局记忆")}
                    className="h-7 rounded-md border border-input bg-background px-2 text-xs text-foreground"
                    value={globalStatusFilter}
                    onChange={(e) => setGlobalStatusFilter(e.target.value as BotMemoryStatus | "")}
                  >
                    <option value="active">{t("Active", "生效中")}</option>
                    <option value="forgotten">{t("Forgotten", "已遗忘")}</option>
                    <option value="superseded">{t("Superseded", "已替代")}</option>
                    <option value="">{t("All statuses", "全部状态")}</option>
                  </select>
                ) : null}

                {registryTab === "project" ? (
                  <BotvisProjectPicker
                    projects={projects}
                    mode="multiple"
                    compact
                    suggestionsPlacement="popover"
                    selectedIds={projectFilterIds}
                    onChange={setProjectFilterIds}
                    ariaLabel={t("Filter by project", "按项目筛选")}
                    placeholder={t("Filter by project...", "输入关键词筛选项目...")}
                    className="min-w-48 max-w-72"
                  />
                ) : null}
              </div>

              {/* Tab 1: Global Shared Memories */}
              {registryTab === "global" ? (
                filteredGlobalMemories.length === 0 ? (
                  <div className="flex flex-col items-center gap-2 py-10 text-center text-muted-foreground">
                    <GlobeIcon className="size-5" />
                    <p>
                      {t(
                        "No global shared memories yet. Add one to share rules or preferences across all Bots.",
                        "暂无全局共享记忆。点击「新建全局记忆」即可在全部 Bot 间共享规范与偏好。",
                      )}
                    </p>
                  </div>
                ) : (
                  <div className="space-y-2">
                    {filteredGlobalMemories.map((entry) => renderMemoryCard(entry))}
                  </div>
                )
              ) : null}

              {/* Tab 2: Cross-Bot Project Shared Memories */}
              {registryTab === "project" ? (
                sharedProjectMemories.length === 0 ? (
                  <div className="flex flex-col items-center gap-2 py-10 text-center text-muted-foreground">
                    <BrainIcon className="size-5" />
                    <p>
                      {t(
                        "No cross-Bot project memories found for this filter.",
                        "当前筛选条件下暂无跨 Bot 项目共享记忆。",
                      )}
                    </p>
                  </div>
                ) : (
                  <div className="space-y-2">
                    {sharedProjectMemories.map((entry) => renderMemoryCard(entry))}
                  </div>
                )
              ) : null}

              {/* Tab 3: Ontology Entities & Relations Table */}
              {registryTab === "ontology" ? (
                <div className="space-y-4">
                  <div className="space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="font-semibold text-foreground">
                        {t("Entities", "本体实体列表")} ({filteredRegistryEntities.length})
                      </span>
                      <span className="inline-flex items-center gap-1 text-[11px] text-muted-foreground">
                        <SearchIcon className="size-3" />
                        {t("Click a row to inspect details", "点击任意行打开右侧检查器")}
                      </span>
                    </div>
                    <div className="overflow-x-auto rounded-lg border border-border">
                      <table className="w-full border-collapse text-left text-xs">
                        <thead className="bg-muted/40 text-[11px] text-muted-foreground">
                          <tr>
                            <th className="px-3 py-2 font-medium">{t("Name", "名称")}</th>
                            <th className="px-3 py-2 font-medium">{t("Kind", "类型")}</th>
                            <th className="px-3 py-2 font-medium">{t("Origin", "来源")}</th>
                            <th className="px-3 py-2 font-medium">{t("Summary", "说明")}</th>
                            <th className="px-3 py-2 text-right font-medium">
                              {t("Actions", "操作")}
                            </th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-border bg-background">
                          {filteredRegistryEntities.map((entity) => (
                            <tr
                              key={entity.id}
                              className={
                                selectedEntityId === entity.id
                                  ? "bg-accent/50"
                                  : "hover:bg-accent/30"
                              }
                            >
                              <td className="px-3 py-2 font-medium text-foreground">
                                <button
                                  type="button"
                                  className="cursor-pointer hover:underline"
                                  onClick={() => handleSelectEntity(entity.id)}
                                >
                                  {entity.name}
                                </button>
                              </td>
                              <td className="px-3 py-2">
                                <Badge size="sm" variant="info">
                                  {kindLabel(entity.kind)}
                                </Badge>
                              </td>
                              <td className="px-3 py-2">
                                <Badge size="sm" variant="outline">
                                  {originLabel(entity.origin)}
                                </Badge>
                              </td>
                              <td className="max-w-xs truncate px-3 py-2 text-muted-foreground">
                                {entity.summary || "-"}
                              </td>
                              <td className="px-3 py-2 text-right">
                                <div className="inline-flex items-center gap-1">
                                  <Button
                                    size="xs"
                                    variant="ghost"
                                    onClick={() => handleSelectEntity(entity.id)}
                                  >
                                    {t("Inspect", "查看")}
                                  </Button>
                                  <Button
                                    size="icon-xs"
                                    variant="ghost-destructive"
                                    aria-label={t("Delete entity", "删除实体")}
                                    disabled={busyKey !== null}
                                    onClick={() => void handleDeleteEntity(entity.id)}
                                  >
                                    <Trash2Icon className="size-3" />
                                  </Button>
                                </div>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>

                  <div className="space-y-2">
                    <div className="font-semibold text-foreground">
                      {t("Relations", "本体关系列表")} ({filteredRegistryRelations.length})
                    </div>
                    <div className="overflow-x-auto rounded-lg border border-border">
                      <table className="w-full border-collapse text-left text-xs">
                        <thead className="bg-muted/40 text-[11px] text-muted-foreground">
                          <tr>
                            <th className="px-3 py-2 font-medium">{t("Source", "源实体")}</th>
                            <th className="px-3 py-2 font-medium">{t("Relation", "关系")}</th>
                            <th className="px-3 py-2 font-medium">{t("Target", "目标实体")}</th>
                            <th className="px-3 py-2 font-medium">{t("Origin", "来源")}</th>
                            <th className="px-3 py-2 text-right font-medium">
                              {t("Actions", "操作")}
                            </th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-border bg-background">
                          {filteredRegistryRelations.map((rel) => {
                            const src = entitiesById.get(rel.sourceEntityId);
                            const dst = entitiesById.get(rel.targetEntityId);
                            return (
                              <tr key={rel.id} className="hover:bg-accent/30">
                                <td className="px-3 py-2 font-medium text-foreground">
                                  <button
                                    type="button"
                                    className="cursor-pointer hover:underline"
                                    onClick={() => handleSelectEntity(rel.sourceEntityId)}
                                  >
                                    {src?.name ?? rel.sourceEntityId}
                                  </button>
                                </td>
                                <td className="px-3 py-2">
                                  <Badge size="sm" variant="secondary">
                                    {relationLabel(rel.relationType)}
                                  </Badge>
                                </td>
                                <td className="px-3 py-2 font-medium text-foreground">
                                  <button
                                    type="button"
                                    className="cursor-pointer hover:underline"
                                    onClick={() => handleSelectEntity(rel.targetEntityId)}
                                  >
                                    {dst?.name ?? rel.targetEntityId}
                                  </button>
                                </td>
                                <td className="px-3 py-2 text-muted-foreground">
                                  {originLabel(rel.origin)}
                                </td>
                                <td className="px-3 py-2 text-right">
                                  <Button
                                    size="icon-xs"
                                    variant="ghost-destructive"
                                    aria-label={t("Delete relation", "删除关系")}
                                    disabled={busyKey !== null}
                                    onClick={() => void handleDeleteRelation(rel.id)}
                                  >
                                    <Trash2Icon className="size-3" />
                                  </Button>
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  </div>
                </div>
              ) : null}
            </div>
          )}
        </div>

        {renderInspectorDrawer()}
      </div>
    </div>
  );

  if (embedded) return body;

  return (
    <BotvisShell
      section="ontology"
      title={t(BOTVIS_V02_LABELS.ontology.title[0], BOTVIS_V02_LABELS.ontology.title[1])}
      actions={
        <>
          <Button
            size="xs"
            variant="ghost"
            onClick={() => {
              void navigate({ to: "/$", params: { _splat: "botvis" } });
            }}
          >
            <ArrowLeftIcon className="size-3.5" />
            <span>{t("Back to Bots", "返回工作台")}</span>
          </Button>
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label={t("Refresh", "刷新")}
            disabled={loading}
            onClick={() => void loadWorkspace()}
          >
            <RefreshCwIcon className="size-3.5" />
          </Button>
        </>
      }
    >
      {body}
    </BotvisShell>
  );
}

export function BotvisOntologyView() {
  return <BotvisOntologyContent embedded={false} />;
}

export function BotvisOntologySettingsPage() {
  return (
    <div className="p-4 sm:p-6">
      <BotvisOntologyContent embedded />
    </div>
  );
}

export default BotvisOntologyView;
