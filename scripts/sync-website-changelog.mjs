#!/usr/bin/env node

import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

const DEFAULT_API_URL = "https://botvis.dev";
const REQUEST_TIMEOUT_MS = 20_000;

function parseArgs(argv) {
  const args = {
    file: "changelog.json",
    apiUrl: (process.env.BOTVIS_RELEASE_API_URL || DEFAULT_API_URL).trim(),
    token: (process.env.BOTVIS_RELEASE_API_TOKEN || "").trim(),
    dryRun: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = () => {
      if (i + 1 >= argv.length) throw new Error(`Missing value for ${arg}`);
      i += 1;
      return argv[i];
    };
    if (arg === "--file") args.file = next().trim();
    else if (arg.startsWith("--file=")) args.file = arg.slice("--file=".length).trim();
    else if (arg === "--api-url") args.apiUrl = next().trim();
    else if (arg.startsWith("--api-url=")) args.apiUrl = arg.slice("--api-url=".length).trim();
    else if (arg === "--token") args.token = next().trim();
    else if (arg.startsWith("--token=")) args.token = arg.slice("--token=".length).trim();
    else if (arg === "--dry-run") args.dryRun = true;
    else throw new Error(`Unknown argument: ${arg}`);
  }

  return args;
}

export async function syncWebsiteChangelog({
  payload,
  apiUrl = DEFAULT_API_URL,
  token = "",
  dryRun = false,
  fetchImpl = fetch,
}) {
  const normalizedBase = (apiUrl || DEFAULT_API_URL).replace(/\/+$/u, "");
  const endpoint = `${normalizedBase}/api/v1/changelog/sync`;
  const entries = Array.isArray(payload?.entries) ? payload.entries : [];
  if (entries.length === 0) {
    throw new Error("Changelog payload contains no entries.");
  }

  if (dryRun) {
    return { ok: true, dryRun: true, endpoint, count: entries.length };
  }

  if (!token) {
    throw new Error("Missing release API token. Provide --token or set BOTVIS_RELEASE_API_TOKEN.");
  }

  const maxAttempts = 3;
  let lastError;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      const response = await fetchImpl(endpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ entries }),
        signal: controller.signal,
      });

      const responseText = await response.text().catch(() => "");
      if (response.ok) {
        let parsed = null;
        try {
          parsed = responseText ? JSON.parse(responseText) : null;
        } catch {
          parsed = null;
        }
        return {
          ok: true,
          endpoint,
          synced: parsed?.synced ?? entries.length,
          latestVersion: parsed?.latestVersion ?? entries[0]?.version ?? null,
        };
      }

      lastError = new Error(
        `Website changelog sync failed (HTTP ${response.status} from ${endpoint}): ${responseText.slice(0, 400)}`,
      );
      const retryable = response.status === 429 || response.status >= 500;
      if (!retryable || attempt === maxAttempts) {
        throw lastError;
      }
    } catch (error) {
      lastError = error instanceof Error ? error : new Error(String(error));
      if (attempt === maxAttempts) {
        throw lastError;
      }
      if (
        lastError.message.startsWith("Website changelog sync failed (HTTP ") &&
        !/HTTP (429|5\d\d) /.test(lastError.message)
      ) {
        throw lastError;
      }
    } finally {
      clearTimeout(timer);
    }

    const delayMs = attempt * 3000;
    console.warn(
      `[sync-website-changelog] Attempt ${attempt}/${maxAttempts} failed (${lastError.message}); retrying in ${delayMs / 1000}s...`,
    );
    await new Promise((resolve) => setTimeout(resolve, delayMs));
  }

  throw lastError;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const raw = NodeFS.readFileSync(args.file, "utf8");
  const payload = JSON.parse(raw);
  const result = await syncWebsiteChangelog({
    payload,
    apiUrl: args.apiUrl,
    token: args.token,
    dryRun: args.dryRun,
  });

  if (result.dryRun) {
    console.log(`[dry-run] POST ${result.endpoint} (${result.count} entries)`);
    return;
  }
  console.log(
    `Synced ${result.synced} bilingual changelog entry(ies) (latest: v${result.latestVersion}) to ${result.endpoint}.`,
  );
}

const isEntrypoint =
  process.argv[1] && NodePath.resolve(process.argv[1]) === NodeURL.fileURLToPath(import.meta.url);

if (isEntrypoint) {
  main().catch((error) => {
    console.error(`[sync-website-changelog] Error: ${error.message}`);
    process.exit(1);
  });
}
