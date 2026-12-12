---
title: "Five memory scopes and the knowledge graph"
description: "Save preferences and project knowledge, choose when Botvis recalls them, and review suggested memories."
category: "guide"
section: "core-concepts"
tags: ["memory", "ontology", "knowledge-graph"]
publishedAt: "2026-12-11"
updatedAt: "2026-12-12"
author: "Botvis Team"
draft: false
featured: false
order: 50
---

Select a Bot and open **Settings → Memories → Add Memory**. To have your reporting assistant write weekly reports in Chinese, choose **Bot** and **Preference**. To save a repository’s build command, choose **Project Shared** and select the project. Keep passwords and API keys out of memories.

## Choose a scope

| Scope          | Where a memory applies                              |
| -------------- | --------------------------------------------------- |
| Global Shared  | Project chats and Bots that inherit global memories |
| Bot            | Conversations with the same Bot                     |
| Project Shared | Work on that project, shared across Bots by default |
| Conversation   | A specific conversation                             |
| Task           | A specific task                                     |

Open **Ontology & Memory** to explore links between projects, environments, and decisions. When you ask about a login API change, recorded dependencies can help a Bot find relevant memories from related projects. Check for dependencies the graph may have missed.

## Choose when to recall a memory

- **Auto** keeps preferences, constraints, and locked entries in context. Other facts and lessons load on demand.
- **Always** gives the memory priority within its scope. Locked constraints always use this setting. Unlock them to change it.
- **On demand** matches keywords and related terms in your question against saved memories. For example, asking about a release can bring up deployment notes.

Each turn has limited context space, so some entries may be omitted. You can ask the Bot to use its memory search tool, for example, “Search this project’s memories for database rollback steps.”

## Save and review memories in chat

With automatic recording enabled, try “I prefer weekly reports in Chinese” or “Remember that @portal uses pnpm for builds.” Botvis can save an explicit request for the current Bot or the relevant project. Ordinary chat messages stay in the conversation history.

“Remember globally” creates a proposal. Detected preference conflicts also require confirmation by default. A separate line in a final reply such as “Lesson learned: Check the health endpoint after switching versions” can only suggest a memory. Review proposals under **Settings → Memories**. You can accept, edit before accepting, or reject them. Only accepted changes take effect.
