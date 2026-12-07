import { useId, useMemo, useState } from 'react'
import {
  Activity,
  CalendarDays,
  Check,
  ChevronDown,
  FlaskConical,
  ListFilter,
  Pencil,
  Plus,
  Trash2,
  TrendingDown,
  TrendingUp,
} from 'lucide-react'
import {
  Area,
  CartesianGrid,
  ComposedChart,
  Line,
  ReferenceArea,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts'
import type { Lab } from '../types'

const palette = ['#138b83', '#8877c3', '#c08232', '#377fb1', '#bb608c', '#53874b']
const dayMs = 86_400_000
const allPanels = '__all__'
type Series = { key: string; label: string; panel: string; unit: string; records: Lab[] }
type Point = { date: string; time: number; values: Record<string, number>; records: Lab[] }

function measuredTime(date: string) {
  return /^\d{4}-\d{2}-\d{2}$/.test(date) ? Date.parse(date + 'T00:00:00Z') : NaN
}

function collectSeries(labs: Lab[]) {
  const grouped = new Map<string, Series>()
  for (const row of labs) {
    if (row.value_num == null || !Number.isFinite(measuredTime(row.measured_date))) continue
    const key = JSON.stringify([row.panel_name, row.indicator_name, row.unit])
    if (!grouped.has(key))
      grouped.set(key, {
        key,
        label: row.indicator_name,
        panel: row.panel_name,
        unit: row.unit,
        records: [],
      })
    grouped.get(key)!.records.push(row)
  }
  const priority = ['肿瘤标志物', '血常规', '肝肾功', '免疫治疗监测', '影像评估']
  const rank = (name: string) => (priority.includes(name) ? priority.indexOf(name) : priority.length)
  return Array.from(grouped.values())
    .map((series) => ({
      ...series,
      records: series.records.sort(
        (a, b) => a.measured_date.localeCompare(b.measured_date) || a.id - b.id,
      ),
    }))
    .sort(
      (a, b) =>
        rank(a.panel) - rank(b.panel) ||
        a.panel.localeCompare(b.panel) ||
        a.label.localeCompare(b.label),
    )
}

export function rangeOf(lab: Lab) {
  if (lab.ref_low == null && lab.ref_high == null) return '未设参考范围'
  if (lab.ref_low == null) return '≤ ' + lab.ref_high
  if (lab.ref_high == null) return '≥ ' + lab.ref_low
  return lab.ref_low + ' – ' + lab.ref_high
}

export function LabFlag({ lab }: { lab: Lab }) {
  const names: Record<string, string> = {
    high: '↑ 偏高',
    low: '↓ 偏低',
    abnormal: '异常',
    normal: '正常',
  }
  if (lab.flag === 'normal' && lab.ref_high == null && lab.ref_low == null)
    return <span className="cw-dim">—</span>
  return <span className={'cw-flag is-' + lab.flag}>{names[lab.flag] || lab.flag}</span>
}

function toPoints(series: Series[], start: number) {
  const dates = new Map<string, Point>()
  series.forEach((s, i) =>
    s.records.forEach((lab) => {
      const time = measuredTime(lab.measured_date)
      if (!Number.isFinite(time) || time < start) return
      if (!dates.has(lab.measured_date))
        dates.set(lab.measured_date, { date: lab.measured_date, time, values: {}, records: [] })
      const point = dates.get(lab.measured_date)!
      point.values['s' + i] = lab.value_num!
      point.records.push(lab)
    }),
  )
  return Array.from(dates.values()).sort((a, b) => a.time - b.time)
}

const dateLabel = (value: number) => new Date(value).toISOString().slice(5, 10).replace('-', '/')

function Plot({
  series,
  start,
  colors,
}: {
  series: Series[]
  start: number
  colors: Map<string, string>
}) {
  const uid = 'plot' + useId().replace(/[^a-zA-Z0-9]/g, '')
  const points = useMemo(() => toPoints(series, start), [series, start])
  if (!points.length) return <div className="cw-empty">所选时间段没有数值记录</div>
  const first = points[0].time,
    last = points[points.length - 1].time
  const firstYear = new Date(first).getUTCFullYear(),
    lastYear = new Date(last).getUTCFullYear()
  const boundaries: number[] = []
  const bands = series.flatMap((s, index) => {
    const records = s.records.filter((l) => measuredTime(l.measured_date) >= start)
    if (!records.length) return []
    const { ref_low, ref_high } = records[0]
    if (
      ref_low == null ||
      ref_high == null ||
      records.some((l) => l.ref_low !== ref_low || l.ref_high !== ref_high)
    )
      return []
    boundaries.push(ref_low, ref_high)
    return [{ index, low: ref_low, high: ref_high, name: s.label, color: colors.get(s.key)! }]
  })
  const axisValues = points.flatMap((p) => Object.values(p.values)).concat(boundaries)
  const minimum = axisValues.reduce((a, b) => Math.min(a, b), 0)
  const maximum = axisValues.reduce((a, b) => Math.max(a, b), 0)
  const dates = points.map((p) => p.time)
  const tickStep = Math.max(1, Math.ceil((dates.length - 1) / 5))
  const ticks = dates.filter((_, i) => i % tickStep === 0 || i === dates.length - 1)
  const sameDayRepeats = points.some((p) => p.records.length > Object.keys(p.values).length)
  return (
    <section className="cw-plot" aria-label={series.map((s) => s.label).join('、') + '趋势图'}>
      <div className="cw-plot-head">
        <span>{series[0].unit || '原始测量值'}</span>
        <span>{firstYear === lastYear ? firstYear : firstYear + ' – ' + lastYear} 年</span>
      </div>
      <div className="cw-plot-canvas">
        <ResponsiveContainer width="100%" height="100%" debounce={35}>
          <ComposedChart data={points} margin={{ top: 10, right: 12, bottom: 2, left: 0 }}>
            <defs>
              <linearGradient id={uid} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor={colors.get(series[0].key)} stopOpacity={0.14} />
                <stop offset="100%" stopColor={colors.get(series[0].key)} stopOpacity={0} />
              </linearGradient>
            </defs>
            <CartesianGrid stroke="var(--line)" strokeDasharray="3 5" vertical={false} />
            <XAxis
              dataKey="time"
              type="number"
              scale="time"
              domain={first === last ? [first - dayMs, last + dayMs] : [first, last]}
              ticks={ticks}
              tickFormatter={(t) =>
                firstYear === lastYear
                  ? dateLabel(t)
                  : new Date(t).toISOString().slice(2, 10).replaceAll('-', '/')
              }
              tick={{ fill: 'var(--muted)', fontSize: 10.5 }}
              axisLine={false}
              tickLine={false}
              tickMargin={8}
              minTickGap={14}
            />
            <YAxis
              domain={[minimum === 0 ? 0 : 'auto', maximum === 0 && minimum === 0 ? 1 : 'auto']}
              tickCount={5}
              axisLine={false}
              tickLine={false}
              width={36}
              tick={{ fill: 'var(--muted)', fontSize: 11 }}
            />
            {bands.map((b) => (
              <ReferenceArea
                key={b.index}
                y1={b.low}
                y2={b.high}
                fill={b.color}
                fillOpacity={0.075}
                stroke={b.color}
                strokeOpacity={0.32}
                strokeDasharray="3 3"
                ifOverflow="extendDomain"
              />
            ))}
            <Area
              type="linear"
              dataKey="values.s0"
              stroke="none"
              fill={'url(#' + uid + ')'}
              connectNulls
              isAnimationActive={false}
              activeDot={false}
              tooltipType="none"
            />
            {series.map((s, i) => (
              <Line
                key={s.key}
                type="linear"
                dataKey={'values.s' + i}
                name={s.label}
                stroke={colors.get(s.key)}
                strokeWidth={2.6}
                connectNulls
                isAnimationActive={false}
                activeDot={{ r: 5, strokeWidth: 2, fill: colors.get(s.key), stroke: 'var(--surface)' }}
                dot={(props: { cx?: number; cy?: number; payload?: Point; index?: number }) => {
                  const matched = props.payload?.records.filter(
                    (l) => l.indicator_name === s.label && l.unit === s.unit && l.panel_name === s.panel,
                  )
                  const lab = matched?.[matched.length - 1]
                  if (!lab || props.cx == null || props.cy == null) return <g key={props.index} />
                  return (
                    <g key={props.index}>
                      <circle
                        cx={props.cx}
                        cy={props.cy}
                        r={lab.flag === 'normal' ? 3.5 : 4.5}
                        fill="var(--cw-solid)"
                        stroke={colors.get(s.key)}
                        strokeWidth={2}
                      />
                      {lab.flag !== 'normal' && (
                        <circle
                          cx={props.cx}
                          cy={props.cy}
                          r={1.6}
                          fill={lab.flag === 'low' ? '#447fb3' : '#cc7858'}
                        />
                      )}
                    </g>
                  )
                }}
              />
            ))}
            <Tooltip
              cursor={{ stroke: 'var(--muted)', strokeDasharray: '3 4' }}
              content={({ active, label }) => {
                const row = points.find((p) => p.time === Number(label))
                if (!active || !row) return null
                return (
                  <div className="cw-chart-tip">
                    <strong>{row.date}</strong>
                    {row.records.map((l) => (
                      <div key={l.id}>
                        <b>{l.indicator_name}</b>
                        <span>
                          {l.value_num} {l.unit} <LabFlag lab={l} />
                        </span>
                        <small>
                          参考范围 {rangeOf(l)} {l.unit}
                        </small>
                        {l.notes && <small>{l.notes}</small>}
                      </div>
                    ))}
                  </div>
                )
              }}
            />
          </ComposedChart>
        </ResponsiveContainer>
      </div>
      <div className="cw-plot-legend">
        {series.map((s) => (
          <span key={s.key}>
            <i style={{ background: colors.get(s.key) }} />
            {s.label}
          </span>
        ))}
        {bands.map((b) => (
          <span key={b.name + b.index} className="cw-range-key">
            <i style={{ color: b.color }} />
            {b.name} 参考区间 {b.low}–{b.high}
          </span>
        ))}
      </div>
      {sameDayRepeats && (
        <p className="cw-small">同日多次测量以最后录入值连线，悬停可查看当日全部测量。</p>
      )}
    </section>
  )
}

function TrendContent({
  options,
  labs,
  onEdit,
  onRemove,
}: {
  options: Series[]
  labs: Lab[]
  onEdit: (l?: Lab) => void
  onRemove: (l: Lab) => void
}) {
  const initialPanel = options[0].panel
  const [panel, setPanel] = useState(initialPanel)
  const [selection, setSelection] = useState<string[]>(
    options
      .filter((s) => s.panel === initialPanel)
      .slice(0, 2)
      .map((s) => s.key),
  )
  const [days, setDays] = useState(0)
  const [showAll, setShowAll] = useState(false)
  const effectivePanel =
    panel === allPanels || options.some((s) => s.panel === panel) ? panel : initialPanel
  const visible = options.filter((s) => effectivePanel === allPanels || s.panel === effectivePanel)
  const selected = visible.filter((s) => selection.includes(s.key))
  const colors = new Map(visible.map((s, i) => [s.key, palette[i % palette.length]]))
  const units = [...new Set(selected.map((s) => s.unit))]
  const anchor = labs.reduce((max, row) => {
    const time = measuredTime(row.measured_date)
    return Number.isFinite(time) ? Math.max(max, time) : max
  }, Number.NEGATIVE_INFINITY)
  const start = days ? anchor - days * dayMs : Number.NEGATIVE_INFINITY
  const displayRows = labs.filter(
    (l) =>
      selected.some(
        (s) => s.label === l.indicator_name && s.unit === l.unit && s.panel === l.panel_name,
      ) && measuredTime(l.measured_date) >= start,
  )
  const updatePanel = (next: string) => {
    setPanel(next)
    setShowAll(false)
    if (next !== allPanels)
      setSelection(
        options
          .filter((s) => s.panel === next)
          .slice(0, 2)
          .map((s) => s.key),
      )
  }
  return (
    <>
      <article className="cw-panel cw-trends">
        <header className="cw-section-head">
          <div className="cw-title">
            <span className="cw-tile">
              <Activity size={18} />
            </span>
            <h3>指标趋势</h3>
          </div>
          <label className="cw-selectwrap">
            <ListFilter size={13} />
            <select
              aria-label="趋势检验面板"
              value={effectivePanel}
              onChange={(e) => updatePanel(e.target.value)}
            >
              {[...new Set(options.map((s) => s.panel))].map((v) => (
                <option key={v}>{v}</option>
              ))}
              <option value={allPanels}>跨面板对比</option>
            </select>
            <ChevronDown size={12} />
          </label>
        </header>
        <div className="cw-series-controls">
          <div className="cw-series-picker">
            {visible.map((s) => {
              const picked = selection.includes(s.key)
              return (
                <button
                  key={s.key}
                  aria-pressed={picked}
                  className={'cw-series-btn ' + (picked ? 'selected' : '')}
                  onClick={() => {
                    setSelection((old) => (picked ? old.filter((k) => k !== s.key) : [...old, s.key]))
                    setShowAll(false)
                  }}
                >
                  <i
                    style={{
                      background: picked ? colors.get(s.key) : 'transparent',
                      borderColor: colors.get(s.key),
                    }}
                  >
                    {picked && <Check size={9} />}
                  </i>
                  {s.label}
                  {visible.filter((v) => v.label === s.label).length > 1 && ' · ' + (s.unit || '无单位')}
                </button>
              )
            })}
          </div>
          <label className="cw-period">
            <CalendarDays size={13} />
            <select
              aria-label="趋势时间范围"
              value={days}
              onChange={(e) => setDays(Number(e.target.value))}
            >
              <option value={0}>全部时间</option>
              <option value={90}>末次记录前 90 天</option>
              <option value={180}>末次记录前 180 天</option>
            </select>
          </label>
        </div>
        {selected.length === 0 ? (
          <div className="cw-empty">
            <Activity />
            选择指标以查看趋势
          </div>
        ) : (
          units.map((u) => (
            <Plot key={u} series={selected.filter((s) => s.unit === u)} start={start} colors={colors} />
          ))
        )}
      </article>
      {selected.length > 0 && (
        <div className="cw-metric-grid">
          {selected.map((s) => {
            const rows = s.records.filter((l) => measuredTime(l.measured_date) >= start)
            const last = rows[rows.length - 1],
              prior = rows[rows.length - 2]
            if (!last) return null
            const delta = prior ? last.value_num! - prior.value_num! : null
            return (
              <article key={s.key} className="cw-metric">
                <div>
                  <span className="cw-color-dot" style={{ background: colors.get(s.key) }} />
                  <b>{s.label}</b>
                  <LabFlag lab={last} />
                </div>
                <div className="cw-metric-value">
                  {last.value_num}
                  <small>{s.unit}</small>
                </div>
                <footer>
                  {last.measured_date}
                  {delta != null && (
                    <span>
                      {delta < 0 ? <TrendingDown size={13} /> : <TrendingUp size={13} />}较上次{' '}
                      {delta > 0 ? '+' : ''}
                      {Number(delta.toPrecision(4))}
                    </span>
                  )}
                </footer>
              </article>
            )
          })}
        </div>
      )}
      <article className="cw-panel">
        <header className="cw-section-head">
          <div className="cw-title">
            <FlaskConical size={17} />
            <h3>测量明细</h3>
            <span className="cw-count">{displayRows.length}</span>
          </div>
          <button className="cw-quiet" onClick={() => onEdit()}>
            <Plus size={14} />
            录检验
          </button>
        </header>
        {displayRows.length ? (
          <>
            <LabTable
              labs={showAll ? displayRows : displayRows.slice(0, 6)}
              onEdit={onEdit}
              onRemove={onRemove}
            />
            {displayRows.length > 6 && (
              <button className="cw-more" onClick={() => setShowAll(!showAll)}>
                {showAll ? '收起记录' : '查看全部 ' + displayRows.length + ' 条记录'}
                <ChevronDown size={13} />
              </button>
            )}
          </>
        ) : (
          <p className="cw-empty">当前选择没有测量记录</p>
        )}
      </article>
    </>
  )
}

export function LabTable({
  labs,
  onEdit,
  onRemove,
}: {
  labs: Lab[]
  onEdit: (l: Lab) => void
  onRemove: (l: Lab) => void
}) {
  return (
    <div className="cw-table-scroll">
      <table className="cw-table">
        <thead>
          <tr>
            <th>日期</th>
            <th>指标</th>
            <th>测量结果</th>
            <th>参考范围</th>
            <th>状态</th>
            <th aria-label="操作" />
          </tr>
        </thead>
        <tbody>
          {labs.map((l) => (
            <tr key={l.id}>
              <td>{l.measured_date}</td>
              <td>
                <strong>{l.indicator_name}</strong>
              </td>
              <td>
                {l.value_num ?? l.value_text} <small>{l.unit}</small>
                {l.recist && ' · ' + l.recist}
              </td>
              <td>{rangeOf(l)}</td>
              <td>
                <LabFlag lab={l} />
              </td>
              <td>
                <div className="cw-row-actions">
                  <button
                    title={'编辑 ' + l.indicator_name}
                    className="cw-icon"
                    onClick={() => onEdit(l)}
                  >
                    <Pencil size={13} />
                  </button>
                  <button
                    title={'删除 ' + l.indicator_name}
                    className="cw-icon"
                    onClick={() => onRemove(l)}
                  >
                    <Trash2 size={13} />
                  </button>
                </div>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

export default function Trends({
  labs,
  onEdit,
  onRemove,
}: {
  labs: Lab[]
  onEdit: (l?: Lab) => void
  onRemove: (l: Lab) => void
}) {
  const options = useMemo(() => collectSeries(labs), [labs])
  if (!options.length)
    return (
      <article className="cw-panel cw-empty">
        <Activity size={28} />
        <strong>暂无数值趋势</strong>
        <button className="btn" onClick={() => onEdit()}>
          <Plus size={15} />
          添加检验记录
        </button>
      </article>
    )
  return <TrendContent options={options} labs={labs} onEdit={onEdit} onRemove={onRemove} />
}
