import { EnvironmentId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  makeBotSessionNavKey,
  makeThreadSessionNavKey,
  popSessionNavAt,
  pushSessionNavEntry,
  trimSessionNavForCurrent,
  type SessionNavEntry,
} from "./sessionNavStack";

const envId = EnvironmentId.make("env-1");

const projectRoot: SessionNavEntry = {
  kind: "thread",
  environmentId: envId,
  threadId: "a56254f2-916c-4adc-92d7-c4ae81d20f8d",
  title: "Initial feature work",
  ownerKind: "project",
  ownerLabel: "botvis",
};

const botChild: SessionNavEntry = {
  kind: "bot",
  botId: "bot-marketing",
  conversationId: "conv-1",
  title: "Marketing review",
  ownerKind: "bot",
  ownerLabel: "Marketing Bot",
};

const projectGrandchild: SessionNavEntry = {
  kind: "thread",
  environmentId: envId,
  threadId: "botvis:task:task_123",
  title: "Update landing copy",
  ownerKind: "project",
  ownerLabel: "marketing-site",
};

describe("sessionNavStack", () => {
  it("supports multi-level drill-down across project and bot sessions and pops back layer by layer", () => {
    let stack: ReadonlyArray<SessionNavEntry> = [];
    stack = pushSessionNavEntry(
      stack,
      projectRoot,
      makeBotSessionNavKey(botChild.botId, botChild.conversationId),
    );
    stack = pushSessionNavEntry(
      stack,
      botChild,
      makeThreadSessionNavKey(envId, projectGrandchild.threadId),
    );
    expect(stack).toEqual([projectRoot, botChild]);

    const firstPop = popSessionNavAt(stack, stack.length - 1);
    expect(firstPop.target).toEqual(botChild);
    expect(firstPop.nextStack).toEqual([projectRoot]);

    const secondPop = popSessionNavAt(firstPop.nextStack, firstPop.nextStack.length - 1);
    expect(secondPop.target).toEqual(projectRoot);
    expect(secondPop.nextStack).toEqual([]);
  });

  it("trims back instead of creating a cycle when navigating to an ancestor already in the stack", () => {
    const stack: ReadonlyArray<SessionNavEntry> = [projectRoot, botChild];
    const backToRoot = pushSessionNavEntry(
      stack,
      projectGrandchild,
      makeThreadSessionNavKey(envId, projectRoot.threadId),
    );
    expect(backToRoot).toEqual([]);

    const backToBot = pushSessionNavEntry(
      stack,
      projectGrandchild,
      makeBotSessionNavKey(botChild.botId, botChild.conversationId),
    );
    expect(backToBot).toEqual([projectRoot]);
  });

  it("trims ancestors at or after the current session key", () => {
    const stack: ReadonlyArray<SessionNavEntry> = [projectRoot, botChild, projectGrandchild];
    expect(
      trimSessionNavForCurrent(
        stack,
        makeBotSessionNavKey(botChild.botId, botChild.conversationId),
      ),
    ).toEqual([projectRoot]);
    expect(
      trimSessionNavForCurrent(stack, makeThreadSessionNavKey(envId, projectRoot.threadId)),
    ).toEqual([]);
    expect(trimSessionNavForCurrent(stack, makeThreadSessionNavKey(envId, "other-thread"))).toEqual(
      stack,
    );
  });
});
