// SPDX-License-Identifier: AGPL-3.0-or-later
import { useMemo, useState } from 'react'
import { ChevronDown, Download, Search, RotateCcw } from 'lucide-react'
import { selectDashboardProjects } from '../../lib/npi/project-dashboard'
import type { ProjectFilter } from '../../lib/npi/project-dashboard'
import {
  summarizeProject,
  selectProgressRows,
} from '../../lib/npi/project-progress'
import type {
  ProjectPeople,
  ProgressProject,
} from '../../lib/npi/project-progress'
import { stages } from '../../lib/npi/domain'
import { projectTitle } from '../../lib/npi/project-identity'
import { stageLabels, stateLabels } from './navigation'
import type {
  ProjectFocus,
  ProjectOrder,
  ProjectSummary,
} from '../../lib/npi/project-progress'
import './project-progress.css'

export function ProjectStage({ stage }: { stage: string }) {
  const index = stages.findIndex((s) => s === stage)
  return (
    <span
      className="pm-stage"
      data-stage={stage}
      title={stages
        .map((s, i) => (i === index ? '当前 · ' : '') + stageLabels[s])
        .join(' → ')}
    >
      <span className="pm-stage-label">{stageLabels[stage] || stage}</span>
      <span className="pm-nodes" aria-hidden="true">
        {stages.map((s, i) => (
          <i
            key={s}
            className={
              i < index || stage === 'completed'
                ? 'past'
                : i === index
                  ? 'current'
                  : ''
            }
          />
        ))}
      </span>
    </span>
  )
}

export function DeliveryMeter({
  percent,
  done,
  total,
  warning = false,
  unassigned = 0,
}: {
  percent: number | null
  done: number
  total: number
  warning?: boolean
  unassigned?: number
}) {
  if (percent === null) return <span className="pm-muted">暂无任务</span>
  const text =
    '交付任务已完成 ' +
    done +
    ' 项，共 ' +
    total +
    ' 项' +
    (unassigned ? '，含待分配 ' + unassigned + ' 项' : '')
  return (
    <span
      className="pm-meter"
      title={text}
      data-tone={
        percent === 100
          ? 'done'
          : warning
            ? 'warning'
            : done
              ? 'active'
              : 'empty'
      }
    >
      <span>
        <strong>{percent}%</strong>
        <span>
          {done}/{total}
        </span>
      </span>
      <span
        role="progressbar"
        aria-label={text}
        aria-valuenow={percent}
        aria-valuetext={text}
      >
        <i style={{ width: percent + '%' }} />
      </span>
    </span>
  )
}

export type OpenProject = (id: string, tab?: string, itemId?: string) => void
export function ProjectProgressTable({
  rows,
  label,
  onOpen,
  directory = false,
}: {
  rows: readonly ProjectSummary[]
  label: string
  onOpen: OpenProject
  directory?: boolean
}) {
  const [noteId, setNoteId] = useState<string | null>(null)
  return (
    <div className="pm-scroll">
      <table className="pm-table" aria-label={label}>
        <colgroup>
          {[
            'project',
            'stage',
            'people',
            'progress',
            'due',
            'machine',
            'kit',
            'follow',
            'state',
          ].map((name) => (
            <col key={name} className={'pm-col-' + name} />
          ))}
        </colgroup>
        <thead>
          <tr>
            <th>项目 / 订单</th>
            <th>当前阶段</th>
            <th title="项目负责人 / 制造负责人">项目 / 制造</th>
            <th title="已完成项数 / 全部交付项数，含整机、当前 BOM（含待分配）、BOM 外零件及工装">
              交付进度
            </th>
            <th>样机要求</th>
            <th>整机承诺 / 实际</th>
            <th>齐套要求 / 预测</th>
            <th>优先跟进</th>
            <th>状态 / 问题</th>
          </tr>
        </thead>
        <tbody>
          {rows.flatMap(
            ({
              p,
              owner,
              manufacturingOwner,
              done,
              total,
              percent,
              pending,
              late,
              completion,
              days,
              due,
              action,
            }) => {
              const title = projectTitle(p)
              const order = [
                p.code,
                p.profile.orderQuantity ? p.profile.orderQuantity + ' 台' : '',
                p.profile.customer,
              ]
                .filter(Boolean)
                .join(' · ')
              const forecast =
                p.kit.allRelevantCompleted &&
                !p.bomReviewCount &&
                !p.untrackedBomCount
                  ? '已齐套'
                  : p.kit.predictedKitDate ||
                    (p.activeBomImportId ? '待回复' : '未导入 BOM')
              const incomplete =
                !p.kit.predictionComplete || !!p.untrackedBomCount
              const note = [
                p.untrackedBomCount ? '待分配 ' + p.untrackedBomCount : '',
                pending ? '待回复 ' + pending : '',
                late ? '逾期 ' + late : '',
              ]
                .filter(Boolean)
                .join(' · ')
              const hasNote = !!p.profile.description?.trim()
              const expanded = hasNote && noteId === p.id
              const notePanelId = 'pm-note-' + p.id
              return [
                <tr key={p.id} data-project-id={p.id} data-state={p.riskStatus}>
                  <td className="pm-project">
                    <div className="pm-project-caption">
                      <button
                        className="pm-link pm-title"
                        title={title}
                        aria-description={title + ' · ' + order}
                        aria-label={directory ? '项目详情 ↗' : title}
                        onClick={() => onOpen(p.id, 'overview')}
                      >
                        {title}
                      </button>
                      <small title={order}>{order}</small>
                      {hasNote && (
                        <button
                          type="button"
                          className="pm-note-toggle"
                          aria-label={'项目备注 ' + p.code}
                          aria-expanded={expanded}
                          aria-controls={expanded ? notePanelId : undefined}
                          title={expanded ? '收起项目备注' : '展开项目备注'}
                          onClick={() => setNoteId(expanded ? null : p.id)}
                        >
                          备注
                          <ChevronDown size={12} aria-hidden="true" />
                        </button>
                      )}
                    </div>
                  </td>
                  <td className="pm-step">
                    <ProjectStage stage={p.currentNpiStage} />
                  </td>
                  <td
                    className="pm-people"
                    title={
                      '项目负责人 ' +
                      owner +
                      ' · 制造负责人 ' +
                      manufacturingOwner
                    }
                  >
                    <span>
                      <em>项</em>
                      {owner}
                    </span>
                    <small>
                      <em>制</em>
                      {manufacturingOwner}
                    </small>
                  </td>
                  <td className="pm-progress">
                    <button
                      className="pm-link"
                      onClick={() => onOpen(p.id, 'manufacturing')}
                      aria-label={'查看' + p.code + '交付任务'}
                      title={note || '查看交付任务'}
                    >
                      <DeliveryMeter
                        {...{ done, total, percent }}
                        unassigned={p.untrackedBomCount}
                        warning={!!late || p.riskStatus === 'risk'}
                      />
                    </button>
                  </td>
                  <td className="pm-due">
                    <span>{p.prototypeRequiredDate}</span>
                    <small
                      className={
                        completion.actualDate
                          ? completion.onTime
                            ? 'pm-good'
                            : 'pm-danger'
                          : p.currentNpiStage === 'completed'
                            ? ''
                            : days < 0
                              ? 'pm-danger'
                              : days < 7
                                ? 'pm-soon'
                                : ''
                      }
                      title={
                        '整机承诺 ' +
                        (p.kit.manufacturingCommittedKitDate || '待回复')
                      }
                    >
                      {due}
                    </small>
                  </td>
                  <td className="pm-machine">
                    <span
                      className={
                        p.kit.manufacturingCommittedKitDate &&
                        p.kit.manufacturingCommittedKitDate >
                          p.prototypeRequiredDate
                          ? 'pm-danger'
                          : ''
                      }
                    >
                      {p.kit.manufacturingCommittedKitDate || '待回复'}
                    </span>
                    <small
                      className={
                        completion.actualDate
                          ? completion.onTime
                            ? 'pm-good'
                            : 'pm-danger'
                          : ''
                      }
                    >
                      {completion.actualDate || '未完成'}
                    </small>
                  </td>
                  <td className="pm-kit">
                    <span>{p.requiredKitDate}</span>
                    <small
                      className={
                        incomplete
                          ? 'pm-soon'
                          : p.kit.allRelevantCompleted
                            ? 'pm-good'
                            : p.kit.predictedKitDate &&
                                p.kit.predictedKitDate > p.requiredKitDate
                              ? 'pm-danger'
                              : ''
                      }
                      title={
                        incomplete
                          ? '尚有未回复或待复核的物料，齐套预测不完整'
                          : '齐套预测'
                      }
                    >
                      {forecast}
                      {incomplete && p.kit.predictedKitDate ? ' *' : ''}
                    </small>
                  </td>
                  <td className="pm-follow">
                    <button
                      className="pm-link"
                      onClick={() => onOpen(p.id, action.tab, action.itemId)}
                      title={[
                        action.label,
                        action.detail,
                        ...p.kit.alerts.map((a) => a.message),
                      ].join(' · ')}
                    >
                      {action.label}
                    </button>
                    <small title={action.detail}>{action.detail}</small>
                  </td>
                  <td className="pm-state">
                    <span className={'npi-badge npi-' + p.riskStatus}>
                      {stateLabels[p.riskStatus] || p.riskStatus}
                    </span>
                    {p.openIssueCount ? (
                      <button
                        className="pm-link pm-issue"
                        onClick={() => onOpen(p.id, 'issues')}
                      >
                        问题 {p.openIssueCount}
                      </button>
                    ) : (
                      <small title={note}>{note || '无未结问题'}</small>
                    )}
                  </td>
                </tr>,
                expanded && (
                  <tr key={notePanelId} className="pm-note-row">
                    <td colSpan={9}>
                      <div
                        id={notePanelId}
                        role="region"
                        aria-label={p.code + ' 的项目备注'}
                        tabIndex={0}
                      >
                        {p.profile.description}
                      </div>
                    </td>
                  </tr>
                ),
              ]
            },
          )}
        </tbody>
      </table>
    </div>
  )
}

export const focusLabels = {
  any: '全部事项',
  soon: '7 天内到期',
  late: '样机已超期',
  issues: '有未结问题',
  review: 'BOM 待处理',
  process: '工艺工装待跟进',
}
const orderLabels = {
  risk: '异常优先',
  date: '样机日期升序',
  progress: '交付进度升序',
  issues: '未结问题优先',
  code: '项目编号升序',
}
// Keep filters in the workspace while a project is open, never in shared browser storage.
export function useProjectFilters(directory = false) {
  const [filter, setFilter] = useState<ProjectFilter>(
    directory ? 'directory' : 'all',
  )
  const [search, setSearch] = useState('')
  const [exceptionsOnly, setExceptionsOnly] = useState(false)
  const [normalExpanded, setNormalExpanded] = useState(false)
  const [stage, setStage] = useState('all')
  const [focus, setFocus] = useState<ProjectFocus>('any')
  const [order, setOrder] = useState<ProjectOrder>(directory ? 'code' : 'risk')
  function reset(next: ProjectFilter = directory ? 'directory' : 'all') {
    setFilter(next)
    setStage(next === 'completed' ? 'completed' : 'all')
    setOrder(directory ? 'code' : 'risk')
    setFocus('any')
    setSearch('')
    setExceptionsOnly(false)
    setNormalExpanded(false)
  }
  function changeStage(next: string) {
    if (next === 'completed' && filter === 'all') setFilter('completed')
    else if (next !== 'completed' && filter === 'completed') setFilter('all')
    setStage(next)
  }
  return {
    filter,
    search,
    setSearch,
    exceptionsOnly,
    setExceptionsOnly,
    normalExpanded,
    setNormalExpanded,
    stage,
    setStage: changeStage,
    focus,
    setFocus,
    order,
    setOrder,
    reset,
  }
}
export type ProjectFilters = ReturnType<typeof useProjectFilters>
export function useProjectRows(
  projects: ProgressProject[],
  people: ProjectPeople,
  day: string,
  { filter, search, exceptionsOnly, stage, focus, order }: ProjectFilters,
) {
  const summaries = useMemo(
    () =>
      new Map(projects.map((p) => [p.id, summarizeProject(p, people, day)])),
    [projects, people, day],
  )
  const range =
    filter === 'all' || filter === 'completed' ? 'directory' : filter
  const candidates = useMemo(
    () =>
      selectProgressRows(
        selectDashboardProjects(projects, {
          filter: range,
          search,
          exceptionsOnly,
          day,
          people,
        }).map((p) => summaries.get(p.id)!),
        focus,
        order,
      ),
    [
      projects,
      summaries,
      people,
      range,
      search,
      exceptionsOnly,
      day,
      focus,
      order,
    ],
  )
  const rows = useMemo(
    () =>
      candidates.filter(({ p }) =>
        stage === 'all'
          ? filter !== 'all' || p.currentNpiStage !== 'completed'
          : p.currentNpiStage === stage,
      ),
    [candidates, stage, filter],
  )
  return { rows, candidates }
}

export function ProgressFilters({
  candidates,
  filters,
  children,
}: {
  candidates: ProjectSummary[]
  filters: ProjectFilters
  children?: React.ReactNode
}) {
  const {
    filter,
    search,
    setSearch,
    stage,
    setStage,
    focus,
    setFocus,
    order,
    setOrder,
    reset,
  } = filters
  const directory = filter === 'directory'
  return (
    <>
      <div className="pm-filters">
        <label className="pm-search">
          <Search size={15} aria-hidden="true" />
          <input
            type="search"
            maxLength={200}
            aria-label={directory ? '模块项目搜索' : '搜索项目'}
            value={search}
            placeholder="型号、编号、客户、负责人、备注、用途"
            onChange={(e) => setSearch(e.target.value)}
          />
        </label>
        <select
          aria-label="项目跟进事项"
          value={focus}
          onChange={(e) => setFocus(e.target.value as ProjectFocus)}
        >
          {Object.entries(focusLabels).map(([v, l]) => (
            <option key={v} value={v}>
              {l}
            </option>
          ))}
        </select>
        <select
          aria-label="项目排序"
          value={order}
          onChange={(e) => setOrder(e.target.value as ProjectOrder)}
        >
          {Object.entries(orderLabels).map(([v, l]) => (
            <option key={v} value={v}>
              {l}
            </option>
          ))}
        </select>
        {children}
        <button className="pm-reset" onClick={() => reset()}>
          <RotateCcw size={13} />
          重置筛选
        </button>
      </div>
      <div
        className="pm-stages"
        role="group"
        aria-label={directory ? '模块项目阶段' : '项目阶段'}
      >
        {stages.map((s) => {
          const count = candidates.filter(
            (r) => r.p.currentNpiStage === s,
          ).length
          return (
            <button
              title={
                stage === s
                  ? '再次点击取消阶段筛选'
                  : stageLabels[s] + ' · ' + count + ' 个项目'
              }
              key={s}
              data-stage={s}
              aria-pressed={stage === s}
              disabled={!count && s !== stage}
              onClick={() => setStage(stage === s ? 'all' : s)}
            >
              <span>{stageLabels[s]}</span>
              <strong>{count}</strong>
            </button>
          )
        })}
      </div>
    </>
  )
}

export function ProjectExport({
  rows,
  day,
  scope,
  single = false,
}: {
  rows: readonly ProjectSummary[]
  day: string
  scope: string
  single?: boolean
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(false)
  async function download() {
    if (!rows.length || busy) return
    setBusy(true)
    setError(false)
    try {
      const { downloadProjects } = await import('./project-export')
      await downloadProjects(rows, day, scope, single)
    } catch {
      setError(true)
    } finally {
      setBusy(false)
    }
  }
  return (
    <span className="pm-export">
      <button
        className="npi-button secondary"
        onClick={() => void download()}
        disabled={!rows.length || busy}
        title={
          single
            ? '导出当前项目和交付明细'
            : '导出全部筛选结果，包含其他分页与收起的项目'
        }
      >
        <Download size={15} />
        {busy
          ? '正在导出…'
          : single
            ? '导出项目 Excel'
            : '导出 Excel（' + rows.length + '）'}
      </button>
      {error && <span role="alert">导出失败，请重试</span>}
    </span>
  )
}
