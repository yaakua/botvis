import type { BotvisLocale } from "./i18n.ts";

export const BOTVIS_DOCS_ORIGIN = "https://botvis.dev";

export type BotvisDocsTopic =
  | "overview"
  | "quickstart"
  | "hub"
  | "inbox"
  | "portfolio"
  | "schedules"
  | "approvals"
  | "vault"
  | "asset-hub"
  | "ontology"
  | "accounts"
  | "ssh"
  | "mobile"
  | "privacy"
  | "faq";

interface DocsTopicMeta {
  readonly slug: string;
  readonly enLabel: string;
  readonly zhLabel: string;
}

const DOCS_TOPIC_META: Record<BotvisDocsTopic, DocsTopicMeta> = {
  overview: {
    slug: "overview",
    enLabel: "Botvis overview docs",
    zhLabel: "查看 Botvis 概览文档",
  },
  quickstart: {
    slug: "quickstart",
    enLabel: "Quickstart guide",
    zhLabel: "查看快速上手指南",
  },
  hub: {
    slug: "bots-and-hub",
    enLabel: "Bot Hub & cross-project dispatch docs",
    zhLabel: "查看 Bot Hub 与跨项目调度文档",
  },
  inbox: {
    slug: "schedules-and-commands",
    enLabel: "Global Inbox & automation docs",
    zhLabel: "查看全局收件箱与自动化文档",
  },
  portfolio: {
    slug: "projects-and-portfolio",
    enLabel: "Project discovery & Portfolio docs",
    zhLabel: "查看自动项目发现与 Portfolio 文档",
  },
  schedules: {
    slug: "schedules-and-commands",
    enLabel: "Bot schedules & Quick Commands docs",
    zhLabel: "查看 Bot 定时任务与快捷指令文档",
  },
  approvals: {
    slug: "security-vault-and-approvals",
    enLabel: "Risk approvals & audit trail docs",
    zhLabel: "查看风险审批与审计日志文档",
  },
  vault: {
    slug: "security-vault-and-approvals",
    enLabel: "Encrypted Secret Vault docs",
    zhLabel: "查看本地加密密钥库文档",
  },
  "asset-hub": {
    slug: "data-privacy-and-backup",
    enLabel: "Local Data Hub docs",
    zhLabel: "查看本地数据中心文档",
  },
  ontology: {
    slug: "memory-and-ontology",
    enLabel: "5-layer memory & Knowledge Ontology docs",
    zhLabel: "查看 5 层记忆与知识本体图谱文档",
  },
  accounts: {
    slug: "providers-and-handoff",
    enLabel: "Providers, quotas & handoff docs",
    zhLabel: "查看多 Provider 与账号配额文档",
  },
  ssh: {
    slug: "ssh-servers",
    enLabel: "Lightweight SSH servers docs",
    zhLabel: "查看免安装 SSH 服务器文档",
  },
  mobile: {
    slug: "mobile-and-relay",
    enLabel: "Mobile pairing & Relay docs",
    zhLabel: "查看移动端配对与 Relay 文档",
  },
  privacy: {
    slug: "data-privacy-and-backup",
    enLabel: "Local-first data & backup docs",
    zhLabel: "查看本地隐私与备份迁移文档",
  },
  faq: {
    slug: "faq-and-troubleshooting",
    enLabel: "FAQ & troubleshooting",
    zhLabel: "查看常见问题与故障排查",
  },
};

export function resolveBotvisDocsUrl(topic: BotvisDocsTopic, locale: BotvisLocale): string {
  const { slug } = DOCS_TOPIC_META[topic];
  const prefix = locale === "zh" ? "/zh-CN/docs" : "/docs";
  return `${BOTVIS_DOCS_ORIGIN}${prefix}/${slug}`;
}

export function resolveBotvisDocsLabel(topic: BotvisDocsTopic, locale: BotvisLocale): string {
  const meta = DOCS_TOPIC_META[topic];
  return locale === "zh" ? meta.zhLabel : meta.enLabel;
}
