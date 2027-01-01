// @effect-diagnostics nodeBuiltinImport:off - Directory streams, non-following opens and inode checks are the workspace boundary.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeCrypto from "node:crypto";

import * as Schema from "effect/Schema";

export class WorkspaceError extends Schema.TaggedError<
  WorkspaceError,
  { readonly brand: unique symbol }
>()("WorkspaceError", {
  message: Schema.String,
}) {
  static makeMessage(message: string) {
    return new WorkspaceError({ message });
  }
}

export const isWorkspaceError = Schema.is(WorkspaceError);

const credential =
  /(?:password|passwd|secret|token|authorization|api[_-]?key|access[_-]?key|private[_-]?key)["']?\s*[:=]|Bearer\s+\S+|:\/\/[^\s/:]+:[^\s/]+@|(?:gh[pousr]_|github_pat_|sk-|AKIA)[A-Za-z0-9_-]{16,}/i;

export function redact(text: string) {
  let privateKey = false;
  return text.replace(/[^\n]+/g, (line) => {
    if (/-----BEGIN [A-Z0-9 ]{0,40}PRIVATE KEY-----/i.test(line)) privateKey = true;
    if (privateKey) {
      if (/-----END [A-Z0-9 ]{0,40}PRIVATE KEY-----/i.test(line)) privateKey = false;
      return "[private key removed]";
    }
    return credential.test(line) ? "[credential removed]" : line;
  });
}

export const outputLimit = 64 * 1024;
export const fileLimit = 256 * 1024;

const reserved = /^(?:con|prn|aux|nul|conin\$|conout\$|(?:com|lpt)[0-9¹²³])(?: *\.|$)/i;
const sensitive =
  /^(?:node_modules|id_(?:rsa|dsa|ecdsa|ed25519)|(?:.*[-_.])?(?:secrets?|credentials?|passwords?|tokens?|private[-_]?key|api[-_]?key|keystore|service[-_]?account|env))(?:[._-]|$)|^auth\.json$|\.(?:pem|pfx|p12|key|jks|kdbx|sqlite3?|db)$/i;

function allowed(part: string) {
  return (
    part.length > 0 &&
    part.length <= 255 &&
    (!part.startsWith(".") || [".github", ".gitignore", ".editorconfig"].includes(part)) &&
    !/[<>:"/\\|?*\x00-\x1f\x7f]|[ .]$|~\d/i.test(part) &&
    !reserved.test(part) &&
    !sensitive.test(part)
  );
}

export function relativePath(value: unknown) {
  if (typeof value === "string" && value.length <= 1024 && value.isWellFormed()) {
    const parts = value.replaceAll("\\", "/").replace(/^\.\//, "").split("/");
    if (parts.length <= 40 && parts.every(allowed)) return parts.join("/");
  }
  throw WorkspaceError.makeMessage("Expected an accessible workspace-relative path.");
}

const denied = () =>
  WorkspaceError.makeMessage("Path unavailable or not a regular workspace file.");

async function inspect(path: string) {
  const stat = await NodeFSP.lstat(path);
  if (
    stat.isSymbolicLink() ||
    (!stat.isDirectory() && (!stat.isFile() || stat.nlink !== 1)) ||
    (await NodeFSP.realpath(path)) !== path
  )
    throw denied();
  return stat;
}

async function resolve(root: string, relative: string, createParents = false) {
  let path = root;
  const parts = relative.split("/");
  for (const part of parts.slice(0, -1)) {
    path = NodePath.join(path, part);
    if (createParents) {
      await NodeFSP.mkdir(path).catch((cause: NodeJS.ErrnoException) => {
        if (cause.code !== "EEXIST") throw cause;
      });
    }
    if (!(await inspect(path)).isDirectory()) throw denied();
  }
  return NodePath.join(root, relative);
}

async function read(path: string, limit: number) {
  const stat = await inspect(path);
  if (!stat.isFile()) throw denied();
  if (stat.size > limit) throw WorkspaceError.makeMessage("File exceeds the size limit.");
  const handle = await NodeFSP.open(
    path,
    NodeFSP.constants.O_RDONLY |
      (NodeFSP.constants.O_NOFOLLOW ?? 0) |
      (NodeFSP.constants.O_NONBLOCK ?? 0),
  );
  try {
    const opened = await handle.stat();
    if (opened.dev !== stat.dev || opened.ino !== stat.ino || opened.nlink !== 1) throw denied();
    const bytes = Buffer.alloc(stat.size + 1);
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    if (offset !== stat.size || bytes.subarray(0, offset).includes(0)) throw denied();
    return {
      text: new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
        bytes.subarray(0, offset),
      ),
      stat,
    };
  } finally {
    await handle.close();
  }
}

export async function readFiles(root: string, paths: unknown, signal: AbortSignal) {
  if (!Array.isArray(paths) || !paths.length || paths.length > 16)
    throw WorkspaceError.makeMessage("Provide 1 to 16 paths.");
  const names = paths.map(relativePath);
  const files: string[] = [];
  let remaining = outputLimit;
  for (const name of names) {
    signal.throwIfAborted();
    const header = "=== " + name + " ===\n";
    remaining -= Buffer.byteLength(header) + 1;
    const { text, stat } = await read(await resolve(root, name), remaining);
    remaining -= stat.size;
    files.push(header + text);
  }
  return files.join("\n");
}

export async function scan(
  root: string,
  path: unknown,
  query: string | undefined,
  signal: AbortSignal,
) {
  const base = path === undefined || path === "." ? "" : relativePath(path);
  const start = base ? await resolve(root, base) : root;
  const dirs: string[] = [];
  const lines: string[] = [];
  let remaining = outputLimit - 40;
  let entries = 10_000;
  let budget = 8 * 1024 * 1024;
  let files = 1500;
  function add(line: string) {
    remaining -= Buffer.byteLength(line) + 1;
    if (remaining < 0 || lines.length >= 500) return false;
    lines.push(line);
    return true;
  }
  async function visit(name: string) {
    if (query === undefined) return add(name);
    if (--files < 0 || budget <= 0) return false;
    const file = await read(NodePath.join(root, name), fileLimit).catch(() => undefined);
    if (!file) return true;
    budget -= file.stat.size;
    let number = 0;
    for (const line of redact(file.text).split("\n")) {
      number++;
      const at = line.indexOf(query);
      if (
        at >= 0 &&
        !add(name + ":" + number + ":" + line.slice(Math.max(0, at - 160), at + query.length + 240))
      )
        return false;
    }
    return true;
  }
  const truncated = () => [...lines, "[truncated]"].join("\n");
  if ((await inspect(start)).isDirectory()) dirs.push(base);
  else if (!(await visit(base))) return truncated();
  while (dirs.length) {
    signal.throwIfAborted();
    const dir = dirs.pop()!;
    const absolute = NodePath.join(root, dir);
    await inspect(absolute);
    for await (const entry of await NodeFSP.opendir(absolute)) {
      signal.throwIfAborted();
      if (--entries < 0) return truncated();
      if (!allowed(entry.name) || entry.isSymbolicLink()) continue;
      const name = dir ? dir + "/" + entry.name : entry.name;
      if (name.length > 1024 || name.split("/").length > 40) continue;
      if (entry.isDirectory()) dirs.push(name);
      else if (entry.isFile() && !(await visit(name))) return truncated();
    }
  }
  return lines.join("\n");
}

export async function write(
  root: string,
  name: string,
  content: string,
  signal: AbortSignal,
  oldText?: string,
) {
  const path = await resolve(root, name, oldText === undefined);
  signal.throwIfAborted();
  if (oldText === undefined) {
    await NodeFSP.writeFile(path, content, { flag: "wx", mode: 0o600 });
    return "Created " + name;
  }
  const { text, stat } = await read(path, fileLimit);
  const index = text.indexOf(oldText);
  if (index < 0 || text.indexOf(oldText, index + 1) >= 0)
    throw WorkspaceError.makeMessage(
      "Edit conflict. Read the file and provide exactly one matching oldText.",
    );
  const next = text.slice(0, index) + content + text.slice(index + oldText.length);
  if (Buffer.byteLength(next) > fileLimit)
    throw WorkspaceError.makeMessage("Edited file exceeds the size limit.");
  const temp = NodePath.join(NodePath.dirname(path), ".edit-" + NodeCrypto.randomUUID());
  const handle = await NodeFSP.open(temp, "wx", 0o600);
  try {
    try {
      await handle.writeFile(next);
      await handle.chmod(stat.mode & 0o777);
    } finally {
      await handle.close();
    }
    const current = await inspect(path);
    if (
      stat.dev !== current.dev ||
      stat.ino !== current.ino ||
      stat.ctimeMs !== current.ctimeMs ||
      stat.size !== current.size
    )
      throw WorkspaceError.makeMessage("Edit conflict. File changed during edit.");
    signal.throwIfAborted();
    await NodeFSP.rename(temp, path);
  } finally {
    await NodeFSP.unlink(temp).catch(() => {});
  }
  return "Edited " + name;
}

export async function diffPathAllowed(root: string, name: string, deleted: boolean) {
  try {
    if (relativePath(name) !== name) return false;
    if (!deleted && !(await inspect(await resolve(root, name))).isFile()) return false;
    return true;
  } catch {
    return false;
  }
}
