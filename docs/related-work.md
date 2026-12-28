# 五个模块的已有方法与课程改进

本项目处理单店、单商品在指定时间段内的销量下降。下列来源说明哪些思路已有先例。课程贡献应落实到代码中改变了哪一步决策，以及同一批案例上能否胜过可复现的基线。外部论文的成绩不参与比较，也不能据此认定学术首创或个人代码归属。

## M1 诊断任务调度与局部修复 · Yan Zhuo

Airflow 支持[按下游权重调整优先级](https://airflow.apache.org/docs/apache-airflow/stable/administration-and-deployment/priority-weight.html)和[选择下游任务重跑](https://airflow.apache.org/docs/apache-airflow/stable/core-concepts/dag-run.html)。

[调度器](../src/algorithms/scheduler.ts)对已就绪任务依次比较异常程度、可达下游节点数和预计成本。失败时只重算失败节点与依赖其结果的任务。[主流程](../src/agent/diagnose.ts)目前预设异常程度，不能声称从实时销量自动学习优先级。

**怎么验证**　固定并发数和故障位置，分别用先到先执行替换优先排序、用全量重跑替换局部修复。先核对最终输出一致，再比较关键任务完成时间和重复调用数。少重跑不能单独证明调度更快。见[调度计时](m1-timing.md)和[故障实验](m12-challenge.md)。

## M2 经营证据的动态上下文预算 · Yan Han

Jiang 等的 [LLMLingua（EMNLP 2023）](https://aclanthology.org/2023.emnlp-main.825/)将预算控制与逐步压缩提示词结合。

[预算算法](../src/algorithms/context-budget.ts)估算中文和高密度内容的 Token 消耗，按证据类别和重要度选择已有摘要或原文，再按每个额外 Token 带来的优先分值恢复原文。这里选择的是整条证据的版本，尚不能证明模型回答变好或实际账单下降。

**怎么验证**　让按输入顺序装入的基线也能使用相同摘要。固定预算、分词器和证据集，打乱输入顺序，比较实际超限率、关键事实和反证保留率。若只保留更多支持证据，不能声称诊断更可信。见[预算对照](m12-challenge.md)。另有[保护反证的候选策略](m2-balanced.md)，未设为业务默认。

## M3 电商数据工具调用决策 · Zheng Sitian

[NIST SP 800-162](https://csrc.nist.gov/pubs/sp/800/162/upd2/final)介绍了属性访问控制。[LangChain 人工审核中间件](https://docs.langchain.com/oss/python/langchain/human-in-the-loop)可按策略暂停工具调用并等待人工决定。

[调用决策](../src/algorithms/tool-gate.ts)在首次读取、补查和重试时重新匹配所需指标、工具能力、数据源状态、权限与审批条件。硬性禁止优先于审批。当前主流程限于只读查询，不能据此宣称通过安全认证或已接入真实审批服务。

**怎么验证**　与沿用首次授权结果的策略配对，在两次读取间撤权或停用数据源。按适配器实际进入次数核查，应阻止或待审批时任何一次执行均算失败。同时统计合法查询误拦，避免全部拒绝也能得高分。见[调用挑战实验](m3-challenge.md)。

## M4 多源证据异常原因排序 · Li Yiheng

Bhagwan 等的 [Adtributor（NSDI 2014）](https://www.microsoft.com/en-us/research/publication/adtributor-revenue-debugging-in-advertising-systems/)从解释力、简洁性和异常程度等角度定位广告收入异常相关的维度。

[原因排序](../src/algorithms/ranking.ts)在缺货、流量、转化、价格与促销四类假设间比较支持证据和反证，结合数据质量、变化先后及同星期基准，区分首次下跌与后续缺货加重。排序分数不能解释为因果概率。

**怎么验证**　给各组相同的完整观测，逐项去掉时序、质量或反证，分开统计单因首位命中、混因首因命中和前两位原因召回。若某项只改变分数，不能宣称它提高了准确率。见[跨场景评测](scenario-shift.md)。

## M5 诊断结论核验与定向补查 · Li Zhen

[Shim 等（NeurIPS 2018）](https://proceedings.neurips.cc/paper/2018/hash/e5841df2166dd424a57127423d276bbe-Abstract.html)研究了有成本约束时如何学习继续获取特征或停止并预测。

[核验器](../src/algorithms/verification.ts)把证据缺口、冲突和候选原因难以区分等需求按指标累计，再除以预设查询成本，每轮建议一项补查。例如缺货晚于首次下跌时，继续核查此前的促销与价格。证据仍不足时保留判断。这是启发式选择，未训练强化学习策略，也没有全局最优保证。

**怎么验证**　固定核验器、初始信息和补查上限，对比固定查询顺序，再单独关闭迟发缺货后的追查。并列报告正确结论、错误强结论、误拒判和实际调用次数。若错误减少却大量拒判，需说明代价。见[分场景对照](scenario-shift.md)和[独立反例](independent-review.md)。

以上是可证伪的验收方法。引用具体成绩时请同时注明样本来源、源码版本及失败案例。已用于调试的合成数据不能当作未接触的盲测，详见[创新性与证据审计](innovation-audit.md)。
