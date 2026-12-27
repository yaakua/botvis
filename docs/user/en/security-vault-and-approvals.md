---
title: "Encrypted Secret Vault, Risk Approvals & Audit Trail"
description: "Protect API keys and SSH secrets in a local AES-256-GCM vault with per-Bot ACLs, enforce approval gates on high-risk actions, and review immutable audit logs."
category: "guide"
section: "security"
tags: ["security", "secret-vault", "approvals", "audit"]
publishedAt: "2026-12-11"
updatedAt: "2026-12-11"
author: "Botvis Team"
draft: false
featured: false
order: 100
---

Giving autonomous coding agents access to dozens of repositories and deployment targets requires real local guardrails—not just polite instructions in a system prompt. Botvis enforces security at the control-plane layer.

## Local Encrypted Secret Vault

Store API keys, cloud tokens, database passwords, and SSH credentials in **Vault** instead of pasting them into chat:

- **Strong local encryption**: Secrets are encrypted at rest with **AES-256-GCM** using `scrypt` key derivation and stored locally with strict `0600` filesystem permissions.
- **Per-Bot & per-Skill ACLs**: Grant each secret only to the specific Bots or Skills that genuinely need it.
- **Runtime resolution & automatic redaction**: Secrets are injected only at execution time and automatically scrubbed from tool output, logs, and `HandoffContext` bundles so plaintext never leaks into transcripts or external model contexts.

## Risk-Action Approval Gates

Configure approval policies in **Approvals / Governance** for six high-impact action categories:

| Action Category    | Examples                                                | Recommended Policy                                                       |
| ------------------ | ------------------------------------------------------- | ------------------------------------------------------------------------ |
| `modify_code`      | Writing or patching repository files                    | Auto-allow in isolated worktrees, or require approval on protected repos |
| `git_push`         | Pushing branches or tags to remote                      | Require approval                                                         |
| `deploy`           | Running production deploy scripts or container rollouts | Require approval                                                         |
| `delete_resource`  | Removing files, cloud resources, or containers          | Require approval                                                         |
| `outbound_message` | Sending emails, webhooks, or external messages          | Require approval                                                         |
| `policy_change`    | Modifying permissions, vault ACLs, or governance rules  | Always require approval                                                  |

Pending approvals appear in both the desktop **Approvals** panel and the mobile app over Relay.

## Desktop IPC Isolation & Immutable Audit Trail

- **Nonce-guarded Desktop IPC**: Privileged Wails v3 desktop bridges use pre-head script injection authenticated by a per-process 256-bit nonce (`X-Botvis-Bridge-Nonce`), preventing unauthorized web content from invoking native APIs.
- **Append-only audit logs**: Every secret access, approval decision, cross-project dispatch, and remote SSH action is written to an immutable append-only audit log for post-incident review.
