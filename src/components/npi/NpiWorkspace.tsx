import { NpiDateSearchField } from './NpiDateSearchField'
import type { MaterialDateField } from '../../lib/npi/material-search'
import {
  matchesMaterialSearch,
  isMaterialDateQuery,
  materialDateSearchHint,
} from '../../lib/npi/material-search'
import { lazyPanel } from '../ui/LazyPanel'
import { lazyReadPanel, useFirstReads } from './LazyReadPanel'
import { request as accountRequest } from '../../lib/auth/context'
// SPDX-License-Identifier: AGPL-3.0-or-later
import { ownsWork } from '../../lib/npi/work-ownership'
import {
  isManufacturingOwner,
  manufacturingOwnerHint,
} from '../../lib/npi/manufacturing-owner'
import { NpiDeliveryList } from './NpiDeliveryList'
import type { DeliveryBatchRequest, DeliverySelection } from './NpiDeliveryList'
import './workflow.css'
import {
  readWorkspaceLocation,
  projectLocation,
  projectTabs,
} from './workspace-location'
import { NpiBomRevision } from './NpiBomRevision'
import { projectTitle } from '../../lib/npi/project-identity'
import { requestId as createRequestId } from '../../lib/request-id'
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react'
import {
  AlertTriangle,
  BookOpen,
  ArrowLeft,
  BarChart3,
  Boxes,
  CalendarClock,
  CheckCircle2,
  ChevronRight,
  Database,
  Factory,
  FileSpreadsheet,
  FolderKanban,
  LayoutDashboard,
  Plus,
  RefreshCw,
  ShoppingCart,
  SlidersHorizontal,
  Upload,
  Trash2,
  Wrench,
  Zap,
} from 'lucide-react'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from '../ui/Dialog'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '../ui/Tabs'
import { profileFields } from '../../lib/npi/project-profile'
import {
  trackingIdentity,
  trackingMaterialCode,
} from '../../lib/npi/tracking-reference'
import { defaultTemplate } from '../../lib/npi/bom'
import { stages } from '../../lib/npi/domain'
import { NpiBomDrafts } from './NpiBomDrafts'
import { NpiImportTemplateEditor } from './NpiImportTemplateEditor'
import { NpiMotherConfirmation } from './NpiMotherConfirmation'
import { NpiBottleneck, bottleneckLabel } from './NpiBottleneck'
import { predictionNote } from './prediction-note'
import { NpiFiles } from './NpiFiles'
import { useNpiFileOperation } from './useNpiFileOperation'
import { moduleInfo, navigationFor, stageLabels } from './navigation'
import { NpiProjectLibrary, NpiReports } from './NpiModuleViews'
import { NpiProjectOverview } from './NpiProjectOverview'
import { NpiKitMaterials } from './NpiKitMaterials'
import { NpiProcurementReplyDialog } from './NpiProcurementReplyDialog'
import { NpiTrackingHistory } from './NpiTrackingHistory'
import { NpiExternalMaterial } from './NpiExternalMaterial'
import { NpiPagination, usePagination } from './NpiPagination'
import { ProjectExport, useProjectFilters } from './NpiProjectProgress'
import { summarizeProject } from '../../lib/npi/project-progress'
import { NpiProjectDashboard } from './NpiProjectDashboard'
import { NpiProjectChange } from './NpiProjectChange'
import { NpiProjectInheritance } from './NpiProjectInheritance'
import type { ModuleId } from './navigation'
import type { TemplateDraft } from './NpiImportTemplateEditor'
import type { MotherInput } from './NpiMotherConfirmation'
import type { BomDraft } from '../../lib/npi/bom-draft-service'
import type {
  NpiDashboard,
  NpiMetadata,
  NpiReconciliation,
  NpiTracking,
  ProjectDetail,
} from '../../lib/npi/service'
import type { BomDifference, BomPreview, BomRow } from '../../lib/npi/bom'
import type { FormEvent, ReactNode } from 'react'
import './npi.css'
import './compact-bom.css'
import './project-workbench.css'

const moduleIcons = {
  process: Wrench,
  quality: FileSpreadsheet,
  guides: BookOpen,
  trash: Trash2,
  dashboard: LayoutDashboard,
  projects: FolderKanban,
  bom: FileSpreadsheet,
  manufacturing: Factory,
  purchasing: ShoppingCart,
  procurement: ShoppingCart,
  reports: BarChart3,
  data: Database,
  settings: SlidersHorizontal,
}

const statusNames: Record<string, string> = {
  pending_reply: '待回复',
  normal: '正常',
  risk: '风险',
  overdue: '逾期',
  completed: '完成',
}
const stageNames = stageLabels
const roleNames: Record<string, string> = {
  admin: '管理员',
  technical: '技术负责人',
  manufacturing: '制造负责人',
  procurement: '采购',
  process: '工艺',
  quality: '质量',
  supervisor: '主管',
}
const sourceNames: Record<string, string> = {
  MANUFACTURING: '历史节点',
  LEGACY_NODE: '历史节点',
  WHOLE_MACHINE: '整机',
  TOOLING: '工装',
  ERP_BOM: 'ERP BOM',
  EXTERNAL: 'BOM外物料',
}
type Field = {
  key: string
  label: string
  type?: string
  value?: string | number | boolean
  options?: Array<{ value: string; label: string }>
  required?: boolean
  maxLength?: number
  min?: number
  max?: number
  step?: number
  inputMode?: 'text' | 'decimal' | 'numeric'
}
type Modal = {
  submitLabel?: string
  title: string
  help?: string
  path: string
  method?: string
  fields: Array<Field>
  fixed?: Record<string, unknown>
  transform?: (data: Record<string, unknown>) => Record<string, unknown>
}
const NpiProjectWorkbench = lazyReadPanel(
  () => import('./NpiProjectWorkbench').then((m) => m.NpiProjectWorkbench),
  ({ kind, projectId }) =>
    `/workbench/projects?kind=${kind}${projectId ? `&projectId=${projectId}&format=compact` : ''}`,
)
const NpiQuickReply = lazyPanel(() =>
  import('./NpiQuickReply').then((m) => m.NpiQuickReply),
)
const NpiProjectTrash = lazyReadPanel(
  () => import('./NpiProjectTrash').then((m) => m.NpiProjectTrash),
  () => '/project-trash',
)
const NpiGuides = lazyReadPanel(
  () => import('./NpiGuides').then((m) => m.NpiGuides),
  () => '/guides',
)
const SettingsPanel = lazyPanel(() =>
  import('./NpiSettings').then((m) => m.NpiSettings),
)
const accountPaths = [
  '/api/accounts',
  '/api/accounts/history',
  '/api/auth/register',
] as const
function NpiSettings(props: Parameters<typeof SettingsPanel>[0]) {
  const users = props.section !== 'templates'
  const api = useFirstReads(
    SettingsPanel.isLoaded,
    props.api,
    users ? '/departments' : '',
  )
  const readAccounts = useFirstReads(
    SettingsPanel.isLoaded,
    accountRequest,
    users ? accountPaths : '',
  )
  return <SettingsPanel {...props} api={api} readAccounts={readAccounts} />
}
const NpiProjectHistory = lazyPanel(() =>
  import('./NpiProjectHistory').then((m) => m.NpiProjectHistory),
)
const NpiIssues = lazyPanel(() =>
  import('./NpiIssues').then((m) => m.NpiIssues),
)
const NpiLifecycle = lazyPanel(() =>
  import('./NpiLifecycle').then((m) => m.NpiLifecycle),
)
const NpiBomTable = lazyPanel(() =>
  import('./NpiBomTable').then((m) => m.NpiBomTable),
)
const NpiProcessPanel = lazyReadPanel(
  () => import('./NpiProcess').then((m) => m.NpiProcessPanel),
  ({ projectId }) => '/process/projects/' + projectId,
)
const NpiProcessWorkbench = lazyReadPanel(
  () => import('./NpiProcess').then((m) => m.NpiProcessWorkbench),
  ({ projectId }) =>
    projectId ? '/process/projects/' + projectId : '/process/projects',
)
const NpiQualityPanel = lazyReadPanel(
  () => import('./NpiQuality').then((m) => m.NpiQualityPanel),
  ({ projectId }) => '/quality/projects/' + projectId,
)
const NpiQualityWorkbench = lazyReadPanel(
  () => import('./NpiQuality').then((m) => m.NpiQualityWorkbench),
  ({ projectId }) =>
    projectId ? '/quality/projects/' + projectId : '/quality/projects',
)
const NpiQualityNotice = lazyReadPanel(
  () => import('./NpiQuality').then((m) => m.NpiQualityNotice),
  ({ projectId }) => '/quality/projects/' + projectId + '/reminder',
)
const Badge = ({ status }: { status: string }) => (
  <span className={`npi-badge npi-${status}`}>
    {statusNames[status] || status}
  </span>
)
const DateText = ({ value }: { value?: string | null }) => (
  <span className={value ? 'npi-date' : 'npi-muted'}>{value || '—'}</span>
)
const businessToday = () =>
  new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10)
const emptyBomRows: Array<BomRow> = []
const emptyValidation: BomPreview['validation'] = []

const compactBomQuery = '(max-width: 760px)'
const subscribeCompactBom = (notify: () => void) => {
  const media = window.matchMedia(compactBomQuery)
  media.addEventListener('change', notify)
  return () => media.removeEventListener('change', notify)
}
const compactBomSnapshot = () => window.matchMedia(compactBomQuery).matches
const desktopBomSnapshot = () => false
const locationModule = (): ModuleId | null =>
  readWorkspaceLocation(window.location).view

export function NpiWorkspace() {
  const [dateField, setDateField] = useState<MaterialDateField>(
    'currentCommittedDate',
  )
  const compactBom = useSyncExternalStore(
    subscribeCompactBom,
    compactBomSnapshot,
    desktopBomSnapshot,
  )

  const [meta, setMeta] = useState<NpiMetadata | null>(null),
    [dashboard, setDashboard] = useState<NpiDashboard | null>(null)
  const [project, setProject] = useState<ProjectDetail | null>(null)
  const [view, setView] = useState<ModuleId | 'project'>(
      () => locationModule() || 'dashboard',
    ),
    [returnView, setReturnView] = useState<ModuleId>('projects'),
    [search, setSearch] = useState(''),
    [tab, setTabState] = useState('overview')
  const [error, setError] = useState(''),
    [notice, setNotice] = useState(''),
    [loading, setLoading] = useState(false),
    [busy, setBusy] = useState(false)
  const [quickReply, setQuickReply] = useState<{
    kind: 'manufacturing' | 'procurement'
    projectId?: string
    itemIds?: string[]
    initialMode?: 'promise' | 'complete'
    scopeLabel?: string
  } | null>(null)
  const routeInitialized = useRef(false)
  const lastNavigationUrl = useRef(
    window.location.pathname + window.location.search,
  )
  const [navigationBlocked, setNavigationBlocked] = useState(false)
  const [trashRevision, setTrashRevision] = useState(0)
  const [templateEditor, setTemplateEditor] = useState<TemplateDraft | null>(
    null,
  )
  const projectRequest = useRef(0)
  const bomRequest = useRef(0)
  const [bomLoading, setBomLoading] = useState<string | null>(null)
  const [externalOpen, setExternalOpen] = useState(false)
  const [projectEditOpen, setProjectEditOpen] = useState(false)
  const canEditProject = !!(
    project &&
    meta &&
    project.currentNpiStage !== 'completed' &&
    (['admin', 'supervisor'].includes(meta.actor.role) ||
      (meta.actor.role === 'technical' &&
        meta.actor.id === project.technicalOwnerId))
  )
  const [modal, setModal] = useState<Modal | null>(null),
    [modalError, setModalError] = useState('')
  const [reconciliation, setReconciliation] =
    useState<NpiReconciliation | null>(null)
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set())
  const [bom, setBom] = useState<Array<BomRow>>([]),
    [bomVersion, setBomVersion] = useState(''),
    [bomMode, setBomMode] = useState('auto')
  const [preview, setPreview] = useState<
      | (BomPreview & {
          previewToken: string | null
          sourceName?: string
          draftId?: string
        })
      | null
    >(null),
    [uploadFile, setUploadFile] = useState<File | null>(null),
    [templateId, setTemplateId] = useState('')
  const [bomConfirmation, setBomConfirmation] = useState(false)
  const [completedImport, setCompletedImport] = useState('')
  const [draftRevision, setDraftRevision] = useState(0)
  const [procurementReply, setProcurementReply] = useState<{
    item: NpiTracking
    complete: boolean
  } | null>(null)
  const [workbenchProjectId, setWorkbenchProjectId] = useState<string | null>(
    null,
  )
  const [workbenchRevision, setWorkbenchRevision] = useState(0)
  const [taskDetails, setTaskDetails] = useState<NpiTracking | null>(null)
  const [fileItem, setFileItem] = useState<NpiTracking | null>(null)
  const fileOperation = useNpiFileOperation(fileItem?.id || null)
  const [historyItem, setHistoryItem] = useState<NpiTracking | null>(null),
    [diff, setDiff] = useState<Array<BomDifference> | null>(null)
  const [focusedItemId, setFocusedItemId] = useState<string | null>(null)
  const [navigationRevision, setNavigationRevision] = useState(0)
  useEffect(() => {
    const frame = requestAnimationFrame(() =>
      window.scrollTo({ top: 0, left: 0, behavior: 'instant' }),
    )
    return () => cancelAnimationFrame(frame)
  }, [navigationRevision])
  const focusedItem = project?.items.find((i) => i.id === focusedItemId)
  useEffect(() => {
    if (!focusedItemId || view !== 'project') return
    const frame = requestAnimationFrame(() => {
      document
        .querySelector(`[data-npi-item="${focusedItemId}"]`)
        ?.scrollIntoView({ block: 'center' })
    })
    return () => cancelAnimationFrame(frame)
  }, [focusedItemId, view, tab])
  const boardFilters = useProjectFilters()
  const directoryFilters = useProjectFilters(true)
  const projectPeople = useMemo(
    () => new Map((meta?.users || []).map((u) => [u.id, u.name || u.email])),
    [meta?.users],
  )
  const projectDay = businessToday()
  const projectSummary = useMemo(
    () =>
      project ? summarizeProject(project, projectPeople, projectDay) : null,
    [project, projectPeople, projectDay],
  )
  const bomMap = useMemo(() => new Map(bom.map((r) => [r.id, r])), [bom])
  const parentIds = useMemo(
    () => new Set(bom.map((r) => r.parentId).filter(Boolean)),
    [bom],
  )
  const trackingByBom = useMemo(
    () =>
      new Map(
        (project?.items || [])
          .filter((i) => i.bomItemId)
          .map((i) => [i.bomItemId, i]),
      ),
    [project?.items],
  )
  const effectiveBomMode =
    bomMode === 'auto'
      ? compactBom && !search.trim()
        ? 'abnormal'
        : 'all'
      : bomMode
  const dateSearchActive = isMaterialDateQuery(search) && dateField !== 'text'
  const visibleBom = useMemo(
    () =>
      bom.filter((r) => {
        if (collapsed.size && !search.trim() && effectiveBomMode === 'all') {
          let parent = r.parentId
          while (parent) {
            if (collapsed.has(parent)) return false
            parent = bomMap.get(parent)?.parentId || null
          }
        }
        const t = trackingByBom.get(r.id)
        return (
          matchesMaterialSearch(
            search,
            [r.materialCode, r.materialName, r.specification],
            t,
            dateField,
          ) &&
          (effectiveBomMode === 'all' ||
            (effectiveBomMode === 'first' && r.level === 1) ||
            (effectiveBomMode === 'tracking' && t?.trackingEnabled) ||
            (effectiveBomMode === 'suggested' &&
              r.suggestedTracking &&
              !(t?.trackingEnabled || t?.affectsKit)) ||
            (effectiveBomMode === 'untracked' &&
              !(t?.trackingEnabled || t?.affectsKit)) ||
            (effectiveBomMode === 'abnormal' &&
              t &&
              (t.trackingEnabled || t.affectsKit) &&
              ['pending_reply', 'risk', 'overdue'].includes(t.status)))
        )
      }),
    [
      bom,
      search,
      dateField,
      collapsed,
      bomMap,
      effectiveBomMode,
      trackingByBom,
    ],
  )
  const bomPageStart = useRef<HTMLDivElement>(null)
  const previewPageStart = useRef<HTMLDivElement>(null)
  const validationPageStart = useRef<HTMLDetailsElement>(null)
  const bomPage = usePagination(visibleBom, 100, bomPageStart)
  const previewPage = usePagination(
    preview?.previewRows || emptyBomRows,
    100,
    previewPageStart,
  )
  const validationPage = usePagination(
    preview?.validation || emptyValidation,
    100,
    validationPageStart,
  )
  const actorId = useRef<string | null>(null),
    pending = useRef(false),
    projectId = useRef<string | null>(null)
  const api = useCallback(
    async <T,>(path: string, method = 'GET', data?: unknown): Promise<T> => {
      const headers: Record<string, string> = {}
      if (method !== 'GET') {
        headers['X-NPI-Actor'] = actorId.current || ''
        if (!(data instanceof FormData))
          headers['Content-Type'] = 'application/json'
      }
      const controller =
        data instanceof FormData ? new AbortController() : undefined
      const timer = controller
        ? window.setTimeout(() => controller.abort(), 60_000)
        : undefined
      let response: Response
      try {
        response = await fetch(`/api/v1/npi${path}`, {
          method,
          ...(controller ? { signal: controller.signal } : {}),
          headers,
          body:
            data === undefined
              ? undefined
              : data instanceof FormData
                ? data
                : JSON.stringify(data),
        })
      } catch (error) {
        if (controller?.signal.aborted)
          throw new Error('上传等待超时，请保留当前页面并重试核对结果')
        throw error
      } finally {
        if (timer !== undefined) window.clearTimeout(timer)
      }
      const body = await response.json().catch(() => null)
      if (!response.ok)
        throw Object.assign(
          new Error(
            body?.error ||
              (response.status >= 500
                ? '提交结果待核对，请刷新确认，勿重复提交'
                : '请求失败'),
          ),
          { status: response.status },
        )
      if (!body) throw new Error('未收到有效结果，请刷新核对')
      return body as T
    },
    [],
  )
  const processSummary = project?.processSummary
  const dashboardVersion = useRef(0)
  const [dashboardRevision, setDashboardRevision] = useState(0)
  const invalidateDashboard = useCallback(() => {
    dashboardVersion.current++
    setDashboard(null)
    setDashboardRevision((n) => n + 1)
  }, [])
  const boardVisible = ['dashboard', 'projects', 'bom', 'reports'].includes(
    view,
  )
  const [boardLoading, setBoardLoading] = useState(false)
  const actor = meta?.actor.id
  useEffect(() => {
    if (!actor || !boardVisible || dashboard) return
    const version = ++dashboardVersion.current
    setBoardLoading(true)
    void api<NpiDashboard>('/dashboard')
      .then((data) => {
        if (version === dashboardVersion.current) setDashboard(data)
      })
      .catch((e) => {
        if (version === dashboardVersion.current)
          setError(e instanceof Error ? e.message : '读取项目失败')
      })
      .finally(() => {
        if (version === dashboardVersion.current) setBoardLoading(false)
      })
    return () => {
      dashboardVersion.current++
    }
  }, [api, actor, boardVisible, dashboard, dashboardRevision])
  const refreshProcessCounts = useCallback(() => {
    invalidateDashboard()
    const id = projectId.current
    if (!id) return
    const revision = projectRequest.current
    void api<NpiDashboard>('/dashboard?ids=' + id)
      .then((d) => {
        if (projectRequest.current === revision)
          setProject((p) =>
            p?.id === id
              ? { ...p, processSummary: d.projects[0]?.processSummary }
              : p,
          )
      })
      .catch(() => setError('工艺提醒更新失败，请刷新页面查看最新进度'))
  }, [api, invalidateDashboard])
  const refresh = useCallback(
    async (configurationOnly = false) => {
      const refreshRevision = projectRequest.current
      let currentProjectRead: (() => boolean) | undefined
      setLoading(true)
      setError('')
      try {
        const next = await api<NpiMetadata>('/meta')
        if (actorId.current && actorId.current !== next.actor.id)
          throw new Error('登录账号已改变，请整页刷新并核对未保存内容')
        const firstLoad = !actorId.current
        actorId.current = next.actor.id
        if (firstLoad) {
          const requested = locationModule()
          const allowed = [
            ...navigationFor(next.actor.role),
            ...(next.actor.role === 'admin' ? ['data'] : []),
            ...(['admin', 'technical'].includes(next.actor.role)
              ? ['trash']
              : []),
          ]
          setView(
            requested && allowed.includes(requested)
              ? requested
              : next.actor.role === 'manufacturing'
                ? 'manufacturing'
                : next.actor.role === 'procurement'
                  ? 'procurement'
                  : next.actor.role === 'quality' ||
                      next.actor.role === 'process'
                    ? next.actor.role
                    : 'dashboard',
          )
        }
        setMeta(next)
        const loadProjects = !configurationOnly || next.actor.role !== 'admin'
        if (!firstLoad) invalidateDashboard()
        if (!firstLoad) setWorkbenchRevision((n) => n + 1)
        if (loadProjects && projectId.current) {
          const id = projectId.current,
            revision = projectRequest.current
          currentProjectRead = () =>
            projectId.current === id && projectRequest.current === revision
          const [nextProject, nextReconciliation] = await Promise.all([
            api<ProjectDetail>(`/projects/${id}?view=workspace`),
            readWorkspaceLocation(window.location).tab === 'bom'
              ? api<NpiReconciliation>(`/projects/${id}/bom/reconciliation`)
              : null,
          ])
          if (currentProjectRead()) {
            setProject(nextProject)
            setReconciliation(nextReconciliation)
          }
        }
      } catch (e) {
        if (!currentProjectRead || currentProjectRead())
          setError(e instanceof Error ? e.message : '读取失败')
      } finally {
        if (refreshRevision === projectRequest.current) setLoading(false)
      }
    },
    [api, invalidateDashboard],
  )
  useEffect(() => {
    void refresh()
  }, [refresh])
  const openProject = async (
    id: string,
    itemId?: string,
    initialTab = 'overview',
    _manufacturingAction: null = null,
    updateUrl = true,
    returnTo?: ModuleId,
  ) => {
    const request = ++projectRequest.current
    setBomLoading(null)
    setLoading(true)
    setError('')
    try {
      const p = await api<ProjectDetail>(`/projects/${id}?view=workspace`)
      const bomData =
        initialTab === 'bom'
          ? await Promise.all([
              api<{ rows: Array<BomRow> }>(
                `/projects/${id}/bom/tree?format=compact${p.activeBomImportId ? `&importId=${p.activeBomImportId}` : ''}`,
              ),
              api<NpiReconciliation>(`/projects/${id}/bom/reconciliation`),
            ])
          : null
      if (request !== projectRequest.current) return
      const origin = returnTo || (view === 'project' ? returnView : view)
      setReturnView(origin)
      projectId.current = id
      setProject(p)
      setReconciliation(bomData?.[1] || null)
      setDiff(null)
      setPreview(null)
      setBomConfirmation(false)
      setCompletedImport('')
      setUploadFile(null)
      setBom(bomData?.[0].rows || [])
      setCollapsed(new Set())
      setBomMode('auto')
      setBomVersion(p.activeBomImportId || '')
      const target = p.items.find((i) => i.id === itemId)
      if (!target) setNavigationRevision((n) => n + 1)
      setFocusedItemId(target?.id || null)
      const nextTab = target
        ? target.sourceType === 'WHOLE_MACHINE'
          ? 'manufacturing'
          : 'kit'
        : projectTabs.includes(initialTab as (typeof projectTabs)[number])
          ? initialTab
          : 'overview'
      setTabState(nextTab)
      const url = projectLocation(id, nextTab, origin, target?.id)
      if (
        updateUrl &&
        url !== window.location.pathname + window.location.search
      )
        window.history.pushState(null, '', url)
      lastNavigationUrl.current = url
      if (itemId && !target) setNotice('目标物料已变化，请在项目中核对最新记录')
      setSearch('')
      setView('project')
    } catch (e) {
      if (request === projectRequest.current) {
        setError(e instanceof Error ? e.message : '无法打开项目')
        if (!updateUrl) {
          const fallback = returnTo || 'projects'
          setProject(null)
          projectId.current = null
          setView(fallback)
          const url =
            fallback === 'trash' ? '/npi/trash' : `/npi?view=${fallback}`
          window.history.replaceState(null, '', url)
          lastNavigationUrl.current = url
        }
      }
    } finally {
      if (request === projectRequest.current) setLoading(false)
    }
  }
  useEffect(() => {
    if (!meta || routeInitialized.current) return
    routeInitialized.current = true
    const route = readWorkspaceLocation(window.location)
    if (!route.projectId) return
    if (
      route.view &&
      [
        'manufacturing',
        'purchasing',
        'procurement',
        'quality',
        'process',
      ].includes(route.view) &&
      navigationFor(meta.actor.role).includes(route.view)
    ) {
      setWorkbenchProjectId(route.projectId)
      return
    }
    if (meta.actor.role === 'process') {
      const id = route.tab === 'process' ? route.projectId : null
      const url = '/npi?view=process' + (id ? '&project=' + id : '')
      setView('process')
      setWorkbenchProjectId(id)
      window.history.replaceState(null, '', url)
      lastNavigationUrl.current = url
      return
    }
    if (meta.actor.role === 'quality') {
      window.history.replaceState(null, '', '/npi?view=quality')
      lastNavigationUrl.current = '/npi?view=quality'
      return
    }
    if (meta.actor.role === 'procurement') {
      window.history.replaceState(null, '', '/npi?view=procurement')
      lastNavigationUrl.current = '/npi?view=procurement'
      setError('采购岗位请从采购任务处理分配的部件，不能打开项目全量资料。')
      return
    }
    const allowed = [
      ...navigationFor(meta.actor.role),
      ...(meta.actor.role === 'admin' ? ['data' as const] : []),
      ...(['admin', 'technical'].includes(meta.actor.role)
        ? ['trash' as const]
        : []),
    ]
    void openProject(
      route.projectId,
      route.itemId,
      route.tab,
      null,
      false,
      route.view && allowed.includes(route.view) ? route.view : 'projects',
    )
  }, [meta, openProject])
  const openModal = (m: Modal) => {
    setModalError('')
    setModal(m)
  }
  const people = (roles?: Array<string>) =>
    (meta?.users ?? [])
      .filter(
        (u) =>
          !roles ||
          roles.includes(u.role || '') ||
          (u.id === meta?.actor.id && meta.actor.role === 'admin'),
      )
      .map((u) => ({
        value: u.id,
        label: `${u.name || u.email} · ${roleNames[u.role || ''] || '管理员'}${u.departmentName ? ' · ' + u.departmentName + '协作' : ''}`,
      }))
  const selectOwner = (
    key = 'ownerId',
    label = '回复责任人',
    roles?: Array<string>,
    value?: string,
  ): Field => ({
    key,
    label,
    type: 'select',
    options:
      key === 'manufacturingOwnerId'
        ? (meta?.users ?? []).filter(isManufacturingOwner).map((u) => ({
            value: u.id,
            label: `${u.name || u.email} · ${u.departmentName || '生产／制造'}`,
          }))
        : people(roles),
    value,
    required: true,
  })
  const showCreate = () =>
    openModal({
      title: '新建新品项目',
      help:
        '选择电机类型，填写型号和订单台数。' +
        manufacturingOwnerHint +
        ((meta?.users ?? []).some(isManufacturingOwner)
          ? ''
          : ' 当前无可选人员，请先在账号与部门中开通生产／制造岗位账号。'),
      path: '/projects',
      fields: [
        {
          key: 'motorType',
          label: '电机类型',
          type: 'select',
          required: true,
          options: meta?.motorTypes
            .filter((t) => t.enabled)
            .map((t) => ({ value: t.name, label: t.name })),
        },
        {
          key: 'orderQuantity',
          label: '订单台数',
          type: 'number',
          value: '1',
          required: true,
          min: 1,
          max: 999999,
          step: 1,
        },
        { key: 'motorModel', label: '电机型号', required: true },
        { key: 'code', label: '项目编号 / 订单编号（留空自动生成）' },
        selectOwner(
          'technicalOwnerId',
          '技术负责人',
          ['technical'],
          meta?.actor.role === 'technical' ? meta.actor.id : undefined,
        ),
        selectOwner('manufacturingOwnerId', '制造负责人', ['manufacturing']),
        {
          key: 'requiredKitDate',
          label: '要求齐套日期',
          type: 'date',
          required: true,
        },
        {
          key: 'prototypeRequiredDate',
          label: '样机要求日期',
          type: 'date',
          required: true,
        },
        ...profileFields.map((field) => ({
          key: field.key,
          label: field.label,
          type: field.kind === 'textarea' ? 'textarea' : 'text',
          maxLength: field.max,
          inputMode:
            field.kind === 'decimal'
              ? ('decimal' as const)
              : field.kind === 'integer'
                ? ('numeric' as const)
                : ('text' as const),
        })),
      ],
    })
  const showExternal = () => setExternalOpen(true)
  const showPromise = (item: NpiTracking) =>
    meta?.actor.role === 'procurement'
      ? setProcurementReply({ item, complete: false })
      : openModal({
          title: item.currentCommittedDate ? '修改承诺日期' : '回复承诺日期',
          help: `${trackingIdentity(item)} · 要求 ${item.requiredDate} · 首次承诺 ${item.firstCommittedDate || '尚未回复'}`,
          path: `/tracking/${item.id}/promise`,
          fixed: { expectedVersion: item.version },
          fields: [
            {
              key: 'committedDate',
              label: '当前承诺日期',
              type: 'date',
              value: item.currentCommittedDate || item.requiredDate,
              required: true,
            },
            {
              key: 'reason',
              label: item.currentCommittedDate
                ? '变更原因（必填）'
                : '回复说明',
              type: 'textarea',
              required: !!item.currentCommittedDate,
            },
            { key: 'supplier', label: '供应商', value: item.supplier },
            {
              key: 'remark',
              label: '备注',
              value: item.remark,
              type: 'textarea',
            },
          ],
        })
  const showComplete = (item: NpiTracking) =>
    meta?.actor.role === 'procurement'
      ? setProcurementReply({ item, complete: true })
      : openModal({
          title: item.trackingType === 'purchase' ? '确认到货' : '确认完成',
          help: trackingIdentity(item),
          path: `/tracking/${item.id}/complete`,
          fixed: { expectedVersion: item.version },
          fields: [
            {
              key: 'actualCompleteDate',
              label: '实际完成日期',
              type: 'date',
              value: businessToday(),
              required: true,
            },
            {
              key: 'remark',
              label: '验收或完成说明',
              type: 'textarea',
              value: item.remark,
            },
          ],
        })
  const showPlanAdjustment = (item: NpiTracking) =>
    openModal({
      title: '调整物料计划',
      help: `${trackingIdentity(item)} · 历史承诺保持不变；交接后待办和资料访问转交新责任人。`,
      path: `/tracking/${item.id}/plan`,
      method: 'PATCH',
      fixed: { expectedVersion: item.version },
      fields: [
        ...(item.sourceType === 'MANUFACTURING'
          ? []
          : [
              selectOwner(
                'ownerId',
                '回复责任人',
                item.trackingType === 'purchase'
                  ? ['procurement']
                  : ['technical', 'manufacturing'],
                item.ownerId,
              ),
            ]),
        {
          key: 'requiredDate',
          label: '调整后的要求日期',
          type: 'date',
          value: item.requiredDate,
          required: true,
        },
        { key: 'reason', label: '调整原因', type: 'textarea', required: true },
      ],
    })
  const showCompletionCorrection = (item: NpiTracking) =>
    openModal({
      title: '更正实际完成日期',
      help: `${trackingIdentity(item)} · 原日期 ${item.actualCompleteDate}。更正保留原始记录，不撤销完成状态。`,
      path: `/tracking/${item.id}/completion-correction`,
      fixed: { expectedVersion: item.version },
      fields: [
        {
          key: 'actualCompleteDate',
          label: '更正后的实际完成日期',
          type: 'date',
          value: item.actualCompleteDate || '',
          required: true,
        },
        { key: 'reason', label: '更正原因', type: 'textarea', required: true },
      ],
    })
  const showBomAssignment = (
    id: string,
    items: { id: string; expectedVersion: number }[],
    defaultOwnerId?: string,
  ) =>
    openModal({
      title: '批量分配零部件任务',
      help: `已选${items.length}项。可转交生产或采购；要求日期留空则保留每项原日期。`,
      path: `/projects/${id}/bom/assign`,
      fixed: { items },
      fields: [
        selectOwner(
          'ownerId',
          '回复责任人',
          ['manufacturing', 'procurement'],
          defaultOwnerId,
        ),
        { key: 'requiredDate', label: '统一要求日期（可留空）', type: 'date' },
        { key: 'reason', label: '分配原因', type: 'textarea', required: true },
      ],
    })
  const [selectedBom, setSelectedBom] = useState<string[]>([])
  const [bomFocus, setBomFocus] = useState(false)
  const [bomDetailRow, setBomDetailRow] = useState<BomRow | null>(null)
  useEffect(() => {
    setBomDetailRow(null)
    setBomFocus(false)
  }, [project?.id, bomVersion, tab])
  useEffect(() => setSelectedBom([]), [bomVersion, project?.id])
  const [revisionRow, setRevisionRow] = useState<BomRow | null>(null)
  const showTracking = (row: BomRow, purchase = false) => {
    if (!project) return
    const existing = project.items.find((i) => i.bomItemId === row.id)
    openModal({
      title: purchase ? '转交采购任务' : '分配零部件任务',
      help: `${row.materialCode} · ${row.materialName}。所有零部件均需回复完成时间；调整责任人与要求日期时保留已有承诺和历史。`,
      path: `/bom-items/${row.id}/tracking`,
      method: 'PATCH',
      fixed: { expectedVersion: existing?.version ?? 0 },
      fields: [
        selectOwner(
          'ownerId',
          '回复责任人',
          purchase
            ? ['procurement']
            : ['procurement', 'manufacturing', 'technical'],
          (!purchase && existing?.ownerId) ||
            (purchase
              ? meta?.recentProcurementOwnerId || ''
              : project.manufacturingOwnerId),
        ),
        {
          key: 'requiredDate',
          label: '要求日期',
          type: 'date',
          value: existing?.requiredDate || project.requiredKitDate,
          required: true,
        },
        {
          key: 'reason',
          label: '调整原因',
          required: !!existing,
          type: 'textarea',
        },
      ],
    })
  }
  const showReconciliation = (
    row: NpiReconciliation['items'][number],
    action: 'migrate' | 'retire',
  ) => {
    if (!project || !reconciliation) return
    openModal({
      title: action === 'migrate' ? '关联新版BOM物料' : '归档旧版零部件任务',
      help:
        action === 'migrate'
          ? '核对位置、数量和规格。关联后保留原责任人、要求日期及全部承诺，采用新版物料信息。数量变化后请责任人再次核对承诺。'
          : '停止后不再参与待回复、风险统计和齐套预测。原物料、承诺与本次复核原因继续保留。',
      path: `/projects/${project.id}/bom/reconciliation`,
      fixed: {
        action,
        trackingItemId: row.item.id,
        expectedVersion: row.item.version,
        expectedProjectVersion: reconciliation.projectVersion,
        activeImportId: reconciliation.activeImportId,
      },
      fields: [
        ...(action === 'migrate'
          ? [
              {
                key: 'targetBomItemId',
                label: '新版位置 / 数量 / 规格',
                type: 'select',
                required: true,
                value: row.suggestedId || '',
                options: [
                  { value: '', label: '请选择已核对的位置' },
                  ...row.candidates
                    .filter((c) => !c.occupied)
                    .map((c) => ({
                      value: c.id,
                      label: `${c.path} · ${c.qty} ${c.unit} · ${c.specification || '无规格'}`,
                    })),
                ],
              },
            ]
          : []),
        {
          key: 'reason',
          label: '换版复核原因',
          type: 'textarea',
          required: true,
        },
      ],
    })
  }
  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    if (!modal || pending.current) return
    pending.current = true
    setBusy(true)
    setModalError('')
    const fd = new FormData(e.currentTarget)
    let data: Record<string, unknown> = { ...modal.fixed }
    for (const f of modal.fields)
      data[f.key] = f.type === 'checkbox' ? fd.has(f.key) : fd.get(f.key)
    try {
      if (modal.transform) data = modal.transform(data)
      await api(modal.path, modal.method || 'POST', data)
      if (modal.path.endsWith('/trash')) {
        setModal(null)
        navigate('projects')
        await refresh()
        setNotice('项目已移入回收站，可恢复')
        return
      }
      setNotice('已保存')
      await refresh(modal.path === '/roles')
      setModal(null)
    } catch (submitError) {
      setModalError(
        submitError instanceof Error
          ? submitError.message
          : '提交失败，填写内容已保留',
      )
    } finally {
      pending.current = false
      setBusy(false)
    }
  }
  const projectScope = (id: string) => {
    const revision = projectRequest.current
    return () => projectId.current === id && projectRequest.current === revision
  }
  const loadBom = async (id: string) => {
    if (!project) return
    const inProject = projectScope(project.id),
      request = ++bomRequest.current
    const current = () => inProject() && request === bomRequest.current
    setError('')
    setBomLoading(id)
    setDiff(null)
    try {
      const [result, review] = await Promise.all([
        id && id === bomVersion && bom.length
          ? Promise.resolve({ rows: bom })
          : api<{ rows: Array<BomRow> }>(
              `/projects/${project.id}/bom/tree?format=compact${id ? `&importId=${id}` : ''}`,
            ),
        api<NpiReconciliation>(`/projects/${project.id}/bom/reconciliation`),
      ])
      if (!current()) return
      setReconciliation(review)
      setBom(result.rows)
      setCollapsed(new Set())
      setBomVersion(id)
    } catch (e) {
      if (current()) setError(String(e))
    } finally {
      if (current()) setBomLoading(null)
    }
  }
  const parseUpload = async () => {
    if (!project || !uploadFile || pending.current) return
    const current = projectScope(project.id)
    pending.current = true
    setBusy(true)
    setError('')
    setPreview(null)
    setBomConfirmation(false)
    setCompletedImport('')
    try {
      const form = new FormData()
      form.set('file', uploadFile)
      if (templateId) form.set('templateId', templateId)
      const result = await api<NonNullable<typeof preview>>(
        `/projects/${project.id}/bom/import-preview`,
        'POST',
        form,
      )
      if (current()) setPreview(result)
    } catch (e) {
      if (current()) setError(String(e))
    } finally {
      pending.current = false
      setBusy(false)
    }
  }
  const confirmPreviewMother = async (input: MotherInput) => {
    if (!project || !preview || pending.current)
      throw new Error('请等待当前操作完成')
    const current = projectScope(project.id)
    pending.current = true
    setBusy(true)
    try {
      let result: NonNullable<typeof preview>
      if (preview.draftId) {
        result = await api(
          `/projects/${project.id}/bom/drafts/${preview.draftId}/resume`,
          'POST',
          { templateId: preview.templateId, motherConfirmation: input },
        )
      } else {
        if (!uploadFile) throw new Error('请重新选择原始Excel文件')
        const form = new FormData()
        form.set('file', uploadFile)
        form.set('templateId', preview.templateId)
        form.set('motherConfirmation', JSON.stringify(input))
        result = await api(
          `/projects/${project.id}/bom/import-preview`,
          'POST',
          form,
        )
      }
      if (current()) {
        setPreview(result)
        setBomConfirmation(false)
      }
    } finally {
      pending.current = false
      setBusy(false)
    }
  }
  const saveDraft = async () => {
    if (!project || !preview?.previewToken || pending.current) return
    const current = projectScope(project.id)
    pending.current = true
    setBusy(true)
    setError('')
    try {
      await api(`/projects/${project.id}/bom/drafts`, 'POST', {
        previewToken: preview.previewToken,
      })
      setNotice(
        `「${projectTitle(project)}」BOM草稿已保存，可从“我的BOM草稿”恢复；尚未生成正式版本`,
      )
      if (current()) {
        setPreview(null)
        setUploadFile(null)
        setBomConfirmation(false)
        setDraftRevision((n) => n + 1)
      }
    } catch (e) {
      setError(`「${projectTitle(project)}」草稿保存未完成：${String(e)}`)
    } finally {
      pending.current = false
      setBusy(false)
    }
  }
  const draftAction = async (draft: BomDraft, action: 'resume' | 'discard') => {
    if (!project || pending.current) return
    const current = projectScope(project.id)
    pending.current = true
    setBusy(true)
    setError('')
    try {
      const result = await api<NonNullable<typeof preview>>(
        `/projects/${project.id}/bom/drafts/${draft.id}/${action}`,
        'POST',
        action === 'resume' ? { templateId: templateId || undefined } : {},
      )
      if (action === 'discard')
        setNotice(`「${projectTitle(project)}」草稿已移除`)
      if (!current()) return
      if (action === 'resume') {
        setPreview(result)
        setUploadFile(null)
        setBomConfirmation(false)
        setCompletedImport('')
        setNotice(
          '已从原始Excel重新解析草稿，请核对当前模板和校验结果后确认导入',
        )
      } else if (preview?.draftId === draft.id) {
        setPreview(null)
        setBomConfirmation(false)
      }
      setDraftRevision((n) => n + 1)
    } catch (e) {
      if (current() || action === 'discard')
        setError(`「${projectTitle(project)}」草稿操作未完成：${String(e)}`)
    } finally {
      pending.current = false
      setBusy(false)
    }
  }
  const importPreview = async () => {
    if (!project || !preview?.previewToken || pending.current) return
    const current = projectScope(project.id)
    pending.current = true
    setBusy(true)
    setError('')
    let imported = false
    try {
      const result = await api<{ importId: string }>(
        `/projects/${project.id}/bom/import`,
        'POST',
        { previewToken: preview.previewToken, activate: true },
      )
      imported = true
      setNotice(
        `「${projectTitle(project)}」BOM新版本已保存，旧版及原有承诺继续保留`,
      )
      if (current()) {
        setPreview(null)
        setUploadFile(null)
      }
      await refresh()
      if (!current()) return
      await loadBom(result.importId)
      if (!current()) return
      setCompletedImport(result.importId)
      setDraftRevision((n) => n + 1)
      setBomConfirmation(false)
    } catch (e) {
      setError(
        `「${projectTitle(project)}」${imported ? 'BOM已保存，但页面读取失败，请刷新核对' : '导入结果待核对，请刷新项目确认'}：${String(e)}`,
      )
    } finally {
      pending.current = false
      setBusy(false)
    }
  }
  const showTemplate = (template?: TemplateDraft) =>
    setTemplateEditor(
      template || {
        config: {
          ...defaultTemplate,
          id: `erp-${createRequestId()}`,
          name: '新ERP模板',
        },
        version: 0,
        enabled: true,
      },
    )
  const canManage =
    meta?.actor.role === 'admin' ||
    (!!project &&
      (ownsWork(meta?.actor, project.technicalOwnerId) ||
        ownsWork(meta?.actor, project.manufacturingOwnerId)) &&
      ['technical', 'manufacturing'].includes(meta?.actor.role || ''))
  const canAdjustPlan = canManage || meta?.actor.role === 'supervisor'
  const canReply = (i: NpiTracking) =>
    i.currentNpiStage !== 'completed' &&
    i.bomReference?.current !== false &&
    (i.trackingEnabled || i.affectsKit) &&
    !i.actualCompleteDate &&
    project?.currentNpiStage !== 'completed' &&
    (meta?.actor.role === 'admin' ||
      (ownsWork(meta?.actor, i.ownerId) &&
        (i.trackingType === 'purchase'
          ? meta?.actor.role === 'procurement'
          : ['technical', 'manufacturing'].includes(meta?.actor.role || ''))))
  const showDeliveryBatch = (
    projectId: string,
    request: DeliveryBatchRequest,
  ) => setQuickReply({ projectId, ...request, scopeLabel: '交付任务' })
  const trackingTable = (
    items: Array<NpiTracking>,
    selection?: DeliverySelection,
  ) => (
    <div className="npi-table-scroll npi-delivery-grid">
      <table
        className={`npi-table npi-tracking-table npi-delivery-dense${selection ? ' npi-delivery-selectable' : ''}`}
        aria-label="任务物料明细"
      >
        <thead>
          <tr>
            {selection && (
              <th className="npi-delivery-select-col">
                <input
                  type="checkbox"
                  aria-label="选择本页可回复交付任务"
                  checked={selection.all}
                  disabled={!items.some(selection.canSelect)}
                  ref={(node) => {
                    if (node) node.indeterminate = selection.some
                  }}
                  onChange={selection.toggleAll}
                />
              </th>
            )}
            <th className="npi-delivery-name-col">任务 / 物料</th>
            <th className="npi-delivery-code-col">物料编码</th>
            <th className="npi-delivery-quantity-col">数量</th>
            <th>责任人</th>
            <th>要求日期</th>
            <th>预计完成</th>
            <th>实际完成</th>
            <th className="npi-delivery-status-col">状态</th>
            <th>操作</th>
          </tr>
        </thead>
        <tbody>
          {items.map((i) => (
            <tr
              key={i.id}
              data-npi-item={i.id}
              className={[
                focusedItemId === i.id ? 'npi-focused-item' : '',
                selection?.selected.has(i.id) ? 'is-selected' : '',
              ]
                .filter(Boolean)
                .join(' ')}
            >
              {selection && (
                <td className="npi-delivery-select-col" data-label="选择">
                  <input
                    type="checkbox"
                    aria-label={`选择${trackingIdentity(i)}交付任务`}
                    checked={selection.selected.has(i.id)}
                    disabled={!selection.canSelect(i)}
                    onChange={(event) =>
                      selection.toggle(
                        i.id,
                        event.target.checked,
                        Boolean((event.nativeEvent as MouseEvent).shiftKey),
                      )
                    }
                  />
                </td>
              )}
              <td data-label="任务 / 物料" className="npi-delivery-name-col">
                <div className="npi-delivery-name">
                  <button
                    className="npi-bom-name-link"
                    onClick={() => setTaskDetails(i)}
                    aria-label={`查看${i.name}任务详情`}
                    title={`${i.name} · ${i.specification}`}
                  >
                    {i.name}
                  </button>
                  <span className="npi-delivery-source">
                    {sourceNames[i.sourceType]}
                  </span>
                </div>
              </td>
              <td data-label="物料编码" title={trackingMaterialCode(i)}>
                {trackingMaterialCode(i) ||
                  (i.sourceType === 'WHOLE_MACHINE' ? '未填写电机编码' : '—')}
              </td>
              <td
                data-label="数量"
                title={
                  i.sourceType === 'ERP_BOM' ? 'BOM单台基本用量' : '任务数量'
                }
              >
                {i.qty.replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '')} {i.unit}
              </td>
              <td data-label="责任人" title={i.ownerName}>
                {i.ownerName || '—'}
              </td>
              <td data-label="要求日期">
                <DateText value={i.requiredDate} />
              </td>
              <td
                data-label="预计完成"
                title={`首次承诺 ${i.firstCommittedDate || '未回复'} · 改期 ${i.changeCount || 0} 次`}
              >
                <DateText value={i.currentCommittedDate} />
              </td>
              <td data-label="实际完成">
                <DateText value={i.actualCompleteDate} />
              </td>
              <td data-label="状态">
                {i.bomReference?.current === false && !i.actualCompleteDate ? (
                  <span className="npi-bom-status risk">待BOM复核</span>
                ) : (
                  <Badge status={i.status} />
                )}
              </td>
              <td data-label="操作">
                <div className="npi-row-actions">
                  {canReply(i) ? (
                    <>
                      <button onClick={() => showPromise(i)}>
                        {i.currentCommittedDate ? '改期' : '回复'}
                      </button>
                      <button onClick={() => showComplete(i)}>
                        {i.trackingType === 'purchase' ? '到货' : '完成'}
                      </button>
                    </>
                  ) : (
                    <button onClick={() => setTaskDetails(i)}>详情</button>
                  )}
                </div>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {!items.length && (
        <Empty
          title="当前没有符合条件的事项"
          detail="添加零件或工装，或调整筛选。"
        />
      )}
    </div>
  )
  function changeProjectTab(
    next: string,
    itemId: string | null = null,
    updateUrl = true,
    currentBom = false,
  ) {
    if (!project) return
    const target = projectTabs.includes(next as (typeof projectTabs)[number])
      ? next
      : 'overview'
    setTabState(target)
    setFocusedItemId(itemId)
    const url = projectLocation(project.id, target, returnView, itemId)
    if (updateUrl && url !== window.location.pathname + window.location.search)
      window.history.pushState(null, '', url)
    lastNavigationUrl.current = url
    if (target === 'bom')
      void loadBom(
        (currentBom
          ? project.activeBomImportId
          : bomVersion || project.activeBomImportId) || '',
      )
  }
  const navigate = useCallback((next: ModuleId, updateUrl = true) => {
    projectRequest.current++
    setBomLoading(null)
    setLoading(false)
    setHistoryItem(null)
    setFileItem(null)
    setTaskDetails(null)
    setWorkbenchProjectId(null)
    setNavigationBlocked(false)
    setNavigationRevision((n) => n + 1)
    setView(next)
    setFocusedItemId(null)
    setSearch('')
    setProject(null)
    projectId.current = null
    setError('')
    if (updateUrl)
      window.history.pushState(
        null,
        '',
        next === 'trash' ? '/npi/trash' : `/npi?view=${next}`,
      )
    lastNavigationUrl.current =
      window.location.pathname + window.location.search
  }, [])
  useEffect(() => {
    const restoreNavigation = () => {
      if (
        quickReply ||
        modal ||
        externalOpen ||
        templateEditor ||
        procurementReply ||
        revisionRow ||
        document.querySelector('[role="dialog"][data-state="open"]') ||
        fileOperation.isBusy()
      ) {
        window.history.pushState(null, '', lastNavigationUrl.current)
        setNavigationBlocked(true)
        return
      }
      setNavigationBlocked(false)
      const route = readWorkspaceLocation(window.location)
      const allowed = meta
        ? [
            ...navigationFor(meta.actor.role),
            ...(['admin', 'technical'].includes(meta.actor.role)
              ? ['trash' as const]
              : []),
          ]
        : []
      const requested = route.view || 'dashboard'
      const destination = allowed.includes(requested)
        ? requested
        : meta?.actor.role === 'procurement'
          ? 'procurement'
          : meta?.actor.role === 'quality' || meta?.actor.role === 'process'
            ? meta.actor.role
            : 'dashboard'
      if (
        route.projectId &&
        [
          'manufacturing',
          'purchasing',
          'procurement',
          'quality',
          'process',
        ].includes(destination)
      ) {
        navigate(destination, false)
        setWorkbenchProjectId(route.projectId)
      } else if (
        meta &&
        !['procurement', 'quality', 'process'].includes(meta.actor.role) &&
        route.projectId
      ) {
        if (project?.id === route.projectId) {
          projectRequest.current++
          setLoading(false)
          setBomLoading(null)
          setReturnView(destination)
          changeProjectTab(route.tab, route.itemId || null, false)
          lastNavigationUrl.current =
            window.location.pathname + window.location.search
        } else
          void openProject(
            route.projectId,
            route.itemId,
            route.tab,
            null,
            false,
            destination,
          )
      } else navigate(destination, false)
    }
    window.addEventListener('popstate', restoreNavigation)
    return () => window.removeEventListener('popstate', restoreNavigation)
  }, [
    meta,
    navigate,
    openProject,
    project,
    quickReply,
    modal,
    externalOpen,
    templateEditor,
    procurementReply,
    revisionRow,
    fileOperation,
  ])
  const advanceProject = () => {
    if (!project) return
    const next = stages[stages.indexOf(project.currentNpiStage) + 1]
    if (!next) return
    openModal({
      submitLabel: '确认推进',
      title: `推进至${stageNames[next!]}`,
      help:
        next === 'completed' &&
        project.items.some(
          (i) =>
            (i.affectsKit || i.sourceType === 'WHOLE_MACHINE') &&
            !i.actualCompleteDate,
        )
          ? `以下项目尚未完成，请先确认：${project.items
              .filter(
                (i) =>
                  (i.affectsKit || i.sourceType === 'WHOLE_MACHINE') &&
                  !i.actualCompleteDate,
              )
              .map((i) => i.name)
              .join('、')}`
          : next === 'completed'
            ? `结项后项目只读。未关闭问题 ${project.openIssueCount} 项；待复核分配 ${project.untrackedBomCount} 项。规定的零部件、工装和整机须完成，请核对资料与验收结果。`
            : '请按实际进展确认推进。过程记录及历史结论不影响推进，系统保留本次操作人和时间。',
      path: `/projects/${project.id}/stage`,
      method: 'PATCH',
      fixed: {
        expectedVersion: project.version,
        currentNpiStage: next,
      },
      fields:
        next === 'manufacturing'
          ? [
              {
                key: 'drawingCompleteDate',
                label: '图纸实际完成日期',
                type: 'date',
                value: businessToday(),
                required: true,
              },
            ]
          : [],
    })
  }
  return (
    <div className="npi-app">
      {navigationBlocked && (
        <div className="npi-navigation-notice" role="alert">
          <span>请先保存或关闭当前窗口，再切换页面。填写内容已保留。</span>
          <button onClick={() => setNavigationBlocked(false)}>知道了</button>
        </div>
      )}
      <aside className="npi-sidebar">
        <a href="/npi" className="npi-brand">
          <span>
            <Boxes size={26} />
          </span>
          <div>
            新品协同<small>新品开发管理</small>
          </div>
        </a>
        <div className="npi-nav-label">NPI 工作空间</div>
        <nav aria-label="主导航">
          {(meta ? navigationFor(meta.actor.role) : []).map((id) => {
            const Icon = moduleIcons[id]
            const active =
              (view === 'project'
                ? returnView
                : view === 'data'
                  ? 'settings'
                  : view) === id
            return (
              <button
                key={id}
                className={active ? 'active' : ''}
                aria-current={active ? 'page' : undefined}
                onClick={() => navigate(id)}
              >
                <Icon size={19} />
                {moduleInfo[id].label}
              </button>
            )
          })}
          {meta && ['admin', 'technical'].includes(meta.actor.role) && (
            <button
              className={`npi-trash-nav ${view === 'trash' ? 'active' : ''}`}
              aria-current={view === 'trash' ? 'page' : undefined}
              onClick={() => navigate('trash')}
            >
              <Trash2 size={19} />
              项目回收站
            </button>
          )}
        </nav>
        <div className="npi-sidebar-bottom">
          <span>制造统筹 · 承诺可追溯</span>
          <a href="/account">
            账号与安全 <ChevronRight size={15} />
          </a>
          <div className="npi-person">
            <span>{meta?.actor.name.slice(0, 1) || '新'}</span>
            <div>
              {meta?.actor.name || '正在连接'}
              <small>
                {roleNames[meta?.actor.role || '']}
                {meta?.actor.departmentName
                  ? ` · ${meta.actor.departmentName}`
                  : ''}
              </small>
            </div>
          </div>
        </div>
      </aside>
      <main className="npi-main">
        <header className="npi-topbar">
          <span className="npi-breadcrumb">
            <span className="npi-breadcrumb-root">工作空间</span>
            <ChevronRight className="npi-breadcrumb-root" size={14} />
            {view === 'project' ? (
              <>
                <span className="npi-breadcrumb-module">
                  {moduleInfo[returnView].label}
                </span>
                <ChevronRight size={14} />
                <span className="npi-breadcrumb-current" title={project?.name}>
                  {project?.name}
                </span>
              </>
            ) : (
              <span className="npi-breadcrumb-current">
                {moduleInfo[view].label}
              </span>
            )}
          </span>
          <a className="account-shortcut" href="/account">
            我的账号
          </a>
          <button
            className="npi-button secondary"
            disabled={loading}
            onClick={() => {
              if (view === 'trash') setTrashRevision((n) => n + 1)
              void refresh(view === 'settings' || view === 'data')
            }}
          >
            <RefreshCw size={16} className={loading ? 'npi-spin' : ''} />
            刷新
          </button>
        </header>
        <div
          className={`npi-content ${['dashboard', 'projects', 'reports'].includes(view) ? 'pm-content' : ''} ${view === 'project' && tab === 'bom' ? 'npi-bom-layout' : ''} ${view === 'project' && tab === 'bom' && bomFocus ? 'npi-bom-focus' : ''}`}
        >
          {error && (
            <div role="alert" className="npi-message error">
              <AlertTriangle size={18} />
              {error}
              <a href="/login?redirect=%2Fnpi">重新登录</a>
            </div>
          )}
          {notice && (
            <div role="status" className="npi-message success">
              <CheckCircle2 size={18} />
              {notice}
              <button onClick={() => setNotice('')}>关闭</button>
            </div>
          )}
          {!meta && (
            <Empty
              title={loading ? '正在读取新品工作空间…' : '暂时无法读取工作空间'}
              detail="请使用管理员已分配NPI岗位的账号登录。"
            />
          )}
          {meta &&
            view !== 'project' &&
            view !== 'settings' &&
            view !== 'data' &&
            view !== 'trash' &&
            !(
              workbenchProjectId &&
              [
                'manufacturing',
                'purchasing',
                'procurement',
                'process',
              ].includes(view)
            ) && (
              <div className="npi-heading">
                <div>
                  <div className="npi-eyebrow">NEW PRODUCT INTRODUCTION</div>
                  <h1>{moduleInfo[view].title}</h1>
                  <p>{moduleInfo[view].description}</p>
                </div>
                {['admin', 'technical'].includes(meta.actor.role) &&
                  ['dashboard', 'projects', 'bom'].includes(view) && (
                    <div className="npi-actions">
                      <button className="npi-button" onClick={showCreate}>
                        <Plus size={18} />
                        新建新品
                      </button>
                    </div>
                  )}
              </div>
            )}
          {meta &&
            !dashboard &&
            ![
              'project',
              'data',
              'settings',
              'procurement',
              'process',
              'quality',
              'trash',
              'guides',
            ].includes(view) &&
            (loading || (boardLoading && boardVisible)) && (
              <p role="status" className="npi-module-empty">
                正在读取业务数据…
              </p>
            )}
          {meta && view === 'process' && (
            <NpiProcessWorkbench
              api={api}
              projectId={workbenchProjectId}
              revision={workbenchRevision}
              onChanged={
                meta.actor.role === 'admin' ? refreshProcessCounts : undefined
              }
              onSelect={(id) => {
                setWorkbenchProjectId(id)
                const url = `/npi?view=process${id ? `&project=${id}` : ''}`
                window.history.pushState(null, '', url)
                lastNavigationUrl.current = url
              }}
            />
          )}
          {meta && view === 'quality' && (
            <NpiQualityWorkbench
              api={api}
              projectId={workbenchProjectId}
              revision={workbenchRevision}
              onSelect={(id) => {
                setWorkbenchProjectId(id)
                const url = `/npi?view=quality${id ? `&project=${id}` : ''}`
                window.history.pushState(null, '', url)
                lastNavigationUrl.current = url
              }}
            />
          )}
          {meta && view === 'guides' && (
            <NpiGuides api={api} role={meta.actor.role} />
          )}
          {meta && view === 'dashboard' && dashboard && (
            <NpiProjectDashboard
              filters={boardFilters}
              key={view}
              dashboard={dashboard}
              actor={meta.actor}
              view={view}
              people={projectPeople}
              onOpen={(id, itemId, startTab) =>
                void openProject(id, itemId, startTab)
              }
              onCreate={showCreate}
            />
          )}
          {meta &&
            view === 'trash' &&
            ['admin', 'technical'].includes(meta.actor.role) && (
              <NpiProjectTrash
                api={api}
                role={meta.actor.role}
                revision={trashRevision}
                onChanged={() => refresh()}
                onBack={() => navigate('projects')}
                onOpen={(id) => void openProject(id)}
              />
            )}
          {meta && dashboard && (view === 'projects' || view === 'bom') && (
            <NpiProjectLibrary
              filters={directoryFilters}
              key={view}
              dashboard={dashboard}
              mode={view}
              people={projectPeople}
              onOpen={(id, nextTab, itemId) =>
                void openProject(id, itemId, nextTab)
              }
            />
          )}
          {meta &&
            ['manufacturing', 'purchasing', 'procurement'].includes(view) && (
              <NpiProjectWorkbench
                key={view}
                api={api}
                meta={meta}
                kind={
                  view === 'manufacturing' ? 'manufacturing' : 'procurement'
                }
                projectId={workbenchProjectId}
                revision={workbenchRevision}
                onSelect={(id) => {
                  setWorkbenchProjectId(id)
                  const url = `/npi?view=${view}${id ? `&project=${id}&tab=bom` : ''}`
                  window.history.pushState(null, '', url)
                  lastNavigationUrl.current = url
                }}
                onOpenProject={(id) =>
                  void openProject(id, undefined, 'bom', null, true, 'projects')
                }
                onAssign={(id, items) =>
                  showBomAssignment(
                    id,
                    items.map((i) => ({
                      id: i.bomItemId!,
                      expectedVersion: i.version,
                    })),
                    items[0]?.ownerId,
                  )
                }
                onQuick={(id, itemIds) =>
                  setQuickReply({
                    kind:
                      view === 'manufacturing'
                        ? 'manufacturing'
                        : 'procurement',
                    projectId: id,
                    itemIds,
                  })
                }
                onReply={showPromise}
                onBatch={showDeliveryBatch}
                onComplete={showComplete}
                onDetails={setTaskDetails}
                canReply={canReply}
                renderTable={trackingTable}
              />
            )}
          {meta && dashboard && view === 'reports' && (
            <NpiReports
              people={projectPeople}
              dashboard={dashboard}
              onOpen={(id, nextTab, itemId) =>
                void openProject(id, itemId, nextTab)
              }
            />
          )}
          {view === 'procurement' && meta && workbenchProjectId && (
            <NpiIssues
              key={workbenchProjectId}
              api={api}
              meta={meta}
              scopeProjectId={workbenchProjectId}
              onChanged={refresh}
            />
          )}
          {view === 'project' && project && (
            <>
              <button className="npi-back" onClick={() => navigate(returnView)}>
                <ArrowLeft size={16} />
                返回{moduleInfo[returnView].label}
              </button>
              <div className="npi-project-summary">
                <div className="npi-heading">
                  <div>
                    <div className="npi-eyebrow">{project.code}</div>
                    <h1>
                      {projectTitle(project)}{' '}
                      <Badge status={project.riskStatus} />
                    </h1>
                    <p>
                      订单{' '}
                      {project.profile.orderQuantity
                        ? `${project.profile.orderQuantity} 台`
                        : '台数未填写'}{' '}
                      · 样机要求 {project.prototypeRequiredDate}
                    </p>
                    {meta?.actor.role === 'supervisor' &&
                      project.currentNpiStage !== 'completed' && (
                        <p className="npi-muted">
                          主管可调整项目及物料计划，修改须说明原因。承诺回复与完成确认由责任人办理。
                        </p>
                      )}
                  </div>
                  {projectSummary && (
                    <ProjectExport
                      rows={[projectSummary]}
                      single
                      day={projectDay}
                      scope={project.code}
                    />
                  )}
                </div>
                {(meta?.actor.role === 'admin' ||
                  (meta?.actor.role === 'technical' &&
                    meta.actor.id === project.technicalOwnerId) ||
                  (meta?.actor.role === 'supervisor' &&
                    project.currentNpiStage !== 'completed')) && (
                  <div
                    className="npi-project-management"
                    role="group"
                    aria-label="项目管理"
                  >
                    <span>项目管理</span>{' '}
                    {meta && canEditProject && (
                      <NpiProjectChange
                        key={project.id}
                        open={projectEditOpen}
                        onOpenChange={setProjectEditOpen}
                        api={api}
                        meta={meta}
                        project={project}
                        onChanged={async (canContinue) => {
                          if (!canContinue) navigate('dashboard')
                          setNotice('项目变更已保存')
                          await refresh()
                        }}
                      />
                    )}
                    {meta &&
                      (meta.actor.role === 'admin' ||
                        (meta.actor.role === 'technical' &&
                          meta.actor.id === project.technicalOwnerId)) && (
                        <NpiProjectInheritance
                          api={api}
                          meta={meta}
                          project={project}
                          onCreated={async (id, canContinue) => {
                            setNotice(
                              '已从相似项目新建，请核对BOM及物料要求日期并安排负责人回复',
                            )
                            await refresh()
                            if (canContinue) await openProject(id)
                            else navigate('dashboard')
                          }}
                        />
                      )}
                    {(meta?.actor.role === 'admin' ||
                      (meta?.actor.role === 'technical' &&
                        meta.actor.id === project.technicalOwnerId)) && (
                      <button
                        className="npi-button secondary npi-delete-project"
                        onClick={() =>
                          openModal({
                            title: '删除项目（移入回收站）',
                            help: '项目将从待办与报表移除，全部资料和历史保留，可在项目回收站恢复。请输入项目编号确认。',
                            path: `/projects/${project.id}/trash`,
                            fixed: {
                              action: 'delete',
                              expectedVersion: project.version,
                            },
                            fields: [
                              {
                                key: 'confirmCode',
                                label: '确认项目编号',
                                required: true,
                              },
                              {
                                key: 'reason',
                                label: '删除原因',
                                type: 'textarea',
                                required: true,
                              },
                            ],
                          })
                        }
                      >
                        删除项目
                      </button>
                    )}
                  </div>
                )}
                <p className="npi-project-responsibility">
                  项目负责人：
                  {meta?.users.find((u) => u.id === project.technicalOwnerId)
                    ?.name || '未命名'}{' '}
                  · 制造负责人：
                  {meta?.users.find(
                    (u) => u.id === project.manufacturingOwnerId,
                  )?.name || '未命名'}{' '}
                  · 当前阶段：{stageNames[project.currentNpiStage]}
                </p>
              </div>
              {focusedItem && (
                <div
                  className="npi-message"
                  role="status"
                  aria-label="事项定位"
                >
                  <span>
                    已定位：{focusedItem.name} · {focusedItem.ownerName}。
                    {!focusedItem.trackingEnabled && !focusedItem.affectsKit
                      ? '此项已归档，保留历史记录。'
                      : ''}
                  </span>
                  <button
                    className="npi-button secondary"
                    onClick={() => changeProjectTab(tab)}
                  >
                    取消定位
                  </button>
                </div>
              )}
              <Tabs value={tab} onValueChange={(v) => changeProjectTab(v)}>
                <TabsList className="npi-tabs">
                  <TabsTrigger value="overview">项目流程</TabsTrigger>
                  <TabsTrigger value={tab === 'kit' ? 'kit' : 'manufacturing'}>
                    交付任务
                  </TabsTrigger>
                  <TabsTrigger value="bom">BOM明细</TabsTrigger>
                  <TabsTrigger value="process">
                    工艺工装
                    {processSummary?.open
                      ? ' (' + processSummary.open + ')'
                      : ''}
                  </TabsTrigger>
                  <TabsTrigger value="quality">质量记录</TabsTrigger>
                  <TabsTrigger value="issues">
                    问题闭环{' '}
                    {project.openIssueCount
                      ? `(${project.openIssueCount})`
                      : ''}
                  </TabsTrigger>
                  <TabsTrigger value={tab === 'history' ? 'history' : 'files'}>
                    资料与记录
                  </TabsTrigger>
                </TabsList>
                {['manufacturing', 'kit'].includes(tab) && (
                  <div
                    className="npi-project-subtabs"
                    role="group"
                    aria-label="交付查看方式"
                  >
                    <button
                      aria-pressed={tab === 'manufacturing'}
                      onClick={() => changeProjectTab('manufacturing')}
                    >
                      任务回复
                    </button>
                    <button
                      aria-pressed={tab === 'kit'}
                      onClick={() => changeProjectTab('kit')}
                    >
                      齐套分析
                    </button>
                  </div>
                )}
                {['files', 'history'].includes(tab) && (
                  <div
                    className="npi-project-subtabs"
                    role="group"
                    aria-label="资料记录分类"
                  >
                    <button
                      aria-pressed={tab === 'files'}
                      onClick={() => changeProjectTab('files')}
                    >
                      项目资料
                    </button>
                    <button
                      aria-pressed={tab === 'history'}
                      onClick={() => changeProjectTab('history')}
                    >
                      承诺与动态
                    </button>
                  </div>
                )}
                <TabsContent value="process">
                  <NpiProcessPanel
                    api={api}
                    projectId={project.id}
                    revision={workbenchRevision}
                    onChanged={refreshProcessCounts}
                  />
                </TabsContent>
                <TabsContent value="quality">
                  <NpiQualityPanel api={api} projectId={project.id} />
                </TabsContent>
                <TabsContent value="overview">
                  {!!processSummary?.open && (
                    <div className="quality-notice" role="status">
                      <span>
                        工艺工装待跟进 {processSummary.open} 项
                        {processSummary.rework
                          ? ' · 待整改 ' + processSummary.rework + ' 项'
                          : ''}
                        {processSummary.overdue
                          ? ' · 逾期 ' + processSummary.overdue + ' 项'
                          : ''}
                      </span>
                      <button
                        className="npi-button secondary"
                        onClick={() => changeProjectTab('process')}
                      >
                        查看工艺工装
                      </button>
                    </div>
                  )}
                  <NpiQualityNotice
                    key={project.id + project.version}
                    api={api}
                    projectId={project.id}
                    onOpen={() => changeProjectTab('quality')}
                  />
                  <NpiLifecycle
                    key={project.id}
                    project={project}
                    api={api}
                    onChanged={() => refresh()}
                    onTab={changeProjectTab}
                    advance={advanceProject}
                    onGuides={() => navigate('guides')}
                  />
                  <details className="npi-project-info-fold">
                    <summary>项目信息与电机参数</summary>
                    {meta && (
                      <NpiProjectOverview
                        key={project.id}
                        project={project}
                        meta={meta}
                        api={api}
                        onLocate={(id, type) => {
                          changeProjectTab(
                            type === 'manufacturing_node'
                              ? 'manufacturing'
                              : 'kit',
                            id,
                          )
                        }}
                        onTab={changeProjectTab}
                        onEdit={
                          canEditProject
                            ? () => setProjectEditOpen(true)
                            : undefined
                        }
                      />
                    )}
                  </details>
                </TabsContent>
                <TabsContent value="kit">
                  <div className="npi-kit-dates">
                    <DateCard
                      label="要求齐套"
                      value={project.requiredKitDate}
                      icon={<CalendarClock size={20} />}
                    />
                    <DateCard
                      label="整机承诺完成"
                      value={project.kit.manufacturingCommittedKitDate}
                      emptyLabel={
                        project.currentNpiStage === 'completed' ||
                        project.items.some(
                          (i) =>
                            i.trackingType === 'kit' && i.actualCompleteDate,
                        )
                          ? '未记录承诺'
                          : '待回复'
                      }
                      icon={<Factory size={20} />}
                    />
                    <DateCard
                      label="系统预测齐套"
                      value={project.kit.predictedKitDate}
                      emptyLabel={
                        project.kit.allRelevantCompleted &&
                        project.kit.predictionComplete
                          ? '已完成，无需预测'
                          : '待回复'
                      }
                      icon={<Boxes size={20} />}
                      note={
                        predictionNote(project.kit) ||
                        (project.kit.allRelevantCompleted
                          ? '全部零部件与工装均已完成'
                          : '根据全部零部件和工装的完成承诺计算')
                      }
                    />
                  </div>
                  {project.kit.alerts.map((a) => (
                    <div key={a.code} className="npi-alert">
                      <AlertTriangle size={18} />
                      {a.message}
                    </div>
                  ))}
                  <NpiBottleneck
                    kit={project.kit}
                    onLocate={(id, type) => {
                      changeProjectTab(
                        type === 'manufacturing_node' ? 'manufacturing' : 'kit',
                        id,
                      )
                    }}
                  />
                  <NpiKitMaterials
                    key={project.id}
                    project={project}
                    focusedItemId={focusedItemId}
                    onClearFocus={() => changeProjectTab(tab)}
                    canManage={canManage}
                    onExternal={showExternal}
                    onBom={(mode = 'all') => {
                      changeProjectTab('bom', null, true, true)
                      setBomMode(mode)
                      setSearch('')
                    }}
                    renderTable={trackingTable}
                  />
                </TabsContent>
                <TabsContent value="manufacturing">
                  <NpiDeliveryList
                    key={project.id}
                    items={project.items}
                    renderTable={trackingTable}
                    canReply={canReply}
                    onBatch={(request) =>
                      showDeliveryBatch(project.id, request)
                    }
                    onAdd={
                      canManage && project.currentNpiStage !== 'completed'
                        ? showExternal
                        : undefined
                    }
                    onQuick={
                      project.currentNpiStage !== 'completed' &&
                      meta?.actor.role !== 'supervisor'
                        ? () =>
                            setQuickReply({
                              kind: 'manufacturing',
                              projectId: project.id,
                            })
                        : undefined
                    }
                  />
                </TabsContent>
                <TabsContent value="bom">
                  <section className="npi-panel npi-bom-workspace">
                    {completedImport && (
                      <div className="npi-import-success" role="status">
                        <CheckCircle2 size={20} />
                        <div>
                          <strong>BOM新版本导入完成</strong>
                          <p>
                            原始Excel和历史版本已保留。所有零部件已默认分给制造负责人，需要采购的可勾选后批量转交采购。
                          </p>
                        </div>
                      </div>
                    )}
                    <div className="npi-panel-title">
                      <h2 title={projectTitle(project)}>
                        BOM 明细{' '}
                        <span className="npi-bom-project-label">
                          · {project.code}
                        </span>
                      </h2>
                      <div className="npi-bom-heading-actions">
                        <select
                          aria-label="BOM版本"
                          value={bomLoading ?? bomVersion}
                          disabled={busy}
                          onChange={(e) => void loadBom(e.target.value)}
                        >
                          {!project.imports.length && (
                            <option value="">尚未导入</option>
                          )}
                          {project.imports.map((i) => (
                            <option value={i.id} key={i.id}>
                              V{i.versionNo} · {i.rowCount}项{' '}
                              {i.id === project.activeBomImportId
                                ? '（当前）'
                                : '（历史）'}
                            </option>
                          ))}
                        </select>
                        <button
                          className="npi-button secondary"
                          aria-pressed={bomFocus}
                          onClick={() => setBomFocus(!bomFocus)}
                        >
                          {bomFocus ? '退出专注' : '专注明细'}
                        </button>
                      </div>
                    </div>
                    {['admin', 'technical'].includes(meta?.actor.role || '') &&
                      project.currentNpiStage !== 'completed' && (
                        <details
                          className="npi-bom-import-tools"
                          key={project.id}
                          open={
                            !project.imports.length || !!preview || undefined
                          }
                        >
                          <summary>导入新版 / 导入草稿</summary>
                          <ol
                            className="npi-import-steps"
                            aria-label="BOM导入步骤"
                          >
                            {[
                              '上传文件',
                              '数据预览',
                              '解析确认',
                              '导入完成',
                            ].map((label, index) => {
                              const step = completedImport
                                ? 3
                                : preview
                                  ? bomConfirmation
                                    ? 2
                                    : 1
                                  : 0
                              return (
                                <li
                                  key={label}
                                  className={index <= step ? 'reached' : ''}
                                  aria-current={
                                    index === step ? 'step' : undefined
                                  }
                                >
                                  <span>{index + 1}</span>
                                  {label}
                                </li>
                              )
                            })}
                          </ol>
                          {['admin', 'technical'].includes(
                            meta?.actor.role || '',
                          ) && (
                            <div className="npi-upload">
                              <FileSpreadsheet size={28} />
                              <div>
                                <strong>导入ERP导出的原始Excel</strong>
                                <p>
                                  上传 → 解析预览 →
                                  确认新版本；不覆盖旧BOM及承诺历史。
                                </p>
                                <input
                                  type="file"
                                  aria-label="上传ERP BOM"
                                  disabled={busy}
                                  accept=".xlsx"
                                  onChange={(e) => {
                                    setUploadFile(e.target.files?.[0] || null)
                                    setPreview(null)
                                    setBomConfirmation(false)
                                    setCompletedImport('')
                                  }}
                                />
                                <select
                                  aria-label="导入模板"
                                  disabled={busy}
                                  value={templateId}
                                  onChange={(e) => {
                                    setTemplateId(e.target.value)
                                    setPreview(null)
                                    setBomConfirmation(false)
                                    setCompletedImport('')
                                  }}
                                >
                                  <option value="">自动识别模板</option>
                                  {meta?.templates
                                    .filter((t) => t.enabled)
                                    .map((t) => (
                                      <option key={t.id} value={t.id}>
                                        {t.name}
                                      </option>
                                    ))}
                                </select>
                              </div>
                              <button
                                className="npi-button"
                                disabled={!uploadFile || busy}
                                onClick={() => void parseUpload()}
                              >
                                <Upload size={16} />
                                {busy ? '处理中…' : '解析预览'}
                              </button>
                            </div>
                          )}
                          {['admin', 'technical'].includes(
                            meta?.actor.role || '',
                          ) && (
                            <NpiBomDrafts
                              api={api}
                              projectId={project.id}
                              revision={draftRevision}
                              busy={busy}
                              onResume={(draft) => draftAction(draft, 'resume')}
                              onDiscard={(draft) =>
                                draftAction(draft, 'discard')
                              }
                            />
                          )}
                        </details>
                      )}
                    {reconciliation && reconciliation.items.length > 0 && (
                      <div
                        className="npi-preview"
                        data-testid="bom-reconciliation"
                      >
                        <h3>
                          BOM换版待复核 · {reconciliation.items.length} 项
                        </h3>
                        <p>
                          旧任务和承诺历史已保留。请技术负责人核对新版位置及数量后关联；已移除的零部件可说明原因后归档任务。
                        </p>
                        {reconciliation.items.map((r) => (
                          <div className="npi-review-item" key={r.item.id}>
                            <strong>
                              {r.oldRow.materialName} · {r.oldRow.materialCode}
                            </strong>
                            <p>
                              原位置：{r.oldPath} · 原数量 {r.item.qty}{' '}
                              {r.item.unit}
                            </p>
                            <p>
                              {r.suggestedId
                                ? `建议关联：${r.candidates.find((c) => c.id === r.suggestedId)?.path}`
                                : r.candidates.length
                                  ? '存在多个位置或目标已有任务，请人工核对'
                                  : '当前版本已无此编码'}
                            </p>
                            {r.replacement && (
                              <p>
                                原编码 {r.oldRow.materialCode} → 同位置新编码{' '}
                                {r.replacement.materialCode}（
                                {r.replacement.materialName}
                                ）。请核对后归档旧任务，新版零部件默认生成制造任务，承诺分别保留。
                              </p>
                            )}
                            <div className="npi-actions">
                              {['admin', 'technical'].includes(
                                meta?.actor.role || '',
                              ) &&
                                project.currentNpiStage !== 'completed' && (
                                  <>
                                    <button
                                      className="npi-button secondary"
                                      disabled={
                                        busy ||
                                        !r.candidates.some((c) => !c.occupied)
                                      }
                                      onClick={() =>
                                        showReconciliation(r, 'migrate')
                                      }
                                    >
                                      关联新版
                                    </button>
                                    <button
                                      className="npi-button secondary"
                                      disabled={busy}
                                      onClick={() =>
                                        showReconciliation(r, 'retire')
                                      }
                                    >
                                      归档旧任务
                                    </button>
                                  </>
                                )}
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                    {preview && (
                      <div className="npi-preview">
                        <h3>
                          {bomConfirmation ? '解析确认' : '数据预览'} ·{' '}
                          {preview.mother.code}
                        </h3>
                        <div className="npi-import-metadata">
                          <span>
                            文件：{preview.sourceName || uploadFile?.name}
                          </span>
                          <span>工作表：{preview.sheetName}</span>
                          <span>
                            模板：
                            {preview.templateSnapshot?.name ||
                              preview.templateId}
                          </span>
                          <span>上传人：{meta?.actor.name}</span>
                          <span>
                            母件规格：{preview.mother.spec || '未提供'}
                          </span>
                        </div>
                        {bomConfirmation && (
                          <div className="npi-import-success">
                            <CheckCircle2 size={18} />
                            <span>
                              请核对母件、数量与校验信息。确认后生成新版本，旧BOM与承诺记录继续保留。
                            </span>
                          </div>
                        )}
                        <p>
                          {preview.mother.name} · {preview.summary.rows} 项 ·
                          最大 {preview.summary.maxLevel} 级 · 一级{' '}
                          {preview.summary.level1Count} 项 · 错误{' '}
                          {preview.summary.errors} · 警告{' '}
                          {preview.summary.warnings}
                        </p>
                        <NpiMotherConfirmation
                          preview={preview}
                          busy={busy}
                          onConfirm={confirmPreviewMother}
                        />
                        <details ref={validationPageStart}>
                          <summary>
                            查看校验信息（{preview.validation.length}）
                          </summary>
                          {validationPage.items.map((v, i) => (
                            <p
                              key={i}
                              className={
                                v.severity === 'ERROR' ? 'npi-error-text' : ''
                              }
                            >
                              第{v.rowNo}行 · {v.severity} · {v.message}
                            </p>
                          ))}
                          <NpiPagination
                            label="校验信息分页"
                            {...validationPage}
                            disabled={busy}
                          />
                        </details>
                        <div
                          className="npi-preview-scroll"
                          ref={previewPageStart}
                        >
                          <table className="npi-table" aria-label="BOM导入预览">
                            <thead>
                              <tr>
                                <th>层级</th>
                                <th>物料编码</th>
                                <th>名称</th>
                                <th>规格</th>
                                <th>数量</th>
                                <th>供应类型</th>

                                <th>领料部门</th>
                                <th>仓库</th>
                              </tr>
                            </thead>
                            <tbody>
                              {previewPage.items.map((r) => (
                                <tr key={r.id}>
                                  <td>{r.level}</td>
                                  <td>{r.materialCode}</td>
                                  <td>{r.materialName}</td>
                                  <td>{r.specification}</td>
                                  <td>
                                    {r.qty} {r.unit}
                                  </td>
                                  <td>{r.supplyType}</td>
                                  <td>{r.issueDepartment}</td>
                                  <td>{r.warehouse}</td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                        <NpiPagination
                          label="导入预览分页"
                          {...previewPage}
                          disabled={busy}
                        />
                        <div className="npi-actions">
                          {bomConfirmation && (
                            <button
                              className="npi-button secondary"
                              disabled={busy}
                              onClick={() => setBomConfirmation(false)}
                            >
                              上一步：数据预览
                            </button>
                          )}
                          <button
                            className="npi-button secondary"
                            disabled={busy}
                            onClick={() => {
                              setPreview(null)
                              setBomConfirmation(false)
                            }}
                          >
                            取消预览
                          </button>
                          <button
                            className="npi-button secondary"
                            disabled={
                              busy ||
                              !preview.previewToken ||
                              !!preview.summary.errors
                            }
                            onClick={() => void saveDraft()}
                          >
                            保存为草稿
                          </button>
                          <button
                            className="npi-button"
                            disabled={
                              !preview.previewToken ||
                              !!preview.summary.errors ||
                              busy
                            }
                            onClick={() =>
                              bomConfirmation
                                ? void importPreview()
                                : setBomConfirmation(true)
                            }
                          >
                            {bomConfirmation
                              ? '确认导入为新版本'
                              : '下一步：解析确认'}
                          </button>
                        </div>
                      </div>
                    )}
                    {bomLoading !== null && (
                      <p role="status" className="npi-list-summary">
                        正在读取所选BOM版本…
                      </p>
                    )}
                    <div hidden={bomLoading !== null} aria-label="BOM版本内容">
                      <div className="npi-bom-toolbar">
                        <div className="npi-filters">
                          {[
                            ['all', '完整BOM'],
                            ['first', '一级'],
                            ['untracked', '待复核'],
                            ['abnormal', '未完成 / 异常'],
                          ].map(([k, label]) => (
                            <button
                              key={k}
                              aria-pressed={effectiveBomMode === k}
                              className={effectiveBomMode === k ? 'active' : ''}
                              onClick={() => setBomMode(k!)}
                            >
                              {label}
                            </button>
                          ))}
                        </div>
                        <input
                          className="npi-bom-search"
                          aria-label="搜索BOM"
                          type="search"
                          placeholder="编码 / 名称 / 规格 / 日期"
                          title={materialDateSearchHint}
                          aria-description={materialDateSearchHint}
                          value={search}
                          onChange={(e) => setSearch(e.target.value)}
                        />
                        <NpiDateSearchField
                          query={search}
                          value={dateField}
                          onChange={setDateField}
                          label="BOM日期字段"
                        />
                        {meta &&
                          project.currentNpiStage !== 'completed' &&
                          bomVersion === project.activeBomImportId &&
                          [
                            'admin',
                            'technical',
                            'manufacturing',
                            'procurement',
                          ].includes(meta.actor.role) && (
                            <>
                              {meta.actor.role !== 'procurement' && (
                                <button
                                  className="npi-button"
                                  aria-label="生产完成时间快速回复"
                                  disabled={
                                    !!selectedBom.length &&
                                    !selectedBom.some((id) => {
                                      const t = trackingByBom.get(id)
                                      return (
                                        t &&
                                        t.trackingType !== 'purchase' &&
                                        canReply(t)
                                      )
                                    })
                                  }
                                  onClick={() =>
                                    setQuickReply({
                                      kind: 'manufacturing',
                                      projectId: project.id,
                                      itemIds: selectedBom.length
                                        ? selectedBom
                                            .map((id) => trackingByBom.get(id))
                                            .filter(
                                              (t) =>
                                                t &&
                                                t.trackingType !== 'purchase' &&
                                                canReply(t),
                                            )
                                            .map((t) => t!.id)
                                        : undefined,
                                    })
                                  }
                                >
                                  <Zap size={14} />
                                  {selectedBom.length
                                    ? '回复所选生产件'
                                    : '生产回复'}
                                </button>
                              )}
                              {['admin', 'procurement'].includes(
                                meta.actor.role,
                              ) && (
                                <button
                                  className="npi-button secondary"
                                  aria-label="采购完成时间快速回复"
                                  disabled={
                                    !!selectedBom.length &&
                                    !selectedBom.some((id) => {
                                      const t = trackingByBom.get(id)
                                      return (
                                        t?.trackingType === 'purchase' &&
                                        canReply(t)
                                      )
                                    })
                                  }
                                  onClick={() =>
                                    setQuickReply({
                                      kind: 'procurement',
                                      projectId: project.id,
                                      itemIds: selectedBom.length
                                        ? selectedBom
                                            .map((id) => trackingByBom.get(id))
                                            .filter(
                                              (t) =>
                                                t?.trackingType ===
                                                  'purchase' && canReply(t),
                                            )
                                            .map((t) => t!.id)
                                        : undefined,
                                    })
                                  }
                                >
                                  {selectedBom.length
                                    ? '回复所选采购件'
                                    : '采购回复'}
                                </button>
                              )}
                            </>
                          )}
                      </div>
                      {project.currentNpiStage !== 'completed' &&
                        bomVersion === project.activeBomImportId &&
                        selectedBom.length > 0 && (
                          <div className="npi-bom-selection">
                            <span>
                              已选 {selectedBom.length} 项 · Shift 连选 ·
                              跨页保留
                            </span>
                            {canAdjustPlan && (
                              <button
                                className="npi-button"
                                disabled={!selectedBom.length}
                                onClick={() =>
                                  showBomAssignment(
                                    project.id,
                                    selectedBom.map((id) => ({
                                      id,
                                      expectedVersion:
                                        trackingByBom.get(id)?.version ?? 0,
                                    })),
                                    project.manufacturingOwnerId,
                                  )
                                }
                              >
                                批量分配 / 转采购
                              </button>
                            )}
                            <button
                              className="npi-link"
                              onClick={() => setSelectedBom([])}
                            >
                              清空选择
                            </button>
                          </div>
                        )}
                      {compactBom && bomMode === 'auto' && (
                        <p className="npi-bom-hint" role="status">
                          {search.trim()
                            ? `正在搜索全部BOM，共${visibleBom.length}项结果；清空后返回异常物料。`
                            : '手机默认显示异常物料；搜索可查全部BOM，也可点击“完整BOM”展开。'}
                        </p>
                      )}
                      <div
                        className="npi-table-scroll npi-bom-grid"
                        ref={bomPageStart}
                      >
                        <NpiBomTable
                          rows={bomPage.items}
                          tasks={trackingByBom}
                          dateField={
                            dateSearchActive
                              ? dateField
                              : 'currentCommittedDate'
                          }
                          parents={dateSearchActive ? new Set() : parentIds}
                          collapsed={collapsed}
                          onToggle={(id) =>
                            setCollapsed((previous) => {
                              const next = new Set(previous)
                              if (next.has(id)) next.delete(id)
                              else next.add(id)
                              return next
                            })
                          }
                          selected={selectedBom}
                          onSelect={setSelectedBom}
                          canSelect={(row) => {
                            const t = trackingByBom.get(row.id)
                            return !!(
                              t &&
                              (canAdjustPlan || canReply(t)) &&
                              project.currentNpiStage !== 'completed' &&
                              bomVersion === project.activeBomImportId &&
                              !t.actualCompleteDate &&
                              t.bomReference?.current !== false
                            )
                          }}
                          onDetails={setBomDetailRow}
                          canReply={(t) =>
                            bomVersion === project.activeBomImportId &&
                            canReply(t)
                          }
                          onReply={(t) =>
                            setQuickReply({
                              kind:
                                t.trackingType === 'purchase'
                                  ? 'procurement'
                                  : 'manufacturing',
                              projectId: project.id,
                              itemIds: [t.id],
                            })
                          }
                          onComplete={showComplete}
                        />
                        {!visibleBom.length && (
                          <Empty
                            title={
                              bom.length
                                ? compactBom &&
                                  bomMode === 'auto' &&
                                  !search.trim()
                                  ? '当前没有异常BOM物料'
                                  : '没有符合筛选的BOM物料'
                                : '尚无BOM明细'
                            }
                            detail={
                              bom.length
                                ? compactBom &&
                                  bomMode === 'auto' &&
                                  !search.trim()
                                  ? '可搜索编码或名称查看任意物料，也可切换完整BOM。'
                                  : '请调整搜索或筛选条件，也可展开已收起的上级物料。'
                                : '上传ERP多阶BOM后，所有零部件自动分配给制造负责人。'
                            }
                          />
                        )}
                      </div>
                      <p className="npi-bom-footnote">
                        {visibleBom.length} 行 · 点击名称查看完整资料与更多操作
                        · 勾选后批量回复或转采购 · 手机可横向滑动
                      </p>
                      <NpiPagination
                        label="BOM明细分页"
                        {...bomPage}
                        disabled={loading || busy}
                      />
                      {bomVersion && (
                        <div className="npi-actions">
                          <a
                            className="npi-button secondary"
                            href={`/api/v1/npi/projects/${project.id}/bom/${bomVersion}/source`}
                          >
                            下载此版本原始Excel
                          </a>
                          {project.imports.length > 1 && (
                            <button
                              className="npi-button secondary"
                              onClick={() => {
                                const index = project.imports.findIndex(
                                  (i) => i.id === bomVersion,
                                )
                                const previous = project.imports[index + 1]
                                if (!previous) {
                                  setError('此版本没有更早版本')
                                  return
                                }
                                const inProject = projectScope(project.id),
                                  request = bomRequest.current
                                const current = () =>
                                  inProject() && request === bomRequest.current
                                void api<typeof diff>(
                                  `/projects/${project.id}/bom/diff?before=${previous.id}&after=${bomVersion}`,
                                )
                                  .then((result) => {
                                    if (current()) setDiff(result)
                                  })
                                  .catch((e) => {
                                    if (current()) setError(String(e))
                                  })
                              }}
                            >
                              与上一版本比较
                            </button>
                          )}
                        </div>
                      )}
                      {diff && (
                        <div className="npi-preview">
                          <h3>版本差异</h3>
                          {diff
                            .filter((d) => d.type !== 'UNCHANGED')
                            .map((d, i) => (
                              <p key={i}>
                                {
                                  (
                                    {
                                      ADDED: '新增',
                                      REMOVED: '移除',
                                      QTY_CHANGED: '数量变化',
                                      MOVED: '位置移动',
                                      CODE_CHANGED: '编码替换（需人工核对）',
                                      FIELDS_CHANGED: '物料资料变化',
                                    } as Record<string, string>
                                  )[d.type]
                                }{' '}
                                · {d.before?.materialCode || '—'} →{' '}
                                {d.after?.materialCode || '—'} ·{' '}
                                {d.before?.qty || '—'} → {d.after?.qty || '—'}
                                <small>
                                  名称：{d.before?.materialName || '—'} →{' '}
                                  {d.after?.materialName || '—'}；规格：
                                  {d.before?.specification || '—'} →{' '}
                                  {d.after?.specification || '—'}；供应 / 部门：
                                  {d.before?.supplyType || '—'} /{' '}
                                  {d.before?.issueDepartment || '—'} →{' '}
                                  {d.after?.supplyType || '—'} /{' '}
                                  {d.after?.issueDepartment || '—'}
                                </small>
                                <small className="npi-diff-path">
                                  {d.beforePath || '—'} → {d.afterPath || '—'}
                                </small>
                              </p>
                            ))}
                          {diff.every((d) => d.type === 'UNCHANGED') && (
                            <p>未发现新增、移除、数量或位置变化。</p>
                          )}
                        </div>
                      )}
                    </div>
                  </section>
                </TabsContent>
                <TabsContent value="issues">
                  {meta && (
                    <NpiIssues
                      api={api}
                      meta={meta}
                      project={project}
                      onChanged={refresh}
                    />
                  )}
                </TabsContent>
                <TabsContent value="files">
                  <section className="npi-panel">
                    <NpiFiles
                      key={project.id}
                      api={api}
                      scope={{ kind: 'project', id: project.id }}
                      readOnly={project.currentNpiStage === 'completed'}
                    />
                  </section>
                </TabsContent>
                <TabsContent value="history">
                  <NpiProjectHistory
                    key={project.id}
                    project={project}
                    api={api}
                  >
                    {project.items.some(
                      (i) => !i.trackingEnabled && !i.affectsKit,
                    ) && (
                      <details>
                        <summary>已归档的历史任务</summary>
                        {trackingTable(
                          project.items.filter(
                            (i) => !i.trackingEnabled && !i.affectsKit,
                          ),
                        )}
                      </details>
                    )}
                  </NpiProjectHistory>
                </TabsContent>
              </Tabs>
            </>
          )}
          {meta?.actor.role === 'admin' &&
            (view === 'settings' || view === 'data') && (
              <NpiSettings
                api={api}
                key={view}
                section={view === 'data' ? 'templates' : 'all'}
                meta={meta}
                onTemplate={showTemplate}
                onChanged={() => refresh(true)}
              />
            )}
        </div>
      </main>
      {taskDetails && (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) setTaskDetails(null)
          }}
        >
          <DialogContent className="npi-modal">
            <DialogTitle>{taskDetails.name}</DialogTitle>
            <DialogDescription>
              {trackingIdentity(taskDetails)}
            </DialogDescription>
            <dl className="npi-definition-list">
              {[
                [
                  '物料编码',
                  trackingMaterialCode(taskDetails) ||
                    (taskDetails.sourceType === 'WHOLE_MACHINE'
                      ? '项目未填写电机编码'
                      : '—'),
                ],
                ['来源', sourceNames[taskDetails.sourceType]],
                ['规格', taskDetails.specification || '—'],
                [
                  taskDetails.sourceType === 'ERP_BOM' ? 'BOM单台用量' : '数量',
                  `${taskDetails.qty} ${taskDetails.unit}`,
                ],
                ['责任人', taskDetails.ownerName || '—'],
                ['要求日期', taskDetails.requiredDate],
                ['首次承诺', taskDetails.firstCommittedDate || '未回复'],
                ['预计完成', taskDetails.currentCommittedDate || '未回复'],
                ['实际完成', taskDetails.actualCompleteDate || '未完成'],
                ['影响齐套', taskDetails.affectsKit ? '是' : '否'],
                ['备注', taskDetails.remark || '—'],
              ].map(([label, value]) => (
                <div key={label}>
                  <dt>{label}</dt>
                  <dd>{value}</dd>
                </div>
              ))}
            </dl>
            {taskDetails.bomReference?.current === false &&
              !taskDetails.actualCompleteDate && (
                <p className="npi-warning-text">
                  BOM已换版，请联系项目负责人复核后再回复。
                </p>
              )}
            <div className="npi-actions">
              {canReply(taskDetails) && (
                <>
                  <button
                    className="npi-button"
                    onClick={() => {
                      showPromise(taskDetails)
                      setTaskDetails(null)
                    }}
                  >
                    {taskDetails.currentCommittedDate
                      ? '修改预计完成'
                      : '回复完成时间'}
                  </button>
                  <button
                    className="npi-button secondary"
                    onClick={() => {
                      showComplete(taskDetails)
                      setTaskDetails(null)
                    }}
                  >
                    {taskDetails.trackingType === 'purchase'
                      ? '确认到货'
                      : '确认完成'}
                  </button>
                </>
              )}
              <button
                className="npi-button secondary"
                aria-label={`${taskDetails.name}附件资料`}
                onClick={() => {
                  setFileItem(taskDetails)
                  setTaskDetails(null)
                }}
              >
                附件
              </button>
              <button
                className="npi-button secondary"
                aria-label={`${taskDetails.name}承诺历史`}
                onClick={() => {
                  setHistoryItem(taskDetails)
                  setTaskDetails(null)
                }}
              >
                历史
              </button>
              {project &&
                canAdjustPlan &&
                project.currentNpiStage !== 'completed' &&
                (taskDetails.trackingEnabled || taskDetails.affectsKit) &&
                (taskDetails.actualCompleteDate ? (
                  canManage && (
                    <button
                      className="npi-button secondary"
                      onClick={() => {
                        showCompletionCorrection(taskDetails)
                        setTaskDetails(null)
                      }}
                    >
                      更正日期
                    </button>
                  )
                ) : (
                  <button
                    className="npi-button secondary"
                    onClick={() => {
                      showPlanAdjustment(taskDetails)
                      setTaskDetails(null)
                    }}
                  >
                    调整计划
                  </button>
                ))}
            </div>
          </DialogContent>
        </Dialog>
      )}
      {bomDetailRow && project && (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) setBomDetailRow(null)
          }}
        >
          <DialogContent className="npi-modal">
            <DialogTitle>{bomDetailRow.materialName}</DialogTitle>
            <DialogDescription>
              {bomDetailRow.materialCode} · 原表第{bomDetailRow.rowNo}行 ·{' '}
              {bomDetailRow.level}级 · {project.code}
            </DialogDescription>
            {bomVersion === project.activeBomImportId &&
              trackingByBom.get(bomDetailRow.id) &&
              canReply(trackingByBom.get(bomDetailRow.id)!) && (
                <div className="npi-actions npi-bom-detail-reply">
                  <button
                    className="npi-button"
                    onClick={() => {
                      showComplete(trackingByBom.get(bomDetailRow.id)!)
                      setBomDetailRow(null)
                    }}
                  >
                    {trackingByBom.get(bomDetailRow.id)!.trackingType ===
                    'purchase'
                      ? '确认到货'
                      : '确认完成'}
                  </button>
                  <button
                    className="npi-button secondary"
                    onClick={() => {
                      showPromise(trackingByBom.get(bomDetailRow.id)!)
                      setBomDetailRow(null)
                    }}
                  >
                    {trackingByBom.get(bomDetailRow.id)!.currentCommittedDate
                      ? '修改预计日期'
                      : '回复预计日期'}
                  </button>
                </div>
              )}
            <dl className="npi-bom-detail-grid">
              {[
                ['规格', bomDetailRow.specification],
                ['数量', `${bomDetailRow.qty} ${bomDetailRow.unit}`],
                ['上级', bomMap.get(bomDetailRow.parentId || '')?.materialName],
                ['供应类型', bomDetailRow.supplyType],
                ['领料部门', bomDetailRow.issueDepartment],
                ['仓库', bomDetailRow.warehouse],
                ['生效日期', bomDetailRow.effectiveDate],
                ['备注', bomDetailRow.remark],
                ['责任人', trackingByBom.get(bomDetailRow.id)?.ownerName],
                ['要求日期', trackingByBom.get(bomDetailRow.id)?.requiredDate],
                [
                  '首次承诺',
                  trackingByBom.get(bomDetailRow.id)?.firstCommittedDate,
                ],
                [
                  '当前承诺',
                  trackingByBom.get(bomDetailRow.id)?.currentCommittedDate,
                ],
                [
                  '实际完成',
                  trackingByBom.get(bomDetailRow.id)?.actualCompleteDate,
                ],
              ].map(([label, value]) => (
                <div key={label}>
                  <dt>{label}</dt>
                  <dd>{value || '—'}</dd>
                </div>
              ))}
            </dl>
            <div className="npi-actions">
              {bomVersion === project.activeBomImportId &&
                project.currentNpiStage !== 'completed' && (
                  <>
                    {canAdjustPlan &&
                      trackingByBom.get(bomDetailRow.id) &&
                      !trackingByBom.get(bomDetailRow.id)
                        ?.actualCompleteDate && (
                        <>
                          <button
                            className="npi-button secondary"
                            onClick={() => {
                              showTracking(bomDetailRow, true)
                              setBomDetailRow(null)
                            }}
                          >
                            转交采购
                          </button>
                          <button
                            className="npi-button secondary"
                            onClick={() => {
                              showTracking(bomDetailRow)
                              setBomDetailRow(null)
                            }}
                          >
                            调整分配
                          </button>
                        </>
                      )}
                    {(meta?.actor.role === 'admin' ||
                      (meta?.actor.role === 'technical' &&
                        meta.actor.id === project.technicalOwnerId)) && (
                      <button
                        className="npi-button secondary"
                        onClick={() => {
                          setRevisionRow(bomDetailRow)
                          setBomDetailRow(null)
                        }}
                      >
                        修订物料
                      </button>
                    )}
                  </>
                )}
              {trackingByBom.get(bomDetailRow.id) && (
                <>
                  <button
                    className="npi-button secondary"
                    onClick={() => {
                      setFileItem(trackingByBom.get(bomDetailRow.id)!)
                      setBomDetailRow(null)
                    }}
                  >
                    附件
                  </button>
                  <button
                    className="npi-button secondary"
                    onClick={() => {
                      setHistoryItem(trackingByBom.get(bomDetailRow.id)!)
                      setBomDetailRow(null)
                    }}
                  >
                    承诺历史
                  </button>
                </>
              )}
            </div>
          </DialogContent>
        </Dialog>
      )}
      {templateEditor && (
        <NpiImportTemplateEditor
          template={templateEditor}
          api={api}
          onClose={() => setTemplateEditor(null)}
          onSaved={async () => {
            setNotice('BOM导入模板已保存')
            await refresh(true)
          }}
        />
      )}
      {externalOpen && project && meta && (
        <NpiExternalMaterial
          key={`${project.id}-${meta.actor.id}`}
          project={project}
          meta={meta}
          api={api}
          onClose={() => setExternalOpen(false)}
          onOpenFiles={setFileItem}
          onSaved={async (created) => {
            const current = projectScope(project.id)
            const [nextProject, nextMeta] = await Promise.all([
              api<ProjectDetail>(`/projects/${project.id}?view=workspace`),
              api<NpiMetadata>('/meta'),
            ])
            if (nextMeta.actor.id !== actorId.current)
              throw new Error('登录账号已改变，请整页刷新核对。')
            if (!current()) throw new Error('项目已改变，请返回后重新打开。')
            const item = nextProject.items.find(
              (i) =>
                i.id === created.id &&
                ['EXTERNAL', 'TOOLING'].includes(i.sourceType),
            )
            if (!item)
              throw new Error('新增物料尚未出现在最新清单，请重试刷新。')
            setMeta(nextMeta)
            setProject(nextProject)
            invalidateDashboard()
            setNotice('零件 / 工装已新增，责任人的待回复任务和齐套预测已更新')
            return item
          }}
        />
      )}
      {revisionRow && project && (
        <NpiBomRevision
          api={api}
          project={project}
          row={revisionRow}
          rows={bom}
          onClose={() => setRevisionRow(null)}
          onSaved={async () => {
            setNotice('BOM修订已生成新版本，请核对差异及待复核项')
            await refresh()
            await openProject(project.id, undefined, 'bom')
          }}
        />
      )}
      <Dialog
        open={!!modal}
        onOpenChange={(open) => {
          if (!open && !busy) setModal(null)
        }}
      >
        <DialogContent className="npi-modal">
          <DialogTitle>{modal?.title}</DialogTitle>
          <DialogDescription style={{ overflowWrap: 'anywhere' }}>
            {modal?.help ||
              '保存后会更新记录；版本冲突时请保留输入并核对最新内容。'}
          </DialogDescription>
          {modal && (
            <form key={`${modal.path}-${modal.title}`} onSubmit={submit}>
              <div className="npi-form-grid">
                {modal.fields.map((f) => (
                  <label
                    key={f.key}
                    className={f.type === 'textarea' ? 'wide' : ''}
                  >
                    {f.type !== 'checkbox' && <span>{f.label}</span>}
                    {f.type === 'select' ? (
                      <select
                        aria-label={f.label}
                        name={f.key}
                        required={f.required}
                        defaultValue={String(f.value || '')}
                      >
                        <option value="" disabled>
                          请选择
                        </option>
                        {f.options?.map((o) => (
                          <option key={o.value} value={o.value}>
                            {o.label}
                          </option>
                        ))}
                      </select>
                    ) : f.type === 'textarea' ? (
                      <textarea
                        name={f.key}
                        defaultValue={String(f.value || '')}
                        required={f.required}
                        rows={f.key === 'config' ? 18 : 3}
                        maxLength={f.maxLength}
                      />
                    ) : f.type === 'checkbox' ? (
                      <span className="npi-checkbox">
                        <input
                          name={f.key}
                          type="checkbox"
                          defaultChecked={!!f.value}
                        />
                        {f.label}
                      </span>
                    ) : (
                      <input
                        name={f.key}
                        type={f.type || 'text'}
                        maxLength={f.maxLength}
                        inputMode={f.inputMode}
                        min={f.min}
                        max={f.max}
                        step={f.step}
                        defaultValue={String(f.value ?? '')}
                        required={f.required}
                      />
                    )}
                  </label>
                ))}
              </div>
              {modalError && (
                <p role="alert" className="npi-message error">
                  {modalError}
                </p>
              )}
              <div className="npi-actions">
                <button
                  type="button"
                  className="npi-button secondary"
                  disabled={busy}
                  onClick={() => setModal(null)}
                >
                  取消
                </button>
                <button type="submit" className="npi-button" disabled={busy}>
                  {busy ? '正在保存…' : modal.submitLabel || '保存'}
                </button>
              </div>
            </form>
          )}
        </DialogContent>
      </Dialog>
      <Dialog
        open={!!fileItem}
        onOpenChange={(open) => {
          if (!open && !fileOperation.isBusy()) setFileItem(null)
        }}
      >
        <DialogContent
          className="npi-modal npi-file-operation-dialog"
          data-saving={fileOperation.busy}
          style={{ maxWidth: 780 }}
        >
          <DialogTitle>{fileItem?.name} · 附件资料</DialogTitle>
          <DialogDescription>技术文件、供应商说明和到货照片</DialogDescription>
          {fileItem && (
            <NpiFiles
              key={fileItem.id}
              api={api}
              scope={{ kind: 'tracking', id: fileItem.id }}
              readOnly={
                project?.currentNpiStage === 'completed' ||
                fileItem?.currentNpiStage === 'completed'
              }
              buyer={meta?.actor.role === 'procurement'}
              onBusyChange={fileOperation.onBusyChange}
            />
          )}
        </DialogContent>
      </Dialog>
      {quickReply && meta && (
        <NpiQuickReply
          key={`${quickReply.kind}-${quickReply.projectId || 'all'}`}
          api={api}
          actorId={meta.actor.id}
          {...quickReply}
          onClose={() => setQuickReply(null)}
          onSaved={async () => {
            await refresh()
            if (quickReply.itemIds) setSelectedBom([])
          }}
        />
      )}
      {procurementReply && meta && (
        <NpiProcurementReplyDialog
          key={procurementReply.item.id + String(procurementReply.complete)}
          item={procurementReply.item}
          complete={procurementReply.complete}
          actorId={meta.actor.id}
          today={businessToday()}
          api={api}
          onClose={() => setProcurementReply(null)}
          onOpenFiles={() => {
            setFileItem(procurementReply.item)
            setProcurementReply(null)
          }}
          onSaved={async () => {
            await refresh()
            setError('')
            setNotice(
              procurementReply.complete
                ? '到货日期已保存，可从附件补充到货资料'
                : '采购承诺已保存',
            )
          }}
        />
      )}
      {historyItem && (
        <NpiTrackingHistory
          key={historyItem.id}
          itemId={historyItem.id}
          api={api}
          onClose={() => setHistoryItem(null)}
        />
      )}
    </div>
  )
}
function Empty({
  title,
  detail,
  action,
}: {
  title: string
  detail: string
  action?: ReactNode
}) {
  return (
    <div className="npi-empty">
      <Boxes size={34} />
      <h3>{title}</h3>
      <p>{detail}</p>
      {action}
    </div>
  )
}
function DateCard({
  emptyLabel = '待回复',
  label,
  value,
  icon,
  note,
}: {
  label: string
  emptyLabel?: string
  value?: string | null
  icon: ReactNode
  note?: string
}) {
  return (
    <div className="npi-date-card">
      <div>
        {label}
        {icon}
      </div>
      <strong>{value || emptyLabel}</strong>
      <small>{note || ' '}</small>
    </div>
  )
}
