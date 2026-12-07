import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowDownToLine,
  BookOpen,
  Check,
  ChevronRight,
  CircleHelp,
  Database,
  Eye,
  FolderOpen,
  Layers3,
  LoaderCircle,
  Moon,
  Plus,
  RefreshCw,
  Search,
  Settings2,
  ShieldCheck,
  Sparkles,
  Sun,
  X,
} from 'lucide-react'
import { api, json } from './api'
import { useResource } from './useResource'
import { useShieldedCards, useShieldedDetail, hasRedactedEditorFields } from './privacy'
import type {
  CaseCard,
  CaseDetail,
  Collection,
  Lab,
  Note,
  Overview,
  Provider,
  Regimen,
  Template,
} from './types'
import {
  EmptyDetail,
  Sidebar,
  CaseStream,
  SelectedFilters,
  emptyFilters,
  views,
  type Filters,
  type Sort,
} from './components/Library'
import { CollectionDialog, Palette } from './components/LibraryDialogs'
import { Modal } from './ui'
import CaseWorkspace, { type CaseTab } from './components/CaseWorkspace'

const AgentDock = lazy(() => import('./agent/AgentDock'))
const CaseForm = lazy(() => import('./forms').then((m) => ({ default: m.CaseForm })))
const RegimenForm = lazy(() => import('./forms').then((m) => ({ default: m.RegimenForm })))
const LabForm = lazy(() => import('./forms').then((m) => ({ default: m.LabForm })))
const NoteForm = lazy(() => import('./forms').then((m) => ({ default: m.NoteForm })))
const ExportForm = lazy(() => import('./forms').then((m) => ({ default: m.ExportForm })))
const SettingsForm = lazy(() => import('./forms').then((m) => ({ default: m.SettingsForm })))

type Dialog =
  | { kind: 'new' | 'edit' | 'export' | 'settings' | 'search' | 'delete' }
  | { kind: 'regimen'; record?: Regimen }
  | { kind: 'lab'; record?: Lab }
  | { kind: 'note'; record?: Note }
  | { kind: 'collection'; record?: Collection }
const noCases: CaseCard[] = [],
  noCollections: Collection[] = [],
  noTemplates: Template[] = [],
  noProviders: Provider[] = []

export default function App() {
  const [generation, setGeneration] = useState(0)
  return (
    <Workspace
      key={generation}
      restored={generation > 0}
      onRestored={() => setGeneration((n) => n + 1)}
    />
  )
}

function Workspace({ restored, onRestored }: { restored: boolean; onRestored: () => void }) {
  const [shield, setShield] = useState(true)
  const [night, setNight] = useState(document.documentElement.dataset.theme === 'night')
  const [collapsed, setCollapsed] = useState(() => matchMedia('(max-width:820px)').matches)
  const [filters, setFilters] = useState<Filters>({ ...emptyFilters }),
    [sort, setSort] = useState<Sort>('code_asc')
  const [selected, setSelected] = useState<number | null>(null)
  const [caseTab, setCaseTab] = useState<{ id: number; tab: CaseTab } | null>(null)
  const [dialog, setDialog] = useState<Dialog | null>(null),
    [revision, setRevision] = useState(0)
  const [dock, setDock] = useState<'chat' | 'extract' | null>(null)
  const [toast, setToast] = useState<{ message: string; id: number } | null>(
    restored ? { message: '已恢复本地备份', id: Date.now() } : null,
  )
  const [deleting, setDeleting] = useState(false)
  const [mobileDetail, setMobileDetail] = useState(false)
  const stars = useRef(new Set<number>())
  const refresh = useCallback(() => setRevision((n) => n + 1), [])
  const notify = useCallback((message: string) => setToast({ message, id: Date.now() }), [])
  const close = () => setDialog(null)

  const all = useResource<CaseCard[]>('/cases?sort=code_asc&include_pii=false', revision)
  const collections = useResource<Collection[]>('/collections', revision)
  const templates = useResource<Template[]>('/templates', revision)
  const providers = useResource<Provider[]>('/agent/providers', revision)
  const overview = useResource<Overview>('/analytics/overview', revision)
  const query = new URLSearchParams({ sort, include_pii: 'false' })
  const status =
    filters.view === 'in_treatment' || filters.view === 'follow_up' ? filters.view : filters.status
  if (status) query.set('status', status)
  if (filters.collection) query.set('collection_id', String(filters.collection))
  if (filters.view === 'starred') query.set('starred', 'true')
  if (filters.cancer) query.set('cancer_type', filters.cancer)
  if (filters.tag) query.set('tag', filters.tag)
  if (filters.q) query.set('q', filters.q)
  const listPath = '/cases?' + query
  const isWholeLibrary = listPath === '/cases?sort=code_asc&include_pii=false'
  const subset = useResource<CaseCard[]>(isWholeLibrary ? null : listPath, revision)
  const list = isWholeLibrary ? all : subset
  query.set('include_pii', 'true')
  const revealed = useResource<CaseCard[]>(shield ? null : '/cases?' + query, revision)
  const safeLibrary = useShieldedCards(all.data, shield, revision)
  const safeSubset = useShieldedCards(isWholeLibrary ? undefined : list.data, shield, revision)
  const listData = shield
    ? isWholeLibrary
      ? safeLibrary.data
      : safeSubset.data
    : (revealed.data ?? list.data)
  // The backend's tag filter is for case tags. Biomarkers are their own JSON array.
  const filtered = useMemo(
    () => listData?.filter((c) => !filters.marker || c.biomarkers.includes(filters.marker)),
    [listData, filters.marker],
  )
  const candidates =
    filtered ?? list.data?.filter((c) => !filters.marker || c.biomarkers.includes(filters.marker))
  const selectedId = candidates?.find((c) => c.id === selected)?.id ?? candidates?.[0]?.id ?? null
  const detail = useResource<CaseDetail>(
    selectedId ? '/cases/' + selectedId + '?include_pii=false' : null,
    revision,
  )
  const privateDetail = useResource<CaseDetail>(
    !shield && selectedId ? '/cases/' + selectedId + '?include_pii=true' : null,
    revision,
  )
  const original = (!shield && privateDetail.data) || detail.data
  const safeDetail = useShieldedDetail(detail.data, shield, revision)
  const item = shield ? safeDetail.data : original
  const currentProvider = providers.data?.find((p) => p.is_active)
  const collection = collections.data?.find((c) => c.id === filters.collection)
  const location = collection?.name || views[filters.view]
  const resourceError =
    all.error ||
    collections.error ||
    templates.error ||
    overview.error ||
    providers.error ||
    revealed.error ||
    privateDetail.error ||
    safeLibrary.error ||
    safeSubset.error ||
    safeDetail.error
  const live = !!all.data && !resourceError && !list.error
  useEffect(() => {
    document.documentElement.dataset.theme = night ? 'night' : 'day'
    try {
      localStorage.setItem('oncovault.theme', night ? 'night' : 'day')
      if (document.querySelector('meta[name="oncovault-token"]'))
        document.cookie = `oncovault_theme=${night ? 'night' : 'day'}; Path=/; SameSite=Strict; Max-Age=31536000`
    } catch {
      /* session theme still applies */
    }
  }, [night])
  useEffect(() => {
    if (!toast) return
    const timer = setTimeout(() => setToast(null), 4200)
    return () => clearTimeout(timer)
  }, [toast])
  const toggleShield = useCallback(() => setShield((s) => !s), [])
  useEffect(() => {
    const keydown = (e: KeyboardEvent) => {
      if (e.ctrlKey && e.shiftKey && e.key.toLowerCase() === 'p') {
        e.preventDefault()
        toggleShield()
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        if (!document.querySelector('[data-ov-modal]')) setDialog({ kind: 'search' })
      }
      if (e.key === 'Escape' && !document.querySelector('[data-ov-modal]')) setDock(null)
    }
    window.addEventListener('keydown', keydown)
    return () => window.removeEventListener('keydown', keydown)
  }, [toggleShield])
  function choose(id: number) {
    setSelected(id)
    setMobileDetail(true)
  }
  function change(f: Filters) {
    setFilters(f)
    setMobileDetail(false)
    if (matchMedia('(max-width:820px)').matches) setCollapsed(true)
  }
  async function star(c: CaseCard) {
    if (stars.current.has(c.id)) return
    stars.current.add(c.id)
    try {
      await api('/cases/' + c.id, json('PUT', { starred: !c.starred }))
      refresh()
    } catch (e) {
      notify((e as Error).message)
    } finally {
      stars.current.delete(c.id)
    }
  }
  function saved(message: string) {
    close()
    refresh()
    notify(message)
  }
  async function deleteCase() {
    if (!item || deleting) return
    setDeleting(true)
    try {
      await api('/cases/' + item.id, json('DELETE'))
      setSelected(null)
      saved('病例已删除')
    } catch (e) {
      notify((e as Error).message)
    } finally {
      setDeleting(false)
    }
  }
  const dataCollections = collections.data ?? noCollections,
    dataTemplates = templates.data ?? noTemplates
  const dataCases = safeLibrary.data ?? noCases,
    dataProviders = providers.data ?? noProviders
  const regimen =
    dialog?.kind === 'regimen' ? original?.regimens.find((r) => r.id === dialog.record?.id) : undefined
  const lab =
    dialog?.kind === 'lab' ? original?.lab_records.find((r) => r.id === dialog.record?.id) : undefined
  const note =
    dialog?.kind === 'note'
      ? original?.clinical_notes.find((r) => r.id === dialog.record?.id)
      : undefined
  const protectedEdit =
    shield &&
    !!item &&
    ((dialog?.kind === 'edit' && hasRedactedEditorFields(original, item)) ||
      (dialog?.kind === 'regimen' &&
        !!dialog.record &&
        hasRedactedEditorFields(
          regimen,
          item.regimens.find((r) => r.id === regimen?.id),
        )) ||
      (dialog?.kind === 'lab' &&
        !!dialog.record &&
        hasRedactedEditorFields(
          lab,
          item.lab_records.find((r) => r.id === lab?.id),
        )) ||
      (dialog?.kind === 'note' &&
        !!dialog.record &&
        hasRedactedEditorFields(
          note,
          item.clinical_notes.find((r) => r.id === note?.id),
        )))
  return (
    <div
      className={
        'app-shell' +
        (dock ? ' dock-open' : '') +
        (collapsed ? ' rail-closed' : '') +
        (mobileDetail ? ' mobile-detail' : '')
      }
    >
      <header className="topbar">
        <div className="brand">
          <span className="brand-mark">
            <Layers3 strokeWidth={2.1} size={24} />
          </span>
          <div>
            <b>
              Onco<span>Vault</span>
            </b>
            <small>肿瘤临床工作台</small>
          </div>
        </div>
        <button className="global-search" onClick={() => setDialog({ kind: 'search' })}>
          <Search size={16} />
          <span>搜索病例、用药、病程…</span>
          <kbd>Ctrl K</kbd>
        </button>
        <div className="top-actions">
          <button className="btn primary new-case" onClick={() => setDialog({ kind: 'new' })}>
            <Plus size={16} />
            新建病例
          </button>
          <button className="btn export-btn" onClick={() => setDialog({ kind: 'export' })}>
            <ArrowDownToLine size={15} />
            <span>科研导出</span>
          </button>
          <span className="action-divider" />
          <button
            className={'shield-toggle ' + (shield ? 'protected' : '')}
            title="切换隐私护盾（Ctrl+Shift+P）"
            aria-pressed={shield}
            onClick={toggleShield}
          >
            {shield ? <ShieldCheck size={16} /> : <Eye size={16} />}
            <span>{shield ? '隐私保护' : '隐私可见'}</span>
          </button>
          <button
            className="icon-btn"
            title={night ? '切换极光白亚克力' : '切换深空夜班亚克力'}
            aria-label={night ? '切换日间主题' : '切换夜间主题'}
            onClick={() => setNight((v) => !v)}
          >
            {night ? <Sun size={18} /> : <Moon size={18} />}
          </button>
          <button
            className={'agent-trigger ' + (dock ? 'active' : '')}
            aria-expanded={!!dock}
            onClick={() => setDock((v) => (v ? null : 'chat'))}
          >
            <Sparkles size={16} />
            AI 助手{currentProvider && <i className="live-dot" />}
          </button>
          <button
            className="icon-btn"
            onClick={() => setDialog({ kind: 'settings' })}
            aria-label="设置与备份"
            title="设置与备份"
          >
            <Settings2 size={18} />
          </button>
        </div>
      </header>
      <div className="desk">
        <Sidebar
          collapsed={collapsed}
          onCollapse={() => setCollapsed((v) => !v)}
          filters={filters}
          change={change}
          cards={dataCases}
          collections={dataCollections}
          overview={overview.data}
          manage={(record) => setDialog({ kind: 'collection', record })}
        />
        <main className="main-area">
          <div className="page-intro">
            <div>
              <div className="breadcrumbs">
                <BookOpen size={13} />
                <button onClick={() => change({ ...emptyFilters })}>工作空间</button>
                <ChevronRight size={12} />
                <span>{location}</span>
              </div>
              <div className="page-title">
                <h1>病例资料库</h1>
                <SelectedFilters filters={filters} change={change} shield={shield} />
              </div>
            </div>
            <div className="library-state">
              <span className={'live-dot ' + (live ? '' : 'waiting')} />
              {live
                ? '本地数据库已连接'
                : resourceError || list.error
                  ? '本地服务连接异常'
                  : '正在连接本地服务'}
              <button className="tiny-icon" aria-label="刷新工作台" title="刷新工作台" onClick={refresh}>
                <RefreshCw size={13} />
              </button>
            </div>
          </div>
          {resourceError && (
            <div role="alert" className="error resource-error">
              {resourceError}{' '}
              <button className="subtle-action" onClick={refresh}>
                重试
              </button>
            </div>
          )}
          <div className="reading-grid">
            <CaseStream
              cards={filtered}
              error={list.error}
              selectedId={selectedId}
              choose={choose}
              shield={shield}
              sort={sort}
              setSort={setSort}
              star={star}
              onNew={() => setDialog({ kind: 'new' })}
              filters={filters}
              change={change}
              retry={refresh}
            />
            <section className="detail-scroll" aria-label="病例详情">
              <button className="mobile-back btn" onClick={() => setMobileDetail(false)}>
                <FolderOpen size={15} />
                返回病例列表
              </button>
              {item ? (
                <CaseWorkspace
                  key={item.id}
                  item={item}
                  shield={shield}
                  tab={caseTab?.id === item.id ? caseTab.tab : 'trends'}
                  onTabChange={(tab) => setCaseTab({ id: item.id, tab })}
                  onEdit={() => setDialog({ kind: 'edit' })}
                  onDelete={() => setDialog({ kind: 'delete' })}
                  onRegimen={(record) => setDialog({ kind: 'regimen', record })}
                  onLabs={(record) => setDialog({ kind: 'lab', record })}
                  onNote={(record) => setDialog({ kind: 'note', record })}
                  onAgent={() => setDock('extract')}
                  onRefresh={refresh}
                  notify={notify}
                />
              ) : detail.error ? (
                <div className="small-empty glass">
                  <CircleHelp />
                  <p>{detail.error}</p>
                  <button className="btn" onClick={refresh}>
                    重试
                  </button>
                </div>
              ) : selectedId || !filtered ? (
                <div className="loading-skeleton hero-load" aria-label="正在加载病例详情" />
              ) : (
                <EmptyDetail create={() => setDialog({ kind: 'new' })} />
              )}
            </section>
          </div>
        </main>
        {dock && (
          <div className="dock-frame">
            <Suspense
              fallback={
                <div className="small-empty">
                  <LoaderCircle className="spin" />
                  正在加载助手
                </div>
              }
            >
              <AgentDock
                item={item ?? (selectedId ? { id: selectedId, case_code: '当前病例' } : null)}
                cohortIds={candidates?.map((c) => c.id) ?? []}
                providers={dataProviders}
                initialMode={dock}
                onModeChange={setDock}
                onClose={() => setDock(null)}
                onRefresh={refresh}
                notify={notify}
                shield={shield}
              />
            </Suspense>
          </div>
        )}
      </div>
      <footer className="statusbar">
        <span>
          <Database size={12} />
          本地工作区
        </span>
        <span className="status-end">
          <i className="live-dot" />
          {currentProvider?.display_name ?? '未选择模型'}
        </span>
      </footer>
      <Suspense
        fallback={
          dialog && (
            <Modal title="加载中" onClose={close}>
              <LoaderCircle className="spin" />
            </Modal>
          )
        }
      >
        {dialog?.kind === 'search' && (
          <Palette
            current={filters.q}
            shield={shield}
            onClose={close}
            filter={(q) => {
              change({ ...emptyFilters, q })
              close()
            }}
            choose={(id) => {
              change({ ...emptyFilters })
              choose(id)
              close()
            }}
          />
        )}
        {dialog?.kind === 'collection' && (
          <CollectionDialog
            item={dialog.record}
            onClose={close}
            onSaved={(removed) => {
              if (removed === filters.collection) change({ ...emptyFilters })
              saved(removed ? '专题已删除' : '专题已保存')
            }}
          />
        )}
        {protectedEdit && (
          <Modal title="编辑含隐私信息的原始记录" onClose={close}>
            <p>此记录的临床正文含有已遮罩的信息。编辑原文需要显示本机保存的内容。</p>
            <div className="modal-footer">
              <button className="btn" onClick={close}>
                取消
              </button>
              <button className="btn primary" onClick={() => setShield(false)}>
                <Eye size={15} />
                显示原文并编辑
              </button>
            </div>
          </Modal>
        )}
        {!protectedEdit && (dialog?.kind === 'new' || (dialog?.kind === 'edit' && item)) && (
          <CaseForm
            item={dialog.kind === 'edit' ? item : undefined}
            collections={dataCollections}
            shield={shield}
            onClose={close}
            onSaved={(id) => {
              change({ ...emptyFilters })
              choose(id)
              saved('病例已保存')
            }}
          />
        )}
        {!protectedEdit && dialog?.kind === 'regimen' && item && (
          <RegimenForm
            caseId={item.id}
            item={regimen}
            onClose={close}
            onSaved={() => saved('治疗方案已保存')}
          />
        )}
        {!protectedEdit && dialog?.kind === 'lab' && item && (
          <LabForm
            caseId={item.id}
            item={lab}
            templates={dataTemplates}
            onClose={close}
            onSaved={() => saved('检验记录已保存')}
          />
        )}
        {!protectedEdit && dialog?.kind === 'note' && item && (
          <NoteForm
            caseId={item.id}
            item={note}
            onClose={close}
            onSaved={() => saved('临床记录已保存')}
          />
        )}
        {dialog?.kind === 'export' && (
          <ExportForm
            cases={dataCases}
            filtered={filtered ?? noCases}
            selectedId={selectedId}
            collections={dataCollections}
            templates={dataTemplates}
            onClose={close}
          />
        )}
        {dialog?.kind === 'settings' && (
          <SettingsForm
            providers={dataProviders}
            templates={dataTemplates}
            onRefresh={refresh}
            onRestored={onRestored}
            onClose={close}
          />
        )}
        {dialog?.kind === 'delete' && item && (
          <Modal
            title="删除病例"
            onClose={() => {
              if (!deleting) close()
            }}
          >
            <p>
              确认删除 <strong>{item.case_code}</strong> 及其治疗方案、检验和病程记录？此操作无法撤销。
            </p>
            <div className="modal-footer">
              <button className="btn" disabled={deleting} onClick={close}>
                取消
              </button>
              <button className="btn danger" disabled={deleting} onClick={deleteCase}>
                确认删除病例
              </button>
            </div>
          </Modal>
        )}
      </Suspense>
      {toast && (
        <div className="toast" role="status">
          <Check size={16} />
          {toast.message}
          <button aria-label="关闭通知" onClick={() => setToast(null)}>
            <X size={13} />
          </button>
        </div>
      )}
    </div>
  )
}
