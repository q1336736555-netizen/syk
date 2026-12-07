import { useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { Paperclip, Upload, X } from 'lucide-react'
import { api, json } from '../api'
import { Modal } from '../ui'
import type { Note } from '../types'
import { choices, dataOf, Field, recists, SaveBar, today, useAction } from './common'

export function NoteForm({
  caseId,
  item,
  onSaved,
  onClose,
}: {
  caseId: number
  item?: Note
  onSaved: () => void
  onClose: () => void
}) {
  const [file, setFile] = useState<File | null>(null)
  const [path, setPath] = useState(item?.attachment_path || '')
  const input = useRef<HTMLInputElement>(null)
  const action = useAction()
  const close = () => {
    if (!action.busy) onClose()
  }
  function submit(e: FormEvent<HTMLFormElement>) {
    const get = dataOf(e)
    void action.run(async () => {
      let target = path
      if (file) {
        const form = new FormData()
        const ext = file.name.split('.').at(-1)?.toLowerCase()
        form.append('file', file, 'attachment.' + ext)
        const result = await api<{ attachment_path: string }>('/cases/' + caseId + '/attachments', {
          method: 'POST',
          body: form,
        })
        target = result.attachment_path
        setPath(target)
        setFile(null)
      }
      const body = {
        note_type: get('type'),
        note_date: get('date'),
        title: get('title'),
        content: get('content'),
        recist: get('recist'),
        attachment_path: target,
      }
      await api(
        item ? '/notes/' + item.id : '/cases/' + caseId + '/notes',
        json(item ? 'PUT' : 'POST', body),
      )
      onSaved()
    })
  }
  return (
    <Modal title={item ? '编辑临床笔记' : '写病程与心得'} onClose={close}>
      <form onSubmit={submit} className="ov-form">
        <div className="ov-grid">
          <Field name="笔记标题 *" full>
            <input
              name="title"
              autoFocus
              required
              defaultValue={item?.title}
              placeholder="如 第三周期影像复评"
            />
          </Field>
          <Field name="记录类型">
            <select name="type" defaultValue={item?.note_type || 'progress'}>
              <option value="progress">病程记录</option>
              <option value="imaging">影像评估</option>
              <option value="mdt">MDT 讨论</option>
              <option value="reflection">临床心得</option>
            </select>
          </Field>
          <Field name="记录日期 *">
            <input type="date" required name="date" defaultValue={item?.note_date || today()} />
          </Field>
          <Field name="RECIST 疗效">
            <select name="recist" defaultValue={item?.recist || ''}>
              {choices(recists)}
            </select>
          </Field>
          <Field name="笔记内容 · Markdown *" full>
            <textarea
              rows={7}
              required
              name="content"
              defaultValue={item?.content}
              placeholder="记录观察、评估与随访安排…"
            />
          </Field>
        </div>
        <div className="ov-upload">
          <Paperclip size={19} />
          <div>
            <strong>脱敏附件</strong>
            <small>{file || path ? '已选择附件' : '已去除身份信息的影像或 PDF，最大 32 MB'}</small>
          </div>
          <input
            hidden
            ref={input}
            type="file"
            accept=".pdf,.png,.jpg,.jpeg,.gif,.webp"
            onChange={(e) => {
              const f = e.target.files?.[0]
              e.target.value = ''
              if (!f) return
              if (f.size > 32 * 1024 * 1024) return action.setError('单个附件不能超过 32 MB。')
              if (!/\.(pdf|png|jpe?g|gif|webp)$/i.test(f.name))
                return action.setError('请选择支持的图片或 PDF 文件。')
              action.setError('')
              setFile(f)
            }}
          />
          <button
            type="button"
            disabled={action.busy}
            className="btn"
            onClick={() => input.current?.click()}
          >
            <Upload size={14} />
            {file || path ? '替换' : '选择文件'}
          </button>
          {(file || path) && (
            <button
              type="button"
              disabled={action.busy}
              className="icon-btn"
              aria-label="移除笔记附件"
              onClick={() => {
                setFile(null)
                setPath('')
              }}
            >
              <X size={15} />
            </button>
          )}
        </div>
        <SaveBar error={action.error} busy={action.busy} onClose={close} label="保存笔记" />
      </form>
    </Modal>
  )
}
