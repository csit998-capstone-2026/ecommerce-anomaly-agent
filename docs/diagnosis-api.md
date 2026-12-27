# 诊断工作台 API

## 一键跑通

安装依赖后执行 `npm run demo:api`。它在随机本机端口创建独立服务，用真实 HTTP 请求演练一份合成日报。原报告缺少 11 月 4 日价格，预览示例值为 415。脚本故意改为 416，检查请求被拒绝，再提交预览值，检查复核结论转向排查转化下降。完成后关闭服务，平时工作台的任务和计数不受影响。

```bash
npm run demo:api
node examples/diagnosis-flow.ts --json
```

[完整请求示例](../examples/diagnosis-flow.ts)还会核对重试、回执、父报告、问答引用和服务读取次数。JSON 输出包含各步的状态码与 `X-Request-Id`。在本次示例中，2 个任务各读取 6 次，两次重放未多查，2 次回执核对成功。请求轮询次数随机器负载变化。

## 连接工作台

执行 `npm run demo`。所有接口由本地服务 `http://127.0.0.1:4173` 提供。服务只监听本机，响应禁用缓存。写入型请求只接受本机同源页面或未设置 `Origin` 的本地客户端。上传 JSON 最多 1 MiB。页面的每日 CSV 表单先在浏览器内转换为同一 JSON 契约，再调用下列接口；CSV 列名与业务口径见 [data-contract.md](data-contract.md)。这些接口只查询和诊断，不修改电商平台数据。

| 步骤 | 方法与路径 | 用途 |
| --- | --- | --- |
| 载入演示 | `GET /api/datasets/example` | 返回固定的完整合成数据集，`synthetic: true` |
| 导入预检 | `POST /api/datasets/validate` | 校验 JSON 契约，返回 `inputVersion`、店铺、SKU、窗口、指标覆盖率及冲突摘要。不会保存任务 |
| 开始诊断 | `POST /api/runs` | 接受与预检相同的 JSON，返回 `202`、`runId` 和 `statusUrl` |
| 查询回执 | `POST /api/runs/receipt` | 携带原键和意图版本，核实服务是否已经受理 |
| 取消 | `POST /api/runs/{runId}/cancel` | 正文为 `{}`，共享任务需要额外确认 |
| 任务历史 | `GET /api/runs` | 返回当前进程中的最近任务摘要 |
| 查看结果 | `GET /api/runs/{runId}` | 返回 `queued` / `running` / `completed` / `failed` / `cancelled`。完成后提供 `dashboard`、`report` 和 `supplementPlan` |
| 下载报告 | `GET /api/runs/{runId}/report` | 完成后下载完整 JSON。未完成返回 409，未知任务返回 404 |
| 下载简报 | `GET /api/runs/{runId}/brief` | 下载可打印的 HTML，复核时附上一版信息 |
| 补查预览 | `POST /api/runs/{runId}/supplements/preview` | 核对缺口、计算子版本，不创建任务 |
| 确认补查 | `POST /api/runs/{runId}/supplements` | 建立有父版本的复核任务，返回 202 |
| 运行状况 | `GET /api/operations` | 本进程各类计数、延迟窗口和最近异常，不包含商品明细 |
| 问答状态 | `GET /api/assistant/status` | 返回本地问答模式与支持的话题，不触发模型调用 |
| 报告问答 | `POST /api/assistant/messages` | 请求体为 `{ "message": "为什么销量下降？", "runId": "已完成任务的 runId" }`；返回固定模板答案和证据引用 |

### 先预检，后提交

下列命令在仓库根目录运行。读取同一份文件，保存返回的键用于此次请求对账。重新执行全部命令会生成新键。

```bash
server=http://127.0.0.1:4173
input=examples/synthetic-stockout.json
version=$(curl -fsS -H 'Content-Type: application/json' --data-binary "@$input" \
  "$server/api/datasets/validate" | node -p "JSON.parse(require('fs').readFileSync(0, 'utf8')).inputVersion")
key=$(node -p 'crypto.randomUUID()')
curl -fsS -H 'Content-Type: application/json' -H "Idempotency-Key: $key" \
  -H "X-Input-Version: $version" -H 'X-Run-Policy: reuse' \
  --data-binary "@$input" "$server/api/runs"
```

正常响应包含 `statusUrl`。先用它查询任务，等到 `completed` 后才下载结果。若提交后未收到响应，可以在同一终端核对本次键和预检版本。

```bash
curl -sS -H 'Content-Type: application/json' -H "Idempotency-Key: $key" \
  --data "{\"intentVersion\":\"$version\"}" "$server/api/runs/receipt"
```

| 标识 | 如何使用 |
|---|---|
| `X-Request-Id` | 每次 HTTP 请求单独生成，异常时在运行状况中定位。不要用来重试。 |
| `Idempotency-Key` | 一次意图一个键，重发相同任务时保持不变。可用字母、数字、点、下划线、冒号和短横线，1 至 128 位。不要写入客户信息。 |
| `X-Input-Version` | 预检返回的版本，绑定解析后的数据和来源声明。对象字段顺序不影响版本，观测数组顺序会影响。 |
| `runId` | 服务已受理任务的临时编号，定位结果、补查与问答。 |
| `X-Revision-Version` | 仅在补查确认时使用，值为预览返回的子版本 `inputVersion`。 |

**重放和共享**　同键同意图返回原任务，`replayed=true`。同键用于不同内容或跨接口返回 409。只有需要跨键共享时才发送 `X-Run-Policy`，并同时提供键和预检版本。新键与 `reuse` 可以加入同版本有效任务，`reuse` 响应字段为 `active` 或 `report`。新键与 `fresh` 会重新执行。未指定策略的独立任务不会自动加入共享。即使指定 fresh，同键重试仍先尝试重放。

**浏览器重试**　同一标签页中，同版文件或同一补查还有未确认编号时，点击重试仅查回执和原任务。服务重启后 404 无法区分未送达和已清除，页面保留提醒。用户明确忽略提醒后才会使用新编号。详见[断线演练与核对步骤](reconcile-first.md)。

**回执**　只传 `{"intentVersion":"…"}` 和原键。普通诊断使用预检版本，补查使用预览返回的 `intentVersion`。回执查询不会新建任务或延长保留时间。服务端只保存键摘要。工作台为同一标签页的未决请求暂存恢复信息。关闭页面前请确认已核对完成并下载必要报告。

### 补查的两次提交

**并发复核**　`202` 仅确认受理。页面暂存提交时的草稿及子任务关联，直到读到匹配的已完成子报告才清除所提交的那一版。若返回 `409 HAS_SUCCESSOR`，读取原报告的 `successorRunId`，按需跟进已经受理的复核。浏览器在同源页面间只传固定更新信号。信号仅触发 GET。未提交草稿只存在于各自页面，明确点击才带入直接子版仍缺的项目。详见[演练](two-window-review.md)。

只补本次 `supplementPlan.slots` 列出的指标和日期。冲突需查源，不能靠补一条记录覆盖有效值。每批至多 60 项，任一不合法则整批拒绝。超过 366 天的窗口请整理原表后重新导入。

1. 以原任务版本作为 `X-Input-Version`，将下方示例正文发给预览接口。本例只适用于 `GET /api/datasets/examples/gap` 产生的原任务。
2. 确认预览返回的日期、指标及数值来源。向确认接口发送相同正文和原版本，再带 `X-Revision-Version` 与新 `Idempotency-Key`。任一数值改动都需重新预览。
3. 根据新任务的 `statusUrl` 等待结果。在 `report.revision` 中核对父任务编号和原版本。父报告保持原样。已存在运行中或成功的子任务时，不允许再从该父版本分叉。若子任务失败或被取消，可重新核对原报告后再提交。

```json
{
  "source": "演示核对清单",
  "sourceUpdatedAt": "2024-11-04T22:15:00Z",
  "fetchedAt": "2024-11-04T23:59:00Z",
  "entries": [{"metric":"price","observedDate":"2024-11-04","value":415}]
}
```

### 异常恢复

| 现象 | 处理 |
|---|---|
| 连接中断、丢失受理响应 | 优先查询原回执。404 UNKNOWN_RECEIPT 只表示未找到受保护的键，不能断言从未执行。核对历史后再决定是否重试。 |
| 409 KEY_CONFLICT / HAS_SUCCESSOR | 确认意图和已建的后续任务。修改了输入就重新预检，不能直接沿用旧键。 |
| 409 SHARED_RUN | 共享任务还可能被他人使用。需要全部取消时，在取消接口带 `X-Confirm-Shared`，值为原任务编号。重复取消已取消任务可返回现状。 |
| 410 KEY_EXPIRED | 原记录已淘汰但键仍受保护。核对已存报告后决定是否用新键重做。 |
| 412 INPUT_CHANGED / REVISION_CHANGED | 重新预检或预览，展示新旧差异后再次确认。 |
| 413 / 422 / 428 | 分别检查 1 MiB 上限、输入字段或补查位置、缺失的版本与请求键。 |
| 429 | 按 `Retry-After` 等待。若为 SHARE_CAPACITY，先查看任务历史和共享情况，不能通过自动换键增加负载。 |
| 503 或任务失败 | 查看服务状态与任务的 `failureCode`。同键重放不会重跑已结束的失败任务。 |

默认最多保留 20 条记录，2 个诊断执行名额，最多同时接收 16 份请求体。排队、执行的时限分别为 120 秒。执行被取消或超时后，尚未结束的底层读取继续占用相应资源。默认最多 4,096 个键，任务结束后提供 10 分钟保护。只要原任务仍在内存，键就继续关联，已淘汰任务的键在保护期结束后可被清理。重启服务清空所有关联，不提供跨进程或跨重启的去重保证。

**运行状况**　`counts` 统计后台任务，`receipts` 统计对账，`sharing` 区分加入和复用，`adapters` 反映读取，`capacity` 说明排队和占用。任务最近 200 个样本按毫秒显示，适配器计时单位为微秒。HTTP 延迟窗口为最近 128 个已响应请求，最近异常保留 12 条。健康检查和运行状况本身不计入 HTTP 统计。HTTP 202 表示受理成功，诊断是否完成要看任务终态。

**单任务读取**　查询 `GET /api/runs/:id` 时，`readTrail.entries` 按开始顺序列出最近任务的前 32 次尝试或审批决定。`omitted` 单独计数超出的事件。每条仅含序号 `n`、指标 `metric`、路径 `route`、核对状态 `state` 和本次耗时 `us`。该字段不进入列表、任务回执、直接诊断、下载报告、问答或全局计数。

| 返回状态 | 应怎样理解 |
| --- | --- |
| `running`、`unfinished` | 进行中，或任务结束时工具尚未退出。无耗时。晚到结果不能改写终态，实际资源占用看 `/api/operations` |
| `verified`、`mismatch` | 返回内容与输入快照核对通过或不符。通过仍可能是空记录。已隔离时先核对来源与权限，保留原文件 |
| `error`、`aborted` | 工具失败或中断，不能作为已验证数据使用 |
| `approval`、`blocked` | 需要审批或已阻止，不发生读取。路径、耗时均为空 |

耗时从工具启动到批次核对结束，按微秒记录，不含排队及后续排名，不要把并行读取相加。路径为本地索引 `index`、逐行扫描 `scan` 或通用工具 `adapter`。同名指标的第二条不能单凭出现次数判断换路。若 `integrity.recovered` 有恢复但 `unresolved` 仍非零，不能据此发布。对应实测见[工具读取与问答](chain.md)。

预检仅返回概要。诊断报告含原始观测和证据，下载前确认存储位置。

`sourceDeclaration.synthetic` 仅记录提供者的 `true` / `false` / `null` 声明，`authenticated` 始终为 `false`。输出原因分数用于优先排查，不是经实验确认的因果概率。当前不含店铺平台接入、账号体系、长期存储或自动经营操作。

## 本地报告问答

`POST /api/assistant/messages` 接受 JSON，`message` 为非空字符串（最多 2,000 个字符），`runId` 可省略。省略 `runId` 时可询问 CSV/示例数据导入流程及诊断完成后的可提问范围；其他问法提示先完成诊断。任务不存在返回 404，任务尚未完成或失败返回 409。成功响应格式为 `{ "mode": "local-report", "answer": "…", "referenceIds": ["…"], "suggestions": ["…"] }`。`referenceIds` 仅包含该报告中算法生成的证据编号；可在报告的 `evidence` 中查找该编号及关联观测。用户自定义的观测编号不会在问答中回显。支持询问候选原因、证据、核查建议、数据缺口和概览；其他问法返回概览。未通过 `supported` 核验的报告不会给出确定原因或经营调整建议；通过核验也只提出优先排查方向，排序分数不是因果概率。

问答仅在本地使用结构化报告和固定模板，不读取环境密钥，不调用外部 API 或大模型，可以引用该报告中的汇总指标和证据编号。服务只限本机使用；`runId` 是临时任务定位符，**不是用户或租户授权凭证**。当前没有多用户鉴权，不应将该服务直接开放到外网或共享网络。

## 可核对的报告字段

报告中的 repair 事件列出 rerunTaskIds 和 preservedTaskIds。后者仅含失败时已经取得并保留的结果。context 事件紧邻 stop，展示估算预算和选入材料的数量。问答引用取自本次预算选入的证据，下载报告保留完整记录。前端使用任务编号和证据编号定位原始业务观测。dashboard.sources 按来源和指标汇总记录，latestUpdate 反映组内最近的实际时刻。

## 示例和实验的只读接口

| GET 路径 | 返回范围 |
|---|---|
| `/api/datasets/samples/01` 至 `/api/datasets/samples/06` | 只返回合成输入与来源声明，不返回剧本答案 |
| `/api/datasets/basket-example` | 订单量稳定而件单量变化的合成输入 |
| `/api/datasets/uci-example` | 已汇总的商品日销量，真实历史数据，无归因标签 |
| `/api/datasets/examples/gap` | 可补查价格的示例。另有 steady、joint、timing 和 weekday |
| `/api/datasets/uci/{sku}` | 目录内的单商品公开日汇总 |
| `/api/evaluations/operator` | 五模块配对对照与版本核验结果 |
| `/api/evaluations/read-repair` | 损坏读取结果的隔离和修复实验 |
| `/api/evaluations/completion` | 缺报日核对顺序、成本与反例 |
| `/api/evaluations/focused-questions` | 问答引用选择实验 |
| `/api/evaluations/sensitivity` | 销量筛查阈值与敏感性 |
| `/api/evaluations/mock-v1` | 固定合成主表的分母、配对成绩与源码指纹 |
| `/api/evaluations/extended` | 加强对照与首轮历史复核摘要。公开交易独立放在 publicReplay 中。来源过期时 sourceCurrent 为 false，文件缺失或版本不兼容分别返回 404 或 409 |
| `/api/experiments/replay/1` 至 `/api/experiments/replay/5` | 现场重算单例。M2 使用 budget=32、96、1024。M3 使用 condition=stale 或 condition=approval |

预检和结论共用冲突判断。同日同指标的新鲜有效读数出现分歧先重查，未解决时不确认原因。来源信息分开显示 error、missing、stale 和 conflicts。报告 salesSummary 含两期有效销量天数及日均变化。verification.orderCheck 出现时，basket_change 表示件单量变化需要怀疑转化归因，before_gap 表示前段判断不能外推至后续库存缺口。问答支持销量降幅和按候选查看反证。tokenAccounting 的 provided-counter 表示服务端提供了计数函数，命令 npm run demo 将其配置为本地 cl100k_base，未包括模型消息格式。
