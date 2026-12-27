---
title: "本地加密 Secret Vault、风险审批与审计日志"
description: "通过本地 AES-256-GCM 加密密钥库与细粒度 ACL 保护凭证安全，对高危操作启用审批门禁，并保留不可篡改的审计日志。"
category: "guide"
section: "security"
tags: ["安全", "Secret Vault", "审批流", "审计日志"]
publishedAt: "2026-12-11"
updatedAt: "2026-12-11"
author: "Botvis Team"
draft: false
featured: false
order: 100
---

当 Coding Agent 同时接触几十个代码仓库与远程服务器时，仅靠提示词“口头约束”远远不够。Botvis 在控制面底层提供了本地加密、权限门禁与完整审计能力。

## 本地加密密钥库（Secret Vault）

将 API Key、云服务 Token、数据库密码和 SSH 凭证统一存入 **Vault**，不再明文粘贴进聊天框：

- **强加密本地存储**：采用 **AES-256-GCM** + `scrypt` 密钥派生，仅保存在你的本机磁盘（`0600` 严格文件权限）。
- **按 Bot / Skill 细粒度授权（ACL）**：只把特定密钥授权给真正需要它的 Bot 或 Skill。
- **运行时注入与输出自动脱敏**：凭证仅在执行瞬间注入环境变量或工具参数，并从命令输出、运行日志与跨 Provider `HandoffContext` 包中自动脱敏擦除，防止明文泄漏给模型或日志。

## 高危操作审批门禁（Approvals）

在 **治理与审批（Approvals）** 中，你可以为 6 类高影响操作配置放行或审批策略：

| 风险类别           | 典型操作                      | 推荐策略                                      |
| ------------------ | ----------------------------- | --------------------------------------------- |
| `modify_code`      | 修改或创建仓库代码文件        | Worktree 隔离下自动放行，核心仓库可设为需审批 |
| `git_push`         | 向远端仓库推送分支或标签      | 建议需人工审批                                |
| `deploy`           | 执行生产发布脚本或容器更新    | 建议需人工审批                                |
| `delete_resource`  | 删除重要文件、容器或云资源    | 建议需人工审批                                |
| `outbound_message` | 发送邮件、Webhook 或对外消息  | 建议需人工审批                                |
| `policy_change`    | 修改权限、密钥 ACL 或治理策略 | 始终强制审批                                  |

待审批请求会同步出现在桌面端审批中心与手机端 App，随时一键批准或驳回。

## 桌面端 IPC 隔离与不可篡改审计日志

- **进程级 Nonce 保护**：Wails v3 桌面端的特权 IPC 通过每次启动随机生成的 256 位 Nonce（`X-Botvis-Bridge-Nonce`）校验，阻断未授权页面脚本调用原生能力。
- **只追加审计日志**：每一次密钥调用、审批决定、跨项目任务派发与 SSH 远程操作都会写入不可篡改的追加式审计日志，方便随时回溯。
