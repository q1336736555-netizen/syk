import { useEffect, useMemo, useState } from 'react'
import { api, json } from './api'
import type { CaseCard, CaseDetail, Lab, Note, Regimen } from './types'

interface Preview {
  sanitized_text: string
  context_preview: string
}
interface Display<T> {
  data?: T
  error?: string
}
type Editable = CaseDetail | Regimen | Lab | Note
const textFields = [
  'case_code',
  'gender',
  'diagnosis',
  'cancer_type',
  'stage',
  'pathology',
  'diagnosis_date',
  'last_followup_date',
  'summary',
] as const
const listFields = ['biomarkers', 'tags', 'active_regimens'] as const
const batchSize = 32_000
const maxText = 250_000

async function preview(body: Record<string, unknown>, signal: AbortSignal) {
  return api<Preview>('/agent/deidentify-preview', { ...json('POST', body), signal })
}

// Private-use delimiters survive NFKC normalization and cannot be consumed by
// ordinary name/email/ID patterns. Check both the inputs and the returned framing.
function separator(strings: readonly string[]) {
  let middle = '\uE002'
  while (strings.some((text) => text.includes('\uE000' + middle + '\uE001'))) middle += '\uE002'
  return '\uE000' + middle + '\uE001'
}

function unframe(text: string, marker: string, count: number) {
  const parts = text.split(marker)
  if (parts.length !== count + 2 || parts[0] !== '' || parts[parts.length - 1] !== '')
    throw new Error('脱敏结果的字段边界无法校验')
  return parts.slice(1, -1)
}

async function scrubStrings(values: string[], signal: AbortSignal) {
  const unique = [...new Set(values.filter(Boolean))]
  const marker = separator(unique)
  const sanitized = new Map<string, string>([['', '']])
  let batch: string[] = [],
    used = marker.length
  async function flush() {
    if (!batch.length) return
    const result = await preview(
      { text: marker + batch.join(marker) + marker, include_context: 'none' },
      signal,
    )
    const clean = unframe(result.sanitized_text, marker, batch.length)
    batch.forEach((value, index) => sanitized.set(value, clean[index]))
    batch = []
    used = marker.length
  }
  for (const value of unique) {
    const length = value.length + marker.length
    if (length + marker.length > maxText) {
      // Splitting a clinical sentence could split a previously registered identifier.
      sanitized.set(value, '[已隐藏-超长字段]')
      continue
    }
    if (used + length > batchSize) await flush()
    batch.push(value)
    used += length
  }
  await flush()
  return sanitized
}

export async function shieldCards(cards: CaseCard[], signal: AbortSignal): Promise<CaseCard[]> {
  const values = cards.flatMap((c) => [
    ...textFields.map((key) => c[key]),
    ...listFields.flatMap((key) => c[key]),
    c.collection_name || '',
  ])
  const dictionary = await scrubStrings(values, signal)
  function clean(value: string) {
    if (!dictionary.has(value)) throw new Error('脱敏显示字段不完整')
    return dictionary.get(value)!
  }
  return cards.map((card) => {
    return {
      id: card.id,
      collection_id: card.collection_id,
      collection_name: card.collection_name === null ? null : clean(card.collection_name),
      case_code: clean(card.case_code),
      gender: clean(card.gender),
      age: card.age,
      starred: card.starred,
      status: card.status,
      diagnosis: clean(card.diagnosis),
      cancer_type: clean(card.cancer_type),
      stage: clean(card.stage),
      pathology: clean(card.pathology),
      biomarkers: card.biomarkers.map(clean),
      ecog_ps: card.ecog_ps,
      diagnosis_date: clean(card.diagnosis_date),
      last_followup_date: clean(card.last_followup_date),
      tags: card.tags.map(clean),
      summary: clean(card.summary),
      active_regimens: card.active_regimens.map(clean),
      latest_recist: card.latest_recist,
      name_masked: card.name_masked,
      has_pii: card.has_pii,
      updated_at: card.updated_at,
      created_at: card.created_at,
    }
  })
}

// sealed_case contains an explicit clinical allowlist. It does not return linkage,
// timestamps or attachment handles. Restore only those fields from the same row ID.
export async function shieldDetail(item: CaseDetail, signal: AbortSignal): Promise<CaseDetail> {
  const collection = item.collection_name || ''
  const marker = separator([collection])
  const shortEnough = collection.length + marker.length * 2 <= maxText
  const response = await preview(
    {
      text: marker + (shortEnough ? collection : '[已隐藏-超长字段]') + marker,
      case_id: item.id,
      include_context: 'case',
    },
    signal,
  )
  const safe = JSON.parse(response.context_preview) as CaseDetail
  if (
    safe.id !== item.id ||
    !Array.isArray(safe.regimens) ||
    !Array.isArray(safe.lab_records) ||
    !Array.isArray(safe.clinical_notes)
  )
    throw new Error('病例脱敏上下文无法校验')
  const core: CaseCard = {
    id: item.id,
    collection_id: item.collection_id,
    collection_name:
      item.collection_name === null ? null : unframe(response.sanitized_text, marker, 1)[0],
    case_code: safe.case_code,
    gender: safe.gender,
    age: safe.age,
    starred: Boolean(safe.starred),
    status: safe.status,
    diagnosis: safe.diagnosis,
    cancer_type: safe.cancer_type,
    stage: safe.stage,
    pathology: safe.pathology,
    biomarkers: safe.biomarkers,
    ecog_ps: safe.ecog_ps,
    diagnosis_date: safe.diagnosis_date,
    last_followup_date: safe.last_followup_date,
    tags: safe.tags,
    summary: safe.summary,
    created_at: item.created_at,
    updated_at: item.updated_at,
    name_masked: item.name_masked,
    has_pii: item.has_pii,
    active_regimens: [],
    latest_recist: item.latest_recist,
  }
  const therapies = new Map(safe.regimens.map((r) => [r.id, r]))
  const measurements = new Map(safe.lab_records.map((l) => [l.id, l]))
  const notes = new Map(safe.clinical_notes.map((n) => [n.id, n]))
  const regimens = item.regimens.flatMap(({ id, case_id, created_at }) => {
    const row = therapies.get(id)
    return row
      ? [
          {
            ...row,
            case_id,
            created_at,
            is_active: Boolean(row.is_active),
            adverse_events_json: row.adverse_events_json.map((ae) => ({
              ...ae,
              grade: ae.grade ?? null,
            })),
          },
        ]
      : []
  })
  const lab_records = item.lab_records.flatMap(({ id, case_id, created_at }) => {
    const row = measurements.get(id)
    return row ? [{ ...row, case_id, created_at }] : []
  })
  const clinical_notes = item.clinical_notes.flatMap(
    ({ id, case_id, created_at, updated_at, attachment_path }) => {
      const row = notes.get(id)
      return row ? [{ ...row, case_id, created_at, updated_at, attachment_path }] : []
    },
  )
  return {
    ...core,
    regimens,
    lab_records,
    clinical_notes,
    days_since_diagnosis: item.days_since_diagnosis,
    active_regimens: regimens.filter((r) => r.is_active).map((r) => r.regimen_name),
    available_indicators: [...new Set(lab_records.map((l) => l.indicator_name))].sort(),
  }
}

function useShield<T>(
  source: T | undefined,
  enabled: boolean,
  sanitize: (value: T, signal: AbortSignal) => Promise<T>,
  revision = 0,
): Display<T> {
  const generation = useMemo(() => Symbol(), [source, enabled, revision])
  const [checked, setChecked] = useState<(Display<T> & { generation: symbol }) | null>(null)
  useEffect(() => {
    if (!enabled || source === undefined) {
      setChecked(null)
      return
    }
    const abort = new AbortController()
    sanitize(source, abort.signal)
      .then((data) => {
        if (!abort.signal.aborted) setChecked({ generation, data })
      })
      .catch(() => {
        if (!abort.signal.aborted) setChecked({ generation, error: '无法核验脱敏内容，请刷新重试。' })
      })
    return () => abort.abort()
  }, [source, enabled, sanitize, generation])
  if (!enabled) return { data: source }
  return checked && checked.generation === generation ? { data: checked.data, error: checked.error } : {}
}

export function useShieldedCards(cards: CaseCard[] | undefined, shield: boolean, revision = 0) {
  return useShield(cards, shield, shieldCards, revision)
}

export function useShieldedDetail(item: CaseDetail | undefined, shield: boolean, revision = 0) {
  return useShield(item, shield, shieldDetail, revision)
}

function changedStrings(raw: unknown, display: unknown): boolean {
  if (typeof raw === 'string') return raw !== display
  if (Array.isArray(raw))
    return (
      !Array.isArray(display) ||
      raw.length !== display.length ||
      raw.some((v, i) => changedStrings(v, display[i]))
    )
  if (raw && typeof raw === 'object') {
    if (!display || typeof display !== 'object') return true
    const safe = display as Record<string, unknown>
    return Object.entries(raw).some(([key, value]) => changedStrings(value, safe[key]))
  }
  return false
}

/** A protected edit must not turn a scrubber placeholder into stored clinical text. */
export function hasRedactedEditorFields(
  raw: Editable | undefined,
  display: Editable | undefined,
): boolean {
  if (!raw || !display || raw.id !== display.id) return true
  if ('diagnosis' in raw) {
    if (!('diagnosis' in display)) return true
    return ([...textFields, 'biomarkers', 'tags'] as const).some((key) =>
      changedStrings(raw[key], display[key]),
    )
  }
  return changedStrings(raw, display)
}
