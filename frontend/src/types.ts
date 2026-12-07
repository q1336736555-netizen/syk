export type Status = 'in_treatment' | 'follow_up' | 'completed' | 'lost_to_followup'
export const statuses: Record<Status, string> = {
  in_treatment: '治疗中',
  follow_up: '随访中',
  completed: '已完成',
  lost_to_followup: '失访',
}
export interface PII {
  patient_name: string
  hospital_no: string
  contact: string
  id_last4: string
}
export interface CaseCard {
  id: number
  case_code: string
  collection_id: number | null
  collection_name: string | null
  starred: boolean
  status: Status
  gender: string
  age: number | null
  diagnosis: string
  cancer_type: string
  stage: string
  pathology: string
  biomarkers: string[]
  ecog_ps: number | null
  diagnosis_date: string
  last_followup_date: string
  tags: string[]
  summary: string
  created_at: string
  updated_at: string
  name_masked: string
  has_pii: boolean
  pii?: PII
  active_regimens: string[]
  latest_recist: string
}
export interface Drug {
  name: string
  dose: string
  frequency: string
}
export interface AdverseEvent {
  term: string
  grade: number | null
  note: string
}
export interface Regimen {
  id: number
  case_id: number
  line_of_therapy: string
  category: string
  regimen_name: string
  drugs_json: Drug[]
  start_date: string
  end_date: string
  cycles: number
  best_response: string
  is_active: boolean
  stop_reason: string
  adverse_events_json: AdverseEvent[]
  notes: string
  created_at: string
}
export interface Lab {
  id: number
  case_id: number
  measured_date: string
  panel_name: string
  indicator_name: string
  value_num: number | null
  value_text: string
  unit: string
  ref_low: number | null
  ref_high: number | null
  flag: 'normal' | 'high' | 'low' | 'abnormal'
  recist: string
  notes: string
  created_at: string
}
export interface Note {
  id: number
  case_id: number
  note_date: string
  note_type: 'progress' | 'imaging' | 'mdt' | 'reflection'
  title: string
  content: string
  recist: string
  attachment_path: string
  created_at: string
  updated_at: string
}
export interface CaseDetail extends CaseCard {
  regimens: Regimen[]
  lab_records: Lab[]
  clinical_notes: Note[]
  days_since_diagnosis: number | null
  available_indicators: string[]
}
export interface Collection {
  id: number
  name: string
  color: string
  description: string
  case_count: number
  created_at: string
}
export interface Template {
  id: number
  panel_name: string
  indicator_name: string
  unit: string
  ref_low: number | null
  ref_high: number | null
  sort_order: number
  is_builtin: boolean
}
export interface Provider {
  id: string
  display_name: string
  model_name: string
  base_url: string
  api_key: string
  temperature: number
  is_local: boolean
  is_active: boolean
  has_api_key: boolean
  privacy_badge: string
}
export interface Overview {
  total_cases: number
  by_status: Partial<Record<Status, number>>
  orr: number | null
  dcr: number | null
  evaluable_cases: number
}
