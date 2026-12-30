# 电商经营异常诊断系统

CSIT998 小组项目。店长问“为什么我们店铺最近 7 天的销量下降了？”系统先核对全店销量与上周同期的差额，再找出值得一起调查的商品，汇集证据、核对时间，给出可以复核的线索和下一步行动。

**桌面演示 V1**　下载仓库并解压，用桌面浏览器直接打开根目录的 [index.html](index.html)，保留同级 [frontend/](frontend/) 文件夹。点击「开始诊断」走完五步，在「创新与对比」切换模块。支持示例、导入本地 CSV 和导出文本报告，无需安装、启动服务或提供密钥。GitHub 文件页仅显示源码。

## 当前五人分工

| 模块 | 负责人 | 本轮任务与改进方向 |
| --- | --- | --- |
| M1 异常检测与触发 | Zheng Sitian | 同星期基准、自适应波动阈值与活动或仓库群组触发 |
| M2 任务规划与动态调度 | Yan Zhuo | 跨商品共享依赖图、就绪任务优先级与局部恢复 |
| M3 上下文管理 | Yan Han | 关键证据与反证保留、分级压缩和动态 Token 预算 |
| M4 混合式多源证据分析与异常原因排序 | Li Yiheng | 数值与文本双分支、质量感知的动态权重和候选排序 |
| M5 结论核验与定向补查决策 | Li Zhen | 核验、按价值与成本选查、权限与预算门控、再核验和停止 |

**工具调用是公共能力。** M1 负责异常检测与触发。M5 发现缺口后交给 M2 安排补查，返回的数据经过 M3、M4 后再由 M5 核验。详见[当前分工、输入输出、演示步骤和验证边界](docs/store-diagnosis.md)。

首版在浏览器里计算示例和本地数据，未连接生产工具、模型或现有后端。页面对比只反映当次输入，算法效果还需独立验证。已有的 [M4 混合分析代码](scripts/m4/README.md)仍可单独运行。

---

## 已有工作台与历史实验

以下介绍原有实现、实验和排练材料。原材料沿用当时的编号，当前成员职责以本页上方的分工为准。原有的 `npm run demo` 仍启动原服务。

给定一家店、一个商品和两段日期，系统先判断日均销量是否明显下降，再按需读取访客、支付订单、库存、价格和促销记录。报告区分初跌原因和后续影响，列出支持证据、反证、缺失数据与下一步建议。

**示例 02** 中，5 月 28 日商品只卖出 59 件，当天库存还有 96 件。6 月 1 日库存才归零。系统据此把访客下降列为初跌线索，把断货列为可能的后续影响。切换到示例 04，库存和访客数据都不可用，系统会暂缓归因。

[五分钟演示与分工](docs/operator-rehearsal.md) · [两页答辩提纲](output/pdf/defense-board.pdf) · [操作说明](web/README.md) · [接口与重试](docs/diagnosis-api.md) · [实验复现](docs/reproduction.md) · [双人复核](docs/reviewer-guide.md) · [双窗口补查](docs/two-window-review.md) · [断线恢复](docs/reconcile-first.md)

## 历史五人答辩材料

组员可以直接下载[完整排练包](output/team/team-rehearsal.zip)，解压后先看「先读我」。包内有五人讲稿、五份带行号的源码摘录、五张 CSV 实验证据表和两个离线页面。讲稿按项目分工编排，每人一页，代码行号对应版本 `af84f3fb`。

- [可编辑讲稿（Word）](output/team/team-handout.docx)和[打印版（PDF）](output/team/team-handout.pdf)按模块说明算法原理、实现入口、对照实验和答辩追问。
- 打开 `diagnose.html` 运行合成示例 02，核对初跌与后续缺货。可对照[示例 02 经营简报（PDF）](output/team/sample-02.pdf)或[简报网页文件](output/team/sample-02.html)。
- 打开 `defense-board.html` 查看各模块的存档对照。要现场运行单例对照，请按下节启动服务，进入「算法实验」。模拟数据用于比较方法，不能据此推断真实店铺的归因准确率。

## 运行与演示

使用 Node.js 24 和 npm。在仓库根目录运行以下命令，保持服务终端打开。

```bash
npm ci
npm run demo
```

| 入口 | 试一试 |
|---|---|
| [数据与诊断](http://127.0.0.1:4173/#workbench) | 运行 02、04 和「流量增长却少卖了」，比较销量、支付订单和件单量。也可导入[逐日 CSV 或 JSON](docs/data-contract.md)。 |
| [多商品巡检](http://127.0.0.1:4174/#workbench) | 用 `npm run desk` 启动。点「多商品巡检 → 用示例体验」，比较晨光杯和保温壶。最多勾选 5 款，每款分别预检、诊断和核对回执。可[离线读档](offline/round-review.html)并用[原表](examples/store-round.csv)核对。[操作和排序实验](docs/store-rounds.md)。 |
| [跟进台账](http://127.0.0.1:4174/followup) | 在同一[跟进版](docs/followup.md)诊断并登记。查看今天复查、[一次关联连续补查](docs/followup.md#连续两次补查一次关联)、办结或重开。 |
| 智能问答 | 完成诊断后问「主要证据有哪些？」或「有没有反对证据？」，点击引用回到原始观测。 |
| [算法实验](http://127.0.0.1:4173/#experiments) | 在 M1 至 M5 中选一行，点击「运行对照」。展开「进一步验证」查看加强对照和失败案例。 |

**离线直接用**　下载[单文件诊断工作台](offline/diagnose.html)后双击打开。可导入、追问、核对逐日引用、补录缺报、打印和复读旧报告。试试「补查一天的价格」，先看初跌当天价格缺失，再假设补入 415 元，比较前后。见[离线操作](docs/standalone.md)和[1,596 份对照](docs/local-parity.md)。

**一次补齐六天库存**　点「补回六天库存 → 核对并补充缺报日期 → 试用核实表」，在 28 天中只带入缺少的 6 个零值。确认后查看判断怎样改变。附[合成原件](examples/stock-gap.json)、[库存核实表](examples/stock-check.csv)和[实操步骤](docs/standalone.md#六天库存都没报怎样少填几遍)。

**手头只有仓库日报**　跟进版在报告的补充记录区点「用另一张日报核对」，先看日期、数值及原表行号，再带入空草稿。库存顺序试算未达到节省核对次数的要求，默认保留原清单。[七种顺序对照、反例和并发验证](docs/stock-priority.md)。

**隔天继续补查**　补查完成后点击「保存两版对照」。下次从首页打开这份对照，询问「补查后结论有什么变化？」。文件含两份原件和两份报告，未加密。[472 次补查的跨入口核对](docs/revision-pairs.md)记录了连续缺报时只补一天仍然不够的情形。

**试算证据篇幅**　在离线工作台的首个示例中展开「本次运行记录 → 试算问答证据的篇幅」。把 32 调到 48，点一条反证查原始记录。见[八种计数方法与编号压力实验](docs/compact-count.md)。

**离线演示资料**　将 [25 张实际操作截图](offline/diagnosis-current.html) 和 [五模块配对复核页](offline/defense-board.html) 下载到本机，双击打开。前者按业务、补查、算法单例、实验对照分为四段。后者可换条件、查看分母、负面结果和计算过程。历史版本的 [14 张截图](offline/diagnosis-offline.html) 与 [288 例首轮记录](offline/confirmation-report.html) 单独保留。

**接口演示**　`npm run demo:api` 会在独立端口演练并发重试、补查预览、改值冲突、父子报告和回执核对，随后关闭。该命令不需要 Chromium。完整代码见[实际请求流程](examples/diagnosis-flow.ts)。

诊断 Agent 只读经营数据。问答使用已完成的结构化报告，不需要模型密钥。尚未接入大模型或店铺平台 API，未实现用户账户或在线审批。服务重启将清空诊断任务。跟进版只在本机 SQLite 保留确认登记的摘要和处理历史，未加密。请勿将商家私有数据、台账或密钥提交到公开仓库。

## 店铺操作流程

1. **选商品**　导入[中文日报样例](web/data/multi-product.csv)。浏览器先按店铺和商品分组，排除缺报等不可比较的情况，按少售件数列出优先核对项。只发送选中的商品和时间段。
2. **核对可比性**　预检指出缺失日期、口径冲突和过期来源。用有效日核对销量、支付转化与件单量。可打开星期构成、[首次下跌日期复核](docs/onset-review.md)和[可比日销量拆解](docs/sales-mix.md)。首次命中某天并不说明当天出现的变化就是经营原因。
3. **确认新证据**　运行「关键日期缺少价格」，核对 11 月 4 日价格，预览示例值 415 后确认。系统建立关联的新任务并重新诊断，上一份报告保留原判断。没有可信数据时，可先导出核对清单。
4. **复查和交接**　沿证据引用查看逐日观测。简报适合打印，完整 JSON 可生成[双项证据便笺](docs/question-handoff.md)。断线先查回执。遇到慢请求或异常，再打开「运行状况」看排队、读取、复用和最近异常。

## 历史模块与实验对应关系

下表沿用原实验编号，供复核历史实现。每项改进相对于指定基线，具体贡献以提交和 PR 为准。[相关方法](docs/related-work.md)介绍已有工作与项目改动的区别。

| 模块与负责人 | 核心算法改动 | 相同条件下的实测 | 适用范围和下一步 |
|---|---|---|---|
| [M1 调度与局部修复](specs/002-operator-reliability/m1.md) · Yan Zhuo | 按依赖就绪补位，核对读返回的快照和范围。局部失效时只重跑受影响部分 | [188 组可恢复故障](eval/results/repair-study.json)中，整体重做与局部修复均恢复 188 组，实际读取 1,476 → 1,080 | 只有 12 份底层输入。关键路径在四节点流程没有提速，需验证更多真实依赖结构 |
| [M2 动态证据预算](specs/002-operator-reliability/m2.md) · Yan Han | 将证据的省略、摘要、全文纳入同一预算，兼顾首项支持与反证，用本地分词器核算 | [32 Token 条件](eval/results/evidence-study.json)下，223 份有双向证据的报告，同时保留 145 → 175 份。两种方法均无正文超限 | 对照为按类别平衡。下一步核对完整模型请求的上下文开销 |
| [M3 工具调用决策](specs/002-operator-reliability/m3.md) · Zheng Sitian | 先检查权限、范围、数据状态，再在同一快照的可用路径中联合考虑成功率与成本。重试前重新检查 | [12,288 次模拟请求](eval/results/routing-study.json)中，相对可靠性优先，平均成本 6.2447 → 4.3241，成功率 88.55% → 88.40% | 本地有索引与扫描两条路径。成功率代价需公开，下一步核对[关联故障风险](docs/paired-routing.md) |
| [M4 多源证据排序](specs/002-operator-reliability/m4.md) · Li Yiheng | 对齐同星期的可比日，结合订单与访客核对转化，区分先下跌、后提价与同期变化 | [960 个压力条件](eval/results/operator-study-first.json)均读六项指标，正确决定 807 → 900，错误归因 93 → 47 | 正常、暂缓也参与判分。下一步用独立标注核对混因、缺日和低日销量 |
| [M5 结论核验与补查](specs/002-operator-reliability/m5.md) · Li Zhen | 根据已知证据、缺口、竞争解释和成本确定下一次查询，达到核验条件后停止 | [同候选固定顺序对照](specs/002-operator-reliability/challenge.md)下，最多补查 4 次，两者均对 947/960。读取 3,831 → 3,776，模拟成本 8,962 → 8,446 | 最多补查 2 次时正确数 712 → 729。缺报日选择可能多查，需逐条件对比 |

共同工作包括前后端、数据准备、系统集成、测试和报告。代码位置、可运行单例、每项负面结果及演示顺序见[答辩指南](docs/operator-rehearsal.md)。[旧版五项说明](docs/midterm-review.md)保留早期基线与首轮结果。

**运营试算**　示例 02 展开「访客恢复试算」。按同星期比较，只补有货日缺少的 2,839 人次，以当前购买水平折算约 564.17 件，仍差 2,096.83 件。若新增访客购买水平减半，增量仅约 282.09 件。[按天核对与模拟验证](docs/visitor-recovery.md)说明哪些场景不能算，以及星期修正为何没有采用。

**问答演示**　在智能问答运行合成示例，点「自选两项对照」，勾选访客和支付转化。界面会标出尚未查询的支付订单，点引用能回看原始记录并返回同一条回答。详见[工作台操作](web/README.md)。

**同一张日报要查几次**　`npm run demo:fixed` 复现 M5 的[固定报表复查实验](docs/fixed-review.md)。最多补查 4 次时，2,556 份已知输入少读 197 次，经营内容保持一致。遇复查就停会让 17 份报告漏查指标。该策略需要额外计算，仅在实验命令中启用。

**证据取舍实验**　打开[离线交接页](offline/question-review.html)，把 32 Token 切换到 64 Token，核对促销变化为何会影响转化判断。[1,209 份报告的配对实验](docs/question-handoff.md)中，新方法保留原有引用，双项覆盖与按题过滤持平，低于短句优先。目前只在交接工具提供。

**核对逐日数值**　打开[逐日复核示例](offline/value-review.html)，选中“缺货记录晚于销量开始下降”，核对两天的库存。把总上限从 1,024 调到 768，观察关键反证为何消失。[完整正文实验](docs/value-prompt.md)中，主条件下共享分段比独立分段多保留 154 份完整对照，与整体择优持平。扩展到[每天换源](offline/source-review.html)时，另 69 个商品的 897 份回放中，允许循环来源表比逐日来源表多保留 182 份完整对照。固定与不规则来源下这一步持平。

**故障演示**　运行 `npm run demo:paths`，在同一个商品上比较销量缺行后允许扫描和需要审批的两种结果。用 `npm run check:paths` 重放 1,608 个本机任务。每档预算的 115 对可恢复故障中，76 对减少读取，39 对持平。详见[工具、恢复和追问的联合复核](docs/chain.md)。

**同价重试**　打开[库存读取推演](offline/retry-review.html)，把编号从 20 换到 21，再调高 C 的报价。确认批每种条件 20,480 次模拟请求。新方案在同组共同故障时多成功 118 次，独立故障时少成功 28 次，两种条件均无单次加价。正式服务仍只提供索引和扫描。[算法、费用和反例](docs/retry-budget.md)。

**首个方向能解释全部下降吗**　打开[单一解释复核页](offline/direction-review.html)，选「期末连续缺货」。原报告先查访客，试算只能补回 124 件缺口中的约 56.72 件，还需要核对库存。跟进版工作台也可直接展开复核。[3,240 例对照实验](docs/direction-review.md)中，定向复核减少了错误强判断，漏答却多了 79 例。保留原判断，仅按需展示提醒。

## 诊断实验结果

**当前压力集**　[48 个合成商品，每个 20 种情景](eval/results/operator-corpus.json)。评价目标为选对首要方向、在依据不足时暂缓、或识别正常变化。原流程 782/960，单独改进时序或补查均为 853/960，合用 947/960。组合方案还有 13 个偏差，9 个可判案例暂缓，另有 4 个正常情景被暂缓。按商品对配对差值做 2,000 次重采样，组合方案较原流程增加 17.19 个百分点，描述性区间为 16.15 至 18.13 个百分点。同一商品的多种情景不作为多个独立商品。

**含下单波动的检验**　[96 个模拟商品与两个错误示例](docs/market-review.md)。固定读取六项时，M4 核对时序的正确决定从 911 提至 956/1,248，低流量层两版持平。M5 最多补查四次时，同候选固定与自适应顺序均为 950/1,248，后者少读 26 次。仍有 114 个与主判据不符的强判断。不能将这批结果和 960 例合并。

**旧题回归**　[同一批 288 例新旧结果](eval/results/operator-regression.json)从 240 → 288 个正确决定，读取从 1,309 增至 1,343 次。这批题已经用于排错。新版本回放一致与首轮留出成绩需要分开报告。

### 历史版本的首次留出

[内部留出实验](docs/confirmation.md)覆盖 24 组模拟商品，每组 12 个情景。对可判断案例要求首因正确，对证据不足案例要求暂缓。同一商品内的情景相关，按商品分组计算区间。详见[首次存档](eval/results/confirmation-first.json)。

| 方法 | 正确决策 | 错误强结论 | 本可判断却暂缓 | 总读取次数 |
|---|---:|---:|---:|---:|
| 关闭四项业务核验 | 189/288（65.63%） | 42 | 57 | 1,375 |
| 默认诊断方案 | 240/288（83.33%） | 24 | 24 | 1,309 |
| 相同核验条件下按固定顺序查询并提前停止 | 240/288（83.33%） | 24 | 24 | 1,309 |

当时的默认方案比基础组多判对 51 例。与固定顺序早停相比，正确数及总读取次数相同。48 次失败集中在两个情景。访客与支付率同时下降时，24 例过早给出单一解释。先降转化再提价时，24 例漏掉早期线索。

[事后消融](docs/confirmation-factors.md)在原样本上重跑 16 种配置。从完整版本分别关闭同日库存核对、同星期参照、断供前分段、订单核对，正确数分别减少 24、10、24、0。不同机制有交互，差异不能相加。[全部组合逐例记录](eval/results/confirmation-factors.json)

其他数据各有独立用途。

- [固定数据集 mock-v1](data/mock-v1/README.md)有 108 条开发输入、324 条评测输入和 6 份演示样本。M4 与 M5 共用 72 条经营输入。[五模块逐例结果](eval/results/mock-v1.json)
- [UCI 历史交易回放](docs/uci-replay.md)仅使用 60 个商品的日汇总，25 个达到降幅阈值。数据缺乏经营根因标签，用于检查销量口径与证据不足时的表现。合成实验的正确率不能外推到真实店铺。

## 测试与复现

建议先复核固定材料，再在隔离副本运行常规验收。两条命令均在项目 `dist/` 下新建独立目录，结束时清理。请勿在验收期间编辑源码或材料。详见[复现说明](docs/reproduction.md)。

安装依赖后，第一次运行浏览器测试前安装项目指定的 Chromium。

```bash
npx playwright-core install --only-shell chromium
npm run check:release
npm run verify:full
```

| 命令 | 用途 |
|---|---|
| `npm run verify` | 快速验收，覆盖单元、常规回归、固定评测、HTTP 和浏览器 |
| `npm run demo:values` · `npm run demo:sources` | [逐日材料](offline/value-review.html)和[来源轮换](offline/source-review.html)的同题对照，查看两种写法会不会漏掉反证 |
| `npm run check:values` · `npm run check:sources` | 核对原记录与离线页面。完整重算可用 `npm run reproduce:values` 和 `npm run reproduce:sources` |
| `npm run review:questions -- 报告.json 交接.html` | 用已下载报告创建只在本机打开的双项复核页，包含经营数据 |
| `npm run check:visitors` | [访客试算](docs/visitor-recovery.md)的开发与确认重算，核对正常查询下哪些报告可算 |
| `npm run check:workbench` | [1,596 份报告与 8,664 次两项对照](docs/workbench-study.md)的完整接口复核，包含复用、错版与过期重试 |
| `npm run check:retry` | 重算备用路径报价、分配、模拟成败及配对区间，核对演示页 |
| `npm run check:ledger` | [台账离线复核](offline/ledger-review.html)与[并发更新实测](docs/ledger-review.md)，区分端点和操作角色 |
| `npm run doctor` | 分开检查本机 4174 的诊断、任务与台账读取，显示留存和运行中的任务数。[如何恢复](docs/followup.md#页面能打开台账却读不到) |
| `npm run check:operator` | 复核五模块实验的当前版本和索引 |
| `npm run demo:rounds` | 临时服务演示两组清单、同版复用和响应丢失 |
| `npm run check:rounds` | 重算选品顺序，核对离线阅读器及已保存的记录 |
| `npm run reproduce:rounds` | 原样重跑 240 店提交，关闭服务后核对 480 份档案及受控改动 |
| `npm run reproduce:operator` | 重新执行 960 例及 288 例多组对照，核对逐案例结果 |
| `npm run eval:extended` | 研究用，重算主表和加强实验，更新工作目录内的结果。保留原交付请使用验收命令 |
| `node scripts/confirmation.ts --check` | 复核首次留出的输入、标签和分数，保留原始存档 |
| `npm run review:cases -- practice training` | 在本地创建两份合成练习问卷，按[标注指南](docs/reviewer-guide.md)复核 |
| `npm run check:rehearsal -- --historical` | 比对[旧版连续演练](docs/validation-results.md)，不重复运行长测 |

补充命令和各实验分母见[复现说明](docs/reproduction.md)。`npm run dev` 使用启发式 Token 估算，`npm run demo` 启用本地分词计数。命令行可直接运行 `npm run diagnose -- examples/synthetic-stockout.json`。自有文件请按[数据契约](docs/data-contract.md)准备。

## 规格与接口

[原服务需求](specs/002-operator-reliability/spec.md) · [原服务运行架构](specs/002-operator-reliability/architecture.md) · [首版需求](specs/001-single-sku-sales-diagnosis/spec.md) · [技术设计](specs/001-single-sku-sales-diagnosis/technical-design.md) · [系统架构](specs/001-single-sku-sales-diagnosis/architecture.md) · [接口说明](docs/diagnosis-api.md) · [界面说明](web/README.md)

可通过 `POST /api/datasets/validate` 预检输入，`POST /api/runs` 提交诊断，`GET /api/runs/{runId}/report` 下载报告。通过 `POST /api/assistant/messages` 围绕已完成的报告追问。旧的同步接口与合成示例仍然可用。

### 本地服务的运行边界

服务只监听 `127.0.0.1`，上传 JSON 上限 1 MiB。预检版本绑定输入，同一请求键的重试返回原任务。浏览器丢失回执时，同一意图的重试只查询回执与原任务，确认忽略提醒后才换编号。显式选择共享时，同一版本可加入已有任务或复用已有报告。共享任务取消需要确认。预览补查不会占用任务，确认后只有一个后续版本可成功注册。

单进程默认同时执行 2 项，保留最近 20 项，最多同时接收 16 份请求体。排队和执行分别有 120 秒时限。取消后迟到的结果不能覆盖已发布状态，未退出的读取仍占用资源。默认可登记 4,096 个键，任务结束后保护 10 分钟，仍在内存中的任务继续可重放。服务重启后不会跨进程对账。

[并发实验](eval/results/concurrency-study.json)包含 120 轮，5,520 次本机 HTTP 响应。1,200 次前台重复或共享请求只新增 240 个任务。包含故意取消和容量拒绝的整套测试共受理 600 个任务，完成 360 个、取消 240 个，执行峰值为 2。该实验验证状态和资源约束，不衡量真实店铺服务吞吐。

导入结果的 `sourceDeclaration.synthetic` 为 `true`、`false` 或 `null`（未声明），`authenticated: false` 表示来源未经平台认证。多个来源在同一天同一指标给出冲突数值时，趋势接口将该值留空并在 `series[].metricStates` 中标为 `conflict`，避免图表随机选取一条记录。诊断算法仍保留全部原始观测和来源冲突证据。

Agent 对每次只读工具查询设默认 30 秒上限，支持 `AbortSignal` 协作取消；超时不会重试仍可能运行的调用。普通暂时失败在修复预算内重试；冲突或低质量指标最多定向复查一次，新批次通过完整校验后才替换旧数据。补查失败或预算耗尽时返回“证据不足”及原因。核验结论前还要求销量相对基线至少下降默认 10%（可配置的业务筛查阈值），避免把微小波动判断为异常。当前 JSON 适配器是内存只读快照；真实电商平台 API、用户认证和持久化任务队列尚未接入。

## 原服务的系统层级

```mermaid
flowchart LR
  UI[问答、诊断和实验界面] --> API[本机诊断 API]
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
| `src/runtime` | 预检、版本、幂等、共享任务、取消、过期、可观测性、简报和补查 |
| `src/server.ts`、`web` | 本地 HTTP API 与中文可视化 |
| `scripts`、`eval` | 复核、基线、消融及稳定性实验，固定结果与历史记录 |
| `test`、`e2e` | 单元、集成、HTTP 和浏览器全流程测试 |

## 实验与限制

实验方案见 [`docs/evaluation-plan.md`](docs/evaluation-plan.md)，创新性审计见 [`docs/innovation-audit.md`](docs/innovation-audit.md)，下一轮盲测与标注流程见 [`docs/independent-validation-protocol.md`](docs/independent-validation-protocol.md)。早期 48 个合成案例中 12 个用于初期开发，36 个用于固定评测；后者已被用于集成调试，**不再视为完全未接触的盲测集**。实验包括普通基线、逐项消融、逐例输出和配对区间。合成数据的高分只证明代码对这些已定义场景有效，不能代替真实店铺数据、独立人工标注或学术新颖性检索。

本版不自动执行补货、调价、投放等经营操作。真实数据接入时应先取得授权并核对指标口径、时区、更新周期和权限范围。

## 界面设计来源

界面设计参考了 MIT 许可的 [nextlevelbuilder/ui-ux-pro-max-skill](https://github.com/nextlevelbuilder/ui-ux-pro-max-skill)。本仓库保留由其辅助生成的 [设计规范](design-system/commerce-diagnosis/MASTER.md)，下载的上游 skill 保存在本地 `.agents/skills/`，不随本项目代码重新分发。首页采用简洁的聊天布局；数据导入反馈、时序图和实验结果分别保留在独立视图。
