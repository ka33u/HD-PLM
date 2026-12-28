// SPDX-License-Identifier: AGPL-3.0-or-later
import { useEffect, useMemo, useRef, useState } from 'react'
import {
  Search,
  Files,
  Image,
  Layers3,
  FileText,
  ArrowUpRight,
} from 'lucide-react'
import type { NpiFile, ProjectDocuments } from '../../lib/npi/file-service'
import {
  lifecycleKinds,
  statusLabels,
  resultLabels,
} from '../../lib/npi/lifecycle'
import { processStatuses } from '../../lib/npi/process'
import { qualityStatuses } from '../../lib/npi/quality'
import { stageLabels } from './navigation'
import { NpiFiles, type DocumentIndexProps } from './NpiFiles'
import { LinkedLifecycleRecord } from './NpiLifecycle'
import { NpiPagination, usePagination } from './NpiPagination'
import './project-documents.css'

type Api = <T>(path: string, method?: string, data?: unknown) => Promise<T>
type Entry = ProjectDocuments['records'][number]
type Row = { source: Entry | null; files: NpiFile[]; time: number }
const labels: Record<string, string> = {
  ...stageLabels,
  closure: '定型结项',
  project: '项目上传',
  lifecycle: '阶段记录',
  tracking: '交付任务',
  quality: '质量记录',
  process: '工艺工装',
  issue: '问题闭环',
}
const states: Record<Entry['kind'], Record<string, string>> = {
  lifecycle: statusLabels,
  quality: qualityStatuses,
  process: processStatuses,
  tracking: { active: '进行中', completed: '已完成', archived: '已归档' },
  issue: {
    Open: '新建',
    InProgress: '处理中',
    Pending: '等待反馈',
    Resolved: '已解决',
    Verified: '已验证',
    Closed: '已关闭',
    Cancelled: '已取消',
  },
}
const typeFilters = [
  ['all', '全部', Layers3],
  ['notes', '阶段记录', FileText],
  ['documents', '报告与文档', Files],
  ['photos', '照片', Image],
] as const
type Filter = (typeof typeFilters)[number][0]
const photo = (file: NpiFile) => file.mimeType.startsWith('image/')
const matches = (value: string, term: string) =>
  value.toLocaleLowerCase().includes(term)
function indexRows(
  data: ProjectDocuments,
  source: string,
  query: string,
  showArchived: boolean,
) {
  const term = query.trim().toLocaleLowerCase()
  const rows: Row[] = []
  const add = (entry: Entry | null, files: NpiFile[]) => {
    const kind = entry?.kind ?? 'project'
    if (source !== 'all' && (entry?.stage ?? kind) !== source) return
    if (!showArchived && entry?.inactive) return
    let visible = files.filter((f) => showArchived || !f.archivedAt)
    if (
      term &&
      !(
        entry &&
        matches(
          [
            entry.title,
            entry.summary,
            entry.author,
            entry.date,
            labels[entry.stage ?? entry.kind],
          ].join(' '),
          term,
        )
      )
    ) {
      visible = visible.filter((f) =>
        matches(
          [
            f.title,
            f.name,
            f.uploader,
            f.analysis,
            f.conclusion && resultLabels[f.conclusion],
            f.archiveReason,
          ].join(' '),
          term,
        ),
      )
      if (!visible.length) return
    }
    if (!visible.length && kind !== 'lifecycle') return
    rows.push({
      source: entry,
      files: visible,
      time: new Date(entry?.updatedAt ?? visible[0]!.createdAt).getTime(),
    })
  }
  for (const record of data.records) add(record, record.files)
  for (const file of data.files) add(null, [file])
  rows.sort((a, b) => b.time - a.time)
  return rows
}

function Summary({ text }: { text: string }) {
  const [expanded, setExpanded] = useState(false)
  const long = text.length > 112 || text.split('\n').length > 3
  return (
    <div className="docs-description">
      <p className="docs-summary" data-compact={long && !expanded}>
        {text}
      </p>
      {long && (
        <button
          type="button"
          className="npi-project-link"
          aria-expanded={expanded}
          onClick={() => setExpanded((v) => !v)}
        >
          {expanded ? '收起正文' : '展开全文'}
        </button>
      )}
    </div>
  )
}

function DocumentIndex({
  data,
  showArchived,
  archiveToggle,
  fileCard,
  busy,
  onOpen,
  focusedRecord,
}: DocumentIndexProps & {
  onOpen: (id: string) => void
  focusedRecord?: string
}) {
  const [query, setQuery] = useState('')
  const [source, setSource] = useState('all')
  const [type, setType] = useState<Filter>('all')
  const start = useRef<HTMLDivElement>(null)
  const rows = useMemo(() => {
    const entries = indexRows(data, source, query, showArchived)
    if (focusedRecord) {
      const i = entries.findIndex(
        (r) => r.source?.kind === 'lifecycle' && r.source.id === focusedRecord,
      )
      if (i > 0) entries.unshift(...entries.splice(i, 1))
    }
    return entries
  }, [data, source, query, showArchived, focusedRecord])
  useEffect(() => {
    if (!focusedRecord) return
    start.current
      ?.querySelector('[data-focused="true"]')
      ?.scrollIntoView({ block: 'center' })
  }, [focusedRecord])
  const counts = useMemo(() => {
    const files = rows.flatMap((r) => r.files)
    const photos = files.filter(photo).length
    return {
      all: rows.length,
      notes: rows.filter((r) => r.source?.kind === 'lifecycle').length,
      documents: files.length - photos,
      photos,
    }
  }, [rows])
  const filtered = useMemo(() => {
    if (type === 'all') return rows
    if (type === 'notes')
      return rows.filter((r) => r.source?.kind === 'lifecycle')
    return rows
      .map((row) => ({
        ...row,
        files: row.files.filter((f) => photo(f) === (type === 'photos')),
      }))
      .filter((row) => row.files.length > 0)
  }, [rows, type])
  const page = usePagination(filtered, 20, start)
  const directFiles = filtered
    .filter((row) => !row.source)
    .flatMap((row) => row.files)
  const reset = () => {
    setSource('all')
    setQuery('')
    setType('all')
  }
  const hasFilters = !!query || source !== 'all' || type !== 'all'
  return (
    <div ref={start} className="docs-content">
      <div className="docs-search">
        <label>
          <Search size={16} aria-hidden />
          <input
            type="search"
            maxLength={200}
            aria-label="搜索资料与记录"
            placeholder="搜索记录、文件名、报告分析或人员"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
        <select
          aria-label="资料来源"
          value={source}
          onChange={(e) => {
            setSource(e.target.value)
            setType('all')
          }}
        >
          <option value="all">全部来源</option>
          <optgroup label="项目阶段">
            {lifecycleKinds.map((k) => (
              <option key={k} value={k}>
                {labels[k]}
              </option>
            ))}
          </optgroup>
          <optgroup label="其他来源">
            {['project', 'tracking', 'process', 'quality', 'issue'].map((k) => (
              <option key={k} value={k}>
                {labels[k]}
              </option>
            ))}
          </optgroup>
        </select>
        {archiveToggle}
        {hasFilters && (
          <button className="npi-project-link" onClick={reset}>
            清除筛选
          </button>
        )}
      </div>
      <div className="docs-types" role="group" aria-label="资料类型">
        {typeFilters.map(([id, label, Icon]) => (
          <button
            key={id}
            aria-pressed={type === id}
            onClick={() => setType(id)}
          >
            <Icon size={15} />
            {label}
            <span>
              {counts[id]}
              {id === 'documents'
                ? ' 份'
                : id === 'photos'
                  ? ' 张'
                  : id === 'all'
                    ? ' 组'
                    : ' 条'}
            </span>
          </button>
        ))}
      </div>
      {!page.total && (
        <div className="docs-empty">
          <Files size={25} />
          <strong>
            {hasFilters
              ? '没有符合筛选条件的记录或文件'
              : '暂无项目资料或阶段记录'}
          </strong>
          <span>
            {hasFilters
              ? '可调整来源或关键词后再试。'
              : '项目流程中保存的文字记录、报告和照片会自动显示在这里。'}
          </span>
        </div>
      )}
      {page.items.map(({ source: r, files }) =>
        r ? (
          <article
            className="docs-record"
            key={r.kind + r.id}
            data-record-id={r.id}
            data-inactive={r.inactive}
            data-focused={r.kind === 'lifecycle' && focusedRecord === r.id}
          >
            <header>
              <span className="docs-origin" data-origin={r.stage ?? r.kind}>
                {labels[r.stage ?? r.kind]}
              </span>
              <h4>{r.title}</h4>
              <span className="docs-meta">
                {states[r.kind][r.status] ?? r.status} · {r.author}
                {r.date ? ' · ' + r.date : ''}
              </span>
              {r.kind === 'lifecycle' && (
                <button
                  type="button"
                  className="npi-project-link"
                  disabled={busy}
                  onClick={() => onOpen(r.id)}
                >
                  查看原记录
                  <ArrowUpRight size={14} />
                </button>
              )}
            </header>
            {r.summary && <Summary text={r.summary} />}
            <div className="docs-attachments">
              {files.map((f) => fileCard(f, files))}
            </div>
          </article>
        ) : (
          <div className="docs-direct" key={'project' + files[0]!.id}>
            <span className="docs-origin">{labels.project}</span>
            {fileCard(files[0]!, directFiles)}
          </div>
        ),
      )}
      <NpiPagination label="资料与记录分页" {...page} />
    </div>
  )
}

export function NpiProjectDocuments({
  api,
  projectId,
  readOnly,
  revision,
  focusedRecord,
  onChanged,
}: {
  api: Api
  projectId: string
  readOnly: boolean
  revision: number
  focusedRecord?: string
  onChanged: () => Promise<void>
}) {
  const [selected, setSelected] = useState('')
  const [notice, setNotice] = useState('')
  return (
    <section className="npi-panel project-documents">
      {notice && (
        <p role="status" className="npi-process-notice">
          {notice}
        </p>
      )}
      <NpiFiles
        api={api}
        scope={{ kind: 'project', id: projectId }}
        readOnly={readOnly}
        revision={revision}
        documentIndex={(props) => (
          <DocumentIndex
            focusedRecord={props.uploadRevision ? undefined : focusedRecord}
            key={props.uploadRevision}
            {...props}
            onOpen={(id) => {
              setNotice('')
              setSelected(id)
            }}
          />
        )}
      />
      {selected && (
        <LinkedLifecycleRecord
          key={selected}
          api={api}
          projectId={projectId}
          recordId={selected}
          onChanged={onChanged}
          onClose={(message) => {
            setSelected('')
            if (message) setNotice(message)
          }}
        />
      )}
    </section>
  )
}
