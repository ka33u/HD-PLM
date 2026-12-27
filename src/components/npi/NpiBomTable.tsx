// SPDX-License-Identifier: AGPL-3.0-or-later
import { memo, useLayoutEffect, useRef } from 'react'
import type { RefObject } from 'react'
import { materialDateLabels } from '../../lib/npi/material-search'
import type { MaterialDateField } from '../../lib/npi/material-search'
import { selectRange } from './table-selection'
import { bomColumns, useBomColumns } from './use-bom-columns'
import type { BomRow } from '../../lib/npi/bom'
import type { NpiTracking } from '../../lib/npi/service'
const states: Record<string, string> = {
  pending_reply: '待回复',
  normal: '正常',
  risk: '风险',
  overdue: '逾期',
  completed: '已完成',
}
export function NpiBomTable({
  rows,
  tasks,
  parents,
  collapsed,
  onToggle,
  selected,
  onSelect,
  canSelect,
  onDetails,
  onReply,
  onComplete,
  canReply,
  selectionLabel = '选择本页可分配任务',
  missingTaskLabel = '待复核',
  dateField = 'currentCommittedDate',
}: {
  dateField?: Exclude<MaterialDateField, 'text'>
  selectionLabel?: string
  missingTaskLabel?: string
  rows: BomRow[]
  tasks: Map<string | null, NpiTracking>
  parents: Set<string | null>
  collapsed: Set<string>
  onToggle: (id: string) => void
  selected: string[]
  onSelect: (ids: string[]) => void
  canSelect: (r: BomRow) => boolean
  onDetails: (r: BomRow) => void
  onReply: (item: NpiTracking) => void
  onComplete: (item: NpiTracking) => void
  canReply: (item: NpiTracking) => boolean
}) {
  const anchor = useRef<string | null>(null)
  const columns = useBomColumns()
  const eligible = rows.filter(canSelect).map((r) => r.id)
  const enabled = new Set(eligible)
  const checked = new Set(selected)
  const all = !!eligible.length && eligible.every((id) => checked.has(id))
  // Use the latest committed selection and callbacks when a memoized row
  // receives an action, including a Shift-click after changing pages.
  const actions: RowActions = {
    onDetails,
    onReply,
    onComplete,
    onToggle,
    onCheck(id, isChecked, range) {
      onSelect(
        selectRange(
          selected,
          eligible,
          id,
          isChecked,
          anchor.current,
          range,
          200,
        ),
      )
      anchor.current = id
    },
  }
  const handlers = useRef(actions)
  useLayoutEffect(() => {
    handlers.current = actions
  })
  return (
    <table
      ref={columns.tableRef}
      className={`npi-table npi-bom-table npi-bom-dense${columns.resizing ? ' is-resizing' : ''}`}
      aria-label="完整BOM明细"
      data-pin-name={columns.pinName}
      style={{ width: columns.width }}
    >
      <caption>
        <div className="npi-bom-column-tools">
          <button
            type="button"
            className="npi-link"
            onClick={columns.reset}
            title="按可用空间分配列宽，优先显示名称和物料编码"
          >
            自适应列宽
          </button>
          <span>拖动表头分隔线调整 · 双击恢复单列</span>
        </div>
      </caption>
      <colgroup>
        <col style={{ width: 34 }} />
        {columns.widths.map((width, i) => (
          <col key={bomColumns[i]!.key} style={{ width }} />
        ))}
      </colgroup>
      <thead>
        <tr>
          <th>
            <input
              type="checkbox"
              aria-label={selectionLabel}
              disabled={!eligible.length}
              checked={all}
              ref={(node) => {
                if (node)
                  node.indeterminate =
                    !all && eligible.some((id) => checked.has(id))
              }}
              onChange={() =>
                onSelect(
                  all
                    ? selected.filter((id) => !enabled.has(id))
                    : [...new Set([...selected, ...eligible])].slice(0, 200),
                )
              }
            />
          </th>
          {bomColumns.map((column, i) => (
            <th key={column.key} scope="col">
              {column.key === 'date'
                ? materialDateLabels[dateField]
                : column.label}
              <span
                className={`npi-bom-resizer${columns.resizing === column.key ? ' is-active' : ''}`}
                {...columns.handle(column, columns.widths[i]!)}
              />
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => {
          const t = tasks.get(r.id)
          return (
            <BomTableRow
              key={r.id}
              row={r}
              task={t}
              handlers={handlers}
              checked={checked.has(r.id)}
              selectable={enabled.has(r.id)}
              replyable={!!t && canReply(t)}
              parent={parents.has(r.id)}
              collapsed={collapsed.has(r.id)}
              dateField={dateField}
              missingTaskLabel={missingTaskLabel}
            />
          )
        })}
      </tbody>
    </table>
  )
}

type RowActions = {
  onCheck: (id: string, checked: boolean, range: boolean) => void
  onDetails: (r: BomRow) => void
  onReply: (item: NpiTracking) => void
  onComplete: (item: NpiTracking) => void
  onToggle: (id: string) => void
}

// Resizing columns and toggling another checkbox do not change this row.
const BomTableRow = memo(function BomTableRow({
  row: r,
  task: t,
  checked,
  selectable,
  replyable,
  parent,
  collapsed,
  dateField,
  missingTaskLabel,
  handlers,
}: {
  row: BomRow
  task: NpiTracking | undefined
  checked: boolean
  selectable: boolean
  replyable: boolean
  parent: boolean
  collapsed: boolean
  dateField: Exclude<MaterialDateField, 'text'>
  missingTaskLabel: string
  handlers: RefObject<RowActions>
}) {
  return (
    <tr data-bom-row={r.id} className={checked ? 'is-selected' : ''}>
      <td>
        <input
          type="checkbox"
          aria-label={`选择${r.materialCode}第${r.rowNo}行`}
          checked={checked}
          disabled={!selectable}
          onChange={(e) =>
            handlers.current.onCheck(
              r.id,
              e.target.checked,
              Boolean((e.nativeEvent as MouseEvent).shiftKey),
            )
          }
        />
      </td>
      <td>
        <div
          className="npi-bom-name"
          style={{ paddingLeft: Math.min(r.level - 1, 8) * 12 }}
        >
          {parent ? (
            <button
              className="npi-bom-toggle"
              aria-label={`${collapsed ? '展开' : '收起'}${r.materialName}`}
              aria-expanded={!collapsed}
              onClick={() => handlers.current.onToggle(r.id)}
            >
              {collapsed ? '▸' : '▾'}
            </button>
          ) : (
            <span className="npi-bom-level" title={`${r.level}级`}>
              ·
            </span>
          )}
          <button
            className="npi-bom-name-link"
            onClick={() => handlers.current.onDetails(r)}
            title={`${r.materialName}\n${r.specification}\n${r.materialCode} · 第${r.rowNo}行`}
            aria-label={`查看${r.materialCode}第${r.rowNo}行明细`}
          >
            {r.materialName}
          </button>
        </div>
      </td>
      <td title={`${r.materialCode} · 原表第${r.rowNo}行`}>{r.materialCode}</td>
      <td title={r.specification}>{r.specification || '—'}</td>
      <td title={`${r.qty} ${r.unit}`}>
        {r.qty} {r.unit}
      </td>
      <td title={t?.ownerName || missingTaskLabel}>
        {t?.ownerName || missingTaskLabel}
      </td>
      <td
        title={`要求 ${t?.requiredDate || '—'}；预计 ${t?.currentCommittedDate || '未回复'}；首次 ${t?.firstCommittedDate || '未回复'}；实际 ${t?.actualCompleteDate || '未完成'}`}
      >
        {t?.[dateField] || '—'}
      </td>
      <td>
        <span className={`npi-bom-status ${t?.status || 'pending_reply'}`}>
          {t ? states[t.status] || t.status : missingTaskLabel}
        </span>
      </td>
      <td>
        {t && replyable ? (
          <div className="npi-bom-row-actions">
            <button
              className="npi-link"
              onClick={() => handlers.current.onReply(t)}
              aria-label={`回复${r.materialCode}第${r.rowNo}行完成时间`}
            >
              {t.currentCommittedDate ? '改期' : '回复'}
            </button>
            <button
              className="npi-link"
              onClick={() => handlers.current.onComplete(t)}
              aria-label={`确认${r.materialCode}第${r.rowNo}行${t.trackingType === 'purchase' ? '到货' : '完成'}`}
            >
              {t.trackingType === 'purchase' ? '到货' : '完成'}
            </button>
          </div>
        ) : (
          <button
            className="npi-link"
            onClick={() => handlers.current.onDetails(r)}
          >
            明细
          </button>
        )}
      </td>
    </tr>
  )
})
