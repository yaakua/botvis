import { describe, expect, it } from "vite-plus/test";
import { groupMemoriesByTopic, parseMemoryTopics } from "./memoryTopics.logic.ts";

describe("memory topic editing and filtering", () => {
  it("distinguishes clearing an override from entering an invalid path", () => {
    expect(parseMemoryTopics(" 发布 / iOS，发布/Android,发布/iOS ")).toEqual([
      "发布/iOS",
      "发布/Android",
    ]);
    expect(parseMemoryTopics(" , ， ")).toEqual([]);
    expect(parseMemoryTopics("发布//iOS")).toBeNull();
  });

  it("counts each memory once under its ancestors and drops old paths after edits", () => {
    const release = { scope: "bot", topics: ["发布/iOS/证书", "发布/Android"] } as const;
    const other = { scope: "global", topics: ["发布说明"] } as const;
    const auto = { scope: "project", content: "数据库备份" } as const;
    const groups = groupMemoriesByTopic([release, other, auto]);
    expect(groups.get("发布")).toEqual([release]);
    expect(groups.get("发布/iOS")).toEqual([release]);
    expect(groups.get("发布/iOS/证书")).toEqual([release]);
    expect(groups.get("data")).toEqual([auto]);
    const edited = groupMemoriesByTopic([{ ...release, topics: [], content: "测试" }]);
    expect(edited.has("发布")).toBe(false);
    expect(groupMemoriesByTopic([{ ...release, status: "forgotten" }]).size).toBe(0);
    expect(edited.get("development/testing")).toHaveLength(1);
  });
});
