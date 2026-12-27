// SPDX-License-Identifier: AGPL-3.0-or-later
import { projectTitle } from '../../lib/npi/project-identity'
import { useEffect, useMemo, useRef, useState } from 'react'
import { NpiPagination, usePagination } from './NpiPagination'
import type { NpiDashboard } from '../../lib/npi/service'

type Brief = {
  id: string
  projectId: string
  itemId?: string
  title: string
  search: string
  status: string
  detail: string
  date?: string
}
type Open = (projectId: string, itemId?: string) => void

function BriefList({
  rows,
  kind,
  onExpand,
  total = rows.length,
  onOpen,
}: {
  rows: Array<Brief>
  total?: number
  onExpand?: (expanded: boolean) => void
  kind: 'todos' | 'warnings'
  onOpen: Open
}) {
  const [expanded, setExpanded] = useState(false)
  const [query, setQuery] = useState('')
  const [status, setStatus] = useState('all')
  const start = useRef<HTMLDivElement>(null)
  const label = kind === 'todos' ? '今日待办' : '风险预警'
  const filtered = useMemo(() => {
    if (!expanded) return rows
    const text = query.trim().toLocaleLowerCase()
    return rows.filter(
      (r) =>
        (status === 'all' || r.status === status) &&
        r.search.toLocaleLowerCase().includes(text),
    )
  }, [rows, expanded, query, status])
  const page = usePagination(filtered, 25, start)
  const visible = expanded ? page.items : rows.slice(0, 5)
  const toggle = () => {
    setExpanded(!expanded)
    onExpand?.(!expanded)
    setQuery('')
    setStatus('all')
  }
  return (
    <section className="npi-panel npi-dashboard-brief" aria-label={label}>
      <div className="npi-panel-title">
        <div>
          <h2>
            {label}（{total}）
          </h2>
          <p>
            {kind === 'todos'
              ? '流程跟进、待回复与逾期任务，按计划日期排序'
              : '逾期与风险项目，点击进入项目明细'}
          </p>
        </div>
        {(total > 5 || expanded) && (
          <button
            type="button"
            className="npi-project-link"
            aria-expanded={expanded}
            aria-controls={`npi-${kind}-list`}
            onClick={toggle}
          >
            {expanded ? '收起' : '查看全部'}
            {kind === 'todos' ? '待办' : '预警'}
          </button>
        )}
      </div>
      {expanded && (
        <div className="npi-module-filters">
          <label>
            搜索{kind === 'todos' ? '任务' : '预警'}
            <input
              type="search"
              aria-label={`${label}搜索`}
              placeholder={
                kind === 'todos'
                  ? '项目 / 事项 / 责任人'
                  : '项目 / 型号 / 风险内容'
              }
              value={query}
              maxLength={200}
              onChange={(e) => setQuery(e.target.value)}
            />
          </label>
          <label>
            状态
            <select
              aria-label={`${label}状态`}
              value={status}
              onChange={(e) => setStatus(e.target.value)}
            >
              <option value="all">全部</option>
              <option value="overdue">逾期</option>
              {kind === 'todos' ? (
                <>
                  <option value="pending_reply">待回复</option>
                  <option value="process">流程跟进</option>
                </>
              ) : (
                <option value="risk">风险</option>
              )}
            </select>
          </label>
        </div>
      )}
      <p className="npi-muted" role="status">
        {expanded
          ? `符合条件 ${filtered.length} 条 · 每页25条`
          : total > 5
            ? `显示前5条，共${total}条`
            : `共${total}条`}
      </p>
      {expanded && <NpiPagination label={`${label}顶部翻页`} {...page} />}
      <div className="npi-work-brief" id={`npi-${kind}-list`} ref={start}>
        {visible.map((row) => (
          <button
            type="button"
            key={row.id}
            data-brief-id={row.id}
            onClick={() => onOpen(row.projectId, row.itemId)}
          >
            <span
              className={
                row.status === 'overdue'
                  ? 'danger'
                  : row.status === 'risk'
                    ? 'warning'
                    : 'pending'
              }
              aria-hidden="true"
            >
              ●
            </span>
            <div>
              <strong>{row.title}</strong>
              <small>{row.detail}</small>
              {row.date && <small>{row.date}</small>}
            </div>
            <span aria-hidden="true">↗</span>
          </button>
        ))}
        {!visible.length && (
          <p>
            {rows.length
              ? '没有符合条件的记录，请调整搜索或状态。'
              : kind === 'todos'
                ? '当前没有待回复或逾期任务。'
                : '当前没有风险或逾期项目。'}
          </p>
        )}
      </div>
      {expanded && <NpiPagination label={`${label}底部翻页`} {...page} />}
    </section>
  )
}

export function NpiDashboardBriefs({
  projects,
  onOpen,
}: {
  projects: NpiDashboard['projects']
  onOpen: Open
}) {
  const [expanded, setExpanded] = useState(false)
  const [revision, retry] = useState(0)
  const [result, setResult] = useState<{
    scope: typeof projects
    projects?: typeof projects
    error?: boolean
  } | null>(null)
  const data = expanded && result?.scope === projects ? result : null
  useEffect(() => {
    if (!expanded) return
    let active = true
    setResult(null)
    void fetch('/api/v1/npi/dashboard?include=todos')
      .then(async (response) => {
        if (!response.ok) throw new Error('待办加载失败')
        const full: NpiDashboard = await response.json()
        const scope = new Set(projects.map((p) => p.id))
        if (active)
          setResult({
            scope: projects,
            projects: full.projects.filter((p) => scope.has(p.id)),
          })
      })
      .catch(() => {
        if (active) setResult({ scope: projects, error: true })
      })
    return () => {
      active = false
    }
  }, [expanded, projects, revision])
  const source = data?.projects || projects
  const todoCount = source.reduce(
    (n, p) =>
      n +
      p.todoCount +
      (p.currentNpiStage !== 'completed' && p.lifecycle.pendingCount ? 1 : 0),
    0,
  )
  const todos = useMemo(
    () =>
      source
        .filter((p) => p.currentNpiStage !== 'completed')
        .flatMap((p) => [
          ...(p.lifecycle?.pendingCount
            ? [
                {
                  id: 'process-' + p.id,
                  projectId: p.id,
                  itemId: undefined,
                  title: `${projectTitle(p)} · 流程跟进`,
                  search: `${projectTitle(p)} ${p.code} ${p.motorModel} ${p.lifecycle.nextLabel}`,
                  status: p.lifecycle.overdueCount ? 'overdue' : 'process',
                  detail: `项目负责人 · ${p.lifecycle.pendingCount} 项待办${p.lifecycle.overdueCount ? `，${p.lifecycle.overdueCount} 项逾期` : ''}`,
                  date: [p.lifecycle.nextDate, p.lifecycle.nextLabel]
                    .filter(Boolean)
                    .join(' · '),
                  requiredDate: p.lifecycle.nextDate || '9999-12-31',
                },
              ]
            : []),
          ...p.todos.map((i) => ({
            id: i.id,
            projectId: p.id,
            itemId: i.id,
            title: `${projectTitle(p)} · ${i.name}`,
            search: `${projectTitle(p)} ${p.code} ${p.motorModel} ${i.name} ${i.ownerName}`,
            status: i.status,
            detail: `${i.ownerName || '未指定责任人'} · ${i.status === 'overdue' ? '承诺已逾期' : '等待回复'}`,
            date: `要求 ${i.requiredDate} · 承诺 ${i.currentCommittedDate || '待回复'}`,
            requiredDate: i.requiredDate,
          })),
        ])
        .sort(
          (a, b) =>
            a.requiredDate.localeCompare(b.requiredDate) ||
            a.id.localeCompare(b.id),
        ),
    [source],
  )
  const warnings = useMemo(
    () =>
      projects
        .filter(
          (p) =>
            p.currentNpiStage !== 'completed' &&
            ['overdue', 'risk'].includes(p.riskStatus),
        )
        .sort(
          (a, b) =>
            Number(b.riskStatus === 'overdue') -
              Number(a.riskStatus === 'overdue') ||
            a.prototypeRequiredDate.localeCompare(b.prototypeRequiredDate) ||
            a.code.localeCompare(b.code),
        )
        .map((p) => {
          const detail =
            (p.lifecycle?.overdueCount
              ? `流程跟进逾期 ${p.lifecycle.overdueCount} 项，请负责人核对计划和结论`
              : p.lifecycle?.failedCount
                ? '最新流程结论未通过，请整改并复核'
                : '') ||
            p.kit.alerts.find((a) => a.code !== 'PENDING_REPLY')?.message ||
            (p.riskStatus === 'overdue'
              ? '存在逾期未完成项，请查看项目明细'
              : '承诺晚于要求，请查看项目明细')
          return {
            id: p.id,
            projectId: p.id,
            title: projectTitle(p),
            status: p.riskStatus,
            search: `${projectTitle(p)} ${p.code} ${p.motorModel} ${detail} ${p.kit.bottleneck?.name || ''} ${p.kit.bottleneck?.ownerName || ''}`,
            detail,
            date: `样机要求 ${p.prototypeRequiredDate} · ${p.riskStatus === 'overdue' ? '逾期' : '风险'}`,
          }
        }),
    [projects],
  )
  return (
    <div className="npi-dashboard-briefs">
      <div>
        {expanded && !data && <p role="status">正在读取全部待办…</p>}
        {data?.error && (
          <p role="alert">
            未能读取全部待办，当前仅显示预览。
            <button
              className="npi-project-link"
              onClick={() => retry((n) => n + 1)}
            >
              重试
            </button>
          </p>
        )}
        <BriefList
          rows={todos}
          total={todoCount}
          onExpand={setExpanded}
          kind="todos"
          onOpen={onOpen}
        />
      </div>
      <BriefList rows={warnings} kind="warnings" onOpen={onOpen} />
    </div>
  )
}
