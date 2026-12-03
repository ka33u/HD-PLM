// SPDX-License-Identifier: AGPL-3.0-or-later
type SearchDates = {
  requiredDate?: string | null
  currentCommittedDate?: string | null
  actualCompleteDate?: string | null
}

export const materialDateSearchHint =
  '日期搜索：要求日期、预计完成、实际完成；支持 2026-12-03、2026/12/3、12/3 或 2026-12。仍按当前状态和部门范围筛选。'

export function matchesMaterialSearch(
  query: string,
  fields: (string | null | undefined)[],
  task?: SearchDates | null,
) {
  const keyword = query.trim().toLowerCase()
  if (fields.join(' ').toLowerCase().includes(keyword)) return true
  if (!task) return false

  // Match date components, not substrings: 12/3 must not include December 30.
  const full = /^(\d{4})[-/.](\d{1,2})(?:[-/.](\d{1,2}))?$/.exec(keyword)
  const short = /^(\d{1,2})[-/.](\d{1,2})$/.exec(keyword)
  if (!full && !short) return false
  const target = full
    ? [full[1], full[2]!.padStart(2, '0'), full[3]?.padStart(2, '0')]
        .filter(Boolean)
        .join('-')
    : `${short![1]!.padStart(2, '0')}-${short![2]!.padStart(2, '0')}`
  return [
    task.requiredDate,
    task.currentCommittedDate,
    task.actualCompleteDate,
  ].some((date) => {
    if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return false
    return full
      ? full[3]
        ? date === target
        : date.slice(0, 7) === target
      : date.slice(5) === target
  })
}
