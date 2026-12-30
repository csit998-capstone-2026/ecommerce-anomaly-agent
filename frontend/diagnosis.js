// UI demonstrator for the store investigation. No network requests or model credentials.
// All comparisons use the same selected window. Dates are business days, not local times.
(function () {
  'use strict';
  const sum = list => list.reduce((a,b)=>a+b,0);
  const total = (rows,key) => rows.length && rows.every(r=>r[key]!=null) ? sum(rows.map(r=>r[key])) : null;
  const rate = (a,b) => a == null || !b ? null : a / b;
  const clamp = x => Math.max(0,Math.min(1,x));
  const median = values => {
    const s=values.slice().sort((a,b)=>a-b);
    return (s[Math.floor((s.length-1)/2)]+s[Math.floor(s.length/2)])/2;
  };
  const unique = values => [...new Set(values.filter(Boolean))];
  const days = (items,key) => items[0][key].map((_,i) => sum(items.map(s=>s[key][i].units)));
  const windowSummary = rows => {
    const units=total(rows,'units'), visits=total(rows,'visits'), orders=total(rows,'orders');
    const attempts=total(rows,'attempts'), failures=total(rows,'failed');
    return {units,visits,orders,perVisit:rate(orders,visits),failRate:rate(failures,attempts),
      stockout:rows.filter(d=>d.stock===0).length, stockRead:rows.filter(d=>d.stock!=null).length};
  };

  // M1. A strong single-item signal or an aligned, material group shift can trigger review.
  function screen(data, span) {
    const pools=new Map();
    const items=data.products.map(p=>{
      const ref=p.rows.slice(7-span,7), live=p.rows.slice(14-span);
      const a=windowSummary(ref), b=windowSummary(live);
      const base=a.units, current=b.units, loss=base-current, fall=rate(loss,base);
      const mid=median(ref.map(r=>r.units));
      const noise=median(ref.map(r=>Math.abs(r.units-mid)));
      const threshold=Math.max(.16,Math.min(.5,2*noise/Math.max(1,mid)));
      const single=loss>=5 && fall>=threshold;
      const offer=unique(live.map(r=>r.offer)), warehouse=unique(live.map(r=>r.warehouse));
      // One accounting cohort per item avoids counting a loss twice. Never merge unrelated items.
      const type=offer.length===1?'offer':warehouse.length===1?'warehouse':'solo';
      const label=type==='offer'?offer[0]:type==='warehouse'?warehouse[0]:p.id;
      const key=JSON.stringify([type,type==='solo'?p.id:label]);
      const item={id:p.id,name:p.name,ref,live,base,current,loss,fall,a,b,threshold,single,
        fixed:base>0 && fall>=.30,type,label,key};
      if (!pools.has(key)) pools.set(key,[]);
      pools.get(key).push(item);
      return item;
    });
    for (const group of pools.values()) {
      const affected=group.filter(p=>p.fall>=.1 && p.loss>=3);
      const batch=group[0].type!=='solo' && affected.length>=3 && affected.length/group.length>=.6;
      for (const p of group) {
        p.collective=batch && p.fall>=.1 && p.loss>=3;
        p.flag=p.single || p.collective;
      }
    }
    const groups=[...pools.values()].map(g=>g.filter(p=>p.flag)).filter(g=>g.length).map((rows,i)=>{
      const a=windowSummary(rows.flatMap(p=>p.ref)), b=windowSummary(rows.flatMap(p=>p.live));
      const ref=days(rows,'ref'), live=days(rows,'live');
      const start=live.findIndex((v,j)=>ref[j]>0 && v<=.8*ref[j]);
      const onset=start<0?'':rows[0].live[start].date;
      return {type:rows[0].type,label:rows[0].label,key:rows[0].key,items:rows,a,b,loss:a.units-b.units,
        ref,live,onset,id:i+1,stockItems:rows.filter(p=>p.b.stockout>0).length};
    }).sort((a,b)=>b.loss-a.loss);
    const ref=days(items,'ref'),live=days(items,'live');
    const base=sum(ref),current=sum(live),loss=base-current;
    const flagged=items.filter(p=>p.flag).sort((a,b)=>b.loss-a.loss);
    return {base,current,loss,ref,live,items,groups,flagged,fall:rate(loss,base),
      offset:sum(groups.map(g=>g.loss))-loss,dates:items[0].live.map(r=>r.date),comparison:items[0].ref.map(r=>r.date)};
  }

  // M2. Resolve each evidence goal against producers, reuse identical inputs, then
  // dispatch ready nodes in priority order. Edges point to dependent jobs.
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
  function plan(result,slots) {
    // Input order, independent of the UI's loss-ranked table.
    const items=result.items.filter(p=>p.flag);
    const nodes=buildJobs(items,true),independent=buildJobs(items,false);
    const fifo=dispatch(nodes,slots,false);
    const policy=dispatch(nodes,slots,true);
    return {nodes,slots,baseline:independent.length,fifo,...policy};
  }

  // M3. A character limit is deliberately used in this browser example. The
  // compressed and full versions retain their source keys. No tokenizer estimates.
  function pack(result,budget) {
    const pool=[];
    for(const p of result.flagged) {
      const short= p.id+' '+p.base+'→'+p.current+'件';
      const numbers=p.live.map(d=>d.units).join('/');
      const text=p.live.find(d=>d.note);
      const group=result.groups.find(g=>g.key===p.key);
      const counter=p.type==='warehouse' && p.b.stockRead===p.live.length && !p.b.stockout;
      const info=text?' · '+text.date+' '+text.note:'';
      const stock=p.b.stockRead===p.live.length?'零库存 '+p.b.stockout+' 天':'库存记录不全';
      const detail=short+' · '+p.label+' · 逐日销量 '+numbers+' · '+stock+info;
      const core=short+(counter?' · 全期有货':'')+(text?' · '+text.note:'');
      pool.push({id:p.id,group:group.id,full:detail,core,text,counter,loss:p.loss,
        priority:(counter?3:text?2:0)+(group.items[0].id===p.id?1:0)});
    }
    const cost=s=>Array.from(s).length+1;
    const fixed=[];
    let fixedCost=0;
    for (const record of pool) {
      if (fixedCost+cost(record.full)>budget) break;
      fixed.push(record);fixedCost+=cost(record.full);
    }
    const queue=pool.slice().sort((a,b)=>b.priority-a.priority || b.loss-a.loss);
    let used=0;
    const kept=[];
    for(const r of queue) {
      const body=cost(r.core)<cost(r.full)?r.core:r.full;
      if(used+cost(body)>budget)continue;
      kept.push({...r,body});
      used+=cost(body);
    }
    const extra=r=>cost(r.full)-cost(r.body);
    const utility=r=>(r.priority+1)*r.loss/Math.max(1,extra(r));
    for(const r of kept.slice().sort((a,b)=>utility(b)-utility(a))) {
      if(used+extra(r)>budget)continue;
      used+=extra(r);r.body=r.full;
    }
    return {budget,used,pool,kept,fixed,chars:sum(pool.map(r=>cost(r.full))),
      condensed:kept.filter(r=>r.body!==r.full).length};
  }

  // M4. Demo notes supply traceable observations. Only the sample has authored,
  // replayable text cues. Imported text is shown for manual review, never sent out.
  function rank(result,context,sample,answers) {
    const ranked=[];
    for (const group of result.groups) {
      const g=group, rows=g.items.flatMap(p=>p.live), origin=g.onset;
      const references=context.kept.filter(x=>x.group===g.id && x.text);
      const change=answers.get('rule/'+g.id);
      function add(key,title,numeric,reason,date,quality=1) {
        if(numeric==null || numeric<=0)return;
        const text=sample?references.filter(r=>key==='coupon'?/券|抵扣/.test(r.text.note):key==='stock'?/无货|无可售/.test(r.text.note):false):[];
        const qualityText=text.length?Math.min(1,text.length/2):0;
        const w=qualityText?(.25*qualityText)/(.75*quality+.25*qualityText):0;
        const late=Boolean(date && origin && date>origin);
        const atBoundary=Boolean(origin && origin===result.dates[0]);
        const supported=Boolean(date && origin && !atBoundary && !late && quality>=.75);
        const decision=late?'与初跌矛盾':supported?'支持线索':(!origin||quality<.75||atBoundary)?'数据不足':'暂缓归因';
        const numericScore=Math.round(100*clamp(numeric));
        const value=clamp(numeric)*(1-w)+w*.8;
        const score=Math.round(value*100*(late?.5:1));
        ranked.push({key,title,numericScore,score,reason,date,late,supported,decision,atBoundary,weight:w,group:g,text,quality});
      }
      if(g.b.failRate!=null && g.a.failRate!=null && g.b.failRate>g.a.failRate+.04) {
        add('coupon','优惠券使用异常',clamp((g.b.failRate-g.a.failRate)*2.5),
          '用券失败率从 '+percent(g.a.failRate)+' 升至 '+percent(g.b.failRate),change || '');
      }
      if(g.stockItems) {
        const record=rows.filter(d=>d.stock===0).map(d=>d.date).sort()[0];
        add('stock','可售库存不足',g.stockItems/g.items.length,
          g.items.length+' 款中有 '+g.stockItems+' 款出现零库存',record,g.b.stockRead/rows.length);
      }
      if(g.a.visits>0 && g.b.visits!=null && g.b.visits<g.a.visits*.90) {
        const start=g.live.findIndex((_,j)=> {
          const v=sum(g.items.map(p=>p.live[j].visits));
          return v<.9*sum(g.items.map(p=>p.ref[j].visits));
        });
        add('visits','访客流量下降',1-g.b.visits/g.a.visits,
          '两期访客日合计减少 '+(g.a.visits-g.b.visits),g.items[0].live[start]?.date);
      }
      if(g.a.perVisit>0 && g.b.perVisit!=null && g.b.perVisit<.9*g.a.perVisit) {
        add('orders','访客下单效率下降',1-g.b.perVisit/g.a.perVisit,
          '每百访客支付订单从 '+(100*g.a.perVisit).toFixed(1)+' 降至 '+(100*g.b.perVisit).toFixed(1),'');
      }
      const rises=g.items.flatMap(p=>p.live.filter((r,i)=>r.price!=null && p.ref[i].price>0 && r.price>p.ref[i].price*1.05));
      if(rises.length) add('price','商品提价',rises.length/rows.length,
        '有 '+rises.length+' 条日报价格比对照日高出 5% 以上',rises.map(r=>r.date).sort()[0]);
      const ended=g.items.flatMap(p=>p.live.filter((r,i)=>r.promo===0 && p.ref[i].promo===1));
      if(ended.length) add('promo','促销状态变化',ended.length/rows.length,
        '有 '+ended.length+' 条日报从促销转为非促销',ended.map(r=>r.date).sort()[0]);
    }
    return ranked.sort((a,b)=>b.score-a.score || b.group.loss-a.group.loss);
  }
  const percent=x=>(x*100).toFixed(1)+'%';

  // M5. Only a local, read-only, same-cohort event log can close a rule-date gap.
  // Per-cause scores are not causal probabilities, and missing data never becomes zero.
  function verify(result,context,sample,limit) {
    const answers=new Map(),trace=[],seen=new Set();
    let spent=0, ranked=rank(result,context,sample,answers);
    const initial=ranked;
    const candidates=ranked.filter(r=>r.key==='coupon').map(r=>{
      const dates=unique(r.group.items.flatMap(p=>p.live.map(d=>d.change)));
      const blocked=r.group.type!=='offer'?'无法确定关联活动':
        dates.length>1?'记录存在多个生效日':!dates.length?'缺少活动生效记录':
        dates[0]>result.dates.at(-1)?'生效时间晚于数据截止日':'';
      const allowed=!blocked;
      return {id:'rule/'+r.group.id,group:r.group,need:'核对规则生效日',price:1,allowed,
        value:(r.score+10)*r.group.loss, date:allowed?dates[0]:'',
        blocked};
    }).sort((a,b)=>b.value/b.price-a.value/a.price);
    while(spent<limit){
      const task=candidates.find(q=>q.allowed && !seen.has(q.id) && spent+q.price<=limit);
      if(!task)break;
      seen.add(task.id);
      answers.set(task.id,task.date);spent+=task.price;
      const before=ranked;
      ranked=rank(result,context,sample,answers);
      trace.push({...task,before:before.find(x=>x.group.id===task.group.id && x.key==='coupon'),
        after:ranked.find(x=>x.group.id===task.group.id && x.key==='coupon')});
    }
    const remaining=candidates.filter(q=>!seen.has(q.id));
    const stop=!result.flagged.length?'本轮无异常商品':remaining.some(q=>q.allowed)?'补查预算已用完':
      remaining.length?'缺少一致的规则记录':!ranked.length?'缺少可核验的经营指标':
      ranked.every(r=>r.supported)?'已核对全部候选的时间关系':
      ranked.some(r=>r.supported)?'已核对可用记录，保留未决项':'暂无其他可用记录，暂缓归因';
    return {initial,ranked,trace,candidates,remaining,spent,limit,stop};
  }
  function run(data,{span=7,budget=640,limit=2,slots=3}={}) {
    if(![3,7].includes(span)||![320,640,1280].includes(budget)||![0,1,2].includes(limit)||![1,3,6].includes(slots))
      throw Error('诊断参数不在支持范围内。');
    const result=screen(data,span);
    const schedule=plan(result,slots);
    const context=pack(result,budget);
    const review=verify(result,context,data.sample,limit);
    return {...result,schedule,context,review,span,shop:data.shop,sample:data.sample};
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
  globalThis.StoreDiagnosis=Object.freeze({run,affected});
})();
