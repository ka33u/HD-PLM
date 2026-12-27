// SPDX-License-Identifier: AGPL-3.0-or-later
import { useEffect, useMemo, type ComponentType } from 'react'
import { lazyPanel } from '../ui/LazyPanel'

type Api = <T>(path: string, method?: string, data?: unknown) => Promise<T>

// Start the first GET alongside the chunk download. Each response belongs to
// one mounted panel and one revision. A retry or refresh always goes to HTTP.
export function useFirstReads(
  isLoaded: () => boolean,
  api: Api,
  paths: string | readonly string[],
  revision?: number,
) {
  const reads = useMemo(() => {
    const pending = new Map<string, Promise<unknown>>()
    const read: Api = <T,>(path: string, method = 'GET', data?: unknown) => {
      if (method === 'GET' && data === undefined && pending.has(path)) {
        const first = pending.get(path) as Promise<T>
        pending.delete(path)
        return first
      }
      return api<T>(path, method, data)
    }
    return { pending, read }
  }, [api, paths, revision])
  useEffect(() => {
    if (isLoaded()) return
    for (const path of typeof paths === 'string' ? [paths] : paths) {
      if (!path || reads.pending.has(path)) continue
      const first = api(path)
      // A failed chunk or a quick navigation may leave no subscriber.
      void first.catch(() => {})
      reads.pending.set(path, first)
    }
    return () => reads.pending.clear()
  }, [api, paths, reads, isLoaded])
  return reads.read
}

export function lazyReadPanel<P extends { api: Api; revision?: number }>(
  load: () => Promise<ComponentType<P>>,
  path: (props: P) => string,
) {
  const Panel = lazyPanel(load)
  return function ReadPanel(props: P) {
    const api = useFirstReads(
      Panel.isLoaded,
      props.api,
      path(props),
      props.revision,
    )
    return <Panel {...props} api={api} />
  }
}
