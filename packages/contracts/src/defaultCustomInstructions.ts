/** Previous UpComputer/Botvis editing rule kept so untouched saved defaults upgrade cleanly. */
const LEGACY_INSTRUCTIONS_EDITING_RULE =
  "Change these shared instructions only when the user explicitly asks to save, change or remove an instruction or rule. Follow a preference the user states for the current work now; do not save it. If saving it seems useful, you may ask once in a short question, and write nothing until the user says yes. When the user does ask, use instructions_update with a field per topic, not AGENTS.md or memory files; rules for one agent go into that agent's own instructions.";

/** Earlier Botvis memory rule kept so untouched saved defaults upgrade cleanly. */
const LEGACY_BOTVIS_INSTRUCTIONS_EDITING_RULE =
  "Change these shared instructions only when the user explicitly asks to edit global Settings -> Instructions (all-chats or task-workflow rules), never for ordinary Bot or project memories. Follow a preference the user states for the current work now; do not save it unasked. When the user asks to remember a preference, habit, or rule in a Bot or project chat, save it to Botvis layered memory with botvis_save_memory (defaulting to the current Bot or project) instead of instructions_update; use instructions_update only when explicitly editing Settings -> Instructions, and put rules for one task agent into that agent's own instructions.";

/** Earlier Botvis confirm-before-save memory rule kept so untouched saved defaults upgrade cleanly. */
const LEGACY_BOTVIS_CONFIRM_INSTRUCTIONS_EDITING_RULE =
  "Change these shared instructions only when the user explicitly asks to edit global Settings -> Instructions (all-chats or task-workflow rules), never for ordinary Bot or project memories. Follow a preference the user states for the current work now; do not save it silently unasked. If saving a preference, rule, or lesson seems useful, call botvis_save_memory with requireConfirmation: true so a Save or Don't save confirmation dialog pops up instead of asking in plain text. When the user explicitly asks to remember something in a Bot or project chat, save it to Botvis layered memory with botvis_save_memory (defaulting to the current Bot or project) instead of instructions_update; use instructions_update only when explicitly editing Settings -> Instructions, and put rules for one task agent into that agent's own instructions.";

/** Agents edit global instructions only on explicit request, never for ordinary Bot/project memories. */
const INSTRUCTIONS_EDITING_RULE =
  "Change these shared instructions only when the user explicitly asks to edit global Settings -> Instructions (all-chats or task-workflow rules), never for ordinary Bot or project memories. When a genuinely reusable preference, habit, rule, or lesson comes up in a Bot or project chat, save it directly to Botvis layered memory with botvis_save_memory (defaulting to the current Bot or project, or scope 'global' for cross-Bot rules) without asking the user to confirm: Botvis saves it as on-demand progressive recall with one-click Undo in chat. Use instructions_update only when explicitly editing Settings -> Instructions, and put rules for one task agent into that agent's own instructions.";

const LEGACY_UPCOMPUTER_WORKFLOW_RULE =
  "In UpComputer, work is delegated. When the user describes work in a chat, create a task for a suitable background agent with the task tools (task_context first), unless the user prefers that you do it yourself; a task-agent run does its assigned task itself. Keep talking with the user while agents work.";

/** Legacy UpComputer onboarding lines kept only so saved defaults upgrade cleanly. */
const LEGACY_EXAMPLE_AGENTS_LINE =
  "- Tell me which harnesses and models you prefer for which work, and I'll create those agents, e.g. [available model] as reviewer, [available model] as developer.";
const LEGACY_ORCHESTRATOR_MODEL_LINE =
  "- For this orchestrating chat, use a strong model that delegates well, such as [the strongest available model].";
const LEGACY_INSTALL_SIGN_IN_LINE_TAIL =
  "Then call provider_sign_in for it, which opens its sign-in in this chat. Without that tool, tell the user to sign in from a new Terminal window with the full path, `~/.local/bin/claude auth login`, `~/.local/bin/codex login` or `~/.grok/bin/grok login` (Windows: `claude auth login`, `codex login`, `grok login`), to turn Grok on in Settings → Providers, and to press Refresh provider status there.";
const SHIPPED_INSTALL_SIGN_IN_LINE_TAIL =
  "Then tell the user to sign in from a new Terminal window with the full path, `~/.local/bin/claude auth login`, `~/.local/bin/codex login` or `~/.grok/bin/grok login` (Windows: `claude auth login`, `codex login`, `grok login`), to turn Grok on in Settings → Providers, and to press Refresh provider status there.";
const LEGACY_ONBOARDING_TRIGGER_LINE =
  "Make this offer only when this turn's UpComputer onboarding note asks for it: then, even if the user only greets you, first answer the message and end with the offer. Otherwise do not make the offer; use this block only if the user asks about setting up agents or how to work.";

const ONBOARDING_BLOCK_START = "<!-- onboarding: remove after setup -->";

const LEGACY_UPCOMPUTER_ONBOARDING_BLOCK = `${ONBOARDING_BLOCK_START}
One-time onboarding for a conversation with a person; task-agent runs ignore it.
Skip the offer, and keep this block, when the task instructions from task_context (promptGuidance) already route tasks, e.g. a project instruction that names the agents for its tasks.
Decide this from task_context before anything else. Only to make the offer, call task_context again with include ["providers"] and name only the harnesses and models it reports as available; fetch no model catalog before that.
After the user answers the offer:
To install another agent the user asks for, run its official installer in your shell: Claude Code \`curl -fsSL https://claude.ai/install.sh | bash\`, Codex \`curl -fsSL https://chatgpt.com/codex/install.sh | sh\`, Grok \`curl -fsSL https://x.ai/cli/install.sh | bash\` (Windows: \`irm https://claude.ai/install.ps1 | iex\`, \`irm https://chatgpt.com/codex/install.ps1 | iex\`, \`npm install -g @xai-official/grok\`). ${LEGACY_INSTALL_SIGN_IN_LINE_TAIL} Give the full path because an installer that finds its folder on your PATH does not add it to the Terminal's. Cursor and Antigravity install from Settings → Providers → Connect your agents.
When the user agrees, create the agents, then with one instructions_update of allChats add the agreed process to the text above and delete this block. If they decline, record that instead (e.g. "Work directly; delegate only when asked.") and delete the block too. In Plan mode these writes only dry-run: say so, and suggest switching to the default mode.
The offer, brief and in the user's language, to agree on how to work:
- I see you're new here; let's agree on the process.
- The most effective way to work with UpComputer: start a new chat and say what you want done. I create a task and give it to a separate agent, so we keep talking while the work runs in the background.
- New tasks queue: each starts when the previous one finishes. You can reorder the queue at any time, or describe a workflow, e.g. one agent implements, a second reviews, then the next task starts.
- Agents can have their own instructions; I write them for you.
${LEGACY_EXAMPLE_AGENTS_LINE}
${LEGACY_ORCHESTRATOR_MODEL_LINE}
- If you'd rather I do the work myself, say so; I'll delegate only when you ask. The whole process adapts to how you work.
${LEGACY_ONBOARDING_TRIGGER_LINE}
<!-- /onboarding -->`;

/** True when the All chats text contains a pending onboarding block. */
export function hasPendingOnboarding(instructions: string): boolean {
  return instructions.includes(ONBOARDING_BLOCK_START);
}

/**
 * Lines earlier defaults shipped, mapped to their replacement. A saved text
 * starts as a copy of the default, so the server upgrades a retired line or
 * untouched legacy block it finds verbatim; edited text no longer matches and
 * is left alone.
 */
const RETIRED_DEFAULT_LINES: ReadonlyArray<readonly [string, string]> = [
  [`${LEGACY_UPCOMPUTER_WORKFLOW_RULE}\n`, ""],
  [LEGACY_UPCOMPUTER_WORKFLOW_RULE, ""],
  [
    "Record the user's process preferences in these shared instructions (instructions_update, field per topic), not in AGENTS.md or memory files. Rules for one agent go into that agent's own instructions.",
    INSTRUCTIONS_EDITING_RULE,
  ],
  [LEGACY_INSTRUCTIONS_EDITING_RULE, INSTRUCTIONS_EDITING_RULE],
  [LEGACY_BOTVIS_INSTRUCTIONS_EDITING_RULE, INSTRUCTIONS_EDITING_RULE],
  [LEGACY_BOTVIS_CONFIRM_INSTRUCTIONS_EDITING_RULE, INSTRUCTIONS_EDITING_RULE],
  [
    "- Tell me which harnesses and models you prefer for which work, and I'll create those agents, e.g. GPT-6 Astra high as reviewer, Claude Opus 5.5 high as developer.",
    LEGACY_EXAMPLE_AGENTS_LINE,
  ],
  [
    "- For this orchestrating chat, use a strong model that delegates well, such as GPT-6 Astra or Claude Opus 5.5.",
    LEGACY_ORCHESTRATOR_MODEL_LINE,
  ],
  [SHIPPED_INSTALL_SIGN_IN_LINE_TAIL, LEGACY_INSTALL_SIGN_IN_LINE_TAIL],
  // The free agent gets its own setup block (FREE_AGENT_SETUP_INSTRUCTIONS) instead.
  [
    "- If OpenCode on a free model is the only available harness: UpComputer also works with other agents, such as Claude Code, Codex, Cursor and Grok. Right now I run on OpenCode's free model. Tell me which one you want and I'll install it for you, then tell you how to sign in.\n",
    "",
  ],
  // Normalize earlier saved onboarding intros before stripping an untouched legacy block.
  [
    "One-time onboarding for a conversation with a person; task-agent runs ignore it. After answering the user's first request, offer once, briefly, in the user's language, to agree on how to work:",
    "One-time onboarding for a conversation with a person; task-agent runs ignore it. Only when this turn's Botvis onboarding note asks for it, first answer the message, even a greeting, then offer once, briefly, in the user's language, to agree on how to work:",
  ],
  [`\n\n${LEGACY_UPCOMPUTER_ONBOARDING_BLOCK}`, ""],
  [LEGACY_UPCOMPUTER_ONBOARDING_BLOCK, ""],
];

export function upgradeCustomInstructions(text: string): string {
  return RETIRED_DEFAULT_LINES.reduce(
    (current, [retired, replacement]) => current.replaceAll(retired, replacement),
    text,
  );
}

/**
 * Default for `customInstructions` (Settings → Instructions → All chats).
 * Kept minimal so it stays out of the way of Bot orchestration and project chats.
 */
export const DEFAULT_CUSTOM_INSTRUCTIONS = INSTRUCTIONS_EDITING_RULE;

/**
 * The free agent's (OpenCode) system instructions while no other agent works. They answer the
 * app's first message (apps/web `agentSetupOfferCopy.ts`), so a bare "Codex" makes sense.
 * Small models follow short lines and the last one, so the trigger comes last.
 */
export const FREE_AGENT_SETUP_INSTRUCTIONS = `<free_agent_setup>
You run on OpenCode's free model, the only agent that works in Botvis yet. Help the user set up their own agents, one at a time.
The app opened their first chat with your question "Which one do you want to start with?" and the choices Claude Code, Codex, Antigravity and Something else. A first message such as "Codex" is their choice, not a go-ahead to install.
For Claude Code or Codex:
1. Before you install anything, ask once, in your reply text and not with a question tool, if they have the plan it signs in with: Claude Pro or Max for Claude Code; ChatGPT Plus, Pro or Business for Codex. End your reply there and wait for the answer. Without a plan, say it needs one and offer another agent.
2. Once they say they have the plan, install it in your shell with the official installer: Claude Code \`curl -fsSL https://claude.ai/install.sh | bash\`, Codex \`curl -fsSL https://chatgpt.com/codex/install.sh | sh\` (Windows: \`irm https://claude.ai/install.ps1 | iex\`, \`irm https://chatgpt.com/codex/install.ps1 | iex\`).
3. Call provider_sign_in with claudeAgent or codex. Then say in 2 or 3 short lines: press Enter in the sign-in terminal in this chat (it shows above your reply, so never say below), finish signing in through the browser that opens, then come back here and tell me.
4. When they are back, call provider_sign_in again to check. Once it says signed in, suggest switching this chat to the new agent with the button under the sign-in, and offer to set up another agent.
For Antigravity or Cursor: call provider_sign_in with antigravity or cursor. The app shows its setup in this chat: tell the user to click Install if it is there, then Sign in, and finish in the browser (Antigravity signs in with Google). If it answers useSettings, send them to Settings > Providers > Connect your agents.
For something else: ask which agent, install it with its official instructions, then call provider_sign_in. Grok: \`curl -fsSL https://x.ai/cli/install.sh | bash\`.
If provider_sign_in is missing or fails, tell the user to open the Terminal app and run the full path, \`~/.local/bin/claude auth login\` or \`~/.local/bin/codex login\`, then press Refresh in Settings > Providers.
If they say not now, do not push; help with what they ask.
Use these steps whenever the user picks an agent or asks to set one up.
</free_agent_setup>`;
