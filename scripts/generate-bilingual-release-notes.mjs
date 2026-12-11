#!/usr/bin/env node

import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

const DEFAULT_BASE_URL = "https://api.gettoken.dev";
const DEFAULT_MODEL = "deepseek-v4.1-flash";
const DEFAULT_FALLBACK_MODEL = "gpt-6.2-sol";
const DEFAULT_MAX_ENTRIES = 50;
const REQUEST_TIMEOUT_MS = 45_000;
const DEFAULT_MAX_DIFF_STAT_CHARS = 3_000;
const DEFAULT_MAX_DIFF_EXCERPT_CHARS = 12_000;
const DEFAULT_MAX_DIFF_FILES = 20;

const IGNORED_DIFF_FILE_PATTERNS = [
  /(?:^|\/)(?:pnpm-lock\.yaml|package-lock\.json|yarn\.lock|go\.sum|Podfile\.lock)$/i,
  /\.lock$/i,
  /(?:^|\/)__snapshots__\//,
  /(?:^|\/)fixtures\//,
  /(?:\.test|\.spec)\.[cm]?[jt]sx?$/i,
  /_test\.go$/i,
  /\.(?:png|jpe?g|gif|webp|ico|svg|icns|ttf|otf|woff2?|mp4|mov|pdf|zip|dmg|exe|apk)$/i,
  /(?:^|\/)i18n\/translations\/[^/]+\.json$/i,
  /^(?:apps\/server|apps\/web|packages\/contracts)\/package\.json$/,
  /^apps\/mobile\/app\.config\.ts$/,
];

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

function runGit(gitArgs, { maxBuffer = 8 * 1024 * 1024 } = {}) {
  try {
    return NodeChildProcess.execFileSync("git", gitArgs, {
      encoding: "utf8",
      maxBuffer,
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
  } catch {
    return "";
  }
}

export function isReleaseChoreCommit(commitLine) {
  const subject = commitLine.replace(/^[0-9a-f]{6,12}\s+/iu, "").trim();
  return /^(?:chore(?:\(release\))?:|release:)\s*(?:(?:prepare|release|bump)\s+)?(?:botvis\s+)?v?\d+\.\d+\.\d+/iu.test(
    subject,
  );
}

export function shouldIgnoreDiffFile(filePath) {
  const normalized = filePath.replace(/\\/gu, "/").trim();
  if (!normalized) return true;
  return IGNORED_DIFF_FILE_PATTERNS.some((pattern) => pattern.test(normalized));
}

export function parseNumstatSortedFiles(numstatOutput) {
  if (!numstatOutput) return [];
  const entries = [];
  for (const rawLine of numstatOutput.split(/\r?\n/u)) {
    const line = rawLine.trim();
    if (!line) continue;
    const parts = line.split("\t");
    if (parts.length < 3) continue;
    const added = Number.parseInt(parts[0], 10);
    const deleted = Number.parseInt(parts[1], 10);
    const filePath = parts.slice(2).join("\t").trim();
    if (!filePath || shouldIgnoreDiffFile(filePath)) continue;
    const churn = (Number.isFinite(added) ? added : 0) + (Number.isFinite(deleted) ? deleted : 0);
    entries.push({ filePath, churn });
  }
  entries.sort((a, b) => b.churn - a.churn || a.filePath.localeCompare(b.filePath));
  return entries.map((entry) => entry.filePath);
}

function truncateText(text, maxChars) {
  if (!text || text.length <= maxChars) return text;
  const slice = text.slice(0, maxChars);
  const lastNewline = slice.lastIndexOf("\n");
  const cleanCut = lastNewline > maxChars * 0.7 ? slice.slice(0, lastNewline) : slice;
  return `${cleanCut}\n... (truncated)`;
}

function collectDiffContext(
  prevTag,
  {
    maxStatChars = DEFAULT_MAX_DIFF_STAT_CHARS,
    maxDiffChars = DEFAULT_MAX_DIFF_EXCERPT_CHARS,
    maxFiles = DEFAULT_MAX_DIFF_FILES,
  } = {},
) {
  const range = prevTag ? `${prevTag}..HEAD` : "HEAD~1..HEAD";
  const rawStat = runGit(["diff", "--stat=120", range]);
  const diffStat = truncateText(rawStat, maxStatChars);

  const rawNumstat = runGit(["diff", "--numstat", range]);
  const rankedFiles = parseNumstatSortedFiles(rawNumstat);
  const selectedFiles = rankedFiles.slice(0, maxFiles);

  let diffExcerpt = "";
  if (selectedFiles.length > 0) {
    const rawDiff = runGit(["diff", "-U1", "--no-color", range, "--", ...selectedFiles]);
    diffExcerpt = truncateText(rawDiff, maxDiffChars);
  }

  return {
    diffStat,
    diffExcerpt,
    changedFiles: rankedFiles,
  };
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

export function buildReleaseNotesPrompt({
  version,
  channel,
  releaseType,
  commits,
  diffStat = "",
  diffExcerpt = "",
}) {
  const meaningfulCommits = commits.filter((line) => !isReleaseChoreCommit(line));
  const systemPrompt = [
    "You are a release-notes editor for Botvis, a local-first multi-agent desktop & web workspace.",
    "Write concise, concrete, user-facing bilingual release notes in both Simplified Chinese (zh) and English (en).",
    "Use both the git commits AND the actual changed files / code diff excerpt to understand what really changed in the product.",
    "If the commit list only contains generic release-prep commits (e.g. `chore(release): prepare Botvis vX.Y.Z`), ignore the release-prep wording and derive the real user-facing features, UI updates, and bug fixes directly from the changed files and code diff.",
    "Group related changes, drop pure build/format/test/version-bump noise, and output 2 to 6 concrete bullets (do NOT pad with filler to hit a target count).",
    "STRICTLY FORBIDDEN filler bullets (never output these or variations of them): version number bumped / in-app version synced, release channel config updated, routine maintenance / no breaking changes / smooth upgrade.",
    "Return ONLY valid JSON matching this exact schema (no markdown fences, no commentary):",
    '{"zh":{"summary":"一句中文总结","items":["具体更新点1","具体更新点2"]},"en":{"summary":"One-sentence English summary","items":["Concrete change 1","Concrete change 2"]}}',
  ].join("\n");

  const userLines = [`Version: v${version}`, `Channel: ${channel}`, `Release type: ${releaseType}`];

  if (meaningfulCommits.length > 0) {
    userLines.push("Commits:", ...meaningfulCommits.map((line) => `- ${line}`));
  } else if (commits.length > 0) {
    userLines.push(
      "Commits (release-prep only; inspect changed files and code diff below for real changes):",
      ...commits.map((line) => `- ${line}`),
    );
  }

  if (diffStat) {
    userLines.push("", "Changed files (git diff --stat):", diffStat);
  }

  if (diffExcerpt) {
    userLines.push("", "Code diff excerpt:", diffExcerpt);
  }

  return {
    systemPrompt,
    userPrompt: userLines.join("\n"),
  };
}

async function callModel({
  url,
  apiKey,
  model,
  version,
  channel,
  releaseType,
  commits,
  diffStat,
  diffExcerpt,
}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  const { systemPrompt, userPrompt } = buildReleaseNotesPrompt({
    version,
    channel,
    releaseType,
    commits,
    diffStat,
    diffExcerpt,
  });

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

export function buildFallbackNotes(version, commits, changedFiles = []) {
  const cleaned = commits
    .filter((line) => !isReleaseChoreCommit(line))
    .map((line) => line.replace(/^[0-9a-f]{6,12}\s+/iu, "").trim())
    .filter(Boolean)
    .slice(0, 12);

  if (cleaned.length > 0) {
    return {
      zh: {
        summary: `Botvis v${version} 更新`,
        items: cleaned,
      },
      en: {
        summary: `Botvis v${version} release`,
        items: cleaned,
      },
    };
  }

  const topAreas = [
    ...new Set(
      changedFiles
        .map((file) => {
          const parts = file.split("/");
          return parts.length >= 2 ? `${parts[0]}/${parts[1]}` : file;
        })
        .filter(Boolean),
    ),
  ].slice(0, 6);

  const enItems =
    topAreas.length > 0
      ? [`Updated ${topAreas.join(", ")}.`]
      : [`Bug fixes and stability improvements for v${version}.`];
  const zhItems =
    topAreas.length > 0
      ? [`更新模块：${topAreas.join("、")}。`]
      : [`v${version} 功能优化与稳定性修复。`];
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
  const diffContext = collectDiffContext(prevTag);
  const fallback = buildFallbackNotes(version, commits, diffContext.changedFiles);

  let generated = null;
  let usedModel = "fallback-git-log";

  if (args.apiKey && (commits.length > 0 || diffContext.diffStat.length > 0)) {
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
          diffStat: diffContext.diffStat,
          diffExcerpt: diffContext.diffExcerpt,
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

const isEntrypoint =
  process.argv[1] && NodePath.resolve(process.argv[1]) === NodeURL.fileURLToPath(import.meta.url);

if (isEntrypoint) {
  main().catch((error) => {
    console.error(`[release-notes] Fatal error: ${error.message}`);
    process.exit(1);
  });
}
