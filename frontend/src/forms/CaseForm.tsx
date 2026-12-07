import { useState } from 'react'
import type { FormEvent } from 'react'
import { ClipboardList, LockKeyhole } from 'lucide-react'
import { api, json } from '../api'
import type { CaseDetail, Collection } from '../types'
import { Modal } from '../ui'
import { asNumber, choices, dataOf, Field, SaveBar, Section, splitTags, useAction } from './common'

const privacyFields = [
  ['patient_name', '患者姓名'],
  ['hospital_no', '住院号 / 病案号'],
  ['contact', '联系方式'],
  ['id_last4', '证件末四位'],
] as const
type PrivateField = (typeof privacyFields)[number][0]

export function CaseForm({
  item,
  collections,
  shield,
  onSaved,
  onClose,
}: {
  item?: CaseDetail
  collections: Collection[]
  shield: boolean
  onSaved: (id: number) => void
  onClose: () => void
}) {
  const action = useAction()
  const [changedPII, setChangedPII] = useState<Partial<Record<PrivateField, string>>>({})
  const close = () => {
    if (!action.busy) onClose()
  }
  function submit(e: FormEvent<HTMLFormElement>) {
    const get = dataOf(e)
    void action.run(async () => {
      const body = {
        case_code: get('case_code') || null,
        collection_id: asNumber(get('collection_id')),
        diagnosis: get('diagnosis'),
        cancer_type: get('cancer_type'),
        gender: get('gender'),
        age: asNumber(get('age')),
        stage: get('stage'),
        pathology: get('pathology'),
        ecog_ps: asNumber(get('ecog_ps')),
        status: get('status'),
        biomarkers: splitTags(get('biomarkers')),
        tags: splitTags(get('tags')),
        summary: get('summary'),
        diagnosis_date: get('diagnosis_date'),
        last_followup_date: get('last_followup_date'),
        ...(Object.keys(changedPII).length ? { pii: changedPII } : {}),
      }
      const result = await api<CaseDetail>(
        item ? '/cases/' + item.id : '/cases',
        json(item ? 'PUT' : 'POST', body),
      )
      onSaved(result.id)
    })
  }
  return (
    <Modal wide title={item ? '编辑病例' : '新建病例'} subtitle={item?.case_code} onClose={close}>
      <form className="ov-form" autoComplete="off" onSubmit={submit}>
        <Section title="脱敏临床主信息" icon={<ClipboardList size={17} />}>
          <div className="ov-grid">
            <Field name="诊断名称 *" full>
              <input
                autoFocus
                required
                name="diagnosis"
                defaultValue={item?.diagnosis}
                placeholder="如 肺腺癌"
              />
            </Field>
            <Field name="病例编号">
              <input
                name="case_code"
                required={!!item}
                defaultValue={item?.case_code}
                placeholder="保存时自动生成"
              />
            </Field>
            <Field name="所属研究专题">
              <select name="collection_id" defaultValue={item?.collection_id ?? ''}>
                <option value="">未归入专题</option>
                {collections.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </Field>
            <Field name="癌种">
              <input name="cancer_type" list="ov-cancers" defaultValue={item?.cancer_type} />
              <datalist id="ov-cancers">
                {choices(['肺癌', '乳腺癌', '结直肠癌', '胃癌', '肝癌', '其他'])}
              </datalist>
            </Field>
            <Field name="临床分期">
              <input name="stage" defaultValue={item?.stage} placeholder="如 IV期" />
            </Field>
            <Field name="性别">
              <select name="gender" defaultValue={item?.gender || '未知'}>
                {choices(['未知', '男', '女'])}
              </select>
            </Field>
            <Field name="年龄（岁）">
              <input name="age" type="number" min="0" max="130" defaultValue={item?.age ?? ''} />
            </Field>
            <Field name="ECOG PS">
              <select name="ecog_ps" defaultValue={item?.ecog_ps ?? ''}>
                <option value="">未记录</option>
                {choices(['0', '1', '2', '3', '4', '5'])}
              </select>
            </Field>
            <Field name="病例状态">
              <select name="status" defaultValue={item?.status || 'in_treatment'}>
                <option value="in_treatment">治疗中</option>
                <option value="follow_up">随访中</option>
                <option value="completed">已完成</option>
                <option value="lost_to_followup">失访</option>
              </select>
            </Field>
            <Field name="确诊日期">
              <input type="date" name="diagnosis_date" defaultValue={item?.diagnosis_date} />
            </Field>
            <Field name="末次随访">
              <input type="date" name="last_followup_date" defaultValue={item?.last_followup_date} />
            </Field>
            <Field name="组织病理">
              <input name="pathology" defaultValue={item?.pathology} placeholder="如 中分化腺癌" />
            </Field>
            <Field name="分子标志物">
              <input
                name="biomarkers"
                defaultValue={item?.biomarkers.join('，')}
                placeholder="用逗号分隔多个标志物"
              />
            </Field>
            <Field name="病例标签" full>
              <input name="tags" defaultValue={item?.tags.join('，')} placeholder="用逗号分隔多个标签" />
            </Field>
            <Field name="病情摘要" full>
              <textarea name="summary" rows={3} defaultValue={item?.summary} />
            </Field>
          </div>
        </Section>
        <details className="ov-private">
          <summary>
            <LockKeyhole size={16} />
            本地隔离隐私映射区<span>永不导出、永不发给 AI</span>
          </summary>
          <div className="ov-grid">
            {privacyFields.map(([key, label]) => (
              <Field name={label} key={key}>
                <input
                  autoComplete="off"
                  type={shield ? 'password' : 'text'}
                  value={changedPII[key] ?? (shield ? '' : (item?.pii?.[key] ?? ''))}
                  placeholder={shield && item?.has_pii ? '已遮罩 · 可输入替换值' : '选填'}
                  maxLength={key === 'id_last4' ? 4 : undefined}
                  pattern={key === 'id_last4' ? '[0-9]{3}[0-9Xx]' : undefined}
                  onChange={(e) => setChangedPII((old) => ({ ...old, [key]: e.target.value }))}
                />
              </Field>
            ))}
          </div>
        </details>
        <SaveBar
          busy={action.busy}
          error={action.error}
          onClose={close}
          label={item ? '保存修改' : '创建病例'}
        />
      </form>
    </Modal>
  )
}
