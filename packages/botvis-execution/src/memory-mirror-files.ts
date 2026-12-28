// @effect-diagnostics nodeBuiltinImport:off
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";
import type { ExternalDataDirLayout } from "./data-dir.ts";

// Check each component below the configured home, including dangling links.
export function memoryPathKind(home: string, path: string) {
  const relative = NodePath.relative(home, path);
  if (NodePath.isAbsolute(relative) || relative.split(NodePath.sep).includes("..")) return "unsafe";
  let current = home;
  for (const part of ["", ...relative.split(NodePath.sep)]) {
    if (part) current = NodePath.join(current, part);
    const stat = NodeFS.lstatSync(current, { throwIfNoEntry: false });
    if (!stat) return "missing";
    if (stat.isDirectory()) continue;
    if (current === path && stat.isFile() && stat.nlink === 1) return "file";
    return "unsafe";
  }
  return "directory";
}

export function writeMemoryFile(path: string, bytes: string | Buffer, backup = false) {
  const dir = NodePath.dirname(path);
  NodeFS.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmp = NodePath.join(dir, NodeCrypto.randomUUID() + ".tmp");
  try {
    NodeFS.writeFileSync(tmp, bytes, { mode: 0o600, flag: "wx", flush: backup });
    NodeFS.renameSync(tmp, path);
  } finally {
    NodeFS.rmSync(tmp, { force: true });
  }
}

function digest(data: Buffer) {
  return NodeCrypto.createHash("sha256").update(data).digest("hex");
}

function parseMemoryJson(text: string) {
  const value: unknown = JSON.parse(text);
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("Invalid memory detail.");
  // Older mirrors omitted optional fields that SQLite now supplies on read.
  return {
    ownerId: "local",
    category: "fact",
    recallMode: "auto",
    status: "active",
    topics: [],
    linkedEntityIds: [],
    sourceBotId: null,
    conversationId: null,
    supersedesMemoryId: null,
    ...value,
  };
}

function inspect(layout: ExternalDataDirLayout, path: string, expected: string | null) {
  const kind = memoryPathKind(layout.dataDir, path);
  if (kind === "missing") return { state: expected === null ? "absent" : "missing" } as const;
  if (kind !== "file") return { state: "unsafe" } as const;
  const bytes = NodeFS.readFileSync(path);
  if (expected === null) return { state: "inactive", bytes } as const;
  if (bytes.equals(Buffer.from(expected))) return { state: "unchanged", bytes } as const;
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    const same = path.endsWith(".json")
      ? NodeUtil.isDeepStrictEqual(parseMemoryJson(text), parseMemoryJson(expected))
      : text.replaceAll("\r\n", "\n") === expected.replaceAll("\r\n", "\n");
    return { state: same ? "unchanged" : "divergent", bytes } as const;
  } catch {
    return { state: "malformed", bytes } as const;
  }
}

export type MemoryDetail = readonly [path: string, expected: string | null];

export function inspectMemoryFiles(
  layout: ExternalDataDirLayout,
  details: Iterable<MemoryDetail>,
  blocked: (path: string) => boolean,
) {
  const report = {
    unchanged: 0,
    missing: 0,
    inactive: 0,
    divergent: 0,
    malformed: 0,
    orphaned: 0,
    unsafe: 0,
    errors: 0,
  };
  const known = new Set<string>();
  for (const [path, expected] of details) {
    known.add(path);
    if (blocked(path)) {
      report.unsafe++;
      continue;
    }
    try {
      const { state } = inspect(layout, path, expected);
      if (state !== "absent") report[state]++;
    } catch {
      report.errors++;
    }
  }
  const walk = (dir: string) => {
    try {
      const kind = memoryPathKind(layout.dataDir, dir);
      if (kind === "missing") return;
      if (kind !== "directory") {
        report.unsafe++;
        return;
      }
      for (const entry of NodeFS.readdirSync(dir, { withFileTypes: true })) {
        const path = NodePath.join(dir, entry.name);
        if (known.has(path)) continue;
        if (entry.isDirectory()) walk(path);
        else if (!entry.isFile()) report.unsafe++;
        else if (
          /\.(json|md)$/.test(entry.name) &&
          !["TOPICS.md", "TOPIC.md", "CORE.md"].includes(entry.name)
        )
          report.orphaned++;
      }
    } catch {
      report.errors++;
    }
  };
  walk(layout.memoriesAssetsDir);
  return report;
}

export class MemoryMirrorFiles {
  // Only bytes observed during this binding can be replaced by a normal DB event.
  private readonly previous = new Map<string, string>();

  private readonly layout: ExternalDataDirLayout;

  constructor(layout: ExternalDataDirLayout) {
    this.layout = layout;
  }

  private preserve(path: string, bytes: Buffer, hash: string) {
    const relative = NodePath.relative(this.layout.memoriesAssetsDir, path);
    const copy = NodePath.join(this.layout.backupsDir, "memory-mirror", hash, relative);
    const kind = memoryPathKind(this.layout.dataDir, copy);
    if (kind === "missing") writeMemoryFile(copy, bytes, true);
    else if (kind !== "file" || !NodeFS.readFileSync(copy).equals(bytes))
      throw new Error("Cannot verify the existing memory backup.");
  }

  sync(details: readonly MemoryDetail[]) {
    const pending = [];
    let preserved = 0;
    for (const [path, expected] of details) {
      const file = inspect(this.layout, path, expected);
      if (file.state === "unsafe") throw new Error("Unsafe memory mirror path.");
      if (file.state === "absent") {
        this.previous.delete(path);
        continue;
      }
      if (file.bytes) {
        const hash = digest(file.bytes);
        if (file.state === "unchanged") {
          this.previous.set(path, hash);
          continue;
        }
        if (this.previous.get(path) !== hash) {
          this.preserve(path, file.bytes, hash);
          preserved++;
        }
      }
      pending.push({ path, expected, original: file.bytes });
    }
    for (const { path, expected, original } of pending) {
      const kind = memoryPathKind(this.layout.dataDir, path);
      if (
        original
          ? kind !== "file" || !NodeFS.readFileSync(path).equals(original)
          : kind !== "missing"
      )
        throw new Error("Memory mirror changed during reconciliation.");
      if (expected === null) {
        NodeFS.unlinkSync(path);
        this.previous.delete(path);
      } else {
        const bytes = Buffer.from(expected);
        writeMemoryFile(path, bytes);
        this.previous.set(path, digest(bytes));
      }
    }
    return preserved;
  }
}
