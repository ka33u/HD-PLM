// SPDX-License-Identifier: AGPL-3.0-or-later
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ArrowLeft, ChevronRight, Plus, Search } from 'lucide-react'
import { today } from '../../lib/npi/domain'
import {
  processKinds,
  processStatuses,
  type ProcessAction,
  type ProcessDetail,
  type ProcessHistoryEntry,
  type ProcessKind,
  type ProcessProject,
  type ProcessRecord,
} from '../../lib/npi/process'
import { projectTitle } from '../../lib/npi/project-identity'
import { requestId } from '../../lib/request-id'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from '../ui/Dialog'
import { NpiFiles } from './NpiFiles'
import { NpiPagination, usePagination } from './NpiPagination'
import { ProjectStage } from './NpiProjectProgress'
import './process.css'

type Api = <T>(path: string, method?: string, data?: unknown) => Promise<T>
type PanelProps = {
  api: Api
  projectId: string
  revision?: number
  onChanged?: () => void
}
type Tool = ProcessDetail['tools'][number]
type Mode = ProcessAction | 'view'
type Selection = {
  id: string
  kind: ProcessKind
  mode: Mode
  record?: ProcessRecord
}
const pending = (r: ProcessRecord) =>
  !['completed', 'voided'].includes(r.status)
const roleNames: Record<string, string> = {
  admin: '管理员',
  technical: '设计',
  process: '工艺',
  manufacturing: '制造',
  procurement: '采购',
  quality: '质量',
  supervisor: '主管',
}

function useProcessData<T>(api: Api, path: string, revision: number) {
  const [data, setData] = useState<T | null>(null)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)
  const seq = useRef(0)
  const load = useCallback(async () => {
    const key = ++seq.current
    setLoading(true)
    setError('')
    try {
      const value = await api<T>(path)
      if (key === seq.current) {
        setData(value)
        return value
      }
    } catch (e) {
      if (key === seq.current) setError((e as Error).message)
    } finally {
      if (key === seq.current) setLoading(false)
    }
  }, [api, path])
  useEffect(() => {
    if (path) void load()
    return () => {
      seq.current++
    }
  }, [load, revision, path])
  return { data, error, loading, load }
}

function ProcessError({ error, retry }: { error: string; retry: () => void }) {
  return (
    <div className="proc-alert" role="alert">
      {error}
      <button type="button" className="proc-link" onClick={retry}>
        重试
      </button>
    </div>
  )
}

function SearchBox({
  label,
  placeholder,
  query,
  onQuery,
}: {
  label: string
  placeholder: string
  query: string
  onQuery: (text: string) => void
}) {
  return (
    <label className="proc-search">
      <Search size={15} aria-hidden="true" />
      <input
        type="search"
        aria-label={label}
        maxLength={200}
        value={query}
        onChange={(e) => onQuery(e.target.value)}
        placeholder={placeholder}
      />
    </label>
  )
}

export function NpiProcessWorkbench({
  api,
  projectId,
  onSelect,
  revision = 0,
  onChanged,
}: Omit<PanelProps, 'projectId'> & {
  projectId: string | null
  onSelect: (id: string | null) => void
}) {
  const [query, setQuery] = useState('')
  const [scope, setScope] = useState('all')
  const { data, loading, error, load } = useProcessData<ProcessProject[]>(
    api,
    projectId ? '' : '/process/projects',
    revision,
  )
  const start = useRef<HTMLDivElement>(null)
  const rows = useMemo(() => {
    const text = query.trim().toLowerCase()
    return (data || [])
      .filter((p) => {
        if (
          ![p.code, p.name, p.motorModel, p.owner]
            .join(' ')
            .toLowerCase()
            .includes(text)
        )
          return false
        if (scope === 'completed') return p.stage === 'completed'
        if (scope === 'open') return !!p.open
        if (scope === 'rework') return !!p.rework
        if (scope === 'overdue') return !!p.overdue
        if (scope === 'active') return p.stage !== 'completed'
        return true
      })
      .sort(
        (a, b) =>
          Number(a.stage === 'completed') - Number(b.stage === 'completed') ||
          b.overdue - a.overdue ||
          b.rework - a.rework ||
          b.open - a.open ||
          a.code.localeCompare(b.code, 'zh-CN', { numeric: true }),
      )
  }, [data, query, scope])
  const page = usePagination(rows, 25, start)
  if (projectId)
    return (
      <>
        <button className="npi-back" onClick={() => onSelect(null)}>
          <ArrowLeft size={16} />
          返回工艺项目
        </button>
        <NpiProcessPanel {...{ api, projectId, revision, onChanged }} />
      </>
    )
  return (
    <section className="npi-panel proc-panel" aria-label="工艺项目">
      <div className="proc-toolbar">
        <SearchBox
          label="搜索工艺项目"
          query={query}
          onQuery={setQuery}
          placeholder="项目编号、型号、电机类型或负责人"
        />
        <select
          aria-label="工艺项目筛选"
          value={scope}
          onChange={(e) => setScope(e.target.value)}
        >
          <option value="all">全部项目</option>
          <option value="active">在研项目</option>
          <option value="open">有待跟进事项</option>
          <option value="rework">有待整改事项</option>
          <option value="overdue">有超期事项</option>
          <option value="completed">已结项</option>
        </select>
        <span role="status">
          {loading ? '正在读取项目…' : '共 ' + rows.length + ' 个项目'}
        </span>
      </div>
      {error && <ProcessError error={error} retry={load} />}
      <div ref={start}>
        {!!rows.length && (
          <div className="proc-project-row proc-thead" aria-hidden="true">
            <span>项目 / 型号</span>
            <span>当前阶段</span>
            <span>项目负责人</span>
            <span>登记事项</span>
            <span>待跟进</span>
            <span>待整改</span>
            <span>超期</span>
          </div>
        )}
        {page.items.map((p) => (
          <button
            key={p.id}
            className="proc-project-row"
            aria-label={'打开' + p.code + '工艺台账'}
            aria-description={`${projectTitle(p)}，负责人${p.owner}，登记${p.count}项，待跟进${p.open}项，待整改${p.rework}项，超期${p.overdue}项`}
            onClick={() => onSelect(p.id)}
          >
            <span className="proc-project-name">
              <strong title={projectTitle(p)}>{projectTitle(p)}</strong>
              <small>{p.code}</small>
            </span>
            <ProjectStage stage={p.stage} />
            <span className="proc-project-owner" title={p.owner}>
              {p.owner}
            </span>
            <span data-caption="登记">{p.count}</span>
            <span data-caption="待跟进" className={p.open ? 'proc-active' : ''}>
              {p.open}
            </span>
            <span
              data-caption="待整改"
              className={p.rework ? 'proc-attention' : ''}
            >
              {p.rework}
            </span>
            <span data-caption="超期" className={p.overdue ? 'proc-late' : ''}>
              {p.overdue}
            </span>
            <ChevronRight size={15} aria-hidden="true" />
          </button>
        ))}
        {!rows.length && !loading && !error && (
          <p className="proc-empty">
            {data?.length ? '没有符合筛选条件的项目。' : '暂无可查看的项目。'}
          </p>
        )}
      </div>
      <NpiPagination label="工艺项目分页" {...page} />
    </section>
  )
}

export function NpiProcessPanel(props: PanelProps) {
  return <ProcessLedger key={props.projectId} {...props} />
}

function ProcessLedger({
  api,
  projectId,
  revision = 0,
  onChanged,
}: PanelProps) {
  const { data, loading, error, load } = useProcessData<ProcessDetail>(
    api,
    '/process/projects/' + projectId,
    revision,
  )
  const [query, setQuery] = useState('')
  const [kind, setKind] = useState('all')
  const [filter, setFilter] = useState('active')
  const [selection, setSelection] = useState<Selection | null>(null)
  const [notice, setNotice] = useState('')
  const start = useRef<HTMLDivElement>(null)
  const tools = useMemo(
    () => new Map(data?.tools.map((t) => [t.id, t])),
    [data],
  )
  const rows = useMemo(() => {
    const text = query.trim().toLowerCase()
    return (data?.records || [])
      .filter((r) => {
        if (kind !== 'all' && r.kind !== kind) return false
        if (
          filter === 'active'
            ? r.status === 'voided'
            : filter === 'open'
              ? !pending(r)
              : filter === 'overdue'
                ? !r.overdue
                : r.status !== filter
        )
          return false
        const tool = tools.get(r.toolingId || '')
        return [
          r.title,
          r.part,
          r.description,
          r.ownerName,
          r.latestNote,
          tool?.name,
          tool?.specification,
        ]
          .join(' ')
          .toLowerCase()
          .includes(text)
      })
      .sort(
        (a, b) =>
          Number(b.overdue) - Number(a.overdue) ||
          Number(b.status === 'rework') - Number(a.status === 'rework') ||
          Number(pending(b)) - Number(pending(a)) ||
          a.dueDate.localeCompare(b.dueDate) ||
          b.updatedAt.localeCompare(a.updatedAt),
      )
  }, [data, query, kind, filter, tools])
  const page = usePagination(rows, 40, start)
  function open(record: ProcessRecord, mode: Mode) {
    setNotice('')
    setSelection({ id: record.id, kind: record.kind, mode, record })
  }
  function create(kind: ProcessKind) {
    setNotice('')
    setSelection({ id: requestId(), kind, mode: 'save' })
  }
  function clear() {
    setQuery('')
    setKind('all')
    setFilter('active')
  }
  function saved(r: ProcessRecord) {
    setSelection(null)
    setNotice('已保存「' + r.title + '」 · ' + processStatuses[r.status])
    if (!selection?.record) clear()
    void load()
    onChanged?.()
  }
  if (!data)
    return error ? (
      <ProcessError error={error} retry={load} />
    ) : (
      <p role="status">正在读取工艺台账…</p>
    )
  const p = data.project
  return (
    <section className="npi-panel proc-panel" aria-label="项目工艺台账">
      <div className="proc-header">
        <div>
          <h2>{p.code} · 工艺台账</h2>
          <p>
            {projectTitle(p)} · 项目负责人 {p.owner}
          </p>
        </div>
        {data.canWrite ? (
          <div className="proc-add">
            {(['process', 'tooling'] as const).map((key) => (
              <button
                key={key}
                className={
                  'npi-button' + (key === 'tooling' ? ' secondary' : '')
                }
                onClick={() => create(key)}
              >
                <Plus size={15} aria-hidden="true" />
                登记{processKinds[key]}
              </button>
            ))}
          </div>
        ) : (
          <span>
            {p.stage === 'completed'
              ? '项目已结项，台账只读'
              : '当前账号可查看台账和附件'}
          </span>
        )}
      </div>
      <div className="proc-toolbar">
        <SearchBox
          label="搜索工艺事项"
          query={query}
          onQuery={setQuery}
          placeholder="名称、工序、工装、责任人或进展"
        />
        <select
          aria-label="工艺事项类别"
          value={kind}
          onChange={(e) => setKind(e.target.value)}
        >
          <option value="all">全部类别</option>
          {Object.entries(processKinds).map(([key, label]) => (
            <option key={key} value={key}>
              {label}
            </option>
          ))}
        </select>
        <select
          aria-label="工艺事项状态"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
        >
          <option value="active">有效事项</option>
          <option value="open">待跟进</option>
          <option value="overdue">已超期</option>
          {Object.entries(processStatuses).map(([key, label]) => (
            <option key={key} value={key}>
              {label}
            </option>
          ))}
        </select>
        {(query || kind !== 'all' || filter !== 'active') && (
          <button className="proc-link" onClick={clear}>
            重置
          </button>
        )}
        <span role="status">
          {loading ? '更新中…' : '共 ' + rows.length + ' 项'}
        </span>
      </div>
      {error && <ProcessError error={error} retry={load} />}
      {notice && (
        <p role="status" className="proc-success">
          {notice}
        </p>
      )}
      <div ref={start} className="proc-scroll">
        {rows.length ? (
          <table className="proc-records" aria-label="新工艺与新工装事项">
            <thead>
              <tr>
                <th>事项 / 适用对象</th>
                <th>责任人 / 计划</th>
                <th>状态</th>
                <th>关联交付工装</th>
                <th>最新进展</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {page.items.map((r) => {
                const tool = tools.get(r.toolingId || '')
                return (
                  <tr key={r.id} data-process-record={r.id}>
                    <td className="proc-identity">
                      <strong title={r.title}>{r.title}</strong>
                      <small title={r.part}>
                        <span data-kind={r.kind}>{processKinds[r.kind]}</span>
                        {r.part}
                      </small>
                    </td>
                    <td className="proc-owner">
                      <span title={r.ownerName}>{r.ownerName}</span>
                      <small className={r.overdue ? 'proc-late' : ''}>
                        {r.dueDate}
                        {r.overdue ? ' 超期' : ''}
                      </small>
                    </td>
                    <td className="proc-state">
                      <Status record={r} />
                      {r.completedDate && <small>{r.completedDate}</small>}
                    </td>
                    <td className="proc-tool">
                      {tool ? (
                        <>
                          <span title={tool.name}>{tool.name}</span>
                          <small>
                            {tool.actualCompleteDate
                              ? '实际 ' + tool.actualCompleteDate
                              : '预计 ' +
                                (tool.currentCommittedDate || '待回复')}
                          </small>
                        </>
                      ) : (
                        <small>
                          {r.toolingId ? '工装已失效' : '未关联工装'}
                        </small>
                      )}
                    </td>
                    <td className="proc-progress">
                      <span title={r.latestNote}>
                        {r.latestNote || '暂无跟进'}
                      </span>
                      {r.followDate && <small>跟进 {r.followDate}</small>}
                    </td>
                    <td className="proc-actions">
                      {data.canWrite && pending(r) && (
                        <button
                          className="npi-button"
                          disabled={loading}
                          onClick={() => open(r, 'follow')}
                        >
                          跟进
                        </button>
                      )}
                      <button
                        className="npi-button secondary"
                        disabled={loading}
                        onClick={() => open(r, 'view')}
                      >
                        详情
                      </button>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        ) : (
          <p className="proc-empty">
            {data.records.length
              ? '没有符合筛选条件的事项。'
              : data.canWrite
                ? '暂无事项。涉及新工艺或新工装时，请选择对应类别登记。'
                : '暂无工艺或工装事项。'}
          </p>
        )}
      </div>
      <NpiPagination label="工艺台账分页" {...page} />
      {selection && (
        <ProcessDialog
          key={selection.id}
          api={api}
          detail={data}
          selection={selection}
          onClose={() => setSelection(null)}
          onSaved={saved}
          refresh={load}
          onChanged={onChanged}
        />
      )}
    </section>
  )
}

function Status({ record }: { record: ProcessRecord }) {
  return (
    <span className="proc-pill" data-status={record.status}>
      {processStatuses[record.status]}
    </span>
  )
}

function LinkedTool({ tool }: { tool?: Tool }) {
  if (!tool) return <p className="proc-help">原交付工装已失效，请核对关联。</p>
  return (
    <div className="proc-linked">
      <strong>
        {tool.name} {tool.specification}
      </strong>
      <span>交付责任人 {tool.ownerName}</span>
      <span>要求 {tool.requiredDate || '—'}</span>
      <span>预计 {tool.currentCommittedDate || '待回复'}</span>
      <span>实际 {tool.actualCompleteDate || '未完成'}</span>
    </div>
  )
}

function Registration({
  record,
  kind,
  detail,
}: {
  record?: ProcessRecord
  kind: ProcessKind
  detail: ProcessDetail
}) {
  const [toolId, setToolId] = useState(record?.toolingId || '')
  const tool = detail.tools.find((t) => t.id === toolId)
  const assigned = new Set(
    kind === 'tooling'
      ? detail.records
          .filter(
            (r) =>
              r.kind === 'tooling' &&
              r.id !== record?.id &&
              r.status !== 'voided',
          )
          .map((r) => r.toolingId)
      : [],
  )
  const defaultOwner =
    detail.owners.find((o) => o.id === detail.actorId) || detail.owners[0]
  const owner = record?.ownerId || defaultOwner?.id
  return (
    <>
      <label className="proc-wide">
        事项名称
        <input
          name="title"
          required
          defaultValue={record?.title}
          maxLength={200}
          placeholder={
            kind === 'process' ? '如定子绕线工艺试制' : '如端盖压装定位夹具'
          }
        />
      </label>
      <label>
        责任人
        <select
          name="ownerId"
          required
          defaultValue={owner}
          aria-label="责任人"
        >
          {record && !detail.owners.some((o) => o.id === owner) && (
            <option value={owner} disabled>
              {record.ownerName}（请重新选择）
            </option>
          )}
          {detail.owners.map((o) => (
            <option key={o.id} value={o.id}>
              {o.name} · {roleNames[o.role] || o.role}
            </option>
          ))}
        </select>
      </label>
      <label>
        计划完成日期
        <input
          name="dueDate"
          type="date"
          required
          defaultValue={record?.dueDate}
        />
      </label>
      <label className="proc-wide">
        适用零件或工序
        <input
          name="part"
          maxLength={300}
          defaultValue={record?.part}
          placeholder="选填，可填写物料编码、零件名称或工序"
        />
      </label>
      <label className="proc-wide">
        要求与方案
        <textarea
          name="description"
          rows={3}
          maxLength={4000}
          defaultValue={record?.description}
          placeholder="选填，可说明工艺参数、工装要求和验证方法"
        />
      </label>
      <label className="proc-wide">
        关联交付工装
        <select
          name="toolingId"
          aria-label="关联交付工装"
          value={toolId}
          onChange={(e) => setToolId(e.target.value)}
        >
          <option value="">
            {detail.tools.length ? '不关联' : '暂无交付工装，可稍后关联'}
          </option>
          {toolId && !tool && (
            <option value={toolId} disabled>
              原工装已失效
            </option>
          )}
          {detail.tools.map((t) => (
            <option key={t.id} value={t.id} disabled={assigned.has(t.id)}>
              {[
                t.name,
                t.specification,
                t.ownerName,
                assigned.has(t.id) ? '已登记' : '',
              ]
                .filter(Boolean)
                .join(' · ')}
            </option>
          ))}
        </select>
      </label>
      {toolId && <LinkedTool tool={tool} />}
      <p className="proc-help proc-wide">
        关联后可查看交付日期。如需安排工装制作或采购，请在“交付任务”中添加工装。
      </p>
    </>
  )
}

function FollowFields({
  record,
  mode,
}: {
  record: ProcessRecord
  mode: ProcessAction
}) {
  if (mode !== 'follow')
    return (
      <>
        <label className="proc-wide">
          {mode === 'void' ? '作废原因' : '重新跟进原因'}
          <textarea name="note" required maxLength={4000} rows={4} />
        </label>
        <p
          className={
            'proc-help proc-wide' + (mode === 'void' ? ' proc-late' : '')
          }
        >
          {mode === 'void'
            ? '作废后无法恢复，历史和附件仍可查阅。关联工装的交付任务保持不变。'
            : '重新跟进后，事项将转为进行中，原验证结论保留在跟踪历史中。'}
        </p>
      </>
    )
  return (
    <>
      <label>
        跟进状态
        <select
          name="status"
          aria-label="跟进状态"
          defaultValue={record.status === 'planned' ? 'working' : record.status}
        >
          {(['working', 'verifying', 'rework', 'completed'] as const).map(
            (s) => (
              <option key={s} value={s}>
                {processStatuses[s]}
              </option>
            ),
          )}
        </select>
      </label>
      <label>
        跟进日期
        <input
          type="date"
          name="followDate"
          required
          defaultValue={today()}
          min={record.followDate || undefined}
          max={today()}
        />
      </label>
      <label className="proc-wide">
        进展与验证结论
        <textarea
          name="note"
          required
          rows={4}
          maxLength={4000}
          placeholder="填写本次进展、试制结果或整改措施，完成时请写明验证结论"
        />
      </label>
      <p className="proc-help proc-wide">
        选择“已完成”后，跟进日期将作为验证完成日期。工装实际交付仍需在交付任务中确认。
      </p>
    </>
  )
}

function ProcessHistory({
  api,
  record,
  tools,
}: {
  api: Api
  record: ProcessRecord
  tools: Tool[]
}) {
  const { data, error, load, loading } = useProcessData<ProcessHistoryEntry[]>(
    api,
    '/process/records/' + record.id + '/history',
    record.version,
  )
  return (
    <section className="proc-history" aria-label="跟踪历史">
      <h3>跟踪历史</h3>
      {error && <ProcessError error={error} retry={load} />}
      {loading && <p role="status">正在读取历史…</p>}
      <ol>
        {data?.map(({ id, actorName, createdAt, action, record: r, note }) => {
          const actionName = {
            save: r.version === 1 ? '登记' : '编辑',
            follow: '跟进',
            void: '作废',
            reopen: '重新跟进',
          }[action]
          const tool = tools.find((t) => t.id === r.toolingId)
          return (
            <li key={id}>
              <div>
                <strong>
                  {actionName} · {processStatuses[r.status]}
                </strong>
                <span>{actorName}</span>
                <time dateTime={createdAt}>
                  {new Date(createdAt).toLocaleString('zh-CN', {
                    timeZone: 'Asia/Shanghai',
                    hour12: false,
                  })}
                </time>
              </div>
              {note && (
                <p>
                  {action === 'follow' && r.followDate
                    ? r.followDate + ' · '
                    : ''}
                  {note}
                </p>
              )}
              {action === 'save' && (
                <details>
                  <summary>
                    {r.title} · {r.ownerName} · 计划 {r.dueDate}
                  </summary>
                  {r.part && <p>{r.part}</p>}
                  {r.description && <p>{r.description}</p>}
                  <p>
                    交付工装{' '}
                    {r.toolingId ? tool?.name || '原工装已失效' : '未关联'}
                  </p>
                </details>
              )}
            </li>
          )
        })}
      </ol>
    </section>
  )
}

function ProcessDialog({
  api,
  detail,
  selection,
  onClose,
  onSaved,
  refresh,
  onChanged,
}: {
  api: Api
  detail: ProcessDetail
  selection: Selection
  onClose: () => void
  onSaved: (record: ProcessRecord) => void
  refresh: () => Promise<ProcessDetail | undefined>
  onChanged?: () => void
}) {
  const { id, kind } = selection
  const [mode, setMode] = useState(selection.mode)
  const [record, setRecord] = useState(selection.record)
  const [busy, setBusy] = useState(false)
  const [filesBusy, setFilesBusy] = useState(false)
  const [dirty, setDirty] = useState(false)
  const [error, setError] = useState('')
  const lock = useRef(false)
  const blocked = busy || filesBusy
  const editable = detail.canWrite && record && pending(record)
  const view = mode === 'view'
  const name = processKinds[kind]
  const action = {
    save: record ? '编辑' : '登记',
    follow: '跟进',
    view: '详情',
    void: '作废',
    reopen: '重新跟进',
  }[mode]
  const discard = () => !dirty || window.confirm('当前填写尚未保存，确定放弃？')
  function close() {
    if (!blocked && discard()) onClose()
  }
  function changeMode(next: Mode) {
    if (blocked || !discard()) return
    setError('')
    setDirty(false)
    setMode(next)
  }
  useEffect(() => {
    if (!dirty && !blocked) return
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault()
      e.returnValue = ''
    }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [dirty, blocked])
  async function reload() {
    if (blocked || lock.current) return
    setBusy(true)
    const latest = await refresh()
    const updated = latest?.records.find((r) => r.id === id)
    setBusy(false)
    if (!updated) {
      setError(
        latest && !record
          ? '已更新责任人和工装选项，当前填写已保留。请核对后重试。'
          : '暂未读到此事项的最新版本，当前填写已保留。请核对台账或重试。',
      )
      return
    }
    if (discard()) {
      setRecord(updated)
      setMode('view')
      setDirty(false)
      setError('')
    }
  }
  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault()
    if (view || !detail.canWrite || blocked || lock.current) return
    const fields = Object.fromEntries(new FormData(e.currentTarget))
    // A disabled option is omitted from FormData, even when selected.
    if (mode === 'save' && !fields.ownerId) {
      setError('原责任人已不可用，请重新选择。')
      return
    }
    if (mode === 'save' && fields.toolingId === undefined) {
      setError('原交付工装已不可用，请重新选择或改为不关联。')
      return
    }
    lock.current = true
    setBusy(true)
    setError('')
    try {
      const saved = await api<ProcessRecord>(
        '/process/projects/' + detail.project.id,
        'POST',
        {
          ...fields,
          id,
          kind,
          expectedVersion: record?.version || 0,
          action: mode,
        },
      )
      onSaved(saved)
    } catch (err) {
      setError((err as Error).message)
    } finally {
      lock.current = false
      setBusy(false)
    }
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close()
      }}
    >
      <DialogContent
        className="npi-modal proc-dialog"
        onInteractOutside={(e) => e.preventDefault()}
      >
        <DialogTitle>{view ? name + '详情' : action + name}</DialogTitle>
        <DialogDescription>
          {detail.project.code} · {detail.project.motorModel}
        </DialogDescription>
        {error && (
          <div className="proc-alert" role="alert">
            {error}
            <button
              type="button"
              disabled={blocked}
              className="proc-link"
              onClick={reload}
            >
              读取最新版本
            </button>
          </div>
        )}
        <div className="proc-body" key={mode}>
          {record && (
            <div className="proc-summary">
              <div>
                <Status record={record} />
                <strong>{record.title}</strong>
              </div>
              <div>
                <span>责任人 {record.ownerName}</span>
                <span className={record.overdue ? 'proc-late' : ''}>
                  计划 {record.dueDate}
                  {record.overdue ? ' 已超期' : ''}
                </span>
                {record.completedDate && (
                  <span>验证完成 {record.completedDate}</span>
                )}
              </div>
              {mode !== 'save' && (
                <>
                  {record.part && <p>适用零件或工序　{record.part}</p>}
                  {record.description && <p>{record.description}</p>}
                  {record.toolingId && (
                    <LinkedTool
                      tool={detail.tools.find((t) => t.id === record.toolingId)}
                    />
                  )}
                  {!view && record.latestNote && (
                    <p>上次跟进　{record.latestNote}</p>
                  )}
                </>
              )}
            </div>
          )}
          {view && record ? (
            <>
              <ProcessHistory api={api} record={record} tools={detail.tools} />
              <NpiFiles
                api={api}
                scope={{ kind: 'process', id }}
                defaultCategory="evidence"
                lifecycleVersion={record.version}
                readOnly={!editable}
                disabled={busy}
                onBusyChange={setFilesBusy}
                onChanged={async () => {
                  const updated = (await refresh())?.records.find(
                    (r) => r.id === id,
                  )
                  if (updated) {
                    setRecord(updated)
                    setError('')
                  } else setError('附件已变更，请读取最新版本后继续。')
                  onChanged?.()
                }}
              />
            </>
          ) : (
            <form
              id="proc-edit"
              onSubmit={submit}
              onChange={() => setDirty(true)}
            >
              <fieldset disabled={blocked || !detail.canWrite}>
                {mode === 'save' ? (
                  <Registration {...{ kind, record, detail }} />
                ) : (
                  record &&
                  mode !== 'view' && (
                    <FollowFields record={record} mode={mode} />
                  )
                )}
              </fieldset>
              {!detail.canWrite && (
                <p className="proc-late">项目已结项或权限已变更，无法保存。</p>
              )}
            </form>
          )}
        </div>
        <div className="proc-footer">
          {view && record ? (
            <>
              {detail.canWrite && record.status !== 'voided' && (
                <button
                  className="proc-link proc-late"
                  disabled={blocked}
                  onClick={() => changeMode('void')}
                >
                  作废
                </button>
              )}
              <button
                className="npi-button secondary"
                disabled={blocked}
                onClick={close}
              >
                返回列表
              </button>
              {editable && (
                <>
                  <button
                    className="npi-button secondary"
                    disabled={blocked}
                    onClick={() => changeMode('save')}
                  >
                    编辑
                  </button>
                  <button
                    className="npi-button"
                    disabled={blocked}
                    onClick={() => changeMode('follow')}
                  >
                    跟进
                  </button>
                </>
              )}
              {detail.canWrite && record.status === 'completed' && (
                <button
                  className="npi-button"
                  disabled={blocked}
                  onClick={() => changeMode('reopen')}
                >
                  重新跟进
                </button>
              )}
            </>
          ) : (
            <>
              <button
                className="npi-button secondary"
                disabled={blocked}
                onClick={() =>
                  selection.mode === 'view' ? changeMode('view') : close()
                }
              >
                取消
              </button>
              <button
                className={
                  'npi-button' + (mode === 'void' ? ' proc-destructive' : '')
                }
                type="submit"
                form="proc-edit"
                disabled={blocked || !detail.canWrite}
              >
                {busy
                  ? '保存中…'
                  : mode === 'save'
                    ? record
                      ? '保存修改'
                      : '保存登记'
                    : mode === 'follow'
                      ? '保存跟进'
                      : '确认' + action}
              </button>
            </>
          )}
        </div>
      </DialogContent>
    </Dialog>
  )
}
