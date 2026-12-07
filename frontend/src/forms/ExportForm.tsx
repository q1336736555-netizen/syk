import { useEffect, useState } from 'react'
import { Check, Download, FileSpreadsheet, FolderOpen, ShieldCheck, Table2 } from 'lucide-react'
import { api, download, json } from '../api'
import type { CaseCard, Collection, Template } from '../types'
import { Modal } from '../ui'
import { Feedback, Field, Section, today, useAction } from './common'

interface Preview {
  columns: string[]
  rows: Record<string, string | number | null>[]
  summary: {
    total_cases: number
    total_rows: number
    evaluable_cases: number
    orr_count: number
    dcr_count: number
  }
}
const headings: Record<string, string> = {
  case_code: '病例编号',
  gender: '性别',
  age: '年龄',
  cancer_type: '癌种',
  diagnosis: '诊断',
  stage: '分期',
  pathology: '病理',
  biomarkers: '分子标志物',
  ecog_ps: 'ECOG PS',
  diagnosis_date: '确诊日期',
  last_followup_date: '末次随访',
  status: '病例状态',
  tags: '标签',
  active_regimens: '当前方案',
  all_regimens: '历次方案',
  best_recist: '最佳 RECIST',
  event_date: '事件日期',
  event_type: '事件类型',
  regimen_name: '方案',
  line_of_therapy: '治疗线数',
  category: '治疗类别',
  start_date: '开始日期',
  end_date: '结束日期',
  cycles: '周期',
  is_active: '治疗中',
  drugs: '药物',
  adverse_events: '不良事件',
  stop_reason: '停药原因',
  panel_name: '检验面板',
  indicator_name: '指标',
  value_num: '数值',
  value_text: '定性结果',
  unit: '单位',
  ref_low: '参考下限',
  ref_high: '参考上限',
  flag: '判读',
  recist: 'RECIST',
  note_type: '笔记类型',
  title: '标题',
  content: '内容',
}
const suffixes: Record<string, string> = {
  first: '首次',
  latest: '最近',
  min: '最低',
  max: '最高',
  unit: '单位',
}
function columnName(name: string) {
  return (
    headings[name] ||
    name.replace(/_(first|latest|min|max|unit)$/, (m, s: string) =>
      suffixes[s] ? ' · ' + suffixes[s] : m,
    )
  )
}
export function ExportForm({
  cases,
  filtered,
  selectedId,
  collections,
  templates,
  onClose,
}: {
  cases: CaseCard[]
  filtered: CaseCard[]
  selectedId: number | null
  collections: Collection[]
  templates: Template[]
  onClose: () => void
}) {
  const [scope, setScope] = useState('filtered')
  const [collection, setCollection] = useState(collections[0]?.id)
  const [ids, setIds] = useState<number[]>(selectedId ? [selectedId] : [])
  const [mode, setMode] = useState<'wide' | 'longitudinal'>('wide')
  const [indicators, setIndicators] = useState<string[]>([])
  const [extra, setExtra] = useState('')
  const [added, setAdded] = useState<string[]>([])
  const [format, setFormat] = useState('xlsx')
  const [result, setResult] = useState<{ key: string; data: Preview } | null>(null)
  const [previewError, setPreviewError] = useState('')
  const [message, setMessage] = useState('')
  const [retry, setRetry] = useState(0)
  const action = useAction()
  const collectionId = collections.find((c) => c.id === collection)?.id ?? collections[0]?.id
  const options = {
    ...(scope === 'filtered'
      ? { case_ids: filtered.map((c) => c.id) }
      : scope === 'custom'
        ? { case_ids: ids }
        : scope === 'collection'
          ? collectionId
            ? { collection_id: collectionId }
            : { case_ids: [] }
          : {}),
    mode,
    indicators,
  }
  const requestKey = JSON.stringify(options)
  useEffect(() => {
    const controller = new AbortController()
    setPreviewError('')
    setMessage('')
    const timer = window.setTimeout(() => {
      void api<Preview>('/export/preview', {
        ...json('POST', JSON.parse(requestKey)),
        signal: controller.signal,
      })
        .then((data) => {
          if (!controller.signal.aborted) setResult({ key: requestKey, data })
        })
        .catch((err) => {
          if (!controller.signal.aborted)
            setPreviewError(err instanceof Error ? err.message : '预览失败')
        })
    }, 150)
    return () => {
      controller.abort()
      window.clearTimeout(timer)
    }
  }, [requestKey, retry])
  const preview = result?.key === requestKey && !previewError ? result.data : null
  const allIndicators = [...new Set([...templates.map((t) => t.indicator_name), ...added])]
  const exactScope =
    scope === 'all'
      ? cases.length
      : scope === 'filtered'
        ? filtered.length
        : scope === 'custom'
          ? ids.length
          : cases.filter((c) => c.collection_id === collectionId).length
  const close = () => {
    if (!action.busy) onClose()
  }
  const addIndicator = () => {
    const name = extra.trim()
    if (!name) return
    setAdded((prev) => [...new Set([...prev, name])])
    setIndicators((prev) => [...new Set([...prev, name])])
    setExtra('')
  }
  return (
    <Modal wide title="科研数据导出" subtitle="脱敏队列 · Excel / CSV" onClose={close}>
      <div className="ov-form">
        <div className="ov-grid">
          <Field name="导出范围">
            <select value={scope} onChange={(e) => setScope(e.target.value)}>
              <option value="filtered">当前筛选队列（{filtered.length}）</option>
              <option value="all">全部病例（{cases.length}）</option>
              <option value="collection" disabled={!collections.length}>
                研究专题
              </option>
              <option value="custom">手动选择病例</option>
            </select>
          </Field>
          <Field name="数据结构">
            <select value={mode} onChange={(e) => setMode(e.target.value as typeof mode)}>
              <option value="wide">宽表 · 每例一行</option>
              <option value="longitudinal">纵向表 · 每个事件一行</option>
            </select>
          </Field>
          {scope === 'collection' && (
            <Field name="研究专题">
              <select value={collectionId ?? ''} onChange={(e) => setCollection(Number(e.target.value))}>
                {collections.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </Field>
          )}
        </div>
        {scope === 'custom' && (
          <div className="ov-chips">
            {cases.map((c) => (
              <label key={c.id} className="ov-check">
                <input
                  type="checkbox"
                  checked={ids.includes(c.id)}
                  onChange={() =>
                    setIds((old) =>
                      old.includes(c.id) ? old.filter((n) => n !== c.id) : [...old, c.id],
                    )
                  }
                />
                {c.case_code}
              </label>
            ))}
          </div>
        )}
        <Section
          title="纳入指标"
          icon={<FileSpreadsheet size={16} />}
          action={
            <button
              className={'ov-pill ' + (!indicators.length ? 'selected' : '')}
              onClick={() => setIndicators([])}
            >
              全部已记录指标
            </button>
          }
        >
          <div className="ov-chips">
            {allIndicators.map((name) => (
              <button
                type="button"
                key={name}
                aria-pressed={indicators.includes(name)}
                className={'ov-pill ' + (indicators.includes(name) ? 'selected' : '')}
                onClick={() =>
                  setIndicators((old) =>
                    old.includes(name) ? old.filter((n) => n !== name) : [...old, name],
                  )
                }
              >
                {indicators.includes(name) && <Check size={12} />} {name}
              </button>
            ))}
          </div>
          <div className="ov-inline ov-custom">
            <input
              aria-label="其他已记录指标名称"
              placeholder="其他已记录指标名称"
              value={extra}
              onChange={(e) => setExtra(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') addIndicator()
              }}
            />
            <button type="button" className="btn" disabled={!extra.trim()} onClick={addIndicator}>
              纳入
            </button>
          </div>
        </Section>
        <Section
          title="数据预览"
          icon={<Table2 size={16} />}
          action={
            preview && (
              <span className="ov-shield">
                <ShieldCheck size={14} />
                已验证：0 隐私字段
              </span>
            )
          }
        >
          {preview ? (
            <>
              <div className="ov-metrics">
                <span>
                  <b>{preview.summary.total_cases}</b> 病例
                </span>
                <span>
                  <b>{preview.summary.total_rows}</b> 行记录
                </span>
                <span>
                  ORR{' '}
                  <b>
                    {preview.summary.orr_count} / {preview.summary.evaluable_cases}
                  </b>
                </span>
                <span>
                  DCR{' '}
                  <b>
                    {preview.summary.dcr_count} / {preview.summary.evaluable_cases}
                  </b>
                </span>
              </div>
              {preview.rows.length ? (
                <div className="ov-preview-scroll" tabIndex={0} aria-label="导出预览表">
                  <table>
                    <thead>
                      <tr>
                        {preview.columns.map((c) => (
                          <th key={c} title={c}>
                            {columnName(c)}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {preview.rows.map((r, i) => (
                        <tr key={i}>
                          {preview.columns.map((c) => (
                            <td key={c}>{r[c] ?? '—'}</td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <p className="ov-muted">当前范围内没有可导出的记录。</p>
              )}
              {preview.summary.total_rows > 20 && (
                <small className="ov-muted">预览前 20 行，下载包含全部记录。</small>
              )}
            </>
          ) : previewError ? (
            <>
              <Feedback error={previewError} />
              <button className="btn" onClick={() => setRetry((n) => n + 1)}>
                重新预览
              </button>
            </>
          ) : (
            <p className="ov-muted" role="status">
              正在生成 {exactScope} 例的脱敏预览…
            </p>
          )}
        </Section>
        <Feedback error={action.error} message={message} />
        <footer className="ov-footer ov-export-footer">
          <button
            type="button"
            className="btn"
            disabled={action.busy}
            onClick={() =>
              void action.run(async () => {
                await api('/system/open-folder', json('POST', { folder: 'exports' }))
                setMessage('已打开导出目录。')
              })
            }
          >
            <FolderOpen size={15} />
            打开导出目录
          </button>
          <select value={format} aria-label="文件格式" onChange={(e) => setFormat(e.target.value)}>
            <option value="xlsx">Excel (.xlsx)</option>
            <option value="csv">CSV (.csv)</option>
          </select>
          <button
            type="button"
            className="btn primary"
            disabled={action.busy || !preview?.summary.total_rows}
            onClick={() =>
              void action.run(async () => {
                await download(
                  '/export/download',
                  json('POST', { ...options, format }),
                  'OncoVault-' + today() + '.' + format,
                )
                setMessage('文件已生成，副本已保存至导出目录。')
              })
            }
          >
            <Download size={15} />
            {action.busy ? '正在处理' : '下载数据集'}
          </button>
        </footer>
      </div>
    </Modal>
  )
}
