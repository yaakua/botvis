---
title: "Automatic Project Discovery & Portfolio"
description: "Scan local root directories up to 3 levels deep, import workspaces from other IDEs and CLIs, and keep user tags safe from automated re-scans."
category: "guide"
section: "core-concepts"
tags: ["portfolio", "discovery", "projects", "tags"]
publishedAt: "2026-12-11"
updatedAt: "2026-12-11"
author: "Botvis Team"
draft: false
featured: false
order: 40
---

When you manage dozens or hundreds of repositories, adding workspaces one by one is tedious and quickly drifts out of date. Botvis includes a **3-level bounded directory scanner** (`packages/botvis-discovery`) and a unified **Portfolio** view to keep every repository indexed and healthy.

## 3-Level Bounded Directory Scanning

Go to **Portfolio → Scan Workspace** and register one or more root folders (for example `~/workspace`, `~/work`, or `~/repos`):

1. **Bounded depth**: Botvis scans up to **3 directory levels deep** to prevent runaway traversal into deep dependency trees.
2. **Confidence evidence scoring**: Directories are evaluated for concrete project signals (`package.json`, `go.mod`, `Cargo.toml`, `pyproject.toml`, `Dockerfile`, `.git`, mobile/app configs) instead of blindly registering every subfolder.
3. **Exclusion rules**: Heavy non-project directories (`node_modules`, `.git`, `dist`, `build`, `.next`, `target`, `.venv`) are skipped automatically.
4. **Pending candidate review**: Newly found repositories appear in a review queue so you approve only the projects you actually want Botvis to manage.

## One-Click External Workspace Import

Already have projects organized in another editor or coding CLI? Botvis can import workspace lists directly from:

- **VS Code** & **Cursor**
- **Claude Code** & **Codex**
- **OpenCode**
- **T3 Code**, **Paseo**, and **Orca**

Imported entries are deduplicated against existing Portfolio records by canonical filesystem path.

## `derivedTags` vs. `userTags`: Safe Re-Scans

Botvis strictly separates machine-detected metadata from your own organization:

- **`derivedTags` (Auto-detected)**: Frameworks, languages, and deployment targets (such as `nextjs`, `astro`, `expo`, `go`, `docker`, `deployable`, `git`) refreshed automatically on re-scan.
- **`userTags`, Aliases & Custom Logos (User-owned)**: Custom labels (like `client-a`, `priority-p0`, `billing`), short `@` aliases, and project icons you assign are **never overwritten** by re-scans.

## Portfolio Health & Filtering

From the **Portfolio** view you can:

- Filter projects by `derivedTags`, `userTags`, or git/runtime health status.
- Run health probes to spot dirty working trees, missing dependencies, or broken local configs.
- Bind tag-based filters directly to a Bot's **Project Scope** (`filter` mode), so newly discovered projects matching a tag automatically enter that Bot's purview.
