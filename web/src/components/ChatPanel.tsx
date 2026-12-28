import { useEffect, useRef, useState } from 'react'
import { Check, Loader2, Plus, Send, Sparkles, Trash2, X } from 'lucide-react'
import { api, streamChat, type ChatMessage } from '../api'
import { Markdown } from './Markdown'

const STARTERS = [
  '今日あったことを整理したい',
  '頭の中のモヤモヤを壁打ちしたい',
  '明日の優先順位を一緒に決めたい',
]

export function ChatPanel({
  scopeType,
  scopeKey,
  aiConfigured,
  onClose,
  onAppliedSummary,
  onAddSuggestedTask,
}: {
  scopeType: 'daily' | 'weekly'
  scopeKey: string
  aiConfigured: boolean
  onClose?: () => void
  onAppliedSummary?: (summaryMd: string) => void
  onAddSuggestedTask?: (title: string) => Promise<void>
}) {
  const [messages, setMessages] = useState<ChatMessage[]>([])
  const [streamingText, setStreamingText] = useState('')
  const [input, setInput] = useState('')
  const [sending, setSending] = useState(false)
  const [summarizing, setSummarizing] = useState(false)
  const [suggestedTasks, setSuggestedTasks] = useState<string[]>([])
  const [addedTasks, setAddedTasks] = useState<Record<string, boolean>>({})
  const [error, setError] = useState<string | null>(null)
  const bottomRef = useRef<HTMLDivElement>(null)
  const abortRef = useRef<AbortController | null>(null)

  useEffect(() => {
    let active = true
    setMessages([])
    setStreamingText('')
    setSuggestedTasks([])
    setAddedTasks({})
    setError(null)
    api
      .listChat(scopeType, scopeKey)
      .then((list) => {
        if (active) setMessages(list)
      })
      .catch(() => {})
    return () => {
      active = false
      abortRef.current?.abort()
    }
  }, [scopeType, scopeKey])

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' })
  }, [messages.length, streamingText])

  const sendMessage = async (textOverride?: string) => {
    const content = (textOverride ?? input).trim()
    if (!content || sending) return
    setError(null)
    if (!textOverride) setInput('')
    setSending(true)
    setStreamingText('')
    const controller = new AbortController()
    abortRef.current = controller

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
      await streamChat(
        scopeType,
        scopeKey,
        content,
        {
          onUser: (savedUser) => {
            pendingUserAdded = true
            setMessages((prev) => prev.map((m) => (m.id === tempId ? savedUser : m)))
          },
          onDelta: (delta) => {
            setStreamingText((prev) => prev + delta)
          },
          onDone: (savedAssistant) => {
            setStreamingText('')
            setMessages((prev) => [...prev, savedAssistant])
          },
          onError: (msg) => {
            setError(msg)
            setStreamingText('')
            if (!pendingUserAdded) {
              setMessages((prev) => prev.filter((m) => m.id !== tempId))
            }
          },
        },
        controller.signal,
      )
    } catch (err) {
      if ((err as Error).name !== 'AbortError') {
        setError((err as Error).message || '送信に失敗しました')
      }
    } finally {
      setSending(false)
      abortRef.current = null
    }
  }

  const handleSummarize = async () => {
    if (scopeType !== 'daily' || summarizing) return
    setSummarizing(true)
    setError(null)
    try {
      const res = await api.summarizeDay(scopeKey)
      setSuggestedTasks(res.suggested_tasks)
      onAppliedSummary?.(res.summary_md)
    } catch (err) {
      setError((err as Error).message || '要約の作成に失敗しました')
    } finally {
      setSummarizing(false)
    }
  }

  const handleClear = async () => {
    await api.clearChat(scopeType, scopeKey)
    setMessages([])
    setSuggestedTasks([])
    setError(null)
  }

  return (
    <div className="flex h-full flex-col rounded-2xl border border-border bg-surface">
      <div className="flex items-center justify-between border-b border-border px-4 py-3">
        <div className="flex items-center gap-2">
          <Sparkles className="h-4 w-4 text-accent" />
          <h2 className="text-sm font-semibold">壁打ちパートナー</h2>
        </div>
        <div className="flex items-center gap-1">
          {scopeType === 'daily' && aiConfigured && (
            <button
              type="button"
              onClick={handleSummarize}
              disabled={summarizing || sending}
              className="inline-flex items-center gap-1 rounded-lg border border-border bg-bg px-2.5 py-1 text-xs font-medium text-fg hover:bg-raised disabled:opacity-50"
              title="会話と今日の記録から要約とToDo候補を作成します"
            >
              {summarizing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5 text-accent" />}
              <span>要約・ToDo抽出</span>
            </button>
          )}
          {messages.length > 0 && (
            <button
              type="button"
              onClick={handleClear}
              className="rounded-lg p-1.5 text-muted hover:bg-raised hover:text-danger"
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

      {!aiConfigured && (
        <div className="m-3 rounded-xl border border-border bg-raised/60 p-3 text-xs leading-relaxed text-muted">
          AI プロバイダが未設定です。`.env` に OpenAI / Claude / Gemini / Ollama のいずれかを設定すると壁打ちと要約が使えます（日記・手帳・計画機能は AI なしでもそのまま使えます）。
        </div>
      )}

      <div className="flex-1 space-y-3 overflow-y-auto px-4 py-3">
        {messages.length === 0 && !streamingText && (
          <div className="space-y-2 py-4 text-center">
            <p className="text-xs text-muted">
              今日の質問回答やメモを踏まえて、考えを言葉にするお手伝いをします。
            </p>
            {aiConfigured && (
              <div className="flex flex-wrap justify-center gap-1.5 pt-2">
                {STARTERS.map((s) => (
                  <button
                    key={s}
                    type="button"
                    onClick={() => sendMessage(s)}
                    className="rounded-full border border-border bg-bg px-3 py-1.5 text-xs text-fg hover:border-accent hover:text-accent"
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
              className={`max-w-[88%] rounded-2xl px-3.5 py-2.5 text-sm ${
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
            <div className="max-w-[88%] rounded-2xl border border-border bg-bg px-3.5 py-2.5 text-sm text-fg">
              <Markdown content={streamingText} />
            </div>
          </div>
        )}

        {suggestedTasks.length > 0 && onAddSuggestedTask && (
          <div className="rounded-xl border border-accent/30 bg-accent/5 p-3">
            <div className="mb-2 text-xs font-semibold text-accent">抽出された ToDo 候補</div>
            <div className="space-y-1.5">
              {suggestedTasks.map((t) => {
                const added = addedTasks[t]
                return (
                  <div key={t} className="flex items-center justify-between gap-2 text-xs">
                    <span className="text-fg">{t}</span>
                    <button
                      type="button"
                      disabled={added}
                      onClick={async () => {
                        await onAddSuggestedTask(t)
                        setAddedTasks((prev) => ({ ...prev, [t]: true }))
                      }}
                      className="inline-flex shrink-0 items-center gap-1 rounded-md border border-border bg-surface px-2 py-1 text-[11px] font-medium hover:bg-raised disabled:opacity-60"
                    >
                      {added ? <Check className="h-3 w-3 text-ok" /> : <Plus className="h-3 w-3" />}
                      <span>{added ? '追加済み' : '今日に追加'}</span>
                    </button>
                  </div>
                )
              })}
            </div>
          </div>
        )}

        {error && (
          <div className="rounded-xl border border-danger/40 bg-danger/10 px-3 py-2 text-xs text-danger">
            {error}
          </div>
        )}
        <div ref={bottomRef} />
      </div>

      <form
        onSubmit={(e) => {
          e.preventDefault()
          sendMessage()
        }}
        className="border-t border-border p-3"
      >
        <div className="flex items-end gap-2">
          <textarea
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault()
                sendMessage()
              }
            }}
            rows={2}
            disabled={!aiConfigured || sending}
            placeholder={aiConfigured ? '思いついたことを気軽に書いて壁打ち… (Enter で送信)' : 'AIプロバイダ未設定'}
            className="flex-1 resize-none rounded-xl border border-border bg-bg px-3 py-2 text-sm text-fg placeholder:text-muted focus:border-accent focus:outline-none disabled:opacity-60"
          />
          <button
            type="submit"
            disabled={!aiConfigured || sending || !input.trim()}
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
