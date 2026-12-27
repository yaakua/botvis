---
title: "常见问题与故障排查（FAQ）"
description: "汇总 Botvis 使用中常见问题的排查方法：Provider 检测不到、限额切换、项目扫描标签保护、手机 Relay 配对失效与更新机制。"
category: "guide"
section: "reference"
tags: ["FAQ", "故障排查", "常见问题"]
publishedAt: "2026-12-11"
updatedAt: "2026-12-11"
author: "Botvis Team"
draft: false
featured: false
order: 120
---

## 入门与 Provider 接入

### 本机已经装了 Coding Agent CLI，为什么 Botvis 没有检测到？

1. 先在终端确认 CLI 可正常运行且已完成登录（如 `claude --version`、`codex --version`、`opencode --version`）。
2. macOS 桌面应用默认继承的 `PATH` 可能不含 Homebrew / nvm / fnm 路径，可在 **设置 → Providers** 中手动核对可执行文件路径，或点击刷新发现。
3. 在 **账号与配额（Accounts）** 中点击重新扫描本机登录态。

### 任务跑到一半触发模型限流怎么办？

如果你为同一 Provider 配置了多个账号，**自动切换服务（`AccountAutoSwitchService`）** 会无缝切到下一个健康账号继续执行；如果你想切到另一家模型（如从 Claude Code 切到 Codex），使用 **跨 Provider Handoff** 打包当前上下文与 Diff，即可在同一对话内无损接力。

## 项目与 Bot

### 重新扫描本地目录会覆盖我手动打的标签或图标吗？

不会。重扫描只会刷新系统自动识别的 `derivedTags`（技术栈标签），你自定义的 `userTags`、项目别名与图标被严格隔离保护，永远不会被覆盖。

### Bot 和传统项目里的单线程对话有什么区别？

传统线程绑定在单个仓库和单个 Provider 上；而 **Bot** 位于 **Bot Hub**，支持跨项目范围（`all` / `filter` / `explicit`）、独立 5 层记忆、专属 Cron 定时任务，并按需为每次任务动态分配隔离的 Git Worktree 子执行器。

## 移动端与 Relay

### 手机扫码提示配对码失效或无效？

配对码（`XXXX-XXXX-XXXX-XXXX`）设计为一次性且短时效。请在桌面端 **设置 → 远程与移动端 → 配对新设备** 重新生成后立即扫码。

### 手机丢了或不再使用，怎么立刻断开权限？

在桌面端 **设置 → 远程与移动端 → 已配对设备** 中撤销对应设备的令牌（`bv_dev_*`），远程访问权限会立即失效。

## 运行模式与更新

### 完整模式（Full Mode）和纯 Go 独立模式（`--standalone`）怎么选？

- **完整模式**：Wails v3 桌面壳 + Node.js Effect 服务端，解锁全部多 Provider 编排与 MCP 工具能力，日常开发推荐。
- **纯 Go 独立模式（`--standalone`）**：无 Node.js 依赖，资源占用极低，适合轻量环境或极速启动。

### 为什么软件更新了却没有让我重新下载安装包？

Botvis 将前端/逻辑更新与原生壳解耦：常规界面和逻辑迭代通过 **OTA 热更新** 自动完成，只有底层原生壳或移动端原生插件变化时才需要下载新安装包或通过应用商店更新。

## 仍有问题？

- 直接点击应用内的 **反馈（Feedback）** 按钮提交问题描述（支持匿名或附带环境信息）。
- 前往 [GitHub Issues](https://github.com/yaakua/botvis/issues) 提交 Bug 或功能建议。
