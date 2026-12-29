# Management (`self-management`)

自宅サーバーでセルフホストする個人用の日記・タスク計画・ネタ帳・振り返り・AI 壁打ちアプリです。**Blueprints** の墨（完全白黒、ライト/ダーク対応・4px スケール）に準拠し、**Workspace / Portfolio / Study / YourFeed** と連携して日々の記録から制作・発信までを一貫して管理します。

## 画面

| 今日（日記・質問・予定・ToDo） | ネタ帳（AI 整形・Workspace/Portfolio 連携） | スマホ幅（PWA） |
|---|---|---|
| <img src="docs/images/today.png" width="380" alt="Management 今日の画面"> | <img src="docs/images/stock.png" width="380" alt="Management ネタ帳画面"> | <img src="docs/images/mobile.png" width="160" alt="Management スマホ画面"> |

## クイックスタート

Python 3.12 以降・[uv](https://docs.astral.sh/uv/)・Node.js 20 以降が必要です。

**1. 入れる**

```sh
git clone https://github.com/ir0m/self-management.git ~/dev/core/self-management
cd ~/dev/core/self-management
cp .env.example .env
uv sync
(cd web && npm ci && npm run build)
```

**2. `.env` を設定する（任意）**

AI キー未設定でも日記・計画・ネタ帳・振り返りはすべて動作します。AI 壁打ちやネタ帳整形を使う場合は OpenAI / Claude / Gemini / OpenRouter / Ollama のいずれかを設定します。

**3. 起動する**

```sh
uv run python -m journal
```

`http://127.0.0.1:8310` を開きます。

## 主な機能

- **今日（Today）**: 気分・エネルギー（1〜5）、毎日の質問（朝・夜・日替わり引き直し）、自由入力 Markdown 日記、ひとことメモ、今日の予定＆カテゴリ別 ToDo（未完了の繰り越し）、AI 壁打ちパネル（ストリーミング対話・要約＆ToDo 抽出）。
- **計画（Plan）**: `開発` / `院試` / `生活` カテゴリ別タスク、1 週間の学習計画（目標/実績時間・`+15/+30/+60分` ボタン）、**Study 進捗サマリー**（`$STUDY_DATA_DIR/progress.json` を `/api/study-summary` から読み取り専用で集計）、長期目標と ToDo Inbox。
- **ネタ帳（Stock）**: プロダクト案・SNS/アンケート案・メモを蓄積し、**AI 整形（`/api/ai/stock/format`）** で SNS 投稿案や記事下書き構成を生成。**YourFeed** の詳細画面から `#/stock-draft` 経由で自動取り込みできます。
- **振り返り（Review）**: 週次の自動集計、KPT（Keep / Problem / Try）、AI 週次フィードバック、全文検索、Markdown エクスポート（`.zip` / 単日 `.md`）。
- **Workspace・Portfolio 連携**: タスクやネタ帳から「Workspace で作業」でプロジェクト候補補完付き起動（日記本文は渡しません）。作業後は Workspace からリンク記録と完了確認で戻れます。ネタ帳からは「Portfolio 下書き」で `/admin#draft?...` へ直接送れます。

## コマンド・設定

### コマンド一覧

| 用途 | コマンド |
|---|---|
| サーバー起動（既定 `127.0.0.1:8310`） | `uv run python -m journal` |
| フロント開発サーバー（別ターミナル） | `(cd web && npm run dev)` |
| 隔離テスト＋型検査＋ビルド | `./scripts/check` |
| 上記＋Playwright PC/スマホ E2E・スクショ確認 | `./scripts/check --ui` |
| 本番 `web/dist` 隔離リリース＆再起動 | `~/dev/core/dev-blueprints/scripts/release-web self-management --apply` |

### 環境変数・設定

全項目は [.env.example](.env.example) を参照してください。

| 項目 | 既定値 | 説明 |
|---|---|---|
| `JOURNAL_HOST` / `JOURNAL_PORT` | `127.0.0.1` / `8310` | 待ち受けアドレスとポート |
| `JOURNAL_DATA_DIR` | `./data` | SQLite DB 等の保存ディレクトリ |
| `JOURNAL_PROXY_TOKEN` | 未設定 | パスキーゲートウェイ（`irom-gateway@journal`）経由時の `X-Irom-Token` |
| `JOURNAL_ALLOWED_HOSTS` / `JOURNAL_PUBLIC_URLS` | 未設定 | Tailscale 等の公開ホスト名・オリジン |
| `STUDY_DATA_DIR` | 未設定 | 指定すると「計画」タブで Study の `progress.json` 進捗を表示 |
| `JOURNAL_DEFAULT_PROVIDER` / `JOURNAL_DEFAULT_MODEL` | 未設定 | AI 壁打ち・週次フィードバック・ネタ帳整形の既定モデル |

### 構成

| パス | 役割 |
|---|---|
| `journal/main.py`・`config.py`・`models.py` | FastAPI アプリ初期化、設定、SQLAlchemy 2 モデル |
| `journal/api/` | HTTP API（`today.py`・`tasks.py`・`planning.py`・`review.py`・`ai.py`・`study.py`） |
| `journal/providers/` | OpenAI / Claude / Gemini / OpenRouter / Ollama プロバイダ |
| `web/src/` | React 19 + TypeScript + Tailwind v4 UI（`TodayView`・`PlanView`・`StockView`・`ReviewView`） |
| `docs/IROM.md` | 共通設計・テスト規約 |

## 運用・テスト

- **常駐・Tailscale 公開**: `deploy/systemd/self-management.service` を `~/.config/systemd/user/` へ配置して有効化し、前段に `irom-gateway@journal.service` を置きます（更新前は DB をバックアップしてください）。

```sh
cp deploy/systemd/self-management.service ~/.config/systemd/user/
systemctl --user daemon-reload
systemctl --user enable --now self-management
```

- **検証コマンド**: `./scripts/check`（pytest + tsc + 隔離ビルド）、`./scripts/check --ui`（PC・スマホ幅 E2E）。
