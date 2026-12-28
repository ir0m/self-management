import { useCallback, useEffect, useState } from 'react'
import { Check, Copy, Lightbulb, Send, Trash2 } from 'lucide-react'
import { api, type MemoKind, type MemoStatus, type QuickMemo } from '../api'
import { todayISO } from '../dates'

const KIND_META: Record<MemoKind, { label: string; tone: string }> = {
  idea: { label: 'プロダクト案', tone: 'bg-accent/15 text-accent' },
  poll: { label: 'SNS・アンケート', tone: 'bg-warn/15 text-warn' },
  note: { label: 'メモ', tone: 'bg-raised text-muted' },
}

const STATUS_META: Record<MemoStatus, { label: string; next: MemoStatus; nextLabel: string }> = {
  stock: { label: 'ストック', next: 'drafted', nextLabel: '下書き済にする' },
  drafted: { label: '下書き済', next: 'published', nextLabel: '投稿済にする' },
  published: { label: '投稿済', next: 'stock', nextLabel: 'ストックへ戻す' },
}

export function StockView() {
  const [memos, setMemos] = useState<QuickMemo[]>([])
  const [kindFilter, setKindFilter] = useState<MemoKind | 'all'>('all')
  const [statusFilter, setStatusFilter] = useState<MemoStatus | 'all'>('stock')
  const [content, setContent] = useState('')
  const [newKind, setNewKind] = useState<MemoKind>('idea')
  const [copiedId, setCopiedId] = useState<number | null>(null)
  const [loading, setLoading] = useState(true)

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const list = await api.listMemos({
        kind: kindFilter === 'all' ? undefined : kindFilter,
        status: statusFilter === 'all' ? undefined : statusFilter,
      })
      setMemos(list)
    } finally {
      setLoading(false)
    }
  }, [kindFilter, statusFilter])

  useEffect(() => {
    void load()
  }, [load])

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!content.trim()) return
    await api.addMemo(todayISO(), content.trim(), newKind)
    setContent('')
    await load()
  }

  const handleAdvanceStatus = async (memo: QuickMemo) => {
    const next = STATUS_META[memo.status].next
    await api.updateMemo(memo.id, { status: next })
    await load()
  }

  const handleDelete = async (id: number) => {
    await api.deleteMemo(id)
    setMemos((prev) => prev.filter((m) => m.id !== id))
  }

  const handleCopy = async (memo: QuickMemo) => {
    try {
      await navigator.clipboard.writeText(memo.content)
      setCopiedId(memo.id)
      window.setTimeout(() => setCopiedId((cur) => (cur === memo.id ? null : cur)), 1800)
    } catch {
      /* clipboard optional */
    }
  }

  return (
    <div className="mx-auto max-w-4xl space-y-5">
      <div className="flex items-center gap-2">
        <Lightbulb className="h-5 w-5 text-accent" />
        <div>
          <h1 className="text-lg font-semibold">ネタ帳（プロダクト案・SNS・気づき）</h1>
          <p className="text-xs text-muted">移動中に記録したアイデアやアンケート案を整理し、Omni で記事・SNS 投稿へ整形します。</p>
        </div>
      </div>

      {/* Quick Capture */}
      <form onSubmit={handleAdd} className="space-y-2.5 rounded-2xl border border-border bg-surface p-4">
        <div className="flex flex-wrap gap-1.5">
          {(['idea', 'poll', 'note'] as MemoKind[]).map((k) => (
            <button
              key={k}
              type="button"
              onClick={() => setNewKind(k)}
              aria-pressed={newKind === k}
              className={`rounded-lg px-2.5 py-1 text-xs font-medium transition ${
                newKind === k ? 'bg-accent text-accent-fg' : 'bg-bg text-muted hover:text-fg'
              }`}
            >
              {KIND_META[k].label}
            </button>
          ))}
        </div>
        <div className="flex gap-2">
          <input
            value={content}
            onChange={(e) => setContent(e.target.value)}
            placeholder="プロダクト案・開発の気づき・SNSアンケート案を即メモ…"
            className="ir-field flex-1"
          />
          <button type="submit" disabled={!content.trim()} className="ir-action shrink-0">
            <Send className="h-3.5 w-3.5" />
            <span>追加</span>
          </button>
        </div>
      </form>

      {/* Filters */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap gap-1.5" role="group" aria-label="種別フィルタ">
          {(['all', 'idea', 'poll', 'note'] as const).map((k) => (
            <button
              key={k}
              type="button"
              onClick={() => setKindFilter(k)}
              className={`rounded-lg border px-2.5 py-1 text-xs ${
                kindFilter === k ? 'border-accent bg-accent/10 font-medium text-accent' : 'border-border bg-bg text-muted hover:text-fg'
              }`}
            >
              {k === 'all' ? 'すべて' : KIND_META[k].label}
            </button>
          ))}
        </div>
        <div className="flex flex-wrap gap-1.5" role="group" aria-label="状態フィルタ">
          {(['stock', 'drafted', 'published', 'all'] as const).map((st) => (
            <button
              key={st}
              type="button"
              onClick={() => setStatusFilter(st)}
              className={`rounded-lg border px-2.5 py-1 text-xs ${
                statusFilter === st ? 'border-accent bg-accent/10 font-medium text-accent' : 'border-border bg-bg text-muted hover:text-fg'
              }`}
            >
              {st === 'all' ? '全状態' : STATUS_META[st].label}
            </button>
          ))}
        </div>
      </div>

      {/* List */}
      {loading ? (
        <p className="text-sm text-muted">読み込み中…</p>
      ) : memos.length === 0 ? (
        <p className="rounded-2xl border border-dashed border-border p-8 text-center text-sm text-muted">
          該当するストックはまだありません。上のフォームまたは「今日」のひとことメモから追加できます。
        </p>
      ) : (
        <div className="space-y-2.5">
          {memos.map((memo) => (
            <article key={memo.id} className="rounded-2xl border border-border bg-surface p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <span className={`rounded-md px-2 py-0.5 font-medium ${KIND_META[memo.kind]?.tone ?? 'bg-raised text-muted'}`}>
                    {KIND_META[memo.kind]?.label ?? memo.kind}
                  </span>
                  <span className="rounded-md border border-border bg-bg px-2 py-0.5 text-muted">
                    {STATUS_META[memo.status]?.label ?? memo.status}
                  </span>
                  <span className="font-mono text-muted">{memo.entry_date}</span>
                </div>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => handleCopy(memo)}
                    className="inline-flex items-center gap-1 rounded-lg border border-border bg-bg px-2 py-1 text-xs text-muted hover:text-fg"
                    title="Omni へ貼り付けるためにコピー"
                  >
                    {copiedId === memo.id ? <Check className="h-3.5 w-3.5 text-ok" /> : <Copy className="h-3.5 w-3.5" />}
                    <span>{copiedId === memo.id ? 'コピー済' : 'コピー'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => handleAdvanceStatus(memo)}
                    className="rounded-lg border border-border bg-bg px-2.5 py-1 text-xs text-accent hover:bg-raised"
                  >
                    {STATUS_META[memo.status]?.nextLabel ?? '更新'}
                  </button>
                  <button
                    type="button"
                    onClick={() => handleDelete(memo.id)}
                    className="rounded p-1 text-muted hover:bg-raised hover:text-danger"
                    aria-label="ネタを削除"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
              <p className="mt-2 whitespace-pre-wrap break-words text-sm text-fg">{memo.content}</p>
            </article>
          ))}
        </div>
      )}
    </div>
  )
}
