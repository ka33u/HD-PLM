// SPDX-License-Identifier: AGPL-3.0-or-later
import { useEffect, useState, type ComponentType } from 'react'

// Resolve panel chunks independently. Repeated page switches render the cached
// component synchronously without a Suspense fallback delaying the next tab.
export function lazyPanel<P extends object>(
  load: () => Promise<ComponentType<P>>,
) {
  let loaded: ComponentType<P> | undefined
  let inflight: Promise<ComponentType<P>> | undefined
  function resolve() {
    return (inflight ??= load()
      .then((component) => (loaded = component))
      .finally(() => {
        inflight = undefined
      }))
  }
  function DeferredPanel(props: P) {
    const [Panel, setPanel] = useState<ComponentType<P> | undefined>(
      () => loaded,
    )
    const [error, setError] = useState(false)
    const [attempt, retry] = useState(0)
    useEffect(() => {
      if (Panel) return
      let active = true
      setError(false)
      void resolve()
        .then((component) => {
          if (active) setPanel(() => component)
        })
        .catch(() => {
          if (active) setError(true)
        })
      return () => {
        active = false
      }
    }, [Panel, attempt])
    if (Panel) return <Panel {...props} />
    if (error)
      return (
        <p role="alert">
          页面资源加载失败，请重试。若系统刚升级，请保存未提交的内容后刷新页面。
          <button type="button" onClick={() => retry((n) => n + 1)}>
            重试
          </button>
        </p>
      )
    return (
      <p className="npi-module-empty" role="status">
        正在加载页面…
      </p>
    )
  }
  return Object.assign(DeferredPanel, { isLoaded: () => !!loaded })
}
