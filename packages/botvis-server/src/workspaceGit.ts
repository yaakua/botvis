import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as git from "isomorphic-git";
import { ValidationError } from "./errors.ts";
import { createZipBuffer, type ZipArchiveEntry } from "./zipArchive.ts";

const author = { name: "Botvis Developer", email: "developer@local.botvis.dev" };

export async function changes(dir: string) {
  const rows = await git.statusMatrix({ fs: NodeFS, dir, refresh: false });
  return rows.filter(([, head, work, stage]) => head !== work || head !== stage);
}

export async function tag(dir: string, ref: string, oid: string) {
  if ((await git.listTags({ fs: NodeFS, dir })).includes(ref)) return;
  await git.tag({ fs: NodeFS, dir, ref, object: oid });
}

export async function record(dir: string, message: string, ref?: string) {
  if (!NodeFS.existsSync(NodePath.join(dir, ".git")))
    await git.init({ fs: NodeFS, dir, defaultBranch: "main" });
  const rows = await changes(dir);
  const add = rows.filter(([, , work]) => work !== 0).map(([file]) => file);
  if (add.length) await git.add({ fs: NodeFS, dir, filepath: add, parallel: false });
  for (const [filepath, , work, stage] of rows) {
    if (!work && stage) await git.remove({ fs: NodeFS, dir, filepath });
  }
  const committed = rows.some(([, head, work]) => head !== work);
  const commitHash = committed
    ? await git.commit({ fs: NodeFS, dir, author, message })
    : await git.resolveRef({ fs: NodeFS, dir, ref: "HEAD" });
  if (ref) await tag(dir, ref, commitHash);
  return { committed, commitHash, snapshotId: null, gitAvailable: true };
}

export async function status(dir: string) {
  const branch = (await git.currentBranch({ fs: NodeFS, dir })) ?? null;
  const headCommit = await git
    .resolveRef({ fs: NodeFS, dir, ref: "HEAD" })
    .catch((err: unknown) => {
      if (err instanceof git.Errors.NotFoundError) return null;
      throw err;
    });
  let headTag: string | null = null;
  if (headCommit) {
    for (const name of (await git.listTags({ fs: NodeFS, dir })).reverse()) {
      if ((await git.resolveRef({ fs: NodeFS, dir, ref: "refs/tags/" + name })) === headCommit) {
        headTag = name;
        break;
      }
    }
  }
  const changedFiles = (await changes(dir)).map(([file]) => file);
  return { branch, headCommit, headTag, changedFiles, dirtyFileCount: changedFiles.length };
}

export async function archive(dir: string, ref: string, maxBytes: number) {
  const oid = ref.startsWith("v")
    ? await git.resolveRef({ fs: NodeFS, dir, ref: "refs/tags/" + ref })
    : await git.expandOid({ fs: NodeFS, dir, oid: ref });
  const { commit } = await git.readCommit({ fs: NodeFS, dir, oid });
  const entries: ZipArchiveEntry[] = [];
  let bytes = 0;
  async function visit(treeId: string, prefix: string) {
    const { tree } = await git.readTree({ fs: NodeFS, dir, oid: treeId });
    for (const entry of tree) {
      if (
        !prefix &&
        !["members", "systems", "store-listing.json", "botvis-app-workspace.json"].includes(
          entry.path,
        )
      )
        continue;
      const name = prefix + entry.path;
      if (entry.type === "tree") await visit(entry.oid, name + "/");
      else if (entry.type === "blob") {
        const { blob } = await git.readBlob({ fs: NodeFS, dir, oid: entry.oid });
        bytes += blob.byteLength;
        if (bytes > 256 * 1024 * 1024 || entries.length >= 10000)
          throw new ValidationError("Git snapshot exceeds restore limits");
        entries.push({ name, data: Buffer.from(blob) });
      }
    }
  }
  await visit(commit.tree, "");
  const result = createZipBuffer(entries);
  if (result.length > maxBytes) throw new ValidationError("Git archive exceeds size limit");
  return result;
}
