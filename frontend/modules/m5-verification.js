// M5 · Li Zhen — verify each candidate, choose one gap or explain why to stop.
// Only the shared reader can release a rule date or charge the budget.
(function () {
  'use strict';

  function verify({scope,groups,ranking,catalog,receipts,spent,limit}) {
    const byId = new Map(groups.map(group => [group.id,group]));
    const verdicts = ranking.map(({groupId,key,date,quality}) => {
      const origin = byId.get(groupId).onset;
      const late = Boolean(date && origin && date > origin);
      const atBoundary = Boolean(origin && origin === scope.dates[0]);
      const supported = Boolean(date && origin && !atBoundary && !late && quality >= .75);
      const decision = late ? '与初跌矛盾' : supported ? '支持线索' :
        (!origin || quality < .75 || atBoundary) ? '数据不足' : '暂缓归因';
      return {groupId,key,late,atBoundary,supported,decision};
    });

    const completed = new Set(receipts.map(r => r.id));
    const candidates = [];
    for (const row of ranking) {
      if (row.key !== 'coupon') continue;
      const option = catalog.find(q => q.groupId === row.groupId);
      if (completed.has(option.id)) continue;
      const value = (row.score + 10) * byId.get(row.groupId).loss;
      candidates.push({...option,value});
    }
    candidates.sort((a,b) => b.value/b.price - a.value/a.price);
    const next = candidates.find(q => q.allowed && spent + q.price <= limit)?.id ?? null;
    let stop = '';
    if (!next) {
      if (candidates.some(q => q.allowed)) stop = '补查预算已用完';
      else if (candidates.length) stop = '缺少一致的规则记录';
      else if (!ranking.length) stop = '缺少可核验的经营指标';
      else if (verdicts.every(r => r.supported)) stop = '已核对全部候选的时间关系';
      else if (verdicts.some(r => r.supported)) stop = '已核对可用记录，保留未决项';
      else stop = '暂无其他可用记录，暂缓归因';
    }
    return {verdicts,candidates,next,stop};
  }

  globalThis.StoreM5 = Object.freeze({verify});
})();
