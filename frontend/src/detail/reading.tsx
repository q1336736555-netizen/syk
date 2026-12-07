import { useEffect, useRef, useState } from 'react'
import { Download, FileText, LoaderCircle, Paperclip } from 'lucide-react'
import { blob } from '../api'
import { Markdown, Modal } from '../ui'

export function Recist({ value }: { value: string }) {
  return value ? <span className={'cw-recist cw-recist-' + value}>{value}</span> : null
}

export function ClinicalMarkdown({ text }: { text: string }) {
  return (
    <div className="cw-markdown">
      <Markdown>{text}</Markdown>
    </div>
  )
}

export function AttachmentLink({ filename }: { filename: string }) {
  const [open, setOpen] = useState(false)
  if (!filename) return null
  return (
    <>
      <button className="cw-quiet" onClick={() => setOpen(true)}>
        <Paperclip size={14} /> 查看附件
      </button>
      {open && <AttachmentViewer filename={filename} close={() => setOpen(false)} />}
    </>
  )
}

function AttachmentViewer({ filename, close }: { filename: string; close: () => void }) {
  const [media, setMedia] = useState<{ url: string; type: string } | null>(null)
  const [error, setError] = useState('')
  useEffect(() => {
    const abort = new AbortController()
    let url = ''
    blob('/attachments/' + encodeURIComponent(filename), { signal: abort.signal })
      .then((file) => {
        if (abort.signal.aborted) return
        url = URL.createObjectURL(file)
        setMedia({ url, type: file.type })
      })
      .catch((err) => {
        if (!abort.signal.aborted) setError(err instanceof Error ? err.message : '附件读取失败')
      })
    return () => {
      abort.abort()
      if (url) URL.revokeObjectURL(url)
    }
  }, [filename])
  return (
    <Modal title="脱敏附件" onClose={close} wide>
      <div className="cw-lightbox">
        {error ? (
          <p role="alert">{error}</p>
        ) : !media ? (
          <p>
            <LoaderCircle className="cw-spin" size={18} /> 正在读取附件…
          </p>
        ) : media.type.startsWith('image/') ? (
          <img src={media.url} alt="临床笔记附件" />
        ) : media.type === 'application/pdf' ? (
          <iframe src={media.url} title="PDF 附件预览" />
        ) : (
          <p>
            <FileText size={20} /> 当前格式可保存到本地查看。
          </p>
        )}
      </div>
      {media && (
        <a className="btn cw-download" download={filename} href={media.url}>
          <Download size={15} /> 保存附件
        </a>
      )}
    </Modal>
  )
}

export function HelixArt() {
  const ref = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const canvas = ref.current
    if (!canvas) return
    function draw() {
      if (!canvas) return
      const ctx = canvas.getContext('2d')
      if (!ctx) return
      const w = canvas.clientWidth,
        h = canvas.clientHeight
      const scale = Math.min(window.devicePixelRatio || 1, 2)
      canvas.width = w * scale
      canvas.height = h * scale
      ctx.scale(scale, scale)
      ctx.translate(w * 0.61, h * 0.48)
      ctx.rotate(-0.69)
      const length = h * 1.95
      function point(t: number, side: number) {
        const angle = t * Math.PI * 5.7 + side * Math.PI
        return { x: Math.sin(angle) * 30, y: (t - 0.5) * length, depth: (Math.cos(angle) + 1) / 2 }
      }
      for (let row = 0; row <= 72; row++) {
        const t = row / 72,
          left = point(t, 0),
          right = point(t, 1)
        if (row % 2 === 0) {
          ctx.strokeStyle = 'rgba(143,240,225,.27)'
          ctx.lineWidth = 0.9
          ctx.beginPath()
          ctx.moveTo(left.x, left.y)
          ctx.lineTo(right.x, right.y)
          ctx.stroke()
        }
        for (const side of [0, 1]) {
          const p = point(t, side),
            n = point((row + 1) / 72, side)
          ctx.strokeStyle = 'rgba(140,232,218,' + (0.23 + p.depth * 0.44) + ')'
          ctx.lineWidth = 1 + p.depth * 1.25
          ctx.beginPath()
          ctx.moveTo(p.x, p.y)
          ctx.lineTo(n.x, n.y)
          ctx.stroke()
          ctx.fillStyle = 'rgba(185,255,238,' + (0.25 + p.depth * 0.55) + ')'
          ctx.beginPath()
          ctx.arc(p.x, p.y, 1.2 + p.depth * 1.35, 0, Math.PI * 2)
          ctx.fill()
        }
      }
    }
    draw()
    const observer = new ResizeObserver(draw)
    observer.observe(canvas)
    return () => observer.disconnect()
  }, [])
  return (
    <div className="cw-hero-art" aria-hidden="true">
      <i />
      <i />
      <i />
      <canvas ref={ref} />
    </div>
  )
}
