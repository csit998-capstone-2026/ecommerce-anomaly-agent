// The same synchronous pipeline runs on file:// and in Node (store.mjs).
// Team members edit frontend/modules/m*.js. Cross-module rules live in contracts.js.
(function () {
  'use strict';
  const {check,freeze,causeId} = StoreContracts;
  const defaults = {m1:StoreM1,m2:StoreM2,m3:StoreM3,m4:StoreM4,m5:StoreM5};

  function create(overrides = {}) {
    const modules = {...defaults};
    for (const [id,methods] of Object.entries(overrides)) {
      check(Object.hasOwn(defaults,id) && methods && typeof methods === 'object','模块','未知模块 '+id);
      for (const [name,fn] of Object.entries(methods)) {
        check(Object.hasOwn(defaults[id],name) && typeof fn === 'function','模块','未知方法 '+id+'.'+name);
      }
      modules[id] = Object.freeze({...defaults[id],...methods});
    }
    const {m1,m2,m3,m4,m5} = modules;
    function run(data,{span=7,budget=640,limit=2,slots=3}={}) {
      if (![3,7].includes(span) || ![320,640,1280].includes(budget) ||
          ![0,1,2].includes(limit) || ![1,3,6].includes(slots)) {
        throw Error('诊断参数不在支持范围内。');
      }
      const tools = StoreTools.open(data,span);
      const {scope,products} = tools;
      const result = tools.summarize(m1.detect(freeze({scope,products})));
      const flow = [{stage:'M1',products:products.length,flagged:result.flagged.length,groups:result.groups.length}];
      if (!result.flagged.length) return noTrigger(result,flow,slots,budget,limit);

      const items = result.items.filter(p => p.flag).map(({id,type,key,loss}) => ({id,type,key,loss}));
      function dispatch(query) {
        const input = freeze({scope,items:query ? [] : items,slots,query});
        const plan = StoreContracts.plan(m2.plan(input),input);
        flow.push({stage:'M2',jobs:plan.nodes.length,rounds:plan.rounds.length,query:query?.id ?? null});
        return freeze(plan);
      }

      const schedule = dispatch(null);
      const {records,groups,catalog,read} = tools.collect(result,schedule);
      flow.push({stage:'tools',records:records.length});
      const summaries = result.groups.map(({id,type,label,onset,loss,a,b}) =>
        ({id,type,label,onset,loss,base:a.units,current:b.units}));
      const displayGroups = new Map(result.groups.map(g => [g.id,g]));
      const originals = new Map(result.flagged.map(p => [p.id,p]));
      const trace = [];
      let receipts = [], spent = 0, first, pending;

      // A successful iteration consumes at least one unit. The public reader
      // also rejects duplicates, out-of-scope queries and exhausted budgets.
      while (true) {
        const packInput = freeze({scope,records,budget,receipts});
        const context = m3.pack(packInput);
        StoreContracts.context(context,packInput);
        flow.push({stage:'M3',kept:context.kept.length,used:context.used,receipts:receipts.length});

        // Never expose discarded text, full versions of compressed snippets or
        // imported customer notes to the ranking branch.
        const kept = context.kept.map(({id,group,body,counter,text}) =>
          scope.sample ? {id,group,body,counter,text} : {id,group,counter});
        const rankInput = freeze({scope,groups,kept,receipts:context.receipts});
        const ranking = m4.rank(rankInput);
        StoreContracts.ranking(ranking,rankInput);
        flow.push({stage:'M4',candidates:ranking.length});

        const verifyInput = freeze({scope,groups:summaries,ranking,catalog,receipts,spent,limit});
        const decision = m5.verify(verifyInput);
        const {verdicts,candidates,next} = StoreContracts.decision(decision,verifyInput);
        flow.push({stage:'M5',spent,next:decision.next,stop:decision.stop});

        // Reattach display-only data by ID after all policy decisions.
        const sources = new Map(context.kept.map(entry => [entry.id,entry]));
        const ranked = ranking.map(row => {
          const {late,atBoundary,supported,decision} = verdicts.get(causeId(row));
          const text = row.textIds.map(id => {
            const entry = sources.get(id);
            const original = originals.get(id).live.find(r => r.date === entry.text.date);
            return {...entry,text:original};
          });
          return {...row,group:displayGroups.get(row.groupId),text,late,atBoundary,supported,decision};
        });
        const remaining = candidates.map(q => ({...q,group:displayGroups.get(q.groupId)}));
        first ??= {initial:ranked,candidates:remaining};
        if (pending) {
          const after = ranked.find(r => causeId(r) === causeId(pending.before));
          check(after,'M4','补查后缺少原候选，无法比较核验结果');
          trace.push({...pending,after});
        }
        if (!next) {
          const review = {...first,ranked,trace,remaining,spent,limit,stop:decision.stop};
          return {...result,schedule,context,review,flow};
        }

        const group = displayGroups.get(next.groupId);
        const before = ranked.find(r => r.key === 'coupon' && r.groupId === group.id);
        const plan = dispatch({...next,skuIds:group.items.map(p => p.id)});
        const receipt = read(plan.rounds[0][0],receipts,limit);
        spent += receipt.price;
        receipts = [...receipts,receipt];
        pending = {...next,group,before,date:receipt.date,source:receipt.source,task:plan.nodes[0]};
        flow.push({stage:'tools',query:receipt.id,price:receipt.price});
      }
    }
    return Object.freeze({run,affected:m2.affected,modules:Object.freeze(modules)});
  }

  function noTrigger(result,flow,slots,budget,limit) {
    const stats = {rounds:[],first:0,average:null};
    const schedule = {...stats,nodes:[],slots,baseline:0,fifo:stats};
    const context = {budget,used:0,pool:[],kept:[],fixed:[],chars:0,condensed:0,receipts:[]};
    const review = {initial:[],ranked:[],trace:[],candidates:[],remaining:[],spent:0,limit,stop:'本轮无异常商品'};
    return {...result,schedule,context,review,flow};
  }

  globalThis.StoreDiagnosis = Object.freeze({...create(),create});
})();
