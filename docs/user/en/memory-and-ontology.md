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

## Organize memories with topics and entities

When you add or edit a memory, enter one or more paths under **Topics**. For example, enter `Release/iOS, Release/Rollback` to file a memory under both topics. Filter by the parent topic `Release` to see both branches. Each memory appears once. You can enter up to 12 topics per memory, with up to four levels per topic and 48 characters per level.

Leave **Topics** blank to let Botvis assign topics based on the category, summary, and content. Editing the content updates automatic topics. Manual topics stay in place until you change them. Clear the field and save to restore automatic classification.

Under **Linked entities**, select one or more projects, environments, or decisions. In **Ontology & Memory**, you can also connect a project to an environment with the **deploys to** relation, then link rollback steps to that environment. When you ask about a release, the Bot can follow that relation to find the steps. Linking preserves the memory’s scope.

On the web and on desktop with the bundled server, open `assets/memories` in the data directory to browse each scope. Start with `TOPICS.md`, then open the topic’s `topics/…/TOPIC.md` for summaries and links to the full entries. `CORE.md` lists the always-loaded memories. Edit a memory once in Botvis to update all its topic listings. Botvis maintains these files automatically.

## Choose when to recall a memory

- **Auto** keeps preferences, constraints, and locked entries in context. Other facts and lessons load on demand.
- **Always** gives core rules priority within their scope and includes their text. Locked constraints always use this setting. Unlock them to change it.
- **On demand** suits procedures and project details. Botvis matches the current question against topics, text, and entity relationships. The Bot gets a short topic index and can read full entries when needed.

Each turn has limited context space. Expand **Memory Citations** under a reply to see the topics and why entries matched. You can also ask, “List memories under Release, read the iOS rollback steps, and find related decisions.” The Bot can use these tools within the current conversation’s scope.

| Tool                        | Purpose                                             |
| --------------------------- | --------------------------------------------------- |
| `botvis_list_memory_topics` | Browse topics and subtopics                         |
| `botvis_get_memory_topic`   | See summaries and IDs for a topic and its subtopics |
| `botvis_read_memory`        | Read a memory by ID                                 |
| `botvis_related_memories`   | Find related memories by entity or relation         |

Subsequent lookups reflect saved edits and changes to links. Unlinking an entity keeps the memory and its original scope. **Forget** stops recall and clears manual topics and entity links. If you restore the entry, Botvis assigns topics automatically. You can add manual topics and links again. **Delete** removes the entry and its links. Previous messages remain unchanged.

## Save and review memories in chat

With automatic recording enabled, try “I prefer weekly reports in Chinese” or “Remember that @portal uses pnpm for builds.” Botvis can save an explicit request for the current Bot or the relevant project. Ordinary chat messages stay in the conversation history.

“Remember globally” creates a proposal. Detected preference conflicts also require confirmation by default. A separate line in a final reply such as “Lesson learned: Check the health endpoint after switching versions” can only suggest a memory. Review proposals under **Settings → Memories**. You can accept, edit before accepting, or reject them. Only accepted changes take effect.

## Review memories from past conversations

By default, Botvis scans past Bot and project conversations locally once per version of the history import. It makes no AI calls and leaves the original messages and each provider’s native context unchanged. Only clear, low-risk Bot preferences such as “I prefer replies in English” are saved automatically. Conflicting preferences, facts, rules and assistant conclusions go to review.

Open **Ontology & Memory** to see the import totals and pending proposals. Check the source and scope on each card, then accept, edit before accepting, or reject it. Each memory stays with the original Bot or project unless the original request explicitly asked for global sharing and you accept the global proposal. You can also review a Bot’s proposals in **Settings → Memories**.

If the import fails, choose **Retry** to continue. After a completed or failed import, **Undo import** removes its untouched automatic memories and pending proposals. Entries you edited or reviewed stay in place. The same import will not run again after you undo it.
