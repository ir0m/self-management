export interface AuthStatus {
  auth_enabled: boolean
  signed_in: boolean
}

export interface DailyEntry {
  date: string
  mood: number | null
  energy: number | null
  body_md: string
  ai_summary: string
  updated_at: number | null
}

export interface PromptCard {
  prompt_id: number | null
  slot: 'morning' | 'evening' | 'random'
  question: string
  answer: string
  updated_at: number | null
}

export interface PromptTemplate {
  id: number
  slot: 'morning' | 'evening' | 'random'
  question: string
  sort_order: number
  active: boolean
}

export type TaskCategory = 'dev' | 'inshi' | 'life'
export type MemoKind = 'note' | 'idea' | 'poll'
export type MemoStatus = 'stock' | 'drafted' | 'published'

export interface QuickMemo {
  id: number
  entry_date: string
  content: string
  kind: MemoKind
  status: MemoStatus
  created_at: number
}

export interface Task {
  omni_project: string | null
  omni_run: string | null
  id: number
  title: string
  category: TaskCategory
  notes: string
  status: 'todo' | 'done'
  scheduled_date: string | null
  week_key: string | null
  goal_id: number | null
  due_date: string | null
  estimated_minutes: number | null
  sort_order: number
  completed_at: number | null
  created_at: number
  updated_at: number
}

export interface ScheduleEvent {
  id: number
  entry_date: string
  title: string
  start_time: string | null
  end_time: string | null
  all_day: boolean
  note: string
  created_at: number
  updated_at: number
}

export interface Goal {
  id: number
  horizon: 'year' | 'quarter' | 'month'
  title: string
  description: string
  target_date: string | null
  progress: number
  status: 'active' | 'done' | 'archived'
  created_at: number
  updated_at: number
}

export interface WeeklyPlan {
  week_key: string
  focus_theme: string
  study_plan_md: string
  target_minutes: number
  logged_minutes: number
  updated_at: number | null
}

export interface WeeklyReview {
  week_key: string
  keep_md: string
  problem_md: string
  try_md: string
  ai_feedback_md: string
  updated_at: number | null
}

export interface DayPayload {
  date: string
  week_key: string
  entry: DailyEntry
  prompts: PromptCard[]
  memos: QuickMemo[]
  tasks: Task[]
  overdue_task_count: number
  events: ScheduleEvent[]
  weekly_plan: WeeklyPlan
  active_goals: Goal[]
}

export interface CalendarDay {
  date: string
  mood: number | null
  energy: number | null
  has_entry: boolean
  memo_count: number
}

export interface WeekPayload {
  week_key: string
  dates: string[]
  plan: WeeklyPlan
  review: WeeklyReview
  tasks: Task[]
  stats: {
    written_days: number
    avg_mood: number | null
    avg_energy: number | null
    tasks_done: number
    tasks_total: number
    memo_count: number
  }
  daily_highlights: Array<{
    date: string
    entry: DailyEntry
    answers: Array<{ slot: string; question: string; answer: string }>
    memos: string[]
  }>
}

export interface ChatMessage {
  id: number
  scope_type: 'daily' | 'weekly'
  scope_key: string
  role: 'user' | 'assistant'
  content: string
  provider: string | null
  model: string | null
  created_at: number
}

export interface ProviderOverview {
  id: string
  label: string
  kind: 'api' | 'local'
  configured: boolean
  setting: string | null
  error: { code: string; message: string } | null
  models: Array<{ id: string; name: string }>
}

export interface AIProvidersResponse {
  providers: ProviderOverview[]
  selected: { provider: string; model: string }
  effective: { provider: string; model: string } | null
}

export interface SearchResult {
  kind: 'diary' | 'prompt' | 'memo' | 'task'
  date: string | null
  week_key?: string | null
  title: string
  snippet: string
}

export interface StudySummary {
  available: boolean
  updated_at: number | null
  total_done: number
  total_review: number
  sections: Array<{ id: string; label: string; done: number; review: number }>
}

export interface StockFormatResponse {
  target: 'sns' | 'article'
  formatted_md?: string
  title?: string
  summary?: string
  category?: 'dev' | 'study' | 'memo'
  body_md?: string
  provider: string
  model: string
}

export class ApiError extends Error {
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    credentials: 'same-origin',
    ...init,
    headers: {
      ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
      ...(init?.headers ?? {}),
    },
  })
  if (!res.ok) {
    let message = `HTTP ${res.status}`
    try {
      const data = await res.json()
      if (typeof data?.detail === 'string') message = data.detail
    } catch {
      // ignore non-json error body
    }
    throw new ApiError(res.status, message)
  }
  return res.json() as Promise<T>
}

export const api = {
  authMe: () => request<AuthStatus>('/api/auth/me'),
  logout: () => request<{ ok: boolean }>('/api/auth/logout', { method: 'POST' }),

  getDay: (date: string) => request<DayPayload>(`/api/days/${date}`),
  saveEntry: (date: string, patch: Partial<Pick<DailyEntry, 'mood' | 'energy' | 'body_md' | 'ai_summary'>>) =>
    request<DailyEntry>(`/api/days/${date}`, { method: 'PUT', body: JSON.stringify(patch) }),
  savePromptAnswer: (date: string, promptId: number, answer: string) =>
    request<PromptCard>(`/api/days/${date}/prompts/${promptId}`, {
      method: 'PUT',
      body: JSON.stringify({ answer }),
    }),
  shufflePrompt: (date: string, currentPromptId: number | null) =>
    request<{ prompts: PromptCard[] }>(`/api/days/${date}/prompts/shuffle`, {
      method: 'POST',
      body: JSON.stringify({ current_prompt_id: currentPromptId }),
    }),
  listMemos: (params: { kind?: MemoKind; status?: MemoStatus; limit?: number } = {}) => {
    const qs = new URLSearchParams()
    if (params.kind) qs.set('kind', params.kind)
    if (params.status) qs.set('status', params.status)
    if (params.limit) qs.set('limit', String(params.limit))
    return request<QuickMemo[]>(`/api/memos?${qs.toString()}`)
  },
  addMemo: (date: string, content: string, kind: MemoKind = 'note') =>
    request<QuickMemo>(`/api/days/${date}/memos`, { method: 'POST', body: JSON.stringify({ content, kind }) }),
  updateMemo: (id: number, patch: Partial<Pick<QuickMemo, 'content' | 'kind' | 'status'>>) =>
    request<QuickMemo>(`/api/memos/${id}`, { method: 'PATCH', body: JSON.stringify(patch) }),
  deleteMemo: (id: number) => request<{ ok: boolean }>(`/api/memos/${id}`, { method: 'DELETE' }),
  getCalendar: (month: string) => request<{ month: string; days: CalendarDay[] }>(`/api/calendar?month=${month}`),

  listPrompts: () => request<PromptTemplate[]>('/api/prompts'),
  createPrompt: (slot: 'morning' | 'evening' | 'random', question: string) =>
    request<PromptTemplate>('/api/prompts', { method: 'POST', body: JSON.stringify({ slot, question }) }),
  updatePrompt: (id: number, patch: Partial<Pick<PromptTemplate, 'slot' | 'question' | 'active'>>) =>
    request<PromptTemplate>(`/api/prompts/${id}`, { method: 'PATCH', body: JSON.stringify(patch) }),
  deletePrompt: (id: number) => request<{ ok: boolean }>(`/api/prompts/${id}`, { method: 'DELETE' }),

  task: (id: number) => request<Task>(`/api/tasks/${id}`),
  listTasks: (params: { scheduled_date?: string; week_key?: string; inbox?: boolean; status?: string; category?: TaskCategory }) => {
    const qs = new URLSearchParams()
    if (params.scheduled_date) qs.set('scheduled_date', params.scheduled_date)
    if (params.week_key) qs.set('week_key', params.week_key)
    if (params.inbox) qs.set('inbox', 'true')
    if (params.status) qs.set('status', params.status)
    if (params.category) qs.set('category', params.category)
    return request<Task[]>(`/api/tasks?${qs.toString()}`)
  },
  createTask: (body: {
    title: string
    category?: TaskCategory
    notes?: string
    scheduled_date?: string | null
    week_key?: string | null
    goal_id?: number | null
    due_date?: string | null
    estimated_minutes?: number | null
  }) => request<Task>('/api/tasks', { method: 'POST', body: JSON.stringify(body) }),
  updateTask: (
    id: number,
    patch: Partial<Pick<Task, 'omni_project' | 'omni_run' | 'title' | 'category' | 'notes' | 'status' | 'scheduled_date' | 'week_key' | 'goal_id' | 'due_date' | 'estimated_minutes'>>,
  ) => request<Task>(`/api/tasks/${id}`, { method: 'PATCH', body: JSON.stringify(patch) }),
  deleteTask: (id: number) => request<{ ok: boolean }>(`/api/tasks/${id}`, { method: 'DELETE' }),
  carryOverTasks: (targetDate: string) =>
    request<{ moved: number; tasks: Task[] }>('/api/tasks/carry-over', {
      method: 'POST',
      body: JSON.stringify({ target_date: targetDate }),
    }),

  createEvent: (body: {
    entry_date: string
    title: string
    start_time?: string | null
    end_time?: string | null
    all_day?: boolean
    note?: string
  }) => request<ScheduleEvent>('/api/events', { method: 'POST', body: JSON.stringify(body) }),
  deleteEvent: (id: number) => request<{ ok: boolean }>(`/api/events/${id}`, { method: 'DELETE' }),

  listGoals: () => request<Goal[]>('/api/goals'),
  createGoal: (body: { horizon: Goal['horizon']; title: string; description?: string; target_date?: string | null }) =>
    request<Goal>('/api/goals', { method: 'POST', body: JSON.stringify(body) }),
  updateGoal: (id: number, patch: Partial<Pick<Goal, 'horizon' | 'title' | 'description' | 'target_date' | 'progress' | 'status'>>) =>
    request<Goal>(`/api/goals/${id}`, { method: 'PATCH', body: JSON.stringify(patch) }),
  deleteGoal: (id: number) => request<{ ok: boolean }>(`/api/goals/${id}`, { method: 'DELETE' }),

  getWeek: (weekKey: string) => request<WeekPayload>(`/api/weeks/${weekKey}`),
  saveWeeklyPlan: (weekKey: string, patch: Partial<Pick<WeeklyPlan, 'focus_theme' | 'study_plan_md' | 'target_minutes' | 'logged_minutes'>>) =>
    request<WeeklyPlan>(`/api/weeks/${weekKey}/plan`, { method: 'PUT', body: JSON.stringify(patch) }),
  saveWeeklyReview: (weekKey: string, patch: Partial<Pick<WeeklyReview, 'keep_md' | 'problem_md' | 'try_md' | 'ai_feedback_md'>>) =>
    request<WeeklyReview>(`/api/weeks/${weekKey}/review`, { method: 'PUT', body: JSON.stringify(patch) }),

  getAIProviders: (refresh = false) =>
    request<AIProvidersResponse>(`/api/ai/providers${refresh ? '?refresh=true' : ''}`),
  saveAISettings: (provider: string, model: string) =>
    request<{ provider: string; model: string }>('/api/ai/settings', {
      method: 'PUT',
      body: JSON.stringify({ provider, model }),
    }),

  listChat: (scopeType: 'daily' | 'weekly', scopeKey: string) =>
    request<ChatMessage[]>(`/api/chat/${scopeType}/${scopeKey}`),
  clearChat: (scopeType: 'daily' | 'weekly', scopeKey: string) =>
    request<{ ok: boolean }>(`/api/chat/${scopeType}/${scopeKey}`, { method: 'DELETE' }),

  summarizeDay: (date: string) =>
    request<{ summary_md: string; suggested_tasks: string[] }>(`/api/ai/daily/${date}/summarize`, {
      method: 'POST',
      body: JSON.stringify({ save_to_entry: true }),
    }),
  generateWeeklyFeedback: (weekKey: string) =>
    request<{ week_key: string; ai_feedback_md: string }>(`/api/ai/weeks/${weekKey}/feedback`, {
      method: 'POST',
      body: JSON.stringify({}),
    }),
  formatStockMemo: (body: { memo_id?: number; content: string; target: 'sns' | 'article'; mark_drafted?: boolean }) =>
    request<StockFormatResponse>('/api/ai/stock/format', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  studySummary: () => request<StudySummary>('/api/study-summary'),

  search: (q: string) => request<{ query: string; results: SearchResult[] }>(`/api/search?q=${encodeURIComponent(q)}`),
}

export async function streamChat(
  scopeType: 'daily' | 'weekly',
  scopeKey: string,
  content: string,
  callbacks: {
    onUser?: (msg: ChatMessage) => void
    onDelta: (text: string) => void
    onDone: (msg: ChatMessage) => void
    onError: (message: string) => void
  },
  signal?: AbortSignal,
): Promise<void> {
  const res = await fetch(`/api/chat/${scopeType}/${scopeKey}/stream`, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ content, include_context: true }),
    signal,
  })
  if (!res.ok || !res.body) {
    let msg = `HTTP ${res.status}`
    try {
      const data = await res.json()
      if (typeof data?.detail === 'string') msg = data.detail
    } catch {
      // ignore
    }
    callbacks.onError(msg)
    return
  }

  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  let eventName = ''

  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true })
    const lines = buffer.split('\n')
    buffer = lines.pop() ?? ''

    for (const rawLine of lines) {
      const line = rawLine.trimEnd()
      if (line.startsWith('event:')) {
        eventName = line.slice(6).trim()
      } else if (line.startsWith('data:')) {
        const raw = line.slice(5).trim()
        try {
          const payload = JSON.parse(raw)
          if (eventName === 'user' && callbacks.onUser) callbacks.onUser(payload as ChatMessage)
          else if (eventName === 'delta') callbacks.onDelta(String(payload.text ?? ''))
          else if (eventName === 'done') callbacks.onDone(payload as ChatMessage)
          else if (eventName === 'error') callbacks.onError(String(payload.message ?? 'エラーが発生しました'))
        } catch {
          // ignore malformed chunk
        }
      } else if (line === '') {
        eventName = ''
      }
    }
  }
}
