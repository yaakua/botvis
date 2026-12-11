---
title: "3 层自动项目发现与 Portfolio 管理"
description: "通过 3 层有界目录扫描与外部 IDE/CLI 一键导入快速纳管海量仓库，自动区分机器标签与用户标签，确保重复扫描绝不覆盖你的自定义分类。"
category: "guide"
section: "core-concepts"
tags: ["Portfolio", "项目发现", "标签管理"]
publishedAt: "2026-12-11"
updatedAt: "2026-12-11"
author: "Botvis Team"
draft: false
featured: false
order: 40
---

当你同时维护几十甚至上百个代码仓库时，逐个手动添加工作区不仅繁琐，还很快会与本机目录脱节。Botvis 内置了 **3 层有界目录扫描器** 与 **Portfolio 项目总览**，让所有仓库保持自动索引与健康可见。

## 3 层有界目录扫描

在 **Portfolio → 扫描工作区** 中添加一个或多个根目录（例如 `~/workspace`、`~/github`）：

1. **有界深度**：默认最多向下扫描 **3 层目录**，避免误入深层依赖或构建缓存目录拖慢速度。
2. **置信度证据打分**：依据真实工程特征（`package.json`、`go.mod`、`Cargo.toml`、`pyproject.toml`、`Dockerfile`、`.git`、移动端配置等）综合判断是否为有效项目，而非盲目收录所有子文件夹。
3. **自动排除规则**：自动跳过 `node_modules`、`.git`、`dist`、`build`、`.next`、`target` 等噪音目录。
4. **候选审核队列**：新发现的仓库先进入待审核列表，经你确认后才正式纳管，避免临时测试目录污染列表。

## 一键导入外部 IDE 与 CLI 工作区

如果你此前已经在其他工具里维护了项目列表，可以直接一键导入：

- **VS Code** 与 **Cursor**
- **Claude Code** 与 **Codex**
- **OpenCode**
- **T3 Code**、**Paseo** 与 **Orca**

导入过程会按规范化路径自动去重，不会产生重复记录。

## `derivedTags` 与 `userTags`：永不覆盖的标签隔离

Botvis 将「自动识别信息」与「用户自定义信息」彻底隔离：

- **`derivedTags`（自动检测）**：技术栈、语言与部署特征（如 `nextjs`、`astro`、`expo`、`go`、`docker`、`deployable`、`git`），重新扫描时自动刷新。
- **`userTags`、别名与自定义图标（用户所有）**：你自己打的业务标签（如 `主站`、`客户A`、`高优先级`）、简短 `@` 别名与项目 Logo，**在任何重扫描中都不会被覆盖**。

## Portfolio 健康巡检与动态联动

在 **Portfolio** 视图中，你可以：

- 按技术栈标签、自定义标签或仓库健康状态快速检索项目。
- 执行健康检查，及时发现未提交改动、依赖缺失或配置异常。
- 将标签规则直接绑定到某个 Bot 的 **Project Scope（`filter` 模式）**——此后每当你新建并扫描出一个匹配标签的仓库，该 Bot 会自动获得其上下文与纳管权限。
