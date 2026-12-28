import { OmniLink } from './OmniLink'
import { useCallback, useEffect, useRef, useState } from 'react'
import {
  ArrowRight,
  BookOpen,
  Calendar,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Circle,
  Clock,
  Eye,
  MessageSquare,
  PenLine,
  Plus,
  RefreshCw,
  Send,
  Sparkles,
  Trash2,
} from 'lucide-react'
import { api, type DayPayload, type MemoKind, type PromptCard, type TaskCategory } from '../api'
import { addDays, formatJapaneseDate, formatTimeMs, todayISO } from '../dates'
import { ChatPanel } from './ChatPanel'
import { Markdown } from './Markdown'
import { MiniCalendar } from './MiniCalendar'

const MOODS = [
  { value: 1, label: '1', hint: 'つらい' },
  { value: 2, label: '2', hint: 'やや低調' },
  { value: 3, label: '3', hint: 'ふつう' },
  { value: 4, label: '4', hint: 'よい' },
  { value: 5, label: '5', hint: '最高' },
]

const SLOT_META: Record<PromptCard['slot'], { badge: string; tone: string }> = {
  morning: { badge: '朝の質問', tone: 'text-warn bg-warn/10' },
  evening: { badge: '夜の振り返り', tone: 'text-accent bg-accent/10' },
  random: { badge: '今日のひと問い', tone: 'text-fg bg-raised' },
}

const TASK_CATEGORY_META: Record<TaskCategory, { label: string; tone: string }> = {
  dev: { label: '開発', tone: 'bg-accent/15 text-accent' },
  inshi: { label: '院試', tone: 'bg-warn/15 text-warn' },
  life: { label: '生活', tone: 'bg-raised text-muted' },
}

const MEMO_KIND_META: Record<MemoKind, { label: string }> = {
  note: { label: 'メモ' },
  idea: { label: 'プロダクト案' },
  poll: { label: 'SNS・アンケート' },
}

export function TodayView({
  date,
  onDateChange,
  aiConfigured,
  onGoToPlan,
}: {
  date: string
  onDateChange: (date: string) => void
  aiConfigured: boolean
  onGoToPlan: () => void
}) {
  const [data, setData] = useState<DayPayload | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [calendarOpen, setCalendarOpen] = useState(false)
  const [rightMode, setRightMode] = useState<'planner' | 'chat'>('planner')
  const [mobileChatOpen, setMobileChatOpen] = useState(false)

  // Local editable state with debounced autosave
  const [bodyMd, setBodyMd] = useState('')
  const [previewDiary, setPreviewDiary] = useState(false)
  const [answers, setAnswers] = useState<Record<number, string>>({})
  const [saveState, setSaveState] = useState<'idle' | 'saving' | 'saved'>('idle')

  // Quick forms
  const [memoInput, setMemoInput] = useState('')
  const [memoKind, setMemoKind] = useState<MemoKind>('note')
  const [taskInput, setTaskInput] = useState('')
  const [taskCategory, setTaskCategory] = useState<TaskCategory>('dev')
  const [taskFilter, setTaskFilter] = useState<TaskCategory | 'all'>('all')
  const [eventTitle, setEventTitle] = useState('')
  const [eventStart, setEventStart] = useState('')
  const [eventEnd, setEventEnd] = useState('')
  const [eventFormOpen, setEventFormOpen] = useState(false)

  const bodyTimer = useRef<number | null>(null)
  const promptTimers = useRef<Record<number, number>>({})

  const loadDay = useCallback(async (targetDate: string) => {
    setLoading(true)
    setError(null)
    try {
      const payload = await api.getDay(targetDate)
      setData(payload)
      setBodyMd(payload.entry.body_md)
      const map: Record<number, string> = {}
      for (const p of payload.prompts) {
        if (p.prompt_id !== null) map[p.prompt_id] = p.answer
      }
      setAnswers(map)
      setSaveState('idle')
    } catch (err) {
      setError((err as Error).message || '読み込みに失敗しました')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    loadDay(date)
    return () => {
      if (bodyTimer.current) window.clearTimeout(bodyTimer.current)
      Object.values(promptTimers.current).forEach((t) => window.clearTimeout(t))
    }
  }, [date, loadDay])

  const persistEntry = useCallback(
    async (patch: Parameters<typeof api.saveEntry>[1]) => {
      setSaveState('saving')
      try {
        const updated = await api.saveEntry(date, patch)
        setData((prev) => (prev ? { ...prev, entry: updated } : prev))
        setSaveState('saved')
      } catch {
        setSaveState('idle')
      }
    },
    [date],
  )

  const handleBodyChange = (value: string) => {
    setBodyMd(value)
    if (bodyTimer.current) window.clearTimeout(bodyTimer.current)
    bodyTimer.current = window.setTimeout(() => {
      persistEntry({ body_md: value })
    }, 650)
  }

  const handlePromptChange = (promptId: number, value: string) => {
    setAnswers((prev) => ({ ...prev, [promptId]: value }))
    if (promptTimers.current[promptId]) window.clearTimeout(promptTimers.current[promptId])
    promptTimers.current[promptId] = window.setTimeout(async () => {
      setSaveState('saving')
      try {
        await api.savePromptAnswer(date, promptId, value)
        setSaveState('saved')
      } catch {
        setSaveState('idle')
      }
    }, 650)
  }

  const handleShuffle = async (currentPromptId: number | null) => {
    const res = await api.shufflePrompt(date, currentPromptId)
    setData((prev) => (prev ? { ...prev, prompts: res.prompts } : prev))
    setAnswers((prev) => {
      const next = { ...prev }
      for (const p of res.prompts) {
        if (p.prompt_id !== null && !(p.prompt_id in next)) next[p.prompt_id] = p.answer
      }
      return next
    })
  }

  const handleAddMemo = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!memoInput.trim()) return
    const memo = await api.addMemo(date, memoInput.trim(), memoKind)
    setData((prev) => (prev ? { ...prev, memos: [...prev.memos, memo] } : prev))
    setMemoInput('')
  }

  const handleDeleteMemo = async (id: number) => {
    await api.deleteMemo(id)
    setData((prev) => (prev ? { ...prev, memos: prev.memos.filter((m) => m.id !== id) } : prev))
  }

  const handleAddTask = async (e?: React.FormEvent, titleOverride?: string) => {
    e?.preventDefault()
    const title = (titleOverride ?? taskInput).trim()
    if (!title) return
    const task = await api.createTask({ title, category: taskCategory, scheduled_date: date })
    setData((prev) => (prev ? { ...prev, tasks: [...prev.tasks, task] } : prev))
    if (!titleOverride) setTaskInput('')
  }

  const handleToggleTask = async (id: number, currentStatus: 'todo' | 'done') => {
    const nextStatus = currentStatus === 'done' ? 'todo' : 'done'
    const updated = await api.updateTask(id, { status: nextStatus })
    setData((prev) =>
      prev ? { ...prev, tasks: prev.tasks.map((t) => (t.id === id ? updated : t)) } : prev,
    )
  }

  const handleDeleteTask = async (id: number) => {
    await api.deleteTask(id)
    setData((prev) => (prev ? { ...prev, tasks: prev.tasks.filter((t) => t.id !== id) } : prev))
  }

  const handleCarryOver = async () => {
    const res = await api.carryOverTasks(date)
    if (res.moved > 0) loadDay(date)
  }

  const handleAddEvent = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!eventTitle.trim()) return
    const created = await api.createEvent({
      entry_date: date,
      title: eventTitle.trim(),
      start_time: eventStart || null,
      end_time: eventEnd || null,
      all_day: !eventStart && !eventEnd,
    })
    setData((prev) =>
      prev
        ? {
            ...prev,
            events: [...prev.events, created].sort((a, b) =>
              (a.start_time ?? '00:00').localeCompare(b.start_time ?? '00:00'),
            ),
          }
        : prev,
    )
    setEventTitle('')
    setEventStart('')
    setEventEnd('')
    setEventFormOpen(false)
  }

  const handleDeleteEvent = async (id: number) => {
    await api.deleteEvent(id)
    setData((prev) => (prev ? { ...prev, events: prev.events.filter((ev) => ev.id !== id) } : prev))
  }

  const { main: dateLabel, weekday } = formatJapaneseDate(date)
  const isToday = date === todayISO()

  return (
    <div className="mx-auto max-w-6xl space-y-4">
      {/* Date Navigation Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="relative flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => onDateChange(addDays(date, -1))}
            className="rounded-xl border border-border bg-surface p-2 text-muted hover:bg-raised hover:text-fg"
            aria-label="前の日"
          >
            <ChevronLeft className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={() => setCalendarOpen((v) => !v)}
            className="inline-flex items-center gap-2 rounded-xl border border-border bg-surface px-3.5 py-2 text-sm font-semibold hover:bg-raised"
          >
            <Calendar className="h-4 w-4 text-accent" />
            <span>
              {dateLabel}（{weekday}）
            </span>
          </button>
          <button
            type="button"
            onClick={() => onDateChange(addDays(date, 1))}
            className="rounded-xl border border-border bg-surface p-2 text-muted hover:bg-raised hover:text-fg"
            aria-label="次の日"
          >
            <ChevronRight className="h-4 w-4" />
          </button>
          {!isToday && (
            <button
              type="button"
              onClick={() => onDateChange(todayISO())}
              className="ml-1 rounded-xl border border-accent/40 bg-accent/10 px-3 py-2 text-xs font-medium text-accent hover:bg-accent/15"
            >
              今日へ
            </button>
          )}
          {calendarOpen && (
            <div className="absolute top-12 left-0 z-30">
              <MiniCalendar
                selectedDate={date}
                onSelect={(d) => {
                  onDateChange(d)
                  setCalendarOpen(false)
                }}
              />
            </div>
          )}
        </div>

        <div className="flex items-center gap-2">
          <span className="text-xs text-muted">
            {saveState === 'saving' ? '保存中…' : saveState === 'saved' ? '保存済み' : ''}
          </span>
          <button
            type="button"
            onClick={() => setMobileChatOpen(true)}
            className="inline-flex items-center gap-1.5 rounded-xl border border-border bg-surface px-3.5 py-2 text-xs font-medium text-fg transition hover:bg-raised min-[1220px]:hidden"
          >
            <Sparkles className="h-3.5 w-3.5 text-accent" />
            <span>AI 壁打ち</span>
          </button>
        </div>
      </div>

      {error && (
        <div className="rounded-xl border border-danger/40 bg-danger/10 p-3 text-sm text-danger">{error}</div>
      )}

      {loading && !data ? (
        <div className="rounded-2xl border border-border bg-surface p-8 text-center text-sm text-muted">
          読み込み中…
        </div>
      ) : data ? (
        <div className="grid gap-5 min-[1220px]:grid-cols-[minmax(0,1fr)_360px]">
          {/* Left Main Column: Check-in, Daily Questions, Free Diary, Quick Memos */}
          <div className="space-y-5">
            {/* Mood & Energy Check-in */}
            <section className="rounded-2xl border border-border bg-surface p-4">
              <div className="flex flex-wrap items-center justify-between gap-4">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-xs font-medium text-muted">気分</span>
                  <div className="flex gap-1">
                    {MOODS.map((m) => (
                      <button
                        key={`mood-${m.value}`}
                        type="button"
                        title={m.hint}
                        onClick={() =>
                          persistEntry({ mood: data.entry.mood === m.value ? null : m.value })
                        }
                        className={`h-8 w-8 rounded-lg text-xs font-semibold transition ${
                          data.entry.mood === m.value
                            ? 'bg-accent text-accent-fg'
                            : 'border border-border bg-bg text-muted hover:bg-raised hover:text-fg'
                        }`}
                      >
                        {m.label}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-xs font-medium text-muted">エネルギー</span>
                  <div className="flex gap-1">
                    {MOODS.map((m) => (
                      <button
                        key={`energy-${m.value}`}
                        type="button"
                        onClick={() =>
                          persistEntry({ energy: data.entry.energy === m.value ? null : m.value })
                        }
                        className={`h-8 w-8 rounded-lg text-xs font-semibold transition ${
                          data.entry.energy === m.value
                            ? 'bg-accent text-accent-fg'
                            : 'border border-border bg-bg text-muted hover:bg-raised hover:text-fg'
                        }`}
                      >
                        {m.label}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            </section>

            {/* Guided Daily Prompts */}
            <section className="space-y-3 rounded-2xl border border-border bg-surface p-4 sm:p-5">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <BookOpen className="h-4 w-4 text-accent" />
                  <h2 className="text-sm font-semibold">毎日の質問</h2>
                </div>
                <span className="text-xs text-muted">1問だけでも書けば今日の日記になります</span>
              </div>
              <div className="space-y-3">
                {data.prompts.map((card, idx) => {
                  const meta = SLOT_META[card.slot]
                  const value = card.prompt_id !== null ? (answers[card.prompt_id] ?? card.answer) : card.answer
                  return (
                    <div key={card.prompt_id ?? `hist-${idx}`} className="rounded-xl border border-border bg-bg p-3.5">
                      <div className="mb-2 flex items-start justify-between gap-2">
                        <div className="space-y-1">
                          <span className={`inline-block rounded-md px-2 py-0.5 text-[11px] font-medium ${meta.tone}`}>
                            {meta.badge}
                          </span>
                          <p className="text-sm font-medium text-fg">{card.question}</p>
                        </div>
                        {card.slot === 'random' && !value.trim() && (
                          <button
                            type="button"
                            onClick={() => handleShuffle(card.prompt_id)}
                            className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-border bg-surface px-2 py-1 text-[11px] text-muted hover:bg-raised hover:text-fg"
                            title="別の質問に変える"
                          >
                            <RefreshCw className="h-3 w-3" />
                            <span>別の質問</span>
                          </button>
                        )}
                      </div>
                      {card.prompt_id !== null ? (
                        <textarea
                          value={value}
                          onChange={(e) => handlePromptChange(card.prompt_id!, e.target.value)}
                          onBlur={() => api.savePromptAnswer(date, card.prompt_id!, value).catch(() => {})}
                          rows={2}
                          placeholder="ひとことでもOK…"
                          className="w-full resize-y rounded-lg border border-border/80 bg-surface px-3 py-2 text-sm text-fg placeholder:text-muted focus:border-accent focus:outline-none"
                        />
                      ) : (
                        <p className="whitespace-pre-wrap text-sm text-fg">{value}</p>
                      )}
                    </div>
                  )
                })}
              </div>
            </section>

            {/* Free-form Diary (Markdown) */}
            <section className="space-y-3 rounded-2xl border border-border bg-surface p-4 sm:p-5">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <PenLine className="h-4 w-4 text-accent" />
                  <h2 className="text-sm font-semibold">自由入力（日記・思考メモ）</h2>
                </div>
                <button
                  type="button"
                  onClick={() => setPreviewDiary((v) => !v)}
                  className="inline-flex items-center gap-1 rounded-lg border border-border bg-bg px-2.5 py-1 text-xs text-muted hover:bg-raised hover:text-fg"
                >
                  {previewDiary ? <PenLine className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                  <span>{previewDiary ? '編集へ' : 'プレビュー'}</span>
                </button>
              </div>
              {previewDiary ? (
                <div className="min-h-[160px] rounded-xl border border-border bg-bg p-4">
                  {bodyMd.trim() ? (
                    <Markdown content={bodyMd} />
                  ) : (
                    <p className="text-sm text-muted">まだ自由記述がありません。</p>
                  )}
                </div>
              ) : (
                <textarea
                  value={bodyMd}
                  onChange={(e) => handleBodyChange(e.target.value)}
                  onBlur={() => persistEntry({ body_md: bodyMd })}
                  rows={7}
                  placeholder="自由に書いてください（Markdown対応：# 見出し、- 箇条書き など）"
                  className="w-full resize-y rounded-xl border border-border bg-bg p-3.5 text-sm leading-relaxed text-fg placeholder:text-muted focus:border-accent focus:outline-none"
                />
              )}

              {data.entry.ai_summary && (
                <div className="rounded-xl border border-accent/30 bg-accent/5 p-3.5">
                  <div className="mb-1.5 flex items-center gap-1.5 text-xs font-semibold text-accent">
                    <Sparkles className="h-3.5 w-3.5" />
                    <span>AI まとめ</span>
                  </div>
                  <Markdown content={data.entry.ai_summary} />
                </div>
              )}
            </section>

            {/* Quick Memos (Memos-style stream) */}
            <section className="space-y-3 rounded-2xl border border-border bg-surface p-4 sm:p-5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <MessageSquare className="h-4 w-4 text-accent" />
                  <h2 className="text-sm font-semibold">ひとことメモ</h2>
                </div>
                <div className="flex gap-1" role="group" aria-label="メモの種別">
                  {(['note', 'idea', 'poll'] as MemoKind[]).map((k) => (
                    <button
                      key={k}
                      type="button"
                      onClick={() => setMemoKind(k)}
                      className={`rounded-md px-2 py-0.5 text-[11px] font-medium ${
                        memoKind === k ? 'bg-accent text-accent-fg' : 'bg-bg text-muted hover:text-fg'
                      }`}
                    >
                      {MEMO_KIND_META[k].label}
                    </button>
                  ))}
                </div>
              </div>
              <form onSubmit={handleAddMemo} className="flex gap-2">
                <input
                  value={memoInput}
                  onChange={(e) => setMemoInput(e.target.value)}
                  placeholder="日中の気づきやSNS・プロダクト案をサッと記録…"
                  className="flex-1 rounded-xl border border-border bg-bg px-3.5 py-2 text-sm text-fg placeholder:text-muted focus:border-accent focus:outline-none"
                />
                <button
                  type="submit"
                  disabled={!memoInput.trim()}
                  className="inline-flex items-center gap-1 rounded-xl bg-accent px-3.5 py-2 text-xs font-medium text-accent-fg hover:opacity-90 disabled:opacity-40"
                >
                  <Send className="h-3.5 w-3.5" />
                  <span>記録</span>
                </button>
              </form>
              {data.memos.length > 0 && (
                <div className="space-y-2">
                  {data.memos.map((memo) => (
                    <div
                      key={memo.id}
                      className="group flex items-start justify-between gap-3 rounded-xl border border-border bg-bg px-3.5 py-2.5 text-sm"
                    >
                      <div className="space-y-0.5">
                        <div className="flex items-center gap-1.5">
                          <span className="font-mono text-[11px] text-muted">{formatTimeMs(memo.created_at)}</span>
                          {memo.kind && memo.kind !== 'note' && (
                            <span className="rounded bg-raised px-1.5 py-0.5 text-[10px] font-medium text-accent">
                              {MEMO_KIND_META[memo.kind]?.label ?? memo.kind}
                            </span>
                          )}
                        </div>
                        <p className="whitespace-pre-wrap text-fg">{memo.content}</p>
                      </div>
                      <button
                        type="button"
                        onClick={() => handleDeleteMemo(memo.id)}
                        className="rounded p-1 text-muted opacity-60 hover:bg-raised hover:text-danger group-hover:opacity-100"
                        aria-label="メモを削除"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </section>
          </div>

          {/* Right Column: Schedule & ToDo OR Wall-Bouncing Chat */}
          <div className="space-y-4">
            {/* Desktop mode switcher */}
            <div className="hidden rounded-xl border border-border bg-surface p-1 min-[1220px]:grid min-[1220px]:grid-cols-2">
              <button
                type="button"
                onClick={() => setRightMode('planner')}
                className={`rounded-lg py-1.5 text-xs font-medium transition ${
                  rightMode === 'planner' ? 'bg-raised text-fg' : 'text-muted hover:text-fg'
                }`}
              >
                予定・ToDo
              </button>
              <button
                type="button"
                onClick={() => setRightMode('chat')}
                className={`inline-flex items-center justify-center gap-1 rounded-lg py-1.5 text-xs font-medium transition ${
                  rightMode === 'chat' ? 'bg-raised text-fg' : 'text-muted hover:text-fg'
                }`}
              >
                <Sparkles className="h-3.5 w-3.5 text-accent" />
                <span>AI 壁打ち</span>
              </button>
            </div>

            {rightMode === 'chat' ? (
              <div className="hidden h-[680px] min-[1220px]:sticky min-[1220px]:top-20 min-[1220px]:block">
                <ChatPanel
                  scopeType="daily"
                  scopeKey={date}
                  aiConfigured={aiConfigured}
                  onAppliedSummary={(summaryMd) =>
                    setData((prev) =>
                      prev ? { ...prev, entry: { ...prev.entry, ai_summary: summaryMd } } : prev,
                    )
                  }
                  onAddSuggestedTask={async (title) => {
                    await handleAddTask(undefined, title)
                  }}
                />
              </div>
            ) : null}

            <div className={`space-y-4 ${rightMode === 'chat' ? 'min-[1220px]:hidden' : ''}`}>
              {/* Weekly Focus Strip */}
              <div className="rounded-2xl border border-border bg-surface p-4">
                <div className="mb-1 flex items-center justify-between">
                  <span className="text-[11px] font-medium text-muted">今週の学習テーマ（{data.week_key}）</span>
                  <button
                    type="button"
                    onClick={onGoToPlan}
                    className="inline-flex items-center gap-0.5 text-[11px] font-medium text-accent hover:underline"
                  >
                    <span>計画を見る</span>
                    <ArrowRight className="h-3 w-3" />
                  </button>
                </div>
                <p className="text-sm font-medium text-fg">
                  {data.weekly_plan.focus_theme || 'まだ設定されていません'}
                </p>
                <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-raised">
                  <div
                    className="h-full rounded-full bg-accent transition-all"
                    style={{
                      width: `${Math.min(
                        100,
                        data.weekly_plan.target_minutes > 0
                          ? Math.round((data.weekly_plan.logged_minutes / data.weekly_plan.target_minutes) * 100)
                          : 0,
                      )}%`,
                    }}
                  />
                </div>
                <div className="mt-1 text-right text-[11px] text-muted">
                  {data.weekly_plan.logged_minutes} / {data.weekly_plan.target_minutes} 分
                </div>
              </div>

              {/* Today's Schedule */}
              <section className="space-y-3 rounded-2xl border border-border bg-surface p-4">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <Clock className="h-4 w-4 text-accent" />
                    <h2 className="text-sm font-semibold">今日の予定</h2>
                  </div>
                  <button
                    type="button"
                    onClick={() => setEventFormOpen((v) => !v)}
                    className="inline-flex items-center gap-1 rounded-lg border border-border bg-bg px-2 py-1 text-xs text-muted hover:bg-raised hover:text-fg"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    <span>追加</span>
                  </button>
                </div>

                {eventFormOpen && (
                  <form onSubmit={handleAddEvent} className="space-y-2 rounded-xl border border-border bg-bg p-3">
                    <input
                      value={eventTitle}
                      onChange={(e) => setEventTitle(e.target.value)}
                      placeholder="予定のタイトル"
                      className="w-full rounded-lg border border-border bg-surface px-3 py-1.5 text-sm text-fg focus:border-accent focus:outline-none"
                    />
                    <div className="flex items-center gap-2">
                      <input
                        type="time"
                        value={eventStart}
                        onChange={(e) => setEventStart(e.target.value)}
                        className="flex-1 rounded-lg border border-border bg-surface px-2 py-1.5 text-xs text-fg"
                      />
                      <span className="text-xs text-muted">〜</span>
                      <input
                        type="time"
                        value={eventEnd}
                        onChange={(e) => setEventEnd(e.target.value)}
                        className="flex-1 rounded-lg border border-border bg-surface px-2 py-1.5 text-xs text-fg"
                      />
                    </div>
                    <div className="flex justify-end gap-2">
                      <button
                        type="button"
                        onClick={() => setEventFormOpen(false)}
                        className="rounded-lg px-2.5 py-1 text-xs text-muted hover:bg-raised"
                      >
                        キャンセル
                      </button>
                      <button
                        type="submit"
                        className="rounded-lg bg-accent px-3 py-1 text-xs font-medium text-accent-fg hover:opacity-90"
                      >
                        予定を保存
                      </button>
                    </div>
                  </form>
                )}

                {data.events.length === 0 ? (
                  <p className="text-xs text-muted">予定はありません。</p>
                ) : (
                  <div className="space-y-1.5">
                    {data.events.map((ev) => (
                      <div
                        key={ev.id}
                        className="group flex items-center justify-between gap-2 rounded-xl border border-border bg-bg px-3 py-2 text-sm"
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          <span className="shrink-0 font-mono text-xs text-accent">
                            {ev.all_day
                              ? '終日'
                              : `${ev.start_time ?? ''}${ev.end_time ? `-${ev.end_time}` : ''}`}
                          </span>
                          <span className="truncate text-fg">{ev.title}</span>
                        </div>
                        <button
                          type="button"
                          onClick={() => handleDeleteEvent(ev.id)}
                          className="rounded p-1 text-muted opacity-60 hover:bg-raised hover:text-danger group-hover:opacity-100"
                          aria-label="予定を削除"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </section>

              {/* Today's ToDo */}
              <section className="space-y-3 rounded-2xl border border-border bg-surface p-4">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <Check className="h-4 w-4 text-accent" />
                    <h2 className="text-sm font-semibold">今日の ToDo</h2>
                  </div>
                  <span className="text-xs text-muted">
                    {data.tasks.filter((t) => t.status === 'done').length} / {data.tasks.length}
                  </span>
                </div>

                {data.overdue_task_count > 0 && (
                  <div className="flex items-center justify-between gap-2 rounded-xl border border-warn/40 bg-warn/10 px-3 py-2 text-xs">
                    <span className="text-warn">過去の未完了タスクが {data.overdue_task_count} 件</span>
                    <button
                      type="button"
                      onClick={handleCarryOver}
                      className="rounded-lg bg-surface px-2.5 py-1 font-medium text-fg shadow-xs hover:bg-raised"
                    >
                      今日へ繰り越す
                    </button>
                  </div>
                )}

                {/* 開発 × 院試 進捗バランス & フィルタ */}
                <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                  <div className="flex gap-1.5">
                    {(['dev', 'inshi'] as TaskCategory[]).map((cat) => {
                      const allCat = data.tasks.filter((t) => (t.category || 'dev') === cat)
                      const doneCat = allCat.filter((t) => t.status === 'done').length
                      return (
                        <span key={cat} className={`rounded-md px-2 py-0.5 font-medium ${TASK_CATEGORY_META[cat].tone}`}>
                          {TASK_CATEGORY_META[cat].label} {doneCat}/{allCat.length}
                        </span>
                      )
                    })}
                  </div>
                  <div className="flex gap-1" role="group" aria-label="タスクカテゴリ絞り込み">
                    {(['all', 'dev', 'inshi', 'life'] as const).map((cat) => (
                      <button
                        key={cat}
                        type="button"
                        onClick={() => setTaskFilter(cat)}
                        className={`rounded-md px-1.5 py-0.5 ${
                          taskFilter === cat ? 'bg-raised font-semibold text-fg' : 'text-muted hover:text-fg'
                        }`}
                      >
                        {cat === 'all' ? '全て' : TASK_CATEGORY_META[cat].label}
                      </button>
                    ))}
                  </div>
                </div>

                <form onSubmit={(e) => handleAddTask(e)} className="flex gap-1.5">
                  <select
                    aria-label="タスクカテゴリ"
                    value={taskCategory}
                    onChange={(e) => setTaskCategory(e.target.value as TaskCategory)}
                    className="rounded-xl border border-border bg-bg px-2 py-1.5 text-xs text-fg"
                  >
                    <option value="dev">開発</option>
                    <option value="inshi">院試</option>
                    <option value="life">生活</option>
                  </select>
                  <input
                    value={taskInput}
                    onChange={(e) => setTaskInput(e.target.value)}
                    placeholder="今日やることを追加…"
                    className="ir-field flex-1 rounded-xl border border-border bg-bg px-3 py-1.5 text-sm text-fg placeholder:text-muted focus:border-accent focus:outline-none"
                  />
                  <button
                    type="submit"
                    disabled={!taskInput.trim()}
                    className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-accent text-accent-fg hover:opacity-90 disabled:opacity-40"
                    aria-label="ToDoを追加"
                  >
                    <Plus className="h-4 w-4" />
                  </button>
                </form>

                {data.tasks.filter((t) => taskFilter === 'all' || (t.category || 'dev') === taskFilter).length === 0 ? (
                  <p className="text-xs text-muted">今日の ToDo はまだありません。</p>
                ) : (
                  <div className="space-y-1.5">
                    {data.tasks
                      .filter((t) => taskFilter === 'all' || (t.category || 'dev') === taskFilter)
                      .map((task) => {
                      const done = task.status === 'done'
                      const cat = task.category || 'dev'
                      return (
                        <div
                          key={task.id}
                          className="group flex items-center justify-between gap-2 rounded-xl border border-border bg-bg px-3 py-2 text-sm"
                        >
                          <button
                            type="button"
                            onClick={() => handleToggleTask(task.id, task.status)}
                            className="flex min-w-0 flex-1 items-center gap-2 text-left"
                          >
                            {done ? (
                              <CheckCircle2 className="h-4 w-4 shrink-0 text-ok" />
                            ) : (
                              <Circle className="h-4 w-4 shrink-0 text-muted" />
                            )}
                            <span className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium ${TASK_CATEGORY_META[cat].tone}`}>
                              {TASK_CATEGORY_META[cat].label}
                            </span>
                            <span className={`truncate ${done ? 'text-muted line-through' : 'text-fg'}`}>
                              {task.title}
                            </span>
                          </button>
                          <OmniLink task={task} />
                          <button
                            type="button"
                            onClick={() => handleDeleteTask(task.id)}
                            className="rounded p-1 text-muted opacity-60 hover:bg-raised hover:text-danger group-hover:opacity-100"
                            aria-label="タスクを削除"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      )
                    })}
                  </div>
                )}
              </section>
            </div>
          </div>
        </div>
      ) : null}

      {/* Mobile Wall-Bouncing Chat Sheet */}
      {mobileChatOpen && (
        <div className="fixed inset-0 z-40 flex flex-col bg-bg p-3 min-[1220px]:hidden">
          <ChatPanel
            scopeType="daily"
            scopeKey={date}
            aiConfigured={aiConfigured}
            onClose={() => setMobileChatOpen(false)}
            onAppliedSummary={(summaryMd) =>
              setData((prev) => (prev ? { ...prev, entry: { ...prev.entry, ai_summary: summaryMd } } : prev))
            }
            onAddSuggestedTask={async (title) => {
              await handleAddTask(undefined, title)
            }}
          />
        </div>
      )}
    </div>
  )
}
