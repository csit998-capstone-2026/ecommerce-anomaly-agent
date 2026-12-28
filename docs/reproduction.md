# 从干净目录复现当前版本

## 本机展示

Node.js 24，首次安装需要 npm 包和指定版本 Chromium。安装后，演示只用本地服务。不要把自己的商家明细、账号或密钥放入公开仓库。

```sh
npm ci
npx playwright-core install --only-shell chromium
npm run demo
```

打开[诊断工作台](http://127.0.0.1:4173/#workbench)，终端保持打开。如果端口被占用，在 macOS 或 Linux 用 `PORT=4174 npm run demo`，访问终端显示的地址。按 Ctrl+C 停止该服务。无需浏览器自动化时可跳过安装 Chromium。基础诊断可用 `npm run dev`，M2 正文计数退回启发式估算。无界面环境仍可用 `node src/cli.ts data/rehearsal/basket.json` 查看同一诊断报告。

1. 运行 02，确认显示日均降幅 91.4%，补查库存。追问「主要证据有哪些？」后点「有没有反对证据？」，应引用“缺货晚于销量下降”的记录。换 04 后不应残留上一份报告的引用。
2. 运行「流量增长却少卖了」，对照 97 单、每单 3 → 1 件。再运行 UCI 的 23203，检查两段各 24/28 天，无依据时不应确认原因。
3. [算法实验](http://127.0.0.1:4173/#experiments) 主表各行可切换单例，点「运行对照」。M2 设置 32 Token，M3 切换审批与过期。展开「进一步验证」查看额外评测。若看到旧版本提示，先检查是否混用了不同时期的程序和结果。验收不会自动覆盖原文件。

## 复核原件，再隔离重算

```sh
npm run demo:api
npm run check:release
npm run verify:full
```

1. `demo:api` 在独立本机服务验证真实接口、回执和补查，结束后释放端口。[命令的每一步](diagnosis-api.md)
2. `check:release` 比对归档、参考预测、证据来源、五项改进、关联实验和离线页面。部分研究会执行真实 HTTP 读取或重新跑计算。三窗口在途核对会启动本地 Chromium，请先安装浏览器。此命令不重新等待长时试验，也不重新生成浏览器截图。[实际清单](../scripts/check-release.ts)
3. `verify:full` 运行单元与集成测试、早期回归、固定和加强实验，最后启动真实服务并用 Chromium 完成端到端测试。常规验收不包含重测墙钟时延或授权店铺验证。仅希望快速验证可以用 `npm run verify`，它把扩展实验换为固定模拟集评分。
4. 两条验收命令各自在仓库 `dist/` 下生成独立副本，沿用上层已安装的模块。不会导入 `data/local/`。核对副本和输入指纹，遇到源文件变化即停止。可捕获的成功与失败都会清理本次副本。强制终止可能留下 `dist/verify-*` 目录。脚本不需要 Git 历史，不会自动提交任何文件。CI 的本地配置不代表远端已经执行。
5. `npm run check:operator` 检查五模块实验来源和现有对照。完整重新运行当前诊断和固定对照用 `npm run reproduce:operator`。包括 960 份压力集及 288 份已知回归，需等待数分钟。按商品配置数解释样本量。
6. [两项证据便笺](question-handoff.md)的 `npm run check:questions` 按原计划复算 39 份回放和另外 1,209 份报告的六题六档配对选择。`npm run review:questions -- --check` 核对离线示例。两条均已包含在交付检查中。
7. [含下单波动的独立生成试验](market-review.md)可用 `node scripts/market-study.ts --reproduce` 逐条复算。`check:release` 已包含该组存档检查和默认报价的 39 个接口回放。

### 当前改进的细分复核

在项目根目录运行 `node scripts/<名称>.ts --check`。所有命令均使用已登记输入，不读用户店铺文件。

| 名称 | 核查什么 |
|---|---|
| `chain-study` | [1,608 个任务](chain.md)的重复受理、修复、正文预算与追问。单例用 `npm run demo:paths` |
| `barrier-study` | 首次核对拒绝、备用路径需审批时，两类接口是否在两次读取后停止 |
| `visitor-study`、`visitor-coverage` | `npm run check:visitors` 确认[访客试算](visitor-recovery.md)的两个模拟批次、四种人次档位与 1,596 份工作台记录的可用性 |
| `fixed-study` | [固定报表复查](fixed-review.md)的逐案结果。用 `npm run check:fixed` 核对封存结果与 27 组重算，用 `npm run reproduce:fixed` 重跑 20,448 次诊断 |
| `workbench-study` | [工作台接口与双项证据](workbench-study.md)的批量重放，按组复核报告、引用和适配器计数 |
| `runtime-comparison` | [14 组归档](../eval/archive/review-r372/README.md)和 10 组常规实验。确认诊断结果与减少的底层调用 |
| `repair-study`、`concurrency-study` | 真实只读链路中的受控缺行、错误路径、共享、取消、版本冲突、迟到与名额回收 |
| `packet-study`、`focused-study` | 完整 JSON 证据正文的预算和回查、限制两条引用时的取舍 |
| `paired-routing-study` | 正确与错误分组下的模拟共同故障、成功率和成本 |
| `count-study`、`price-study`、`gap-study` | 件数比例、价格门槛、缺口定位 |
| `sensitivity-study`、`weekday-study`、`completion-study` | 销量阈值、日期结构、缺报时核对顺序和提前停止 |
| `onset-study`、`onset-sweep-study` | 起跌日期对单日移除的变化，以及排序扫描与逐项穷举的一致性 |
| `invariance-study` | 业务等价输入的输出一致性 |
| `export-walkthrough`、`defense-board` | 离线操作页及五模块复核页同当前版本是否匹配 |

仅在想重新产出实验文件时使用下列研究命令。**直接执行 `npm run eval`、`npm run eval:extended`、`npm run mock:score` 或下表的产出脚本会写入工作目录。** 请在另一份干净副本中运行，以免新的时间戳或环境信息改变原结果。不要替换 `*-first.json`、固定参考、原始计时或已登记的版本凭据。

| 范围 | 需要单独复验时运行 | 记录与解释 |
|---|---|---|
| 早期回归 | `npm run eval` | [36 个调试案例](../eval/results/latest.json)，CSV 为同一批 |
| 五模块主表 | `npm run mock:score` | [冻结集](../data/mock-v1/README.md)，[逐例结果](../eval/results/mock-v1.json) |
| M1 和 M2 | `node eval/m12-challenge.ts` | [图形、预算与故障组合](m12-challenge.md) |
| M2 候选 | `node eval/m2-balanced.ts` | [反证和类别覆盖](m2-balanced.md) |
| M2 分词 | `node eval/token-audit.ts` 与 `node eval/token-crosscheck.ts` | [两种分词器](token-audit.md) |
| M3 | `node eval/m3-challenge.ts` | [决策、状态变化和实际调用](m3-challenge.md) |
| M4 和 M5 | `node eval/m45-challenge.ts` | [混因排序与共享销量检查](m45-review.md) |
| 公开交易 | `node eval/uci-replay.ts` | [UCI 来源、处理和限制](uci-replay.md) |
| 三开关 | `node eval/supply-challenge.ts` | [288 个库存、周期和转化条件](../eval/results/supply-challenge.json) |
| 经营压力 | `node eval/scenario-shift.ts` | [首轮记录及变更](scenario-shift.md) |
| 订单核对 | `node eval/order-check.ts` | [件单量和库存缺口](order-accounting.md) |

跨环境重算时，运行环境、时间戳和时延可能变化。严格绑定交付时的 SHA-256 按原字节核对，检出时保持 LF 换行。历史首轮实验的目的和限制见[中期版本记录](validation-results.md)。

## 另行运行的实验

使用 `npm run demo:offline` 从真实页面再生成 25 张操作截图，保存为 `dist/diagnosis-offline.html` 及配套 JSON。当前交付的文件为 [diagnosis-current.html](../offline/diagnosis-current.html)，[diagnosis-offline.html](../offline/diagnosis-offline.html) 是历史版本的 14 张截图。生成新文件的真实运行时间和图像摘要可能变化。可使用 `node scripts/defense-board.ts --build` 在 dist 重新制作配对复核页。

以下实验请在独立副本运行，保留新的记录名称，避免覆盖。不要用 `operator`、`first` 或 `release` 作为自选记录名。

- **M1 本机墙钟**　先读[计时设置](m1-timing.md)。运行 `node scripts/m1-timing.ts` 约 20 分钟，若需保留旧计时请在副本中运行。脚本使用模拟等待。
- **原始反例复核**　运行 `node eval/independent-review.ts` 与冻结的 120 个账单比较。结果受版本影响，原始归档保持不动。
- **连续服务**　`node scripts/endurance.ts 5 0` 快速重放 5 轮，每轮 6 个并发合成任务。长时验证可用 `node scripts/endurance.ts 60 60000 my-check`，最后一项是新的记录名。服务只监听随机本机端口。
- **浏览器连续演练**　`node scripts/browser-rehearsal.ts 8 0` 轮换 8 个输入。完整组合用 `node scripts/browser-rehearsal.ts 160 48000 my-check`，160 个条件，轮次启动间隔 48 秒，约 127 分钟。每 8 次重新加载一次，复核问答、下载、宽度与对照实验。全部执行在单台机器，重复操作不计为新增算法样本。
- **核查归档**　首轮压力和账单文件固定 SHA-256，见[实验执行脚本](../scripts/reproduce.ts)。不同机器检出时保持 LF 行尾。成果包中只保留公开聚合记录和合成输入，不打包真实原始流水。

## 旧版首轮与当前回归分开核对

运行 `npm run check:records` 核对[当前版本实测和 23 份失败回放](attempt-consistency.md)，包含原始字节、执行顺序、实际间隔和分位耗时。再次采集请使用新名字，保留现有 `operator` 文件。

`npm run check:rehearsal -- --historical` 检查首轮的三份 `release` 归档与当时的版本。当前 `npm run check:rehearsal` 要求三份名为 `operator` 的完整记录，核对当前服务、网页和逐案参考，拒绝未完成记录。不要将已经观察过的 288 例另称一次盲测。

离线复核面板使用 `npm run demo:review` 生成，双击 `dist/confirmation-report.html` 打开。可先选 E，再保持商品不变切换到 I，查看遮去库存记录时系统怎样停止归因。再选择“含失败的情景”查看 J 和 K。点击“下载当前诊断输入”取得不带参考答案的 JSON，可在数据与诊断页重新导入。需要支持本地 gzip 解压的现代浏览器。正式运行后只检查结果文件请执行 `node scripts/confirmation.ts --check`。

离线输入回放用 `node scripts/confirmation-roundtrip.ts 1 0` 测试 1 个商品的 12 种情景。页面里的成绩仍是首轮成绩，重新下载和导入则由当前服务运行，逐条对照 [当前参考](../eval/results/operator-reference.json)。使用 `node scripts/operator-roundtrip-reference.ts --reproduce` 重算 288 个参考结果。

| 持续测试 | 与当前轮次相同的参数，使用新名字 | 预设等待 |
|---|---|---|
| 并发诊断和淘汰 | `node scripts/endurance.ts 121 60000 verify-http` | 120 个间隔，每次 60 秒 |
| 界面组合 | `node scripts/browser-rehearsal.ts 160 7500 verify-ui` | 159 个间隔，每次 7.5 秒 |
| 逐题回放 | `node scripts/confirmation-roundtrip.ts 24 3000 verify-journey` | 288 个任务，相邻间隔 3 秒 |

对比 16 种开关组合的[原始消融](confirmation-factors.md)使用当时的实现。不要用当前新增核验逻辑去覆盖原始归档。可运行 `node scripts/confirmation.ts --check` 只核查首轮输入、标签与得分。

## 长时稳定性

以下命令是独立实验，普通开发不必等待近 19 小时。请使用未占用的试验名，输出位于 `eval/results/`。完整记录要求原始顺序、请求和任务守恒、相同签名、每轮时间限制及最终结尾同时通过。模拟超时、异常和取消是测试条件，需要与意外错误分开解释。

```sh
node scripts/operator-soak.ts --run operator-mycheck 2270 30000 --local-tokenizer
node scripts/operator-soak.ts --check operator-mycheck
```

只想核对某份原始记录中成功报告和底层工具调用数，可以用 `node scripts/service-replay.ts eval/archive/operator-interrupted.ndjson`。命令会从新启动的服务中分别请求 13 份固定输入。它不会对整个批次给出通过结论。原先中断的一版只与当前版的 12 份报告一致，另 1 份涉及 11 月 4 日缺价格的描述，旧版误把当天的促销记录也列为缺失。两版读取次数均相同。详情见[复查协议](../specs/002-operator-reliability/service-replay.md)。

运行 `node scripts/service-publication.ts --preview dist/soak-preview interrupted eval/archive/operator-interrupted.ndjson` 可对这份旧记录生成离线预览。请先确保父目录 `dist` 已存在，子目录没有使用过。预览会标注中断或未完成，不能代替完整交付核对。

另开终端可执行 `node scripts/inspect-soak.ts eval/results/operator-mycheck.ndjson` 只读查看进度。未完成时返回码 2。中断的片段保留为排错材料，不拼接成一次连续运行。前一轮的[中断记录](../eval/archive/operator-interrupted.ndjson)单独保留。

## 三个窗口的在途恢复

一个运营和一个复核人导入同一商品，两个响应都在受理后丢失。另一个人主动单独诊断。测试用实际快照工具暂停第一次销量读取，让测试可稳定地进入指定状态。前两个标签各带自己的键核对同一任务，第三个标签必须保留自己的任务。视口宽度为 320、1,360、768 像素。

```sh
node scripts/inflight-recovery.ts --demo
node scripts/inflight-recovery.ts --check
```

前者用 02 演示，后者用 02、04 和流量反转样本逐条比对[九组记录](../eval/results/inflight-recovery.json)。每组使用新服务，执行位设为一个。三种时序各测三个输入，共 18 次回执核对，9 次合并在途任务，0 次重复创建，52 次实际指标调用。共受理 18 个独立任务，完成 15 个，取消 3 个。

| 操作时机 | 核对内容 | 读取次数合计 |
|---|---|---:|
| 两人加入执行中的诊断，取消提示时选择继续 | 同一报告可下载，独立重算的经营内容一致 | 20 |
| 确认共同取消，故意迟回一次销量结果 | 旧任务无报告，旧工具排空后新任务才进入执行位 | 16 |
| 另一商品先占用执行位，在排队时找回两个回执 | 两个窗口都回到原商品，沿用排队编号继续 | 16 |

并行读取的发起顺序与完成顺序可以不同。工具入口按次与执行轨迹逐个核对，返回指标比较包含重复项的集合，报告另核对业务数据、证据和建议。取消提示和确认各有一次专用请求，均不计入重交数据。这里测量指定时序能否成立，不能推断日常碰到这种时序的概率。[验收规则](../specs/002-operator-reliability/inflight-recovery.md) · [浏览器测试](../e2e/inflight-recovery.test.ts) · [回执说明](reconcile-first.md)
