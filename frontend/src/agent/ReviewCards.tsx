import { ChevronDown, ClipboardCheck, FileText, FlaskConical, Pill, Plus, X } from 'lucide-react'
import type { ReactNode } from 'react'
import type { Draft, RegimenDraft, LabDraft, NoteDraft } from './protocol'

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="ad-field">
      <span>{label}</span>
      {children}
    </label>
  )
}

function Options({
  values,
  value,
  onChange,
}: {
  values: string[]
  value?: string
  onChange: (v: string) => void
}) {
  return (
    <select value={value ?? ''} onChange={(e) => onChange(e.target.value)}>
      {values.map((v) => (
        <option key={v} value={v}>
          {v || '未记录'}
        </option>
      ))}
    </select>
  )
}

function RowHead({ children, onRemove }: { children: ReactNode; onRemove: () => void }) {
  return (
    <div className="ad-row-head">
      <strong>{children}</strong>
      <button
        type="button"
        className="ad-mini-btn"
        onClick={onRemove}
        title="移除此条记录"
        aria-label="移除此条记录"
      >
        <X size={14} />
      </button>
    </div>
  )
}

function removeAt<T>(rows: T[], index: number) {
  return rows.filter((_, i) => i !== index)
}
function patchAt<T>(rows: T[], index: number, changes: Partial<T>) {
  return rows.map((r, i) => (i === index ? { ...r, ...changes } : r))
}

const RECIST = ['', 'CR', 'PR', 'SD', 'PD']
const LINES = ['新辅助', '辅助', '一线', '二线', '三线及以上', '维持', '姑息/支持']
const CATEGORIES = ['靶向治疗', '免疫治疗', '化疗', '放疗', '手术', '内分泌', '联合方案', '支持治疗']
const NOTE_TYPES: Record<string, string> = {
  progress: '病程',
  imaging: '影像',
  mdt: 'MDT',
  reflection: '临床心得',
}

function RegimenFields({ row, set }: { row: RegimenDraft; set: (p: Partial<RegimenDraft>) => void }) {
  const drugs = row.drugs_json ?? [],
    aes = row.adverse_events_json ?? []
  return (
    <>
      <Field label="方案名称">
        <input
          required
          value={row.regimen_name}
          onChange={(e) => set({ regimen_name: e.target.value })}
        />
      </Field>
      <div className="ad-grid">
        <Field label="开始日期">
          <input
            type="date"
            required
            value={row.start_date ?? ''}
            onChange={(e) => set({ start_date: e.target.value })}
          />
        </Field>
        <Field label="最佳疗效">
          <Options
            values={[...RECIST, 'NE']}
            value={row.best_response}
            onChange={(best_response) => set({ best_response })}
          />
        </Field>
      </div>
      <details className="ad-details">
        <summary>
          <ChevronDown size={13} /> 方案、药物与不良事件
        </summary>
        <div className="ad-grid">
          <Field label="治疗线次">
            <Options
              values={LINES}
              value={row.line_of_therapy ?? '一线'}
              onChange={(line_of_therapy) => set({ line_of_therapy })}
            />
          </Field>
          <Field label="治疗类别">
            <Options
              values={CATEGORIES}
              value={row.category ?? '靶向治疗'}
              onChange={(category) => set({ category })}
            />
          </Field>
          <Field label="周期数">
            <input
              type="number"
              min={0}
              step="1"
              value={row.cycles ?? 1}
              onChange={(e) => set({ cycles: Number(e.target.value) })}
            />
          </Field>
          <Field label="结束日期">
            <input
              type="date"
              min={row.start_date}
              value={row.end_date ?? ''}
              onChange={(e) => set({ end_date: e.target.value })}
            />
          </Field>
        </div>
        <label className="ad-check">
          <input
            type="checkbox"
            disabled={!!row.end_date}
            checked={!row.end_date && (row.is_active ?? true)}
            onChange={(e) => set({ is_active: e.target.checked })}
          />{' '}
          当前治疗中
        </label>
        <Field label="停止原因">
          <input value={row.stop_reason ?? ''} onChange={(e) => set({ stop_reason: e.target.value })} />
        </Field>
        {drugs.map((d, i) => (
          <div className="ad-nested" key={i}>
            <RowHead onRemove={() => set({ drugs_json: removeAt(drugs, i) })}>药物 {i + 1}</RowHead>
            <Field label="药名">
              <input
                required
                value={d.name}
                onChange={(e) => set({ drugs_json: patchAt(drugs, i, { name: e.target.value }) })}
              />
            </Field>
            <div className="ad-grid">
              {(['dose', 'frequency'] as const).map((key, j) => (
                <Field key={key} label={['剂量', '用药频次'][j]}>
                  <input
                    value={d[key] ?? ''}
                    onChange={(e) => set({ drugs_json: patchAt(drugs, i, { [key]: e.target.value }) })}
                  />
                </Field>
              ))}
            </div>
          </div>
        ))}
        <button
          type="button"
          className="ad-link"
          onClick={() => set({ drugs_json: [...drugs, { name: '' }] })}
        >
          <Plus size={12} />
          添加药物
        </button>
        {aes.map((ae, i) => (
          <div className="ad-nested" key={i}>
            <RowHead onRemove={() => set({ adverse_events_json: removeAt(aes, i) })}>
              不良事件 {i + 1}
            </RowHead>
            <div className="ad-grid">
              <Field label="事件名称">
                <input
                  required
                  value={ae.term}
                  onChange={(e) =>
                    set({ adverse_events_json: patchAt(aes, i, { term: e.target.value }) })
                  }
                />
              </Field>
              <Field label="CTCAE 分级">
                <select
                  value={ae.grade ?? ''}
                  onChange={(e) =>
                    set({
                      adverse_events_json: patchAt(aes, i, {
                        grade: e.target.value ? Number(e.target.value) : null,
                      }),
                    })
                  }
                >
                  <option value="">未记录</option>
                  {[1, 2, 3, 4, 5].map((g) => (
                    <option key={g} value={g}>
                      G{g}
                    </option>
                  ))}
                </select>
              </Field>
            </div>
            <Field label="事件备注">
              <input
                value={ae.note ?? ''}
                onChange={(e) => set({ adverse_events_json: patchAt(aes, i, { note: e.target.value }) })}
              />
            </Field>
          </div>
        ))}
        <button
          type="button"
          className="ad-link"
          onClick={() => set({ adverse_events_json: [...aes, { term: '' }] })}
        >
          <Plus size={12} />
          添加不良事件
        </button>
        <Field label="方案备注">
          <textarea rows={2} value={row.notes ?? ''} onChange={(e) => set({ notes: e.target.value })} />
        </Field>
      </details>
    </>
  )
}

function LabFields({ row, set }: { row: LabDraft; set: (p: Partial<LabDraft>) => void }) {
  return (
    <>
      <div className="ad-grid">
        <Field label="指标名称">
          <input
            required
            value={row.indicator_name}
            onChange={(e) => set({ indicator_name: e.target.value })}
          />
        </Field>
        <Field label="测量日期">
          <input
            type="date"
            required
            value={row.measured_date ?? ''}
            onChange={(e) => set({ measured_date: e.target.value })}
          />
        </Field>
        <Field label="测量值">
          <input
            type="number"
            step="any"
            value={row.value_num ?? ''}
            onChange={(e) => set({ value_num: e.target.value === '' ? null : Number(e.target.value) })}
          />
        </Field>
        <Field label="单位">
          <input value={row.unit ?? ''} onChange={(e) => set({ unit: e.target.value })} />
        </Field>
      </div>
      <Field label="定性 / 限定结果">
        <input value={row.value_text ?? ''} onChange={(e) => set({ value_text: e.target.value })} />
      </Field>
      <details className="ad-details">
        <summary>
          <ChevronDown size={13} /> 面板、参考范围与备注
        </summary>
        <Field label="指标面板">
          <input
            required
            value={row.panel_name ?? '肿瘤标志物'}
            onChange={(e) => set({ panel_name: e.target.value })}
          />
        </Field>
        <div className="ad-grid">
          {(['ref_low', 'ref_high'] as const).map((key, i) => (
            <Field key={key} label={['参考下限', '参考上限'][i]}>
              <input
                type="number"
                step="any"
                value={row[key] ?? ''}
                onChange={(e) => set({ [key]: e.target.value === '' ? null : Number(e.target.value) })}
              />
            </Field>
          ))}
          <Field label="RECIST">
            <Options values={RECIST} value={row.recist} onChange={(recist) => set({ recist })} />
          </Field>
          <Field label="标记">
            <select value={row.flag ?? 'normal'} onChange={(e) => set({ flag: e.target.value })}>
              {Object.entries({ normal: '正常', high: '↑ 偏高', low: '↓ 偏低', abnormal: '异常' }).map(
                ([v, l]) => (
                  <option value={v} key={v}>
                    {l}
                  </option>
                ),
              )}
            </select>
          </Field>
        </div>
        <Field label="检验备注">
          <textarea rows={2} value={row.notes ?? ''} onChange={(e) => set({ notes: e.target.value })} />
        </Field>
      </details>
    </>
  )
}

function NoteFields({ row, set }: { row: NoteDraft; set: (p: Partial<NoteDraft>) => void }) {
  return (
    <>
      <Field label="记录标题">
        <input required value={row.title} onChange={(e) => set({ title: e.target.value })} />
      </Field>
      <div className="ad-grid">
        <Field label="记录日期">
          <input
            type="date"
            required
            value={row.note_date ?? ''}
            onChange={(e) => set({ note_date: e.target.value })}
          />
        </Field>
        <Field label="RECIST">
          <Options values={RECIST} value={row.recist} onChange={(recist) => set({ recist })} />
        </Field>
      </div>
      <Field label="记录类型">
        <select value={row.note_type ?? 'progress'} onChange={(e) => set({ note_type: e.target.value })}>
          {Object.entries(NOTE_TYPES).map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
        </select>
      </Field>
      <Field label="记录内容">
        <textarea
          rows={3}
          required
          value={row.content}
          onChange={(e) => set({ content: e.target.value })}
        />
      </Field>
    </>
  )
}

export function ReviewCards({
  draft,
  onChange,
  onCommit,
  target,
  busy,
}: {
  draft: Draft
  onChange: (d: Draft) => void
  onCommit: () => void
  target?: string
  busy: boolean
}) {
  const count = draft.labs.length + draft.regimens.length + draft.notes.length
  return (
    <form
      className="ad-review"
      onSubmit={(e) => {
        e.preventDefault()
        if (!busy && target && count) onCommit()
      }}
    >
      <div className="ad-section-title">
        <ClipboardCheck size={16} />
        <h4>核对提取结果</h4>
        <span>{count} 条</span>
      </div>
      <fieldset disabled={busy}>
        {draft.regimens.map((row, i) => (
          <article className="ad-review-card" key={'r' + i}>
            <RowHead onRemove={() => onChange({ ...draft, regimens: removeAt(draft.regimens, i) })}>
              <Pill size={15} />
              治疗方案 {i + 1}
            </RowHead>
            <RegimenFields
              row={row}
              set={(p) => onChange({ ...draft, regimens: patchAt(draft.regimens, i, p) })}
            />
          </article>
        ))}
        {draft.labs.map((row, i) => (
          <article className="ad-review-card" key={'l' + i}>
            <RowHead onRemove={() => onChange({ ...draft, labs: removeAt(draft.labs, i) })}>
              <FlaskConical size={15} />
              检验 {i + 1}
            </RowHead>
            <LabFields row={row} set={(p) => onChange({ ...draft, labs: patchAt(draft.labs, i, p) })} />
          </article>
        ))}
        {draft.notes.map((row, i) => (
          <article className="ad-review-card" key={'n' + i}>
            <RowHead onRemove={() => onChange({ ...draft, notes: removeAt(draft.notes, i) })}>
              <FileText size={15} />
              临床记录 {i + 1}
            </RowHead>
            <NoteFields
              row={row}
              set={(p) => onChange({ ...draft, notes: patchAt(draft.notes, i, p) })}
            />
          </article>
        ))}
      </fieldset>
      <p className="ad-caption">
        {!count
          ? '暂无可写入记录，请调整原文后再提取。'
          : target
            ? '写入病例 · ' + target
            : '请选择要写入的病例。'}
      </p>
      <button type="submit" className="btn primary ad-full" disabled={!count || !target || busy}>
        <ClipboardCheck size={16} />
        {busy ? '正在写入…' : '一键写入当前病例'}
      </button>
    </form>
  )
}
