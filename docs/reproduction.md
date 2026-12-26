# 从干净目录复现中期版本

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
3. [算法实验](http://127.0.0.1:4173/#experiments) 主表各行可切换单例，点「运行对照」。M2 设置 32 Token，M3 切换审批与过期。展开「进一步验证」查看额外评测。若看到旧版本提示，运行下方完整验收后刷新。

## 一次复现所有常规步骤

```sh
npm run verify:full
```

这条命令依次运行测试、早期回归、下列固定和加强实验，再用真实 HTTP 服务和无头 Chromium 走完整页面。运行结束查看进程退出码以及单元和端到端两段测试汇总。只重算评分可用 `npm run eval:extended`。如没有 Chromium，可先执行 `npm test` 与 `npm run eval:extended`，但不要把结果写成完整网页验收。脚本不会为你上传或提交任何资料。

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

只重跑普通回归、固定主表和端到端用 `npm run verify`。CI 配置指向 `verify:full`，本地通过不自动代表远端 CI 已执行。评测摘要核对源文件及数据指纹，评测期间不要修改 `src/` 和 `eval/` 下的 TypeScript。开发用例、压力案例和首轮归档的用途不同。更换 Node 版本或用不同机器复算时，计时、运行环境与生成时间字段可能变化。

## 另行运行的实验

使用 `npm run demo:offline` 从本机真实页面制作离线备用文件 `dist/diagnosis-offline.html`。文件不接入诊断服务，只能浏览当时的演示截图。用键盘左右方向键翻页。

- **M1 本机墙钟**　先读[计时设置](m1-timing.md)。运行 `node scripts/m1-timing.ts` 约 20 分钟，若需保留旧计时请在副本中运行。脚本使用模拟等待。
- **原始反例复核**　运行 `node eval/independent-review.ts` 与冻结的 120 个账单比较。结果受版本影响，原始归档保持不动。
- **连续服务**　`node scripts/endurance.ts 5 0` 快速重放 5 轮，每轮 6 个并发合成任务。长时验证可用 `node scripts/endurance.ts 60 60000 my-check`，最后一项是新的记录名。服务只监听随机本机端口。
- **浏览器连续演练**　`node scripts/browser-rehearsal.ts 8 0` 轮换 8 个输入。完整组合用 `node scripts/browser-rehearsal.ts 160 48000 my-check`，160 个条件，轮次启动间隔 48 秒，约 127 分钟。每 8 次重新加载一次，复核问答、下载、宽度与对照实验。全部执行在单台机器，重复操作不计为新增算法样本。
- **核查归档**　首轮压力和账单文件固定 SHA-256，见[实验执行脚本](../scripts/reproduce.ts)。不同机器检出时保持 LF 行尾。成果包中只保留公开聚合记录和合成输入，不打包真实原始流水。

## 终版确认实验

离线复核面板使用 `npm run demo:review` 生成，双击 `dist/confirmation-report.html` 打开。可先选 E，再保持商品不变切换到 I，查看遮去库存记录时系统怎样停止归因。再选择“含失败的情景”查看 J 和 K。点击“下载当前诊断输入”取得不带参考答案的 JSON，可在数据与诊断页重新导入。需要支持本地 gzip 解压的现代浏览器。正式运行后只检查结果文件请执行 `node scripts/confirmation.ts --check`。

离线输入回放用 `node scripts/confirmation-roundtrip.ts 1 0` 测试 1 个商品的 12 种情景，完整实验使用 `node scripts/confirmation-roundtrip.ts 24 22000 my-check`。离线页下载的每份 JSON 送入工作台，经真实预检、启动任务、获取报告和问答，确认结果和首次归档逐项相同。每轮包括被误判的案例，回放一致率与决策正确率分开计算。

三项持续性验证全部完成后可执行 `npm run check:rehearsal`。此命令读取名字为 release 的三份记录，检查任务总数、淘汰数、完整浏览器组合、留出案例回放和代码版本指纹。进行中的记录会被拒绝，不能误报为成功。

[最后一轮独立编写的合成样本](confirmation.md)单独执行一次。该实验在 `scripts/confirmation.ts` 中定义，原始记录见 `eval/results/confirmation-first.json`。输入、参考和指标在首次运行前固定。完整验收仅用 `node scripts/confirmation.ts --check` 验证归档的分母、标签、分数和协议，不覆盖首次实验。请留意 changedFiles 列出的后续变更。

**补充实验**　在项目根目录单独运行 `node scripts/confirmation-factors.ts --check` 可重放[四项业务核验的 16 种组合](confirmation-factors.md)。命令先比对首次数据指纹，随后用每种配置重新诊断 288 份输入，检查两端与首轮逐条一致，并与补充实验存档对照。常规 `npm test` 只检查这里的配对计数与数据校验逻辑。
