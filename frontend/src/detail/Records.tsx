import { useMemo, useState } from 'react'
import {
  CalendarDays,
  ChevronDown,
  FileText,
  FlaskConical,
  NotebookPen,
  Pencil,
  Pill,
  Plus,
  ScanLine,
  Square,
  Trash2,
} from 'lucide-react'
import type { CaseDetail, Lab, Note, Regimen } from '../types'
import { AttachmentLink, ClinicalMarkdown, Recist } from './reading'
import { LabFlag, LabTable } from './Trends'

const noteTypes: Record<string, string> = {
  progress: '病程记录',
  imaging: '影像评估',
  reflection: '临床心得',
  mdt: 'MDT 讨论',
}
type NoteActions = { onNote: (n?: Note) => void; removeNote: (n: Note) => void }
type RegimenActions = {
  onRegimen: (r?: Regimen) => void
  removeRegimen: (r: Regimen) => void
  stop: (r: Regimen) => void
}

function NoteCard({ note, onNote, removeNote }: { note: Note } & NoteActions) {
  return (
    <article className="cw-panel cw-note">
      <header className="cw-section-head">
        <div>
          <div className="cw-meta">
            <span className="cw-pill">{noteTypes[note.note_type] || note.note_type}</span>
            <time>{note.note_date}</time>
            <Recist value={note.recist} />
          </div>
          <h3>{note.title}</h3>
        </div>
        <div className="cw-row-actions">
          <button className="cw-icon" title="编辑笔记" onClick={() => onNote(note)}>
            <Pencil size={15} />
          </button>
          <button className="cw-icon" title="删除笔记" onClick={() => removeNote(note)}>
            <Trash2 size={15} />
          </button>
        </div>
      </header>
      <ClinicalMarkdown text={note.content} />
      <AttachmentLink filename={note.attachment_path} />
    </article>
  )
}

export function Notes({ notes, onNote, removeNote }: { notes: Note[] } & NoteActions) {
  const [kind, setKind] = useState('')
  const shown = notes.filter((n) => !kind || n.note_type === kind)
  return (
    <>
      <header className="cw-toolbar">
        <h3>
          临床心得与附件 <small>{notes.length}</small>
        </h3>
        <div className="cw-row-actions">
          <select aria-label="笔记类型" value={kind} onChange={(e) => setKind(e.target.value)}>
            <option value="">全部类型</option>
            {Object.entries(noteTypes).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </select>
          <button className="btn" onClick={() => onNote()}>
            <Plus size={14} />
            写病程
          </button>
        </div>
      </header>
      {shown.map((n) => (
        <NoteCard key={n.id} note={n} onNote={onNote} removeNote={removeNote} />
      ))}
      {!shown.length && (
        <div className="cw-panel cw-empty">
          <NotebookPen size={25} />
          暂无此类笔记
        </div>
      )}
    </>
  )
}

export function Regimens({
  rows,
  onRegimen,
  removeRegimen,
  stop,
}: { rows: Regimen[] } & RegimenActions) {
  return (
    <>
      <header className="cw-toolbar">
        <h3>
          用药与疗效 <small>{rows.length}</small>
        </h3>
        <button className="btn" onClick={() => onRegimen()}>
          <Plus size={14} />
          记方案
        </button>
      </header>
      {rows.map((r) => (
        <article className="cw-panel cw-regimen" key={r.id}>
          <header className="cw-section-head">
            <div>
              <div className="cw-meta">
                <span className="cw-pill">{r.line_of_therapy}</span>
                <span>{r.category}</span>
                <span className={'cw-state ' + (r.is_active ? 'current' : '')}>
                  {r.is_active ? '进行中' : '已停止'}
                </span>
              </div>
              <h3>{r.regimen_name}</h3>
            </div>
            <div className="cw-row-actions">
              <button className="cw-icon" title="编辑方案" onClick={() => onRegimen(r)}>
                <Pencil size={15} />
              </button>
              <button className="cw-icon" title="删除方案" onClick={() => removeRegimen(r)}>
                <Trash2 size={15} />
              </button>
            </div>
          </header>
          <div className="cw-r-meta">
            <CalendarDays size={14} />
            <span>
              {r.start_date} — {r.end_date || (r.is_active ? '至今' : '结束日期待补充')}
            </span>
            <span>共 {r.cycles} 周期</span>
            {r.best_response && (
              <span>
                最佳疗效 <Recist value={r.best_response} />
              </span>
            )}
          </div>
          {r.drugs_json.length > 0 && (
            <ul className="cw-drugs">
              {r.drugs_json.map((d, i) => (
                <li key={i}>
                  <Pill size={14} />
                  <b>{d.name}</b>
                  <span>{d.dose}</span>
                  <span>{d.frequency}</span>
                </li>
              ))}
            </ul>
          )}
          {r.adverse_events_json.length > 0 && (
            <div className="cw-aes">
              <b>CTCAE</b>
              {r.adverse_events_json.map((ae, i) => (
                <span key={i} className={'cw-ae grade' + (ae.grade ?? 0)}>
                  {ae.grade != null && <b>G{ae.grade}</b>} {ae.term}
                  {ae.note && <small> · {ae.note}</small>}
                </span>
              ))}
            </div>
          )}
          {r.notes && <ClinicalMarkdown text={r.notes} />}
          {r.stop_reason && <p className="cw-stop-reason">停止原因　{r.stop_reason}</p>}
          {r.is_active && (
            <button className="cw-quiet" onClick={() => stop(r)}>
              <Square size={12} />
              标记为已停止
            </button>
          )}
        </article>
      ))}
      {!rows.length && (
        <div className="cw-panel cw-empty">
          <Pill size={25} />
          尚无治疗方案
        </div>
      )}
    </>
  )
}

type TimelineEvent =
  | { kind: 'regimen'; date: string; key: string; regimen: Regimen; end: boolean }
  | { kind: 'lab' | 'imaging'; date: string; key: string; panel: string; labs: Lab[] }
  | { kind: 'note'; date: string; key: string; note: Note }

function eventsFor(item: CaseDetail) {
  const events: TimelineEvent[] = []
  for (const r of item.regimens) {
    events.push({ kind: 'regimen', date: r.start_date, key: 'rs' + r.id, regimen: r, end: false })
    if (r.end_date)
      events.push({ kind: 'regimen', date: r.end_date, key: 're' + r.id, regimen: r, end: true })
  }
  const groups = new Map<string, Lab[]>()
  for (const l of item.lab_records) {
    const key = JSON.stringify([
      l.measured_date,
      l.panel_name,
      Boolean(l.recist || l.panel_name === '影像评估'),
    ])
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key)!.push(l)
  }
  for (const [key, labs] of groups) {
    const l = labs[0]
    events.push({
      kind: l.recist || l.panel_name === '影像评估' ? 'imaging' : 'lab',
      date: l.measured_date,
      key,
      labs,
      panel: l.panel_name,
    })
  }
  item.clinical_notes.forEach((n) =>
    events.push({ kind: 'note', date: n.note_date, key: 'n' + n.id, note: n }),
  )
  return events.sort((a, b) => b.date.localeCompare(a.date))
}

export function Timeline({
  item,
  onRegimen,
  onLabs,
  onNote,
  removeLab,
}: {
  item: CaseDetail
  onRegimen: (r?: Regimen) => void
  onLabs: (l?: Lab) => void
  onNote: (n?: Note) => void
  removeLab: (l: Lab) => void
}) {
  const events = useMemo(() => eventsFor(item), [item])
  const [filter, setFilter] = useState('全部')
  const [limit, setLimit] = useState(12)
  const shown = events.filter(
    (e) =>
      filter === '全部' ||
      (filter === '用药' && e.kind === 'regimen') ||
      (filter === '检验' && e.kind === 'lab') ||
      (filter === '影像与病程' && (e.kind === 'imaging' || e.kind === 'note')),
  )
  return (
    <article className="cw-panel cw-timeline">
      <header className="cw-section-head">
        <div className="cw-title">
          <CalendarDays size={18} />
          <h3>诊疗时间轴</h3>
        </div>
        <span className="cw-count">{shown.length} 项</span>
      </header>
      <div className="cw-filters">
        {['全部', '用药', '检验', '影像与病程'].map((v) => (
          <button
            className={v === filter ? 'active' : ''}
            aria-pressed={v === filter}
            onClick={() => {
              setFilter(v)
              setLimit(12)
            }}
            key={v}
          >
            {v}
          </button>
        ))}
      </div>
      {!shown.length && <p className="cw-empty">此分类暂无诊疗事件</p>}
      {shown.slice(0, limit).map((e, i) => {
        const Icon =
          e.kind === 'regimen'
            ? Pill
            : e.kind === 'lab'
              ? FlaskConical
              : e.kind === 'imaging'
                ? ScanLine
                : FileText
        return (
          <div className="cw-time-row" key={e.key}>
            {(i === 0 || shown[i - 1].date !== e.date) && <time>{e.date}</time>}
            <div className="cw-time-event">
              <div className={'cw-time-symbol t-' + e.kind}>
                <Icon size={16} />
              </div>
              <div className="cw-time-body">
                {e.kind === 'regimen' ? (
                  <>
                    <header>
                      <b>
                        {e.end ? '结束' : '启动'}
                        {e.regimen.line_of_therapy}治疗
                      </b>
                      <button className="cw-icon" title="编辑方案" onClick={() => onRegimen(e.regimen)}>
                        <Pencil size={13} />
                      </button>
                    </header>
                    <p>
                      {e.regimen.regimen_name}　{e.end && e.regimen.stop_reason}
                    </p>
                  </>
                ) : e.kind === 'note' ? (
                  <>
                    <header>
                      <b>{e.note.title}</b>
                      <Recist value={e.note.recist} />
                      <button className="cw-icon" title="编辑笔记" onClick={() => onNote(e.note)}>
                        <Pencil size={13} />
                      </button>
                    </header>
                    <ClinicalMarkdown text={e.note.content} />
                    <AttachmentLink filename={e.note.attachment_path} />
                  </>
                ) : (
                  <>
                    <header>
                      <b>{e.panel}</b>
                      <span className="cw-count">{e.labs.length} 项</span>
                    </header>
                    <div className="cw-time-labs">
                      {e.labs.map((l) => (
                        <div key={l.id}>
                          <b>{l.indicator_name}</b>
                          <span>
                            {l.value_num ?? l.value_text} {l.unit}
                          </span>
                          {l.flag !== 'normal' && <LabFlag lab={l} />}
                          <Recist value={l.recist} />
                        </div>
                      ))}
                    </div>
                    <details className="cw-lab-details">
                      <summary>检验明细</summary>
                      <LabTable labs={e.labs} onEdit={onLabs} onRemove={removeLab} />
                    </details>
                  </>
                )}
              </div>
            </div>
          </div>
        )
      })}
      {limit < shown.length && (
        <button className="cw-more" onClick={() => setLimit((n) => n + 12)}>
          更早记录
          <ChevronDown size={14} />
        </button>
      )}
    </article>
  )
}
