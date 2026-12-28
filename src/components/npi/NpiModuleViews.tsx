// SPDX-License-Identifier: AGPL-3.0-or-later
import { trackingMaterialCode } from '../../lib/npi/tracking-reference'
import { ownsWork } from '../../lib/npi/work-ownership'
import { projectTitle } from '../../lib/npi/project-identity'
import { useMemo, useRef, useState } from 'react'
import { nodeNames } from '../../lib/npi/domain'
import {
  arrivalWindowDescription,
  compareExpectedArrival,
  matchesArrivalWindow,
} from '../../lib/npi/procurement-arrival'
import {
  selectDashboardProjects,
  dashboardMetrics,
} from '../../lib/npi/project-dashboard'
import { NpiPagination, usePagination } from './NpiPagination'
import {
  ProgressFilters,
  ProjectExport,
  ProjectProgressTable,
  useProjectRows,
  focusLabels,
} from './NpiProjectProgress'
import type { ProjectFilters } from './NpiProjectProgress'
import { summarizeProject } from '../../lib/npi/project-progress'
import type { ProjectPeople } from '../../lib/npi/project-progress'
import { NpiActivity } from './NpiActivity'
import { NpiAssignedMaterials } from './NpiAssignedMaterials'
import './preparation-board.css'
import { stageLabels, stateLabels } from './navigation'
import type { ArrivalWindow } from '../../lib/npi/procurement-arrival'
import type { NpiDashboard, NpiMetadata } from '../../lib/npi/service'

type Project = NpiDashboard['projects'][number]
type Open = (id: string, tab?: string, itemId?: string) => void
const byRisk: Record<string, number> = {
  overdue: 0,
  risk: 1,
  pending_reply: 2,
  normal: 3,
  completed: 4,
}
const badge = (status: string) => (
  <span className={`npi-badge npi-${status}`}>
    {stateLabels[status] || status}
  </span>
)
const contains = (query: string, ...values: Array<string | null | undefined>) =>
  values.join(' ').toLowerCase().includes(query.trim().toLowerCase())
const identity = (p: Project) => (
  <small>
    {p.code} · {p.motorModel}
  </small>
)

export function NpiProjectLibrary({
  dashboard,
  filters,
  mode,
  onOpen,
  people,
}: {
  dashboard: NpiDashboard
  filters: ProjectFilters
  mode: 'projects' | 'bom'
  onOpen: Open
  people: ProjectPeople
}) {
  if (mode === 'bom')
    return <BomLibrary dashboard={dashboard} onOpen={onOpen} />
  return (
    <ProjectDirectory
      filters={filters}
      dashboard={dashboard}
      onOpen={onOpen}
      people={people}
    />
  )
}

function ProjectDirectory({
  dashboard,
  filters,
  people,
  onOpen,
}: {
  dashboard: NpiDashboard
  filters: ProjectFilters
  people: ProjectPeople
  onOpen: Open
}) {
  const { search, stage, focus } = filters
  const day = dashboard.todayActivity.day
  const start = useRef<HTMLDivElement>(null)
  const { rows, candidates } = useProjectRows(
    dashboard.projects,
    people,
    day,
    filters,
  )
  const pagination = usePagination(rows, 25, start)
  const scope = [
    '项目目录',
    stageLabels[stage],
    focus === 'any' ? '' : focusLabels[focus],
    search.trim(),
  ]
    .filter(Boolean)
    .join(' / ')
  return (
    <section className="npi-panel pm-panel" aria-label="新品项目目录">
      <div className="pm-head">
        <h2>项目目录</h2>
        <span role="status">共 {rows.length} 个项目</span>
        <ProjectExport rows={rows} day={day} scope={scope} />
      </div>
      <ProgressFilters filters={filters} candidates={candidates} />
      <div ref={start}>
        {rows.length ? (
          <ProjectProgressTable
            directory
            rows={pagination.items}
            label="项目目录"
            onOpen={onOpen}
          />
        ) : (
          <p className="npi-module-empty">没有匹配的项目，请调整搜索或筛选。</p>
        )}
      </div>
      <NpiPagination label="项目目录分页" {...pagination} />
    </section>
  )
}

function BomLibrary({
  dashboard,
  onOpen,
}: {
  dashboard: NpiDashboard
  onOpen: Open
}) {
  const [query, setQuery] = useState(''),
    [stage, setStage] = useState('all'),
    [bomState, setBomState] = useState('all')
  const start = useRef<HTMLDivElement>(null)
  const rows = useMemo(
    () =>
      dashboard.projects
        .filter(
          (p) =>
            contains(
              query,
              p.name,
              p.profile?.motorType,
              p.code,
              p.motorModel,
            ) &&
            (stage === 'all' || p.currentNpiStage === stage) &&
            (bomState === 'all' ||
              (bomState === 'missing'
                ? !p.activeBomImportId
                : bomState === 'review'
                  ? p.bomReviewCount > 0
                  : !!p.activeBomImportId)),
        )
        .sort((a, b) =>
          a.code.localeCompare(b.code, 'zh-CN', { numeric: true }),
        ),
    [dashboard, query, stage, bomState],
  )
  const pagination = usePagination(rows, 25, start)
  return (
    <section className="npi-panel" aria-label="项目BOM管理">
      <div className="npi-panel-title">
        <h2>项目BOM版本</h2>
        <span>共 {rows.length} 个项目</span>
      </div>
      <div className="npi-module-filters">
        <label>
          查找项目
          <input
            type="search"
            aria-label="模块项目搜索"
            placeholder="电机类型 / 编号 / 型号"
            value={query}
            maxLength={200}
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
        <label>
          项目阶段
          <select
            aria-label="模块项目阶段"
            value={stage}
            onChange={(e) => setStage(e.target.value)}
          >
            <option value="all">全部阶段</option>
            {Object.entries(stageLabels).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>

        <label>
          BOM状态
          <select
            aria-label="项目BOM状态"
            value={bomState}
            onChange={(e) => setBomState(e.target.value)}
          >
            <option value="all">全部</option>
            <option value="missing">尚未导入</option>
            <option value="imported">已有BOM</option>
            <option value="review">换版待复核</option>
          </select>
        </label>
      </div>
      <div ref={start} className="npi-table-scroll">
        <table className="npi-table npi-tracking-table">
          <thead>
            <tr>
              <th>新品项目</th>
              <th>阶段</th>

              <th>当前BOM</th>
              <th>版本与复核</th>

              <th>操作</th>
            </tr>
          </thead>
          <tbody>
            {pagination.items.map((p) => {
              const active = p.imports.find((i) => i.id === p.activeBomImportId)
              return (
                <tr key={p.id}>
                  <td data-label="新品项目">
                    <strong>{projectTitle(p)}</strong>
                    {identity(p)}
                  </td>
                  <td data-label="阶段">{stageLabels[p.currentNpiStage]}</td>

                  <td data-label="当前BOM">
                    {active
                      ? `V${active.versionNo} · ${active.rowCount}项`
                      : '尚未导入'}
                    <small>{active?.sourceName}</small>
                  </td>
                  <td data-label="版本与复核">
                    {p.imports.length} 个版本
                    <small
                      className={p.bomReviewCount ? 'npi-warning-text' : ''}
                    >
                      {p.bomReviewCount
                        ? `${p.bomReviewCount}项旧跟踪待复核`
                        : '无待复核项'}
                    </small>
                  </td>

                  <td data-label="操作">
                    <button
                      className="npi-project-link"
                      onClick={() => onOpen(p.id, 'bom')}
                    >
                      进入BOM ↗
                    </button>
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
        {!rows.length && (
          <p className="npi-module-empty">没有匹配的项目，请调整搜索或筛选。</p>
        )}
      </div>
      <NpiPagination label="BOM项目分页" {...pagination} />
    </section>
  )
}

export function NpiPreparationBoard({
  dashboard,
  actor,
  onOpen,
  users = [],
}: {
  dashboard: NpiDashboard
  actor: NpiMetadata['actor']
  mode: 'purchasing'
  onOpen: Open
  users?: NpiMetadata['users']
}) {
  const [query, setQuery] = useState(''),
    [status, setStatus] = useState('unfinished'),
    [purchaseOwner, setPurchaseOwner] = useState('all'),
    [arrival, setArrival] = useState<ArrivalWindow>('all')
  const start = useRef<HTMLDivElement>(null)
  const all = dashboard.projects.flatMap((project) =>
    (project.items || [])
      .filter(
        (i) =>
          i.trackingType === 'purchase' && (i.trackingEnabled || i.affectsKit),
      )
      .map((item) => ({ project, item })),
  )
  const owners = [
    ...new Map(
      all.map(({ item }) => [
        item.ownerId,
        { id: item.ownerId, name: item.ownerName },
      ]),
    ).values(),
  ]
  const filtered = all
    .filter(
      ({ project: p, item: i }) =>
        contains(
          query,
          p.name,
          p.code,
          p.motorModel,
          i.name,
          i.ownerName,
          trackingMaterialCode(i),
        ) &&
        (purchaseOwner === 'all' || purchaseOwner === i.ownerId) &&
        matchesArrivalWindow(i, dashboard.todayActivity.day, arrival) &&
        (status === 'all' ||
          (status === 'unfinished'
            ? !i.actualCompleteDate && p.currentNpiStage !== 'completed'
            : i.status === status)),
    )
    .sort((a, b) => compareExpectedArrival(a.item, b.item))
  const page = usePagination(filtered, 50, start)
  return (
    <section className="npi-panel" aria-label="采购物料任务">
      <div className="npi-panel-title">
        <div>
          <h2>采购物料任务</h2>
          <p>
            采购零部件与外购工装的完成时间和到货进展。进入项目查看明细和历史。
          </p>
        </div>
      </div>
      <div className="npi-material-filters">
        <input
          type="search"
          aria-label="搜索业务任务"
          placeholder="项目 / 零部件 / 责任人"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <select
          aria-label="业务任务状态"
          value={status}
          onChange={(e) => setStatus(e.target.value)}
        >
          {[
            ['unfinished', '未完成'],
            ['pending_reply', '待回复'],
            ['risk', '风险'],
            ['overdue', '逾期'],
            ['completed', '已完成'],
            ['all', '全部'],
          ].map(([v, l]) => (
            <option key={v} value={v}>
              {l}
            </option>
          ))}
        </select>
        <select
          aria-label="采购责任人"
          value={purchaseOwner}
          onChange={(e) => setPurchaseOwner(e.target.value)}
        >
          <option value="all">全部采购责任人</option>
          {owners.map((o) => (
            <option key={o.id} value={o.id}>
              {o.name}
            </option>
          ))}
        </select>
        <select
          aria-label="采购到货范围"
          value={arrival}
          onChange={(e) => setArrival(e.target.value as ArrivalWindow)}
        >
          <option value="all">不限到货日期</option>
          <option value="today">今日到货</option>
          <option value="7">未来7天到货</option>
          <option value="14">未来14天到货</option>
        </select>
      </div>
      {arrival !== 'all' && (
        <p className="npi-list-summary">
          {arrivalWindowDescription(dashboard.todayActivity.day, arrival)}
        </p>
      )}
      <div className="npi-table-scroll" ref={start}>
        <table className="npi-table npi-tracking-table">
          <thead>
            <tr>
              <th>项目 / 任务</th>
              <th>责任人</th>
              <th>要求日期</th>
              <th>首次承诺</th>
              <th>当前承诺</th>
              <th>实际完成</th>
              <th>状态</th>
              <th>操作</th>
            </tr>
          </thead>
          <tbody>
            {page.items.map(({ project: p, item: i }) => (
              <tr key={i.id} data-npi-task={i.id}>
                <td data-label="项目 / 任务">
                  <strong>{projectTitle(p)}</strong>
                  <span>{i.name}</span>
                  <small>
                    {trackingMaterialCode(i) ||
                      (i.sourceType === 'TOOLING' ? '工装' : 'BOM外零件')}
                  </small>
                </td>
                <td data-label="责任人">{i.ownerName}</td>
                <td data-label="要求日期">{i.requiredDate}</td>
                <td data-label="首次承诺">{i.firstCommittedDate || '—'}</td>
                <td data-label="当前承诺">
                  {i.currentCommittedDate || '待回复'}
                </td>
                <td data-label="实际完成">{i.actualCompleteDate || '—'}</td>
                <td data-label="状态">{badge(i.status)}</td>
                <td data-label="操作">
                  <button
                    className="npi-project-link"
                    onClick={() => onOpen(p.id, 'kit', i.id)}
                  >
                    查看采购物料 ↗
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {!page.items.length && (
        <p className="npi-module-empty">暂无符合条件的采购任务。</p>
      )}
      <NpiPagination {...page} label="业务任务分页" />
    </section>
  )
}

export function NpiReports({
  dashboard,
  people,
  onOpen,
}: {
  dashboard: NpiDashboard
  people: ProjectPeople
  onOpen: Open
}) {
  const [stage, setStage] = useState('all')
  const [query, setQuery] = useState('')
  const completeStart = useRef<HTMLDivElement>(null)
  const day = dashboard.todayActivity.day
  const searched = useMemo(
    () =>
      selectDashboardProjects(dashboard.projects, {
        filter: 'directory',
        search: query,
        day,
        exceptionsOnly: false,
        people,
      }),
    [dashboard.projects, query, people, day],
  )
  const projects = useMemo(
    () =>
      searched.filter((p) => stage === 'all' || p.currentNpiStage === stage),
    [searched, stage],
  )
  const rows = useMemo(
    () => projects.map((p) => summarizeProject(p, people, day)),
    [projects, people, day],
  )
  const soon = rows.filter(
    (r) =>
      !r.completion.actualDate &&
      r.p.currentNpiStage !== 'completed' &&
      r.days >= 0 &&
      r.days < 7,
  ).length
  const late = rows.filter(
    (r) =>
      !r.completion.actualDate &&
      r.p.currentNpiStage !== 'completed' &&
      r.days < 0,
  ).length
  const completedPage = usePagination(rows, 25, completeStart)
  const metrics = dashboardMetrics(projects, dashboard.todayActivity.day)
  const ids = new Set(projects.map((p) => p.id))
  const scoped = {
    ...dashboard,
    projects,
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
  return (
    <div aria-label="新品报表" role="region">
      <section className="npi-panel pm-panel pm-report">
        <div className="pm-head">
          <h2>阶段与样机完成分析</h2>
          <span>{day} · 北京时间</span>
          <ProjectExport
            rows={rows}
            day={day}
            scope={['报表看板', stageLabels[stage], query.trim()]
              .filter(Boolean)
              .join(' / ')}
          />
        </div>
        <div className="npi-module-filters">
          <label>
            查找项目
            <input
              aria-label="报表项目搜索"
              type="search"
              placeholder="型号、编号、客户、负责人、备注、用途"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              maxLength={200}
            />
          </label>
          <label>
            分析范围
            <select
              aria-label="报表阶段范围"
              value={stage}
              onChange={(e) => setStage(e.target.value)}
            >
              <option value="all">全部阶段</option>
              {Object.entries(stageLabels).map(([v, l]) => (
                <option key={v} value={v}>
                  {l}
                </option>
              ))}
            </select>
          </label>
        </div>
        <div className="npi-module-counts">
          <span>
            在研项目 <strong>{metrics.active}</strong>
          </span>
          <span>
            7 天内到期 <strong>{soon}</strong>
          </span>
          <span>
            样机已超期{' '}
            <strong className={late ? 'pm-danger' : ''}>{late}</strong>
          </span>
          <span>
            未结问题{' '}
            <strong>
              {projects.reduce((n, p) => n + p.openIssueCount, 0)}
            </strong>
          </span>
          <span>
            完成项目{' '}
            <strong>
              {projects.filter((p) => p.currentNpiStage === 'completed').length}
            </strong>
          </span>
          <span>
            完成项目按期率{' '}
            <strong>
              {metrics.onTimeRate == null ? '—' : `${metrics.onTimeRate}%`}
            </strong>
          </span>
        </div>
        <div className="npi-stage-distribution">
          {Object.entries(stageLabels).map(([value, label]) => (
            <button
              data-stage={value}
              key={value}
              aria-pressed={stage === value}
              onClick={() => setStage(stage === value ? 'all' : value)}
            >
              <span>{label}</span>
              <strong>
                {searched.filter((p) => p.currentNpiStage === value).length}
              </strong>
            </button>
          ))}
        </div>
        <p className="npi-list-summary">
          按期率为结项项目中整机按期完成的比例。未记录整机完成日的项目不计为按期。
        </p>
        <div ref={completeStart}>
          {rows.length > 0 && (
            <ProjectProgressTable
              rows={completedPage.items}
              label="项目清单"
              onOpen={onOpen}
            />
          )}
          {!projects.length && (
            <p className="npi-module-empty">
              当前范围没有项目，请调整阶段或搜索条件。
            </p>
          )}
        </div>
        <NpiPagination label="项目报表分页" {...completedPage} />
      </section>
      <NpiActivity
        dashboard={scoped}
        onOpen={(id, itemId) => onOpen(id, undefined, itemId)}
      />
    </div>
  )
}
