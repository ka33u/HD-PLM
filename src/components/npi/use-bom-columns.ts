// SPDX-License-Identifier: AGPL-3.0-or-later
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { KeyboardEvent, PointerEvent } from 'react'

const storageKey = 'hd-plm:bom-column-widths:v1'
export const bomColumns = [
  {
    key: 'name',
    label: '零部件名称',
    width: 280,
    min: 180,
    max: 900,
    grow: 0.65,
  },
  {
    key: 'code',
    label: '物料编码',
    width: 200,
    min: 140,
    max: 640,
    grow: 0.35,
  },
  {
    key: 'specification',
    label: '规格',
    width: 104,
    min: 72,
    max: 480,
    grow: 0,
  },
  { key: 'quantity', label: '数量', width: 70, min: 56, max: 160, grow: 0 },
  { key: 'owner', label: '责任人', width: 88, min: 72, max: 240, grow: 0 },
  { key: 'date', label: '预计完成', width: 104, min: 100, max: 200, grow: 0 },
  { key: 'status', label: '状态', width: 68, min: 64, max: 140, grow: 0 },
  { key: 'actions', label: '操作', width: 60, min: 56, max: 140, grow: 0 },
] as const
type Column = (typeof bomColumns)[number]
type Widths = Partial<Record<Column['key'], number>>
const clamp = (column: Column, width: number) =>
  Math.round(Math.min(column.max, Math.max(column.min, width)))

function readWidths(): Widths {
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey) || '{}')
    const widths: Widths = {}
    for (const column of bomColumns) {
      const width = saved?.[column.key]
      if (typeof width === 'number' && Number.isFinite(width))
        widths[column.key] = clamp(column, width)
    }
    return widths
  } catch {
    return {}
  }
}

export function useBomColumns() {
  const tableRef = useRef<HTMLTableElement>(null)
  const [containerWidth, setContainerWidth] = useState(0)
  const [manual, setManual] = useState<Widths>(readWidths)
  const [resizing, setResizing] = useState<Column['key'] | null>(null)
  const drag = useRef<{
    column: Column
    pointerId: number
    x: number
    width: number
    previous: Widths
  } | null>(null)

  useLayoutEffect(() => {
    const container = tableRef.current?.parentElement
    if (!container) return
    const measure = () => setContainerWidth(container.clientWidth)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(container)
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    if (resizing) return
    try {
      if (Object.keys(manual).length)
        localStorage.setItem(storageKey, JSON.stringify(manual))
      else localStorage.removeItem(storageKey)
    } catch {
      // Private browsing or disabled storage must not prevent resizing.
    }
  }, [manual, resizing])

  const widths = bomColumns.map((column) => manual[column.key] ?? column.width)
  const extra = Math.max(
    0,
    containerWidth - 34 - widths.reduce((a, b) => a + b, 0),
  )
  const grow = bomColumns.reduce(
    (sum, column) => sum + (manual[column.key] === undefined ? column.grow : 0),
    0,
  )
  if (grow)
    bomColumns.forEach((column, i) => {
      if (manual[column.key] === undefined && column.grow)
        widths[i] = Math.min(
          column.max,
          widths[i]! + (extra * column.grow) / grow,
        )
    })

  function resetColumn(column: Column) {
    setManual((previous) => {
      const next = { ...previous }
      delete next[column.key]
      return next
    })
  }
  function endDrag(event: PointerEvent<HTMLSpanElement>, cancel = false) {
    const current = drag.current
    if (!current || current.pointerId !== event.pointerId) return
    drag.current = null
    if (cancel) setManual(current.previous)
    setResizing(null)
    if (event.currentTarget.hasPointerCapture(event.pointerId))
      event.currentTarget.releasePointerCapture(event.pointerId)
  }
  function onKeyDown(
    event: KeyboardEvent<HTMLSpanElement>,
    column: Column,
    width: number,
  ) {
    if (event.key === 'Escape' && drag.current) {
      setManual(drag.current.previous)
      drag.current = null
      setResizing(null)
      event.preventDefault()
    } else if (event.key === 'Home') {
      event.preventDefault()
      resetColumn(column)
    } else if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      event.preventDefault()
      const delta =
        (event.shiftKey ? 40 : 10) * (event.key === 'ArrowRight' ? 1 : -1)
      setManual((previous) => ({
        ...previous,
        [column.key]: clamp(column, width + delta),
      }))
    }
  }

  return {
    tableRef,
    widths,
    width: 34 + widths.reduce((a, b) => a + b, 0),
    // A wide pinned name must never cover the other columns on narrow screens.
    pinName: containerWidth - 34 - widths[0]! >= 240,
    resizing,
    reset: () => setManual({}),
    handle: (column: Column, width: number) => ({
      role: 'separator',
      tabIndex: 0,
      'aria-label': `调整${column.label}列宽`,
      'aria-orientation': 'vertical' as const,
      'aria-valuemin': column.min,
      'aria-valuemax': column.max,
      'aria-valuenow': Math.round(width),
      'aria-valuetext': `${Math.round(width)}像素`,
      title: '拖动调整列宽；双击恢复自适应。也可用左右方向键调整，Home 恢复。',
      onPointerDown: (event: PointerEvent<HTMLSpanElement>) => {
        if (event.button !== 0) return
        event.preventDefault()
        event.currentTarget.focus({ preventScroll: true })
        event.currentTarget.setPointerCapture(event.pointerId)
        drag.current = {
          column,
          pointerId: event.pointerId,
          x: event.clientX,
          width,
          previous: manual,
        }
        setResizing(column.key)
      },
      onPointerMove: (event: PointerEvent<HTMLSpanElement>) => {
        const current = drag.current
        if (!current || current.pointerId !== event.pointerId) return
        setManual({
          ...current.previous,
          [current.column.key]: clamp(
            current.column,
            current.width + event.clientX - current.x,
          ),
        })
      },
      onPointerUp: (event: PointerEvent<HTMLSpanElement>) => endDrag(event),
      onPointerCancel: (event: PointerEvent<HTMLSpanElement>) =>
        endDrag(event, true),
      onLostPointerCapture: (event: PointerEvent<HTMLSpanElement>) =>
        endDrag(event, true),
      onDoubleClick: () => resetColumn(column),
      onKeyDown: (event: KeyboardEvent<HTMLSpanElement>) =>
        onKeyDown(event, column, width),
    }),
  }
}
