import { useEffect, useRef, useState } from 'react'
import {
  ArrowUp,
  ArrowUpRight,
  BookOpen,
  ChartNoAxesCombined,
  Check,
  ChevronDown,
  CircleAlert,
  ClipboardList,
  Cloud,
  Cpu,
  Eye,
  FileText,
  Fingerprint,
  Layers3,
  LoaderCircle,
  MessageCircle,
  PanelRightClose,
  ScanText,
  ShieldCheck,
  Sparkles,
  Square,
  Stethoscope,
  Trash2,
  Workflow,
} from 'lucide-react'
import { api, json } from '../api'
import type { CaseDetail, Provider } from '../types'
import { Markdown, Modal } from '../ui'
import { chatStream, createReplyPreview } from './protocol'
import type {
  AgentContext,
  ChatOptions,
  Draft,
  Extraction,
  Payload,
  Preview,
  Scrubbed,
} from './protocol'
import { ReviewCards } from './ReviewCards'
import './agent.css'

type Mode = 'chat' | 'extract'
interface Props {
  item: Pick<CaseDetail, 'id' | 'case_code'> | null
  cohortIds: number[]
  providers: Provider[]
  initialMode: Mode
  onModeChange?: (mode: Mode) => void
  onClose: () => void
  onRefresh: () => void
  notify: (s: string) => void
  shield: boolean
}
interface Message {
  id: number
  role: string
  content: string
  model_name: string
}
const PROVIDERS: Record<string, string> = {
  local_qwen: '本地千问 (Ollama)',
  kimi: 'Kimi',
  deepseek: 'DeepSeek',
  custom: '自定义',
}
const QUESTIONS = [
  { text: '梳理各线治疗与疗效演变', icon: Workflow },
  { text: '分析肿瘤标志物与用药相关性', icon: ChartNoAxesCombined },
  { text: '总结不良反应(骨髓抑制/irAE)', icon: Stethoscope },
  { text: '起草 Case Report 病例摘要框架', icon: BookOpen },
]
function errorText(error: unknown) {
  return error instanceof Error ? error.message : '请求未完成，请重试。'
}

function useRequest() {
  const active = useRef<AbortController | null>(null)
  useEffect(
    () => () => {
      active.current?.abort()
      active.current = null
    },
    [],
  )
  return {
    start() {
      active.current?.abort()
      const next = new AbortController()
      active.current = next
      return next
    },
    current(job: AbortController) {
      return active.current === job && !job.signal.aborted
    },
    cancel() {
      active.current?.abort()
      active.current = null
    },
  }
}

function ScrubSummary({ value }: { value: Scrubbed }) {
  const total = value.replacements.reduce((n, r) => n + r.count, 0)
  return (
    <div className="ad-scrub">
      <div className="ad-section-title">
        <Fingerprint size={16} />
        <h4>脱敏后的文本</h4>
        <span>{total} 处替换</span>
      </div>
      <pre>{value.sanitized_text}</pre>
      {!!value.replacements.length && (
        <ul className="ad-counts">
          {value.replacements.map((r) => (
            <li key={r.original_type} title={r.placeholder}>
              {r.original_type} <b>×{r.count}</b>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

function PreviewModal({ value, onClose, chat }: { value: Preview; onClose: () => void; chat: boolean }) {
  return (
    <Modal title="脱敏预览" onClose={onClose} wide>
      <div className="ad-preview">
        <ScrubSummary value={value} />
        {chat && (
          <>
            <details className="ad-details" open>
              <summary>
                <ChevronDown size={14} />
                完整模型请求体
              </summary>
              <pre>{value.payload ? JSON.stringify(value.payload, null, 2) : '当前未激活模型'}</pre>
            </details>
            {value.context_preview && (
              <details className="ad-details">
                <summary>
                  <ChevronDown size={14} />
                  随请求发送的临床上下文
                </summary>
                <pre>{value.context_preview}</pre>
              </details>
            )}
          </>
        )}
      </div>
    </Modal>
  )
}

function ActualPayload({ value, onClose }: { value: Payload; onClose: () => void }) {
  return (
    <Modal title="本轮模型请求体" onClose={onClose} wide>
      <div className="ad-preview">
        <pre>{JSON.stringify(value, null, 2)}</pre>
      </div>
    </Modal>
  )
}

function Problem({ message }: { message: string }) {
  return message ? (
    <div className="ad-problem" role="alert">
      <CircleAlert size={15} />
      <span>{message}</span>
    </div>
  ) : null
}

function ChatPane({
  options,
  disabled,
  shield,
}: {
  options: ChatOptions
  disabled: boolean
  shield: boolean
}) {
  const [input, setInput] = useState('')
  const [messages, setMessages] = useState<Message[]>([])
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState<'chat' | 'preview' | 'clear' | null>(null)
  const [error, setError] = useState('')
  const [confirmClear, setConfirmClear] = useState(false)
  const [preview, setPreview] = useState<Preview | null>(null)
  const [sentPayload, setSentPayload] = useState<Payload | null>(null)
  const [viewSent, setViewSent] = useState(false)
  const [turn, setTurn] = useState<{
    user: string
    safeAnswer: string
    length: number
    done: boolean
  } | null>(null)
  const live = useRef<{ raw: string; preview: ReturnType<typeof createReplyPreview> } | null>(null)
  const shieldOn = useRef(shield)
  shieldOn.current = shield
  const [reload, setReload] = useState(0)
  const run = useRequest()
  const textarea = useRef<HTMLTextAreaElement>(null)
  const viewport = useRef<HTMLDivElement>(null)
  const follow = useRef(true)
  const previousProvider = useRef(options.provider_id)
  const historyUrl = '/agent/messages?session_scope=' + encodeURIComponent(options.session_scope)

  useEffect(() => {
    if (shield && live.current) live.current.preview.offer(live.current.raw)
  }, [shield])

  useEffect(() => {
    if (previousProvider.current === options.provider_id) return
    previousProvider.current = options.provider_id
    run.cancel()
    setBusy(null)
    setTurn(null)
    setError('')
    setPreview(null)
    setSentPayload(null)
    setViewSent(false)
    setReload((n) => n + 1)
  }, [options.provider_id])

  useEffect(() => {
    const job = new AbortController()
    setLoading(true)
    api<Message[]>(historyUrl, { signal: job.signal })
      .then((rows) => {
        if (!job.signal.aborted) {
          setMessages(rows)
          setTurn(null)
        }
      })
      .catch((e) => {
        if (!job.signal.aborted) setError(errorText(e))
      })
      .finally(() => {
        if (!job.signal.aborted) setLoading(false)
      })
    return () => job.abort()
  }, [historyUrl, reload])

  useEffect(() => {
    if (follow.current && viewport.current) viewport.current.scrollTop = viewport.current.scrollHeight
  }, [turn, messages, loading])

  async function inspect() {
    if (busy || !input.trim()) return
    const job = run.start()
    setBusy('preview')
    setError('')
    try {
      const result = await api<Preview>('/agent/deidentify-preview', {
        ...json('POST', { ...options, text: input.trim() }),
        signal: job.signal,
      })
      if (run.current(job)) setPreview(result)
    } catch (e) {
      if (run.current(job)) setError(errorText(e))
    } finally {
      if (run.current(job)) setBusy(null)
    }
  }

  async function send() {
    if (!input.trim() || busy || loading || disabled) return
    const job = run.start()
    const outgoing = input.trim()
    let sanitizedUser = '',
      safeAnswer = ''
    const preview = createReplyPreview(options, job.signal, (text) => {
      if (!run.current(job)) return
      safeAnswer = text
      setTurn((previous) => (previous && !previous.done ? { ...previous, safeAnswer: text } : previous))
    })
    const stream = { raw: '', preview }
    live.current = stream
    follow.current = true
    setBusy('chat')
    setConfirmClear(false)
    setError('')
    setTurn(null)
    setSentPayload(null)
    try {
      for await (const event of chatStream(options, outgoing, job.signal)) {
        if (!run.current(job)) return
        if (event.type === 'preview') {
          const list = event.data.payload.messages
          sanitizedUser = list[list.length - 1]?.content ?? ''
          setSentPayload(event.data.payload)
          setTurn({ user: sanitizedUser, safeAnswer: '', length: 0, done: false })
        } else if (event.type === 'delta') {
          stream.raw += event.data.content
          if (shieldOn.current) preview.offer(stream.raw)
          setTurn({ user: sanitizedUser, safeAnswer, length: stream.raw.length, done: false })
        } else if (event.type === 'done') {
          preview.close()
          setTurn({
            user: sanitizedUser,
            safeAnswer: event.data.content,
            length: event.data.content.length,
            done: true,
          })
          setInput('')
          setReload((n) => n + 1)
        }
      }
    } catch (e) {
      if (run.current(job)) {
        setError(errorText(e))
        setTurn(null)
      }
    } finally {
      preview.close()
      if (live.current === stream) live.current = null
      if (run.current(job)) setBusy(null)
    }
  }

  function stop() {
    run.cancel()
    setBusy(null)
    setError('已停止生成。')
    setTurn(null)
  }

  async function clear() {
    const job = run.start()
    setBusy('clear')
    setError('')
    try {
      await api(historyUrl, { method: 'DELETE', signal: job.signal })
      if (run.current(job)) {
        setMessages([])
        setTurn(null)
        setSentPayload(null)
        setConfirmClear(false)
      }
    } catch (e) {
      if (run.current(job)) setError(errorText(e))
    } finally {
      if (run.current(job)) setBusy(null)
    }
  }

  const visibleReply =
    turn && (!shield && !turn.done ? (live.current?.raw ?? turn.safeAnswer) : turn.safeAnswer)
  return (
    <>
      <div
        className="ad-scroll"
        ref={viewport}
        onScroll={(e) => {
          const v = e.currentTarget
          follow.current = v.scrollHeight - v.scrollTop - v.clientHeight < 75
        }}
      >
        {loading && (
          <div role="status" className="ad-loading">
            <LoaderCircle className="ad-spin" size={16} /> 读取会话…
          </div>
        )}
        {!loading && !messages.length && !turn && (
          <div className="ad-starters">
            <div className="ad-intro-icon">
              <Sparkles size={24} />
            </div>
            <h3>从一条临床问题开始</h3>
            <div className="ad-prompts">
              {QUESTIONS.map((q) => (
                <button
                  key={q.text}
                  type="button"
                  disabled={!!busy}
                  onClick={() => {
                    setInput(q.text)
                    textarea.current?.focus()
                  }}
                >
                  <q.icon size={16} />
                  <span>{q.text}</span>
                  <ArrowUpRight size={13} />
                </button>
              ))}
            </div>
          </div>
        )}
        {messages.length > 0 && (
          <div className="ad-history-bar">
            <span>会话记录</span>
            <button className="ad-link" disabled={!!busy} onClick={() => setConfirmClear((v) => !v)}>
              <Trash2 size={12} />
              清空
            </button>
          </div>
        )}
        {confirmClear && (
          <div className="ad-clear">
            <span>清空本会话的全部记录？</span>
            <button
              type="button"
              className="ad-link"
              disabled={!!busy}
              onClick={() => setConfirmClear(false)}
            >
              取消
            </button>
            <button type="button" className="ad-link danger" disabled={!!busy} onClick={clear}>
              确认清空
            </button>
          </div>
        )}
        {messages
          .filter((m) => m.role !== 'system')
          .map((m) => (
            <div className={'ad-message ' + (m.role === 'user' ? 'is-user' : 'is-assistant')} key={m.id}>
              <small>{m.role === 'user' ? '我' : m.model_name || '科研助手'}</small>
              <div>
                {m.role === 'user' ? <span>{m.content}</span> : <Markdown>{m.content}</Markdown>}
              </div>
            </div>
          ))}
        {turn && (
          <>
            <div className="ad-message is-user">
              <small>我</small>
              <div>{turn.user}</div>
            </div>
            <div className="ad-message is-assistant">
              <small>
                <Sparkles size={12} />
                科研助手
              </small>
              <div>
                {visibleReply && <Markdown>{visibleReply}</Markdown>}
                {!turn.done && (
                  <span className="ad-loading" role="status">
                    <LoaderCircle size={14} className="ad-spin" />
                    正在生成{turn.length ? ' · ' + turn.length + ' 字' : '…'}
                  </span>
                )}
              </div>
            </div>
          </>
        )}
        {sentPayload && (
          <button type="button" className="ad-link" onClick={() => setViewSent(true)}>
            <ShieldCheck size={13} />
            本轮脱敏请求体
          </button>
        )}
        <Problem message={error} />
      </div>
      <div className="ad-composer">
        <textarea
          aria-label="输入临床科研问题"
          ref={textarea}
          rows={3}
          maxLength={250000}
          value={input}
          className={shield ? 'ad-private-on-blur' : ''}
          disabled={busy === 'chat'}
          onChange={(e) => setInput(e.target.value)}
          placeholder="输入问题，或选择上方快捷提问…"
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !e.nativeEvent.isComposing) {
              e.preventDefault()
              void send()
            }
          }}
        />
        <div className="ad-composer-actions">
          <button
            type="button"
            className="ad-link"
            disabled={!input.trim() || !!busy}
            title={!input.trim() ? '输入问题后可查看完整请求体' : '预览发给模型的完整请求体'}
            onClick={inspect}
          >
            <Eye size={14} />
            查看脱敏预览
          </button>
          {busy === 'chat' ? (
            <button className="ad-send" title="停止生成" aria-label="停止生成" onClick={stop}>
              <Square size={14} />
            </button>
          ) : (
            <button
              className="ad-send"
              title="发送 · Ctrl+Enter"
              aria-label="发送消息"
              onClick={send}
              disabled={!input.trim() || !!busy || disabled || loading}
            >
              <ArrowUp size={18} />
            </button>
          )}
        </div>
      </div>
      {preview && <PreviewModal value={preview} chat onClose={() => setPreview(null)} />}
      {viewSent && sentPayload && (
        <ActualPayload value={sentPayload} onClose={() => setViewSent(false)} />
      )}
    </>
  )
}

function ExtractPane({
  item,
  provider,
  shield,
  notify,
  onRefresh,
}: Pick<Props, 'item' | 'shield' | 'notify' | 'onRefresh'> & { provider?: Provider }) {
  const [source, setSource] = useState('')
  const [result, setResult] = useState<Extraction | null>(null)
  const [draft, setDraft] = useState<Draft | null>(null)
  const [preview, setPreview] = useState<Preview | null>(null)
  const [busy, setBusy] = useState<'extract' | 'preview' | 'commit' | null>(null)
  const [error, setError] = useState('')
  const run = useRequest()
  const submitting = useRef(false)
  const draftAnchor = useRef<HTMLDivElement>(null)
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  useEffect(() => {
    if (result) draftAnchor.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
  }, [result])

  async function analyze(action: 'extract' | 'preview') {
    if (busy || !source.trim()) return
    const job = run.start()
    setBusy(action)
    setError('')
    const base = { text: source.trim(), case_id: item?.id, provider_id: provider?.id }
    try {
      if (action === 'preview') {
        const clean = await api<Preview>('/agent/deidentify-preview', {
          ...json('POST', {
            ...base,
            include_context: 'none',
            session_scope: item ? 'case:' + item.id : 'global',
          }),
          signal: job.signal,
        })
        if (run.current(job)) setPreview(clean)
      } else {
        const data = await api<Extraction>('/agent/extract', {
          ...json('POST', { ...base, use_offline_fallback: true }),
          signal: job.signal,
        })
        if (run.current(job)) {
          setResult(data)
          setDraft(data.extracted)
        }
      }
    } catch (e) {
      if (run.current(job)) setError(errorText(e))
    } finally {
      if (run.current(job)) setBusy(null)
    }
  }

  async function commit() {
    if (!item || !draft || busy || submitting.current) return
    submitting.current = true
    setBusy('commit')
    setError('')
    try {
      const saved = await api<Record<keyof Draft, number>>(
        '/cases/' + item.id + '/commit-extracted',
        json('POST', draft),
      )
      if (mounted.current) {
        setResult(null)
        setDraft(null)
        setSource('')
      }
      notify(item.case_code + ' 已写入 ' + (saved.regimens + saved.labs + saved.notes) + ' 条记录')
      onRefresh()
    } catch (e) {
      if (mounted.current) setError(errorText(e))
      else notify(errorText(e))
    } finally {
      submitting.current = false
      if (mounted.current) setBusy(null)
    }
  }
  return (
    <div className="ad-scroll ad-extract">
      <div className="ad-section-title">
        <ClipboardList size={15} />
        <h4>原始病程或检验片段</h4>
      </div>
      <label className="ad-source">
        <textarea
          aria-label="原始病程或检验片段"
          rows={6}
          maxLength={250000}
          value={source}
          disabled={!!busy}
          className={shield ? 'ad-private-raw' : ''}
          placeholder="粘贴病程、用药和检验文字，保留原始日期与单位。"
          onChange={(e) => {
            setSource(e.target.value)
            setDraft(null)
            setResult(null)
            setError('')
          }}
        />
      </label>
      {shield && source && (
        <p className="ad-caption">
          <ShieldCheck size={12} style={{ display: 'inline' }} /> 隐私护盾已遮蔽原文，可查看脱敏预览。
        </p>
      )}
      <div className="ad-extract-actions">
        <button
          type="button"
          className="ad-link"
          disabled={!!busy || !source.trim()}
          onClick={() => analyze('preview')}
        >
          <Eye size={14} />
          查看脱敏预览
        </button>
        <button
          type="button"
          className="btn primary"
          disabled={!!busy || !source.trim()}
          onClick={() => analyze('extract')}
        >
          {busy === 'extract' ? <LoaderCircle size={15} className="ad-spin" /> : <ScanText size={15} />}
          {busy === 'extract' ? '提取中…' : '脱敏并提取'}
        </button>
      </div>
      {busy === 'extract' && (
        <button
          className="ad-link"
          type="button"
          onClick={() => {
            run.cancel()
            setBusy(null)
          }}
        >
          取消提取
        </button>
      )}
      <Problem message={error} />
      {result && draft && (
        <div className="ad-extracted" ref={draftAnchor}>
          <div className="ad-source-badge">
            <Check size={14} />
            {result.source === 'offline' ? '本地规则提取' : '模型提取'}
          </div>
          {result.fallback_reason && <p className="ad-caption">{result.fallback_reason}</p>}
          <ScrubSummary value={result} />
          <ReviewCards
            draft={draft}
            onChange={setDraft}
            onCommit={commit}
            target={item?.case_code}
            busy={busy === 'commit'}
          />
        </div>
      )}
      {preview && <PreviewModal value={preview} chat={false} onClose={() => setPreview(null)} />}
    </div>
  )
}

export default function AgentDock({
  item,
  cohortIds,
  providers,
  initialMode,
  onModeChange,
  onClose,
  onRefresh,
  notify,
  shield,
}: Props) {
  const [mode, setMode] = useState<Mode>(initialMode)
  const [context, setContext] = useState<AgentContext>(item ? 'case' : 'none')
  const [override, setOverride] = useState<Provider | undefined>()
  const [switching, setSwitching] = useState(false)
  const [error, setError] = useState('')
  const mounted = useRef(true)
  const active = providers.find((p) => p.is_active)
  const provider = override ?? active
  const scope: AgentContext = context === 'case' && !item ? 'none' : context
  const scopeLabel =
    scope === 'case'
      ? item?.case_code
      : scope === 'cohort'
        ? '当前筛选 · ' + cohortIds.length + ' 例'
        : '全局会话'
  const session = scope === 'case' && item ? 'case:' + item.id : 'global'
  const opts: ChatOptions = {
    session_scope: session,
    include_context: scope,
    provider_id: provider?.id,
    ...(scope === 'case' && item ? { case_id: item.id } : {}),
    ...(scope === 'cohort' ? { cohort_case_ids: cohortIds } : {}),
  }
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  useEffect(() => {
    setMode(initialMode)
  }, [initialMode])
  useEffect(() => {
    setOverride(undefined)
  }, [providers])

  function chooseMode(next: Mode) {
    setMode(next)
    onModeChange?.(next)
  }

  async function choose(id: string) {
    if (switching || provider?.id === id) return
    setError('')
    setSwitching(true)
    try {
      const updated = await api<Provider>(
        '/agent/providers/' + encodeURIComponent(id),
        json('PUT', { is_active: true }),
      )
      if (mounted.current) setOverride(updated)
      onRefresh()
    } catch (e) {
      if (mounted.current) setError(errorText(e))
    } finally {
      if (mounted.current) setSwitching(false)
    }
  }

  return (
    <aside className="agent-dock" aria-label="AI 临床科研助手">
      <header className="ad-head">
        <div className="ad-mark">
          <Sparkles size={21} strokeWidth={1.7} />
        </div>
        <div>
          <h2>AI 科研助手</h2>
          <small>{provider?.model_name || '未激活模型'}</small>
        </div>
        <button
          type="button"
          className="icon-btn"
          aria-label="收起 AI 助手"
          title="收起 AI 助手"
          onClick={onClose}
        >
          <PanelRightClose size={18} />
        </button>
      </header>
      <div className="ad-engine">
        <div className="ad-provider">
          <span className="ad-model-icon">
            {provider?.is_local ? <Cpu size={17} /> : <Cloud size={17} />}
          </span>
          <label>
            <span>当前模型</span>
            <select
              aria-label="选择 AI 模型"
              disabled={switching || !providers.length}
              value={provider?.id ?? ''}
              onChange={(e) => choose(e.target.value)}
            >
              {!provider && (
                <option value="" disabled>
                  请选择模型
                </option>
              )}
              {providers.map((p) => (
                <option value={p.id} key={p.id}>
                  {PROVIDERS[p.id] ?? p.display_name}
                </option>
              ))}
            </select>
          </label>
          <ChevronDown size={14} aria-hidden />
        </div>
        {provider && (
          <div className={'ad-security ' + (provider.is_local ? 'local' : 'remote')}>
            <ShieldCheck size={13} />
            {provider.is_local ? '纯本地离线 · 零数据出机' : '云端模型 · 脱敏护盾已启用'}
          </div>
        )}
        <Problem message={error} />
      </div>
      <div className="ad-tabs" role="tablist" aria-label="助手模式">
        <button
          type="button"
          role="tab"
          id="agent-chat-tab"
          aria-selected={mode === 'chat'}
          onClick={() => chooseMode('chat')}
        >
          <MessageCircle size={14} />
          临床科研对话
        </button>
        <button
          type="button"
          role="tab"
          id="agent-extract-tab"
          aria-selected={mode === 'extract'}
          onClick={() => chooseMode('extract')}
        >
          <ScanText size={14} />
          碎片文本智能建档
        </button>
      </div>
      {mode === 'chat' ? (
        <div className="ad-tabpanel" role="tabpanel" aria-labelledby="agent-chat-tab">
          <div className="ad-context">
            <div className="ad-section-title">
              <Layers3 size={14} />
              <h4>会话上下文</h4>
              <span>{scopeLabel}</span>
            </div>
            <div className="ad-scope">
              {(
                [
                  ['none', '仅聊天'],
                  ['case', '当前病例'],
                  ['cohort', '当前队列'],
                ] as const
              ).map(([v, label]) => (
                <button
                  key={v}
                  type="button"
                  aria-pressed={scope === v}
                  title={v === 'none' ? label : label + '（已脱敏）'}
                  disabled={v === 'case' && !item}
                  onClick={() => setContext(v)}
                >
                  {label}
                  {v !== 'none' && <ShieldCheck size={11} />}
                </button>
              ))}
            </div>
          </div>
          <ChatPane
            key={[item?.id, session, scope, scope === 'cohort' ? cohortIds.join(',') : ''].join('|')}
            options={opts}
            disabled={!provider || switching}
            shield={shield}
          />
        </div>
      ) : (
        <div className="ad-tabpanel" role="tabpanel" aria-labelledby="agent-extract-tab">
          <div className="ad-target">
            <FileText size={14} />
            写入目标 <strong>{item?.case_code ?? '尚未选择病例'}</strong>
          </div>
          <ExtractPane
            key={item?.id ?? 'global'}
            item={item}
            provider={provider}
            shield={shield}
            notify={notify}
            onRefresh={onRefresh}
          />
        </div>
      )}
    </aside>
  )
}
