---
title: "Bot 定时任务、Quick Commands 与统一收件箱"
description: "为 Bot 配置自动继承最新记忆的专属 Cron 定时任务、沉淀一键复用的 Quick Commands，并在全局收件箱中高效处理跨项目待办。"
category: "guide"
section: "workflows"
tags: ["定时任务", "Quick Commands", "全局收件箱", "自动化"]
publishedAt: "2026-12-11"
updatedAt: "2026-12-11"
author: "Botvis Team"
draft: false
featured: false
order: 80
---

Botvis 采用「单一事实源、多视图投影」架构（SQLite WAL + 追加事件流），将同一份实时状态同步投影到 **Bot Hub**、**全局收件箱（Global Inbox）**、**注意力抽屉（Attention Drawer）**、**定时任务（Schedules）** 与 **审批中心（Approvals）**。

## Bot 专属定时任务（Schedules）

与容易过时的传统脚本不同，Botvis 中的定时任务直接归属于具体 **Bot**（位于对应 Bot 右侧面板与全局 **Schedules** 视图）：

- **动态继承最新能力**：每次 Cron 触发执行时，自动加载该 Bot 最新的指令、Skills、5 层记忆与项目范围，无需重复维护脚本配置。
- **灵活的 Cron 计划**：适合每日定时巡检（构建状态、日志异常、SEO/站点健康度）、每周五自动汇总发版变更等周期性任务。
- **界面与对话双管理**：既可以在 Bot 右侧的定时任务面板可视化增删改，也可以直接对 Bot 说 *「帮我加一个每天早上 9 点检查生产容器状态的定时任务」*。

## Quick Commands（快捷指令）

把你每周反复执行的指令（如「发版前全量检查」「排查近 24 小时报错日志」「生成本周多仓库更新日志」）沉淀为 **Quick Commands**：

- 在输入框中一键调用，免去反复复制粘贴长提示词。
- Bot 也可以在发现高频重复流程时，主动向你提议新增可复用的 Quick Command，经确认后收录。

## 全局收件箱与注意力抽屉

当多个 Bot、定时任务和子执行器跨仓库并行运作时，不需要逐个点开对话翻找：

- **Needs-Action 优先排序**：真正需要你拍板的事项（高危操作审批、记忆演进提案、执行阻塞、巡检告警）自动置顶。
- **独立已读回执**：标记已读/未读不影响底层任务状态，桌面端与移动端实时同步。
- **幂等批量操作**：支持一键批量确认或归档通知。
- **Attention Drawer（注意力抽屉）**：在任意页面随时呼出，一键直达当前等待你响应的活跃任务。
