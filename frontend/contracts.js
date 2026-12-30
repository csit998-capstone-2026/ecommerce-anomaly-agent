// Shared checks for the desktop pipeline. Keep these independent of policy
// thresholds, priority formulas and scores. See docs/data-flow.md.
(function () {
  'use strict';
  function check(ok,stage,message) {
    if (!ok) throw Error(stage+' · '+message);
  }
  function freeze(value) {
    if (value && typeof value === 'object' && !Object.isFrozen(value)) {
      Object.freeze(value);
      for (const child of Object.values(value)) freeze(child);
    }
    return value;
  }
  const ratio = n => Number.isFinite(n) && n >= 0 && n <= 1;

  function plan(schedule,{items,slots,query}) {
    check(Array.isArray(schedule?.nodes) && Array.isArray(schedule.rounds),'M2','缺少图或轮次');
    const jobs = new Map(schedule.nodes.map(n => [n.id,n]));
    const skus = new Set(query ? query.skuIds : items.map(p => p.id));
    check(schedule.slots === slots && jobs.size === schedule.nodes.length,
      'M2','执行位不一致或任务编号重复');
    function validateRounds(rounds) {
      const done = new Set();
      const canonical = rounds.map(batch => {
        check(batch.length && batch.length <= slots,'M2','执行轮为空或超过并发上限');
        const selected = batch.map(entry => jobs.get(entry.id));
        for (const job of selected) {
          check(job && typeof job.id === 'string' && typeof job.label === 'string' &&
            Number.isFinite(job.weight) && job.deps.every(id => done.has(id)) &&
            job.products.length && job.products.every(id => skus.has(id)),
            'M2','未知任务、依赖未完成或商品不属于本轮');
        }
        for (const job of selected) {
          check(!done.has(job.id),'M2','任务重复执行');
          done.add(job.id);
        }
        return selected;
      });
      check(done.size === jobs.size,'M2','存在未执行的任务');
      return canonical;
    }
    const rounds = validateRounds(schedule.rounds);
    rounds.forEach((batch,i) => check(batch.every(job => job.level === i+1),'M2','标注轮次与调度顺序不一致'));
    if (query) {
      const task = jobs.get(query.id);
      check(jobs.size === 1 && task && task.products.length === skus.size &&
        new Set(task.products).size === skus.size,'M2','补查任务与 M5 建议不一致');
      return {...schedule,rounds};
    }
    check(Array.isArray(schedule.fifo?.rounds),'M2','首轮需要同一任务图的 FIFO 对照');
    const fifo = {...schedule.fifo,rounds:validateRounds(schedule.fifo.rounds)};
    const keys = new Map(items.map(p => [p.id,p.key]));
    for (const p of items) {
      const task = jobs.get('compare/'+p.id);
      const daily = jobs.get('sku/'+p.id);
      check(daily?.products.length === 1 && daily.products[0] === p.id &&
        task?.products.length === 1 && task.products[0] === p.id && task.deps.includes(daily.id),
        'M2','每个触发商品必须先读取对应日报再比较');
      const sources = task.deps.filter(id => id.startsWith('scope/')).map(id => jobs.get(id));
      check((p.type === 'solo' || sources.length > 0) && sources.every(source =>
        source.products.includes(p.id) && source.products.every(id => keys.get(id) === p.key)),
        'M2','缺少快照或跨组共享');
    }
    return {...schedule,rounds,fifo};
  }

  function context(packet,{records,budget,receipts}) {
    check([packet?.kept,packet?.pool,packet?.fixed,packet?.receipts].every(Array.isArray),
      'M3','缺少上下文片段或回执');
    const byId = new Map(records.map(r => [r.id,r]));
    const seen = new Set();
    let used = 0;
    for (const {id,group,body,text} of packet.kept) {
      const record = byId.get(id);
      check(record && record.group === group && !seen.has(id) && typeof body === 'string' && body,
        'M3','片段来源重复、缺失或跨组');
      if (text) check(body.includes(text.note) && record.live.some(r =>
        r.date === text.date && r.note && r.note === text.note),'M3','原文必须可追溯且包含在预算内');
      seen.add(id);
      used += Array.from(body).length + 1;
    }
    check(used === packet.used && budget === packet.budget && used <= budget,
      'M3','片段字符数或预算不一致');
    check(packet.receipts.length === receipts.length && packet.receipts.every((r,i) => {
      const original = receipts[i];
      return r.id === original.id && r.groupId === original.groupId && r.date === original.date &&
        r.price === original.price && r.source?.skuId === original.source.skuId &&
        r.source?.observedDate === original.source.observedDate;
    }),'M3','补查回执被改写、丢失或重复');
  }

  const causeId = r => JSON.stringify([r.groupId,r.key]);
  function ranking(rows,{scope,groups,kept,receipts}) {
    check(Array.isArray(rows),'M4','需要候选数组');
    const ids = new Set(groups.map(g => g.id)), seen = new Set();
    const sources = new Map(kept.filter(x => x.text).map(x => [x.id,x.group]));
    for (const r of rows) {
      const id = causeId(r);
      check(ids.has(r.groupId) && !seen.has(id) &&
        ['stock','coupon','visits','orders','price','promo'].includes(r.key),
      'M4','候选编号重复、未知或跨组');
      seen.add(id);
      check([r.score,r.numericScore].every(n => Number.isFinite(n) && ratio(n/100)) &&
        ratio(r.quality) && ratio(r.weight) && typeof r.title === 'string' && typeof r.reason === 'string',
        'M4','得分或权重越界');
      check(Array.isArray(r.textIds) && (!r.weight || (scope.sample && r.textIds.length)) &&
        new Set(r.textIds).size === r.textIds.length &&
        r.textIds.every(sku => sources.get(sku) === r.groupId),'M4','只能引用本组已选中的示例原文');
      const validDate = r.key === 'coupon'
        ? r.date === (receipts.find(item => item.groupId === r.groupId)?.date || '')
        : r.date === '' || scope.dates.includes(r.date);
      check(validDate,'M4','日期超出窗口或没有对应的规则回执');
    }
  }

  function decision(result,{scope,groups,ranking,catalog,receipts,spent,limit}) {
    check(Array.isArray(result?.verdicts) && Array.isArray(result.candidates) && typeof result.stop === 'string',
      'M5','缺少核验结果、可选查询或停止原因');
    const verdicts = new Map(result.verdicts.map(r => [causeId(r),r]));
    check(verdicts.size === ranking.length && result.verdicts.length === ranking.length &&
      ranking.every(r => verdicts.has(causeId(r))),'M5','核验与候选未一一对应');
    const onsets = new Map(groups.map(g => [g.id,g.onset]));
    for (const candidate of ranking) {
      const row = verdicts.get(causeId(candidate));
      const origin = onsets.get(candidate.groupId);
      const late = Boolean(origin && candidate.date && candidate.date > origin);
      check(row.late === late && row.atBoundary === (origin === scope.dates[0]) &&
        typeof row.supported === 'boolean' && typeof row.decision === 'string' &&
        (!row.supported || (candidate.date && origin && !late && !row.atBoundary)),
        'M5','核验状态或时间关系不一致');
    }
    const seen = new Set(receipts.map(r => r.id));
    const candidates = result.candidates.map(({id,value}) => {
      const option = catalog.find(q => q.id === id);
      check(option && !seen.has(id) && Number.isFinite(value) && value >= 0 &&
        ranking.some(r => r.key === 'coupon' && r.groupId === option.groupId),
      'M5','补查对象重复或缺少对应候选');
      seen.add(id);
      // Cost, scope and permission always come from the shared catalog.
      return {...option,value};
    });
    const next = candidates.find(q => q.id === result.next);
    check(result.next === null ? Boolean(result.stop) :
      next?.allowed && spent + next.price <= limit && !result.stop,'M5','停止理由、补查对象或预算不合法');
    return {verdicts,candidates,next};
  }

  globalThis.StoreContracts = Object.freeze({check,freeze,plan,context,ranking,decision,causeId});
})();
