import { useEffect, useState } from 'react'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import { api, type CalendarDay } from '../api'
import { monthKeyForISO, shiftMonthKey, todayISO } from '../dates'

const HEADERS = ['日', '月', '火', '水', '木', '金', '土']

export function MiniCalendar({
  selectedDate,
  onSelect,
}: {
  selectedDate: string
  onSelect: (date: string) => void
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
  }, [month])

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
    <div className="w-72 rounded-xl border border-border bg-surface p-3 shadow-lg">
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
          return (
            <button
              key={iso}
              type="button"
              onClick={() => onSelect(iso)}
              className={`relative flex h-8 flex-col items-center justify-center rounded-lg text-xs transition ${
                isSelected
                  ? 'bg-accent font-semibold text-accent-fg'
                  : isToday
                    ? 'border border-accent/60 font-medium text-fg hover:bg-raised'
                    : 'text-fg hover:bg-raised'
              }`}
            >
              <span>{Number(iso.slice(-2))}</span>
              {info?.has_entry && (
                <span
                  className={`absolute bottom-1 h-1 w-1 rounded-full ${
                    isSelected ? 'bg-accent-fg' : 'bg-accent'
                  }`}
                />
              )}
            </button>
          )
        })}
      </div>
    </div>
  )
}
