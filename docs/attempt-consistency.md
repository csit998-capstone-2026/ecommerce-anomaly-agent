# 报告打不开时，先查哪一层

同一商品可以先查访客、读库存和支付订单，然后再复查访客。原始行的编号要唯一，同一个指标却可以成功读取两次。页面曾把这两个条件混在一起，导致合法报告被隔离。只看后端状态是“已完成”，看不出用户拿不到报告。

## 从一次失败追到 23 份报告

1. 在 [5970076 的浏览器记录](../eval/archive/attempt-consistency/missed.json) 中，288 次导出再导入有 265 次完成、23 次等不到下载入口。每次等待上限 10 秒。没有把超时丢掉或补进成功次数。
2. 按病例编号对照[完整读取顺序](../eval/results/operator-reference.json)，有复查的恰好是这 23 份，共 35 次复查。两份记录按不同顺序保存，必须按编号匹配。
3. 在 [be22652 的独立回放](../eval/archive/attempt-consistency/restored.json) 中，原 23 份全部恢复，原 265 份的预测摘要、读取次数、判断与标签对照均保持一致。全批 1,343 次读取。另有 [160 次界面切换记录](../eval/archive/attempt-consistency/screen.json)。
4. 这些输入已经用于排错。回放成功说明当时的页面再次能打开报告、检查判断和追问证据。首轮留出依然是 [240/288](confirmation.md)，不能将 288 次成功操作换成首次算法成绩。

## 三种计时测了什么

| 核对对象 | 计时范围 | 首末启动跨度 | 实际间距范围 | 中位 / p95 / 最大耗时 |
|---|---|---:|---:|---:|
| 121 轮接口 | 每轮 6 个并发任务，全组预检、提交、报告、问答、历史和过期检查 | 7,199,909 ms | 59,983–60,004 ms | 127.78 / 212.54 / 244.09 ms |
| 160 轮界面 | 一次样例诊断、追问、切换到对应模块并运行对照 | 1,192,490 ms | 7,496–7,503 ms | 482 / 680 / 829 ms |
| 288 轮再导入 | 从离线页下载一份、提交到本机、核对报告并追问 | 860,971 ms | 2,980–3,003 ms | 305 / 330 / 533 ms |

表中浏览器两行对应上述修复版本，在 Node.js v24.15.0 和 Chromium 156.0.8078.4 上采集。[接口记录](../eval/results/endurance-operator.json)属于对应服务签名的独立运行。6 个固定样本共完成 726 个任务。最多保留 20 份，706 份过期任务都核实报告与问答返回 404。每轮结束时采样，最大驻留内存 169.28 MiB、最大堆占用 34.47 MiB。未连续监视内存峰值。

浏览器使用单会话，8 类样例与 5 个模块、4 个窗口尺寸各组合一次，每 8 轮重新加载。另一批逐题导入覆盖 24 组商品各 12 个情景。三轮以批次起点为准安排下次启动，相对第一轮的最大偏离为 91、11 和 30 毫秒。这里给出整轮耗时，以向上取整的排序位置取分位数。不能推算单请求时延、在线容量或真实门店正确率。

## 怎样复查

- `npm run check:records` 比对当前服务与页面、文件字节、编号、时间、计数、逐项摘要与原失败集合。当前运行使用 [界面记录](../eval/results/browser-rehearsal-operator.json)和[导入记录](../eval/results/roundtrip-operator.json)，与上述历史修复分开核对。
- `npm run check:rehearsal -- --historical` 检查更早的 release 归档。检查不会改写文件或再次等待。重新运行的方法见[复现说明](reproduction.md)。
- 历史筛查程序在 [attempt-consistency.ts](../scripts/attempt-consistency.ts)，操作记录核对在 [operator-records.ts](../scripts/operator-records.ts)。[测试要求](../specs/002-operator-reliability/attempt-consistency.md)列出了实际复查、故障重试和未执行动作的差别。

## 如何分清复查和重试

- 在“读取明细”里按发起顺序看工具、路径和耗时。首次成功取得一项指标为“首次采用”。一次失败后改用备用路径取得该项为“重试采用”。已经成功读过，又因证据缺口再次读取为“复查采用”。未进入报告的尝试标为“未采用”。审批和阻止不算一次已执行的读取。
- 同时读销量和访客时，返回顺序可能与发起顺序不同。检查程序按每项指标匹配未完成请求，按实际接收顺序核对报告里的证据。读取计数与密度估算使用各自单位。界面不将并发耗时相加充当用户等待时间。
- 以 23 份会复查的报告分别生成 20 个错例，其中有同时改变报告与页面摘要、伪造一次复查、对调读取次序、修改工具路径或审批状态的情况。[跨记录测试](../e2e/attempt-consistency.test.ts)要求拒绝全部 460 个错例，并保留真实的并行返回和后续重试。该检查用于识别记录间的矛盾，不能证明数据源提供的经营值真实。
- 对照[加强核对之前的 798 组记录](../eval/archive/attempt-consistency/desk-before.json)和[当前工作台记录](../eval/results/workbench-study.json)，三组输入中 1,596 份报告的判断、对照问答及读取统计保持一致。命令会比对全部组的摘要并核对旧记录的原始字节。

```sh
node --test test/attempt-consistency.test.ts e2e/attempt-consistency.test.ts
npm run check:records
npm run check:workbench
```

## 后续界面的核验

[引入逐次读取核对时的界面](../eval/archive/attempt-consistency/screen-physical.json)、[288 例导入](../eval/archive/attempt-consistency/import-physical.json)与[798 组工作台摘要](../eval/archive/attempt-consistency/desk-physical.json)另行封存。后续修改交互时重新采集页面记录，逐组比对旧报告、问答及实际读取计数。重复使用输入只检验兼容性，不相加为更多独立业务样本。

在[加入访客试算的界面记录](../eval/archive/attempt-consistency/screen-trial.json)、[对应导入](../eval/archive/attempt-consistency/import-trial.json)与[同版报告对照](../eval/archive/attempt-consistency/desk-trial.json)基础上，又修改了[未确认提交的恢复流程](reconcile-first.md)。复核还要求修改前后的三组[试算摘要](../eval/archive/attempt-consistency/coverage-trial.json)逐项一致，包含不可试算原因及四个档位。恢复流程的故障注入另行运行。
