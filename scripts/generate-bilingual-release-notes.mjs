#!/usr/bin/env node

import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

const DEFAULT_BASE_URL = "https://api.gettoken.dev";
const DEFAULT_MODEL = "deepseek-v4.1-flash";
const DEFAULT_FALLBACK_MODEL = "gpt-6.2-sol";
const DEFAULT_MAX_ENTRIES = 50;
const REQUEST_TIMEOUT_MS = 45_000;

function printUsage() {
  console.log(`Usage: node scripts/generate-bilingual-release-notes.mjs [options]

Options:
  --version <ver>              Release version (required, e.g. 1.1.5)
  --channel latest|nightly     Release channel (default: latest)
  --release-type shell|ota     Release type (default: shell)
  --prev-tag <tag>             Previous git tag for commit range (auto-detected if omitted)
  --current-tag <tag>          Current git tag to exclude from prev-tag lookup
  --output-md <path>           Output bilingual Markdown file path (default: release-notes.md)
  --output-json <path>         Optional output path for this release's structured JSON entry
  --changelog-url <url>        Existing remote changelog.json URL to merge with
  --output-changelog <path>    Output path for merged changelog.json
  --max-entries <n>            Max entries to keep in changelog.json (default: ${DEFAULT_MAX_ENTRIES})
  --base-url <url>             OpenAI-compatible base URL (default: RELEASE_NOTES_BASE_URL or ${DEFAULT_BASE_URL})
  --api-key <key>              API key (default: RELEASE_NOTES_API_KEY)
  --model <name>               Primary model (default: RELEASE_NOTES_MODEL or ${DEFAULT_MODEL})
  --fallback-model <name>      Fallback model (default: RELEASE_NOTES_FALLBACK_MODEL or ${DEFAULT_FALLBACK_MODEL})
  -h, --help                   Show this help message
`);
}

function parseArgs(argv) {
  const args = {
    version: "",
    channel: "latest",
    releaseType: "shell",
    prevTag: "",
    currentTag: "",
    outputMd: "release-notes.md",
    outputJson: "",
    changelogUrl: "",
    outputChangelog: "",
    maxEntries: DEFAULT_MAX_ENTRIES,
    baseUrl: (process.env.RELEASE_NOTES_BASE_URL || DEFAULT_BASE_URL).trim(),
    apiKey: (process.env.RELEASE_NOTES_API_KEY || "").trim(),
    model: (process.env.RELEASE_NOTES_MODEL || DEFAULT_MODEL).trim(),
    fallbackModel: (process.env.RELEASE_NOTES_FALLBACK_MODEL || DEFAULT_FALLBACK_MODEL).trim(),
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = () => {
      if (i + 1 >= argv.length) throw new Error(`Missing value for ${arg}`);
      i += 1;
      return argv[i];
    };
    if (arg === "--version") args.version = next().trim();
    else if (arg.startsWith("--version=")) args.version = arg.slice("--version=".length).trim();
    else if (arg === "--channel") args.channel = next().trim();
    else if (arg.startsWith("--channel=")) args.channel = arg.slice("--channel=".length).trim();
    else if (arg === "--release-type") args.releaseType = next().trim();
    else if (arg.startsWith("--release-type="))
      args.releaseType = arg.slice("--release-type=".length).trim();
    else if (arg === "--prev-tag") args.prevTag = next().trim();
    else if (arg.startsWith("--prev-tag=")) args.prevTag = arg.slice("--prev-tag=".length).trim();
    else if (arg === "--current-tag") args.currentTag = next().trim();
    else if (arg.startsWith("--current-tag="))
      args.currentTag = arg.slice("--current-tag=".length).trim();
    else if (arg === "--output-md") args.outputMd = next().trim();
    else if (arg.startsWith("--output-md="))
      args.outputMd = arg.slice("--output-md=".length).trim();
    else if (arg === "--output-json") args.outputJson = next().trim();
    else if (arg.startsWith("--output-json="))
      args.outputJson = arg.slice("--output-json=".length).trim();
    else if (arg === "--changelog-url") args.changelogUrl = next().trim();
    else if (arg.startsWith("--changelog-url="))
      args.changelogUrl = arg.slice("--changelog-url=".length).trim();
    else if (arg === "--output-changelog") args.outputChangelog = next().trim();
    else if (arg.startsWith("--output-changelog="))
      args.outputChangelog = arg.slice("--output-changelog=".length).trim();
    else if (arg === "--max-entries")
      args.maxEntries = Number.parseInt(next(), 10) || DEFAULT_MAX_ENTRIES;
    else if (arg.startsWith("--max-entries="))
      args.maxEntries =
        Number.parseInt(arg.slice("--max-entries=".length), 10) || DEFAULT_MAX_ENTRIES;
    else if (arg === "--base-url") args.baseUrl = next().trim();
    else if (arg.startsWith("--base-url=")) args.baseUrl = arg.slice("--base-url=".length).trim();
    else if (arg === "--api-key") args.apiKey = next().trim();
    else if (arg.startsWith("--api-key=")) args.apiKey = arg.slice("--api-key=".length).trim();
    else if (arg === "--model") args.model = next().trim();
    else if (arg.startsWith("--model=")) args.model = arg.slice("--model=".length).trim();
    else if (arg === "--fallback-model") args.fallbackModel = next().trim();
    else if (arg.startsWith("--fallback-model="))
      args.fallbackModel = arg.slice("--fallback-model=".length).trim();
    else if (arg === "-h" || arg === "--help") {
      printUsage();
      process.exit(0);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  return args;
}

function runGit(gitArgs) {
  try {
    return NodeChildProcess.execFileSync("git", gitArgs, {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
  } catch {
    return "";
  }
}

function detectPrevTag(currentTag) {
  const tagsRaw = runGit(["tag", "--sort=-creatordate"]);
  if (!tagsRaw) return "";
  const tags = tagsRaw
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter(Boolean);
  for (const tag of tags) {
    if (currentTag && tag === currentTag) continue;
    return tag;
  }
  return "";
}

function collectCommits(prevTag) {
  const range = prevTag ? `${prevTag}..HEAD` : "HEAD";
  const gitArgs = ["log", range, "--no-merges", "--pretty=format:%h %s", "-n", "60"];
  const raw = runGit(gitArgs);
  if (!raw) return [];
  return raw
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter(Boolean);
}

function buildChatCompletionsUrl(baseUrl) {
  const trimmed = baseUrl.replace(/\/+$/u, "");
  if (trimmed.endsWith("/chat/completions")) return trimmed;
  if (trimmed.endsWith("/v1")) return `${trimmed}/chat/completions`;
  return `${trimmed}/v1/chat/completions`;
}

function extractJsonObject(text) {
  const trimmed = text.trim();
  const fenced = /```(?:json)?\s*([\s\S]*?)```/iu.exec(trimmed);
  const candidate = fenced ? fenced[1].trim() : trimmed;
  const start = candidate.indexOf("{");
  const end = candidate.lastIndexOf("}");
  if (start === -1 || end === -1 || end <= start) {
    throw new Error("Model output did not contain a JSON object");
  }
  return JSON.parse(candidate.slice(start, end + 1));
}

function sanitizeLocaleBlock(raw, fallbackSummary, fallbackItems) {
  const summary =
    typeof raw?.summary === "string" && raw.summary.trim().length > 0
      ? raw.summary.trim()
      : fallbackSummary;
  const items = Array.isArray(raw?.items)
    ? raw.items
        .map((item) => (typeof item === "string" ? item.trim().replace(/^[-*•·]\s*/u, "") : ""))
        .filter((item) => item.length > 0)
        .slice(0, 12)
    : [];
  return {
    summary,
    items: items.length > 0 ? items : fallbackItems,
  };
}

async function callModel({ url, apiKey, model, version, channel, releaseType, commits }) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

  const systemPrompt = [
    "You are a release-notes editor for Botvis, a local-first multi-agent desktop & web workspace.",
    "Given a list of git commits, write concise, user-facing bilingual release notes in both Simplified Chinese (zh) and English (en).",
    "Group related commits, drop noise like merge/format/chore-only commits unless user-visible, and keep each bullet clear and concrete (3 to 8 bullets).",
    "Return ONLY valid JSON matching this exact schema (no markdown fences, no commentary):",
    '{"zh":{"summary":"一句中文总结","items":["更新点1","更新点2"]},"en":{"summary":"One-sentence English summary","items":["Change 1","Change 2"]}}',
  ].join("\n");

  const userPrompt = [
    `Version: v${version}`,
    `Channel: ${channel}`,
    `Release type: ${releaseType}`,
    "Commits:",
    ...commits.map((line) => `- ${line}`),
  ].join("\n");

  try {
    const response = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model,
        temperature: 0.2,
        messages: [
          { role: "system", content: systemPrompt },
          { role: "user", content: userPrompt },
        ],
      }),
      signal: controller.signal,
    });

    if (!response.ok) {
      const errorText = (await response.text().catch(() => "")).slice(0, 300);
      throw new Error(`HTTP ${response.status}: ${errorText}`);
    }

    const data = await response.json();
    const content = data?.choices?.[0]?.message?.content;
    if (typeof content !== "string" || content.trim().length === 0) {
      throw new Error("Empty message content from model");
    }

    const parsed = extractJsonObject(content);
    if (!parsed || typeof parsed !== "object" || !parsed.zh || !parsed.en) {
      throw new Error("Missing zh/en blocks in JSON response");
    }

    return parsed;
  } finally {
    clearTimeout(timer);
  }
}

function buildFallbackNotes(version, commits) {
  const cleaned = commits
    .map((line) => line.replace(/^[0-9a-f]{6,12}\s+/iu, "").trim())
    .filter(Boolean)
    .slice(0, 12);
  const enItems =
    cleaned.length > 0 ? cleaned : [`Routine improvements and stability updates for v${version}.`];
  const zhItems = cleaned.length > 0 ? cleaned : [`v${version} 常规功能优化与稳定性修复。`];
  return {
    zh: {
      summary: `Botvis v${version} 更新`,
      items: zhItems,
    },
    en: {
      summary: `Botvis v${version} release`,
      items: enItems,
    },
  };
}

function renderBilingualMarkdown({ version, prevTag, zh, en }) {
  const lines = [`## Botvis v${version}`, ""];
  lines.push("### 更新说明（中文）", "");
  if (zh.summary) {
    lines.push(zh.summary, "");
  }
  for (const item of zh.items) {
    lines.push(`- ${item}`);
  }
  lines.push("", "### Release Notes (English)", "");
  if (en.summary) {
    lines.push(en.summary, "");
  }
  for (const item of en.items) {
    lines.push(`- ${item}`);
  }
  if (prevTag) {
    lines.push("", `> Changes since \`${prevTag}\``);
  }
  lines.push("");
  return lines.join("\n");
}

async function fetchExistingChangelog(url) {
  if (!url) return [];
  try {
    const response = await fetch(url, { headers: { Accept: "application/json" } });
    if (!response.ok) return [];
    const payload = await response.json();
    if (Array.isArray(payload?.entries)) return payload.entries;
    if (Array.isArray(payload)) return payload;
    return [];
  } catch (error) {
    console.warn(`Could not fetch existing changelog from ${url}: ${error.message}`);
    return [];
  }
}

function writeFileEnsuringDir(filePath, content) {
  NodeFS.mkdirSync(NodePath.dirname(NodePath.resolve(filePath)), { recursive: true });
  NodeFS.writeFileSync(filePath, content, "utf8");
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const version = args.version.replace(/^[vV]/u, "");
  if (!version) {
    throw new Error("--version is required");
  }

  const prevTag = args.prevTag || detectPrevTag(args.currentTag);
  const commits = collectCommits(prevTag);
  const fallback = buildFallbackNotes(version, commits);

  let generated = null;
  let usedModel = "fallback-git-log";

  if (args.apiKey && commits.length > 0) {
    const url = buildChatCompletionsUrl(args.baseUrl);
    const modelsToTry = [args.model, args.fallbackModel].filter(
      (model, index, list) => model && list.indexOf(model) === index,
    );

    for (const model of modelsToTry) {
      try {
        console.error(`[release-notes] Generating bilingual notes with ${model}...`);
        generated = await callModel({
          url,
          apiKey: args.apiKey,
          model,
          version,
          channel: args.channel,
          releaseType: args.releaseType,
          commits,
        });
        usedModel = model;
        console.error(`[release-notes] Generated bilingual notes via ${model}`);
        break;
      } catch (error) {
        console.warn(`[release-notes] Model ${model} failed: ${error.message}`);
      }
    }
  } else if (!args.apiKey) {
    console.warn("[release-notes] RELEASE_NOTES_API_KEY not set; using git log fallback.");
  }

  const zh = sanitizeLocaleBlock(generated?.zh, fallback.zh.summary, fallback.zh.items);
  const en = sanitizeLocaleBlock(generated?.en, fallback.en.summary, fallback.en.items);
  const releasedAt = new Date().toISOString();

  const entry = {
    version,
    channel: args.channel === "nightly" ? "nightly" : "latest",
    releaseType: args.releaseType === "ota" ? "ota" : "shell",
    releasedAt,
    zh,
    en,
  };

  const markdown = renderBilingualMarkdown({ version, prevTag, zh, en });
  writeFileEnsuringDir(args.outputMd, markdown);
  console.error(`[release-notes] Wrote ${args.outputMd} (source: ${usedModel})`);

  if (args.outputJson) {
    writeFileEnsuringDir(args.outputJson, `${JSON.stringify(entry, null, 2)}\n`);
    console.error(`[release-notes] Wrote ${args.outputJson}`);
  }

  if (args.outputChangelog) {
    const existing = await fetchExistingChangelog(args.changelogUrl);
    const deduped = existing.filter(
      (item) => item && typeof item === "object" && item.version !== entry.version,
    );
    const merged = {
      schemaVersion: 1,
      updatedAt: releasedAt,
      entries: [entry, ...deduped].slice(0, Math.max(1, args.maxEntries)),
    };
    writeFileEnsuringDir(args.outputChangelog, `${JSON.stringify(merged, null, 2)}\n`);
    console.error(
      `[release-notes] Wrote ${args.outputChangelog} (${merged.entries.length} entries)`,
    );
  }
}

main().catch((error) => {
  console.error(`[release-notes] Fatal error: ${error.message}`);
  process.exit(1);
});
