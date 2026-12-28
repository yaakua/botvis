# AI 应用源码托管、版本找回与本机独立验证环境技术设计

> **状态**：设计评审稿（Design Review）  
> **适用仓库**：`botvis`（客户端 / 本地 Server / Web UI）与 `botvis.dev`（云端 Store API / PostgreSQL / Cloudflare R2 代理）  
> **配套后端细化文档**：`botvis.dev/docs/DESIGN-BOT-STORE-SOURCE-ARTIFACTS.md`  
> **最后更新**：2026-12-28

---

## 1. 背景与问题定义

当前 Botvis AI 应用商店已具备完整的**用户侧安装消费链路**（权限预检、依赖检查、能力槽位映射、`store_protected` 加密保护、3-way 升级合并）以及**线上运维监控**（开发者中心总览、版本健康度、报错样本），但在**开发者研发与验证闭环**上存在 4 个断点：

1. **云端上架记录与本机源码断联**：`LocalBotStoreLink` 仅存储在单机本地 SQLite 中。一旦开发者换设备、重装环境或删除过本地 Bot，开发者中心里虽然能看到名下已上架应用，却找不到源码入口，无法修改或发布新版。
2. **缺少零门槛源码托管机制**：许多 AI 应用创作者并不使用 GitHub，或没有为单个 AI 应用维护独立代码仓的习惯，导致源码容易丢失且缺乏历史版本回溯。
3. **缺少真实用户的本地验证沙盒**：直接在作者日常开发 Bot 里调试无法验证“脱敏 + 编译打包 + 加密保护 + 干净数据中心”的真实用户安装体验；而从商店直接把自己的应用装回主环境又会因为 `store_protected` 与日常数据混杂而无法灵活测试。
4. **同环境双版本验证缺失**：开发者希望在隔离验证环境中**同时对比开发版与线上正式版**，并完整验证底层业务数据库、数据中心（Data Hub）以及 MCP 能力。

---

## 2. 核心设计目标与已确认决策

| 维度                 | 设计决策                                                                                                                                                                            |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **适用范围**         | 仅针对**已登录且具备发布资格的开发者**（`account.connected && canPublish`）在**上架 / 更新 AI 应用**时生效；普通本机自用 Bot 不触发云端源码托管。                                   |
| **日常版本管理**     | 检测本机是否安装 `git`：有则由 AI 通过标准 Git 工作流管理源码变更（commit / diff / tag / rollback）；无 `git` 时优雅降级为本机结构化快照，不阻塞开发。                              |
| **发版云端托管**     | 发布新版本时，将**纯净源码包（`source.zip`）**与**编译后产物包（`release.zip`）**上传至 Cloudflare R2 进行托管，并在后端数据库记录 `(listing_id, version)` 与两份 R2 对象的强关联。 |
| **R2 存储策略**      | **复用现有 R2 桶 + 受保护私有前缀（`private/store-artifacts/...`）+ `botvis.dev` 服务端鉴权代理**；严禁通过公开 CDN 域名暴露任何 `/private/*` 路径。                                |
| **纯净打包约束**     | 仅保留源码与编译后产物，严格剔除 `.git/`、`node_modules/`、`.env*`、私钥、数据库文件、日志、缓存等一切无关或敏感文件，上传前执行密钥扫描拦截。                                      |
| **本机验证环境**     | 启动**独立的 Botvis 运行环境（Sandbox Runtime）**，提供两种模式：**① 复用已有验证环境**（保留自定义测试配置）与 **② 全新环境**（从零初始化，支持登录测试小号模拟普通用户全流程）。  |
| **双版本共存与标识** | 验证环境内允许同一应用同时存在**开发版**（本地侧载）与**正式版**（商店安装）；开发版在应用 Icon 右下角统一显示醒目的 **`DEV` 角标**，清晰区分。                                     |
| **资源复用与隔离**   | 完整验证底层业务数据库、数据中心与 MCP：**MCP 能力默认只读复用宿主机配置**（全新环境默认开启且允许启动前取消勾选），**数据中心（Data Hub）与底层业务数据库严格物理隔离**。          |

> **平台既有约束遵循**：AI 应用商店与验证环境严禁自动种库或预置示例应用，仅响应用户/开发者主动安装；带 Managed System 的 Bot 保持默认传统对话 + 应用内 Tab 切换系统的既有交互规范。

---

## 3. 总体架构与端到端流程

```mermaid
flowchart LR
  subgraph Host["宿主机 · Botvis 主环境"]
    DevCenter["开发者中心 · 我的应用"]
    GitWS["本机源码工作区<br/>app-workspaces/&lt;slug&gt;/ (Git)"]
    Bundler["纯净双包打包器<br/>source.zip + release.zip + Secret Scan"]
    HostMCP["宿主机 MCP 配置<br/>(只读共享源)"]
    HostData["主环境 Data Hub &amp; DB<br/>(完全隔离 · 不可触碰)"]
  end

  subgraph Cloud["云端 · botvis.dev + Cloudflare R2"]
    StoreAPI["Bot Store &amp; Artifact API<br/>(Owner 强鉴权代理)"]
    PG["PostgreSQL<br/>bot_store_versions + artifacts"]
    R2["现有 R2 Bucket<br/>private/store-artifacts/&lt;listingId&gt;/&lt;ver&gt;/"]
  end

  subgraph Sandbox["本机独立验证环境 · Sandbox Runtime"]
    SbxServer["独立 Botvis Server<br/>独立 --data-dir + 动态端口"]
    SbxDev["开发版应用<br/>Icon 带 DEV 角标 · 侧载热更新"]
    SbxProd["正式版应用<br/>商店安装 · store_protected"]
    SbxMCP["MCP 只读继承 + 本地 Overlay"]
    SbxData["独立 Data Hub + 独立业务 DB<br/>(&lt;sandboxDir&gt;/AssetHub &amp; DB)"]
  end

  DevCenter <-->|"拉取历史源码 / 关联本机"| GitWS
  GitWS --> Bundler
  Bundler -->|"1. 发版上传 (Owner Auth)"| StoreAPI
  StoreAPI --> PG
  StoreAPI <-->|"私有前缀读写"| R2
  StoreAPI -->|"2. 换机/找回源码 (Owner Auth)"| GitWS

  Bundler -->|"3. 本地侧载开发版"| SbxDev
  StoreAPI -->|"4. 商店拉取正式版"| SbxProd
  HostMCP -.->|"只读继承 (可开关)"| SbxMCP
  SbxServer --- SbxDev
  SbxServer --- SbxProd
  SbxServer --- SbxMCP
  SbxServer --- SbxData
```

---

## 4. 模块一：本机源码工作区与日常 Git 管理

### 4.1 适用范围判定

仅当满足以下全部条件时，才初始化/同步托管工作区并执行云端源码托管：

1. `cp.gateway.getAccountState().connected === true`；
2. 账号角色具备上架能力（`role === "developer" || role === "admin"`）；
3. 动作属于 AI 应用上架、版本更新、或从开发者中心检出已上架源码。

普通本地 Bot 的日常创建、聊天、修改完全不受影响。

### 4.2 标准化源码工作区目录结构

每个已关联或待上架的 AI 应用在 `<BOTVIS_DATA_DIR>/app-workspaces/<slug>/` 下拥有标准化结构（作为本机单一源码事实源）：

```text
<BOTVIS_DATA_DIR>/app-workspaces/<slug>/
├── .git/                          # 仅本机日常版本控制（严禁打入上传包）
├── .gitignore                     # 自动生成：忽略 node_modules/.env/.data/dist 等
├── botvis-app-workspace.json      # 工作区元信息：slug / listingId / linkedBotIds / baseVersion
├── store-listing.json             # 商店展示元数据（i18n / highlights / starterPrompts / category / avatar）
├── members/
│   └── <logicalKey>/
│       ├── profile.json           # Bot 基础配置（不含本机私有绝对路径与密钥）
│       ├── instructions.md        # 核心系统提示词（明文可编辑）
│       ├── skills/
│       │   └── <skill-slug>/SKILL.md
│       ├── managed-files/         # 受管脚本与模板文件
│       ├── schedules.json
│       ├── webhooks.json
│       ├── quick-commands.json
│       └── data-models.json       # Data Hub 表结构声明
└── systems/                       # 仅当包含 Managed Systems 时存在
    └── <systemSlug>/
        ├── botvis-app.json
        ├── migrations/            # 编号 SQL 迁移文件
        └── repo/                  # 子系统业务源码（与 managed-apps/<systemSlug>/repo/ 同步）
```

### 4.3 本机 Git 自动化规则

新增模块 `packages/botvis-server/src/appSourceWorkspace.ts`：

- **Git 环境探测**：启动或操作工作区时执行 `git --version` 探测；缓存探测结果。
- **有 Git 时**：
  - 首次初始化自动执行 `git init -b main`、写入标准 `.gitignore`、创建初始提交 `chore(init): initialize <slug> workspace`。
  - **日常更新**：当开发者或 AI 通过工具修改 Bot 指令、Skills、Schedules、Data Models 或 Managed System `repo/` 时，自动将变更导出同步到 `app-workspaces/<slug>/` 并生成语义化提交（如 `feat(skills): add cover safe-zone checker`）。
  - **发版打标**：`botvis_store_submit` 成功后，自动打 Git Tag `v<version>`，方便随时对比 `git diff v1.0.0..HEAD` 自动生成下个版本的 `changelog` 与 `recommendedBump`。
  - **一键回滚**：支持回退到任意本机 Git commit 或历史版本 tag。
- **未安装系统 Git 时**：
  - 自动加载随客户端打包的 `isomorphic-git`，离线管理标准 `.git` 仓库，支持提交、状态检查、版本标签和按提交号或标签恢复。保留已有 `.botvis-snapshots/`，内置引擎提交失败时额外保存应急快照并报告错误。

---

## 5. 模块二：纯净双包打包、脱敏扫描与 R2 私有托管

### 5.1 双包边界定义（严禁无关文件）

复用并扩展现有 [botvisOsPackEngine.ts](/Users/yangkui/workspace/github/botvis/packages/botvis-server/src/botvisOsPackEngine.ts) 和 [botStorePublisher.ts](/Users/yangkui/workspace/github/botvis/packages/botvis-server/src/botStorePublisher.ts)，每次发版打包生成两份独立的确定性 ZIP 归档（文件按路径排序、时间戳归一化，保证同内容 SHA-256 稳定）：

| 产物包                          | 保留内容（白名单思维）                                                                                                                                                                                                                              | 用途                                                                      |
| ------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| **`source.zip`**（源码包）      | `botvis-app-workspace.json`、`store-listing.json`、`members/**`（Bot 蓝图/明文指令/Skills/Schedules/QuickCommands/DataModels）、`systems/<sys>/botvis-app.json`、`systems/<sys>/migrations/**`、`systems/<sys>/repo/**`（仅源码文件，不含编译输出） | 开发者换机/再次登录找回源码、回溯历史版本、无 GitHub 场景下的云端源码托管 |
| **`release.zip`**（编译产物包） | 脱敏审计后的 `manifest.json`、编译后的 `systems/<sys>/dist/**`（对应 `releases/current/` 中已构建产物，不含 TS 原始源码）、`systems/<sys>/botvis-app.json`、`systems/<sys>/migrations/**`、编译产物校验清单 `build-manifest.json`                   | 与版本号绑定的可复现编译产物归档、审核复核、验证环境快速安装与回滚        |

### 5.2 强制排除黑名单与体积/安全护栏

打包遍历器严格执行以下过滤规则（在 `botvisOsPackEngine.ts` 既有规则基础上全面收紧）：

1. **禁止目录**：
   `.git`, `.svn`, `.hg`, `node_modules`, `.pnpm-store`, `.yarn`, `.next`, `.nuxt`, `.astro`, `.vite`, `.turbo`, `.parcel-cache`, `.cache`, `coverage`, `.data`, `.shadow-staging`, `.botvis-snapshots`, `tmp`, `temp`, `logs`, `uploads`, `__pycache__`, `.venv`, `venv`, `target/debug`
   - 特别规则：`source.zip` 额外排除 `dist/`, `build/`, `out/`, `releases/`；`release.zip` 仅收集构建产物目录（如 `dist/`、`runtime/`、`public/`、`migrations/`、`package.json`），排除 `src/`、`tests/`、`*.test.*`。
2. **禁止文件**：
   `.env`, `.env.*`, `*.pem`, `*.key`, `*.p12`, `*.pfx`, `*.jks`, `*.keystore`, `*.sqlite`, `*.sqlite3`, `*.db`, `*.db-wal`, `*.db-shm`, `*.log`, `.DS_Store`, `Thumbs.db`, `*.swp`, `*.bak`, `*.map`（source map 可选排除）, `.botvis-release.json`, `npm-debug.log*`
3. **强制前置凭据扫描（Secret Scanner）**：
   - 即使上传到私有 R2 前缀，仍对打包内容执行高危密钥扫描（正则匹配 `sk-...`、`ghp_...`、`AKIA...`、`-----BEGIN .* PRIVATE KEY-----`、硬编码 `secret://` 明文展开值、个人 `/Users/<name>/` 绝对路径）。
   - 命中硬编码私钥/API Key 直接阻断打包并精确指出文件路径与行号；命中本机路径给出脱敏修正提示。
4. **体积与文件数上限**：
   - 单包默认上限：`source.zip <= 50 MB`，`release.zip <= 100 MB`，单包文件数 `<= 5,000`（防止误将大视频/模型权重或依赖包打入源码包）。

### 5.3 云端 R2 私有前缀存储与防泄露硬规则（`botvis.dev`）

依据已确认策略 **「复用现有 R2 桶 + 受保护私有前缀 + `botvis.dev` 鉴权代理」**：

1. **对象路径规范（严格归口在 `private/` 前缀下）**：
   ```text
   private/store-artifacts/<listingId>/<version>/source.zip
   private/store-artifacts/<listingId>/<version>/release.zip
   ```
   - 与公开客户端安装包路径 `v{version}/{filename}` 完全隔离。
2. **防止公网直连访问的强制安全护栏（部署前必检项）**：
   - 由于现有桶绑定了公网域名 `https://downloads.botvis.dev`，**必须**在 Cloudflare 侧为 `downloads.botvis.dev` 配置 **WAF Custom Rule / Redirect Rule**：
     - 匹配条件：`http.host eq "downloads.botvis.dev" and starts_with(http.request.uri.path, "/private/")`
     - 动作：**Block（返回 403 / 404）**。
   - **严禁**将 `downloads.botvis.dev/private/...` 形式的 URL 返回给任何前端或客户端；所有上传和下载均通过 `botvis.dev` API 鉴权代理（或针对 R2 S3 API Endpoint 签发的 5 分钟有效 Pre-signed URL，且绝不走公网自定义域名）。
   - 上线前通过自动化探针验证 `curl -I https://downloads.botvis.dev/private/store-artifacts/_probe` 必须返回 `403` 或 `404`。
3. **PostgreSQL 版本关联表结构（`botvis.dev/packages/db/src/migrations.ts`）**：
   - 保持对现有 `bot_store_versions` 表向后兼容，新增独立关联表 `bot_store_version_artifacts`（支持清晰审计与未来扩展），并在 `bot_store_versions` 增加轻量索引字段：

   ```sql
   CREATE TABLE IF NOT EXISTS bot_store_version_artifacts (
     id TEXT PRIMARY KEY,
     listing_id TEXT NOT NULL REFERENCES bot_store_listings(id) ON DELETE CASCADE,
     version_id TEXT NOT NULL REFERENCES bot_store_versions(id) ON DELETE CASCADE,
     version TEXT NOT NULL,
     artifact_kind TEXT NOT NULL CHECK (artifact_kind IN ('source', 'release')),
     storage_provider TEXT NOT NULL DEFAULT 'r2_private_prefix',
     r2_object_key TEXT NOT NULL,
     sha256 TEXT NOT NULL,
     size_bytes BIGINT NOT NULL,
     file_count INTEGER NOT NULL DEFAULT 0,
     included_systems JSONB NOT NULL DEFAULT '[]'::jsonb,
     manifest_summary JSONB NOT NULL DEFAULT '{}'::jsonb,
     uploaded_by TEXT NOT NULL,
     created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
     UNIQUE (version_id, artifact_kind)
   );

   CREATE INDEX IF NOT EXISTS idx_bot_store_version_artifacts_listing_ver
     ON bot_store_version_artifacts (listing_id, version, artifact_kind);
   ```

4. **云端 API 契约（`botvis.dev/apps/web/src/pages/v1/bot-store/`）**：
   - **`POST /v1/bot-store/developer/apps/[listingId]/versions/[version]/artifacts`**
     - 鉴权：`requireUserFromCookieOrBearer` + 校验 `listing.authorUserId === user.id || user.isAdmin`。
     - 功能：接收 `multipart/form-data`（或 `artifactKind=source|release` 二进制流 + `X-Artifact-Sha256`），服务端校验 SHA-256、体积上限与 ZIP 头合法性，写入 R2 `private/store-artifacts/<listingId>/<version>/<kind>.zip`，并原子写入 `bot_store_version_artifacts`。
   - **`GET /v1/bot-store/developer/apps/[listingId]/versions`**
     - 返回每个历史版本的 `hasSourceArtifact`、`hasReleaseArtifact`、`sourceSizeBytes`、`releaseSizeBytes`、`uploadedAt`。
   - **`GET /v1/bot-store/developer/apps/[listingId]/versions/[version]/artifacts/[kind]`**
     - 鉴权：严格校验 `listing.authorUserId === user.id || user.isAdmin`（**普通用户即使拿到 listingId 也一律返回 403**）。
     - 功能：服务端从 R2 私有前缀读取流式返回（`Cache-Control: no-store`, `X-Content-Type-Options: nosniff`, `X-Artifact-Sha256: ...`），客户端校验 SHA-256 后解压还原。

### 5.4 发版事务顺序与失败补偿

发版（`publish` / `update`）执行顺序：

1. 本地打包 `source.zip` + `release.zip` 并完成 Secret Scan + SHA-256 计算；
2. 调用现有发布/更新接口提交版本元数据，拿到 `listingId` 与 `versionId`；
3. 上传 `source.zip` 与 `release.zip` 到 `artifacts` 接口并落库关联；
4. 若第 3 步因网络抖动失败，版本记录标记为「源码待补传」，开发者中心顶部展示 **「重试上传源码包」** 按钮（支持断点/幂等重传，不会丢失本地包也不会把版本锁死）。

### 5.5 开发者中心「找回源码 / 检出本机」流程

在 [BotvisDeveloperCenterView.tsx](/Users/yangkui/workspace/github/botvis/packages/botvis-web/src/views/BotvisDeveloperCenterView.tsx) 中，为每个已上架应用新增 **「开发与源码」** 状态条：

- **状态 1：本机已关联源码** → 显示本地 Bot 名称 + Git 分支/未提交改动数 → `[进入调试]`、`[在验证环境测试]`、`[发布新版本]`。
- **状态 2：本机未关联源码**（例如换机登录、或本机未安装）→ 提供两个入口：
  1. **「从云端拉取源码」**：可选择最新或任意历史版本 → 下载 `source.zip` → 解压到 `<BOTVIS_DATA_DIR>/app-workspaces/<slug>/` → 初始化 Git（如本机有 Git）→ 自动在本地创建一个 `protectionMode: "local_share"` 的可编辑源码 Bot（以及还原 Managed System `repo/`）→ 写入 `LocalBotStoreLink(role: "published")`。
  2. **「绑定本机已有 Bot」**：若源码就在本机某个未关联的 Bot 里，一键重绑 `LocalBotStoreLink`，立即恢复 Diff 与升级发版能力。
- 同步在 [BotStoreDetailPageView.tsx](/Users/yangkui/workspace/github/botvis/packages/botvis-web/src/views/BotStoreDetailPageView.tsx) 顶部对 `isOwner === true` 的作者展示快捷横幅：「你是该应用的开发者 · 前往开发者中心编辑、测试或更新版本」。

---

## 6. 模块三：本机独立验证测试环境（Sandbox Runtime）

### 6.1 独立运行时拉起架构

Botvis 客户端后端已原生支持通过 `--data-dir` / `BOTVIS_DATA_DIR` 隔离全部运行时状态（见 [data-dir.ts:64](/Users/yangkui/workspace/github/botvis/packages/botvis-execution/src/data-dir.ts:64)）。在此基础上新增 **`SandboxEnvironmentManager`**（`packages/botvis-server/src/sandboxManager.ts`）：

- **进程与端口隔离**：
  - 由主 Botvis Server 以子进程方式拉起独立的 `botvis-server` 实例，传入：
    - `--data-dir <sandboxProfileDir>`
    - `--port 0`（或动态分配空闲端口 `15000–15999`，绝不占用主环境端口）
    - `BOTVIS_SANDBOX_MODE=1`
    - `BOTVIS_SANDBOX_PROFILE_ID=<profileId>`
    - `BOTVIS_SANDBOX_HOST_DATA_DIR=<hostDataDir>`（仅用于只读继承宿主 MCP，不用于写操作）
    - `BOTVIS_SANDBOX_INHERIT_HOST_MCP=1|0`
    - `BOTVIS_ASSET_HUB_PORT=0`（强制 Data Hub 分配独立随机端口，严禁连接主环境 `14321`）
  - 子进程输出就绪 JSON（`serverUrl`、`assetHubPort`、`pid`），主客户端直接在**独立桌面窗口**（Wails 新窗口）或**独立浏览器标签页**打开验证环境，且顶部显示高辨识度提示条：**「验证沙盒环境 · 复用模式 / 全新模式 · 数据中心已隔离」**。
  - 主进程退出或用户点击「停止验证环境」时，级联清理子进程及其启动的 Managed Systems 与 Sandbox AssetHub，杜绝僵尸进程。

### 6.2 两种验证环境模式

存储根目录统一放在 `<BOTVIS_DATA_DIR>/sandbox-profiles/`（主环境备份/清理时可独立管理）：

| 模式                                   | 目录与生命周期                                                                                                      | 账号登录态                                                 | MCP 继承                                                                      | 典型场景                                                                             |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- | ----------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| **模式 A：复用已有环境（Persistent）** | `sandbox-profiles/persistent-default/`（支持多命名 Profile）；关停后数据保留，支持一键「重置为空白」                | 保留验证环境里上次登录的账号与环境配置                     | 默认开启只读继承宿主 MCP（可切换）                                            | 日常改代码/改 Prompt 后高频回归测试，省去反复配置环境                                |
| **模式 B：全新环境（Fresh）**          | `sandbox-profiles/fresh-<YYYYMMDD-HHmmss>/`；每次启动都是全新空白目录，关闭时可勾选「自动销毁」或「另存为复用环境」 | **完全清空**，不继承主环境登录 Token，支持登录**测试小号** | **默认开启只读继承宿主 MCP，启动弹窗允许取消勾选**以模拟零 MCP 的纯空白新用户 | 完整走一遍普通用户视角：注册/登录 → 商店搜应用 → 权限预检 → 缺依赖提示 → 安装 → 首跑 |

### 6.3 资源复用与隔离矩阵（关键细节）

| 资源                                                | 策略                                    | 具体实现机制                                                                                                                                                                                                                                                                                                                                                                                                                               |
| --------------------------------------------------- | --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **MCP 能力**                                        | **复用宿主（只读继承 + 本地 Overlay）** | 扩展 [mcpConfigManager.ts](/Users/yangkui/workspace/github/botvis/packages/botvis-server/src/mcpConfigManager.ts)：在 `BOTVIS_SANDBOX_MODE=1 && BOTVIS_SANDBOX_INHERIT_HOST_MCP=1` 时，读取宿主机的用户级 MCP 源（Claude/Codex/Cursor/Botvis 主配置）并标记 `sourceOrigin: "inherited_host_readonly"`。验证环境里**启用/禁用/新增/修改** MCP 全部写入 `<sandboxProfileDir>/mcp-overlay.json`，**严格禁止写回宿主机任何配置文件**。         |
| **数据中心（Local Data Hub / Asset Hub）**          | **严格物理隔离**                        | 验证环境内的 [assetHubServer.ts](/Users/yangkui/workspace/github/botvis/packages/botvis-server/src/assetHubServer.ts) 强制把 `storageRoot` 固定为 `<sandboxProfileDir>/AssetHub`，监听端口使用动态空闲端口（`!= 14321`），生成独立的 `apiToken`。验证环境中的建 Space、建表、写入记录、存媒体资产 100% 落在沙盒目录内，绝不污染 `~/BotvisAssetHub`。                                                                                       |
| **底层业务数据库（Business DB / Managed Systems）** | **严格隔离**                            | 扩展 [businessDatabase.ts](/Users/yangkui/workspace/github/botvis/packages/botvis-server/src/businessDatabase.ts)：<br>1) **SQLite 模式（默认）**：业务库文件天然落在 `<sandboxProfileDir>/business-db/` 下，彻底隔离；<br>2) **外部 PostgreSQL 模式**：沙盒内自动给 Schema 名与 Role 名加上前缀 `sbx_<shortProfileId>_app_<slug>`（而非 `app_<slug>`），确保连同一台 PG 时也不会碰触主环境正式表；销毁全新环境时同步清理对应沙盒 Schema。 |
| **Botvis Secret Vault**                             | **默认隔离（按需手动填入）**            | 验证环境拥有独立的加密 Vault 文件，不自动拷贝宿主主环境的所有私密凭据；仅在开启「复用宿主 MCP」时，被继承的宿主 MCP 所需连接参数由宿主机侧受控透传/只读解析，防止测试应用意外枚举主环境全量密钥。                                                                                                                                                                                                                                          |
| **模型网关与账号登录态**                            | **环境独立**                            | 复用环境记住沙盒内自己的登录态；全新环境强制未登录起步，支持用测试账号登录并真实走云端商店拉取。                                                                                                                                                                                                                                                                                                                                           |

---

## 7. 模块四：同环境「开发版 vs 正式版」共存与 Icon 标识

### 7.1 数据模型扩展（`packages/botvis-contracts`）

在 `BotProfile`（[domain.ts](/Users/yangkui/workspace/github/botvis/packages/botvis-contracts/src/domain.ts)）与 `BotPackLockRecord`（[botpack.ts](/Users/yangkui/workspace/github/botvis/packages/botvis-contracts/src/botpack.ts)）中引入清晰的安装通道标识：

```ts
export type BotAppInstallChannel = "store_prod" | "dev_local";

// BotProfile 新增可选字段
readonly appInstallChannel?: BotAppInstallChannel | undefined;
readonly devSourceSlug?: string | undefined;          // 对应开发的云端 slug
readonly devSourceWorkspacePath?: string | undefined; // 宿主机源码工作区路径（仅沙盒内开发版使用）
readonly devBuildVersion?: string | undefined;        // 如 "1.0.1-dev+a3f9c12"

// BotPackLockRecord 新增字段
readonly installChannel?: BotAppInstallChannel | undefined; // 默认 "store_prod"
```

### 7.2 同环境共存与零冲突隔离规则

当开发者在**同一个验证环境**中既侧载了 **`影匠` 开发版**、又从商店安装了 **`影匠` 正式版**时，系统通过以下 4 条规则保证二者**完全共存、互不覆盖**：

1. **Pack Instance ID 与 Bot ID 隔离**：
   - 正式版：`packInstanceId = "store:<slug>"`（或既有 UUID），`installChannel = "store_prod"`，`protectionMode = "store_protected"`。
   - 开发版：`packInstanceId = "dev:<slug>"`，`installChannel = "dev_local"`，Bot ID 使用独立前缀 `dev_<slug>_<logicalKey>`。
   - 商店安装检查（[botStoreInstall.logic.ts:104](/Users/yangkui/workspace/github/botvis/packages/botvis-web/src/views/botStoreInstall.logic.ts:104) `findMatchingInstalledPack`）默认只匹配 `installChannel !== "dev_local"` 的包，因此**装了开发版不会阻止或误判为“已安装正式版”**，可以直接从商店继续装正式版！
2. **Managed System Slug 与 DB Schema 隔离**：
   - 正式版子系统保持原 `slug`（如 `video-studio`），路由与 Schema 正常映射。
   - 开发版子系统在沙盒内自动派生开发槽位 `slug = "<sysSlug>-dev"`（独立端口、独立 `managed-apps/<sysSlug>-dev/`、独立 DB Schema），因此**开发版和正式版的子系统可以在同一验证环境里同时启动运行并横向对比**！
3. **Data Hub Space 隔离**：
   - 开发版在沙盒 Data Hub 中自动创建带 `(DEV)` 标识的独立 Space（如 `影匠数据空间 (DEV)`），与正式版在沙盒内的 Space 分开，避免开发版的新表字段变更冲掉正式版验证数据。
4. **一键热重装（Rebuild & Reload Dev App）**：
   - 在验证环境的开发版顶栏（或主环境开发者中心）提供 **「重新打包并更新开发版」** 按钮：直接从宿主机 `app-workspaces/<slug>/` 重新跑纯净构建 + 侧载升级到 `dev:<slug>`，无需反复重启验证环境，也无需先上传云端。

### 7.3 Icon `DEV` 角标与 UI 视觉区分

直接复用并扩展现有的 [BotvisBotAvatar.tsx](/Users/yangkui/workspace/github/botvis/packages/botvis-web/src/components/BotvisBotAvatar.tsx)（该组件已内置右下角 `StoreAppCornerBadge`）：

- 新增 `appChannel?: "store_prod" | "dev_local"`（或 `devApp?: boolean`）属性：
  - **`store_prod`（正式版）**：保持现有靛蓝色商店图标角标（`StoreAppCornerBadge`），或纯净正式应用样式。
  - **`dev_local`（开发版）**：在 Icon 右下角渲染高对比度 **琥珀橙底白字 `DEV` 圆角胶囊角标**（`bg-amber-500 text-white font-bold tracking-tight`，带 `ring-2 ring-background`，小尺寸 `<= 24px` 时渲染高对比橙色小点+`D` 或工具提示，中大尺寸完整渲染 `DEV` 徽标），同时：
    - 侧边栏列表项右侧附带紧凑 `DEV` 徽标；
    - 对话顶栏展示：`开发版 · v1.0.1-dev (来自本机源码)` + `[热重载]` 按钮；
    - 正式版在旁并排展示：`正式版 · v1.0.0`（清晰对照）。

---

## 8. API、IPC 与 UI 交互清单

### 8.1 云端 API（`botvis.dev`）

| 方法与路径                                                                      | 权限           | 说明                                                                                  |
| ------------------------------------------------------------------------------- | -------------- | ------------------------------------------------------------------------------------- |
| `POST /v1/bot-store/developer/apps/:listingId/versions/:version/artifacts`      | 仅作者 / Admin | 上传 `source` 或 `release` ZIP 至 R2 `private/store-artifacts/...` 并写库关联         |
| `GET /v1/bot-store/developer/apps/:listingId/versions`                          | 仅作者 / Admin | 扩展返回每个版本的 `sourceArtifact` / `releaseArtifact` 元信息（大小、SHA-256、时间） |
| `GET /v1/bot-store/developer/apps/:listingId/versions/:version/artifacts/:kind` | 仅作者 / Admin | 鉴权流式下载私有 R2 源码包或编译包（校验 `author_user_id`）                           |

### 8.2 本地 Server API & MCP 工具（`botvis`）

| 能力                        | 本地 HTTP / MCP 入口                                   | 说明                                                                                 |
| --------------------------- | ------------------------------------------------------ | ------------------------------------------------------------------------------------ |
| 源码工作区初始化 / Git 状态 | `GET/POST /api/botvis/developer/workspaces/:slug`      | 查看关联状态、Git 分支/变更列表、触发同步或回绑本地 Bot                              |
| 云端找回源码检出            | `POST /api/botvis/developer/workspaces/:slug/checkout` | 指定版本从云端拉取 `source.zip`，解压建本地源码 Bot + Git 仓                         |
| 纯净双包预构建              | `POST /api/botvis/developer/workspaces/:slug/bundle`   | 生成 `source.zip` + `release.zip` 并返回文件清单、剔除摘要与安全扫描报告             |
| 验证环境生命周期            | `GET/POST/DELETE /api/botvis/developer/sandboxes`      | 启动「复用环境」或「全新环境」（带 `inheritHostMcp` 开关）、停止、重置、销毁         |
| 侧载 / 热更新开发版         | `POST /api/botvis/developer/sandboxes/:id/sideload`    | 将本地当前 `release.zip`（或源码构建包）以 `dev_local` 通道安装/热更新到目标验证环境 |

### 8.3 开发者中心 UI 改动点

1. **[BotvisDeveloperCenterView.tsx](/Users/yangkui/workspace/github/botvis/packages/botvis-web/src/views/BotvisDeveloperCenterView.tsx)**：
   - 应用行与详情顶部新增 **「本机源码状态 + 快捷动作栏」**：
     - 未关联：`[从云端拉取源码]`、`[绑定本机已有 Bot]`
     - 已关联：`[打开源码调试]`、`[启动验证环境]`、`[发布新版本]`
   - `版本 (Versions)` Tab 每行增加列：`源码/构建包托管状态`（显示体积与 `[下载/检出此版本源码]`，若上次上传中断显示 `[补传]`）。
   - 新增「启动验证环境」弹窗：
     - 单选：**复用已有验证环境**（展示上次配置保留状态 + `[重置]` 按钮） vs **全新空白环境**（说明可登录测试小号）；
     - 勾选框：**复用宿主机 MCP 能力（只读，不改动主环境配置）**——两种模式均默认勾选，全新环境可取消勾选以模拟纯空白用户；
     - 勾选框：**启动后自动侧载当前开发版（Icon 带 DEV 标识）**（默认勾选）。
2. **[BotStoreDetailPageView.tsx](/Users/yangkui/workspace/github/botvis/packages/botvis-web/src/views/BotStoreDetailPageView.tsx)**：
   - 当 `listing.isOwner === true` 时顶部展示开发者提示条，一键跳回开发者中心管理源码或启动验证环境。
3. **[BotvisBotAvatar.tsx](/Users/yangkui/workspace/github/botvis/packages/botvis-web/src/components/BotvisBotAvatar.tsx)** 与侧边栏/顶栏：
   - 渲染开发版专属右下角 `DEV` 角标与状态标签。

---

## 9. 分阶段实施路线与验收标准

### 阶段一：源码托管、Git 管理与历史版本找回

- **交付范围**：
  1. `botvis.dev`：`bot_store_version_artifacts` 表迁移 + R2 私有前缀上传/鉴权下载 API + Cloudflare `/private/*` 公网阻断规则配置与探针脚本。
  2. `botvis`：`appSourceWorkspace.ts`（系统 Git 与内置 Git 自动切换）+ 纯净双包打包器（严格白名单/黑名单 + Secret Scanner）+ `botStorePublisher.ts` 发版联动上传 + 开发者中心「检出源码 / 重绑本地 Bot / 版本源码找回」UI。
- **核心验收标准**：
  - 仅已登录开发者上架/更新时触发，普通本地 Bot 零影响；
  - 有 Git 本机修改应用后自动产生干净 commit；删除本机整个 Bot 后，通过开发者中心一键拉回历史任意版本源码并可继续修改发版；
  - 检查上传到 R2 的 `source.zip` 与 `release.zip`：0 个 `.git`/`node_modules`/`.env`/`.sqlite`/日志文件；
  - 直接访问 `https://downloads.botvis.dev/private/store-artifacts/...` 返回 `403`/`404`；非作者账号调下载接口返回 `403`。

### 阶段二：本机独立验证环境与 DEV / 正式版双版本共存

- **交付范围**：
  1. `botvis`：`sandboxManager.ts`（独立 `--data-dir` + 动态端口进程托管 + 复用/全新双模式）+ `mcpConfigManager.ts` 只读宿主 MCP 继承与本地 Overlay + `assetHubServer.ts` / `businessDatabase.ts` 沙盒强隔离；
  2. `botvis-contracts` & `botvis-web`：`dev_local` / `store_prod` 通道隔离 + 开发版热侧载 + `BotvisBotAvatar` 右下角 `DEV` 角标 + 沙盒顶栏提示与双版本共存测试。
- **核心验收标准**：
  - 复用环境关闭再启动后保留上次测试配置；全新环境启动后完全无登录态，支持登录测试小号走通普通用户安装流程；
  - 开启宿主 MCP 复用时，验证环境可调用宿主 MCP，且在验证环境内停用/改配 MCP 不影响宿主机配置；关闭勾选时，全新环境正确触发“缺少 MCP 能力”的用户引导；
  - 在验证环境内向 Data Hub 写数据、在 Managed System 建表写记录后，宿主机 `~/BotvisAssetHub` 与主环境业务库字节级零变动；
  - 同一验证环境内可同时运行同一应用的开发版（带 `DEV` Icon 角标）与商店正式版，二者子系统、Data Hub 空间、对话记录互不干扰。

---

## 10. 风险与边界清单

1. **公私混桶防泄露（最高优先级）**：复用现有 R2 桶时，必须先在 Cloudflare 上启用 `/private/*` 阻断规则并实测返回 403/404，**验证通过后**才允许生产环境开启源码上传开关。
2. **超大文件与依赖目录误打包**：强制白名单 + 黑名单 + 体积硬上限（`50MB` / `100MB`），超限时向开发者明确列出 Top-5 最大文件路径，方便排查。
3. **验证环境僵尸子进程**：主客户端维护沙盒 PID 注册表与心跳退出守卫（父进程异常退出时子进程自动自检退出），避免残留后台 Node 进程占用端口。
4. **PostgreSQL 外部库误连主 Schema**：沙盒模式在 `businessDatabase.ts` 构造连接串阶段强制校验 Schema 前缀必须以 `sbx_` 开头，否则拒绝执行迁移。
