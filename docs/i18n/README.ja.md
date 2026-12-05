<div align="center">
  <img src="../../assets/prod/botvis-icon.svg" alt="Botvis" width="76" height="76" />
  <h1>Botvis</h1>
  <p>
    <strong>ローカルファーストかつ Bot ファーストのマルチエージェント・プロジェクトコントロールプレーン &amp; ネイティブデスクトップ環境。</strong>
  </p>

  <p>
    <a href="https://github.com/yaakua/botvis/releases"><img src="https://img.shields.io/github/v/release/yaakua/botvis?label=release" alt="最新リリース" /></a>
    <a href="../../LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue.svg" alt="License: MIT" /></a>
    <img src="https://img.shields.io/badge/desktop-Go%20%2B%20Wails%20v3-00ADD8" alt="Desktop: Go + Wails v3" />
    <img src="https://img.shields.io/badge/agents-Claude%20Code%20%7C%20Codex%20%7C%20Antigravity%20%7C%20Cursor%20%7C%20OpenCode%20%7C%20ACP-6E56CF" alt="マルチエージェント対応" />
  </p>

  <p>
    <a href="../../README.md">English</a> ·
    <a href="./README.zh-CN.md">简体中文</a> ·
    <strong>日本語</strong> ·
    <a href="./README.ko.md">한국어</a> ·
    <a href="./README.fr.md">Français</a> ·
    <a href="./README.de.md">Deutsch</a> ·
    <a href="./README.es.md">Español</a> ·
    <a href="./README.pt-BR.md">Português</a> ·
    <a href="./README.ru.md">Русский</a> ·
    <a href="./README.it.md">Italiano</a>
  </p>

  <p>
    <a href="https://botvis.dev">公式サイト</a> ·
    <a href="https://github.com/yaakua/botvis/releases">リリース</a> ·
    <a href="../PROJECT_REQUIREMENTS_AND_TECHNICAL_PLAN.md">要件とアーキテクチャ</a> ·
    <a href="../WAILS_DESKTOP_ARCHITECTURE.md">Wails デスクトップ構成</a> ·
    <a href="../RELAY_AND_MOBILE_PROTOCOL.md">リレー &amp; モバイルプロトコル</a> ·
    <a href="../README.md">ドキュメント</a>
  </p>
</div>

---

Botvis は、Claude Code、Codex、Antigravity、Cursor、OpenCode、Grok Build、Pi、Kiro、Muse Code、fx、および ACP 対応エージェントを数十から数百のリポジトリ横断で統合運用するための、オープンソースかつローカルファーストのコントロールプレーン兼ネイティブデスクトップアプリです。

[T3 Code](https://github.com/pingdotgg/t3code) と [Up.computer](https://github.com/krl-gr/upcomputer) のオープンソース基盤をもとに構築された Botvis は、大規模なマルチプロジェクト開発におけるエージェントの扱い方を根本から再設計しています。1 つのリポジトリを開いてスレッドを個別に管理するのではなく、ポートフォリオ全体を理解し、階層化メモリとナレッジオントロジーグラフを進化させ、必要なときに動的なサブエグゼキュータを起動し、プロバイダー間でシームレスに引き継ぎ、ローカルで安全な承認ガバナンスを実行できる**成長可能な Bot** を起点に作業します。

## コア設計思想：Botvis は T3 Code と何が違うのか

従来の AI コーディング GUI（アップストリームの T3 Code を含む）は**プロジェクトファースト・スレッドファースト**です。まず 1 つのリポジトリを選び、特定のプロバイダーセッションに紐づくスレッドを開き、ウィンドウ単位で作業を追跡します。このモデルは、Web サイト、モバイルアプリ、デスクトップアプリ、バックエンド、インフラなど多様なリポジトリを多数抱える開発者にとってすぐに破綻します。

Botvis は起点となるパラダイムを**Bot ファースト・ポートフォリオ横断オーケストレーション**へ反転させつつ、プロジェクト単位の厳格な実行境界を維持します：

```text
ユーザー ──▶ Bot（固有指示 + スキル + 5層メモリ + ナレッジオントロジー + プロジェクト管轄範囲）
               │
               ├──▶ プロジェクト未紐付けの直接対話（設計相談、全体トリアージ、横断計画）
               ├──▶ @Project 指定による対象実行（Worktree リース + プロジェクトメモリ + 権限制約）
               └──▶ ポートフォリオ Fan-out（対象リポジトリ群へ Run / Sub-agent を動的ディスパッチ）
```

### 主なアーキテクチャの違い

| 観点                                         | アップストリーム T3 Code                                                                         | Botvis                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **基本パラダイム**                           | プロジェクトファースト・スレッドファースト：リポジトリを選んでプロバイダー固有のスレッドを開始。 | **Bot ファーストのコントロールプレーン**：Bot ハブから開始。Bot は単一リポジトリに依存せず、`@Bot` / `@Project` ルーティング、未紐付け対話、ポートフォリオ Fan-out に対応し、固定的な役職編成なしに一時エグゼキュータを動的生成します。                                                                                                                                                                                                       |
| **デスクトップ基盤**                         | Electron + 同梱 Chromium（約 200-350 MB、マルチプロセス Chromium メモリ消費）。                  | **ネイティブ Go + Wails v3**（`apps/desktop-wails`）。OS 標準 WebView（`WKWebView`、`WebView2`、`WebKitGTK`）と組み込み純 Go コントロールプレーン + SQLite WAL を採用し、`--standalone` 純 Go モード、Node 連携モード、ヘッドレス `botvis-server` に対応。                                                                                                                                                                                    |
| **プロジェクト検出と台帳**                   | ワークスペースを手動登録。                                                                       | **最大 3 階層の境界付きディレクトリスキャナ**（`packages/botvis-discovery`）。信頼度・根拠スコアリング、外部 IDE/CLI（VS Code、Cursor、Codex、Claude Code、OpenCode、T3 Code、Paseo、Orca）からのインポート、ヘルス観測、自動 `derivedTags` とユーザー `userTags`/エイリアス/ロゴの厳密な分離を実現。                                                                                                                                         |
| **メモリとオントロジー**                     | スレッドまたは Bot ごとの単層プロンプト文脈。                                                    | **5 層メモリモデル**（`Global Shared`、`Bot`、`Project Shared`、`Conversation`、`Task`）とガバナンス付き進化提案（定常事実は自動記録、競合更新・忘却・プロジェクト横断昇格はユーザー承認）+ 自動検出された**ナレッジオントロジーグラフ**（`product_line`、`project`、`environment`、`conversation`、`decision`、`bot`、`concept` と `depends_on`、`deploys_to`、`consumes_api`、`shares_infra`、`decided_in`、`supersedes` 等の型付き関係）。 |
| **プロバイダー横断引き継ぎとアカウント制御** | 単一プロバイダーに固定されたセッション。                                                         | ユーザー向けの `conversationId` を実行プロバイダーから分離し、構造化 **Context Bundle** と Git Worktree リースで引き継ぎを実現。ローカルアカウント自動検出、リアルタイムクォータ表示、自動フェイルオーバー（`AccountAutoSwitchService`）を統合。                                                                                                                                                                                              |
| **シークレットとガバナンス**                 | プロバイダー認証情報とターン権限モード。                                                         | **暗号化ローカル Secret Vault**（`AES-256-GCM` + `scrypt`、`0600` ローカル保存）による Bot/Skill 単位の ACL、実行時シークレット解決、出力の自動マスキング、高リスク操作の承認ゲート、改ざん不能な追記専用監査ログ。                                                                                                                                                                                                                           |
| **単一情報源・マルチビュー投影**             | ワークスペースごとのスレッド・タスク表示。                                                       | SQLite WAL + 追記専用イベントストリームから Bot ハブ、グローバル Inbox（Needs-Action 優先度、独立既読レシート、べき等一括操作）、Attention ドロワー、Cron スケジュール、Portfolio、Ontology、Vault、Approvals へ一貫投影。                                                                                                                                                                                                                    |
| **リモート & モバイル分離**                  | アップストリームの中継構成に依存。                                                               | インバウンドポート不要の **Relay & Mobile Protocol v1**（`apps/desktop-wails/internal/{auth,relay,gateway}`）。12 時間ローテーションの HMAC ブートストラップトークン、ワンタイムペアリングコード（`XXXX-XXXX-XXXX-XXXX`）、SHA-256 スコープ付き Device Bearer トークン（`bv_dev_*`）を採用。                                                                                                                                                  |

## 主な機能

- **Bot ファーストハブと動的ディスパッチ**：初期状態で固定された多役割編成を押し付けず、編集・削除可能なデフォルトの個人用 Bot（`Botvis`）1 体から開始し、用途別に Bot を自由に追加できます。各 Bot は独自の指示、スキル、プロジェクト管轄範囲（`all` / `filter` / `explicit`）、最新のメモリとスキルを動的に継承する専用 Cron スケジュールを持ちます。
- **5 層メモリとナレッジオントロジーグラフ**：記憶を `Global Shared`、`Bot`、`Project Shared`、`Conversation`、`Task` の 5 層に分離。さらにリポジトリやデプロイ設定（Docker、Kubernetes、Vercel、Cloudflare Workers、Fly.io、GitHub Actions、CNB CI）を解析し、プロジェクト・環境・設計判断・対話を結ぶ可視化オントロジーグラフを構築します。
- **自動プロジェクト検出とポートフォリオ管理**：指定したルートディレクトリ配下を最大 3 階層までスキャンし、プロジェクト種別、Git 情報、ロゴ候補を検出します。VS Code、Cursor、Codex、Claude Code、OpenCode、T3 Code、Paseo、Orca からのインポートに対応し、ユーザーのタグやアイコンは再スキャンでも上書きされません。
- **クロスプロバイダー・ハンドオフとマルチアカウント配分**：バージョニングされた `HandoffContext`（目標、受入条件、制約、決定事項、ベースコミット、Diff/テスト成果物、除外シークレット一覧）により、ユーザーに見えている会話 ID を維持したまま Claude Code や Codex など異なるプロバイダーへ作業を引き継ぎます。
- **暗号化 Secret Vault とリスク承認監査**：API キーや SSH 鍵等を AES-256-GCM Vault に保管し、Bot/Skill ごとにアクセス制御。`modify_code`、`git_push`、`deploy`、`delete_resource`、`outbound_message`、`policy_change` 等の操作をポリシーで検証し監査ログを記録します。
- **ネイティブ Go + Wails v3 デスクトップ**：Chromium を同梱しない軽量構成。`<head>` 直前の同期ブリッジ注入とプロセスごとの 256-bit ランダム Nonce（`X-Botvis-Bridge-Nonce`）でローカル特権 IPC を保護します。

## システムアーキテクチャ

```text
+-----------------------------------------------------------------------------+
|  ネイティブデスクトップ (Wails v3 + OS WebView) |  ブラウザ / リモート / モバイル |
|  apps/desktop-wails (Go)                       |  apps/web (React 19 + TanStack) |
+------------------------------------+----------------------------------------+
                                     | HTTP / SSE / WebSocket / Nonce IPC
+------------------------------------v----------------------------------------+
|  コントロールプレーン & 拡張ランタイム                                        |
|  - 純 Go コントロールプレーン (apps/desktop-wails/internal/*):                |
|    gateway, auth, relay, discovery, router, inbox, scheduler, execution,    |
|    governance, vault, sqlite WAL store                                      |
|  - Node Effect サーバー (apps/server + packages/botvis-server):             |
|    orchestration-v2, Event Sink, CheckpointStore, MCP ツール群, SQLite WAL  |
|  - 共通ドメインエンジン (packages/botvis-{contracts,discovery,              |
|    execution,web})                                                          |
+------------------------------------+----------------------------------------+
                                     | プロバイダーアダプター + Worktree リース
+------------------------------------v----------------------------------------+
|  Claude Code · Codex · Antigravity · Cursor · OpenCode · Grok · Pi · ACP    |
|  ローカル保存先 (~/.botvis / BOTVIS_HOME): SQLite WAL, Vault, Artifacts, Backup |
+-----------------------------------------------------------------------------+
```

## リポジトリ構成

- `apps/desktop-wails`：Go + Wails v3 ネイティブデスクトップアプリ（`dev.botvis.desktop`）、組み込み純 Go コントロールプレーン、ヘッドレス `botvis-server`、Relay & Mobile Protocol v1 実装。
- `apps/web`：React 19 + TanStack Router + Tailwind CSS 4 による Web / デスクトップ UI。
- `apps/server`：イベントソーシング型オーケストレーション、マルチプロバイダードライバ、Git チェックポイント、MCP ツールを提供する Node.js Effect サーバー。
- `packages/botvis-contracts`：プロジェクト、Bot、5 層メモリ、オントロジーグラフ、タスク、ハンドオフ、アカウント、承認、Secret Vault、バックアップ用 Effect Schema と型定義。
- `packages/botvis-discovery`：3 階層プロジェクトスキャナ、ヘルスプローブ、オントロジー検出、`@Bot` / `@Project` ルーター。
- `packages/botvis-execution`：投影 DB、オーケストレータ、コンテキストアセンブラ、ハンドオフサービス、アカウントブローカー、Worktree リース、オントロジーストア、ガバナンス、スケジューラ、AES-256-GCM Secret Vault、バックアップ/移行エンジン。
- `packages/botvis-server`：`BOTVIS_SERVER_FEATURE`（`botvis.core` マイグレーション、HTTP/RPC ルート、Bot チャットブリッジ）。
- `packages/botvis-web`：`BOTVIS_WEB_FEATURE`（Bot ハブ、Portfolio、Inbox、Schedules、Accounts、Approvals、Ontology Graph、Secret Vault 画面）。
- `packages/provider-*`, `packages/tasks-*`, `packages/computer-use-*`, `packages/contracts`, `packages/shared`, `packages/client-runtime`：共通スキーマ、プロバイダーアダプター、バックグラウンドタスク、ブラウザ自動化、クライアントランタイム。
- `docs`：技術仕様、Wails デスクトップ構成、Relay & Mobile プロトコル仕様、ブランディング規約、ユーザーガイド、運用手順書。

## はじめに

### 方法 1：ビルド済みデスクトップ版の入手

[GitHub Releases](https://github.com/yaakua/botvis/releases) または [botvis.dev](https://botvis.dev) から実行ファイルをダウンロードできます（macOS Apple Silicon/Intel、Windows x64、Linux x64 対応）。

**Settings -> Providers** から各コーディングエージェントを接続します：

- **Codex**：設定画面から ChatGPT でサインインするか、[Codex CLI](https://developers.openai.com/codex/cli) をインストールして `codex login` を実行。
- **Claude Code**：[Claude Code](https://claude.com/product/claude-code) をインストールして `claude auth login` を実行。
- **Cursor**：**Settings -> Providers -> Cursor** からサインインするか、`CURSOR_API_KEY` を設定。
- **OpenCode**：[OpenCode](https://opencode.ai) をインストールして `opencode auth login` を実行。
- **Grok Build**：[Grok Build CLI](https://x.ai/cli) をインストールして `grok login` を実行。
- **Antigravity, Pi, Kiro, Muse Code, fx, ACP Registry**：**Settings -> Providers** から設定（詳細は [プロバイダー設定](../user/install.md#providers) を参照）。

### 方法 2：ソースコードから実行・ビルド

**必要環境**：Node.js `24.13.1` 以上、`pnpm`（Corepack 経由で `pnpm@12.14.0`）、Go `1.26+`（Wails v3 デスクトップビルド時）、Git、および 1 つ以上のコーディングエージェント CLI。

```bash
# 1. ワークスペース依存関係のインストール
pnpm install

# 2. Web + Node サーバーを開発モードで起動
pnpm run dev

# 3. ネイティブ Go + Wails v3 デスクトップアプリを開発モードで起動
pnpm run dev:desktop

# 4. Node サーバーなしのスタンドアロン純 Go モードで起動
node scripts/build-wails-desktop.mjs --dev --standalone
```

その他のビルド・テストコマンド：

```bash
# 現在の OS 向けネイティブ Wails デスクトップバンドルをビルド (macOS -> dist/wails/Botvis.app)
pnpm run build:desktop

# Go コントロールプレーンとデスクトップのテストを実行 (-race 有効)
pnpm run test:desktop:wails

# Botvis ブランド識別子の整合性を検証
node scripts/check-branding.ts
```

ローカル状態データはデフォルトで `~/.botvis` に保存されます（`BOTVIS_HOME` で変更可能。後方互換として `UPCOMPUTER_*` および `T3CODE_*` 環境変数エイリアスもサポート）。詳細は [開発ランブック](../operations/development.md) と [Wails デスクトップアーキテクチャ](../WAILS_DESKTOP_ARCHITECTURE.md) をご覧ください。

## アップストリームへの帰属表示と謝辞

Botvis はオープンソースプロジェクト **[T3 Code](https://github.com/pingdotgg/t3code)**（[T3 Tools Inc.](https://github.com/pingdotgg) 開発）および **[Up.computer](https://github.com/krl-gr/upcomputer)**（[Kirill Gurianov](https://github.com/krl-gr) 開発）のソースコードを基盤として開発されています。

イベントソーシング型の Effect オーケストレーションエンジン、マルチプロバイダーアダプター層、隠し Git Ref によるチェックポイント機構、および拡張可能なプラグイン設計をオープンソースとして公開してくださった **T3 Code** の作者各位および **Up.computer** のメンテナー・コントリビューターの皆様に心より感謝申し上げます。

内部パッケージスコープ（`@t3tools/*`）、互換環境変数プレフィックス（`T3CODE_*`）、および基本ワイヤー・ペアリングプロトコルはアップストリームとの互換性を保つため意図的に維持されていますが、ユーザー向けブランド、ネイティブ Go + Wails v3 ランタイム、および Botvis マルチプロジェクトコントロールプレーン（`packages/botvis-*`、`apps/desktop-wails`）は Botvis として独自に開発・保守されています。詳細は [docs/branding.md](../branding.md) を参照してください。

## ライセンスと商標について

Botvis のソースコードは、T3 Code および Up.computer と同じく **MIT License** の下で公開されています。[LICENSE](../../LICENSE)（**T3 Tools Inc.** および **Kirill Gurianov** の著作権表示を保持し、**yaakua / Botvis Contributors** を併記）および [third-party-licenses/](../../third-party-licenses/) をご確認ください。

MIT ライセンスはソースコードに関する許諾であり、T3 Code、Up.computer、または Botvis の名称・ロゴ・ビジュアルアイデンティティに関する商標権を付与するものではありません。Botvis は独立したプロジェクトであり、T3 Tools Inc. や Up.computer による推奨または提携を受けるものではありません。

## コントリビューションとフィードバック

バグ報告、機能提案、アーキテクチャに関する議論を歓迎します。

- Issue・機能リクエスト：[github.com/yaakua/botvis/issues](https://github.com/yaakua/botvis/issues)
- コントリビューションガイド：[CONTRIBUTING.md](../../CONTRIBUTING.md)
- セキュリティポリシー：[SECURITY.md](../../SECURITY.md)
