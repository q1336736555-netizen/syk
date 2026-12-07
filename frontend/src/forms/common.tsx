import { Children, cloneElement, isValidElement, useId, useRef, useState } from 'react'
import type { FormEvent, ReactNode } from 'react'
import { Check, LoaderCircle } from 'lucide-react'

export function today() {
  const date = new Date()
  return [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, '0'),
    String(date.getDate()).padStart(2, '0'),
  ].join('-')
}

export function Field({
  name,
  children,
  full = false,
}: {
  name: string
  children: ReactNode
  full?: boolean
}) {
  const id = useId()
  return (
    <div className={'field ov-field' + (full ? ' ov-span' : '')}>
      <label className="ov-field-name" htmlFor={id}>
        {name}
      </label>
      {Children.map(children, (child) =>
        isValidElement<{ id?: string }>(child) &&
        typeof child.type === 'string' &&
        ['input', 'select', 'textarea'].includes(child.type)
          ? cloneElement(child, { id })
          : child,
      )}
    </div>
  )
}

export function Section({
  title,
  icon,
  children,
  action,
}: {
  title: string
  icon?: ReactNode
  children: ReactNode
  action?: ReactNode
}) {
  return (
    <section className="ov-section">
      <div className="ov-section-heading">
        <h3>
          {icon}
          {title}
        </h3>
        {action}
      </div>
      {children}
    </section>
  )
}

export function useAction() {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const lock = useRef(false)
  async function run(fn: () => Promise<void>) {
    if (lock.current) return
    lock.current = true
    setBusy(true)
    setError('')
    try {
      await fn()
    } catch (err) {
      setError(err instanceof Error ? err.message : '操作失败，请重试。')
    } finally {
      lock.current = false
      setBusy(false)
    }
  }
  return { busy, error, run, setError }
}

export const choices = (items: string[]) =>
  items.map((value) => (
    <option key={value} value={value}>
      {value || '未评估'}
    </option>
  ))
export const recists = ['', 'CR', 'PR', 'SD', 'PD']
export function dataOf(e: FormEvent<HTMLFormElement>) {
  e.preventDefault()
  const data = new FormData(e.currentTarget)
  return (key: string) => String(data.get(key) ?? '').trim()
}
export const asNumber = (value: string) => (value.trim() ? Number(value) : null)
export const splitTags = (value: string) => [
  ...new Set(
    value
      .split(/[,，;；、\n]+/)
      .map((v) => v.trim())
      .filter(Boolean),
  ),
]
export function Feedback({ error, message }: { error?: string; message?: string }) {
  return error ? (
    <p role="alert" className="ov-error">
      {error}
    </p>
  ) : message ? (
    <p role="status" className="ov-feedback">
      {message}
    </p>
  ) : null
}
export function SaveBar({
  onClose,
  busy,
  label = '保存',
  error,
}: {
  onClose: () => void
  busy: boolean
  label?: string
  error: string
}) {
  return (
    <>
      <Feedback error={error} />
      <footer className="ov-footer">
        <button type="button" className="btn" onClick={onClose} disabled={busy}>
          取消
        </button>
        <button className="btn primary" type="submit" disabled={busy}>
          {busy ? <LoaderCircle size={15} className="ov-spin" /> : <Check size={15} />}{' '}
          {busy ? '正在保存' : label}
        </button>
      </footer>
    </>
  )
}
