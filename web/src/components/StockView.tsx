import { useCallback, useEffect, useState } from 'react'
import { Check, Copy, ExternalLink, FileText, Lightbulb, Send, Sparkles, Trash2, Workflow } from 'lucide-react'
import { api, type MemoKind, type MemoStatus, type QuickMemo, type StockFormatResponse } from '../api'
import { todayISO } from '../dates'
import { Markdown } from './Markdown'
import { defaultPortfolioOrigin, defaultWorkspaceOrigin } from './OmniLink'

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

export interface IncomingStockDraft {
  content: string
  kind: MemoKind
}

export function StockView({
  aiConfigured = false,
  initialDraft = null,
  onConsumeDraft,
}: {
  aiConfigured?: boolean
  initialDraft?: IncomingStockDraft | null
  onConsumeDraft?: () => void
}) {
  const [memos, setMemos] = useState<QuickMemo[]>([])
  const [kindFilter, setKindFilter] = useState<MemoKind | 'all'>('all')
  const [statusFilter, setStatusFilter] = useState<MemoStatus | 'all'>('stock')
  const [content, setContent] = useState('')
  const [newKind, setNewKind] = useState<MemoKind>('idea')
  const [copiedId, setCopiedId] = useState<number | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [formattingIds, setFormattingIds] = useState<Set<number>>(() => new Set())
  const [formattedMap, setFormattedMap] = useState<Record<number, StockFormatResponse>>({})

  useEffect(() => {
    if (!initialDraft) return
    setContent(initialDraft.content)
    setNewKind(initialDraft.kind)
    onConsumeDraft?.()
  }, [initialDraft, onConsumeDraft])

  const load = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const list = await api.listMemos({
        kind: kindFilter === 'all' ? undefined : kindFilter,
        status: statusFilter === 'all' ? undefined : statusFilter,
      })
      setMemos(list)
    } catch (err) {
      setError((err as Error).message || 'ネタ帳を読み込めませんでした')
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
    const prevStatus = memo.status
    const next = STATUS_META[memo.status].next
    setError(null)
    setMemos((prev) => prev.map((m) => (m.id === memo.id ? { ...m, status: next } : m)))
    try {
      await api.updateMemo(memo.id, { status: next })
      await load()
    } catch (err) {
      setMemos((prev) => prev.map((m) => (m.id === memo.id ? { ...m, status: prevStatus } : m)))
      setError((err as Error).message || 'ステータスを更新できませんでした')
    }
  }

  const handleDelete = async (id: number) => {
    await api.deleteMemo(id)
    setMemos((prev) => prev.filter((m) => m.id !== id))
  }

  const handleCopyText = async (id: number, text: string) => {
    try {
      await navigator.clipboard.writeText(text)
      setCopiedId(id)
      window.setTimeout(() => setCopiedId((cur) => (cur === id ? null : cur)), 1800)
    } catch { /* ignore */ }
  }

  const openInWorkspace = (memo: QuickMemo) => {
    const firstLine = memo.content.trim().split('\n')[0].slice(0, 60)
    const params = new URLSearchParams({
      mode: 'stock',
      kind: memo.kind,
      project: 'core/irom-portfolio',
      title: firstLine,
      body: memo.content,
      origin: location.origin,
    })
    window.open(`${defaultWorkspaceOrigin()}/#/from-journal?${params.toString()}`, '_blank', 'noopener')
  }

  const openInPortfolio = (title: string, body: string, category: 'dev' | 'study' | 'memo' = 'dev', summary = '') => {
    const params = new URLSearchParams({ title, category, summary, body })
    window.open(`${defaultPortfolioOrigin()}/admin#draft?${params.toString()}`, '_blank', 'noopener')
  }

  const handleFormatAI = async (memo: QuickMemo, target: 'sns' | 'article') => {
    if (formattingIds.has(memo.id)) return
    setFormattingIds((prev) => new Set(prev).add(memo.id))
    setError(null)
    try {
      const res = await api.formatStockMemo({
        memo_id: memo.id,
        content: memo.content,
        target,
        mark_drafted: false,
      })
      setFormattedMap((prev) => ({ ...prev, [memo.id]: res }))
    } catch (err) {
      setError((err as Error).message || 'AI 整形に失敗しました')
    } finally {
      setFormattingIds((prev) => {
        const next = new Set(prev)
        next.delete(memo.id)
        return next
      })
    }
  }

  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <div className="flex items-center gap-3">
        <Lightbulb className="h-5 w-5 text-accent" aria-hidden="true" />
        <div>
          <h1 className="text-xl font-semibold">ネタ帳（プロダクト案・SNS・気づき）</h1>
          <p className="text-xs text-muted">
            アイデアや記事メモを整理し、AI 整形・Workspace での執筆・Portfolio 下書きへそのまま送れます。
          </p>
        </div>
      </div>

      {error && (
        <div role="alert" className="flex items-center justify-between gap-3 rounded-lg border border-danger/40 bg-surface px-4 py-3 text-sm text-danger">
          <span>{error}</span>
          <button type="button" onClick={() => void load()} className="rounded border border-border px-3 py-1 text-xs text-fg">
            再読込
          </button>
        </div>
      )}

      {/* Quick Capture */}
      <form onSubmit={handleAdd} className="space-y-3 rounded-xl border border-border bg-surface p-4">
        <div className="flex flex-wrap gap-2">
          {(['idea', 'poll', 'note'] as MemoKind[]).map((k) => (
            <button
              key={k}
              type="button"
              onClick={() => setNewKind(k)}
              aria-pressed={newKind === k}
              className={`rounded-lg px-3 py-1.5 text-xs font-medium transition ${
                newKind === k ? 'bg-accent text-accent-fg' : 'bg-bg text-muted hover:text-fg'
              }`}
            >
              {KIND_META[k].label}
            </button>
          ))}
        </div>
        <div className="flex gap-2">
          <textarea
            rows={2}
            value={content}
            onChange={(e) => setContent(e.target.value)}
            placeholder="プロダクト案・開発の気づき・SNSアンケート案をメモ…"
            className="ir-field flex-1 resize-y"
          />
          <button type="submit" disabled={!content.trim()} className="ir-action shrink-0 self-end">
            <Send className="h-3.5 w-3.5" aria-hidden="true" />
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
              aria-pressed={kindFilter === k}
              onClick={() => setKindFilter(k)}
              className={`rounded-lg border px-3 py-1.5 text-xs ${
                kindFilter === k ? 'border-accent bg-accent/10 font-semibold text-accent' : 'border-border bg-bg text-muted hover:text-fg'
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
              aria-pressed={statusFilter === st}
              onClick={() => setStatusFilter(st)}
              className={`rounded-lg border px-3 py-1.5 text-xs ${
                statusFilter === st ? 'border-accent bg-accent/10 font-semibold text-accent' : 'border-border bg-bg text-muted hover:text-fg'
              }`}
            >
              {st === 'all' ? '全状態' : STATUS_META[st].label}
            </button>
          ))}
        </div>
      </div>

      {/* List */}
      {loading ? (
        <div className="space-y-3" aria-busy="true">
          <div className="ir-skeleton h-24 w-full" />
          <div className="ir-skeleton h-24 w-full" />
        </div>
      ) : memos.length === 0 ? (
        <p className="ir-empty text-sm">
          該当するストックはまだありません。上のフォーム・今日のひとことメモ・YourFeed から追加できます。
        </p>
      ) : (
        <div className="space-y-3">
          {memos.map((memo) => {
            const draft = formattedMap[memo.id]
            const busy = formattingIds.has(memo.id)
            const firstLine = memo.content.trim().split('\n')[0].slice(0, 80)
            return (
              <article key={memo.id} className="space-y-3 rounded-xl border border-border bg-surface p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <span className={`rounded px-2 py-0.5 font-medium ${KIND_META[memo.kind]?.tone ?? 'bg-raised text-muted'}`}>
                      {KIND_META[memo.kind]?.label ?? memo.kind}
                    </span>
                    <span className="rounded border border-border bg-bg px-2 py-0.5 text-muted">
                      {STATUS_META[memo.status]?.label ?? memo.status}
                    </span>
                    <span className="ir-num font-mono text-muted">{memo.entry_date}</span>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => openInWorkspace(memo)}
                      className="inline-flex items-center gap-1 rounded-lg border border-border bg-bg px-2.5 py-1 text-xs font-medium text-accent hover:bg-raised"
                    >
                      <Workflow className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Workspace に移動</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => openInPortfolio(firstLine, memo.content, memo.kind === 'idea' ? 'dev' : 'memo')}
                      className="inline-flex items-center gap-1 rounded-lg border border-border bg-bg px-2.5 py-1 text-xs text-fg hover:bg-raised"
                    >
                      <FileText className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Portfolio 下書き</span>
                    </button>
                    {aiConfigured && (
                      <>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleFormatAI(memo, 'sns')}
                          className="inline-flex items-center gap-1 rounded-lg border border-border bg-bg px-2.5 py-1 text-xs text-fg hover:bg-raised disabled:opacity-50"
                        >
                          <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>{busy ? '整形中…' : 'SNS整形'}</span>
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleFormatAI(memo, 'article')}
                          className="inline-flex items-center gap-1 rounded-lg border border-border bg-bg px-2.5 py-1 text-xs text-fg hover:bg-raised disabled:opacity-50"
                        >
                          <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>記事化</span>
                        </button>
                      </>
                    )}
                    <button
                      type="button"
                      onClick={() => void handleCopyText(memo.id, memo.content)}
                      className="inline-flex items-center gap-1 rounded-lg border border-border bg-bg px-2 py-1 text-xs text-muted hover:text-fg"
                    >
                      {copiedId === memo.id ? <Check className="h-3.5 w-3.5 text-ok" /> : <Copy className="h-3.5 w-3.5" />}
                      <span>{copiedId === memo.id ? 'コピー済' : 'コピー'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleAdvanceStatus(memo)}
                      className="rounded-lg border border-border bg-bg px-2.5 py-1 text-xs text-accent hover:bg-raised"
                    >
                      {STATUS_META[memo.status]?.nextLabel ?? '更新'}
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleDelete(memo.id)}
                      className="rounded p-1.5 text-muted hover:bg-raised hover:text-danger"
                      aria-label="ネタを削除"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
                <p className="whitespace-pre-wrap break-words text-sm text-fg">{memo.content}</p>

                {draft && (
                  <div className="space-y-2 rounded-lg border border-border bg-bg p-3">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted">
                      <span>{draft.target === 'article' ? `AI 記事ドラフト：${draft.title || ''}` : 'AI SNS 整形案'}</span>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => void handleCopyText(memo.id * 1000 + 1, draft.body_md || draft.formatted_md || '')}
                          className="rounded border border-border px-2 py-1 text-xs text-fg hover:bg-raised"
                        >
                          ドラフトをコピー
                        </button>
                        {draft.target === 'article' && (
                          <button
                            type="button"
                            onClick={() =>
                              openInPortfolio(
                                draft.title || firstLine,
                                draft.body_md || '',
                                draft.category || 'dev',
                                draft.summary || '',
                              )
                            }
                            className="inline-flex items-center gap-1 rounded bg-accent px-2.5 py-1 text-xs font-medium text-accent-fg"
                          >
                            <ExternalLink className="h-3 w-3" aria-hidden="true" />
                            <span>Portfolio 管理へ送る</span>
                          </button>
                        )}
                      </div>
                    </div>
                    <Markdown content={draft.body_md || draft.formatted_md || ''} className="text-sm" />
                  </div>
                )}
              </article>
            )
          })}
        </div>
      )}
    </div>
  )
}
