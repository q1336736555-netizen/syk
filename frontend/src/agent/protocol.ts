import { api, fetchApi, json } from '../api'

export type AgentContext = 'none' | 'case' | 'cohort'
export interface ChatOptions {
  session_scope: string
  include_context: AgentContext
  case_id?: number
  cohort_case_ids?: number[]
  provider_id?: string
}

export interface Payload {
  model: string
  temperature: number
  stream: boolean
  messages: { role: string; content: string }[]
}

export interface Scrubbed {
  sanitized_text: string
  replacements: { original_type: string; placeholder: string; count: number }[]
}

export interface Preview extends Scrubbed {
  context_preview: string
  payload: Payload | null
}

type StreamEvent =
  | { type: 'preview'; data: { payload: Payload; context_preview: string } }
  | { type: 'delta' | 'done'; data: { content: string } }
  | { type: 'error'; data: { message: string } }

function parseEvent(record: string): StreamEvent | null {
  let type = ''
  const data: string[] = []
  for (const line of record.split(/\r?\n/)) {
    if (line.startsWith('event:')) type = line.slice(6).trim()
    if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''))
  }
  if (!data.length || !['preview', 'delta', 'done', 'error'].includes(type)) return null
  return { type, data: JSON.parse(data.join('\n')) } as StreamEvent
}

export async function* chatStream(options: ChatOptions, message: string, signal: AbortSignal) {
  const response = await fetchApi('/agent/chat', {
    ...json('POST', { ...options, message, stream: true }),
    signal,
  })
  if (!response.body || !response.headers.get('content-type')?.includes('text/event-stream')) {
    throw new Error('未收到有效的流式响应。')
  }
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  try {
    while (true) {
      const { done, value } = await reader.read()
      buffer += done ? decoder.decode() : decoder.decode(value, { stream: true })
      const records = buffer.split(/\r?\n\r?\n/)
      buffer = records.pop() ?? ''
      if (done && buffer.trim()) records.push(buffer)
      for (const record of records) {
        const event = parseEvent(record)
        if (!event) continue
        if (event.type === 'error') throw new Error(event.data.message)
        yield event
        if (event.type === 'done') return
      }
      if (done) throw new Error('连接提前结束，请重新发送。')
    }
  } finally {
    await reader.cancel().catch(() => undefined)
    reader.releaseLock()
  }
}

/** Preview finalized sentences locally. A pending tail may only be half an identifier. */
export function createReplyPreview(
  options: ChatOptions,
  signal: AbortSignal,
  publish: (text: string) => void,
) {
  let pending = '',
    submitted = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  let request: AbortController | null = null
  let closed = false
  function schedule() {
    if (!closed && pending && !request && timer === undefined) timer = setTimeout(flush, 350)
  }
  async function flush() {
    timer = undefined
    if (closed || !pending) return
    const text = pending
    pending = ''
    request = new AbortController()
    try {
      const preview = await api<Scrubbed>('/agent/deidentify-preview', {
        ...json('POST', {
          text,
          include_context: 'none',
          session_scope: options.session_scope,
          case_id: options.case_id,
          provider_id: options.provider_id,
        }),
        signal: request.signal,
      })
      if (!closed && !signal.aborted) publish(preview.sanitized_text)
    } catch {
      // Keep the last scrubbed text. The backend sends a fully scrubbed final answer.
    } finally {
      request = null
      schedule()
    }
  }
  function close() {
    closed = true
    clearTimeout(timer)
    pending = ''
    request?.abort()
    signal.removeEventListener('abort', close)
  }
  signal.addEventListener('abort', close, { once: true })
  return {
    offer(text: string) {
      if (closed || text.length > 250_000) return
      // ASCII periods can be part of a hospital identifier or email address.
      const end = Math.max(...['。', '！', '？', '\n'].map((mark) => text.lastIndexOf(mark))) + 1
      if (end <= submitted) return
      submitted = end
      pending = text.slice(0, end)
      schedule()
    },
    close,
  }
}

export interface DrugDraft {
  name: string
  dose?: string
  frequency?: string
}
export interface AeDraft {
  term: string
  grade?: number | null
  note?: string
}
export interface RegimenDraft {
  regimen_name: string
  start_date?: string
  end_date?: string
  line_of_therapy?: string
  category?: string
  drugs_json?: DrugDraft[]
  cycles?: number
  best_response?: string
  is_active?: boolean
  stop_reason?: string
  adverse_events_json?: AeDraft[]
  notes?: string
}
export interface LabDraft {
  indicator_name: string
  measured_date?: string
  panel_name?: string
  value_num?: number | null
  value_text?: string
  unit?: string
  ref_low?: number | null
  ref_high?: number | null
  flag?: string
  recist?: string
  notes?: string
}
export interface NoteDraft {
  title: string
  content: string
  note_date?: string
  note_type?: string
  recist?: string
  attachment_path?: ''
}
export interface Draft {
  regimens: RegimenDraft[]
  labs: LabDraft[]
  notes: NoteDraft[]
}
export interface Extraction extends Scrubbed {
  source: 'offline' | 'llm'
  fallback_reason: string
  extracted: Draft
}
