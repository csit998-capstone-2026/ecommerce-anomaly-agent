# 电商经营异常诊断系统

CSIT998 小组项目。店长问“为什么我们店铺最近 7 天的销量下降了？”系统先核对全店销量与上周同期的差额，再找出值得一起调查的商品，汇集证据、核对时间，给出可以复核的线索和下一步行动。

**桌面演示 V1**　[下载主线 ZIP](https://github.com/csit998-capstone-2026/ecommerce-anomaly-agent/archive/refs/heads/main.zip) 并完整解压，用桌面浏览器直接打开根目录的 [index.html](index.html)，保留同级 [frontend/](frontend/) 文件夹。点击「开始诊断」走完五步，在「创新与对比」切换模块。支持示例、导入本地 CSV 和导出文本报告，无需安装、启动服务或提供密钥。GitHub 文件页仅显示源码。

**小组开发入口**　[业务流程、完整数据流与接口约定](docs/data-flow.md)列出各模块输入输出、必须一致的字段和独立替换示例。用 `npm run demo:flow` 查看完整流程，`node scripts/demo-flow.mjs M2` 查看 M2 两次调用的实际 JSON。把 `M2` 换成自己的编号即可。

## 当前五人分工

| 模块与代码入口 | 负责人 | 本轮任务与改进方向 |
| --- | --- | --- |
| [M1 异常检测与触发](frontend/modules/m1-detection.js) | Zheng Sitian | 同星期基准、自适应波动阈值与活动或仓库群组触发 |
| [M2 任务规划与动态调度](frontend/modules/m2-planning.js) | Yan Zhuo | 跨商品共享依赖图、就绪任务优先级与局部恢复 |
| [M3 上下文管理](frontend/modules/m3-context.js) | Yan Han | 关键证据与反证保留、分级压缩和动态 Token 预算 |
| [M4 混合式多源证据分析与异常原因排序](frontend/modules/m4-ranking.js) | Li Yiheng | 数值与文本双分支、质量感知的动态权重和候选排序 |
| [M5 结论核验与定向补查决策](frontend/modules/m5-verification.js) | Li Zhen | 核验、按价值与成本选查、权限与预算门控、再核验和停止 |

**工具调用是公共能力。** M1 负责异常检测与触发。M5 发现缺口后交给 M2 安排补查，返回的数据经过 M3、M4 后再由 M5 核验。详见[当前分工、输入输出、演示步骤和验证边界](docs/store-diagnosis.md)。

桌面版直接在浏览器中计算，不连接模型或线上服务。页面对比只反映当次输入，算法效果还需独立验证。已有的 [M4 混合分析代码](scripts/m4/README.md)仍可单独运行。

## 试一次完整诊断

1. 打开「店铺诊断」。默认示例中 100 款商品一周少卖 3,000 件。点击两组重点商品，核对各自的销量差和原始记录。
2. 点击「开始诊断」。在 M2 查看共享任务与恢复范围，在 M3 调整证据预算，在 M4 查看原文，在 M5 将补查次数从 0 调至 1，观察时间核验的变化。
3. 在「创新与对比」切换 M1 到 M5，查看同一输入下的结果和限制。回到首页可以导出报告，或从「导入数据」下载 CSV 模板。

## 研发入口

| 范围 | 对应代码 |
| --- | --- |
| 桌面与 Node 共用流程 | [合成日报和 CSV 校验](frontend/data.js) · [主流程](frontend/diagnosis.js) · [公共取数](frontend/store-tools.js) · [交接检查](frontend/contracts.js) · [Node 入口](frontend/store.mjs) · [显示与报告](frontend/views.js) |
| M2 单品调度和恢复 | [依赖与优先级](src/algorithms/scheduler.ts) · [任务执行器](src/agent/task-executor.ts) |
| M3 单品证据管理 | [上下文预算](src/algorithms/context-budget.ts) · [证据压缩与溯源](src/algorithms/context-packet.ts) · [本地分词](src/algorithms/token-counter.ts) |
| M4 单品原因排序 | [数值分支](src/algorithms/ranking.ts) · [文本与动态融合](scripts/m4/README.md) |
| M5 单品核验与补查 | [销量筛查](src/algorithms/sales-screen.ts) · [结论核验](src/algorithms/verification.ts) · [起跌日缺口](src/algorithms/onset-gap.ts) |
| 单品公共能力 | [数据契约](src/domain/contracts.ts) · [只读门控](src/algorithms/tool-gate.ts) · [查询路由](src/algorithms/read-routing.ts) · [诊断执行](src/agent/diagnose.ts) |

研究代码使用单品样例验证算法，桌面演示使用整店数据。`data/` 下的两份合成样例分别验证初跌与后续影响、证据不足时暂缓归因。请勿提交商家数据、客服原文或模型密钥。

## 本地验证

使用 Node.js 24。以下命令涵盖桌面计算、算法单元测试、浏览器交互和 M4 离线回放，不需要模型密钥。

```sh
npm ci
npx playwright-core install --only-shell chromium
npm run verify
```

`npm run test:modules` 单独验证桌面版五个模块及其交接，`npm test` 同时验证单品算法。浏览器交互和 M4 回放可分别用 `npm run test:e2e` 和 `npm run demo:m4`。

## 历史版本

旧工作台、服务端、完整实验、数据集及答辩材料保存在 [归档标签](https://github.com/csit998-capstone-2026/ecommerce-anomaly-agent/tree/archive/pre-store-cleanup-20261230) 中。可[下载清理前的完整 ZIP](https://github.com/csit998-capstone-2026/ecommerce-anomaly-agent/archive/500fda54eba1ee12639afdcc28b5daf4789b34d0.zip) 或[查阅当时的说明](https://github.com/csit998-capstone-2026/ecommerce-anomaly-agent/blob/500fda54eba1ee12639afdcc28b5daf4789b34d0/README.md)。
