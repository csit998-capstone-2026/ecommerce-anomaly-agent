// M3 · Yan Han — context selection, compression and evidence references.
// Structured receipts travel separately from the character-limited text.
(function () {
  'use strict';
  const sum = list => list.reduce((a,b) => a+b,0);

  function pack({records,budget,receipts}) {
    const pool=[];
    for(const p of records) {
      const short= p.id+' '+p.base+'→'+p.current+'件';
      const numbers=p.live.map(d=>d.units).join('/');
      const source=p.live.find(d=>d.note);
      const text=source && {date:source.date,note:source.note};
      const complete=p.live.every(d=>d.stock!=null);
      const zeros=p.live.filter(d=>d.stock===0).length;
      const counter=p.type==='warehouse' && complete && !zeros;
      const info=text?' · '+text.date+' '+text.note:'';
      const stock=complete?'零库存 '+zeros+' 天':'库存记录不全';
      const detail=short+' · '+p.label+' · 逐日销量 '+numbers+' · '+stock+info;
      const core=short+(counter?' · 全期有货':'')+(text?' · '+text.note:'');
      pool.push({id:p.id,group:p.group,full:detail,core,text,counter,loss:p.loss,
        priority:(counter?3:text?2:0)+(p.representative?1:0)});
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
      receipts,condensed:kept.filter(r=>r.body!==r.full).length};
  }

  globalThis.StoreM3 = Object.freeze({pack});
})();
