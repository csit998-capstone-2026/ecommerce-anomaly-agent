# 本地台账的接口约定

## 读写

跟进版监听本机回环地址。诊断和实验入口复用现有服务。跟进页面为 `/followup`。新增接口只接受本机同源请求，要求自定义请求头 `X-Followup: 1` 并禁止跨域放行。写入使用带随机 UUID 的 `Idempotency-Key` 和小型 JSON。请求体拒绝多余字段、重复键及无效字符。首版单台账最多 500 个事项，每个最多 200 条记录。达到上限时拒绝新增且保留原数据。

| 路径 | 含义 |
|---|---|
| GET /api/followup | 每个事项的最近一版和当前总数，按最近写入排序 |
| GET /api/followup/stats | 持久计数和本次启动的工作量、重试、冲突及锁等待 |
| GET /api/followup/runs/:runId | 从服务端原任务生成登记预览，指出已登记版本或可衔接的父版本 |
| GET /api/followup/items/:id | 一个事项的有序处理记录、当前版本及 ETag |
| POST /api/followup | 登记一个新版本，带 runId、inputVersion、owner、due、note |
| POST /api/followup/items/:id | 添加记录，除共同字段 owner、due、note 外还带 action 与 If-Match。只有 attach 需要 runId 和 inputVersion |
| POST /api/followup/receipt | 仅带请求键和空对象，查询提交去向。无命中时不进行写入 |

版本条件为带双引号的正整数。首次成功返回 201，重放返回 200。回执包含事项 ID、当次登记的修订序号及是否重放，调用者再取最新记录。相同键严格绑定事项、原修订号、操作和规范化输入。在写事务内先处理重放，再进行业务检查。异常采用稳定的 code。

| 操作 | 允许的原状态 | 结果 |
|---|---|---|
| create | 无同版记录 | pending |
| note | pending、working | 保持原状态 |
| start | pending | working |
| finish | working | closed，复查日清空 |
| reopen | closed | working |
| attach | pending、working | 保持原状态，绑定直接后续 |

owner 去除两端空白后限 1 至 32 个 Unicode 码点，note 为 1 至 500 个码点，允许换行。due 为 null 或有效公历日期 YYYY-MM-DD。复查日可以早于今天，便于补登逾期项。每次提交均需说明。用户可以修改经手人或复查日，历史记录保留各自原值。

## 失败后怎么继续

- 400 或 415 提示核对字段与格式。缺少请求键或修订条件返回 428。
- 404 说明来源丢失或回执尚未找到。核对操作不能隐式创建新记录。
- 409 区分键复用、版本已登记、任务尚未完成、有新复核、来源不匹配及不允许的状态变化。提供可定位的既有事项编号。412 提示本地编辑落后于服务端，先重新阅读。
- 503 表示本地写锁竞争或服务正在关闭。只可沿用原键和原内容重试。异常断线后可先查回执。不得把不确定结果自动翻译为已保存或已丢失。
- 备注草稿不持久化。窗口刷新后，用会话内的最小提醒核对未知结果。只保留不含正文的随机回执键。
