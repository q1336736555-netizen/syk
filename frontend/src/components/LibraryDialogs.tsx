import { useEffect, useMemo, useState } from 'react'
import { ArrowDownLeft, ArrowRight, FolderClosed, Search, Trash2 } from 'lucide-react'
import { api, json } from '../api'
import type { CaseCard, Collection } from '../types'
import { Modal } from '../ui'
import { useResource } from '../useResource'
import { useShieldedCards } from '../privacy'

export function Palette({
  current,
  shield,
  onClose,
  choose,
  filter,
}: {
  current: string
  shield: boolean
  onClose: () => void
  choose: (id: number) => void
  filter: (q: string) => void
}) {
  const [text, setText] = useState(current)
  const [query, setQuery] = useState(current)
  const [index, setIndex] = useState(0)
  useEffect(() => {
    const timer = setTimeout(() => {
      setQuery(text.trim())
      setIndex(0)
    }, 140)
    return () => clearTimeout(timer)
  }, [text])
  const found = useResource<CaseCard[]>(
    '/cases?' + new URLSearchParams({ q: query, sort: 'code_asc', include_pii: 'false' }),
    0,
  )
  const matches = useMemo(() => found.data?.slice(0, 12), [found.data])
  const safe = useShieldedCards(matches, shield)
  const rows = safe.data ?? []
  return (
    <Modal title="搜索病例" subtitle="按编号、诊断、标志物、用药或病程内容检索" onClose={onClose}>
      <div className="palette-search">
        <Search size={19} />
        <input
          aria-label="搜索病例关键词"
          data-autofocus
          value={text}
          placeholder="输入关键词…"
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
              e.preventDefault()
              setIndex((i) =>
                Math.max(0, Math.min(rows.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1))),
              )
            }
            if (e.key === 'Enter') {
              e.preventDefault()
              if (rows[index] && query === text.trim()) choose(rows[index].id)
              else filter(text.trim())
            }
          }}
        />
        <kbd>ESC</kbd>
      </div>
      <div className="palette-results">
        {found.error || safe.error ? (
          <p role="alert">{found.error || safe.error}</p>
        ) : !safe.data || text.trim() !== query ? (
          <p>正在检索…</p>
        ) : !rows.length ? (
          <p>未找到匹配的病例。</p>
        ) : (
          rows.map((c, i) => (
            <button
              key={c.id}
              className={i === index ? 'active' : ''}
              onClick={() => choose(c.id)}
              onMouseEnter={() => setIndex(i)}
            >
              <span className="result-icon">
                <FolderClosed size={17} />
              </span>
              <span>
                <b>{c.diagnosis}</b>
                <small>
                  {c.case_code} · {c.stage || c.cancer_type}
                </small>
              </span>
              <ArrowDownLeft size={15} />
            </button>
          ))
        )}
      </div>
      {text.trim() && (
        <div className="modal-footer">
          <button className="btn" onClick={() => filter(text.trim())}>
            在列表中显示全部匹配病例 <ArrowRight size={14} />
          </button>
        </div>
      )}
    </Modal>
  )
}

export function CollectionDialog({
  item,
  onClose,
  onSaved,
}: {
  item?: Collection
  onClose: () => void
  onSaved: (removed?: number) => void
}) {
  const [name, setName] = useState(item?.name ?? '')
  const [color, setColor] = useState(item?.color ?? '#198572')
  const [description, setDescription] = useState(item?.description ?? '')
  const [remove, setRemove] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('')
  async function save() {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      const endpoint = item ? '/collections/' + item.id : '/collections'
      await api(
        endpoint,
        remove ? json('DELETE') : json(item ? 'PUT' : 'POST', { name, color, description }),
      )
      onSaved(remove ? item?.id : undefined)
    } catch (e) {
      setError((e as Error).message)
      setBusy(false)
    }
  }
  return (
    <Modal
      title={remove ? '删除研究专题' : item ? '管理研究专题' : '新增研究专题'}
      onClose={() => {
        if (!busy) onClose()
      }}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault()
          void save()
        }}
      >
        {remove ? (
          <p>
            删除“{item?.name}”后，专题中的 {item?.case_count ?? 0} 个病例仍可在全部病例中查看。
          </p>
        ) : (
          <div className="form-grid">
            <label className="field">
              专题名称
              <input required maxLength={100} value={name} onChange={(e) => setName(e.target.value)} />
            </label>
            <label className="field">
              文件夹颜色
              <input type="color" value={color} onChange={(e) => setColor(e.target.value)} />
            </label>
            <label className="field span-full">
              研究说明
              <textarea rows={3} value={description} onChange={(e) => setDescription(e.target.value)} />
            </label>
          </div>
        )}
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        <div className="modal-footer">
          {item && !remove && (
            <button
              className="btn danger left"
              type="button"
              disabled={busy}
              onClick={() => setRemove(true)}
            >
              <Trash2 size={14} />
              删除专题
            </button>
          )}
          <button type="button" className="btn" disabled={busy} onClick={onClose}>
            取消
          </button>
          <button
            disabled={busy || (!remove && !name.trim())}
            className={'btn ' + (remove ? 'danger' : 'primary')}
          >
            {busy ? '处理中…' : remove ? '确认删除专题' : '保存专题'}
          </button>
        </div>
      </form>
    </Modal>
  )
}
