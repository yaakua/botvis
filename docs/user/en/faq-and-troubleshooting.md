---
title: "FAQ & Troubleshooting"
description: "Quick answers and troubleshooting steps for provider login issues, account quotas, mobile Relay pairing, project discovery, and desktop updates."
category: "guide"
section: "reference"
tags: ["faq", "troubleshooting", "help"]
publishedAt: "2026-12-11"
updatedAt: "2026-12-11"
author: "Botvis Team"
draft: false
featured: false
order: 120
---

## Getting Started & Providers

### My coding agent CLI is installed, why doesn't Botvis detect it?

1. Confirm the CLI works in your terminal (e.g. `claude --version`, `codex --version`, `opencode --version`) and that you have completed its login flow.
2. On macOS, GUI apps sometimes inherit a minimal `PATH`. Open **Settings → Providers** and verify the binary path or restart Botvis from your login shell environment.
3. Click **Refresh / Discover Local Accounts** in **Settings → Providers**.

### What happens when a provider hits a rate limit mid-task?

If you have multiple accounts configured for that provider, `AccountAutoSwitchService` automatically fails over to the next healthy account. If you want to continue on a completely different provider (e.g. Claude Code → Codex), trigger a **Cross-Provider Handoff** to pass a structured `HandoffContext` bundle without losing conversation history.

## Projects & Bots

### Will re-scanning my workspace overwrite my custom tags or project icons?

No. Re-scans only update `derivedTags` (auto-detected tech stack). Your `userTags`, aliases, and custom logos are strictly isolated and preserved permanently.

### How is a Bot different from a regular project thread?

A regular thread is scoped to a single repository and provider session. A **Bot** lives in **Bot Hub**, spans multiple projects (`all` / `filter` / `explicit`), maintains its own 5-layer memory and cron schedules, and dynamically spawns isolated worktree executors per task.

## Mobile & Relay

### Mobile pairing code says expired or invalid

Pairing codes (`XXXX-XXXX-XXXX-XXXX`) are single-use and short-lived by design. Generate a fresh code under **Settings → Remote & Mobile → Pair New Device** and scan it immediately.

### Can I revoke a lost phone's access?

Yes. Open **Settings → Remote & Mobile → Paired Devices** on your desktop and revoke that device's Bearer token (`bv_dev_*`). Access terminates immediately.

## Runtime & Updates

### What is the difference between Full Mode and `--standalone`?

- **Full Mode** pairs the native Go + Wails v3 desktop shell with the Node.js Effect server for full multi-provider orchestration and MCP toolkits.
- **Standalone Mode (`--standalone`)** runs the embedded pure-Go control plane directly with minimal footprint and no Node.js dependency.

### Why didn't an update ask me to reinstall the app?

Botvis delivers UI and JS logic improvements via **OTA updates**. Only native shell changes (desktop Wails binaries or mobile native plugins) require downloading a new installer or App Store / APK release.

## Still Stuck?

- Submit diagnostics or anonymous feedback directly from the in-app **Feedback** button.
- Report bugs or feature requests on [GitHub Issues](https://github.com/yaakua/botvis/issues).
