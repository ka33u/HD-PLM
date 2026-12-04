// SPDX-License-Identifier: AGPL-3.0-or-later
import {
  isMaterialDateQuery,
  materialDateLabels,
} from '../../lib/npi/material-search'
import type { MaterialDateField } from '../../lib/npi/material-search'
import './date-search.css'

export function NpiDateSearchField({
  query,
  value,
  onChange,
  label,
  includeActual = true,
}: {
  query: string
  value: MaterialDateField
  onChange: (value: MaterialDateField) => void
  label: string
  includeActual?: boolean
}) {
  if (!isMaterialDateQuery(query)) return null
  return (
    <select
      className="npi-date-search-field"
      aria-label={label}
      title="只匹配所选日期字段；文字搜索用于查询日期形式的编码或规格"
      value={value}
      onChange={(event) => onChange(event.target.value as MaterialDateField)}
    >
      {Object.entries(materialDateLabels)
        .filter(([key]) => includeActual || key !== 'actualCompleteDate')
        .map(([key, name]) => (
          <option key={key} value={key}>
            {name}
          </option>
        ))}
      <option value="text">文字搜索</option>
    </select>
  )
}
