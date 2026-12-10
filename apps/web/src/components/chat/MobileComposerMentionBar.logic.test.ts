import { describe, expect, it } from "vite-plus/test";

import type { ExperimentalWebComposerRecipient } from "../../product/WebFeature";
import {
  buildMobileMentionInsertion,
  filterMobileMentionRecipients,
  groupMobileMentionRecipients,
} from "./MobileComposerMentionBar.logic";

function makeRecipient(
  overrides: Partial<ExperimentalWebComposerRecipient> & {
    readonly id: string;
    readonly name: string;
  },
): ExperimentalWebComposerRecipient {
  return {
    description: "",
    behavior: "inline-mention",
    send: async () => ({ repliesHere: true }),
    open: () => undefined,
    ...overrides,
  };
}

describe("groupMobileMentionRecipients", () => {
  it("groups recipients in project -> bot -> schedule order, deduplicates ids, and counts enabled items", () => {
    const recipients = [
      makeRecipient({ id: "b1", name: "Planner", group: "bot" }),
      makeRecipient({ id: "p1", name: "botvis", group: "project" }),
      makeRecipient({ id: "p1", name: "botvis-dup", group: "project" }),
      makeRecipient({ id: "p2", name: "other-repo", group: "project", disabled: true }),
      makeRecipient({ id: "s1", name: "Daily Check", group: "schedule" }),
      makeRecipient({ id: "u1", name: "Unknown", group: "other" }),
    ];

    const buckets = groupMobileMentionRecipients(recipients);
    expect(
      buckets.map((bucket) => [bucket.group, bucket.recipients.length, bucket.enabledCount]),
    ).toEqual([
      ["project", 2, 1],
      ["bot", 1, 1],
      ["schedule", 1, 1],
    ]);
  });
});

describe("filterMobileMentionRecipients", () => {
  it("ranks enabled matches ahead of disabled ones and matches name, searchTerms, and description", () => {
    const recipients = [
      makeRecipient({
        id: "p-disabled",
        name: "alpha-disabled",
        description: "disabled match",
        group: "project",
        disabled: true,
      }),
      makeRecipient({
        id: "p-desc",
        name: "zeta",
        description: "contains alpha workspace",
        group: "project",
      }),
      makeRecipient({
        id: "p-term",
        name: "gamma",
        description: "/srv/gamma",
        searchTerms: ["alpha-alias"],
        group: "project",
      }),
      makeRecipient({
        id: "p-word",
        name: "my-alpha-app",
        description: "/srv/my-alpha-app",
        group: "project",
      }),
      makeRecipient({
        id: "p-prefix",
        name: "alpha-core",
        description: "/srv/alpha-core",
        group: "project",
      }),
    ];

    expect(filterMobileMentionRecipients(recipients, "alpha").map((r) => r.id)).toEqual([
      "p-prefix",
      "p-word",
      "p-term",
      "p-desc",
      "p-disabled",
    ]);
  });

  it("keeps all matching items without truncating the list", () => {
    const recipients = Array.from({ length: 15 }, (_, index) =>
      makeRecipient({ id: `p-${index}`, name: `project-${index}`, group: "project" }),
    );

    expect(filterMobileMentionRecipients(recipients, "")).toHaveLength(15);
  });
});

describe("buildMobileMentionInsertion", () => {
  it("inserts an inline mention at the start of an empty prompt", () => {
    const recipient = makeRecipient({ id: "feature:botvis:bot-1", name: "Planner" });
    expect(buildMobileMentionInsertion("", 0, recipient)).toEqual({
      rangeStart: 0,
      rangeEnd: 0,
      replacement: "@Planner ",
    });
  });

  it("adds a leading space after non-whitespace and avoids duplicating a trailing space", () => {
    const recipient = makeRecipient({ id: "feature:botvis:proj-1", name: "My Project" });
    expect(buildMobileMentionInsertion("check now", 5, recipient)).toEqual({
      rangeStart: 5,
      rangeEnd: 6,
      replacement: ' @"My Project" ',
    });
  });

  it("uses recipient id when behavior is reroute", () => {
    const recipient = makeRecipient({
      id: "feature:tasks:assistant",
      name: "Assistant",
      behavior: "reroute",
    });
    expect(buildMobileMentionInsertion("hi ", 3, recipient)).toEqual({
      rangeStart: 3,
      rangeEnd: 3,
      replacement: "@feature:tasks:assistant ",
    });
  });
});
