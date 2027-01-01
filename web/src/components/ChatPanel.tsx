import { useEffect, useRef, useState } from 'react'
import { Check, Loader2, Plus, Send, Sparkles, Target, Trash2, Wand2, X } from 'lucide-react'
import {
  api,
  streamChat,
  type ChatMessage,
  type MorningBriefResponse,
  type TaskCategory,
} from '../api'
import { Markdown } from './Markdown'

const STARTERS = [
  '書き出しの内容から今日の MIT を 3 つに絞りたい',
  '頭の中のモヤモヤを整理して次の一手を決めたい',
  '今日の振り返りを YWT にまとめたい',
]

const DEBUG_STARTERS = [
  '手が止まっているので 5 分でできる最初の一歩を決めたい',
  '別件に脱線してしまったので元の MIT に戻りたい',
]

const CAT_LABEL: Record<TaskCategory, string> = {
  dev: '開発',
  inshi: '院試',
  life: '生活',
}

export function ChatPanel({
  scopeType,
  scopeKey,
  aiConfigured,
  canAddMoreMit = true,
  onClose,
  onBeforeAI,
  onAddMitCandidate,
  onTriggerYwtDraft,
}: {
  scopeType: 'daily' | 'weekly'
  scopeKey: string
  aiConfigured: boolean
  canAddMoreMit?: boolean
  onClose?: () => void
  onBeforeAI?: () => Promise<void>
  onAddMitCandidate?: (title: string, category: TaskCategory, asMit: boolean) => Promise<boolean>
  onTriggerYwtDraft?: () => Promise<boolean>
}) {
  const [messages, setMessages] = useState<ChatMessage[]>([])
  const [streamingText, setStreamingText] = useState('')
  const [input, setInput] = useState('')
  const [chatMode, setChatMode] = useState<'default' | 'debug_3min'>('default')
  const [sending, setSending] = useState(false)
  const [clearing, setClearing] = useState(false)
  const [extractingMit, setExtractingMit] = useState(false)
  const [extractingYwt, setExtractingYwt] = useState(false)
  const [mitBrief, setMitBrief] = useState<MorningBriefResponse | null>(null)
  const [addedCands, setAddedCands] = useState<Record<string, boolean>>({})
  const [addingCands, setAddingCands] = useState<Set<string>>(() => new Set())
  const [ywtNotice, setYwtNotice] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const bottomRef = useRef<HTMLDivElement>(null)
  const activeControllersRef = useRef<Set<AbortController>>(new Set())
  const addingCandsRef = useRef<Set<string>>(new Set())
  const scopeGenRef = useRef(0)
  const historyGenRef = useRef(0)

  const abortAllRequests = () => {
    for (const ctrl of activeControllersRef.current) ctrl.abort()
    activeControllersRef.current.clear()
  }

  useEffect(() => {
    abortAllRequests()
    const gen = ++scopeGenRef.current
    const hGen = ++historyGenRef.current
    setMessages([])
    setStreamingText('')
    setSending(false)
    setClearing(false)
    setMitBrief(null)
    setAddedCands({})
    addingCandsRef.current.clear()
    setAddingCands(new Set())
    setYwtNotice(null)
    setError(null)
    setExtractingMit(false)
    setExtractingYwt(false)
    api
      .listChat(scopeType, scopeKey)
      .then((list) => {
        if (scopeGenRef.current === gen && historyGenRef.current === hGen) setMessages(list)
      })
      .catch(() => {})
    return () => {
      abortAllRequests()
    }
  }, [scopeType, scopeKey])

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' })
  }, [messages.length, streamingText])

  const sendMessage = async (textOverride?: string) => {
    const content = (textOverride ?? input).trim()
    if (!content || sending || clearing) return
    const gen = scopeGenRef.current
    historyGenRef.current += 1
    setError(null)
    if (!textOverride) setInput('')
    setSending(true)
    setStreamingText('')
    const controller = new AbortController()
    activeControllersRef.current.add(controller)

    let pendingUserAdded = false
    const tempId = -Date.now()
    setMessages((prev) => [
      ...prev,
      {
        id: tempId,
        scope_type: scopeType,
        scope_key: scopeKey,
        role: 'user',
        content,
        provider: null,
        model: null,
        created_at: Date.now(),
      },
    ])

    try {
      await onBeforeAI?.()
      if (scopeGenRef.current !== gen || controller.signal.aborted) return
      await streamChat(
        scopeType,
        scopeKey,
        content,
        {
          onUser: (savedUser) => {
            if (scopeGenRef.current !== gen) return
            pendingUserAdded = true
            setMessages((prev) => prev.map((m) => (m.id === tempId ? savedUser : m)))
          },
          onDelta: (delta) => {
            if (scopeGenRef.current !== gen) return
            setStreamingText((prev) => prev + delta)
          },
          onDone: (savedAssistant) => {
            if (scopeGenRef.current !== gen) return
            setStreamingText('')
            setMessages((prev) => [...prev, savedAssistant])
          },
          onError: (msg) => {
            if (scopeGenRef.current !== gen) return
            setError(msg)
            setStreamingText('')
            if (!pendingUserAdded) {
              setMessages((prev) => prev.filter((m) => m.id !== tempId))
            }
          },
        },
        controller.signal,
        { mode: chatMode },
      )
    } catch (err) {
      if ((err as Error).name !== 'AbortError' && scopeGenRef.current === gen) {
        setError((err as Error).message || '送信に失敗しました')
        if (!pendingUserAdded) {
          setMessages((prev) => prev.filter((m) => m.id !== tempId))
        }
      }
    } finally {
      activeControllersRef.current.delete(controller)
      if (scopeGenRef.current === gen) setSending(false)
    }
  }

  const handleExtractMit = async () => {
    if (scopeType !== 'daily' || extractingMit || sending || clearing) return
    const gen = scopeGenRef.current
    setExtractingMit(true)
    setError(null)
    try {
      await onBeforeAI?.()
      if (scopeGenRef.current !== gen) return
      const res = await api.morningBrief(scopeKey)
      if (scopeGenRef.current !== gen) return
      setMitBrief(res)
      setAddedCands({})
    } catch (err) {
      if (scopeGenRef.current === gen) {
        setError((err as Error).message || 'MIT 候補の抽出に失敗しました')
      }
    } finally {
      if (scopeGenRef.current === gen) setExtractingMit(false)
    }
  }

  const handleReflectYwt = async () => {
    if (scopeType !== 'daily' || extractingYwt || sending || clearing || !onTriggerYwtDraft) return
    const gen = scopeGenRef.current
    setExtractingYwt(true)
    setError(null)
    setYwtNotice(null)
    try {
      const ok = await onTriggerYwtDraft()
      if (scopeGenRef.current === gen && ok) setYwtNotice('YWT 欄へ下書きを反映しました')
    } catch (err) {
      if (scopeGenRef.current === gen) {
        setError((err as Error).message || 'YWT への反映に失敗しました')
      }
    } finally {
      if (scopeGenRef.current === gen) setExtractingYwt(false)
    }
  }

  const handleClear = async () => {
    if (clearing || sending || extractingMit || extractingYwt) return
    abortAllRequests()
    const gen = ++scopeGenRef.current
    setClearing(true)
    setError(null)
    try {
      await api.clearChat(scopeType, scopeKey)
      if (scopeGenRef.current !== gen) return
      setMessages([])
      setStreamingText('')
      setMitBrief(null)
      setAddedCands({})
      setYwtNotice(null)
    } catch (err) {
      if (scopeGenRef.current === gen) {
        setError((err as Error).message || '履歴のクリアに失敗しました')
      }
    } finally {
      if (scopeGenRef.current === gen) setClearing(false)
    }
  }

  const busyAny = sending || clearing || extractingMit || extractingYwt

  return (
    <div className="flex h-full flex-col rounded-2xl border border-border bg-surface">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-3">
        <div className="flex items-center gap-2">
          <Sparkles className="h-4 w-4 text-accent" />
          <h2 className="text-sm font-semibold">AI 壁打ち</h2>
        </div>
        <div className="flex items-center gap-1">
          {messages.length > 0 && (
            <button
              type="button"
              disabled={busyAny}
              onClick={() => void handleClear()}
              className="rounded-lg p-1.5 text-muted hover:bg-raised hover:text-danger disabled:opacity-40"
              title="壁打ち履歴をクリア"
              aria-label="壁打ち履歴をクリア"
            >
              <Trash2 className="h-3.5 w-3.5" />
            </button>
          )}
          {onClose && (
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg p-1.5 text-muted hover:bg-raised hover:text-fg"
              aria-label="壁打ちパネルを閉じる"
            >
              <X className="h-4 w-4" />
            </button>
          )}
        </div>
      </div>

      {scopeType === 'daily' && (
        <div className="space-y-2 border-b border-border px-4 py-2.5 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex gap-1" role="group" aria-label="壁打ちモード">
              <button
                type="button"
                onClick={() => setChatMode('default')}
                aria-pressed={chatMode === 'default'}
                className={`rounded-md px-2.5 py-1 font-medium ${
                  chatMode === 'default' ? 'bg-raised text-fg' : 'text-muted hover:text-fg'
                }`}
              >
                通常壁打ち
              </button>
              <button
                type="button"
                onClick={() => setChatMode('debug_3min')}
                aria-pressed={chatMode === 'debug_3min'}
                className={`rounded-md px-2.5 py-1 font-medium ${
                  chatMode === 'debug_3min' ? 'bg-accent text-accent-fg' : 'text-muted hover:text-fg'
                }`}
              >
                3分デバッグ
              </button>
            </div>
            <span className="text-[11px] text-muted">書き出しを参照中</span>
          </div>
          {aiConfigured && (
            <div className="flex flex-wrap gap-1.5">
              <button
                type="button"
                onClick={() => void handleExtractMit()}
                disabled={busyAny}
                className="inline-flex items-center gap-1 rounded-lg border border-border bg-bg px-2.5 py-1 text-xs font-medium text-fg hover:bg-raised disabled:opacity-50"
              >
                {extractingMit ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Target className="h-3.5 w-3.5 text-accent" />}
                <span>MIT 候補を抽出</span>
              </button>
              <button
                type="button"
                onClick={() => void handleReflectYwt()}
                disabled={busyAny}
                className="inline-flex items-center gap-1 rounded-lg border border-border bg-bg px-2.5 py-1 text-xs font-medium text-fg hover:bg-raised disabled:opacity-50"
              >
                {extractingYwt ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Wand2 className="h-3.5 w-3.5 text-accent" />}
                <span>YWT に反映</span>
              </button>
            </div>
          )}
        </div>
      )}

      {!aiConfigured && (
        <div className="m-3 rounded-xl border border-border bg-raised/60 p-3 text-xs leading-relaxed text-muted">
          AI プロバイダが未設定です。`.env` にサブスクリプション CLI（`JOURNAL_ALLOW_CODEX_SUBSCRIPTION=true` 等）または API キー / Ollama を設定すると壁打ちと MIT / YWT 反映が使えます。
        </div>
      )}

      <div className="flex-1 space-y-3 overflow-y-auto px-4 py-3">
        {messages.length === 0 && !streamingText && (
          <div className="space-y-2 py-4 text-center">
            <p className="text-xs text-muted">
              エクスプレッシブ・ライティングを参照して思考を整理し、MIT と YWT へ反映します。
            </p>
            {aiConfigured && (
              <div className="flex flex-wrap justify-center gap-1.5 pt-2">
                {(chatMode === 'debug_3min' ? DEBUG_STARTERS : STARTERS).map((s) => (
                  <button
                    key={s}
                    type="button"
                    disabled={busyAny}
                    onClick={() => void sendMessage(s)}
                    className="rounded-full border border-border bg-bg px-3 py-1.5 text-xs text-fg hover:border-accent hover:text-accent disabled:opacity-40"
                  >
                    {s}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}

        {messages.map((m) => (
          <div key={m.id} className={`flex ${m.role === 'user' ? 'justify-end' : 'justify-start'}`}>
            <div
              className={`max-w-[88%] break-words [overflow-wrap:anywhere] rounded-2xl px-3.5 py-2.5 text-sm ${
                m.role === 'user'
                  ? 'bg-accent text-accent-fg whitespace-pre-wrap'
                  : 'border border-border bg-bg text-fg'
              }`}
            >
              {m.role === 'user' ? m.content : <Markdown content={m.content} />}
            </div>
          </div>
        ))}

        {streamingText && (
          <div className="flex justify-start">
            <div className="max-w-[88%] break-words [overflow-wrap:anywhere] rounded-2xl border border-border bg-bg px-3.5 py-2.5 text-sm text-fg">
              <Markdown content={streamingText} />
            </div>
          </div>
        )}

        {mitBrief && onAddMitCandidate && (
          <div className="space-y-2 rounded-xl border border-accent/30 bg-accent/5 p-3">
            <div className="text-xs font-semibold text-accent">抽出された MIT 候補</div>
            {mitBrief.brief_md && (
              <div className="break-words [overflow-wrap:anywhere] text-xs text-fg">
                <Markdown content={mitBrief.brief_md} />
              </div>
            )}
            <div className="space-y-1.5">
              {mitBrief.mit_candidates.map((cand) => {
                const key = `${cand.category}:${cand.title}`
                const added = addedCands[key]
                const adding = addingCands.has(key)
                return (
                  <div key={key} className="flex items-center justify-between gap-2 text-xs">
                    <div className="min-w-0 flex-1 break-words [overflow-wrap:anywhere]">
                      <span className="mr-1 rounded bg-raised px-1 py-0.5 text-[10px] text-muted">
                        {CAT_LABEL[cand.category]}
                      </span>
                      <span className="text-fg">{cand.title}</span>
                    </div>
                    <button
                      type="button"
                      disabled={added || adding}
                      onClick={async () => {
                        if (addingCandsRef.current.has(key)) return
                        const gen = scopeGenRef.current
                        addingCandsRef.current.add(key)
                        setAddingCands(new Set(addingCandsRef.current))
                        try {
                          const ok = await onAddMitCandidate(cand.title, cand.category, canAddMoreMit)
                          if (scopeGenRef.current === gen && ok) {
                            setAddedCands((prev) => ({ ...prev, [key]: true }))
                          }
                        } finally {
                          addingCandsRef.current.delete(key)
                          if (scopeGenRef.current === gen) {
                            setAddingCands(new Set(addingCandsRef.current))
                          }
                        }
                      }}
                      className="inline-flex shrink-0 items-center gap-1 rounded-md border border-border bg-surface px-2 py-1 text-[11px] font-medium hover:bg-raised disabled:opacity-60"
                    >
                      {added ? <Check className="h-3 w-3 text-ok" /> : <Plus className="h-3 w-3" />}
                      <span>{added ? '追加済' : canAddMoreMit ? 'MITに追加' : 'Inboxへ'}</span>
                    </button>
                  </div>
                )
              })}
            </div>
          </div>
        )}

        {ywtNotice && (
          <div role="status" aria-live="polite" className="rounded-xl border border-accent/30 bg-bg px-3 py-2 text-xs text-accent">
            {ywtNotice}
          </div>
        )}

        {error && (
          <div role="alert" className="rounded-xl border border-danger/40 bg-danger/10 px-3 py-2 text-xs text-danger">
            {error}
          </div>
        )}
        <div ref={bottomRef} />
      </div>

      <form
        onSubmit={(e) => {
          e.preventDefault()
          void sendMessage()
        }}
        className="border-t border-border p-3"
      >
        <div className="flex items-end gap-2">
          <textarea
            aria-label="壁打ちメッセージ入力"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault()
                void sendMessage()
              }
            }}
            rows={2}
            disabled={!aiConfigured || sending || clearing}
            placeholder={aiConfigured ? '書き出しをもとに壁打ち… (Enter で送信)' : 'AIプロバイダ未設定'}
            className="flex-1 resize-none rounded-xl border border-border bg-bg px-3 py-2 text-sm text-fg placeholder:text-muted focus:border-accent focus:outline-none disabled:opacity-60"
          />
          <button
            type="submit"
            disabled={!aiConfigured || sending || clearing || !input.trim()}
            className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-accent text-accent-fg hover:opacity-90 disabled:opacity-40"
            aria-label="送信"
          >
            {sending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
          </button>
        </div>
      </form>
    </div>
  )
}
