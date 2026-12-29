import { expect, it, vi } from "vite-plus/test";
import { BotContextAssembler } from "./context-assembler.ts";
import { BotvisProjectionsStore } from "./projections.ts";

function fixture() {
  const store = new BotvisProjectionsStore({ dbPath: ":memory:" });
  const bot = store.saveBot({ id: "B", name: "Example", enabled: true });
  const assembler = new BotContextAssembler(store.governance, store.ontology);
  const input = { bot, projectId: "A", allowedProjectIds: new Set(["A"]), maxChars: 3000 };
  const rule = {
    scope: "bot" as const,
    botId: bot.id,
    sourceRef: "manual",
    contentRef: "inline:example",
    category: "preference" as const,
    recallMode: "on_demand" as const,
    topics: ["web/create"],
    summary: "建站偏好",
    content: "页面支持中英文，" + "正文".repeat(52) + "首次访问默认深色。",
  };
  const memory = store.governance.saveBotMemory(rule);
  const turn = (userMessage: string) => assembler.assembleForTurn({ ...input, userMessage });
  return { store, assembler, input, rule, memory, turn, [Symbol.dispose]: () => store.close() };
}

it("delivers full visible web preferences on the first turn even without shared words", () => {
  using f = fixture();
  const legacy = f.store.governance.saveBotMemory({
    ...f.rule,
    scope: "project",
    projectId: "A",
    topics: [],
    summary: "网站默认中英文双语",
    content: "Support both languages.",
  });
  const autoSummary = f.store.governance.saveBotMemory({
    scope: "global",
    sourceRef: "manual",
    contentRef: "inline:page",
    content: "页面支持中英文，首次访问默认深色。",
  });
  const preview = f.assembler.search(
    { ...f.input, userMessage: "web/create" },
    { summariesOnly: true },
  );
  expect(preview.find((item) => item.id === f.memory.id)?.content).toHaveLength(96);
  for (const message of [
    "做个图片压缩网站",
    "帮我搭一个在线图片瘦身站点",
    "继续建站",
    "做网站，本次默认浅色",
    "Build an image compression website",
    "Create a website without ads",
    "帮我做一个解释图片压缩原理的网站",
  ]) {
    const turn = f.turn(message);
    expect(turn.dynamicText).toContain(f.rule.content);
    expect(turn.context.botMemories).toMatchObject([
      { id: f.memory.id, content: f.rule.content, recallReason: "clause:intent" },
    ]);
    expect(turn.dynamicText).toContain(legacy.content);
    expect(turn.dynamicText).toContain(autoSummary.content);
    expect(turn.stableText).toBe("");
  }
});

it("suppresses incidental topic hits and negated requests without changing explicit search", () => {
  using f = fixture();
  f.store.governance.updateBotMemory(f.memory.id, { topics: ["网站", "建站"] });
  for (const message of [
    "不要建网站，只解释图片压缩原理",
    "网站是什么",
    "解释一下网站为什么要做多语言",
    "怎么做网站？",
    "给我讲讲建站流程",
    "建站要多少钱？",
    "不打算做网站",
    "只解释一下，做网站需要哪些技术？",
    "写一首诗",
    "Don't build a website",
    "Explain how to create a site",
    "部署一下",
  ]) {
    expect(f.turn(message).context.botMemories, message).toEqual([]);
  }
  expect(f.assembler.search({ ...f.input, userMessage: "网站" })).toMatchObject([
    { id: f.memory.id },
  ]);
  expect(f.turn("做网站，不要部署").dynamicText).toContain(f.rule.content);
});

it("respects scope, inheritance, active state and revision on every turn", () => {
  using f = fixture();
  const userMessage = "做网站";
  const project = (refId: string) =>
    f.store.ontology.upsertEntity({
      kind: "project",
      name: "project-" + refId,
      refType: "project",
      refId,
    });
  f.store.ontology.upsertRelation({
    sourceEntityId: project("A").id,
    targetEntityId: project("X").id,
    relationType: "related_to",
  });
  for (const overrides of [
    { scope: "project" as const, projectId: "X" },
    { botId: "other" },
    { scope: "task" as const, taskId: "other" },
  ])
    f.store.governance.saveBotMemory({ ...f.rule, ...overrides, content: "private" });
  const turn = f.turn(userMessage);
  expect(turn.triggerDiagnostics.matched).toBe(1);
  expect(turn.dynamicText).not.toContain("private");
  expect(
    f.assembler.assembleForTurn({ ...f.input, userMessage, allowedProjectIds: new Set(["A", "X"]) })
      .context.relatedProjectMemories,
  ).toEqual([]);
  expect(
    f.assembler.assembleForTurn({ ...f.input, userMessage, includeMemories: false }).dynamicText,
  ).toBe("");
  f.store.governance.updateBotMemory(f.memory.id, { status: "forgotten" });
  expect(f.turn(userMessage).dynamicText).toBe("");
  f.store.governance.updateBotMemory(f.memory.id, { status: "active", content: "revised" });
  expect(f.turn(userMessage).dynamicText).toContain("revised");
  f.store.governance.updateBotMemory(f.memory.id, { status: "superseded" });
  expect(f.turn(userMessage).dynamicText).toBe("");
});

it("shares serialized budget with summaries, keeps locked rules and never labels previews complete", () => {
  using f = fixture();
  const long = f.store.governance.saveBotMemory({
    ...f.rule,
    summary: "建站长条款",
    content: "长".repeat(5000),
  });
  const locked = f.store.governance.saveBotMemory({
    ...f.rule,
    category: "constraint",
    userLocked: true,
    content: "Locked rule",
  });
  const first = f.turn("做网站");
  expect(first.dynamicText).toContain(long.id);
  expect(first.context.botMemories.find((m) => m.id === long.id)?.recallReason).not.toMatch(
    /^clause:/,
  );
  expect(first.stableText).toContain(locked.content);
  for (let i = 0; i < 12; i++)
    f.store.governance.saveBotMemory({ ...f.rule, content: f.rule.content + i });
  for (const [maxChars, count] of [
    [3000, 3],
    [6000, 3],
    [460, 1],
    [360, 0],
    [200, 0],
  ] as const) {
    const turn = f.assembler.assembleForTurn({ ...f.input, userMessage: "做网站", maxChars });
    expect(turn.stableText).toContain(locked.content);
    expect(turn.dynamicText.length).toBeLessThanOrEqual(
      Math.min(1800, Math.floor(maxChars * 0.45)),
    );
    const clauses = turn.context.botMemories.filter((m) => m.recallReason?.startsWith("clause:"));
    expect(clauses).toHaveLength(count);
    if (maxChars === 360) expect(turn.triggerDiagnostics.summaries).toBe(1);
    for (const clause of clauses) expect(turn.dynamicText).toContain(clause.content);
  }
});

it("uses legacy recall when disabled and degrades a failed detail read to a summary", () => {
  using f = fixture();
  using read = vi.spyOn(f.store.governance, "getBotMemory").mockImplementation(() => {
    throw new Error("unavailable");
  });
  const off = f.assembler.assembleForTurn({
    ...f.input,
    userMessage: "建站偏好",
    turnHints: false,
  });
  expect(off.dynamicText).toContain(f.rule.summary);
  expect(read).not.toHaveBeenCalled();
  const turn = f.turn("做网站");
  expect(turn.dynamicText).toContain(f.rule.summary);
  expect(turn.context.botMemories[0]?.recallReason).not.toMatch(/^clause:/);
  expect(turn.triggerDiagnostics).toMatchObject({
    intent: "intent",
    matched: 1,
    clauses: 0,
    summaries: 1,
    readFailures: 1,
  });
});

it("discards a detail that moved outside the visible revision after ranking", () => {
  using f = fixture();
  using read = vi.spyOn(f.store.governance, "getBotMemory");
  for (const replacement of [
    null,
    { ...f.memory, updatedAt: "later" },
    { ...f.memory, botId: "other" },
  ]) {
    read.mockReturnValueOnce(replacement);
    const turn = f.turn("创建网站");
    expect(turn.dynamicText).toBe("");
    expect(turn.triggerDiagnostics.stale).toBe(1);
    read.mockReturnValueOnce(replacement);
    expect(f.assembler.lookup(f.input, { kind: "read", id: f.memory.id }).items).toEqual([]);
  }
});

it("keeps unrelated web operations and mobile preferences on legacy recall", () => {
  using f = fixture();
  const deployment = f.store.governance.saveBotMemory({
    ...f.rule,
    topics: ["web/deploy"],
    summary: "网站部署规范",
    content: "Verify staging first.",
  });
  f.store.governance.saveBotMemory({
    ...f.rule,
    topics: ["Mobile/UI"],
    summary: "移动端页面默认深色",
    content: "Mobile only",
  });
  expect(f.turn("做网站").triggerDiagnostics.matched).toBe(1);
  expect(f.turn("部署一下").dynamicText).toContain(deployment.id);
});

it("uses arbitrary applicability aliases and keeps conditional rules out of unrelated contexts", () => {
  using f = fixture();
  const memory = f.store.governance.saveBotMemory({
    ...f.rule,
    topics: ["when/篆刻边款", "when/seal inscription"],
    summary: "排版习惯",
    content: "落款末尾空两格。",
  });
  for (const query of ["帮我准备篆刻边款", "Prepare a seal inscription"]) {
    const turn = f.turn(query);
    expect(turn.dynamicText).toContain(memory.content);
    expect(turn.triggerDiagnostics.clauses).toBe(1);
  }
  for (const query of [
    "不要做篆刻边款",
    "帮我准备落款末尾",
    "解释一下篆刻边款是什么",
    "prepare a seal",
  ]) {
    expect(f.turn(query).dynamicText).not.toContain(memory.id);
  }
});

it("maps nearby user-defined subjects without injecting unmatched bodies or hidden topics", () => {
  using f = fixture();
  for (const name of ["海岸观测手册", "海岸观测图表", "海岸观测私有"]) {
    f.store.governance.saveBotMemory({
      ...f.rule,
      botId: name.endsWith("私有") ? "other" : "B",
      topics: ["when/" + name],
      summary: "Note",
      content: "restricted " + name,
    });
  }
  const partial = f.turn("制作海岸观测记录");
  expect(partial.dynamicText).toContain("when/海岸观测手册 (1)");
  expect(partial.dynamicText).toContain("when/海岸观测图表 (1)");
  expect(partial.dynamicText).not.toMatch(/私有|restricted/u);
  expect(partial.dynamicText.length).toBeLessThanOrEqual(160);
  expect(f.turn("你好").dynamicText).toBe("");
});
