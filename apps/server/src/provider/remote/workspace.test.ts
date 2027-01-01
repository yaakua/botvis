// @effect-diagnostics nodeBuiltinImport:off - Fixtures need native hard links, junctions, file events and a real Git process.
import * as NodeFSP from "node:fs/promises";
import * as NodeChildProcess from "node:child_process";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { expect, it } from "@effect/vitest";
import { runWorkspaceTool, workspaceTools } from "./Workspace.ts";
import { shellCommand } from "./workspaceProcess.ts";

async function fixture() {
  const dir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "remote-tools-"));
  const cwd = NodePath.join(dir, "example project");
  await NodeFSP.mkdir(cwd);
  return {
    dir,
    cwd,
    call: (name: string, args: Record<string, unknown>, signal = new AbortController().signal) =>
      runWorkspaceTool({ cwd, call: { id: "call", name, args }, signal }),
    [Symbol.asyncDispose]: () => NodeFSP.rm(dir, { recursive: true, force: true, maxRetries: 3 }),
  };
}

it("rejects POSIX and Windows escapes and private names before creating parents", async () => {
  await using f = await fixture();
  for (const path of [
    "../bad",
    "here/../bad",
    "a\\..\\bad",
    "/tmp/file",
    "\\root",
    "D:\\path",
    "C:relative",
    "\\\\server\\share",
    "\\\\?\\C:\\other",
    "test:stream",
    "test /file",
    "NUL.txt",
    "aux",
    "COM1",
    "LPT²",
    "GIT~1/config",
    ".GiT/HEAD",
    "nested/.env.local",
    "private.key",
    "id_rsa",
    "credentials.json",
    ".botvis/state",
    "x\0y",
  ]) {
    expect(await f.call("write_file", { path, content: "bad" }), path).toMatchObject({
      id: "call",
      success: false,
    });
    expect((await f.call("read_files", { paths: [path] })).success, path).toBe(false);
  }
  expect(await NodeFSP.readdir(f.cwd)).toEqual([]);
  for (const { name, inputSchema } of workspaceTools) {
    expect(inputSchema.additionalProperties, name).toBe(false);
    expect(await f.call(name, { cwd: f.dir }), name).toMatchObject({
      success: false,
      text: "Unknown tool or arguments.",
    });
  }
  expect((await f.call("read_files", { paths: ["missing"] })).text).not.toContain(f.cwd);
});

it("does not follow directory junctions, file symlinks or linked inodes", async () => {
  await using f = await fixture();
  const outside = NodePath.join(f.dir, "outside");
  await NodeFSP.writeFile(outside, "private fixture");
  await NodeFSP.symlink(f.dir, NodePath.join(f.cwd, "alias"), "junction");
  await NodeFSP.link(outside, NodePath.join(f.cwd, "linked"));
  const names = ["alias/outside", "linked"];
  if (HostProcess.Platform.defaultValue() !== "win32") {
    await NodeFSP.symlink(outside, NodePath.join(f.cwd, "pointer"));
    names.push("pointer");
  }
  for (const path of names) {
    expect((await f.call("read_files", { paths: [path] })).success).toBe(false);
    expect((await f.call("edit_file", { path, oldText: "private", newText: "oops" })).success).toBe(
      false,
    );
  }
  expect((await f.call("write_file", { path: "alias/new", content: "oops" })).success).toBe(false);
  expect((await f.call("list_files", { path: "alias" })).success).toBe(false);
  expect((await f.call("search", { query: "fixture" })).text).toBe("");
  expect(await NodeFSP.readFile(outside, "utf8")).toBe("private fixture");
  expect(await NodeFSP.readdir(f.dir)).toHaveLength(2);
});

it("reads batches and searches literal matches without exposing credentials or binary data", async () => {
  await using f = await fixture();
  for (const name of ["one", "two", ".env", "secrets.yaml", "id_ed25519", "user.pem"])
    await NodeFSP.writeFile(NodePath.join(f.cwd, name), "abc.*\nAPI_KEY=hidden\n");
  await NodeFSP.writeFile(NodePath.join(f.cwd, "binary"), "abc.*\0");
  const result = await f.call("read_files", { paths: ["one", "two"] });
  expect(result.success).toBe(true);
  expect(result.text).toContain("one");
  expect(result.text).toContain("two");
  expect(result.text).not.toContain("hidden");
  expect((await f.call("search", { query: ".*" })).text.split("\n").toSorted()).toEqual([
    "one:1:abc.*",
    "two:1:abc.*",
  ]);
  expect((await f.call("list_files", {})).text.split("\n").toSorted()).toEqual([
    "binary",
    "one",
    "two",
  ]);
  await NodeFSP.writeFile(
    NodePath.join(f.cwd, "config.txt"),
    "-----BEGIN PRIVATE KEY-----\nprivate-sample\n-----END PRIVATE KEY-----\nDB_PASSWORD=" +
      "x".repeat(300) +
      "hidden-sample\n",
  );
  expect((await f.call("search", { query: "-sample" })).text).toBe("");
  expect((await f.call("read_files", { paths: ["binary"] })).success).toBe(false);
  expect((await f.call("read_files", { paths: Array(17).fill("one") })).success).toBe(false);
  await NodeFSP.writeFile(NodePath.join(f.cwd, "big"), "abc\n".repeat(20000));
  expect((await f.call("read_files", { paths: ["big"] })).success).toBe(false);
  expect((await f.call("search", { query: "abc", path: "big" })).text).toContain("[truncated]");
});

it("creates only new files and serializes exact literal edits, rejecting stale or overlapping matches", async () => {
  await using f = await fixture();
  const path = "src\\file.txt";
  const content = "\ufeffaaa\r\nunique\r\n";
  expect((await f.call("write_file", { path, content })).success).toBe(true);
  expect((await f.call("write_file", { path, content: "overwrite" })).success).toBe(false);
  const edit = (oldText: string) => f.call("edit_file", { path, oldText, newText: "$&" });
  for (const value of ["", "aa", "gone"]) expect((await edit(value)).success).toBe(false);
  const results = await Promise.all([edit("unique"), edit("unique")]);
  expect(results.filter((r) => r.success)).toHaveLength(1);
  expect(await NodeFSP.readFile(NodePath.join(f.cwd, "src/file.txt"), "utf8")).toBe(
    "\ufeffaaa\r\n$&\r\n",
  );
});

it("only diffs visible tracked changes, including staged changes and deletions in a subdirectory", async () => {
  await using f = await fixture();
  const git = (...args: string[]) =>
    NodeUtil.promisify(NodeChildProcess.execFile)(
      "git",
      ["-c", "core.hooksPath=" + NodeOS.devNull, ...args],
      {
        cwd: f.dir,
        env: { ...process.env, GIT_CONFIG_GLOBAL: NodeOS.devNull, GIT_CONFIG_NOSYSTEM: "1" },
      },
    );
  await git("init");
  const file = NodePath.join(f.cwd, "--sample file");
  const gone = NodePath.join(f.cwd, "removed");
  const env = NodePath.join(f.cwd, ".env");
  const sibling = NodePath.join(f.dir, "elsewhere");
  for (const path of [file, gone, env, sibling]) await NodeFSP.writeFile(path, "old\n");
  await git("add", "-f", ".");
  await git(
    "-c",
    "user.email=test@example.invalid",
    "-c",
    "user.name=Fixture",
    "commit",
    "-m",
    "base",
  );
  await NodeFSP.writeFile(file, "new\n");
  await git("add", "-u");
  await NodeFSP.unlink(gone);
  await NodeFSP.writeFile(env, "private\n");
  await NodeFSP.writeFile(sibling, "unrelated\n");
  const marker = NodePath.join(f.dir, "clean-ran");
  await git("config", "filter.probe.clean", "echo ran > clean-ran; cat");
  await NodeFSP.writeFile(NodePath.join(f.cwd, ".gitattributes"), "probe filter=probe\n");
  await NodeFSP.writeFile(NodePath.join(f.cwd, "probe"), "probe data\n");
  await git("-c", "filter.probe.clean=", "add", "example project/probe");
  await NodeFSP.writeFile(NodePath.join(f.cwd, "probe"), "modified probe data\n");
  const diff = await f.call("git_diff", {});
  await expect(NodeFSP.stat(marker)).rejects.toMatchObject({ code: "ENOENT" });
  expect(diff.success, diff.text).toBe(true);
  expect(diff.text).toContain("+new");
  expect(diff.text).toContain("+modified probe data");
  expect(diff.text).toContain("removed");
  expect(diff.text).not.toMatch(/private|\.env|unrelated|elsewhere/);
});

it("uses noninteractive PowerShell and reports command failure, cancellation and output overflow", async () => {
  await using f = await fixture();
  const shell = shellCommand("Write-Output 'yes'", true, "C:\\Windows");
  expect(shell.file).toMatch(/\\powershell\.exe$/);
  expect(shell.args).toContain("-NoProfile");
  expect(shell.args.at(-1)).toContain("Write-Output 'yes'");
  const windows = HostProcess.Platform.defaultValue() === "win32";
  const result = await f.call("run_command", { command: "echo ok; exit 3" });
  expect(result.success).toBe(false);
  expect(result.text).toContain("ok");
  expect(
    (await f.call("run_command", { command: windows ? "'x' * 70000" : "yes x" })).text,
  ).toContain("output limit");
  const controller = new AbortController();
  const watcher = NodeFSP.watch(f.cwd);
  const event = watcher.next();
  const running = f.call(
    "run_command",
    { command: windows ? "Set-Content ready ok; Start-Sleep 60" : "echo ok > ready; sleep 60" },
    controller.signal,
  );
  try {
    await event;
  } finally {
    controller.abort();
    await watcher.return?.();
  }
  expect(await running).toMatchObject({ success: false, text: "Cancelled." });
  expect(
    (await f.call("write_file", { path: "abort", content: "" }, controller.signal)).success,
  ).toBe(false);
});
