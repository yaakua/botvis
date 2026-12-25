import type { McpSchema } from "effect/ai";

export interface ToolMeasurement {
  readonly count: number;
  readonly names: ReadonlyArray<string>;
  readonly utf8Bytes: number;
  readonly byPrefixBytes: Readonly<Record<string, number>>;
}

export interface SyntheticExternalTool {
  readonly connectorId: string;
  readonly connectorName: string;
  readonly domain: string;
  readonly upstreamName: string;
  readonly description: string;
  readonly inputSchema: Readonly<Record<string, unknown>>;
}

export interface DynamicBudgetInput {
  readonly adapterLimit: number;
  readonly hostAllowance: number;
  readonly knownExternalDirectCount: number;
  readonly fixedVisibleCount: number;
  readonly modeIncrementalCap: number;
  readonly directEntrypointCount?: number;
}

export interface DynamicBudgetResult {
  readonly availableIncremental: number;
  readonly actualLoadCap: number;
  readonly fixedTotal: number;
  readonly overflowBy: number;
  readonly compatible: boolean;
  readonly reason?: "fixed_exceeds_limit" | "direct_exceeds_limit";
}

const DOMAIN_TEMPLATES = [
  {
    prefix: "pah",
    domain: "social_content",
    connectorLabel: "PAH 内容运营",
    verbs: ["validate_content_draft", "get_project_playbook", "list_content_packages"],
    zhHints: ["校验发布前文案", "读取项目内容手册", "查询内容包列表"],
  },
  {
    prefix: "feishu",
    domain: "docs_collab",
    connectorLabel: "飞书多维表格",
    verbs: ["sync_records", "create_document", "list_tables"],
    zhHints: ["同步飞书多维表格记录", "创建飞书云文档", "列出多维表格"],
  },
  {
    prefix: "tikhub",
    domain: "social_content",
    connectorLabel: "TikHub 社媒检索",
    verbs: ["search_notes", "fetch_video_detail", "list_comments"],
    zhHints: ["搜索小红书笔记", "抓取短视频详情", "读取视频评论列表"],
  },
  {
    prefix: "plausible",
    domain: "data_analytics",
    connectorLabel: "Plausible 站点分析",
    verbs: ["get_site_stats", "audit_onpage_seo", "get_search_performance"],
    zhHints: ["查询站点流量统计", "检查页面 SEO 问题", "查询搜索表现"],
  },
] as const;

export function measureAdvertisedTools(
  tools: ReadonlyArray<Pick<McpSchema.Tool, "name" | "description" | "inputSchema">>,
): ToolMeasurement {
  const sorted = [...tools].sort((a, b) => a.name.localeCompare(b.name));
  const byPrefixBytes: Record<string, number> = {};
  for (const tool of sorted) {
    const prefix = tool.name.includes("_")
      ? `${tool.name.slice(0, tool.name.indexOf("_") + 1)}*`
      : tool.name;
    byPrefixBytes[prefix] =
      (byPrefixBytes[prefix] ?? 0) + Buffer.byteLength(JSON.stringify(tool), "utf8");
  }
  return {
    count: sorted.length,
    names: sorted.map((tool) => tool.name),
    utf8Bytes: Buffer.byteLength(JSON.stringify(sorted), "utf8"),
    byPrefixBytes,
  };
}

export function generateSyntheticExternalCatalog(
  connectorCount: number,
  toolsPerConnector = 10,
): ReadonlyArray<SyntheticExternalTool> {
  const result: Array<SyntheticExternalTool> = [];
  for (let c = 0; c < connectorCount; c += 1) {
    const tpl = DOMAIN_TEMPLATES[c % DOMAIN_TEMPLATES.length]!;
    const suffix = String(c).padStart(4, "0");
    const connectorId = `conn_syn_${tpl.prefix}_${suffix}`;
    const connectorName = `${tpl.prefix}-${suffix}`;
    for (let t = 0; t < toolsPerConnector; t += 1) {
      const verb = tpl.verbs[t % tpl.verbs.length]!;
      const zh = tpl.zhHints[t % tpl.zhHints.length]!;
      const upstreamName = `${verb}_${t}`;
      const longTail =
        t === 0
          ? " Includes extended nested filter options, pagination cursor metadata, locale-aware formatting, and structured audit attributes for realistic schema sizing."
          : "";
      result.push({
        connectorId,
        connectorName,
        domain: tpl.domain,
        upstreamName,
        description: `[${tpl.connectorLabel}] ${zh} (${connectorName} #${t}).${longTail}`,
        inputSchema: {
          type: "object",
          properties: {
            project_id: { type: "string", description: "Target project identifier" },
            platform: { type: "string", enum: ["xiaohongshu", "douyin", "youtube", "tiktok"] },
            filters: {
              type: "object",
              properties: {
                dateRange: {
                  type: "object",
                  properties: {
                    from: { type: "string" },
                    to: { type: "string" },
                  },
                  required: ["from"],
                },
                tags: { type: "array", items: { type: "string" } },
                includeDrafts: { type: "boolean" },
              },
            },
            limit: { type: "integer", description: "Maximum number of records" },
          },
          required: ["project_id", "platform"],
        },
      });
    }
  }
  return result;
}

export function computeDynamicAdapterBudget(input: DynamicBudgetInput): DynamicBudgetResult {
  const fixedTotal = input.hostAllowance + input.knownExternalDirectCount + input.fixedVisibleCount;
  const availableIncremental = Math.max(0, input.adapterLimit - fixedTotal);
  const actualLoadCap = Math.min(input.modeIncrementalCap, availableIncremental);
  const overflowBy = Math.max(0, fixedTotal - input.adapterLimit);
  const directFloor =
    input.hostAllowance + input.knownExternalDirectCount + (input.directEntrypointCount ?? 0);
  if (directFloor > input.adapterLimit) {
    return {
      availableIncremental: 0,
      actualLoadCap: 0,
      fixedTotal,
      overflowBy,
      compatible: false,
      reason: "direct_exceeds_limit",
    };
  }
  if (overflowBy > 0) {
    return {
      availableIncremental,
      actualLoadCap,
      fixedTotal,
      overflowBy,
      compatible: false,
      reason: "fixed_exceeds_limit",
    };
  }
  return {
    availableIncremental,
    actualLoadCap,
    fixedTotal,
    overflowBy: 0,
    compatible: true,
  };
}
