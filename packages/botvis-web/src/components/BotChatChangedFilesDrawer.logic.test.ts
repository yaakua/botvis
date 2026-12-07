import type { ConversationMessage } from "@botvis/contracts";
import type {
  MessageId,
  OrchestrationV2TurnItem,
  RunId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  aggregateConversationFileChanges,
  aggregateThreadChangedFiles,
} from "./BotChatChangedFilesDrawer.logic.ts";

function makeMessage(overrides: Partial<ConversationMessage> = {}): ConversationMessage {
  return {
    id: overrides.id ?? "msg-1",
    conversationId: overrides.conversationId ?? "conv-1",
    senderType: overrides.senderType ?? "bot",
    senderId: overrides.senderId ?? "bot-1",
    targetBotId: overrides.targetBotId ?? null,
    sourceConversationId: overrides.sourceConversationId ?? null,
    linkedSubconversationId: overrides.linkedSubconversationId ?? null,
    taskId: overrides.taskId ?? null,
    runId: overrides.runId ?? null,
    kind: overrides.kind ?? "text",
    content: overrides.content ?? "ok",
    contentRef: overrides.contentRef ?? "ok",
    ...(overrides.metadata !== undefined ? { metadata: overrides.metadata } : {}),
    createdAt: overrides.createdAt ?? "2026-12-07T10:00:00Z",
  };
}

describe("BotChatChangedFilesDrawer logic", () => {
  it("aggregates file changes across steps and merges duplicate file paths", () => {
    const timeline = [
      makeMessage({
        id: "m1",
        metadata: {
          process: {
            startedAt: "2026-12-07T10:00:00Z",
            steps: [
              {
                id: "s1",
                type: "file_change",
                status: "completed",
                title: "src/app.tsx (+10 -2)",
                additions: 10,
                deletions: 2,
                detail: "@@ -1,2 +1,10 @@",
                ordinal: 1,
              },
              {
                id: "s2",
                type: "command",
                status: "completed",
                title: "pnpm test",
                ordinal: 2,
              },
            ],
          },
        },
      }),
      makeMessage({
        id: "m2",
        metadata: {
          process: {
            startedAt: "2026-12-07T10:01:00Z",
            steps: [
              {
                id: "s3",
                type: "file_change",
                status: "completed",
                title: "src/app.tsx (+5 -1)",
                additions: 5,
                deletions: 1,
                detail: "@@ -20,1 +20,5 @@",
                ordinal: 1,
              },
              {
                id: "s4",
                type: "file_change",
                status: "completed",
                title: "README.md (+3)",
                additions: 3,
                deletions: 0,
                ordinal: 2,
              },
            ],
          },
        },
      }),
    ];

    const aggregated = aggregateConversationFileChanges(timeline);
    expect(aggregated.totalAdditions).toBe(18);
    expect(aggregated.totalDeletions).toBe(3);
    expect(aggregated.files).toEqual([
      {
        path: "src/app.tsx",
        additions: 15,
        deletions: 3,
        diff: "@@ -20,1 +20,5 @@",
        messageId: "m2",
        changeCount: 2,
      },
      {
        path: "README.md",
        additions: 3,
        deletions: 0,
        diff: null,
        messageId: "m2",
        changeCount: 1,
      },
    ]);
  });

  it("aggregates native OrchestrationV2 file_change and dynamic_tool items alongside legacy messages", () => {
    const turnItems: OrchestrationV2TurnItem[] = [
      {
        id: "item-assistant" as TurnItemId,
        threadId: "thread-1" as ThreadId,
        runId: "run-1" as RunId,
        nodeId: null,
        providerThreadId: null,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: 1,
        status: "completed",
        title: null,
        startedAt: "2026-12-07T10:02:00.000Z" as never,
        completedAt: "2026-12-07T10:02:05.000Z" as never,
        updatedAt: "2026-12-07T10:02:05.000Z" as never,
        type: "assistant_message",
        messageId: "assistant-msg-1" as MessageId,
        text: "Updated files",
        textOmitted: true,
        streaming: false,
      },
      {
        id: "item-fc-1" as TurnItemId,
        threadId: "thread-1" as ThreadId,
        runId: "run-1" as RunId,
        nodeId: null,
        providerThreadId: null,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: 2,
        status: "completed",
        title: "src/app.tsx",
        startedAt: "2026-12-07T10:02:01.000Z" as never,
        completedAt: "2026-12-07T10:02:02.000Z" as never,
        updatedAt: "2026-12-07T10:02:02.000Z" as never,
        type: "file_change",
        fileName: "src/app.tsx" as never,
        additions: 4 as never,
        deletions: 1 as never,
        diffStr: "@@ -5,1 +5,4 @@",
      },
      {
        id: "item-tool-edit" as TurnItemId,
        threadId: "thread-1" as ThreadId,
        runId: "run-1" as RunId,
        nodeId: null,
        providerThreadId: null,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: 3,
        status: "completed",
        title: "write_file",
        startedAt: "2026-12-07T10:02:03.000Z" as never,
        completedAt: "2026-12-07T10:02:04.000Z" as never,
        updatedAt: "2026-12-07T10:02:04.000Z" as never,
        type: "dynamic_tool",
        toolName: "write_file" as never,
        input: { path: "docs/guide.md" },
        output: { ok: true },
      },
      {
        id: "item-tool-read" as TurnItemId,
        threadId: "thread-1" as ThreadId,
        runId: "run-1" as RunId,
        nodeId: null,
        providerThreadId: null,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: 4,
        status: "completed",
        title: "read_file",
        startedAt: "2026-12-07T10:02:04.000Z" as never,
        completedAt: "2026-12-07T10:02:04.000Z" as never,
        updatedAt: "2026-12-07T10:02:04.000Z" as never,
        type: "dynamic_tool",
        toolName: "read_file" as never,
        input: { path: "src/ignored.ts" },
      },
    ];

    const legacyMessages = [
      makeMessage({
        id: "legacy-m1",
        metadata: {
          process: {
            startedAt: "2026-12-07T09:50:00Z",
            steps: [
              {
                id: "legacy-s1",
                type: "file_change",
                status: "completed",
                title: "src/app.tsx (+2 -0)",
                additions: 2,
                deletions: 0,
                ordinal: 1,
              },
            ],
          },
        },
      }),
    ];

    const aggregated = aggregateThreadChangedFiles({ turnItems, legacyMessages });
    expect(aggregated.totalAdditions).toBe(6);
    expect(aggregated.totalDeletions).toBe(1);
    expect(aggregated.files).toEqual([
      {
        path: "src/app.tsx",
        additions: 6,
        deletions: 1,
        diff: "@@ -5,1 +5,4 @@",
        messageId: "assistant-msg-1",
        changeCount: 2,
      },
      {
        path: "docs/guide.md",
        additions: 0,
        deletions: 0,
        diff: null,
        messageId: "assistant-msg-1",
        changeCount: 1,
      },
    ]);
  });
});
