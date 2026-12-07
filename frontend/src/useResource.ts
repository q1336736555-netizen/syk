import { useEffect, useState } from 'react'
import { api } from './api'

interface Resource<T> {
  path: string
  data?: T
  error?: string
}
export function useResource<T>(path: string | null, revision: number) {
  const [result, setResult] = useState<Resource<T>>({ path: '' })
  useEffect(() => {
    if (!path) {
      setResult({ path: '' })
      return
    }
    const controller = new AbortController()
    api<T>(path, { signal: controller.signal })
      .then((data) => {
        if (!controller.signal.aborted)
          setResult((previous) =>
            previous.path === path &&
            !previous.error &&
            JSON.stringify(previous.data) === JSON.stringify(data)
              ? previous
              : { path, data },
          )
      })
      .catch((error) => {
        if (!controller.signal.aborted) setResult({ path, error: String(error.message || error) })
      })
    return () => controller.abort()
  }, [path, revision])
  return path === result.path ? result : ({ path: path ?? '' } as Resource<T>)
}
