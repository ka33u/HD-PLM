// SPDX-License-Identifier: AGPL-3.0-or-later
import type { CellValue, Fill, Worksheet } from 'exceljs'
import type { NpiDashboard } from '../../lib/npi/service'
import {
  isDeliveryTask,
  summarizeProject,
} from '../../lib/npi/project-progress'
import type { ProjectSummary } from '../../lib/npi/project-progress'
import { trackingMaterialCode } from '../../lib/npi/tracking-reference'
import { stageLabels, stateLabels } from './navigation'

const palette: Record<string, string> = {
  design: 'DFEDFF',
  manufacturing: 'EDE6FF',
  prototype: 'D3F5F0',
  test: 'FFEFCA',
  trial: 'FCE1EE',
  completed: 'D8F4E4',
  normal: 'E2F3EF',
  pending_reply: 'E5EEFD',
  risk: 'FFECC0',
  overdue: 'FFDCD6',
}
const fill = (color: string): Fill => ({
  type: 'pattern',
  pattern: 'solid',
  fgColor: { argb: 'FF' + color },
})
const date = (s: string | null | undefined) =>
  s ? new Date(s + 'T00:00:00Z') : null
type Column = [string, number, string?]
const projectColumns: Column[] = [
  ['项目编号', 23, '@'],
  ['电机型号', 28],
  ['当前阶段', 16],
  ['项目状态', 15],
  ['交付进度', 15, '0%'],
  ['已完成', 13],
  ['任务数', 13],
  ['项目负责人', 19],
  ['制造负责人', 19],
  ['样机要求', 16],
  ['整机承诺', 16],
  ['整机实际', 16],
  ['样机进展', 22],
  ['优先跟进', 29],
  ['跟进说明', 32],
  ['要求齐套', 16],
  ['预测齐套', 16],
  ['预测状态', 19],
  ['待回复', 13],
  ['任务逾期', 15],
  ['未结问题', 15],
  ['重大问题', 15],
  ['逾期问题', 15],
  ['当前 BOM', 16],
  ['BOM 行数', 15],
  ['待复核', 13],
  ['未分配', 13],
  ['客户', 27],
  ['订单台数', 15],
  ['电机类型', 24],
  ['电机编码', 24, '@'],
  ['应用场景', 32],
  ['风险提示', 54],
  ['项目备注', 58, '@'],
  ['额定功率（kW）', 20],
  ['额定电压（V）', 20],
  ['极数', 10],
]
const taskColumns: Column[] = [
  ['项目编号', 23, '@'],
  ['电机型号', 28],
  ['任务来源', 17],
  ['物料编码', 24, '@'],
  ['任务名称', 30],
  ['责任人', 18],
  ['状态', 15],
  ['要求日期', 16],
  ['首次承诺', 16],
  ['当前承诺', 16],
  ['实际完成', 16],
  ['承诺修改次数', 19],
  ['计入进度', 16],
  ['BOM 版本', 16],
  ['BOM 行号', 16],
  ['规格', 32],
  ['数量', 15, '@'],
  ['单位', 12],
  ['供应商', 25],
  ['备注', 38],
]
function setup(
  sheet: Worksheet,
  columns: Column[],
  scope: string,
  note: string,
) {
  sheet.getColumn(1).width = 3
  sheet.getRow(1).height = 7
  for (const [i, line] of [sheet.name, scope, note].entries()) {
    sheet.mergeCells(i + 2, 2, i + 2, 9)
    const cell = sheet.getCell(i + 2, 2)
    cell.value = line
    cell.font = {
      name: '等线',
      bold: i === 0,
      size: i === 0 ? 16 : 11,
      color: { argb: i === 0 ? 'FF153859' : 'FF465F7A' },
    }
    cell.alignment = { vertical: 'middle', shrinkToFit: true }
    sheet.getRow(i + 2).height = i === 0 ? 29 : 21
  }
  const header = sheet.getRow(5)
  header.height = 25
  columns.forEach(([name, width], i) => {
    sheet.getColumn(i + 2).width = width
    const cell = header.getCell(i + 2)
    cell.value = name
    cell.fill = fill('21476A')
    cell.font = {
      name: '等线',
      bold: true,
      size: 11,
      color: { argb: 'FFFFFFFF' },
    }
    cell.alignment = { vertical: 'middle' }
  })
  return (values: CellValue[], colors: Record<string, string>) => {
    const row = sheet.addRow([null, ...values])
    row.height = 23
    columns.forEach(([name, , format], i) => {
      const cell = row.getCell(i + 2)
      const color = palette[colors[name] || '']
      if (color || row.number % 2) cell.fill = fill(color || 'F1F6FB')
      if (cell.value instanceof Date) cell.numFmt = 'yyyy-mm-dd'
      else if (format) cell.numFmt = format
      if (name === '项目备注' && typeof cell.value === 'string' && cell.value) {
        cell.alignment = { vertical: 'middle', wrapText: true }
        const lines = cell.value
          .split(/\r?\n/)
          .reduce(
            (sum, line) => sum + Math.max(1, Math.ceil(line.length / 26)),
            0,
          )
        row.height = Math.min(lines, 5) * 17 + 6
      } else cell.alignment = { vertical: 'middle', shrinkToFit: true }
      cell.font = {
        name: '等线',
        size: 11,
        color: { argb: 'FF203956' },
        bold: !!color,
      }
    })
  }
}

export async function buildProjectWorkbook(
  rows: readonly ProjectSummary[],
  day: string,
  scope: string,
) {
  const ExcelJS = (await import('exceljs')).default
  const book = new ExcelJS.Workbook()
  book.creator = 'HD-PLM'
  const [projects, tasks] = ['项目台账', '交付明细'].map((name) =>
    book.addWorksheet(name, {
      views: [{ state: 'frozen', xSplit: 3, ySplit: 5, showGridLines: false }],
      pageSetup: {
        orientation: 'landscape',
        fitToPage: true,
        fitToWidth: 2,
        fitToHeight: 0,
        printTitlesRow: '1:5',
        printTitlesColumn: 'B:C',
      },
    }),
  ) as [Worksheet, Worksheet]
  const summary = [day, rows.length + ' 个项目', scope].join('   ·   ')
  const addProject = setup(
    projects,
    projectColumns,
    summary,
    '交付进度按实际完成项数计算。总数含整机和当前 BOM 待分配项，旧版待复核项不计入。',
  )
  const addTask = setup(
    tasks,
    taskColumns,
    summary,
    '台账任务数等于计入进度的明细行数加未分配项数。旧版待复核任务单列。',
  )
  for (const {
    p,
    owner,
    manufacturingOwner,
    done,
    total,
    percent,
    completion,
    due,
    action,
    pending,
    late,
  } of rows) {
    const bom = p.imports.find((i) => i.id === p.activeBomImportId)
    const kit = p.kit
    const forecast =
      p.bomReviewCount || p.untrackedBomCount || !kit.predictionComplete
        ? '预测不完整'
        : kit.allRelevantCompleted
          ? '已齐套'
          : kit.predictedKitDate
            ? '已预测'
            : bom
              ? '暂无预测'
              : '未导入 BOM'
    const line = projects.rowCount + 1
    const rate =
      percent === null
        ? null
        : {
            formula:
              'IF(H' +
              line +
              '=0,"",IF(G' +
              line +
              '=H' +
              line +
              ',1,MIN(0.99,ROUND(G' +
              line +
              '/H' +
              line +
              ',2))))',
            result: percent / 100,
          }
    addProject(
      [
        p.code,
        p.motorModel,
        stageLabels[p.currentNpiStage] || p.currentNpiStage,
        stateLabels[p.riskStatus] || p.riskStatus,
        rate,
        done,
        total,
        owner,
        manufacturingOwner,
        date(p.prototypeRequiredDate),
        date(kit.manufacturingCommittedKitDate),
        date(completion.actualDate),
        due,
        action.label,
        action.detail,
        date(p.requiredKitDate),
        date(kit.predictedKitDate),
        forecast,
        pending,
        late,
        p.openIssueCount,
        p.criticalIssueCount,
        p.overdueIssueCount,
        bom ? 'V' + bom.versionNo : '未导入',
        bom?.rowCount ?? null,
        p.bomReviewCount,
        p.untrackedBomCount,
        p.profile.customer,
        Number(p.profile.orderQuantity) || null,
        p.profile.motorType || p.name,
        p.profile.motorCode,
        p.profile.application,
        kit.alerts.map((a) => a.message).join(' / '),
        p.profile.description,
        Number(p.profile.ratedPowerKw) || null,
        Number(p.profile.ratedVoltageV) || null,
        Number(p.profile.poles) || null,
      ],
      {
        当前阶段: p.currentNpiStage,
        项目状态: p.riskStatus,
        交付进度: percent === 100 ? 'completed' : late ? 'overdue' : 'design',
      },
    )
    if (!p.items) throw new Error('交付明细缺失')
    for (const i of p.items) {
      const ref = i.bomReference
      if (
        !isDeliveryTask(i) ||
        (ref?.current === false && i.actualCompleteDate)
      )
        continue
      const source =
        i.sourceType === 'WHOLE_MACHINE'
          ? '整机'
          : i.sourceType === 'ERP_BOM'
            ? 'ERP BOM'
            : i.sourceType === 'TOOLING'
              ? '工装'
              : 'BOM 外零件'
      addTask(
        [
          p.code,
          p.motorModel,
          source,
          trackingMaterialCode(i),
          i.name,
          i.ownerName,
          stateLabels[i.status] || i.status,
          date(i.requiredDate),
          date(i.firstCommittedDate),
          date(i.currentCommittedDate),
          date(i.actualCompleteDate),
          i.changeCount,
          ref?.current === false ? '否 · 待复核' : '是',
          ref ? 'V' + ref.versionNo : '',
          ref?.rowNo ?? null,
          i.specification,
          i.qty,
          i.unit,
          i.supplier,
          i.remark,
        ],
        { 状态: i.status },
      )
    }
  }
  for (const sheet of [projects, tasks]) {
    sheet.autoFilter = {
      from: { row: 5, column: 2 },
      to: { row: sheet.rowCount, column: sheet.columnCount },
    }
  }
  return book
}
export async function downloadProjects(
  rows: readonly ProjectSummary[],
  day: string,
  scope: string,
  single: boolean,
) {
  // Re-read the selected scope in batches, keeping the sheet and task rows in sync.
  // Never silently omit a project that was deleted or reassigned after filtering.
  const complete: ProjectSummary[] = []
  for (let offset = 0; offset < rows.length; offset += 50) {
    const batch = rows.slice(offset, offset + 50)
    if (batch.every((row) => row.p.items)) {
      complete.push(...batch)
      continue
    }
    const ids = batch.map((row) => row.p.id).join(',')
    const response = await fetch(
      '/api/v1/npi/dashboard?include=items&ids=' + ids,
    )
    if (!response.ok) throw new Error('无法读取导出明细')
    const data: NpiDashboard = await response.json()
    const current = new Map(data.projects.map((p) => [p.id, p]))
    for (const row of batch) {
      const next = current.get(row.p.id)
      if (
        !next?.items ||
        next.technicalOwnerId !== row.p.technicalOwnerId ||
        next.manufacturingOwnerId !== row.p.manufacturingOwnerId
      )
        throw new Error('项目或权限已变更，请刷新后重试')
      complete.push(
        summarizeProject(
          next,
          new Map([
            [next.technicalOwnerId, row.owner],
            [next.manufacturingOwnerId, row.manufacturingOwner],
          ]),
          day,
        ),
      )
    }
  }
  const book = await buildProjectWorkbook(complete, day, scope)
  const bytes = await book.xlsx.writeBuffer()
  const url = URL.createObjectURL(
    new Blob([new Uint8Array(bytes)], {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    }),
  )
  const link = document.createElement('a')
  const name = single
    ? scope.replace(/[^\p{L}\p{N}_.-]/gu, '_').slice(0, 60)
    : '新品项目'
  link.href = url
  link.download = name + '-项目台账-' + day + '.xlsx'
  document.body.append(link)
  try {
    link.click()
  } finally {
    link.remove()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }
}
