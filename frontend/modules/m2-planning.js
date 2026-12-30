// M2 · Yan Zhuo — task graph, dispatch and local recovery. See docs/data-flow.md.
(function () {
  'use strict';
  const rate = (a,b) => b ? a / b : null;

  function buildJobs(items,share) {
    const nodes=new Map();
    function request(id,label,deps,p) {
      if (!nodes.has(id)) nodes.set(id,{id,label,deps,weight:0,products:[],level:0});
      const job=nodes.get(id);
      job.weight+=p.loss;
      job.products.push(p.id);
      return id;
    }
    for(const p of items) {
      const facts=request('sku/'+p.id,'读取商品日报',[],p);
      const deps=[facts];
      if(p.type!=='solo') {
        const scope=share?p.key:JSON.stringify([p.key,p.id]);
        deps.push(request('scope/'+scope,p.type==='offer'?'读取活动快照':'读取仓库快照',[],p));
      }
      request('compare/'+p.id,'比较同期指标',deps,p);
    }
    return [...nodes.values()];
  }

  // Run both policies on an identical graph. Present all initial jobs in input
  // order. New jobs enter the ready queue after their last prerequisite finishes.
  function dispatch(nodes,slots,prioritize) {
    const waiting=new Map(),children=new Map(),ready=[],rounds=[];
    let done=0,weighted=0,loss=0,first=0;
    for(const job of nodes) {
      if(!job.deps.length)ready.push(job);
      waiting.set(job.id,job.deps.length);
      for (const id of job.deps) {
        if(!children.has(id))children.set(id,[]);
        children.get(id).push(job);
      }
    }
    while(ready.length) {
      if(prioritize)ready.sort((a,b)=>b.weight-a.weight || b.products.length-a.products.length);
      const batch=ready.splice(0,slots);
      rounds.push(batch);
      for(const job of batch) {
        done++;
        if(prioritize)job.level=rounds.length;
        if(job.id.startsWith('compare/')) {
          first ||= rounds.length;
          weighted+=rounds.length*job.weight;
          loss+=job.weight;
        }
        for(const child of children.get(job.id)||[]) {
          waiting.set(child.id,waiting.get(child.id)-1);
          if(!waiting.get(child.id))ready.push(child);
        }
      }
    }
    if(done!==nodes.length)throw Error('计划中存在循环或缺失依赖');
    return {rounds,first,average:rate(weighted,loss)};
  }

  // The initial plan remains the comparison baseline. Each M5 request has its
  // own one-job plan, executed only after the previous verification finishes.
  function plan({items,slots,query}) {
    if (!Number.isSafeInteger(slots) || slots < 1) throw Error('M2 · 执行位必须为正整数');
    if (query) {
      const nodes = [{
        id:query.id, label:query.need, deps:[], weight:query.value, products:query.skuIds
      }];
      return {nodes,slots,...dispatch(nodes,slots,true)};
    }
    const nodes=buildJobs(items,true),independent=buildJobs(items,false);
    const fifo=dispatch(nodes,slots,false);
    return {nodes,slots,baseline:independent.length,fifo,...dispatch(nodes,slots,true)};
  }

  // Starting with one invalid output, trace just the downstream jobs to retry.
  function affected(schedule, failed) {
    if (!schedule.nodes.some(n=>n.id===failed)) return [];
    const dirty=new Set([failed]);
    const ordered=schedule.rounds.flat();
    for (const n of ordered) {
      if (n.deps.some(id=>dirty.has(id))) dirty.add(n.id);
    }
    return ordered.filter(n=>dirty.has(n.id));
  }
  globalThis.StoreM2 = Object.freeze({plan,affected});
})();
