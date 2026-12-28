<div align="center">
  <img src="../../assets/prod/botvis-icon.svg" alt="Botvis" width="76" height="76" />
  <h1>Botvis</h1>
  <p>
    <strong>コーディングエージェント、専用の Bot、定期タスクをまとめて使えるローカルファーストのワークスペース。</strong>
  </p>

  <p>
    <a href="https://github.com/yaakua/botvis/releases"><img src="https://img.shields.io/github/v/release/yaakua/botvis?label=release" alt="最新リリース" /></a>
    <a href="../../LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue.svg" alt="License: MIT" /></a>
    <img src="https://img.shields.io/badge/desktop-Go%20%2B%20Wails%20v3-00ADD8" alt="Desktop: Go + Wails v3" />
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
    <strong><a href="https://github.com/yaakua/botvis/releases/latest">ダウンロード</a></strong> ·
    <a href="https://botvis.dev">公式サイト</a> ·
    <a href="../README.md">ドキュメント</a>
  </p>

<a href="../../assets/readme/sessions-en.webp"><img src="../../assets/readme/sessions-en.webp" alt="セッションセンター" width="100%" /></a>
  <p><strong>セッションセンター</strong> · デモデータを使っています。画像を選択すると拡大できます。</p>
</div>

## チャットから複数のプロジェクトへ

**[Bot](../user/bots.md)** · Bot に指示、スキル、メモリを設定して複数のプロジェクトで活用できます。リポジトリを直接開けば、ターミナルの操作や差分の確認もできます。

<table>
  <tr>
    <th width="50%">Bot のホーム</th>
    <th width="50%">エージェントとモデルの設定</th>
  </tr>
  <tr>
    <td><a href="../../assets/readme/welcome-en.webp"><img src="../../assets/readme/welcome-en.webp" alt="Bot のホーム" width="100%" /></a></td>
    <td><a href="../../assets/readme/providers-en.webp"><img src="../../assets/readme/providers-en.webp" alt="エージェントとモデルの設定" width="100%" /></a></td>
  </tr>
</table>

**[Fleet](../user/bots.md#run-parallel-tasks-with-fleet)** · `/fleet API に CSV 出力を追加し、ダッシュボードにダウンロードボタンを追加` と入力すると、別々の Git ワークツリーで並行作業できます。結果は Fleet ボードで確認できます。

<table>
  <tr>
    <th width="50%">プロジェクトでの対話</th>
    <th width="50%">Fleet の並列タスク</th>
  </tr>
  <tr>
    <td><a href="../../assets/readme/project-en.webp"><img src="../../assets/readme/project-en.webp" alt="プロジェクトでの対話" width="100%" /></a></td>
    <td><a href="../../assets/readme/fleet-en.webp"><img src="../../assets/readme/fleet-en.webp" alt="Fleet の並列タスク" width="100%" /></a></td>
  </tr>
</table>

### Bot のツール

**[Memory](../user/en/memory-and-ontology.md)** · 設定やプロジェクトの決定事項をメモリに保存し、ナレッジグラフで依存関係を確認できます。

<table>
  <tr>
    <th width="50%">メモリ管理</th>
    <th width="50%">ナレッジグラフ</th>
  </tr>
  <tr>
    <td><a href="../../assets/readme/memory-en.webp"><img src="../../assets/readme/memory-en.webp" alt="メモリ管理" width="100%" /></a></td>
    <td><a href="../../assets/readme/graph-en.webp"><img src="../../assets/readme/graph-en.webp" alt="ナレッジグラフ" width="100%" /></a></td>
  </tr>
</table>

**[Secret Vault](../user/en/security-vault-and-approvals.md)** · ローカルで暗号化した認証情報へのアクセスを Bot ごとに許可できます。

**[Botvis Connect](../user/en/mobile-and-relay.md)** · セッションセンターではプロジェクト、タスク、Bot ごとに会話を探せます。PC での実行中に、ペアリングしたスマートフォンから返信や承認ができます。

<table>
  <tr>
    <th width="50%">シークレット管理</th>
    <th width="50%">スマートフォンのペアリング</th>
  </tr>
  <tr>
    <td><a href="../../assets/readme/vault-en.webp"><img src="../../assets/readme/vault-en.webp" alt="シークレット管理" width="100%" /></a></td>
    <td><a href="../../assets/readme/connections-en.webp"><img src="../../assets/readme/connections-en.webp" alt="スマートフォンのペアリング" width="100%" /></a></td>
  </tr>
</table>

<details>
<summary>Android · 最近の会話と Bot 別の表示 · 以前のレイアウト (2026-12-27)</summary>

<p align="center">
  <a href="../../assets/readme/mobilerecent-zh.webp"><img src="../../assets/readme/mobilerecent-zh.webp" alt="Android · 最近の会話と Bot 別の表示 (1)" width="32%" /></a>
  <a href="../../assets/readme/mobilebot-zh.webp"><img src="../../assets/readme/mobilebot-zh.webp" alt="Android · 最近の会話と Bot 別の表示 (2)" width="32%" /></a>
</p>

</details>

**AI App Store** · AI アプリストアから定型作業に使うアプリをインストールできます。

<table>
  <tr>
    <th width="50%">AI アプリストア</th>
    <th width="50%">MCP コネクタ</th>
  </tr>
  <tr>
    <td><a href="../../assets/readme/store-en.webp"><img src="../../assets/readme/store-en.webp" alt="AI アプリストア" width="100%" /></a></td>
    <td><a href="../../assets/readme/mcp-en.webp"><img src="../../assets/readme/mcp-en.webp" alt="MCP コネクタ" width="100%" /></a></td>
  </tr>
</table>

## 毎朝の編集レポート

データハブで企画表を作り、Bot にアクセス権を付与して平日の定期タスクを設定します。

> 平日の午前 9 時に、レビュー待ちの企画を担当者別にまとめ、素材が足りないものを知らせてください。

<table>
  <tr>
    <th width="50%">データハブの企画表</th>
    <th width="50%">定期タスク</th>
  </tr>
  <tr>
    <td><a href="../../assets/readme/data-hub-en.webp"><img src="../../assets/readme/data-hub-en.webp" alt="データハブの企画表" width="100%" /></a></td>
    <td><a href="../../assets/readme/schedule-en.webp"><img src="../../assets/readme/schedule-en.webp" alt="定期タスク" width="100%" /></a></td>
  </tr>
</table>

## はじめに

[GitHub Releases](https://github.com/yaakua/botvis/releases) または [botvis.dev](https://botvis.dev) から実行ファイルをダウンロードできます（macOS Apple Silicon/Intel、Windows x64、Linux x64 対応）。

**Settings → Model Setup** から各コーディングエージェントを接続します · [Codex · Claude Code · Cursor · OpenCode · Grok Build · Antigravity · Pi · Kiro · Muse Code · fx · ACP](../user/install.md#providers)

<details>
<summary>ソースコードから実行・ビルド</summary>

**必要環境**：Node.js `24.13.1` 以上、`pnpm`（Corepack 経由で `pnpm@12.14.0`）、Go `1.26+`（Wails v3 デスクトップビルド時）、Git、および 1 つ以上のコーディングエージェント CLI。

```bash
git clone https://github.com/yaakua/botvis.git
cd botvis
pnpm install
pnpm run dev
```

```bash
# ネイティブ Go + Wails v3 デスクトップアプリを開発モードで起動
pnpm run dev:desktop
```

ローカル状態データはデフォルトで `~/.botvis` に保存されます（`BOTVIS_HOME` で変更可能。後方互換として `T3CODE_*` 環境変数エイリアスもサポート）。詳細は [開発ランブック](../operations/development.md) と [Wails デスクトップアーキテクチャ](../WAILS_DESKTOP_ARCHITECTURE.md) をご覧ください。

</details>

## アップストリームへの帰属表示と謝辞

Botvis はオープンソースプロジェクト **[T3 Code](https://github.com/pingdotgg/t3code)**（[T3 Tools Inc.](https://github.com/pingdotgg) 開発）のソースコードを基盤として開発されています。

イベントソーシング型の Effect オーケストレーションエンジン、マルチプロバイダーアダプター層、隠し Git Ref によるチェックポイント機構、および拡張可能なプラグイン設計をオープンソースとして公開してくださった **T3 Code** の作者各位およびオープンソースコントリビューターの皆様に心より感謝申し上げます。

内部パッケージスコープ（`@t3tools/*`）、互換環境変数プレフィックス（`T3CODE_*`）、および基本ワイヤー・ペアリングプロトコルはアップストリームとの互換性を保つため意図的に維持されていますが、ユーザー向けブランド、ネイティブ Go + Wails v3 ランタイム、および Botvis マルチプロジェクトコントロールプレーン（`packages/botvis-*`、`apps/desktop-wails`）は Botvis として独自に開発・保守されています。詳細は [docs/branding.md](../branding.md) を参照してください。

## ライセンスと商標について

Botvis のソースコードは、T3 Code と同じく **MIT License** の下で公開されています。[LICENSE](../../LICENSE)（すべてのアップストリーム著作権表示を保持し、**yaakua / Botvis Contributors** を併記）および [third-party-licenses/](../../third-party-licenses/) をご確認ください。

MIT ライセンスはソースコードに関する許諾であり、T3 Code または Botvis の名称・ロゴ・ビジュアルアイデンティティに関する商標権を付与するものではありません。Botvis は独立したプロジェクトであり、T3 Tools Inc. による推奨または提携を受けるものではありません。

## コントリビューションとフィードバック

バグ報告、機能提案、アーキテクチャに関する議論を歓迎します。

- Issue・機能リクエスト：[github.com/yaakua/botvis/issues](https://github.com/yaakua/botvis/issues)
- コントリビューションガイド：[CONTRIBUTING.md](../../CONTRIBUTING.md)
- セキュリティポリシー：[SECURITY.md](../../SECURITY.md)
