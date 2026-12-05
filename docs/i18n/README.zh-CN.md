<div align="center">
  <img src="../../assets/prod/botvis-icon.svg" alt="Botvis" width="76" height="76" />
  <h1>Botvis</h1>
  <p>
    <strong>本地优先、以 Bot 为核心入口的多 Agent 项目控制平面与原生桌面工作台。</strong>
  </p>

  <p>
    <a href="https://github.com/yaakua/botvis/releases"><img src="https://img.shields.io/github/v/release/yaakua/botvis?label=release" alt="最新发布" /></a>
    <a href="../../LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue.svg" alt="MIT 开源协议" /></a>
    <img src="https://img.shields.io/badge/desktop-Go%20%2B%20Wails%20v3-00ADD8" alt="桌面端: Go + Wails v3" />
    <img src="https://img.shields.io/badge/agents-Claude%20Code%20%7C%20Codex%20%7C%20Antigravity%20%7C%20Cursor%20%7C%20OpenCode%20%7C%20ACP-6E56CF" alt="多 Agent 支持" />
  </p>

  <p>
    <a href="../../README.md">English</a> ·
    <strong>简体中文</strong> ·
    <a href="./README.ja.md">日本語</a> ·
    <a href="./README.ko.md">한국어</a> ·
    <a href="./README.fr.md">Français</a> ·
    <a href="./README.de.md">Deutsch</a> ·
    <a href="./README.es.md">Español</a> ·
    <a href="./README.pt-BR.md">Português</a> ·
    <a href="./README.ru.md">Русский</a> ·
    <a href="./README.it.md">Italiano</a>
  </p>

  <p>
    <a href="https://botvis.dev">官方网站</a> ·
    <a href="https://github.com/yaakua/botvis/releases">下载发布版</a> ·
    <a href="../PROJECT_REQUIREMENTS_AND_TECHNICAL_PLAN.md">需求与技术架构</a> ·
    <a href="../WAILS_DESKTOP_ARCHITECTURE.md">Wails 桌面架构</a> ·
    <a href="../RELAY_AND_MOBILE_PROTOCOL.md">中继与移动端协议</a> ·
    <a href="../README.md">文档中心</a>
  </p>
</div>

---

Botvis 是一个开源、本地优先的多 Agent 项目控制平面与原生桌面应用，用于在几十甚至上百个代码仓库之间统一调度与管理 Claude Code、Codex、Antigravity、Cursor、OpenCode、Grok Build、Pi、Kiro、Muse Code、fx 以及 ACP 协议智能体。

Botvis 基于开源项目 [T3 Code](https://github.com/pingdotgg/t3code) 与 [Up.computer](https://github.com/krl-gr/upcomputer) 的基础源码开发，并围绕**规模化多项目协作**进行了核心架构重构：开发者不再需要在不同仓库与聊天窗口之间来回切换，而是从**可成长、独立于具体仓库的个人 Bot** 出发，通过分层记忆、知识本体图谱、动态执行者派发、跨 Provider 会话交接与本地安全审批治理来统一管理全部项目。

## 核心设计理念：Botvis 与 T3 Code 的本质区别

传统的 AI 编程客户端（包括上游 T3 Code）以**“项目优先、线程优先”**为中心：先找仓库，再打开线程，再绑定单一模型或 Provider 会话。当开发者同时维护网站、移动端、桌面端、后端服务和基础设施等数十上百个异构项目时，这种交互会迅速陷入窗口碎片化与上下文割裂。

Botvis 将主入口彻底切换为**“Bot 优先、全局理解、局部受控执行”**：

```text
用户 ──▶ Bot（独立指令 + 技能库 + 五层记忆 + 知识本体图谱 + 项目管辖范围）
           │
           ├──▶ 无绑定独立对话（架构设计、跨仓分析、方案推演）
           ├──▶ @Project 定向执行（独立 Worktree 租约 + 项目记忆 + 权限上限）
           └──▶ 全局批量派发 Fan-out（按需动态生成子任务与执行者 Run / Sub-agent）
```

### 核心架构差异对比

| 维度                           | 上游 T3 Code                                                         | Botvis                                                                                                                                                                                                                                                                                                                                                                                      |
| ------------------------------ | -------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **核心交互范式**               | 项目优先、线程优先：先选定单个仓库再开会话。                         | **Bot 优先控制平面**：从 Bot 列表出发。Bot 独立于具体仓库存在，支持不绑项目的独立对话、`@Bot` / `@Project` 精确路由与全局批量派发，不强加固定岗位编制，按需动态派发临时执行者。                                                                                                                                                                                                             |
| **桌面端运行时**               | Electron + 内置 Chromium（约 200-350 MB 体积，多进程渲染内存占用）。 | **原生 Go + Wails v3**（`apps/desktop-wails`），复用系统原生 WebView（`WKWebView` / `WebView2` / `WebKitGTK`）+ 内嵌纯 Go 控制平面 + SQLite WAL，支持 `--standalone` 纯 Go 模式、全功能 Node 联邦模式与无头 `botvis-server`。                                                                                                                                                               |
| **多项目自动发现**             | 手动逐个添加工作区目录。                                             | **三层受控目录扫描器**（`packages/botvis-discovery`），支持置信度证据评分、外部 IDE/CLI（VS Code、Cursor、Codex、Claude Code、OpenCode、T3 Code、Paseo、Orca）项目导入、健康探针，以及自动标签 `derivedTags` 与用户 `userTags`/别名/Logo 的严格隔离。                                                                                                                                       |
| **记忆体系与知识本体**         | 单线程或单 Bot 提示词上下文。                                        | **五层隔离记忆模型**（`Global Shared`、`Bot`、`Project Shared`、`Conversation`、`Task`）配合受控演化提案（常规事实静默记录，冲突更新、主动遗忘与跨项目提炼需确认）+ 自动发现的**知识本体图谱**（`product_line`、`project`、`environment`、`conversation`、`decision`、`bot`、`concept` 及 `depends_on`、`deploys_to`、`consumes_api`、`shares_infra`、`decided_in`、`supersedes` 等关系）。 |
| **跨 Provider 交接与账号调度** | 会话状态绑定于单个 Provider。                                        | 用户可见 `conversationId` 与底层 Provider 会话解耦，通过结构化 **Context Bundle**、Worktree 租约实现跨 Provider 交接；内置本地账号自动发现、实时额度面板与自动故障切换（`AccountAutoSwitchService`）。                                                                                                                                                                                      |
| **密钥与安全治理**             | Provider 凭证与回合权限模式。                                        | **本地加密密钥保险库（Secret Vault）**（`AES-256-GCM` + `scrypt`，`0600` 本地加密存储），支持 Bot/Skill 访问控制列表、运行时临时注入、输出自动脱敏、高风险动作审批策略与不可篡改审计日志。                                                                                                                                                                                                  |
| **单一事实源，多处投影**       | 工作区下的线程与任务列表。                                           | SQLite WAL + Append-only 事件流同时投影至 Bot Hub、全局任务收件箱 Inbox（Needs-Action 优先级、独立已读回执、幂等批量操作）、Attention 抽屉、Bot 专属定时任务、项目组合、本体图谱、Vault 与审批中心。                                                                                                                                                                                        |
| **远程与移动端解耦**           | 耦合上游中继实现。                                                   | 零入站端口的 **Relay & Mobile Protocol v1**（`apps/desktop-wails/internal/{auth,relay,gateway}`）：12 小时轮换 HMAC 桌面引导令牌、一次性配对码（`XXXX-XXXX-XXXX-XXXX`）与 SHA-256 分域设备 Bearer 令牌（`bv_dev_*`）。                                                                                                                                                                      |

## 核心特性

- **Bot 优先入口与动态执行者派发**：全新初始化仅提供 1 个可自由改名、修改与删除的个人默认 Bot（`Botvis`），不强制预置固定团队架构。每个 Bot 拥有独立指令、技能库、动态项目管辖范围（`all` / `filter` / `explicit`）以及会自动继承最新记忆与技能的专属 Cron 定时器。执行任务时可按需派发携带临时角色提示、指定模型与权限边界的执行者。
- **五层记忆演化与知识本体图谱**：记忆严格隔离在 `Global Shared`（全局共享）、`Bot`（Bot 级）、`Project Shared`（项目共享）、`Conversation`（会话级）与 `Task`（任务级）五个层级。Botvis 还能自动解析代码库和部署配置（Docker、Kubernetes、Vercel、Cloudflare Workers、Fly.io、GitHub Actions、CNB CI），构建连接产品线、项目、运行环境、架构决策与对话的**知识本体图谱（Ontology Graph）**。
- **自动项目发现与资产健康观测**：配置根目录后自动向下扫描最多 3 层，识别工程类型、Git 元数据与候选 Logo，支持从 VS Code、Cursor、Codex、Claude Code、OpenCode、T3 Code、Paseo 和 Orca 一键导入已有工作区；用户自定义的标签、别名和图标永远不会被重扫覆盖。
- **跨 Provider 会话交接与多账号额度调度**：在保持同一条用户对话连续性的同时，通过版本化 `HandoffContext`（目标、验收标准、约束、决策、基线提交、Diff 产物、测试产物、脱敏密钥清单）在 Claude Code、Codex、Antigravity、OpenCode、Cursor、Grok Build、Pi、Kiro、Muse Code、fx 与 ACP 智能体之间交接任务；统一聚合多账号额度窗口与租约并发控制。
- **AES-256-GCM 密钥库与高危审批审计**：所有 API Key、Token、密码与 SSH 私钥均保存在本地加密保险库中，按 Bot 与 Skill 精细授权；涉及 `modify_code`、`git_push`、`deploy`、`delete_resource`、`outbound_message`、`policy_change` 等高危操作受策略门控并落盘不可变审计记录。
- **Go + Wails v3 原生桌面与安全边界**：无内置 Chromium，冷启动快、内存占用低；桌面特权 IPC 采用 `<head>` 前置注入与每进程 256 位随机 Nonce（`X-Botvis-Bridge-Nonce`）校验，远程与移动端通过出站加密隧道与最小权限令牌接入。

## 系统架构

```text
+-----------------------------------------------------------------------------+
|  原生桌面端 (Wails v3 + 系统 WebView)   |  浏览器 / 远程 / 移动端 UI         |
|  apps/desktop-wails (Go)                |  apps/web (React 19 + TanStack)   |
+------------------------------------+----------------------------------------+
                                     | HTTP / SSE / WebSocket / Nonce IPC
+------------------------------------v----------------------------------------+
|  控制平面与扩展运行时                                                        |
|  - 纯 Go 控制平面 (apps/desktop-wails/internal/*):                          |
|    gateway, auth, relay, discovery, router, inbox, scheduler, execution,    |
|    governance, vault, sqlite WAL store                                      |
|  - Node Effect 服务端 (apps/server + packages/botvis-server):               |
|    orchestration-v2, Event Sink, CheckpointStore, MCP 工具集, SQLite WAL    |
|  - Botvis 核心领域引擎 (packages/botvis-{contracts,discovery,               |
|    execution,web})                                                          |
+------------------------------------+----------------------------------------+
                                     | Provider 适配器 + Worktree 租约
+------------------------------------v----------------------------------------+
|  Claude Code · Codex · Antigravity · Cursor · OpenCode · Grok · Pi · ACP    |
|  本地数据目录 (~/.botvis / BOTVIS_HOME): SQLite WAL, Vault, Artifacts, 备份  |
+-----------------------------------------------------------------------------+
```

## 仓库目录结构

- `apps/desktop-wails`：原生 Go + Wails v3 桌面壳（`dev.botvis.desktop`）、嵌入式纯 Go 控制平面、无头服务 `botvis-server` 与 Relay & Mobile Protocol v1 实现。
- `apps/web`：基于 React 19 + TanStack Router + Tailwind CSS 4 的 Web 与桌面界面。
- `apps/server`：基于 Node.js + Effect 的事件溯源编排服务端、多 Provider 驱动、Git Checkpoint 与 MCP 工具服务。
- `packages/botvis-contracts`：项目、Bot、五层记忆、本体图谱、任务、交接、账号、审批、Vault 与备份的 Effect Schema 与领域类型定义。
- `packages/botvis-discovery`：三层项目目录扫描器、健康状态探测、本体图谱自动发现与 `@Bot` / `@Project` 意图路由器。
- `packages/botvis-execution`：SQLite 投影库、编排器、上下文组装器、交接服务、账号额度调度器、Worktree 租约、本体存储、治理策略、定时任务、AES-256-GCM 密钥库与迁移备份引擎。
- `packages/botvis-server`：`BOTVIS_SERVER_FEATURE`，负责向 `apps/server` 注册 `botvis.core` 数据库迁移、HTTP/RPC 接口与 Bot 对话桥接。
- `packages/botvis-web`：`BOTVIS_WEB_FEATURE`，提供 Bot Hub、项目组合 Portfolio、全局 Inbox、定时任务、账号额度、审批审计、知识本体图谱与 Vault 界面。
- `packages/provider-*`、`packages/tasks-*`、`packages/computer-use-*`、`packages/contracts`、`packages/shared`、`packages/client-runtime`：共享契约、Provider 适配器、后台任务原语、浏览器自动化与客户端运行时。
- `docs`：需求与技术方案、Wails 桌面架构说明、Relay & Mobile 协议规范、品牌规范、用户手册与运维文档。

## 快速开始

### 方式一：下载预编译桌面端

前往 [GitHub Releases](https://github.com/yaakua/botvis/releases) 或 [botvis.dev](https://botvis.dev) 下载对应平台安装包（支持 macOS Apple Silicon/Intel、Windows x64、Linux x64）。

在应用的 **Settings -> Providers** 中配置你的编程智能体：

- **Codex**：在设置中登录 ChatGPT，或安装 [Codex CLI](https://developers.openai.com/codex/cli) 并执行 `codex login`。
- **Claude Code**：安装 [Claude Code](https://claude.com/product/claude-code) 并执行 `claude auth login`。
- **Cursor**：在 **Settings -> Providers -> Cursor** 中登录，或配置环境变量 `CURSOR_API_KEY`。
- **OpenCode**：安装 [OpenCode](https://opencode.ai) 并执行 `opencode auth login`。
- **Grok Build**：安装 [Grok Build CLI](https://x.ai/cli) 并执行 `grok login`。
- **Antigravity、Pi、Kiro、Muse Code、fx 与 ACP Registry**：在 **Settings -> Providers** 中直接配置（详见 [Provider 配置指南](../user/install.md#providers)）。

### 方式二：从源码运行与构建

**环境要求**：Node.js `24.13.1` 或更高版本、`pnpm`（通过 Corepack 安装 `pnpm@12.14.0`）、Go `1.26+`（如需构建原生 Wails v3 桌面端）、Git，以及至少一个本地编程智能体 CLI。

```bash
# 1. 安装工作区依赖
pnpm install

# 2. 启动 Web 前端与 Node 服务端开发模式
pnpm run dev

# 3. 启动原生 Go + Wails v3 桌面端开发模式
pnpm run dev:desktop

# 4. 以纯 Go 独立模式启动 Wails 桌面端（不依赖 Node 上游进程）
node scripts/build-wails-desktop.mjs --dev --standalone
```

其他常用构建与测试命令：

```bash
# 构建当前平台原生 Wails 桌面安装包（macOS 输出至 dist/wails/Botvis.app）
pnpm run build:desktop

# 运行 Go 控制平面与桌面端测试（带竞态检测）
pnpm run test:desktop:wails

# 校验 Botvis 品牌标识一致性
node scripts/check-branding.ts
```

本地状态数据默认保存在 `~/.botvis`（可通过 `BOTVIS_HOME` 覆盖，并兼容 `UPCOMPUTER_*` 与 `T3CODE_*` 环境变量别名）。更多开发说明请参阅 [开发运行手册](../operations/development.md) 与 [Wails 桌面架构文档](../WAILS_DESKTOP_ARCHITECTURE.md)。

## 上游源码声明与致谢

Botvis 基于开源项目 **[T3 Code](https://github.com/pingdotgg/t3code)**（由 [T3 Tools Inc.](https://github.com/pingdotgg) 开发）以及 **[Up.computer](https://github.com/krl-gr/upcomputer)**（由 [Kirill Gurianov](https://github.com/krl-gr) 开发）的源码构建与演进。

在此向 **T3 Code** 原作者团队以及 **Up.computer** 维护者与贡献者致以诚挚感谢，感谢他们开源了基于 Effect 的事件溯源编排引擎、多 Provider 协议适配层、隐藏 Git Ref 检查点机制以及高扩展性插件架构，为 Botvis 的诞生奠定了坚实基石。

为保持清晰的边界与兼容能力，部分内部包命名空间（`@t3tools/*`）、底层兼容环境变量前缀（`T3CODE_*`）及核心通信协议与上游保持兼容；而面向用户的品牌标识、原生 Go + Wails v3 桌面运行时以及 Botvis 多项目控制平面能力（`packages/botvis-*`、`apps/desktop-wails`）则由 Botvis 独立设计与维护。详见 [品牌说明](../branding.md)。

## 开源协议与商标声明

Botvis 遵循与上游 T3 Code 及 Up.computer 一致的 **MIT License** 开源协议。详见根目录 [LICENSE](../../LICENSE)（完整保留 **T3 Tools Inc.** 与 **Kirill Gurianov** 的原始版权声明，并附加 **yaakua / Botvis Contributors** 版权声明）以及 [third-party-licenses/](../../third-party-licenses/)。

MIT 协议仅授予源代码的使用与分发许可，不授予对 T3 Code、Up.computer 或 Botvis 名称、Logo 及视觉标识的商标使用权。Botvis 为独立开源项目，与 T3 Tools Inc. 及 Up.computer 无隶属或背书关系。

## 参与贡献与反馈

欢迎提交 Issue、架构讨论或 Pull Request：

- 问题反馈与需求建议：[github.com/yaakua/botvis/issues](https://github.com/yaakua/botvis/issues)
- 贡献指南：[CONTRIBUTING.md](../../CONTRIBUTING.md)
- 安全策略：[SECURITY.md](../../SECURITY.md)
