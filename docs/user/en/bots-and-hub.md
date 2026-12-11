---
title: "Bot Hub, Custom Bots & Cross-Project Dispatch"
description: "Learn how to use the default Botvis assistant, create specialized Bots with custom instructions and project scopes, and route work with @Bot and @Project."
category: "guide"
section: "core-concepts"
tags: ["bots", "bot-hub", "dispatch", "routing"]
publishedAt: "2026-12-11"
updatedAt: "2026-12-11"
author: "Botvis Team"
draft: false
featured: true
order: 30
---

In Botvis, **Bots** are the primary unit of collaboration. Rather than forcing a rigid multi-role org chart on day one, Botvis starts you with a single editable, deletable default Bot (`Botvis`) and lets you spin up specialized Bots whenever a recurring role emerges.

## One Permanent Home, Unlimited Execution

Each Bot maintains a continuous conversation backed by its own layered memory, instructions, skills, and project scope:

- **Instructions**: Define the Bot's persona, engineering standards, checklists, and boundaries.
- **Skills**: Attach reusable skill packs and MCP toolkits the Bot can invoke.
- **Project Scope**: Control which repositories the Bot can see and operate on:
  - `all`: Access every registered project in your Portfolio.
  - `filter`: Dynamically match projects by tags or attributes (for example `tag:frontend` or `tag:deployable`).
  - `explicit`: Restrict the Bot to a hand-picked list of repositories.
- **Permission Ceiling**: Cap what the Bot and its spawned executors are allowed to do without asking for approval.

## Three Modes of Working with a Bot

### 1. Direct Unbound Chat
Chat with a Bot without locking it to a repository. Use this for architecture reviews, release planning, cross-repo dependency questions, or drafting specifications.

### 2. Targeted `@Project` Execution
Mention any registered project with `@ProjectName` in your message. Botvis resolves the project via its intent router, loads the project's shared memory and ontology context, acquires a **git worktree lease** so parallel tasks never clobber your working tree, and executes safely inside that project's boundaries.

### 3. Portfolio Fan-Out & Dynamic Executors
When a task spans multiple repositories (for example, updating a shared API contract across a backend service, web frontend, and mobile app), the Bot dynamically spawns temporary **per-task executors** with tailored role prompts, provider/model selections, and permission ceilings—without requiring you to manually pre-create worker definitions.

## Collaborating Across Bots with `@Bot`

You can create specialized Bots—such as a *Release Manager*, *SEO & Docs Auditor*, or *Infra Ops Bot*—and invoke them from any conversation:

- Start a message with `@BotName` or pick a Bot from the `@` mention menu.
- Bots can also delegate specialized subtasks directly to another enabled Bot via `botvis_dispatch_bot_task`, keeping each Bot's memory and audit trail cleanly separated.

## Best Practices for Designing Bots

- **Start small**: Use the default `Botvis` Bot until you notice a workflow you repeat every week with distinct rules or secret permissions.
- **Scope secrets tightly**: Give a *Deploy Bot* access only to deployment credentials in the Secret Vault, while keeping coding Bots read-only on production infrastructure.
- **Combine with Schedules**: Attach Bot-exclusive cron schedules so a Bot runs recurring audits or digests using its latest memory and skills. See [Bot Schedules, Quick Commands & Global Inbox](/docs/schedules-and-commands).
