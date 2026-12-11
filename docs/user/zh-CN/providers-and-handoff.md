---
title: "多 Provider 接入、账号配额与无损 Handoff"
description: "在同一控制面中统一接入多家 Coding Agent，实时查看多账号额度并启用限额自动切换，以及通过结构化上下文包实现跨模型无损接力。"
category: "guide"
section: "workflows"
tags: ["Provider", "Handoff", "多账号", "配额"]
publishedAt: "2026-12-11"
updatedAt: "2026-12-11"
author: "Botvis Team"
draft: false
featured: false
order: 70
---

现代开发工作流很少只绑定一家模型服务商：你可能习惯用 Claude Code 做复杂重构、用 Codex 写模块实现、用 Antigravity 做架构规划与深度编排，或配合 Cursor、OpenCode 与各类 ACP Agent 处理特定任务。Botvis 让你在同一个对话视图中自由组合它们。

## 支持的 Coding Agent Providers

在 **设置 → Providers** 中启用与配置：

- **Claude Code**（`claude auth login`）
- **Codex**（在设置页直接登录 ChatGPT，或运行 `codex login`）
- **Antigravity**（自动发现本机账号并原生接入）
- **Cursor**（设置页登录或配置 `CURSOR_API_KEY`）
- **OpenCode**（`opencode auth login` 或零账号体验免费模型）
- **Grok Build**（`grok login`）
- **Pi、Kiro、Muse Code、fx**
- **ACP Registry 及任意本地 ACP 协议 Agent**

## 本机账号发现与多账号自动容灾

如果你在同一家 Provider 下拥有多个订阅或 API 账号：

1. 在 **账号与配额（Accounts）** 面板中，Botvis 会自动发现本机已登录账号，并排展示实时额度与冷却窗口。
2. 内置的 **账号代理（Account Broker）** 采用基于租约的并发调度，避免多个并行执行器挤爆同一个账号。
3. 当主账号触发限流或配额耗尽时，**自动切换服务（`AccountAutoSwitchService`）** 会无缝接管并切换到下一个健康账号继续执行，任务不中断。

## 跨 Provider 无损接力（Handoff）

在传统工具里，从 Claude Code 切到 Codex 意味着必须新开空白会话并重新粘贴背景。

Botvis 将用户可见的 `conversationId` 与底层 Provider 会话彻底解耦。当你把任务移交给另一个 Provider 或模型时，系统会自动打包一份版本化的 **上下文接力包（`HandoffContext`）**，包含：

- 当前目标与已确认的决策
- 基准 Git Commit 与 Worktree 状态
- 已产生的 Diff 产物与测试验证记录
- 自动脱敏后的密钥引用（绝不泄露明文凭证）

接棒的新 Provider 直接从当前检查点继续干活，而你的主对话记录始终保持完整连续。
