<div align="center">
  <img src="./assets/prod/botvis-icon.svg" alt="Botvis" width="76" height="76" />
  <h1>Botvis</h1>
  <p>
    <strong>A local-first, Bot-first multi-agent project control plane and native desktop workspace for coding agents.</strong>
  </p>

  <p>
    <a href="https://github.com/yaakua/botvis/releases"><img src="https://img.shields.io/github/v/release/yaakua/botvis?label=release" alt="Latest release" /></a>
    <a href="./LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue.svg" alt="License: MIT" /></a>
    <img src="https://img.shields.io/badge/desktop-Go%20%2B%20Wails%20v3-00ADD8" alt="Desktop: Go + Wails v3" />
    <img src="https://img.shields.io/badge/agents-Claude%20Code%20%7C%20Codex%20%7C%20Antigravity%20%7C%20Cursor%20%7C%20OpenCode%20%7C%20ACP-6E56CF" alt="Multi-agent support" />
  </p>

  <p>
    <strong>English</strong> ·
    <a href="./docs/i18n/README.zh-CN.md">简体中文</a> ·
    <a href="./docs/i18n/README.ja.md">日本語</a> ·
    <a href="./docs/i18n/README.ko.md">한국어</a> ·
    <a href="./docs/i18n/README.fr.md">Français</a> ·
    <a href="./docs/i18n/README.de.md">Deutsch</a> ·
    <a href="./docs/i18n/README.es.md">Español</a> ·
    <a href="./docs/i18n/README.pt-BR.md">Português</a> ·
    <a href="./docs/i18n/README.ru.md">Русский</a> ·
    <a href="./docs/i18n/README.it.md">Italiano</a>
  </p>

  <p>
    <a href="https://botvis.dev">Website</a> ·
    <a href="https://github.com/yaakua/botvis/releases">Releases</a> ·
    <a href="./docs/PROJECT_REQUIREMENTS_AND_TECHNICAL_PLAN.md">Requirements &amp; Architecture</a> ·
    <a href="./docs/WAILS_DESKTOP_ARCHITECTURE.md">Wails Desktop</a> ·
    <a href="./docs/RELAY_AND_MOBILE_PROTOCOL.md">Relay &amp; Mobile Protocol</a> ·
    <a href="./docs/README.md">Docs</a>
  </p>
</div>

---

Botvis is an open-source, local-first control plane and native desktop app for running Claude Code, Codex, Antigravity, Cursor, OpenCode, Grok Build, Pi, Kiro, Muse Code, fx, and ACP agents across dozens or hundreds of repositories.

Built on the open-source foundation of [T3 Code](https://github.com/pingdotgg/t3code) and [Up.computer](https://github.com/krl-gr/upcomputer), Botvis reimagines how developers work with multiple coding agents at scale: instead of managing isolated threads inside one repository at a time, you start with **growable, project-independent Bots** that understand your portfolio, evolve layered memory and a knowledge ontology graph, spawn dynamic sub-executors on demand, hand off work cleanly across providers, and enforce security approvals locally.

## Core Design Philosophy: How Botvis Differs from T3 Code

Traditional AI coding GUIs (including upstream T3 Code) are **project-first and thread-first**: you pick a single repository, open a thread bound to a single provider session, and track work window by window. That model breaks down once you maintain tens or hundreds of heterogeneous websites, apps, services, and infra repos.

Botvis flips the entry point to **Bot-first, portfolio-wide orchestration** while keeping strict per-project execution boundaries:

```text
User ──▶ Bot (Instructions + Skills + 5-Layer Memory + Knowledge Ontology + Project Scope)
           │
           ├──▶ Direct Unbound Chat (architecture, triage, cross-repo planning)
           ├──▶ @Project Targeted Execution (worktree lease + project memory + permission ceiling)
           └──▶ Portfolio Fan-Out (dynamically spawns per-task Runs / Sub-agents across scoped repos)
```

### Key Architectural Differences

| Dimension                                | Upstream T3 Code                                                                 | Botvis                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| ---------------------------------------- | -------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Primary Paradigm**                     | Project-first & thread-first: open a repo, start a provider-bound thread.        | **Bot-first control plane**: start in your Bot Hub. Bots exist independently of any single repo, support `@Bot` / `@Project` routing, unbound chat, and portfolio fan-out, and dynamically spawn temporary executors without a forced rigid org-chart.                                                                                                                                                                                                                  |
| **Desktop Runtime**                      | Electron + bundled Chromium (~200-350 MB bundle, multi-process Chromium memory). | **Native Go + Wails v3** (`apps/desktop-wails`) using the OS WebView (`WKWebView`, `WebView2`, `WebKitGTK`) + embedded pure-Go control plane + SQLite WAL. Supports `--standalone` pure-Go mode, full-upstream Node federation mode, and headless `botvis-server`.                                                                                                                                                                                                      |
| **Project Discovery & Registry**         | Manual workspace addition.                                                       | **3-level bounded directory scanner** (`packages/botvis-discovery`) with confidence evidence scoring, external IDE/CLI importer (VS Code, Cursor, Codex, Claude Code, OpenCode, T3 Code, Paseo, Orca), health probes, and strict separation of auto-detected `derivedTags` from user-owned `userTags`, aliases, and logos.                                                                                                                                              |
| **Memory & Knowledge Ontology**          | Per-thread / per-bot prompt context.                                             | **5-layer memory model** (`Global Shared`, `Bot`, `Project Shared`, `Conversation`, `Task`) with governed evolution proposals (silent routine facts; confirmation gates on conflicts, forgetting, and promotion) + auto-discovered **Knowledge Ontology Graph** (`product_line`, `project`, `environment`, `conversation`, `decision`, `bot`, `concept`) with typed relations (`depends_on`, `deploys_to`, `consumes_api`, `shares_infra`, `decided_in`, `supersedes`). |
| **Cross-Provider Continuity & Accounts** | Session lives inside one chosen provider.                                        | Decoupled user-visible `conversationId` with structured **Context Bundles**, git worktree leases, local provider account discovery, real-time quota panels, and automatic account failover (`AccountAutoSwitchService`).                                                                                                                                                                                                                                                |
| **Secrets & Governance**                 | Provider credentials & turn permission modes.                                    | **Encrypted Local Secret Vault** (`AES-256-GCM` + `scrypt`, `0600` local store) with per-Bot/per-Skill ACLs, runtime secret resolution, automatic output redaction, risk-action approval gates, and immutable append-only audit logs.                                                                                                                                                                                                                                   |
| **State Projections**                    | Thread & task views per workspace.                                               | **One source of truth, multiple projections**: SQLite WAL + append-only event stream projecting simultaneously into Bot Hub, Global Inbox (Needs-Action priority, independent read receipts, idempotent batch actions), Attention Drawer, Schedules, Portfolio, Ontology, Vault, and Approvals.                                                                                                                                                                         |
| **Remote & Mobile Decoupling**           | Upstream relay coupling.                                                         | Zero-inbound-port **Relay & Mobile Protocol v1** (`apps/desktop-wails/internal/{auth,relay,gateway}`) with rotating 12h HMAC desktop bootstrap tokens, one-time pairing codes (`XXXX-XXXX-XXXX-XXXX`), and SHA-256 scoped Device Bearer tokens (`bv_dev_*`).                                                                                                                                                                                                            |

## Key Features

- **Bot-First Hub & Dynamic Executor Dispatch**: Start with a single editable and deletable default Bot (`Botvis`) instead of a hardcoded multi-role hierarchy, or create specialized Bots on demand. Each Bot owns custom instructions, skills, project scope (`all`, `filter`, or `explicit`), and exclusive cron schedules that dynamically inherit its latest memory and skills. When dispatching work, a Bot spawns temporary executors with tailored role prompts, provider/model choices, and permission ceilings.
- **5-Layer Memory & Knowledge Ontology Graph**: Memory is cleanly isolated across `Global Shared`, `Bot`, `Project Shared`, `Conversation`, and `Task` scopes. Routine facts are captured quietly, while conflicting updates, memory forgetting, and cross-project promotions surface interactive proposals for user approval. Botvis also indexes repositories and deployment configs (Docker, Kubernetes, Vercel, Cloudflare Workers, Fly.io, GitHub Actions, CNB CI) into a visual Ontology Graph linking projects, environments, decisions, and conversations.
- **Automatic Project Discovery & Portfolio Health**: Point Botvis at your root directories to scan up to 3 levels deep with exclusion rules, confidence evidence, framework/logo detection, and pending candidate review. Import existing workspaces from VS Code, Cursor, Codex, Claude Code, OpenCode, T3 Code, Paseo, and Orca, while keeping user tags and icons permanently safe from re-scans.
- **Cross-Provider Handoff & Multi-Account Quota Brokering**: Keep one user-visible conversation while handing execution off between Claude Code, Codex, Antigravity, OpenCode, Cursor, Grok Build, Pi, Kiro, Muse Code, fx, and ACP providers via versioned `HandoffContext` bundles (goals, decisions, base commits, diff artifacts, test artifacts, and redacted secrets). Track local provider accounts and quota windows side by side with lease-based concurrency control and automatic failover.
- **Encrypted Secret Vault, Approvals & Audit Trail**: Store API keys, tokens, passwords, and SSH secrets locally in an AES-256-GCM vault with Bot/Skill access policies. High-risk operations (`modify_code`, `git_push`, `deploy`, `delete_resource`, `outbound_message`, `policy_change`) pass through configurable approval policies and write immutable audit records.
- **Native Go + Wails v3 Desktop & Remote Protocol**: Built without bundled Chromium for fast startup and low memory overhead. Desktop privileged IPC uses pre-head script injection guarded by a per-process 256-bit nonce (`X-Botvis-Bridge-Nonce`), and remote mobile/web access connects over an outbound-only framed tunnel with scoped Bearer tokens.

## System Architecture

```text
+-----------------------------------------------------------------------------+
|  Native Desktop (Wails v3 + OS WebView)  |  Browser / Remote / Mobile UI    |
|  apps/desktop-wails (Go)                 |  apps/web (React 19 + TanStack)  |
+------------------------------------+----------------------------------------+
                                     | HTTP / SSE / WebSocket / Nonce IPC
+------------------------------------v----------------------------------------+
|  Control Plane & Extension Runtime                                          |
|  - Pure-Go Control Plane (apps/desktop-wails/internal/*):                   |
|    gateway, auth, relay, discovery, router, inbox, scheduler, execution,    |
|    governance, vault, sqlite WAL store                                      |
|  - Node Effect Server (apps/server + packages/botvis-server):               |
|    orchestration-v2, Event Sink, CheckpointStore, MCP toolkits, SQLite WAL  |
|  - Shared Botvis Domain Engines (packages/botvis-{contracts,discovery,      |
|    execution,web})                                                          |
+------------------------------------+----------------------------------------+
                                     | Provider Adapters + Worktree Leases
+------------------------------------v----------------------------------------+
|  Claude Code · Codex · Antigravity · Cursor · OpenCode · Grok · Pi · ACP    |
|  Local State (~/.botvis / BOTVIS_HOME): SQLite WAL, Vault, Artifacts, Backups|
+-----------------------------------------------------------------------------+
```

## Repository Layout

- `apps/desktop-wails`: Native Go + Wails v3 desktop app (`dev.botvis.desktop`), pure-Go control plane, headless `botvis-server`, SQLite WAL persistence, and Relay & Mobile Protocol v1 implementation.
- `apps/web`: React 19 + TanStack Router + Tailwind CSS 4 web and desktop UI.
- `apps/server`: Node.js Effect server powering event-sourced orchestration, multi-provider drivers, git checkpointing, MCP toolkits, and extension endpoints.
- `packages/botvis-contracts`: Effect Schemas and domain types for projects, bots, 5-layer memory, ontology graph, tasks, handoffs, accounts, approvals, secret vault, and backups.
- `packages/botvis-discovery`: 3-level project directory scanner, health probes, ontology discovery, and `@Bot` / `@Project` intent router.
- `packages/botvis-execution`: Projection DB, orchestrator, context assembler, handoff service, account broker, worktree lease manager, ontology store, governance store, schedule store, encrypted AES-256-GCM secret vault, and backup/migration engine.
- `packages/botvis-server`: `BOTVIS_SERVER_FEATURE` wiring SQLite migrations (`botvis.core`), HTTP/RPC routes, onboarding, and Bot chat bridge into `apps/server`.
- `packages/botvis-web`: `BOTVIS_WEB_FEATURE` providing Bot Hub, Portfolio, Global Inbox, Schedules, Accounts, Approvals, Knowledge Ontology Graph, and Secret Vault views.
- `packages/provider-*`, `packages/tasks-*`, `packages/computer-use-*`, `packages/contracts`, `packages/shared`, `packages/client-runtime`: Shared schemas, provider adapters, background task primitives, browser automation, and client runtime.
- `docs`: Requirements & technical plan, Wails desktop architecture, Relay & Mobile protocol spec, branding policy, user guides, and operations runbooks.

## Getting Started

### Option 1: Prebuilt Desktop Releases

Download native builds from [GitHub Releases](https://github.com/yaakua/botvis/releases) or [botvis.dev](https://botvis.dev) (macOS Apple Silicon/Intel, Windows x64, Linux x64).

Connect your coding agents in **Settings -> Providers**:

- **Codex**: Sign in with ChatGPT in **Settings -> Providers**, or install [Codex CLI](https://developers.openai.com/codex/cli) and run `codex login`.
- **Claude Code**: Install [Claude Code](https://claude.com/product/claude-code) and run `claude auth login`.
- **Cursor**: Sign in from **Settings -> Providers -> Cursor**, or set `CURSOR_API_KEY`.
- **OpenCode**: Install [OpenCode](https://opencode.ai) and run `opencode auth login`.
- **Grok Build**: Install the [Grok Build CLI](https://x.ai/cli) and run `grok login`.
- **Antigravity, Pi, Kiro, Muse Code, fx, and ACP Registry**: Configure from **Settings -> Providers** (see [provider setup](./docs/user/install.md#providers)).

### Option 2: Run From Source

**Prerequisites**: Node.js `24.13.1` or newer, `pnpm` (`pnpm@12.14.0` via Corepack), Go `1.26+` (for native Wails v3 desktop builds), Git, and at least one coding agent CLI.

```bash
# 1. Install workspace dependencies
pnpm install

# 2. Start web + Node server in dev mode
pnpm run dev

# 3. Or launch the native Go + Wails v3 desktop app in dev mode
pnpm run dev:desktop

# 4. Or run the Wails desktop app in standalone pure-Go mode (no Node upstream)
node scripts/build-wails-desktop.mjs --dev --standalone
```

Additional build and test commands:

```bash
# Build native Wails desktop bundle for the host OS (macOS -> dist/wails/Botvis.app)
pnpm run build:desktop

# Run Go control plane & desktop tests with race detector
pnpm run test:desktop:wails

# Verify Botvis brand identity checks
node scripts/check-branding.ts
```

Local-first state lives under `~/.botvis` by default (`BOTVIS_HOME`, with backward-compatible `UPCOMPUTER_*` and `T3CODE_*` env aliases). See [docs/operations/development.md](./docs/operations/development.md) and [docs/WAILS_DESKTOP_ARCHITECTURE.md](./docs/WAILS_DESKTOP_ARCHITECTURE.md) for details.

## Upstream Attribution & Acknowledgements

Botvis is built upon the open-source foundation of **[T3 Code](https://github.com/pingdotgg/t3code)** (by [T3 Tools Inc.](https://github.com/pingdotgg)) and **[Up.computer](https://github.com/krl-gr/upcomputer)** (by [Kirill Gurianov](https://github.com/krl-gr)).

We are sincerely grateful to the **T3 Code** authors and **Up.computer** maintainers and contributors for designing and open-sourcing the event-sourced Effect orchestration engine, multi-provider adapter architecture, hidden git-ref checkpointing, and extensible feature composition system that made Botvis possible.

By design, internal package scopes (`@t3tools/*`), core compatibility environment prefixes (`T3CODE_*`), and core wire/pairing identifiers remain aligned with upstream, while all user-facing branding, native Go + Wails v3 runtime, and the Botvis multi-project control plane (`packages/botvis-*`, `apps/desktop-wails`) are developed and maintained independently by Botvis. See [docs/branding.md](./docs/branding.md).

## License & Brand Notice

Botvis is released under the **MIT License**, consistent with upstream T3 Code and Up.computer. See [LICENSE](./LICENSE) (preserving copyright notices for **T3 Tools Inc.** and **Kirill Gurianov**, alongside **yaakua / Botvis Contributors**) and [third-party-licenses/](./third-party-licenses/).

The MIT License grants permissions for the source code and does not grant trademark or brand rights to the T3 Code, Up.computer, or Botvis names, logos, or visual identities. Botvis is an independent open-source project and is not affiliated with or endorsed by T3 Tools Inc. or Up.computer.

## Code Signing Policy

- **macOS**: Signed with Developer ID Application and notarized via Apple Notary Service.
- **Windows**: Free code signing provided by [SignPath.io](https://signpath.io/), certificate by [SignPath Foundation](https://signpath.org/).
- Full policy, maintainer roles, and privacy statement: [Code signing policy](./SECURITY.md#code-signing-policy).

## Contributing & Feedback

Contributions, bug reports, and architecture discussions are welcome!

- Issues & feature requests: [github.com/yaakua/botvis/issues](https://github.com/yaakua/botvis/issues)
- Contribution guide: [CONTRIBUTING.md](./CONTRIBUTING.md)
- Security policy: [SECURITY.md](./SECURITY.md)
