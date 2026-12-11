---
title: "5-Layer Memory & Knowledge Ontology"
description: "Understand how Botvis isolates memory across five scopes, governs memory changes with interactive proposals, and maps cross-repo relationships in the Knowledge Ontology Graph."
category: "guide"
section: "core-concepts"
tags: ["memory", "ontology", "knowledge-graph"]
publishedAt: "2026-12-11"
updatedAt: "2026-12-11"
author: "Botvis Team"
draft: false
featured: false
order: 50
---

Single-file prompt notes do not scale across dozens of repositories and multiple Bots. Botvis structures long-term knowledge into a **5-layer memory model** paired with an automatically indexed **Knowledge Ontology Graph**.

## The 5-Layer Memory Model

Every piece of knowledge lives at the narrowest scope where it belongs, preventing cross-project leakage while still letting Bots grow smarter over time:

| Layer | Scope | Typical Examples |
| --- | --- | --- |
| **1. Global Shared** | All Bots & projects | Personal coding style, preferred package manager, release conventions |
| **2. Bot** | One specific Bot | That Bot's specialized SOPs, tone preferences, learned domain heuristics |
| **3. Project Shared** | One repository (shared across Bots) | Build commands, deployment host, architecture decisions, known pitfalls |
| **4. Conversation** | One active conversation | Ongoing discussion decisions, temporary constraints |
| **5. Task** | One execution run | Ephemeral diagnostics, test output, patch notes |

### Governed Memory Evolution

Botvis avoids both extremes—silently corrupting your preferences and spamming you with confirmations:

- **Routine facts** (for example, confirming a repo's test script) are captured quietly in the background.
- **High-impact changes**—conflicting updates, forgetting an existing rule, or promoting a project-local rule to Global Shared—surface an **interactive evolution proposal** for your explicit approval before taking effect.

## Knowledge Ontology Graph

Beyond flat text notes, Botvis indexes your repositories and infrastructure configs (Docker, Kubernetes, Vercel, Cloudflare Workers, Fly.io, GitHub Actions, CNB CI) into a visual **Knowledge Ontology Graph**.

### Node Types
- `product_line` · `project` · `environment` · `conversation` · `decision` · `bot` · `concept`

### Typed Relations
- `depends_on`: Repository A imports or relies on package/service B.
- `deploys_to`: Project deploys to a specific staging/production environment.
- `consumes_api`: Frontend or mobile app calls a specific backend service.
- `shares_infra`: Multiple services share a database, queue, or reverse proxy.
- `decided_in` / `supersedes`: Links architecture decisions back to the exact conversation where they were agreed—and tracks when newer decisions replace older ones.

## Why This Matters in Practice

When you ask a Bot *"If I change the `/api/v1/auth` response schema in `core-api`, what else breaks?"*, the Bot traverses the Ontology Graph to identify downstream web/mobile consumers and pulls their **Project Shared** memory automatically—without you having to remember every dependency yourself.
