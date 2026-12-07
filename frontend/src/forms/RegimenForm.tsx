import { useState } from 'react'
import type { FormEvent } from 'react'
import { Plus, Pill, Activity, Trash2 } from 'lucide-react'
import { api, json } from '../api'
import { Modal } from '../ui'
import type { Regimen } from '../types'
import { asNumber, choices, dataOf, Field, recists, SaveBar, Section, today, useAction } from './common'

let nextRow = 0
const keyRow = () => ++nextRow
export function RegimenForm({
  caseId,
  item,
  onSaved,
  onClose,
}: {
  caseId: number
  item?: Regimen
  onSaved: () => void
  onClose: () => void
}) {
  const action = useAction()
  const [start, setStart] = useState(item?.start_date || today())
  const [end, setEnd] = useState(item?.end_date || '')
  const [drugs, setDrugs] = useState(() =>
    (item?.drugs_json || []).map((r) => ({ ...r, key: keyRow() })),
  )
  const [events, setEvents] = useState(() =>
    (item?.adverse_events_json || []).map((r) => ({ ...r, key: keyRow() })),
  )
  const close = () => {
    if (!action.busy) onClose()
  }
  function submit(e: FormEvent<HTMLFormElement>) {
    const get = dataOf(e)
    void action.run(async () => {
      const body = {
        regimen_name: get('name'),
        line_of_therapy: get('line'),
        category: get('category'),
        start_date: start,
        end_date: end,
        is_active: !end && get('active') === 'yes',
        cycles: Number(get('cycles')),
        stop_reason: get('stop'),
        best_response: get('response'),
        notes: get('notes'),
        drugs_json: drugs.map((r) => ({ name: r.name.trim(), dose: r.dose, frequency: r.frequency })),
        adverse_events_json: events.map((r) => ({ term: r.term.trim(), grade: r.grade, note: r.note })),
      }
      await api(
        item ? '/regimens/' + item.id : '/cases/' + caseId + '/regimens',
        json(item ? 'PUT' : 'POST', body),
      )
      onSaved()
    })
  }
  return (
    <Modal title={item ? '编辑治疗方案' : '记录治疗方案'} wide onClose={close}>
      <form onSubmit={submit} className="ov-form">
        <div className="ov-grid">
          <Field name="方案名称 *" full>
            <input
              autoFocus
              name="name"
              required
              defaultValue={item?.regimen_name}
              placeholder="如 信迪利单抗 + 培美曲塞 + 卡铂"
            />
          </Field>
          <Field name="治疗线数">
            <select name="line" defaultValue={item?.line_of_therapy || '一线'}>
              {choices(['新辅助', '辅助', '一线', '二线', '三线及以上', '维持', '姑息/支持'])}
            </select>
          </Field>
          <Field name="治疗类别">
            <select name="category" defaultValue={item?.category || '靶向治疗'}>
              {choices([
                '靶向治疗',
                '免疫治疗',
                '化疗',
                '放疗',
                '手术',
                '内分泌',
                '联合方案',
                '支持治疗',
              ])}
            </select>
          </Field>
          <Field name="开始日期 *">
            <input type="date" required value={start} onChange={(e) => setStart(e.target.value)} />
          </Field>
          <Field name="结束日期">
            <input type="date" value={end} min={start} onChange={(e) => setEnd(e.target.value)} />
          </Field>
          <Field name="治疗周期">
            <input type="number" required name="cycles" min={0} defaultValue={item?.cycles ?? 1} />
          </Field>
          <Field name="最佳 RECIST 疗效">
            <select name="response" defaultValue={item?.best_response || ''}>
              {choices([...recists, 'NE'])}
            </select>
          </Field>
          <Field name="方案状态">
            <select
              key={end ? 'stopped' : 'select'}
              name="active"
              disabled={!!end}
              defaultValue={end || (item?.is_active === false && !item.end_date) ? 'no' : 'yes'}
            >
              <option value="yes">正在进行</option>
              <option value="no">已停止</option>
            </select>
          </Field>
          <Field name="停药原因">
            <input name="stop" defaultValue={item?.stop_reason} placeholder="如 完成预定疗程" />
          </Field>
        </div>
        <Section
          title="用药明细"
          icon={<Pill size={17} />}
          action={
            <button
              type="button"
              className="btn"
              onClick={() => setDrugs([...drugs, { key: keyRow(), name: '', dose: '', frequency: '' }])}
            >
              <Plus size={14} />
              添加药物
            </button>
          }
        >
          {drugs.length === 0 && <p className="ov-muted">尚未添加药物。</p>}
          {drugs.map((row) => (
            <div className="ov-dynamic" key={row.key}>
              {(['name', 'dose', 'frequency'] as const).map((key, i) => (
                <Field key={key} name={['药物名称 *', '剂量', '给药频率'][i]}>
                  <input
                    required={i === 0}
                    value={row[key]}
                    onChange={(e) =>
                      setDrugs(
                        drugs.map((r) => (r.key === row.key ? { ...r, [key]: e.target.value } : r)),
                      )
                    }
                  />
                </Field>
              ))}
              <button
                type="button"
                className="icon-btn"
                aria-label="移除药物"
                onClick={() => setDrugs(drugs.filter((r) => r.key !== row.key))}
              >
                <Trash2 size={15} />
              </button>
            </div>
          ))}
        </Section>
        <Section
          title="CTCAE 不良事件"
          icon={<Activity size={17} />}
          action={
            <button
              type="button"
              className="btn"
              onClick={() => setEvents([...events, { key: keyRow(), term: '', grade: null, note: '' }])}
            >
              <Plus size={14} />
              添加事件
            </button>
          }
        >
          {events.length === 0 && <p className="ov-muted">尚未记录不良事件。</p>}
          {events.map((row) => (
            <div className="ov-dynamic" key={row.key}>
              <Field name="事件名称 *">
                <input
                  required
                  value={row.term}
                  onChange={(e) =>
                    setEvents(
                      events.map((r) => (r.key === row.key ? { ...r, term: e.target.value } : r)),
                    )
                  }
                />
              </Field>
              <Field name="CTCAE 分级">
                <select
                  value={row.grade ?? ''}
                  onChange={(e) =>
                    setEvents(
                      events.map((r) =>
                        r.key === row.key ? { ...r, grade: asNumber(e.target.value) } : r,
                      ),
                    )
                  }
                >
                  <option value="">未分级</option>
                  {[1, 2, 3, 4, 5].map((n) => (
                    <option value={n} key={n}>
                      G{n}
                    </option>
                  ))}
                </select>
              </Field>
              <Field name="备注">
                <input
                  value={row.note}
                  onChange={(e) =>
                    setEvents(
                      events.map((r) => (r.key === row.key ? { ...r, note: e.target.value } : r)),
                    )
                  }
                />
              </Field>
              <button
                className="icon-btn"
                type="button"
                aria-label="移除事件"
                onClick={() => setEvents(events.filter((r) => r.key !== row.key))}
              >
                <Trash2 size={15} />
              </button>
            </div>
          ))}
        </Section>
        <Field name="方案备注">
          <textarea name="notes" rows={2} defaultValue={item?.notes} />
        </Field>
        <SaveBar busy={action.busy} error={action.error} onClose={close} label="保存方案" />
      </form>
    </Modal>
  )
}
