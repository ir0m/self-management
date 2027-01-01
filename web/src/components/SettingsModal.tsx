import { useEffect, useRef, useState } from 'react'
import { Download, LogOut, RefreshCw, X } from 'lucide-react'
import { api, type AIProvidersResponse } from '../api'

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
  const dialogRef = useRef<HTMLDialogElement>(null)
  const [aiInfo, setAiInfo] = useState<AIProvidersResponse | null>(null)
  const [selectedProvider, setSelectedProvider] = useState('')
  const [selectedModel, setSelectedModel] = useState('')
  const [savingAI, setSavingAI] = useState(false)
  const [savedMsg, setSavedMsg] = useState('')

  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return
    if (!dialog.open) dialog.showModal()
    return () => {
      if (dialog.open) dialog.close()
    }
  }, [])

  const loadAI = async (refresh = false) => {
    const res = await api.getAIProviders(refresh)
    setAiInfo(res)
    setSelectedProvider(res.selected.provider || res.effective?.provider || '')
    setSelectedModel(res.selected.model || res.effective?.model || '')
  }

  useEffect(() => {
    loadAI().catch(() => {})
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

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby="settings-modal-title"
      onCancel={(e) => {
        e.preventDefault()
        onClose()
      }}
      onClick={(e) => {
        if (e.target === dialogRef.current) onClose()
      }}
      className="m-auto max-h-[88vh] w-[min(92vw,36rem)] overflow-hidden rounded-2xl border border-border bg-surface p-0 text-fg shadow-2xl backdrop:bg-black/40 backdrop:backdrop-blur-[2px]"
    >
      <div className="flex max-h-[88vh] flex-col overflow-hidden">
        <div className="flex items-center justify-between border-b border-border px-5 py-3.5">
          <h2 id="settings-modal-title" className="text-base font-semibold">
            設定
          </h2>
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
              <h3 className="text-sm font-semibold">AI 壁打ち・MIT/YWT 反映設定</h3>
              <button
                type="button"
                onClick={() => void loadAI(true)}
                className="inline-flex items-center gap-1 rounded-lg border border-border px-2.5 py-1 text-xs text-muted hover:bg-raised hover:text-fg"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                <span>モデル一覧を更新</span>
              </button>
            </div>
            {configuredProviders.length === 0 ? (
              <div className="rounded-xl border border-border bg-bg p-3.5 text-xs leading-relaxed text-muted">
                現在設定されている AI プロバイダはありません。`.env` にサブスクリプション CLI（`JOURNAL_ALLOW_CODEX_SUBSCRIPTION=true` / `JOURNAL_ALLOW_CLAUDE_SUBSCRIPTION=true` / `JOURNAL_ALLOW_AGY=true`）、または API キー・`OLLAMA_BASE_URL` を記入してサーバーを再起動してください。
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
                    onClick={() => void handleSaveAI()}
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
    </dialog>
  )
}
