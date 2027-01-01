import { defaultStudyOrigin, OmniLink } from './OmniLink'
import { useCallback, useEffect, useRef, useState } from 'react'
import {
  BookMarked,
  CalendarPlus,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Circle,
  ExternalLink,
  GraduationCap,
  Inbox,
  Plus,
  Target,
  Trash2,
} from 'lucide-react'
import { api, type Goal, type StudySummary, type Task, type TaskCategory, type WeekPayload } from '../api'
import { shiftWeekKey, todayISO } from '../dates'

const HORIZON_LABEL: Record<Goal['horizon'], string> = {
  year: '年間',
  quarter: '四半期',
  month: '月間',
}

const CAT_META: Record<TaskCategory, { label: string; tone: string }> = {
  dev: { label: '開発', tone: 'bg-accent/15 text-accent' },
  inshi: { label: '院試', tone: 'bg-warn/15 text-warn' },
  life: { label: '生活', tone: 'bg-raised text-muted' },
}

export function PlanView({
  weekKey,
  onWeekChange,
  onJumpToDate,
}: {
  weekKey: string
  onWeekChange: (wk: string) => void
  onJumpToDate: (date: string) => void
}) {
  const [week, setWeek] = useState<WeekPayload | null>(null)
  const [goals, setGoals] = useState<Goal[]>([])
  const [inboxTasks, setInboxTasks] = useState<Task[]>([])
  const [studySummary, setStudySummary] = useState<StudySummary | null>(null)
  const [saveLabel, setSaveLabel] = useState('')
  const [planError, setPlanError] = useState<string | null>(null)

  // Editable weekly plan fields
  const [focusTheme, setFocusTheme] = useState('')
  const [studyPlanMd, setStudyPlanMd] = useState('')
  const [targetMinutes, setTargetMinutes] = useState(300)
  const [loggedMinutes, setLoggedMinutes] = useState(0)

  // Quick add forms
  const [weekTaskTitle, setWeekTaskTitle] = useState('')
  const [weekTaskCategory, setWeekTaskCategory] = useState<TaskCategory>('dev')
  const [weekTaskFilter, setWeekTaskFilter] = useState<TaskCategory | 'all'>('all')
  const [inboxTitle, setInboxTitle] = useState('')
  const [inboxCategory, setInboxCategory] = useState<TaskCategory>('dev')
  const [goalFormOpen, setGoalFormOpen] = useState(false)
  const [goalTitle, setGoalTitle] = useState('')
  const [goalHorizon, setGoalHorizon] = useState<Goal['horizon']>('quarter')
  const [goalDesc, setGoalDesc] = useState('')
  const [goalTargetDate, setGoalTargetDate] = useState('')

  const planTimer = useRef<number | null>(null)
  const pendingPatch = useRef<
    Partial<{ focus_theme: string; study_plan_md: string; target_minutes: number; logged_minutes: number }>
  >({})

  const loadAll = useCallback(async () => {
    const [w, g, inbox, st] = await Promise.all([
      api.getWeek(weekKey),
      api.listGoals(),
      api.listTasks({ inbox: true }),
      api.studySummary().catch(() => null),
    ])
    setWeek(w)
    setFocusTheme(w.plan.focus_theme)
    setStudyPlanMd(w.plan.study_plan_md)
    setTargetMinutes(w.plan.target_minutes)
    setLoggedMinutes(w.plan.logged_minutes)
    setGoals(g)
    setInboxTasks(inbox)
    setStudySummary(st)
  }, [weekKey])

  useEffect(() => {
    pendingPatch.current = {}
    loadAll().catch(() => {})
    return () => {
      if (planTimer.current) window.clearTimeout(planTimer.current)
    }
  }, [loadAll])

  const flushPlan = useCallback(async () => {
    if (planTimer.current) {
      window.clearTimeout(planTimer.current)
      planTimer.current = null
    }
    const payload = pendingPatch.current
    if (Object.keys(payload).length === 0) return
    pendingPatch.current = {}
    setSaveLabel('保存中…')
    try {
      const updated = await api.saveWeeklyPlan(weekKey, payload)
      setWeek((prev) => (prev ? { ...prev, plan: updated } : prev))
      setSaveLabel('保存済み')
    } catch {
      setSaveLabel('')
    }
  }, [weekKey])

  const savePlan = useCallback(
    (patch: Partial<{ focus_theme: string; study_plan_md: string; target_minutes: number; logged_minutes: number }>, immediate = false) => {
      pendingPatch.current = { ...pendingPatch.current, ...patch }
      if (immediate) {
        flushPlan()
      } else {
        if (planTimer.current) window.clearTimeout(planTimer.current)
        planTimer.current = window.setTimeout(() => {
          flushPlan()
        }, 600)
      }
    },
    [flushPlan],
  )

  const addStudyMinutes = (delta: number) => {
    const next = Math.max(0, loggedMinutes + delta)
    setLoggedMinutes(next)
    savePlan({ logged_minutes: next }, true)
  }

  const handleAddWeekTask = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!weekTaskTitle.trim()) return
    const created = await api.createTask({ title: weekTaskTitle.trim(), category: weekTaskCategory, week_key: weekKey })
    setWeek((prev) => (prev ? { ...prev, tasks: [...prev.tasks, created] } : prev))
    setWeekTaskTitle('')
  }

  const handleToggleTask = async (task: Task, list: 'week' | 'inbox') => {
    const updated = await api.updateTask(task.id, { status: task.status === 'done' ? 'todo' : 'done' })
    if (list === 'week') {
      setWeek((prev) => (prev ? { ...prev, tasks: prev.tasks.map((t) => (t.id === task.id ? updated : t)) } : prev))
    } else {
      setInboxTasks((prev) => prev.map((t) => (t.id === task.id ? updated : t)))
    }
  }

  const handleScheduleToday = async (task: Task) => {
    const today = todayISO()
    setPlanError(null)
    try {
      await api.updateTask(task.id, { scheduled_date: today, is_mit: true })
      await loadAll()
      onJumpToDate(today)
    } catch (err) {
      setPlanError((err as Error).message || '今日の MIT に設定できませんでした')
    }
  }

  const handleAssignThisWeek = async (task: Task) => {
    await api.updateTask(task.id, { week_key: weekKey })
    await loadAll()
  }

  const handleDeleteTask = async (id: number, list: 'week' | 'inbox') => {
    await api.deleteTask(id)
    if (list === 'week') {
      setWeek((prev) => (prev ? { ...prev, tasks: prev.tasks.filter((t) => t.id !== id) } : prev))
    } else {
      setInboxTasks((prev) => prev.filter((t) => t.id !== id))
    }
  }

  const handleAddInbox = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!inboxTitle.trim()) return
    const created = await api.createTask({ title: inboxTitle.trim(), category: inboxCategory })
    setInboxTasks((prev) => [...prev, created])
    setInboxTitle('')
  }

  const handleCreateGoal = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!goalTitle.trim()) return
    const created = await api.createGoal({
      horizon: goalHorizon,
      title: goalTitle.trim(),
      description: goalDesc.trim(),
      target_date: goalTargetDate || null,
    })
    setGoals((prev) => [created, ...prev])
    setGoalTitle('')
    setGoalDesc('')
    setGoalTargetDate('')
    setGoalFormOpen(false)
  }

  const handleUpdateGoal = async (id: number, patch: Partial<Goal>) => {
    const updated = await api.updateGoal(id, patch)
    setGoals((prev) => prev.map((g) => (g.id === id ? updated : g)))
  }

  const handleDeleteGoal = async (id: number) => {
    await api.deleteGoal(id)
    setGoals((prev) => prev.filter((g) => g.id !== id))
  }

  const pct = targetMinutes > 0 ? Math.min(100, Math.round((loggedMinutes / targetMinutes) * 100)) : 0

  return (
    <div className="mx-auto max-w-6xl space-y-6">
      {planError && (
        <div role="alert" className="rounded-xl border border-danger/40 bg-danger/10 p-3 text-xs text-danger">
          {planError}
        </div>
      )}
      <div className="grid gap-5 min-[1220px]:grid-cols-[minmax(0,1fr)_380px]">
        {/* Weekly Study Plan */}
        <section className="space-y-4 rounded-2xl border border-border bg-surface p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <BookMarked className="h-4 w-4 text-accent" />
              <h2 className="text-base font-semibold">1週間の学習計画</h2>
            </div>
            <div className="flex items-center gap-1.5">
              {saveLabel && <span className="mr-1 text-xs text-muted">{saveLabel}</span>}
              <button
                type="button"
                onClick={() => onWeekChange(shiftWeekKey(weekKey, -1))}
                className="rounded-lg border border-border bg-bg p-1.5 text-muted hover:bg-raised hover:text-fg"
                aria-label="前の週"
              >
                <ChevronLeft className="h-4 w-4" />
              </button>
              <span className="rounded-lg border border-border bg-bg px-3 py-1 text-xs font-semibold">
                {weekKey}
                {week ? ` (${week.dates[0].slice(5)} 〜 ${week.dates[6].slice(5)})` : ''}
              </span>
              <button
                type="button"
                onClick={() => onWeekChange(shiftWeekKey(weekKey, 1))}
                className="rounded-lg border border-border bg-bg p-1.5 text-muted hover:bg-raised hover:text-fg"
                aria-label="次の週"
              >
                <ChevronRight className="h-4 w-4" />
              </button>
            </div>
          </div>

          <div className="space-y-1.5">
            <label className="text-xs font-medium text-muted">今週のフォーカス・学習テーマ</label>
            <input
              value={focusTheme}
              onChange={(e) => {
                setFocusTheme(e.target.value)
                savePlan({ focus_theme: e.target.value })
              }}
              onBlur={() => flushPlan()}
              placeholder="例：英語リーディング毎日30分 / TypeScript設計の復習"
              className="w-full rounded-xl border border-border bg-bg px-3.5 py-2.5 text-sm text-fg placeholder:text-muted focus:border-accent focus:outline-none"
            />
          </div>

          {/* Study Time Tracker */}
          <div className="rounded-xl border border-border bg-bg p-4">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <span className="font-medium text-fg">
                学習時間: <strong className="text-sm text-accent">{loggedMinutes}分</strong> / 目標 {targetMinutes}分（{pct}%）
              </span>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => addStudyMinutes(15)}
                  className="rounded-lg border border-border bg-surface px-2.5 py-1 text-xs font-medium hover:bg-raised"
                >
                  +15分
                </button>
                <button
                  type="button"
                  onClick={() => addStudyMinutes(30)}
                  className="rounded-lg border border-border bg-surface px-2.5 py-1 text-xs font-medium hover:bg-raised"
                >
                  +30分
                </button>
                <button
                  type="button"
                  onClick={() => addStudyMinutes(60)}
                  className="rounded-lg border border-border bg-surface px-2.5 py-1 text-xs font-medium hover:bg-raised"
                >
                  +60分
                </button>
              </div>
            </div>
            <div className="mt-2.5 h-2 overflow-hidden rounded-full bg-raised">
              <div className="h-full rounded-full bg-accent transition-all" style={{ width: `${pct}%` }} />
            </div>
            <div className="mt-3 flex flex-wrap items-center gap-3 text-xs text-muted">
              <label className="flex items-center gap-1.5">
                <span>目標(分)</span>
                <input
                  type="number"
                  min={0}
                  max={10080}
                  step={30}
                  value={targetMinutes}
                  onChange={(e) => {
                    const val = Math.max(0, Number(e.target.value) || 0)
                    setTargetMinutes(val)
                    savePlan({ target_minutes: val })
                  }}
                  className="w-20 rounded-lg border border-border bg-surface px-2 py-1 text-fg"
                />
              </label>
              <label className="flex items-center gap-1.5">
                <span>実績(分)</span>
                <input
                  type="number"
                  min={0}
                  max={10080}
                  step={15}
                  value={loggedMinutes}
                  onChange={(e) => {
                    const val = Math.max(0, Number(e.target.value) || 0)
                    setLoggedMinutes(val)
                    savePlan({ logged_minutes: val })
                  }}
                  className="w-20 rounded-lg border border-border bg-surface px-2 py-1 text-fg"
                />
              </label>
            </div>
          </div>

          {/* Study Plan Notes */}
          <div className="space-y-1.5">
            <label className="text-xs font-medium text-muted">学習計画メモ（教材・進め方・チェックポイント）</label>
            <textarea
              value={studyPlanMd}
              onChange={(e) => {
                setStudyPlanMd(e.target.value)
                savePlan({ study_plan_md: e.target.value })
              }}
              onBlur={() => flushPlan()}
              rows={5}
              placeholder="- 月〜水: 第3章を読む&#10;- 木〜金: 演習問題を解く&#10;- 土日: まとめノート作成と振り返り"
              className="w-full resize-y rounded-xl border border-border bg-bg p-3.5 text-sm leading-relaxed text-fg placeholder:text-muted focus:border-accent focus:outline-none"
            />
          </div>

          {/* Weekly Study Tasks */}
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-xs font-semibold text-muted">今週の学習・実行タスク</h3>
              <div className="flex gap-1" role="group" aria-label="週次タスク絞り込み">
                {(['all', 'dev', 'inshi', 'life'] as const).map((c) => (
                  <button
                    key={c}
                    type="button"
                    aria-pressed={weekTaskFilter === c}
                    onClick={() => setWeekTaskFilter(c)}
                    className={`rounded-md border px-2 py-0.5 text-[11px] ${
                      weekTaskFilter === c ? 'border-accent bg-accent/10 font-semibold text-accent' : 'border-border bg-bg text-muted'
                    }`}
                  >
                    {c === 'all' ? 'すべて' : CAT_META[c].label}
                  </button>
                ))}
              </div>
            </div>
            <form onSubmit={handleAddWeekTask} className="flex gap-2">
              <select
                aria-label="週次タスクカテゴリ"
                value={weekTaskCategory}
                onChange={(e) => setWeekTaskCategory(e.target.value as TaskCategory)}
                className="rounded-xl border border-border bg-bg px-2.5 py-2 text-xs text-fg"
              >
                <option value="dev">開発</option>
                <option value="inshi">院試</option>
                <option value="life">生活</option>
              </select>
              <input
                value={weekTaskTitle}
                onChange={(e) => setWeekTaskTitle(e.target.value)}
                placeholder="今週やるタスクを追加…"
                className="flex-1 rounded-xl border border-border bg-bg px-3 py-2 text-sm text-fg placeholder:text-muted focus:border-accent focus:outline-none"
              />
              <button
                type="submit"
                disabled={!weekTaskTitle.trim()}
                className="inline-flex items-center gap-1 rounded-xl bg-accent px-3.5 py-2 text-xs font-medium text-accent-fg hover:opacity-90 disabled:opacity-40"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>追加</span>
              </button>
            </form>
            <div className="space-y-1.5">
              {(week?.tasks ?? [])
                .filter((t) => weekTaskFilter === 'all' || (t.category || 'dev') === weekTaskFilter)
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
                        onClick={() => handleToggleTask(task, 'week')}
                        className="flex min-w-0 flex-1 items-center gap-2.5 text-left"
                      >
                        {done ? (
                          <CheckCircle2 className="h-4 w-4 shrink-0 text-ok" />
                        ) : (
                          <Circle className="h-4 w-4 shrink-0 text-muted" />
                        )}
                        <span className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium ${CAT_META[cat].tone}`}>
                          {CAT_META[cat].label}
                        </span>
                        <span className={`truncate ${done ? 'text-muted line-through' : 'text-fg'}`}>
                          {task.title}
                        </span>
                        {task.scheduled_date && (
                          <span className="ir-num shrink-0 rounded bg-raised px-1.5 py-0.5 font-mono text-[10px] text-muted">
                            {task.scheduled_date.slice(5)}
                          </span>
                        )}
                      </button>
                      <OmniLink task={task} />
                      <div className="flex items-center gap-1">
                        {!done && !task.scheduled_date && (
                          <button
                            type="button"
                            onClick={() => handleScheduleToday(task)}
                            className="inline-flex items-center gap-1 rounded-lg border border-border bg-surface px-2 py-1 text-[11px] text-muted hover:text-accent"
                            title="今日の MIT に割り当てる（最大3件）"
                          >
                            <CalendarPlus className="h-3 w-3" />
                            <span>今日MITへ</span>
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => handleDeleteTask(task.id, 'week')}
                          className="rounded p-1 text-muted opacity-60 hover:bg-raised hover:text-danger group-hover:opacity-100"
                          aria-label="削除"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                  )
                })}
            </div>
          </div>
        </section>

        {/* Right Column: Study Summary + Long-term Goals + ToDo Inbox */}
        <div className="space-y-5">
          {studySummary?.available && (
            <section className="space-y-3 rounded-2xl border border-border bg-surface p-5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <GraduationCap className="h-4 w-4 text-accent" aria-hidden="true" />
                  <h2 className="text-base font-semibold">Study 進捗サマリ</h2>
                </div>
                <a
                  href={defaultStudyOrigin()}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 text-xs font-medium text-accent hover:underline"
                >
                  <span>Study を開く</span>
                  <ExternalLink className="h-3 w-3" aria-hidden="true" />
                </a>
              </div>
              <div className="grid grid-cols-2 gap-2">
                {studySummary.sections.map((s) => (
                  <div key={s.id} className="rounded-xl border border-border bg-bg p-3">
                    <p className="text-xs text-muted">{s.label}</p>
                    <p className="ir-num mt-1 text-sm font-semibold text-fg">
                      完了 {s.done}
                      {s.review > 0 && <span className="ml-2 text-xs font-medium text-warn">要復習 {s.review}</span>}
                    </p>
                  </div>
                ))}
              </div>
            </section>
          )}
          {/* Long-term Goals */}
          <section className="space-y-3 rounded-2xl border border-border bg-surface p-5">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Target className="h-4 w-4 text-accent" />
                <h2 className="text-base font-semibold">長期目標</h2>
              </div>
              <button
                type="button"
                onClick={() => setGoalFormOpen((v) => !v)}
                className="inline-flex items-center gap-1 rounded-lg border border-border bg-bg px-2.5 py-1 text-xs font-medium text-fg hover:bg-raised"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>目標を追加</span>
              </button>
            </div>

            {goalFormOpen && (
              <form onSubmit={handleCreateGoal} className="space-y-2.5 rounded-xl border border-border bg-bg p-3.5">
                <div className="flex gap-2">
                  <select
                    value={goalHorizon}
                    onChange={(e) => setGoalHorizon(e.target.value as Goal['horizon'])}
                    className="rounded-lg border border-border bg-surface px-2.5 py-1.5 text-xs text-fg"
                  >
                    <option value="year">年間</option>
                    <option value="quarter">四半期</option>
                    <option value="month">月間</option>
                  </select>
                  <input
                    type="date"
                    value={goalTargetDate}
                    onChange={(e) => setGoalTargetDate(e.target.value)}
                    className="flex-1 rounded-lg border border-border bg-surface px-2.5 py-1.5 text-xs text-fg"
                  />
                </div>
                <input
                  value={goalTitle}
                  onChange={(e) => setGoalTitle(e.target.value)}
                  placeholder="達成したい目標（例：資格試験に合格する）"
                  className="w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm text-fg focus:border-accent focus:outline-none"
                />
                <textarea
                  value={goalDesc}
                  onChange={(e) => setGoalDesc(e.target.value)}
                  rows={2}
                  placeholder="なぜ達成したいか・達成基準（任意）"
                  className="w-full resize-none rounded-lg border border-border bg-surface px-3 py-1.5 text-xs text-fg focus:border-accent focus:outline-none"
                />
                <div className="flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setGoalFormOpen(false)}
                    className="rounded-lg px-2.5 py-1 text-xs text-muted hover:bg-raised"
                  >
                    キャンセル
                  </button>
                  <button
                    type="submit"
                    className="rounded-lg bg-accent px-3 py-1 text-xs font-medium text-accent-fg"
                  >
                    保存
                  </button>
                </div>
              </form>
            )}

            {goals.length === 0 ? (
              <p className="text-xs text-muted">
                年間・四半期・月間の目標を 3〜5 個に絞って登録しておくと、日々の日記や週次反省の軸になります。
              </p>
            ) : (
              <div className="space-y-2.5">
                {goals.map((g) => (
                  <div key={g.id} className="rounded-xl border border-border bg-bg p-3.5">
                    <div className="flex items-start justify-between gap-2">
                      <div className="space-y-1">
                        <div className="flex items-center gap-1.5">
                          <span className="rounded bg-raised px-1.5 py-0.5 text-[10px] font-medium text-muted">
                            {HORIZON_LABEL[g.horizon]}
                          </span>
                          {g.target_date && (
                            <span className="font-mono text-[10px] text-muted">〜{g.target_date}</span>
                          )}
                          {g.status === 'done' && (
                            <span className="rounded bg-ok/15 px-1.5 py-0.5 text-[10px] font-medium text-ok">
                              達成
                            </span>
                          )}
                        </div>
                        <p className={`text-sm font-medium ${g.status === 'done' ? 'text-muted line-through' : 'text-fg'}`}>
                          {g.title}
                        </p>
                        {g.description && <p className="text-xs text-muted">{g.description}</p>}
                      </div>
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() =>
                            handleUpdateGoal(g.id, { status: g.status === 'done' ? 'active' : 'done' })
                          }
                          className="rounded p-1 text-muted hover:bg-raised hover:text-ok"
                          title={g.status === 'done' ? '進行中に戻す' : '達成にする'}
                        >
                          <CheckCircle2 className="h-4 w-4" />
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDeleteGoal(g.id)}
                          className="rounded p-1 text-muted hover:bg-raised hover:text-danger"
                          aria-label="目標を削除"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                    <div className="mt-2.5 flex items-center gap-2">
                      <input
                        type="range"
                        min={0}
                        max={100}
                        step={5}
                        value={g.progress}
                        onChange={(e) => handleUpdateGoal(g.id, { progress: Number(e.target.value) })}
                        className="h-1.5 flex-1 accent-[var(--color-accent)]"
                      />
                      <span className="w-9 text-right font-mono text-xs text-muted">{g.progress}%</span>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>

          {/* ToDo Inbox */}
          <section className="space-y-3 rounded-2xl border border-border bg-surface p-5">
            <div className="flex items-center gap-2">
              <Inbox className="h-4 w-4 text-accent" />
              <h2 className="text-base font-semibold">ToDo Inbox（未整理）</h2>
            </div>
            <form onSubmit={handleAddInbox} className="flex gap-2">
              <select
                aria-label="Inboxカテゴリ"
                value={inboxCategory}
                onChange={(e) => setInboxCategory(e.target.value as TaskCategory)}
                className="rounded-xl border border-border bg-bg px-2 py-1.5 text-xs text-fg"
              >
                <option value="dev">開発</option>
                <option value="inshi">院試</option>
                <option value="life">生活</option>
              </select>
              <input
                value={inboxTitle}
                onChange={(e) => setInboxTitle(e.target.value)}
                placeholder="いつかやることをメモ…"
                className="flex-1 rounded-xl border border-border bg-bg px-3 py-1.5 text-sm text-fg placeholder:text-muted focus:border-accent focus:outline-none"
              />
              <button
                type="submit"
                disabled={!inboxTitle.trim()}
                className="inline-flex h-9 w-9 items-center justify-center rounded-xl bg-accent text-accent-fg hover:opacity-90 disabled:opacity-40"
                aria-label="Inboxに追加"
              >
                <Plus className="h-4 w-4" />
              </button>
            </form>
            {inboxTasks.length === 0 ? (
              <p className="text-xs text-muted">未整理のタスクはありません。</p>
            ) : (
              <div className="space-y-1.5">
                {inboxTasks.map((task) => (
                  <div
                    key={task.id}
                    className="group flex items-center justify-between gap-2 rounded-xl border border-border bg-bg px-3 py-2 text-sm"
                  >
                    <button
                      type="button"
                      onClick={() => handleToggleTask(task, 'inbox')}
                      className="flex min-w-0 flex-1 items-center gap-2 text-left"
                    >
                      {task.status === 'done' ? (
                        <CheckCircle2 className="h-4 w-4 shrink-0 text-ok" />
                      ) : (
                        <Circle className="h-4 w-4 shrink-0 text-muted" />
                      )}
                      <span className={`truncate ${task.status === 'done' ? 'text-muted line-through' : 'text-fg'}`}>
                        {task.title}
                      </span>
                    </button>
                    <OmniLink task={task} />
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => handleAssignThisWeek(task)}
                        className="rounded-md border border-border bg-surface px-2 py-0.5 text-[11px] text-muted hover:text-fg"
                      >
                        今週
                      </button>
                      <button
                        type="button"
                        onClick={() => handleScheduleToday(task)}
                        className="rounded-md border border-border bg-surface px-2 py-0.5 text-[11px] text-muted hover:text-accent"
                      >
                        今日MIT
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDeleteTask(task.id, 'inbox')}
                        className="rounded p-1 text-muted opacity-60 hover:text-danger group-hover:opacity-100"
                        aria-label="削除"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>
      </div>
    </div>
  )
}
