import { useEffect, useRef, useState, type FormEvent } from 'react'
import {
  CalendarDays,
  ChartNoAxesCombined,
  ClipboardList,
  Dna,
  Ellipsis,
  FilePenLine,
  Fingerprint,
  FlaskConical,
  History,
  LockKeyhole,
  NotebookPen,
  Pencil,
  Pill,
  Plus,
  ShieldCheck,
  Sparkles,
  Trash2,
  UserRound,
} from 'lucide-react'
import { api, json } from '../api'
import type { CaseDetail, Lab, Note, Regimen } from '../types'
import { statuses } from '../types'
import { Modal } from '../ui'
import { HelixArt } from '../detail/reading'
import { Notes, Regimens, Timeline } from '../detail/Records'
import Trends from '../detail/Trends'
import '../detail/workspace.css'

type Props = {
  item: CaseDetail
  shield: boolean
  onEdit: () => void
  onDelete: () => void
  tab: CaseTab
  onTabChange: (tab: CaseTab) => void
  onRegimen: (r?: Regimen) => void
  onLabs: (l?: Lab) => void
  onNote: (n?: Note) => void
  onAgent: () => void
  onRefresh: () => void
  notify: (message: string) => void
}
type Removal = { resource: 'labs' | 'regimens' | 'notes'; id: number; label: string }
const tabs = [
  { id: 'timeline', label: '诊疗时间轴', icon: History },
  { id: 'trends', label: '指标趋势图', icon: ChartNoAxesCombined },
  { id: 'regimens', label: '用药与疗效', icon: Pill },
  { id: 'notes', label: '临床心得', icon: NotebookPen },
] as const
export type CaseTab = (typeof tabs)[number]['id']

function Hero({ item, shield, onEdit, onDelete, onAgent, onRegimen, onNote, onLabs }: Props) {
  const [menu, setMenu] = useState(false)
  const menuRoot = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!menu) return
    const leave = (e: PointerEvent) => {
      if (e.target instanceof Node && !menuRoot.current?.contains(e.target)) setMenu(false)
    }
    const escape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setMenu(false)
        menuRoot.current?.querySelector('button')?.focus()
      }
    }
    document.addEventListener('pointerdown', leave)
    document.addEventListener('keydown', escape)
    return () => {
      document.removeEventListener('pointerdown', leave)
      document.removeEventListener('keydown', escape)
    }
  }, [menu])
  const name = shield ? item.name_masked || '••' : item.pii?.patient_name || '未录入'
  return (
    <section className="cw-summary" aria-label="病例摘要">
      <div className="cw-hero">
        <HelixArt />
        <div className="cw-hero-content">
          <div className="cw-hero-top">
            <span className="cw-code">
              <Fingerprint size={14} />
              {item.case_code}
            </span>
            <span className="cw-hero-status">
              <i />
              {statuses[item.status] || item.status}
            </span>
          </div>
          <h2>{item.diagnosis}</h2>
          <div className="cw-demographics">
            <span>
              <UserRound size={13} />
              {[item.gender, item.age == null ? '' : item.age + ' 岁'].filter(Boolean).join(' · ') ||
                '人口学资料待补充'}
            </span>
            {item.stage && <span>{item.stage}</span>}
            {item.ecog_ps != null && <span>ECOG {item.ecog_ps}</span>}
            {item.diagnosis_date && (
              <span>
                <CalendarDays size={13} />
                确诊 {item.diagnosis_date}
              </span>
            )}
          </div>
          <div className="cw-hero-tags">
            {item.biomarkers.map((tag) => (
              <span key={tag}>
                <Dna size={12} />
                {tag}
              </span>
            ))}
            {item.tags
              .filter((t) => t !== item.cancer_type)
              .map((tag, i) => (
                <span className="subtle" key={tag + i}>
                  {tag}
                </span>
              ))}
          </div>
          <div className="cw-treatment">
            <span>
              <Pill size={14} />
              当前方案
            </span>
            <strong>{item.active_regimens.join('；') || '暂无进行中方案'}</strong>
          </div>
        </div>
        <div className="cw-hero-menu" ref={menuRoot}>
          <button
            className="cw-menu-toggle"
            aria-label="病例操作"
            aria-expanded={menu}
            onClick={() => setMenu(!menu)}
          >
            <Ellipsis size={19} />
          </button>
          {menu && (
            <div className="cw-menu-pop">
              <button
                onClick={() => {
                  setMenu(false)
                  onEdit()
                }}
              >
                <Pencil size={14} />
                编辑病例
              </button>
              <button
                onClick={() => {
                  setMenu(false)
                  onDelete()
                }}
              >
                <Trash2 size={14} />
                删除病例
              </button>
            </div>
          )}
        </div>
      </div>
      <div className="cw-quick">
        <button onClick={() => onRegimen()}>
          <Plus />
          <span>记方案</span>
        </button>
        <button onClick={() => onLabs()}>
          <FlaskConical />
          <span>录检验</span>
        </button>
        <button onClick={() => onNote()}>
          <FilePenLine />
          <span>写病程</span>
        </button>
        <button className="cw-ai" onClick={onAgent}>
          <Sparkles />
          <span>AI 脱敏录入</span>
        </button>
        <button className="cw-edit" onClick={onEdit}>
          <Pencil />
          <span>编辑</span>
        </button>
      </div>
      {item.has_pii && (
        <div className={'cw-pii ' + (shield ? 'protected' : '')}>
          {shield ? <ShieldCheck size={14} /> : <LockKeyhole size={14} />}
          <span>
            姓名 <b>{name}</b>
          </span>
          <span>
            住院号 <b>{shield ? '••••' : item.pii?.hospital_no || '未录入'}</b>
          </span>
          <span>
            联系 <b>{shield ? '••••' : item.pii?.contact || '未录入'}</b>
          </span>
        </div>
      )}
    </section>
  )
}

function StopRegimen({
  regimen,
  close,
  onSaved,
}: {
  regimen: Regimen
  close: () => void
  onSaved: () => void
}) {
  const now = new Date()
  const today = new Date(now.getTime() - now.getTimezoneOffset() * 60_000).toISOString().slice(0, 10)
  const [date, setDate] = useState(regimen.start_date > today ? regimen.start_date : today)
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false),
    [error, setError] = useState('')
  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (busy) return
    setBusy(true)
    setError('')
    try {
      await api(
        '/regimens/' + regimen.id,
        json('PUT', { end_date: date, stop_reason: reason, is_active: false }),
      )
      onSaved()
    } catch (err) {
      setError(err instanceof Error ? err.message : '停止方案失败')
      setBusy(false)
    }
  }
  return (
    <Modal
      title="停止治疗方案"
      onClose={() => {
        if (!busy) close()
      }}
    >
      <form className="cw-action-form" onSubmit={submit}>
        <strong>{regimen.regimen_name}</strong>
        <label>
          停止日期
          <input
            type="date"
            min={regimen.start_date}
            value={date}
            onChange={(e) => setDate(e.target.value)}
            required
          />
        </label>
        <label>
          停止原因
          <input
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="填写本次停药原因"
          />
        </label>
        {error && <p role="alert">{error}</p>}
        <footer>
          <button type="button" className="btn" onClick={close} disabled={busy}>
            取消
          </button>
          <button className="btn primary" disabled={busy}>
            {busy ? '正在保存…' : '确认停止'}
          </button>
        </footer>
      </form>
    </Modal>
  )
}

function CaseContent(props: Props) {
  const { item, onRegimen, onLabs, onNote, onRefresh, notify } = props
  const { tab, onTabChange } = props
  const [remove, setRemove] = useState<Removal | null>(null),
    [stopping, setStopping] = useState<Regimen | null>(null)
  const [busy, setBusy] = useState(false),
    [error, setError] = useState('')
  const askRemove = (target: Removal) => {
    setError('')
    setRemove(target)
  }
  const deleteRecord = async () => {
    if (!remove || busy) return
    setBusy(true)
    setError('')
    try {
      await api('/' + remove.resource + '/' + remove.id, { method: 'DELETE' })
      setRemove(null)
      notify('记录已删除')
      onRefresh()
    } catch (err) {
      setError(err instanceof Error ? err.message : '删除失败')
    } finally {
      setBusy(false)
    }
  }
  const removeLab = (l: Lab) =>
    askRemove({ resource: 'labs', id: l.id, label: l.measured_date + ' · ' + l.indicator_name })
  return (
    <div className="case-workspace">
      <Hero {...props} />
      <nav className="cw-tabs" aria-label="病例详情视图">
        {tabs.map(({ id, label, icon: Icon }) => (
          <button
            key={id}
            onClick={() => onTabChange(id)}
            className={tab === id ? 'active' : ''}
            aria-current={tab === id ? 'page' : undefined}
          >
            <Icon size={16} />
            <span>{label}</span>
          </button>
        ))}
      </nav>
      <section className="cw-content" key={tab} aria-label={tabs.find((t) => t.id === tab)?.label}>
        {tab === 'trends' && <Trends labs={item.lab_records} onEdit={onLabs} onRemove={removeLab} />}
        {tab === 'timeline' && (
          <>
            <Timeline
              item={item}
              onLabs={onLabs}
              onRegimen={onRegimen}
              onNote={onNote}
              removeLab={removeLab}
            />
            {(item.summary || item.pathology || item.last_followup_date) && (
              <article className="cw-panel">
                <header className="cw-section-head">
                  <div className="cw-title">
                    <ClipboardList size={17} />
                    <h3>临床摘要</h3>
                  </div>
                </header>
                {item.summary && <p className="cw-prose">{item.summary}</p>}
                <div className="cw-meta">
                  {item.pathology && <span>病理　{item.pathology}</span>}
                  {item.last_followup_date && <span>末次随访　{item.last_followup_date}</span>}
                </div>
              </article>
            )}
          </>
        )}
        {tab === 'regimens' && (
          <Regimens
            rows={item.regimens}
            onRegimen={onRegimen}
            removeRegimen={(r) => askRemove({ resource: 'regimens', id: r.id, label: r.regimen_name })}
            stop={setStopping}
          />
        )}
        {tab === 'notes' && (
          <Notes
            notes={item.clinical_notes}
            onNote={onNote}
            removeNote={(n) => askRemove({ resource: 'notes', id: n.id, label: n.title })}
          />
        )}
      </section>
      {stopping && (
        <StopRegimen
          regimen={stopping}
          close={() => setStopping(null)}
          onSaved={() => {
            setStopping(null)
            notify('已更新方案状态')
            onRefresh()
          }}
        />
      )}
      {remove && (
        <Modal
          title="删除这条记录？"
          onClose={() => {
            if (!busy) setRemove(null)
          }}
        >
          <div className="cw-action-form">
            <p>删除「{remove.label}」后无法恢复。</p>
            {error && <p role="alert">{error}</p>}
            <footer>
              <button className="btn" disabled={busy} onClick={() => setRemove(null)}>
                取消
              </button>
              <button className="btn cw-danger" disabled={busy} onClick={deleteRecord}>
                {busy ? '正在删除…' : '确认删除'}
              </button>
            </footer>
          </div>
        </Modal>
      )}
    </div>
  )
}

export default function CaseWorkspace(props: Props) {
  return <CaseContent key={props.item.id} {...props} />
}
