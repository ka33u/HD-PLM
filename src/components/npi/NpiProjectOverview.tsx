// SPDX-License-Identifier: AGPL-3.0-or-later
import { useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { ChevronDown, NotebookText } from 'lucide-react'
import type { NpiMetadata, ProjectDetail } from '../../lib/npi/service'
import { projectTitle } from '../../lib/npi/project-identity'
import { stageLabels } from './navigation'
import './project-overview.css'

function ProjectNote({ text }: { text: string }) {
  const ref = useRef<HTMLParagraphElement>(null)
  const noteId = useId()
  const [expanded, setExpanded] = useState(false)
  const [clipped, setClipped] = useState(false)
  useLayoutEffect(() => {
    const node = ref.current
    if (!node || expanded || !text) return
    const measure = () => setClipped(node.scrollHeight > node.clientHeight + 1)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(node)
    return () => observer.disconnect()
  }, [expanded, text])
  return (
    <div className="npi-profile-note" data-empty={!text}>
      <strong>
        <NotebookText size={16} aria-hidden="true" />
        项目备注
      </strong>
      <p id={noteId} ref={ref} data-expanded={expanded}>
        {text || '未填写'}
      </p>
      {(clipped || expanded) && (
        <button
          type="button"
          className="npi-profile-toggle"
          aria-controls={noteId}
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
        >
          {expanded ? '收起备注' : '展开备注'}
          <ChevronDown size={14} aria-hidden="true" />
        </button>
      )}
    </div>
  )
}

function Facts({ fields }: { fields: [string, string][] }) {
  return (
    <dl className="npi-profile-facts">
      {fields.map(([label, value]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd data-empty={!value}>{value || '未填写'}</dd>
        </div>
      ))}
    </dl>
  )
}

export function NpiProjectOverview({
  project,
  meta,
  status,
  children,
}: {
  project: ProjectDetail
  meta: NpiMetadata
  status: ReactNode
  children: ReactNode
}) {
  const [showDetails, setShowDetails] = useState(false)
  const detailsId = useId()
  const summary = useRef<HTMLElement>(null)
  useLayoutEffect(() => {
    const node = summary.current
    if (!node) return
    // Long names or zoomed text must never pin the work area below the fold.
    const measure = () => {
      node.toggleAttribute(
        'data-compact',
        node.offsetHeight <= window.innerHeight / 3,
      )
    }
    const observer = new ResizeObserver(measure)
    observer.observe(node)
    window.addEventListener('resize', measure)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', measure)
    }
  }, [])
  const { profile } = project
  const note = profile.description.trim()
  const latest = project.imports.find((i) => i.id === project.activeBomImportId)
  const owner = (id: string) => {
    const user = meta.users.find((u) => u.id === id)
    return user?.name || user?.email || '未命名'
  }
  return (
    <section
      ref={summary}
      className="npi-project-summary"
      aria-label="项目基本信息"
    >
      <div className="npi-profile-heading">
        <div className="npi-profile-identity">
          <div className="npi-profile-line">
            <span className="npi-profile-code">
              项目编号 <b>{project.code}</b>
            </span>
            <span className="npi-profile-stage">
              {stageLabels[project.currentNpiStage]}
            </span>
            {status}
          </div>
          <h1>{projectTitle(project)}</h1>
        </div>
        <div
          className="npi-project-management"
          role="group"
          aria-label="项目管理"
        >
          {children}
        </div>
      </div>
      <div className="npi-profile-main">
        <Facts
          fields={[
            ['客户', profile.customer],
            ['电机编码', profile.motorCode],
            [
              '订单台数',
              profile.orderQuantity ? profile.orderQuantity + ' 台' : '',
            ],
            ['项目负责人', owner(project.technicalOwnerId)],
            ['制造负责人', owner(project.manufacturingOwnerId)],
            ['要求齐套日期', project.requiredKitDate],
            ['样机要求日期', project.prototypeRequiredDate],
          ]}
        />
        <button
          type="button"
          className="npi-profile-toggle"
          aria-expanded={showDetails}
          aria-controls={detailsId}
          title="查看用途、电机参数、整机承诺与创建信息"
          onClick={() => setShowDetails(!showDetails)}
        >
          {showDetails ? '收起详情' : '更多信息'}
          <ChevronDown size={15} aria-hidden="true" />
        </button>
      </div>
      <div id={detailsId} hidden={!showDetails} className="npi-profile-details">
        <Facts
          fields={[
            ['用途 / 应用场景', profile.application],
            [
              '额定功率',
              profile.ratedPowerKw ? profile.ratedPowerKw + ' kW' : '',
            ],
            [
              '额定电压',
              profile.ratedVoltageV ? profile.ratedVoltageV + ' V' : '',
            ],
            ['极数', profile.poles],
            [
              '整机承诺完成',
              project.kit.manufacturingCommittedKitDate || '待回复',
            ],
            [
              '当前 BOM 版本',
              latest
                ? 'V' + latest.versionNo + ' · ' + latest.rowCount + ' 项'
                : '尚未导入',
            ],
            ['未关闭问题', project.openIssueCount + ' 个'],
            ['创建人', project.createdBy ? owner(project.createdBy) : '未记录'],
            [
              '创建日期',
              new Date(project.createdAt).toLocaleDateString('zh-CN', {
                timeZone: 'Asia/Shanghai',
              }),
            ],
            ...(!profile.motorType
              ? [['电机类型', '未分类'] as [string, string]]
              : []),
          ]}
        />
      </div>
      <ProjectNote key={note} text={note} />
      {meta.actor.role === 'supervisor' &&
        project.currentNpiStage !== 'completed' && (
          <p className="npi-profile-hint">
            主管可调整项目及物料计划，修改须说明原因。承诺回复与完成确认由责任人办理。
          </p>
        )}
    </section>
  )
}
