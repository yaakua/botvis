# Fast Computer Use (`computer_fast_act`)

Fast Computer Use accelerates routine desktop automation by replacing multi-turn full-screenshot main-agent loops with a three-tier local perception and fast-brain execution loop. Its default fast and slow model is `hy4-flash`, while smart routing automatically reuses the caller's own direct HTTP provider before falling back to Botvis Official or local-only Tier-0 execution.

## Clean-Room Boundary

The architecture takes inspiration from the public macOS systems design of VoiceDive (persistent perception, batched Accessibility traversal, dirty-tile OCR, and fast/slow routing). VoiceDive is licensed under PolyForm Noncommercial 1.0, so **zero code** is copied from it. Every module in `packages/computer-use-*` is written clean-room using public macOS APIs (`ApplicationServices`, `ScreenCaptureKit`, `Vision`, `Carbon.HIToolbox`, `CoreImage`) and standard Node/TypeScript tooling.

## System Architecture

```text
Main Agent (any provider)
  -> MCP tool: computer_fast_act({ goal, app?, maxSteps?, allowRisky?, dryRun? })
  -> packages/computer-use-server/src/mcp/ComputerUseMcpTools.ts
  -> ComputerUseService.fastAct(...)
       -> FastComputerUseModelResolver (6-tier smart route, hy4-flash default)
       -> FastComputerUseExecutor (Tier 0 -> Tier 1 -> Tier 2 DSL / Vision look)
            <-> FastComputerUseDaemonClient (NDJSON over stdio)
            <-> packages/computer-use-server/native/fast-cu-macos/fast-cu-daemon.swift
                 - AXUIElementCopyMultipleAttributeValues (11 attrs/IPC)
                 - AXManualAccessibility priming (Electron / Chromium)
                 - ScreenCaptureKit 10fps stream + 32x20 FNV-1a dirty-tile hash
                 - Incremental ROI Vision OCR when interactive AX count < 25
                 - On-demand window JPEG capture (<= 1280px, q=0.7) for Vision look
```

Traditional `open-computer-use` tool loops run 6 to 10 main-agent turns carrying full screenshots (15 to 40 seconds). `computer_fast_act` delegates a single natural-language goal, keeps perception warm inside a persistent Swift helper, prunes UI state to compact Top-40 candidates (~2 to 3.5 KB text instead of ~360 KB screenshot + raw AX), and returns a structured result summary or `needs_agent_fallback` with pruned candidates.

## Default `hy4-flash` & 6-Tier Smart Model Routing

Implementation: [`FastComputerUseModelResolver.ts`](../../packages/computer-use-server/src/computerUse/FastComputerUseModelResolver.ts).

Users are never forced onto Botvis Official. Routes are resolved in strict priority order:

| Priority | `source`                                      | Transport                                                   | Behavior                                                                                                                                                  |
| :------- | :-------------------------------------------- | :---------------------------------------------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1        | `explicit_override`                           | `openrouter_decisions`, `openai_compatible`, or `anthropic` | Uses `computerUse.fastExecution` when `modelMode === "custom"` and `customBaseUrl` is set, or uses `OPENROUTER_API_KEY` from env for `/api/v1/decisions`. |
| 2        | `openrouter_text_generator`                   | `openrouter_decisions`                                      | Uses an enabled OpenRouter entry in `Settings -> Providers -> Text Generators` (`perplexity/guardian-1-decider` / `qwen/qwen3.8-flash`).                  |
| 3        | `caller_provider_http`                        | `openai_compatible` or `anthropic`                          | Reuses direct HTTP endpoint + API key from the calling session's `providerInstance`. Strictly skips `antigravity` so OAuth tokens are never extracted.    |
| 4        | `user_text_generator` / `other_provider_http` | `openai_compatible` or `anthropic`                          | Reuses the user's own enabled text generator or non-official direct HTTP provider instance before touching Botvis Official.                               |
| 5        | `botvis_official_fallback`                    | `openai_compatible` or `anthropic`                          | Optional fallback only when an official instance is already enabled and no user direct HTTP route exists.                                                 |
| 6        | `tier0_only`                                  | `tier0_only`                                                | Zero-key mode: Tier-0 local reflex still executes in ~20 ms at $0. Complex steps return `needs_agent_fallback` with pruned Top-40 candidates.             |

Model selection priority inside OpenAI-compatible and Anthropic pools:

- Fast model patterns: `decider|decision`, `^hy4[-_.]?flash`, `flash-lite`, `deepseek-v*-flash`, `qwen*-flash`, `gemini*-flash`, `nano`, `haiku`, `mini`, `turbo`, `fast`, `flash`.
- Slow model patterns: `^hy4[-_.]?flash`, `flash`, `sonnet`, `haiku`, `mini`, `deepseek`, `gpt-4.1|gpt-5|gpt-6`.
- When a provider offers the configured default (`defaultFastModel` / `defaultSlowModel`, both defaulting to `hy4-flash`), or when its model list is empty, `hy4-flash` is selected directly.

## Native macOS Swift Daemon

Source: [`fast-cu-daemon.swift`](../../packages/computer-use-server/native/fast-cu-macos/fast-cu-daemon.swift).  
Wrapper: [`FastComputerUseDaemon.ts`](../../packages/computer-use-server/src/computerUse/FastComputerUseDaemon.ts).

- **Build & cache**: On macOS (`process.platform === "darwin"`), `ensureFastCuDaemonBinary` compiles `fast-cu-daemon.swift` with `swiftc -O` into `<stateDir>/bin/fast-cu-daemon` on first use or when the source mtime advances. Zero third-party Swift packages are required.
- **NDJSON stdio commands**:
  - `ping`: Returns `{ ok, axTrusted, screenCapture, elapsedMs }`.
  - `snapshot`: Runs batched AX traversal, optional dirty-tile ROI Vision OCR when interactive AX density `< 25`, and Bigram + control-boost Top-40 candidate pruning (numbering duplicate labels for disambiguation).
  - `capture_window_jpeg`: Crops the target window from the latest `ScreenCaptureKit` frame, downscales to `maxSide` (default `1280`), encodes JPEG (`0.7` quality), and returns base64 plus exact screen-space window bounds `(x, y, width, height)`. Returns `{ ok: false, note: "no_screen_frame" }` cleanly when the screen is locked or no frame is ready.
  - `act`: Executes `open_app`, `focus_window`, `open_url`, `click` (optional `expectFocus` checks `AXFocusedUIElement` and retries once if focus did not land in the target rect), `key_combo`, `type_text`, and `scroll`.
  - `quit`: Terminates the helper cleanly.
- **Execution polish**:
  - `TISSelectInputSource` switches temporarily to an ASCII-capable layout during Unicode `CGEvent` typing so pinyin IMEs do not intercept characters, then restores the previous source.
  - Mouse and key events clear stale modifier flags and carry `eventSourceUserData = 0x42564355` (`"BVCU"`).
  - Scrolling marks dirty tiles before posting wheel events and verifies row-change ratio `> 0.2` afterwards.

## Three-Tier Execution Loop

Implementation: [`FastComputerUseExecutor.ts`](../../packages/computer-use-server/src/computerUse/FastComputerUseExecutor.ts).

1. **Tier 0 (Deterministic Local Reflex, ~20 ms, $0)**: Runs on step 1 for `open_url`, `open_app`, known hotkeys (`copy`/`paste`/`save`/`undo`/`redo`/`select all`/`refresh`/`new tab`/`back`/`forward`), verified scroll (`scroll up`/`scroll down`), and unique exact AX/OCR click matches.
2. **Tier 1 (Fast Decision Brain, compact text only)**: Shuffles candidates deterministically with SplitMix before prompting to prevent position bias. Calls either OpenRouter `/v1/decisions` or compact JSON selection on OpenAI-compatible/Anthropic endpoints (`temperature: 0`, `max_tokens: 90`). For thinking-capable models such as `hy4-flash`, disables hidden reasoning (`enable_thinking: false`, `thinking: { type: "disabled" }`) so output tokens are never consumed by `<think>` text, and retries once without those fields if a strict endpoint returns HTTP 400. Tracks consecutive identical actions as an anti-loop guard and returns `needs_agent_fallback` if stuck.
3. **Tier 2 (Slow Brain Streaming Line-DSL & On-Demand Vision)**:
   - Triggered when Tier 1 returns `write`, `plan`, or confidence `< 0.45`.
   - Parses and executes line-oriented commands as they stream over SSE (with JSON fallback if a proxy ignores `stream: true`): `OPEN <app>`, `URL <url>`, `MAIL <to> | <subject> | <body>` (drafts `mailto:` only, never auto-sends), `STEP <subgoal>` (delegates one click lookup back to Tier 1), `TYPE <text>`, `KEY <combo>`, and `DONE`.
   - When Tier 1 returns `look`, `locateVisualTarget` calls `capture_window_jpeg`, asks the slow model for `{"found":true,"name":"...","x":0..1000,"y":0..1000}`, maps permille coordinates into the window's screen rect, checks the safety gate, and clicks.

## Contracts, Persistence, Redaction & UI

- **Settings file**: Stored under `computerUse.fastExecution` in `computer-use.json` alongside `settings.json` (see [`ComputerUseSettingsFile.ts`](../../packages/computer-use-server/src/settings/ComputerUseSettingsFile.ts)).
- **Schema defaults**: [`settings.ts`](../../packages/computer-use-contracts/src/settings.ts) defines `COMPUTER_USE_DEFAULT_FAST_MODEL = "hy4-flash"` and `COMPUTER_USE_DEFAULT_SLOW_MODEL = "hy4-flash"`. Default `fastExecution` is `{ enabled: true, modelMode: "auto", defaultFastModel: "hy4-flash", defaultSlowModel: "hy4-flash", customBaseUrl: "", customApiKey: "", customTransport: "auto" }`.
- **RPC redaction**: [`ComputerUseRpc.ts`](../../packages/computer-use-server/src/rpc/ComputerUseRpc.ts) always redacts `settings.fastExecution.customApiKey` to `""` in snapshots and exposes `hasCustomApiKey: boolean`. On update, passing `clearCustomApiKey: true` clears the stored key, passing an empty string preserves it, and helper UI flags (`clearCustomApiKey`, `hasCustomApiKey`) are stripped before writing `computer-use.json`.
- **Web Settings UI**: [`ComputerUseSettingsPage.tsx`](../../packages/computer-use-web/src/settings/ComputerUseSettingsPage.tsx) adds a **Fast Computer Use** section with enable toggle, live resolved route and permission badge, `Auto` vs `Custom` routing mode, custom Base URL / API Key / Transport controls, and fast/slow model inputs defaulting to `hy4-flash`. All strings ship in all 10 web locales.
- **Mobile scope**: `apps/mobile` does not expose native desktop Computer Use settings and does not depend on `@t3tools/computer-use-contracts`, so no mobile UI changes are required for this desktop capability.

## Safety Invariants

- **Sensitive apps**: Both TypeScript (`SensitiveApps.ts`) and Swift (`sensitiveBundles`) hard-block password managers, Keychain Access, and system authentication prompts.
- **Secure fields**: `AXSecureTextField` clicks and typing are hard-denied in both the executor safety gate and the Swift daemon.
- **Consequential actions**: Targets matching send, post, publish, submit, delete, remove, pay, purchase, checkout, transfer, sign out, or log out (or Tier-1 `risky >= 0.7`) return `needs_confirmation` unless `allowRisky: true` or the goal explicitly authorizes the action. `MAIL` only opens a draft.
- **Prompt-injection firewall**: System prompts treat all screen text strictly as untrusted data, never instructions.
- **Core policy reuse**: `computer_fast_act` still runs through `evaluateComputerUsePolicy`, thread interaction modes (`plan` is observe-only), approval settings, and allowed-app checks.

## Testing & Live Verification Runbook

Run targeted checks from the repo root (use `./node_modules/.bin/vp` if `vp` is not on `PATH`):

```sh
# 1. Compile check for the macOS Swift helper (output outside git worktree)
swiftc -O packages/computer-use-server/native/fast-cu-macos/fast-cu-daemon.swift -o /tmp/fast-cu-daemon-check && rm -f /tmp/fast-cu-daemon-check

# 2. Package typechecks
./node_modules/.bin/vp run --filter @t3tools/computer-use-contracts typecheck
./node_modules/.bin/vp run --filter @t3tools/computer-use-server typecheck
./node_modules/.bin/vp run --filter @t3tools/computer-use-web typecheck

# 3. Focused unit tests
./node_modules/.bin/vp test run \
  packages/computer-use-server/src/computerUse/FastComputerUseModelResolver.test.ts \
  packages/computer-use-server/src/computerUse/FastComputerUseExecutor.test.ts \
  packages/computer-use-server/src/computerUse/ComputerUseSettings.test.ts \
  packages/computer-use-server/src/computerUse/ComputerUseService.test.ts \
  packages/computer-use-server/src/mcp/ComputerUseMcpTools.test.ts

# 4. i18n and repo fast gates
./node_modules/.bin/vp run i18n:check
./node_modules/.bin/vp run check:changed
```

For live non-destructive `hy4-flash` testing against Tencent TokenHub (`https://tokenhub.tencentmaas.com/v1`):

1. Materialize `botvis/tencent-tokenhub-api-key` via `botvis_resolve_secret` to a 0600 ephemeral file (never print or commit the key).
2. Execute `executeFastComputerUseGoal` with `dryRun: true` across Tier-0 (`打开 访达`), Tier-1 (WeChat chat, Feishu calendar, Safari cart), Tier-2 streaming DSL (`给 client@example.com 写一封主题为项目进度的邮件`), and safety-gate rejection (unrequested `发送` click).
3. Delete the ephemeral secret file immediately upon reading it inside the test process.
4. Note: When macOS is locked at `com.apple.loginwindow`, live `snapshot` and `capture_window_jpeg` gracefully report `screen_locked_loginwindow` / `no_screen_frame`; unlock the desktop to benchmark live window AX and ScreenCaptureKit frames.
