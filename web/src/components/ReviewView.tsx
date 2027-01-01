import { useCallback, useEffect, useRef, useState } from 'react'
import {
  ChevronLeft,
  ChevronRight,
  Download,
  ExternalLink,
  FileText,
  Loader2,
  Search,
  Sparkles,
  Wand2,
} from 'lucide-react'
import {
  api,
  type BundleArticleResponse,
  type SearchResult,
  type WeekPayload,
} from '../api'
import { shiftWeekKey } from '../dates'
import { Markdown } from './Markdown'
import { defaultPortfolioOrigin } from './OmniLink'

const KIND_LABEL: Record<SearchResult['kind'], string> = {
  diary: '記録',
  task: 'MIT / タスク',
  event: '予定・締切',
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
  const [balanceNote, setBalanceNote] = useState('')
  const [kptDraftCandidate, setKptDraftCandidate] = useState<{ keep_md: string; problem_md: string; try_md: string } | null>(null)
  const [applyingCandidate, setApplyingCandidate] = useState(false)
  const [saveLabel, setSaveLabel] = useState('')
  const [generating, setGenerating] = useState(false)
  const [kptDrafting, setKptDrafting] = useState(false)
  const [genError, setGenError] = useState<string | null>(null)

  // Bundle weekly W -> Portfolio article
  const [selectedWDates, setSelectedWDates] = useState<Record<string, boolean>>({})
  const [bundleCategory, setBundleCategory] = useState<'dev' | 'study' | 'memo'>('dev')
  const [bundling, setBundling] = useState(false)
  const [bundledArticle, setBundledArticle] = useState<BundleArticleResponse | null>(null)

  const [query, setQuery] = useState('')
  const [searchResults, setSearchResults] = useState<SearchResult[] | null>(null)
  const [searching, setSearching] = useState(false)

  const activeWeekRef = useRef(weekKey)
  const weekGenRef = useRef(0)
  const kptFieldVerRef = useRef({ keep_md: 0, problem_md: 0, try_md: 0 })
  const kptValRef = useRef({ keep_md: '', problem_md: '', try_md: '' })
  const timerRef = useRef<number | null>(null)
  const pendingKpt = useRef<Partial<{ keep_md: string; problem_md: string; try_md: string }>>({})
  const inflightFlush = useRef<Promise<void>>(Promise.resolve())

  const loadWeek = useCallback(async () => {
    const targetWeek = weekKey
    const gen = ++weekGenRef.current
    activeWeekRef.current = targetWeek
    setWeek(null)
    setKptDrafting(false)
    setApplyingCandidate(false)
    setGenerating(false)
    setBundling(false)
    const w = await api.getWeek(targetWeek)
    if (weekGenRef.current !== gen || activeWeekRef.current !== targetWeek) return
    setWeek(w)
    setKeepMd(w.review.keep_md)
    setProblemMd(w.review.problem_md)
    setTryMd(w.review.try_md)
    kptValRef.current = { keep_md: w.review.keep_md, problem_md: w.review.problem_md, try_md: w.review.try_md }
    setAiFeedbackMd(w.review.ai_feedback_md)
    setBalanceNote('')
    setKptDraftCandidate(null)
    setBundledArticle(null)
    const defaults: Record<string, boolean> = {}
    for (const day of w.daily_highlights) {
      if (day.entry.ywt_w.trim()) defaults[day.date] = true
    }
    setSelectedWDates(defaults)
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
    if (patch.keep_md !== undefined) {
      kptFieldVerRef.current.keep_md += 1
      kptValRef.current.keep_md = patch.keep_md
    }
    if (patch.problem_md !== undefined) {
      kptFieldVerRef.current.problem_md += 1
      kptValRef.current.problem_md = patch.problem_md
    }
    if (patch.try_md !== undefined) {
      kptFieldVerRef.current.try_md += 1
      kptValRef.current.try_md = patch.try_md
    }
    pendingKpt.current = { ...pendingKpt.current, ...patch }
    if (timerRef.current) window.clearTimeout(timerRef.current)
    timerRef.current = window.setTimeout(() => {
      flushKpt()
    }, 650)
  }

  const enqueueKptSave = async (
    targetWeek: string,
    patch: Partial<{ keep_md: string; problem_md: string; try_md: string }>,
  ) => {
    let failed: Error | null = null
    const run = async () => {
      try {
        await api.saveWeeklyReview(targetWeek, patch)
      } catch (err) {
        failed = err as Error
      }
    }
    inflightFlush.current = inflightFlush.current.then(run)
    await inflightFlush.current
    if (failed) throw failed
  }

  const handleGenerateKptDraft = async () => {
    if (kptDrafting || !week || week.week_key !== weekKey) return
    const targetWeek = weekKey
    const gen = weekGenRef.current
    const startVers = { ...kptFieldVerRef.current }
    setKptDrafting(true)
    setGenError(null)
    try {
      await flushKpt()
      if (weekGenRef.current !== gen || activeWeekRef.current !== targetWeek) return
      const res = await api.generateWeeklyKptDraft(targetWeek)
      if (weekGenRef.current !== gen || activeWeekRef.current !== targetWeek) return
      setBalanceNote(res.balance_note)

      const editedAny =
        kptFieldVerRef.current.keep_md !== startVers.keep_md ||
        kptFieldVerRef.current.problem_md !== startVers.problem_md ||
        kptFieldVerRef.current.try_md !== startVers.try_md
      if (editedAny) {
        setKptDraftCandidate({ keep_md: res.keep_md, problem_md: res.problem_md, try_md: res.try_md })
        return
      }

      const merge = (cur: string, next: string) => {
        if (!next) return cur
        if (!cur.trim()) return next
        return `${cur.trim()}\n\n${next}`
      }
      const patch: Partial<{ keep_md: string; problem_md: string; try_md: string }> = {}
      if (res.keep_md) patch.keep_md = merge(kptValRef.current.keep_md, res.keep_md)
      if (res.problem_md) patch.problem_md = merge(kptValRef.current.problem_md, res.problem_md)
      if (res.try_md) patch.try_md = merge(kptValRef.current.try_md, res.try_md)
      if (Object.keys(patch).length > 0) {
        await enqueueKptSave(targetWeek, patch)
        if (weekGenRef.current !== gen || activeWeekRef.current !== targetWeek) return
        if (patch.keep_md !== undefined && kptFieldVerRef.current.keep_md === startVers.keep_md) {
          setKeepMd(patch.keep_md)
          kptValRef.current.keep_md = patch.keep_md
          kptFieldVerRef.current.keep_md += 1
        }
        if (patch.problem_md !== undefined && kptFieldVerRef.current.problem_md === startVers.problem_md) {
          setProblemMd(patch.problem_md)
          kptValRef.current.problem_md = patch.problem_md
          kptFieldVerRef.current.problem_md += 1
        }
        if (patch.try_md !== undefined && kptFieldVerRef.current.try_md === startVers.try_md) {
          setTryMd(patch.try_md)
          kptValRef.current.try_md = patch.try_md
          kptFieldVerRef.current.try_md += 1
        }
        setSaveLabel('保存済み')
      }
    } catch (err) {
      if (weekGenRef.current === gen && activeWeekRef.current === targetWeek) {
        setGenError((err as Error).message || 'KPT 下書きの生成に失敗しました')
      }
    } finally {
      if (weekGenRef.current === gen && activeWeekRef.current === targetWeek) setKptDrafting(false)
    }
  }

  const handleGenerateFeedback = async () => {
    if (generating) return
    const targetWeek = weekKey
    const gen = weekGenRef.current
    setGenerating(true)
    setGenError(null)
    try {
      await flushKpt()
      if (weekGenRef.current !== gen || activeWeekRef.current !== targetWeek) return
      const res = await api.generateWeeklyFeedback(targetWeek)
      if (weekGenRef.current === gen && activeWeekRef.current === targetWeek) setAiFeedbackMd(res.ai_feedback_md)
    } catch (err) {
      if (weekGenRef.current === gen && activeWeekRef.current === targetWeek) {
        setGenError((err as Error).message || 'フィードバックの生成に失敗しました')
      }
    } finally {
      if (weekGenRef.current === gen && activeWeekRef.current === targetWeek) setGenerating(false)
    }
  }

  const handleBundleArticle = async () => {
    if (!week || week.week_key !== weekKey || bundling) return
    const targetWeek = weekKey
    const gen = weekGenRef.current
    const items = week.daily_highlights
      .filter((day) => selectedWDates[day.date] && day.entry.ywt_w.trim())
      .map((day) => `[${day.date}]\n${day.entry.ywt_w.trim()}`)
    if (items.length === 0) return
    setBundling(true)
    setGenError(null)
    try {
      const res = await api.bundleWeeklyArticle(targetWeek, items, bundleCategory)
      if (weekGenRef.current === gen && activeWeekRef.current === targetWeek) setBundledArticle(res)
    } catch (err) {
      if (weekGenRef.current === gen && activeWeekRef.current === targetWeek) {
        setGenError((err as Error).message || '記事ドラフトの生成に失敗しました')
      }
    } finally {
      if (weekGenRef.current === gen && activeWeekRef.current === targetWeek) setBundling(false)
    }
  }

  const openInPortfolio = (art: BundleArticleResponse) => {
    const params = new URLSearchParams({
      title: art.title,
      category: art.category,
      summary: art.summary,
      body: art.body_md,
    })
    window.open(`${defaultPortfolioOrigin()}/admin#draft?${params.toString()}`, '_blank', 'noopener')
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

  const wDays = week ? week.daily_highlights.filter((d) => d.entry.ywt_w.trim()) : []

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
            <div className="text-xs text-muted">記録日数</div>
            <div className="mt-1 text-xl font-semibold">
              {week.stats.written_days} <span className="text-xs font-normal text-muted">/ 7日</span>
            </div>
          </div>
          <div className="rounded-2xl border border-border bg-surface p-4">
            <div className="text-xs text-muted">MIT 達成</div>
            <div className="mt-1 text-xl font-semibold">
              {week.stats.mit_done} <span className="text-xs font-normal text-muted">/ {week.stats.mit_total}</span>
            </div>
          </div>
          <div className="rounded-2xl border border-border bg-surface p-4">
            <div className="text-xs text-muted">開発 / 院試</div>
            <div className="mt-1 text-base font-semibold">
              {week.stats.dev_done}/{week.stats.dev_total}
              <span className="mx-1 text-xs font-normal text-muted">・</span>
              {week.stats.inshi_done}/{week.stats.inshi_total}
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
        {/* Left: KPT Reflection + AI Weekly Feedback + Bundle W to Portfolio */}
        <div className="space-y-5">
          <section className="space-y-4 rounded-2xl border border-border bg-surface p-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-base font-semibold">週次反省（KPT）</h2>
              {aiConfigured && (
                <button
                  type="button"
                  disabled={kptDrafting}
                  onClick={handleGenerateKptDraft}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-border bg-bg px-3 py-1.5 text-xs font-medium text-fg hover:bg-raised disabled:opacity-40"
                >
                  {kptDrafting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Wand2 className="h-3.5 w-3.5 text-accent" />}
                  <span>YWT から KPT 下書き生成</span>
                </button>
              )}
            </div>
            {balanceNote && (
              <div className="break-words [overflow-wrap:anywhere] rounded-xl border border-accent/30 bg-bg px-3.5 py-2.5 text-xs text-fg">
                <strong className="text-accent">開発×院試バランス：</strong> {balanceNote}
              </div>
            )}
            {kptDraftCandidate && (
              <div className="space-y-2 rounded-xl border border-accent/40 bg-bg p-3 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-semibold text-accent">生成中に編集があったため候補として保持しました</span>
                  <div className="flex gap-2">
                    <button
                      type="button"
                      onClick={() => setKptDraftCandidate(null)}
                      className="rounded border border-border px-2 py-0.5 text-muted hover:text-fg"
                    >
                      破棄
                    </button>
                    <button
                      type="button"
                      disabled={applyingCandidate}
                      onClick={async () => {
                        if (applyingCandidate) return
                        const targetWeek = weekKey
                        const gen = weekGenRef.current
                        const startVers = { ...kptFieldVerRef.current }
                        setApplyingCandidate(true)
                        setGenError(null)
                        try {
                          await flushKpt()
                          if (weekGenRef.current !== gen || activeWeekRef.current !== targetWeek) return
                          const patch: Partial<{ keep_md: string; problem_md: string; try_md: string }> = {}
                          if (kptDraftCandidate.keep_md && kptFieldVerRef.current.keep_md === startVers.keep_md) {
                            patch.keep_md = kptValRef.current.keep_md.trim()
                              ? `${kptValRef.current.keep_md.trim()}\n\n${kptDraftCandidate.keep_md}`
                              : kptDraftCandidate.keep_md
                          }
                          if (kptDraftCandidate.problem_md && kptFieldVerRef.current.problem_md === startVers.problem_md) {
                            patch.problem_md = kptValRef.current.problem_md.trim()
                              ? `${kptValRef.current.problem_md.trim()}\n\n${kptDraftCandidate.problem_md}`
                              : kptDraftCandidate.problem_md
                          }
                          if (kptDraftCandidate.try_md && kptFieldVerRef.current.try_md === startVers.try_md) {
                            patch.try_md = kptValRef.current.try_md.trim()
                              ? `${kptValRef.current.try_md.trim()}\n\n${kptDraftCandidate.try_md}`
                              : kptDraftCandidate.try_md
                          }
                          if (Object.keys(patch).length === 0) {
                            setGenError('入力中に変更がありました。もう一度「末尾へ追記」を押してください。')
                            return
                          }
                          await enqueueKptSave(targetWeek, patch)
                          if (weekGenRef.current !== gen || activeWeekRef.current !== targetWeek) return
                          if (patch.keep_md !== undefined && kptFieldVerRef.current.keep_md === startVers.keep_md) {
                            setKeepMd(patch.keep_md)
                            kptValRef.current.keep_md = patch.keep_md
                            kptFieldVerRef.current.keep_md += 1
                          }
                          if (patch.problem_md !== undefined && kptFieldVerRef.current.problem_md === startVers.problem_md) {
                            setProblemMd(patch.problem_md)
                            kptValRef.current.problem_md = patch.problem_md
                            kptFieldVerRef.current.problem_md += 1
                          }
                          if (patch.try_md !== undefined && kptFieldVerRef.current.try_md === startVers.try_md) {
                            setTryMd(patch.try_md)
                            kptValRef.current.try_md = patch.try_md
                            kptFieldVerRef.current.try_md += 1
                          }
                          setKptDraftCandidate(null)
                          setSaveLabel('保存済み')
                        } catch (err) {
                          if (weekGenRef.current === gen && activeWeekRef.current === targetWeek) {
                            setGenError((err as Error).message || 'KPT 候補の反映に失敗しました')
                          }
                        } finally {
                          if (weekGenRef.current === gen && activeWeekRef.current === targetWeek) {
                            setApplyingCandidate(false)
                          }
                        }
                      }}
                      className="rounded bg-accent px-2.5 py-0.5 font-medium text-accent-fg disabled:opacity-40"
                    >
                      末尾へ追記
                    </button>
                  </div>
                </div>
              </div>
            )}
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

          {/* Bundle Weekly W -> Portfolio Article */}
          <section className="space-y-3 rounded-2xl border border-border bg-surface p-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <FileText className="h-4 w-4 text-accent" />
                <h2 className="text-base font-semibold">今週の学び（W）を束ねて Portfolio 記事化</h2>
              </div>
              {aiConfigured && wDays.length > 0 && (
                <div className="flex items-center gap-2">
                  <select
                    aria-label="記事カテゴリ"
                    value={bundleCategory}
                    onChange={(e) => setBundleCategory(e.target.value as 'dev' | 'study' | 'memo')}
                    className="rounded-lg border border-border bg-bg px-2 py-1 text-xs text-fg"
                  >
                    <option value="dev">dev</option>
                    <option value="study">study</option>
                    <option value="memo">memo</option>
                  </select>
                  <button
                    type="button"
                    disabled={bundling || !wDays.some((d) => selectedWDates[d.date])}
                    onClick={handleBundleArticle}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-accent px-3 py-1.5 text-xs font-medium text-accent-fg hover:opacity-90 disabled:opacity-40"
                  >
                    {bundling ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}
                    <span>記事ドラフト生成</span>
                  </button>
                </div>
              )}
            </div>
            {wDays.length === 0 ? (
              <p className="text-xs text-muted">今週の YWT「W（わかったこと）」が記録されると、ここから束ねて記事化できます。</p>
            ) : (
              <div className="space-y-1.5">
                {wDays.map((day) => (
                  <label
                    key={day.date}
                    className="flex cursor-pointer items-start gap-2.5 rounded-xl border border-border bg-bg p-3 text-xs"
                  >
                    <input
                      type="checkbox"
                      checked={Boolean(selectedWDates[day.date])}
                      onChange={(e) => setSelectedWDates((prev) => ({ ...prev, [day.date]: e.target.checked }))}
                      className="mt-0.5 h-4 w-4 rounded border-border"
                    />
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <span className="font-mono font-semibold text-fg">{day.date}</span>
                      <p className="whitespace-pre-wrap break-words [overflow-wrap:anywhere] text-muted">{day.entry.ywt_w}</p>
                    </div>
                  </label>
                ))}
              </div>
            )}
            {bundledArticle && (
              <div className="space-y-2.5 rounded-xl border border-accent/30 bg-bg p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="min-w-0 flex-1 break-words [overflow-wrap:anywhere] text-sm font-semibold text-fg">
                    {bundledArticle.title}
                  </div>
                  <button
                    type="button"
                    onClick={() => openInPortfolio(bundledArticle)}
                    className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-accent px-3 py-1.5 text-xs font-medium text-accent-fg"
                  >
                    <ExternalLink className="h-3.5 w-3.5" />
                    <span>Portfolio 管理へ送る</span>
                  </button>
                </div>
                {bundledArticle.summary && (
                  <p className="break-words [overflow-wrap:anywhere] text-xs text-muted">{bundledArticle.summary}</p>
                )}
                <Markdown content={bundledArticle.body_md} className="text-sm" />
              </div>
            )}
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
                placeholder="書き出し・YWT・MIT・予定を検索…"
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
                    </div>
                    {day.entry.ywt_w && (
                      <p className="mt-1.5 line-clamp-2 text-xs text-fg">W: {day.entry.ywt_w}</p>
                    )}
                    {day.entry.ywt_y && (
                      <p className="mt-1 line-clamp-2 text-xs text-muted">Y: {day.entry.ywt_y}</p>
                    )}
                    {!day.entry.ywt_w && !day.entry.ywt_y && day.entry.brain_dump_md && (
                      <p className="mt-1 line-clamp-2 text-xs text-muted">{day.entry.brain_dump_md}</p>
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
