import { useEffect, useState } from 'react'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import { api, type CalendarDay } from '../api'
import { monthKeyForISO, shiftMonthKey, todayISO } from '../dates'

const HEADERS = ['日', '月', '火', '水', '木', '金', '土']

export function MiniCalendar({
  selectedDate,
  onSelect,
  inline = false,
  refreshKey = 0,
}: {
  selectedDate: string
  onSelect: (date: string) => void
  inline?: boolean
  refreshKey?: number
}) {
  const [month, setMonth] = useState(() => monthKeyForISO(selectedDate))
  const [daysMap, setDaysMap] = useState<Record<string, CalendarDay>>({})

  useEffect(() => {
    setMonth(monthKeyForISO(selectedDate))
  }, [selectedDate])

  useEffect(() => {
    let active = true
    api
      .getCalendar(month)
      .then((res) => {
        if (!active) return
        const next: Record<string, CalendarDay> = {}
        for (const d of res.days) next[d.date] = d
        setDaysMap(next)
      })
      .catch(() => {})
    return () => {
      active = false
    }
  }, [month, refreshKey])

  const [y, m] = month.split('-').map(Number)
  const firstDow = new Date(y, m - 1, 1).getDay()
  const totalDays = new Date(y, m, 0).getDate()
  const today = todayISO()

  const cells: Array<string | null> = []
  for (let i = 0; i < firstDow; i++) cells.push(null)
  for (let day = 1; day <= totalDays; day++) {
    cells.push(`${month}-${String(day).padStart(2, '0')}`)
  }

  return (
    <div
      className={
        inline
          ? 'w-full rounded-2xl border border-border bg-surface p-3.5'
          : 'w-72 rounded-xl border border-border bg-surface p-3 shadow-lg'
      }
    >
      <div className="mb-2 flex items-center justify-between">
        <button
          type="button"
          onClick={() => setMonth((prev) => shiftMonthKey(prev, -1))}
          className="rounded-lg p-1 text-muted hover:bg-raised hover:text-fg"
          aria-label="前の月"
        >
          <ChevronLeft className="h-4 w-4" />
        </button>
        <div className="text-sm font-medium">
          {y}年 {m}月
        </div>
        <button
          type="button"
          onClick={() => setMonth((prev) => shiftMonthKey(prev, 1))}
          className="rounded-lg p-1 text-muted hover:bg-raised hover:text-fg"
          aria-label="次の月"
        >
          <ChevronRight className="h-4 w-4" />
        </button>
      </div>
      <div className="grid grid-cols-7 gap-1 text-center text-[11px] text-muted">
        {HEADERS.map((h) => (
          <div key={h} className="py-1">
            {h}
          </div>
        ))}
      </div>
      <div className="grid grid-cols-7 gap-1">
        {cells.map((iso, idx) => {
          if (!iso) return <div key={`empty-${idx}`} />
          const info = daysMap[iso]
          const isSelected = iso === selectedDate
          const isToday = iso === today
          const hasDeadline = Boolean(info && info.deadline_count > 0)
          const hasEvent = Boolean(info && info.event_count > 0)
          const hasEntry = Boolean(info && (info.has_entry || info.mit_total > 0))
          const dayNum = Number(iso.slice(-2))
          const titleParts = [`${y}年${m}月${dayNum}日`]
          if (info?.deadline_count) titleParts.push(`締切 ${info.deadline_count}件`)
          if (info?.event_count) titleParts.push(`予定 ${info.event_count}件`)
          if (info?.mit_total) titleParts.push(`MIT ${info.mit_done}/${info.mit_total}`)
          if (info?.has_entry) titleParts.push('記録あり')
          const labelText = titleParts.join('、')
          return (
            <button
              key={iso}
              type="button"
              title={labelText}
              aria-label={labelText}
              aria-pressed={isSelected}
              onClick={() => onSelect(iso)}
              className={`relative flex h-9 flex-col items-center justify-center rounded-lg text-xs transition ${
                isSelected
                  ? 'bg-accent font-semibold text-accent-fg'
                  : isToday
                    ? 'border border-accent/60 font-medium text-fg hover:bg-raised'
                    : 'text-fg hover:bg-raised'
              }`}
            >
              <span>{Number(iso.slice(-2))}</span>
              {(hasDeadline || hasEvent || hasEntry) && (
                <span className="mt-0.5 flex items-center gap-0.5" aria-hidden>
                  {hasDeadline && (
                    <span className={`h-1.5 w-1.5 rounded-full ${isSelected ? 'bg-accent-fg' : 'bg-danger'}`} />
                  )}
                  {hasEvent && (
                    <span className={`h-1 w-1 rounded-full ${isSelected ? 'bg-accent-fg/80' : 'bg-accent'}`} />
                  )}
                  {!hasDeadline && !hasEvent && hasEntry && (
                    <span className={`h-1 w-1 rounded-full ${isSelected ? 'bg-accent-fg/60' : 'bg-muted'}`} />
                  )}
                </span>
              )}
            </button>
          )
        })}
      </div>
      {inline && (
        <div className="mt-2.5 flex flex-wrap items-center justify-end gap-3 border-t border-border pt-2 text-[10px] text-muted">
          <span className="inline-flex items-center gap-1">
            <span className="h-1.5 w-1.5 rounded-full bg-danger" />
            締切
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="h-1 w-1 rounded-full bg-accent" />
            予定
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="h-1 w-1 rounded-full bg-muted" />
            記録
          </span>
        </div>
      )}
    </div>
  )
}
