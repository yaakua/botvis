import { describe, expect, it } from "vite-plus/test";
import {
  describeAutoMemoryNotice,
  formatAutoMemoryHeadline,
  formatAutoMemoryScopeLabel,
  formatAutoMemoryUndoLabel,
  resolveMessageAutoMemories,
} from "./botvisAutoMemory.ts";

describe("botvisAutoMemory", () => {
  it("resolves message auto-recorded memories in enrichment order without duplicates", () => {
    const resolved = resolveMessageAutoMemories(
      ["mem-2", "mem-1", "mem-2", "missing"],
      [
        { id: "mem-1", scope: "bot", summary: "First" },
        { id: "mem-2", scope: "global", summary: "Second" },
      ],
    );
    expect(resolved.map((m) => m.id)).toEqual(["mem-2", "mem-1"]);
  });

  it("classifies added, updated, optimized, and reverted auto-memories consistently", () => {
    const added = describeAutoMemoryNotice({
      id: "mem-add",
      scope: "global",
      summary: "Use Secret Vault for API keys",
      status: "active",
      recallMode: "on_demand",
    });
    expect(added.kind).toBe("added");
    expect(added.isGlobal).toBe(true);
    expect(added.canRevert).toBe(true);
    expect(added.canRestore).toBe(false);
    expect(formatAutoMemoryScopeLabel(added.scope, true)).toBe("全局 · 按需");
    expect(formatAutoMemoryHeadline(added.kind, true)).toBe("已自动记住");
    expect(formatAutoMemoryUndoLabel(added.hasPreviousVersion, true)).toBe("撤销");

    const updated = describeAutoMemoryNotice({
      id: "mem-upd",
      scope: "project",
      content: "Use vp test run",
      status: "active",
      supersedesMemoryId: "mem-old",
    });
    expect(updated.kind).toBe("updated");
    expect(updated.hasPreviousVersion).toBe(true);
    expect(formatAutoMemoryUndoLabel(updated.hasPreviousVersion, true)).toBe("恢复旧版");
    expect(formatAutoMemoryUndoLabel(updated.hasPreviousVersion, false)).toBe("Restore previous");

    const optimized = describeAutoMemoryNotice({
      id: "mem-opt",
      scope: "project",
      summary: "Narrowed UI verification",
      sourceRef: "anomaly:thread-1:run-1:mem-old",
      supersedesMemoryId: "mem-old",
      status: "active",
    });
    expect(optimized.kind).toBe("optimized");
    expect(formatAutoMemoryHeadline(optimized.kind, true)).toBe("已自动优化记忆");

    const reverted = describeAutoMemoryNotice({
      id: "mem-rev",
      scope: "bot",
      summary: "Undone note",
      status: "forgotten",
    });
    expect(reverted.kind).toBe("reverted");
    expect(reverted.isReverted).toBe(true);
    expect(reverted.canRevert).toBe(false);
    expect(reverted.canRestore).toBe(true);
  });
});
