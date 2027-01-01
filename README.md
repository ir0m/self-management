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

AI 未設定でも書き出し・MIT・YWT・カレンダー・計画・振り返りはすべて動作します。AI 壁打ちや MIT/YWT 反映を使う場合は、サブスクリプション CLI（`JOURNAL_ALLOW_CODEX_SUBSCRIPTION=true` / `JOURNAL_ALLOW_CLAUDE_SUBSCRIPTION=true` / `JOURNAL_ALLOW_AGY=true`）、または OpenAI / Claude / Gemini / OpenRouter / Ollama のいずれかを設定します（サブスクリプション CLI はサーバー側で `codex login` / `claude auth login` / `agy login` 済みのローカルログインを使い、API キーは引き継がず空の一時フォルダ・隔離設定で呼び出します。Codex/Claude はツール無効、agy は `--sandbox` ヘッドレス実行）。

**3. 起動する**

```sh
uv run python -m journal
```

`http://127.0.0.1:8310` を開きます。

## 主な機能

- **今日（Today・朝スッキリ型）**: **① エクスプレッシブ・ライティング（朝の書き出し）**、**② 今日の MIT（タスク・最大3件）**、**③ 夜の YWT（やったこと・わかったこと・次にやること）**の3ブロックに集約。右カラムに **常時表示の月間カレンダー（予定・締め切り登録＆直近14日の締切一覧）**、Study 要復習・日次差分、KULMS 新着資料を配置。
- **AI 壁打ち（書き出し参照 → MIT / YWT 反映）**: エクスプレッシブ・ライティングの内容を参照しながら壁打ち（通常／3分デバッグ切替）でき、そのまま **「MIT 候補を抽出」** と **「YWT に反映」** で各欄へ落とし込めます。
- **計画（Plan）**: `開発` / `院試` / `生活` カテゴリ別の週次タスクと Inbox（ここから「今日MIT」へ最大3件まで引き上げ）、1 週間の学習計画（目標/実績時間・`+15/+30/+60分` ボタン）、**Study 進捗サマリー**（`$STUDY_DATA_DIR/progress.json` 読み取り専用）、長期目標。
- **振り返り（Review）**: 週次の自動集計（記録日数・MIT 達成・開発×院試バランス・学習時間）、KPT（Keep / Problem / Try）＋7日分の YWT から AI KPT 下書き生成、今週の学び（W）を束ねて **Portfolio** 記事ドラフト生成、AI 週次フィードバック、全文検索（書き出し・YWT・MIT・予定/締切）、Markdown エクスポート（`.zip` / 単日 `.md`）。
- **Workspace・Portfolio・Study・KULMS・YourFeed 連携**: MIT から「Workspace で作業」で起動し、完了戻り（`#/omni-result`）時に作業リンクと対象日の YWT「Y」への 1 行追記が可能（書き出し本文は外部へ渡しません）。YWT「W」や週次まとめからは「Portfolio 下書き」で `/admin#draft?...` へ送れます。**YourFeed** からは `#/task-draft` 経由でタスク候補を取り込みます。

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
| `STUDY_DATA_DIR` | 未設定 | 指定すると「今日」「計画」で Study の `progress.json` 進捗・要復習・日次差分を表示 |
| `KULMS_DATA_DIR` | 未設定 | 指定すると「今日」で KULMS（`.kulms/manifest.json`）の新着授業資料を表示（未設定時は設定ファイルまたは `~/授業資料` を参照） |
| `JOURNAL_ALLOW_CODEX_SUBSCRIPTION` / `JOURNAL_ALLOW_CLAUDE_SUBSCRIPTION` / `JOURNAL_ALLOW_AGY` | `false` | `true` にするとログイン済み公式 CLI（Codex / Claude Code / Antigravity）をサブスクリプション枠で利用（ツール無効・APIキー非転送） |
| `JOURNAL_DEFAULT_PROVIDER` / `JOURNAL_DEFAULT_MODEL` | 未設定 | AI 壁打ち・MIT/YWT 反映・週次フィードバックの既定プロバイダ／モデル |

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
