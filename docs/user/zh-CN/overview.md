---
title: "什么是 Botvis"
description: "了解 Botvis 以 Bot 为中心的多智能体项目控制面理念、与传统单仓库 AI 工具的核心差异，以及各运行模式的适用场景。"
category: "guide"
section: "getting-started"
tags: ["概览", "Bot优先", "架构"]
publishedAt: "2026-12-11"
updatedAt: "2026-12-11"
author: "Botvis Team"
cover: "/screenshots/app-dark-1600.webp"
coverAlt: "Botvis 桌面端暗色工作区界面总览"
draft: false
featured: true
order: 10
---

传统的 AI 编程工具大多采用**「项目优先、线程优先」**模式：每次只能打开一个仓库，开一个绑定单一模型服务商的对话线程，逐个窗口推进。当你同时维护几十个网站、App、后端服务与运维脚本时，这种模式会迅速碎片化。

**Botvis** 将入口反转为**本地优先、Bot 优先的多项目控制面**：你直接与持续成长的 Bot 对话，Bot 理解你的整个项目版图（Portfolio），同时在真正执行代码改动时严格遵守单仓库隔离与权限边界。

## Botvis 的核心工作流

```text
你 ──▶ Bot（指令 + Skills + 5 层记忆 + 知识本体 + 项目范围）
         ├──▶ 无绑定自由对话（架构讨论、需求拆解、跨项目规划）
         ├──▶ @Project 定向执行（独立 Git Worktree 租约 + 项目记忆 + 权限上限）
         └──▶ Portfolio 跨项目编排（按任务动态派发子执行器并行推进）
```

你不再需要为 10 个仓库打开 10 个窗口，只需在 **Bot Hub** 中向默认 `Botvis` 或专职 Bot 下达目标，由它统一调度你本机已有的 Coding Agent（Claude Code、Codex、Antigravity、Cursor、OpenCode、Grok Build、Pi、Kiro、Muse Code、fx 及各类 ACP Agent）。

## 与传统单项目 AI 工具的核心区别

| 维度           | 传统单仓库 AI 工具            | Botvis 多项目控制面                                                  |
| -------------- | ----------------------------- | -------------------------------------------------------------------- |
| **主入口**     | 先选一个文件夹，再开一个线程  | 直接进入 **Bot Hub**，Bot 独立于单一仓库存在                         |
| **跨项目协作** | 手动切换窗口复制上下文        | 通过 `@Project` 定向路由或跨项目批量派发                             |
| **记忆与知识** | 单线程上下文，关掉即忘        | **5 层隔离记忆**（带演进审批）+ 自动构建的 **知识本体图谱**          |
| **模型与账号** | 会话锁死在单一 Provider       | 会话 ID 与底层 Provider 解耦，支持 **无损 Handoff** 与多账号自动切换 |
| **密钥与安全** | 明文 `.env` 或临时粘贴        | 本地 **AES-256-GCM 加密密钥库**、细粒度 ACL、高危审批流与审计日志    |
| **桌面端架构** | 重型 Electron + 内置 Chromium | 原生 **Go + Wails v3**（系统 WebView）+ SQLite WAL，启动快、内存低   |
| **移动端远程** | 需自行暴露端口或无移动端      | 零入站端口 **Relay 协议**，一次性配对码直连手机端审批与对话          |

## 支持的运行模式

Botvis 根据使用场景提供四种运行形态：

- **原生桌面端（推荐）**：基于 Go + Wails v3 构建（macOS `WKWebView` / Windows `WebView2` / Linux `WebKitGTK`），轻量常驻。
- **完整联邦模式（Full Mode）**：原生桌面壳 + Node.js Effect 服务端，解锁全部多 Provider 驱动、MCP 工具集与 Git Checkpoint 能力。
- **纯 Go 独立模式（`--standalone`）**：无需 Node.js 环境，直接运行内置纯 Go 控制面。
- **无头服务模式（`botvis-server`）**：部署在独立工作站或 VPS 上后台常驻，通过外连 Relay 隧道供桌面端与手机端远程接入。

## 下一步

- 立即上手：查看 [安装与 5 分钟快速上手](/zh-CN/docs/quickstart)。
- 深入理解 Bot 玩法：阅读 [Bot Hub、专属 Bot 与跨项目调度](/zh-CN/docs/bots-and-hub)。
