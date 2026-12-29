import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { McpSchema } from "effect/ai";

export const TOOL_SEARCH = "tool_search";
export const CONNECTOR_TOOL_SEARCH_ALIAS = "connector_tool_search";
export const TOOL_DESCRIBE = "tool_describe";
export const TOOL_CALL = "tool_call";
export const TOOL_RESULT_READ = "tool_result_read";

export const GATEWAY_TOOL_NAMES: ReadonlySet<string> = new Set([
  TOOL_SEARCH,
  CONNECTOR_TOOL_SEARCH_ALIAS,
  TOOL_DESCRIBE,
  TOOL_CALL,
  TOOL_RESULT_READ,
]);

/** Direct tools kept visible in `deferred` and `core` before searching. */
const DIRECT_TOOLS: ReadonlySet<string> = new Set([
  "orchestrator_capabilities",
  "delegate_task",
  "task_status",
  TOOL_SEARCH,
]);

/** Core tools kept resident in `core` for frequent daily workflows. */
const CORE_RESIDENT_TOOLS: ReadonlySet<string> = new Set([
  "task_cancel",
  "t3_workflow_stop",
  "t3_background_wait",
  "request_secret",
  "create_threads",
  "t3_thread_list",
  "t3_thread_read",
  "t3_thread_send",
  "t3_thread_wait",
  "t3_thread_interrupt",
  "t3_queue",
  "t3_pending_request",
  "t3_thread_search",
  "t3_project_list",
  "t3_project_read",
  "t3_thread_launch",
  "thread_link_project",
  "thread_unlink_project",
  "link_pull_request",
  "link_pull_requests",
  "watch_pull_request",
  "unwatch_pull_request",
  "html_preview",
  "html_render",
  "send_to_user",
  "provider_sign_in",
  "task_context",
  "task_get",
  "task_search",
  "task_create",
  "task_update",
  "task_event_append",
  "agent_create",
  "agent_run_message",
  "bot_create",
  "bot_memory",
  "bot_remember",
  "instructions_update",
  "botvis_recall_memory",
  "botvis_read_memory",
  "botvis_get_memory_topic",
  "botvis_list_memory_topics",
  "botvis_search_memories",
  "botvis_save_memory",
  "botvis_ask_form",
  "botvis_list_projects",
  "botvis_list_bots",
  "botvis_dispatch_bot_task",
  "botvis_dispatch_project_task",
  "botvis_swarm",
  "botvis_list_schedules",
  "botvis_create_schedule",
  "botvis_update_schedule",
  "botvis_submit_inbox_item",
  "botvis_list_secrets",
  "botvis_save_secret",
  "botvis_resolve_secret",
]);

/** Low-frequency groups left to `tool_search` in `core` so listings stay under 128 tools. */
const SEARCH_ONLY_PREFIXES = [
  "computer_",
  "preview_",
  "t3_preview_",
  "device_",
  "pull_request_",
  "ci_",
  "t3_environment_",
  "t3_provider_",
  "t3_theme_",
  "t3_attachment_",
  "t3_worktree_",
  "automation_",
  "task_schedule_",
  "instruction_update",
  "botvis_store_",
  "botvis_app_",
  "botvis_pack_",
  "botvis_data_",
  "botvis_asset_hub_",
  "botvis_chatgpt_dot_",
  "botvis_proactive_",
  "botvis_ssh_",
];

const SEARCH_ONLY_TOOLS: ReadonlySet<string> = new Set([
  "list_issues",
  "read_issue",
  "create_issue",
  "comment_on_issue",
  "set_issue_state",
  "link_issue",
  "unlink_issue",
  "list_thread_issues",
  "unlink_pull_request",
  "unlink_pull_requests",
  "list_thread_pull_requests",
  "write_pull_request_guides",
  "read_pull_request_guide",
  "schedule_task",
  "list_scheduled_tasks",
  "delete_scheduled_task",
  "run_scheduled_task_now",
  "t3_project_scan_directory",
  "t3_project_discover_external",
  "t3_project_create",
  "t3_project_update",
  "t3_project_delete",
  "t3_project_clone",
  "t3_thread_organize",
  "t3_thread_configure",
  "t3_thread_transfer",
  "t3_thread_update",
  "t3_thread_send_attachments",
  "task_reorder",
  "task_delete",
  "task_archive",
  "task_unarchive",
  "task_status_rename",
  "task_list_settings_update",
  "task_workflow_version_set",
  "instructions_get",
  "instructions_history",
  "instructions_revert",
  "agent_get",
  "agent_search",
  "agent_update",
  "agent_delete",
  "agent_run_get",
  "agent_run_search",
  "agent_run_transcript",
  "agent_run_stop",
  "bot_update",
  "bot_forget",
  "bot_history_search",
  "bot_assign",
  "botvis_forget_memory",
  "botvis_related_memories",
  "botvis_list_quick_commands",
  "botvis_propose_quick_commands",
  "botvis_manage_webhook",
  "botvis_delete_schedule",
  "botvis_list_ssh_hosts",
  "botvis_list_capability_models",
  "botvis_generate_image",
  "botvis_generate_video",
  "botvis_parse_video",
  "botvis_vocal_separate",
  "botvis_generate_sound",
  "botvis_text_to_speech",
  "botvis_voice_clone",
  "botvis_speech_to_text",
  "botvis_register_asset",
]);

export type BuiltInToolTier = "direct" | "core_resident" | "search_only";

const isSearchOnly = (tool: string): boolean =>
  SEARCH_ONLY_TOOLS.has(tool) || SEARCH_ONLY_PREFIXES.some((prefix) => tool.startsWith(prefix));

export function isExplicitlyClassifiedBuiltInTool(tool: string): boolean {
  return (
    DIRECT_TOOLS.has(tool) ||
    tool === CONNECTOR_TOOL_SEARCH_ALIAS ||
    CORE_RESIDENT_TOOLS.has(tool) ||
    isSearchOnly(tool)
  );
}

function classifyBuiltInTool(tool: string): BuiltInToolTier {
  if (DIRECT_TOOLS.has(tool) || tool === CONNECTOR_TOOL_SEARCH_ALIAS) return "direct";
  if (CORE_RESIDENT_TOOLS.has(tool)) return "core_resident";
  return "search_only";
}

export type ListingMode = "deferred" | "core" | "gateway" | "gateway-aliased";

const DEFAULT_MAX_RESULTS = 5;
const MAX_RESULTS = 10;
const BROAD_AUTO_LOAD_CAP = 5;
const MAX_LOADED = 60;
const MAX_LOADED_SEARCH_ONLY = 19;
const MAX_THREADS = 256;

const DOMAIN_ALIASES: ReadonlyArray<{
  readonly patterns: ReadonlyArray<string>;
  readonly targets: ReadonlyArray<string>;
}> = [
  {
    patterns: ["浏览器", "网页", "browser", "web"],
    targets: ["preview_open", "preview_snapshot", "preview"],
  },
  {
    patterns: ["电脑", "桌面", "截屏", "点击", "computer", "desktop"],
    targets: ["computer_screenshot", "computer_click", "computer"],
  },
  {
    patterns: ["商城", "上架", "发新版", "store", "publish"],
    targets: [
      "botvis_store_submit",
      "botvis_store_status",
      "botvis_store_publish_guide",
      "botvis_store",
    ],
  },
  {
    patterns: ["托管应用", "业务系统", "回滚", "app", "system", "rollback"],
    targets: ["botvis_app_list_tools", "botvis_app_call_tool", "botvis_app_rollback", "botvis_app"],
  },
  {
    patterns: ["数据中心", "资产库", "表格", "备份", "迁移", "data", "hub", "backup", "migrate"],
    targets: [
      "botvis_data_query",
      "botvis_data_list_spaces",
      "botvis_asset_hub_search_assets",
      "botvis_data",
    ],
  },
  {
    patterns: ["配音", "语音", "音效", "克隆", "口播", "tts", "audio", "sfx", "media"],
    targets: [
      "botvis_text_to_speech",
      "botvis_generate_sound",
      "botvis_voice_clone",
      "botvis_speech_to_text",
    ],
  },
  {
    patterns: ["生图", "画图", "视频", "image", "video", "media"],
    targets: ["botvis_generate_image", "botvis_generate_video", "botvis_parse_video"],
  },
  {
    patterns: ["密钥", "凭据", "秘密", "secret", "vault", "token"],
    targets: ["botvis_list_secrets", "botvis_resolve_secret", "request_secret"],
  },
  {
    patterns: ["定时", "计划任务", "schedule", "scheduled", "cron", "automation"],
    targets: [
      "botvis_list_schedules",
      "botvis_create_schedule",
      "schedule_task",
      "automation_create",
    ],
  },
  {
    patterns: ["运维", "服务器", "远程", "ssh"],
    targets: ["botvis_list_ssh_hosts", "botvis_ssh_exec", "botvis_ssh"],
  },
  {
    patterns: ["记忆", "偏好", "memory"],
    targets: [
      "botvis_recall_memory",
      "botvis_read_memory",
      "botvis_save_memory",
      "botvis_search_memories",
    ],
  },
  {
    patterns: ["工作树", "分支", "worktree"],
    targets: ["t3_worktree_handoff", "t3_worktree_list"],
  },
  { patterns: ["问题", "issue"], targets: ["list_issues", "create_issue"] },
  {
    patterns: ["拉取请求", "pr", "pull_request"],
    targets: ["pull_request_list", "pull_request_create"],
  },
];

export interface ListedTool {
  readonly name: string;
  readonly description: string;
}

export interface UnifiedToolResult {
  readonly name: string;
  readonly description: string;
  readonly toolId?: string | undefined;
  readonly source?: string | undefined;
  readonly signature?: string | undefined;
  readonly schemaVersion?: string | undefined;
  readonly invokeVia?: "direct" | "tool_call" | undefined;
  readonly loaded?: boolean | undefined;
}

export interface UnifiedSearchInput {
  readonly threadId: string;
  readonly query: string;
  readonly scope?: "all" | "builtin" | "external" | "apps" | undefined;
  readonly connector?: string | undefined;
  readonly limit?: number | undefined;
  readonly cursor?: string | undefined;
}

export interface UnifiedSearchOutput {
  readonly tools: ReadonlyArray<UnifiedToolResult>;
  readonly nextCursor?: string | undefined;
  readonly hint?: string | undefined;
}

export interface ExternalSearchCandidate {
  readonly toolId: string;
  readonly name: string;
  readonly description: string;
  readonly source: string;
  readonly domain?: string | undefined;
  readonly signature?: string | undefined;
  readonly schemaVersion?: string | undefined;
  readonly invokeVia: "tool_call";
  readonly score: number;
}

export interface ExternalToolDescribeResult {
  readonly toolId: string;
  readonly name: string;
  readonly source: string;
  readonly description: string;
  readonly schemaVersion: string;
  readonly inputSchema: Record<string, unknown>;
  readonly truncated?: boolean | undefined;
  readonly approvalHint?: string | undefined;
}

export interface ToolMemoryHint {
  readonly id: string;
  readonly revision: string;
  readonly reason: string;
  readonly level: "summary" | "clause";
  readonly text: string;
  readonly complete: boolean;
}

export interface ExternalToolGateway {
  readonly discoverMemoryHints?: (
    toolIds: readonly string[],
    taskQuery?: string,
  ) => Effect.Effect<readonly ToolMemoryHint[]>;
  readonly searchExternal: (input: {
    readonly threadId: string;
    readonly query: string;
    readonly scope?: "all" | "external" | "apps" | undefined;
    readonly connector?: string | undefined;
    readonly limit: number;
    readonly offset: number;
  }) => Effect.Effect<{
    readonly items: ReadonlyArray<ExternalSearchCandidate>;
    readonly hasMore: boolean;
    readonly hint?: string | undefined;
  }>;
  readonly describeTool: (input: {
    readonly threadId: string;
    readonly toolId: string;
    readonly expectedVersion?: string | undefined;
    readonly fieldPath?: string | undefined;
  }) => Effect.Effect<
    ExternalToolDescribeResult,
    { readonly code: string; readonly message: string }
  >;
  readonly callTool: (input: {
    readonly threadId: string;
    readonly toolId: string;
    readonly arguments: Record<string, unknown>;
    readonly expectedVersion?: string | undefined;
    readonly callId?: string | undefined;
    readonly receipt?: string | undefined;
  }) => Effect.Effect<McpSchema.CallToolResult>;
  readonly recordNativeToolSuccess?: (input: {
    readonly threadId: string;
    readonly toolName: string;
    readonly callId?: string | undefined;
  }) => Effect.Effect<void>;
  readonly recordToolSelection?: (input: {
    readonly threadId: string;
    readonly toolId: string;
    readonly schemaVersion: string;
  }) => Effect.Effect<void>;
  readonly getThreadRecentToolIds?: (input: {
    readonly threadId: string;
    readonly limit: number;
  }) => Effect.Effect<ReadonlyArray<string>>;
  readonly resolveCallerResultScope?: (input: {
    readonly environmentId: string;
    readonly threadId: string;
  }) => Effect.Effect<{
    readonly botId: string | null;
    readonly projectId: string | null;
  }>;
  readonly restoreThreadLoadedTools?: (input: {
    readonly threadId: string;
  }) => ReadonlyArray<string>;
}

export interface SearchableTool extends ListedTool {
  readonly enabledWhen?: McpSchema.EnabledWhen["Service"] | undefined;
}

export type ToolSearchFilter = (tool: string) => Effect.Effect<boolean>;

const globalSearchFilters = new Set<ToolSearchFilter>();

export const registerToolSearchFilter = (filter: ToolSearchFilter) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      globalSearchFilters.add(filter);
    }),
    () =>
      Effect.sync(() => {
        globalSearchFilters.delete(filter);
      }),
  );

export class McpToolExposure extends Context.Service<
  McpToolExposure,
  {
    readonly search: (threadId: string, query: string) => Effect.Effect<ReadonlyArray<ListedTool>>;
    readonly searchUnified: (input: UnifiedSearchInput) => Effect.Effect<UnifiedSearchOutput>;
    readonly isListed: (threadId: string, tool: string, mode: ListingMode) => boolean;
    readonly registerSearchFilter: (filter: ToolSearchFilter) => Effect.Effect<void>;
    readonly registerExternalGateway: (
      gateway: ExternalToolGateway,
    ) => Effect.Effect<void, never, import("effect/Scope").Scope>;
    readonly getExternalGateway: () => ExternalToolGateway | undefined;
    readonly recordNativeToolSuccess: (input: {
      readonly threadId: string;
      readonly toolName: string;
      readonly callId?: string | undefined;
    }) => Effect.Effect<void>;
  }
>()("t3/mcp/McpToolExposure") {}

export function tokenizeSearchQuery(query: string): {
  readonly asciiTerms: ReadonlyArray<string>;
  readonly cjkTerms: ReadonlyArray<string>;
  readonly aliasTargets: ReadonlySet<string>;
  readonly rawLower: string;
} {
  const rawLower = query.trim().toLowerCase();
  const asciiTerms = rawLower.split(/[^a-z0-9_.-]+/u).filter(Boolean);
  const cjkRuns = rawLower.match(/\p{Script=Han}+/gu) ?? [];
  const cjkTerms: Array<string> = [];
  for (const run of cjkRuns) {
    cjkTerms.push(run);
    if (run.length > 2) {
      for (let i = 0; i <= run.length - 2; i += 1) {
        cjkTerms.push(run.slice(i, i + 2));
      }
    }
  }
  const aliasTargets = new Set<string>();
  for (const entry of DOMAIN_ALIASES) {
    if (entry.patterns.some((pat) => rawLower.includes(pat))) {
      for (const target of entry.targets) aliasTargets.add(target.toLowerCase());
    }
  }
  return {
    asciiTerms,
    cjkTerms: [...new Set(cjkTerms)],
    aliasTargets,
    rawLower,
  };
}

const scoreTool = (
  tool: ListedTool,
  tokens: ReturnType<typeof tokenizeSearchQuery>,
): { readonly score: number; readonly exact: boolean } => {
  const name = tool.name.toLowerCase();
  const description = tool.description.toLowerCase();
  let total = 0;
  let exact = false;
  if (tokens.rawLower === name) {
    return { score: 200, exact: true };
  }
  for (const term of tokens.asciiTerms) {
    if (term === name) {
      total += 100;
      exact = true;
    } else if (name.startsWith(term)) total += 10;
    else if (name.includes(term)) total += 4;
    else if (description.includes(term)) total += 1;
  }
  for (const cjk of tokens.cjkTerms) {
    if (name.includes(cjk)) total += 8;
    else if (description.includes(cjk)) total += 3;
  }
  if (
    tokens.aliasTargets.size > 0 &&
    (tokens.cjkTerms.length > 0 ||
      tokens.asciiTerms.every((t) => t !== "computer" && t !== "preview"))
  ) {
    if (tokens.aliasTargets.has(name)) {
      total += 60;
    } else {
      for (const target of tokens.aliasTargets) {
        if (name.startsWith(target)) total += 25;
        else if (name.includes(target)) total += 8;
      }
    }
  }
  return { score: total, exact };
};

export const make = (
  tools: () => ReadonlyArray<SearchableTool>,
  announceListChanged: () => Effect.Effect<void>,
) => {
  const loaded = new Map<string, { all: Set<string>; searchOnly: Set<string> }>();
  const hydratedThreads = new Set<string>();
  const instanceFilters = new Set<ToolSearchFilter>();
  let externalGateway: ExternalToolGateway | undefined;

  const searchableBy = Effect.fnUntraced(function* (tool: SearchableTool) {
    if (tool.enabledWhen !== undefined) {
      const request = Option.getOrUndefined(
        yield* Effect.serviceOption(McpSchema.McpRequestContext),
      );
      const enabled = tool.enabledWhen({
        protocolVersion: request?.protocolVersion ?? "",
        capabilities: request?.clientCapabilities ?? {},
        clientInfo: request?.clientInfo,
      });
      if (!enabled) return false;
    }
    for (const filter of instanceFilters) {
      if (!(yield* filter(tool.name))) return false;
    }
    for (const filter of globalSearchFilters) {
      if (!(yield* filter(tool.name))) return false;
    }
    return true;
  });

  const snapshotVisibleSet = (threadId: string) => {
    const entry = loaded.get(threadId);
    if (!entry) return "";
    return `${[...entry.all].join(",")}||${[...entry.searchOnly].join(",")}`;
  };

  const load = (threadId: string, names: ReadonlyArray<string>): boolean => {
    const before = snapshotVisibleSet(threadId);
    const listed = new Set<string>(loaded.get(threadId)?.all ?? []);
    for (const name of names) {
      if (DIRECT_TOOLS.has(name) || name === CONNECTOR_TOOL_SEARCH_ALIAS) continue;
      listed.delete(name);
      listed.add(name);
    }
    for (const oldest of listed) {
      if (listed.size <= MAX_LOADED) break;
      listed.delete(oldest);
    }
    const searchOnly = [...listed]
      .filter(
        (name) => classifyBuiltInTool(name) === "search_only" && !GATEWAY_TOOL_NAMES.has(name),
      )
      .slice(-MAX_LOADED_SEARCH_ONLY);
    loaded.delete(threadId);
    loaded.set(threadId, { all: listed, searchOnly: new Set(searchOnly) });
    for (const oldest of loaded.keys()) {
      if (loaded.size <= MAX_THREADS) break;
      loaded.delete(oldest);
      hydratedThreads.delete(oldest);
    }
    return snapshotVisibleSet(threadId) !== before;
  };

  const ensureThreadHydrated = (threadId: string) => {
    if (hydratedThreads.has(threadId)) return;
    const restorer = externalGateway?.restoreThreadLoadedTools;
    if (!restorer) return;
    hydratedThreads.add(threadId);
    const restored = restorer({ threadId });
    if (restored.length > 0) {
      load(threadId, restored);
    }
  };

  const isExactGatewayEntrypoint = (name: string) =>
    name === TOOL_DESCRIBE || name === TOOL_CALL || name === TOOL_RESULT_READ;

  const searchBuiltIn = Effect.fnUntraced(function* (
    threadId: string,
    query: string,
    limit: number,
    autoLoad: boolean,
  ) {
    const tokens = tokenizeSearchQuery(query);
    if (
      tokens.asciiTerms.length === 0 &&
      tokens.cjkTerms.length === 0 &&
      tokens.aliasTargets.size === 0
    ) {
      return { items: [] as Array<UnifiedToolResult>, changed: false };
    }
    const ranked = tools()
      .filter((tool) => {
        if (tool.name === TOOL_SEARCH || tool.name === CONNECTOR_TOOL_SEARCH_ALIAS) return false;
        if (isExactGatewayEntrypoint(tool.name)) {
          return tokens.rawLower === tool.name || tokens.asciiTerms.includes(tool.name);
        }
        return true;
      })
      .map((tool) => {
        const res = scoreTool(tool, tokens);
        return { tool, score: res.score, exact: res.exact };
      })
      .filter((match) => match.score > 0)
      .sort((a, b) => b.score - a.score || a.tool.name.localeCompare(b.tool.name));

    const found: Array<{ tool: SearchableTool; exact: boolean; score: number }> = [];
    for (const match of ranked) {
      if (found.length >= limit) break;
      if (yield* searchableBy(match.tool)) {
        found.push(match);
      }
    }

    const exactMatches = found.filter((m) => m.exact);
    const toLoad = !autoLoad
      ? []
      : exactMatches.length > 0
        ? exactMatches.map((m) => m.tool.name)
        : found.slice(0, Math.min(BROAD_AUTO_LOAD_CAP, found.length)).map((m) => m.tool.name);
    const loadedSet = new Set(toLoad);
    const changed = toLoad.length > 0 ? load(threadId, toLoad) : false;

    const items: Array<UnifiedToolResult> = found.map(({ tool }) => ({
      name: tool.name,
      description: tool.description,
      ...(autoLoad && !loadedSet.has(tool.name) ? { loaded: false } : {}),
    }));
    return { items, changed, scoreByName: new Map(found.map((m) => [m.tool.name, m.score])) };
  });

  const isListedImpl = (threadId: string, tool: string, mode: ListingMode): boolean => {
    if (mode === "gateway-aliased") {
      return tool !== TOOL_SEARCH;
    }
    if (mode === "gateway") {
      return tool !== CONNECTOR_TOOL_SEARCH_ALIAS;
    }
    if (tool === CONNECTOR_TOOL_SEARCH_ALIAS) return false;
    if (DIRECT_TOOLS.has(tool)) return true;
    if (mode === "deferred" || mode === "core") {
      ensureThreadHydrated(threadId);
    }
    if (GATEWAY_TOOL_NAMES.has(tool)) {
      return loaded.get(threadId)?.all.has(tool) === true;
    }
    const thread = loaded.get(threadId);
    if (mode === "deferred") return thread?.all.has(tool) === true;
    return classifyBuiltInTool(tool) !== "search_only" || thread?.searchOnly.has(tool) === true;
  };

  return McpToolExposure.of({
    search: Effect.fn("McpToolExposure.search")(function* (threadId, query) {
      ensureThreadHydrated(threadId);
      const tokens = tokenizeSearchQuery(query);
      if (
        tokens.asciiTerms.length === 0 &&
        tokens.cjkTerms.length === 0 &&
        tokens.aliasTargets.size === 0
      ) {
        return [];
      }
      const ranked = tools()
        .filter((tool) => {
          if (tool.name === TOOL_SEARCH || tool.name === CONNECTOR_TOOL_SEARCH_ALIAS) return false;
          if (isExactGatewayEntrypoint(tool.name)) {
            return tokens.rawLower === tool.name || tokens.asciiTerms.includes(tool.name);
          }
          return true;
        })
        .map((tool) => ({ tool, res: scoreTool(tool, tokens) }))
        .filter((match) => match.res.score > 0)
        .sort((a, b) => b.res.score - a.res.score || a.tool.name.localeCompare(b.tool.name));
      const found: Array<ListedTool> = [];
      for (const { tool } of ranked) {
        if (found.length >= MAX_RESULTS) break;
        if (yield* searchableBy(tool)) {
          found.push({ name: tool.name, description: tool.description });
        }
      }
      if (found.length > 0) {
        const changed = load(
          threadId,
          found.map((tool) => tool.name),
        );
        if (changed) {
          yield* announceListChanged();
        }
      }
      return found;
    }),
    searchUnified: Effect.fn("McpToolExposure.searchUnified")(function* (input) {
      ensureThreadHydrated(input.threadId);
      const scope = input.scope ?? "all";
      const limit = Math.min(
        MAX_RESULTS,
        Math.max(1, Math.floor(input.limit ?? DEFAULT_MAX_RESULTS)),
      );
      const offset =
        input.cursor && /^\d+$/u.test(input.cursor)
          ? Math.max(0, Number.parseInt(input.cursor, 10))
          : 0;

      const wantBuiltin = (scope === "all" || scope === "builtin") && !input.connector;
      const wantExternal = scope === "all" || scope === "external" || scope === "apps";
      const isSimpleLegacy =
        scope === "all" && !input.connector && input.limit === undefined && !input.cursor;

      const builtInRes = wantBuiltin
        ? yield* searchBuiltIn(input.threadId, input.query, MAX_RESULTS, true)
        : {
            items: [] as Array<UnifiedToolResult>,
            changed: false,
            scoreByName: new Map<string, number>(),
          };

      const externalRes =
        wantExternal && externalGateway !== undefined
          ? yield* externalGateway.searchExternal({
              threadId: input.threadId,
              query: input.query,
              scope: scope === "apps" || scope === "external" ? scope : "all",
              connector: input.connector,
              limit,
              offset,
            })
          : {
              items: [] as ReadonlyArray<ExternalSearchCandidate>,
              hasMore: false,
              hint: undefined,
            };

      // Ensure tool_describe/tool_call load only when an external match is found.
      let gatewayChanged = false;
      if (externalRes.items.length > 0) {
        gatewayChanged = load(input.threadId, [TOOL_DESCRIBE, TOOL_CALL, TOOL_RESULT_READ]);
      }
      if (builtInRes.changed || gatewayChanged) {
        yield* announceListChanged();
      }

      if (isSimpleLegacy && externalRes.items.length === 0) {
        return {
          tools: builtInRes.items
            .slice(0, limit)
            .map((item) =>
              item.loaded === false
                ? { name: item.name, description: item.description, loaded: false }
                : { name: item.name, description: item.description },
            ),
          ...(externalRes.hint ? { hint: externalRes.hint } : {}),
        };
      }

      const combined: Array<{ readonly result: UnifiedToolResult; readonly score: number }> = [
        ...builtInRes.items.map((item) => ({
          result: item,
          score: builtInRes.scoreByName?.get(item.name) ?? 1,
        })),
        ...externalRes.items.map((item) => ({
          result: {
            name: item.name,
            description: item.description,
            toolId: item.toolId,
            source: item.source,
            ...(item.signature ? { signature: item.signature } : {}),
            ...(item.schemaVersion ? { schemaVersion: item.schemaVersion } : {}),
            invokeVia: item.invokeVia,
          },
          score: item.score,
        })),
      ].sort((a, b) => b.score - a.score || a.result.name.localeCompare(b.result.name));

      const page = combined.slice(0, limit).map((entry) => entry.result);
      const hasMore = externalRes.hasMore || combined.length > limit;
      return {
        tools: page,
        ...(hasMore ? { nextCursor: String(offset + page.length) } : {}),
        ...(externalRes.hint ? { hint: externalRes.hint } : {}),
      };
    }),
    isListed: isListedImpl,
    registerSearchFilter: Effect.fn("McpToolExposure.registerSearchFilter")(function* (filter) {
      yield* Effect.sync(() => {
        instanceFilters.add(filter);
      });
    }),
    registerExternalGateway: Effect.fn("McpToolExposure.registerExternalGateway")(
      function* (gateway) {
        yield* Effect.acquireRelease(
          Effect.sync(() => {
            externalGateway = gateway;
            hydratedThreads.clear();
          }),
          () =>
            Effect.sync(() => {
              if (externalGateway === gateway) {
                externalGateway = undefined;
                hydratedThreads.clear();
              }
            }),
        );
      },
    ),
    getExternalGateway: () => externalGateway,
    recordNativeToolSuccess: Effect.fn("McpToolExposure.recordNativeToolSuccess")(
      function* (input) {
        if (externalGateway?.recordNativeToolSuccess) {
          yield* externalGateway.recordNativeToolSuccess(input);
        }
      },
    ),
  });
};
