import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";
import { createSessionTabs, type SessionTab } from "./sessionTabs.ts";

function project(id: string, environment = "local"): Extract<SessionTab, { kind: "project" }> {
  return {
    environmentId: EnvironmentId.make(environment),
    threadId: ThreadId.make(id),
    title: id,
    owner: "Botvis",
    kind: "project",
    draftId: null,
  };
}

describe("open session tabs", () => {
  it("retains separate threads in one project, deduplicates revisits and returns to the last active tab", () => {
    const tabs = createSessionTabs();
    const bot = { ...project("conv"), kind: "bot", botId: "bot", conversationId: "conv" } as const;
    const a = project("a");
    const b = project("b");
    tabs.visit(bot);
    tabs.visit(a);
    tabs.visit(b);
    tabs.visit(project("a", "remote"));
    tabs.visit({ ...a, title: "Updated" });
    tabs.visit({ ...bot, avatar: "custom" });
    tabs.visit({ ...a, title: "Updated", ownerProjectId: ProjectId.make("project-a") });
    expect(tabs.getSnapshot()[0]).toMatchObject({ avatar: "custom" });
    expect(tabs.getSnapshot()[1]).toMatchObject({ ownerProjectId: "project-a" });
    expect(tabs.getSnapshot().map((tab) => tab.title)).toEqual(["conv", "Updated", "b", "a"]);
    expect(tabs.close(b, bot)).toBeNull();
    expect(tabs.close(bot, bot)).toMatchObject({ ...a, title: "Updated" });
    expect(tabs.getSnapshot()).toHaveLength(2);
  });
  it("promotes project and Bot drafts in place without consuming another draft", () => {
    const tabs = createSessionTabs();
    const draft = { ...project("p"), draftId: "new" };
    const bot = { ...project("draft"), kind: "bot", botId: "first", conversationId: null } as const;
    const other = { ...bot, threadId: ThreadId.make("other"), botId: "second" };
    tabs.visit(bot);
    tabs.visit(draft);
    tabs.visit(other);
    tabs.visit(project("p"));
    const saved = { ...bot, threadId: ThreadId.make("saved"), conversationId: "saved" };
    tabs.promoteDraft(saved);
    tabs.visit(saved);
    expect(tabs.getSnapshot()).toEqual([saved, project("p"), other]);
    tabs.removeWhere((tab) => tab.kind === "bot" && tab.botId === "first");
    expect(tabs.getSnapshot()).toEqual([project("p"), other]);
    tabs.visit({ ...project("mobile-draft"), draftId: "mobile-draft" });
    tabs.promoteDraft(project("submitted"), "mobile-draft");
    expect(tabs.getSnapshot()).toEqual([project("p"), other, project("submitted")]);
  });
});
