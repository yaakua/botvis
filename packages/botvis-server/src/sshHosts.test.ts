import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { describe, expect, it } from "vite-plus/test";
import {
  deleteSshHost,
  findSshHost,
  listSshHosts,
  updateSshHost,
  upsertSshHost,
} from "./sshHosts.ts";

describe("sshHosts persistence", () => {
  it("upserts, deduplicates by normalized target, updates, finds, and deletes hosts", () => {
    const tmpDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "botvis-ssh-hosts-"));
    try {
      expect(listSshHosts(tmpDir)).toEqual([]);

      const created = upsertSshHost(tmpDir, {
        alias: "192.168.0.106",
        hostname: "192.168.0.106",
        username: "root",
        port: 22,
        os: "Linux",
        arch: "x86_64",
      });
      expect(created.id).toMatch(/^ssh_host_/);
      expect(created.label).toBe("192.168.0.106");
      expect(created.username).toBe("root");
      expect(created.port).toBe(22);

      // Re-upserting the same normalized host updates in place rather than duplicating.
      const deduped = upsertSshHost(tmpDir, {
        alias: "192.168.0.106",
        hostname: "192.168.0.106",
        username: "root",
        port: 22,
        label: "Prod DB",
        tags: ["prod", "db"],
      });
      expect(deduped.id).toBe(created.id);
      expect(deduped.label).toBe("Prod DB");
      expect(deduped.tags).toEqual(["prod", "db"]);
      expect(listSshHosts(tmpDir)).toHaveLength(1);

      expect(findSshHost(tmpDir, "Prod DB")?.id).toBe(created.id);
      expect(findSshHost(tmpDir, "192.168.0.106")?.id).toBe(created.id);

      const patched = updateSshHost(tmpDir, created.id, {
        description: "Primary database server",
        hasBotvisServer: false,
      });
      expect(patched?.description).toBe("Primary database server");
      expect(patched?.hasBotvisServer).toBe(false);

      expect(deleteSshHost(tmpDir, created.id)).toBe(true);
      expect(deleteSshHost(tmpDir, created.id)).toBe(false);
      expect(listSshHosts(tmpDir)).toEqual([]);
    } finally {
      NodeFS.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
