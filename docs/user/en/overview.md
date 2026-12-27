---
title: "What Is Botvis"
description: "Understand Botvis's Bot-first multi-agent control plane, how it differs from traditional repo-bound AI IDEs, and when to use each runtime mode."
category: "guide"
section: "getting-started"
tags: ["overview", "bot-first", "architecture"]
publishedAt: "2026-12-11"
updatedAt: "2026-12-11"
author: "Botvis Team"
cover: "/screenshots/app-dark-1600.webp"
coverAlt: "Botvis desktop workspace dark interface overview"
draft: false
featured: true
order: 10
---

Traditional AI coding tools are **project-first and thread-first**: you open one repository, bind one chat thread to a single model provider, and manage work window by window. Once you maintain dozens of websites, mobile apps, backend services, and infrastructure repositories, that workflow fragments quickly.

**Botvis** flips the entry point to a **local-first, Bot-first control plane**. You work with persistent, self-growing Bots that understand your entire project portfolio while keeping strict per-repository execution boundaries.

## How Botvis Works

```text
You ──▶ Bot (Instructions + Skills + 5-Layer Memory + Knowledge Ontology + Project Scope)
          ├──▶ Direct Unbound Chat (architecture, triage, cross-repo planning)
          ├──▶ @Project Targeted Execution (worktree lease + project memory + permission ceiling)
          └──▶ Portfolio Fan-Out (spawns per-task executors across scoped repositories)
```

Instead of opening ten separate windows for ten repositories, you talk to your default `Botvis` assistant—or specialized Bots you create—and let them route, isolate, and execute work across your coding agents (Claude Code, Codex, Antigravity, Cursor, OpenCode, Grok Build, Pi, Kiro, Muse Code, fx, and ACP agents).

## Key Differences from Single-Repo AI Tools

| Capability           | Traditional Repo-First IDE / GUI     | Botvis Control Plane                                                                           |
| -------------------- | ------------------------------------ | ---------------------------------------------------------------------------------------------- |
| **Entry Point**      | Open a single folder, start a thread | Start in **Bot Hub** with project-independent Bots                                             |
| **Multi-Repo Work**  | Switch windows manually              | Route via `@Project` or fan out across your Portfolio                                          |
| **Memory**           | Flat per-thread prompt history       | **5-layer memory** with governed evolution proposals + **Knowledge Ontology Graph**            |
| **Provider Lock-In** | One session bound to one provider    | Decoupled `conversationId` with structured **Context Bundle Handoff** & multi-account failover |
| **Secrets & Safety** | Plain `.env` files or ad-hoc prompts | Local **AES-256-GCM Secret Vault**, per-Bot/Skill ACLs, risk approvals, and audit trail        |
| **Desktop Runtime**  | Heavy Electron + bundled Chromium    | Native **Go + Wails v3** using OS WebView + embedded SQLite WAL                                |
| **Mobile Access**    | None or port-forwarding required     | Zero-inbound-port **Relay & Mobile Protocol v1** with one-time pairing codes                   |

## Supported Runtime Modes

Botvis adapts to how you work:

- **Native Desktop App (Recommended)**: Built with Go + Wails v3 (`WKWebView` on macOS, `WebView2` on Windows, `WebKitGTK` on Linux) for fast startup and low memory usage.
- **Full Federated Mode**: Combines the native desktop shell with the Node.js Effect server (`apps/server`) for full multi-provider orchestration, MCP toolkits, and git checkpointing.
- **Standalone Pure-Go Mode (`--standalone`)**: Runs the embedded pure-Go control plane directly without requiring a Node.js runtime.
- **Headless Server (`botvis-server`)**: Runs persistently on a remote workstation or VPS and connects to your desktop or mobile client over the outbound Relay tunnel.

## Next Steps

- Ready to start? Follow the [Install & 5-Minute Quickstart](/docs/quickstart).
- Want to understand Bots deeply? Read [Bot Hub, Custom Bots & Cross-Project Dispatch](/docs/bots-and-hub).
