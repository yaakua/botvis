# Botvis Phase 0 Codebase Audit & Architecture Plan

- **Product / Brand:** `Botvis` (`botvis.dev`)
- **Fork Repository (`origin`):** `git@github-yaakua:yaakua/botvis.git` (`https://github.com/yaakua/botvis`)
- **Upstream Base (`upstream`):** `https://github.com/krl-gr/upcomputer` (Up.computer, which is itself a thin-branded fork of `pingdotgg/t3code`)
- **Pinned Base Commit:** `714b9ec506f3ac53d30f338c412032fa40906224` (`chore(release): prepare core-v0.0.41`, `2026-11-25`)
- **Active Branch:** `main` (clean, synced with `origin/main`)
- **Push Access Verified:** `git push --dry-run origin main` succeeds via SSH alias `github-yaakua` (`Hi yaakua!`). Note: HTTPS push via default `gh` credential failed because active `gh` account is `Yang-Kui-CTF`; keeping `origin` on `git@github-yaakua:yaakua/botvis.git` avoids disturbing global `gh` auth.

---

## 1. Monorepo, Toolchain & Licensing

| Item                                | Verified Value                                                                                                                                                                 |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Workspace root name                 | `@t3tools/monorepo` (48 workspace projects; `apps/mobile` excluded in `pnpm-workspace.yaml`)                                                                                   |
| Package manager                     | `pnpm@12.14.0` (managed via Corepack; `pnpm-workspace.yaml` with `catalog:` and `allowBuilds`)                                                                                 |
| Build / Test / Lint / Typecheck CLI | **Vite+** (`vite-plus@1.4.0`, binary `vp` via `pnpm exec vp` or `pnpm run ...`) + `@effect/tsgo@0.67.1` (`effect-tsgo tsrs --noEmit`)                                          |
| Node.js                             | `package.json` engines `26.13.1`, `apps/server` `>=24.10`, README `>=24.13.1`. Verified locally on **Node `v24.14.0`** (`arm64` macOS).                                        |
| Rust (optional native helper)       | `cargo 1.90.0` available (`native/resource-monitor`)                                                                                                                           |
| Server / Contracts framework        | **Effect v4.1.3** (`effect/Effect`, `effect/Schema`, `effect/Layer`, `effect/rpc`, `effect/http`, `effect/sql/SqlClient`)                                                      |
| Database engine                     | **SQLite WAL** via Node built-in `node:sqlite` wrapped by `@t3tools/shared/nodeSqliteClient` (`apps/server/src/persistence/Sqlite.ts`)                                         |
| Frontend framework                  | **React 19.3** + **TanStack Router** (`@tanstack/react-router`) + **Tailwind CSS 4** + **Base UI** (`@base-ui/react`) + **Zustand** + `@effect/atom-react` + `gt-react` (i18n) |
| Desktop shell                       | **Electron 44.10.1** + **electron-builder 26.16.1** (`apps/desktop`, packaged via `scripts/build-desktop-artifact.ts`)                                                         |

### License & Trademark Preservation

- Preserve `LICENSE` MIT notice verbatim: `Copyright (c) 2026 T3 Tools Inc.` and `Copyright (c) 2026 Kirill Gurianov`, appending Botvis copyright notice if desired.
- Preserve `third-party-licenses/` and `third-party-licenses.config.json` and `packages/tasks-web/src/bots/portraits/art/{LICENSE,NOTICE}`.
- **Trademark boundary:** Per `README.md` and `docs/branding.md`, the MIT license does not grant rights to the "Up.computer" or "T3 Code" names/logos. Botvis must replace all **user-facing** brand strings, app IDs, URL schemes, profile directories, and icons with `Botvis` / `botvis.dev`, while keeping **internal** identifiers (`@t3tools/*` scopes, `T3CODE_*` env vars, wire/pairing protocols) intact so `upstream` merges remain cheap.

---

## 2. Desktop Shell & Cross-Platform Packaging

- **Entry & Main Process:** `apps/desktop/src/main.ts` -> `apps/desktop/dist-electron/boot.cjs` + `main.cjs` + `preload.cjs` (bundled via `vp pack` in `apps/desktop/vite.config.ts`).
- **Desktop Environment & Identity:**
  - `packages/shared/src/upcomputerIdentity.ts` (single source of truth for product name, `appId`, protocol scheme, home dir, update repo, URLs)
  - `packages/shared/src/upcomputerEnv.ts` (maps `UPCOMPUTER_*` -> `T3CODE_*`; add `BOTVIS_*` alias with highest precedence while keeping `UPCOMPUTER_*` fallback)
  - `apps/desktop/src/app/DesktopEnvironment.ts`, `DesktopUserData.ts`, `DesktopStatePaths.ts`, `DesktopEarlyElectronStartup.ts`, `DesktopAssets.ts`, `apps/desktop/src/electron/ElectronProtocol.ts`
  - `apps/desktop/package.json` (`productName`)
- **Cross-Platform Artifact Builder:** `scripts/build-desktop-artifact.ts` (4,420 LOC) drives `electron-builder` for:
  - **macOS (priority):** `pnpm run dist:desktop:dmg:arm64` / `dist:desktop:dmg:x64` / `dist:desktop:dmg`
  - **Windows:** `pnpm run dist:desktop:win:x64` / `dist:desktop:win:arm64` (`nsis`)
  - **Linux:** `pnpm run dist:desktop:linux` (`AppImage`)
- **Fast Dev/Bundle Build:** `pnpm run build:desktop` (builds `@t3tools/web` + `t3` server + `@t3tools/desktop` main/preload bundles; verified passing in ~15s).
- **Important Dev Rule (from `AGENTS.md`):** Never point dev servers or tests at `~/.upcomputer` or `~/.botvis`; always use isolated temp/worktree `--home-dir`.

---

## 3. Core Codebase Map (Exact File Paths & Extension Seams)

Up.computer already established a **first-party build-time plugin architecture** (`extensionApi.ts`, `ServerProduct.ts`, `WebFeature.ts`, `FeatureMigrations.ts`, `RpcContribution.ts`, `HttpRouteContribution.ts`). Building Botvis as a sibling feature suite (`packages/botvis-*`) plugged into `publicProduct.ts` and `productEntry.ts` gives near-zero merge conflicts with `upstream`.

### 3.1 Server Extension Seams

- **Extension API:** `apps/server/src/extensionApi.ts`
- **Product Composition:** `apps/server/src/product/publicProduct.ts` (`composeExperimentalServerFeatures([...], { flags })`)
- **Server Feature Primitives:** `apps/server/src/product/{ServerProduct.ts,FeatureMigrations.ts,RpcContribution.ts,HttpRouteContribution.ts,FeatureProjects.ts}`
  - Note: Contributed HTTP routes must live under `/api/extensions/<ownerId>/...` (enforced by `HttpRouteContribution.ts`).
  - Contributed RPC groups are namespaced via `defineNamespacedRpcContribution`.
  - Contributed DB migrations have their own versioned namespace table via `FeatureMigrations.ts`.
- **Entrypoints & Transports:**
  - CLI/Boot: `apps/server/src/bin.ts`, `binMain.ts`, `binCli.ts`
  - Server Composition: `apps/server/src/server.ts`
  - HTTP Router: `apps/server/src/http.ts`, CORS: `apps/server/src/httpCors.ts`
  - WebSocket RPC: `apps/server/src/ws.ts` (`WsRpcGroup`, Effect RPC over WS)
  - Event-sourced Orchestrator: `apps/server/src/orchestration-v2/Orchestrator.ts`, `ThreadManagementService.ts`, `ProjectStore.ts`, `ProjectionStore.ts`, `TurnContext.ts`

### 3.2 Bots, Tasks, Task Agents & Automations (Up.computer Layer)

- **Feature Registration:** `packages/tasks-server/src/serverFeature.ts` (`TASKS_SERVER_FEATURE`)
- **Contracts:** `packages/tasks-contracts/src/v1/{bots.ts,tasks.ts,agents.ts,automations.ts,schedule.ts,rpc.ts}`
- **BotService & Mentions:**
  - `packages/tasks-server/src/bots/BotService.ts` (permanent bot chats, memory, proposals, delegation prompt, adoption)
  - `packages/tasks-server/src/bots/BotMentions.ts` (`@Bot` mention relay across threads)
  - `packages/tasks-server/src/bots/BotMcpTools.ts`, `BotToolDefinitions.ts`, `contributions.ts` (`BOTS_RPC_CONTRIBUTION`)
- **TaskRepository:** `packages/tasks-server/src/persistence/TaskRepository.ts` & `TaskRepositoryLive.ts`
  - Includes `parentTaskId`, `parentRunId`, `sourceThreadId`, `sourceRunId`, `tags`, `status` (v2 statuses: `Idea`, `Queued`, `To Do`, `In Progress`, `In Review`, `Needs You`, `Blocked`, `Failed`, `To Verify`, `Done`, `Cancelled`), `markThreadsSeen` read receipts, `archive`/`unarchive`.
- **TaskAgentService & Runs:** `packages/tasks-server/src/agents/TaskAgentService.ts`, `TaskAgentRunContext.ts`, `TaskAgentResultFinalization.ts`, `TaskSourceWake.ts`
- **Automations & Schedules:**
  - Worker Automations: `packages/tasks-server/src/automations/{TaskAutomationService.ts,automationSchedule.ts,automationWrites.ts}`
  - Core Scheduled Tasks + Webhooks: `apps/server/src/scheduledTasks/ScheduledTaskService.ts`, `Schedule.ts`
  - Task Planner/Reminders: `packages/tasks-server/src/schedule/{TaskScheduleService.ts,TaskReminderSweeper.ts}`
- **Tasks RPC & MCP:** `packages/tasks-server/src/rpc/contributions.ts`, `packages/tasks-server/src/mcp/TaskMcpTools.ts`, `packages/tasks-server/src/tools/TaskToolService.ts`

### 3.3 Database & Migrations

- **SQLite Engine:** `apps/server/src/persistence/Sqlite.ts` (`@t3tools/shared/nodeSqliteClient`, WAL, `foreign_keys=ON`, `auto_vacuum=INCREMENTAL`, reader/writer worker threads) + `DatabaseStorage.ts`
- **Core Migrations:** `apps/server/src/persistence/Migrations.ts` + `Migrations/001..102_*.ts` (DO NOT edit)
- **Tasks Feature Migrations:** `packages/tasks-server/src/persistence/migrations/001..046_*.ts` (namespace `upcomputer.tasks`, DO NOT reorder)
- **Botvis Migrations:** Register under a dedicated feature namespace `botvis.core` via `FeatureMigrations` in `packages/botvis-server/src/persistence/migrations/` (0 conflict with upstream!).

### 3.4 Provider Adapters, Accounts & Usage

- **Adapter Interface:** `packages/provider-core/src/server/{ProviderAdapter.ts,driver.ts,auth.ts,usage.ts,usageLimits.ts,handoffBudget.ts}`
- **Built-in Drivers:** `apps/server/src/provider/builtInDrivers.ts` (11 drivers: `CodexDriver`, `ClaudeDriver`, `CursorDriver`, `GrokDriver`, `FxDriver`, `OpenCodeDriver`, `AntigravityDriver`, `KiroDriver`, `PiDriver`, `MuseDriver`, `AcpRegistryDriver`)
- **Provider Packages:** `packages/provider-{core,acp,acp-registry,cursor,fx,grok,kiro,muse,opencode,pi}` + server drivers in `apps/server/src/provider/Drivers/{ClaudeDriver.ts,CodexDriver.ts,AntigravityDriver.ts}`
- **Multi-Instance & Credentials:**
  - `apps/server/src/provider/ProviderRegistry.ts`, `ProviderInstanceRegistry.ts`, `ProviderAuthService.ts`, `ProviderCredentialStore.ts`
  - Secret store: `apps/server/src/auth/ServerSecretStore.ts` + `@napi-rs/keyring` + `packages/secret-provider-*`
- **Usage & Limits:** `apps/server/src/usage/{UsageService.ts,UsageLimitSources.ts,usageAggregation.ts,usagePricing.ts}` + `apps/server/src/provider/ProviderUsageLimitsIngestion.ts`

### 3.5 Worktree & Git Integration

- **Git Manager & VCS:** `apps/server/src/git/{GitManager.ts,GitWorkflowService.ts}` + `apps/server/src/vcs/{GitVcsDriver.ts,worktreeCheckoutCache.ts,worktreeRemoval.ts}`
- **Worktrees:** `apps/server/src/worktreesDirectory.ts`, `apps/server/src/project/{worktreeContainer.ts,WorktreeSetupTracker.ts}`, `apps/server/src/orchestration-v2/WorktreeBranchSync.ts`, `apps/server/src/mcp/WorktreeMcpService.ts`
- **Checkpointing:** `apps/server/src/checkpointing/{CheckpointStore.ts,CheckpointDiffQuery.ts,Diffs.ts}` (hidden git refs per turn — ideal source for Botvis Handoff diff artifacts!)

### 3.6 Frontend UI, Router, Navigation & Branding

- **Router:** TanStack Router file routes in `apps/web/src/routes/` (`__root.tsx`, `_chat.tsx`, `_chat.index.tsx`, `_chat.$environmentId.$threadId.tsx`, `_chat.usage.tsx`, `_chat.settings.*.tsx`, `projects.$projectKey.tsx`) + feature routes via `WebFeature.routes`.
- **Default Landing Route:** `apps/web/src/routes/_chat.index.tsx` (currently opens a draft thread in the most recent/scratch project). For **Bot-first** landing, a thin product-flag/surface hook in `_chat.index.tsx` can redirect/render the Botvis Bots Hub (`/bots` or `/botvis`) as default home!
- **Web Product Composition:** `apps/web/src/product/{productEntry.ts,WebFeature.ts,WebProduct.ts,ProductSlots.tsx,productFlags.ts}`
- **Existing Tasks/Bots Web Feature:** `packages/tasks-web/src/feature.tsx` (`TASKS_WEB_FEATURE` — registers `/tasks`, `/workers`, `/bots`, `/automations`, `SidebarBots`, `@Bot` composer recipients, right-panel surfaces).
- **Branding & Theming Files:**
  - `packages/shared/src/upcomputerIdentity.ts`, `packages/shared/src/upcomputerEnv.ts`
  - `apps/web/src/branding.ts`, `apps/web/src/theme.upcomputer.css`, `apps/web/index.html`, `apps/web/public/manifest.webmanifest`
  - `apps/web/src/components/T3Wordmark.tsx`, `apps/web/src/components/sidebar/SidebarChrome.tsx`, `apps/web/src/lib/bootError.ts`, `apps/web/src/components/GitHubStarPrompt.tsx`
  - `scripts/lib/branding.ts`, `scripts/apply-branding.ts`, `scripts/check-branding.ts`, `scripts/lib/brand-assets.ts`, `scripts/export-brand-icons.ts`

---

## 4. Baseline Verification Results (macOS arm64)

All baseline checks ran on `714b9ec506` with zero errors:

1. **Dependencies install:** `pnpm install` — **PASS** (48 workspace projects, 1m 55.4s, installs `vp` & `effect-tsgo`).
2. **Branding check:** `node scripts/check-branding.ts` — **PASS** (`exit 0`).
3. **Focused unit tests:** `pnpm exec vp test run packages/tasks-server/src/bots/BotService.test.ts apps/server/src/product/ServerProduct.test.ts apps/server/src/product/FeatureMigrations.test.ts scripts/check-branding.test.ts` — **PASS** (4 files, 47/47 tests in 20.86s).
4. **Typecheck (core apps + tasks packages):** `pnpm exec vp run --filter @t3tools/tasks-contracts --filter @t3tools/tasks-server --filter @t3tools/tasks-web --filter t3 --filter @t3tools/web --filter @t3tools/desktop typecheck` — **PASS** (6/6 targets).
5. **Desktop + Server + Web bundle build:** `pnpm run build:desktop` — **PASS** (5/5 targets: `@t3tools/web` in 7.65s, `t3` server bundle, `@t3tools/desktop` main/preload/workers in 0.88s).

---

## 5. Proposed Modular Architecture & Zero-Collision Parallel Worker Split

### 5.1 Package Strategy (Upstream-Safe)

Keep upstream core files untouched except for tiny, marked 1-5 line hooks in `publicProduct.ts`, `productEntry.ts`, `_chat.index.tsx`, and the centralized brand identity layer. Place all Botvis domain logic in **new workspace packages** under `packages/` (auto-discovered by `pnpm-workspace.yaml`'s `packages/*` glob!):

- `packages/botvis-contracts` (`@t3tools/botvis-contracts` — Effect Schema types, RPC groups `botvis.*`, shared error/domain types)
- `packages/botvis-core` (`@t3tools/botvis-core` — pure TypeScript domain engines ported & adapted from `/Users/yangkui/workspace/github/botvais/src/core/` with zero server/UI coupling, subpaths: `./project-discovery`, `./project-registry`, `./supervisor-routing`, `./task-projections`, `./handoff-context`, `./account-broker`)
- `packages/botvis-server` (`@t3tools/botvis-server` — `BOTVIS_SERVER_FEATURE` using `defineExperimentalServerFeature`: SQLite migrations under namespace `botvis.core`, Effect services wrapping `botvis-core` + `TaskRepository` + `BotService` + `ProviderRegistry` + `UsageService` + `GitManager`, `botvis.*` RPC handlers, `/api/extensions/botvis.core/*` HTTP routes, Supervisor MCP tools)
- `packages/botvis-web` (`@t3tools/botvis-web` — `BOTVIS_WEB_FEATURE` using `defineExperimentalWebFeature`: Bot-first hub `/botvis` + `/bots` enhancement, Projects Registry & Discovery/Pending Review `/portfolio`, Global Inbox + Read Receipts + Batch ops `/inbox`, Schedules `/schedules`, Providers/Accounts/Usage `/accounts`, Handoff panel/drawer, Approvals/Audit `/approvals`)

### 5.2 Zero-Collision Parallel Worker Split

Each worker owns a strictly disjoint file set; integration wiring happens in a short final pass (or by a dedicated integrator):

| Worker                                        | Exclusively Owned Paths                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | Responsibilities                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | Reference Prototype Source (`/Users/yangkui/workspace/github/botvais/src/core/`)                                                              |
| --------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| **W1: `brand-identity`**                      | `packages/shared/src/upcomputerIdentity.ts`, `packages/shared/src/upcomputerEnv.ts`, `apps/desktop/package.json`, `apps/desktop/src/app/DesktopEnvironment.ts`, `apps/web/src/branding.ts`, `apps/web/index.html`, `apps/web/public/manifest.webmanifest`, `apps/web/src/lib/bootError.ts`, `apps/web/src/components/GitHubStarPrompt.tsx`, `scripts/lib/branding.ts`, `scripts/check-branding.ts`, `scripts/check-branding.test.ts`, `scripts/upcomputer-identity.test.ts`, `docs/branding.md` | Rebrand user-visible identity to **Botvis** / `botvis.dev` (`dev.botvis.desktop`, scheme `botvis`/`botvis-dev`, home `~/.botvis`, update repo `yaakua/botvis`, `BOTVIS_*` env aliases), keep internal `@t3tools/*` & `T3CODE_*` intact, preserve MIT & copyright notices, update `check-branding.ts` + tests to enforce Botvis branding cleanly.                                                                                                                                                                                                                                                                                                                                                                                            | Requirements Sec 13.5, `docs/branding.md`                                                                                                     |
| **W2: `botvis-contracts-and-core-discovery`** | `packages/botvis-contracts/**` (contracts for all Botvis modules), `packages/botvis-core/package.json`, `packages/botvis-core/tsconfig.json`, `packages/botvis-core/src/project-discovery/**`, `packages/botvis-core/src/project-registry/**`, `packages/botvis-core/src/supervisor-routing/**`                                                                                                                                                                                                 | Define `@t3tools/botvis-contracts` (Effect Schema + `BotvisRpcGroup` covering discovery, registry, routing, inbox/projections, handoffs, accounts/leases, approvals/audit). Port & adapt `discovery.ts`, `health.ts`, `router.ts` (3-level bounded scan, exclusion rules, Git/framework/logo detectors, confidence/evidence, derived vs user tags, `@Bot`/`@Project` parser & confidence routing) with full unit tests.                                                                                                                                                                                                                                                                                                                     | `types.ts`, `id.ts`, `discovery.ts`, `health.ts`, `router.ts`                                                                                 |
| **W3: `botvis-core-execution`**               | `packages/botvis-core/src/task-projections/**`, `packages/botvis-core/src/handoff-context/**`, `packages/botvis-core/src/account-broker/**`, `packages/botvis-core/src/approvals/**`                                                                                                                                                                                                                                                                                                            | Port & adapt `task-projections` (Needs-Action priority inbox, independent read receipts, idempotent batch ops, schedule occurrences & project links), `handoff-context` (versioned `HandoffContext` encode/decode, secret redaction, checkpointing/handoff state machine, worktree lease), `account-broker` (multi-account quota snapshots, atomic concurrency leases, budget guard, failover ranking), and approval/audit policy engine with unit tests. _(Depends only on types/contracts agreed with W2, or pure TS interfaces re-exported by W2)._                                                                                                                                                                                      | `task-store.ts`, `handoff-service.ts`, `account-broker.ts`, `worktree-lease.ts`, `execution-types.ts`, `artifact-store.ts`, `orchestrator.ts` |
| **W4: `botvis-server`**                       | `packages/botvis-server/**` + 2-line hook in `apps/server/src/product/publicProduct.ts` & `apps/server/package.json`                                                                                                                                                                                                                                                                                                                                                                            | Implement `BOTVIS_SERVER_FEATURE`: `FeatureMigrations` (`botvis.core` SQLite tables for `project_root_groups`, `project_candidates`, `botvis_projects`, `botvis_project_tags`, `botvis_task_links`, `botvis_read_receipts`, `botvis_handoffs`, `botvis_accounts`, `botvis_account_leases`, `botvis_quota_snapshots`, `botvis_approvals`, `botvis_audit_records`, `botvis_events`), Effect services bridging `botvis-core` with `TaskRepository`, `BotService`, `ProviderRegistry`, `UsageService`, `GitManager`, namespaced RPC (`botvis.*`), HTTP routes (`/api/extensions/botvis.core/*`), and Supervisor MCP tools (`project_search`, `project_get`, `project_health`, `task_route`, `bot_delegate`, `handoff_create`, `usage_summary`). | `db.ts`, `app-core.ts`, `backup.ts`, `keychain.ts`                                                                                            |
| **W5: `botvis-web`**                          | `packages/botvis-web/**` + thin hooks in `apps/web/src/product/productEntry.ts`, `apps/web/package.json`, `apps/web/src/routes/_chat.index.tsx`                                                                                                                                                                                                                                                                                                                                                 | Implement `BOTVIS_WEB_FEATURE`: Bot-first default landing (`/botvis` Bots Control Hub with unread/needs-action/approval/running badges + Supervisor quick-compose with `@Bot`/`@Project`), Projects Registry & Discovery/Pending Review (`/portfolio`), Global Inbox with Needs-Action sort, Read Receipts & Batch actions (`/inbox`), Schedules view (`/schedules`), Providers/Accounts/Usage/Leases (`/accounts`), Cross-Provider Handoff drawer/controls, and Approvals & Audit log (`/approvals`). Follow `AGENTS.md` UI rules (`components/ui` variants, no restyle, i18n-ready).                                                                                                                                                      | Requirements Sec 5, 6, 21                                                                                                                     |
| **W6: `desktop-macos-verify`**                | No source edits (verification & packaging only; reports fixes to owners)                                                                                                                                                                                                                                                                                                                                                                                                                        | Run `pnpm install` (after new workspace packages added), `vp run typecheck` on affected packages, `vp test run` on all new `botvis-*` packages + branding tests, `node scripts/check-branding.ts`, `pnpm run build:desktop`, and macOS arm64 desktop packaging (`pnpm run dist:desktop:dmg:arm64` or `--dir` unpacked `.app` smoke test) + verify live server + Electron launch on isolated `--home-dir`.                                                                                                                                                                                                                                                                                                                                   | Requirements Sec 15, 21                                                                                                                       |

### 5.3 Sequencing Dependencies

1. **Wave 1 (Parallel immediately):**
   - `W1 (brand-identity)` — completely independent!
   - `W2 (botvis-contracts + core discovery/registry/routing)` — starts immediately.
   - `W3 (botvis-core execution: task-projections, handoff-context, account-broker, approvals)` — starts immediately (pure TS modules in separate subdirs of `packages/botvis-core/src/`, exporting clean types/functions; W2 creates `packages/botvis-core/package.json` or coordinator scaffolds the 4 empty `packages/botvis-*` skeletons first in 10 seconds so W2/W3/W4/W5 never collide on `package.json`).
2. **Wave 2 (Once `botvis-contracts` & `botvis-core` exports stabilize):**
   - `W4 (botvis-server)` & `W5 (botvis-web)` run **in parallel** against `@t3tools/botvis-contracts`.
3. **Wave 3 (Integration & macOS Desktop Verification):**
   - `W6 (desktop-macos-verify)` verifies full build, tests, branding check, macOS Electron app launch & DMG/app packaging, and pushes clean commits to `origin` (`yaakua/botvis`).

> **Tip to eliminate even the tiny `package.json` overlap between W2 & W3:** Either split `packages/botvis-core` into `packages/botvis-discovery` (W2) and `packages/botvis-execution` (W3), OR have W2 own `packages/botvis-contracts` + `packages/botvis-discovery` (`project-discovery`, `project-registry`, `supervisor-routing`) and W3 own `packages/botvis-execution` (`task-projections`, `handoff-context`, `account-broker`, `approvals`). Two separate packages under `packages/` gives **100% physical directory isolation** with zero shared `package.json`!
