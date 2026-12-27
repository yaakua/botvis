# Botvis docs

## Botvis User Help Center (English · 简体中文)

Official Bot-first user guides (single source of truth for both repository docs and the `apps/marketing` `/docs` site):

| Section             | English                                                                                      | 简体中文                                                                                  |
| ------------------- | -------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| **Getting Started** | [What Is Botvis](./user/en/overview.md)                                                      | [什么是 Botvis](./user/zh-CN/overview.md)                                                 |
| **Getting Started** | [Install & 5-Minute Quickstart](./user/en/quickstart.md)                                     | [安装与 5 分钟快速上手](./user/zh-CN/quickstart.md)                                       |
| **Core Concepts**   | [Bot Hub, Custom Bots & Cross-Project Dispatch](./user/en/bots-and-hub.md)                   | [Bot Hub、专属 Bot 与跨项目调度](./user/zh-CN/bots-and-hub.md)                            |
| **Core Concepts**   | [Automatic Project Discovery & Portfolio](./user/en/projects-and-portfolio.md)               | [3 层自动项目发现与 Portfolio 管理](./user/zh-CN/projects-and-portfolio.md)               |
| **Core Concepts**   | [5-Layer Memory & Knowledge Ontology](./user/en/memory-and-ontology.md)                      | [5 层记忆系统与知识本体图谱](./user/zh-CN/memory-and-ontology.md)                         |
| **Workflows**       | [Providers, Multi-Account Quotas & Handoff](./user/en/providers-and-handoff.md)              | [多 Provider 接入、账号配额与无损 Handoff](./user/zh-CN/providers-and-handoff.md)         |
| **Workflows**       | [Bot Schedules, Quick Commands & Global Inbox](./user/en/schedules-and-commands.md)          | [Bot 定时任务、Quick Commands 与统一收件箱](./user/zh-CN/schedules-and-commands.md)       |
| **Workflows**       | [Lightweight No-Install SSH Servers](./user/en/ssh-servers.md)                               | [轻量级无安装 SSH 服务器管理](./user/zh-CN/ssh-servers.md)                                |
| **Mobile & Remote** | [Mobile Pairing, Relay & Remote Approvals](./user/en/mobile-and-relay.md)                    | [移动端配对、Relay 远程连接与随时审批](./user/zh-CN/mobile-and-relay.md)                  |
| **Security & Data** | [Encrypted Secret Vault, Approvals & Audit Trail](./user/en/security-vault-and-approvals.md) | [本地加密 Secret Vault、风险审批与审计日志](./user/zh-CN/security-vault-and-approvals.md) |
| **Security & Data** | [Local-First Data, Minimal Telemetry & Backups](./user/en/data-privacy-and-backup.md)        | [本地优先架构、极简遥测与数据备份迁移](./user/zh-CN/data-privacy-and-backup.md)           |
| **Reference**       | [FAQ & Troubleshooting](./user/en/faq-and-troubleshooting.md)                                | [常见问题与故障排查（FAQ）](./user/zh-CN/faq-and-troubleshooting.md)                      |

## Botvis Core Architecture & Design

- [Requirements & Technical Plan](./PROJECT_REQUIREMENTS_AND_TECHNICAL_PLAN.md): Bot-first control plane, 5-layer memory, knowledge ontology, cross-provider handoffs, multi-account scheduling, and secret vault.
- [Wails Desktop Architecture](./WAILS_DESKTOP_ARCHITECTURE.md): Native Go + Wails v3 shell, embedded pure-Go control plane, nonce-protected desktop IPC, and packaging.
- [Relay & Mobile Protocol](./RELAY_AND_MOBILE_PROTOCOL.md): Outbound framed relay tunnel, pairing codes, and scoped SHA-256 device Bearer tokens.
- [Phase 0 Audit](./BOTVIS_PHASE0_AUDIT.md): Codebase extension seams and modular architecture map.
- [Botvis Desktop Release Pipeline](./operations/botvis-release.md): Multi-platform release workflow and auto-update manifest publishing.

## Upstream & Detailed Reference Guides

> Note: Root-level `docs/user/*.md` files are retained from upstream so future upstream syncs remain low-conflict. For Botvis-specific workflows, start with the **Botvis User Help Center** above.

### Getting started (Upstream Reference)

- [Getting started](./user/getting-started.md): from install to your first task done by a worker.
- [Install Botvis](./user/install.md)
- [First launch and setup](./user/welcome-page.md)
- [FAQ](./user/faq.md)
- [Threads from older Botvis versions](./user/thread-migration.md)

## Using Botvis

- [Messages and context](./user/composer.md)
- [Working with threads](./user/thread-sidebar.md)
- [Activity log](./user/activity-log.md)
- [Permission modes](./user/permission-modes.md)
- [Terminal history](./user/terminal.md)
- [Source control](./user/source-control.md)
- [Project settings](./user/project-settings.md)
- [Appearance and themes](./user/appearance.md)
- [Keyboard shortcuts](./user/keybindings.md)
- [Voice input](./user/voice-input.md)
- [Text generation models](./user/text-generation.md)
- [SnapShots](./user/snap-shot.md)
- [Visual replies](./user/html-renders.md)
- [Prompt links](./user/prompt-links.md)
- [Import browser sessions](./user/browser-import.md)
- [Use Botvis as your default browser](./user/default-browser.md)
- [Usage and limits](./user/usage.md)
- [Secrets](./user/secrets.md)
- [Product usage data](./user/telemetry.md)
- [Remote access](./user/remote-access.md)
- [Guest links](./user/guest-links.md)
- [Botvis Connect troubleshooting](./user/t3-connect-troubleshooting.md)
- [Outside agents (MCP)](./user/outside-agents.md)
- [Running in the background](./user/background-service.md)
- [Updating Botvis](./user/updating.md)
- [Open source licenses](./user/open-source-licenses.md)

## Tasks, workers, bots and automations

- [Tasks and the planner](./user/tasks.md): statuses, tags, your own tasks and your days.
- [Workers](./user/workers.md): agents that do tasks in the background, and how to talk to a run.
- [Bots](./user/bots.md): one permanent chat with its own memory.
- [Automations](./user/automations.md): tasks created on a schedule.

## Agents

- [Codex](./user/providers-codex.md) · [Claude](./user/providers-claude.md) ·
  [Cursor](./user/cursor.md) · [OpenCode](./user/providers-opencode.md) ·
  [Antigravity](./user/providers-antigravity.md) · [Kiro](./user/providers-kiro.md) ·
  [Pi](./user/providers-pi.md) · [Muse Code](./user/providers-muse.md) · [fx](./user/providers-fx.md)
- [ACP providers](./user/providers-acp.md): agents from the ACP Registry or a local ACP command.

---

## Working on Botvis

Start with the [development runbook](./operations/development.md) and
[contribution policy](../CONTRIBUTING.md).

Internal notes preserve architectural decisions, constraints, and implementation traps that the
source alone does not explain. Most code changes do not need an internal documentation update. Follow the
[documentation rules](../AGENTS.md#documentation) before adding one.

- [Architecture overview](./internals/overview.md)
- [Glossary](./internals/glossary.md)
- [Product flags](./internals/product-flags.md)
- [Branding](./branding.md)
- [Connection runtime](./internals/connection-runtime.md)
- [Providers](./internals/providers.md)
- [Adding a provider](./internals/adding-a-provider.md)
- [Pull request file revisions](./internals/pull-request-file-revisions.md)
- [Model classification](./internals/model-manifest.md)
- [Remote environments](./internals/remote.md)
- [Server updates](./internals/server-updates.md)
- [Resource telemetry](./internals/resource-telemetry.md)
- [Product analytics](./internals/product-analytics.md)
- [Environment auth](./internals/environment-auth.md)
- [Botvis Connect](./internals/t3-connect.md)
- [Assistant citations](./internals/assistant-citations.md)
- [Mobile layout](./internals/mobile-layout.md)
- [Mobile navigation](./internals/mobile-navigation.md)
- [Mobile development lifecycle](./internals/mobile-development.md)
- [Terminal runtime](./internals/terminal-runtime.md)
- [Devices](./internals/devices.md)
- [Voice input](./internals/voice-input.md)

### Runbooks

- [Development and local builds](./operations/development.md)
- [Scenarios: real-app proof for a fix](./operations/scenarios.md)
- [Upstream sync](./operations/upstream-sync.md)
- [Botvis Connect setup](./operations/upcomputer-connect-setup.md)
- [Connect setup (upstream)](./operations/connect-setup.md)
- [Release](./operations/release.md)
- [Observability](./operations/observability.md)
- [Relay observability](./operations/relay-observability.md)
- [Mobile app store screenshots](./operations/mobile-app-store-screenshots.md)

### User guides for features Botvis hides

These pages describe upstream features that the Botvis build does not show (see
[product flags](./internals/product-flags.md)). They stay so upstream syncs stay cheap.

- [Devices](./user/devices.md): hidden by the `devices` flag.
- [Triage an issue](./user/triage.md): hidden by the `triage` flag. Its playbook files issues
  upstream.
- [Mobile notifications](./user/mobile-notifications.md): needs upstream's mobile app, which
  Botvis does not publish.
