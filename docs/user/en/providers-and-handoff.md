---
title: "Providers, Multi-Account Quotas & Cross-Provider Handoff"
description: "Connect multiple coding agent providers, track real-time account quotas with automatic failover, and hand off work across models without losing context."
category: "guide"
section: "workflows"
tags: ["providers", "handoff", "accounts", "quotas"]
publishedAt: "2026-12-11"
updatedAt: "2026-12-11"
author: "Botvis Team"
draft: false
featured: false
order: 70
---

Developers rarely rely on a single model provider anymore. You might prefer Claude Code for complex refactoring, Codex for rapid implementation, Antigravity for deep reasoning and orchestration, or OpenCode / Cursor / ACP agents for specialized tasks. Botvis lets you run all of them inside one unified conversation model.

## Supported Providers

Configure providers under **Settings → Providers**:

- **Claude Code** (`claude auth login`)
- **Codex** (ChatGPT OAuth in Settings, or `codex login`)
- **Antigravity** (local account discovery & native integration)
- **Cursor** (Settings sign-in or `CURSOR_API_KEY`)
- **OpenCode** (`opencode auth login` or free OpenCode Zen)
- **Grok Build** (`grok login`)
- **Pi, Kiro, Muse Code, fx**
- **ACP Registry & Custom Local ACP Commands**

## Edit a Windows project with an agent on a Mac

Run Botvis on both computers. Install and sign in to Codex or Claude Code on the Mac only. Keep the project, Git and build tools on Windows. No SSH access or repository sync is required.

1. Enable public access through Botvis Connect on the Mac and keep it online. Open **Settings → Providers → Provider sharing → Manage**. For a paired device, select **Manage accounts**. If your client is connected to both devices with management permissions, you can also select the destination directly, choose accounts and select **Share accounts** on the first use.
2. If the destination is missing, select **Pair a new device** or use the form if already open. Enter the Windows device name, choose accounts and select **Create invitation**. Leave the address blank to use the current relay. If entering an address manually, keep its `/m/…` path. On Windows, open the same settings, enter the Mac’s name, paste the invitation and select **Pair device**. Invitations expire after 10 minutes and work once. Share them privately since pairing grants access to the selected accounts’ quota.
3. Open the local project on Windows, start a chat and select the provider labeled with the Mac’s name. Try asking it to read a file and propose a change before editing or testing. Review commands with the permissions they will have on Windows in mind.

Remote chats accept text messages. Codex and Claude Code ask for approval for each file read, edit and command. Messages, requested file contents and command results travel to the Mac and the model service. Providers marked **Text only** can suggest changes. Select a local provider to use its native tools.

You can share one account with several devices. Use the short ID to distinguish connections with the same name. Renaming only changes the label on your side. Clear all selections and save to pause sharing without losing the pairing. Removing an account stops its active turns on that device only. To end the pairing, revoke access on the Mac or disconnect on Windows.

If the account list is out of date or the connection drops, select **Refresh models** on Windows. Interrupted actions do not replay automatically. Check the project for changes before retrying.

## Local Account Discovery & Multi-Account Failover

If you hold multiple subscriptions or API accounts for the same provider:

1. Open **Accounts** to inspect automatically discovered local accounts and their live quota / rate-limit windows side by side.
2. Botvis's **Account Broker** manages lease-based concurrency so parallel executors do not collide on a single account.
3. When an active account hits a rate limit or quota exhaustion, `AccountAutoSwitchService` automatically fails over to the next healthy account without aborting your workflow.

## Cross-Provider Handoff (`HandoffContext`)

In traditional tools, switching from Claude Code to Codex means starting a blank thread and re-explaining everything.

Botvis decouples your user-visible `conversationId` from the underlying provider session. When you hand off a task to a different provider or model, Botvis packages a versioned **`HandoffContext` bundle** containing:

- Current goal and accepted decisions
- Base git commit and worktree state
- Diff artifacts and test/verification artifacts
- Automatically redacted secret references (never leaking plaintext credentials)

The target provider picks up immediately from the exact checkpoint while your conversation history remains intact in one place.
