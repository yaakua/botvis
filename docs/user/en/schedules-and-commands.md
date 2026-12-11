---
title: "Bot Schedules, Quick Commands & Global Inbox"
description: "Automate recurring work with Bot-exclusive cron schedules, save reusable Quick Commands, and triage notifications across all projects in the Global Inbox."
category: "guide"
section: "workflows"
tags: ["schedules", "quick-commands", "inbox", "automation"]
publishedAt: "2026-12-11"
updatedAt: "2026-12-11"
author: "Botvis Team"
draft: false
featured: false
order: 80
---

Botvis uses a single event-sourced SQLite WAL database projected simultaneously into multiple views—**Bot Hub**, **Global Inbox**, **Attention Drawer**, **Schedules**, and **Approvals**—so every automated run and user action stays in sync.

## Bot-Exclusive Cron Schedules

Instead of fragile standalone scripts that forget your latest rules, schedules in Botvis belong directly to a **Bot** (visible in the Bot's right-hand panel and the **Schedules** view):

- **Dynamic inheritance**: Every scheduled run automatically loads the Bot's latest instructions, skills, 5-layer memory, and project scope.
- **Flexible cron triggers**: Configure recurring intervals (for example, daily dependency/SEO audits at 09:00, weekly release summaries on Fridays, or periodic health checks).
- **Manage conversationally or via UI**: Create, pause, edit, or delete schedules directly in the Bot's schedule panel—or ask the Bot itself to manage its own schedules.

## Quick Commands

Have prompts or multi-step checklists you run every week (such as *"Release check"*, *"Audit API breaking changes"*, or *"Generate weekly changelog"*)?

- Save them as **Quick Commands** to trigger them in one click or slash-style selection from the composer.
- Bots can also inspect existing commands and propose new reusable Quick Commands when they detect a workflow you repeat frequently.

## Global Inbox & Attention Drawer

When multiple Bots, schedules, and executors run in parallel across dozens of repositories, checking each conversation manually does not scale.

- **Needs-Action priority**: Items that actually require your input—risk approvals, memory evolution proposals, blocked runs, or failed checks—rise to the top of the **Global Inbox**.
- **Independent read receipts**: Mark items read/unread without altering underlying task state.
- **Idempotent batch actions**: Clear, acknowledge, or resolve multiple inbox notifications in one action across desktop and mobile.
- **Attention Drawer**: Slide open the live drawer from any view to jump straight to active runs waiting on you.
