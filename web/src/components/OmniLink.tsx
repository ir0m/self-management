import { useEffect, useRef, useState } from 'react'
import { Workflow } from 'lucide-react'
import { api, type Task } from '../api'

const key = 'journal.omni.origin'
const fallback = location.protocol + '//' + location.hostname + ':8300'
const field = 'ir-field mt-1 w-full rounded-lg border border-border bg-bg p-2 text-fg'
const panel = 'm-auto w-[min(92vw,28rem)] rounded-xl border border-border bg-bg p-5 text-sm text-fg backdrop:bg-black/40'
const primary = 'ir-action'
function originOf(value: string) {
  const url = new URL(value)
  if (!['http:', 'https:'].includes(url.protocol) || url.href !== url.origin + '/') throw Error('Omni のルートURLを入力してください')
  return url.origin
}

export function OmniLink({ task }: { task: Task }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [project, setProject] = useState(task.omni_project || '')
  const [base, setBase] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const existing = task.omni_run && task.omni_project === project.trim()

  async function open(resume: boolean) {
    setBusy(true)
    try {
      const origin = originOf(base)
      const name = project.trim()
      if (!name) throw Error('プロジェクトを入力してください')
      localStorage.setItem(key, origin)
      if (task.omni_project !== name) await api.updateTask(task.id, { omni_project: name })
      const params = new URLSearchParams({ project: name, title: task.title, task: String(task.id), origin: location.origin })
      location.assign(origin + (resume && existing
        ? '/#/p/' + encodeURIComponent(name) + '/graph/' + encodeURIComponent(task.omni_run!)
        : '/#/from-journal?' + params))
    } catch (e) { setError((e as Error).message); setBusy(false) }
  }

  return <>
    <button type="button" className="shrink-0 rounded p-2 text-accent hover:bg-raised" title="Omni で作業" aria-label={'Omni で作業 ' + task.title}
      onClick={() => { setBase(localStorage.getItem(key) || fallback); setProject(task.omni_project || ''); setError(''); dialog.current?.showModal() }}>
      <Workflow className="size-4" />
    </button>
    <dialog ref={dialog} onClose={() => setBase('')} className={panel}>
      <h2 className="text-base font-semibold">Omni で作業</h2>
      <p className="my-3 break-words">{base && task.title}</p>
      <label className="block">Omni の URL<input type="url" className={field} value={base} onChange={e => setBase(e.target.value)} /></label>
      <label className="mt-3 block">プロジェクト名<input placeholder="例: YourFeed" className={field} maxLength={200} value={project} onChange={e => setProject(e.target.value)} /></label>
      <p className="my-3 text-xs text-muted">新規作業にはタスク名・ID、プロジェクト名、手帳の接続先を渡します。日記とメモは含みません。プロジェクトを変更すると以前の作業リンクは外れます。</p>
      {error && <p role="alert" className="text-danger">{error}</p>}
      <div className="mt-4 flex flex-wrap justify-end gap-3">
        <button type="button" onClick={() => dialog.current?.close()}>閉じる</button>
        <button type="button" disabled={busy} onClick={() => void open(false)} className={primary}>Omni で開く</button>
        {existing && <button type="button" disabled={busy} onClick={() => void open(true)} className={primary}>前の作業を開く</button>}
      </div>
    </dialog>
  </>
}

export function OmniResult() {
  const dialog = useRef<HTMLDialogElement>(null)
  const [task, setTask] = useState<Task>()
  const [error, setError] = useState('')
  const [query] = useState(() => location.hash.startsWith('#/omni-result?') ? new URLSearchParams(location.hash.slice('#/omni-result?'.length)) : null)
  const project = query?.get('project'), run = query?.get('run')
  useEffect(() => {
    if (!query) return
    dialog.current?.showModal()
    if (query.get('omni') !== localStorage.getItem(key) || !project || !run || !/^[\w-]+$/.test(run)) {
      setError('作業の接続先またはリンクが一致しません')
      return
    }
    api.task(Number(query.get('task'))).then(item => {
      if (item.omni_project !== project) setError('タスクのプロジェクトが変更されています')
      else setTask(item)
    }).catch(e => setError(e.message))
  }, [query, project, run])
  if (!query) return null
  const close = () => { history.replaceState(null, '', location.pathname); dialog.current?.close() }
  async function save(done: boolean) {
    if (!task || !run) return
    try {
      await api.updateTask(task.id, { omni_run: run, ...(done ? { status: 'done' as const } : {}) })
      close()
      location.reload()
    } catch (e) { setError((e as Error).message) }
  }
  return <dialog ref={dialog} onCancel={close} className={panel}>
    <h2 className="font-semibold">Omni の作業リンクを記録</h2>
    <p className="my-3 break-words">{task?.title}</p>
    <p className="break-all text-xs text-muted">{project} / {run}（{query.get('status')}）</p>
    {error && <p role="alert" className="text-danger">{error}</p>}
    <div className="mt-4 flex flex-wrap justify-end gap-3">
      <button type="button" onClick={close}>やめる</button>
      {task && <button type="button" onClick={() => void save(false)} className={primary}>リンクを保存</button>}
      {task && query.get('status') === 'complete' && <button type="button" onClick={() => void save(true)} className={primary}>保存して完了</button>}
    </div>
  </dialog>
}
