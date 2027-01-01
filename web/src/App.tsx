import { useCallback, useEffect, useState } from 'react'
import { List, BookOpen, CalendarCheck2, Settings, Sparkles, Target } from 'lucide-react'
import { OmniResult } from './components/OmniLink'
import { api, type AuthStatus, type TaskCategory } from './api'
import { addDays, formatJapaneseDate, shiftWeekKey, todayISO, weekKeyForISO } from './dates'
import { PlanView } from './components/PlanView'
import { ReviewView } from './components/ReviewView'
import { SettingsModal } from './components/SettingsModal'
import { TodayView, type IncomingTaskDraft } from './components/TodayView'

type Tab = 'today' | 'plan' | 'review'

function parseTaskDraftFromHash(): IncomingTaskDraft | null {
  if (!location.hash.startsWith('#/task-draft?')) return null
  const q = new URLSearchParams(location.hash.slice('#/task-draft?'.length))
  const title = (q.get('title') || '').trim()
  if (!title) return null
  const rawCat = q.get('category')
  const category: TaskCategory = rawCat === 'dev' || rawCat === 'inshi' || rawCat === 'life' ? rawCat : 'dev'
  const notes = [q.get('notes'), q.get('summary'), q.get('url')].filter((x): x is string => Boolean(x && x.trim())).join('\n')
  history.replaceState(null, '', location.pathname)
  return { title: title.slice(0, 300), notes: notes.slice(0, 2000), category }
}

export default function App() {
  const [auth, setAuth] = useState<AuthStatus | null>(null)
  const [incomingTaskDraft, setIncomingTaskDraft] = useState<IncomingTaskDraft | null>(() => parseTaskDraftFromHash())
  const [tab, setTab] = useState<Tab>('today')
  const [selectedDate, setSelectedDate] = useState(() => todayISO())
  const [selectedWeek, setSelectedWeek] = useState(() => weekKeyForISO(todayISO()))
  const [aiConfigured, setAiConfigured] = useState(false)
  const [showList, setShowList] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)

  const refreshAI = useCallback(async () => {
    try {
      const res = await api.getAIProviders()
      setAiConfigured(res.effective !== null)
    } catch {
      setAiConfigured(false)
    }
  }, [])

  useEffect(() => {
    api
      .authMe()
      .then((status) => {
        setAuth(status)
        if (status.signed_in) refreshAI()
      })
      .catch(() => setAuth({ auth_enabled: true, signed_in: false }))
  }, [refreshAI])

  const handleLogout = async () => {
    await api.logout()
    setSettingsOpen(false)
    location.replace('/')
  }

  const jumpToDate = (date: string) => {
    setShowList(false)
    setSelectedDate(date)
    setSelectedWeek(weekKeyForISO(date))
    setTab('today')
  }

  if (auth === null) {
    return (
      <div className="flex h-full items-center justify-center text-sm text-muted">
        読み込み中…
      </div>
    )
  }

  if (!auth.signed_in) {
    return (
      <div className="p-6">
        Management を開けませんでした。
        <button className="ir-action" onClick={() => location.reload()}>
          再読み込み
        </button>
      </div>
    )
  }

  const navItems: Array<{ id: Tab; label: string; icon: typeof BookOpen }> = [
    { id: 'today', label: '今日', icon: CalendarCheck2 },
    { id: 'plan', label: '計画', icon: Target },
    { id: 'review', label: '振り返り', icon: Sparkles },
  ]

  const periods = Array.from({ length: 9 }, (_, index) => {
    const delta = index - 4
    if (tab !== 'today') {
      const week = shiftWeekKey(selectedWeek, delta)
      return { key: week, label: week === weekKeyForISO(todayISO()) ? '今週' : week.replace('-W', '年 第') + '週' }
    }
    const date = addDays(selectedDate, delta)
    const day = formatJapaneseDate(date)
    return { key: date, label: day.main.slice(5) + '（' + day.weekday + '）' + (date === todayISO() ? ' ・ 今日' : '') }
  })
  const navigate = (id: Tab) => {
    setTab(id)
    setShowList(false)
  }

  return (
    <div className="journal-shell">
      <OmniResult />
      <aside className="ir-rail journal-rail" data-open={showList} aria-label="Management の一覧">
        <div className="ir-brand">
          <BookOpen aria-hidden />
          Management
        </div>
        <nav className="ir-menu journal-desktop" aria-label="メインナビゲーション">
          {navItems.map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              type="button"
              onClick={() => navigate(id)}
              className="ir-item"
              aria-current={tab === id ? 'page' : undefined}
            >
              <Icon className="size-4" aria-hidden />
              {label}
            </button>
          ))}
        </nav>
        <div className="journal-periods">
          <div className="flex items-center justify-between px-4 py-2 text-xs text-muted">
            <span>{tab === 'today' ? '日付' : '週を選択'}</span>
            <button
              className="rounded p-2 text-accent"
              onClick={() => {
                if (tab === 'today') jumpToDate(todayISO())
                else {
                  setSelectedWeek(weekKeyForISO(todayISO()))
                  setShowList(false)
                }
              }}
            >
              {tab === 'today' ? '今日に戻る' : '今週に戻る'}
            </button>
          </div>
          <div className="ir-menu">
            {periods.map((period) => (
              <button
                key={period.key}
                type="button"
                className="ir-item"
                aria-current={period.key === (tab === 'today' ? selectedDate : selectedWeek) ? 'page' : undefined}
                onClick={() => {
                  if (tab === 'today') jumpToDate(period.key)
                  else {
                    setSelectedWeek(period.key)
                    setShowList(false)
                  }
                }}
              >
                {period.label}
              </button>
            ))}
          </div>
        </div>
        <div className="ir-footer">
          <button onClick={() => setSettingsOpen(true)} className="ir-item w-full">
            <Settings className="size-4" aria-hidden />
            設定
          </button>
        </div>
      </aside>
      <main className="journal-detail" data-list={showList}>
        {tab === 'today' && (
          <TodayView
            date={selectedDate}
            onDateChange={(d) => {
              setSelectedDate(d)
              setSelectedWeek(weekKeyForISO(d))
            }}
            aiConfigured={aiConfigured}
            onGoToPlan={() => setTab('plan')}
            incomingTaskDraft={incomingTaskDraft}
            onConsumeTaskDraft={() => setIncomingTaskDraft(null)}
          />
        )}
        {tab === 'plan' && (
          <PlanView weekKey={selectedWeek} onWeekChange={setSelectedWeek} onJumpToDate={jumpToDate} />
        )}
        {tab === 'review' && (
          <ReviewView
            weekKey={selectedWeek}
            onWeekChange={setSelectedWeek}
            aiConfigured={aiConfigured}
            onJumpToDate={jumpToDate}
          />
        )}
      </main>

      <nav className="ir-bottom journal-mobile" aria-label="モバイルナビゲーション">
        <button type="button" aria-expanded={showList} onClick={() => setShowList(!showList)}>
          <List className="size-5" aria-hidden />
          一覧
        </button>
        {navItems.map(({ id, label, icon: Icon }) => (
          <button
            key={id}
            type="button"
            onClick={() => navigate(id)}
            aria-current={!showList && tab === id ? 'page' : undefined}
          >
            <Icon className="size-5" aria-hidden />
            {label}
          </button>
        ))}
        <button onClick={() => setSettingsOpen(true)}>
          <Settings className="size-5" aria-hidden />
          設定
        </button>
      </nav>

      {settingsOpen && (
        <SettingsModal
          authEnabled={auth.auth_enabled}
          onClose={() => setSettingsOpen(false)}
          onAIUpdated={refreshAI}
          onLogout={handleLogout}
        />
      )}
    </div>
  )
}
