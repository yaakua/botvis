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
