<div align="center">
  <img src="../../assets/prod/botvis-icon.svg" alt="Botvis" width="76" height="76" />
  <h1>Botvis</h1>
  <p>
    <strong>在一个本地优先的工作台里，用 Codex、Claude Code 等智能体跨项目编程，让专属 Bot 处理日常任务。</strong>
  </p>

  <p>
    <a href="https://github.com/yaakua/botvis/releases"><img src="https://img.shields.io/github/v/release/yaakua/botvis?label=release" alt="最新发布" /></a>
    <a href="../../LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue.svg" alt="MIT 开源协议" /></a>
    <img src="https://img.shields.io/badge/desktop-Go%20%2B%20Wails%20v3-00ADD8" alt="桌面端: Go + Wails v3" />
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
    <strong><a href="https://github.com/yaakua/botvis/releases/latest">下载客户端</a></strong> ·
    <a href="https://botvis.dev">官方网站</a> ·
    <a href="../README.md">文档中心</a>
  </p>

<a href="../../assets/readme/sessions-zh.webp"><img src="../../assets/readme/sessions-zh.webp" alt="会话中心" width="100%" /></a>
  <p><strong>会话中心</strong> · 截图使用演示数据，点击图片可查看大图。</p>
</div>

## 从一次对话到多个项目

**[Bot](../user/bots.md)** · 给专属 Bot 配置指令、技能和记忆，让它在授权范围内跨项目工作。想直接改代码时，打开仓库就能使用终端、查看文件差异。

<table>
  <tr>
    <th width="50%">Bot 首页 · 选择工作入口</th>
    <th width="50%">模型配置 · 选择默认智能体和模型</th>
  </tr>
  <tr>
    <td><a href="../../assets/readme/welcome-zh.webp"><img src="../../assets/readme/welcome-zh.webp" alt="Bot 首页 · 选择工作入口" width="100%" /></a></td>
    <td><a href="../../assets/readme/providers-zh.webp"><img src="../../assets/readme/providers-zh.webp" alt="模型配置 · 选择默认智能体和模型" width="100%" /></a></td>
  </tr>
</table>

**[Fleet](../user/bots.md#run-parallel-tasks-with-fleet)** · 用独立的 Git 工作树并行开发。例如，输入 `/fleet 为 API 添加 CSV 导出功能，并在仪表盘加一个下载按钮`，然后在 Fleet 看板查看分工和结果。

<table>
  <tr>
    <th width="50%">项目对话 · 确认 CSV 导出需求</th>
    <th width="50%">Fleet 看板 · 查看四项并行任务</th>
  </tr>
  <tr>
    <td><a href="../../assets/readme/project-zh.webp"><img src="../../assets/readme/project-zh.webp" alt="项目对话 · 确认 CSV 导出需求" width="100%" /></a></td>
    <td><a href="../../assets/readme/fleet-zh.webp"><img src="../../assets/readme/fleet-zh.webp" alt="Fleet 看板 · 查看四项并行任务" width="100%" /></a></td>
  </tr>
</table>

### 给 Bot 配置工作环境

**[记忆与知识图谱](../user/zh-CN/memory-and-ontology.md)** 将全局偏好、Bot、项目、会话和任务记忆分开管理。用知识图谱追溯项目之间的依赖和相关决策。

<table>
  <tr>
    <th width="50%">记忆管理 · 按需召回偏好</th>
    <th width="50%">知识图谱 · 追踪项目依赖</th>
  </tr>
  <tr>
    <td><a href="../../assets/readme/memory-zh.webp"><img src="../../assets/readme/memory-zh.webp" alt="记忆管理 · 按需召回偏好" width="100%" /></a></td>
    <td><a href="../../assets/readme/graph-zh.webp"><img src="../../assets/readme/graph-zh.webp" alt="知识图谱 · 追踪项目依赖" width="100%" /></a></td>
  </tr>
</table>

**[密钥库](../user/zh-CN/security-vault-and-approvals.md)** 在本地加密保存凭据。给指定 Bot 授权，无需在对话中粘贴密钥。

**[会话中心与手机端](../user/zh-CN/mobile-and-relay.md)** · 在会话中心按项目、任务或 Bot 找回对话。电脑上运行的智能体需要确认时，可以在已配对的手机上回复或审批。

<table>
  <tr>
    <th width="50%">密钥库 · 管理访问权限</th>
    <th width="50%">Botvis Connect · 配对手机</th>
  </tr>
  <tr>
    <td><a href="../../assets/readme/vault-zh.webp"><img src="../../assets/readme/vault-zh.webp" alt="密钥库 · 管理访问权限" width="100%" /></a></td>
    <td><a href="../../assets/readme/connections-zh.webp"><img src="../../assets/readme/connections-zh.webp" alt="Botvis Connect · 配对手机" width="100%" /></a></td>
  </tr>
</table>

<details>
<summary>Android 会话中心 · 最近与按 Bot 分组 · 上一版布局 (2026-12-27)</summary>

<p align="center">
  <a href="../../assets/readme/mobilerecent-zh.webp"><img src="../../assets/readme/mobilerecent-zh.webp" alt="Android 会话中心 · 最近与按 Bot 分组 (1)" width="32%" /></a>
  <a href="../../assets/readme/mobilebot-zh.webp"><img src="../../assets/readme/mobilebot-zh.webp" alt="Android 会话中心 · 最近与按 Bot 分组 (2)" width="32%" /></a>
</p>

</details>

**AI 应用商店** 提供可按需安装的应用。也可以用自己的数据表和定时任务搭建工作流程。

<table>
  <tr>
    <th width="50%">AI 应用商店 · 浏览应用</th>
    <th width="50%">连接器 · 查看 MCP 服务</th>
  </tr>
  <tr>
    <td><a href="../../assets/readme/store-zh.webp"><img src="../../assets/readme/store-zh.webp" alt="AI 应用商店 · 浏览应用" width="100%" /></a></td>
    <td><a href="../../assets/readme/mcp-zh.webp"><img src="../../assets/readme/mcp-zh.webp" alt="连接器 · 查看 MCP 服务" width="100%" /></a></td>
  </tr>
</table>

## 让 Bot 每天整理一份选题简报

先让 Bot 在数据中心维护选题表，给它访问这张表的权限，再创建一项工作日定时任务。

> 每个工作日上午 9 点，按负责人汇总待审核的选题，标出缺少素材的条目。

<table>
  <tr>
    <th width="50%">数据中心 · 管理内容排期</th>
    <th width="50%">定时任务 · 设置每日简报</th>
  </tr>
  <tr>
    <td><a href="../../assets/readme/data-hub-zh.webp"><img src="../../assets/readme/data-hub-zh.webp" alt="数据中心 · 管理内容排期" width="100%" /></a></td>
    <td><a href="../../assets/readme/schedule-zh.webp"><img src="../../assets/readme/schedule-zh.webp" alt="定时任务 · 设置每日简报" width="100%" /></a></td>
  </tr>
</table>

## 快速开始

前往 [GitHub Releases](https://github.com/yaakua/botvis/releases) 或 [botvis.dev](https://botvis.dev) 下载对应平台安装包（支持 macOS Apple Silicon/Intel、Windows x64、Linux x64）。

在 **设置 → 模型配置** 中接入一个智能体。打开本地项目，试着让它说明如何运行测试。如果有需要反复处理的工作，也可以先创建一个专属 Bot。

[Codex · Claude Code · Cursor · OpenCode · Grok Build · Antigravity · Pi · Kiro · Muse Code · fx · ACP](../user/install.md#providers)

<details>
<summary>从源码运行与构建</summary>

**环境要求**：Node.js `24.13.1` 或更高版本、`pnpm`（通过 Corepack 安装 `pnpm@12.14.0`）、Go `1.26+`（如需构建原生 Wails v3 桌面端）、Git，以及至少一个本地编程智能体 CLI。

```bash
git clone https://github.com/yaakua/botvis.git
cd botvis
pnpm install
pnpm run dev
```

```bash
# 启动原生 Go + Wails v3 桌面端开发模式
pnpm run dev:desktop
```

本地状态数据默认保存在 `~/.botvis`（可通过 `BOTVIS_HOME` 覆盖，并兼容 `T3CODE_*` 环境变量别名）。更多开发说明请参阅 [开发运行手册](../operations/development.md) 与 [Wails 桌面架构文档](../WAILS_DESKTOP_ARCHITECTURE.md)。

</details>

## 上游源码声明与致谢

Botvis 基于开源项目 **[T3 Code](https://github.com/pingdotgg/t3code)**（由 [T3 Tools Inc.](https://github.com/pingdotgg) 开发）的源码构建与演进。

在此向 **T3 Code** 原作者团队及开源贡献者致以诚挚感谢，感谢他们开源了基于 Effect 的事件溯源编排引擎、多 Provider 协议适配层、隐藏 Git Ref 检查点机制以及高扩展性插件架构，为 Botvis 的诞生奠定了坚实基石。

为保持清晰的边界与兼容能力，部分内部包命名空间（`@t3tools/*`）、底层兼容环境变量前缀（`T3CODE_*`）及核心通信协议与上游保持兼容；而面向用户的品牌标识、原生 Go + Wails v3 桌面运行时以及 Botvis 多项目控制平面能力（`packages/botvis-*`、`apps/desktop-wails`）则由 Botvis 独立设计与维护。详见 [品牌说明](../branding.md)。

## 开源协议与商标声明

Botvis 遵循与上游 T3 Code 一致的 **MIT License** 开源协议。详见根目录 [LICENSE](../../LICENSE)（完整保留全部上游版权声明，并附加 **yaakua / Botvis Contributors** 版权声明）以及 [third-party-licenses/](../../third-party-licenses/)。

MIT 协议仅授予源代码的使用与分发许可，不授予对 T3 Code 或 Botvis 名称、Logo 及视觉标识的商标使用权。Botvis 为独立开源项目，与 T3 Tools Inc. 无隶属或背书关系。

## 参与贡献与反馈

欢迎提交 Issue、架构讨论或 Pull Request：

- 问题反馈与需求建议：[github.com/yaakua/botvis/issues](https://github.com/yaakua/botvis/issues)
- 贡献指南：[CONTRIBUTING.md](../../CONTRIBUTING.md)
- 安全策略：[SECURITY.md](../../SECURITY.md)
