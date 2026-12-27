// SPDX-License-Identifier: AGPL-3.0-or-later
type SearchDates = {
  requiredDate?: string | null
  currentCommittedDate?: string | null
  actualCompleteDate?: string | null
}

export type MaterialDateField = keyof SearchDates | 'text'
export const materialDateLabels = {
  currentCommittedDate: '预计完成',
  requiredDate: '要求日期',
  actualCompleteDate: '实际完成',
} as const

export const materialDateSearchHint =
  '输入日期默认只查预计完成，可切换要求日期或实际完成；支持 2026-12-03、2026/12/3、12/3 或 2026-12。日期形式的编码可切换为文字搜索。'

function parseDateQuery(query: string) {
  const keyword = query.trim()
  const full = /^(\d{4})[-/.](\d{1,2})(?:[-/.](\d{1,2}))?$/.exec(keyword)
  if (full)
    return {
      target: [full[1], full[2]!.padStart(2, '0'), full[3]?.padStart(2, '0')]
        .filter(Boolean)
        .join('-'),
      kind: full[3] ? 'day' : 'month',
    }
  const short = /^(\d{1,2})[-/.](\d{1,2})$/.exec(keyword)
  return short
    ? {
        target: `${short[1]!.padStart(2, '0')}-${short[2]!.padStart(2, '0')}`,
        kind: 'monthDay',
      }
    : null
}

export const isMaterialDateQuery = (query: string) => !!parseDateQuery(query)

export function matchesMaterialSearch(
  query: string,
  fields: (string | null | undefined)[],
  task?: SearchDates | null,
  dateField: MaterialDateField = 'currentCommittedDate',
) {
  const keyword = query.trim().toLowerCase()
  if (!keyword) return true
  const parsed = parseDateQuery(keyword)
  if (!parsed || dateField === 'text')
    return fields.join(' ').toLowerCase().includes(keyword)
  // Dates only match the selected field, never another date or a material code.
  const date = task?.[dateField]
  if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return false
  return (
    (parsed.kind === 'month'
      ? date.slice(0, 7)
      : parsed.kind === 'monthDay'
        ? date.slice(5)
        : date) === parsed.target
  )
}
