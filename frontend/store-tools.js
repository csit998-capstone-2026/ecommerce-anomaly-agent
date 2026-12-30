// The local read-only layer. A run owns a single copy of its business dates,
// raw rows and gated rule log. Modules receive projections, never this closure.
(function () {
  'use strict';
  const {check,freeze} = StoreContracts;
  const sum = list => list.reduce((a,b) => a+b,0);
  const rate = (a,b) => a == null || !b ? null : a/b;
  const total = (rows,key) => rows.every(r => r[key] != null) ? sum(rows.map(r => r[key])) : null;
  const days = (items,key) => items[0][key].map((_,i) => sum(items.map(p => p[key][i].units)));
  function summary(rows) {
    const units = total(rows,'units'), visits = total(rows,'visits'), orders = total(rows,'orders');
    return {units,visits,orders,perVisit:rate(orders,visits),failRate:rate(total(rows,'failed'),total(rows,'attempts')),
      stockout:rows.filter(d => d.stock === 0).length, stockRead:rows.filter(d => d.stock != null).length};
  }

  function open(data,span) {
    const {shop,end,sample} = data;
    check(shop && typeof sample === 'boolean' && data.products.length > 0 && data.products.length <= 500,
      '输入', '需要一家店铺和 1 至 500 款商品');
    const calendar = Array.from({length:14},(_,i) => StoreData.day(end,i-13));
    const scope = freeze({shop,end,sample,span,dates:calendar.slice(-span),comparison:calendar.slice(7-span,7)});
    const rows = new Map(), log = new Map();
    const sales = ({date,units,offer,warehouse}) => ({date,units,offer,warehouse});
    const products = data.products.map(({id,name,rows:input}) => {
      check(id && !rows.has(id) && input.length === 14 && input.every((r,i) =>
        r.date === calendar[i] && Number.isSafeInteger(r.units) && r.units >= 0 && r.units <= 1e9),
      '输入', '商品编号、连续 14 天的日期或成交件数不一致');
      const daily = input.map(({change,...row}) => row);
      const ref = daily.slice(7-span,7), live = daily.slice(-span);
      const a = summary(ref), b = summary(live), base = a.units, current = b.units;
      const loss = base-current, fall = rate(loss,base);
      rows.set(id,{id,name,ref,live,a,b,base,current,loss,fall,fixed:base > 0 && fall >= .30});
      log.set(id,input.slice(-span).filter(r => r.change).map(r =>
        ({id,offer:r.offer,observedDate:r.date,date:r.change})));
      return {id,ref:ref.map(sales),live:live.map(sales),base,current,loss,fall};
    });

    // Resolve M1 membership against the original rows once. Group identifiers are
    // local to this snapshot. Only the trigger policy and onset belong to M1.
    function summarize(pools) {
      check(Array.isArray(pools),'M1','需要商品分组数组');
      const seen = new Set(), keys = new Set(), groups = [];
      for (const {type,label,onset,members} of pools) {
        const key = JSON.stringify([type,label]);
        check(['solo','offer','warehouse'].includes(type) && label && !keys.has(key) && Array.isArray(members) && members.length &&
          (onset === '' || scope.dates.includes(onset)), 'M1','分组重复、类型或起跌日错误');
        keys.add(key);
        const selected = [];
        for (const {id,threshold,single,collective} of members) {
          const p = rows.get(id);
          check(p && !seen.has(id) && (type === 'solo' ? label === id : p.live.some(r => r[type] === label)),
            'M1','商品重复、未知或分组不属于该商品');
          check(Number.isFinite(threshold) && threshold >= 0 && threshold <= 1 &&
            typeof single === 'boolean' && typeof collective === 'boolean','M1','阈值或触发标记错误');
          seen.add(id);
          Object.assign(p,{type,label,key,threshold,single,collective,flag:single || collective});
          if (p.flag) selected.push(p);
        }
        if (!selected.length) continue;
        const a = summary(selected.flatMap(p => p.ref)), b = summary(selected.flatMap(p => p.live));
        groups.push({type,label,key,items:selected,a,b,loss:a.units-b.units,
          ref:days(selected,'ref'),live:days(selected,'live'),onset,id:groups.length+1,
          stockItems:selected.filter(p => p.b.stockout > 0).length});
      }
      check(seen.size === rows.size,'M1','有商品未参与筛查');
      groups.sort((a,b) => b.loss-a.loss);
      const items = [...rows.values()], flagged = items.filter(p => p.flag).sort((a,b) => b.loss-a.loss);
      const ref = days(items,'ref'), live = days(items,'live');
      const base = sum(ref), current = sum(live), loss = base-current;
      return freeze({...scope,base,current,loss,ref,live,items,groups,flagged,fall:rate(loss,base),
        offset:sum(groups.map(g => g.loss))-loss});
    }

    // Materialize records only for completed comparisons, then restore the
    // reporting order so changing the dispatch policy cannot bias M3 selection.
    function collect(result,schedule) {
      const completed = new Map();
      for (const task of schedule.rounds.flat()) {
        if (task.id.startsWith('compare/')) {
          const id = task.id.slice('compare/'.length);
          completed.set(id,rows.get(id));
        }
      }
      const groupByKey = new Map(result.groups.map(g => [g.key,g]));
      const records = result.flagged.map(({id}) => {
        const p = completed.get(id), g = groupByKey.get(p.key);
        const live = p.live.map(({date,units,stock,note}) => ({date,units,stock,note}));
        return {id,group:g.id,type:g.type,label:g.label,representative:g.items[0].id === id,
          base:p.base,current:p.current,loss:p.loss,live};
      });
      const numeric = ({date,units,visits,orders,stock,price,promo,attempts,failed}) =>
        ({date,units,visits,orders,stock,price,promo,attempts,failed});
      const groups = result.groups.map(({id,loss,onset,a,b,stockItems,live,items}) => ({
        id,loss,onset,a,b,stockItems,live,
        items:items.map(p => ({id:p.id,ref:p.ref.map(numeric),live:p.live.map(numeric)}))
      }));

      // Metadata may explain a blocked query. Dates stay private until read().
      const answers = new Map();
      const catalog = result.groups.map(g => {
        const id = 'rule/'+g.id;
        const sources = g.items.flatMap(p => log.get(p.id)).filter(row => row.offer === g.label);
        const dates = [...new Set(sources.map(r => r.date))];
        const blocked = g.type !== 'offer' ? '无法确定关联活动' :
          dates.length > 1 ? '记录存在多个生效日' : !dates.length ? '缺少活动生效记录' :
          dates[0] > scope.end ? '生效时间晚于数据截止日' : '';
        const option = {id,groupId:g.id,need:'核对规则生效日',price:1,allowed:!blocked,blocked};
        if (!blocked) {
          const {date,id:skuId,observedDate} = sources[0];
          answers.set(id,{id,groupId:g.id,date,price:option.price,source:{skuId,observedDate}});
        }
        return option;
      });
      function read(task,receipts,limit) {
        const answer = answers.get(task.id);
        const spent = sum(receipts.map(r => r.price));
        check(answer && !receipts.some(r => r.id === task.id) && spent + answer.price <= limit,
          '公共取数','补查不可用、已执行或超出预算');
        return freeze(answer);
      }
      return {records:freeze(records),groups:freeze(groups),catalog:freeze(catalog),read};
    }
    return {scope,products:freeze(products),summarize,collect};
  }

  globalThis.StoreTools = Object.freeze({open});
})();
