# 运行记录归档

`operator-initial.ndjson` 是首次 1 小时工程试跑，使用提交 `5af8ccdbf83afadcd14ab5a6ba081674272a46bb` 和 Node v24.15.0。文件首行列出 44 个源文件及摘要，末行包含行级汇总校验。已将当次运行副本中的 44 个文件与该提交逐个比对。它记录的是较早版本，不能代表之后变更过的网页、补查和发布逻辑。

在该提交的**单独副本**中完成 `npm ci`，将本目录记录复制到副本的 `eval/results/operator-initial.ndjson`，运行 `node scripts/operator-soak.ts --check operator-initial`。不要在当前版本上将旧摘要当作新结果。需要重跑时使用新名称。

本次采用本地分词器、121 轮、间隔 30 秒、1 个实际任务槽、3 条历史记录。UTC 2026-12-26，首末两轮跨越 3,603,939 毫秒。共 3,683 次 HTTP 响应、489 个后台任务、726 次同键复用，及 5 次到期后重新登记。后台终态为 278 个完成、149 个取消、62 个失败。失败由实验安排的 30 轮适配器错误、30 轮结果不一致和 2 轮超时构成。运行过程中同时记录了过载、冲突与淘汰后拒绝。按脚本断言核对，没有把预期故障算作意外错误，也没有将这些注入发生率解释为生产故障率。

## 等价变换的初始结果

`invariance-initial.json` 对应 `3c0787764a83470215e6e3a6b6ee6ccfd201758c`，SHA-256 为 `86f3c1cc048601fc41fb4bd22d46a0e942d9b10f33d5b91eb0ea413158e9900e`。当时进行了 2,088 次即时诊断。288 个合成输入里，有 16 份在倒序时改变了 M4 价格证据的原始浮点强度，237 份在重编号后改变了 M2 全文与摘要的分配。没有改变此次样本的证据选择、排名结论和业务判断。将文件复制到上述提交副本的 `eval/results/invariance-study.json`，运行 `node scripts/invariance-study.ts --check` 可复算。控制组与变换说明见 `specs/002-operator-reliability/invariance.md`。

`concurrency-initial.json` 的 SHA-256 为 `7c1c98e31550b9b0aa9087ec5ec7a2b8064810b3d1a0b5f67e02842a6a66c6ec`。在提交 `a1849ae` 的副本中把它放回 `eval/results/concurrency-study.json`，运行 `node scripts/concurrency-study.ts --check`。

## 报价判断改动前的实验

`repair-pre-price.json` 和 `focused-pre-price.json` 对应提交 `37fbeb0`。原文件的 SHA-256 分别为 `00839de6541c5cb56a5d2db6b045001f387d2fe15359b9f6f3aa4a6851a5a40c` 和 `b4dc6816197771073061e34d3cccd193f39eb88b7273effa168a61e67320ca47`。在该版本的独立副本中运行 `node scripts/repair-study.ts --check` 和 `node scripts/focused-study.ts --check`。报价判断改动后重新运行两套实验，分别核对完整 JSON。仅 source 中的版本信息改变，其余字段完全一致。

## 运行稳定性第二版中断记录

后端与长测程序版本为 `ddf2293`。文件 `operator-interrupted.ndjson` 以轮次写入，原始 SHA-256 为 `307f5f835817d37bad2fb33d579f382442da71217560c95272ff55297acd981b`。计划 2,270 轮，已写入 373 轮，没有结束标记。未知进程终止原因。另有第 270 轮实际间隔为 29,984 ms，超出原 10 ms 容差。使用以下命令检查，预期退出码为 2。该记录不能纳入通过次数。

```sh
node scripts/inspect-soak.ts eval/archive/operator-interrupted.ndjson
```
