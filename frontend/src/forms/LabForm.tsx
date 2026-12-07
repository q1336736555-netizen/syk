import { useEffect, useState } from 'react'
import type { FormEvent } from 'react'
import { Plus, Trash2, SlidersHorizontal, FlaskConical } from 'lucide-react'
import { api, json } from '../api'
import { Modal } from '../ui'
import type { Lab, Template } from '../types'
import { asNumber, choices, Field, recists, SaveBar, today, useAction } from './common'

interface LabRow {
  key: number
  panel: string
  name: string
  num: string
  text: string
  unit: string
  low: string
  high: string
  recist: string
  notes: string
  flag: string
  custom: boolean
}
let nextKey = 0
function rowFor(panel: string, sample?: Template | Lab): LabRow {
  const lab = sample && 'value_num' in sample ? sample : undefined
  return {
    key: ++nextKey,
    panel,
    name: sample?.indicator_name || '',
    unit: sample?.unit || '',
    low: String(sample?.ref_low ?? ''),
    high: String(sample?.ref_high ?? ''),
    num: String(lab?.value_num ?? ''),
    text: lab?.value_text || '',
    recist: lab?.recist || '',
    notes: lab?.notes || '',
    flag: lab?.flag || 'normal',
    custom: !sample || !!lab,
  }
}
const filled = (r: LabRow) => Boolean(r.num.trim() || r.text.trim() || r.recist)
function flagOf(row: LabRow) {
  const value = asNumber(row.num)
  if (value !== null && (row.low !== '' || row.high !== '')) {
    if (row.low !== '' && value < Number(row.low)) return 'low'
    if (row.high !== '' && value > Number(row.high)) return 'high'
    return 'normal'
  }
  return row.flag
}
export function LabForm({
  caseId,
  item,
  templates,
  onSaved,
  onClose,
}: {
  caseId: number
  item?: Lab
  templates: Template[]
  onSaved: () => void
  onClose: () => void
}) {
  const initialPanel =
    item?.panel_name ||
    (templates.some((t) => t.panel_name === '肿瘤标志物')
      ? '肿瘤标志物'
      : templates[0]?.panel_name || '自定义')
  const [panel, setPanel] = useState(initialPanel)
  const [date, setDate] = useState(item?.measured_date || today())
  const [rows, setRows] = useState(() =>
    item ? [rowFor(initialPanel, item)] : templates.map((t) => rowFor(t.panel_name, t)),
  )
  const [expanded, setExpanded] = useState<number[]>([])
  const [customPanel, setCustomPanel] = useState('')
  const action = useAction()
  useEffect(() => {
    if (item || !templates.length) return
    setRows((prev) => {
      const missing = templates.filter(
        (t) => !prev.some((r) => r.panel === t.panel_name && r.name === t.indicator_name),
      )
      return missing.length ? [...prev, ...missing.map((t) => rowFor(t.panel_name, t))] : prev
    })
  }, [item, templates])
  const panels = [
    ...new Set([
      panel,
      initialPanel,
      ...templates.map((t) => t.panel_name),
      ...rows.map((r) => r.panel),
      '自定义',
    ]),
  ]
  const close = () => {
    if (!action.busy) onClose()
  }
  const change = (id: number, patch: Partial<LabRow>) =>
    setRows((prev) => prev.map((r) => (r.key === id ? { ...r, ...patch } : r)))
  const chosen = rows.filter(filled)
  function submit(e: FormEvent) {
    e.preventDefault()
    void action.run(async () => {
      if (!chosen.length) throw new Error('请至少填写一项数值、定性结果或 RECIST 评估。')
      const labs = chosen.map((row) => {
        if (!row.name.trim()) throw new Error('请填写自定义指标名称。')
        if (row.low !== '' && row.high !== '' && Number(row.low) > Number(row.high))
          throw new Error(row.name + ' 的参考下限高于上限。')
        return {
          indicator_name: row.name.trim(),
          panel_name: row.panel === '自定义' ? customPanel.trim() || row.panel : row.panel,
          value_num: asNumber(row.num),
          value_text: row.text.trim(),
          unit: row.unit.trim(),
          measured_date: date,
          ref_low: asNumber(row.low),
          ref_high: asNumber(row.high),
          recist: row.recist,
          notes: row.notes.trim(),
          flag: flagOf(row),
        }
      })
      if (item) await api('/labs/' + item.id, json('PUT', labs[0]))
      else await api('/cases/' + caseId + '/labs/batch', json('POST', { measured_date: date, labs }))
      onSaved()
    })
  }
  return (
    <Modal wide title={item ? '编辑检验记录' : '批量录入检验'} onClose={close}>
      <form className="ov-form" onSubmit={submit}>
        <div className="ov-grid">
          <Field name="检验日期 *">
            <input type="date" required value={date} onChange={(e) => setDate(e.target.value)} />
          </Field>
          <Field name="检验面板">
            <select
              value={panel}
              onChange={(e) => {
                setPanel(e.target.value)
                if (item) change(rows[0].key, { panel: e.target.value })
              }}
            >
              {choices(panels)}
            </select>
          </Field>
          {panel === '自定义' && (
            <Field name="自定义面板名称">
              <input
                value={customPanel}
                onChange={(e) => setCustomPanel(e.target.value)}
                placeholder="自定义"
              />
            </Field>
          )}
        </div>
        <div className="ov-section-heading">
          <h3>
            <FlaskConical size={17} />
            {panel}
          </h3>
          {!item && (
            <button type="button" className="btn" onClick={() => setRows([...rows, rowFor(panel)])}>
              <Plus size={14} />
              自定义指标
            </button>
          )}
        </div>
        <div className="ov-lab-list">
          {rows
            .filter((r) => r.panel === panel)
            .map((row) => {
              const flag = flagOf(row)
              return (
                <div className="ov-lab-slot" key={row.key}>
                  <div className="ov-lab-row">
                    <div className="ov-lab-ident">
                      {row.custom ? (
                        <input
                          aria-label="指标名称"
                          value={row.name}
                          placeholder="指标名称"
                          onChange={(e) => change(row.key, { name: e.target.value })}
                        />
                      ) : (
                        <strong>{row.name}</strong>
                      )}
                      <small>
                        参考 {row.low || '—'} ～ {row.high || '—'} {row.unit}
                      </small>
                    </div>
                    <input
                      type="number"
                      step="any"
                      aria-label={row.name + ' 数值'}
                      placeholder="数值"
                      value={row.num}
                      onChange={(e) => change(row.key, { num: e.target.value })}
                    />
                    <span className={'ov-lab-flag ' + (filled(row) ? flag : '')}>
                      {!filled(row)
                        ? '—'
                        : flag === 'high'
                          ? '↑ 偏高'
                          : flag === 'low'
                            ? '↓ 偏低'
                            : flag === 'abnormal'
                              ? '异常'
                              : '正常'}
                    </span>
                    <button
                      type="button"
                      aria-expanded={expanded.includes(row.key)}
                      aria-label={row.name + ' 单位、参考范围与备注'}
                      className="icon-btn"
                      onClick={() =>
                        setExpanded((ids) =>
                          ids.includes(row.key) ? ids.filter((n) => n !== row.key) : [...ids, row.key],
                        )
                      }
                    >
                      <SlidersHorizontal size={15} />
                    </button>
                    {row.custom && !item && (
                      <button
                        type="button"
                        aria-label="移除自定义指标"
                        className="icon-btn"
                        onClick={() => setRows(rows.filter((r) => r.key !== row.key))}
                      >
                        <Trash2 size={14} />
                      </button>
                    )}
                  </div>
                  {(expanded.includes(row.key) || row.custom || row.panel.includes('影像')) && (
                    <div className="ov-grid ov-lab-extra">
                      <Field name="定性结果">
                        <input
                          value={row.text}
                          placeholder="如 阴性、＜0.01"
                          onChange={(e) => change(row.key, { text: e.target.value })}
                        />
                      </Field>
                      <Field name="RECIST">
                        <select
                          value={row.recist}
                          onChange={(e) => change(row.key, { recist: e.target.value })}
                        >
                          {choices(recists)}
                        </select>
                      </Field>
                      <Field name="单位">
                        <input
                          value={row.unit}
                          onChange={(e) =>
                            change(row.key, { unit: e.target.value, low: '', high: '', flag: 'normal' })
                          }
                        />
                      </Field>
                      <Field name="参考下限">
                        <input
                          type="number"
                          step="any"
                          value={row.low}
                          onChange={(e) => change(row.key, { low: e.target.value })}
                        />
                      </Field>
                      <Field name="参考上限">
                        <input
                          type="number"
                          step="any"
                          value={row.high}
                          onChange={(e) => change(row.key, { high: e.target.value })}
                        />
                      </Field>
                      <Field name="无参考范围时的判读">
                        <select
                          disabled={row.num !== '' && (row.low !== '' || row.high !== '')}
                          value={flag}
                          onChange={(e) => change(row.key, { flag: e.target.value })}
                        >
                          <option value="normal">正常</option>
                          <option value="high">偏高</option>
                          <option value="low">偏低</option>
                          <option value="abnormal">异常</option>
                        </select>
                      </Field>
                      <Field name="备注" full>
                        <input
                          value={row.notes}
                          onChange={(e) => change(row.key, { notes: e.target.value })}
                        />
                      </Field>
                    </div>
                  )}
                </div>
              )
            })}
          {!rows.some((r) => r.panel === panel) && (
            <p className="ov-muted">本面板尚无指标，可添加自定义指标。</p>
          )}
        </div>
        <SaveBar
          error={action.error}
          busy={action.busy}
          onClose={close}
          label={item ? '保存修改' : '保存检验（' + chosen.length + '）'}
        />
      </form>
    </Modal>
  )
}
