---
title: "Bot Hub、专属 Bot 与跨项目调度"
description: "掌握默认 Botvis 助手的使用方式、创建带独立指令与项目范围的专职 Bot，以及通过 @Bot 与 @Project 实现跨项目协同。"
category: "guide"
section: "core-concepts"
tags: ["Bot", "Bot Hub", "跨项目调度", "路由"]
publishedAt: "2026-12-11"
updatedAt: "2026-12-11"
author: "Botvis Team"
draft: false
featured: true
order: 30
---

在 Botvis 中，**Bot 是最核心的协作单元**。Botvis 不会在第一天就强塞给你一套复杂的“虚拟公司组织架构”，而是默认提供一个可随时编辑、可删除的通用助手 **Botvis**；当某类职责变得高频且稳定时，再按需创建专职 Bot。

## 每个 Bot 的核心构成

每个 Bot 都拥有持续演进的长期上下文与清晰的能力边界：

- **指令（Instructions）**：定义角色定位、代码规范、验收清单与禁止事项。
- **技能（Skills）**：挂载可复用的 Skill 流程与 MCP 工具能力。
- **项目范围（Project Scope）**：精确控制该 Bot 可见、可操作的仓库集合：
  - `all`：覆盖 Portfolio 中所有已纳管项目。
  - `filter`：按标签或属性动态筛选（例如只匹配 `frontend` 或 `deployable` 项目）。
  - `explicit`：仅限手动勾选的特定仓库列表。
- **权限上限（Permission Ceiling）**：限制该 Bot 及其派发的子执行器在未经审批前允许执行的操作级别。

## 与 Bot 协作的三种方式

### 1. 无绑定自由对话
不绑定任何具体仓库，直接与 Bot 讨论架构设计、排查思路、多项目排期或撰写需求文档。

### 2. `@Project` 定向执行
在消息中用 `@项目名` 点名目标仓库。Botvis 意图路由器会自动解析项目、注入该项目的共享记忆与本体关系，并申请独立的 **Git Worktree 租约**（确保并发任务不会弄乱你当前正在编辑的分支），在严格边界内完成改动。

### 3. Portfolio 跨项目扇出与动态子执行器
当一个需求同时涉及后端 API、Web 前端与移动端多个仓库时，Bot 会按需**动态拉起临时子执行器（Executor）**，为每个子任务分配最合适的角色提示词、Provider/模型与权限上限，完成后自动汇总结果，无需你提前手工配置一堆固定 Worker。

## 使用 `@Bot` 实现多 Bot 分工

你可以按职责创建专职 Bot（如「发版助手」「合规审计」「服务器运维」）：

- 在任意对话中通过 `@Bot名` 唤起对应 Bot 协助处理。
- Bot 之间也可以直接通过跨 Bot 派发能力将专业子任务委派给另一个启用中的 Bot，各自保留独立的记忆与审计记录。

## 实践建议

- **先用一个，再按需拆分**：初期直接调教默认 `Botvis` 即可；当某项工作有独立的规范、密钥权限或定时巡检需求时，再独立建 Bot。
- **最小权限原则**：例如只给「运维 Bot」开放生产服务器密钥与部署权限，日常开发 Bot 保持只读或本地修改权限。
- **配合定时任务**：为专职 Bot 挂载专属 Cron 定时任务，每次触发都会自动继承最新记忆与 Skills。详见 [Bot 定时任务、Quick Commands 与统一收件箱](/zh-CN/docs/schedules-and-commands)。
