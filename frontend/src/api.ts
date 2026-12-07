declare global {
  interface Window {
    __ONCOVAULT_TOKEN__?: string
  }
}

export function json(method: string, body?: unknown): RequestInit {
  return body === undefined
    ? { method }
    : {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      }
}

export async function fetchApi(path: string, options: RequestInit = {}): Promise<Response> {
  if (!path.startsWith('/') || path.startsWith('//') || /[\\#]/.test(path))
    throw new Error('无效的本地接口路径')
  const url = new URL('/api' + path, window.location.origin)
  if (url.origin !== window.location.origin || !url.pathname.startsWith('/api/'))
    throw new Error('无效的本地接口路径')
  const headers = new Headers(options.headers)
  const token =
    window.__ONCOVAULT_TOKEN__ ||
    document.querySelector<HTMLMetaElement>('meta[name="oncovault-token"]')?.content
  if (token) headers.set('X-OncoVault-Token', token)
  let response: Response
  try {
    response = await fetch(url, {
      ...options,
      headers,
      cache: 'no-store',
      credentials: 'same-origin',
      redirect: 'error',
    })
  } catch (error) {
    if (options.signal?.aborted) throw error
    throw new Error('无法连接本地服务，请检查服务状态后重试。')
  }
  if (!response.ok) {
    const problem = await response.json().catch(() => ({}))
    const fields = Array.isArray(problem.detail)
      ? problem.detail
          .map((e: { loc?: (string | number)[] }) => e.loc?.slice(1).join('.'))
          .filter(Boolean)
          .join('、')
      : ''
    if (response.status === 401) throw new Error('本地会话令牌无效，请重新打开工作台。')
    const detail =
      typeof problem.detail === 'string' ? problem.detail : fields ? '请检查填写内容 · ' + fields : ''
    throw new Error(detail || '请求失败（HTTP ' + response.status + '）')
  }
  return response
}

export async function api<T>(path: string, options?: RequestInit): Promise<T> {
  const response = await fetchApi(path, options)
  if (response.status === 204) return undefined as T
  return response.json() as Promise<T>
}
export async function blob(path: string, options?: RequestInit): Promise<Blob> {
  return (await fetchApi(path, options)).blob()
}
export async function download(path: string, options: RequestInit, fallbackName: string) {
  const response = await fetchApi(path, options)
  const header = response.headers.get('Content-Disposition') ?? ''
  const name =
    header.match(/filename\*=UTF-8''([^;]+)/i)?.[1] ?? header.match(/filename="?([^";]+)"?/i)?.[1]
  const url = URL.createObjectURL(await response.blob())
  try {
    const link = document.createElement('a')
    link.href = url
    link.download = name ? decodeURIComponent(name).replace(/[/\\:]/g, '_') : fallbackName
    document.body.append(link)
    link.click()
    link.remove()
  } finally {
    window.setTimeout(() => URL.revokeObjectURL(url), 30_000)
  }
}
