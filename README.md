# Management (`self-management`)

自宅サーバーでセルフホストする個人用の日記・タスク計画・ネタ帳・振り返り・AI 壁打ちアプリです。`dev-blueprints` のデザインシステム（墨・完全白黒、ライト/ダーク対応、4px スケール）に準拠し、Workspace・Portfolio・Study・YourFeed と連携して日々の記録から制作・発信までを一貫して管理します。

## 主な機能

- **今日（Today）**:
  - 気分・エネルギー（1〜5）のチェックイン
  - **毎日の質問**（朝・夜・日替わり質問。「別の質問」で引き直し、テンプレートは設定から編集可能）
  - **自由入力（Markdown 日記）**（自動保存・プレビュー切替）
  - **ひとことメモ**（時刻付きの短いメモ）
  - **今日の予定**＆**今日の ToDo**（過去の未完了タスクをワンクリックで繰り越し、カテゴリ別に整理）
  - **AI 壁打ちパネル**（ストリーミング対話、当日の記録と計画を踏まえた思考整理、「要約・ToDo抽出」でまとめ＆候補追加）
- **計画（Plan）**:
  - **カテゴリ別タスク管理**（`開発` / `院試` / `生活` で整理、ToDo Inbox から「今週」「今日」へ割り当て）
  - **1 週間の学習計画**（フォーカステーマ、目標/実績時間の記録、`+15/+30/+60分` ボタン、学習メモ、週次タスク）
  - **Study 進捗サマリー**（`$STUDY_DATA_DIR/progress.json` を `/api/study-summary` から読み取り専用で集計表示）
  - **長期目標**（年間・四半期・月間の目標と進捗スライダー）
- **ネタ帳（Stock）**:
  - アイデア・プロダクト案・SNS/記事ネタの蓄積・タグ整理・ステータス管理
  - **YourFeed 取り込み**: YourFeed の記事詳細から `#/stock-draft` 経由でネタ帳の下書きを作成
  - **AI 整形（`/api/ai/stock/format`）**: ネタから SNS 投稿案や記事下書きの構成を生成
  - **Workspace に移動 / Portfolio 下書き**: 選んだネタを Workspace の作業や Portfolio 管理画面（`/admin#draft?...`）へ直接連携
- **振り返り（Review）**:
  - 週次の自動集計（記録日数、平均気分/エネルギー、ToDo 完了数、学習時間）
  - **週次反省（KPT: Keep / Problem / Try）**＆**AI 週次フィードバック**
  - 過去ログの全文検索・Markdown 一括エクスポート（`.zip` / 単日 `.md`）

## 技術構成

- バックエンド: Python 3.12 / FastAPI / SQLAlchemy 2 + SQLite (WAL) / Alembic
- フロントエンド: React 19 / TypeScript / Vite / Tailwind CSS v4（PWA 対応、`irom-theme.css` + `irom-ui.css`）
- AI 連携: OpenAI / Claude / Gemini / OpenRouter / Ollama / ローカル OpenAI 互換（未設定でも日記・計画・ネタ帳はすべて動作）

## セットアップと起動

```bash
# 1. 設定ファイルを用意（必要に応じてパスワード・プロキシトークン・AI キーを記入）
cp .env.example .env

# 2. バックエンド依存のインストール
uv sync

# 3. フロントエンドのビルド
cd web && npm install && npm run build && cd ..

# 4. 起動（既定: http://127.0.0.1:8310）
uv run python -m journal
```

### 常駐・公開（systemd ＋ パスキーゲートウェイ）

```bash
cp deploy/systemd/self-management.service ~/.config/systemd/user/
systemctl --user daemon-reload
systemctl --user enable --now self-management
```

本番で稼働中のフロントエンドを更新する場合は、`dev-blueprints` の隔離リリーススクリプトを使うと安全です：

```bash
~/dev/core/dev-blueprints/scripts/release-web self-management --apply
```

Tailscale 環境ではパスキー認証ゲートウェイ（`irom-gateway@journal.service`）と `JOURNAL_PROXY_TOKEN` を組み合わせ、Tailnet 内限定 HTTPS（例: `:10001`）＋ PWA として利用できます。

## Workspace・Portfolio との連携

- **タスク／ネタ帳から Workspace で作業**: 今日・今週・受信箱のタスク、またはネタ帳の項目から「Workspace で作業」を開き、Workspace の URL（Tailscale 環境では `:10000` を自動推測）とプロジェクト名（候補補完付き）を指定して渡します。
- URL フラグメントにタスク名・ID・プロジェクト・戻り先を含むため、リンクの共有には注意してください。日記本文は Workspace へ渡しません。
- Workspace 側での実行は手動です。作業完了後に Workspace の「Management に作業リンクを記録」から戻ると、リンクの保存やタスク完了を確認できます。
- ネタ帳からは「Portfolio 下書き」で Portfolio の `/admin#draft?...` へ直接送ることもできます。

更新時は既存データをバックアップしてから起動してください。PC は左レールで「今日・計画・ネタ帳・振り返り」と日付・週を選び、スマホは下部バーから操作します。[共通設計・テスト規約](docs/IROM.md) も参照してください。

## テスト・検証

```bash
# バックエンドテスト + TypeScript 型検査 + 隔離ビルド
./scripts/check

# 上記に加えて Playwright による PC / スマホ幅のブラウザ動作確認
./scripts/check --ui
```
