---
title: "5 层记忆系统与知识本体图谱"
description: "了解 Botvis 如何通过 5 层隔离记忆防止上下文串台、通过交互式审批治理记忆演进，以及利用知识本体图谱自动关联跨项目依赖与部署环境。"
category: "guide"
section: "core-concepts"
tags: ["记忆系统", "知识本体", "图谱"]
publishedAt: "2026-12-11"
updatedAt: "2026-12-11"
author: "Botvis Team"
draft: false
featured: false
order: 50
---

在管理几十个项目与多个 Bot 时，把所有规则塞进一份 `AGENTS.md` 很快就会变得臃肿且互相污染。Botvis 采用 **5 层隔离记忆模型** + 自动构建的 **知识本体图谱（Knowledge Ontology Graph）**，让知识既能持续沉淀，又绝不串台。

## 5 层记忆模型

每一条记忆都存放在最恰当的作用域中，执行任务时由上下文组装器按层级精准注入：

| 层级 | 作用域 | 典型内容 |
| --- | --- | --- |
| **1. Global Shared（全局共享）** | 所有 Bot 与项目 | 你的个人编码习惯、包管理器偏好、通用发版与提交规范 |
| **2. Bot（Bot 专属）** | 单个 Bot | 该 Bot 的专职 SOP、回复风格与长期积累的领域经验 |
| **3. Project Shared（项目共享）** | 单个仓库（跨 Bot 共享） | 构建/测试命令、线上部署地址、核心架构决策与历史踩坑 |
| **4. Conversation（会话级）** | 当前对话 | 本轮讨论达成的临时约定与约束条件 |
| **5. Task（任务级）** | 单次执行 Run | 临时诊断日志、测试产物、本次补丁说明 |

### 受治理的记忆演进机制

Botvis 在「静默记录」与「人工把关」之间做了清晰分层：

- **常规事实**（例如确认了某个仓库的测试命令）：在后台静默捕获，不打扰你的工作流。
- **高影响变更**（规则冲突覆盖、遗忘旧规则、将单项目经验提升为全局共享规则）：弹出**交互式演进提案（Evolution Proposal）**，由你一键批准或驳回后才生效。

## 知识本体图谱（Knowledge Ontology Graph）

除了文本记忆，Botvis 还会自动解析你的代码仓库与部署配置文件（Docker、Kubernetes、Vercel、Cloudflare Workers、Fly.io、GitHub Actions、CNB CI），在本地构建可视化的 **知识本体图谱**。

### 核心节点类型
`product_line`（产品线）· `project`（项目）· `environment`（环境）· `conversation`（对话）· `decision`（决策）· `bot` · `concept`（概念）

### 语义关系类型
- `depends_on`：仓库 A 依赖包或服务 B。
- `deploys_to`：项目部署到哪个测试/生产环境。
- `consumes_api`：前端或移动端消费哪个后端服务接口。
- `shares_infra`：多个项目共用同一数据库、缓存或反向代理。
- `decided_in` / `supersedes`：把架构决策追溯到当初拍板的那次对话，并标记新决策何时替代了旧决策。

## 真实场景价值

当你问 Bot *「如果我修改了 `core-api` 的登录接口返回结构，会影响哪些端？」* 时，Bot 会直接沿着知识本体图谱定位所有下游 Web/移动端仓库，并自动拉取它们的 **Project Shared** 记忆，无需你凭脑子挨个提醒。
