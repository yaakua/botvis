---
title: "Mobile Pairing, Relay & Remote Approvals"
description: "Connect your iOS or Android phone to your local Botvis desktop with zero inbound ports using one-time pairing codes and scoped device tokens."
category: "guide"
section: "mobile-remote"
tags: ["mobile", "relay", "pairing", "remote"]
publishedAt: "2026-12-11"
updatedAt: "2026-12-11"
author: "Botvis Team"
draft: false
featured: false
order: 60
---

Botvis lets you stay connected to long-running coding agents from your phone without opening firewall ports, configuring VPNs, or exposing your local machine to the public internet.

## Switch conversations on your phone

Botvis tries to resume your last chat when it opens. Swipe right in a chat or tap the top-left menu to browse recent sessions, Bots, projects and tasks. Search across categories by name, session title or message preview. Swipe left or tap the exposed chat to close the sidebar.

The Bot list starts flat with pinned Bots first. Choose **Show groups** to browse folders and subfolders, or **Flat list** to switch back. Your phone remembers this choice without changing group membership or the desktop layout.

## How the Zero-Inbound-Port Relay Works

Your desktop app (or headless `botvis-server`) opens an **outbound-only framed tunnel** to the Relay server using **Relay & Mobile Protocol v1**:

- **No open ports on your machine**: Works cleanly behind home routers, corporate NATs, and coffee-shop Wi-Fi.
- **Rotating bootstrap credentials**: The desktop maintains a rotating 12-hour HMAC bootstrap token with the relay.
- **Scoped Device Bearer tokens**: Each paired phone receives a unique SHA-256 hashed Bearer token (`bv_dev_*`) scoped to its permissions. You can revoke any lost or unused device immediately from desktop settings.

## Pair Your Phone in 3 Steps

1. **Open Pairing on Desktop**: Go to **Settings → Remote & Mobile** and enable Relay access, then click **Pair New Device**.
2. **Generate a One-Time Code**: Botvis displays a short-lived pairing code in `XXXX-XXXX-XXXX-XXXX` format along with a QR code.
3. **Scan or Enter on Mobile**: Open the Botvis mobile app (iOS / Android), scan the QR code or type the pairing code, and confirm. The device is bound immediately.

> Security note: Pairing codes are single-use and expire automatically. Never share a pairing code in public chats or screenshots.

## What You Can Do on Mobile

- **Monitor active runs**: Watch live progress of Bots and spawned executors across all your projects.
- **Approve risk actions on the go**: Review diffs and approve or reject guarded operations (`git_push`, `deploy`, `delete_resource`, memory proposals) from your phone so long tasks never stall while you step away.
- **Start tasks & voice input**: Send quick instructions to any Bot or `@Project` directly from your phone.
- **Manage Global Inbox**: Triage Needs-Action items with synced read receipts across desktop and mobile.

## Headless Workstation / VPS Mode

If you prefer leaving your projects on an always-on Mac mini, Linux workstation, or VPS, run `botvis-server` in headless mode with Relay enabled. Both your laptop and your phone can connect to the same environment seamlessly.
