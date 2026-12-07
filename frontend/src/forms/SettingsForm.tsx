import { useRef, useState } from 'react'
import type { FormEvent } from 'react'
import {
  Archive,
  Check,
  Database,
  Download,
  FlaskConical,
  FolderOpen,
  HardDrive,
  PlugZap,
  Plus,
  Server,
  Trash2,
  Upload,
  Wifi,
} from 'lucide-react'
import { api, download, json } from '../api'
import type { Provider, Template } from '../types'
import { Modal } from '../ui'
import { asNumber, dataOf, Feedback, Field, Section, today, useAction } from './common'

type Action = ReturnType<typeof useAction>
type Report = (message: string) => void
const providerLabel: Record<string, string> = {
  local_qwen: '本地千问',
  kimi: 'Kimi',
  deepseek: 'DeepSeek',
  custom: '自定义',
}

function ProviderSettings({
  provider,
  action,
  report,
  onSaved,
}: {
  provider: Provider
  action: Action
  report: Report
  onSaved: (p: Provider) => void
}) {
  const [base, setBase] = useState(provider.base_url)
  const [model, setModel] = useState(provider.model_name)
  const [key, setKey] = useState('')
  const [temperature, setTemperature] = useState(String(provider.temperature))
  const [activate, setActivate] = useState(provider.is_active)
  const [models, setModels] = useState<string[]>([])
  const [tested, setTested] = useState('')
  const form = useRef<HTMLFormElement>(null)
  const url = '/agent/providers/' + encodeURIComponent(provider.id)
  async function save() {
    const result = await api<Provider>(
      url,
      json('PUT', {
        base_url: base.trim(),
        model_name: model.trim(),
        temperature: Number(temperature),
        is_active: activate,
        ...(key.trim() ? { api_key: key.trim() } : {}),
      }),
    )
    setKey('')
    onSaved(result)
  }
  function test() {
    if (!form.current?.reportValidity()) return
    void action.run(async () => {
      report('')
      setModels([])
      setTested('')
      await save()
      const test = await api<{ ok: boolean; models: string[]; error?: string }>(url + '/test', {
        method: 'POST',
      })
      if (!test.ok) throw new Error(test.error || '连接测试失败。')
      setModels(test.models)
      setTested('连接成功' + (test.models.length ? ' · 发现 ' + test.models.length + ' 个模型' : ''))
    })
  }
  return (
    <form
      ref={form}
      onSubmit={(e) => {
        e.preventDefault()
        void action.run(async () => {
          await save()
          report('模型配置已保存。')
        })
      }}
      className="ov-settings-form"
    >
      <div className="ov-section-heading">
        <h3>{provider.display_name}</h3>
        <span className={'ov-shield ' + (!provider.is_local ? 'remote' : '')}>
          {provider.is_local ? <HardDrive size={13} /> : <Wifi size={13} />}{' '}
          {provider.is_local ? '本地服务' : '云端脱敏'}
        </span>
      </div>
      <div className="ov-grid">
        <Field name="API 基础地址 *" full>
          <input
            type="url"
            required
            value={base}
            onChange={(e) => {
              setBase(e.target.value)
              setModels([])
              setTested('')
            }}
            placeholder="http://127.0.0.1:11434/v1"
          />
        </Field>
        <Field name="模型名称 *">
          <input required value={model} onChange={(e) => setModel(e.target.value)} />
        </Field>
        <Field name="Temperature">
          <input
            type="number"
            min="0"
            max="2"
            step="any"
            required
            value={temperature}
            onChange={(e) => setTemperature(e.target.value)}
          />
        </Field>
        <Field name="API Key" full>
          <input
            autoComplete="new-password"
            type="password"
            value={key}
            onChange={(e) => setKey(e.target.value)}
            placeholder={
              provider.has_api_key
                ? '已保存 ' + provider.api_key + ' · 留空保留原密钥'
                : '输入此服务的 API Key（如需）'
            }
          />
        </Field>
      </div>
      <label className="ov-check">
        <input type="checkbox" checked={activate} onChange={(e) => setActivate(e.target.checked)} />
        设为活跃模型
      </label>
      <div className="ov-actions">
        <button type="button" className="btn" disabled={action.busy} onClick={test}>
          <PlugZap size={15} />
          保存并测试连接 / 探测模型
        </button>
        <button type="submit" disabled={action.busy} className="btn primary">
          <Check size={15} />
          保存配置
        </button>
      </div>
      {tested && (
        <p role="status" className="ov-feedback">
          {tested}
        </p>
      )}
      {models.length > 0 && (
        <div className="ov-chips" aria-label="可选模型">
          {models.map((name) => (
            <button
              type="button"
              className={'ov-pill ' + (model === name ? 'selected' : '')}
              key={name}
              onClick={() => {
                setModel(name)
                report('已选模型，保存配置后生效。')
              }}
            >
              {name}
            </button>
          ))}
        </div>
      )}
    </form>
  )
}

function TemplateSettings({
  templates,
  onChange,
  action,
  report,
}: {
  templates: Template[]
  onChange: () => void
  action: Action
  report: Report
}) {
  const [panel, setPanel] = useState('')
  const [pending, setPending] = useState<number | null>(null)
  const panels = [...new Set(templates.map((t) => t.panel_name))]
  function add(e: FormEvent<HTMLFormElement>) {
    const target = e.currentTarget
    const get = dataOf(e)
    void action.run(async () => {
      const low = asNumber(get('low')),
        high = asNumber(get('high'))
      if (low !== null && high !== null && low > high) throw new Error('参考下限不能高于上限。')
      await api(
        '/templates',
        json('POST', {
          panel_name: get('panel'),
          indicator_name: get('name'),
          unit: get('unit'),
          ref_low: low,
          ref_high: high,
        }),
      )
      setPanel(get('panel'))
      target.reset()
      onChange()
      report('自定义模板已添加。')
    })
  }
  return (
    <>
      <Section title="添加自定义指标" icon={<Plus size={16} />}>
        <form onSubmit={add} className="ov-settings-form">
          <div className="ov-grid ov-template-grid">
            <Field name="面板名称 *">
              <input required name="panel" list="ov-panels" placeholder="选择或输入名称" />
              <datalist id="ov-panels">
                {panels.map((p) => (
                  <option key={p} value={p} />
                ))}
              </datalist>
            </Field>
            <Field name="指标名称 *">
              <input required name="name" placeholder="如 LDH" />
            </Field>
            <Field name="单位">
              <input name="unit" placeholder="如 U/L" />
            </Field>
            <Field name="参考下限">
              <input type="number" step="any" name="low" />
            </Field>
            <Field name="参考上限">
              <input type="number" step="any" name="high" />
            </Field>
          </div>
          <div className="ov-actions">
            <button className="btn primary" type="submit" disabled={action.busy}>
              <Plus size={15} />
              保存模板
            </button>
          </div>
        </form>
      </Section>
      <Section
        title="指标模板库"
        icon={<FlaskConical size={16} />}
        action={
          <select aria-label="筛选模板面板" value={panel} onChange={(e) => setPanel(e.target.value)}>
            <option value="">全部面板</option>
            {panels.map((p) => (
              <option key={p}>{p}</option>
            ))}
          </select>
        }
      >
        <div className="ov-preview-scroll" tabIndex={0}>
          <table>
            <thead>
              <tr>
                <th>面板</th>
                <th>指标</th>
                <th>单位</th>
                <th>参考范围</th>
                <th>来源 / 操作</th>
              </tr>
            </thead>
            <tbody>
              {templates
                .filter((t) => !panel || t.panel_name === panel)
                .map((t) => (
                  <tr key={t.id}>
                    <td>{t.panel_name}</td>
                    <td>{t.indicator_name}</td>
                    <td>{t.unit || '—'}</td>
                    <td>
                      {t.ref_low ?? '—'} ～ {t.ref_high ?? '—'}
                    </td>
                    <td>
                      {t.is_builtin ? (
                        '内置'
                      ) : pending === t.id ? (
                        <div className="ov-inline">
                          <button
                            className="ov-danger-link"
                            disabled={action.busy}
                            onClick={() =>
                              void action.run(async () => {
                                await api('/templates/' + t.id, { method: 'DELETE' })
                                setPending(null)
                                onChange()
                                report('自定义模板已删除。')
                              })
                            }
                          >
                            确认删除
                          </button>
                          <button className="ov-pill" onClick={() => setPending(null)}>
                            取消
                          </button>
                        </div>
                      ) : (
                        <button
                          className="icon-btn"
                          disabled={action.busy}
                          aria-label={'删除模板 ' + t.indicator_name}
                          onClick={() => setPending(t.id)}
                        >
                          <Trash2 size={15} />
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
            </tbody>
          </table>
        </div>
      </Section>
    </>
  )
}
function BackupSettings({
  action,
  onRestore,
  report,
}: {
  action: Action
  onRestore: () => void
  report: Report
}) {
  const [file, setFile] = useState<File | null>(null)
  const browse = useRef<HTMLInputElement>(null)
  return (
    <>
      <Section title="完整本地备份" icon={<Archive size={17} />}>
        <p className="ov-muted">
          ZIP 包含病例数据库、隔离身份映射、模型密钥及附件。请保存在受控的本地位置。
        </p>
        <div className="ov-actions">
          <button
            className="btn"
            disabled={action.busy}
            onClick={() =>
              void action.run(async () => {
                await api('/system/open-folder', json('POST', { folder: 'backups' }))
                report('已打开备份目录。')
              })
            }
          >
            <FolderOpen size={15} />
            打开备份目录
          </button>
          <button
            className="btn primary"
            disabled={action.busy}
            onClick={() =>
              void action.run(async () => {
                await download(
                  '/backup/create',
                  { method: 'POST' },
                  'OncoVault-backup-' + today() + '.zip',
                )
                report('本地备份已创建。')
              })
            }
          >
            <Download size={15} />
            下载 ZIP 备份
          </button>
        </div>
      </Section>
      <Section title="从 ZIP 恢复" icon={<Database size={17} />}>
        <p className="ov-muted">恢复会替换当前数据库与附件。请先确认已保留需要的工作数据。</p>
        <input
          ref={browse}
          hidden
          type="file"
          accept=".zip,application/zip"
          onChange={(e) => {
            const f = e.target.files?.[0]
            e.target.value = ''
            if (!f) return
            if (!/\.zip$/i.test(f.name)) {
              action.setError('请选择 ZIP 备份文件。')
              return
            }
            setFile(f)
            action.setError('')
            report('')
          }}
        />
        <div className="ov-actions">
          <button
            type="button"
            className="btn"
            disabled={action.busy}
            onClick={() => browse.current?.click()}
          >
            <Upload size={15} />
            {file ? '重新选择 ZIP' : '选择 ZIP 备份'}
          </button>
        </div>
        {file && (
          <div className="ov-restore" role="group" aria-label="确认恢复备份">
            <strong>用所选备份替换当前数据？</strong>
            <small>备份大小 {(file.size / 1048576).toFixed(2)} MB</small>
            <div className="ov-actions">
              <button className="btn" disabled={action.busy} onClick={() => setFile(null)}>
                取消
              </button>
              <button
                className="btn ov-danger"
                disabled={action.busy}
                onClick={() =>
                  void action.run(async () => {
                    const body = new FormData()
                    body.append('file', file, 'backup.zip')
                    const restored = await api<{ restored: boolean }>('/backup/restore', {
                      method: 'POST',
                      body,
                    })
                    if (!restored.restored) throw new Error('未完成恢复。')
                    setFile(null)
                    onRestore()
                    report('备份已恢复，工作台数据已刷新。')
                  })
                }
              >
                {action.busy ? '正在恢复…' : '确认替换并恢复'}
              </button>
            </div>
          </div>
        )}
      </Section>
    </>
  )
}
export function SettingsForm({
  providers,
  templates,
  onRefresh,
  onRestored,
  onClose,
}: {
  providers: Provider[]
  templates: Template[]
  onRefresh: () => void
  onRestored?: () => void
  onClose: () => void
}) {
  const [tab, setTab] = useState('models')
  const [id, setId] = useState(providers.find((p) => p.is_active)?.id || providers[0]?.id || '')
  const [message, setMessage] = useState('')
  const [overrides, setOverrides] = useState<Record<string, Provider>>({})
  const action = useAction()
  const selectedId = id || providers.find((p) => p.is_active)?.id || providers[0]?.id
  const current = selectedId
    ? overrides[selectedId] || providers.find((p) => p.id === selectedId)
    : undefined
  const close = () => {
    if (!action.busy) onClose()
  }
  return (
    <Modal wide title="设置与备份" onClose={close}>
      <div className="ov-form">
        <nav className="ov-tabs" aria-label="设置类别">
          {[
            { key: 'models', label: '模型服务', icon: Server },
            { key: 'templates', label: '指标模板', icon: FlaskConical },
            { key: 'backup', label: '备份与恢复', icon: Archive },
          ].map((t) => (
            <button
              key={t.key}
              className={t.key === tab ? 'selected' : ''}
              aria-pressed={t.key === tab}
              disabled={action.busy}
              onClick={() => {
                setTab(t.key)
                setMessage('')
                action.setError('')
              }}
            >
              <t.icon size={15} />
              {t.label}
            </button>
          ))}
        </nav>
        {tab === 'models' && (
          <>
            <div className="ov-chips">
              {providers.map((p) => (
                <button
                  key={p.id}
                  className={'ov-pill ' + (selectedId === p.id ? 'selected' : '')}
                  aria-pressed={selectedId === p.id}
                  disabled={action.busy}
                  onClick={() => {
                    setId(p.id)
                    setMessage('')
                    action.setError('')
                  }}
                >
                  {providerLabel[p.id] || p.display_name}
                </button>
              ))}
            </div>
            {current ? (
              <ProviderSettings
                key={selectedId}
                provider={current}
                action={action}
                report={setMessage}
                onSaved={(p) => {
                  setOverrides(
                    p.is_active
                      ? Object.fromEntries(
                          providers.map((old) => [
                            old.id,
                            old.id === p.id ? p : { ...(overrides[old.id] || old), is_active: false },
                          ]),
                        )
                      : { ...overrides, [p.id]: p },
                  )
                  onRefresh()
                }}
              />
            ) : (
              <p className="ov-muted">尚无模型配置。</p>
            )}
          </>
        )}
        {tab === 'templates' && (
          <TemplateSettings
            templates={templates}
            action={action}
            report={setMessage}
            onChange={onRefresh}
          />
        )}
        {tab === 'backup' && (
          <BackupSettings
            action={action}
            report={setMessage}
            onRestore={() => {
              setOverrides({})
              if (onRestored) onRestored()
              else onRefresh()
            }}
          />
        )}
        <Feedback error={action.error} message={message} />
      </div>
    </Modal>
  )
}
