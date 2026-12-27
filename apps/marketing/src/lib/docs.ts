import { getCollection, type CollectionEntry } from "astro:content";
import { SITE_URL } from "./blog";

export type DocEntry = CollectionEntry<"docs">;
export type DocLocale = "en" | "zh-CN";
export type DocSection =
  | "getting-started"
  | "core-concepts"
  | "workflows"
  | "mobile-remote"
  | "security"
  | "reference";

export const DOC_LOCALES: readonly DocLocale[] = ["en", "zh-CN"];
export const DEFAULT_DOC_LOCALE: DocLocale = "en";

export const SECTION_ORDER: readonly DocSection[] = [
  "getting-started",
  "core-concepts",
  "workflows",
  "mobile-remote",
  "security",
  "reference",
];

export const DOC_UI: Record<
  DocLocale,
  {
    siteTitle: string;
    indexTitle: string;
    indexDescription: string;
    eyebrow: string;
    heroLead: string;
    searchPlaceholder: string;
    searchEmpty: string;
    onThisPage: string;
    previous: string;
    next: string;
    updatedLabel: string;
    allDocs: string;
    menuToggle: string;
    switchLangLabel: string;
    sections: Record<DocSection, { title: string; blurb: string }>;
  }
> = {
  en: {
    siteTitle: "Botvis Docs",
    indexTitle: "Botvis Documentation · User Guide & Control Plane Help",
    indexDescription:
      "Learn how to install Botvis, orchestrate Bots across dozens of repositories, manage 5-layer memory and Secret Vault, and connect mobile over Relay.",
    eyebrow: "Documentation",
    heroLead:
      "Everything you need to run a local-first, Bot-first multi-agent control plane across your entire project portfolio.",
    searchPlaceholder: "Search docs… (Press /)",
    searchEmpty: "No matching guides found.",
    onThisPage: "On this page",
    previous: "Previous",
    next: "Next",
    updatedLabel: "Updated",
    allDocs: "Docs",
    menuToggle: "Navigation",
    switchLangLabel: "简体中文",
    sections: {
      "getting-started": {
        title: "Getting Started",
        blurb: "Core Bot-first philosophy, installation, and your first 5-minute workflow.",
      },
      "core-concepts": {
        title: "Core Concepts",
        blurb: "Bots, 3-level project discovery, 5-layer memory, and the Knowledge Ontology Graph.",
      },
      workflows: {
        title: "Workflows & Automation",
        blurb:
          "Multi-provider handoffs, account quotas, Bot schedules, and no-install SSH servers.",
      },
      "mobile-remote": {
        title: "Mobile & Remote",
        blurb: "Zero-inbound-port Relay pairing, remote approvals, and headless server access.",
      },
      security: {
        title: "Security & Privacy",
        blurb: "Encrypted local Secret Vault, risk approvals, audit logs, and local-first backups.",
      },
      reference: {
        title: "Reference & FAQ",
        blurb: "Common questions and quick troubleshooting across desktop, mobile, and providers.",
      },
    },
  },
  "zh-CN": {
    siteTitle: "Botvis 帮助文档",
    indexTitle: "Botvis 帮助文档 · 多智能体项目控制面使用指南",
    indexDescription:
      "系统学习如何安装配置 Botvis、使用 Bot Hub 跨项目调度、管理 5 层记忆与加密密钥库，以及通过 Relay 连接手机端远程审批。",
    eyebrow: "使用文档",
    heroLead:
      "面向多项目开发者的本地优先、Bot 优先控制面完整指南：从 5 分钟上手到跨仓库编排、安全治理与移动端远程协作。",
    searchPlaceholder: "搜索文档…（按 / 聚焦）",
    searchEmpty: "未找到匹配的帮助文档。",
    onThisPage: "本页目录",
    previous: "上一篇",
    next: "下一篇",
    updatedLabel: "更新于",
    allDocs: "帮助文档",
    menuToggle: "文档目录",
    switchLangLabel: "English",
    sections: {
      "getting-started": {
        title: "快速开始",
        blurb: "理解 Bot-first 核心理念、下载安装，并在 5 分钟内跑通首个跨项目任务。",
      },
      "core-concepts": {
        title: "核心概念",
        blurb: "Bot Hub、3 层自动项目发现、5 层隔离记忆与知识本体图谱。",
      },
      workflows: {
        title: "高频场景与自动化",
        blurb: "多 Provider 接力、多账号配额切换、Bot 定时任务与免安装 SSH 服务器。",
      },
      "mobile-remote": {
        title: "移动端与远程协作",
        blurb: "零入站端口 Relay 配对、手机端随时审批与无头服务器模式。",
      },
      security: {
        title: "安全、密钥与数据",
        blurb: "本地加密 Secret Vault、高危操作审批门禁、审计日志与备份迁移。",
      },
      reference: {
        title: "参考与故障排查",
        blurb: "覆盖 Provider 检测、配额切换、手机配对与版本更新的高频问题解答。",
      },
    },
  },
};

export interface ParsedDoc {
  entry: DocEntry;
  locale: DocLocale;
  slug: string;
}

export function parseDocEntry(entry: DocEntry): ParsedDoc | null {
  const normalized = entry.id.replace(/\.mdx?$/i, "");
  const slash = normalized.indexOf("/");
  if (slash === -1) return null;
  const rawLocale = normalized.slice(0, slash).toLowerCase();
  const slug = normalized.slice(slash + 1);
  if (rawLocale === "en") return { entry, locale: "en", slug };
  if (rawLocale === "zh-cn") return { entry, locale: "zh-CN", slug };
  return null;
}

export function docsIndexPath(locale: DocLocale): string {
  return locale === DEFAULT_DOC_LOCALE ? "/docs" : `/${locale}/docs`;
}

export function docPath(locale: DocLocale, slug: string): string {
  return `${docsIndexPath(locale)}/${slug}`;
}

export function otherLocale(locale: DocLocale): DocLocale {
  return locale === "en" ? "zh-CN" : "en";
}

export function getIndexAlternates(): Array<{ hrefLang: string; href: string }> {
  return [
    { hrefLang: "en", href: new URL(docsIndexPath("en"), SITE_URL).href },
    { hrefLang: "zh-CN", href: new URL(docsIndexPath("zh-CN"), SITE_URL).href },
    { hrefLang: "x-default", href: new URL(docsIndexPath(DEFAULT_DOC_LOCALE), SITE_URL).href },
  ];
}

export function getDocAlternates(slug: string): Array<{ hrefLang: string; href: string }> {
  return [
    { hrefLang: "en", href: new URL(docPath("en", slug), SITE_URL).href },
    { hrefLang: "zh-CN", href: new URL(docPath("zh-CN", slug), SITE_URL).href },
    { hrefLang: "x-default", href: new URL(docPath(DEFAULT_DOC_LOCALE, slug), SITE_URL).href },
  ];
}

export async function getAllDocs(): Promise<ParsedDoc[]> {
  const entries = await getCollection("docs", (entry) => import.meta.env.DEV || !entry.data.draft);
  const parsed: ParsedDoc[] = [];
  for (const entry of entries) {
    const item = parseDocEntry(entry);
    if (item) parsed.push(item);
  }
  return parsed.sort(
    (a, b) => a.entry.data.order - b.entry.data.order || a.slug.localeCompare(b.slug),
  );
}

export async function getPublishedDocs(): Promise<ParsedDoc[]> {
  return (await getAllDocs()).filter((doc) => !doc.entry.data.draft);
}

export async function getDocsByLocale(locale: DocLocale): Promise<ParsedDoc[]> {
  return (await getAllDocs()).filter((doc) => doc.locale === locale);
}

export interface DocSectionGroup {
  section: DocSection;
  title: string;
  blurb: string;
  docs: ParsedDoc[];
}

export function groupDocsBySection(locale: DocLocale, docs: ParsedDoc[]): DocSectionGroup[] {
  const ui = DOC_UI[locale];
  return SECTION_ORDER.map((section) => ({
    section,
    title: ui.sections[section].title,
    blurb: ui.sections[section].blurb,
    docs: docs.filter((d) => d.entry.data.section === section),
  })).filter((group) => group.docs.length > 0);
}

export function formatDocDate(locale: DocLocale, date: Date): string {
  return new Intl.DateTimeFormat(locale === "zh-CN" ? "zh-CN" : "en-US", {
    year: "numeric",
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  }).format(date);
}
