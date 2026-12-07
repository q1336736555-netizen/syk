import { useState } from 'react'
import {
  Activity,
  ArrowDownUp,
  ArrowRight,
  ChartNoAxesColumnIncreasing,
  ChevronDown,
  ChevronRight,
  CircleDot,
  ClipboardList,
  Database,
  Dna,
  FolderClosed,
  FolderPlus,
  HeartPulse,
  Layers3,
  PanelLeftClose,
  PanelLeftOpen,
  Pill,
  Plus,
  SearchX,
  Star,
  Tags,
  UserRound,
} from 'lucide-react'
import type { CaseCard, Collection, Overview, Status } from '../types'
import { statuses } from '../types'

export type View = 'all' | 'in_treatment' | 'follow_up' | 'starred'
export type Sort = 'code_asc' | 'updated_desc' | 'created_desc'
export interface Filters {
  view: View
  collection: number | null
  cancer: string
  marker: string
  tag: string
  q: string
  status: Status | ''
}
export const emptyFilters: Filters = {
  view: 'all',
  collection: null,
  cancer: '',
  marker: '',
  tag: '',
  q: '',
  status: '',
}
export const views = {
  all: '全部病例',
  in_treatment: '治疗中',
  follow_up: '随访中',
  starred: '星标重点',
}
const navIcons = { all: Layers3, in_treatment: Activity, follow_up: HeartPulse, starred: Star }

interface SideProps {
  collapsed: boolean
  onCollapse: () => void
  filters: Filters
  change: (filters: Filters) => void
  cards: CaseCard[]
  collections: Collection[]
  overview?: Overview
  manage: (c?: Collection) => void
}
export function Sidebar({
  collapsed,
  onCollapse,
  filters: f,
  change,
  cards,
  collections,
  overview,
  manage,
}: SideProps) {
  const [more, setMore] = useState(false)
  const counts = {
    all: cards.length,
    in_treatment: cards.filter((c) => c.status === 'in_treatment').length,
    follow_up: cards.filter((c) => c.status === 'follow_up').length,
    starred: cards.filter((c) => c.starred).length,
  }
  const cancers = [...new Set(cards.map((c) => c.cancer_type).filter(Boolean))]
  const markers = [...new Set(cards.flatMap((c) => c.biomarkers))]
  return (
    <aside className={'sidebar' + (collapsed ? ' compact' : '')} aria-label="工作空间导航">
      <div className="rail-intro">
        <div className="workspace-icon">
          <Database size={17} />
        </div>
        <div className="rail-copy">
          <b>我的工作空间</b>
          <small>本地病例库</small>
        </div>
        <button
          className="icon-btn collapse-btn"
          onClick={onCollapse}
          title={collapsed ? '展开侧栏' : '收起侧栏'}
          aria-label={collapsed ? '展开侧栏' : '收起侧栏'}
        >
          {collapsed ? <PanelLeftOpen size={17} /> : <PanelLeftClose size={16} />}
        </button>
      </div>
      <div className="rail-scroll">
        <section className="rail-section">
          <h3>智能视图</h3>
          <nav>
            {(Object.keys(views) as View[]).map((key) => {
              const Icon = navIcons[key],
                active = !f.collection && f.view === key
              return (
                <button
                  key={key}
                  className={'rail-nav ' + (active ? 'selected' : '')}
                  title={views[key]}
                  aria-pressed={active}
                  onClick={() => change({ ...emptyFilters, view: key })}
                >
                  <Icon size={17} />
                  <span>{views[key]}</span>
                  <small>{counts[key]}</small>
                </button>
              )
            })}
          </nav>
        </section>
        <section className="rail-section">
          <div className="rail-section-head">
            <h3>研究专题</h3>
            <button
              className="tiny-icon"
              aria-label="新增研究专题"
              title="新增研究专题"
              onClick={() => manage()}
            >
              <Plus size={15} />
            </button>
          </div>
          {collapsed ? (
            <button className="rail-nav" onClick={onCollapse} title="研究专题">
              <FolderClosed size={17} />
            </button>
          ) : (
            collections.map((c) => (
              <div className={'folder-row ' + (f.collection === c.id ? 'current' : '')} key={c.id}>
                <button
                  className="folder-name"
                  title={c.name}
                  onClick={() => change({ ...emptyFilters, collection: c.id })}
                >
                  <span className="folder-icon" style={{ color: c.color }}>
                    <FolderClosed size={16} />
                  </span>
                  <span>{c.name}</span>
                </button>
                <button
                  className="folder-manage"
                  onClick={() => manage(c)}
                  title={'管理' + c.name}
                  aria-label={'管理' + c.name}
                >
                  <span>{c.case_count}</span>
                  <ChevronRight size={13} />
                </button>
              </div>
            ))
          )}
          {!collapsed && !collections.length && (
            <button className="subtle-action" onClick={() => manage()}>
              <FolderPlus size={14} /> 新建专题
            </button>
          )}
        </section>
        {!collapsed && (
          <section className="rail-section facet-section">
            <h3>快速筛选</h3>
            <p>
              <CircleDot size={13} />
              癌种
            </p>
            <div className="facet-chips">
              {cancers.map((c) => (
                <button
                  aria-pressed={f.cancer === c}
                  className={'chip ' + (f.cancer === c ? 'chosen' : '')}
                  key={c}
                  onClick={() => change({ ...f, cancer: f.cancer === c ? '' : c })}
                >
                  {c}
                </button>
              ))}
            </div>
            <p>
              <Dna size={13} />
              生物标志物
            </p>
            <div className="facet-chips">
              {(more ? markers : markers.slice(0, 4)).map((m) => (
                <button
                  aria-pressed={f.marker === m}
                  className={'chip ' + (f.marker === m ? 'chosen' : '')}
                  key={m}
                  onClick={() => change({ ...f, marker: f.marker === m ? '' : m })}
                >
                  {m}
                </button>
              ))}
              {markers.length > 4 && (
                <button className="chip" aria-expanded={more} onClick={() => setMore(!more)}>
                  {more ? '收起' : '+' + (markers.length - 4)}
                </button>
              )}
            </div>
          </section>
        )}
      </div>
      {!collapsed && (
        <section className="cohort-card">
          <h3>
            <ChartNoAxesColumnIncreasing size={16} />
            全库疗效概览
          </h3>
          <div className="cohort-metrics">
            {(['orr', 'dcr'] as const).map((k, i) => (
              <div key={k}>
                <small>{i ? '疾病控制率' : '客观缓解率'}</small>
                <b>
                  {overview?.[k] == null ? '—' : Math.round(overview[k]! * 100)}
                  <em>%</em>
                </b>
                <span>{k.toUpperCase()}</span>
              </div>
            ))}
          </div>
          <div className="cohort-foot">
            <span className="live-dot" />
            可评估病例 <b>{overview?.evaluable_cases ?? '—'} 例</b>
          </div>
        </section>
      )}
    </aside>
  )
}

interface StreamProps {
  cards?: CaseCard[]
  error?: string
  selectedId: number | null
  choose: (id: number) => void
  shield: boolean
  sort: Sort
  setSort: (v: Sort) => void
  star: (c: CaseCard) => void
  onNew: () => void
  filters: Filters
  change: (f: Filters) => void
  retry: () => void
}
export function CaseStream({
  cards,
  error,
  selectedId,
  choose,
  shield,
  sort,
  setSort,
  star,
  onNew,
  filters,
  change,
  retry,
}: StreamProps) {
  const status =
    filters.view === 'in_treatment' || filters.view === 'follow_up' ? filters.view : filters.status
  return (
    <section className="case-stream glass" aria-label="病例列表">
      <header className="stream-heading">
        <div>
          <ClipboardList size={17} />
          <h2>病例列表</h2>
          <span className="count">{cards?.length ?? '—'}</span>
        </div>
        <button className="tiny-icon" title="新建病例" aria-label="新建病例" onClick={onNew}>
          <Plus size={17} />
        </button>
      </header>
      <div className="stream-controls">
        <label className="select-wrap">
          <CircleDot size={13} />
          <select
            aria-label="病例状态"
            value={status}
            onChange={(e) =>
              change({
                ...filters,
                view: filters.view === 'starred' ? 'starred' : 'all',
                status: e.target.value as Status | '',
              })
            }
          >
            <option value="">全部状态</option>
            {Object.entries(statuses).map(([v, l]) => (
              <option key={v} value={v}>
                {l}
              </option>
            ))}
          </select>
          <ChevronDown size={12} />
        </label>
        <label className="select-wrap sort">
          <ArrowDownUp size={13} />
          <select aria-label="病例排序" value={sort} onChange={(e) => setSort(e.target.value as Sort)}>
            <option value="code_asc">编号顺序</option>
            <option value="updated_desc">最近更新</option>
            <option value="created_desc">最近创建</option>
          </select>
        </label>
      </div>
      <div className="case-scroll">
        {error ? (
          <div className="small-empty">
            <p>{error}</p>
            <button className="btn" onClick={retry}>
              重新加载
            </button>
          </div>
        ) : !cards ? (
          <div className="loading-skeleton" aria-label="病例加载中" />
        ) : !cards.length ? (
          <div className="small-empty">
            <SearchX />
            <b>没有匹配的病例</b>
            <button className="btn" onClick={() => change({ ...emptyFilters })}>
              重置筛选
            </button>
          </div>
        ) : (
          cards.map((c) => {
            const selected = c.id === selectedId
            const displayName = shield ? c.name_masked : c.pii?.patient_name || c.name_masked
            return (
              <article key={c.id} className={'case-card ' + (selected ? 'active' : '')}>
                <button
                  className="card-hit"
                  onClick={() => choose(c.id)}
                  aria-label={'选择病例 ' + c.case_code}
                  aria-pressed={selected}
                />
                <div className="card-code">
                  <span className="record-dot" />
                  {c.case_code}
                </div>
                <button
                  className={'card-star icon-btn ' + (c.starred ? 'starred' : '')}
                  onClick={() => star(c)}
                  aria-label={(c.starred ? '取消星标 ' : '星标 ') + c.case_code}
                >
                  <Star size={15} fill={c.starred ? 'currentColor' : 'none'} />
                </button>
                <h3>{c.diagnosis}</h3>
                <div className="case-demographics">
                  <span>
                    <UserRound size={12} />
                    {[displayName, c.gender, c.age != null ? c.age + '岁' : '']
                      .filter(Boolean)
                      .join(' · ') || '未录入人口学资料'}
                  </span>
                  {c.stage && <span className="stage">{c.stage}</span>}
                </div>
                <div className="case-tags">
                  {c.cancer_type && <span className="cancer-tag">{c.cancer_type}</span>}
                  {c.biomarkers.slice(0, 2).map((m, i) => (
                    <span key={i}>{m}</span>
                  ))}
                </div>
                <div className="card-regimen">
                  <Pill size={12} />
                  <span title={c.active_regimens.join('、')}>
                    {c.active_regimens.join('、') || '暂无在用方案'}
                  </span>
                </div>
                <div className="card-bottom">
                  <span className={'card-response ' + c.latest_recist.toLowerCase()}>
                    {c.latest_recist || '待评估'}
                  </span>
                  <time dateTime={c.updated_at}>{c.updated_at.slice(0, 10).replaceAll('-', '.')}</time>
                </div>
              </article>
            )
          })
        )}
      </div>
    </section>
  )
}

export function SelectedFilters({
  filters: f,
  change,
  shield,
}: {
  filters: Filters
  change: (f: Filters) => void
  shield: boolean
}) {
  const active = (['q', 'cancer', 'marker', 'tag'] as const).filter((k) => !!f[k])
  return (
    <>
      {active.map((k) => (
        <button
          key={k}
          className="chip chosen filter-value"
          title="移除此筛选"
          onClick={() => change({ ...f, [k]: '' })}
        >
          <Tags size={11} />
          {k === 'q' && shield ? '关键词筛选' : f[k]} ×
        </button>
      ))}
    </>
  )
}
export function EmptyDetail({ create }: { create: () => void }) {
  return (
    <div className="empty-detail glass">
      <Layers3 size={34} />
      <h2>选择病例查看临床记录</h2>
      <button className="btn primary" onClick={create}>
        新建病例 <ArrowRight size={15} />
      </button>
    </div>
  )
}
