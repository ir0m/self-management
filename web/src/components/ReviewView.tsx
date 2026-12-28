import { useCallback, useEffect, useRef, useState } from 'react'
import {
  ChevronLeft,
  ChevronRight,
  Download,
  Loader2,
  Search,
  Sparkles,
} from 'lucide-react'
import { api, type SearchResult, type WeekPayload } from '../api'
import { shiftWeekKey } from '../dates'
import { Markdown } from './Markdown'

const KIND_LABEL: Record<SearchResult['kind'], string> = {
  diary: '日記',
  prompt: '質問回答',
  memo: 'メモ',
  task: 'ToDo',
}

export function ReviewView({
  weekKey,
  onWeekChange,
  aiConfigured,
  onJumpToDate,
}: {
  weekKey: string
  onWeekChange: (wk: string) => void
  aiConfigured: boolean
  onJumpToDate: (date: string) => void
}) {
  const [week, setWeek] = useState<WeekPayload | null>(null)
  const [keepMd, setKeepMd] = useState('')
  const [problemMd, setProblemMd] = useState('')
  const [tryMd, setTryMd] = useState('')
  const [aiFeedbackMd, setAiFeedbackMd] = useState('')
  const [saveLabel, setSaveLabel] = useState('')
  const [generating, setGenerating] = useState(false)
  const [genError, setGenError] = useState<string | null>(null)

  const [query, setQuery] = useState('')
  const [searchResults, setSearchResults] = useState<SearchResult[] | null>(null)
  const [searching, setSearching] = useState(false)

  const timerRef = useRef<number | null>(null)
  const pendingKpt = useRef<Partial<{ keep_md: string; problem_md: string; try_md: string }>>({})
  const inflightFlush = useRef<Promise<void>>(Promise.resolve())

  const loadWeek = useCallback(async () => {
    const w = await api.getWeek(weekKey)
    setWeek(w)
    setKeepMd(w.review.keep_md)
    setProblemMd(w.review.problem_md)
    setTryMd(w.review.try_md)
    setAiFeedbackMd(w.review.ai_feedback_md)
    setSaveLabel('')
    setGenError(null)
  }, [weekKey])

  useEffect(() => {
    pendingKpt.current = {}
    loadWeek().catch(() => {})
    return () => {
      if (timerRef.current) window.clearTimeout(timerRef.current)
    }
  }, [loadWeek])

  const flushKpt = useCallback(async () => {
    if (timerRef.current) {
      window.clearTimeout(timerRef.current)
      timerRef.current = null
    }
    const payload = pendingKpt.current
    if (Object.keys(payload).length === 0) {
      await inflightFlush.current
      return
    }
    pendingKpt.current = {}
    const run = async () => {
      setSaveLabel('保存中…')
      try {
        await api.saveWeeklyReview(weekKey, payload)
        setSaveLabel('保存済み')
      } catch {
        setSaveLabel('')
      }
    }
    inflightFlush.current = inflightFlush.current.then(run)
    await inflightFlush.current
  }, [weekKey])

  const saveKpt = (patch: Partial<{ keep_md: string; problem_md: string; try_md: string }>) => {
    pendingKpt.current = { ...pendingKpt.current, ...patch }
    if (timerRef.current) window.clearTimeout(timerRef.current)
    timerRef.current = window.setTimeout(() => {
      flushKpt()
    }, 650)
  }

  const handleGenerateFeedback = async () => {
    await flushKpt()
    setGenerating(true)
    setGenError(null)
    try {
      const res = await api.generateWeeklyFeedback(weekKey)
      setAiFeedbackMd(res.ai_feedback_md)
    } catch (err) {
      setGenError((err as Error).message || 'フィードバックの生成に失敗しました')
    } finally {
      setGenerating(false)
    }
  }

  const handleSearch = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!query.trim()) {
      setSearchResults(null)
      return
    }
    setSearching(true)
    try {
      const res = await api.search(query.trim())
      setSearchResults(res.results)
    } finally {
      setSearching(false)
    }
  }

  return (
    <div className="mx-auto max-w-6xl space-y-6">
      {/* Header & Week Switcher */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => onWeekChange(shiftWeekKey(weekKey, -1))}
            className="rounded-xl border border-border bg-surface p-2 text-muted hover:bg-raised hover:text-fg"
            aria-label="前の週"
          >
            <ChevronLeft className="h-4 w-4" />
          </button>
          <div className="rounded-xl border border-border bg-surface px-3.5 py-2 text-sm font-semibold">
            {weekKey} の振り返り
            {week ? `（${week.dates[0].slice(5)} 〜 ${week.dates[6].slice(5)}）` : ''}
          </div>
          <button
            type="button"
            onClick={() => onWeekChange(shiftWeekKey(weekKey, 1))}
            className="rounded-xl border border-border bg-surface p-2 text-muted hover:bg-raised hover:text-fg"
            aria-label="次の週"
          >
            <ChevronRight className="h-4 w-4" />
          </button>
        </div>

        <div className="flex items-center gap-2">
          {saveLabel && <span className="text-xs text-muted">{saveLabel}</span>}
          <a
            href="/api/export/markdown"
            className="inline-flex items-center gap-1.5 rounded-xl border border-border bg-surface px-3 py-2 text-xs font-medium text-fg hover:bg-raised"
          >
            <Download className="h-3.5 w-3.5" />
            <span>Markdown 書き出し</span>
          </a>
        </div>
      </div>

      {/* Stats Summary */}
      {week && (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <div className="rounded-2xl border border-border bg-surface p-4">
            <div className="text-xs text-muted">記録した日数</div>
            <div className="mt-1 text-xl font-semibold">
              {week.stats.written_days} <span className="text-xs font-normal text-muted">/ 7日</span>
            </div>
          </div>
          <div className="rounded-2xl border border-border bg-surface p-4">
            <div className="text-xs text-muted">平均気分 / 元気</div>
            <div className="mt-1 text-xl font-semibold">
              {week.stats.avg_mood ?? '-'} <span className="text-xs font-normal text-muted">/ {week.stats.avg_energy ?? '-'}</span>
            </div>
          </div>
          <div className="rounded-2xl border border-border bg-surface p-4">
            <div className="text-xs text-muted">ToDo 完了</div>
            <div className="mt-1 text-xl font-semibold">
              {week.stats.tasks_done} <span className="text-xs font-normal text-muted">/ {week.stats.tasks_total}</span>
            </div>
          </div>
          <div className="rounded-2xl border border-border bg-surface p-4">
            <div className="text-xs text-muted">学習時間</div>
            <div className="mt-1 text-xl font-semibold">
              {week.plan.logged_minutes} <span className="text-xs font-normal text-muted">/ {week.plan.target_minutes}分</span>
            </div>
          </div>
        </div>
      )}

      <div className="grid gap-5 min-[1220px]:grid-cols-[minmax(0,1fr)_380px]">
        {/* Left: KPT Reflection + AI Weekly Feedback */}
        <div className="space-y-5">
          <section className="space-y-4 rounded-2xl border border-border bg-surface p-5">
            <h2 className="text-base font-semibold">週次反省（KPT）</h2>
            <div className="grid gap-3">
              <label className="space-y-1">
                <span className="text-xs font-semibold text-ok">Keep — 今週よかったこと・続けたいこと</span>
                <textarea
                  value={keepMd}
                  onChange={(e) => {
                    setKeepMd(e.target.value)
                    saveKpt({ keep_md: e.target.value })
                  }}
                  onBlur={() => flushKpt()}
                  rows={3}
                  placeholder="うまくいった習慣や学習の進め方…"
                  className="w-full resize-y rounded-xl border border-border bg-bg p-3 text-sm text-fg placeholder:text-muted focus:border-accent focus:outline-none"
                />
              </label>
              <label className="space-y-1">
                <span className="text-xs font-semibold text-warn">Problem — うまくいかなかったこと・課題</span>
                <textarea
                  value={problemMd}
                  onChange={(e) => {
                    setProblemMd(e.target.value)
                    saveKpt({ problem_md: e.target.value })
                  }}
                  onBlur={() => flushKpt()}
                  rows={3}
                  placeholder="計画通りにいかなかった原因や詰まった点…"
                  className="w-full resize-y rounded-xl border border-border bg-bg p-3 text-sm text-fg placeholder:text-muted focus:border-accent focus:outline-none"
                />
              </label>
              <label className="space-y-1">
                <span className="text-xs font-semibold text-accent">Try — 来週試してみたい小さな改善</span>
                <textarea
                  value={tryMd}
                  onChange={(e) => {
                    setTryMd(e.target.value)
                    saveKpt({ try_md: e.target.value })
                  }}
                  onBlur={() => flushKpt()}
                  rows={3}
                  placeholder="来週まずやってみる1〜2個の工夫…"
                  className="w-full resize-y rounded-xl border border-border bg-bg p-3 text-sm text-fg placeholder:text-muted focus:border-accent focus:outline-none"
                />
              </label>
            </div>
          </section>

          {/* AI Weekly Feedback */}
          <section className="space-y-3 rounded-2xl border border-border bg-surface p-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Sparkles className="h-4 w-4 text-accent" />
                <h2 className="text-base font-semibold">AI 週次フィードバック</h2>
              </div>
              <button
                type="button"
                disabled={!aiConfigured || generating}
                onClick={handleGenerateFeedback}
                className="inline-flex items-center gap-1.5 rounded-xl bg-accent px-3.5 py-2 text-xs font-medium text-accent-fg hover:opacity-90 disabled:opacity-40"
              >
                {generating ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}
                <span>{aiFeedbackMd ? 'フィードバックを再生成' : '今週のフィードバックを生成'}</span>
              </button>
            </div>
            {!aiConfigured && (
              <p className="text-xs text-muted">
                AI プロバイダを設定すると、今週の日記・学習計画・KPT を踏まえた振り返りレポートを自動生成できます。
              </p>
            )}
            {genError && (
              <div className="rounded-xl border border-danger/40 bg-danger/10 p-3 text-xs text-danger">{genError}</div>
            )}
            {aiFeedbackMd ? (
              <div className="rounded-xl border border-border bg-bg p-4">
                <Markdown content={aiFeedbackMd} />
              </div>
            ) : (
              <p className="text-xs text-muted">まだフィードバックは生成されていません。</p>
            )}
          </section>
        </div>

        {/* Right: Weekly Diary Highlights + Search */}
        <div className="space-y-5">
          {/* Search */}
          <section className="space-y-3 rounded-2xl border border-border bg-surface p-4">
            <h2 className="text-sm font-semibold">過去ログを検索</h2>
            <form onSubmit={handleSearch} className="flex gap-2">
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="日記・質問・メモ・ToDoを検索…"
                className="flex-1 rounded-xl border border-border bg-bg px-3 py-2 text-sm text-fg placeholder:text-muted focus:border-accent focus:outline-none"
              />
              <button
                type="submit"
                disabled={searching}
                className="inline-flex h-9 w-9 items-center justify-center rounded-xl bg-accent text-accent-fg hover:opacity-90"
                aria-label="検索"
              >
                <Search className="h-4 w-4" />
              </button>
            </form>
            {searchResults !== null && (
              <div className="max-h-64 space-y-1.5 overflow-y-auto">
                {searchResults.length === 0 ? (
                  <p className="text-xs text-muted">一致する記録が見つかりませんでした。</p>
                ) : (
                  searchResults.map((hit, i) => (
                    <button
                      key={`${hit.kind}-${hit.date}-${i}`}
                      type="button"
                      onClick={() => {
                        if (hit.date) onJumpToDate(hit.date)
                      }}
                      className="w-full rounded-xl border border-border bg-bg p-2.5 text-left hover:border-accent"
                    >
                      <div className="flex items-center justify-between text-[11px] text-muted">
                        <span className="rounded bg-raised px-1.5 py-0.5">{KIND_LABEL[hit.kind]}</span>
                        <span className="font-mono">{hit.date ?? hit.week_key ?? ''}</span>
                      </div>
                      <div className="mt-1 truncate text-xs font-medium text-fg">{hit.title}</div>
                      <p className="mt-0.5 line-clamp-2 text-xs text-muted">{hit.snippet}</p>
                    </button>
                  ))
                )}
              </div>
            )}
          </section>

          {/* Daily Highlights for the Week */}
          <section className="space-y-3 rounded-2xl border border-border bg-surface p-4">
            <h2 className="text-sm font-semibold">今週の記録ハイライト</h2>
            {!week || week.daily_highlights.length === 0 ? (
              <p className="text-xs text-muted">この週の日記記録はまだありません。</p>
            ) : (
              <div className="space-y-2.5">
                {week.daily_highlights.map((day) => (
                  <button
                    key={day.date}
                    type="button"
                    onClick={() => onJumpToDate(day.date)}
                    className="w-full rounded-xl border border-border bg-bg p-3 text-left transition hover:border-accent"
                  >
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-mono font-semibold text-fg">{day.date}</span>
                      <span className="text-muted">
                        気分 {day.entry.mood ?? '-'} / 元気 {day.entry.energy ?? '-'}
                      </span>
                    </div>
                    {day.answers[0] && (
                      <p className="mt-1.5 line-clamp-2 text-xs text-fg">{day.answers[0].answer}</p>
                    )}
                    {day.entry.body_md && (
                      <p className="mt-1 line-clamp-2 text-xs text-muted">{day.entry.body_md}</p>
                    )}
                    {day.memos.length > 0 && (
                      <div className="mt-1.5 text-[11px] text-accent">ひとことメモ {day.memos.length} 件</div>
                    )}
                  </button>
                ))}
              </div>
            )}
          </section>
        </div>
      </div>
    </div>
  )
}
