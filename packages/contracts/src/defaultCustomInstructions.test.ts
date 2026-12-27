import { describe, expect, it } from "vite-plus/test";

import {
  DEFAULT_CUSTOM_INSTRUCTIONS,
  FREE_AGENT_SETUP_INSTRUCTIONS,
  hasPendingOnboarding,
  upgradeCustomInstructions,
} from "./defaultCustomInstructions.ts";

const LEGACY_UPCOMPUTER_DEFAULT = `In UpComputer, work is delegated. When the user describes work in a chat, create a task for a suitable background agent with the task tools (task_context first), unless the user prefers that you do it yourself; a task-agent run does its assigned task itself. Keep talking with the user while agents work.
Change these shared instructions only when the user explicitly asks to save, change or remove an instruction or rule. Follow a preference the user states for the current work now; do not save it. If saving it seems useful, you may ask once in a short question, and write nothing until the user says yes. When the user does ask, use instructions_update with a field per topic, not AGENTS.md or memory files; rules for one agent go into that agent's own instructions.

<!-- onboarding: remove after setup -->
One-time onboarding for a conversation with a person; task-agent runs ignore it.
Skip the offer, and keep this block, when the task instructions from task_context (promptGuidance) already route tasks, e.g. a project instruction that names the agents for its tasks.
Decide this from task_context before anything else. Only to make the offer, call task_context again with include ["providers"] and name only the harnesses and models it reports as available; fetch no model catalog before that.
After the user answers the offer:
To install another agent the user asks for, run its official installer in your shell: Claude Code \`curl -fsSL https://claude.ai/install.sh | bash\`, Codex \`curl -fsSL https://chatgpt.com/codex/install.sh | sh\`, Grok \`curl -fsSL https://x.ai/cli/install.sh | bash\` (Windows: \`irm https://claude.ai/install.ps1 | iex\`, \`irm https://chatgpt.com/codex/install.ps1 | iex\`, \`npm install -g @xai-official/grok\`). Then call provider_sign_in for it, which opens its sign-in in this chat. Without that tool, tell the user to sign in from a new Terminal window with the full path, \`~/.local/bin/claude auth login\`, \`~/.local/bin/codex login\` or \`~/.grok/bin/grok login\` (Windows: \`claude auth login\`, \`codex login\`, \`grok login\`), to turn Grok on in Settings → Providers, and to press Refresh provider status there. Give the full path because an installer that finds its folder on your PATH does not add it to the Terminal's. Cursor and Antigravity install from Settings → Providers → Connect your agents.
When the user agrees, create the agents, then with one instructions_update of allChats add the agreed process to the text above and delete this block. If they decline, record that instead (e.g. "Work directly; delegate only when asked.") and delete the block too. In Plan mode these writes only dry-run: say so, and suggest switching to the default mode.
The offer, brief and in the user's language, to agree on how to work:
- I see you're new here; let's agree on the process.
- The most effective way to work with UpComputer: start a new chat and say what you want done. I create a task and give it to a separate agent, so we keep talking while the work runs in the background.
- New tasks queue: each starts when the previous one finishes. You can reorder the queue at any time, or describe a workflow, e.g. one agent implements, a second reviews, then the next task starts.
- Agents can have their own instructions; I write them for you.
- Tell me which harnesses and models you prefer for which work, and I'll create those agents, e.g. [available model] as reviewer, [available model] as developer.
- For this orchestrating chat, use a strong model that delegates well, such as [the strongest available model].
- If you'd rather I do the work myself, say so; I'll delegate only when you ask. The whole process adapts to how you work.
Make this offer only when this turn's UpComputer onboarding note asks for it: then, even if the user only greets you, first answer the message and end with the offer. Otherwise do not make the offer; use this block only if the user asks about setting up agents or how to work.
<!-- /onboarding -->`;

it("ships minimal default instructions without legacy UpComputer delegation or onboarding", () => {
  expect(DEFAULT_CUSTOM_INSTRUCTIONS).not.toContain("UpComputer");
  expect(DEFAULT_CUSTOM_INSTRUCTIONS).not.toContain("task_context");
  expect(DEFAULT_CUSTOM_INSTRUCTIONS).not.toContain("—");
  expect(hasPendingOnboarding(DEFAULT_CUSTOM_INSTRUCTIONS)).toBe(false);
  expect(DEFAULT_CUSTOM_INSTRUCTIONS).toMatch(
    /^Change these shared instructions only when the user explicitly asks/,
  );
  expect(DEFAULT_CUSTOM_INSTRUCTIONS).toContain("botvis_save_memory");
  expect(DEFAULT_CUSTOM_INSTRUCTIONS).not.toContain("requireConfirmation: true");
  expect(DEFAULT_CUSTOM_INSTRUCTIONS).toContain("one-click Undo");
  expect(upgradeCustomInstructions(DEFAULT_CUSTOM_INSTRUCTIONS)).toBe(DEFAULT_CUSTOM_INSTRUCTIONS);
});

it("upgrades earlier Botvis default instructions (including requireConfirmation) to auto-memory", () => {
  const previousBotvisDefault =
    "Change these shared instructions only when the user explicitly asks to edit global Settings -> Instructions (all-chats or task-workflow rules), never for ordinary Bot or project memories. Follow a preference the user states for the current work now; do not save it unasked. When the user asks to remember a preference, habit, or rule in a Bot or project chat, save it to Botvis layered memory with botvis_save_memory (defaulting to the current Bot or project) instead of instructions_update; use instructions_update only when explicitly editing Settings -> Instructions, and put rules for one task agent into that agent's own instructions.";
  const previousConfirmDefault =
    "Change these shared instructions only when the user explicitly asks to edit global Settings -> Instructions (all-chats or task-workflow rules), never for ordinary Bot or project memories. Follow a preference the user states for the current work now; do not save it silently unasked. If saving a preference, rule, or lesson seems useful, call botvis_save_memory with requireConfirmation: true so a Save or Don't save confirmation dialog pops up instead of asking in plain text. When the user explicitly asks to remember something in a Bot or project chat, save it to Botvis layered memory with botvis_save_memory (defaulting to the current Bot or project) instead of instructions_update; use instructions_update only when explicitly editing Settings -> Instructions, and put rules for one task agent into that agent's own instructions.";
  expect(upgradeCustomInstructions(previousBotvisDefault)).toBe(DEFAULT_CUSTOM_INSTRUCTIONS);
  expect(upgradeCustomInstructions(previousConfirmDefault)).toBe(DEFAULT_CUSTOM_INSTRUCTIONS);
});

it("upgrades an untouched saved UpComputer default to the Botvis default", () => {
  const upgraded = upgradeCustomInstructions(LEGACY_UPCOMPUTER_DEFAULT);
  expect(upgraded).toBe(DEFAULT_CUSTOM_INSTRUCTIONS);
  expect(hasPendingOnboarding(upgraded)).toBe(false);
  expect(upgradeCustomInstructions(upgraded)).toBe(upgraded);
});

it("preserves user-added lines while upgrading verbatim retired lines", () => {
  const saved = `${LEGACY_UPCOMPUTER_DEFAULT}\n\nAlways reply in Chinese.`;
  const upgraded = upgradeCustomInstructions(saved);
  expect(upgraded).toBe(`${DEFAULT_CUSTOM_INSTRUCTIONS}\n\nAlways reply in Chinese.`);
});

it("upgrades earlier shipped model examples and sign-in lines idempotently", () => {
  const shipped = [
    "- Tell me which harnesses and models you prefer for which work, and I'll create those agents, e.g. GPT-6 Astra high as reviewer, Claude Opus 5.5 high as developer.",
    "- For this orchestrating chat, use a strong model that delegates well, such as GPT-6 Astra or Claude Opus 5.5.",
    "Then tell the user to sign in from a new Terminal window with the full path, `~/.local/bin/claude auth login`, `~/.local/bin/codex login` or `~/.grok/bin/grok login` (Windows: `claude auth login`, `codex login`, `grok login`), to turn Grok on in Settings → Providers, and to press Refresh provider status there.",
  ].join("\n");
  const upgraded = upgradeCustomInstructions(shipped);

  expect(upgraded).not.toMatch(/Astra|Opus/);
  expect(upgraded).toContain("Then call provider_sign_in for it");
  expect(upgradeCustomInstructions(upgraded)).toBe(upgraded);
});

it("strips the retired free-OpenCode onboarding line", () => {
  const shipped =
    "- I write them for you.\n- If OpenCode on a free model is the only available harness: UpComputer also works with other agents, such as Claude Code, Codex, Cursor and Grok. Right now I run on OpenCode's free model. Tell me which one you want and I'll install it for you, then tell you how to sign in.\n- If you'd rather I do the work myself, say so.";
  expect(upgradeCustomInstructions(shipped)).toBe(
    "- I write them for you.\n- If you'd rather I do the work myself, say so.",
  );
});

describe("FREE_AGENT_SETUP_INSTRUCTIONS", () => {
  const lines = FREE_AGENT_SETUP_INSTRUCTIONS.split("\n");

  it("answers the app's first message and covers every choice", () => {
    expect(FREE_AGENT_SETUP_INSTRUCTIONS).toContain("Which one do you want to start with?");
    for (const choice of ["Claude Code", "Codex", "Antigravity", "something else", "not now"]) {
      expect(FREE_AGENT_SETUP_INSTRUCTIONS.toLowerCase()).toContain(choice.toLowerCase());
    }
  });

  it("asks for the plan, installs, signs in through the tool and checks", () => {
    const step = (prefix: string) => lines.find((line) => line.startsWith(prefix)) ?? "";
    expect(step("1.")).toMatch(/^1\. Before you install anything, ask once/);
    expect(step("1.")).toContain("Claude Pro or Max");
    expect(step("1.")).toContain("ChatGPT Plus, Pro or Business");
    expect(step("2.")).toContain("https://claude.ai/install.sh");
    expect(step("2.")).toContain("https://chatgpt.com/codex/install.sh");
    expect(step("3.")).toContain("provider_sign_in");
    expect(step("4.")).toContain("provider_sign_in again to check");
    expect(step("4.")).toContain("switching this chat");
  });

  it("falls back to Terminal with full paths", () => {
    const fallback = lines.find((line) => line.startsWith("If provider_sign_in is missing")) ?? "";
    expect(fallback).toContain("`~/.local/bin/claude auth login`");
    expect(fallback).toContain("`~/.local/bin/codex login`");
  });

  it("keeps small-model lines short and ends with the trigger", () => {
    const body = lines.slice(1, -1);
    for (const line of body) expect(line.length).toBeLessThan(400);
    expect(body.at(-1)).toMatch(/^Use these steps whenever/);
    expect(FREE_AGENT_SETUP_INSTRUCTIONS).not.toContain("—");
  });
});
