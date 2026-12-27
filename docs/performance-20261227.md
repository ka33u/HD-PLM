# HD-PLM 4.7.0 加载性能复测

2026 年 12 月 27 日 · 本机生产构建对比 · 基线 4.6.0（`0dcb5ee`）

**最明显的改善发生在网络较慢、多人一起打开首页以及项目增加时。** 模拟下行 10 Mbps、上行 5 Mbps、延迟 40 ms，登录后首次看到项目表格从 1,189 ms 缩短至 418 ms，再次打开从 1,191 ms 缩短至 254 ms。正常数据量下，8 并发的驾驶舱请求中位耗时降低 56%。已有缓存时，首屏 JS 和 CSS 的网络传输为零，项目数据仍实时请求。

原排查报告来自另一台运行 4.5.1 的 Windows 共享服务器。复测时该服务器健康接口连接超时，未对其执行升级、写入或清理。本表使用本机两套隔离构建和同分布的合成数据。服务器的 CPU 争用、实际网速及 Edge 首次启动时间需要在现场单独验收。

## 1. 测试范围与口径

- 使用 Node.js v25.6.1 单进程、PostgreSQL 16.13、Chrome 159.0.8154.113 和 1440 × 900 视口。数据库、测试账号和业务记录均独立生成。
- 常规场景有 18 个项目，其中 10 个在回收站，8 个在研项目分别有 43、70、62、51、41、51、59、60 条任务。可见 437 条，库中共 879 条，另有 1,025 行 BOM、1,153 条动态、496 条承诺历史。10 倍场景同比扩大项目数和总行数，单项目规模不变。
- 接口先预热，每项测 5 次，计从发起请求到接收全部字节的耗时，不含客户端解析。使用单独的未压缩请求测时间，再协商 `br, gzip` 测传输量。并发按同一管理员 5 批请求统计，8 并发共 40 个样本。P95 是 95% 请求可在该时间内结束的观测值。
- 已登录浏览器从导航开始计时，到表格出现且连续两帧页面无变化。切换模块从点击计时，到模块业务内容可见且连续两帧稳定。回环网络先冷启动 1 次，再取 3 次热启动中位数。限速用 Chrome 的网络模拟，每版新建 3 个浏览器上下文，每个测 1 次首次访问和 1 次重复访问。无固定 800 ms 等待窗口。不同场景间不直接比较毫秒数。

## 2. 首页与各部门入口

| 首页指标 | 4.6.0 | 4.7.0 |
|---|---:|---:|
| 回环网络首次打开，单次观测 | 104.4 ms | 100.8 ms |
| 回环网络再次打开 | 92.6 ms | 76.0 ms |
| 回环网络首次内容绘制，单次观测 | 44.0 ms | 52.0 ms |
| 模拟限速首次打开 | 1188.8 ms | 418.4 ms |
| 模拟限速再次打开 | 1191.0 ms | 253.9 ms |
| 首屏 JS 和 CSS 首次传输 | 735,073 B | 146,685 B |
| 首屏 JS 和 CSS 再次传输 | 735,073 B | 0 B |

资源采用浏览器 `transferSize`，包含估算的响应头大小。回环网络下单次首次绘制有波动，未观察到该指标提速。首次绘制和表格可用是不同时间点。

以下均为毫秒，箭头左侧为 4.6.0，右侧为 4.7.0。首次切换按表中顺序执行，采购和生产共用同一段代码。表中“首页”代表返回已打开的驾驶舱。

| 入口 | 回环网络重复切换 | 模拟限速首次切换 | 模拟限速重复切换 |
|---|---:|---:|---:|
| 新品项目 | 32.8 → 31.7 | 18.4 → 27.3 | 20.9 → 32.7 |
| 生产任务 | 31.6 → 31.5 | 83.2 → 82.1 | 82.6 → 82.4 |
| 采购管理 | 33.2 → 33.2 | 82.7 → 80.7 | 83.0 → 82.8 |
| 工艺管理 | 31.7 → 31.6 | 81.7 → 83.2 | 82.0 → 82.8 |
| 质量管理 | 32.7 → 33.6 | 83.0 → 81.2 | 83.7 → 82.0 |
| 流程与 SOP | 32.0 → 31.8 | 100.2 → 83.0 | 116.0 → 82.7 |
| 系统设置 | 33.0 → 33.4 | 83.2 → 99.5 | 82.3 → 82.8 |
| 项目回收站 | 32.5 → 32.3 | 83.6 → 82.6 | 82.5 → 80.8 |
| 首页 | 32.3 → 32.6 | 32.4 → 32.7 | 32.7 → 33.1 |

正常网络下，大部分导航切换耗时接近两帧。模拟限速时，系统设置首次需加载账号与部门管理代码，首次切换仍略慢。新版让模块代码和首批数据同时请求，并检查每轮导航中相同的 GET 地址只读取一次。中途离开页面、刷新或切换项目后不复用上一页的业务结果。

## 3. 驾驶舱容量与并发

| 场景 | 数据指标 | 4.6.0 | 4.7.0 |
|---|---|---:|---:|
| 8 个在研项目 | 原始 JSON | 362,099 B | 37,583 B |
| 8 个在研项目 | 协商压缩后传输 | 362,099 B | 4,921 B |
| 8 个在研项目 | 单发中位耗时 | 10.13 ms | 5.79 ms |
| 8 个在研项目 | 2 并发，每请求中位数 / P95 | 13.05 / 14.45 ms | 5.76 / 6.23 ms |
| 8 个在研项目 | 4 并发，每请求中位数 / P95 | 22.41 / 25.92 ms | 10.31 / 12.43 ms |
| 8 个在研项目 | 8 并发，每请求中位数 / P95 | 39.10 / 45.47 ms | 17.38 / 19.98 ms |
| 80 个在研项目 | 原始 JSON | 3,611,353 B | 357,200 B |
| 80 个在研项目 | 协商压缩后传输 | 3,611,353 B | 30,445 B |
| 80 个在研项目 | 单发中位耗时 | 62.78 ms | 23.64 ms |
| 80 个在研项目 | 2 并发，每请求中位数 / P95 | 92.68 / 104.56 ms | 33.12 / 35.69 ms |
| 80 个在研项目 | 4 并发，每请求中位数 / P95 | 162.68 / 193.22 ms | 55.75 / 58.42 ms |
| 80 个在研项目 | 8 并发，每请求中位数 / P95 | 301.71 / 357.85 ms | 100.28 / 108.32 ms |

## 4. 接口对照

接口省略公共前缀 `/api/v1/npi`。以 `/api/` 开头的条目是完整路径。4.6.0 对新查询参数返回原始完整数据。大小均为响应体字节，未包含 HTTP 头。耗时为常规数据量下未压缩的中位数。账号、登录、附件及很小的 JSON 不统一做动态压缩。

| 岗位 | GET 路径 | 耗时 ms 旧 → 新 | 原始大小 B 旧 → 新 | 新版传输 B |
|---|---|---:|---:|---:|
| 管理员 | `/dashboard` | 10.13 → 5.79 | 362,099 → 37,583 | 4,921 |
| 管理员 | `/meta` | 2.29 → 1.76 | 4,897 → 4,897 | 1,738 |
| 管理员 | `/workbench/manufacturing` | 9.74 → 5.04 | 362,099 → 37,583 | 4,921 |
| 管理员 | `/workbench/projects?kind=manufacturing` | 4.64 → 2.18 | 3,832 → 3,832 | 954 |
| 管理员 | `/workbench/projects?kind=procurement` | 3.79 → 2.00 | 3,820 → 3,820 | 938 |
| 管理员 | `/quality/projects` | 1.35 → 1.05 | 1,562 → 1,562 | 1,562 |
| 管理员 | `/process/projects` | 1.50 → 1.01 | 1,746 → 1,746 | 1,746 |
| 管理员 | `/guides` | 1.15 → 0.70 | 39,436 → 39,436 | 12,485 |
| 管理员 | `/process-guide` | 1.15 → 0.70 | 32,321 → 32,321 | 32,321 |
| 管理员 | `/departments` | 1.82 → 1.18 | 4,574 → 4,574 | 1,476 |
| 管理员 | `/project-trash` | 1.89 → 1.11 | 4,973 → 4,973 | 789 |
| 管理员 | `/projects/:id?view=workspace` | 5.28 → 3.56 | 109,242 → 54,992 | 5,779 |
| 管理员 | `/projects/:id` | 5.31 → 5.15 | 109,242 → 109,242 | 11,918 |
| 管理员 | `/projects/:id/bom/tree?format=compact` | 2.60 → 2.31 | 103,696 → 26,113 | 2,499 |
| 管理员 | `/projects/:id/bom/tree` | 2.57 → 2.10 | 103,696 → 103,696 | 3,724 |
| 管理员 | `/projects/:id/bom/reconciliation` | 3.20 → 1.64 | 87 → 87 | 87 |
| 管理员 | `/projects/:id/events` | 2.01 → 1.84 | 13,823 → 13,823 | 2,711 |
| 管理员 | `/projects/:id/issues` | 1.03 → 1.28 | 2 → 2 | 2 |
| 管理员 | `/projects/:id/kit-status` | 3.96 → 3.47 | 755 → 755 | 755 |
| 管理员 | `/projects/:id/lifecycle` | 1.34 → 1.54 | 161 → 161 | 161 |
| 管理员 | `/api/accounts` | 1.18 → 1.34 | 5,540 → 5,540 | 5,540 |
| 管理员 | `/api/accounts/history` | 0.89 → 1.04 | 13 → 13 | 13 |
| 管理员 | `/api/auth/me` | 0.56 → 0.71 | 193 → 193 | 193 |
| 管理员 | `/api/auth/register` | 0.42 → 0.57 | 755 → 755 | 755 |
| 设计 | `/dashboard` | 8.55 → 5.07 | 362,099 → 37,583 | 4,921 |
| 主管 | `/dashboard` | 9.24 → 4.80 | 362,099 → 37,583 | 4,921 |
| 生产 | `/workbench/projects?kind=manufacturing` | 4.98 → 2.22 | 2,910 → 2,910 | 814 |
| 采购 | `/workbench/projects?kind=procurement` | 3.93 → 2.76 | 3,820 → 3,820 | 938 |
| 生产 | `/workbench/projects?kind=manufacturing&projectId=:id` | 3.97 → 3.88 | 85,678 → 85,678 | 5,934 |
| 采购 | `/workbench/projects?kind=procurement&projectId=:id` | 3.72 → 3.50 | 29,550 → 29,550 | 2,867 |
| 生产 | `/workbench/projects?kind=manufacturing&projectId=:id&format=compact` | 3.80 → 3.03 | 85,678 → 60,394 | 5,128 |
| 采购 | `/workbench/projects?kind=procurement&projectId=:id&format=compact` | 3.42 → 2.91 | 29,550 → 26,307 | 2,723 |
| 质量 | `/quality/projects` | 1.08 → 0.86 | 1,562 → 1,562 | 1,562 |
| 工艺 | `/process/projects` | 1.11 → 1.04 | 1,746 → 1,746 | 1,746 |

### 接口兼容性与数据完整性

- 驾驶舱、项目列表和制造工作台默认提供进度、齐套、整机完成日期和待办摘要。依赖 `items` 的旧调用方请对 `/dashboard`、`/projects` 或 `/workbench/manufacturing` 加 `?include=items`。可传 `ids` 指定逗号分隔的项目编号 UUID，每批最多 100 个，服务端按账号重新过滤。展开物料待办使用 `?include=todos`。导出会按筛选结果每批读取 50 个项目，包含其他分页。
- `/projects/:id?view=workspace` 保留当前任务及汇总，历史与动态在对应标签下通过 `/promise-history`、`/events` 获取。无参数的项目详情保留完整结果。
- BOM 使用 `?format=compact`，每行只传一份。前端按层级展示，主表每页 100 行。完整平铺数据支持全表搜索、折叠和批量选择。单个超大 BOM 仍会随行数变大，本次 10 倍测试只反映项目数增长。对比历史版本按需取差异信息。
- 代码和样式按模块加载，构建时生成 Brotli 和 gzip 文件。带哈希的资源长期缓存，HTML 使用 ETag 校验。内网 HTTP 客户端可能只协商 gzip，实际传输量会略高于表内 Brotli 结果。业务 API 保持 `no-store`。

## 5. 数据库与监控

迁移 `0009_project_read_indexes` 在任务、项目动态、承诺历史上增加 4 项索引并更新统计。问题表已经有 `npi_issue_project`。下表取 10 倍数据中一个含 70 个任务的项目，执行 `EXPLAIN (ANALYZE, BUFFERS)`，每条查询各测一次。

| 查询 | 原计划 | 新计划使用的索引 | 执行时间 ms 旧 → 新 |
|---|---|---|---:|
| 按项目读取任务 | Sort / Bitmap Heap Scan / npi_owner_project | `npi_tracking_program_idx` | 0.075 → 0.049 |
| 最近 25 条项目动态 | Limit / Sort / Seq Scan | `npi_events_program_time_idx` | 0.406 → 0.008 |
| 按项目读取承诺历史 | Sort / Seq Scan | `npi_promise_program_time_idx` | 0.170 → 0.013 |

全局时间索引 `npi_events_time_idx` 用于按时间范围读取跨项目动态。计划取决于行数和过滤比例，全项目查询可能仍会走顺序扫描。

- 环境变量 `SLOW_REQUEST_MS` 默认 200，设为 0 可关闭。应用在响应生成较慢时记录 `slow_http`、方法、路由模板、状态、毫秒数和已知的响应长度。无长度头时大小记为 null。日志不含请求参数、凭据和业务正文。
- 保持单 Node 进程。跟踪 `pg_stat_user_tables` 中的死元组数量和上次自动分析时间。可在低峰、事务外执行 `VACUUM (ANALYZE) npi_tracking_items, npi_events, npi_promise_history;`。本次保留历史记录和附件，未调整全局 PostgreSQL 配置。
- 当项目继续增长，优先复测 8 并发 P95、首页当日活动量、超大单项目 BOM 和完整导出。历史归档需要另行确定审计保留期与恢复方式。

## 6. 升级与验收

先备份数据库、附件和 `.env`，记录旧版本。选用与现有服务相同的部署方式。在维护窗口暂停写入，避免在用户操作期间重建资源和建立索引。

**Node 源码部署** 在项目目录执行以下命令，每步成功后继续。

```sh
git pull --ff-only
npm ci
npm run build
node --env-file=.env dist/migrate.mjs
```

按原方式重启应用。若由服务管理器注入连接参数，请在相同环境运行迁移。**Docker Compose 部署** 在项目目录执行 `git pull --ff-only` 和 `docker compose up -d --build app`，容器启动脚本会运行迁移。保留原数据库和附件卷。

从 4.5.1 升级依次执行工艺迁移 0008 和索引迁移 0009，从 4.6.0 升级仅执行 0009。默认迁移会短暂阻塞相关表的写操作。如大表需要提前在线建立索引，可由数据库管理员逐条在事务外执行以下语句，然后检查 `pg_index.indisvalid` 以及列顺序，再运行常规迁移。普通小库可跳过此步。

```sql
CREATE INDEX CONCURRENTLY IF NOT EXISTS "npi_events_program_time_idx" ON "npi_events" USING btree ("program_id","created_at","id");
CREATE INDEX CONCURRENTLY IF NOT EXISTS "npi_events_time_idx" ON "npi_events" USING btree ("created_at");
CREATE INDEX CONCURRENTLY IF NOT EXISTS "npi_promise_program_time_idx" ON "npi_promise_history" USING btree ("program_id","changed_at");
CREATE INDEX CONCURRENTLY IF NOT EXISTS "npi_tracking_program_idx" ON "npi_tracking_items" USING btree ("program_id","created_at","name");

```

重启后检查 `/api/health` 返回 4.7.0，刷新旧标签页。浏览器网络面板检查新资源有 `Content-Encoding` 和 `immutable`，入口携带匹配的 `If-None-Match` 应返回 304。抽查不同岗位的数据范围、待办展开、BOM 搜索与批量回复、历史记录及跨页 Excel 导出。若部署异常，先停止写入并保留日志，恢复上一版应用与静态文件。跨工艺版本回退时先核对数据库备份与新增记录。

## 7. 复现

使用具有建库权限的独立 PostgreSQL 测试实例。配置 `TEST_DATABASE_URL` 指向名称以 `_test` 结尾的测试库。脚本每次创建独立的随机测试库，运行后保留供核对，建议使用可整体回收的测试实例。默认使用本机 Chrome，CI 使用 Playwright Chromium。

1. 执行 `npm ci`、`npm run typecheck`、`npm run build` 和 `npm run test:performance`。
2. 执行 `npm run bench:performance`，每次完成后另存 `runtime/bench.json`。其中包含浏览器资源、导航、角色接口、并发样本统计和执行计划。
3. 设 `BENCH_NETWORK=1` 重跑以模拟受限网络。取消该变量，再设 `BENCH_SCALE=10`、`BENCH_BROWSER=0` 重跑以测容量。默认 `BENCH_REPEATS=5`、`BENCH_BROWSER=3`。
4. 对照旧版本时，从本版复制 `tests/performance-benchmark.ts` 和 `tests/helpers/perf-data.ts` 到独立的 4.6.0 工作目录，构建旧应用并使用 `node --import tsx tests/performance-benchmark.ts`。分开运行，避免两版争抢 CPU。

回归涵盖 31 组脚本，含账号权限、工艺、质量、交付、流程、移动端和文件导出。两项需要私有 ERP 工作簿的样例未提供，按现有测试条件跳过。
