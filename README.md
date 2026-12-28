# 日々の手帳 (Journal)

自宅サーバーでセルフホストできる、シンプルな日記・手帳・学習計画・AI壁打ちアプリです（Phase 1〜2 実装済み）。

## 主な機能

- **今日（Today）**:
  - 気分・エネルギー（1〜5）のチェックイン
  - **毎日の質問**（朝・夜・日替わり質問。「別の質問」で引き直し可能、テンプレートは設定から自由に編集）
  - **自由入力（Markdown 日記）**（自動保存・プレビュー切替）
  - **ひとことメモ**（Memos 風の時刻付きメモ）
  - **今日の予定**（時刻付きスケジュール）＆ **今日の ToDo**（過去の未完了タスクをワンクリックで今日へ繰り越し）
  - **AI 壁打ちパネル**（ストリーミング対話、今日の記録や学習計画を踏まえた思考整理、「要約・ToDo抽出」で日記まとめ＆ToDo候補を追加）
- **計画（Plan）**:
  - **1週間の学習計画**（フォーカステーマ、目標/実績学習時間の記録、`+15/+30/+60分` ボタン、学習メモ、週次タスク）
  - **長期目標**（年間・四半期・月間の目標、進捗スライダー）
  - **ToDo Inbox**（未整理タスクから「今週」「今日」へ割り当て）
- **振り返り（Review）**:
  - 週次の自動集計（記録日数、平均気分/エネルギー、ToDo 完了数、学習時間）
  - **週次反省（KPT: Keep / Problem / Try）**
  - **AI 週次フィードバック**（1週間の日記・計画・KPT を踏まえたレポート生成）
  - 過去ログの全文検索・Markdown 一括エクスポート（`.zip` / 単日 `.md`）

## 技術構成

- バックエンド: Python 3.12 / FastAPI / SQLAlchemy 2 + SQLite (WAL) / Alembic
- フロントエンド: React 19 / TypeScript / Vite / Tailwind CSS v4（PWA 対応）
- AI 連携: OpenAI / Claude / Gemini / OpenRouter / Ollama / ローカル OpenAI 互換（未設定でも日記・手帳はすべて動作）

## セットアップと起動

```bash
# 1. 設定ファイルを用意（必要に応じてパスワードや AI キーを記入）
cp .env.example .env

# 2. バックエンド依存のインストール
uv sync

# 3. フロントエンドのビルド
cd web && npm install && npm run build && cd ..

# 4. 起動（既定: http://127.0.0.1:8310）
uv run python -m journal
```

### systemd で常駐させる場合

```bash
cp deploy/systemd/self-management.service ~/.config/systemd/user/
systemctl --user daemon-reload
systemctl --user enable --now self-management
```

### Tailscale Serve で公開する場合（Tailnet 内限定 HTTPS）

```bash
tailscale serve --bg --https=10001 http://127.0.0.1:8310
```

`.env` に `JOURNAL_ALLOWED_HOSTS` と `JOURNAL_PUBLIC_URLS`（必要に応じて `JOURNAL_PASSWORD`）を設定すると、同じ Tailnet 内のスマホ・PC から HTTPS + PWA として利用できます。

## テスト・検証

```bash
# バックエンドテスト + TypeScript 型検査 + 本番ビルド
./scripts/check

# 上記に加えて Playwright による PC / スマホ幅のブラウザ動作確認
./scripts/check --ui
```

## Omni で作業する

今日、今週、受信箱の各タスクで分岐アイコンを押し、Omni のルート URL とプロジェクト名を指定します。URL はブラウザごとに、プロジェクトと最後に記録したグラフの ID はタスクごとに保存します。URL フラグメントにタスク名、ID、プロジェクト、戻り先を含むのでリンクの共有には注意してください。日記・メモは渡しません。Omni での実行は手動です。作業画面から手帳に戻ると、リンクの記録と完了を確認できます。

更新時には既存の手帳データをバックアップしてから起動してください。起動時のマイグレーション 0002_omni で tasks に任意の列を2つ追加します。

画面左で「今日・計画・振り返り」と日付・週を選び、右で内容を編集します。スマホでは下の「一覧」から日付や週を選べます。[共通設計・テスト規約](docs/IROM.md) を参照してください。
