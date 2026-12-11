---
title: "Lightweight No-Install SSH Servers"
description: "Register remote Linux or macOS servers in Botvis without installing any remote agent, then run commands and read or edit files safely through your Bots."
category: "guide"
section: "workflows"
tags: ["ssh", "servers", "ops", "remote"]
publishedAt: "2026-12-11"
updatedAt: "2026-12-11"
author: "Botvis Team"
draft: false
featured: false
order: 90
---

Not every remote machine needs a full coding-agent daemon installed on it. For production VPS hosts, staging boxes, Docker servers, or edge machines, Botvis provides **lightweight, no-install SSH server management**.

## Zero Footprint on Remote Hosts

Once you save an SSH host profile in Botvis (host, port, username, and key or Vault-backed credential), your Bots can operate on that server directly over standard SSH—**nothing to install or maintain on the remote machine**.

## Built-in SSH Capabilities for Bots

Enabled Bots with appropriate permissions can use four dedicated SSH tools:

- **`botvis_list_ssh_hosts`**: Discover saved SSH servers and their labels/environments.
- **`botvis_ssh_exec`**: Execute diagnostic or deployment commands (such as `docker ps`, `systemctl status`, `nginx -t`, log tailing, or deploy scripts).
- **`botvis_ssh_read_file`**: Inspect remote configuration files (Nginx configs, Docker Compose files, `.env` templates, systemd units) directly.
- **`botvis_ssh_write_file`**: Update remote configuration files cleanly without fragile shell-escaping hacks.

## Safety & Secret Vault Integration

- **Encrypted credentials**: Store SSH private keys or passphrases inside the local **AES-256-GCM Secret Vault** rather than exposing them in prompts or plaintext configs.
- **Risk approvals**: Combine SSH operations with Botvis approval policies so read-only inspections (`docker logs`, reading configs) run smoothly while mutating commands (`deploy`, `delete_resource`, restarting services) require your one-tap approval on desktop or mobile.
- **Full audit trail**: Every remote command and file write is recorded in the immutable append-only audit log.
