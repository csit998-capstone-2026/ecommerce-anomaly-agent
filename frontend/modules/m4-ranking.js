// M4 · Li Yiheng — rank the current evidence. M5 owns the final verdicts.
(function () {
  'use strict';
  const clamp = x => Math.max(0,Math.min(1,x));
  const sum = values => values.reduce((a,b)=>a+b,0);

  // M4. Demo notes supply traceable observations. Only the sample has authored,
  // replayable text cues. Imported text is shown for manual review, never sent out.
  function rank({scope,groups,kept,receipts}) {
    const ranked=[];
    for (const g of groups) {
      const rows=g.items.flatMap(p=>p.live), origin=g.onset;
      const references=kept.filter(x=>x.group===g.id && x.text);
      const change=receipts.find(r=>r.groupId===g.id)?.date;
      function add(key,title,numeric,reason,date,quality=1) {
        if(numeric==null || numeric<=0)return;
        const cue = {coupon:/券|抵扣/, stock:/无货|无可售/}[key];
        const text = scope.sample && cue ? references.filter(r => cue.test(r.text.note)) : [];
        const qualityText = Math.min(1,text.length/2);
        const w = qualityText ? (.25*qualityText)/(.75*quality+.25*qualityText) : 0;
        const late = Boolean(date && origin && date > origin);
        const numericScore = Math.round(100*clamp(numeric));
        const value = clamp(numeric)*(1-w) + w*.8;
        const score = Math.round(value*100*(late ? .5 : 1));
        ranked.push({groupId:g.id,key,title,numericScore,score,reason,date:date || '',
          weight:w,textIds:text.map(r=>r.id),quality});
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
    // Groups arrive in descending loss order. Stable sort retains that tie-break.
    return ranked.sort((a,b)=>b.score-a.score);
  }
  const percent=x=>(x*100).toFixed(1)+'%';

  globalThis.StoreM4 = Object.freeze({rank});
})();
