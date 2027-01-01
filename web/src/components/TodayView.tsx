import { defaultPortfolioOrigin, defaultStudyOrigin, OmniLink } from './OmniLink'
import { useCallback, useEffect, useRef, useState } from 'react'
import {
  ArrowRight,
  Calendar,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Circle,
  Clock,
  ExternalLink,
  FileText,
  Flag,
  GraduationCap,
  Inbox,
  Loader2,
  PenLine,
  Plus,
  Sparkles,
  Target,
  Trash2,
  Wand2,
} from 'lucide-react'
import {
  api,
  ApiError,
  type DayPayload,
  type EventKind,
  type KulmsRecentResponse,
  type MorningBriefResponse,
  type StudyDailyDiff,
  type Task,
  type TaskCategory,
  type YwtDraftResponse,
} from '../api'
import { addDays, formatJapaneseDate, todayISO } from '../dates'
import { ChatPanel } from './ChatPanel'
import { Markdown } from './Markdown'
import { MiniCalendar } from './MiniCalendar'

export interface IncomingTaskDraft {
  title: string
  notes: string
  category: TaskCategory
}

type EditableEntryField = 'brain_dump_md' | 'ywt_y' | 'ywt_w' | 'ywt_t'

const TASK_CATEGORY_META: Record<TaskCategory, { label: string; tone: string }> = {
  dev: { label: '開発', tone: 'bg-accent/15 text-accent' },
  inshi: { label: '院試', tone: 'bg-warn/15 text-warn' },
  life: { label: '生活', tone: 'bg-raised text-muted' },
}

function parseLines(text: string): string[] {
  return text
    .split('\n')
    .map((line) => line.replace(/^\s*(?:[-*•]|\d+[.)])\s*(?:\[[ xX]\]\s*)?/, '').trim())
    .filter(Boolean)
}

function buildSafeStudyUrl(urlPath: string): string | null {
  try {
    const allowedOrigin = new URL(defaultStudyOrigin()).origin
    if (!urlPath.startsWith('/read/')) return null
    const resolved = new URL(urlPath, allowedOrigin)
    if (!/^https?:$/.test(resolved.protocol)) return null
    if (resolved.origin !== allowedOrigin) return null
    if (!resolved.pathname.startsWith('/read/')) return null
    return resolved.href
  } catch {
    return null
  }
}

export function TodayView({
  date,
  onDateChange,
  aiConfigured,
  onGoToPlan,
  incomingTaskDraft = null,
  onConsumeTaskDraft,
}: {
  date: string
  onDateChange: (date: string) => void
  aiConfigured: boolean
  onGoToPlan: () => void
  incomingTaskDraft?: IncomingTaskDraft | null
  onConsumeTaskDraft?: () => void
}) {
  const [data, setData] = useState<DayPayload | null>(null)
  const [studyDaily, setStudyDaily] = useState<StudyDailyDiff | null>(null)
  const [kulmsRecent, setKulmsRecent] = useState<KulmsRecentResponse | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [calendarOpen, setCalendarOpen] = useState(false)
  const [calendarRefreshKey, setCalendarRefreshKey] = useState(0)
  const [rightMode, setRightMode] = useState<'calendar' | 'chat'>('calendar')
  const [mobileChatOpen, setMobileChatOpen] = useState(false)

  // Local editable state with debounced autosave
  const [brainDumpMd, setBrainDumpMd] = useState('')
  const [ywtY, setYwtY] = useState('')
  const [ywtW, setYwtW] = useState('')
  const [ywtT, setYwtT] = useState('')
  const [saveState, setSaveState] = useState<'idle' | 'saving' | 'saved'>('idle')

  // Morning-clear AI states
  const [briefLoading, setBriefLoading] = useState(false)
  const [morningBrief, setMorningBrief] = useState<MorningBriefResponse | null>(null)
  const [ywtLoading, setYwtLoading] = useState(false)
  const [ywtDraft, setYwtDraft] = useState<YwtDraftResponse | null>(null)
  const [aiError, setAiError] = useState<string | null>(null)

  // Forms & concurrency locks
  const [mitInput, setMitInput] = useState('')
  const [mitCategory, setMitCategory] = useState<TaskCategory>('dev')
  const [mitError, setMitError] = useState<string | null>(null)
  const [eventKind, setEventKind] = useState<EventKind>('event')
  const [eventCategory, setEventCategory] = useState<TaskCategory>('dev')
  const [eventDate, setEventDate] = useState(date)
  const [eventTitle, setEventTitle] = useState('')
  const [eventStart, setEventStart] = useState('')
  const [eventEnd, setEventEnd] = useState('')
  const [eventFormOpen, setEventFormOpen] = useState(false)
  const [pendingExternalTask, setPendingExternalTask] = useState<IncomingTaskDraft | null>(null)
  const [busyKeys, setBusyKeys] = useState<Set<string>>(() => new Set())

  // Race-free state refs (per-date serialized save queue)
  const activeDateRef = useRef(date)
  const loadGenRef = useRef(0)
  const fieldTimers = useRef<Partial<Record<EditableEntryField, number>>>({})
  const pendingFields = useRef<{ date: string; values: Partial<Record<EditableEntryField, string>> }>({
    date,
    values: {},
  })
  const saveQueuesRef = useRef<Map<string, Promise<void>>>(new Map())
  const editVersionRef = useRef<Record<EditableEntryField, number>>({
    brain_dump_md: 0,
    ywt_y: 0,
    ywt_w: 0,
    ywt_t: 0,
  })
  const ywtRef = useRef({ y: '', w: '', t: '' })
  const busyKeysRef = useRef<Set<string>>(new Set())

  useEffect(() => {
    setEventDate(date)
  }, [date])

  useEffect(() => {
    if (!incomingTaskDraft) return
    setPendingExternalTask(incomingTaskDraft)
    onConsumeTaskDraft?.()
  }, [incomingTaskDraft, onConsumeTaskDraft])

  const flashNotice = useCallback((msg: string) => {
    setNotice(msg)
    window.setTimeout(() => setNotice((cur) => (cur === msg ? null : cur)), 2800)
  }, [])

  const runExclusive = useCallback(async <T,>(key: string, fn: () => Promise<T>): Promise<T | undefined> => {
    if (busyKeysRef.current.has(key)) return undefined
    busyKeysRef.current.add(key)
    setBusyKeys(new Set(busyKeysRef.current))
    try {
      return await fn()
    } finally {
      busyKeysRef.current.delete(key)
      setBusyKeys(new Set(busyKeysRef.current))
    }
  }, [])

  const persistEntryForDate = useCallback(
    (targetDate: string, patch: Parameters<typeof api.saveEntry>[1], throwOnError = false): Promise<boolean> => {
      const keys = Object.keys(patch) as EditableEntryField[]
      for (const k of keys) {
        if (k in fieldTimers.current) {
          const timerId = fieldTimers.current[k]
          if (timerId) window.clearTimeout(timerId)
          delete fieldTimers.current[k]
        }
        if (pendingFields.current.date === targetDate) {
          delete pendingFields.current.values[k]
        }
      }

      const prevQueue = saveQueuesRef.current.get(targetDate) ?? Promise.resolve()
      let ok = false
      let caughtError: Error | null = null

      const nextQueue = prevQueue
        .catch(() => {})
        .then(async () => {
          if (targetDate === activeDateRef.current) setSaveState('saving')
          try {
            const updated = await api.saveEntry(targetDate, patch)
            ok = true
            if (targetDate === activeDateRef.current) {
              setData((prev) => (prev && prev.date === targetDate ? { ...prev, entry: updated } : prev))
              setSaveState('saved')
              setCalendarRefreshKey((k) => k + 1)
            }
          } catch (err) {
            caughtError = err as Error
            // Restore unsaved fields so user edits are not lost on failure
            if (pendingFields.current.date === targetDate) {
              for (const k of keys) {
                if (!(k in pendingFields.current.values) && typeof patch[k] === 'string') {
                  pendingFields.current.values[k] = patch[k]
                }
              }
            }
            if (targetDate === activeDateRef.current) {
              setSaveState('idle')
              setError(caughtError.message || '保存に失敗しました')
            }
          }
        })

      saveQueuesRef.current.set(targetDate, nextQueue)
      return nextQueue.then(() => {
        if (caughtError && throwOnError) throw caughtError
        return ok
      })
    },
    [],
  )

  const flushPendingForCurrentDate = useCallback(
    async (options?: { excludeFields?: EditableEntryField[]; throwOnError?: boolean }) => {
      const exclude = new Set(options?.excludeFields ?? [])
      const entryTarget = pendingFields.current.date
      const entryPatch: Partial<Record<EditableEntryField, string>> = {}
      for (const k of Object.keys(pendingFields.current.values) as EditableEntryField[]) {
        if (exclude.has(k)) continue
        entryPatch[k] = pendingFields.current.values[k]
        delete pendingFields.current.values[k]
      }
      for (const k of Object.keys(fieldTimers.current) as EditableEntryField[]) {
        if (exclude.has(k)) continue
        const tid = fieldTimers.current[k]
        if (tid) window.clearTimeout(tid)
        delete fieldTimers.current[k]
      }
      if (Object.keys(entryPatch).length > 0) {
        await persistEntryForDate(entryTarget, entryPatch, Boolean(options?.throwOnError))
      } else {
        // Also await any in-flight save for this date so AI/reloads see persisted state
        const inflight = saveQueuesRef.current.get(entryTarget)
        if (inflight) await inflight
      }
    },
    [persistEntryForDate],
  )

  const loadDay = useCallback(async (targetDate: string) => {
    const gen = ++loadGenRef.current
    activeDateRef.current = targetDate
    setData(null)
    setStudyDaily(null)
    setKulmsRecent(null)
    setLoading(true)
    setError(null)
    setMitError(null)
    setAiError(null)
    setMorningBrief(null)
    setYwtDraft(null)
    setBriefLoading(false)
    setYwtLoading(false)
    try {
      const [payload, study, kulms] = await Promise.all([
        api.getDay(targetDate),
        api.studyDaily(targetDate).catch(() => null),
        api.kulmsRecent(48).catch(() => null),
      ])
      if (gen !== loadGenRef.current || activeDateRef.current !== targetDate) return
      setData(payload)
      setStudyDaily(study)
      setKulmsRecent(kulms)
      setBrainDumpMd(payload.entry.brain_dump_md)
      setYwtY(payload.entry.ywt_y)
      setYwtW(payload.entry.ywt_w)
      setYwtT(payload.entry.ywt_t)
      ywtRef.current = { y: payload.entry.ywt_y, w: payload.entry.ywt_w, t: payload.entry.ywt_t }
      pendingFields.current = { date: targetDate, values: {} }
      setSaveState('idle')
    } catch (err) {
      if (gen !== loadGenRef.current || activeDateRef.current !== targetDate) return
      setError((err as Error).message || '読み込みに失敗しました')
    } finally {
      if (gen === loadGenRef.current && activeDateRef.current === targetDate) {
        setLoading(false)
      }
    }
  }, [])

  useEffect(() => {
    void loadDay(date)
    return () => {
      void flushPendingForCurrentDate()
    }
  }, [date, loadDay, flushPendingForCurrentDate])

  useEffect(() => {
    const onRefresh = (ev: Event) => {
      const detail = (ev as CustomEvent<{ date?: string }>).detail
      if (!detail?.date || detail.date === activeDateRef.current) {
        // Do not overwrite server-side atomic YWT(Y) append with a stale local ywt_y debounce
        if (fieldTimers.current.ywt_y) {
          window.clearTimeout(fieldTimers.current.ywt_y)
          delete fieldTimers.current.ywt_y
        }
        delete pendingFields.current.values.ywt_y
        void flushPendingForCurrentDate({ excludeFields: ['ywt_y'] }).then(() => loadDay(activeDateRef.current))
      }
    }
    window.addEventListener('journal:refresh', onRefresh)
    return () => window.removeEventListener('journal:refresh', onRefresh)
  }, [flushPendingForCurrentDate, loadDay])

  const scheduleEntryField = (key: EditableEntryField, value: string) => {
    const targetDate = activeDateRef.current
    editVersionRef.current[key] += 1
    if (key === 'ywt_y') ywtRef.current.y = value
    if (key === 'ywt_w') ywtRef.current.w = value
    if (key === 'ywt_t') ywtRef.current.t = value
    if (pendingFields.current.date !== targetDate) {
      pendingFields.current = { date: targetDate, values: {} }
    }
    pendingFields.current.values[key] = value
    if (fieldTimers.current[key]) window.clearTimeout(fieldTimers.current[key])
    fieldTimers.current[key] = window.setTimeout(() => {
      delete fieldTimers.current[key]
      if (pendingFields.current.date === targetDate) {
        delete pendingFields.current.values[key]
      }
      void persistEntryForDate(targetDate, { [key]: value })
    }, 650)
  }

  const flushSingleField = (key: EditableEntryField, value: string) => {
    const targetDate = activeDateRef.current
    if (fieldTimers.current[key]) {
      window.clearTimeout(fieldTimers.current[key])
      delete fieldTimers.current[key]
    }
    if (pendingFields.current.date === targetDate && key in pendingFields.current.values) {
      delete pendingFields.current.values[key]
      void persistEntryForDate(targetDate, { [key]: value })
    }
  }

  const sortMitTasks = (list: Task[]) =>
    [...list].sort((a, b) => {
      if ((a.mit_rank ?? 9) !== (b.mit_rank ?? 9)) return (a.mit_rank ?? 9) - (b.mit_rank ?? 9)
      if (a.status !== b.status) return a.status === 'done' ? 1 : -1
      return a.created_at - b.created_at
    })

  const createMitOrInboxTask = async (opts: {
    title: string
    category?: TaskCategory
    notes?: string
    asMit: boolean
    targetDate?: string
    rethrow?: boolean
  }) => {
    const title = opts.title.trim()
    if (!title) return null
    const scheduled = opts.asMit ? (opts.targetDate ?? activeDateRef.current) : null
    setMitError(null)
    try {
      const created = await api.createTask({
        title,
        category: opts.category ?? mitCategory,
        notes: opts.notes ?? '',
        scheduled_date: scheduled,
        is_mit: opts.asMit,
      })
      if (scheduled && scheduled === activeDateRef.current) {
        setData((prev) =>
          prev && prev.date === scheduled ? { ...prev, tasks: sortMitTasks([...prev.tasks, created]) } : prev,
        )
        setCalendarRefreshKey((k) => k + 1)
      }
      return created
    } catch (err) {
      if (opts.rethrow) throw err
      setMitError((err as Error).message || 'MIT を追加できませんでした')
      return null
    }
  }

  const handleAddMit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!mitInput.trim()) return
    await runExclusive('add-mit', async () => {
      const created = await createMitOrInboxTask({ title: mitInput, category: mitCategory, asMit: true })
      if (created) setMitInput('')
    })
  }

  const handleMoveToInbox = async (task: Task) => {
    const targetDate = activeDateRef.current
    await runExclusive(`inbox-${task.id}`, async () => {
      setMitError(null)
      try {
        await api.updateTask(task.id, { is_mit: false, scheduled_date: null })
        if (activeDateRef.current !== targetDate) return
        setData((prev) =>
          prev && prev.date === targetDate
            ? {
                ...prev,
                tasks: prev.tasks.filter((t) => t.id !== task.id),
                overdue_tasks: prev.overdue_tasks.filter((t) => t.id !== task.id),
                overdue_task_count: Math.max(0, prev.overdue_tasks.filter((t) => t.id !== task.id).length),
              }
            : prev,
        )
        setCalendarRefreshKey((k) => k + 1)
        flashNotice('計画の Inbox に移動しました')
      } catch (err) {
        setMitError((err as Error).message || 'Inbox への移動に失敗しました')
      }
    })
  }

  const handlePromoteOverdueToMit = async (task: Task) => {
    const targetDate = activeDateRef.current
    await runExclusive(`promote-${task.id}`, async () => {
      setMitError(null)
      try {
        const updated = await api.updateTask(task.id, { scheduled_date: targetDate, is_mit: true })
        if (activeDateRef.current !== targetDate) return
        setData((prev) =>
          prev && prev.date === targetDate
            ? {
                ...prev,
                tasks: sortMitTasks([...prev.tasks, updated]),
                overdue_tasks: prev.overdue_tasks.filter((t) => t.id !== task.id),
                overdue_task_count: prev.overdue_tasks.filter((t) => t.id !== task.id).length,
              }
            : prev,
        )
        setCalendarRefreshKey((k) => k + 1)
        flashNotice('今日の MIT に繰り越しました')
      } catch (err) {
        setMitError((err as Error).message || 'MIT への繰り越しに失敗しました')
      }
    })
  }

  const handleToggleTask = async (id: number, currentStatus: 'todo' | 'done') => {
    const targetDate = activeDateRef.current
    const nextStatus = currentStatus === 'done' ? 'todo' : 'done'
    try {
      const updated = await api.updateTask(id, { status: nextStatus })
      if (activeDateRef.current !== targetDate) return
      setData((prev) =>
        prev && prev.date === targetDate
          ? {
              ...prev,
              tasks: sortMitTasks(prev.tasks.map((t) => (t.id === id ? updated : t))),
              overdue_tasks: nextStatus === 'done' ? prev.overdue_tasks.filter((t) => t.id !== id) : prev.overdue_tasks,
              overdue_task_count:
                nextStatus === 'done'
                  ? prev.overdue_tasks.filter((t) => t.id !== id).length
                  : prev.overdue_task_count,
            }
          : prev,
      )
      setCalendarRefreshKey((k) => k + 1)
    } catch (err) {
      setMitError((err as Error).message || 'タスクの更新に失敗しました')
    }
  }

  const handleDeleteTask = async (id: number) => {
    const targetDate = activeDateRef.current
    await api.deleteTask(id)
    if (activeDateRef.current !== targetDate) return
    setData((prev) =>
      prev && prev.date === targetDate
        ? {
            ...prev,
            tasks: prev.tasks.filter((t) => t.id !== id),
            overdue_tasks: prev.overdue_tasks.filter((t) => t.id !== id),
            overdue_task_count: prev.overdue_tasks.filter((t) => t.id !== id).length,
          }
        : prev,
    )
    setCalendarRefreshKey((k) => k + 1)
  }

  const handleAddEvent = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!eventTitle.trim()) return
    const targetDate = activeDateRef.current
    await runExclusive('add-event', async () => {
      try {
        const created = await api.createEvent({
          entry_date: eventDate || targetDate,
          title: eventTitle.trim(),
          kind: eventKind,
          category: eventCategory,
          start_time: eventStart || null,
          end_time: eventKind === 'deadline' ? null : eventEnd || null,
          all_day: !eventStart && (eventKind === 'deadline' || !eventEnd),
        })
        if (activeDateRef.current !== targetDate) return
        setEventTitle('')
        setEventStart('')
        setEventEnd('')
        setEventFormOpen(false)
        setCalendarRefreshKey((k) => k + 1)
        flashNotice(created.kind === 'deadline' ? `${created.entry_date} に締め切りを登録しました` : `${created.entry_date} に予定を登録しました`)
        // Reload current day so events and upcoming_deadlines stay exact
        const refreshed = await api.getDay(targetDate)
        if (activeDateRef.current === targetDate) {
          setData((prev) =>
            prev && prev.date === targetDate
              ? { ...prev, events: refreshed.events, upcoming_deadlines: refreshed.upcoming_deadlines }
              : prev,
          )
        }
      } catch (err) {
        setError((err as Error).message || 'カレンダーへの登録に失敗しました')
      }
    })
  }

  const handleDeleteEvent = async (id: number) => {
    const targetDate = activeDateRef.current
    await api.deleteEvent(id)
    if (activeDateRef.current !== targetDate) return
    setData((prev) =>
      prev && prev.date === targetDate
        ? {
            ...prev,
            events: prev.events.filter((ev) => ev.id !== id),
            upcoming_deadlines: prev.upcoming_deadlines.filter((ev) => ev.id !== id),
          }
        : prev,
    )
    setCalendarRefreshKey((k) => k + 1)
  }

  // Apply YWT draft safely (only auto-fill fields that are empty & untouched)
  const applyYwtDraftSafely = useCallback(
    async (
      targetDate: string,
      gen: number,
      res: YwtDraftResponse,
      startVersions: { y: number; w: number; t: number },
      startEmpty: { y: boolean; w: boolean; t: boolean },
    ) => {
      if (loadGenRef.current !== gen || activeDateRef.current !== targetDate) return
      setYwtDraft(res)
      const patch: Partial<{ ywt_y: string; ywt_w: string; ywt_t: string }> = {}
      if (startEmpty.y && editVersionRef.current.ywt_y === startVersions.y && !ywtRef.current.y.trim() && res.y) {
        setYwtY(res.y)
        ywtRef.current.y = res.y
        editVersionRef.current.ywt_y += 1
        patch.ywt_y = res.y
      }
      if (startEmpty.w && editVersionRef.current.ywt_w === startVersions.w && !ywtRef.current.w.trim() && res.w) {
        setYwtW(res.w)
        ywtRef.current.w = res.w
        editVersionRef.current.ywt_w += 1
        patch.ywt_w = res.w
      }
      if (startEmpty.t && editVersionRef.current.ywt_t === startVersions.t && !ywtRef.current.t.trim() && res.t) {
        setYwtT(res.t)
        ywtRef.current.t = res.t
        editVersionRef.current.ywt_t += 1
        patch.ywt_t = res.t
      }
      if (Object.keys(patch).length > 0) {
        await persistEntryForDate(targetDate, patch, true)
      }
    },
    [persistEntryForDate],
  )

  const handleRunMorningBrief = async () => {
    if (!data || data.date !== date || briefLoading) return
    const targetDate = data.date
    const gen = loadGenRef.current
    setBriefLoading(true)
    setAiError(null)
    try {
      await flushPendingForCurrentDate({ throwOnError: true })
      if (loadGenRef.current !== gen || activeDateRef.current !== targetDate) return
      const res = await api.morningBrief(targetDate)
      if (loadGenRef.current !== gen || activeDateRef.current !== targetDate) return
      setMorningBrief(res)
    } catch (err) {
      if (loadGenRef.current === gen && activeDateRef.current === targetDate) {
        setAiError((err as Error).message || 'MIT 候補の抽出に失敗しました')
      }
    } finally {
      if (loadGenRef.current === gen && activeDateRef.current === targetDate) setBriefLoading(false)
    }
  }

  const handleRunYwtDraft = async (): Promise<boolean> => {
    if (!data || data.date !== date || ywtLoading) return false
    const targetDate = data.date
    const gen = loadGenRef.current
    const startVersions = {
      y: editVersionRef.current.ywt_y,
      w: editVersionRef.current.ywt_w,
      t: editVersionRef.current.ywt_t,
    }
    const startEmpty = {
      y: !ywtRef.current.y.trim(),
      w: !ywtRef.current.w.trim(),
      t: !ywtRef.current.t.trim(),
    }
    setYwtLoading(true)
    setAiError(null)
    try {
      await flushPendingForCurrentDate({ throwOnError: true })
      if (loadGenRef.current !== gen || activeDateRef.current !== targetDate) return false
      const res = await api.ywtDraft(targetDate)
      await applyYwtDraftSafely(targetDate, gen, res, startVersions, startEmpty)
      return loadGenRef.current === gen && activeDateRef.current === targetDate
    } catch (err) {
      if (loadGenRef.current === gen && activeDateRef.current === targetDate) {
        setAiError((err as Error).message || 'YWT 下書きの生成に失敗しました')
      }
      return false
    } finally {
      if (loadGenRef.current === gen && activeDateRef.current === targetDate) setYwtLoading(false)
    }
  }

  const handleOpenWInPortfolio = () => {
    const trimmed = ywtW.trim()
    if (!trimmed) return
    const firstLine = parseLines(trimmed)[0]?.slice(0, 80) || `${date} の学び`
    const params = new URLSearchParams({
      title: firstLine,
      category: 'dev',
      summary: '',
      body: `## ${date} の学び\n\n${trimmed}`,
    })
    window.open(`${defaultPortfolioOrigin()}/admin#draft?${params.toString()}`, '_blank', 'noopener')
  }

  const handleSendTToTomorrow = async () => {
    const lines = parseLines(ywtT)
    if (lines.length === 0) return
    const tomorrow = addDays(activeDateRef.current, 1)
    await runExclusive(`send-t-${tomorrow}`, async () => {
      let mitCount = 0
      let inboxCount = 0
      let hardError: string | null = null
      for (const line of lines.slice(0, 5)) {
        try {
          const createdMit = await createMitOrInboxTask({
            title: line,
            category: 'dev',
            asMit: true,
            targetDate: tomorrow,
            rethrow: true,
          })
          if (createdMit) mitCount += 1
        } catch (err) {
          // Only fall back to Plan Inbox on explicit MIT-limit 400 error (not network/5xx errors)
          if (err instanceof ApiError && err.status === 400 && err.message.includes('MIT は')) {
            const createdInbox = await createMitOrInboxTask({ title: line, category: 'dev', asMit: false })
            if (createdInbox) inboxCount += 1
          } else {
            hardError = (err as Error).message || '翌日への送信に失敗しました'
            break
          }
        }
      }
      if (hardError) {
        setError(hardError)
      } else if (mitCount > 0 || inboxCount > 0) {
        setMitError(null)
        const parts: string[] = []
        if (mitCount > 0) parts.push(`${tomorrow} の MIT に ${mitCount} 件`)
        if (inboxCount > 0) parts.push(`Inbox に ${inboxCount} 件`)
        flashNotice(`${parts.join('・')} 送りました`)
      } else {
        setError('翌日への送信に失敗しました')
      }
    })
  }

  const { main: dateLabel, weekday } = formatJapaneseDate(date)
  const isToday = date === todayISO()
  const readyData = data && data.date === date ? data : null
  const mitTasks = readyData ? readyData.tasks : []
  const canAddMoreMit = mitTasks.length < 3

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
                refreshKey={calendarRefreshKey}
                onSelect={(d) => {
                  onDateChange(d)
                  setCalendarOpen(false)
                }}
              />
            </div>
          )}
        </div>

        <div className="flex items-center gap-2">
          {notice && (
            <span role="status" aria-live="polite" className="rounded-lg bg-raised px-2.5 py-1 text-xs font-medium text-fg">
              {notice}
            </span>
          )}
          <span className="text-xs text-muted" aria-live="polite">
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

      {/* Incoming external task draft (e.g. from YourFeed #/task-draft) */}
      {pendingExternalTask && readyData && (
        <section className="space-y-2 rounded-2xl border border-accent bg-surface p-4" aria-label="外部からのタスク候補">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-semibold text-accent">外部ツールからタスク候補を受信しました</span>
            <button
              type="button"
              onClick={() => setPendingExternalTask(null)}
              className="text-xs text-muted hover:text-fg"
            >
              閉じる
            </button>
          </div>
          <p className="break-words [overflow-wrap:anywhere] text-sm font-medium text-fg">{pendingExternalTask.title}</p>
          {pendingExternalTask.notes && (
            <p className="line-clamp-3 whitespace-pre-wrap break-words [overflow-wrap:anywhere] text-xs text-muted">
              {pendingExternalTask.notes}
            </p>
          )}
          <div className="flex flex-wrap gap-2 pt-1">
            {canAddMoreMit && (
              <button
                type="button"
                disabled={busyKeys.has('external-task')}
                onClick={() =>
                  void runExclusive('external-task', async () => {
                    const ok = await createMitOrInboxTask({
                      title: pendingExternalTask.title,
                      notes: pendingExternalTask.notes,
                      category: pendingExternalTask.category,
                      asMit: true,
                    })
                    if (ok) {
                      setPendingExternalTask(null)
                      flashNotice('今日の MIT に追加しました')
                    }
                  })
                }
                className="ir-action text-xs disabled:opacity-40"
              >
                今日の MIT に追加
              </button>
            )}
            <button
              type="button"
              disabled={busyKeys.has('external-task')}
              onClick={() =>
                void runExclusive('external-task', async () => {
                  const ok = await createMitOrInboxTask({
                    title: pendingExternalTask.title,
                    notes: pendingExternalTask.notes,
                    category: pendingExternalTask.category,
                    asMit: false,
                  })
                  if (ok) {
                    setPendingExternalTask(null)
                    flashNotice('計画の Inbox に追加しました')
                  }
                })
              }
              className="rounded-lg border border-border bg-bg px-3 py-1.5 text-xs font-medium text-fg hover:bg-raised disabled:opacity-40"
            >
              計画 Inbox に追加
            </button>
          </div>
        </section>
      )}

      {error && (
        <div role="alert" className="rounded-xl border border-danger/40 bg-danger/10 p-3 text-sm text-danger">
          {error}
        </div>
      )}
      {aiError && (
        <div role="alert" className="rounded-xl border border-danger/40 bg-danger/10 p-3 text-xs text-danger">
          {aiError}
        </div>
      )}

      {/* Active Goals & Rules Reminder Strip */}
      {readyData && readyData.active_goals.length > 0 && (
        <section
          aria-label="方針・決めごとリマインド"
          className="rounded-2xl border border-border bg-surface px-4 py-3"
        >
          <div className="mb-2 flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 text-xs font-semibold text-fg">
              <Flag className="h-3.5 w-3.5 text-accent" />
              <span>方針・決めごとリマインド</span>
            </div>
            <button
              type="button"
              onClick={onGoToPlan}
              className="inline-flex items-center gap-0.5 text-[11px] font-medium text-muted hover:text-fg"
            >
              <span>編集</span>
              <ArrowRight className="h-3 w-3" />
            </button>
          </div>
          <ul className="space-y-1.5">
            {readyData.active_goals.map((g) => (
              <li key={g.id} className="rounded-lg border border-border bg-bg px-3 py-2 text-xs">
                {g.description.trim() ? (
                  <details>
                    <summary className="flex cursor-pointer list-none items-center justify-between gap-2 font-medium text-fg">
                      <span className="min-w-0 flex-1 break-words [overflow-wrap:anywhere]">{g.title}</span>
                      {g.target_date && (
                        <span className="ir-num shrink-0 font-mono text-[11px] text-muted">〜{g.target_date}</span>
                      )}
                    </summary>
                    <p className="mt-1.5 whitespace-pre-wrap break-words border-t border-border pt-1.5 text-[11px] leading-relaxed text-muted [overflow-wrap:anywhere]">
                      {g.description}
                    </p>
                  </details>
                ) : (
                  <div className="flex items-center justify-between gap-2 font-medium text-fg">
                    <span className="min-w-0 flex-1 break-words [overflow-wrap:anywhere]">{g.title}</span>
                    {g.target_date && (
                      <span className="ir-num shrink-0 font-mono text-[11px] text-muted">〜{g.target_date}</span>
                    )}
                  </div>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}

      {loading || !readyData ? (
        <div className="rounded-2xl border border-border bg-surface p-8 text-center text-sm text-muted">
          読み込み中…
        </div>
      ) : (
        <div className="grid gap-5 min-[1220px]:grid-cols-[minmax(0,1fr)_360px]">
          {/* Left Main Column: 1. Expressive Writing -> 2. MIT -> 3. Evening YWT */}
          <div className="min-w-0 space-y-5">
            {/* 1. Expressive Writing */}
            <section className="space-y-3 rounded-2xl border border-border bg-surface p-4 sm:p-5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <PenLine className="h-4 w-4 text-accent" />
                  <h2 id="brain-dump-heading" className="text-sm font-semibold">
                    1. エクスプレッシブ・ライティング（朝の書き出し）
                  </h2>
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      setRightMode('chat')
                      if (window.innerWidth < 1220) setMobileChatOpen(true)
                    }}
                    className="inline-flex items-center gap-1 rounded-lg border border-border bg-bg px-2.5 py-1 text-xs font-medium text-fg hover:bg-raised"
                  >
                    <Sparkles className="h-3.5 w-3.5 text-accent" />
                    <span>壁打ちで整理</span>
                  </button>
                  {aiConfigured && (
                    <button
                      type="button"
                      disabled={briefLoading}
                      onClick={() => void handleRunMorningBrief()}
                      className="inline-flex items-center gap-1 rounded-lg border border-border bg-bg px-2.5 py-1 text-xs font-medium text-fg hover:bg-raised disabled:opacity-50"
                    >
                      {briefLoading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Target className="h-3.5 w-3.5 text-accent" />}
                      <span>MIT 候補を抽出</span>
                    </button>
                  )}
                </div>
              </div>

              {readyData.previous_ywt_t && (
                <div className="space-y-2 rounded-xl border border-border bg-bg p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <span className="font-medium text-muted">
                      前回（{readyData.previous_ywt_t.date}）の T（次にやること）
                    </span>
                    <div className="flex flex-wrap gap-1.5">
                      {parseLines(readyData.previous_ywt_t.text)
                        .slice(0, 3)
                        .map((line) => {
                          const key = `prev-t-${line}`
                          return (
                            <button
                              key={line}
                              type="button"
                              disabled={busyKeys.has(key)}
                              onClick={() =>
                                void runExclusive(key, async () => {
                                  const created = await createMitOrInboxTask({
                                    title: line,
                                    category: 'dev',
                                    asMit: canAddMoreMit,
                                  })
                                  if (created) flashNotice(canAddMoreMit ? 'MIT に引き継ぎました' : '計画 Inbox に追加しました')
                                })
                              }
                              className="inline-flex items-center gap-1 rounded-md border border-border bg-surface px-2 py-0.5 text-[11px] text-fg hover:bg-raised disabled:opacity-40"
                            >
                              <Plus className="h-3 w-3" />
                              <span className="max-w-[180px] truncate">{line}</span>
                            </button>
                          )
                        })}
                    </div>
                  </div>
                </div>
              )}

              <textarea
                aria-labelledby="brain-dump-heading"
                value={brainDumpMd}
                onChange={(e) => {
                  setBrainDumpMd(e.target.value)
                  scheduleEntryField('brain_dump_md', e.target.value)
                }}
                onBlur={() => flushSingleField('brain_dump_md', brainDumpMd)}
                rows={6}
                placeholder="頭の中のモヤモヤ・焦り・気になっていることを3〜5分だけ整形せずそのまま書き出す（壁打ち AI が参照して MIT・YWT に整理できます）…"
                className="ir-field w-full resize-y rounded-xl border border-border bg-bg p-3.5 text-sm leading-relaxed text-fg placeholder:text-muted focus:border-accent focus:outline-none"
              />

              {morningBrief && (
                <div className="space-y-3 rounded-xl border border-accent/30 bg-bg p-3.5">
                  <div className="text-xs font-semibold text-accent">朝ブリーフィング・MIT 候補</div>
                  <div className="break-words [overflow-wrap:anywhere]">
                    <Markdown content={morningBrief.brief_md} className="text-sm" />
                  </div>
                  {morningBrief.mit_candidates.length > 0 && (
                    <div className="space-y-1.5 border-t border-border pt-2.5">
                      {morningBrief.mit_candidates.map((cand) => {
                        const key = `brief-mit-${cand.category}-${cand.title}`
                        return (
                          <div
                            key={key}
                            className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-surface px-3 py-2 text-xs"
                          >
                            <div className="min-w-0 flex-1 space-y-0.5 break-words [overflow-wrap:anywhere]">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${TASK_CATEGORY_META[cand.category].tone}`}>
                                  {TASK_CATEGORY_META[cand.category].label}
                                </span>
                                <span className="font-medium text-fg">{cand.title}</span>
                              </div>
                              {cand.reason && <p className="text-[11px] text-muted">{cand.reason}</p>}
                            </div>
                            <button
                              type="button"
                              disabled={busyKeys.has(key)}
                              onClick={() =>
                                void runExclusive(key, async () => {
                                  const ok = await createMitOrInboxTask({
                                    title: cand.title,
                                    category: cand.category,
                                    asMit: canAddMoreMit,
                                  })
                                  if (ok) flashNotice(canAddMoreMit ? 'MIT に追加しました' : '計画 Inbox に追加しました')
                                })
                              }
                              className="inline-flex shrink-0 items-center gap-1 rounded-md border border-border bg-bg px-2.5 py-1 text-[11px] font-medium text-fg hover:bg-raised disabled:opacity-40"
                            >
                              <Plus className="h-3 w-3" />
                              <span>{canAddMoreMit ? 'MITに追加' : 'Inboxへ'}</span>
                            </button>
                          </div>
                        )
                      })}
                    </div>
                  )}
                </div>
              )}
            </section>

            {/* 2. Today's MIT (Tasks = MIT only, max 3) */}
            <section className="space-y-3 rounded-2xl border border-border bg-surface p-4 sm:p-5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Target className="h-4 w-4 text-accent" />
                  <h2 className="text-sm font-semibold">2. 今日の MIT（タスク・最大3つ）</h2>
                </div>
                <span className="ir-num text-xs text-muted">
                  完了 {mitTasks.filter((t) => t.status === 'done').length} / {mitTasks.length}（上限 3）
                </span>
              </div>

              {mitError && (
                <p role="alert" className="rounded-lg border border-danger/40 bg-danger/10 px-3 py-2 text-xs text-danger">
                  {mitError}
                </p>
              )}

              {mitTasks.length === 0 ? (
                <p className="text-xs text-muted">
                  「今日これだけ進めば勝ち」という最重要タスクを 1〜3 件に絞って登録します（それ以外は計画タブへ）。
                </p>
              ) : (
                <div className="space-y-2">
                  {mitTasks.map((task, idx) => {
                    const done = task.status === 'done'
                    const cat = task.category || 'dev'
                    return (
                      <div
                        key={task.id}
                        className="group flex items-center justify-between gap-2 rounded-xl border border-accent/40 bg-bg px-3 py-2.5 text-sm"
                      >
                        <button
                          type="button"
                          aria-pressed={done}
                          aria-label={`${task.title} を${done ? '未完了に戻す' : '完了にする'}`}
                          onClick={() => void handleToggleTask(task.id, task.status)}
                          className="flex min-w-0 flex-1 items-center gap-2.5 text-left"
                        >
                          <span className="ir-num inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-md bg-accent text-[11px] font-bold text-accent-fg">
                            {task.mit_rank ?? idx + 1}
                          </span>
                          {done ? (
                            <CheckCircle2 className="h-4 w-4 shrink-0 text-ok" aria-hidden />
                          ) : (
                            <Circle className="h-4 w-4 shrink-0 text-muted" aria-hidden />
                          )}
                          <span className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium ${TASK_CATEGORY_META[cat].tone}`}>
                            {TASK_CATEGORY_META[cat].label}
                          </span>
                          <span className={`truncate font-medium ${done ? 'text-muted line-through' : 'text-fg'}`}>
                            {task.title}
                          </span>
                        </button>
                        <OmniLink task={task} />
                        <button
                          type="button"
                          disabled={busyKeys.has(`inbox-${task.id}`)}
                          onClick={() => void handleMoveToInbox(task)}
                          className="rounded p-1.5 text-muted hover:bg-raised hover:text-fg disabled:opacity-40"
                          title="計画の Inbox に戻す"
                          aria-label={`${task.title} を計画 Inbox に戻す`}
                        >
                          <Inbox className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleDeleteTask(task.id)}
                          className="rounded p-1.5 text-muted opacity-60 hover:bg-raised hover:text-danger group-hover:opacity-100"
                          aria-label={`MIT を削除 ${task.title}`}
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    )
                  })}
                </div>
              )}

              {canAddMoreMit && (
                <form onSubmit={handleAddMit} className="flex flex-wrap gap-1.5 sm:flex-nowrap">
                  <select
                    aria-label="MITカテゴリ"
                    value={mitCategory}
                    onChange={(e) => setMitCategory(e.target.value as TaskCategory)}
                    className="rounded-xl border border-border bg-bg px-2.5 py-2 text-xs text-fg"
                  >
                    <option value="dev">開発</option>
                    <option value="inshi">院試</option>
                    <option value="life">生活</option>
                  </select>
                  <input
                    aria-label="今日の MIT タスク名"
                    value={mitInput}
                    onChange={(e) => setMitInput(e.target.value)}
                    placeholder="最重要タスクを動詞で入力（例：過去問2023の問1を解く）…"
                    className="ir-field min-w-0 flex-1 rounded-xl border border-border bg-bg px-3 py-2 text-sm text-fg placeholder:text-muted focus:border-accent focus:outline-none"
                  />
                  <button
                    type="submit"
                    disabled={!mitInput.trim() || busyKeys.has('add-mit')}
                    className="ir-action shrink-0 text-xs disabled:opacity-40"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    <span>MIT 追加</span>
                  </button>
                </form>
              )}

              {/* Overdue MIT review */}
              {readyData.overdue_tasks.length > 0 && (
                <div className="space-y-2 rounded-xl border border-warn/40 bg-warn/5 p-3">
                  <div className="text-xs font-medium text-warn">
                    過去の未完了 MIT（{readyData.overdue_tasks.length} 件）— 今日の MIT に選ぶか Inbox へ整理
                  </div>
                  <div className="space-y-1.5">
                    {readyData.overdue_tasks.slice(0, 5).map((task) => (
                      <div
                        key={task.id}
                        className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-surface px-2.5 py-1.5 text-xs"
                      >
                        <span className="min-w-0 flex-1 truncate text-fg">
                          <span className="mr-1.5 font-mono text-[10px] text-muted">{task.scheduled_date?.slice(5)}</span>
                          {task.title}
                        </span>
                        <div className="flex items-center gap-1">
                          {canAddMoreMit && (
                            <button
                              type="button"
                              disabled={busyKeys.has(`promote-${task.id}`)}
                              onClick={() => void handlePromoteOverdueToMit(task)}
                              className="rounded border border-border bg-bg px-2 py-0.5 text-[11px] font-medium text-accent hover:bg-raised"
                            >
                              今日MITへ
                            </button>
                          )}
                          <button
                            type="button"
                            disabled={busyKeys.has(`inbox-${task.id}`)}
                            onClick={() => void handleMoveToInbox(task)}
                            className="rounded border border-border bg-bg px-2 py-0.5 text-[11px] text-muted hover:text-fg"
                          >
                            Inboxへ
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleToggleTask(task.id, task.status)}
                            className="rounded border border-border bg-bg px-2 py-0.5 text-[11px] text-ok hover:bg-raised"
                          >
                            完了
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </section>

            {/* 3. Evening YWT */}
            <section className="space-y-3 rounded-2xl border border-border bg-surface p-4 sm:p-5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Sparkles className="h-4 w-4 text-accent" />
                  <h2 className="text-sm font-semibold">3. 夜の YWT（1日の回収）</h2>
                </div>
                {aiConfigured && (
                  <button
                    type="button"
                    disabled={ywtLoading}
                    onClick={() => void handleRunYwtDraft()}
                    className="inline-flex items-center gap-1 rounded-lg border border-border bg-bg px-2.5 py-1 text-xs font-medium text-fg hover:bg-raised disabled:opacity-50"
                  >
                    {ywtLoading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Wand2 className="h-3.5 w-3.5 text-accent" />}
                    <span>書き出し・壁打ちから YWT 下書き</span>
                  </button>
                )}
              </div>

              <div className="grid gap-3">
                <label className="space-y-1">
                  <span className="text-xs font-semibold text-fg">Y — やったこと（事実・完了した MIT や学習）</span>
                  <textarea
                    value={ywtY}
                    onChange={(e) => {
                      setYwtY(e.target.value)
                      scheduleEntryField('ywt_y', e.target.value)
                    }}
                    onBlur={() => flushSingleField('ywt_y', ywtY)}
                    rows={2}
                    placeholder="- 完了した MIT や進んだ学習を箇条書き…"
                    className="ir-field w-full resize-y rounded-xl border border-border bg-bg p-3 text-sm text-fg placeholder:text-muted focus:border-accent focus:outline-none"
                  />
                </label>

                <div className="space-y-1">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <label htmlFor="ywt-w-input" className="text-xs font-semibold text-fg">
                      W — わかったこと・気づき（学び・詰まりの原因）
                    </label>
                    {ywtW.trim() && (
                      <button
                        type="button"
                        onClick={handleOpenWInPortfolio}
                        className="inline-flex items-center gap-1 rounded-md border border-border bg-bg px-2 py-0.5 text-[11px] text-accent hover:bg-raised"
                      >
                        <ExternalLink className="h-3 w-3" />
                        <span>Portfolio 下書き</span>
                      </button>
                    )}
                  </div>
                  <textarea
                    id="ywt-w-input"
                    value={ywtW}
                    onChange={(e) => {
                      setYwtW(e.target.value)
                      scheduleEntryField('ywt_w', e.target.value)
                    }}
                    onBlur={() => flushSingleField('ywt_w', ywtW)}
                    rows={2}
                    placeholder="- うまくいった理由、詰まったポイント、壁打ちでの発見…"
                    className="ir-field w-full resize-y rounded-xl border border-border bg-bg p-3 text-sm text-fg placeholder:text-muted focus:border-accent focus:outline-none"
                  />
                </div>

                <div className="space-y-1">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <label htmlFor="ywt-t-input" className="text-xs font-semibold text-fg">
                      T — 次にやること（明日の MIT 候補）
                    </label>
                    {ywtT.trim() && (
                      <button
                        type="button"
                        disabled={busyKeys.has(`send-t-${addDays(date, 1)}`)}
                        onClick={() => void handleSendTToTomorrow()}
                        className="inline-flex items-center gap-1 rounded-md border border-border bg-bg px-2 py-0.5 text-[11px] text-accent hover:bg-raised disabled:opacity-40"
                      >
                        <ArrowRight className="h-3 w-3" />
                        <span>翌日の MIT へ送る</span>
                      </button>
                    )}
                  </div>
                  <textarea
                    id="ywt-t-input"
                    value={ywtT}
                    onChange={(e) => {
                      setYwtT(e.target.value)
                      scheduleEntryField('ywt_t', e.target.value)
                    }}
                    onBlur={() => flushSingleField('ywt_t', ywtT)}
                    rows={2}
                    placeholder="- 明日いちばん最初に着手する行動を1〜3行…"
                    className="ir-field w-full resize-y rounded-xl border border-border bg-bg p-3 text-sm text-fg placeholder:text-muted focus:border-accent focus:outline-none"
                  />
                </div>
              </div>

              {ywtDraft && (
                <div className="space-y-2 rounded-xl border border-accent/30 bg-bg p-3.5 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-semibold text-accent">AI による YWT 下書き案</span>
                    <button
                      type="button"
                      onClick={async () => {
                        setYwtY(ywtDraft.y)
                        setYwtW(ywtDraft.w)
                        setYwtT(ywtDraft.t)
                        ywtRef.current = { y: ywtDraft.y, w: ywtDraft.w, t: ywtDraft.t }
                        editVersionRef.current.ywt_y += 1
                        editVersionRef.current.ywt_w += 1
                        editVersionRef.current.ywt_t += 1
                        await persistEntryForDate(date, {
                          ywt_y: ywtDraft.y,
                          ywt_w: ywtDraft.w,
                          ywt_t: ywtDraft.t,
                        })
                        flashNotice('YWT 欄へ反映しました')
                      }}
                      className="rounded-md border border-border bg-surface px-2.5 py-1 text-[11px] font-medium text-fg hover:bg-raised"
                    >
                      すべて反映（上書き）
                    </button>
                  </div>
                  <div className="space-y-1 break-words [overflow-wrap:anywhere] text-muted">
                    {ywtDraft.y && <p>Y: {ywtDraft.y}</p>}
                    {ywtDraft.w && <p>W: {ywtDraft.w}</p>}
                    {ywtDraft.t && <p>T: {ywtDraft.t}</p>}
                  </div>
                </div>
              )}
            </section>
          </div>

          {/* Right Column: Calendar & Deadlines OR Wall-Bouncing Chat */}
          <div className="min-w-0 space-y-4">
            <div className="hidden rounded-xl border border-border bg-surface p-1 min-[1220px]:grid min-[1220px]:grid-cols-2">
              <button
                type="button"
                onClick={() => setRightMode('calendar')}
                className={`inline-flex items-center justify-center gap-1 rounded-lg py-1.5 text-xs font-medium transition ${
                  rightMode === 'calendar' ? 'bg-raised text-fg' : 'text-muted hover:text-fg'
                }`}
              >
                <Calendar className="h-3.5 w-3.5 text-accent" />
                <span>カレンダー・予定</span>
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
                  canAddMoreMit={canAddMoreMit}
                  onBeforeAI={() => flushPendingForCurrentDate({ throwOnError: true })}
                  onAddMitCandidate={async (title, category, asMit) => {
                    const created = await createMitOrInboxTask({ title, category, asMit })
                    if (created) flashNotice(asMit ? 'MIT に追加しました' : '計画 Inbox に追加しました')
                    return Boolean(created)
                  }}
                  onTriggerYwtDraft={handleRunYwtDraft}
                />
              </div>
            ) : null}

            <div className={`space-y-4 ${rightMode === 'chat' ? 'min-[1220px]:hidden' : ''}`}>
              {/* Always-visible Month Calendar */}
              <MiniCalendar
                selectedDate={date}
                onSelect={onDateChange}
                inline
                refreshKey={calendarRefreshKey}
              />

              {/* Calendar Events & Deadlines */}
              <section className="space-y-3 rounded-2xl border border-border bg-surface p-4">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Clock className="h-4 w-4 text-accent" />
                    <h2 className="text-sm font-semibold">予定・締め切り（カレンダー登録）</h2>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setEventDate(date)
                      setEventFormOpen((v) => !v)
                    }}
                    className="inline-flex items-center gap-1 rounded-lg border border-border bg-bg px-2 py-1 text-xs text-muted hover:bg-raised hover:text-fg"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    <span>登録</span>
                  </button>
                </div>

                {eventFormOpen && (
                  <form onSubmit={handleAddEvent} className="space-y-2 rounded-xl border border-border bg-bg p-3">
                    <div className="flex flex-wrap gap-1.5">
                      <div className="flex gap-1" role="group" aria-label="予定の種別">
                        <button
                          type="button"
                          aria-pressed={eventKind === 'event'}
                          onClick={() => setEventKind('event')}
                          className={`rounded-lg px-2.5 py-1 text-xs font-medium ${
                            eventKind === 'event' ? 'bg-accent text-accent-fg' : 'border border-border bg-surface text-muted'
                          }`}
                        >
                          予定
                        </button>
                        <button
                          type="button"
                          aria-pressed={eventKind === 'deadline'}
                          onClick={() => setEventKind('deadline')}
                          className={`rounded-lg px-2.5 py-1 text-xs font-medium ${
                            eventKind === 'deadline' ? 'bg-danger text-white' : 'border border-border bg-surface text-muted'
                          }`}
                        >
                          締め切り
                        </button>
                      </div>
                      <select
                        aria-label="予定カテゴリ"
                        value={eventCategory}
                        onChange={(e) => setEventCategory(e.target.value as TaskCategory)}
                        className="rounded-lg border border-border bg-surface px-2 py-1 text-xs text-fg"
                      >
                        <option value="dev">開発</option>
                        <option value="inshi">院試</option>
                        <option value="life">生活</option>
                      </select>
                    </div>
                    <input
                      aria-label="予定・締め切りの日付"
                      type="date"
                      value={eventDate}
                      onChange={(e) => setEventDate(e.target.value)}
                      className="w-full rounded-lg border border-border bg-surface px-2.5 py-1.5 text-xs text-fg"
                    />
                    <input
                      aria-label="予定・締め切りのタイトル"
                      value={eventTitle}
                      onChange={(e) => setEventTitle(e.target.value)}
                      placeholder={eventKind === 'deadline' ? '締め切り内容（例：願書提出・レポート締切）' : '予定のタイトル（例：ゼミ・面談）'}
                      className="w-full rounded-lg border border-border bg-surface px-3 py-1.5 text-sm text-fg focus:border-accent focus:outline-none"
                    />
                    <div className="flex items-center gap-2">
                      <input
                        aria-label={eventKind === 'deadline' ? '締切時刻（任意）' : '開始時刻'}
                        type="time"
                        value={eventStart}
                        onChange={(e) => setEventStart(e.target.value)}
                        className="min-w-0 flex-1 rounded-lg border border-border bg-surface px-2 py-1.5 text-xs text-fg"
                      />
                      {eventKind === 'event' && (
                        <>
                          <span className="text-xs text-muted">〜</span>
                          <input
                            aria-label="終了時刻"
                            type="time"
                            value={eventEnd}
                            onChange={(e) => setEventEnd(e.target.value)}
                            className="min-w-0 flex-1 rounded-lg border border-border bg-surface px-2 py-1.5 text-xs text-fg"
                          />
                        </>
                      )}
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
                        disabled={!eventTitle.trim() || busyKeys.has('add-event')}
                        className="rounded-lg bg-accent px-3 py-1 text-xs font-medium text-accent-fg hover:opacity-90 disabled:opacity-40"
                      >
                        カレンダーに登録
                      </button>
                    </div>
                  </form>
                )}

                {readyData.events.length === 0 ? (
                  <p className="text-xs text-muted">この日の予定・締め切りはありません。</p>
                ) : (
                  <div className="space-y-1.5">
                    {readyData.events.map((ev) => {
                      const isDeadline = ev.kind === 'deadline'
                      return (
                        <div
                          key={ev.id}
                          className={`group flex items-center justify-between gap-2 rounded-xl border px-3 py-2 text-sm ${
                            isDeadline ? 'border-danger/40 bg-danger/5' : 'border-border bg-bg'
                          }`}
                        >
                          <div className="flex min-w-0 items-center gap-2">
                            {isDeadline && (
                              <span className="inline-flex shrink-0 items-center gap-0.5 rounded bg-danger/15 px-1.5 py-0.5 text-[10px] font-semibold text-danger">
                                <Flag className="h-2.5 w-2.5" />
                                締切
                              </span>
                            )}
                            <span className="shrink-0 font-mono text-xs text-accent">
                              {ev.all_day
                                ? '終日'
                                : `${ev.start_time ?? ''}${ev.end_time ? `-${ev.end_time}` : ''}`}
                            </span>
                            <span className="truncate text-fg">{ev.title}</span>
                          </div>
                          <button
                            type="button"
                            onClick={() => void handleDeleteEvent(ev.id)}
                            className="rounded p-1 text-muted opacity-60 hover:bg-raised hover:text-danger group-hover:opacity-100"
                            aria-label="予定を削除"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      )
                    })}
                  </div>
                )}

                {/* Upcoming 14-day Deadlines */}
                {readyData.upcoming_deadlines.length > 0 && (
                  <div className="space-y-1.5 border-t border-border pt-2.5">
                    <div className="text-[11px] font-semibold text-danger">直近14日の締め切り</div>
                    {readyData.upcoming_deadlines.slice(0, 6).map((dl) => (
                      <button
                        key={dl.id}
                        type="button"
                        onClick={() => onDateChange(dl.entry_date)}
                        className="flex w-full items-center justify-between gap-2 rounded-lg border border-border bg-bg px-2.5 py-1.5 text-left text-xs hover:border-danger/60"
                      >
                        <span className="min-w-0 flex-1 truncate text-fg">{dl.title}</span>
                        <span className="ir-num shrink-0 font-mono text-[11px] text-danger">
                          {dl.entry_date.slice(5)}
                          {dl.start_time && !dl.all_day ? ` ${dl.start_time}` : ''}
                        </span>
                      </button>
                    ))}
                  </div>
                )}
              </section>

              {/* Weekly Focus Strip */}
              <div className="rounded-2xl border border-border bg-surface p-4">
                <div className="mb-1 flex items-center justify-between">
                  <span className="text-[11px] font-medium text-muted">今週の学習テーマ（{readyData.week_key}）</span>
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
                  {readyData.weekly_plan.focus_theme || 'まだ設定されていません'}
                </p>
                <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-raised">
                  <div
                    className="h-full rounded-full bg-accent transition-all"
                    style={{
                      width: `${Math.min(
                        100,
                        readyData.weekly_plan.target_minutes > 0
                          ? Math.round((readyData.weekly_plan.logged_minutes / readyData.weekly_plan.target_minutes) * 100)
                          : 0,
                      )}%`,
                    }}
                  />
                </div>
                <div className="mt-1 text-right text-[11px] text-muted">
                  {readyData.weekly_plan.logged_minutes} / {readyData.weekly_plan.target_minutes} 分
                </div>
              </div>

              {/* Study-Hub Daily Diff & Review Items */}
              {studyDaily?.available && (
                <section className="space-y-2.5 rounded-2xl border border-border bg-surface p-4">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <GraduationCap className="h-4 w-4 text-accent" />
                      <h2 className="text-sm font-semibold">Study 進捗・要復習</h2>
                    </div>
                    <a
                      href={defaultStudyOrigin()}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 text-[11px] text-accent hover:underline"
                    >
                      <span>開く</span>
                      <ExternalLink className="h-3 w-3" />
                    </a>
                  </div>
                  <div className="flex flex-wrap gap-2 text-[11px] text-muted">
                    <span>完了 {studyDaily.total_done}</span>
                    <span>要復習 {studyDaily.total_review}</span>
                    {!studyDaily.baseline && (
                      <span className="font-medium text-accent">
                        今日 +{studyDaily.newly_done.length}完了 / +{studyDaily.newly_review.length}要復習
                      </span>
                    )}
                  </div>
                  {studyDaily.review_items.length > 0 && (
                    <div className="space-y-1.5">
                      {studyDaily.review_items.slice(0, 5).map((item) => {
                        const safeHref = buildSafeStudyUrl(item.url_path)
                        const busyKey = `study-${item.key}`
                        return (
                          <div
                            key={item.key}
                            className="flex items-center justify-between gap-2 rounded-lg border border-border bg-bg px-2.5 py-1.5 text-xs"
                          >
                            {safeHref ? (
                              <a
                                href={safeHref}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="min-w-0 flex-1 truncate text-fg hover:text-accent hover:underline"
                              >
                                {item.label}
                              </a>
                            ) : (
                              <span className="min-w-0 flex-1 truncate text-fg">{item.label}</span>
                            )}
                            <button
                              type="button"
                              disabled={busyKeys.has(busyKey)}
                              onClick={() =>
                                void runExclusive(busyKey, async () => {
                                  const ok = await createMitOrInboxTask({
                                    title: `復習: ${item.label}`,
                                    category: 'inshi',
                                    asMit: canAddMoreMit,
                                  })
                                  if (ok) flashNotice(canAddMoreMit ? '院試 MIT に追加しました' : '計画 Inbox に追加しました')
                                })
                              }
                              className="shrink-0 rounded border border-border bg-surface px-2 py-0.5 text-[11px] text-fg hover:bg-raised disabled:opacity-40"
                            >
                              {canAddMoreMit ? 'MITへ' : 'Inboxへ'}
                            </button>
                          </div>
                        )
                      })}
                    </div>
                  )}
                </section>
              )}

              {/* KULMS Recent Lecture Files */}
              {kulmsRecent?.available && (kulmsRecent.recent_files.length > 0 || kulmsRecent.stale) && (
                <section className="space-y-2.5 rounded-2xl border border-border bg-surface p-4">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <FileText className="h-4 w-4 text-accent" />
                      <h2 className="text-sm font-semibold">KULMS 新着資料</h2>
                    </div>
                    <a
                      href={defaultStudyOrigin()}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 text-[11px] text-accent hover:underline"
                    >
                      <span>Study で見る</span>
                      <ExternalLink className="h-3 w-3" />
                    </a>
                  </div>
                  {kulmsRecent.stale && (
                    <p className="rounded-lg border border-warn/40 bg-warn/10 px-2.5 py-1.5 text-[11px] text-warn">
                      最終同期から 72 時間以上経過しています（KULMS のログイン確認推奨）
                    </p>
                  )}
                  <div className="space-y-1.5">
                    {kulmsRecent.recent_files.slice(0, 5).map((file) => {
                      const busyKey = `kulms-${file.rel_path}`
                      return (
                        <div
                          key={file.rel_path}
                          className="flex items-center justify-between gap-2 rounded-lg border border-border bg-bg px-2.5 py-1.5 text-xs"
                        >
                          <div className="min-w-0 flex-1">
                            <div className="truncate font-medium text-fg">{file.file_name}</div>
                            <div className="truncate text-[11px] text-muted">{file.site_title}</div>
                          </div>
                          <button
                            type="button"
                            disabled={busyKeys.has(busyKey)}
                            onClick={() =>
                              void runExclusive(busyKey, async () => {
                                const ok = await createMitOrInboxTask({
                                  title: `${file.site_title}: ${file.file_name} を確認`,
                                  category: 'inshi',
                                  asMit: canAddMoreMit,
                                })
                                if (ok) flashNotice(canAddMoreMit ? 'MIT に追加しました' : '計画 Inbox に追加しました')
                              })
                            }
                            className="shrink-0 rounded border border-border bg-surface px-2 py-0.5 text-[11px] text-fg hover:bg-raised disabled:opacity-40"
                          >
                            {canAddMoreMit ? 'MITへ' : 'Inboxへ'}
                          </button>
                        </div>
                      )
                    })}
                  </div>
                </section>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Mobile Wall-Bouncing Chat Sheet */}
      {mobileChatOpen && (
        <div className="fixed inset-0 z-40 flex flex-col bg-bg p-3 min-[1220px]:hidden">
          <ChatPanel
            scopeType="daily"
            scopeKey={date}
            aiConfigured={aiConfigured}
            canAddMoreMit={canAddMoreMit}
            onClose={() => setMobileChatOpen(false)}
            onBeforeAI={() => flushPendingForCurrentDate({ throwOnError: true })}
            onAddMitCandidate={async (title, category, asMit) => {
              const created = await createMitOrInboxTask({ title, category, asMit })
              if (created) flashNotice(asMit ? 'MIT に追加しました' : '計画 Inbox に追加しました')
              return Boolean(created)
            }}
            onTriggerYwtDraft={handleRunYwtDraft}
          />
        </div>
      )}
    </div>
  )
}
