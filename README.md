# 电商经营异常诊断系统

CSIT998 小组项目。给定一家店、一个商品和两段日期，系统先判断日均销量是否明显下降，再按需读取访客、支付订单、库存、价格和促销记录。报告区分初跌原因和后续影响，列出支持证据、反证、缺失数据与下一步建议。

**示例 02** 中，5 月 28 日商品只卖出 59 件，当天库存还有 96 件。6 月 1 日库存才归零。系统据此把访客下降列为初跌线索，把断货列为可能的后续影响。切换到示例 04，库存和访客数据都不可用，系统会暂缓归因。

[五分钟演示讲稿](docs/midterm-rehearsal.md) · [两页答辩提纲](output/pdf/midterm-handout.pdf) · [五模块评审](docs/midterm-review.md) · [实验复现](docs/reproduction.md) · [验收记录](docs/validation-results.md)

## 运行与演示

使用 Node.js 24 和 npm。在仓库根目录运行以下命令，保持服务终端打开。

```bash
npm ci
npm run demo
```

| 入口 | 试一试 |
|---|---|
| [数据与诊断](http://127.0.0.1:4173/#workbench) | 运行 02、04 和「流量增长却少卖了」，比较销量、支付订单和件单量。也可导入[逐日 CSV 或 JSON](docs/data-contract.md)。 |
| 智能问答 | 完成诊断后问「主要证据有哪些？」或「有没有反对证据？」，点击引用回到原始观测。 |
| [算法实验](http://127.0.0.1:4173/#experiments) | 在 M1 至 M5 中选一行，点击「运行对照」。展开「进一步验证」查看加强对照和失败案例。 |

**无需安装的离线材料**　下载 [14 张实测截图演示](offline/diagnosis-offline.html) 和 [288 例交互复核页](offline/confirmation-report.html)，在本机浏览器打开 HTML 文件。复核页可按商品对照不同情景，下载去掉答案的 JSON 再导入工作台。重新生成用 `npm run demo:review` 和 `npm run demo:offline`，输出在 `dist/`，后者需要 Chromium。

当前版本是只读的本地诊断 Agent。问答使用已完成的结构化报告，不需要模型密钥。尚未接入大模型或店铺平台 API，未实现用户账户、在线审批和持久化。服务重启将清空任务。请勿将商家私有数据或密钥提交到公开仓库。

## 中期版本改动

- **数据与结论一致**　处理数据过期、重复观测和来源冲突，区分缺失库存与库存为零。编辑导入内容或切换任务后，重新核对预检状态与报告引用。
- **初跌与后续变化分开判断**　按同星期历史数据定位跌幅，检查断供前的转化，结合订单量和件单量核对销售变化。[查看订单反例](docs/order-accounting.md)
- **实验可以复核**　保留普通对照、加强对照、逐例结果、失败情景和代码指纹。分开报告诊断正确性、查询成本、预算超限与运行稳定性。

## 五个模块与成员分工

下表为项目分工。每项改进相对于指定基线，具体贡献以提交和 PR 为准。[相关方法](docs/related-work.md)介绍已有工作与项目改动的区别。

| 模块与负责人 | 算法改动 | 实测结果和边界 | 下一步 |
|---|---|---|---|
| [M1 调度与局部修复](src/algorithms/scheduler.ts) · Yan Zhuo | 按依赖调度，失败时只重跑受影响节点并复用其他结果 | 72 张图的节点调用从 819 降至 663。主要收益来自局部修复。[模拟等待实验](docs/m1-timing.md)中可恢复故障累计耗时减少 29.92% | 用真实工具延迟单独验证优先级策略 |
| [M2 动态上下文预算](src/algorithms/context-budget.ts) · Yan Han | 优先装入关键证据摘要，余量允许时补全文，支持本地精确分词 | 在相同正文预算下，关键项保留从 105/204 增至 119/204。用实际分词选取后，超限从 54/72 降至 0/72。[分词复核](docs/token-audit.md) | 核对完整模型请求的实际用量与反证覆盖 |
| [M3 工具调用决策](src/algorithms/tool-gate.ts) · Zheng Sitian | 组合权限、来源状态、范围和风险检查，重试前重新判断 | 108 个模拟请求中正确决策从 55 增至 108。状态变化时不应发生的读取从 42 次降至 0 次。[策略实验](docs/m3-challenge.md) | 用独立策略案例测误阻断、漏阻断和检查耗时 |
| [M4 多源证据排序](src/algorithms/ranking.ts) · Li Yiheng | 按时序、数据质量和反证调整候选原因得分 | 单因首位命中从 36/48 增至 48/48。混因前两位覆盖 20/24，简单时序对照达到 24/24。[混因复核](docs/m45-review.md) | 核验同时发生的变化，减少次因漏报 |
| [M5 结论核验与补查](src/algorithms/verification.ts) · Li Zhen | 按证据缺口和读取成本选下一项，证据冲突时允许暂缓 | 72 例定向补查共读取 285 次。原固定顺序为 310 次，共享销量检查后为 289 次。[加强对照](docs/m45-review.md)未证明稳定节省 | 在不同查询成本和数据源故障下测试停止条件 |

共同工作包括前后端开发、数据准备、系统集成、实验、报告与演示。下一阶段按[独立标注方案](docs/independent-validation-protocol.md)准备新样本，逐步接入获授权的匿名经营数据和只读平台接口。

## 诊断实验结果

[内部留出实验](docs/confirmation.md)覆盖 24 组模拟商品，每组 12 个情景。对可判断案例要求首因正确，对证据不足案例要求暂缓。同一商品内的情景相关，按商品分组计算区间。详见[首次存档](eval/results/confirmation-first.json)。

| 方法 | 正确决策 | 错误强结论 | 本可判断却暂缓 | 总读取次数 |
|---|---:|---:|---:|---:|
| 关闭四项业务核验 | 189/288（65.63%） | 42 | 57 | 1,375 |
| 默认诊断方案 | 240/288（83.33%） | 24 | 24 | 1,309 |
| 相同核验条件下按固定顺序查询并提前停止 | 240/288（83.33%） | 24 | 24 | 1,309 |

默认方案比基础组多判对 51 例。与固定顺序早停相比，正确数及总读取次数相同。48 次失败集中在两个情景。访客与支付率同时下降时，24 例过早给出单一解释。先降转化再提价时，24 例漏掉早期线索。

[事后消融](docs/confirmation-factors.md)在原样本上重跑 16 种配置。从完整版本分别关闭同日库存核对、同星期参照、断供前分段、订单核对，正确数分别减少 24、10、24、0。不同机制有交互，差异不能相加。[全部组合逐例记录](eval/results/confirmation-factors.json)

其他数据各有独立用途。

- [固定数据集 mock-v1](data/mock-v1/README.md)有 108 条开发输入、324 条评测输入和 6 份演示样本。M4 与 M5 共用 72 条经营输入。[五模块逐例结果](eval/results/mock-v1.json)
- [UCI 历史交易回放](docs/uci-replay.md)仅使用 60 个商品的日汇总，25 个达到降幅阈值。数据缺乏经营根因标签，用于检查销量口径与证据不足时的表现。合成实验的正确率不能外推到真实店铺。

## 测试与复现

[中期版本本机验收](docs/validation-results.md)通过 222 项单元及集成测试、29 项端到端测试。另完成 726 个接口任务、160 轮浏览器演练，以及 288 份输入从下载到重新导入的回放。回放全部复现归档，其中 240 次判断符合参考答案。

安装依赖后，第一次运行浏览器测试前安装项目指定的 Chromium。

```bash
npx playwright-core install --only-shell chromium
npm run verify:full
```

| 命令 | 用途 |
|---|---|
| `npm run verify` | 快速验收，覆盖单元、常规回归、固定评测、HTTP 和浏览器 |
| `npm run eval:extended` | 重算主表与加强实验，核对首次结果指纹 |
| `node scripts/confirmation.ts --check` | 复核首次留出的输入、标签和分数，保留原始存档 |
| `node scripts/confirmation-factors.ts --check` | 重新执行 4,608 次诊断并与消融存档比对 |
| `npm run check:rehearsal` | 比对连续验证记录和当前代码指纹，不重复运行长测 |

补充命令和各实验分母见[复现说明](docs/reproduction.md)。`npm run dev` 使用启发式 Token 估算，`npm run demo` 启用本地分词计数。命令行可直接运行 `npm run diagnose -- examples/synthetic-stockout.json`。自有文件请按[数据契约](docs/data-contract.md)准备。

## 规格与接口

[需求规格](specs/001-single-sku-sales-diagnosis/spec.md) · [技术设计](specs/001-single-sku-sales-diagnosis/technical-design.md) · [系统架构](specs/001-single-sku-sales-diagnosis/architecture.md) · [接口说明](docs/diagnosis-api.md) · [界面说明](web/README.md)

可通过 `POST /api/datasets/validate` 预检输入，`POST /api/runs` 提交诊断，`GET /api/runs/{runId}/report` 下载报告。通过 `POST /api/assistant/messages` 围绕已完成的报告追问。旧的同步接口与合成示例仍然可用。

### 本地服务的运行边界

服务只监听 `127.0.0.1`，上传接口接受同源页面或本地命令行请求。`POST /api/diagnose-dataset` 校验店铺、SKU、时间窗、指标单位、整数计数、带时区时间戳和逐日记录唯一性；请求正文最多 1 MiB，读取超时 10 秒。格式错误、超限、媒体类型错误分别返回 400、413、415，未预期的服务错误返回 500。上传数据只在本次请求内处理。问答接口只读取已完成的内存报告，当前不会向外部模型发送数据；将来接入模型时应由后端保存密钥并控制传入模型的报告内容。

任务接口可用相同 JSON 调用 `POST /api/runs`，获得 `202`、`runId` 与 `statusUrl`；随后通过 `GET /api/runs` 查看列表，或 `GET /api/runs/{runId}` 查看排队、运行、完成、失败状态及完成后的报告。默认最多保留 20 条任务、同时运行 2 条，容量满且全是未结束任务时返回 429。任务和报告只保存在服务进程内，重启后清空。

导入结果的 `sourceDeclaration.synthetic` 为 `true`、`false` 或 `null`（未声明），`authenticated: false` 表示来源未经平台认证。多个来源在同一天同一指标给出冲突数值时，趋势接口将该值留空并在 `series[].metricStates` 中标为 `conflict`，避免图表随机选取一条记录。诊断算法仍保留全部原始观测和来源冲突证据。

Agent 对每次只读工具查询设默认 30 秒上限，支持 `AbortSignal` 协作取消；超时不会重试仍可能运行的调用。普通暂时失败在修复预算内重试；冲突或低质量指标最多定向复查一次，新批次通过完整校验后才替换旧数据。补查失败或预算耗尽时返回“证据不足”及原因。核验结论前还要求销量相对基线至少下降默认 10%（可配置的业务筛查阈值），避免把微小波动判断为异常。当前 JSON 适配器是内存只读快照；真实电商平台 API、用户认证和持久化任务队列尚未接入。

## 系统层级

```mermaid
flowchart LR
  UI[问答、诊断和实验界面] --> API[只读 API]
  API --> Agent[Agent 观察-决策-查询-核验循环]
  Agent --> M1[1 依赖图调度与局部修复]
  Agent --> M2[2 动态上下文预算]
  Agent --> M3[3 工具调用门控]
  Agent --> M4[4 多源证据原因排序]
  Agent --> M5[5 结论核验与定向补查]
  M3 --> Tools[只读业务数据工具]
  Tools --> Data[销量/访客/支付订单/库存/价格/促销记录]
  M5 -->|补查建议| M3
  Agent --> Report[证据和排查建议]
```

### 代码目录

| 位置 | 作用 |
| --- | --- |
| `src/domain` | 单 SKU、两个时间窗、指标、证据和结论的契约与数据校验 |
| `src/data` | 确定性的合成数据、JSON 导入校验与只读查询适配器 |
| `src/algorithms` | 五个模块的算法实现 |
| `src/agent` | 有查询上限的 Agent 状态循环；每次补查再次经过工具门控 |
| `src/server.ts`、`web` | 本地 HTTP API 与中文可视化 |
| `eval`、`test` | 基线/消融/鲁棒性实验与单元、集成测试 |

## 实验与限制

实验方案见 [`docs/evaluation-plan.md`](docs/evaluation-plan.md)，创新性审计见 [`docs/innovation-audit.md`](docs/innovation-audit.md)，下一轮盲测与标注流程见 [`docs/independent-validation-protocol.md`](docs/independent-validation-protocol.md)。早期 48 个合成案例中 12 个用于初期开发，36 个用于固定评测；后者已被用于集成调试，**不再视为完全未接触的盲测集**。实验包括普通基线、逐项消融、逐例输出和配对区间。合成数据的高分只证明代码对这些已定义场景有效，不能代替真实店铺数据、独立人工标注或学术新颖性检索。

本版不自动执行补货、调价、投放等经营操作。真实数据接入时应先取得授权并核对指标口径、时区、更新周期和权限范围。

## 界面设计来源

界面设计参考了 MIT 许可的 [nextlevelbuilder/ui-ux-pro-max-skill](https://github.com/nextlevelbuilder/ui-ux-pro-max-skill)。本仓库保留由其辅助生成的 [设计规范](design-system/commerce-diagnosis/MASTER.md)，下载的上游 skill 保存在本地 `.agents/skills/`，不随本项目代码重新分发。首页采用简洁的聊天布局；数据导入反馈、时序图和实验结果分别保留在独立视图。
