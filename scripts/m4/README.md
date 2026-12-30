# M4 多源证据融合与原因排序

本目录提供可选的异步 M4 入口 [rankHybridCauses](index.ts)。它复用原有的 [数值排序](../../src/algorithms/ranking.ts)，在授权的文本上提取事件，为四个候选原因分别计算权重、综合分和复核项。桌面演示独立运行。M4 研发示例默认使用本地回放，运行时无需密钥。

## 运行

在仓库根目录使用 Node.js 24 运行以下命令，无需新增依赖。

```sh
node scripts/m4/demo.ts
node --test test/m4-extractor.test.ts test/m4-hybrid.test.ts
```

[演示](demo.ts) 使用合成商品，调用现有 Agent 确认已读指标，再回放固定的模型输出。它核对了促销结束，排除了尚未执行的提价，保留了客服缺货说法与当日库存之间的冲突。输出的 `verification` 来自 M5 数值核验，`hybrid` 供后续核查。回放可以检查计算和数据传递，不能衡量真实模型的理解能力。

要用真实模型处理这三条合成记录，请先配置兼容 Chat Completions、支持 JSON object 输出的服务。仅在显式指定 `--model` 时，演示才会读取 `M4_BASE_URL`、`M4_MODEL` 及可选的 `M4_API_KEY`。密钥只放在进程环境中。

```sh
M4_BASE_URL=http://127.0.0.1:11434/v1 M4_MODEL='<local-model>' node scripts/m4/demo.ts --model
```

[适配器](extractor.ts) 向基址追加 `/chat/completions`，仅允许 HTTPS 或回环 HTTP。内置适配器只发送记录编号、经营日期和正文。正文可能含敏感信息，接入方应先脱敏、确认授权范围并使用不泄露业务信息的编号。自定义抽取函数可见完整文本记录。模型和地址由可信调用方配置，不能由业务数据指定。

## 公共工具层授权，M3 整理观测和文本

[类型定义](types.ts) 中的 `M4Input` 接收现有 `diagnosisCase` 和 `observations`。每轮只传递已经通过公共工具层权限校验、由 M3 整理的当前快照，不能填入尚未读取的指标。补查后传入更新后的观测再调用。文本通过单独的可选数组 `records` 传入，无需增加数值指标或伪造观测 ID。

```ts
import { createTextExtractor, rankHybridCauses } from './scripts/m4/index.ts';
import { verifyConclusion } from './src/algorithms/verification.ts';

const { diagnosisCase, observations, queriedMetrics } = report;
const packet = await rankHybridCauses(
  { diagnosisCase, observations, records },
  { extract: createTextExtractor({ baseURL, model, apiKey }), reviews, signal },
);
const verdict = verifyConclusion(
  diagnosisCase, observations, packet.evidence, packet.ranking, queriedMetrics,
);
const review = packet.hybrid;
```

一条记录包含 `caseId, storeId, skuId, recordId, source, observedDate, text`，字段均为字符串。上游绑定店铺、商品、来源名称和业务日。数值覆盖基线期和观察期，文本事件仅限该商品的观察期。每批最多 100 条，正文合计上限 64,000 个 UTF-16 单元。跨范围、无效日期或重复记录编号会在调用模型前拒绝整批。无授权文本时省略 `records` 或 `extract`。

## 两个分支与动态权重

1. 数值分支保留原有正反证、同星期比较和时序判断。为统一量纲，用各候选原始分数绝对值的最大值与 1 中的较大者作公共除数 `numericScale`。归一化分数为 N，数值质量 QN 是该候选原有证据质量的均值。
2. [文本分支](events.ts) 接收模型的 `{events: [{recordId, eventDay, quote, cause, polarity, status}]}`。校验原文连续子串、日期、候选和方向，只有 `executed` 进入评分。计划和不确定事件分别标为 `planned`、`uncertain`。子串校验只能确认引用存在，仍应人工复核语义、否定词与执行状态。
3. 同一候选、日期和方向计一票，保留所有引用。同日文本方向相反时，两侧都不计分。缺货按当天实际库存检查，其他候选用期间数值分的相反方向标记潜在冲突。争议文本暂不计分，原数值证据保留。有效支持票为 +1，反对票为 −1。起跌前或当日乘 1，晚于起跌乘 0.2，日期关系未知乘 0.6。L 取调整后票值的均值。QL 取有效来源数除以 2，上限 1，重复来源不增加质量。不同来源名不保证统计独立。
4. [历史校准](weights.ts) 按候选独立使用已复核的旧案例。每条 `Review` 必须包含 `cause`、同量纲的 `numeric` 和 `text`，以及复核目标 `target`，其中 −1、0、1 分别表示反对、中性和支持。未复核样本不参与训练。当前案例标签不得作为输入。

令 d = L − N，y 为复核目标。默认文本先验 p = 0.25，正则系数 λ = 4，均为可配置的工程初值，未用真实标注调优。正则项将少量样本的估计拉回先验。无标注或历史两路分数始终相同时，b = p。

```text
b  = clamp((λp + Σ d(y − N)) / (λ + Σ d²), 0, 1)
wL = b QL / ((1 − b) QN + b QL)
wN = 1 − wL
F  = wN N + wL L
```

演示里一条历史复核记录的 N = 0、L = 1、y = 1，故 b = (4 × 0.25 + 1) / 5 = 0.4。本次 QN = 1、QL = 0.5，故 wL = 0.25、wN = 0.75。促销变化的 F = 0.75 × 0.8 + 0.25 × 1 = 0.85，第二名得 0.30，分差 0.55。计算保留浮点精度。

## M5 核查接口

- `packet.evidence` 与 `packet.ranking` 保持原结构、原分数和观测引用。现有 M5 使用这两个字段核验。M5 对分差和支持强度有自己的阈值，不应直接代入融合分。
- `packet.hybrid.ranking` 按 F 降序排列，平分保留数值排序次序。每项给出分支分、质量、历史样本数、权重、综合分、正反证编号、原文引用与日期。通过 `checks` 读取待核查日期、指标和原因，通过 `missingMetrics` 读取数值分支缺项。M5 可将这些提示加入补查规划，后续联调时由 M2 安排查询，公共工具层执行只读门控。当前独立示例不会自动发起补查。
- `hybrid.sales` 沿用默认 10% 的销量筛查。未触发或无法核对销量时跳过模型并暂缓融合。模型失败、超时或没有有效引用时使用 N。只剩文本时仅产生复核线索，不能升级核验结论。两路都缺时分数为 `null`，少于两个有效候选时 `topTwoGap` 也为 `null`。
- `hybrid.extraction` 区分未配置、跳过、成功、格式无效、超时和失败。默认超时 10 秒，主动取消直接抛出。检查 `rejectedEvents` 和 `nonExecutedEvents` 可区分不合法输出和未执行事件。
