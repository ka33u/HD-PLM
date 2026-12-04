import { NpiDateSearchField } from './NpiDateSearchField'
import type { MaterialDateField } from '../../lib/npi/material-search'
import {
  matchesMaterialSearch,
  materialDateSearchHint,
} from '../../lib/npi/material-search'
// SPDX-License-Identifier: AGPL-3.0-or-later
import { trackingMaterialCode } from '../../lib/npi/tracking-reference'
import { Fragment, useEffect, useMemo, useRef, useState } from 'react'
import { NpiPagination, usePagination } from './NpiPagination'
import { selectRange } from './table-selection'
import type { ReactNode } from 'react'
import type { NpiTracking } from '../../lib/npi/service'
export type DeliveryBatchRequest = {
  itemIds: string[]
  kind: 'manufacturing' | 'procurement'
  initialMode: 'promise' | 'complete'
}
export type DeliverySelection = {
  selected: Set<string>
  canSelect: (item: NpiTracking) => boolean
  all: boolean
  some: boolean
  toggleAll: () => void
  toggle: (id: string, checked: boolean, range: boolean) => void
}
export type DeliveryTableRenderer = (
  items: NpiTracking[],
  selection?: DeliverySelection,
) => ReactNode
export function NpiDeliveryList({
  items,
  renderTable,
  onAdd,
  onQuick,
  onBatch,
  canReply,
  title = '零部件、工装与整机任务',
}: {
  items: NpiTracking[]
  renderTable: DeliveryTableRenderer
  onAdd?: () => void
  onQuick?: () => void
  onBatch: (request: DeliveryBatchRequest) => void
  canReply: (item: NpiTracking) => boolean
  title?: string
}) {
  const [dateField, setDateField] = useState<MaterialDateField>(
    'currentCommittedDate',
  )
  const [kind, setKind] = useState('all'),
    [status, setStatus] = useState('unfinished'),
    [query, setQuery] = useState('')
  const start = useRef<HTMLDivElement>(null)
  const anchor = useRef<string | null>(null)
  const [selectedIds, setSelectedIds] = useState<string[]>([])
  const active = useMemo(
    () =>
      items.filter(
        (i) =>
          (i.trackingEnabled || i.affectsKit) &&
          !['MANUFACTURING', 'LEGACY_NODE'].includes(i.sourceType),
      ),
    [items],
  )
  const kinds = [
    ['all', '全部任务'],
    ['WHOLE_MACHINE', '整机'],
    ['ERP_BOM', 'BOM零部件'],
    ['TOOLING', '工装明细'],
    ['EXTERNAL', 'BOM外零件'],
  ]
  const filtered = useMemo(
    () =>
      active
        .filter(
          (i) =>
            (kind === 'all' || i.sourceType === kind) &&
            (status === 'all' ||
              (status === 'unfinished'
                ? !i.actualCompleteDate
                : i.status === status)) &&
            matchesMaterialSearch(
              query,
              [
                i.name,
                trackingMaterialCode(i),
                i.specification,
                i.ownerName,
                i.projectCode,
                i.motorModel,
              ],
              i,
              dateField,
            ),
        )
        .sort(
          (a, b) =>
            Number(b.sourceType === 'WHOLE_MACHINE') -
              Number(a.sourceType === 'WHOLE_MACHINE') ||
            a.requiredDate.localeCompare(b.requiredDate) ||
            a.name.localeCompare(b.name),
        ),
    [active, kind, status, query, dateField],
  )
  const page = usePagination(filtered, 50, start)
  const eligible = new Map(
    active.filter(canReply).map((item) => [item.id, item]),
  )
  // Recheck current ownership and completion on every refresh, including hidden pages.
  const selected = new Set(selectedIds.filter((id) => eligible.has(id)))
  useEffect(() => {
    setSelectedIds((previous) => {
      const next = previous.filter((id) => eligible.has(id))
      return next.length === previous.length ? previous : next
    })
  }, [items, canReply])
  const pageIds = page.items.filter(canReply).map((item) => item.id)
  const all = !!pageIds.length && pageIds.every((id) => selected.has(id))
  const groups = (['manufacturing', 'procurement'] as const)
    .map((kind) => ({
      kind,
      itemIds: [...selected].filter((id) =>
        kind === 'procurement'
          ? eligible.get(id)!.trackingType === 'purchase'
          : eligible.get(id)!.trackingType !== 'purchase',
      ),
    }))
    .filter((group) => group.itemIds.length)
  const hidden =
    selected.size - filtered.filter((item) => selected.has(item.id)).length
  const selection: DeliverySelection = {
    selected,
    canSelect: canReply,
    all,
    some: !all && pageIds.some((id) => selected.has(id)),
    toggleAll: () =>
      setSelectedIds(
        all
          ? [...selected].filter((id) => !pageIds.includes(id))
          : [...new Set([...selected, ...pageIds])].slice(0, 200),
      ),
    toggle: (id, checked, range) => {
      setSelectedIds(
        selectRange(
          [...selected],
          pageIds,
          id,
          checked,
          anchor.current,
          range,
          200,
        ),
      )
      anchor.current = id
    },
  }
  return (
    <section className="npi-panel npi-delivery-panel" aria-label={title}>
      <div className="npi-panel-title">
        <div>
          <h2>{title}</h2>
          <p>
            勾选任务可批量回复或确认完成；Shift 连选，跨页保留，最多选择200项。
          </p>
        </div>
        {((onQuick && !selected.size) || onAdd) && (
          <div className="npi-actions">
            {onQuick && !selected.size && (
              <button className="npi-button" onClick={onQuick}>
                快速回复完成时间
              </button>
            )}
            {onAdd && (
              <button className="npi-button secondary" onClick={onAdd}>
                添加零件 / 工装
              </button>
            )}
          </div>
        )}
      </div>
      <div className="npi-filters">
        {kinds.map(([value, label]) => (
          <button
            key={value}
            aria-pressed={kind === value}
            className={kind === value ? 'active' : ''}
            onClick={() => setKind(value!)}
          >
            {label} ·{' '}
            {
              active.filter((i) => value === 'all' || i.sourceType === value)
                .length
            }
          </button>
        ))}
      </div>
      <div className="npi-material-filters">
        <input
          type="search"
          aria-label="搜索交付任务"
          placeholder="编码 / 名称 / 规格 / 责任人 / 日期"
          title={materialDateSearchHint}
          aria-description={materialDateSearchHint}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <NpiDateSearchField
          query={query}
          value={dateField}
          onChange={setDateField}
          label="交付任务日期字段"
        />
        <select
          aria-label="交付任务状态"
          value={status}
          onChange={(e) => setStatus(e.target.value)}
        >
          {[
            ['unfinished', '未完成'],
            ['pending_reply', '待回复'],
            ['risk', '风险'],
            ['overdue', '逾期'],
            ['completed', '已完成'],
            ['all', '全部记录'],
          ].map(([v, l]) => (
            <option key={v} value={v}>
              {l}
            </option>
          ))}
        </select>
        <span>共 {filtered.length} 项</span>
      </div>
      {selected.size > 0 && (
        <div className="npi-delivery-selection" aria-label="交付任务批量操作">
          <span>
            已选 {selected.size} 项
            {hidden > 0 && ` · 其中 ${hidden} 项在当前筛选外`}
          </span>
          {groups.map((group) => (
            <Fragment key={group.kind}>
              <button
                className="npi-button secondary"
                onClick={() => onBatch({ ...group, initialMode: 'promise' })}
              >
                {group.kind === 'procurement' ? '采购回复' : '批量回复'}{' '}
                {group.itemIds.length} 项
              </button>
              <button
                className="npi-button"
                onClick={() => onBatch({ ...group, initialMode: 'complete' })}
              >
                {group.kind === 'procurement' ? '批量到货' : '批量完成'}{' '}
                {group.itemIds.length} 项
              </button>
            </Fragment>
          ))}
          <button
            className="npi-link"
            onClick={() => {
              setSelectedIds([])
              anchor.current = null
            }}
          >
            清空选择
          </button>
        </div>
      )}
      <div ref={start}>
        {page.items.length ? (
          renderTable(page.items, selection)
        ) : (
          <p className="npi-module-empty">
            暂无符合条件的任务，请调整分类或筛选。
          </p>
        )}
      </div>
      <NpiPagination {...page} label="交付任务分页" />
    </section>
  )
}
