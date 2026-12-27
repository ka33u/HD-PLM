// SPDX-License-Identifier: AGPL-3.0-or-later
import { NpiMotorTypes } from './NpiMotorTypes'
import { NpiDepartments } from './NpiDepartments'
import { AccountManager } from '../accounts/AccountManager'
import { useMemo, useRef, useState } from 'react'
import { FileSpreadsheet, Plus } from 'lucide-react'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '../ui/Tabs'
import { NpiPagination, usePagination } from './NpiPagination'
import { moduleInfo, stageLabels } from './navigation'
import type { NpiMetadata } from '../../lib/npi/service'

type Template = NpiMetadata['templates'][number]
const compare = (a: string, b: string) =>
  a.localeCompare(b, 'zh-CN', { numeric: true })
export function NpiSettings({
  meta,
  api,
  onTemplate,
  readAccounts,
  onChanged,
  section = 'all',
}: {
  readAccounts?: <T>(path: string) => Promise<T>
  section?: 'all' | 'templates' | 'users'
  meta: NpiMetadata
  api: <T>(path: string, method?: string, data?: unknown) => Promise<T>
  onChanged: () => Promise<void>
  onTemplate: (template?: Template) => void
}) {
  const [activeTab, setActiveTab] = useState(
    section === 'templates' ? 'templates' : 'users',
  )
  const [accountsRevision, setAccountsRevision] = useState(0)
  const [departmentsRevision, setDepartmentsRevision] = useState(0)
  const [templateQuery, setTemplateQuery] = useState('')
  const [templateStatus, setTemplateStatus] = useState('all')
  const templateStart = useRef<HTMLDivElement>(null)
  const templates = useMemo(() => {
    const query = templateQuery.trim().toLowerCase()
    return meta.templates
      .filter(
        (t) =>
          (templateStatus === 'all' ||
            (templateStatus === 'enabled' ? t.enabled : !t.enabled)) &&
          `${t.name} ${t.config.sheetName} ${t.id}`
            .toLowerCase()
            .includes(query),
      )
      .sort((a, b) => compare(a.name, b.name) || compare(a.id, b.id))
  }, [meta.templates, templateQuery, templateStatus])
  const templatePage = usePagination(templates, 10, templateStart)
  return (
    <>
      <div className="npi-heading">
        <div>
          <h1>
            {section === 'all'
              ? '系统设置'
              : section === 'templates'
                ? '基础数据'
                : '系统设置'}
          </h1>
          <p>
            {section === 'all'
              ? '管理账号、部门协作、基础数据与导入模板。'
              : moduleInfo[section === 'templates' ? 'data' : 'settings']
                  .description}
          </p>
        </div>
        {activeTab === 'templates' && (
          <button className="npi-button" onClick={() => onTemplate()}>
            <Plus size={17} />
            新建导入模板
          </button>
        )}
      </div>
      <Tabs value={activeTab} onValueChange={setActiveTab}>
        {section === 'all' && (
          <TabsList aria-label="配置分类">
            <TabsTrigger value="templates">基础配置</TabsTrigger>
            <TabsTrigger value="users">账号与部门</TabsTrigger>
          </TabsList>
        )}
        <TabsContent value="templates">
          <NpiMotorTypes meta={meta} api={api} onChanged={onChanged} />
          <section className="npi-panel" aria-label="导入模板管理">
            <div className="npi-panel-title">
              <h2>BOM导入模板</h2>
              <span>
                筛选 {templates.length} / 共 {meta.templates.length} 个
              </span>
            </div>
            <div className="npi-settings-filters">
              <label>
                查找模板
                <input
                  type="search"
                  aria-label="搜索导入模板"
                  placeholder="名称 / 工作表 / 模板编号"
                  maxLength={200}
                  value={templateQuery}
                  onChange={(e) => setTemplateQuery(e.target.value)}
                />
              </label>
              <label>
                模板状态
                <select
                  aria-label="筛选模板状态"
                  value={templateStatus}
                  onChange={(e) => setTemplateStatus(e.target.value)}
                >
                  <option value="all">全部状态</option>
                  <option value="enabled">已启用</option>
                  <option value="disabled">已停用</option>
                </select>
              </label>
              <button
                className="npi-button secondary"
                onClick={() => {
                  setTemplateQuery('')
                  setTemplateStatus('all')
                }}
              >
                清除模板筛选
              </button>
            </div>
            <div ref={templateStart}>
              {templatePage.items.map((t) => (
                <div className="npi-settings-row" key={t.id}>
                  <FileSpreadsheet size={24} />
                  <div>
                    <strong>{t.name}</strong>
                    <small>
                      {t.config.sheetName} · 表头第{t.config.headerRow}行 ·
                      数据第{t.config.dataStartRow}行 · V{t.version} ·{' '}
                      {t.enabled ? '已启用' : '已停用'}
                    </small>
                  </div>
                  <button
                    className="npi-button secondary"
                    onClick={() => onTemplate(t)}
                  >
                    编辑映射
                  </button>
                </div>
              ))}
              {!templates.length && (
                <p className="npi-settings-empty">
                  没有匹配的导入模板，请调整搜索或状态筛选。
                </p>
              )}
            </div>
            <NpiPagination label="导入模板分页" {...templatePage} />
          </section>
          {section === 'templates' && (
            <section className="npi-panel" aria-label="业务基础定义">
              <div className="npi-panel-title">
                <h2>业务基础定义</h2>
                <span>当前业务规则</span>
              </div>
              <dl className="npi-definition-list">
                <div>
                  <dt>项目阶段</dt>
                  <dd>{Object.values(stageLabels).join(' → ')}</dd>
                </div>
                <div>
                  <dt>交付任务</dt>
                  <dd>所有BOM零部件、手工工装、BOM外零件、整机</dd>
                </div>
                <div>
                  <dt>物料完成口径</dt>
                  <dd>
                    全部BOM零部件和手工明细按实际完成情况统计，整机单独回复。
                  </dd>
                </div>
                <div>
                  <dt>齐套预测</dt>
                  <dd>
                    按影响齐套事项的承诺日期计算；待回复与换版待复核会标记预测不完整。
                  </dd>
                </div>
              </dl>
            </section>
          )}
        </TabsContent>
        <TabsContent value="users">
          <NpiDepartments
            api={api}
            revision={departmentsRevision}
            onChanged={async () => {
              setAccountsRevision((n) => n + 1)
              await onChanged()
            }}
          />
          <AccountManager
            readAccounts={readAccounts}
            embedded
            revision={accountsRevision}
            onChanged={async () => {
              setDepartmentsRevision((n) => n + 1)
              await onChanged()
            }}
          />
        </TabsContent>
      </Tabs>
    </>
  )
}
