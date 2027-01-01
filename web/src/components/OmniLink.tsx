import { useEffect, useRef, useState } from 'react'
import { Workflow } from 'lucide-react'
import { api, type Task } from '../api'
import { todayISO } from '../dates'

const WORKSPACE_ORIGIN_KEY = 'journal.omni.origin'
const PORTFOLIO_ORIGIN_KEY = 'journal.portfolio.origin'
const RECENT_PROJECTS_KEY = 'journal.omni.projects'

const DEFAULT_PROJECTS = [
  'core/omni-llm-workspace',
  'core/self-management',
  'core/irom-portfolio',
  'core/dev-blueprints',
  'core/study-hub',
  'core/YourFeed',
  'core/kulms-document',
  'products/learning-database',
  'products/math-tutor',
]

export function defaultWorkspaceOrigin(): string {
  try {
    const saved = localStorage.getItem(WORKSPACE_ORIGIN_KEY)
    if (saved) return saved
  } catch { /* ignore */ }
  const port = location.port === '10001' ? '10000' : '8300'
  return `${location.protocol}//${location.hostname}:${port}`
}

export function defaultPortfolioOrigin(): string {
  try {
    const saved = localStorage.getItem(PORTFOLIO_ORIGIN_KEY)
    if (saved) return saved
  } catch { /* ignore */ }
  const port = location.port === '10001' ? '3443' : '3000'
  return `${location.protocol}//${location.hostname}:${port}`
}

export function defaultStudyOrigin(): string {
  const port = location.port === '10001' ? '8443' : '4173'
  return `${location.protocol}//${location.hostname}:${port}`
}

function recentProjects(): string[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(RECENT_PROJECTS_KEY) || '[]')
    if (Array.isArray(parsed)) {
      return [...new Set([...parsed.filter((x): x is string => typeof x === 'string' && !!x.trim()), ...DEFAULT_PROJECTS])]
    }
  } catch { /* ignore */ }
  return DEFAULT_PROJECTS
}

function rememberProject(name: string) {
  try {
    const next = [name, ...recentProjects().filter((p) => p !== name)].slice(0, 20)
    localStorage.setItem(RECENT_PROJECTS_KEY, JSON.stringify(next))
  } catch { /* ignore */ }
}

const field = 'ir-field mt-1 w-full rounded-lg border border-border bg-bg p-2 text-fg'
const panel = 'm-auto w-[min(92vw,28rem)] rounded-xl border border-border bg-bg p-5 text-sm text-fg backdrop:bg-black/40'
const primary = 'ir-action'

function originOf(value: string) {
  const url = new URL(value)
  if (!['http:', 'https:'].includes(url.protocol) || url.href !== url.origin + '/') {
    throw Error('Workspace のルート URL を入力してください')
  }
  return url.origin
}

export function OmniLink({ task }: { task: Task }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [project, setProject] = useState(task.omni_project || '')
  const [base, setBase] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const existing = task.omni_run && task.omni_project === project.trim()
  const suggestions = recentProjects()
  const listId = `workspace-projects-${task.id}`

  async function open(resume: boolean) {
    setBusy(true)
    try {
      const origin = originOf(base)
      const name = project.trim()
      if (!name) throw Error('プロジェクトを入力してください')
      localStorage.setItem(WORKSPACE_ORIGIN_KEY, origin)
      rememberProject(name)
      if (task.omni_project !== name) await api.updateTask(task.id, { omni_project: name })
      const params = new URLSearchParams({ project: name, title: task.title, task: String(task.id), origin: location.origin })
      location.assign(
        origin +
          (resume && existing
            ? '/#/p/' + encodeURIComponent(name) + '/graph/' + encodeURIComponent(task.omni_run!)
            : '/#/from-journal?' + params),
      )
    } catch (e) {
      setError((e as Error).message)
      setBusy(false)
    }
  }

  return (
    <>
      <button
        type="button"
        className="shrink-0 rounded p-2 text-accent hover:bg-raised"
        title="Workspace で作業"
        aria-label={'Workspace で作業 ' + task.title}
        onClick={() => {
          setBase(defaultWorkspaceOrigin())
          setProject(task.omni_project || '')
          setError('')
          dialog.current?.showModal()
        }}
      >
        <Workflow className="size-4" />
      </button>
      <dialog ref={dialog} onClose={() => setBase('')} className={panel}>
        <h2 className="text-base font-semibold">Workspace で作業</h2>
        <p className="my-3 break-words">{base && task.title}</p>
        <label className="block">
          Workspace の URL
          <input type="url" className={field} value={base} onChange={(e) => setBase(e.target.value)} />
        </label>
        <label className="mt-3 block">
          プロジェクト名
          <input
            list={listId}
            placeholder="例: core/self-management"
            className={field}
            maxLength={200}
            value={project}
            onChange={(e) => setProject(e.target.value)}
          />
          <datalist id={listId}>
            {suggestions.map((name) => (
              <option key={name} value={name} />
            ))}
          </datalist>
        </label>
        <p className="my-3 text-xs text-muted">
          新規作業にはタスク名・ID、プロジェクト名、Management の接続先を渡します。日記とメモは含みません。
        </p>
        {error && (
          <p role="alert" className="text-danger">
            {error}
          </p>
        )}
        <div className="mt-4 flex flex-wrap justify-end gap-3">
          <button type="button" onClick={() => dialog.current?.close()}>
            閉じる
          </button>
          <button type="button" disabled={busy} onClick={() => void open(false)} className={primary}>
            Workspace で開く
          </button>
          {existing && (
            <button type="button" disabled={busy} onClick={() => void open(true)} className={primary}>
              前の作業を開く
            </button>
          )}
        </div>
      </dialog>
    </>
  )
}

export function OmniResult() {
  const dialog = useRef<HTMLDialogElement>(null)
  const [task, setTask] = useState<Task>()
  const [error, setError] = useState('')
  const [appendYwt, setAppendYwt] = useState(true)
  const [query] = useState(() =>
    location.hash.startsWith('#/omni-result?') ? new URLSearchParams(location.hash.slice('#/omni-result?'.length)) : null,
  )
  const project = query?.get('project')
  const run = query?.get('run')
  const summary = (query?.get('summary') || '').trim().slice(0, 200)
  useEffect(() => {
    if (!query) return
    dialog.current?.showModal()
    const saved = localStorage.getItem(WORKSPACE_ORIGIN_KEY) || defaultWorkspaceOrigin()
    if (query.get('omni') !== saved || !project || !run || !/^[\w-]+$/.test(run)) {
      setError('作業の接続先またはリンクが一致しません')
      return
    }
    api
      .task(Number(query.get('task')))
      .then((item) => {
        if (item.omni_project !== project) setError('タスクのプロジェクトが変更されています')
        else setTask(item)
      })
      .catch((e) => setError(e.message))
  }, [query, project, run])
  if (!query) return null
  const close = () => {
    history.replaceState(null, '', location.pathname)
    dialog.current?.close()
  }
  const targetDate = task?.scheduled_date || todayISO()
  async function save(done: boolean) {
    if (!task || !run) return
    try {
      await api.updateTask(task.id, { omni_run: run, ...(done ? { status: 'done' as const } : {}) })
      if (appendYwt) {
        const line = `- [Workspace] ${project}: ${task.title}${summary ? ` — ${summary}` : ''}`
        await api.appendYwtLine(targetDate, 'y', line)
      }
      close()
      window.dispatchEvent(new CustomEvent('journal:refresh', { detail: { date: targetDate } }))
    } catch (e) {
      setError((e as Error).message)
    }
  }
  return (
    <dialog ref={dialog} onCancel={close} className={panel}>
      <h2 className="font-semibold">Workspace の作業リンクを記録</h2>
      <p className="my-3 break-words">{task?.title}</p>
      <p className="break-all text-xs text-muted">
        {project} / {run}（{query.get('status')}）
      </p>
      {summary && <p className="mt-2 break-words rounded-lg border border-border bg-raised/50 p-2 text-xs text-fg">{summary}</p>}
      {task && (
        <label className="mt-3 flex items-center gap-2 text-xs text-fg">
          <input
            type="checkbox"
            checked={appendYwt}
            onChange={(e) => setAppendYwt(e.target.checked)}
            className="h-4 w-4 rounded border-border"
          />
          <span>{targetDate} の YWT「Y（やったこと）」に 1 行追記する</span>
        </label>
      )}
      {error && (
        <p role="alert" className="text-danger">
          {error}
        </p>
      )}
      <div className="mt-4 flex flex-wrap justify-end gap-3">
        <button type="button" onClick={close}>
          やめる
        </button>
        {task && (
          <button type="button" onClick={() => void save(false)} className={primary}>
            リンクを保存
          </button>
        )}
        {task && query.get('status') === 'complete' && (
          <button type="button" onClick={() => void save(true)} className={primary}>
            保存して完了
          </button>
        )}
      </div>
    </dialog>
  )
}
