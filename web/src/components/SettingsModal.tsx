import { useEffect, useState } from 'react'
import { Download, LogOut, Plus, RefreshCw, Trash2, X } from 'lucide-react'
import { api, type AIProvidersResponse, type PromptTemplate } from '../api'

const SLOT_LABEL: Record<PromptTemplate['slot'], string> = {
  morning: '朝',
  evening: '夜',
  random: '日替わり',
}

export function SettingsModal({
  authEnabled,
  onClose,
  onAIUpdated,
  onLogout,
}: {
  authEnabled: boolean
  onClose: () => void
  onAIUpdated: () => void
  onLogout: () => void
}) {
  const [aiInfo, setAiInfo] = useState<AIProvidersResponse | null>(null)
  const [selectedProvider, setSelectedProvider] = useState('')
  const [selectedModel, setSelectedModel] = useState('')
  const [savingAI, setSavingAI] = useState(false)
  const [savedMsg, setSavedMsg] = useState('')

  const [prompts, setPrompts] = useState<PromptTemplate[]>([])
  const [newSlot, setNewSlot] = useState<PromptTemplate['slot']>('random')
  const [newQuestion, setNewQuestion] = useState('')

  const loadAI = async (refresh = false) => {
    const res = await api.getAIProviders(refresh)
    setAiInfo(res)
    setSelectedProvider(res.selected.provider || res.effective?.provider || '')
    setSelectedModel(res.selected.model || res.effective?.model || '')
  }

  useEffect(() => {
    loadAI().catch(() => {})
    api.listPrompts().then(setPrompts).catch(() => {})
  }, [])

  const configuredProviders = aiInfo?.providers.filter((p) => p.configured) ?? []
  const currentProviderObj = configuredProviders.find((p) => p.id === selectedProvider)

  const handleSaveAI = async () => {
    setSavingAI(true)
    setSavedMsg('')
    try {
      await api.saveAISettings(selectedProvider, selectedModel)
      setSavedMsg('保存しました')
      onAIUpdated()
    } finally {
      setSavingAI(false)
    }
  }

  const handleAddPrompt = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!newQuestion.trim()) return
    const created = await api.createPrompt(newSlot, newQuestion.trim())
    setPrompts((prev) => [...prev, created])
    setNewQuestion('')
  }

  const handleTogglePrompt = async (tpl: PromptTemplate) => {
    const updated = await api.updatePrompt(tpl.id, { active: !tpl.active })
    setPrompts((prev) => prev.map((p) => (p.id === tpl.id ? updated : p)))
  }

  const handleDeletePrompt = async (id: number) => {
    await api.deletePrompt(id)
    setPrompts((prev) => prev.filter((p) => p.id !== id))
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4 backdrop-blur-[2px]">
      <div className="flex max-h-[88vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-border bg-surface shadow-2xl">
        <div className="flex items-center justify-between border-b border-border px-5 py-3.5">
          <h2 className="text-base font-semibold">設定</h2>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-muted hover:bg-raised hover:text-fg"
            aria-label="閉じる"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 space-y-6 overflow-y-auto p-5">
          {/* AI Settings */}
          <section className="space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold">AI 壁打ち・フィードバック設定</h3>
              <button
                type="button"
                onClick={() => loadAI(true)}
                className="inline-flex items-center gap-1 rounded-lg border border-border px-2.5 py-1 text-xs text-muted hover:bg-raised hover:text-fg"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                <span>モデル一覧を更新</span>
              </button>
            </div>
            {configuredProviders.length === 0 ? (
              <div className="rounded-xl border border-border bg-bg p-3.5 text-xs leading-relaxed text-muted">
                現在設定されている AI プロバイダはありません。`.env` に `OPENAI_API_KEY`、`ANTHROPIC_API_KEY`、`GEMINI_API_KEY`、またはローカル LLM の `OLLAMA_BASE_URL` を記入してサーバーを再起動してください。
              </div>
            ) : (
              <div className="space-y-3 rounded-xl border border-border bg-bg p-4">
                <div className="grid gap-3 sm:grid-cols-2">
                  <label className="space-y-1 text-xs">
                    <span className="text-muted">プロバイダ</span>
                    <select
                      value={selectedProvider}
                      onChange={(e) => {
                        const pid = e.target.value
                        setSelectedProvider(pid)
                        const prov = configuredProviders.find((p) => p.id === pid)
                        setSelectedModel(prov?.models[0]?.id ?? '')
                      }}
                      className="w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm text-fg"
                    >
                      {configuredProviders.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.label}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="space-y-1 text-xs">
                    <span className="text-muted">モデル</span>
                    {currentProviderObj && currentProviderObj.models.length > 0 ? (
                      <select
                        value={selectedModel}
                        onChange={(e) => setSelectedModel(e.target.value)}
                        className="w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm text-fg"
                      >
                        {currentProviderObj.models.map((m) => (
                          <option key={m.id} value={m.id}>
                            {m.name}
                          </option>
                        ))}
                      </select>
                    ) : (
                      <input
                        value={selectedModel}
                        onChange={(e) => setSelectedModel(e.target.value)}
                        placeholder="モデル ID を入力"
                        className="w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm text-fg"
                      />
                    )}
                  </label>
                </div>
                <div className="flex items-center gap-3">
                  <button
                    type="button"
                    onClick={handleSaveAI}
                    disabled={savingAI}
                    className="rounded-lg bg-accent px-3.5 py-1.5 text-xs font-medium text-accent-fg hover:opacity-90 disabled:opacity-50"
                  >
                    設定を保存
                  </button>
                  {savedMsg && <span className="text-xs text-ok">{savedMsg}</span>}
                </div>
              </div>
            )}
          </section>

          {/* Daily Prompts */}
          <section className="space-y-3">
            <h3 className="text-sm font-semibold">毎日の質問テンプレート</h3>
            <form onSubmit={handleAddPrompt} className="flex flex-col gap-2 sm:flex-row">
              <select
                value={newSlot}
                onChange={(e) => setNewSlot(e.target.value as PromptTemplate['slot'])}
                className="rounded-lg border border-border bg-bg px-3 py-2 text-sm text-fg"
              >
                <option value="morning">朝</option>
                <option value="evening">夜</option>
                <option value="random">日替わり</option>
              </select>
              <input
                value={newQuestion}
                onChange={(e) => setNewQuestion(e.target.value)}
                placeholder="新しい質問を追加…"
                className="flex-1 rounded-lg border border-border bg-bg px-3 py-2 text-sm text-fg placeholder:text-muted focus:border-accent focus:outline-none"
              />
              <button
                type="submit"
                className="inline-flex items-center justify-center gap-1 rounded-lg bg-accent px-3.5 py-2 text-xs font-medium text-accent-fg hover:opacity-90"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>追加</span>
              </button>
            </form>
            <div className="divide-y divide-border rounded-xl border border-border bg-bg">
              {prompts.map((tpl) => (
                <div key={tpl.id} className="flex items-center justify-between gap-3 px-3 py-2.5 text-sm">
                  <label className="flex flex-1 cursor-pointer items-center gap-2.5">
                    <input
                      type="checkbox"
                      checked={tpl.active}
                      onChange={() => handleTogglePrompt(tpl)}
                      className="h-4 w-4 accent-[var(--color-accent)]"
                    />
                    <span className="rounded bg-raised px-1.5 py-0.5 text-[11px] font-medium text-muted">
                      {SLOT_LABEL[tpl.slot]}
                    </span>
                    <span className={tpl.active ? 'text-fg' : 'text-muted line-through'}>{tpl.question}</span>
                  </label>
                  <button
                    type="button"
                    onClick={() => handleDeletePrompt(tpl.id)}
                    className="rounded p-1 text-muted hover:bg-raised hover:text-danger"
                    aria-label="削除"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              ))}
            </div>
          </section>

          {/* Data & Session */}
          <section className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-4">
            <a
              href="/api/export/markdown"
              className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-bg px-3.5 py-2 text-xs font-medium text-fg hover:bg-raised"
            >
              <Download className="h-3.5 w-3.5" />
              <span>Markdown 一括エクスポート (.zip)</span>
            </a>
            {authEnabled && (
              <button
                type="button"
                onClick={onLogout}
                className="inline-flex items-center gap-1.5 rounded-lg border border-danger/40 px-3.5 py-2 text-xs font-medium text-danger hover:bg-danger/10"
              >
                <LogOut className="h-3.5 w-3.5" />
                <span>ログアウト</span>
              </button>
            )}
          </section>
        </div>
      </div>
    </div>
  )
}
