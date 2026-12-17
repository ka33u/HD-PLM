// SPDX-License-Identifier: AGPL-3.0-or-later
import { stageLabels } from './navigation'
import {
  ProjectProgressTable,
  useProjectRows,
  ProgressFilters,
  ProjectExport,
  focusLabels,
} from './NpiProjectProgress'
import { selectProgressRows } from '../../lib/npi/project-progress'
import type { ProjectPeople } from '../../lib/npi/project-progress'
import { useMemo, useRef } from 'react'
import {
  ChevronRight,
  Layers,
  MessageCircle,
  TriangleAlert,
  Clock3,
  CalendarDays,
  CircleCheck,
} from 'lucide-react'
import {
  dashboardMetrics,
  isExceptional,
  scopeDashboardProjects,
} from '../../lib/npi/project-dashboard'
import { NpiActivity } from './NpiActivity'
import { NpiDashboardBriefs } from './NpiDashboardBriefs'
import { NpiPagination, usePagination } from './NpiPagination'
import { NpiAssignedMaterials } from './NpiAssignedMaterials'
import type { ProjectFilters } from './NpiProjectProgress'
import type { NpiDashboard, NpiMetadata } from '../../lib/npi/service'

const metricsList = [
  ['all', '在研新品', Layers],
  ['pending_reply', '待回复项目', MessageCircle],
  ['risk', '风险项目', TriangleAlert],
  ['overdue', '逾期项目', Clock3],
  ['month', '本月样机目标', CalendarDays],
  ['completed', '完成项目按期率', CircleCheck],
] as const
export function NpiProjectDashboard({
  dashboard,
  filters,
  actor,
  people,
  view,
  onOpen,
  onCreate,
}: {
  dashboard: NpiDashboard
  filters: ProjectFilters
  actor: NpiMetadata['actor']
  people: ProjectPeople
  view: string
  onOpen: (id: string, itemId?: string, tab?: string) => void
  onCreate: () => void
}) {
  const {
    filter,
    search,
    exceptionsOnly,
    setExceptionsOnly,
    normalExpanded,
    setNormalExpanded,
    stage,
    focus,
    order,
  } = filters
  const day = dashboard.todayActivity.day
  const projects = useMemo(
    () => scopeDashboardProjects(dashboard.projects, view, actor),
    [dashboard.projects, view, actor],
  )
  const metrics = useMemo(
    () => dashboardMetrics(projects, day),
    [projects, day],
  )
  const values = {
    all: metrics.active,
    pending_reply: metrics.pending,
    risk: metrics.risk,
    overdue: metrics.overdue,
    month: metrics.month,
    completed: metrics.onTimeRate == null ? '—' : metrics.onTimeRate + '%',
  }
  const { rows: selected, candidates } = useProjectRows(
    projects,
    people,
    day,
    filters,
  )
  const soon = selectProgressRows(selected, 'soon', 'risk').length
  const late = selectProgressRows(selected, 'late', 'risk').length
  const issues = selected.reduce((n, r) => n + r.p.openIssueCount, 0)
  const { normal, primary } = useMemo(() => {
    const group =
      filter === 'all' &&
      !search.trim() &&
      stage === 'all' &&
      focus === 'any' &&
      order === 'risk' &&
      selected.some((r) => r.p.riskStatus !== 'normal')
    return {
      normal: group ? selected.filter((r) => r.p.riskStatus === 'normal') : [],
      primary: group
        ? selected.filter((r) => r.p.riskStatus !== 'normal')
        : selected,
    }
  }, [selected, filter, search, stage, focus, order])
  const primaryStart = useRef<HTMLDivElement>(null),
    normalStart = useRef<HTMLDivElement>(null)
  const primaryPage = usePagination(primary, 25, primaryStart),
    normalPage = usePagination(normal, 25, normalStart)
  const scopedDashboard = useMemo(() => {
    const ids = new Set(projects.map((p) => p.id))
    return {
      ...dashboard,
      projects,
      metrics,
      todayActivity: {
        ...dashboard.todayActivity,
        newOverdue: dashboard.todayActivity.newOverdue.filter((r) =>
          ids.has(r.projectId),
        ),
        promiseChanges: dashboard.todayActivity.promiseChanges.filter((r) =>
          ids.has(r.projectId),
        ),
        completions: dashboard.todayActivity.completions.filter((r) =>
          ids.has(r.projectId),
        ),
      },
    }
  }, [dashboard, projects, metrics])
  const table = (rows: typeof selected, label: string) => (
    <ProjectProgressTable
      rows={rows}
      label={label}
      onOpen={(id, tab, itemId) => onOpen(id, itemId, tab)}
    />
  )
  const scope = [
    metricsList.find(([key]) => key === filter)?.[1],
    stageLabels[stage],
    focus === 'any' ? '' : focusLabels[focus],
    exceptionsOnly ? '仅看异常' : '',
    search.trim(),
  ]
    .filter(Boolean)
    .join(' / ')
  return (
    <>
      <div className="pm-kpis" role="group" aria-label="项目指标">
        {metricsList.map(([key, label, Icon]) => (
          <button
            key={key}
            data-metric={key}
            aria-pressed={filter === key}
            onClick={() => filters.reset(key)}
          >
            <span>{label}</span>
            <Icon size={17} aria-hidden="true" />
            <strong>{values[key]}</strong>
            {key === 'completed' && (
              <small title="按期完成数 / 已结项数">
                {metrics.onTime}/{metrics.completed}
              </small>
            )}
          </button>
        ))}
      </div>
      <section className="npi-panel pm-panel" aria-label="项目进度列表">
        <div className="pm-head">
          <h2>新品进度概览</h2>
          <span role="status" className="pm-totals">
            <span>
              {filter === 'all' ? '在研' : '共'} <b>{selected.length}</b> 个项目
            </span>
            {filter === 'completed' ? (
              <span>
                按期 <b>{selected.filter((r) => r.completion.onTime).length}</b>{' '}
                个
              </span>
            ) : (
              <>
                <span>
                  异常{' '}
                  <b>{selected.filter((r) => isExceptional(r.p)).length}</b>
                </span>
                <span>
                  7 天内到期 <b>{soon}</b>
                </span>
                <span>
                  样机超期 <b className={late ? 'pm-danger' : ''}>{late}</b>
                </span>
                <span>
                  未结问题 <b>{issues}</b>
                </span>
              </>
            )}
          </span>
          <ProjectExport rows={selected} day={day} scope={scope} />
        </div>
        <ProgressFilters filters={filters} candidates={candidates}>
          <label className="pm-exception">
            <input
              type="checkbox"
              checked={exceptionsOnly}
              onChange={(e) => setExceptionsOnly(e.target.checked)}
            />
            仅看异常
          </label>
        </ProgressFilters>
        {!!primary.length && (
          <div ref={primaryStart}>
            <NpiPagination label="项目概览顶部翻页" {...primaryPage} />
            {table(primaryPage.items, '项目结果')}
            <NpiPagination label="项目概览底部翻页" {...primaryPage} />
          </div>
        )}
        {!!normal.length && (
          <div className="npi-normal-group">
            <button
              className="npi-normal-toggle"
              aria-expanded={normalExpanded}
              aria-controls="npi-normal-projects"
              onClick={() => setNormalExpanded(!normalExpanded)}
            >
              <ChevronRight
                size={18}
                className={normalExpanded ? 'expanded' : ''}
              />
              <strong>正常项目（{normal.length}）</strong>
              <span>{normalExpanded ? '收起' : '展开查看'}</span>
            </button>
            <div id="npi-normal-projects" hidden={!normalExpanded}>
              {normalExpanded && (
                <div ref={normalStart}>
                  <NpiPagination label="正常项目顶部翻页" {...normalPage} />
                  {table(normalPage.items, '正常项目')}
                  <NpiPagination label="正常项目底部翻页" {...normalPage} />
                </div>
              )}
            </div>
          </div>
        )}
        {!projects.length ? (
          <div className="npi-empty">
            <h3>
              {view === 'manufacturing' && actor.role !== 'admin'
                ? '当前没有本人负责制造的项目'
                : '开始第一个新品项目'}
            </h3>
            <p>指定技术与制造负责人，再导入ERP BOM，即可跟踪样机齐套。</p>
            {['admin', 'technical'].includes(actor.role) && (
              <button className="npi-button" onClick={onCreate}>
                新建新品
              </button>
            )}
          </div>
        ) : (
          !selected.length && (
            <div className="npi-empty">
              <h3>没有符合筛选条件的项目</h3>
              <p>
                {exceptionsOnly
                  ? '当前没有匹配的异常项目，可取消“仅看异常”或调整搜索。'
                  : '请调整搜索或状态筛选。'}
              </p>
            </div>
          )
        )}
        {!!selected.length && (
          <p className="pm-caption">
            交付进度按整机、零件和工装的完成项数计算。带 *
            的齐套预测仍待补充回复或复核。
          </p>
        )}
      </section>
      {['technical', 'manufacturing'].includes(actor.role) && (
        <NpiAssignedMaterials
          key={actor.id}
          actorId={actor.id}
          revision={dashboard}
          managedProjectIds={dashboard.projects.map((p) => p.id)}
        />
      )}
      <NpiDashboardBriefs projects={projects} onOpen={onOpen} />

      {!!projects.length && (
        <NpiActivity
          showChanges={false}
          dashboard={scopedDashboard}
          onOpen={onOpen}
        />
      )}
      <p className="npi-footnote">
        点击顶部指标可切换项目范围。本月样机包含已完成项目，按期率按整机实际完成日计算。
      </p>
    </>
  )
}
