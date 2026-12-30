# 店铺销量诊断 · 五人开发与数据流

店长问“最近 7 天为什么少卖了 3,000 件？”先核对全店账，再找出集中下跌的商品，按组查证，最后分别列出有依据的线索、不能解释初跌的变化和仍缺的证据。**销量差额可以核算，单个原因造成多少损失还不能确定。**

桌面版和 Node 使用同一套五模块代码。每个模块已有可以运行的默认实现，组员可以替换自己的算法，保留其他四个模块作为对照。[页面演示和对比口径](store-diagnosis.md)另有说明。

## 1. 从自己的模块开始

| 负责人 | 默认实现 | 可以独立改什么 | 单独验证 |
| --- | --- | --- | --- |
| Zheng Sitian · M1 | [异常检测与触发](../frontend/modules/m1-detection.js) | 波动阈值、群组补入、起跌日定位 | [m1.test.mjs](../frontend/tests/modules/m1.test.mjs) |
| Yan Zhuo · M2 | [规划、调度与恢复](../frontend/modules/m2-planning.js) | 任务共享、就绪队列排序、失效范围 | [m2.test.mjs](../frontend/tests/modules/m2.test.mjs) |
| Yan Han · M3 | [上下文管理](../frontend/modules/m3-context.js) | 去重、压缩、反证保留、预算分配 | [m3.test.mjs](../frontend/tests/modules/m3.test.mjs) |
| Li Yiheng · M4 | [多源分析与原因排序](../frontend/modules/m4-ranking.js) | 数值打分、文本证据选择、权重与排序 | [m4.test.mjs](../frontend/tests/modules/m4.test.mjs) |
| Li Zhen · M5 | [核验与定向补查](../frontend/modules/m5-verification.js) | 时间判定、缺口价值、选查和停止策略 | [m5.test.mjs](../frontend/tests/modules/m5.test.mjs) |

使用 Node.js 24。在仓库根目录运行下面的命令。第二、三行中的模块编号可替换。这四个命令只使用合成数据和本地代码，没有模型费用。

```sh
npm run demo:flow
node scripts/demo-flow.mjs M2
node --test frontend/tests/modules/m2.test.mjs
npm run test:modules
```

第一行打印整店流程。第二行返回合成示例中每次实际调用的 JSON，包含 `method`、`input` 和 `output`。例如 M2 有首轮和一次补查两条记录。输出较长时可重定向到仓库外的临时文件。打开 [index.html](../index.html) 就能看到同一套计算在页面上的结果。

## 2. 一次诊断如何完成

```mermaid
flowchart TD
  A["店长选近 3 天或 7 天，载入单店日报"] --> B{"日期、商品和销量完整？"}
  B -->|否| X["提示缺报或格式问题，保留原数据"]
  B -->|是| C["M1 核算销量差，筛查商品和群组"]
  C -->|无触发| R["店铺报告与原始记录"]
  C -->|有触发| D["M2 编排日报、共享快照和比较任务"]
  D --> E["公共取数层按本轮计划整理证据"]
  E -->|销量、库存、原文| F["M3 选择片段，附上已有回执"]
  E -->|同一批商品的数值指标| G["M4 计算候选分并排序"]
  F -->|入选证据与回执| G
  G --> H{"M5 核验，是否还能补查？"}
  E -->|可查范围、成本和阻断原因| H
  H -->|已足够、无记录或预算耗尽| R
  H -->|选出一条查询| I["M2 安排独立补查任务"]
  I --> J["公共取数层核对分组、记录和剩余预算"]
  J -->|成功才扣费，追加回执| F
```

**运行范围。** 入口 [app.js](../frontend/app.js) 从提问中确定近 3 天或 7 天，调用 [StoreDiagnosis.run](../frontend/diagnosis.js)。从数据导入到报告一次算完，点击“下一步”查看各阶段。修改时段、执行位、字符预算或补查上限会重新计算。窗口、数据源和回执只在本次调用内共享。

**两条证据路径。** 结构化数值独立提供给 M4，避免压缩文本时丢失销量分母。文本只能从 M3 选中的示例片段进入 M4。M5 只提出下一条补查建议，由 M2 安排，[公共取数层](../frontend/store-tools.js)负责读取。每次成功后，M3 带上全部回执，M4 重新排序，M5 再次核验。前面核对过的销量和首轮任务图保持不变。

## 3. 用同一份合成日报对账

下表来自内置合成日报的默认配置。对照期为 2026 年 6 月 1–7 日，本期为 6 月 8–14 日。参数为 `{span:7, slots:3, budget:640, limit:2}`。桌面版支持 3 或 7 天，1、3 或 6 个执行位，320、640 或 1,280 字符，以及 0、1 或 2 次补查。

| 环节 | 接到什么 | 实际交给下一步什么 |
| --- | --- | --- |
| 店铺输入 | 100 款商品，每款 14 行 | 10,000 → 7,000 件，少卖 3,000 件 |
| M1 | SKU-1001 从 456 件降至 213 件，跌幅约 53.3%，阈值 16% | 共 25 款触发。年中满减组 20 款少卖 2,200 件，华东一仓组 5 款少卖 1,100 件，其他 75 款多卖 300 件。两个异常组的起跌日都是 6 月 10 日 |
| M2 | 25 款的 SKU、分组和少卖件数，3 个执行位 | 25 个日报任务、2 个共享快照、25 个比较任务，共 52 个任务、18 轮。SKU-1001 等活动快照和本商品日报都完成后，在第 3 轮比较 |
| 公共取数与 M3 | 25 款的本期销量、库存和原文，首轮无回执 | 640 字符内使用 614，覆盖 25 款。保留 SKU-1001 的用券反馈和 SKU-1025 全期有货的反证 |
| M4 | 两组数值和入选片段。用券失败率由 2.0% 上升至 35.6% | 共 4 个候选。活动组用券异常数值分 84，文本权重 0.25，综合分 83。规则日期仍为空 |
| M5 首轮 | 用券异常 83 分，活动组少卖 2,200 件，可查记录成本 1 | 暂缓归因。优先值为 `(83 + 10) × 2200 / 1 = 204600`，建议 `rule/1` |
| M2 → 公共取数 → M3 | 只调度 `rule/1`，对应活动组 20 款商品 | 消耗 1 次，回执记录 `source.skuId=SKU-1001`、`source.observedDate=2026-06-08`、`date=2026-06-10`。前者为日报日期，后者为规则生效日 |
| M4 → M5 → 报告 | 保持原始窗口，加上这条回执再判断 | 用券异常仍为 83 分，时间核验变为“支持线索”。仓库 6 月 11 日才出现零库存，晚于初跌。两组的下单效率下降仍缺发生日期，保留未决项。预算还剩 1 次，但没有其他可查规则，停止 |

把 `limit` 改为 `0` 可复现另一条路径。规则生效日仍为空，用券线索暂缓归因。两次结果的差别来自新读到的证据，时间吻合本身不能证明因果。

## 4. 原始数据和字段分工

[CSV 读取器](../frontend/data.js)支持中英文表头。一次导入一家店，最多 500 款，桌面选择文件上限为 5 MB。以文件最新日期为截止日，每款取最近连续 14 个自然日，每天恰好一行。日期使用 `YYYY-MM-DD`。示例和 CSV 经过同一套计算，但来源标记不同。

| CSV 英文字段 | 内部字段与单位 | 哪些环节使用 |
| --- | --- | --- |
| `store_id`、`sku_id`、`date` | `shop`、商品 `id`、`date`，必填。编号按字符串保留 | 公共层确定唯一日报，各环节据此关联 |
| `units_sold` | `units`，必填，非负整数件 | M1 触发，M2 用少卖件数，M3 摘要，M4 数值分析，M5 核对组销量 |
| `name`、`campaign`、`warehouse` | `name`、`offer`、`warehouse`，可选 | 名称供页面展示。活动和仓库供 M1 分组，M2 按范围共享，公共层核对规则归属 |
| `paid_orders`、`visitors` | `orders` 笔、`visits` 访客日计数 | M4 计算 `合计订单 / 合计访客`，同一访客跨天可能重复 |
| `stock_on_hand` | `stock`，件 | M3 找库存反证，M4 统计零库存天数、覆盖率与首次零库存日期 |
| `price`、`promotion_active` | `price` 同一币种单价、`promo` 为 0 或 1 | M4 按上周同日比较价格和促销状态 |
| `coupon_attempts`、`coupon_failed` | `attempts`、`failed`，次数。成对提供，失败数不大于尝试数 | M4 用两期合计失败率生成用券候选 |
| `note` | `note`，客服或经营记录 | M3 可见原文，M4 仅对入选的合成示例文本加权。导入原文留在本地人工复核 |
| `change_date` | `change`，活动规则生效日 | 仅公共层保管。补查成功才以 `receipt.date` 交给 M3–M5 |

可选数字缺失用 `null`，已观测的零保留为数字 `0`。没有文本或未知日期用空字符串。成交件数缺报、日期断档、同一 SKU 同日重复或混店时拒绝导入。没有某项指标时跳过对应判断，库存允许部分覆盖并标记质量。

## 5. 五个模块的接口

每个入口只接收一个只读对象。所有入口共享 `scope = {shop, end, sample, span, dates, comparison}`，依次表示店铺、截止日、是否内置示例、时段长度、本期日期数组和对照日期数组。`dates[i]` 与 `comparison[i]` 正好相隔 7 天。模块返回新结果，不能修改输入。下表只列各自额外需要的字段，完整内容用第 1 节的命令查看。

| 入口 | 专用输入 | 输出及下游用途 |
| --- | --- | --- |
| `m1.detect` | `products[]` 包含 `id, ref, live, base, current, loss, fall`。逐日行只给日期、件数、活动和仓库 | 返回分组数组 `{type,label,onset,members[]}`。成员含 `id,threshold,single,collective`。保留未触发成员供全店对账。公共层按任一触发标志筛出商品，生成本轮组号 |
| `m2.plan` | 首轮 `items[]` 只含 `id,type,key,loss`，另有 `slots` 和 `query:null`。补查时 `items:[]`，`query` 带核准的组、SKU 清单、价值和成本 | `nodes[]` 含 `id,label,deps,products,weight,level`。`rounds` 给出执行批次，首轮另有 `fifo` 和 `baseline` 对照。`m2.affected(schedule, failedId)` 返回失效节点及后继 |
| `m3.pack` | `records[]` 含 SKU、组号、分组标签、代表标志、销量差及本期 `date,units,stock,note`。另有 `budget,receipts` | `pool` 全量片段，`fixed` 顺序放入对照，`kept` 入选片段，`used,chars,condensed` 记录用量和压缩情况。`receipts` 独立透传，未入选的原文不会交给 M4 |
| `m4.rank` | `groups[]` 包含组号、起跌日、两期统计 `a,b` 和逐日数值。`kept[]` 只含选中内容，`receipts[]` 只含成功补查的事实 | 返回排序数组。每项有 `groupId,key,title,numericScore,score,quality,weight,textIds,reason,date`。`textIds` 是被引用的入选 SKU，`date` 是经营事件发生日 |
| `m5.verify` | `groups[]` 只传 `id,type,label,onset,loss,base,current`。另有 `ranking,catalog,receipts,spent,limit`。`catalog` 只给查询元数据，不给答案 | `verdicts[]` 逐候选给出 `late,atBoundary,supported,decision`。`candidates[]` 提供查询编号与价值。`next` 每次只选一个编号，停止时为 `null` 且 `stop` 给出原因 |

[主流程](../frontend/diagnosis.js)拼装报告。`report.schedule` 保留初次计划，`report.context` 是最后一轮上下文。核验对象为 `review = report.review`。`review.initial` 和 `review.ranked` 分别是首次与最后一次核验结果。`review.trace` 记录每次实际补查的任务、来源以及前后变化。`review.remaining` 是仍未查到的规则日期，其他未决原因看 `review.ranked`。`report.flow` 提供本次调用顺序和数量摘要。

## 6. 联调时哪些数据必须一致

| 必须对齐 | 约定与常见错误 |
| --- | --- |
| 店铺、商品、日期 | 一条日报用 `(shop, SKU, date)` 定位。每次运行重新建立快照。切店、换期、重新导入都不能用上一次的组号或补查回执 |
| 销量符号与分母 | `loss = base - current`，正数表示少卖。页面净变化为 `-loss`。`fall = loss / base`，对照为零时为 `null`。组损失合计减 `offset` 等于全店损失，触发商品只入一组 |
| 分组和任务 | M1、M2 用 `JSON.stringify([type,label])` 区分同名活动与仓库，`solo` 用 SKU。后续 `group.id`、M3 片段的 `group`、M4/M5 的 `groupId` 指向同一组。`compare/<SKU>` 等待 `sku/<SKU>` 和适用的 `scope/<分组键>`。`deps` 是前置任务 ID，前置全部在更早的轮次完成，同轮任务数不超过 `slots` |
| 证据与日期 | M3 每款最多选一段，通过 `(SKU, text.date)` 回查原文。M4 只能引用同组入选来源。`onset` 为组首次明显下跌日，`source.observedDate` 为日志所在日报日期，`receipt.date` 为规则生效日。晚于初跌的事件只作后续线索 |
| 候选与分数 | 用 `(groupId, key)` 关联 M4、M5 和前后两轮，不能按排名位置连接。`key` 为 `coupon / stock / visits / orders / price / promo`。数值分和综合分范围为 0–100，质量与文本权重为 0–1。分数只用于排序 |
| 三种资源 | `slots` 控制并发位，`budget` 按 Unicode 码点计量且每段加 1 个分隔符，`limit` 控制补查次数。三者独立。结构化数值和回执不占文本字符预算 |
| 补查与停止 | 当前支持 `rule/<groupId>`，成本固定为 1。缺失、冲突、非对应活动或晚于截止日的记录不能读。每次成功只扣一次，不能重复、跨组或透支。无异常在 M1 停止，只有销量而无经营证据时保留销量事实并暂缓归因 |

[公共检查](../frontend/contracts.js)在模块交接时检查任务依赖、预算、引用、候选和补查条件。接口不合法时抛出带模块号的错误，方便定位改动。没有业务证据属于正常结果，不能用编造的日期补齐。

## 7. 如何只替换自己的策略

日常开发直接改自己模块的文件并刷新页面。做实验时也可以在自己的测试文件中用 `create` 注入一个函数，和默认版本共用输入。下面只把 M2 的调度顺序换成先进先出（FIFO），保留原任务图、执行位和其他四个模块。可直接在项目根目录运行。

```sh
node --input-type=module <<'JS'
import {create, modules, run, StoreData} from './frontend/store.mjs';

const data = StoreData.demo();
const fifo = create({m2: {plan(input) {
  const plan = modules.m2.plan(input);
  if (input.query) return plan;
  plan.fifo.rounds.forEach((batch,i) => {
    for (const task of batch) task.level = i+1;
  });
  return {...plan, ...plan.fifo};
}}});
console.log(run(data).schedule.first, fifo.run(data).schedule.first); // 2 10
JS
```

示例中首款完成时间从默认第 2 轮变为 FIFO 第 10 轮。两者总轮次都是 18，不能据此推断整体耗时缩短。

修改算法后，先跑本模块测试，再跑 `npm run test:modules`。需要新增字段、改变单位或增加候选类型时，同时更新公共检查、消费方、[联调测试](../frontend/tests/modules/pipeline.test.mjs)和本文。完整验收命令见[项目首页](../README.md)。

## 8. 当前实现范围

- 桌面版使用同步本地数据。调度轮次是模拟执行位，局部恢复计算受影响范围。公共读取只对本次导入的快照做范围、记录和成本检查，没有接入商家服务或线上鉴权。
- M3 当前使用字符预算。M4 用合成示例关键词和预设权重。M5 目前只能补查规则日期。新增模型、真实 Token 分词或新工具需要在对应模块和接口中显式接入。
- [单品研发代码](../src/agent/diagnose.ts)和 [M4 异步模型示例](../scripts/m4/README.md)继续独立运行。单品的 `caseId`、观测 ID、模型融合分与整店的组号、SKU 文本引用、百分制排序分口径不同，接入时要先做映射。现有示例和回归测试只能验证流程与数据传递，算法提升还需用独立标注和同口径对照评估。
