# Botvis 多 Agent 项目管理平台

## 项目需求与开发技术方案

- 文档版本：v0.2
- 文档日期：2026-12-04
- 文档状态：核心架构修订稿（Bot 自主创建与自我成长模型、分层记忆演化、Skill 边界与冲突决策）
- 目标仓库：`https://github.com/yaakua/botvis`（本地路径 `/Users/yangkui/workspace/github/botvis`）
- 官方域名：`botvis.dev`
- 首选执行基座：Up.computer fork
- 产品形态：个人本地优先的 Bot-first 多项目 Agent 控制台

---

## 1. 项目摘要

Botvis 是一套以可成长 Bot（Agent）为主要入口的个人多 Agent 项目管理平台。Bot 独立于具体某个代码仓库，拥有自身的指令、技能（Skills）、分层记忆、项目管辖范围和专属定时器。用户不需要先打开某个项目再创建任务，也不需要接受系统强制预置的固定岗位编制，只需按需创建一个或多个属于自己的 Bot，直接与之对话，由 Bot 按需动态派发单个或多个执行者处理管辖项目，并把跨项目共性经验持续沉淀为自身记忆或技能。

用户既可以不绑定任何项目与 Bot 独立对话，也可以通过自然语言指令它对管辖的全部项目批量派发任务，或使用 `@Bot` 和 `@Project` 精确指定执行对象。系统将项目、Bot、技能、记忆、任务、会话、Agent Run、定时器和账号额度统一纳入一个可审计的控制平面。

平台最终需要支持以下工作方式：

1. 默认进入 Bot 列表，不再强制预置多角色固定编制，而是仅在全新首次初始化时提供 1 个可自由编辑和删除的默认个人 Bot（`Botvis`，`id: "bot-default"`）及其初始独立对话，开箱即可直接交互；用户也可以随时改名、修改指令与管辖范围、删除它（删除后重启绝不自动复活）或按需创建更多 Bot。
2. Bot 独立于具体项目存在，可配置动态项目管辖范围（全部项目 / 按标签或根目录筛选 / 指定项目），并按任务内容定位项目。
3. 支持三种自然交互：不绑定项目的独立对话、指定 `@Project` 的单项目执行、面向管辖全部项目的批量派发（Fan-out）。
4. 单个 Bot 在执行任务时，可按需动态派发多个执行者（Run / Sub-agent），临时指定模型、角色指令与权限边界，无需提前静态注册一堆 Worker Bot。
5. Bot 拥有分层记忆（Bot 级、项目级、会话级、任务级）与技能库（Skills），常规记忆静默沉淀，冲突更新、主动遗忘和跨项目共性提炼主动提示用户确认。
6. Bot 拥有专属定时器，每次触发动态继承该 Bot 最新的记忆、技能和管辖项目范围。
7. 一个用户可见会话可以交接给不同 Provider、账号和模型；任务在全局任务中心、定时任务视图、Bot 对话和项目页面中同源投影。
8. 多个 Agent 账号统一显示额度，并由调度器进行账号租约和并发控制；用户只在需要审批、冲突决策、确认记忆变更或处理失败时介入。

---

## 2. 背景与问题定义

### 2.1 当前工作痛点

用户维护的网站、App、桌面软件、基础设施和内容项目数量可能超过一百个。传统 Agent 工具通常以单个代码仓库、单个聊天线程或单个工作区为中心，导致以下问题：

- 用户需要先找到项目，再打开 Agent，再创建任务。
- 项目之间没有统一目录，Bot 无法理解全部项目范围。
- 任务、会话、定时任务和项目状态分散在不同页面。
- 不同 Provider 的会话不能稳定地在同一用户可见会话中交接。
- 多账号的额度、并发和健康状态缺少统一调度。
- 任务完成、失败、阻塞和需要用户确认的状态缺少统一 Inbox。
- 规模扩大后，项目导航、重复任务和并发修改风险明显增加。

### 2.2 目标工作方式

用户希望把操作入口从“项目优先”切换为“Bot 优先”：

```text
用户 → Bot（独立记忆 + 技能 + 项目管辖范围） → 独立对话 / 项目路由 → 动态派发执行者（Run / Sub-agent） → 项目会话
```

项目仍然是代码修改和权限隔离的边界。Bot 提供独立身份、长期成长能力、全局理解与任务派发，具体代码操作必须落到明确的项目、Worktree、Provider Run 和权限策略上。系统支撑多 Bot 协作和动态多角色执行，但不强制预置固定组织编制。

### 2.3 目标用户

第一阶段面向单个高级用户，具备以下特征：

- 同时维护大量异构项目。
- 同时使用 Codex、Claude、Antigravity、OpenCode、Cursor、Grok、Pi 等 Agent。
- 需要跨项目查看任务状态和异常。
- 接受本地部署、自行维护 Provider 登录和项目目录。
- 重视可追踪、可恢复、可审计和可手动接管。

后续可以扩展到小团队，但第一版不把多租户、计费和成员协作作为核心范围。

---

## 3. 产品目标

### 3.1 P0 目标

- 系统不强制预置固定多角色 Bot 编制，仅在全新首次初始化时提供 1 个默认通用个人 Bot（`Botvis`）和 1 条独立对话以便开箱即用；该默认 Bot 完全可编辑、可删除（且删除后不再复活），用户也可自由创建更多 Bot 并配置各自的指令、技能、默认模型与项目管辖范围。
- 用户可以直接与 Bot 独立对话（无需绑定项目），也可以通过同一 Bot 创建单项目任务或对管辖的全部项目批量派发子任务。
- 单个 Bot 可按需动态派发多个执行者（指定临时角色指令、Provider/Model 与权限边界），结果自动回流汇总。
- 系统可以从用户配置的根目录中自动发现项目，扫描深度最多三层，并识别常见开发项目、普通文件夹和待确认目录。
- 用户可以通过 `@Bot`、`@Project` 或二者组合覆盖自动路由。
- Bot 拥有四层隔离记忆（Bot 级 / 项目级 / 会话级 / 任务级）与主动演化机制（常规新增静默记录，冲突更新、主动遗忘、跨项目提炼主动提示确认），并明确与 Skill 的职责边界及冲突优先级。
- Bot 拥有专属定时器，触发时自动继承该 Bot 的管辖项目范围、记忆与技能。
- 一个任务可以在 Bot 对话、全局任务中心、定时任务页面和项目页面中统一显示。
- 一个用户可见会话可以从 Agent A 交接到 Agent B，并保留目标、决策、补丁、测试结果和待办事项。
- 所有修改仓库、部署、删除资源、外发消息和高费用操作都经过权限策略和审计。

### 3.2 P1 目标

- 支持用户自建多 Bot 协作（可选模板，如按业务域拆分 Bot 或配置专用审查/巡检 Bot）与跨 Bot 委派。
- 支持多 Provider、多账号、额度快照、账号租约和自动切换。
- 支持定时任务的父任务、Occurrence 和项目子任务关系，以及定时执行后的记忆/技能提炼。
- 支持远程执行节点、SSH、Tailscale 和长期运行的执行节点。
- 支持通过 MCP、Webhook、Telegram、飞书或其他渠道接入外部请求。

### 3.3 P2 目标

- 小团队成员和项目权限。
- 多租户隔离。
- 预算、成本归属和计费。
- 云端执行节点和临时沙箱。
- 基于历史结果的路由优化和 Agent 能力评分。

### 3.4 第一版边界

第一版聚焦个人、本地优先和 Bot 驱动的项目管理闭环。以下能力保留扩展边界，但不作为第一版交付条件：

- 多租户注册、成员管理、组织计费和 SaaS 运营。
- Provider 原生额度合并或绕过供应商服务条款的账号使用方式。
- 不同模型之间完全一致的隐藏上下文和内部推理状态。
- 面向所有外部渠道的一次性完整接入。
- 自动执行所有部署和删除动作。

---

## 4. 产品设计原则

### 4.1 Bot-first

默认入口是 Bot 列表。项目、任务和会话是 Bot 工作过程中产生的资源，用户可以从 Bot 回复中的卡片或深链接进入具体对象。

### 4.2 一个事实源，多处投影

任务、会话、运行和定时任务只保存一份事实数据。Bot 列表、任务中心、项目视图和定时任务视图都通过投影展示相同的 `taskId`、`runId` 和状态。

### 4.3 用户可见会话与 Provider 会话分离

用户看到的是稳定的 `conversationId`。Claude、Codex 或其他 Provider 的原生 session 是可替换的执行载体。跨 Provider 交接使用标准化 Context Bundle。

### 4.4 全局理解，局部执行，能力不绑定默认编制

Bot 可以独立于具体项目存在，读取其管辖范围内的项目元数据、Bot 级记忆和技能；只有在任务派发到具体项目后，对应执行者（Run / Sub-agent）才获得该项目的路径、项目级记忆、工具权限和写入权限。系统提供多执行者派发和多 Bot 协作的底层机制，但绝不强制预置固定角色体系。

### 4.5 扫描标签与用户标签分离

扫描器只能更新系统生成的 `derivedTags`。用户手动设置的 `userTags`、别名和项目名称不被自动扫描覆盖。

### 4.6 默认自动化，关键动作可控

读取、扫描、状态汇总和候选路由可以自动执行。代码写入、部署、删除、外发消息和敏感凭证操作通过策略和审批控制。

### 4.7 通过事件恢复状态

Run、Task、Handoff、Approval 和 Project Scan 的重要变化写入 append-only 事件流。UI 和通知层从事件投影生成，避免只依赖内存状态。

---

## 5. 产品信息架构

### 5.1 一级入口

默认打开 Bot 列表。

Bot 卡片显示：

- Bot 名称、头像和角色。
- 未读消息数量。
- 需要用户处理的数量。
- 审批数量。
- 运行中任务数量。
- 最近一次运行状态。
- 默认 Provider 和模型。

### 5.2 二级入口

- 全局任务中心 Inbox
- Projects 项目注册表
- Schedules 定时任务
- Providers 与账号
- Usage 额度与成本
- Approvals 审批
- Settings 设置

### 5.3 项目详情页

项目页默认展示项目摘要和会话列表，不要求用户经常进入。

项目摘要包括：

- 项目名称、图标、类型和标签。
- 本地路径、远程仓库和当前分支。
- 最近一次扫描时间。
- 最近一次 Agent 运行。
- 当前运行、阻塞、失败和未读数量。
- 最近任务和相关 Pull Request。

项目会话列表支持：

- 按 Bot 筛选。
- 按状态筛选。
- 按时间筛选。
- 查看当前 Worktree、Provider、账号和运行日志。
- 从会话继续、暂停、交接、重试或归档。

### 5.4 全局任务中心

任务中心按以下顺序展示：

1. 需要用户确认。
2. 等待用户输入。
3. 等待审批。
4. 阻塞。
5. 失败。
6. 运行中。
7. 待验证。
8. 已完成。
9. 已取消。

支持：

- All / Unread 过滤。
- 批量标记已读。
- 批量归档。
- 批量取消。
- 批量重试可重试任务。
- 批量打开相关项目。

标记已读只更新用户阅读回执，不改变任务状态，也不清除审批或阻塞原因。批量归档、取消和重试按任务逐项检查权限和当前状态，审批中、阻塞中或已经被其他 Run 持有租约的任务不能被静默清除。操作使用幂等请求键，并返回每个任务的结果。

### 5.5 定时任务视图

定时任务视图显示：

- 定时任务模板。
- Schedule 状态。
- 最近一次触发时间。
- 下一次触发时间。
- 最近生成的子任务。
- 成功、失败和跳过统计。

定时任务产生的子任务通过 `scheduleId` 和 `parentTaskId` 关联。项目视图与定时任务视图引用同一个任务实体。

### 5.6 最终用户体验

用户第一次打开应用时看到的是开箱即用的 1 个默认个人 Bot（`Botvis`）及其独立的未绑定对话，而不是强塞的一堆预设岗位或项目文件夹列表。用户可以直接开始对话，也可以随时编辑它的名称、指令、模型和项目管辖范围，或者创建更多专属 Bot；如果用户删除了全部 Bot，系统会展示清爽的 0-Bot 空态引导，且重启后不会再自动把默认 Bot 复活回来。

用户可以直接和这个 Bot 独立聊思路、沉淀规范，完全不需要先绑定某个项目；也可以对它说“检查你管辖的所有网站今天的错误”，Bot 会先按自身管辖范围检索项目注册表，显示它准备处理的项目清单、任务数量和计划动态派发的执行者策略。确认后，系统创建一个父任务，并把每个项目的子任务和执行过程放到同一个任务树中，最后将结果汇总回当前对话。

在日常交互中，Bot 会随对话自动静默沉淀常规事实，在遇到记忆冲突、旧记忆失效、或发现某项目中的经验可复用到全部项目时，主动弹出轻确认卡片，由用户一键决定更新、遗忘或提炼为通用记忆/Skill。

用户不需要理解 Provider 的原生 Session。时间线中显示的是连续的 Bot 对话和明确的运行事件，例如“已由 Claude 完成分析”“正在交接给 Codex”“Codex 正在执行测试”。只有在交接、审批、冲突决策、记忆确认、失败或需要补充信息时，用户才需要介入。

项目页承担执行细节和历史追踪。用户可以在项目页查看所有相关会话，但不需要通过项目页才能启动任务。任务中心承担全局处理队列，优先显示需要确认、审批、输入或恢复的事项。每个 Bot 内部还集成自己的记忆、技能、管辖项目和专属定时器视图。

系统中每个对象都提供深链接。Bot 回复中的项目卡片、任务卡片、审批卡片、记忆提案卡片和交接卡片都可以直接打开对应上下文，并保持返回 Bot 对话的位置。

---

## 6. 核心用户场景

### 场景 A：独立对话与管辖项目批量派发

用户先不绑定任何项目，直接和自己创建的 Bot（例如 `@OpsAgent`）聊一套统一规范，随后发出跨项目指令：

> 检查你管辖的所有网站项目最近一周的部署失败情况，找到原因并给出修复计划。

系统行为：

1. 纯讨论阶段保持在 `bot` 作用域独立对话，不强制创建项目任务，也不弹窗逼迫用户先选项目。
2. 收到跨项目执行指令后，Bot 实时解析自身 `projectScope`（例如标签包含 `web`、`website` 的全部已确认项目），结合健康状态与最近 CI/CNB 事件筛选目标集合。
3. 创建一个父任务（Parent Task），为每个目标项目创建一个子任务（Child Task）。
4. Bot 按每个子任务的性质动态派发执行者（Run / Sub-agent），可按需指定不同的模型、临时角色指令（如只读诊断、前端修复、安全复查）和权限边界，无需提前静态创建多个 Worker Bot。
5. 将各子任务结果脱敏汇总回当前 Bot 对话；只有需要用户处理的项目进入 Inbox。

### 场景 B：跨项目自我成长与记忆/Skill 提炼

用户在处理 `@youidian-api` 的健康检查故障时，发现了一套通用的容器探针与日志排障套路。

系统行为：

1. 该项目的特定配置（如端口、环境差异）作为常规项目事实静默写入 `project` 级记忆（可审计、可撤销）。
2. Bot 识别到其中“健康检查超时排障步骤”具有跨项目共性，在对话末尾弹出提案卡片：`发现可复用的排障经验，是否从 youidian-api 的项目记忆提炼为你的 Bot 通用记忆或新 Skill？`
3. 用户点击确认后，该能力进入 Bot 资产库；后续该 Bot 处理其他站点或由其定时器巡检其他项目时，自动具备这套能力。

### 场景 C：用户显式指定 Bot 和/或项目

用户输入：

> `@MyBot @plotlyzer 检查图表导出功能的移动端回归。`
> 或在当前 Bot 对话中直接输入：`@plotlyzer 检查图表导出功能的移动端回归。`

路由规则：

- `@Bot` 指定承接对话的 Bot（可选，默认使用当前打开的 Bot）。
- `@Project` 指定目标项目，优先级高于标签匹配和最近项目连续性。
- 如果项目不存在，返回候选项目和确认入口。

### 场景 D：项目自动发现

用户添加：

```text
/Users/yangkui/workspace/backlife
```

系统最多下钻三层：

```text
backlife/
├── project-a/
├── project-b/
└── tools/
    └── project-c/
```

扫描器识别 Git 仓库、框架文件和常见目录。无法确认的目录进入待确认区。确认后的新项目若命中某个 Bot 的动态 `projectScope` 规则，会自动纳入该 Bot 及其定时器的管辖范围。

### 场景 E：Bot 专属定时器继承记忆、技能与管辖范围

用户在自己的 Bot 下创建定时任务：

> 每天上午 9 点检查我管辖的所有网站的 SSL、首页状态和最近部署。

系统保存一个归属于该 Bot 的 Schedule（`projectScopeMode = "inherit_bot"`）。每次触发时：

1. 实时解析该 Bot 当前管辖的全部匹配项目（新加入的项目自动生效）。
2. 自动继承该 Bot 当前最新的基础指令、Skills、Bot 级通用记忆以及各目标项目的项目级记忆。
3. 创建一个 Occurrence 和父任务，再为每个项目创建子任务并派发执行者。

用户可以在：

- Bot 专属面板的定时任务页签、或全局 Schedules 页面查看定时任务。
- 全局任务中心查看所有子任务。
- 项目页面查看属于该项目的子任务。
- Bot 对话中查看本次执行汇总及产出的记忆变更提案。

### 场景 F：同一会话交接给其他 Agent

用户正在和 Claude 处理任务，随后点击“交接给 Codex”。

系统行为：

1. 暂停当前 Run 接收新的写操作。
2. 保存当前 checkpoint。
3. 记录代码差异、测试结果和未解决问题。
4. Account Broker 选择目标 Provider 和账号。
5. 创建新的 Provider Run。
6. 将标准化 Handoff Context 注入新的 Agent 会话。
7. 保留同一个 `conversationId` 和 `taskId`。
8. UI 在同一时间线中显示交接事件和 Codex 后续消息。

---

## 7. 项目发现与识别方案

### 7.1 项目目录层级

建议将扫描结果分为三类对象：

```text
ProjectRootGroup
└── ProjectContainer
    └── ProjectInstance
```

- `ProjectRootGroup` 是用户配置的项目群根目录。
- `ProjectContainer` 可以是普通文件夹、Monorepo 或多个相关仓库的容器。
- `ProjectInstance` 是可以独立执行、测试、构建或部署的实际项目。
- `ProjectInstance` 使用 `hostId + realPath + gitCommonDir` 形成稳定识别键，避免同一个仓库的多个 Clone 被错误合并。
- 路径消失、主机离线或仓库移动时保留项目记录，并把项目标记为 `missing` 或 `unavailable`，等待重新扫描和人工确认。

这样可以处理 Monorepo、多仓库目录和同一远程仓库的多个 Clone。

### 7.2 ProjectRootGroup

```ts
interface ProjectRootGroup {
  id: string;
  name: string;
  hostId: string;
  path: string;
  maxDepth: 3;
  includePatterns: string[];
  excludePatterns: string[];
  scanMode: "manual_review_then_incremental";
  status: "idle" | "scanning" | "needs_review" | "error";
  lastScanAt: string | null;
}
```

### 7.3 ProjectInstance 关键字段

正式项目记录需要同时保存自动识别结果和用户覆盖结果：

```ts
interface ProjectInstance {
  id: string;
  rootGroupId: string;
  hostId: string;
  realPath: string;
  workspaceRoot: string;
  gitCommonDir: string | null;
  remoteUrl: string | null;
  defaultBranch: string | null;
  scanFingerprint: string;
  kind: "web" | "app" | "desktop" | "backend" | "infra" | "library" | "container" | "unknown";
  derivedTags: string[];
  userTags: string[];
  aliases: string[];
  logoRef: string | null;
  userLogoRef: string | null;
  status: "active" | "missing" | "unavailable" | "ignored";
  lastSeenAt: string | null;
}
```

`scanFingerprint` 由目录结构摘要、Git 信息和关键配置文件的修改时间组成。增量扫描优先比较指纹，避免每次重新读取整个项目。`workspaceRoot` 与 `realPath` 分开保存，用于处理 Monorepo 内的独立工作区、嵌套仓库和 Worktree。

### 7.4 扫描规则

扫描过程支持取消、断点和重试。扫描状态保存当前目录游标、已处理数量和错误信息，进程重启后可以从最近检查点继续。

默认排除：

- `.git`
- `node_modules`
- `vendor`
- `dist`
- `build`
- `.next`
- `.turbo`
- `.cache`
- `Pods`
- `target`
- `.venv`
- `.idea`
- `DerivedData`
- 大型依赖和构建产物目录

扫描器优先使用真实路径，处理符号链接时默认不跨越根目录边界，避免重复扫描或意外访问用户未配置的目录。

### 7.5 项目识别信号

#### Git 信号

- 当前目录存在 `.git`。
- 当前目录是 Git Worktree。
- 当前目录对应远程仓库。
- `git rev-parse --show-toplevel` 可获得稳定仓库根目录。

#### Web 与 JavaScript

- `package.json`
- `next.config.*`
- `astro.config.*`
- `vite.config.*`
- `nuxt.config.*`
- `electron-builder.*`
- `expo` 配置
- `react-native` 依赖
- `svelte.config.*`

#### iOS 与 macOS

- `.xcodeproj`
- `.xcworkspace`
- `Package.swift`
- `Podfile`
- `Info.plist`
- `Sources/`

#### Android 与 Java

- `settings.gradle*`
- `build.gradle*`
- `gradlew`
- `AndroidManifest.xml`
- `pom.xml`
- `src/main/java`
- `src/test/java`

#### 其他语言和框架

- Python：`pyproject.toml`、`requirements.txt`、`manage.py`
- Go：`go.mod`
- Rust：`Cargo.toml`
- Flutter：`pubspec.yaml`、`android/`、`ios/`
- Docker：`Dockerfile`、`docker-compose.yml`
- Terraform：`*.tf`
- Kubernetes：`Chart.yaml`、`kustomization.yaml`

### 7.6 置信度模型

每个扫描结果保存识别证据和置信度：

```ts
interface DetectionEvidence {
  signal: string;
  sourcePath: string;
  weight: number;
  detail: string;
}

interface ProjectCandidate {
  id: string;
  realPath: string;
  kind: "project" | "container" | "ordinary_folder" | "unknown";
  confidence: number;
  evidence: DetectionEvidence[];
  derivedTags: string[];
  reviewState: "pending" | "confirmed_project" | "confirmed_folder" | "ignored";
}
```

建议策略：

- 高置信度 Git 仓库自动进入项目列表。
- 中置信度目录进入项目列表并标记“待确认”。
- 低置信度目录进入待确认区。
- 普通文件夹保留路径记录，但不出现在默认项目列表。

### 7.7 Logo 与图标识别

候选优先级：

1. 用户手动选择的图标。
2. 项目配置中的 icon、logo 或 app icon。
3. 根目录 `logo.*`、`icon.*`、`favicon.*`。
4. `public/`、`assets/`、`static/` 中的图标。
5. iOS 和 Android App Icon 目录。
6. README 或网站元数据中的图片。

扫描器保存 `logoRef` 和缓存缩略图。用户手动选择后，自动扫描不能覆盖用户选择。

### 7.8 项目健康适配器

项目“存在”与项目“健康”是两个概念。扫描器只负责发现和更新静态元数据，健康状态由独立适配器汇总：

```ts
interface ProjectHealthObservation {
  projectId: string;
  source: "git" | "cnb" | "ci" | "deployment" | "webhook" | "observer" | "schedule";
  healthStatus: "healthy" | "warning" | "failing" | "unknown";
  observedAt: string;
  lastError: string | null;
  detailsRef: string | null;
}

interface ProjectHealthAdapter {
  canObserve(project: ProjectInstance): boolean;
  observe(project: ProjectInstance): Promise<ProjectHealthObservation>;
}
```

Git 分支状态、CNB 构建、CI、部署健康检查、站点巡检和 Webhook 事件都写入观察记录。Project Registry 保存最新摘要和来源，历史记录进入事件和审计表。健康事件可以触发管辖该项目的 Bot 创建任务，但不能绕过项目权限和部署审批。

用户的人工确认优先级高于自动发现。已确认的项目类型、别名、标签、Logo 和忽略状态保存在覆盖字段中，增量扫描只能更新 `derived*` 字段，除非用户主动执行“重置自动识别”。

---

## 8. Bot 模型、独立交互、动态派发与项目路由

### 8.1 Bot 核心模型（仅 1 个可编辑/可删除的默认个人 Bot，无强角色约束）

系统不再强制预置固定多角色 Bot 列表（不再默认硬编码 Supervisor / Domain Bot / Worker / Reviewer / Observer 七人编制）。为了降低首次打开的冷启动门槛，全新数据库首次初始化时仅一次性写入 1 个通用默认个人 Bot（`id: "bot-default"`，`name: "Botvis"`，`customRoleLabel: "Personal Agent"`，`projectScope: { mode: "all" }`）与 1 条未绑定项目的初始对话（`id: "conv-default"`，`scope: "bot"`），并持久化 `default_bot_seeded` 标记；用户可随时修改或删除该默认 Bot（删除后重启绝不复活），也可按需创建更多 Bot（支持空白或可选预设模板）。架构提供多 Bot 协作和动态执行者派发的能力，是否拆分多个 Bot、如何划分职责完全由用户决定。

一个 Bot 是一个独立于具体项目的、可自我成长的 Agent 实体：

```ts
interface BotProjectScope {
  mode: "all" | "filter" | "explicit";
  rootGroupIds?: string[];
  tags?: string[];
  projectIds?: string[];
  excludeProjectIds?: string[];
}

interface BotMemoryPolicy {
  autoRecordRoutineFacts: boolean; // 默认 true：常规低风险事实静默记录，可审计撤销
  confirmOnConflictUpdate: boolean; // 默认 true：冲突更新必须弹窗确认
  confirmOnForget: boolean; // 默认 true：主动遗忘必须弹窗确认
  confirmOnCrossProjectPromote: boolean; // 默认 true：项目经验提升为 Bot 通用记忆/Skill 必须确认
}

interface BotProfile {
  id: string;
  name: string;
  enabled: boolean;
  avatar: string | null;
  description: string;
  instructions: string; // 用户自定义的 Bot 职责与行为准则
  customRoleLabel?: string | null; // 可选展示标签，不做硬编码权限/路由强约束
  projectScope: BotProjectScope; // 管辖项目范围（支持动态解析）
  skillIds: string[]; // 挂载的 Skill 列表
  toolWhitelist: string[];
  defaultProvider: string;
  defaultModel: string;
  permissionMode: "read_only" | "workspace_write" | "approval_required" | "full";
  memoryPolicy: BotMemoryPolicy;
  createdAt: string;
  updatedAt: string;
}
```

### 8.2 三种交互模式与动态执行者派发

与任意 Bot 对话时，不要求先绑定项目，系统根据用户意图自然落入三种模式：

1. **独立对话模式（`bot` 作用域）**：不绑定任何具体项目，直接完成讨论、方案设计、记忆整理、Skill 编辑或定时器管理，不强制创建项目任务。
2. **单项目派发模式（`project` 作用域）**：命中具体项目时，为该项目创建 Task，并由 Bot 动态派发执行者进入项目 Worktree 执行。
3. **管辖全量/批量派发模式（`portfolio` 作用域）**：用户要求处理“全部管辖项目”或满足条件的一批项目时，Bot 实时展开其 `projectScope` 对应的项目集，生成父任务与多个项目子任务并批量派发。

#### 动态执行者（Dynamic Executor）

单个 Bot 在派发任务或子任务时，不必依赖预先静态注册好的 Worker Bot，可以直接按需定义临时执行者配置：

```ts
interface DynamicExecutorSpec {
  roleHint?: string; // 例如 "frontend-fix"、"readonly-audit"、"release-check"
  instructionsOverride?: string; // 本次子任务的临时补充指令
  provider?: string; // 覆盖 Bot 默认 Provider
  model?: string; // 覆盖 Bot 默认 Model
  permissionMode?: "read_only" | "workspace_write" | "approval_required" | "full";
  skillIds?: string[]; // 继承或裁剪 Bot 的 Skill
}
```

如果用户确实自建了多个 Bot，也同样支持通过 `@Bot` 或 `bot_delegate` 在 Bot 之间委派，底层共用同一套任务与交接机制。

### 8.3 路由优先级

当用户输入包含执行意图而非纯对话时，按以下优先级解析目标范围：

```text
显式 @Project / 路径 / URL
→ 显式全量/批量范围指令（“我管辖的所有项目” / 按标签筛选）
→ 当前会话已绑定的项目范围
→ 显式 @Bot（仅切换承接 Bot）
→ 项目别名（限定在当前 Bot 管辖范围内优先）
→ 项目标签和框架能力
→ 最近项目连续性
→ 项目状态和健康事件
→ 低置信度候选确认（仅当明确需要操作项目但目标模糊时）
```

`@Bot` 只改变承接对话的 Bot。`@Project` 只改变目标项目范围。二者可以同时使用；若仅为纯对话/咨询，则直接以 `bot` 作用域回复，不触发“请选择项目”拦截。

### 8.4 Bot 受控工具

为 Bot 提供统一的受控工具集（按 Bot 的 `toolWhitelist` 和 `permissionMode` 开放）：

```text
project_search
project_get
project_health
project_sessions
task_route
task_create_child
executor_spawn
bot_delegate
memory_query
memory_propose
skill_load
schedule_manage
run_status
usage_summary
```

Bot 上下文中不直接放入一百多个项目的全文信息，只按需加载工具检索结果、摘要以及当前作用域对应的记忆和 Skill。

### 8.5 跨项目任务

跨项目任务使用父子任务图：

```text
Parent Task (归属 Bot): 检查管辖的所有网站首页
├── Child Task: site-a (动态执行者: read_only / claude)
├── Child Task: site-b (动态执行者: read_only / codex)
└── Child Task: site-c (动态执行者: read_only / claude)
```

父任务保存：

- 归属 `botId` 与原始用户目标。
- 触发时解析的项目筛选条件与快照清单。
- 子任务总数以及完成、失败、阻塞统计。
- Bot 汇总结果与提炼出的记忆/技能提案。

子任务保存具体项目、Worktree、动态执行者配置、Provider Run 和权限范围。

---

## 9. 任务、会话与定时任务模型

### 9.1 Conversation

```ts
interface Conversation {
  id: string;
  botId: string;
  title: string;
  scope: "bot" | "portfolio" | "project"; // "bot" 表示不绑定项目的独立 Bot 对话（兼容旧值 "global"）
  projectId: string | null;
  createdAt: string;
  updatedAt: string;
}
```

Conversation 是用户可见的聊天容器。每个 Bot 可以拥有多条不绑定项目的独立对话，也可以从某条对话中向单个或多个项目派发子任务，所有执行结果、审批卡片、记忆提案与冲突决策卡片都回流到当前 Conversation。若用户通过 `@Bot` 点名其他自建 Bot，系统可创建关联子会话并将摘要回流。

```ts
interface ConversationMessage {
  id: string;
  conversationId: string;
  senderType: "user" | "bot" | "agent" | "system";
  senderId: string;
  targetBotId: string | null;
  sourceConversationId: string | null;
  linkedSubconversationId: string | null;
  taskId: string | null;
  runId: string | null;
  kind:
    | "text"
    | "tool_call"
    | "task_card"
    | "approval_card"
    | "memory_proposal"
    | "conflict_resolution"
    | "handoff_event"
    | "status";
  contentRef: string;
  createdAt: string;
}
```

`ConversationMessage` 与 `RunEvent` 通过 `taskId`、`runId` 和 `handoffId` 关联。时间线投影按事件序号排序，而不是只按客户端时间排序，这样系统消息、交接事件和 Agent 流式输出可以稳定地合并。

### 9.2 Task

```ts
interface Task {
  id: string;
  title: string;
  description: string;
  scope: "global" | "portfolio" | "project";
  primaryProjectId: string | null;
  parentTaskId: string | null;
  sourceConversationId: string | null;
  scheduleId: string | null;
  source: "chat" | "schedule" | "webhook" | "manual" | "system";
  status:
    | "idea"
    | "queued"
    | "in_progress"
    | "needs_user"
    | "approval"
    | "blocked"
    | "failed"
    | "to_verify"
    | "done"
    | "cancelled";
  needsAction: boolean;
  priority: "low" | "normal" | "high" | "urgent";
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
}
```

### 9.3 TaskProjectLink

一个父任务可以关联多个项目，项目页面通过关联表显示任务：

```ts
interface TaskProjectLink {
  taskId: string;
  projectId: string;
  relation: "primary" | "child" | "observed" | "reviewed";
  displayOrder: number;
}
```

### 9.4 TaskReadReceipt

```ts
interface TaskReadReceipt {
  taskId: string;
  userId: string;
  readAt: string;
}
```

`readAt` 独立于任务状态。批量标记已读不会影响运行、审批或失败状态。

### 9.5 Bot 专属 Schedule 与 Occurrence

定时器是 Bot 的原生能力之一，归属于指定 `botId`（在 Bot 面板下直接管理，全局 Schedules 视图提供跨 Bot 聚合投影）。定时器每次触发都必须继承所属 Bot 当下的记忆、技能和管辖项目范围，而不是作为孤立的静态脚本运行。

Schedule 需要保存继承策略、并发策略和补偿策略：

- `projectScopeMode`：
  - `inherit_bot`（默认）：每次触发时实时解析该 Bot 当前 `projectScope` 下的全部项目，后续新发现的项目自动纳入。
  - `filter`：在 Bot 管辖范围内进一步按标签或根目录过滤子集。
  - `explicit`：限定在指定的 `targetProjectIds` 上执行（仍受 Bot 管辖边界校验）。
- `inheritBotMemory` / `inheritBotSkills`：默认均为 `true`，触发时通过统一的 **Bot Context Assembler** 装配 `Bot 指令 + Bot Skills + Bot 级记忆 + 目标项目的项目级记忆 + 定时指令`。
- `concurrencyPolicy`：允许并行、排队或跳过重复执行。
- `misfirePolicy`：错过触发时间后补偿、跳过或只执行最近一次。
- `dedupeKey`：防止同一个时间窗口重复生成子任务。
- `maxActiveOccurrences`：限制同时运行的 Occurrence 数量。

```ts
interface Schedule {
  id: string;
  botId: string;
  name: string;
  promptTemplate: string;
  cron: string;
  timezone: string;
  enabled: boolean;
  projectScopeMode: "inherit_bot" | "filter" | "explicit";
  filterTags?: string[];
  targetProjectIds: string[];
  inheritBotMemory: boolean;
  inheritBotSkills: boolean;
  executorOverride?: DynamicExecutorSpec | null;
  reportConversationId?: string | null; // 执行汇总与记忆提案默认回流到该 Bot 对话
}

interface ScheduleOccurrence {
  id: string;
  scheduleId: string;
  botId: string;
  rootTaskId: string;
  resolvedProjectIds: string[]; // 本次触发实际解析出的项目快照
  scheduledAt: string;
  startedAt: string | null;
  completedAt: string | null;
  status: "pending" | "running" | "completed" | "failed" | "skipped";
}
```

### 9.6 Run

```ts
interface Run {
  id: string;
  taskId: string;
  conversationId: string | null;
  provider: string;
  accountId: string;
  model: string;
  nativeSessionId: string | null;
  worktreeId: string | null;
  status:
    | "queued"
    | "running"
    | "checkpointing"
    | "handoff"
    | "paused"
    | "failed"
    | "completed"
    | "cancelled";
  continuesRunId: string | null;
  startedAt: string | null;
  completedAt: string | null;
}
```

---

## 10. 同一会话跨 Agent 交接

### 10.1 目标

用户在同一个 Bot 对话中看到连续时间线，后端允许 Claude、Codex、Antigravity、OpenCode 或其他 Provider 依次执行同一个任务。

### 10.2 运行关系

```text
Conversation
└── Task
    ├── Run A: Claude / account-1
    ├── Handoff H1
    └── Run B: Codex / account-2
```

`conversationId` 和 `taskId` 保持不变。`runId`、Provider 原生 session 和账号可以改变。

### 10.3 Handoff Context

```ts
interface HandoffContext {
  schemaVersion: number;
  conversationId: string;
  taskId: string;
  sourceRunId: string;
  goal: string;
  acceptanceCriteria: string[];
  userConstraints: string[];
  decisions: string[];
  projectId: string;
  worktreeId: string | null;
  baseCommit: string | null;
  diffArtifactId: string | null;
  testArtifactId: string | null;
  recentSummary: string;
  openQuestions: string[];
  nextActions: string[];
  permissionMode: string;
  riskFlags: string[];
  excludedSecrets: string[];
}
```

### 10.4 交接流程

```text
running(A)
→ checkpointing
→ handoff_pending
→ reserve target account
→ create Run(B)
→ inject Context Bundle
→ running(B)
```

交接触发方式：

- 用户手动选择目标 Agent。
- 当前账号额度不足。
- Provider 认证失效。
- 当前 Agent 缺少目标工具。
- Run 超时或失败。
- Bot 策略指定模型或 Provider。
- Reviewer 或后续 Worker 接管。

### 10.5 Provider Adapter

```ts
interface ProviderAdapter {
  capabilities(): Promise<ProviderCapabilities>;
  startRun(input: StartRunInput): Promise<ProviderRun>;
  streamEvents(runId: string): AsyncIterable<RunEvent>;
  pauseRun(runId: string): Promise<void>;
  cancelRun(runId: string): Promise<void>;
  snapshotContext(runId: string): Promise<ContextSnapshot>;
  resumeRun(input: ResumeRunInput): Promise<ProviderRun>;
  getUsage(accountId: string): Promise<UsageSnapshot>;
  healthCheck(): Promise<ProviderHealth>;
}
```

同 Provider 交接可以优先使用原生 Resume。跨 Provider 交接创建新的原生 session，并注入 Handoff Context。

### 10.6 并发与一致性

- 交接前获得项目和 Worktree 租约。
- A 进入 checkpointing 后禁止新的写操作。
- B 启动失败时保留 A 的最后稳定状态。
- 每次 handoff 使用幂等 `handoffRequestId`。
- 只有当前持有任务租约的 Run 可以写入任务状态。
- 事件流使用单调递增序号，避免时间线乱序。

---

## 11. 多账号、额度和 Provider 调度

### 11.1 账号对象

```ts
interface AgentAccount {
  id: string;
  provider: string;
  displayName: string;
  credentialRef: string;
  hostId: string;
  enabled: boolean;
  health: "healthy" | "degraded" | "expired" | "disabled";
  maxConcurrentRuns: number;
}
```

凭证只保存引用。实际密钥放在系统 Keychain、Vault 或 Provider 自己的安全存储中。

### 11.2 额度对象

```ts
interface QuotaSnapshot {
  accountId: string;
  provider: string;
  model: string | null;
  window: "session" | "5h" | "daily" | "weekly" | "monthly";
  remaining: number | null;
  resetAt: string | null;
  observedAt: string;
  confidence: "reported" | "estimated" | "stale";
}
```

### 11.3 账号租约

```ts
interface AccountLease {
  id: string;
  accountId: string;
  runId: string;
  reservedAt: string;
  expiresAt: string;
  releasedAt: string | null;
  estimatedCost: number | null;
}
```

### 11.4 调度流程

```text
过滤 Provider 能力
→ 过滤模型和工具要求
→ 过滤账号健康状态
→ 过滤并发上限
→ 检查额度快照
→ 预占账号租约
→ 启动 Run
→ 持续记录 Usage
→ 完成或失败后释放租约
```

“额度共享”在产品中表现为统一可见、预算和调度。不同供应商账号的原生额度仍由供应商分别约束。

---

## 12. 权限、审批与安全

### 12.1 风险级别

| 动作           | 默认策略               |
| -------------- | ---------------------- |
| 读取项目元数据 | 自动                   |
| 读取代码和日志 | 自动或受限             |
| 创建分析任务   | 自动                   |
| 修改代码       | 受 Bot 权限控制        |
| 提交 Commit    | 需要策略允许           |
| Push / 创建 PR | 可配置审批             |
| 部署           | 必须审批               |
| 删除资源       | 必须审批               |
| 外发消息       | 必须审批或明确用户指令 |
| 使用高费用账号 | 按预算策略审批         |

### 12.2 输入可信边界

仓库文件、网页、Issue、PR 评论、Webhook 和外部消息都视为不可信输入。它们可以作为分析材料进入 Agent Context，但不能自动改变权限、记忆、路由或审批策略。

### 12.3 审计记录

每个高风险动作记录：

- 操作者。
- Bot 和 Agent。
- 项目和 Worktree。
- Provider、账号和模型。
- 原始请求。
- 审批人和审批时间。
- 工具调用。
- 结果和错误。
- 相关 `taskId`、`runId` 和 `handoffId`。

### 12.4 Bot 记忆体系、主动演化与 Skill 边界及冲突决策

#### 12.4.1 四层记忆架构

Bot 的记忆按作用域严格分层存储，所有记忆都绑定归属 `botId`，并遵循最小注入原则：

| 作用域 (`scope`)         | 绑定维度                 | 适用内容                                                     | 注入时机                                              |
| ------------------------ | ------------------------ | ------------------------------------------------------------ | ----------------------------------------------------- |
| `bot`（兼容原 `global`） | `botId`                  | 用户通用偏好、跨项目共性规范、通用踩坑结论、已确认的全局事实 | 该 Bot 的每次对话、每次派发任务、每次定时器触发均注入 |
| `project`                | `botId + projectId`      | 单个项目的架构特性、环境差异、端口/部署细节、历史决策        | 严格隔离，仅当任务或对话明确绑定到该项目时注入        |
| `conversation`           | `botId + conversationId` | 当前对话的临时背景、讨论共识、阶段性限制                     | 仅在当前会话有效，会话结束后可按需提炼或自然过期      |
| `task`                   | `botId + taskId`         | 单次任务的中间进展、Handoff 上下文与复盘摘要                 | 仅在当前任务及跨 Agent 交接期间使用，不污染长期记忆   |

安全红线保持不变：项目机密、Provider 凭证、部署密钥、完整外部不可信消息和未审查的仓库内容禁止写入 `bot` 长期记忆；所有写入经过明文密钥扫描拦截，且保留完整来源与审计记录。

```ts
interface BotMemoryEntry {
  id: string;
  botId: string;
  scope: "bot" | "project" | "conversation" | "task";
  projectId: string | null;
  conversationId: string | null;
  taskId: string | null;
  category: "preference" | "fact" | "constraint" | "lesson";
  summary: string;
  sourceRef: string;
  contentRef: string;
  userLocked: boolean; // 用户锁定后，Bot 不可自动覆盖或删除
  status: "active" | "superseded" | "forgotten";
  supersedesMemoryId: string | null;
  createdBy: "user" | "bot_auto" | "proposal_accepted";
  createdAt: string;
  updatedAt: string;
}
```

#### 12.4.2 记忆演化策略：静默常规记录 + 关键变更提案确认

为避免频繁打扰用户，同时保证长期记忆高可信、可演进，采用“低风险新增静默记，高影响变更弹窗问”的双轨机制：

1. **静默自动记录（低打扰、可审计撤销）**：
   - 在对话或任务中提取到的**常规、无冲突、低风险**事实与偏好（满足 `memoryPolicy.autoRecordRoutineFacts = true` 且通过安全与密钥检查），Bot 可静默写入对应层级的记忆（`createdBy = "bot_auto"`），并在消息底部以轻量徽标展示“已记住 N 条（可查看/一键撤销）”。
2. **主动弹出确认提案（`MemoryProposal`）**：以下四类关键演化绝不静默覆盖，必须生成提案卡片由用户决策：
   - **`update`（冲突更新）**：新事实与已有记忆矛盾（例如“之前记录默认用 npm，本次用户明确要求改用 pnpm”），并排展示旧记忆与新建议。
   - **`forget`（主动遗忘）**：检测到项目迁移、规则废弃或长期失效的旧记忆，建议标记为 `forgotten` 移出上下文。
   - **`promote_memory`（跨项目记忆提升）**：在管理单个项目时总结出适用于所有站点的共性经验，提议从 `project` 层提升为 `bot` 级通用记忆。
   - **`promote_to_skill`（能力沉淀为 Skill）**：多条零散的操作经验已形成可复用的多步流程或检查清单，提议沉淀为独立 Skill。

```ts
interface MemoryProposal {
  id: string;
  botId: string;
  conversationId: string | null;
  taskId: string | null;
  action: "add" | "update" | "forget" | "promote_memory" | "promote_to_skill";
  targetScope: "bot" | "project" | "conversation" | "skill";
  targetProjectId: string | null;
  targetMemoryId: string | null; // update / forget / promote 时指向原记忆
  targetSkillId: string | null; // 涉及 Skill 更新或冲突时指向对应 Skill
  proposedContent: string;
  reason: string;
  status: "pending" | "accepted" | "rejected" | "edited";
  createdAt: string;
  resolvedAt: string | null;
}
```

#### 12.4.3 Memory 与 Skill 的职责边界

Memory 和 Skill 同属 Bot 的自我成长资产，但职责严格区分：**Memory 管“是什么”，Skill 管“怎么做”**。

| 维度           | Memory（记忆）                                                                | Skill（技能）                                                           |
| -------------- | ----------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| 性质           | 声明式（Declarative）：事实、偏好、约束、现状、环境差异                       | 程序化（Procedural）：标准操作流程（SOP）、步骤清单、工具组合、输出模板 |
| 典型例子       | “偏好中文回复”“所有站点优先用 pnpm”“项目 A 用 systemd 而非 Docker，端口 8080” | “站点发布上线 SOP（构建、推镜像、切换、健康检查、回滚）”“SEO 体检流程”  |
| 粒度与变化频率 | 轻量、单点事实，随对话持续新增、更新与遗忘                                    | 结构化、版本化文档/脚本，相对稳定，按版本演进                           |
| 加载方式       | 按作用域（`bot` + 当前 `project` + 当前 `conversation`）自动装配摘要          | 按需触发加载（命中任务意图或显式调用时注入，避免挤占上下文）            |
| 协同方式       | 为 Skill 提供可变参数、偏好和项目特例                                         | 引用 Memory 中的参数与特例，执行标准化动作                              |

**推荐实践（参数化防冲突）**：编写 Skill 时，把固定步骤留在 Skill 中，把易变的环境参数、包管理器、目标主机和特例声明为可由 `Project Memory → Bot Memory → Skill 默认值` 覆盖的插槽，从根源减少 80% 的表面冲突。

#### 12.4.4 统一上下文优先级阶梯（Precedence Ladder）

当多条指令、记忆和 Skill 同时出现在一次执行上下文中时，Bot Context Assembler 按以下从高到低的固定优先级生效（核心原则：**越靠近安全红线、越具体、越靠近当前意图，优先级越高**）：

```text
1. 系统安全与权限红线（Hard Guardrails：密钥保护、Worktree 边界、高风险审批策略，不可被任何记忆或 Skill 覆盖）
2. 当前用户显式指令 & 会话级记忆（Current Turn / Conversation Memory：此刻当面要求永远最高）
3. 项目级记忆（Project Memory：具体项目的事实与特例，自动覆盖通用 Skill 中的默认做法）
4. 按需加载的 Skill（Skill Playbook：针对当前任务类型的标准步骤与检查清单）
5. Bot 级通用记忆（Bot Memory：全局默认偏好与跨项目共性知识，在无更具体规则时兜底）
```

> 关键例外保护：若某条 `Bot 级通用记忆` 被用户显式锁定（`userLocked = true`），或其更新时间明显晚于一个旧 Skill 且与该 Skill 的核心规则正面冲突（例如用户后来决定全线改用 `bun`，而旧 Skill 仍硬编码 `pnpm`），系统不得静默忽略该记忆，必须进入下述冲突决策机制。

#### 12.4.5 Memory 与 Skill 冲突决策机制

冲突按影响面和风险级别分成三类，明确划分“何时由 Bot 自动处理，何时必须由用户拍板”：

| 冲突类型                               | 判定条件                                                                                                            | 决策主体                         | 处理行为                                                                                                                                                                                                                           |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------- | -------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **类型 1：局部特例覆盖通用 Skill**     | 当前指令或 `Project Memory` 与通用 `Skill` 默认值不同，且不涉及高风险操作                                           | **Bot 自动按优先级执行**         | 严格遵循 `当前指令 > 项目级记忆 > Skill`，不打断用户，但在回复中透明说明“按项目 X 记忆使用 A 替代 Skill 默认的 B”。                                                                                                                |
| **类型 2：全局规范正面冲突（软冲突）** | `Bot 级记忆`（特别是 `userLocked` 或较新记录）与 `Skill` 规则矛盾，属于“记忆过时”或“Skill 过时”，且不涉及高风险操作 | **弹出冲突决策卡片，由用户拍板** | 展示冲突双方（记忆内容 vs Skill 段落）与更新时间，提供 3 个一键决策：<br>1. **以记忆为准，并同步更新该 Skill**（适合 Skill 过时）<br>2. **以 Skill 为准，更新或遗忘该记忆**（适合旧记忆过时）<br>3. **保留二者，仅本次按特例执行** |
| **类型 3：高风险冲突**                 | 涉及生产部署目标、删除资源、权限放宽、外部发送、核心安全检查跳过等高风险动作，且记忆与 Skill 不一致                 | **强制暂停，必须由用户审批决策** | 进入 `approval / conflict_resolution` 阻塞态，禁止 Bot 自行猜测继续执行，待用户明确选择并写入审计记录后恢复。                                                                                                                      |

### 12.5 生产部署编排

部署属于 Control Plane 的审批和编排能力。生产镜像必须由 CNB 构建并推送到镜像仓库，再由流水线让生产服务器拉取指定镜像并运行。生产服务器不执行 `docker build`、`docker compose build` 或通过远程脚本触发本地构建。

部署任务需要保存构建版本、镜像摘要、审批记录、发布切换、健康检查和回滚证据。发布切换与健康检查成功后，按项目清理不再使用的历史容器和镜像，同时保留当前版本、最近一个明确的回滚版本以及仍被容器引用的镜像。失败或回滚时不执行清理。

### 12.6 独立加密密钥库（Secret Vault）与运行时临时解密

密钥、API Token、用户账号密码、SSH 私钥、数据库连接串和部署凭证等敏感信息，不得存入 Bot 记忆、Skill、对话历史、业务 SQLite 表或运行日志，而是托管在独立加密的 **Secret Vault** 中，按需在执行边界临时解密使用。

#### 12.6.1 引用与密文彻底分离

- **逻辑引用（`secretRef`）**：Bot 记忆、Skill 参数槽、任务模板和业务数据库中只允许出现稳定引用句柄（例如 `secret://cloudflare/api-token`、`secret://proj/youidian/db-password`），严禁写入明文。
- **元数据与密文分离**：SQLite 仅保存访问控制和审计所需的元数据（`secret_metadata`），真实密文载荷独立存放在外部数据目录的加密保险箱文件 `vault/secrets.vault.enc`（目录权限 `0700`，文件权限 `0600`）中。

```ts
interface SecretMetadata {
  id: string;
  key: string; // 逻辑引用键，如 "cloudflare/api-token"
  label: string;
  kind: "api_key" | "password" | "token" | "ssh_key" | "env_bundle" | "other";
  scope: "global" | "bot" | "project";
  botId: string | null;
  projectId: string | null;
  allowedBotIds: string[]; // 允许读取该凭证的 Bot 白名单（空表示按 scope 默认校验）
  allowedSkillIds: string[]; // 允许注入该凭证的 Skill 白名单（可选进一步收窄）
  requireApproval: boolean; // 高敏凭证可要求每次使用前弹审批
  createdAt: string;
  updatedAt: string;
  lastUsedAt: string | null;
}
```

#### 12.6.2 加密与主密钥保护

- **静态加密**：保险箱内每条密文使用 **AES-256-GCM（AEAD 认证加密）** 独立随机 Nonce 加密，防止篡改和重放。
- **主密钥托管（Master Key）**：
  - 桌面/本机环境优先由操作系统原生钥匙串托管主密钥（macOS Keychain、Windows Credential Manager、Linux Secret Service）；
  - 无系统钥匙串或 Headless 环境下，支持由用户主口令通过 **Argon2id**（内存硬化 KDF）派生解锁密钥，不落盘明文主密钥。

#### 12.6.3 运行时临时解密与零回显注入（Just-In-Time Ephemeral Resolution）

当 Bot、Skill 或动态执行者在执行工具或命令时声明需要某个 `secretRef`，由 Control Plane 按以下流程完成临时解密：

```text
Skill / 工具声明 secretRef
→ 校验 Bot / Skill / Project 访问权限边界
→ 若 requireApproval = true 或命中高风险动作，暂停等待用户审批
→ Secret Vault 在内存中临时解密（不落盘、不写入事件表）
→ 仅向目标工具/子进程的受控边界注入（如临时环境变量或受控 HTTP Header，默认不拼入大模型 Prompt 上下文）
→ 标准输出、错误日志、事件流与 Handoff Context 经过实时明文脱敏过滤器（命中即替换为 [REDACTED:<key>]）
→ 单次调用或 Run 结束立即释放内存引用，并写入不含明文的访问审计记录
```

#### 12.6.4 迁移导入与加密导出

为支持用户换机、多端迁移和灾备恢复，Secret Vault 原生支持受控导入导出：

- **加密导出**：导出时必须由用户设置独立的迁移口令（Passphrase），采用 `Argon2id + AES-256-GCM` 生成独立的 `.botvis-vault.enc` 加密文件（包含格式版本、KDF 参数、盐值、密文和完整性标签）。默认禁止导出裸明文文件；导出行为强制记入审计日志。
- **安全导入**：
  - 支持导入 `.botvis-vault.enc`，验证口令解密后，使用当前机器的主密钥重新加密入库；
  - 支持从 `.env` 或常见密码管理器导出文件进行单向导入（解析后直接加密写入 Vault，并提示用户及时清理原始明文文件）；
  - 导入时提供明确冲突策略：`skip`（保留现有）、`overwrite`（覆盖）或 `rename`（按新键名并存），并先给出差异预览再执行。

---

## 13. 技术架构

### 13.1 总体架构

```mermaid
flowchart LR
    U[用户] --> UI[Desktop / Web UI]
    UI --> G[Conversation Gateway]
    G --> S[Bot Control & Context Assembler]
    S --> R[Project Registry]
    S --> T[Task Router]
    T --> W[Workflow / Task Graph]
    W --> Q[Quota & Account Broker]
    Q --> A[Provider Adapter]
    A --> X[Agent Worker]
    X --> P[Project Worktree]

    T --> E[Event Store]
    W --> E
    A --> E
    E --> V[Read Models / Projections]
    V --> UI

    X --> AR[Artifact Store]
    AR --> H[Handoff Context]
```

### 13.2 Control Plane

负责：

- Conversation Gateway
- Bot Profile
- Project Registry
- Project Discovery
- Task Router
- Task Graph
- Account Broker
- Quota Ledger
- Approval Policy
- Audit Log
- Read Model Projection
- Notification and Inbox

### 13.3 Execution Plane

负责：

- Agent CLI 或 Agent API。
- 项目 Worktree。
- Shell、Git、浏览器和 MCP 工具。
- Provider 原生会话。
- 运行日志和测试结果。
- 代码、部署和外部系统操作。

第一阶段可以把 Control Plane 和 Execution Plane 放在同一台机器上。逻辑边界先独立，后续再拆为多节点。

### 13.4 推荐技术栈

#### MVP

- 语言：TypeScript。
- Runtime：Node.js。
- UI：复用 Up.computer Web / Desktop UI，再逐步增加 Portfolio 页面。
- 服务框架：复用 Up.computer Server 和 RPC 边界。
- 数据库：SQLite WAL，适合个人本地部署。
- 事件：SQLite append-only event table。
- 队列：本地持久化任务队列和 Worker lease。
- 文件存储：本地 userdata 目录。
- 凭证：macOS Keychain、Windows Credential Manager、Linux Secret Service 或 Vault。
- 实时通信：WebSocket 或 SSE。

#### 多节点阶段

- 数据库：PostgreSQL。
- 事件总线：NATS 或 Redis Streams。
- 任务编排：先保持自有状态机，长期任务规模增加后评估 Temporal 或 Hatchet。
- 工件存储：S3、MinIO 或受控对象存储。
- 观测：OpenTelemetry、Prometheus、Grafana。

### 13.5 Up.computer 适配边界

优先复用：

- `BotService`
- `TaskRepository`
- `TaskAgentService`
- `TaskAgentRun`
- `automations`
- Provider Adapter
- Worktree 和 Git 集成
- 现有 RPC / WebSocket 协议

建议新增包或模块：

- `project-discovery`
- `project-registry`
- `supervisor-routing`
- `portfolio-task`
- `task-projections`
- `handoff-context`
- `account-broker`

Orca 的 Bot Group、Run、Task、Dispatch、Decision Gate 和远程 Worktree 作为设计参考，保持单一执行平面，避免重复维护 Provider 会话。

---

### 13.6 服务边界和职责

第一版可以使用一个 Node.js 进程，但代码按下面的边界组织。每个边界都通过明确的输入、输出和事件交互，避免把所有逻辑塞入 Bot Prompt 或单个 Service。

| 模块                    | 主要职责                                                       | 不负责的内容           |
| ----------------------- | -------------------------------------------------------------- | ---------------------- |
| Conversation Gateway    | 接收消息、解析 `@`、维护时间线、提案卡片与流式输出             | 决定项目路径和账号     |
| Bot Router              | 判断独立对话/单项目/全量派发，基于 Bot 管辖范围生成路由计划    | 直接执行 Shell 和 Git  |
| Bot Context Assembler   | 按优先级阶梯装配指令、Skills、四层记忆，执行冲突检测与提案生成 | 直接修改代码仓库       |
| Project Registry        | 保存项目、根目录、标签、健康摘要和扫描证据                     | 执行 Agent 任务        |
| Discovery Worker        | 扫描文件系统、识别仓库和框架、生成候选项目                     | 自动修改用户代码       |
| Task Orchestrator       | 创建父子任务、动态派生执行者 Run、维护租约和重试               | 解析供应商原生协议     |
| Provider Adapter        | 统一不同 Agent 的启动、暂停、事件、用量和恢复                  | 决定业务优先级         |
| Account Broker          | 账号健康、额度快照、并发租约和候选排序                         | 保存明文凭证           |
| Handoff Service         | checkpoint、Context Bundle、跨 Provider 交接和恢复             | 改写原始任务目标       |
| Projection Worker       | 从事件生成 Bot 视图、Inbox、项目会话和 Schedule 视图           | 产生新的业务事实       |
| Secret Vault            | 独立加密托管凭证、运行时临时解密注入、输出脱敏与加密导入导出   | 将明文暴露给模型上下文 |
| Approval & Memory Guard | 高风险审批、明文密钥拦截、记忆锁保护、冲突决策与审计关联       | 绕过用户审批           |

### 13.7 核心状态机

任务、运行和交接使用显式状态机。状态转换必须由领域命令产生，并写入事件，UI 不直接改数据库状态。

```mermaid
stateDiagram-v2
    [*] --> queued
    queued --> in_progress: dispatch
    in_progress --> needs_user: ask_user
    in_progress --> approval: request_approval
    in_progress --> to_verify: run_completed
    in_progress --> failed: run_failed
    in_progress --> blocked: dependency_blocked
    needs_user --> queued: user_replied
    approval --> queued: approved
    approval --> cancelled: rejected
    failed --> queued: retry
    blocked --> queued: unblock
    to_verify --> done: verified
    to_verify --> queued: verification_failed
    queued --> cancelled: cancel
```

交接状态单独记录在 `Handoff` 中。原 Run 进入 `checkpointing` 后，只有 checkpoint 成功才能进入 `handoff_pending`。目标 Run 启动失败时，Handoff 进入 `failed`，任务回到原 Run 的最后稳定状态或进入需要用户处理状态。

### 13.8 数据库表和索引建议

SQLite 和 PostgreSQL 共用逻辑模型，字段类型在迁移层适配。第一版至少需要以下表：

| 表                     | 关键字段                                                            | 关键索引                                           |
| ---------------------- | ------------------------------------------------------------------- | -------------------------------------------------- |
| `project_root_groups`  | `id`, `host_id`, `path`, `status`                                   | `host_id, path` 唯一索引                           |
| `project_candidates`   | `id`, `root_group_id`, `real_path`, `confidence`, `review_state`    | `root_group_id, review_state`                      |
| `projects`             | `id`, `stable_key`, `name`, `kind`, `status`, `logo_ref`            | `stable_key` 唯一索引，`status`                    |
| `project_tags`         | `project_id`, `tag`, `source`                                       | `tag, project_id`                                  |
| `bots`                 | `id`, `name`, `enabled`, `project_scope_json`, `memory_policy_json` | `enabled, updated_at`                              |
| `bot_skills`           | `id`, `bot_id`, `name`, `version`, `content_ref`, `enabled`         | `bot_id, enabled`                                  |
| `bot_memories`         | `id`, `bot_id`, `scope`, `project_id`, `conversation_id`, `status`  | `bot_id, scope, project_id, status`                |
| `bot_memory_proposals` | `id`, `bot_id`, `action`, `target_scope`, `status`, `created_at`    | `bot_id, status, created_at`                       |
| `conversations`        | `id`, `bot_id`, `scope`, `project_id`                               | `bot_id, updated_at`                               |
| `tasks`                | `id`, `parent_task_id`, `schedule_id`, `status`, `needs_action`     | `status, needs_action, updated_at`                 |
| `task_project_links`   | `task_id`, `project_id`, `relation`                                 | `project_id, task_id`                              |
| `runs`                 | `id`, `task_id`, `provider`, `account_id`, `executor_spec_json`     | `task_id, created_at`                              |
| `handoffs`             | `id`, `task_id`, `source_run_id`, `target_run_id`, `status`         | `task_id, created_at`                              |
| `account_leases`       | `account_id`, `run_id`, `expires_at`, `released_at`                 | `account_id, released_at`                          |
| `schedules`            | `id`, `bot_id`, `project_scope_mode`, `cron`, `timezone`, `enabled` | `bot_id, enabled, next_run_at`                     |
| `schedule_occurrences` | `schedule_id`, `dedupe_key`, `status`                               | `schedule_id, scheduled_at`, `dedupe_key` 唯一索引 |
| `events`               | `aggregate_type`, `aggregate_id`, `sequence`, `type`, `payload`     | `aggregate_id, sequence` 唯一索引                  |
| `read_receipts`        | `task_id`, `user_id`, `read_at`                                     | `user_id, read_at`                                 |
| `secret_metadata`      | `id`, `key`, `scope`, `bot_id`, `project_id`, `require_approval`    | `key` 唯一索引，`scope, project_id`                |
| `secret_access_logs`   | `id`, `secret_id`, `bot_id`, `skill_id`, `task_id`, `run_id`        | `secret_id, created_at`                            |
| `audit_records`        | `actor`, `action`, `task_id`, `run_id`, `created_at`                | `task_id, created_at`                              |

`events` 表保存状态转换依据，投影表可以删除后重建。大文件、补丁、测试报告和上下文包只保存 `artifact_id`，正文放在本地 Artifact Store，避免数据库被单个运行日志占满。

### 13.9 项目扫描器伪代码

```ts
async function scanRootGroup(group: ProjectRootGroup, checkpoint: ScanCheckpoint) {
  const queue = await restoreDirectoryQueue(group, checkpoint);

  while (queue.hasNext()) {
    const directory = queue.next();
    if (directory.depth > group.maxDepth || isExcluded(directory.path)) continue;

    const metadata = await readBoundedMetadata(directory.path);
    const evidence = detectGitAndFrameworkSignals(metadata);
    const candidate = scoreCandidate(directory, evidence);
    await saveCandidate(candidate);

    if (candidate.kind === "container" || candidate.kind === "ordinary_folder") {
      queue.addChildren(directory, group.maxDepth);
    }
    await saveCheckpoint(group.id, queue.cursor(), candidate.id);
  }
}
```

扫描器只读取有限大小的配置和元数据文件。它不执行项目脚本，不安装依赖，不运行构建命令，也不把 README 全文直接塞进 Bot 上下文。扫描结果先进入候选表，再由确认动作转成正式项目。

### 13.10 路由器伪代码

```ts
async function buildRoutePlan(input: UserRequest): Promise<RoutePlan> {
  const bot = selectActiveBot(input);
  const explicit = parseMentionsAndPaths(input.text);
  const intent = classifyIntent(input.text, explicit);

  // 纯对话、咨询、记忆整理或定时器讨论，不强制绑定项目
  if (intent.kind === "bot_chat" && !explicit.project && !explicit.path && !explicit.url) {
    return createBotChatPlan({ bot, scope: "bot" });
  }

  // 解析该 Bot 当前管辖范围内的项目集
  const managedProjects = await projectRegistry.resolveBotScope(bot.projectScope);

  // 对管辖全部项目或按条件批量派发
  if (intent.kind === "portfolio_fanout") {
    const targets = filterByIntent(managedProjects, intent);
    return createPortfolioFanoutPlan({
      bot,
      targetProjects: targets,
      executorSpec: deriveDynamicExecutor(bot, intent),
    });
  }

  const candidates = rankByPriority(managedProjects, explicit, input.conversationScope, intent);
  if (candidates.length === 0) return requestClarification("管辖范围内未找到匹配项目");
  if (candidates[0].confidence < ROUTE_CONFIRM_THRESHOLD) {
    return requestProjectConfirmation(candidates.slice(0, 5));
  }

  return createSingleProjectPlan({
    bot,
    project: candidates[0].project,
    executorSpec: deriveDynamicExecutor(bot, intent, candidates[0].project),
  });
}
```

路由器返回计划，不直接启动 Run。用户确认、策略检查和账号租约通过后，Task Orchestrator 才创建执行任务。这使自动路由可以被审计、预览、取消和重试。

## 14. API 草案

### 14.1 项目扫描

```http
POST /project-root-groups
POST /project-root-groups/{id}/scan
GET  /project-root-groups/{id}/candidates
POST /project-candidates/{id}/confirm
POST /project-candidates/{id}/ignore
GET  /projects/search?q=plotlyzer&tag=web
GET  /projects/{projectId}
GET  /projects/{projectId}/sessions
```

### 14.2 Bot、记忆、技能、定时器与任务

```http
GET    /bots
POST   /bots
PATCH  /bots/{botId}
DELETE /bots/{botId}
GET    /bots/{botId}/activity
GET    /bots/{botId}/projects

GET    /bots/{botId}/memories?scope=bot|project|conversation|task&projectId=...
POST   /bots/{botId}/memories
PATCH  /bots/{botId}/memories/{memoryId}
DELETE /bots/{botId}/memories/{memoryId}
GET    /bots/{botId}/memory-proposals?status=pending
POST   /bots/{botId}/memory-proposals/{proposalId}/resolve

GET    /bots/{botId}/skills
POST   /bots/{botId}/skills
PATCH  /bots/{botId}/skills/{skillId}
DELETE /bots/{botId}/skills/{skillId}

GET    /bots/{botId}/schedules
POST   /bots/{botId}/schedules
PATCH  /schedules/{scheduleId}
POST   /schedules/{scheduleId}/trigger

POST   /conversations
POST   /conversations/{conversationId}/messages
POST   /tasks
POST   /tasks/{taskId}/children
POST   /tasks/{taskId}/route
GET    /tasks/inbox
POST   /tasks/read-receipts
```

### 14.3 Handoff

```http
POST /tasks/{taskId}/handoffs
GET  /tasks/{taskId}/handoffs
POST /runs/{runId}/pause
POST /runs/{runId}/resume
POST /runs/{runId}/cancel
GET  /conversations/{conversationId}/timeline
```

### 14.4 Provider 和额度

```http
GET  /providers
GET  /accounts
POST /accounts/{accountId}/health-check
GET  /usage
GET  /usage/accounts/{accountId}
POST /runs/{runId}/leases
DELETE /runs/{runId}/leases/{leaseId}
GET  /events?aggregateType=task&aggregateId={id}
GET  /tasks/{taskId}/timeline
GET  /notifications
POST /projections/rebuild
```

### 14.5 Secret Vault 与跨设备迁移

```http
GET    /secrets
POST   /secrets
PATCH  /secrets/{secretId}
DELETE /secrets/{secretId}
GET    /secrets/{secretId}/access-logs
POST   /secrets/export              # 口令加密导出 .botvis-vault.enc
POST   /secrets/import/preview      # 预览冲突与变更清单
POST   /secrets/import              # 导入加密包或单向导入外部凭证
POST   /migration/export            # 导出外部数据资产包（不含密钥明文）
POST   /migration/import            # 恢复 Bot、记忆、Skill 与注册表资产
```

所有会创建或改变事实状态的请求都要求 `Idempotency-Key` 或 `Request-Id`。服务端保存请求结果和领域对象引用，客户端超时重试不能重复创建 Task、Run、Occurrence、Handoff 或 Lease。批量操作返回逐项结果，包括成功、已跳过、无权限、状态不允许和可重试错误。

---

## 15. 开发分阶段计划

### Phase 0：代码基座与边界确认

目标：建立 Up.computer fork 和自有模块边界。

工作项：

- 固定上游版本和分支策略。
- 保留上游 `upstream` remote。
- 验证本地开发、Provider 登录、基本聊天和 Worktree。
- 绘制现有 `BotService`、`TaskRepository`、`TaskAgentService` 和 Provider 流程。
- 建立自有包命名和数据库迁移规范。
- 建立测试夹具和事件日志格式。
- 输出上游 commit、启动命令、数据库迁移位置、Provider Adapter 入口、Bot/Task RPC 入口、测试命令和许可证/商标保留清单。
- 记录上游可复用模块与自有改动的边界，避免直接修改上游核心文件造成后续同步困难。

验收：

- 可以运行一个 Bot 对话。
- 可以创建、运行、完成和恢复任务。
- 可以运行至少两个 Provider。

### Phase 1：项目注册与发现

目标：用户可以配置项目群根目录并查看识别结果。

工作项：

- 实现 `ProjectRootGroup`。
- 实现最多三层扫描。
- 实现排除目录规则。
- 实现 Git 和框架识别器。
- 实现置信度和证据记录。
- 实现待确认区。
- 实现自动标签和用户标签分离。
- 实现 logo 候选和缓存缩略图。
- 实现首次手动确认和后续增量扫描。
- 增加扫描队列限速、取消、暂停、恢复、目录级失败隔离和增量去抖。
- 为单个文件设置大小上限，采用配置白名单读取内容，禁止执行发现到的项目脚本。

验收：

- 能发现常见 Web、iOS、Android、Java、Python、Go、Rust 和 Flutter 项目。
- 能区分项目、Monorepo 容器和普通文件夹。
- 用户手动图标不会被自动扫描覆盖。

### Phase 2：自主创建 Bot、分层记忆与动态派发路由

目标：用户无需预设编制即可创建自己的 Bot，支持独立对话、动态管辖项目、记忆演化与多执行者派发。

工作项：

- 去掉强制多角色 7-Bot 预置，改为首次初始化一次性提供 1 个可编辑/可删除的默认个人 Bot（`bot-default`），并提供完整的 Bot CRUD 与 `projectScope` 配置。
- 支持不绑定项目的纯 Bot 独立对话、单项目派发与管辖全量项目 Fan-out。
- 实现四层记忆存储、静默常规记录、`MemoryProposal` 确认卡片以及 Memory/Skill 优先级与冲突决策。
- 增加 `project_search`、`project_get`、`project_health`、`task_route`、`executor_spawn`、`memory_propose` 工具。
- 实现显式 `@Bot`、`@Project` 解析、别名/标签/框架路由和低置信度候选确认。
- 实现父任务、项目子任务、动态执行者配置和项目租约。

验收：

- 首次打开即有 1 个可编辑/可删除的默认个人 Bot 可直接对话，不强制预置多角色编制，删除后重启不复活，并支持按需创建更多 Bot。
- 不绑定项目即可直接与 Bot 对话，也可以一句话对管辖全部项目派发父子任务。
- `@Bot @Project` 可以覆盖自动路由。
- Bot 不需要把全部项目源码放入 Prompt，常规记忆静默沉淀，冲突/遗忘/跨项目提炼有明确确认卡片。

### Phase 3：任务中心、项目视图和定时任务投影

目标：任务只保存一份，多个入口都能查看。

工作项：

- 实现全局 Inbox。
- 实现 Needs Action 优先排序。
- 实现独立 Read Receipt。
- 实现批量标记已读、归档、取消和重试。
- 实现项目会话列表。
- 实现 Schedule、Occurrence 和子任务关系。
- 实现 Bot 回复中的任务、项目和审批深链接。

验收：

- 同一个任务在 Bot、全局 Inbox、Schedule 和项目页显示一致。
- 批量标记已读不会清除审批或阻塞。
- 定时任务子任务可以从两个入口打开同一个任务会话。

### Phase 4：跨 Provider 会话交接

目标：同一个用户可见会话可以在不同 Agent 之间继续。

工作项：

- 实现 `RunEvent`。
- 实现 `HandoffContext`。
- 实现 `HandoffService`。
- 实现手动交接 UI 和命令。
- 实现 Provider 原生 Resume。
- 实现跨 Provider 新 Session + Context Bundle。
- 实现项目和 Worktree 租约。
- 实现交接幂等和恢复。

验收：

- Claude → Codex 可以保留目标、决策、补丁和测试结果。
- 同一会话时间线连续显示。
- 交接失败时可以回到原 Run。
- A 和 B 不会同时写入同一 Worktree。

### Phase 5：多账号和额度调度

目标：统一管理多个 Provider 账号并自动选择可用账号。

工作项：

- 实现账号登记和凭证引用。
- 实现额度快照。
- 实现 Account Lease。
- 实现 Provider 健康检查。
- 实现并发上限。
- 实现额度不足和认证失败时的自动切换。
- 实现 Workspace、Bot、Project 和全局预算。

验收：

- 两个 Provider、每个两个账号可以并发运行。
- 一个账号耗尽后，任务可以交接到另一个账号。
- 账号密钥不进入数据库明文、Prompt 或日志。

### Phase 6：远程执行和外部入口

目标：让 Bot 能在其他机器长期运行并接收外部任务。

工作项：

- 引入 Host 和 Execution Node。
- 支持 SSH、Tailscale 和远程 Agent Server。
- 支持远程项目注册。
- 支持 Webhook、MCP、Telegram 或飞书。
- 增加渠道身份和请求审计。
- 增加外部事件去重和重试。

验收：

- 用户电脑离线后，服务器上的任务继续运行。
- Bot 回复仍回到同一个 Conversation。
- 外部请求不能绕过项目权限和审批策略。

---

## 16. 测试方案

### 16.1 单元测试

- 路径规范化。
- 三层目录边界。
- 排除目录规则。
- Git 仓库识别。
- 框架识别和标签生成。
- Logo 候选排序。
- `@Bot` 和 `@Project` 解析。
- 路由置信度。
- 父子任务关系。
- Schedule Occurrence 生成。
- Read Receipt。
- Handoff Context 编解码。
- Account Lease 过期和释放。

### 16.2 集成测试

- 项目扫描到任务创建的完整流程。
- Bot 按管辖范围查询项目后创建子任务并动态派发执行者。
- Worker 完成后唤醒 Bot 对话。
- 定时任务生成项目子任务。
- Provider A 失败后交接 Provider B。
- Worktree 租约阻止并发写入。
- 账号额度不足时路由到下一个账号。

### 16.3 压力测试

- 100、500 和 1000 个项目注册表。
- 100 个项目的增量扫描。
- 1000 个任务的 Inbox 查询。
- 50 个并行 Run。
- 10 个同时进行的 Handoff。
- 事件投影重建。
- 数据库备份和恢复。

### 16.4 安全测试

- 未授权 Bot 不能访问项目路径。
- Worker 只能访问绑定 Worktree。
- Webhook 重放不能重复创建任务。
- 外部文本不能改变权限策略。
- 凭证不会进入日志、事件和 Handoff Context。
- 项目扫描不会跨越用户配置的根目录。

---

## 17. 观测与成功指标

### 17.1 产品指标

- Bot 请求成功路由率。
- 需要用户澄清的路由比例。
- 自动识别项目确认率。
- 任务从创建到首次运行的等待时间。
- 需要用户处理任务的平均响应时间。
- 任务完成率。
- 失败后恢复率。
- Handoff 成功率。
- Handoff 后任务继续完成率。
- 定时任务成功率。
- 路由置信度分布和人工确认比例。
- 项目误报率、漏报率和用户修正率。
- Handoff 后任务继续完成率。
- 重复 Run、重复写入和重复 Occurrence 比例。
- CNB 部署审批通过率、回滚率和健康检查通过率。

### 17.2 系统指标

- 项目扫描耗时。
- 项目注册表查询 P95。
- Inbox 查询 P95。
- Agent Run 启动成功率。
- Provider 健康检查成功率。
- Account Lease 冲突率。
- 事件投影延迟。
- 事件重放恢复时间。
- 本地数据库备份成功率。

### 17.3 运行日志

每个 Run 记录：

- Provider 和账号。
- 模型。
- 首次响应时间。
- 总耗时。
- Token 或额度信息。
- 工具调用数量。
- 文件变更数量。
- 测试结果。
- 错误类型。
- 是否发生 Handoff。

### 17.4 非功能目标

- 100 个项目的项目搜索 P95 目标不超过 300ms，具体目标以基准测试结果校准。
- 任务状态变化通过 WebSocket 或 SSE 推送，正常情况下 UI 延迟目标不超过 1 秒。
- 扫描器支持取消、断点恢复和单目录失败后继续扫描。
- 控制平面重启后不丢失任务、审批、Run 和 Handoff 状态。
- 所有创建任务、启动 Run、交接、审批和状态变更使用幂等请求键。
- Provider 暂时不可用时，任务进入可恢复状态并保留重试原因。
- 项目扫描不阻塞 Bot 对话和已运行的 Agent，扫描期间 Bot 响应延迟需要单独观测。
- 数据库、事件和 Handoff Artifact 支持本地备份和恢复演练。

---

## 18. 独立外部数据目录、软件升级隔离与迁移备份

### 18.1 数据与软件本体彻底解耦（版本升级不丢失）

用户的 Bot 定义、分层记忆、Skills、Secret Vault、项目注册表和历史运行数据属于长期个人资产，必须**完全存储在软件本体安装目录之外**，确保软件升级、重装、切换客户端形态（Desktop / Web / CLI）或开发版/正式版并行时绝不丢失或被清空。

- **数据目录解析优先级**：
  1. 启动参数 `--data-dir <path>`
  2. 环境变量 `BOTVIS_DATA_DIR`
  3. 系统默认外部用户数据目录（macOS / Linux 默认 `~/.botvis`，Windows 默认 `%LOCALAPPDATA%\Botvis`，并支持用户在设置页迁移到自定义路径，例如外置磁盘或自有同步目录）
- **目录分层设计（可读知识资产与加密 Vault 物理分离）**：

```text
<BOTVIS_DATA_DIR>/
├── config.json                  # 全局用户配置（带 schemaVersion）
├── state/
│   └── botvis.db                # SQLite WAL（控制平面事件流与投影索引）
├── assets/                      # 可读、可独立备份/Git 托管的知识资产
│   ├── bots/                    # Bot 定义文件（YAML/JSON）
│   ├── memories/                # 分层记忆可读镜像（Markdown/JSON，按 bot/project 分目录）
│   └── skills/                  # 用户与 Bot 沉淀的 Skill 目录（独立文件夹 + SKILL.md）
├── vault/                       # 独立加密密钥库（权限 0700，物理隔离，防止误推到同步仓库）
│   └── secrets.vault.enc
├── artifacts/                   # Diff、测试报告、Handoff Context 等大产物
└── backups/                     # 每次版本升级前自动落盘的只读备份快照
```

- **版本迭代保护机制**：
  1. **只增不毁**：应用安装包更新、自动升级或卸载重装默认只替换程序本体，严禁清理或覆盖 `<BOTVIS_DATA_DIR>`。
  2. **升级前自动快照**：每次新版本启动并检测到 Schema 需要迁移时，先自动向 `backups/pre-upgrade-<from>-to-<to>/` 备份数据库与关键资产，再执行前向增量迁移（Forward-only Versioned Migrations）；迁移失败可一键回退到快照。
  3. **文件优先可重建**：`assets/bots/`、`assets/memories/` 与 `assets/skills/` 采用人类可读的稳定格式并与 SQLite 索引保持同步；即使 SQLite 索引异常损坏，也可直接从外部可读文件完整重建所有 Bot、记忆与 Skill，不被特定软件版本锁死。

### 18.2 迁移导出与恢复

本地优先阶段提供两类可独立使用或组合使用的迁移包：

1. **普通资产迁移包（`.botvis-bundle.zip`）**：
   - 包含 Bot 配置、四层记忆（`assets/memories`）、Skills（`assets/skills`）、Schedules、项目注册表、任务与事件摘要、Handoff Context 和 Artifact 索引。
   - 敏感凭证在此包中**仅保留 `secretRef` 引用句柄，绝不含任何明文密钥**。
2. **密钥库加密迁移包（`.botvis-vault.enc`）**：
   - 由用户指定独立迁移口令加密导出，包含全部加密凭证与 `secretRef` 映射，导入新设备后自动与上述资产中的引用无缝恢复绑定。

跨设备恢复流程：

1. 指定外部数据目录 `<BOTVIS_DATA_DIR>` 并导入资产包（或直接挂载已有外部数据目录）。
2. 如需恢复凭证，导入 `.botvis-vault.enc` 并输入迁移口令，用本机主密钥重新加密落盘。
3. 校验 `ProjectRootGroup` 本地路径并重新扫描项目。
4. 校验项目真实路径和 Git remote，将本机不存在的项目标记为 `missing`。
5. 恢复 Bot、记忆、Skill、Schedule、Task 和 Run 状态，校验所有 `secretRef` 引用完整性（缺失项在 UI 中高亮提示补充）。
6. 不自动恢复高风险运行，等待用户确认。

---

## 19. 风险与应对

### 风险一：项目误识别

应对：保存证据和置信度，低置信度进入待确认区，保留用户覆盖。

### 风险二：项目数量扩大后上下文过大

应对：Bot 使用 `project_search` 和 `project_get` 工具按需检索，并按作用域最小注入记忆与 Skill，避免把所有项目全文放入 Prompt。

### 风险三：多个 Worker 同时修改同一项目

应对：项目租约、Worktree 隔离、并发锁和 CI Gate。

### 风险四：跨 Provider 交接上下文丢失

应对：标准化 Handoff Context、补丁引用、测试工件和事件索引。交接前必须保存 checkpoint。

### 风险五：账号共享违反 Provider 条款

应对：账号调度只管理用户本人合法拥有的账号和 Provider 允许的用法。额度统一展示不代表供应商原生额度可以合并。

### 风险六：上游框架更新造成冲突

应对：自有逻辑放入独立包和插件边界，保留上游 remote，定期同步并运行兼容性测试。

### 风险七：Bot 被外部内容诱导执行高风险动作

应对：外部内容进入不可信 Context，权限策略由控制平面决定，部署、删除、外发和高费用操作需要审批。

### 风险八：扫描项目时读取敏感目录

应对：用户显式配置根目录，默认排除密钥、依赖和缓存目录，扫描器只读取元数据和有限配置文件。

---

## 20. 开源基座评估

### 20.1 Up.computer

适合作为第一阶段主基座：

- 已有 Bot、Task、Worker、Planner 和 Automation。
- 代码和任务相关模块边界相对清晰。
- 适合继续扩展 Supervisor、Project Registry 和 Task Projection。
- 本地优先路径更符合当前目标。

仓库：[krl-gr/upcomputer](https://github.com/krl-gr/upcomputer)

### 20.2 Orca

适合作为体验和编排参考：

- Bot Group。
- Run、Task、Dispatch、Worker 和 Decision Gate。
- 远程 Orca Server。
- 多账号隔离和 Hot Swap。
- 外部渠道和自动化。
- Worktree-native 项目视图。

需要评估 Orca Cloud 连接器依赖、庞大代码库和较高上游同步成本。

仓库：[stablyai/orca](https://github.com/stablyai/orca)

### 20.3 T3 Code

适合作为底层运行时和 Provider 控制参考。Up.computer 已经在此基础上增加了 Bot 和任务层。

仓库：[pingdotgg/t3code](https://github.com/pingdotgg/t3code)

### 20.4 Paseo

适合参考 daemon、SDK、插件和远程 Agent 执行。如果未来需要独立控制平面和多执行节点，可以评估作为额外执行适配器。

仓库：[getpaseo/paseo](https://github.com/getpaseo/paseo)

### 20.5 Cindy

适合参考角色、长期目标、记忆、渠道和多设备体验。其开源客户端不包含完整自托管后端，适合借鉴交互设计和产品概念。

仓库：[makecindy/cindy](https://github.com/makecindy/cindy)

---

## 21. 第一阶段完成定义

第一阶段完成时，应满足：

- 用户可以添加项目群根目录。
- 系统可以最多三层扫描并识别常见项目。
- 用户可以确认、忽略和修改扫描结果。
- 默认打开 Bot 列表，首次初始化仅提供 1 个可编辑/可删除的默认个人 Bot（不强制预置多角色编制，删除后不复活）；用户可以自由编辑、删除或创建更多自己的 Bot 并配置项目管辖范围。
- 用户可以不绑定任何项目与 Bot 独立对话，也可以一键指令其对管辖的全部项目批量派发子任务并动态指定执行者。
- Bot 拥有四层隔离记忆（`bot` / `project` / `conversation` / `task`），支持常规静默记录以及冲突更新、遗忘、跨项目提炼的提案确认。
- Memory 与 Skill 职责边界清晰，具备显式优先级阶梯与三类冲突决策流程。
- Bot 专属定时器在触发时动态继承该 Bot 的管辖项目范围、记忆和技能，生成的子任务在定时任务、Bot 对话和项目页同源投影。
- 用户可以使用 `@Bot` 和 `@Project`。
- 全局任务中心可以按需要用户处理排序。
- 批量已读独立于任务状态。
- 一个任务可以被至少两个 Provider 依次执行。
- Handoff 保留目标、决策、文件差异和测试结果。
- 100 个项目规模下，扫描、搜索和任务列表仍然可用。
- 所有代码修改和高风险动作都可以追踪到 Bot、Project、Task、Run 和账号。

---

## 22. 当前默认决策

| 决策项          | 当前选择                                                                                                                                         |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| 主基座          | Up.computer fork                                                                                                                                 |
| 产品入口        | Bot 列表和 Bot 独立对话                                                                                                                          |
| 默认 Bot 预置   | 不强制预置固定多角色编制；首次初始化仅一次性提供 1 个可编辑/可删除的默认个人 Bot（`Botvis`），删除后不复活；支持按需创建更多 Bot（提供可选模板） |
| Bot 管辖范围    | 支持全量、按标签/根目录动态筛选或显式勾选，新扫描项目自动纳入                                                                                    |
| 任务执行者      | 单个 Bot 按需动态派发多执行者（模型/临时角色/权限），也支持多 Bot 协作                                                                           |
| 记忆层级与演化  | 四层隔离（Bot/项目/会话/任务）；常规静默记，冲突/遗忘/跨项目提升弹确认                                                                           |
| Memory vs Skill | Memory 管声明式事实与偏好，Skill 管程序化流程；5 级优先级 + 3 类冲突策略                                                                         |
| 定时器机制      | 归属 Bot，默认 `inherit_bot` 动态继承管辖项目、记忆与技能                                                                                        |
| 凭证与密钥管理  | 独立加密 Secret Vault，运行时临时解密注入与输出脱敏，支持口令加密迁移                                                                            |
| 用户数据持久化  | 软件本体外独立外部数据目录（`~/.botvis` 可自定义），升级前自动快照                                                                               |
| 部署方式        | 单用户、完全本地优先                                                                                                                             |
| 项目发现        | 手动配置根目录，首次确认，后续增量扫描                                                                                                           |
| 扫描深度        | 最多三层                                                                                                                                         |
| 不确定目录      | 待确认区                                                                                                                                         |
| 任务模型        | 一个任务实体，多处投影                                                                                                                           |
| 跨项目任务      | 父任务加项目子任务                                                                                                                               |
| 会话模型        | 稳定 Conversation 加可替换 Provider Run                                                                                                          |
| Agent 交接      | 原生 Resume 优先，跨 Provider 使用 Context Bundle                                                                                                |
| 额度管理        | Account Broker、Quota Snapshot 和 Account Lease                                                                                                  |
| 任务存储        | MVP 使用 SQLite WAL                                                                                                                              |
| 远程执行        | 后续增加 Host 和 Execution Node                                                                                                                  |
| 外部渠道        | 后续通过 MCP、Webhook、Telegram 或飞书接入                                                                                                       |
