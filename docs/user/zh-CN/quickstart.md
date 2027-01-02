---
title: "安装与 5 分钟快速上手"
description: "下载安装 Botvis 桌面端与移动端，接入第一个 Coding Agent，自动扫描本地项目目录并跑通首次 @Project 任务派发。"
category: "guide"
section: "getting-started"
tags: ["安装", "快速上手", "Provider"]
publishedAt: "2026-12-11"
updatedAt: "2026-12-11"
author: "Botvis Team"
cover: "/screenshots/app-light-1600.webp"
coverAlt: "Botvis 桌面端浅色工作区快速上手界面"
draft: false
featured: true
order: 20
---

本指南带你用 5 分钟完成从下载安装到跑通第一个跨项目 Bot 任务的全流程。

## 1. 安装 Botvis

### 桌面端（推荐）

前往 [GitHub Releases](https://github.com/yaakua/botvis/releases) 或 [下载页](/download) 获取原生安装包：

- **macOS**：提供 Apple Silicon（`arm64`）与 Intel（`x64`）原生 Wails v3 构建（需 macOS 13.5 及以上版本）。
- **Windows**：`x64` 安装包（基于系统自带 WebView2，无需额外打包 Chromium）。
- **Linux**：`x64` 构建包（基于 WebKitGTK）。

### 在本机新开窗口

打开左侧栏 **更多** 菜单（macOS 也可从顶部 **文件** 菜单进入），点击 **新开窗口** 并选择 **复用当前登录**，即可在两个窗口中使用同一账号、项目和会话。要用另一个账号测试，选择 **全新窗口**。每次都会新建一份本地数据，关闭窗口后仍会保留。

全新窗口可选择 **手动配置**，也可以 **沿用本机提供商**，继续使用本机 AI 提供商和 CLI 登录。后者不会沿用原账号的 Botvis 官方渠道。切换或退出共享的 CLI 账号会影响其他窗口。若两个窗口打开同一个磁盘目录，对文件的修改会相互可见。

### 移动端

安装 Botvis iOS / Android 客户端，配合零入站端口的 Relay 隧道，随时在手机上查看进度、语音对话与处理审批。详见 [移动端配对、Relay 远程连接与随时审批](/zh-CN/docs/mobile-and-relay)。

### 从源码运行（开发者）

前置环境：**Node.js 24.13.1+**、**pnpm 12+**、**Go 1.26+**（构建原生 Wails 桌面端时需要）以及 **Git**。

```bash
git clone https://github.com/yaakua/botvis.git
cd botvis
pnpm install

# 启动 Web + Node 服务端开发模式
pnpm run dev

# 启动原生 Go + Wails v3 桌面端开发模式
pnpm run dev:desktop

# 纯 Go 独立模式（不依赖 Node 服务端）
node scripts/build-wails-desktop.mjs --dev --standalone
```

## 2. 接入你的第一个 Coding Agent

打开 **设置 → Providers**，至少启用一个你本地已有的编程 Agent：

- **Claude Code**：安装 Claude Code CLI 后执行 `claude auth login`。
- **Codex**：在 **设置 → Providers** 中直接登录 ChatGPT 账号，或通过 CLI 执行 `codex login`。
- **Antigravity / Cursor / OpenCode / Grok Build**：在设置页登录授权，或配置对应的 CLI 登录态 / API Key（如 `opencode auth login`、`grok login`、`CURSOR_API_KEY`）。
- **ACP Registry 与本地 Agent**：在 **设置 → Providers → ACP** 添加任意符合 ACP 协议的自定义 Agent。

> 提示：Botvis 会自动发现本机已登录的 Provider 账号，并在配额面板中并排展示各账号的实时额度窗口。

## 3. 自动扫描并纳管本地项目

进入 **Portfolio → 扫描工作区**，添加一个或多个代码根目录（如 `~/workspace`、`~/projects`）：

1. Botvis 自动执行 **3 层有界目录扫描**，内置排除规则（自动跳过 `node_modules`、`.git` 与构建产物目录）。
2. 在候选清单中核对自动识别的技术栈标签与项目图标，一键确认纳管。
3. 你也可以一键从 **VS Code、Cursor、Claude Code、Codex、OpenCode、T3 Code、Paseo、Orca** 导入已有工作区列表。

## 4. 发起你的第一次 Bot 对话与 `@Project` 任务

回到 **Bot Hub**，打开默认自带的 **Botvis** 助手：

1. **无绑定跨项目对话**：直接提问，例如 _「我手头哪些项目用了 Next.js，且配置了 Docker 部署？」_
2. **定向派发代码任务**：用 `@` 指定目标项目，例如 _「`@my-web-app` 检查登录接口的错误处理并补充单测。」_
3. **隔离执行与验收**：Bot 会为该任务分配独立的 Git Worktree 与权限上限，完成后汇总 Diff 与测试结果；若涉及 `git_push` 或部署等高危操作，会弹出审批卡片等你确认。

## 版本更新与 OTA 机制

Botvis 将「原生壳更新」与「前端/JS 逻辑更新」解耦：日常功能迭代与移动端界面修复通过 **OTA 热更新** 静默下发，无需重装客户端；仅当原生能力（如桌面壳、系统权限或底层插件）变更时才推送新版安装包。
