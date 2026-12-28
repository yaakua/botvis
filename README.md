<div align="center">
  <img src="./assets/prod/botvis-icon.svg" alt="Botvis" width="76" height="76" />
  <h1>Botvis</h1>
  <p>
    <strong>Run Codex, Claude Code and other agents across projects in one local-first workspace.</strong>
  </p>

  <p>
    <a href="https://github.com/yaakua/botvis/releases"><img src="https://img.shields.io/github/v/release/yaakua/botvis?label=release" alt="Latest release" /></a>
    <a href="./LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue.svg" alt="License: MIT" /></a>
    <img src="https://img.shields.io/badge/desktop-Go%20%2B%20Wails%20v3-00ADD8" alt="Desktop: Go + Wails v3" />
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
    <strong><a href="https://github.com/yaakua/botvis/releases/latest">Download</a></strong> ·
    <a href="https://botvis.dev">Website</a> ·
    <a href="./docs/README.md">Docs</a>
  </p>

<a href="./assets/readme/sessions-en.webp"><img src="./assets/readme/sessions-en.webp" alt="Session Center" width="100%" /></a>
  <p><strong>Session Center</strong> · Screenshots use demo data. Select an image to enlarge it.</p>
</div>

## From a chat to a working project

**[Bot](./docs/user/bots.md)** · Give a Bot instructions, skills and memory it can use across projects. Open a repository directly when you want to edit code, run the terminal or review a diff.

<table>
  <tr>
    <th width="50%">Choose a Bot workflow</th>
    <th width="50%">Set the default agent and model</th>
  </tr>
  <tr>
    <td><a href="./assets/readme/welcome-en.webp"><img src="./assets/readme/welcome-en.webp" alt="Choose a Bot workflow" width="100%" /></a></td>
    <td><a href="./assets/readme/providers-en.webp"><img src="./assets/readme/providers-en.webp" alt="Set the default agent and model" width="100%" /></a></td>
  </tr>
</table>

**[Fleet](./docs/user/bots.md#run-parallel-tasks-with-fleet)** · Split independent changes across Git worktrees. Try `/fleet Add CSV export to the API and a download button to the dashboard`. Review the results on the Fleet Board.

<table>
  <tr>
    <th width="50%">Project chat · review a CSV export</th>
    <th width="50%">Fleet · track four parallel tasks</th>
  </tr>
  <tr>
    <td><a href="./assets/readme/project-en.webp"><img src="./assets/readme/project-en.webp" alt="Project chat · review a CSV export" width="100%" /></a></td>
    <td><a href="./assets/readme/fleet-en.webp"><img src="./assets/readme/fleet-en.webp" alt="Fleet · track four parallel tasks" width="100%" /></a></td>
  </tr>
</table>

### What your Bot can use

**[Memory](./docs/user/en/memory-and-ontology.md)** keeps shared preferences separate from Bot, project, conversation and task context. Use the knowledge graph to trace related projects and decisions.

<table>
  <tr>
    <th width="50%">Memory · recall preferences</th>
    <th width="50%">Knowledge graph · trace dependencies</th>
  </tr>
  <tr>
    <td><a href="./assets/readme/memory-en.webp"><img src="./assets/readme/memory-en.webp" alt="Memory · recall preferences" width="100%" /></a></td>
    <td><a href="./assets/readme/graph-en.webp"><img src="./assets/readme/graph-en.webp" alt="Knowledge graph · trace dependencies" width="100%" /></a></td>
  </tr>
</table>

**[Secret Vault](./docs/user/en/security-vault-and-approvals.md)** stores credentials locally in encrypted form. Grant access to specific Bots without pasting keys into chat.

**[Botvis Connect](./docs/user/en/mobile-and-relay.md)** · Find a conversation by project, task or Bot in Session Center. Pair your phone to reply or approve a request while your computer runs the agents.

<table>
  <tr>
    <th width="50%">Secret Vault · manage access</th>
    <th width="50%">Botvis Connect · pair a phone</th>
  </tr>
  <tr>
    <td><a href="./assets/readme/vault-en.webp"><img src="./assets/readme/vault-en.webp" alt="Secret Vault · manage access" width="100%" /></a></td>
    <td><a href="./assets/readme/connections-en.webp"><img src="./assets/readme/connections-en.webp" alt="Botvis Connect · pair a phone" width="100%" /></a></td>
  </tr>
</table>

<details>
<summary>Android · Recent and By Bot · Previous layout (2026-12-27)</summary>

<p align="center">
  <a href="./assets/readme/mobilerecent-zh.webp"><img src="./assets/readme/mobilerecent-zh.webp" alt="Android · Recent and By Bot (1)" width="32%" /></a>
  <a href="./assets/readme/mobilebot-zh.webp"><img src="./assets/readme/mobilebot-zh.webp" alt="Android · Recent and By Bot (2)" width="32%" /></a>
</p>

</details>

**The AI App Store** lets you install apps for repeatable work. You can also build a workflow from your own tables and schedules.

<table>
  <tr>
    <th width="50%">AI App Store · browse apps</th>
    <th width="50%">Connectors · inspect MCP services</th>
  </tr>
  <tr>
    <td><a href="./assets/readme/store-en.webp"><img src="./assets/readme/store-en.webp" alt="AI App Store · browse apps" width="100%" /></a></td>
    <td><a href="./assets/readme/mcp-en.webp"><img src="./assets/readme/mcp-en.webp" alt="Connectors · inspect MCP services" width="100%" /></a></td>
  </tr>
</table>

## A daily editorial briefing

Ask your Bot to keep a story calendar in Data Hub. Give it access to the table it needs, then schedule a weekday briefing.

> Every weekday at 9 am, group stories awaiting review by owner and flag any missing assets.

<table>
  <tr>
    <th width="50%">Data Hub · track stories</th>
    <th width="50%">Schedules · set the morning briefing</th>
  </tr>
  <tr>
    <td><a href="./assets/readme/data-hub-en.webp"><img src="./assets/readme/data-hub-en.webp" alt="Data Hub · track stories" width="100%" /></a></td>
    <td><a href="./assets/readme/schedule-en.webp"><img src="./assets/readme/schedule-en.webp" alt="Schedules · set the morning briefing" width="100%" /></a></td>
  </tr>
</table>

## Getting Started

Download native builds from [GitHub Releases](https://github.com/yaakua/botvis/releases) or [botvis.dev](https://botvis.dev) (macOS Apple Silicon/Intel, Windows x64, Linux x64).

In **Settings → Model Setup**, connect an agent. Open a local project and ask it to explain how to run the tests, or create a Bot for recurring work.

[Codex · Claude Code · Cursor · OpenCode · Grok Build · Antigravity · Pi · Kiro · Muse Code · fx · ACP](./docs/user/install.md#providers)

<details>
<summary>Run From Source</summary>

**Prerequisites**: Node.js `24.13.1` or newer, `pnpm` (`pnpm@12.14.0` via Corepack), Go `1.26+` (for native Wails v3 desktop builds), Git, and at least one coding agent CLI.

```bash
git clone https://github.com/yaakua/botvis.git
cd botvis
pnpm install
pnpm run dev
```

```bash
# Or launch the native Go + Wails v3 desktop app in dev mode
pnpm run dev:desktop
```

Local-first state lives under `~/.botvis` by default (`BOTVIS_HOME`, with `T3CODE_*` compatibility aliases). See [docs/operations/development.md](./docs/operations/development.md) and [docs/WAILS_DESKTOP_ARCHITECTURE.md](./docs/WAILS_DESKTOP_ARCHITECTURE.md) for details.

</details>

## Upstream Attribution & Acknowledgements

Botvis is built upon the open-source foundation of **[T3 Code](https://github.com/pingdotgg/t3code)** (by [T3 Tools Inc.](https://github.com/pingdotgg)).

We are sincerely grateful to the **T3 Code** authors and open-source contributors for designing and open-sourcing the event-sourced Effect orchestration engine, multi-provider adapter architecture, hidden git-ref checkpointing, and extensible feature composition system that made Botvis possible.

By design, internal package scopes (`@t3tools/*`), core compatibility environment prefixes (`T3CODE_*`), and core wire/pairing identifiers remain aligned with upstream, while all user-facing branding, native Go + Wails v3 runtime, and the Botvis multi-project control plane (`packages/botvis-*`, `apps/desktop-wails`) are developed and maintained independently by Botvis. See [docs/branding.md](./docs/branding.md).

## License & Brand Notice

Botvis is released under the **MIT License**, consistent with upstream T3 Code. See [LICENSE](./LICENSE) (preserving all upstream copyright notices alongside **yaakua / Botvis Contributors**) and [third-party-licenses/](./third-party-licenses/).

The MIT License grants permissions for the source code and does not grant trademark or brand rights to the T3 Code or Botvis names, logos, or visual identities. Botvis is an independent open-source project and is not affiliated with or endorsed by T3 Tools Inc.

## Code Signing Policy

- **macOS**: Signed with Developer ID Application and notarized via Apple Notary Service.
- **Windows** builds may be signed or unsigned. See the policy below for details.
- Full policy, maintainer roles, and privacy statement: [Code signing policy](./SECURITY.md#code-signing-policy).

## Contributing & Feedback

Contributions, bug reports, and architecture discussions are welcome!

- Issues & feature requests: [github.com/yaakua/botvis/issues](https://github.com/yaakua/botvis/issues)
- Contribution guide: [CONTRIBUTING.md](./CONTRIBUTING.md)
- Security policy: [SECURITY.md](./SECURITY.md)
