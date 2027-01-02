---
title: "Install & 5-Minute Quickstart"
description: "Download Botvis desktop or mobile, connect your first coding agent provider, scan your local projects, and dispatch your first @Project task."
category: "guide"
section: "getting-started"
tags: ["install", "quickstart", "providers"]
publishedAt: "2026-12-11"
updatedAt: "2026-12-11"
author: "Botvis Team"
cover: "/screenshots/app-light-1600.webp"
coverAlt: "Botvis desktop workspace quickstart overview"
draft: false
featured: true
order: 20
---

This guide takes you from a fresh download to your first cross-project task in about five minutes.

## 1. Install Botvis

### Desktop App (Recommended)

Download the prebuilt native binary from [GitHub Releases](https://github.com/yaakua/botvis/releases) or [botvis.dev/download](/download):

- **macOS**: Apple Silicon (`arm64`) and Intel (`x64`) native Wails v3 builds (requires macOS 13.5 or later).
- **Windows**: `x64` installer (uses built-in Edge WebView2).
- **Linux**: `x64` package (uses WebKitGTK).

### Open another local window

Open the sidebar **More** menu (or **File** on macOS) and choose **New Window → Use Current Login** to share your Botvis account, projects and chats. To test with a different account, choose **Fresh Window**. Each fresh window creates a separate local profile that stays on disk when you close it.

Choose **Set Up Manually** to start over or **Reuse Providers** to use your local AI providers and CLI sign-ins. Botvis providers tied to the original account stay behind. Switching accounts or signing out of a shared CLI affects both windows. If you open the same folder in both windows, edits to its files are visible in both.

### Mobile App

Install the Botvis iOS or Android companion app to monitor running agents, approve risk actions, and chat with your Bots remotely via the outbound Relay tunnel. See [Mobile Pairing, Relay & Remote Approvals](/docs/mobile-and-relay).

### Run From Source (Developers)

Prerequisites: **Node.js 24.13.1+**, **pnpm 12+**, **Go 1.26+** (for native Wails builds), and **Git**.

```bash
git clone https://github.com/yaakua/botvis.git
cd botvis
pnpm install

# Web + Node server in dev mode
pnpm run dev

# Native Go + Wails v3 desktop app in dev mode
pnpm run dev:desktop

# Pure-Go standalone mode (no Node upstream required)
node scripts/build-wails-desktop.mjs --dev --standalone
```

## 2. Connect Your First Coding Agent

Open **Settings → Providers** and enable at least one coding agent CLI or account:

- **Claude Code**: Install Claude Code CLI and run `claude auth login`.
- **Codex**: Sign in with ChatGPT directly in **Settings → Providers**, or install Codex CLI and run `codex login`.
- **Antigravity / Cursor / OpenCode / Grok Build**: Authenticate inside **Settings → Providers** or via their respective CLIs (`opencode auth login`, `grok login`, or `CURSOR_API_KEY`).
- **ACP Registry & Local Agents**: Add any ACP-compatible agent in **Settings → Providers → ACP**.

> Tip: Botvis automatically discovers local provider credentials and displays live account quota windows side by side.

## 3. Discover Your Local Projects

Open **Portfolio → Scan Workspace** and point Botvis to one or more root folders (for example `~/workspace` or `~/code`).

1. Botvis runs a **3-level bounded directory scan** with exclusion rules (`node_modules`, `.git`, build outputs).
2. Review the discovered candidates (including detected tech stack tags and icons) and approve the ones you want registered.
3. Optionally import existing workspaces from **VS Code, Cursor, Claude Code, Codex, OpenCode, T3 Code, Paseo, or Orca** in one click.

## 4. Run Your First Bot Conversation & `@Project` Task

Return to **Bot Hub** and open your default **Botvis** Bot:

1. **Unbound planning**: Ask a portfolio-wide question, e.g. _"Which of my projects use Next.js and have pending Docker configs?"_
2. **Targeted execution**: Mention a project explicitly with `@`, e.g. _"`@my-web-app` audit the login error handling and open a patch with tests."_
3. **Review & approve**: Watch the spawned executor work in an isolated git worktree, review its diff and verification output, and approve any guarded operations (such as `git_push` or `deploy`).

## Updates & OTA

Botvis separates native shell releases from JS/UI updates. Routine UI and mobile logic improvements arrive via **OTA updates** without forcing a full native reinstall. When native capabilities change, the desktop auto-updater or App Store / APK release prompts you to upgrade.
